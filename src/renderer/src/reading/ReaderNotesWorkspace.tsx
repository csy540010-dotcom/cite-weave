/**
 * 阅读思维导图工作区（大纲 + 导图 + 模板）：
 * - 「大纲」是连续的文本编辑模式：每条一个要点，回车拆分新建、Shift+Enter 行内换行、
 *   Tab / Shift+Tab 调整层级、行首退格合并上一条、上下方向键跨条移动、粘贴多行自动成层级；
 * - 「思维导图」视图与大纲共享同一份层级数据（parentId），可随时切换、相互转换；
 * - 思维导图节点可自由拖动并持久化坐标，也可一键恢复自动布局；
 * - 内置笔记模板选择区域；作为阅读器左侧栏与文献库全屏笔记编辑器复用。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
  type MouseEvent as ReactMouseEvent
} from 'react'
import { createPortal } from 'react-dom'
import {
  READER_NOTES_CHANGED_EVENT,
  buildTemplateNotes,
  loadReaderNotes,
  makeReaderNote,
  notifyReaderNotesChanged,
  saveReaderNotes,
  type ReaderNote,
  type ReaderNoteTemplate
} from './readerNotes'
import {
  loadFavoriteTemplates,
  subscribeNoteTemplates,
  unfavoriteTemplate
} from './noteTemplates'
import {
  looksLikeMarkdownOutline,
  outlineFromMarkdown,
  outlineToIndentedText,
  stripMarkdownInline
} from './outlineOrganizer'
import AnnotationsPanel from './ReaderAnnotationsPanel'
import { UiIcon } from '../components/UiIcon'
import {
  READER_ANNOTATIONS_CHANGED_EVENT,
  deleteReaderAnnotation,
  loadReaderAnnotations,
  requestLocateReaderAnnotation,
  updateReaderAnnotation,
  type ReaderAnnotation,
  type ReaderAnnotationPatch
} from './readerAnnotations'

type NotesView = 'outline' | 'mindmap' | 'template'

/**
 * 侧栏与全屏可能同时挂载两个笔记工作区；用一个模块级标记记录最近交互的那个，
 * 让撤销/重做等全局快捷键只由当前工作区响应，避免重复执行或焦点落在 body 时全部失效。
 */
let lastActiveWorkspace: HTMLDivElement | null = null
/** 同 lastActiveWorkspace：侧栏与全屏可能同时有两个导图，方向键 / Delete 只给最后交互的那个。 */
let lastActiveMindMap: HTMLDivElement | null = null

/** Ctrl/Cmd+A 在编辑态全选当前文本；交给浏览器原生行为不够稳定，显式处理。 */
function selectAllOnShortcut(event: ReactKeyboardEvent<HTMLTextAreaElement | HTMLInputElement>): void {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
    event.preventDefault()
    event.currentTarget.select()
  }
}

/** 只读文本域虽然会拿到焦点，但不应被当成「正在编辑」，否则 Delete / 方向键快捷键会失效。 */
function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  const editable = element?.closest?.('input,textarea,select,[contenteditable="true"]') as HTMLElement | null
  if (!editable) return false
  if (editable instanceof HTMLTextAreaElement && editable.readOnly) return false
  if (editable instanceof HTMLInputElement && editable.readOnly) return false
  return true
}

type TreeItem = {
  note: ReaderNote
  depth: number
  children: TreeItem[]
}

type WorkspaceProps = {
  docKey: string
  page: number
  selectedText?: string
  rootTitle?: string
  variant?: 'sidebar' | 'fullscreen' | 'mindmap'
  initialView?: NotesView
  /** 在专属大窗口中打开思维导图（侧栏导图工具栏的「专属框」按钮） */
  onOpenMindMap?: () => void
  focusNoteId?: string | null
  onJumpToPage?: (page: number) => void
  /** 在全屏窗口中编辑大纲与思维导图（阅读器左侧栏入口） */
  onExpand?: () => void
  onClose?: () => void
}

function resolveParentId(note: ReaderNote, byId: Map<string, ReaderNote>): string | null {
  const parentId = note.parentId
  if (!parentId || parentId === note.id || !byId.has(parentId)) return null
  const seen = new Set<string>([note.id])
  let current: string | undefined = parentId
  while (current) {
    if (seen.has(current)) return null
    seen.add(current)
    const parent = byId.get(current)
    const next = parent?.parentId
    if (!next || next === current) break
    current = next
  }
  return parentId
}

function buildTree(notes: ReaderNote[]): TreeItem[] {
  const byId = new Map(notes.map((note) => [note.id, note]))
  const items = new Map<string, TreeItem>()
  const childLists = new Map<string, TreeItem[]>()
  const roots: TreeItem[] = []
  notes.forEach((note) => {
    const item: TreeItem = { note, depth: 0, children: [] }
    items.set(note.id, item)
    const parentId = resolveParentId(note, byId)
    if (parentId) {
      const list = childLists.get(parentId)
      if (list) list.push(item)
      else childLists.set(parentId, [item])
    } else {
      roots.push(item)
    }
  })
  items.forEach((item, id) => {
    item.children = childLists.get(id) ?? []
  })
  const assignDepth = (list: TreeItem[], depth: number) => {
    list.forEach((item) => {
      item.depth = depth
      assignDepth(item.children, depth + 1)
    })
  }
  assignDepth(roots, 0)
  return roots
}

function flattenTree(roots: TreeItem[]): TreeItem[] {
  const out: TreeItem[] = []
  const walk = (items: TreeItem[]) => {
    items.forEach((item) => {
      out.push(item)
      walk(item.children)
    })
  }
  walk(roots)
  return out
}

function subtreeNoteIds(item: TreeItem): string[] {
  const out: string[] = []
  const walk = (node: TreeItem) => {
    out.push(node.note.id)
    node.children.forEach(walk)
  }
  walk(item)
  return out
}



const MIND_NODE_W = 208
const MIND_ROOT_W = 176
const MIND_COL_GAP = 252
const MIND_V_GAP = 26
const MIND_COMPACT_NODE_W = 116
const MIND_COMPACT_ROOT_W = 100
const MIND_COMPACT_COL_GAP = 112
const MIND_COMPACT_V_GAP = 14
const ROOT_ID = '__root__'

type MindPos = { x: number; y: number; w: number; h: number }

type LayoutNode = {
  id: string
  text: string
  isRoot?: boolean
  children: LayoutNode[]
}

type MindLayout = {
  positions: Map<string, MindPos>
  edges: Array<{ from: string; to: string }>
  offsetX: number
  offsetY: number
}

function estimateMindNodeHeight(text: string, compact = false): number {
  // 逐段计算行数：显式换行（Enter）也算一行，保证多行文本不会被节点高度截断
  const charsPerLine = compact ? 9 : 14
  const segments = (text || '').split('\n')
  const lines = segments.reduce((sum, segment) => {
    return sum + Math.max(1, Math.ceil(segment.trim().length / charsPerLine))
  }, 0)
  return 48 + Math.max(1, Math.min(16, lines)) * 18
}

function computeMindLayout(
  notes: ReaderNote[],
  tree: TreeItem[],
  rootTitle: string,
  compact = false
): MindLayout {
  const nodeW = compact ? MIND_COMPACT_NODE_W : MIND_NODE_W
  const rootW = compact ? MIND_COMPACT_ROOT_W : MIND_ROOT_W
  const colGap = compact ? MIND_COMPACT_COL_GAP : MIND_COL_GAP
  const vGap = compact ? MIND_COMPACT_V_GAP : MIND_V_GAP
  const toLayout = (item: TreeItem): LayoutNode => ({
    id: item.note.id,
    text: item.note.text.trim() || item.note.quote?.trim() || '未命名',
    children: item.children.map(toLayout)
  })
  const root: LayoutNode = {
    id: ROOT_ID,
    text: rootTitle.trim() || '本文笔记',
    isRoot: true,
    children: tree.map(toLayout)
  }
  const sizeOf = (node: LayoutNode) =>
    node.isRoot
      ? { w: rootW, h: 46 }
      : { w: nodeW, h: estimateMindNodeHeight(node.text, compact) }
  const heightCache = new Map<string, number>()
  const subtreeHeight = (node: LayoutNode): number => {
    const cached = heightCache.get(node.id)
    if (cached !== undefined) return cached
    const own = sizeOf(node).h
    let height = own
    if (node.children.length > 0) {
      const childrenHeight =
        node.children.reduce((sum, child) => sum + subtreeHeight(child), 0) +
        vGap * (node.children.length - 1)
      height = Math.max(own, childrenHeight)
    }
    heightCache.set(node.id, height)
    return height
  }
  const positions = new Map<string, MindPos>()
  const place = (node: LayoutNode, depth: number, top: number) => {
    const size = sizeOf(node)
    const blockHeight = subtreeHeight(node)
    const x = 16 + depth * colGap
    if (node.children.length === 0) {
      const centerY = top + blockHeight / 2
      positions.set(node.id, { x, y: centerY - size.h / 2, w: size.w, h: size.h })
      return
    }
    const childrenTotal =
      node.children.reduce((sum, child) => sum + subtreeHeight(child), 0) +
      vGap * (node.children.length - 1)
    let cursor = top + Math.max(0, (blockHeight - childrenTotal) / 2)
    node.children.forEach((child) => {
      place(child, depth + 1, cursor)
      cursor += subtreeHeight(child) + vGap
    })
    const childPositions = node.children
      .map((child) => positions.get(child.id))
      .filter((pos): pos is MindPos => Boolean(pos))
    const first = childPositions[0]
    const last = childPositions[childPositions.length - 1]
    const centerY = first && last
      ? (first.y + first.h / 2 + last.y + last.h / 2) / 2
      : top + blockHeight / 2
    positions.set(node.id, { x, y: centerY - size.h / 2, w: size.w, h: size.h })
  }
  place(root, 0, 16)

  const edges: Array<{ from: string; to: string }> = []
  const collectEdges = (node: LayoutNode) => {
    node.children.forEach((child) => {
      edges.push({ from: node.id, to: child.id })
      collectEdges(child)
    })
  }
  collectEdges(root)

  // 手动拖动过的节点使用保存的坐标
  notes.forEach((note) => {
    if (!Number.isFinite(note.x) || !Number.isFinite(note.y)) return
    const pos = positions.get(note.id)
    if (!pos) return
    positions.set(note.id, { ...pos, x: Number(note.x), y: Number(note.y) })
  })

  let minX = Infinity
  let minY = Infinity
  positions.forEach((pos) => {
    minX = Math.min(minX, pos.x)
    minY = Math.min(minY, pos.y)
  })
  const edge = compact ? 12 : 24
  const offsetX = minX < edge ? edge - minX : 0
  const offsetY = minY < edge ? edge - minY : 0
  return { positions, edges, offsetX, offsetY }
}

