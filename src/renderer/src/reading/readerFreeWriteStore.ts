/**
 * 自由写数据层：PDF 直写（full）与白板（whiteboard）分开保存。
 * - full：笔迹按页保存，坐标为相对 PDF 页面的归一化坐标（0..1），宽度为屏幕像素；
 * - whiteboard：笔迹坐标为白板画布坐标（与画布 CSS 像素一致）。
 */
export type FreeWritePoint = { x: number; y: number }

export type FreeWriteStroke = {
  id: string
  color: string
  width: number
  points: FreeWritePoint[]
  page?: number
}

export type StoredFreeWrite = {
  full?: FreeWriteStroke[]
  whiteboard?: FreeWriteStroke[]
}

export const FREE_WRITE_STORAGE_KEY = 'citeweave.reader.freewrite.v1'
export const FREE_WRITE_CHANGE_EVENT = 'citeweave-freewrite-change'
export const FREE_WRITE_COLORS = ['#f5c400', '#2f6fed', '#d94848', '#1f9d6b', '#5b3fa8', '#27272a']
export const WHITEBOARD_INIT_W = 3200
export const WHITEBOARD_INIT_H = 2200

export type FreeWriteClipboardPayload = {
  source: 'full' | 'whiteboard'
  /** 跨类型粘贴时用于还原长宽比（PDF 页面宽高比）。 */
  aspect?: number
  strokes: FreeWriteStroke[]
}

let freeWriteClipboard: FreeWriteClipboardPayload | null = null

export function setFreeWriteClipboard(value: FreeWriteClipboardPayload | null): void {
  freeWriteClipboard = value
}

export function getFreeWriteClipboard(): FreeWriteClipboardPayload | null {
  return freeWriteClipboard
}

function notifyFreeWriteChanged(docKey: string, part: 'full' | 'whiteboard' | 'all'): void {
  if (typeof window === 'undefined') return
  try {
    window.dispatchEvent(
      new CustomEvent(FREE_WRITE_CHANGE_EVENT, { detail: { docKey, part } })
    )
  } catch {
    /* 忽略事件派发失败 */
  }
}

function readStore(): Record<string, StoredFreeWrite> {
  try {
    const raw = localStorage.getItem(FREE_WRITE_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, StoredFreeWrite>
  } catch {
    return {}
  }
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

function baseStroke(raw: Partial<FreeWriteStroke>, index: number): Pick<FreeWriteStroke, 'id' | 'color' | 'width'> {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : `stroke-${index}-${Date.now()}`,
    color: typeof raw.color === 'string' && /^#[0-9a-f]{6}$/i.test(raw.color) ? raw.color : FREE_WRITE_COLORS[0],
    width: Math.min(24, Math.max(1, Number(raw.width) || 3))
  }
}

/** PDF 直写笔迹：兼容旧版（1000x700 固定画布、无 page 字段）数据并迁移到第 1 页归一化坐标。 */
function sanitizeFullStrokes(value: unknown): FreeWriteStroke[] {
  if (!Array.isArray(value)) return []
  const out: FreeWriteStroke[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Partial<FreeWriteStroke>
    if (!Array.isArray(raw.points) || raw.points.length < 1) continue
    const legacy = !Number.isFinite(Number(raw.page))
    const pageNumber = legacy ? 1 : Math.max(1, Math.round(Number(raw.page)))
    const points: FreeWritePoint[] = []
    for (const point of raw.points) {
      if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) continue
      const x = Number(point.x)
      const y = Number(point.y)
      points.push(
        legacy
          ? { x: clamp01(x / 1000), y: clamp01(y / 700) }
          : { x: clamp01(x), y: clamp01(y) }
      )
    }
    if (points.length < 1) continue
    out.push({ ...baseStroke(raw, out.length), page: pageNumber, points })
  }
  return out
}

function sanitizeBoardStrokes(value: unknown): FreeWriteStroke[] {
  if (!Array.isArray(value)) return []
  const out: FreeWriteStroke[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Partial<FreeWriteStroke>
    if (!Array.isArray(raw.points) || raw.points.length < 1) continue
    const points: FreeWritePoint[] = []
    for (const point of raw.points) {
      if (!point || !Number.isFinite(Number(point.x)) || !Number.isFinite(Number(point.y))) continue
      points.push({ x: Number(point.x), y: Number(point.y) })
    }
    if (points.length < 1) continue
    out.push({ ...baseStroke(raw, out.length), points })
  }
  return out
}

