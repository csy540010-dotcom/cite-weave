/**
 * 「知识整理 · 随记」管理页：
 * - 复用文献库式文件管理：左侧 FileManagerSidebar（我的随记 / 分类文件夹 / 标签 / 收藏 / 回收站 / 搜索 / 退出）；
 * - 主区为列表式管理（搜索、排序、类型筛选、新建下拉：文本笔记 / 待办清单），支持拖拽到左侧分类；
 * - 点击条目或新建后进入普通笔记式内页：文本笔记写正文，待办清单为可勾选清单；自动保存并同步到浮窗 / 阅读器侧栏。
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { LIBRARY_ROWS_MIME } from '../library/LibraryView'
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
/** 列表浏览方式：上下滑动（纵向列表）/ 左右翻页（一页一条，左右翻看）。 */
type BrowseMode = 'scroll' | 'pager'
const BROWSE_MODE_KEY = 'citeweave.quicknotes.browse-mode'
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

type UndoAction = {
  kind: 'trash' | 'restore' | 'delete'
  note: QuickNote
}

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

function viewLabel(view: Props['workspace']['view']): string {
  switch (view.kind) {
    case 'favorite':
      return '收藏'
    case 'trash':
      return '回收站'
    case 'recent':
      return '最近'
    case 'collection':
      return view.name
    case 'tag':
      return `# ${view.name}`
    case 'uncategorized':
      return '未分类'
    case 'all':
    default:
      return '我的随记'
  }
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
  const [browseMode, setBrowseMode] = useState<BrowseMode>(() => {
    try {
      return localStorage.getItem(BROWSE_MODE_KEY) === 'pager' ? 'pager' : 'scroll'
    } catch {
      return 'scroll'
    }
  })
  /** 左右翻页模式下当前页对应的随记 id（不随排序变化丢失）。 */
  const [pagerNoteId, setPagerNoteId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [todoInput, setTodoInput] = useState('')
  const [notice, setNotice] = useState('')
  /** 最近一次可撤销的删除 / 移入回收站 / 恢复操作；Ctrl+Z 或点提示条里的「撤销」还原。 */
  const [undoAction, setUndoAction] = useState<UndoAction | null>(null)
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
    const { kind, note } = undoAction
    if (kind === 'trash') {
      updateQuickNote(note.id, { trashedAt: null })
      flash('已撤销：随记已恢复')
    } else if (kind === 'restore') {
      updateQuickNote(note.id, { trashedAt: Date.now() })
      flash('已撤销：随记已放回回收站')
    } else {
      restoreQuickNote(note)
      flash('已撤销：随记已恢复')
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

  // ===== 浏览方式：上下滑动列表 / 左右翻页 =====
  const changeBrowseMode = (mode: BrowseMode): void => {
    setBrowseMode(mode)
    try {
      localStorage.setItem(BROWSE_MODE_KEY, mode)
    } catch {
      /* 本地存储不可用时仅本次会话生效 */
    }
  }

  const pagerIndex = useMemo(() => {
    if (filtered.length === 0) return 0
    const index = pagerNoteId ? filtered.findIndex((note) => note.id === pagerNoteId) : -1
    return index >= 0 ? index : 0
  }, [filtered, pagerNoteId])
  const pagerNote = browseMode === 'pager' ? filtered[pagerIndex] ?? null : null
  const pagerContentHtml = useMemo(
    () => (pagerNote && pagerNote.kind === 'text' ? markdownOrTextToHtml(pagerNote.content) : ''),
    [pagerNote]
  )

  const goPager = (index: number): void => {
    const target = filtered[index]
    if (target) setPagerNoteId(target.id)
  }

  // 左右翻页模式下支持键盘 ← / → 翻页（输入框 / 下拉框里不接管）。
  useEffect(() => {
    if (browseMode !== 'pager' || editing) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
      const target = event.target as HTMLElement | null
      if (
        target &&
        target.closest(
          'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
        )
      ) {
        return
      }
      if (event.key === 'ArrowLeft' && pagerIndex > 0) {
        event.preventDefault()
        goPager(pagerIndex - 1)
      } else if (event.key === 'ArrowRight' && pagerIndex < filtered.length - 1) {
        event.preventDefault()
        goPager(pagerIndex + 1)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [browseMode, editing, filtered, pagerIndex])

  /** 翻页预览里点击文献链接 / 外部链接：交给宿主打开。 */
  const handlePagerContentClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    const target = event.target as HTMLElement | null
    const anchor = target?.closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href') || ''
    if (!href) return
    event.preventDefault()
    if (onOpenLink) {
      onOpenLink(href)
    } else if (/^(https?:\/\/|mailto:)/i.test(href)) {
      void window.api.openExternalUrl(href)
    } else if (/^citeweave:\/\//i.test(href)) {
      void window.api.quickNoteOpenLink?.(href)
    }
  }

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
    flash('已移入回收站 · Ctrl+Z 撤销', 4200)
  }

  const restoreNote = (id: string): void => {
    const note = notes.find((item) => item.id === id)
    if (!note) return
    updateQuickNote(id, { trashedAt: null })
    setUndoAction({ kind: 'restore', note })
    flash('已恢复随记 · Ctrl+Z 撤销', 4200)
  }

  const deleteNote = (id: string): void => {
    const note = notes.find((item) => item.id === id)
    if (!note) return
    deleteQuickNote(id)
    setUndoAction({ kind: 'delete', note })
    flash('已彻底删除 · Ctrl+Z 撤销', 4200)
  }

  const trashActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: Date.now() })
    setUndoAction({ kind: 'trash', note: activeNote })
    flash('已移入回收站 · Ctrl+Z 撤销', 4200)
    setEditingId(null)
    setLocalTodos(null)
  }

  const restoreActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: null })
    setUndoAction({ kind: 'restore', note: activeNote })
    flash('已恢复随记 · Ctrl+Z 撤销', 4200)
    setEditingId(null)
    setLocalTodos(null)
  }

  const deleteActive = (): void => {
    if (!activeNote) return
    deleteQuickNote(activeNote.id)
    setUndoAction({ kind: 'delete', note: activeNote })
    flash('已彻底删除 · Ctrl+Z 撤销', 4200)
    setEditingId(null)
    setLocalTodos(null)
  }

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
        <div className="cw-wnotes-browse-toggle" role="group" aria-label="浏览方式">
          <button
            type="button"
            className={`cw-wnotes-browse-btn${browseMode === 'scroll' ? ' is-active' : ''}`}
            data-quicknotes-browse-scroll
            aria-pressed={browseMode === 'scroll'}
            title="上下滑动浏览随记列表"
            onClick={() => changeBrowseMode('scroll')}
          >
            上下滑动
          </button>
          <button
            type="button"
            className={`cw-wnotes-browse-btn${browseMode === 'pager' ? ' is-active' : ''}`}
            data-quicknotes-browse-pager
            aria-pressed={browseMode === 'pager'}
            title="左右翻页浏览随记（键盘 ← / →）"
            onClick={() => changeBrowseMode('pager')}
          >
            左右翻页
          </button>
        </div>
        <div className="lib-toolbar-spacer" />
        <span className="lib-count" data-quicknotes-count>
          {filtered.length} 条
          {typeFilter === 'todo' && todoSummary.pending > 0 ? ` · 待完成 ${todoSummary.pending}` : ''}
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

      <div className="cw-wnotes-viewhead">
        <strong>{viewLabel(view)}</strong>
        {typeFilter === 'todo' && (
          <span className="cw-wnotes-todo-stats" data-quicknotes-todo-summary>
            待办管理：未完成 {todoSummary.pending} 项 · 已完成 {todoSummary.done} 项
          </span>
        )}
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
      ) : browseMode === 'pager' && pagerNote ? (
        <div className="cw-wnotes-pager" data-quicknotes-pager>
          <div className="cw-wnotes-pager-stage">
            <article className="cw-wnotes-pager-card" data-quicknote-page-card={pagerNote.id}>
              <header className="cw-wnotes-pager-head">
                <span className={`cw-wnotes-kind-chip ${pagerNote.kind === 'todo' ? 'is-todo' : 'is-text'}`}>
                  {pagerNote.kind === 'todo' ? '待办清单' : '文本笔记'}
                </span>
                <h3 className="cw-wnotes-pager-title" title={pagerNote.title}>
                  {pagerNote.pinned && <em className="cw-wnotes-row-pin" title="已置顶">★</em>}
                  {pagerNote.title || (pagerNote.kind === 'todo' ? '未命名待办' : '未命名随记')}
                </h3>
                <span className="cw-wnotes-editor-time">更新于 {formatTime(pagerNote.updatedAt)}</span>
                <span className="cw-notes-meta-spacer" />
                {isTrashView ? (
                  <>
                    <button
                      type="button"
                      className="cw-notes-meta-btn"
                      data-quicknote-pager-restore={pagerNote.id}
                      onClick={() => restoreNote(pagerNote.id)}
                    >
                      恢复
                    </button>
                    <button
                      type="button"
                      className="cw-notes-meta-btn is-danger"
                      data-quicknote-pager-delete={pagerNote.id}
                      onClick={() => deleteNote(pagerNote.id)}
                    >
                      彻底删除
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="cw-notes-meta-btn" onClick={() => openNote(pagerNote.id)}>
                      编辑
                    </button>
                    <button
                      type="button"
                      className="cw-notes-meta-btn is-danger"
                      data-quicknote-pager-trash={pagerNote.id}
                      onClick={() => trashNote(pagerNote.id)}
                    >
                      移入回收站
                    </button>
                  </>
                )}
              </header>
              {(pagerNote.tags.length > 0 ||
                (pagerNote.collections ?? []).length > 0 ||
                quickNoteTargetLabel(pagerNote.target) !== '随记库') && (
                <div className="cw-wnotes-pager-meta">
                  {pagerNote.target.kind !== 'standalone' && (
                    <span className="cw-wnotes-pager-chip">
                      {quickNoteTargetLabel(pagerNote.target)}
                    </span>
                  )}
                  {(pagerNote.collections ?? []).map((name) => (
                    <span key={name} className="cw-wnotes-pager-chip is-folder">
                      📁 {name}
                    </span>
                  ))}
                  {pagerNote.tags.map((tag) => (
                    <span key={tag} className="cw-wnotes-pager-chip is-tag">
                      #{tag}
                    </span>
                  ))}
                </div>
              )}
              {pagerNote.kind === 'todo' ? (
                <ul className="cw-wnotes-pager-todos">
                  {pagerNote.todoItems.length === 0 ? (
                    <li className="cw-wnotes-pager-empty">还没有待办事项</li>
                  ) : (
                    pagerNote.todoItems.map((item) => (
                      <li
                        key={item.id}
                        className={item.done ? 'is-done' : ''}
                        data-checked={item.done ? 'true' : 'false'}
                      >
                        <span className="cw-wnotes-pager-check" aria-hidden="true">
                          {item.done ? '✓' : ''}
                        </span>
                        <span>{item.text}</span>
                      </li>
                    ))
                  )}
                </ul>
              ) : pagerNote.content.trim() ? (
                <div
                  className="cw-wnotes-pager-content"
                  onClick={handlePagerContentClick}
                  dangerouslySetInnerHTML={{ __html: pagerContentHtml }}
                />
              ) : (
                <div className="cw-wnotes-pager-empty">这条随记还没有正文，点击「编辑」开始写。</div>
              )}
            </article>
          </div>
          <div className="cw-wnotes-pager-nav">
            <button
              type="button"
              className="cw-wnotes-pager-btn"
              data-quicknotes-page-prev
              disabled={pagerIndex <= 0}
              onClick={() => goPager(pagerIndex - 1)}
            >
              ← 上一页
            </button>
            <span className="cw-wnotes-pager-indicator" data-quicknotes-page-indicator>
              第 {pagerIndex + 1} / {filtered.length} 页
            </span>
            <button
              type="button"
              className="cw-wnotes-pager-btn"
              data-quicknotes-page-next
              disabled={pagerIndex >= filtered.length - 1}
              onClick={() => goPager(pagerIndex + 1)}
            >
              下一页 →
            </button>
          </div>
        </div>
      ) : (
        <div className="cw-wnotes-table" role="table" aria-label="随记列表">
          <div className="cw-wnotes-table-head" role="row">
            <span className="cw-wnotes-col-title">标题</span>
            <span className="cw-wnotes-col-kind">类型</span>
            <span className="cw-wnotes-col-actions">操作</span>
          </div>
          <div className="cw-wnotes-table-body" role="rowgroup">
            {filtered.map((note) => (
              <div
                key={note.id}
                className="cw-wnotes-row"
                role="row"
                tabIndex={0}
                data-quicknote-row={note.id}
                data-quicknote-kind={note.kind}
                onClick={() => openNote(note.id)}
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
                  {/* 拖拽只从把手开始：整行可点击打开，不会被轻微移动误判成拖拽而点不动 */}
                  {!isTrashView && (
                    <span
                      className="cw-wnotes-drag-handle"
                      draggable
                      title="拖动到左侧分类 / 回收站"
                      aria-label="拖动随记"
                      data-quicknote-drag={note.id}
                      onClick={(event) => event.stopPropagation()}
                      onDragStart={(event) => {
                        event.stopPropagation()
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData(LIBRARY_ROWS_MIME, JSON.stringify([note.id]))
                        event.dataTransfer.setData('text/plain', note.id)
                      }}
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
                <span className="cw-wnotes-col-actions">
                  {isTrashView ? (
                    <>
                      <button
                        type="button"
                        className="cw-wnotes-row-act"
                        data-quicknote-restore={note.id}
                        title="恢复"
                        aria-label="恢复随记"
                        onClick={(event) => {
                          event.stopPropagation()
                          restoreNote(note.id)
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M4 12a8 8 0 1 0 2.4-5.7" />
                          <path d="M4 4v4h4" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="cw-wnotes-row-act is-danger"
                        data-quicknote-delete={note.id}
                        title="彻底删除"
                        aria-label="彻底删除随记"
                        onClick={(event) => {
                          event.stopPropagation()
                          deleteNote(note.id)
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
                          <path d="M10 11v6M14 11v6" />
                        </svg>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="cw-wnotes-row-act is-danger"
                      data-quicknote-delete={note.id}
                      title="移入回收站"
                      aria-label="移入回收站"
                      onClick={(event) => {
                        event.stopPropagation()
                        trashNote(note.id)
                      }}
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
                        <path d="M10 11v6M14 11v6" />
                      </svg>
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {renderNotice()}
    </div>
  )
}
