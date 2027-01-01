/**
 * 图表检测与内嵌：
 * 1. 把页面渲染成位图（scale 1），把文字行区域遮掉，剩下的非白像素就是图形（图片、矢量图、表格线）；
 * 2. 对剩余像素做网格连通域聚类并合并邻近组件，按面积/宽高/墨迹密度过滤出图表区域；
 * 3. 对每个区域按高分辨率裁剪渲染（PNG；过大时转 JPEG 并限制体积），输出 base64 供安卓端直接内嵌显示。
 *
 * 说明：检测用的文字遮罩只影响「找图」，裁剪出的图片仍包含区域内的原始内容（含表格文字、坐标刻度）。
 */
import type { ReflowFigure } from '../../shared/reflowTypes'

export type FigureTextBox = { x0: number; x1: number; y: number; size: number }
export type FigureRegion = { x0: number; y0: number; x1: number; y1: number }
export type DetectedFigure = { region: FigureRegion; image: ReflowFigure }

type GridBox = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  cells: number
}

const CELL = 3
const MERGE_GAP_PT = 7
const MAX_IMAGE_BYTES = 380 * 1024
const MAX_JPEG_BYTES = 680 * 1024

function gridBoxes(ink: Uint8Array, cols: number, rows: number): GridBox[] {
  const seen = new Uint8Array(ink.length)
  const boxes: GridBox[] = []
  const stack: number[] = []
  for (let start = 0; start < ink.length; start += 1) {
    if (!ink[start] || seen[start]) continue
    seen[start] = 1
    stack.push(start)
    let minX = cols
    let maxX = -1
    let minY = rows
    let maxY = -1
    let cells = 0
    while (stack.length) {
      const idx = stack.pop() as number
      const y = Math.floor(idx / cols)
      const x = idx - y * cols
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
      cells += 1
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy
        if (ny < 0 || ny >= rows) continue
        for (let dx = -1; dx <= 1; dx += 1) {
          const nx = x + dx
          if (nx < 0 || nx >= cols) continue
          const ni = ny * cols + nx
          if (ink[ni] && !seen[ni]) {
            seen[ni] = 1
            stack.push(ni)
          }
        }
      }
    }
    // 丢掉过小的噪点（单个字形碎片、标点等）
    if (cells < 4) continue
    if (maxX - minX < 2 && maxY - minY < 2) continue
    boxes.push({ minX, minY, maxX, maxY, cells })
  }
  return boxes
}

function mergeBoxes(boxes: GridBox[], gapCells: number): GridBox[] {
  const parent = boxes.map((_, i) => i)
  const find = (i: number): number => {
    let root = i
    while (parent[root] !== root) root = parent[root]
    while (parent[i] !== root) {
      const next = parent[i]
      parent[i] = root
      i = next
    }
    return root
  }
  const union = (a: number, b: number): void => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[rb] = ra
  }
  for (let i = 0; i < boxes.length; i += 1) {
    const a = boxes[i]
    for (let j = i + 1; j < boxes.length; j += 1) {
      const b = boxes[j]
      const xGap = Math.max(a.minX - b.maxX, b.minX - a.maxX)
      const yGap = Math.max(a.minY - b.maxY, b.minY - a.maxY)
      if (xGap <= gapCells && yGap <= gapCells) union(i, j)
    }
  }
  const merged = new Map<number, GridBox>()
  boxes.forEach((box, i) => {
    const root = find(i)
    const cur = merged.get(root)
    if (!cur) {
      merged.set(root, { ...box })
      return
    }
    cur.minX = Math.min(cur.minX, box.minX)
    cur.minY = Math.min(cur.minY, box.minY)
    cur.maxX = Math.max(cur.maxX, box.maxX)
    cur.maxY = Math.max(cur.maxY, box.maxY)
    cur.cells += box.cells
  })
  return [...merged.values()]
}