type MindContextMenu = {
  x: number
  y: number
  noteId: string | null
  stageX: number
  stageY: number
}

function MindMapView({
  notes,
  docKey,
  rootTitle,
  onUpdateText,
  onUpdatePage,
  onAddChild,
  onRemove,
  onRemoveRoot,
  onReparent,
  onMoveNode,
  onJumpToPage,
  onResetLayout,
  onDuplicate,
  focusId,
  compact = false,
  onOpenMindMap,
  onAddAt
}: {
  notes: ReaderNote[]
  docKey: string
  rootTitle: string
  onUpdateText: (id: string, text: string) => void
  onUpdatePage: (id: string, page: number) => void
  onAddChild: (parentId: string) => void
  onRemove: (id: string) => void
  onRemoveRoot: () => void
  onReparent: (id: string, newParentId: string | null) => void
  onMoveNode: (id: string, x: number, y: number) => void
  onJumpToPage?: (page: number) => void
  onResetLayout: () => void
  onDuplicate: (id: string) => void
  focusId: string | null
  compact?: boolean
  onOpenMindMap?: () => void
  onAddAt?: (x: number, y: number) => void
}) {
  const tree = useMemo(() => buildTree(notes), [notes])
  const [livePos, setLivePos] = useState<{ id: string; x: number; y: number } | null>(null)
  const [pan, setPan] = useState({ x: 0, y: 0 })
  const [zoom, setZoom] = useState(1)
  const [linkDrag, setLinkDrag] = useState<{ fromId: string; x: number; y: number } | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [contextMenu, setContextMenu] = useState<MindContextMenu | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // 紫色根节点：可拖动、可双击改名；位置与标题按文档持久化
  const rootPosKey = `citeweave.mindmap.root-pos.${docKey}`
  const rootTitleKey = `citeweave.mindmap.root-title.${docKey}`
  const [rootPosOverride, setRootPosOverride] = useState<{ x: number; y: number } | null>(() => {
    try {
      const raw = localStorage.getItem(rootPosKey)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      return Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)
        ? { x: parsed.x, y: parsed.y }
        : null
    } catch {
      return null
    }
  })
  const [rootLabel, setRootLabel] = useState<string>(() => {
    try {
      return localStorage.getItem(rootTitleKey) || rootTitle
    } catch {
      return rootTitle
    }
  })
  const [rootEditing, setRootEditing] = useState(false)
  const rootInputRef = useRef<HTMLInputElement>(null)
  const layout = useMemo(
    () => computeMindLayout(notes, tree, rootLabel, compact),
    [notes, tree, rootLabel, compact]
  )
  const dragCleanupRef = useRef<(() => void) | null>(null)
  const linkCleanupRef = useRef<(() => void) | null>(null)
  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map())
  const viewportRef = useRef<HTMLDivElement>(null)
  const panRef = useRef(pan)
  const zoomRef = useRef(zoom)
  panRef.current = pan
  zoomRef.current = zoom

  const offsetX = layout.offsetX
  const offsetY = layout.offsetY

  const positions = useMemo(() => {
    const map = new Map(layout.positions)
    if (rootPosOverride) {
      const base = map.get(ROOT_ID)
      if (base) map.set(ROOT_ID, { ...base, x: rootPosOverride.x, y: rootPosOverride.y })
    }
    if (livePos) {
      const base = map.get(livePos.id)
      if (base) map.set(livePos.id, { ...base, x: livePos.x, y: livePos.y })
    }
    return map
  }, [layout, livePos, rootPosOverride])

  // 屏幕坐标 → 画布逻辑坐标（去掉平移与缩放）
  const toStage = useCallback((clientX: number, clientY: number) => {
    const rect = viewportRef.current?.getBoundingClientRect()
    const { x: px, y: py } = panRef.current
    const z = zoomRef.current
    const left = (rect?.left ?? 0) + px
    const top = (rect?.top ?? 0) + py
    return { x: (clientX - left) / z, y: (clientY - top) / z }
  }, [])

  // 用节点的实际屏幕矩形命中，自动适配平移 / 缩放 / 自动布局偏移。
  // 侧栏紧凑视图节点很小，必须落在中心区域才算重挂载，避免自由拖动时误触发排序。
  const hitNoteAt = useCallback((clientX: number, clientY: number, excludeId: string): string | null => {
    const insetRatio = compact ? 0.32 : 0.08
    for (const note of notes) {
      if (note.id === excludeId) continue
      const el = document.querySelector(`.cw-mindmap-node[data-note-id="${note.id}"]`)
      if (!el) continue
      const r = el.getBoundingClientRect()
      const insetX = r.width * insetRatio
      const insetY = r.height * insetRatio
      if (
        clientX >= r.left + insetX && clientX <= r.right - insetX &&
        clientY >= r.top + insetY && clientY <= r.bottom - insetY
      ) {
        return note.id
      }
    }
    return null
  }, [compact, notes])

  // Enter / 新建后聚焦并滚动到刚输入的节点，同时进入可编辑态
  useEffect(() => {
    if (!focusId) return
    setRenamingId(focusId)
    setSelectedId(focusId)
    const input = inputRefs.current.get(focusId)
    if (input) {
      input.focus()
      const length = input.value.length
      try { input.setSelectionRange(length, length) } catch { /* ignore */ }
      input.scrollIntoView({ block: 'center', inline: 'center' })
    }
  }, [focusId, notes.length])

  useEffect(() => () => {
    dragCleanupRef.current?.()
    linkCleanupRef.current?.()
    dragCleanupRef.current = null
    linkCleanupRef.current = null
  }, [])

  // 空白处拖动平移整张画布（全局拖动）
  const startPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('.cw-mindmap-node, .cw-mindmap-context')) return
    setContextMenu(null)
    setSelectedId(null)
    event.preventDefault()
    const startX = event.clientX
    const startY = event.clientY
    const baseX = panRef.current.x
    const baseY = panRef.current.y
    const onMove = (ev: PointerEvent) => setPan({
      x: baseX + ev.clientX - startX,
      y: baseY + ev.clientY - startY
    })
    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  // 滚轮 / Ctrl+滚轮缩放，以指针位置为中心
  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    event.preventDefault()
    const rect = viewportRef.current?.getBoundingClientRect()
    if (!rect) return
    const pointerX = event.clientX - rect.left
    const pointerY = event.clientY - rect.top
    setZoom((current) => {
      const direction = event.deltaY < 0 ? 1 : -1
      const next = Math.min(2.5, Math.max(minZoom, Number((current + direction * 0.08).toFixed(3))))
      if (next === current) return current
      // 保持指针下的内容点位置不变
      const ratio = next / current
      setPan((prev) => ({
        x: pointerX - (pointerX - prev.x) * ratio,
        y: pointerY - (pointerY - prev.y) * ratio
      }))
      return next
    })
  }

  // 节点拖动（移动坐标）；落在另一个节点上时交给 onReparent 排序 / 挂载
  const startDrag = (
    event: ReactPointerEvent<HTMLDivElement>,
    note: ReaderNote,
    rawPos: MindPos
  ) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    // 只有按钮 / 页码输入 / 连线把手不触发拖动；文本区默认只读，点它也能拖动整个框
    if (target?.closest('button,input,select,.cw-mindmap-link')) return
    // 关键：不要在 pointerdown 上 preventDefault，否则浏览器不会合成 dblclick，
    // 双击进入编辑态就失效（合成事件的验收脚本发现不了这个坑）。
    // 拖动时的文本选择由 CSS user-select:none 处理。
    event.stopPropagation()
    setContextMenu(null)
    setRenamingId(null)
    setSelectedId(note.id)
    dragCleanupRef.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const baseX = rawPos.x
    const baseY = rawPos.y
    const z = zoomRef.current
    let moved = false
    let hitId: string | null = null
    setLivePos({ id: note.id, x: baseX, y: baseY })
    const onMove = (ev: PointerEvent) => {
      const nx = Math.round(baseX + (ev.clientX - startX) / z)
      const ny = Math.round(baseY + (ev.clientY - startY) / z)
      if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) moved = true
      setLivePos({ id: note.id, x: nx, y: ny })
      hitId = hitNoteAt(ev.clientX, ev.clientY, note.id)
      setDropTarget(hitId)
    }
    const finish = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      dragCleanupRef.current = null
      const nx = Math.round(baseX + (ev.clientX - startX) / z)
      const ny = Math.round(baseY + (ev.clientY - startY) / z)
      setLivePos(null)
      setDropTarget(null)
      if (moved) {
        if (hitId && hitId !== note.id) onReparent(note.id, hitId)
        else onMoveNode(note.id, nx, ny)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      setLivePos(null)
      setDropTarget(null)
    }
  }

  // 紫色根节点拖动（与子节点共用交互；位置持久化到 localStorage）
  const startRootDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    // 编辑输入框与右键菜单不触发拖动
    if (target?.closest('input,button')) return
    event.stopPropagation()
    setContextMenu(null)
    setSelectedId(null)
    dragCleanupRef.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const basePos = positions.get(ROOT_ID)
    if (!basePos) return
    const baseX = rootPosOverride?.x ?? basePos.x
    const baseY = rootPosOverride?.y ?? basePos.y
    const z = zoomRef.current
    let moved = false
    setLivePos({ id: ROOT_ID, x: baseX, y: baseY })
    const onMove = (ev: PointerEvent) => {
      const nx = Math.round(baseX + (ev.clientX - startX) / z)
      const ny = Math.round(baseY + (ev.clientY - startY) / z)
      if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) moved = true
      setLivePos({ id: ROOT_ID, x: nx, y: ny })
    }
    const finish = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      dragCleanupRef.current = null
      setLivePos(null)
      if (moved) {
        const nx = Math.round(baseX + (ev.clientX - startX) / z)
        const ny = Math.round(baseY + (ev.clientY - startY) / z)
        setRootPosOverride({ x: nx, y: ny })
        try {
          localStorage.setItem(rootPosKey, JSON.stringify({ x: nx, y: ny }))
        } catch { /* ignore */ }
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      setLivePos(null)
    }
  }

  // 根节点双击改名：Enter 确定、Esc 取消，写入 localStorage
  const commitRootLabel = () => {
    const next = rootLabel.trim() || '本文笔记'
    setRootLabel(next)
    try {
      localStorage.setItem(rootTitleKey, next)
    } catch { /* ignore */ }
    setRootEditing(false)
  }

  // 从连线把手拖出，落到空白处新建子节点，落到节点上则挂载为该节点的子项
  const startLink = (event: ReactPointerEvent<HTMLElement>, note: ReaderNote) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    setContextMenu(null)
    linkCleanupRef.current?.()
    const pos = positions.get(note.id)
    if (!pos) return
    let hitId: string | null = null
    let dropStage = { x: pos.x + pos.w, y: pos.y + pos.h / 2 }
    setLinkDrag({ fromId: note.id, x: dropStage.x, y: dropStage.y })
    const onMove = (ev: PointerEvent) => {
      dropStage = toStage(ev.clientX, ev.clientY)
      hitId = hitNoteAt(ev.clientX, ev.clientY, note.id)
      setLinkDrag({ fromId: note.id, x: dropStage.x, y: dropStage.y })
      setDropTarget(hitId)
    }
    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      linkCleanupRef.current = null
      setLinkDrag(null)
      setDropTarget(null)
      if (hitId && hitId !== note.id) onReparent(hitId, note.id)
      else onAddChild(note.id)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    linkCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      setLinkDrag(null)
      setDropTarget(null)
    }
  }

  const openContextMenu = (event: ReactMouseEvent, note: ReaderNote | null) => {
    event.preventDefault()
    event.stopPropagation()
    const stage = toStage(event.clientX, event.clientY)
    if (note) setSelectedId(note.id)
    setContextMenu({ x: event.clientX, y: event.clientY, noteId: note?.id ?? null, stageX: stage.x, stageY: stage.y })
  }

  let maxX = 0
  let maxY = 0
  positions.forEach((pos) => {
    maxX = Math.max(maxX, pos.x + pos.w + offsetX)
    maxY = Math.max(maxY, pos.y + pos.h + offsetY)
  })
  const stageWidth = Math.max(compact ? 260 : 360, maxX + (compact ? 24 : 80))
  const stageHeight = Math.max(compact ? 180 : 240, maxY + (compact ? 24 : 80))
  const minZoom = compact ? 0.2 : 0.35
  const fitToViewport = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const rect = viewport.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return
    const next = Math.min(
      1,
      Math.max(minZoom, Math.min((rect.width - 16) / stageWidth, (rect.height - 16) / stageHeight))
    )
    setZoom(Number(next.toFixed(3)))
    setPan({
      x: Math.max(0, (rect.width - stageWidth * next) / 2),
      y: Math.max(0, (rect.height - stageHeight * next) / 2)
    })
  }, [minZoom, stageHeight, stageWidth])
  const didSidebarFitRef = useRef(false)
  useEffect(() => {
    if (!compact || didSidebarFitRef.current) return
    const viewport = viewportRef.current
    if (!viewport || viewport.getBoundingClientRect().width < 2) return
    didSidebarFitRef.current = true
    fitToViewport()
  }, [compact, fitToViewport])
  const rootPos = positions.get(ROOT_ID)
  const hasManual = notes.some((note) => Number.isFinite(note.x) || Number.isFinite(note.y))

  const beginRename = (id: string) => {
    setRenamingId(id)
    setSelectedId(id)
    const input = inputRefs.current.get(id)
    if (input) {
      input.focus()
      const length = input.value.length
      try { input.setSelectionRange(0, length) } catch { /* ignore */ }
    }
  }

  const duplicateSelected = useCallback((id: string) => {
    onDuplicate(id)
    setSelectedId(id)
  }, [onDuplicate])

  // 常用快捷键：Delete / Backspace 删除选中框，方向键移动，Ctrl/Cmd+D 复制。
  // 编辑态由 textarea 自己处理，只读文本域拿到焦点时仍允许节点级快捷键。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const viewport = viewportRef.current
      if (!viewport) return
      const active = document.activeElement as HTMLElement | null
      const focusedHere = Boolean(active && viewport.contains(active))
      if (!focusedHere && lastActiveMindMap && lastActiveMindMap !== viewport) return
      if (!focusedHere && !lastActiveMindMap) return
      if (isEditableKeyboardTarget(active)) return

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
        if (!selectedId) return
        event.preventDefault()
        duplicateSelected(selectedId)
        return
      }
      if (event.key === 'Escape') {
        setContextMenu(null)
        setRenamingId(null)
        setSelectedId(null)
        return
      }
      if (event.key === 'Tab' && selectedId && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        onAddChild(selectedId)
        return
      }
      if (event.key === 'Enter' && selectedId && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault()
        const current = notes.find((note) => note.id === selectedId)
        onAddChild(current?.parentId ?? ROOT_ID)
        return
      }
      if (event.key === 'F2' && selectedId) {
        event.preventDefault()
        beginRename(selectedId)
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (!selectedId) return
        event.preventDefault()
        onRemove(selectedId)
        setSelectedId(null)
        return
      }
      const arrows: Record<string, [number, number]> = {
        ArrowLeft: [-1, 0],
        ArrowRight: [1, 0],
        ArrowUp: [0, -1],
        ArrowDown: [0, 1]
      }
      const delta = arrows[event.key]
      if (!delta || !selectedId) return
      const pos = positions.get(selectedId)
      if (!pos) return
      event.preventDefault()
      const step = event.shiftKey ? 24 : 8
      onMoveNode(selectedId, Math.round(pos.x + delta[0] * step), Math.round(pos.y + delta[1] * step))
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [beginRename, duplicateSelected, notes, onAddChild, onMoveNode, onRemove, positions, selectedId])

  // 删除后清掉失效选中，避免快捷键指向已消失的节点
  useEffect(() => {
    if (selectedId && !notes.some((note) => note.id === selectedId)) setSelectedId(null)
  }, [notes, selectedId])

  const linkFrom = linkDrag ? positions.get(linkDrag.fromId) : null
  const linkFromX = linkFrom ? linkFrom.x + linkFrom.w + offsetX : 0
  const linkFromY = linkFrom ? linkFrom.y + linkFrom.h / 2 + offsetY : 0

  return (
    <>
      <div className="cw-mindmap-toolbar">
        <button
          type="button"
          className="cw-mindmap-new cw-icon-btn"
          onClick={() => onAddChild(ROOT_ID)}
          title="新建节点"
          aria-label="新建节点"
        >
          <UiIcon name="plus" />
        </button>
        <button
          type="button"
          className="cw-mindmap-relayout cw-icon-btn"
          onClick={onResetLayout}
          disabled={!hasManual}
          title="自动布局（清除手动拖动位置，恢复树形布局）"
          aria-label="自动布局"
        >
          <UiIcon name="layout" />
        </button>
        {onOpenMindMap && (
          <button
            type="button"
            className="cw-mindmap-expand cw-icon-btn"
            onClick={onOpenMindMap}
            title="打开思维导图专属框（Ctrl/⌘+Shift+M）"
            aria-label="打开思维导图专属框"
          >
            <UiIcon name="expand" />
          </button>
        )}
        <div className="cw-mindmap-zoom" role="group" aria-label="画布缩放">
          <button type="button" title="缩小" aria-label="缩小" onClick={() => setZoom((z) => Math.max(minZoom, Number((z - 0.15).toFixed(3))))}>−</button>
          <span>{Math.round(zoom * 100)}%</span>
          <button type="button" title="放大" aria-label="放大" onClick={() => setZoom((z) => Math.min(2.5, Number((z + 0.15).toFixed(3))))}>＋</button>
          <button type="button" className="cw-mindmap-zoom-icon" title="适合视口" aria-label="适合视口" onClick={fitToViewport}><UiIcon name="fit" size={14} /></button>
          <button type="button" className="cw-mindmap-zoom-icon" title="重置视图（缩放与平移）" aria-label="重置视图" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }) }}><UiIcon name="reset" size={14} /></button>
        </div>
        <span className="cw-mindmap-tip">双击空白新建 · 双击节点编辑 · Tab 子节点 · Enter 同级 · F2 重命名 · 拖圆点连线 · 右键菜单 · Delete 删除 · 方向键移动</span>
      </div>
      <div
        className={`cw-mindmap-viewport ${compact ? 'is-compact' : ''}`}
        ref={viewportRef}
        onPointerDownCapture={() => { lastActiveMindMap = viewportRef.current }}
        onFocusCapture={() => { lastActiveMindMap = viewportRef.current }}
        onPointerDown={startPan}
        onWheel={handleWheel}
        onContextMenu={(event) => openContextMenu(event, null)}
        onDoubleClick={(event) => {
          const target = event.target as HTMLElement | null
          if (target?.closest('.cw-mindmap-node, .cw-mindmap-context, .cw-mindmap-link')) return
          if (!onAddAt) return
          const stage = toStage(event.clientX, event.clientY)
          const nodeW = compact ? MIND_COMPACT_NODE_W : MIND_NODE_W
          onAddAt(
            Math.round(stage.x - offsetX - nodeW / 2),
            Math.round(stage.y - offsetY - 28)
          )
        }}
      >
        <div
          className="cw-mindmap-stage"
          style={{
            width: stageWidth,
            height: stageHeight,
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`
          }}
        >
          <svg
            className="cw-mindmap-edges"
            width={stageWidth}
            height={stageHeight}
            aria-hidden="true"
          >
            {layout.edges.map((edge) => {
              const from = positions.get(edge.from)
              const to = positions.get(edge.to)
              if (!from || !to) return null
              const x1 = from.x + from.w + offsetX
              const y1 = from.y + from.h / 2 + offsetY
              const x2 = to.x + offsetX
              const y2 = to.y + to.h / 2 + offsetY
              const curve = Math.max(28, Math.abs(x2 - x1) * 0.45)
              return (
                <path
                  key={`${edge.from}-${edge.to}`}
                  d={`M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`}
                />
              )
            })}
            {linkDrag && (
              <path
                className="cw-mindmap-link-preview"
                d={`M ${linkFromX} ${linkFromY} C ${linkFromX + 40} ${linkFromY}, ${linkDrag.x + offsetX - 40} ${linkDrag.y + offsetY}, ${linkDrag.x + offsetX} ${linkDrag.y + offsetY}`}
              />
            )}
          </svg>
          {rootPos && (
            <div
              className={`cw-mindmap-node is-root ${dropTarget === ROOT_ID ? 'is-drop-target' : ''} ${livePos?.id === ROOT_ID ? 'is-dragging' : ''}`}
              style={{
                left: rootPos.x + offsetX,
                top: rootPos.y + offsetY,
                width: rootPos.w,
                height: rootPos.h
              }}
              title="拖动可移动，双击可改名"
              onPointerDown={startRootDrag}
              onDoubleClick={(event) => {
                event.stopPropagation()
                setRootEditing(true)
                window.setTimeout(() => {
                  rootInputRef.current?.focus()
                  rootInputRef.current?.select()
                }, 0)
              }}
              onContextMenu={(event) => openContextMenu(event, null)}
            >
              {rootEditing ? (
                <input
                  ref={rootInputRef}
                  className="cw-mindmap-root-input"
                  value={rootLabel}
                  aria-label="根节点标题"
                  onPointerDown={(event) => event.stopPropagation()}
                  onChange={(event) => setRootLabel(event.target.value)}
                  onBlur={commitRootLabel}
                  onKeyDown={(event) => {
                    selectAllOnShortcut(event)
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      commitRootLabel()
                    } else if (event.key === 'Escape') {
                      setRootEditing(false)
                      setRootLabel(rootTitle)
                    }
                  }}
                />
              ) : (
                <span className="cw-mindmap-root-title">{rootLabel || '本文笔记'}</span>
              )}
            </div>
          )}
          {notes.map((note) => {
            const pos = positions.get(note.id)
            if (!pos) return null
            const rawPos = layout.positions.get(note.id) ?? pos
            const dragging = livePos?.id === note.id
            return (
              <div
                key={note.id}
                className={[
                  'cw-mindmap-node',
                  note.source === 'ai' ? 'is-ai' : '',
                  dragging ? 'is-dragging' : '',
                  dropTarget === note.id ? 'is-drop-target' : '',
                  renamingId === note.id ? 'is-renaming' : '',
                  selectedId === note.id ? 'is-selected' : ''
                ].filter(Boolean).join(' ')}
                data-note-id={note.id}
                style={{
                  left: pos.x + offsetX,
                  top: pos.y + offsetY,
                  width: pos.w,
                  height: pos.h
                }}
                onPointerDown={(event) => startDrag(event, note, rawPos)}
                onDoubleClick={(event) => {
                  event.stopPropagation()
                  beginRename(note.id)
                }}
                onContextMenu={(event) => openContextMenu(event, note)}
              >
                <div className="cw-mindmap-node-head">
                  <span className="cw-mindmap-grip" title="按住拖动节点（拖到另一框上可调整层级）">⠿</span>
                  {onJumpToPage ? (
                    <button
                      type="button"
                      className="cw-mindmap-page"
                      title={`跳转到第 ${note.page} 页`}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        onJumpToPage(note.page)
                      }}
                    >
                      p.{note.page}
                    </button>
                  ) : (
                    <input
                      type="number"
                      min={1}
                      className="cw-mindmap-page-input"
                      value={note.page}
                      aria-label="页码"
                      onPointerDown={(event) => event.stopPropagation()}
                      onChange={(event) => onUpdatePage(note.id, Number(event.target.value) || 1)}
                    />
                  )}
                  {note.quote && (
                    <span className="cw-mindmap-quote-mark" title={note.quote}>
                      ❝
                    </span>
                  )}
                  <span className="cw-mindmap-node-actions">
                    <button
                      type="button"
                      className="cw-icon-btn"
                      title="编辑文字（F2 / 双击节点）"
                      aria-label="编辑节点文字"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        beginRename(note.id)
                      }}
                    >
                      <UiIcon name="edit" size={13} />
                    </button>
                    <button
                      type="button"
                      className="cw-icon-btn"
                      title="添加子节点（Tab）"
                      aria-label="添加子节点"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        onAddChild(note.id)
                      }}
                    >
                      <UiIcon name="plus" size={13} />
                    </button>
                    <button
                      type="button"
                      className="cw-icon-btn"
                      title="删除这个框（Delete）"
                      aria-label="删除节点"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation()
                        onRemove(note.id)
                      }}
                    >
                      <UiIcon name="x" size={13} />
                    </button>
                  </span>
                </div>
                <textarea
                  ref={(element) => {
                    if (element) inputRefs.current.set(note.id, element)
                    else inputRefs.current.delete(note.id)
                  }}
                  className="cw-mindmap-input"
                  value={note.text}
                  placeholder="输入节点内容…"
                  aria-label="思维导图节点内容"
                  readOnly={renamingId !== note.id}
                  onPointerDown={(event) => {
                    // 编辑态：允许选中文本，不触发拖动；非编辑态：让事件冒泡到节点以拖动整框
                    if (renamingId === note.id) event.stopPropagation()
                  }}
                  onChange={(event) => onUpdateText(note.id, event.target.value)}
                  onBlur={() => {
                    if (renamingId === note.id) setRenamingId(null)
                  }}
                  onKeyDown={(event) => {
                    selectAllOnShortcut(event)
                    // 编辑态：Enter = 确定（提交内容并退出编辑），Shift+Enter = 换行
                    if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                      if (event.shiftKey) {
                        // Shift+Enter 交给 textarea 默认行为换行
                        return
                      }
                      event.preventDefault()
                      setRenamingId(null)
                      event.currentTarget.blur()
                    }
                    if (event.key === 'Escape') {
                      setRenamingId(null)
                      event.currentTarget.blur()
                    }
                  }}
                />
                <span
                  className="cw-mindmap-link"
                  title="拖出连线新建子节点"
                  role="button"
                  aria-label="拖出连线新建子节点"
                  onPointerDown={(event) => startLink(event, note)}
                  onDoubleClick={(event) => event.stopPropagation()}
                />
              </div>
            )
          })}
        </div>
      </div>
      {contextMenu && createPortal(
        <div
          className="cw-mindmap-context"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onPointerDown={(event) => event.stopPropagation()}
          onContextMenu={(event) => event.preventDefault()}
        >
          {contextMenu.noteId ? (
            <>
              <button type="button" data-action="rename" onClick={() => {
                const id = contextMenu.noteId!
                setContextMenu(null)
                beginRename(id)
              }}>重命名</button>
              <button type="button" data-action="add-child" onClick={() => {
                onAddChild(contextMenu.noteId!)
                setContextMenu(null)
              }}>添加子节点</button>
              <button type="button" className="is-danger" data-action="delete-one" onClick={() => {
                onRemove(contextMenu.noteId!)
                setContextMenu(null)
              }}>删除这个框</button>
            </>
          ) : (
            <>
              <button type="button" data-action="add-root" onClick={() => {
                onAddChild(ROOT_ID)
                setContextMenu(null)
              }}>新建节点</button>
              <button type="button" className="is-danger" data-action="delete-all" onClick={() => {
                onRemoveRoot()
                setContextMenu(null)
              }}>删除整块（全部节点）</button>
            </>
          )}
        </div>,
        document.body
      )}
    </>
  )
}

export default function ReaderNotesWorkspace({
  docKey,
  page,
  selectedText = '',
  rootTitle = '本文笔记',
  variant = 'sidebar',
  initialView,
  focusNoteId = null,
  onJumpToPage,
  onExpand,
  onOpenMindMap,
  onClose
}: WorkspaceProps) {
  const clientIdRef = useRef(
    `notes-ws-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  )
  const viewStorageKey = `citeweave.reader.notes.view.${docKey}`
  const [view, setViewState] = useState<NotesView>(() => {
    if (variant === 'mindmap') return 'mindmap'
    if (initialView) return initialView
    try {
      const stored = localStorage.getItem(viewStorageKey)
      return stored === 'mindmap' || stored === 'template' ? stored : 'outline'
    } catch {
      return 'outline'
    }
  })
  const [notes, setNotes] = useState<ReaderNote[]>(() => loadReaderNotes(docKey))
  const notesRef = useRef(notes)
  notesRef.current = notes
  const [focusId, setFocusId] = useState<string | null>(focusNoteId)
  const [favoriteTemplates, setFavoriteTemplates] = useState<ReaderNoteTemplate[]>(() =>
    loadFavoriteTemplates()
  )
  const [notice, setNotice] = useState('')
  const noticeTimerRef = useRef<number | null>(null)
  const inputRefs = useRef<Map<string, HTMLTextAreaElement>>(new Map())
  /** 新建 / 拆分 / 合并条目后希望光标落到的位置；由聚焦副作用消费一次。 */
  const caretRef = useRef<{ id: string; pos: number } | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  const showNotice = useCallback((text: string) => {
    setNotice(text)
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 2200)
  }, [])

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    }
  }, [])

  // docKey 变化（同组件复用时）重新加载，并清空撤销历史（不跨文献）
  useEffect(() => {
    const fresh = loadReaderNotes(docKey)
    notesRef.current = fresh
    setNotes(fresh)
    setFocusId(focusNoteId)
    historyRef.current = { past: [], future: [], lastKey: '', lastAt: 0 }
  }, [docKey, focusNoteId])

  // 社区下载 / 取消收藏 / 上传模板后刷新收藏列表
  useEffect(() => {
    return subscribeNoteTemplates(() => setFavoriteTemplates(loadFavoriteTemplates()))
  }, [])

  // AI助手等外部来源修改笔记时刷新
  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string; origin?: string }>).detail
      if (detail?.docKey && detail.docKey !== docKey) return
      if (detail?.origin && detail.origin === clientIdRef.current) return
      const fresh = loadReaderNotes(docKey)
      notesRef.current = fresh
      setNotes(fresh)
    }
    window.addEventListener(READER_NOTES_CHANGED_EVENT, onChanged)
    return () => window.removeEventListener(READER_NOTES_CHANGED_EVENT, onChanged)
  }, [docKey])

  const setView = useCallback(
    (next: NotesView) => {
      setViewState(next)
      try {
        localStorage.setItem(viewStorageKey, next)
      } catch {
        /* ignore */
      }
    },
    [viewStorageKey]
  )

  // 撤销 / 重做历史：按 mergeKey 合并连续文本输入，避免每敲一个字就产生一条历史
  const historyRef = useRef<{
    past: ReaderNote[][]
    future: ReaderNote[][]
    lastKey: string
    lastAt: number
  }>({ past: [], future: [], lastKey: '', lastAt: 0 })

  const applyNext = useCallback(
    (
      next: ReaderNote[],
      options: { focus?: string | null; save?: boolean; history?: boolean; mergeKey?: string } = {}
    ) => {
      // 记录历史（撤销栈只保存变更前的快照）
      if (options.history !== false && options.save !== false) {
        const hist = historyRef.current
        const now = Date.now()
        const key = options.mergeKey ?? ''
        const mergeable = key !== '' && key === hist.lastKey && now - hist.lastAt < 800
        if (!mergeable) {
          hist.past.push(notesRef.current.map((note) => ({ ...note })))
          if (hist.past.length > 80) hist.past.shift()
        }
        hist.future = []
        hist.lastKey = key
        hist.lastAt = now
      }
      notesRef.current = next
      setNotes(next)
      if (options.save !== false) {
        saveReaderNotes(docKey, next)
        notifyReaderNotesChanged(docKey, clientIdRef.current)
      }
      if (options.focus !== undefined) setFocusId(options.focus)
    },
    [docKey]
  )

  // 撤销：回到上一快照；重做：前进到下一快照
  const undo = useCallback(() => {
    const hist = historyRef.current
    if (hist.past.length === 0) return
    const previous = hist.past.pop()!
    hist.future.push(notesRef.current.map((note) => ({ ...note })))
    hist.lastKey = ''
    hist.lastAt = 0
    applyNext(previous, { history: false })
    showNotice('已撤销')
  }, [applyNext, showNotice])

  const redo = useCallback(() => {
    const hist = historyRef.current
    if (hist.future.length === 0) return
    const next = hist.future.pop()!
    hist.past.push(notesRef.current.map((note) => ({ ...note })))
    hist.lastKey = ''
    hist.lastAt = 0
    applyNext(next, { history: false })
    showNotice('已重做')
  }, [applyNext, showNotice])

  // 常用快捷键：撤销 / 重做。
  // 焦点在正文/输入框时归本工作区；焦点落在 body（如刚拖动完节点）时，
  // 用 lastActiveWorkspace 区分侧栏与全屏双实例，保证总有一个且仅一个响应。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      const root = rootRef.current
      if (!root) return
      const active = document.activeElement as HTMLElement | null
      const focusedHere = active && root.contains(active)
      if (!focusedHere && lastActiveWorkspace && lastActiveWorkspace !== root) return
      if (!focusedHere && !lastActiveWorkspace) return
      if (!event.ctrlKey && !event.metaKey) return
      const key = event.key.toLowerCase()
      if (key === 'z' && !event.shiftKey) {
        event.preventDefault()
        undo()
      } else if ((key === 'z' && event.shiftKey) || key === 'y') {
        event.preventDefault()
        redo()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [undo, redo])

  const updateText = useCallback(
    (id: string, text: string) => {
      applyNext(
        notesRef.current.map((note) =>
          note.id === id ? { ...note, text, updatedAt: Date.now() } : note
        ),
        { mergeKey: `text:${id}` }
      )
    },
    [applyNext]
  )

  const updatePage = useCallback(
    (id: string, nextPage: number) => {
      const safePage = Math.max(1, Math.floor(Number(nextPage)) || 1)
      applyNext(
        notesRef.current.map((note) =>
          note.id === id ? { ...note, page: safePage, updatedAt: Date.now() } : note
        )
      )
    },
    [applyNext]
  )

  const addRootNote = useCallback(() => {
    const quote = selectedText.trim()
    const note = makeReaderNote({ page, quote: quote || undefined, parentId: null })
    caretRef.current = { id: note.id, pos: 0 }
    // 文本编辑模式下新条目追加在末尾，和回车新建的阅读顺序一致
    applyNext([...notesRef.current, note], { focus: note.id })
  }, [applyNext, page, selectedText])

  /** 思维导图双击空白：在点击位置直接新建一个顶层节点并进入编辑。 */
  const addNoteAt = useCallback(
    (x: number, y: number) => {
      const quote = selectedText.trim()
      const note = makeReaderNote({ page, quote: quote || undefined, parentId: null })
      note.x = Math.round(x)
      note.y = Math.round(y)
      caretRef.current = { id: note.id, pos: 0 }
      applyNext([...notesRef.current, note], { focus: note.id })
    },
    [applyNext, page, selectedText]
  )

  const addChild = useCallback(
    (parentId: string | null) => {
      if (parentId === ROOT_ID || parentId === null) {
        addRootNote()
        return
      }
      const current = notesRef.current
      const parent = current.find((note) => note.id === parentId)
      if (!parent) return
      const tree = buildTree(current)
      const flat = flattenTree(tree)
      const target = flat.find((item) => item.note.id === parentId)
      const childIds = target ? new Set(subtreeNoteIds(target)) : new Set([parentId])
      let insertAt = current.findIndex((note) => note.id === parentId)
      current.forEach((note, index) => {
        if (childIds.has(note.id)) insertAt = Math.max(insertAt, index)
      })
      const note = makeReaderNote({ page: parent.page, parentId })
      const next = [...current]
      next.splice(insertAt + 1, 0, note)
      applyNext(next, { focus: note.id })
    },
    [addRootNote, applyNext]
  )

  const removeNote = useCallback(
    (id: string) => {
      const current = notesRef.current
      const target = current.find((note) => note.id === id)
      if (!target) return
      const next = current
        .filter((note) => note.id !== id)
        .map((note) => {
          if (note.parentId !== id) return note
          const promoted: ReaderNote = { ...note, updatedAt: Date.now() }
          if (target.parentId) promoted.parentId = target.parentId
          else delete promoted.parentId
          return promoted
        })
      applyNext(next)
    },
    [applyNext]
  )

  const indentNote = useCallback(
    (id: string) => {
      const current = notesRef.current
      const flat = flattenTree(buildTree(current))
      const position = flat.findIndex((item) => item.note.id === id)
      if (position <= 0) return
      const currentItem = flat[position]
      let previous: TreeItem | null = null
      for (let index = position - 1; index >= 0; index -= 1) {
        const candidate = flat[index]
        if (candidate.depth === currentItem.depth) {
          previous = candidate
          break
        }
        if (candidate.depth < currentItem.depth) break
      }
      if (!previous) return
      const prevId = previous.note.id
      if (prevId === id) return
      applyNext(
        current.map((note) =>
          note.id === id ? { ...note, parentId: prevId, updatedAt: Date.now() } : note
        )
      )
    },
    [applyNext]
  )

  const outdentNote = useCallback(
    (id: string) => {
      const current = notesRef.current
      const note = current.find((item) => item.id === id)
      if (!note?.parentId) return
      const parent = current.find((item) => item.id === note.parentId)
      const nextParentId = parent?.parentId ?? null
      applyNext(
        current.map((item) => {
          if (item.id !== id) return item
          const updated: ReaderNote = { ...item, updatedAt: Date.now() }
          if (nextParentId) updated.parentId = nextParentId
          else delete updated.parentId
          return updated
        })
      )
    },
    [applyNext]
  )

  /** 回车拆分：光标前留在当前条目，光标后拆成紧随其后的同级新条目（与文本编辑器一致）。 */
  const splitNoteAt = useCallback(
    (note: ReaderNote, before: string, after: string) => {
      const current = notesRef.current
      const nextNote = makeReaderNote({
        page: note.page,
        parentId: note.parentId ?? null,
        text: after
      })
      const next = current.map((item) =>
        item.id === note.id ? { ...item, text: before, updatedAt: Date.now() } : item
      )
      const index = next.findIndex((item) => item.id === note.id)
      next.splice(index >= 0 ? index + 1 : next.length, 0, nextNote)
      caretRef.current = { id: nextNote.id, pos: 0 }
      applyNext(next, { focus: nextNote.id })
    },
    [applyNext]
  )

  /**
   * 光标在条目开头按退格：把当前条目（含其子项）合并进上一条可见条目，
   * 光标停在上一条原文末尾，行为接近幕布 / ima 的文本大纲。
   */
  const mergeIntoPrevious = useCallback(
    (note: ReaderNote): boolean => {
      const current = notesRef.current
      const flatNow = flattenTree(buildTree(current))
      const index = flatNow.findIndex((item) => item.note.id === note.id)
      if (index <= 0) return false
      const prev = flatNow[index - 1].note
      const joinPos = prev.text.length
      const next = current
        .filter((item) => item.id !== note.id)
        .map((item) => {
          if (item.id === prev.id) {
            const updated: ReaderNote = {
              ...item,
              text: item.text + note.text,
              updatedAt: Date.now()
            }
            if (!item.quote && note.quote) updated.quote = note.quote
            return updated
          }
          if (item.parentId === note.id) {
            return { ...item, parentId: prev.id, updatedAt: Date.now() }
          }
          return item
        })
      caretRef.current = { id: prev.id, pos: joinPos }
      applyNext(next, { focus: prev.id })
      return true
    },
    [applyNext]
  )

  /** 方向键跨条目移动：直接聚焦相邻条目并把光标放到同一列，保持连续编辑手感。 */
  const moveCaretToNeighbor = useCallback(
    (note: ReaderNote, direction: -1 | 1, column: number): boolean => {
      const flatNow = flattenTree(buildTree(notesRef.current))
      const index = flatNow.findIndex((item) => item.note.id === note.id)
      const target = flatNow[index + direction]
      if (!target) return false
      const input = inputRefs.current.get(target.note.id)
      if (!input) return false
      const pos = Math.max(0, Math.min(column, input.value.length))
      input.focus()
      try {
        input.setSelectionRange(pos, pos)
      } catch {
        /* ignore */
      }
      return true
    },
    []
  )

  /** 删除条目后把焦点交给上一条可见条目（光标落在末尾）。 */
  const removeNoteAndFocusPrevious = useCallback(
    (note: ReaderNote) => {
      const flatNow = flattenTree(buildTree(notesRef.current))
      const index = flatNow.findIndex((item) => item.note.id === note.id)
      const previous = index > 0 ? flatNow[index - 1].note : null
      removeNote(note.id)
      if (!previous) return
      const input = inputRefs.current.get(previous.id)
      if (input) {
        const end = (notesRef.current.find((item) => item.id === previous.id)?.text ?? '').length
        input.focus()
        try {
          input.setSelectionRange(end, end)
        } catch {
          /* ignore */
        }
      } else {
        caretRef.current = { id: previous.id, pos: previous.text.length }
        setFocusId(previous.id)
      }
    },
    [removeNote]
  )

  /** 点击条目空白 / 摘录时也能直接进入文字编辑（光标落到末尾）。 */
  const focusNoteInput = useCallback((id: string) => {
    const input = inputRefs.current.get(id)
    if (!input) return
    input.focus()
    const end = input.value.length
    try {
      input.setSelectionRange(end, end)
    } catch {
      /* ignore */
    }
  }, [])

  const moveNode = useCallback(
    (id: string, x: number, y: number) => {
      applyNext(
        notesRef.current.map((note) =>
          note.id === id ? { ...note, x, y, updatedAt: Date.now() } : note
        )
      )
    },
    [applyNext]
  )

  // Ctrl/Cmd+D：复制选中节点及其子树，保留层级并整体错开，便于继续拖动或编辑。
  const duplicateNote = useCallback(
    (id: string) => {
      const current = notesRef.current
      const tree = buildTree(current)
      const item = flattenTree(tree).find((entry) => entry.note.id === id)
      if (!item) return
      const ids = subtreeNoteIds(item)
      const idMap = new Map<string, string>()
      ids.forEach((oldId) => {
        idMap.set(oldId, makeReaderNote({ page: 1 }).id)
      })
      const baseTime = Date.now()
      const clones = ids.map((oldId, index) => {
        const source = current.find((note) => note.id === oldId)!
        const parentId = source.parentId && idMap.has(source.parentId)
          ? idMap.get(source.parentId)!
          : source.parentId
        const clone = makeReaderNote({
          page: source.page,
          quote: source.quote,
          text: source.text,
          source: source.source,
          parentId: parentId ?? null
        })
        clone.id = idMap.get(oldId)!
        clone.createdAt = baseTime + index
        clone.updatedAt = baseTime + index
        if (Number.isFinite(source.x)) clone.x = Number(source.x) + 28
        if (Number.isFinite(source.y)) clone.y = Number(source.y) + 28
        return clone
      })
      const lastIndex = Math.max(...ids.map((oldId) => current.findIndex((note) => note.id === oldId)))
      const next = [...current]
      next.splice(lastIndex + 1, 0, ...clones)
      applyNext(next, { focus: idMap.get(id) ?? null })
      showNotice(`已复制 ${clones.length} 个节点`)
    },
    [applyNext, showNotice]
  )

  // 删除整块（导图空白处右键）：清空该文献的全部笔记，大纲视图同步为空
  const removeRoot = useCallback(() => {
    if (notesRef.current.length === 0) return
    applyNext([])
    showNotice('已清空整块笔记')
  }, [applyNext, showNotice])

  // 拖拽排序 / 挂载：把 id 挂到 newParentId 下（newParentId 为 null 表示提升到顶层）。
  // 用 buildTree 找到 newParentId 的子树，防止把节点挂到自己的后代形成环。
  const reparentNote = useCallback(
    (id: string, newParentId: string | null) => {
      const current = notesRef.current
      const target = current.find((note) => note.id === id)
      if (!target || id === newParentId) return
      const tree = buildTree(current)
      const parentItem = newParentId
        ? flattenTree(tree).find((item) => item.note.id === newParentId)
        : null
      if (newParentId && !parentItem) return
      if (parentItem && subtreeNoteIds(parentItem).includes(id)) return
      const sameParent = (target.parentId ?? null) === (newParentId ?? null)
      if (sameParent) return
      const next = current.map((note) => {
        if (note.id !== id) return note
        const updated: ReaderNote = { ...note, updatedAt: Date.now() }
        if (newParentId) updated.parentId = newParentId
        else delete updated.parentId
        // 改变层级后清掉手动坐标，让自动布局接管，避免节点飞到旧位置
        delete updated.x
        delete updated.y
        return updated
      })
      applyNext(next, { focus: id })
    },
    [applyNext]
  )

  const resetLayout = useCallback(() => {
    applyNext(
      notesRef.current.map((note) => {
        if (!Number.isFinite(note.x) && !Number.isFinite(note.y)) return note
        const { x: _x, y: _y, ...rest } = note
        return { ...rest, updatedAt: Date.now() }
      })
    )
  }, [applyNext])

  const applyTemplate = useCallback(
    (template: ReaderNoteTemplate, mode: 'append' | 'replace') => {
      const created = buildTemplateNotes(template, {
        page,
        baseTime: Date.now(),
        parentId: null
      })
      const current = notesRef.current
      const next = mode === 'replace' ? created : [...current, ...created]
      applyNext(next, { focus: created[0]?.id ?? null })
      setView('outline')
      showNotice(
        mode === 'replace' ? `已应用「${template.name}」` : `已追加「${template.name}」`
      )
    },
    [applyNext, page, setView, showNotice]
  )

  const tree = useMemo(() => buildTree(notes), [notes])
  const flat = useMemo(() => flattenTree(tree), [tree])

  // 新建 / 拆分 / 合并笔记后聚焦对应输入框，并按需恢复光标位置
  useEffect(() => {
    if (!focusId || view !== 'outline') return
    const input = inputRefs.current.get(focusId)
    if (!input) return
    input.focus()
    const pending = caretRef.current
    let position = input.value.length
    if (pending && pending.id === focusId) {
      position = Math.max(0, Math.min(pending.pos, input.value.length))
      caretRef.current = null
    }
    try {
      input.setSelectionRange(position, position)
    } catch {
      /* ignore */
    }
  }, [focusId, notes.length, view])

  const outlineKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>, note: ReaderNote) => {
    selectAllOnShortcut(event)
    if (event.nativeEvent.isComposing) return
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'd') {
      event.preventDefault()
      duplicateNote(note.id)
      return
    }
    const input = event.currentTarget
    const selectionStart = input.selectionStart ?? 0
    const selectionEnd = input.selectionEnd ?? 0

    if (event.key === 'Enter') {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey) {
        // Ctrl/Cmd+Enter：为当前条目添加子项
        event.preventDefault()
        addChild(note.id)
        return
      }
      if (event.shiftKey) return // Shift+Enter：条目内换行
      event.preventDefault()
      splitNoteAt(note, input.value.slice(0, selectionStart), input.value.slice(selectionEnd))
      return
    }

    if (event.key === 'Tab') {
      event.preventDefault()
      if (event.shiftKey) outdentNote(note.id)
      else indentNote(note.id)
      return
    }

    if (event.key === 'Backspace' && selectionStart === selectionEnd && selectionStart === 0) {
      const hasChildren = notesRef.current.some((item) => item.parentId === note.id)
      if (!note.text && !note.quote && !hasChildren) {
        // 空条目：退格直接删掉并回到上一条
        event.preventDefault()
        removeNoteAndFocusPrevious(note)
        return
      }
      if (note.text) {
        // 有正文且光标在行首：合并进上一条（子项一并跟随）
        if (mergeIntoPrevious(note)) event.preventDefault()
        return
      }
      if (note.quote && !note.text) {
        // 仅剩摘录、没有正文：退格删除这一条，避免留下空壳
        event.preventDefault()
        removeNoteAndFocusPrevious(note)
      }
      return
    }

    if (
      (event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
      !event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      selectionStart === selectionEnd
    ) {
      const value = input.value
      if (event.key === 'ArrowUp') {
        // 仅当光标在第一行时才跳到上一条，否则保留条目内换行移动
        if (value.lastIndexOf('\n', selectionStart - 1) === -1) {
          if (moveCaretToNeighbor(note, -1, selectionStart)) event.preventDefault()
        }
      } else {
        // 仅当光标在最后一行时才跳到下一条
        if (value.indexOf('\n', selectionEnd) === -1) {
          const lineStart = value.lastIndexOf('\n', selectionEnd - 1) + 1
          if (moveCaretToNeighbor(note, 1, selectionEnd - lineStart)) event.preventDefault()
        }
      }
    }
  }

  /**
   * 粘贴多行文本：按缩进 / 列表符号解析成层级大纲（第一行并入当前条目），
   * 像 ima / 幕布一样可以把 AI 生成的提纲直接贴成大纲；
   * 含 Markdown 标题（#）或独立加粗小标题时先整理成层级，并去掉 ## / ** 等标记。
   */
  const outlinePaste = (event: ReactClipboardEvent<HTMLTextAreaElement>, note: ReaderNote) => {
    const raw = event.clipboardData?.getData('text/plain') ?? ''
    if (!raw || !/[\r\n]/.test(raw)) return
    const markdownTree = looksLikeMarkdownOutline(raw) ? outlineFromMarkdown(raw) : []
    const sourceText = markdownTree.length > 1 ? outlineToIndentedText(markdownTree) : raw
    const parsed: Array<{ indent: number; body: string }> = []
    for (const line of sourceText.replace(/\r\n?/g, '\n').split('\n')) {
      if (!line.trim()) continue
      const lead = line.match(/^[ \t]*/)?.[0] ?? ''
      const indent = lead.replace(/\t/g, '  ').length
      const body = stripMarkdownInline(
        line
          .slice(lead.length)
          .replace(/^#{1,6}\s+/, '')
          .replace(/^(?:[-*+•·]|\d+[.)、])\s+/, '')
          .trim()
      )
      if (body) parsed.push({ indent, body })
    }
    if (parsed.length <= 1) return

    event.preventDefault()
    const input = event.currentTarget
    const text = note.text
    const start = input.selectionStart ?? text.length
    const end = input.selectionEnd ?? text.length
    const current = notesRef.current
    const flatNow = flattenTree(buildTree(current))
    const currentItem = flatNow.find((item) => item.note.id === note.id)
    const baseDepth = currentItem?.depth ?? 0

    // 不同缩进宽度（2 空格 / 4 空格 / Tab）按档位映射成层级，避免写死缩进量
    const indents = [...new Set(parsed.map((line) => line.indent))].sort((a, b) => a - b)
    const baseIndent = parsed[0].indent
    const baseLevel = indents.indexOf(baseIndent)

    // 当前条目的祖先链：depth → 祖先 id（粘贴内容比当前条目更浅时使用）
    const ancestors = new Map<number, string>()
    let cursor: ReaderNote | undefined = note
    let depth = baseDepth
    while (cursor?.parentId && depth > 0) {
      const parent = current.find((item) => item.id === cursor!.parentId)
      if (!parent) break
      depth -= 1
      ancestors.set(depth, parent.id)
      cursor = parent
    }

    const mergedText = text.slice(0, start) + parsed[0].body + text.slice(end)
    const created: ReaderNote[] = []
    const lastAt = new Map<number, string>([[baseDepth, note.id]])
    for (const line of parsed.slice(1)) {
      const level = Math.max(0, baseDepth + (indents.indexOf(line.indent) - baseLevel))
      let parentId: string | null
      if (level > baseDepth) parentId = lastAt.get(level - 1) ?? note.id
      else if (level === baseDepth) parentId = note.parentId ?? null
      else parentId = ancestors.get(level) ?? null
      const child = makeReaderNote({ page: note.page, parentId, text: line.body })
      created.push(child)
      lastAt.set(level, child.id)
      for (const key of [...lastAt.keys()]) {
        if (key > level) lastAt.delete(key)
      }
    }

    const subtree = currentItem ? new Set(subtreeNoteIds(currentItem)) : new Set([note.id])
    let insertAt = current.findIndex((item) => item.id === note.id)
    current.forEach((item, index) => {
      if (subtree.has(item.id)) insertAt = Math.max(insertAt, index)
    })
    const next = current.map((item) =>
      item.id === note.id ? { ...item, text: mergedText, updatedAt: Date.now() } : item
    )
    next.splice(insertAt + 1, 0, ...created)
    const lastCreated = created[created.length - 1]
    caretRef.current = lastCreated
      ? { id: lastCreated.id, pos: lastCreated.text.length }
      : null
    applyNext(next, { focus: lastCreated?.id ?? note.id })
  }

  return (
    <div
      ref={rootRef}
      className={`cw-notes-workspace ${variant === 'fullscreen' ? 'is-fullscreen' : variant === 'mindmap' ? 'is-mindmap' : 'is-sidebar'}`}
      onPointerDownCapture={() => { lastActiveWorkspace = rootRef.current }}
      onFocusCapture={() => { lastActiveWorkspace = rootRef.current }}
    >
      {variant !== 'mindmap' && (
      <div className="cw-notes-head">
        <div className="cw-notes-tabs" role="tablist" aria-label="大纲与导图视图切换">
          <button
            type="button"
            role="tab"
            aria-selected={view === 'outline'}
            className={`cw-notes-tab ${view === 'outline' ? 'active' : ''}`}
            onClick={() => setView('outline')}
          >
            大纲
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'mindmap'}
            className={`cw-notes-tab ${view === 'mindmap' ? 'active' : ''}`}
            onClick={() => setView('mindmap')}
          >
            思维导图
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={view === 'template'}
            className={`cw-notes-tab ${view === 'template' ? 'active' : ''}`}
            onClick={() => setView('template')}
          >
            模板
          </button>
        </div>
        <div className="cw-notes-head-actions">
          {onExpand && (
            <button
              type="button"
              className="cw-notes-expand-btn"
              title="在全屏窗口中编辑大纲与思维导图"
              onClick={onExpand}
            >
              全屏
            </button>
          )}
          {onClose && (
            <button type="button" className="cw-notes-close-btn" onClick={onClose}>
              关闭
            </button>
          )}
        </div>
      </div>
      )}

      {notice && <div className="cw-notes-notice">{notice}</div>}

      {view === 'template' ? (
        <div className="cw-reader-side-body cw-notes-favorites">
          {favoriteTemplates.length === 0 ? (
            <div className="cw-reader-side-empty">
              <strong>还没有收藏模板</strong>
              <span>在「社区 → 笔记模板」下载后会自动收藏到这里。</span>
            </div>
          ) : (
            <div className="cw-notes-template-list" aria-label="收藏的模板">
              {favoriteTemplates.map((template) => (
                <div key={template.id} className="cw-notes-template-row">
                  <button
                    type="button"
                    className="cw-notes-template-name"
                    title="使用此模板"
                    onClick={() =>
                      applyTemplate(template, notes.length > 0 ? 'append' : 'replace')
                    }
                  >
                    {template.name}
                  </button>
                  {notes.length > 0 && (
                    <button
                      type="button"
                      className="cw-notes-template-icon"
                      title="替换现有笔记"
                      aria-label={`用${template.name}替换现有笔记`}
                      onClick={() => applyTemplate(template, 'replace')}
                    >
                      ↻
                    </button>
                  )}
                  <button
                    type="button"
                    className="cw-notes-template-icon"
                    title="取消收藏"
                    aria-label={`取消收藏${template.name}`}
                    onClick={() => unfavoriteTemplate(template.id)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : view === 'outline' ? (
        <div className="cw-notes-outline-frame">
          <div className="cw-outline-bar">
            <span className="cw-outline-bar-title">大纲</span>
            <span
              className="cw-outline-bar-tip"
              title="Enter 新建条目 · Shift+Enter 条目内换行 · Tab 缩进 · Shift+Tab 取消缩进 · Ctrl+Enter 子项 · 行首退格合并上一条 · 粘贴多行文本自动成大纲"
            >
              Enter 新建 · Tab 缩进 · Shift+Tab 取消缩进 · Ctrl+Enter 子项
            </span>
          </div>
          <div className="cw-reader-side-body cw-outline-editor">
            {flat.length === 0 ? (
              <button type="button" className="cw-outline-empty" onClick={addRootNote}>
                <strong>还没有大纲</strong>
                <span>点击这里开始写第一条想法，回车新建、Tab 缩进</span>
              </button>
            ) : (
              <>
                <div className="cw-outline-list" role="tree" aria-label="大纲内容">
                  {flat.map((item) => {
                    const { note, depth } = item
                    const level = Math.min(depth, 8)
                    return (
                      <div
                        key={note.id}
                        className={`cw-outline-row ${focusId === note.id ? 'is-focused' : ''}`}
                        data-note-id={note.id}
                        data-depth={level}
                        role="treeitem"
                        aria-level={level + 1}
                        style={{ paddingLeft: 8 + level * 18 }}
                        onClick={(event) => {
                          const target = event.target as HTMLElement
                          if (target.closest('textarea,button')) return
                          focusNoteInput(note.id)
                        }}
                      >
                        <span
                          className={`cw-outline-bullet ${item.children.length > 0 ? 'has-children' : ''}`}
                          aria-hidden="true"
                        />
                        <div className="cw-outline-body">
                          {note.quote && (
                            <blockquote className="cw-outline-quote" title={note.quote}>
                              {note.quote}
                            </blockquote>
                          )}
                          <textarea
                            ref={(element) => {
                              if (element) inputRefs.current.set(note.id, element)
                              else inputRefs.current.delete(note.id)
                            }}
                            className="cw-outline-text"
                            value={note.text}
                            rows={1}
                            placeholder={depth === 0 ? '输入想法，回车新建下一条…' : '继续输入…'}
                            aria-label="大纲条目内容"
                            spellCheck={false}
                            onChange={(event) => updateText(note.id, event.target.value)}
                            onKeyDown={(event) => outlineKeyDown(event, note)}
                            onPaste={(event) => outlinePaste(event, note)}
                            onBlur={() => {
                              if (note.text.trim() || note.quote) return
                              if (notesRef.current.some((child) => child.parentId === note.id)) return
                              removeNote(note.id)
                            }}
                          />
                        </div>
                        <span className="cw-outline-row-side">
                          {note.source === 'ai' && (
                            <span className="cw-outline-ai" title="AI 写入">
                              AI
                            </span>
                          )}
                          <span className="cw-outline-actions">
                            <button
                              type="button"
                              title="添加子项（Ctrl+Enter）"
                              aria-label="添加子项"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => addChild(note.id)}
                            >
                              ＋
                            </button>
                            <button
                              type="button"
                              title="删除这一条"
                              aria-label="删除这一条"
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => removeNote(note.id)}
                            >
                              ×
                            </button>
                          </span>
                        </span>
                      </div>
                    )
                  })}
                </div>
                <button type="button" className="cw-outline-tail" onClick={addRootNote}>
                  ＋ 继续添加
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="cw-notes-mindmap-wrap">
            <MindMapView
              notes={notes}
              docKey={docKey}
              rootTitle={rootTitle}
              onUpdateText={updateText}
              onUpdatePage={updatePage}
              onAddChild={addChild}
              onRemove={removeNote}
              onRemoveRoot={removeRoot}
              onReparent={reparentNote}
              onMoveNode={moveNode}
              onJumpToPage={onJumpToPage}
              onResetLayout={resetLayout}
              onDuplicate={duplicateNote}
              focusId={focusId}
              compact={variant === 'sidebar'}
              onOpenMindMap={onOpenMindMap}
              onAddAt={addNoteAt}
            />
        </div>
      )}
    </div>
  )
}

/**
 * 思维导图「专属框」：快捷键（Ctrl/⌘+Shift+M）或导图工具栏「专属框」按钮唤出的独立大窗口，
 * 只保留导图画布，方便在宽屏下整理节点；与侧栏 / 笔记弹窗实时共享同一份导图数据。
 */
export function ReaderMindMapModal({
  docKey,
  title,
  page = 1,
  onJumpToPage,
  onClose
}: {
  docKey: string
  title: string
  page?: number
  onJumpToPage?: (page: number) => void
  onClose: () => void
}) {
  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target instanceof HTMLElement ? event.target : document.activeElement
      if (target instanceof HTMLElement && target.closest('textarea,input,select,[contenteditable="true"]')) {
        return
      }
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  return createPortal(
    <div
      className="cw-mindmap-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="思维导图专属框"
    >
      <div className="cw-mindmap-modal-shell" data-doc-key={docKey}>
        <header className="cw-mindmap-modal-head">
          <div className="cw-mindmap-modal-title">
            <span className="cw-mindmap-modal-kicker">思维导图</span>
            <strong title={title}>{title || '未命名文献'}</strong>
          </div>
          <div className="cw-mindmap-modal-side">
            <span className="cw-mindmap-modal-hint">
              双击空白新建 · 双击节点编辑 · Tab 子节点 · Enter 同级 · F2 重命名 · Delete 删除
            </span>
            <button type="button" className="cw-mindmap-modal-close" onClick={onClose}>
              关闭
            </button>
          </div>
        </header>
        <div className="cw-mindmap-modal-body">
          <ReaderNotesWorkspace
            docKey={docKey}
            page={page}
            rootTitle={title || '本文笔记'}
            variant="mindmap"
            initialView="mindmap"
            onJumpToPage={onJumpToPage}
          />
        </div>
      </div>
    </div>,
    document.body
  )
}

/**
 * 统一「笔记」弹窗：从文献库条目下的笔记入口或阅读器侧栏的全屏按钮进入。
 * - 左侧「批注」：与阅读器左侧栏的批注面板完全同源（localStorage 按 docKey 保存，事件实时同步）；
 *   点击批注请求阅读器跳到对应页并选中，删除 / 置顶 / AI 批注编辑也即时回写侧栏。
 * - 右侧「思维导图 / 大纲」：复用 ReaderNotesWorkspace，与侧栏的思维导图面板共享同一份笔记数据。
 */
export function ReaderNotesFullscreen({
  docKey,
  title,
  page = 1,
  focusNoteId = null,
  onClose
}: {
  docKey: string
  title: string
  page?: number
  focusNoteId?: string | null
  onClose: () => void
}) {
  const [annotations, setAnnotations] = useState<ReaderAnnotation[]>(() =>
    loadReaderAnnotations(docKey)
  )
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null)
  const [currentPage, setCurrentPage] = useState(page)

  // 切换文献时重新读取该文献的批注。
  useEffect(() => {
    setAnnotations(loadReaderAnnotations(docKey))
    setActiveAnnotationId(null)
  }, [docKey])

  useEffect(() => {
    setCurrentPage(page)
  }, [page])

  // 与阅读器左侧栏联动：任一处修改批注后即时刷新弹窗内的批注列表。
  useEffect(() => {
    const onAnnotationsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string }>).detail
      if (detail?.docKey && detail.docKey !== docKey) return
      const loaded = loadReaderAnnotations(docKey)
      setAnnotations(loaded)
      setActiveAnnotationId((previous) =>
        previous && loaded.some((item) => item.id === previous) ? previous : null
      )
    }
    window.addEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onAnnotationsChanged)
    return () =>
      window.removeEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onAnnotationsChanged)
  }, [docKey])

  useEffect(() => {
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target as HTMLElement | null
      if (target?.closest('textarea,input,select,[contenteditable="true"]')) return
      onClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previous
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [onClose])

  /** 点击批注：高亮当前项，并让阅读器跳到对应页并选中该批注（未打开阅读器时忽略）。 */
  const handleSelectAnnotation = (id: string, targetPage: number) => {
    setActiveAnnotationId(id)
    setCurrentPage(targetPage)
    requestLocateReaderAnnotation({ docKey, id, page: targetPage })
  }

  const handleDeleteAnnotation = (id: string) => {
    const next = deleteReaderAnnotation(docKey, id)
    setAnnotations(next)
    setActiveAnnotationId((previous) => (previous === id ? null : previous))
  }

  const handleTogglePinAnnotation = (id: string) => {
    const target = loadReaderAnnotations(docKey).find((item) => item.id === id)
    if (!target) return
    const next = updateReaderAnnotation(docKey, id, { pinned: !target.pinned })
    setAnnotations(next)
  }

  const handleUpdateAnnotation = (id: string, patch: ReaderAnnotationPatch) => {
    const next = updateReaderAnnotation(docKey, id, patch)
    setAnnotations(next)
  }

  return createPortal(
    <div
      className="cw-notes-fullscreen-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="笔记"
    >
      <div className="cw-notes-fullscreen-shell" data-doc-key={docKey}>
        <header className="cw-notes-fullscreen-head">
          <div className="cw-notes-fullscreen-title">
            <span className="cw-notes-fullscreen-kicker">笔记</span>
            <strong title={title}>{title || '未命名文献'}</strong>
          </div>
          <div className="cw-notes-fullscreen-head-side">
            <span className="cw-notes-fullscreen-hint">批注与思维导图 / 大纲 · 与阅读器侧栏实时同步</span>
            <button type="button" className="cw-notes-fullscreen-close" onClick={onClose}>
              关闭
            </button>
          </div>
        </header>
        <div className="cw-notes-fullscreen-body">
          <aside className="cw-notes-fullscreen-anno" aria-label="批注">
            <AnnotationsPanel
              annotations={annotations}
              page={currentPage}
              activeId={activeAnnotationId}
              onSelectAnnotation={handleSelectAnnotation}
              onJumpToPage={() => undefined}
              onDeleteAnnotation={handleDeleteAnnotation}
              onTogglePinAnnotation={handleTogglePinAnnotation}
              onUpdateAnnotation={handleUpdateAnnotation}
            />
          </aside>
          <div className="cw-notes-fullscreen-main">
            <ReaderNotesWorkspace
              docKey={docKey}
              page={currentPage}
              rootTitle={title || '本文笔记'}
              variant="fullscreen"
              initialView={focusNoteId ? 'outline' : undefined}
              focusNoteId={focusNoteId}
            />
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