export function loadFreeWrite(docKey: string): { full: FreeWriteStroke[]; whiteboard: FreeWriteStroke[] } {
  const entry = readStore()[docKey]
  if (!entry || typeof entry !== 'object') return { full: [], whiteboard: [] }
  return {
    full: sanitizeFullStrokes(entry.full),
    whiteboard: sanitizeBoardStrokes(entry.whiteboard)
  }
}

function writeStore(
  docKey: string,
  value: { full: FreeWriteStroke[]; whiteboard: FreeWriteStroke[] }
): void {
  try {
    const store = readStore()
    store[docKey] = { full: value.full, whiteboard: value.whiteboard }
    localStorage.setItem(FREE_WRITE_STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 存储不可用时仅保留当前会话内容 */
  }
}

export function saveFreeWrite(
  docKey: string,
  value: { full: FreeWriteStroke[]; whiteboard: FreeWriteStroke[] }
): void {
  writeStore(docKey, value)
  notifyFreeWriteChanged(docKey, 'all')
}

/** 只更新 full 或 whiteboard 其中一部分，避免两个入口互相覆盖。 */
export function saveFreeWritePart(
  docKey: string,
  part: 'full' | 'whiteboard',
  strokes: FreeWriteStroke[]
): void {
  const current = loadFreeWrite(docKey)
  writeStore(docKey, {
    full: part === 'full' ? strokes : current.full,
    whiteboard: part === 'whiteboard' ? strokes : current.whiteboard
  })
  notifyFreeWriteChanged(docKey, part)
}

function strokeBoundsOf(strokes: FreeWriteStroke[]): {
  minX: number
  minY: number
  maxX: number
  maxY: number
  w: number
  h: number
} | null {
  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const stroke of strokes) {
    for (const point of stroke.points) {
      minX = Math.min(minX, point.x)
      minY = Math.min(minY, point.y)
      maxX = Math.max(maxX, point.x)
      maxY = Math.max(maxY, point.y)
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
  return { minX, minY, maxX, maxY, w: Math.max(0, maxX - minX), h: Math.max(0, maxY - minY) }
}

/**
 * 白板笔迹 → PDF 页面归一化笔迹：保持形状与长宽比，居中落在页面指定位置，
 * 默认缩放到页面 82% 范围内，便于白板 ↔ PDF 双向写入。
 */
export function whiteboardStrokesToFull(
  strokes: FreeWriteStroke[],
  options: { page: number; aspect?: number; center?: FreeWritePoint; maxSpan?: number }
): FreeWriteStroke[] {
  const bounds = strokeBoundsOf(strokes)
  if (!bounds) return []
  const aspect = options.aspect && options.aspect > 0 ? options.aspect : 0.75
  const span = Math.min(0.95, Math.max(0.05, options.maxSpan ?? 0.82))
  const scale = Math.min(
    (span * aspect) / Math.max(0.0001, bounds.w),
    span / Math.max(0.0001, bounds.h)
  )
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  const halfW = (bounds.w * scale) / aspect / 2
  const halfH = (bounds.h * scale) / 2
  const target = options.center ?? { x: 0.5, y: 0.5 }
  const tx = Math.min(0.98 - halfW, Math.max(0.02 + halfW, target.x))
  const ty = Math.min(0.98 - halfH, Math.max(0.02 + halfH, target.y))
  return strokes.map((stroke, index) => ({
    id: `fw-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`,
    color: stroke.color,
    width: Math.min(24, Math.max(1, stroke.width)),
    page: Math.max(1, Math.round(options.page)),
    points: stroke.points.map((point) => ({
      x: Math.min(1, Math.max(0, tx + ((point.x - cx) * scale) / aspect)),
      y: Math.min(1, Math.max(0, ty + (point.y - cy) * scale))
    }))
  }))
}

/**
 * PDF 页面归一化笔迹 → 白板笔迹：保持形状与长宽比，居中落在白板指定位置。
 */
export function fullStrokesToWhiteboard(
  strokes: FreeWriteStroke[],
  options: { boardW?: number; boardH?: number; aspect?: number; center?: FreeWritePoint; maxSpan?: number } = {}
): FreeWriteStroke[] {
  const bounds = strokeBoundsOf(strokes)
  if (!bounds) return []
  const boardW = Math.max(200, options.boardW ?? WHITEBOARD_INIT_W)
  const boardH = Math.max(200, options.boardH ?? WHITEBOARD_INIT_H)
  const aspect = options.aspect && options.aspect > 0 ? options.aspect : 0.75
  const span = Math.min(0.95, Math.max(0.05, options.maxSpan ?? 0.45))
  const scale = Math.min(
    (span * boardW) / Math.max(0.0001, bounds.w * aspect),
    (span * boardH) / Math.max(0.0001, bounds.h)
  )
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  const target = options.center ?? { x: boardW / 2, y: boardH / 2 }
  const tx = Math.min(boardW - 12, Math.max(12, target.x))
  const ty = Math.min(boardH - 12, Math.max(12, target.y))
  return strokes.map((stroke, index) => ({
    id: `stroke-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`,
    color: stroke.color,
    width: Math.min(24, Math.max(1, stroke.width)),
    points: stroke.points.map((point) => ({
      x: tx + (point.x - cx) * aspect * scale,
      y: ty + (point.y - cy) * scale
    }))
  }))
}

/** 把一组笔迹整体平移，使其中心落到目标点，并限制在画布内。 */
export function relocateStrokeGroup(
  strokes: FreeWriteStroke[],
  target: FreeWritePoint,
  board: { w: number; h: number }
): FreeWritePoint[][] {
  const bounds = strokeBoundsOf(strokes)
  if (!bounds) return strokes.map((stroke) => stroke.points.map((point) => ({ ...point })))
  const cx = (bounds.minX + bounds.maxX) / 2
  const cy = (bounds.minY + bounds.maxY) / 2
  let dx = target.x - cx
  let dy = target.y - cy
  if (bounds.minX + dx < 12) dx = 12 - bounds.minX
  if (bounds.maxX + dx > board.w - 12) dx = board.w - 12 - bounds.maxX
  if (bounds.minY + dy < 12) dy = 12 - bounds.minY
  if (bounds.maxY + dy > board.h - 12) dy = board.h - 12 - bounds.maxY
  return strokes.map((stroke) =>
    stroke.points.map((point) => ({
      x: Math.min(board.w - 2, Math.max(2, point.x + dx)),
      y: Math.min(board.h - 2, Math.max(2, point.y + dy))
    }))
  )
}

export function distancePointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax
  const dy = by - ay
  const lengthSq = dx * dx + dy * dy
  if (lengthSq <= 0.000001) return Math.hypot(px - ax, py - ay)
  let t = ((px - ax) * dx + (py - ay) * dy) / lengthSq
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}

/**
 * 命中测试：point 与笔迹坐标处于同一坐标系，scaleX/scaleY 将两者映射到屏幕像素，
 * 使阈值与线宽都按屏幕像素比较。返回最后绘制（最上层）的命中笔迹。
 */
export function findFreeWriteStrokeAt(
  strokes: FreeWriteStroke[],
  point: FreeWritePoint,
  scaleX: number,
  scaleY: number,
  minThreshold = 10
): FreeWriteStroke | null {
  const px = point.x * scaleX
  const py = point.y * scaleY
  for (let index = strokes.length - 1; index >= 0; index -= 1) {
    const stroke = strokes[index]
    if (!stroke.points.length) continue
    const threshold = Math.max(minThreshold, stroke.width / 2 + 6)
    if (stroke.points.length === 1) {
      const only = stroke.points[0]
      if (Math.hypot(px - only.x * scaleX, py - only.y * scaleY) <= threshold) return stroke
      continue
    }
    let prevX = stroke.points[0].x * scaleX
    let prevY = stroke.points[0].y * scaleY
    for (let i = 1; i < stroke.points.length; i += 1) {
      const nextX = stroke.points[i].x * scaleX
      const nextY = stroke.points[i].y * scaleY
      if (distancePointToSegment(px, py, prevX, prevY, nextX, nextY) <= threshold) return stroke
      prevX = nextX
      prevY = nextY
    }
  }
  return null
}
