/**
 * 「知识整理 · 随记」管理页：
 * - 复用文献库式文件管理：左侧 FileManagerSidebar（我的随记 / 分类文件夹 / 标签 / 收藏 / 回收站 / 搜索 / 退出）；
 * - 主区为列表式管理（搜索、排序、类型筛选、新建下拉：文本笔记 / 待办清单），支持拖拽到左侧分类；
 * - 点击条目或新建后进入普通笔记式内页：文本笔记写正文，待办清单为可勾选清单；自动保存并同步到浮窗 / 阅读器侧栏。
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import RichTextEditor from './RichTextEditor'
import QuickTodoEditor from './QuickTodoEditor'
import QuickNoteTagEditor from './QuickNoteTagEditor'
import { htmlToMarkdown, markdownOrTextToHtml } from './richText'
import type { QuickNotesWorkspaceApi } from './useQuickNotesWorkspace'
import {
  collectQuickNoteTags,
  createQuickNote,
  deleteQuickNote,
  makeTodoItem,
  mergeQuickNotes,
  quickNoteTargetLabel,
  restoreQuickNote,
  todoStats,
  updateQuickNote,
  type QuickNote,
  type QuickNoteKind,
  type QuickTodoItem
} from './quickNotes'
import './notes.css'
import './quickNotes.css'
import './quickNotesDesktop.css'

type SortKey = 'updatedAt' | 'createdAt' | 'title'
type TypeFilter = 'all' | 'text' | 'todo'
type Draft = {
  kind: QuickNoteKind
  title: string
  content: string
  todoItems: QuickTodoItem[]
  tags: string[]
  /** 随记库内的分类文件夹（与左侧文件管理栏一致，根目录为空数组）。 */
  collections: string[]
}

const DRAFT_ID = '__draft__'

type UndoAction =
  | { kind: 'trash' | 'restore' | 'delete'; note: QuickNote }
  | { kind: 'merge'; note: QuickNote; sources: QuickNote[] }

type Props = {
  workspace: QuickNotesWorkspaceApi
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
  /** 打开正文里的链接：文献链接 citeweave://… 或外部链接。 */
  onOpenLink?: (href: string) => void
}

