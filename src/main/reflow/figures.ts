/**
 * 图表检测与内嵌：
 * 1. 把页面渲染成位图（scale 1），把文字行区域遮掉，剩下的非白像素就是图形（图片、矢量图、表格线）；
 * 2. 对剩余像素做网格连通域聚类并合并邻近组件，按面积/宽高/墨迹密度过滤出图表区域；
 * 3. 对每个区域按高分辨率裁剪渲染（PNG；过大时转 JPEG 并限制体积），输出 base64 供安卓端直接内嵌显示。
 *
 * 说明：检测用的文字遮罩只影响「找图」，裁剪出的图片仍包含区域内的原始内容（含表格文字、坐标刻度）。
 */
import type { ReflowFigure } from '../../shared/reflowTypes'

export type FigureTextBox = { x0: number; x1: number; y: number; size: number; text?: string }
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
const MERGE_GAP_PT = 9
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

type Rect = { x0: number; y0: number; x1: number; y1: number }

function rectGapX(a: Rect, b: Rect): number {
  return Math.max(a.x0 - b.x1, b.x0 - a.x1)
}
function rectGapY(a: Rect, b: Rect): number {
  return Math.max(a.y0 - b.y1, b.y0 - a.y1)
}
function rectOverlapX(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
}
function rectOverlapY(a: Rect, b: Rect): number {
  return Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
}
function rectArea(r: Rect): number {
  return Math.max(0, r.x1 - r.x0) * Math.max(0, r.y1 - r.y0)
}
function rectInterArea(a: Rect, b: Rect): number {
  return rectOverlapX(a, b) * rectOverlapY(a, b)
}
function unionRect(a: Rect, b: Rect): Rect {
  return {
    x0: Math.min(a.x0, b.x0),
    y0: Math.min(a.y0, b.y0),
    x1: Math.max(a.x1, b.x1),
    y1: Math.max(a.y1, b.y1)
  }
}

const FIGURE_CAPTION_LIKE =
  /^(?:fig(?:ure)?|scheme|table|chart|图|表)\s*[ivxlcdm\d]+/i

/** 两张图碎片之间的纵向空隙里，是否夹着正文行或题注行（夹着就不合并，避免两张独立的图粘成一张）。 */
function hasTextBlockerBetween(top: Rect, bottom: Rect, union: Rect, textBoxes: FigureTextBox[]): boolean {
  for (const box of textBoxes) {
    const text = (box.text ?? '').trim()
    if (!text) continue
    const lineTop = box.y - box.size
    const lineBottom = box.y + box.size * 0.35
    if (lineBottom < top.y1 - 2 || lineTop > bottom.y0 + 2) continue
    const overlap = Math.min(union.x1, box.x1) - Math.max(union.x0, box.x0)
    if (overlap < 0.35 * Math.max(1, union.x1 - union.x0)) continue
    if (FIGURE_CAPTION_LIKE.test(text) && text.length >= 5) return true
    if (text.length >= 26) return true
    if (/[\u3400-\u9fff]/.test(text) && text.length >= 15) return true
  }
  return false
}

/**
 * 把图形碎片聚成完整图表：
 * - 竖向叠放且水平方向大致对齐的碎片（中间隔的是图内标签/坐标刻度）合并；
 * - 同一栏内左右并排、高度重叠的碎片合并；
 * - 重叠面积占较小框 55% 以上的重复框（同一张图被检出两次）合并成并集；
 * - 双栏页面不跨页面中线做横向合并，避免把左右栏两张不同的图拼在一起。
 */