/** 检测一页里的图表区域并渲染成图片 */
export async function detectPageFigures(params: {
  page: unknown
  W: number
  H: number
  textBoxes: FigureTextBox[]
  createCanvas: (w: number, h: number) => unknown
  log?: (message: string) => void
}): Promise<DetectedFigure[]> {
  const { W, H, textBoxes, createCanvas } = params
  const page = params.page as {
    getViewport: (opts: { scale: number }) => { width: number; height: number }
    render: (opts: Record<string, unknown>) => { promise: Promise<void> }
  }

  const vp = page.getViewport({ scale: 1 })
  const w = Math.ceil(vp.width)
  const h = Math.ceil(vp.height)
  const fullCanvas = createCanvas(w, h) as {
    getContext: (type: '2d') => {
      fillStyle: string
      fillRect: (x: number, y: number, w: number, h: number) => void
      getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray }
      drawImage: (...args: unknown[]) => void
    }
  }
  const ctx = fullCanvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, w, h)
  try {
    await page.render({ canvas: fullCanvas, canvasContext: ctx, viewport: vp }).promise
  } catch (error) {
    params.log?.(`[reflow] render page failed: ${error instanceof Error ? error.message : String(error)}`)
    return []
  }
  const pixels = ctx.getImageData(0, 0, w, h).data

  const cols = Math.ceil(w / CELL)
  const rows = Math.ceil(h / CELL)
  const mask = new Uint8Array(cols * rows)
  for (const box of textBoxes) {
    const gx0 = Math.max(0, Math.floor((box.x0 - 1.5) / CELL))
    const gx1 = Math.min(cols - 1, Math.floor((box.x1 + 1.5) / CELL))
    const gy0 = Math.max(0, Math.floor((box.y - box.size * 1.02) / CELL))
    const gy1 = Math.min(rows - 1, Math.floor((box.y + box.size * 0.36) / CELL))
    for (let gy = gy0; gy <= gy1; gy += 1) {
      const base = gy * cols
      for (let gx = gx0; gx <= gx1; gx += 1) mask[base + gx] = 1
    }
  }

  const ink = new Uint8Array(cols * rows)
  // 页面四周的页眉页脚/裁切标记不参与图表检测
  const top = Math.floor(h * 0.028)
  const bottom = Math.ceil(h * 0.955)
  const left = Math.floor(w * 0.02)
  const right = Math.ceil(w * 0.98)
  for (let py = top; py < bottom; py += 1) {
    const gy = Math.floor(py / CELL)
    const rowBase = gy * cols
    const rowOffset = py * w * 4
    for (let px = left; px < right; px += 1) {
      const gx = Math.floor(px / CELL)
      const idx = rowBase + gx
      if (mask[idx] || ink[idx]) continue
      const o = rowOffset + px * 4
      if (pixels[o] + pixels[o + 1] + pixels[o + 2] < 708) ink[idx] = 1
    }
  }

  const rawBoxes = gridBoxes(ink, cols, rows)
  if (!rawBoxes.length) return []
  const gapCells = Math.max(1, Math.round(MERGE_GAP_PT / CELL))
  const merged = mergeBoxes(rawBoxes, gapCells)

  const regions: FigureRegion[] = []
  for (const box of merged) {
    const x0 = Math.max(0, box.minX * CELL - 3)
    const y0 = Math.max(0, box.minY * CELL - 3)
    const x1 = Math.min(W, (box.maxX + 1) * CELL + 3)
    const y1 = Math.min(H, (box.maxY + 1) * CELL + 3)
    const bw = x1 - x0
    const bh = y1 - y0
    if (bw < Math.max(54, W * 0.13)) continue
    if (bh < Math.max(26, H * 0.045)) continue
    if ((bw * bh) / (W * H) < 0.012) continue
    const boxCells = (box.maxX - box.minX + 1) * (box.maxY - box.minY + 1)
    if (box.cells / Math.max(1, boxCells) < 0.012) continue
    regions.push({ x0, y0, x1, y1 })
  }
  if (!regions.length) return []

  // 去掉被其它区域包含的重复框
  const filtered = regions.filter(
    (region, index) =>
      !regions.some(
        (other, otherIndex) =>
          otherIndex !== index &&
          other.x0 <= region.x0 &&
          other.y0 <= region.y0 &&
          other.x1 >= region.x1 &&
          other.y1 >= region.y1 &&
          (other.x1 - other.x0) * (other.y1 - other.y0) > (region.x1 - region.x0) * (region.y1 - region.y0)
      )
  )
  filtered.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)

  const figures: DetectedFigure[] = []
  for (const region of filtered) {
    try {
      const image = await renderCrop(page, createCanvas, region)
      if (image) figures.push({ region, image })
    } catch (error) {
      params.log?.(`[reflow] render figure failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return figures
}

type CanvasLike = {
  width: number
  height: number
  getContext: (type: '2d') => {
    fillStyle: string
    fillRect: (x: number, y: number, w: number, h: number) => void
    drawImage: (...args: unknown[]) => void
  }
  toBuffer: (mime: 'image/png') => Buffer
}

async function renderCrop(
  page: {
    getViewport: (opts: { scale: number }) => { width: number; height: number }
    render: (opts: Record<string, unknown>) => { promise: Promise<void> }
  },
  createCanvas: (w: number, h: number) => unknown,
  region: FigureRegion
): Promise<ReflowFigure | null> {
  const bw = region.x1 - region.x0
  const bh = region.y1 - region.y0
  if (bw <= 0 || bh <= 0) return null
  let scale = Math.min(2.6, Math.max(1.0, 1000 / bw))
  if (bh * scale > 1500) scale = Math.max(0.8, 1500 / bh)
  const cw = Math.max(1, Math.ceil(bw * scale))
  const ch = Math.max(1, Math.ceil(bh * scale))
  let canvas = createCanvas(cw, ch) as CanvasLike
  let ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, cw, ch)
  const vp = page.getViewport({ scale: 1 })
  await page.render({
    canvas,
    canvasContext: ctx,
    viewport: vp,
    transform: [scale, 0, 0, scale, -region.x0 * scale, -region.y0 * scale]
  }).promise
  let mime: ReflowFigure['mime'] = 'image/png'
  let buffer = canvas.toBuffer('image/png')
  let outW = cw
  let outH = ch
  if (buffer.length > MAX_IMAGE_BYTES) {
    mime = 'image/jpeg'
    buffer = (canvas as unknown as { toBuffer: (m: 'image/jpeg', q: number) => Buffer }).toBuffer(
      'image/jpeg',
      86
    )
    let guard = 0
    while (buffer.length > MAX_JPEG_BYTES && guard < 2 && outW > 240) {
      const nw = Math.max(1, Math.round(outW * 0.78))
      const nh = Math.max(1, Math.round(outH * 0.78))
      const next = createCanvas(nw, nh) as CanvasLike
      const nextCtx = next.getContext('2d')
      nextCtx.fillStyle = '#ffffff'
      nextCtx.fillRect(0, 0, nw, nh)
      nextCtx.drawImage(canvas, 0, 0, outW, outH, 0, 0, nw, nh)
      canvas = next
      outW = nw
      outH = nh
      buffer = (canvas as unknown as { toBuffer: (m: 'image/jpeg', q: number) => Buffer }).toBuffer(
        'image/jpeg',
        80
      )
      guard += 1
    }
  }
  return {
    mime,
    data: buffer.toString('base64'),
    width: outW,
    height: outH
  }
}
