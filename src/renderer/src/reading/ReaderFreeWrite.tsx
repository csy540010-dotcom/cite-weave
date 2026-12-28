/**
 * 自由写 · 悬浮白板：不遮挡 PDF 的独立无限纸面板。
 * - 可拖动标题栏移动位置、拖动右下角调整大小；
 * - 白板是可滚动的无限纸，靠近边缘书写时自动扩展；
 * - 工具：画笔 / 框选 / 拖动 / 橡皮擦；拖动工具（或空格 + 左键）按住空白处平移白板；
 * - 框选笔迹后右键：复制 / 粘贴 / 写入 PDF / 删除；也支持 Delete / Backspace 删除选中；
 * - 与 PDF 直写共享剪贴板并双向写入（白板 → PDF、PDF → 白板）；
 * - Enter 定位到最后一次书写位置，连续按 Enter 依次回看更早的书写位置；
 * - 按文献保存在 localStorage，与 PDF 直写笔迹分开存放。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { createPortal } from 'react-dom'
import {
  FREE_WRITE_CHANGE_EVENT,
  FREE_WRITE_COLORS,
  WHITEBOARD_INIT_H,
  WHITEBOARD_INIT_W,
  findFreeWriteStrokeAt,
  fullStrokesToWhiteboard,
  getFreeWriteClipboard,
  loadFreeWrite,
  relocateStrokeGroup,
  saveFreeWritePart,
  setFreeWriteClipboard,
  whiteboardStrokesToFull,
  type FreeWritePoint,
  type FreeWriteStroke
} from './readerFreeWriteStore'

const BOARD_INIT_W = WHITEBOARD_INIT_W
const BOARD_INIT_H = WHITEBOARD_INIT_H
const BOARD_STEP = 1000
const PANEL_MIN_W = 340
const PANEL_MIN_H = 260
const PANEL_DEFAULT_W = 480
const PANEL_DEFAULT_H = 400

type PanelRect = { left: number; top: number; width: number; height: number }
type BoardTool = 'pen' | 'select' | 'pan' | 'eraser'
type BoardMarquee = { x: number; y: number; w: number; h: number }

function initialPanelRect(): PanelRect {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1440
  const vh = typeof window !== 'undefined' ? window.innerHeight : 900
  const width = Math.min(PANEL_DEFAULT_W, Math.max(PANEL_MIN_W, vw - 24))
  const height = Math.min(PANEL_DEFAULT_H, Math.max(PANEL_MIN_H, vh - 24))
  return {
    left: Math.max(12, vw - width - 16),
    top: Math.max(12, vh - height - 16),
    width,
    height
  }
}

function strokePath(points: FreeWritePoint[]): string {
  if (points.length === 0) return ''
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(' ')
}

function strokesBounds(strokes: FreeWriteStroke[], pad = 0): { x: number; y: number; w: number; h: number } | null {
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
  return {
    x: minX - pad,
    y: minY - pad,
    w: Math.max(0, maxX - minX) + pad * 2,
    h: Math.max(0, maxY - minY) + pad * 2
  }
}

function strokeTouchesRect(stroke: FreeWriteStroke, rect: BoardMarquee): boolean {
  const box = strokesBounds([stroke], 0)
  if (!box) return false
  const fullyInside =
    box.x >= rect.x &&
    box.y >= rect.y &&
    box.x + box.w <= rect.x + rect.w &&
    box.y + box.h <= rect.y + rect.h
  if (fullyInside) return true
  // 避免跨度很大的笔迹仅因外接框擦到选框就被误选：要求至少 60% 的采样点落在框内。
  if (stroke.points.length === 0) return false
  let inside = 0
  for (const point of stroke.points) {
    if (
      point.x >= rect.x &&
      point.x <= rect.x + rect.w &&
      point.y >= rect.y &&
      point.y <= rect.y + rect.h
    ) {
      inside += 1
    }
  }
  return inside / stroke.points.length >= 0.6
}

type Props = {
  docKey: string
  title?: string
  /** 当前 PDF 页码：白板「写入 PDF」会写到该页。 */
  page?: number
  /** 当前 PDF 页面宽高比：保持笔迹长宽比。 */
  pageAspect?: number
  onClose: () => void
}