function formatTime(value: number): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number): string => String(n).padStart(2, '0')
  const now = new Date()
  const sameYear = date.getFullYear() === now.getFullYear()
  const day = `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  return sameYear ? day : `${date.getFullYear()}-${day}`
}

export default function QuickNotesPage({
  workspace,
  leftSidebarCollapsed,
  onToggleLeftSidebar,
  onOpenLink
}: Props) {
  const {
    notes,
    visibleNotes,
    view,
    setView,
    collections
  } = workspace

  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('updatedAt')
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all')
  const [newMenuOpen, setNewMenuOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [todoInput, setTodoInput] = useState('')
  const [notice, setNotice] = useState('')
  /** 最近一次可撤销的删除 / 移入回收站 / 恢复 / 合并操作；Ctrl+Z 或点提示条里的「撤销」还原。 */
  const [undoAction, setUndoAction] = useState<UndoAction | null>(null)
  /** 行右键菜单：被右键的随记 id 与鼠标位置（clientX/clientY）。 */
  const [contextMenu, setContextMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  /** 合并随记对话框：以该随记为首条，与勾选的其它随记合并。 */
  const [mergeSourceId, setMergeSourceId] = useState<string | null>(null)
  const [mergePicked, setMergePicked] = useState<string[]>([])
  const [mergeQuery, setMergeQuery] = useState('')
  /** 正在用指针拖拽的随记行（整行可拖到左侧分类 / 随记库 / 回收站）。 */
  const [rowDrag, setRowDrag] = useState<{
    note: QuickNote
    count: number
    x: number
    y: number
    drop: { type: 'collection' | 'root' | 'trash'; name?: string } | null
  } | null>(null)
  const rowDragRef = useRef<{
    ids: string[]
    note: QuickNote
    startX: number
    startY: number
    active: boolean
    hoverEl: HTMLElement | null
  } | null>(null)
  const suppressRowClickRef = useRef(false)
  const noticeTimerRef = useRef<number | null>(null)
  /** 文本笔记的 Markdown 所见即所得编辑器内容（HTML）；落库前转回 Markdown，兼容浮窗与侧栏。 */
  const [editorHtml, setEditorHtml] = useState('')
  /**
   * 本次编辑会话里的待办列表（可含尚未填写的空行）：
   * 空行不落库，但需要留在界面上（回车连续新增 / 失焦自动移除），
   * 因此编辑待办时以这里的列表为准，落库由 applyTodoItems 过滤空行后完成。
   */
  const [localTodos, setLocalTodos] = useState<QuickTodoItem[] | null>(null)
  const loadedEditorRef = useRef<string | null>(null)
  const keepEditorRef = useRef<string | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const todoInputRef = useRef<HTMLInputElement>(null)

  const activeNote = useMemo(
    () => (editingId && editingId !== DRAFT_ID ? notes.find((note) => note.id === editingId) ?? null : null),
    [notes, editingId]
  )

  useEffect(() => {
    if (editingId && editingId !== DRAFT_ID && !notes.some((note) => note.id === editingId)) {
      setEditingId(null)
      setDraft(null)
      setLocalTodos(null)
    }
  }, [notes, editingId])

  // 打开 / 切换随记时把 Markdown 正文载入富文本编辑器；草稿首次落库不重载，避免光标跳动。
  useEffect(() => {
    if (!editingId) {
      loadedEditorRef.current = null
      return
    }
    if (keepEditorRef.current === editingId) {
      keepEditorRef.current = null
      loadedEditorRef.current = editingId
      return
    }
    loadedEditorRef.current = editingId
    if (editingId === DRAFT_ID) {
      setEditorHtml(draft ? markdownOrTextToHtml(draft.content) : '')
      return
    }
    const note = notes.find((item) => item.id === editingId)
    setEditorHtml(note ? markdownOrTextToHtml(note.content) : '')
  }, [editingId]) // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    let list = visibleNotes
    if (typeFilter !== 'all') list = list.filter((note) => note.kind === typeFilter)
    const keyword = query.trim().toLowerCase()
    if (keyword) {
      list = list.filter((note) =>
        [
          note.title,
          note.content,
          note.todoItems.map((item) => item.text).join('\n'),
          note.tags.join(' '),
          (note.collections ?? []).join(' '),
          quickNoteTargetLabel(note.target)
        ]
          .join('\n')
          .toLowerCase()
          .includes(keyword)
      )
    }
    return [...list].sort((a, b) => {
      if (view.kind !== 'trash') {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
        if (pinDiff !== 0) return pinDiff
      }
      if (sortKey === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      return sortKey === 'createdAt' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt
    })
  }, [visibleNotes, typeFilter, query, sortKey, view.kind])

  const todoSummary = useMemo(() => {
    let pending = 0
    let done = 0
    for (const note of visibleNotes) {
      if (note.kind !== 'todo') continue
      const stats = todoStats(note)
      pending += stats.pending
      done += stats.done
    }
    return { pending, done }
  }, [visibleNotes])

  const flash = (text: string, duration = 1800): void => {
    setNotice(text)
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), duration)
  }

  useEffect(
    () => () => {
      if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    },
    []
  )

  const undoLast = (): void => {
    if (!undoAction) return
    if (undoAction.kind === 'merge') {
      deleteQuickNote(undoAction.note.id)
      for (const source of undoAction.sources) updateQuickNote(source.id, { trashedAt: null })
      flash('已撤销合并：已还原原随记')
      setUndoAction(null)
      return
    }
    const { kind, note } = undoAction
    if (kind === 'trash') {
      updateQuickNote(note.id, { trashedAt: null })
      flash('已撤销：随记已恢复')
    } else if (kind === 'restore') {
      updateQuickNote(note.id, { trashedAt: Date.now() })
      flash('已撤销：随记已放回回收站')
    } else {
      restoreQuickNote(note)
      flash('已撤销：随记已放回回收站')
    }
    setUndoAction(null)
  }

  const undoRef = useRef(undoLast)
  undoRef.current = undoLast

  // 列表里按 Ctrl+Z 撤销上一步删除（在输入框 / 富文本里时保留原生文本撤销）。
  useEffect(() => {
    if (!undoAction) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key.toLowerCase() !== 'z') return
      const target = event.target as HTMLElement | null
      if (
        target &&
        target.closest(
          'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
        )
      ) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      undoRef.current()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [undoAction])

  const openNote = (id: string): void => {
    setContextMenu(null)
    setEditingId(id)
    setDraft(null)
    setLocalTodos(null)
    setTodoInput('')
  }

  const openNew = (kind: QuickNoteKind): void => {
    setNewMenuOpen(false)
    if (view.kind === 'trash') setView({ kind: 'all' })
    setEditingId(DRAFT_ID)
    setDraft({ kind, title: '', content: '', todoItems: [], tags: [], collections: [] })
    setLocalTodos(null)
    setTodoInput('')
    window.setTimeout(() => {
      if (kind === 'todo') todoInputRef.current?.focus()
      else titleRef.current?.focus()
    }, 60)
  }

  const closeEditor = (): void => {
    setEditingId(null)
    setDraft(null)
    setLocalTodos(null)
    setTodoInput('')
  }

  /** 草稿第一次有内容时落库，避免产生空随记。 */
  const saveDraft = (next: Draft): QuickNote | null => {
    const title = next.title.trim()
    const content = next.kind === 'text' ? next.content : ''
    const items = next.kind === 'todo' ? next.todoItems.filter((item) => item.text.trim()) : []
    if (!title && !content.trim() && items.length === 0) {
      setDraft(next)
      return null
    }
    const created = createQuickNote({
      kind: next.kind,
      title,
      content,
      todoItems: items,
      tags: next.tags,
      collections: next.collections,
      target: { kind: 'standalone' }
    })
    keepEditorRef.current = created.id
    setDraft(null)
    setEditingId(created.id)
    return created
  }

  const editing = activeNote || draft
  const editingKind: QuickNoteKind = activeNote ? activeNote.kind : draft?.kind ?? 'text'
  const titleValue = activeNote ? activeNote.title : draft?.title ?? ''
  /** 待办列表：编辑会话内以 localTodos 为准（可含未填写的空行），否则取随记里已保存的条目。 */
  const todoItems: QuickTodoItem[] =
    localTodos ?? (activeNote ? activeNote.todoItems : draft?.todoItems ?? [])
  const currentTags: string[] = activeNote ? activeNote.tags : draft?.tags ?? []
  const currentCollections: string[] = activeNote ? activeNote.collections ?? [] : draft?.collections ?? []
  const folderValue = currentCollections[0] ?? ''
  /** 全部随记里用过的标签：作为「点选添加」候选。 */
  const tagSuggestions = useMemo(() => collectQuickNoteTags(notes), [notes])

  const changeTitle = (value: string): void => {
    if (activeNote) updateQuickNote(activeNote.id, { title: value })
    else if (draft) saveDraft({ ...draft, title: value })
  }

  /** 富文本编辑器输出 HTML：本地保留编辑器 HTML 避免光标跳动，落库转成 Markdown。 */
  const changeContentHtml = (html: string): void => {
    setEditorHtml(html)
    const markdown = htmlToMarkdown(html)
    if (activeNote) updateQuickNote(activeNote.id, { content: markdown })
    else if (draft) saveDraft({ ...draft, content: markdown })
  }

  /** 保存范围：随记库根目录或随记库内的分类文件夹（单选）。 */
  const changeFolder = (name: string): void => {
    const nextCollections = name ? [name] : []
    if (activeNote) {
      updateQuickNote(activeNote.id, { collections: nextCollections, target: { kind: 'standalone' } })
    } else if (draft) {
      saveDraft({ ...draft, collections: nextCollections })
    }
  }

  /** 标签：输入回车 / 点「添加」/ 直接点下方候选标签即可；点击胶囊上的 × 移除。 */
  const changeTags = (next: string[]): void => {
    if (activeNote) updateQuickNote(activeNote.id, { tags: next })
    else if (draft) saveDraft({ ...draft, tags: next })
  }

  /**
   * 待办编辑区变更：界面保留完整列表（含尚未填写的空行），落库只写入有内容的条目，
   * 因此新增空行不会产生空待办记录，也不会把整条随记写坏。
   */
  const applyTodoItems = (nextItems: QuickTodoItem[]): void => {
    setLocalTodos(nextItems)
    const persistable = nextItems.filter((item) => item.text.trim())
    if (activeNote) {
      updateQuickNote(activeNote.id, { todoItems: persistable })
      return
    }
    if (draft) {
      if (persistable.length > 0) saveDraft({ ...draft, todoItems: persistable })
      else setDraft({ ...draft, todoItems: persistable })
    }
  }

  /** 列表末尾的添加行：回车 / 点「添加」后追加到末尾并保持输入框聚焦，可连续录入。 */
  const addTodoItem = (): void => {
    const text = todoInput.trim()
    if (!text) return
    applyTodoItems([...todoItems, makeTodoItem(text)])
    setTodoInput('')
    window.setTimeout(() => todoInputRef.current?.focus(), 30)
  }

  const togglePin = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { pinned: !activeNote.pinned })
  }

  /** 列表行快捷操作：移入回收站 / 恢复 / 彻底删除，均支持撤销（Ctrl+Z 或点提示条撤销）。 */
  const trashNote = (id: string): void => {
    const note = notes.find((item) => item.id === id)
    if (!note) return
    updateQuickNote(id, { trashedAt: Date.now() })
    setUndoAction({ kind: 'trash', note })
    flash('已移入回收站', 4200)
  }

  const restoreNote = (id: string): void => {
    const note = notes.find((item) => item.id === id)
    if (!note) return
    updateQuickNote(id, { trashedAt: null })
    setUndoAction({ kind: 'restore', note })
    flash('已恢复随记', 4200)
  }

  const deleteNote = (id: string): void => {
    const note = notes.find((item) => item.id === id)
    if (!note) return
    deleteQuickNote(id)
    setUndoAction({ kind: 'delete', note })
    flash('已彻底删除', 4200)
  }

  const trashActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: Date.now() })
    setUndoAction({ kind: 'trash', note: activeNote })
    flash('已移入回收站', 4200)
    setEditingId(null)
    setLocalTodos(null)
  }

  const restoreActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: null })
    setUndoAction({ kind: 'restore', note: activeNote })
    flash('已恢复随记', 4200)
    setEditingId(null)
    setLocalTodos(null)
  }

  const deleteActive = (): void => {
    if (!activeNote) return
    deleteQuickNote(activeNote.id)
    setUndoAction({ kind: 'delete', note: activeNote })
    flash('已彻底删除', 4200)
    setEditingId(null)
    setLocalTodos(null)
  }

  const openContextMenu = (event: ReactMouseEvent<HTMLDivElement>, id: string): void => {
    event.preventDefault()
    event.stopPropagation()
    setContextMenu({ id, x: event.clientX, y: event.clientY })
  }

  const closeMergeDialog = (): void => {
    setMergeSourceId(null)
    setMergePicked([])
    setMergeQuery('')
  }

  const openMergeDialog = (sourceId: string): void => {
    setContextMenu(null)
    setMergeSourceId(sourceId)
    setMergePicked([])
    setMergeQuery('')
  }

  const toggleMergePick = (id: string): void => {
    setMergePicked((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  /** 确认合并：源随记排第一，其余按列表顺序；原随记移入回收站，可 Ctrl+Z 撤销。 */
  const confirmMerge = (): void => {
    if (!mergeSourceId) return
    const others = notes
      .filter((note) => !note.trashedAt && note.id !== mergeSourceId && mergePicked.includes(note.id))
      .map((note) => note.id)
    if (others.length === 0) {
      flash('请至少勾选一条要一起合并的随记')
      return
    }
    const result = mergeQuickNotes([mergeSourceId, ...others])
    if (!result) {
      flash('合并失败，请重试')
      return
    }
    closeMergeDialog()
    setUndoAction({ kind: 'merge', note: result.note, sources: result.sources })
    flash(`已合并 ${result.sources.length} 条随记`, 4200)
  }

  // 右键菜单 / 合并对话框：按 Esc 关闭。
  useEffect(() => {
    if (!contextMenu && !mergeSourceId) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      if (mergeSourceId) closeMergeDialog()
      else setContextMenu(null)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [contextMenu, mergeSourceId])

  /** 行拖拽用的最新动作引用，避免拖拽过程中因状态更新反复重绑监听。 */
  const rowDragActionsRef = useRef({ workspace, flash, trashNote })
  rowDragActionsRef.current = { workspace, flash, trashNote }

  const startRowDrag = (event: ReactPointerEvent<HTMLDivElement>, note: QuickNote): void => {
    if (view.kind === 'trash' || event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, input, textarea, select, a')) return
    rowDragRef.current = {
      ids: [note.id],
      note,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      hoverEl: null
    }
  }

  // 整行自由拖拽：移动超过阈值后才开始拖，松手时按鼠标位置命中左侧分类 / 随记库根 / 回收站。
  useEffect(() => {
    type DropHit = { el: HTMLElement; type: 'collection' | 'root' | 'trash'; name?: string }
    const resolveDrop = (x: number, y: number): DropHit | null => {
      const el = document.elementFromPoint(x, y) as HTMLElement | null
      if (!el) return null
      const collection = el.closest<HTMLElement>('[data-fm-drop-collection]')
      if (collection) {
        return { el: collection, type: 'collection', name: collection.dataset.fmDropCollection || '' }
      }
      const root = el.closest<HTMLElement>('[data-fm-drop-root]')
      if (root) return { el: root, type: 'root' }
      const trash = el.closest<HTMLElement>('[data-fm-drop-trash]')
      if (trash) return { el: trash, type: 'trash' }
      return null
    }
    const onMove = (event: PointerEvent): void => {
      const pending = rowDragRef.current
      if (!pending) return
      if (!pending.active) {
        if (Math.hypot(event.clientX - pending.startX, event.clientY - pending.startY) < 6) return
        pending.active = true
        suppressRowClickRef.current = true
        document.body.classList.add('cw-wnotes-row-dragging')
      }
      if (event.cancelable) event.preventDefault()
      const hit = resolveDrop(event.clientX, event.clientY)
      if (pending.hoverEl && pending.hoverEl !== hit?.el) pending.hoverEl.classList.remove('cw-drag-over')
      if (hit?.el) hit.el.classList.add('cw-drag-over')
      pending.hoverEl = hit?.el ?? null
      setRowDrag({
        note: pending.note,
        count: pending.ids.length,
        x: event.clientX,
        y: event.clientY,
        drop: hit ? { type: hit.type, ...(hit.name ? { name: hit.name } : {}) } : null
      })
    }
    const finish = (event: PointerEvent, cancelled: boolean): void => {
      const pending = rowDragRef.current
      if (!pending) return
      rowDragRef.current = null
      if (pending.hoverEl) pending.hoverEl.classList.remove('cw-drag-over')
      document.body.classList.remove('cw-wnotes-row-dragging')
      if (!pending.active) return
      if (event.cancelable) event.preventDefault()
      const hit = cancelled ? null : resolveDrop(event.clientX, event.clientY)
      setRowDrag(null)
      window.setTimeout(() => {
        suppressRowClickRef.current = false
      }, 0)
      if (!hit) return
      const { workspace: ws, flash: show, trashNote: trashOne } = rowDragActionsRef.current
      if (hit.type === 'collection' && hit.name) {
        ws.assignCollection(pending.ids, hit.name)
        show(`已移到分类「${hit.name}」`)
      } else if (hit.type === 'root') {
        ws.assignCollection(pending.ids, null)
        show('已移出分类（移到随记库根目录）')
      } else if (hit.type === 'trash') {
        if (pending.ids.length === 1) {
          trashOne(pending.ids[0])
        } else {
          ws.trashNotes(pending.ids)
          show(`已将 ${pending.ids.length} 条随记移入回收站`)
        }
      }
    }
    const onUp = (event: PointerEvent): void => finish(event, false)
    const onCancel = (event: PointerEvent): void => finish(event, true)
    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
      document.body.classList.remove('cw-wnotes-row-dragging')
    }
  }, [])

  /** 底部提示条：可撤销操作时带「撤销」按钮（Ctrl+Z 同样有效）。 */
  const renderNotice = () =>
    notice ? (
      <div className="cw-notes-notice" role="status">
        <span>{notice}</span>
        {undoAction && (
          <button type="button" className="cw-notes-notice-undo" data-quicknotes-undo onClick={undoLast}>
            撤销
          </button>
        )}
      </div>
    ) : null

  // ===== 内页（普通笔记式编辑） =====
  if (editing) {
    return (
      <div className="cw-wnotes-page" data-quicknotes-page>
        <div className="cw-wnotes-editor" data-quicknotes-editor>
          <header className="cw-wnotes-editor-bar">
            <button type="button" className="cw-wnotes-back" data-quicknotes-back onClick={closeEditor}>
              ← 返回列表
            </button>
            <span className={`cw-wnotes-kind-chip ${editingKind === 'todo' ? 'is-todo' : 'is-text'}`}>
              {editingKind === 'todo' ? '待办清单' : '文本笔记'}
            </span>
            {activeNote ? (
              <span className="cw-wnotes-editor-time">自动保存 · 更新于 {formatTime(activeNote.updatedAt)}</span>
            ) : (
              <span className="cw-wnotes-editor-time">新随记 · 输入内容后自动保存</span>
            )}
            <span className="cw-notes-meta-spacer" />
            {activeNote && !activeNote.trashedAt && (
              <button type="button" className="cw-notes-meta-btn" onClick={togglePin}>
                {activeNote.pinned ? '★ 取消置顶' : '☆ 置顶'}
              </button>
            )}
            {activeNote &&
              (activeNote.trashedAt ? (
                <>
                  <button type="button" className="cw-notes-meta-btn" onClick={restoreActive}>
                    恢复
                  </button>
                  <button type="button" className="cw-notes-meta-btn is-danger" onClick={deleteActive}>
                    彻底删除
                  </button>
                </>
              ) : (
                <button type="button" className="cw-notes-meta-btn is-danger" onClick={trashActive}>
                  移入回收站
                </button>
              ))}
          </header>

          <div className="cw-wnotes-editor-scroll">
            <div className="cw-wnotes-editor-inner">
              {/* 标题、工具栏与正文同处一张圆角卡片：标题行 → 工具栏 → 正文 / 待办列表 */}
              <div className={`cw-wnotes-card is-${editingKind}`} data-quicknotes-card>
                <input
                  ref={titleRef}
                  className="cw-notes-title"
                  data-quicknotes-title
                  type="text"
                  value={titleValue}
                  placeholder="标题"
                  aria-label="随记标题"
                  onChange={(event) => changeTitle(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                    if (editingKind === 'todo') {
                      event.preventDefault()
                      todoInputRef.current?.focus()
                    }
                  }}
                />

                {editingKind === 'todo' ? (
                  <QuickTodoEditor
                    scope="page"
                    className="cw-todo--page"
                    items={todoItems}
                    onChange={applyTodoItems}
                    addValue={todoInput}
                    onAddValueChange={setTodoInput}
                    onAdd={addTodoItem}
                    addInputRef={todoInputRef}
                  />
                ) : (
                  <div className="cw-notes-md" data-quicknotes-content>
                    <RichTextEditor
                      value={editorHtml}
                      onChange={changeContentHtml}
                      placeholder="写点什么…支持 Markdown：输入 # 标题、- 列表、> 引用、**加粗**、代码块"
                      ariaLabel="随记内容"
                      onOpenLink={onOpenLink}
                    />
                  </div>
                )}
              </div>

              <div className="cw-wnotes-editor-meta">
                <label className="cw-wnotes-meta-field cw-wnotes-save-field">
                  <span>保存到</span>
                  <select
                    className="cw-wnotes-folder-select"
                    data-quicknotes-target
                    value={folderValue}
                    aria-label="保存到随记库文件夹"
                    onChange={(event) => changeFolder(event.target.value)}
                  >
                    <option value="">随记库（根目录）</option>
                    {collections.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="cw-wnotes-meta-field cw-wnotes-tags-field">
                  <span>标签</span>
                  <QuickNoteTagEditor
                    key={editingId ?? 'draft'}
                    tags={currentTags}
                    suggestions={tagSuggestions}
                    onChange={changeTags}
                    testPrefix="quicknotes"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
        {renderNotice()}
      </div>
    )
  }

  // ===== 列表管理页（文献库式） =====
  const isTrashView = view.kind === 'trash'

  return (
    <div className="cw-wnotes-page" data-quicknotes-page>
      <div className="lib-toolbar cw-wnotes-toolbar">
        <div className="lib-sidebar-switch-wrap">
          <button
            type="button"
            className={`lib-sidebar-switch ${leftSidebarCollapsed ? '' : 'active'}`}
            title={leftSidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
            aria-label={leftSidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
            onClick={() => onToggleLeftSidebar?.()}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
        </div>
        <div className="lib-search cw-wnotes-search">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索随记标题、正文、待办、标签…"
            aria-label="搜索随记"
          />
          {query && (
            <button type="button" className="lib-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
              ×
            </button>
          )}
        </div>
        <select
          className="cw-writer-sort"
          aria-label="类型筛选"
          value={typeFilter}
          onChange={(event) => setTypeFilter(event.target.value as TypeFilter)}
        >
          <option value="all">全部类型</option>
          <option value="text">文本笔记</option>
          <option value="todo">待办清单</option>
        </select>
        <select
          className="cw-writer-sort"
          aria-label="排序"
          value={sortKey}
          onChange={(event) => setSortKey(event.target.value as SortKey)}
        >
          <option value="updatedAt">最近更新</option>
          <option value="createdAt">最近创建</option>
          <option value="title">标题 A→Z</option>
        </select>
        <div className="lib-toolbar-spacer" />
        <span className="lib-count" data-quicknotes-count>
          {filtered.length} 条
          {typeFilter === 'todo' && (
            <span data-quicknotes-todo-summary> · 未完成 {todoSummary.pending} · 已完成 {todoSummary.done}</span>
          )}
        </span>
        <div className="cw-notes-new-wrap">
          <button
            type="button"
            className={`cw-notes-add-btn ${newMenuOpen ? 'is-open' : ''}`}
            data-quicknotes-new
            aria-haspopup="menu"
            aria-expanded={newMenuOpen}
            onClick={() => setNewMenuOpen((value) => !value)}
          >
            <svg className="cw-notes-new-plus" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M12 5v14M5 12h14" />
            </svg>
            <span>新建</span>
            <svg className="cw-notes-new-chevron" viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          {newMenuOpen && (
            <>
              <div className="cw-notes-menu-mask" onClick={() => setNewMenuOpen(false)} />
              <div className="cw-notes-new-menu" role="menu" aria-label="新建随记">
                <button
                  type="button"
                  role="menuitem"
                  className="cw-notes-new-item"
                  data-quicknotes-new-text
                  onClick={() => openNew('text')}
                >
                  <span className="cw-notes-new-ico is-text" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <path d="M5 4h14v16H5z" />
                      <path d="M8 8h8M8 12h8M8 16h5" />
                    </svg>
                  </span>
                  <span>
                    <strong>新建文本笔记</strong>
                    <em>写想法、摘录、段落笔记</em>
                  </span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="cw-notes-new-item"
                  data-quicknotes-new-todo
                  onClick={() => openNew('todo')}
                >
                  <span className="cw-notes-new-ico is-todo" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
                      <rect x="4" y="4" width="16" height="16" rx="3" />
                      <path d="m8 12 3 3 5-6" />
                    </svg>
                  </span>
                  <span>
                    <strong>新建待办清单</strong>
                    <em>勾选式任务，可统计完成进度</em>
                  </span>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="cw-wnotes-empty">
          <svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
            <path d="M5 3h10l4 4v14H5z" />
            <path d="M15 3v5h4" />
            <path d="M8 12h8M8 16h6" />
          </svg>
          <strong>
            {query.trim()
              ? '没有匹配的随记'
              : isTrashView
                ? '回收站是空的'
                : view.kind === 'favorite'
                  ? '还没有收藏的随记'
                  : view.kind === 'collection' || view.kind === 'tag'
                    ? '这个分类 / 标签下还没有随记'
                    : '还没有随记'}
          </strong>
          <span>
            {isTrashView || view.kind === 'favorite'
              ? '可在左侧切换其它视图查看。'
              : '点击右上角「＋ 新建」选择文本笔记或待办清单，也可以按 Ctrl+Alt+N 在软件外随时记下。'}
          </span>
          {!isTrashView && view.kind !== 'favorite' && (
            <button type="button" className="cw-notes-add-btn" onClick={() => openNew('text')}>
              <svg className="cw-notes-new-plus" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
                <path d="M12 5v14M5 12h14" />
              </svg>
              <span>新建文本笔记</span>
            </button>
          )}
        </div>
      ) : (
        <div className="cw-wnotes-table" role="table" aria-label="随记列表">
        <div className="cw-wnotes-table-body" role="rowgroup">
            {filtered.map((note) => (
              <div
                key={note.id}
                className={`cw-wnotes-row${rowDrag?.note.id === note.id ? ' is-dragging' : ''}`}
                role="row"
                tabIndex={0}
                data-quicknote-row={note.id}
                data-quicknote-kind={note.kind}
                title="单击打开 · 右键：置顶 / 合并 / 删除 · 按住拖到左侧分类"
                onContextMenu={(event) => openContextMenu(event, note.id)}
                onPointerDown={(event) => startRowDrag(event, note)}
                onClick={() => {
                  if (suppressRowClickRef.current) {
                    suppressRowClickRef.current = false
                    return
                  }
                  openNote(note.id)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    openNote(note.id)
                  } else if (event.key === 'Delete') {
                    event.preventDefault()
                    if (isTrashView) deleteNote(note.id)
                    else trashNote(note.id)
                  }
                }}
              >
                <span className="cw-wnotes-col-title">
                  {/* 整行按住即可拖动（移动超过 6px 才算拖动），把手只作提示 */}
                  {!isTrashView && (
                    <span
                      className="cw-wnotes-drag-handle"
                      title="按住拖动到左侧分类 / 随记库 / 回收站"
                      aria-hidden="true"
                      data-quicknote-drag={note.id}
                    >
                      <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                        <circle cx="9" cy="6" r="1.5" />
                        <circle cx="15" cy="6" r="1.5" />
                        <circle cx="9" cy="12" r="1.5" />
                        <circle cx="15" cy="12" r="1.5" />
                        <circle cx="9" cy="18" r="1.5" />
                        <circle cx="15" cy="18" r="1.5" />
                      </svg>
                    </span>
                  )}
                  <span className={`cw-wnotes-row-ico is-${note.kind}`} aria-hidden="true">
                    {note.kind === 'todo' ? (
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <rect x="4" y="4" width="16" height="16" rx="3" />
                        <path d="m8 12 3 3 5-6" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M5 4h14v16H5z" />
                        <path d="M8 8h8M8 12h8M8 16h5" />
                      </svg>
                    )}
                  </span>
                  <span className="cw-wnotes-row-main">
                    <span className="cw-wnotes-row-title" title={note.title}>
                      {note.pinned && <em className="cw-wnotes-row-pin" title="已置顶">★</em>}
                      {note.title || (note.kind === 'todo' ? '未命名待办' : '未命名随记')}
                    </span>
                    {(note.tags.length > 0 || (note.collections ?? []).length > 0) && (
                      <span className="cw-wnotes-row-sub">
                        {(note.collections ?? []).length > 0 && (
                          <span className="is-folder">
                            {(note.collections ?? []).map((name) => `📁 ${name}`).join(' ')}
                          </span>
                        )}
                        {note.tags.length > 0 && (
                          <span className="is-tags">{note.tags.map((tag) => `#${tag}`).join(' ')}</span>
                        )}
                      </span>
                    )}
                  </span>
                </span>
                <span className="cw-wnotes-col-kind">
                  <span className={`cw-wnotes-kind-chip ${note.kind === 'todo' ? 'is-todo' : 'is-text'}`}>
                    {note.kind === 'todo' ? '待办' : '文本'}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {contextMenu &&
        (() => {
          const target = notes.find((note) => note.id === contextMenu.id)
          if (!target) return null
          const inTrash = Boolean(target.trashedAt) || isTrashView
          const menuWidth = 188
          const menuHeight = inTrash ? 170 : 190
          const left = Math.max(8, Math.min(contextMenu.x, window.innerWidth - menuWidth - 8))
          const top = Math.max(8, Math.min(contextMenu.y, window.innerHeight - menuHeight - 8))
          return (
            <>
              <div
                className="cw-notes-ctx-mask"
                data-quicknotes-context-mask
                onClick={() => setContextMenu(null)}
                onContextMenu={(event) => {
                  event.preventDefault()
                  setContextMenu(null)
                }}
              />
              <div
                className="cw-notes-context-menu"
                role="menu"
                aria-label="随记操作"
                data-quicknotes-context-menu
                style={{ left, top }}
                onContextMenu={(event) => event.preventDefault()}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="cw-notes-context-item"
                  data-quicknote-ctx-open
                  onClick={() => {
                    setContextMenu(null)
                    openNote(target.id)
                  }}
                >
                  打开随记
                </button>
                {!inTrash && (
                  <button
                    type="button"
                    role="menuitem"
                    className="cw-notes-context-item"
                    data-quicknote-ctx-pin
                    onClick={() => {
                      setContextMenu(null)
                      updateQuickNote(target.id, { pinned: !target.pinned })
                      flash(target.pinned ? '已取消置顶' : '已置顶')
                    }}
                  >
                    {target.pinned ? '☆ 取消置顶' : '★ 置顶'}
                  </button>
                )}
                {!inTrash && (
                  <button
                    type="button"
                    role="menuitem"
                    className="cw-notes-context-item"
                    data-quicknote-ctx-merge
                    title="把这条随记与其它随记合并为一条"
                    onClick={() => openMergeDialog(target.id)}
                  >
                    合并随记…
                  </button>
                )}
                <span className="cw-notes-context-sep" role="separator" />
                {inTrash ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      className="cw-notes-context-item"
                      data-quicknote-restore={target.id}
                      onClick={() => {
                        setContextMenu(null)
                        restoreNote(target.id)
                      }}
                    >
                      恢复随记
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="cw-notes-context-item is-danger"
                      data-quicknote-delete={target.id}
                      onClick={() => {
                        setContextMenu(null)
                        deleteNote(target.id)
                      }}
                    >
                      彻底删除
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    role="menuitem"
                    className="cw-notes-context-item is-danger"
                    data-quicknote-delete={target.id}
                    onClick={() => {
                      setContextMenu(null)
                      trashNote(target.id)
                    }}
                  >
                    移入回收站
                  </button>
                )}
              </div>
            </>
          )
        })()}

      {mergeSourceId &&
        (() => {
          const source = notes.find((note) => note.id === mergeSourceId && !note.trashedAt)
          if (!source) return null
          const others = notes.filter((note) => !note.trashedAt && note.id !== source.id)
          const keyword = mergeQuery.trim().toLowerCase()
          const options = keyword
            ? others.filter((note) =>
                [
                  note.title,
                  note.content,
                  note.todoItems.map((item) => item.text).join('\n'),
                  note.tags.join(' '),
                  (note.collections ?? []).join(' ')
                ]
                  .join('\n')
                  .toLowerCase()
                  .includes(keyword)
              )
            : others
          const sourceTitle = source.title || (source.kind === 'todo' ? '未命名待办' : '未命名随记')
          return (
            <div
              className="cw-notes-dialog-mask"
              data-quicknotes-merge-mask
              onClick={closeMergeDialog}
            >
              <div
                className="cw-notes-dialog"
                role="dialog"
                aria-modal="true"
                aria-label="合并随记"
                data-quicknotes-merge-dialog
                onClick={(event) => event.stopPropagation()}
              >
                <div className="cw-notes-dialog-head">
                  <strong>合并随记</strong>
                  <button
                    type="button"
                    className="cw-notes-dialog-close"
                    aria-label="关闭"
                    onClick={closeMergeDialog}
                  >
                    ×
                  </button>
                </div>
                <p className="cw-notes-dialog-desc">
                  以「{sourceTitle}」为第一条，与下面勾选的随记合并成一条。原随记会移入回收站，合并后可
                  Ctrl+Z 撤销。
                </p>
                <input
                  className="cw-notes-dialog-search"
                  type="search"
                  value={mergeQuery}
                  placeholder="搜索要合并的随记标题、正文、标签…"
                  aria-label="搜索要合并的随记"
                  data-quicknotes-merge-search
                  onChange={(event) => setMergeQuery(event.target.value)}
                />
                <div className="cw-notes-dialog-list" role="group" aria-label="可合并的随记">
                  {options.length === 0 ? (
                    <div className="cw-notes-dialog-empty">
                      {others.length === 0 ? '随记库里没有其它可合并的随记' : '没有匹配的随记'}
                    </div>
                  ) : (
                    options.map((note) => {
                      const title = note.title || (note.kind === 'todo' ? '未命名待办' : '未命名随记')
                      const meta = [
                        note.kind === 'todo' ? '待办' : '文本',
                        (note.collections ?? []).map((name) => `📁 ${name}`).join(' '),
                        note.tags.map((tag) => `#${tag}`).join(' '),
                        formatTime(note.updatedAt)
                      ]
                        .filter(Boolean)
                        .join(' · ')
                      return (
                        <label
                          key={note.id}
                          className={`cw-notes-dialog-item${
                            mergePicked.includes(note.id) ? ' is-picked' : ''
                          }`}
                          data-quicknote-merge-option={note.id}
                        >
                          <input
                            type="checkbox"
                            checked={mergePicked.includes(note.id)}
                            onChange={() => toggleMergePick(note.id)}
                          />
                          <span className="cw-notes-dialog-item-main">
                            <strong>{title}</strong>
                            <em>{meta}</em>
                          </span>
                        </label>
                      )
                    })
                  )}
                </div>
                <div className="cw-notes-dialog-foot">
                  <span className="cw-notes-dialog-count">已勾选 {mergePicked.length} 条</span>
                  <button type="button" className="cw-notes-dialog-btn" onClick={closeMergeDialog}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="cw-notes-dialog-btn is-primary"
                    data-quicknotes-merge-confirm
                    disabled={mergePicked.length === 0}
                    onClick={confirmMerge}
                  >
                    合并随记
                  </button>
                </div>
              </div>
            </div>
          )
        })()}

      {rowDrag && (
        <div
          className="cw-wnotes-drag-ghost"
          style={{ left: rowDrag.x + 14, top: rowDrag.y + 12 }}
          data-quicknotes-drag-ghost
        >
          <span aria-hidden="true">{rowDrag.note.kind === 'todo' ? '☑' : '📝'}</span>
          <strong>
            {rowDrag.count > 1
              ? `${rowDrag.note.title || '未命名随记'} 等 ${rowDrag.count} 条`
              : rowDrag.note.title || (rowDrag.note.kind === 'todo' ? '未命名待办' : '未命名随记')}
          </strong>
          {rowDrag.drop && (
            <em>
              {rowDrag.drop.type === 'trash'
                ? '移入回收站'
                : rowDrag.drop.type === 'root'
                  ? '移到随记库根目录'
                  : `移到分类「${rowDrag.drop.name}」`}
            </em>
          )}
        </div>
      )}

      {renderNotice()}
    </div>
  )
}