function groupFigureRects(initial: Rect[], textBoxes: FigureTextBox[], W: number, _H: number): Rect[] {
  const rects = initial.filter((r) => r.x1 - r.x0 > 2 && r.y1 - r.y0 > 2).map((r) => ({ ...r }))
  const centerX = W / 2
  let changed = true
  let guard = 0
  while (changed && guard < 200) {
    changed = false
    guard += 1
    outer: for (let i = 0; i < rects.length; i += 1) {
      for (let j = i + 1; j < rects.length; j += 1) {
        const a = rects[i]
        const b = rects[j]
        const wA = a.x1 - a.x0
        const hA = a.y1 - a.y0
        const wB = b.x1 - b.x0
        const hB = b.y1 - b.y0
        const xGap = rectGapX(a, b)
        const yGap = rectGapY(a, b)
        const xOverlap = rectOverlapX(a, b)
        const yOverlap = rectOverlapY(a, b)
        const inter = rectInterArea(a, b)
        const smallerArea = Math.min(rectArea(a), rectArea(b))
        let merge = false

        // 与某条正文/题注行相邻的碎片，不跨过该行合并
        if (smallerArea > 0 && inter >= smallerArea * 0.55) {
          merge = true
        }
        if (!merge) {
          // 同一栏内上下叠放的图条：要求横向高度重叠
          if (xOverlap >= Math.min(wA, wB) * 0.45 && yGap <= 26 && yGap >= -4) {
            if (yGap <= 6) {
              merge = true
            } else {
              const top = a.y1 < b.y1 ? a : b
              const bottom = top === a ? b : a
              const union = unionRect(a, b)
              merge = !hasTextBlockerBetween(top, bottom, union, textBoxes)
            }
          }
        }
        if (!merge) {
          // 同一栏内左右并排的图块：要求纵向高度重叠；不允许跨页面中线
          const acrossCenter = (a.x1 <= centerX + 2 && b.x0 >= centerX - 2) || (b.x1 <= centerX + 2 && a.x0 >= centerX - 2)
          const oneSpansCenter = (a.x0 < centerX && a.x1 > centerX) || (b.x0 < centerX && b.x1 > centerX)
          if (!acrossCenter || oneSpansCenter) {
            if (xGap <= 30 && xGap >= -4 && yOverlap >= Math.min(hA, hB) * 0.35) {
              merge = true
            }
          }
        }
        if (merge) {
          rects[i] = unionRect(a, b)
          rects.splice(j, 1)
          changed = true
          break outer
        }
      }
    }
  }
  return rects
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

  // 页眉横线 / 栏间装饰线等细长规则线不参与图表聚类，避免把页眉文字或相邻栏拼进图里
  const rawBoxes = gridBoxes(ink, cols, rows).filter((box) => {
    const bw = box.maxX - box.minX + 1
    const bh = box.maxY - box.minY + 1
    if (bh <= 2 && bw > cols * 0.3) return false
    if (bw <= 2 && bh > rows * 0.3) return false
    return true
  })
  if (!rawBoxes.length) return []
  const gapCells = Math.max(1, Math.round(MERGE_GAP_PT / CELL))
  const merged = mergeBoxes(rawBoxes, gapCells)

  // 先转成像素矩形，再做「同属于一张图」的二次合并：
  // 检测用文字遮罩会把图里的化学式标签/坐标刻度挖空，导致一张大图被切成多条横带或左右两半，
  // 这里按邻近程度、对齐关系和中间是否有正文/题注行，把碎片拼回完整图表。
  const rects: Rect[] = merged.map((box) => ({
    x0: Math.max(0, box.minX * CELL - 3),
    y0: Math.max(0, box.minY * CELL - 3),
    x1: Math.min(W, (box.maxX + 1) * CELL + 3),
    y1: Math.min(H, (box.maxY + 1) * CELL + 3)
  }))
  const grouped = groupFigureRects(rects, textBoxes, W, H)

  // 页眉 / 页脚文字行（运行标题、页码、期刊名）不属于图表：区域不要把它们框进去
  const headerBoxes = textBoxes.filter((b) => b.y < H * 0.085)
  const footerBoxes = textBoxes.filter((b) => b.y > H * 0.92)
  const headerBottom = headerBoxes.length ? Math.max(...headerBoxes.map((b) => b.y + b.size * 0.36)) : 0
  const footerTop = footerBoxes.length ? Math.min(...footerBoxes.map((b) => b.y - b.size * 1.02)) : H

  const regions: FigureRegion[] = []
  for (const box of grouped) {
    let x0 = box.x0
    let y0 = box.y0
    let x1 = box.x1
    let y1 = box.y1
    if (
      y0 < headerBottom + 2 &&
      headerBoxes.some((b) => b.x1 > x0 && b.x0 < x1)
    ) {
      y0 = headerBottom + 2
    }
    if (
      y1 > footerTop - 2 &&
      footerBoxes.some((b) => b.x1 > x0 && b.x0 < x1)
    ) {
      y1 = footerTop - 2
    }
    const bw = x1 - x0
    const bh = y1 - y0
    if (bw < Math.max(48, W * 0.11)) continue
    if (bh < Math.max(22, H * 0.038)) continue
    if ((bw * bh) / (W * H) < 0.008) continue
    regions.push({ x0, y0, x1, y1 })
  }
  if (!regions.length) return []

  const filtered = regions
  filtered.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)

  const figures: DetectedFigure[] = []
  for (const region of filtered) {
    try {
      const image = await renderPageRegion(page, createCanvas, region, textBoxes, { W, H })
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

/** 裁剪边缘若正好切在文字行中间，会把半行正文带进图里或切掉图内标签；按文字行完整归属把边界吸附到行外/行内。 */
function snapRegionToText(region: FigureRegion, textBoxes: FigureTextBox[], W: number, H: number): FigureRegion {
  let { x0, y0, x1, y1 } = region
  if (!textBoxes.length) return region
  const lines = textBoxes.map((b) => ({
    lx0: b.x0,
    lx1: b.x1,
    ly0: b.y - b.size * 1.02,
    ly1: b.y + b.size * 0.36,
    y: b.y
  }))
  for (let pass = 0; pass < 2; pass += 1) {
    for (const ln of lines) {
      if (ln.lx1 <= x0 + 1 || ln.lx0 >= x1 - 1) continue
      if (y0 > ln.ly0 + 0.5 && y0 < ln.ly1 - 0.5) {
        // 上边界切到该行：行主体在边界上方 → 排除；主体在边界内 → 纳入整行
        if (ln.y < y0) y0 = Math.min(y1 - 4, ln.ly1 + 1)
        else y0 = Math.max(0, ln.ly0 - 1)
      }
      if (y1 > ln.ly0 + 0.5 && y1 < ln.ly1 - 0.5) {
        if (ln.y > y1) y1 = Math.max(y0 + 4, ln.ly0 - 1)
        else y1 = Math.min(H, ln.ly1 + 1)
      }
    }
    for (const ln of lines) {
      if (ln.ly1 <= y0 + 1 || ln.ly0 >= y1 - 1) continue
      const center = (ln.lx0 + ln.lx1) / 2
      if (x0 > ln.lx0 + 0.5 && x0 < ln.lx1 - 0.5) {
        if (center >= x0) x0 = Math.max(0, ln.lx0 - 1)
        else x0 = Math.min(x1 - 4, ln.lx1 + 1)
      }
      if (x1 > ln.lx0 + 0.5 && x1 < ln.lx1 - 0.5) {
        if (center <= x1) x1 = Math.min(W, ln.lx1 + 1)
        else x1 = Math.max(x0 + 4, ln.lx0 - 1)
      }
    }
  }
  if (x1 - x0 < 4 || y1 - y0 < 4) return region
  return { x0, y0, x1, y1 }
}

function snapRegionVertical(region: FigureRegion, textBoxes: FigureTextBox[], H: number): FigureRegion {
  let { x0, y0, x1, y1 } = region
  if (!textBoxes.length) return region
  for (let pass = 0; pass < 3; pass += 1) {
    let moved = false
    for (const b of textBoxes) {
      if (b.x1 <= x0 + 2 || b.x0 >= x1 - 2) continue
      const ly0 = b.y - b.size * 1.02
      const ly1 = b.y + b.size * 0.36
      if (y0 > ly0 + 0.5 && y0 < ly1 - 0.5) {
        if (b.y < y0) {
          y0 = Math.min(y1 - 4, ly1 + 1)
        } else {
          y0 = Math.max(0, ly0 - 1)
        }
        moved = true
      }
      if (y1 > ly0 + 0.5 && y1 < ly1 - 0.5) {
        if (b.y > y1) y1 = Math.max(y0 + 4, ly0 - 1)
        else y1 = Math.min(H, ly1 + 1)
        moved = true
      }
    }
    if (!moved) break
  }
  if (y1 - y0 < 4) return region
  return { x0, y0, x1, y1 }
}

export async function renderPageRegion(
  rawPage: unknown,
  createCanvas: (w: number, h: number) => unknown,
  rawRegion: FigureRegion,
  textBoxes?: FigureTextBox[],
  pageSize?: { W: number; H: number },
  snapMode: 'both' | 'vertical' = 'both'
): Promise<ReflowFigure | null> {
  const page = rawPage as {
    getViewport: (opts: { scale: number }) => { width: number; height: number }
    render: (opts: Record<string, unknown>) => { promise: Promise<void> }
  }
  let region = rawRegion
  if (textBoxes && textBoxes.length) {
    const vp = page.getViewport({ scale: 1 })
    const vw = pageSize?.W ?? vp.width
    const vh = pageSize?.H ?? vp.height
    region = snapMode === 'vertical' ? snapRegionVertical(region, textBoxes, vh) : snapRegionToText(region, textBoxes, vw, vh)
  }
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