export default function ReaderFreeWrite({ docKey, title, page = 1, pageAspect, onClose }: Props) {
  const [initial] = useState(() => loadFreeWrite(docKey))
  const [strokes, setStrokes] = useState<FreeWriteStroke[]>(initial.whiteboard ?? [])
  const [color, setColor] = useState(FREE_WRITE_COLORS[0])
  const [tool, setTool] = useState<BoardTool>('pen')
  const [boardSize, setBoardSize] = useState({ w: BOARD_INIT_W, h: BOARD_INIT_H })
  const [locateIndex, setLocateIndex] = useState<number | null>(null)
  const [notice, setNotice] = useState('')
  const [panelRect, setPanelRect] = useState<PanelRect>(() => initialPanelRect())
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [marquee, setMarquee] = useState<BoardMarquee | null>(null)
  const [panning, setPanning] = useState(false)
  const [contextMenu, setContextMenu] = useState<{
    x: number
    y: number
    point: { x: number; y: number }
    hasSelection: boolean
    hasClipboard: boolean
  } | null>(null)

  const surfaceRef = useRef<SVGSVGElement | null>(null)
  const boardScrollRef = useRef<HTMLDivElement | null>(null)
  const strokesRef = useRef(strokes)
  strokesRef.current = strokes
  const boardSizeRef = useRef(boardSize)
  boardSizeRef.current = boardSize
  const panelRectRef = useRef(panelRect)
  panelRectRef.current = panelRect
  const selectedIdsRef = useRef(selectedIds)
  selectedIdsRef.current = selectedIds
  const toolRef = useRef(tool)
  toolRef.current = tool
  const spaceHeldRef = useRef(false)

  const eraser = tool === 'eraser'

  const persist = useCallback(
    (next: FreeWriteStroke[]) => {
      strokesRef.current = next
      setStrokes(next)
      saveFreeWritePart(docKey, 'whiteboard', next)
    },
    [docKey]
  )

  const updateStrokes = useCallback(
    (updater: (list: FreeWriteStroke[]) => FreeWriteStroke[]) => {
      persist(updater(strokesRef.current))
    },
    [persist]
  )

  // PDF 侧把笔迹写入白板后，白板开着时也能即时刷新。
  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string; part?: string }>).detail
      if (!detail || detail.docKey !== docKey) return
      if (detail.part !== 'whiteboard' && detail.part !== 'all') return
      const loaded = loadFreeWrite(docKey).whiteboard ?? []
      if (JSON.stringify(loaded) === JSON.stringify(strokesRef.current)) return
      strokesRef.current = loaded
      setStrokes(loaded)
      setSelectedIds((previous) => previous.filter((id) => loaded.some((stroke) => stroke.id === id)))
    }
    window.addEventListener(FREE_WRITE_CHANGE_EVENT, onChanged)
    return () => window.removeEventListener(FREE_WRITE_CHANGE_EVENT, onChanged)
  }, [docKey])

  // 空格键按住时左键拖动平移白板（任意工具下均可）。
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      if (event.code === 'Space' && !event.repeat) spaceHeldRef.current = true
    }
    const up = (event: KeyboardEvent) => {
      if (event.code === 'Space') spaceHeldRef.current = false
    }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => {
      window.removeEventListener('keydown', down)
      window.removeEventListener('keyup', up)
    }
  }, [])

  const toBoardPoint = (clientX: number, clientY: number): FreeWritePoint | null => {
    const surface = surfaceRef.current
    if (!surface) return null
    const rect = surface.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return null
    const size = boardSizeRef.current
    const xRatio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    const yRatio = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height))
    const x = xRatio * size.w
    const y = yRatio * size.h
    if (x > size.w - 260 || y > size.h - 260) {
      const nextSize = {
        w: Math.max(size.w, Math.ceil((x + BOARD_STEP) / BOARD_STEP) * BOARD_STEP),
        h: Math.max(size.h, Math.ceil((y + BOARD_STEP) / BOARD_STEP) * BOARD_STEP)
      }
      boardSizeRef.current = nextSize
      setBoardSize(nextSize)
    }
    return { x, y }
  }

  const boardPointAt = (clientX: number, clientY: number): FreeWritePoint | null => {
    const surface = surfaceRef.current
    if (!surface) return null
    const rect = surface.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return null
    const size = boardSizeRef.current
    const x = ((clientX - rect.left) / rect.width) * size.w
    const y = ((clientY - rect.top) / rect.height) * size.h
    return {
      x: Math.min(size.w, Math.max(0, x)),
      y: Math.min(size.h, Math.max(0, y))
    }
  }

  const strokeAtClient = (clientX: number, clientY: number): FreeWriteStroke | null => {
    const point = boardPointAt(clientX, clientY)
    if (!point) return null
    const size = boardSizeRef.current
    if (point.x < -16 || point.y < -16 || point.x > size.w + 16 || point.y > size.h + 16) {
      return null
    }
    return findFreeWriteStrokeAt(strokesRef.current, point, 1, 1, 12)
  }

  const deleteStrokes = (ids: string[]) => {
    if (ids.length === 0) return
    const idSet = new Set(ids)
    setLocateIndex(null)
    setSelectedIds((previous) => previous.filter((id) => !idSet.has(id)))
    setContextMenu((previous) => (previous ? null : previous))
    updateStrokes((list) => list.filter((item) => !idSet.has(item.id)))
    setNotice(ids.length > 1 ? `已删除 ${ids.length} 笔笔迹` : '已删除选中笔迹')
  }

  const eraseAt = (clientX: number, clientY: number) => {
    const surface = surfaceRef.current
    if (!surface) return
    const rect = surface.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return
    const size = boardSizeRef.current
    const x = ((clientX - rect.left) / rect.width) * size.w
    const y = ((clientY - rect.top) / rect.height) * size.h
    if (x < -16 || y < -16 || x > size.w + 16 || y > size.h + 16) return
    const hit = findFreeWriteStrokeAt(strokesRef.current, { x, y }, 1, 1, 12)
    if (!hit) return
    const id = hit.id
    setLocateIndex(null)
    setSelectedIds((previous) => previous.filter((item) => item !== id))
    updateStrokes((list) => list.filter((item) => item.id !== id))
  }

  const startBoardPan = (event: ReactPointerEvent<Element>) => {
    const scroller = boardScrollRef.current
    if (!scroller) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startY = event.clientY
    const startLeft = scroller.scrollLeft
    const startTop = scroller.scrollTop
    setPanning(true)
    setSelectedIds([])
    setContextMenu(null)
    const onMove = (ev: PointerEvent) => {
      scroller.scrollLeft = startLeft - (ev.clientX - startX)
      scroller.scrollTop = startTop - (ev.clientY - startY)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setPanning(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startMarquee = (event: ReactPointerEvent<SVGSVGElement>) => {
    const startPoint = boardPointAt(event.clientX, event.clientY)
    if (!startPoint) return
    const startX = event.clientX
    const startY = event.clientY
    const additive = event.shiftKey
    const baseSelection = additive ? selectedIdsRef.current.slice() : []
    setContextMenu(null)
    setLocateIndex(null)
    setMarquee({ x: startPoint.x, y: startPoint.y, w: 0, h: 0 })
    let latest: BoardMarquee = { x: startPoint.x, y: startPoint.y, w: 0, h: 0 }
    const onMove = (ev: PointerEvent) => {
      const point = boardPointAt(ev.clientX, ev.clientY)
      if (!point) return
      latest = {
        x: Math.min(startPoint.x, point.x),
        y: Math.min(startPoint.y, point.y),
        w: Math.abs(point.x - startPoint.x),
        h: Math.abs(point.y - startPoint.y)
      }
      setMarquee(latest)
    }
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setMarquee(null)
      if (Math.abs(ev.clientX - startX) < 4 && Math.abs(ev.clientY - startY) < 4) {
        const hit = strokeAtClient(ev.clientX, ev.clientY)
        const next = hit
          ? additive
            ? Array.from(new Set([...baseSelection, hit.id]))
            : [hit.id]
          : baseSelection
        setSelectedIds(next)
        setNotice(next.length ? '已选中笔迹：右键可复制 / 粘贴 / 写入 PDF / 删除' : '')
        return
      }
      const hits = strokesRef.current
        .filter((stroke) => strokeTouchesRect(stroke, latest))
        .map((stroke) => stroke.id)
      const next = additive ? Array.from(new Set([...baseSelection, ...hits])) : hits
      setSelectedIds(next)
      setNotice(next.length ? `已框选 ${next.length} 笔笔迹：右键可复制 / 粘贴 / 写入 PDF / 删除` : '')
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const handlePointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button === 1 || toolRef.current === 'pan' || spaceHeldRef.current) {
      startBoardPan(event)
      return
    }
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()

    if (eraser) {
      eraseAt(event.clientX, event.clientY)
      const onMove = (ev: PointerEvent) => eraseAt(ev.clientX, ev.clientY)
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      return
    }

    if (toolRef.current === 'select' || event.shiftKey) {
      startMarquee(event)
      return
    }

    setSelectedIds([])
    setContextMenu(null)
    const point = toBoardPoint(event.clientX, event.clientY)
    if (!point) return
    const stroke: FreeWriteStroke = {
      id: `stroke-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      color,
      width: 3.2,
      points: [point]
    }
    const activeStroke = stroke
    setLocateIndex(null)
    setNotice('')
    updateStrokes((list) => [...list, activeStroke])

    const onMove = (ev: PointerEvent) => {
      const next = toBoardPoint(ev.clientX, ev.clientY)
      if (!next) return
      const last = activeStroke.points[activeStroke.points.length - 1]
      if (last && Math.hypot(next.x - last.x, next.y - last.y) < 0.8) return
      activeStroke.points.push(next)
      const snapshot = activeStroke.points.slice()
      const id = activeStroke.id
      updateStrokes((list) =>
        list.map((item) => (item.id === id ? { ...item, points: snapshot } : item))
      )
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      // 单击落点补成极短一笔，便于后续擦除与定位。
      if (activeStroke.points.length === 1) {
        const p = activeStroke.points[0]
        const id = activeStroke.id
        updateStrokes((list) =>
          list.map((item) =>
            item.id === id ? { ...item, points: [p, { x: p.x + 0.1, y: p.y + 0.1 }] } : item
          )
        )
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startPanelDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if ((event.target as HTMLElement | null)?.closest('button')) return
    event.preventDefault()
    event.stopPropagation()
    const start = panelRectRef.current
    const startX = event.clientX
    const startY = event.clientY
    const onMove = (ev: PointerEvent) => {
      const left = Math.max(
        160 - start.width,
        Math.min(window.innerWidth - 160, start.left + (ev.clientX - startX))
      )
      const top = Math.max(0, Math.min(window.innerHeight - 48, start.top + (ev.clientY - startY)))
      setPanelRect({ ...start, left, top })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startPanelResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const start = panelRectRef.current
    const startX = event.clientX
    const startY = event.clientY
    const onMove = (ev: PointerEvent) => {
      const width = Math.max(
        PANEL_MIN_W,
        Math.min(window.innerWidth - 16, start.width + (ev.clientX - startX))
      )
      const height = Math.max(
        PANEL_MIN_H,
        Math.min(window.innerHeight - 16, start.height + (ev.clientY - startY))
      )
      setPanelRect({
        width,
        height,
        left: Math.min(start.left, Math.max(8, window.innerWidth - width - 8)),
        top: Math.min(start.top, Math.max(8, window.innerHeight - height - 8))
      })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const clearCurrent = () => {
    if (strokes.length === 0) return
    updateStrokes(() => [])
    setLocateIndex(null)
    setSelectedIds([])
    setContextMenu(null)
    setNotice('已清空白板')
  }

  // Esc 关闭菜单/取消选中/关闭面板；Backspace/Delete 删除选中笔迹；Enter 定位书写位置。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return
      }
      const selected = selectedIdsRef.current
      if (event.key === 'Escape') {
        event.preventDefault()
        if (contextMenu) {
          setContextMenu(null)
          return
        }
        if (selected.length > 0) {
          setSelectedIds([])
          setNotice('')
          return
        }
        onClose()
        return
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (selected.length === 0) return
        event.preventDefault()
        deleteStrokes(selected)
        return
      }
      if (event.key !== 'Enter') return
      const list = strokesRef.current
      if (list.length === 0) {
        setNotice('还没有书写内容')
        return
      }
      event.preventDefault()
      setSelectedIds([])
      setContextMenu(null)
      const nextIndex = locateIndex === null ? list.length - 1 : (locateIndex - 1 + list.length) % list.length
      setLocateIndex(nextIndex)
      const stroke = list[nextIndex]
      const lastPoint = stroke.points[stroke.points.length - 1]
      const scroller = boardScrollRef.current
      if (scroller) {
        scroller.scrollTo({
          left: Math.max(0, lastPoint.x - scroller.clientWidth / 2),
          top: Math.max(0, lastPoint.y - scroller.clientHeight / 2),
          behavior: 'smooth'
        })
      }
      setNotice(`定位到第 ${nextIndex + 1}/${list.length} 处书写（再按 Enter 看更早一处）`)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [contextMenu, locateIndex, onClose])

  // 白板右键菜单：点击面板外部收起。
  useEffect(() => {
    if (!contextMenu) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.cw-reader-context-menu')) setContextMenu(null)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [contextMenu])

  const selectedStrokes = useMemo(
    () => strokes.filter((stroke) => selectedIds.includes(stroke.id)),
    [strokes, selectedIds]
  )
  const selectedStrokeBox = useMemo(() => strokesBounds(selectedStrokes, 10), [selectedStrokes])

  const surfaceStyle = useMemo(
    () => ({ width: boardSize.w, height: boardSize.h }),
    [boardSize.w, boardSize.h]
  )

  const openContextMenuAt = (
    event: { clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void },
    point: FreeWritePoint
  ) => {
    event.preventDefault()
    event.stopPropagation()
    const hit = strokeAtClient(event.clientX, event.clientY)
    let ids = selectedIdsRef.current
    if (hit) {
      if (!ids.includes(hit.id)) {
        ids = [hit.id]
        setSelectedIds(ids)
      }
    } else if (ids.length > 0) {
      const bounds = strokesBounds(
        strokesRef.current.filter((stroke) => ids.includes(stroke.id)),
        12
      )
      const inside =
        !!bounds &&
        point.x >= bounds.x &&
        point.x <= bounds.x + bounds.w &&
        point.y >= bounds.y &&
        point.y <= bounds.y + bounds.h
      if (!inside) {
        ids = []
        setSelectedIds([])
      }
    }
    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      point,
      hasSelection: ids.length > 0,
      hasClipboard: !!getFreeWriteClipboard()
    })
  }

  const handleMenuCopy = () => {
    const ids = selectedIdsRef.current
    const copies = strokesRef.current
      .filter((stroke) => ids.includes(stroke.id))
      .map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point })) }))
    setContextMenu(null)
    if (copies.length === 0) return
    setFreeWriteClipboard({ source: 'whiteboard', strokes: copies })
    setNotice(copies.length > 1 ? `已复制 ${copies.length} 笔笔迹` : '已复制选中笔迹')
  }

  const handleMenuPaste = () => {
    const ctx = contextMenu
    setContextMenu(null)
    const source = getFreeWriteClipboard()
    if (!ctx || !source || source.strokes.length === 0) return
    const size = boardSizeRef.current
    let nextStrokes: FreeWriteStroke[]
    if (source.source === 'whiteboard') {
      const pointsList = relocateStrokeGroup(source.strokes, ctx.point, size)
      nextStrokes = source.strokes.map((stroke, index) => ({
        ...stroke,
        id: `stroke-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`,
        points: pointsList[index] ?? stroke.points.map((point) => ({ ...point }))
      }))
    } else {
      nextStrokes = fullStrokesToWhiteboard(source.strokes, {
        boardW: size.w,
        boardH: size.h,
        aspect: source.aspect,
        center: ctx.point,
        maxSpan: 0.4
      })
    }
    if (nextStrokes.length === 0) return
    setLocateIndex(null)
    updateStrokes((list) => [...list, ...nextStrokes])
    setSelectedIds(nextStrokes.map((stroke) => stroke.id))
    setNotice(
      source.source === 'whiteboard'
        ? '已粘贴笔迹'
        : `已从 PDF 粘贴 ${nextStrokes.length} 笔笔迹到白板`
    )
  }

  const handleMenuWritePdf = () => {
    const ctx = contextMenu
    setContextMenu(null)
    const ids = selectedIdsRef.current
    const selected = strokesRef.current.filter((stroke) => ids.includes(stroke.id))
    if (!ctx || selected.length === 0) return
    const pageNumber = Math.max(1, Math.round(page))
    const converted = whiteboardStrokesToFull(selected, {
      page: pageNumber,
      aspect: pageAspect,
      center: { x: 0.5, y: 0.5 }
    })
    if (converted.length === 0) return
    const current = loadFreeWrite(docKey).full ?? []
    saveFreeWritePart(docKey, 'full', [...current, ...converted])
    setSelectedIds([])
    setNotice(`已写入 PDF 第 ${pageNumber} 页（共 ${converted.length} 笔）`)
  }

  const handleMenuDelete = () => {
    const ids = selectedIdsRef.current
    setContextMenu(null)
    deleteStrokes(ids)
  }

  const panel = createPortal(
    <div
      className="cw-freewrite-panel"
      role="dialog"
      aria-label="自由写白板"
      style={{
        left: panelRect.left,
        top: panelRect.top,
        width: panelRect.width,
        height: panelRect.height
      }}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div
        className="cw-freewrite-head"
        title="按住拖动白板"
        onPointerDown={startPanelDrag}
      >
        <div className="cw-freewrite-title">
          <strong>白板 · 无限纸</strong>
          <span>{title?.trim() || '当前文献'}</span>
        </div>
        <div className="cw-freewrite-modes" role="group" aria-label="白板工具">
          <button
            type="button"
            className={tool === 'pen' ? 'active' : ''}
            data-freewrite-tool="pen"
            title="画笔：左键拖动书写"
            aria-pressed={tool === 'pen'}
            onClick={() => setTool('pen')}
          >
            画笔
          </button>
          <button
            type="button"
            className={tool === 'select' ? 'active' : ''}
            data-freewrite-tool="select"
            title="框选：左键拖动框选笔迹，右键操作"
            aria-pressed={tool === 'select'}
            onClick={() => {
              setTool('select')
              setSelectedIds([])
              setContextMenu(null)
            }}
          >
            框选
          </button>
          <button
            type="button"
            className={tool === 'pan' ? 'active' : ''}
            data-freewrite-tool="pan"
            title="拖动：左键按住空白处平移白板（空格 + 左键同样可用）"
            aria-pressed={tool === 'pan'}
            onClick={() => {
              setTool('pan')
              setSelectedIds([])
              setContextMenu(null)
            }}
          >
            拖动
          </button>
        </div>
        <div className="cw-freewrite-tools">
          <span className="cw-freewrite-colors" role="group" aria-label="笔颜色">
            {FREE_WRITE_COLORS.map((item) => (
              <button
                key={item}
                type="button"
                className={`cw-freewrite-color ${color === item && tool === 'pen' ? 'active' : ''}`}
                style={{ background: item }}
                title={`笔颜色 ${item}`}
                aria-label={`笔颜色 ${item}`}
                onClick={() => {
                  setColor(item)
                  setTool('pen')
                }}
              />
            ))}
          </span>
          <button
            type="button"
            className={`cw-freewrite-eraser ${eraser ? 'active' : ''}`}
            aria-pressed={eraser}
            title="橡皮擦：点击或划过笔迹即可擦除"
            onClick={() => {
              setTool((current) => (current === 'eraser' ? 'pen' : 'eraser'))
              setSelectedIds([])
              setContextMenu(null)
            }}
          >
            橡皮擦
          </button>
          <button type="button" className="cw-freewrite-clear" title="清空白板上的全部笔迹" onClick={clearCurrent}>
            清空
          </button>
          <button type="button" className="cw-freewrite-close" title="关闭白板（Esc）" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
      <div
        className={`cw-freewrite-board-scroll ${panning ? 'is-panning' : ''} ${
          tool === 'pan' ? 'is-pan' : ''
        }`}
        ref={boardScrollRef}
      >
        <svg
          ref={surfaceRef}
          className={`cw-freewrite-board ${eraser ? 'is-eraser' : ''} ${
            tool === 'pan' ? 'is-pan' : ''
          } ${panning ? 'is-panning' : ''} ${tool === 'select' ? 'is-select' : ''}`}
          width={boardSize.w}
          height={boardSize.h}
          style={surfaceStyle}
          onPointerDown={handlePointerDown}
          onContextMenu={(event) => {
            const point = boardPointAt(event.clientX, event.clientY)
            if (!point) return
            openContextMenuAt(event, point)
          }}
        >
          <defs>
            <pattern id="cw-freewrite-grid" width="32" height="32" patternUnits="userSpaceOnUse">
              <path d="M32 0H0V32" fill="none" stroke="#eceaf4" strokeWidth="1" />
            </pattern>
          </defs>
          <rect width={boardSize.w} height={boardSize.h} fill="#ffffff" />
          <rect width={boardSize.w} height={boardSize.h} fill="url(#cw-freewrite-grid)" pointerEvents="none" />
          <g>
            {strokes.map((stroke, index) => {
              const located = locateIndex === index
              const selected = selectedIds.includes(stroke.id)
              const path = strokePath(stroke.points)
              return (
                <g key={stroke.id} data-freewrite-stroke={stroke.id}>
                  {located && (
                    <path
                      d={path}
                      fill="none"
                      stroke="#7c5cd6"
                      strokeWidth={stroke.width + 7}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                      opacity={0.28}
                      pointerEvents="none"
                    />
                  )}
                  {selected && (
                    <path
                      d={path}
                      fill="none"
                      stroke="#5b8def"
                      strokeWidth={stroke.width + 7}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                      opacity={0.32}
                      pointerEvents="none"
                    />
                  )}
                  <path
                    d={path}
                    fill="none"
                    stroke={stroke.color}
                    strokeWidth={stroke.width}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                    opacity={0.96}
                    pointerEvents="none"
                  />
                </g>
              )
            })}
            {selectedStrokes.length > 0 && selectedStrokeBox && (
              <g
                className="cw-freewrite-stroke-selection"
                data-freewrite-selection={selectedIds.join(',')}
              >
                <rect
                  className="cw-freewrite-stroke-frame"
                  x={selectedStrokeBox.x}
                  y={selectedStrokeBox.y}
                  width={selectedStrokeBox.w}
                  height={selectedStrokeBox.h}
                  pointerEvents="none"
                />
              </g>
            )}
            {marquee && (
              <rect
                className="cw-freewrite-marquee"
                x={marquee.x}
                y={marquee.y}
                width={marquee.w}
                height={marquee.h}
                pointerEvents="none"
              />
            )}
          </g>
        </svg>
      </div>
      <div className="cw-freewrite-foot">
        <span>无限纸：框选后右键复制 / 粘贴 / 写入 PDF / 删除；拖动或空格 + 左键平移</span>
        <span className="cw-freewrite-hint">Enter 定位上次书写位置</span>
        {notice && <span className="cw-freewrite-notice">{notice}</span>}
      </div>
      <div
        className="cw-freewrite-resize"
        title="拖动调整白板大小"
        onPointerDown={startPanelResize}
      />
    </div>,
    document.body
  )

  return (
    <>
      {panel}
      {contextMenu &&
        createPortal(
          <div
            className="cw-reader-context-menu cw-freewrite-context-menu"
            role="menu"
            aria-label="白板笔迹快捷菜单"
            data-context-menu={contextMenu.hasSelection ? 'stroke' : 'page'}
            style={{
              left: Math.min(
                (typeof window === 'undefined' ? 1280 : window.innerWidth) - 196,
                Math.max(8, contextMenu.x)
              ),
              top: Math.min(
                (typeof window === 'undefined' ? 800 : window.innerHeight) - 220,
                Math.max(8, contextMenu.y)
              )
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
          >
            <button
              type="button"
              role="menuitem"
              className="cw-reader-context-item"
              data-action="copy"
              disabled={!contextMenu.hasSelection}
              onClick={handleMenuCopy}
            >
              复制
            </button>
            <button
              type="button"
              role="menuitem"
              className="cw-reader-context-item"
              data-action="paste"
              disabled={!contextMenu.hasClipboard}
              onClick={handleMenuPaste}
            >
              粘贴
            </button>
            <button
              type="button"
              role="menuitem"
              className="cw-reader-context-item"
              data-action="write-pdf"
              disabled={!contextMenu.hasSelection}
              title="把选中的白板笔迹写入当前 PDF 页"
              onClick={handleMenuWritePdf}
            >
              写入 PDF
            </button>
            <button
              type="button"
              role="menuitem"
              className="cw-reader-context-item is-danger"
              data-action="delete"
              disabled={!contextMenu.hasSelection}
              onClick={handleMenuDelete}
            >
              删除
            </button>
          </div>,
          document.body
        )}
    </>
  )
}
