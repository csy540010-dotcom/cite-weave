/**
 * 「知识整理 · 随记」管理页：
 * - 复用文献库式文件管理：左侧 FileManagerSidebar（我的随记 / 分类文件夹 / 标签 / 收藏 / 回收站 / 搜索 / 退出）；
 * - 主区为列表式管理（搜索、排序、类型筛选、新建下拉：文本笔记 / 待办清单），支持拖拽到左侧分类；
 * - 点击条目或新建后进入普通笔记式内页：文本笔记写正文，待办清单为可勾选清单；自动保存并同步到浮窗 / 阅读器侧栏。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { QuickNoteTarget } from '../../../shared/quickNoteTypes'
import { LIBRARY_ROWS_MIME } from '../library/LibraryView'
import RichTextEditor from './RichTextEditor'
import { htmlToMarkdown, markdownOrTextToHtml } from './richText'
import type { QuickNotesWorkspaceApi } from './useQuickNotesWorkspace'
import {
  createQuickNote,
  deleteQuickNote,
  makeTodoItem,
  quickNoteTargetLabel,
  todoStats,
  updateQuickNote,
  type QuickNote,
  type QuickNoteKind,
  type QuickTodoItem
} from './quickNotes'
import './notes.css'
import './quickNotes.css'

type SortKey = 'updatedAt' | 'createdAt' | 'title'
type TypeFilter = 'all' | 'text' | 'todo'
type TargetOption = { value: string; label: string; target: QuickNoteTarget }
type Draft = {
  kind: QuickNoteKind
  title: string
  content: string
  todoItems: QuickTodoItem[]
  tags: string[]
}

const DRAFT_ID = '__draft__'

type RawRecord = {
  id?: string
  name?: string
  isClip?: boolean
  identifierKind?: string
  isArticleMoved?: boolean
  metadata?: { title?: string }
}

type Props = {
  workspace: QuickNotesWorkspaceApi
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
}

function readRecords(key: string): RawRecord[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(parsed) ? (parsed as RawRecord[]) : []
  } catch {
    return []
  }
}

function recordTitle(record: RawRecord): string {
  return (record.metadata?.title || record.name || '未命名').trim()
}

function buildTargetOptions(): TargetOption[] {
  const options: TargetOption[] = [
    { value: 'standalone', label: '随记库（独立随记）', target: { kind: 'standalone' } }
  ]
  const library = readRecords('citeweave-recent-imports').filter(
    (record) => record.id && !(record.isClip || record.identifierKind === 'clip' || record.isArticleMoved)
  )
  const articles = readRecords('citeweave-article-records').filter((record) => record.id)
  for (const record of library.slice(0, 200)) {
    const title = recordTitle(record)
    options.push({
      value: `library:${record.id}`,
      label: `文献 · ${title}`,
      target: { kind: 'library', recordId: String(record.id), title }
    })
  }
  for (const record of articles.slice(0, 200)) {
    const title = recordTitle(record)
    options.push({
      value: `article:${record.id}`,
      label: `文章 · ${title}`,
      target: { kind: 'article', recordId: String(record.id), title }
    })
  }
  return options
}

function targetValueOf(target: QuickNoteTarget): string {
  if (target.kind === 'library' && target.recordId) return `library:${target.recordId}`
  if (target.kind === 'article' && target.recordId) return `article:${target.recordId}`
  return 'standalone'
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
  onToggleLeftSidebar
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
  const [draftTarget, setDraftTarget] = useState('standalone')
  const [todoInput, setTodoInput] = useState('')
  const [tagsInput, setTagsInput] = useState('')
  const [notice, setNotice] = useState('')
  const [targetOptions, setTargetOptions] = useState<TargetOption[]>(() => buildTargetOptions())
  /** 文本笔记的 Markdown 所见即所得编辑器内容（HTML）；落库前转回 Markdown，兼容浮窗与侧栏。 */
  const [editorHtml, setEditorHtml] = useState('')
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
    }
  }, [notes, editingId])

  useEffect(() => {
    if (activeNote) setTagsInput(activeNote.tags.join(', '))
    else if (draft) setTagsInput(draft.tags.join(', '))
  }, [editingId]) // eslint-disable-line react-hooks/exhaustive-deps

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

  const flash = (text: string): void => {
    setNotice(text)
    window.setTimeout(() => setNotice(''), 1800)
  }

  const openNote = (id: string): void => {
    setEditingId(id)
    setDraft(null)
    setTodoInput('')
    setTargetOptions(buildTargetOptions())
  }

  const openNew = (kind: QuickNoteKind): void => {
    setNewMenuOpen(false)
    if (view.kind === 'trash') setView({ kind: 'all' })
    setEditingId(DRAFT_ID)
    setDraft({ kind, title: '', content: '', todoItems: [], tags: [] })
    setDraftTarget('standalone')
    setTodoInput('')
    setTagsInput('')
    setTargetOptions(buildTargetOptions())
    window.setTimeout(() => {
      if (kind === 'todo') todoInputRef.current?.focus()
      else titleRef.current?.focus()
    }, 60)
  }

  const closeEditor = (): void => {
    setEditingId(null)
    setDraft(null)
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
    const selected = targetOptions.find((item) => item.value === draftTarget)
    const created = createQuickNote({
      kind: next.kind,
      title,
      content,
      todoItems: items,
      tags: next.tags,
      target: selected?.target ?? { kind: 'standalone' }
    })
    keepEditorRef.current = created.id
    setDraft(null)
    setEditingId(created.id)
    return created
  }

  const editing = activeNote || draft
  const editingKind: QuickNoteKind = activeNote ? activeNote.kind : draft?.kind ?? 'text'
  const titleValue = activeNote ? activeNote.title : draft?.title ?? ''
  const targetValue = activeNote ? targetValueOf(activeNote.target) : draftTarget
  const todoItems: QuickTodoItem[] = activeNote ? activeNote.todoItems : draft?.todoItems ?? []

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

  const changeTags = (value: string): void => {
    setTagsInput(value)
    if (activeNote) updateQuickNote(activeNote.id, { tags: value })
    else if (draft) saveDraft({ ...draft, tags: value.split(/[,，;；]/).map((tag) => tag.trim()).filter(Boolean) })
  }

  const changeTarget = (value: string): void => {
    if (activeNote) {
      const selected = targetOptions.find((item) => item.value === value)
      updateQuickNote(activeNote.id, { target: selected?.target ?? { kind: 'standalone' } })
    } else {
      setDraftTarget(value)
    }
  }

  const toggleCollection = (name: string): void => {
    if (!activeNote) return
    const current = activeNote.collections ?? []
    const next = current.includes(name) ? current.filter((item) => item !== name) : [...current, name]
    updateQuickNote(activeNote.id, { collections: next })
  }

  const applyTodoItems = (nextItems: QuickTodoItem[]): void => {
    if (activeNote) {
      updateQuickNote(activeNote.id, { todoItems: nextItems })
      return
    }
    if (draft) {
      if (nextItems.length > 0) saveDraft({ ...draft, todoItems: nextItems })
      else setDraft({ ...draft, todoItems: nextItems })
    }
  }

  const addTodoItem = (): void => {
    const text = todoInput.trim()
    if (!text) return
    applyTodoItems([...todoItems, makeTodoItem(text)])
    setTodoInput('')
    window.setTimeout(() => todoInputRef.current?.focus(), 30)
  }

  const toggleTodoItem = (itemId: string): void => {
    applyTodoItems(
      todoItems.map((item) => {
        if (item.id !== itemId) return item
        if (item.done) {
          return { id: item.id, text: item.text, done: false, createdAt: item.createdAt }
        }
        return { ...item, done: true, doneAt: Date.now() }
      })
    )
  }

  const changeTodoText = (itemId: string, text: string): void => {
    applyTodoItems(todoItems.map((item) => (item.id === itemId ? { ...item, text } : item)))
  }

  const removeTodoItem = (itemId: string): void => {
    applyTodoItems(todoItems.filter((item) => item.id !== itemId))
  }

  const clearDoneTodos = (): void => {
    applyTodoItems(todoItems.filter((item) => !item.done))
  }

  const togglePin = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { pinned: !activeNote.pinned })
  }

  /** 列表行快捷操作：移入回收站 / 恢复 / 彻底删除。 */
  const trashNote = (id: string): void => {
    updateQuickNote(id, { trashedAt: Date.now() })
    flash('已移入回收站')
  }

  const restoreNote = (id: string): void => {
    updateQuickNote(id, { trashedAt: null })
    flash('已恢复随记')
  }

  const deleteNote = (id: string): void => {
    deleteQuickNote(id)
    flash('已彻底删除')
  }

  const trashActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: Date.now() })
    flash('已移入回收站')
    setEditingId(null)
  }

  const restoreActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: null })
    flash('已恢复随记')
    setEditingId(null)
  }

  const deleteActive = (): void => {
    if (!activeNote) return
    deleteQuickNote(activeNote.id)
    flash('已彻底删除')
    setEditingId(null)
  }

  const todoDoneCount = todoItems.filter((item) => item.done).length
  const todoTotal = todoItems.length
  const todoPercent = todoTotal > 0 ? Math.round((todoDoneCount / todoTotal) * 100) : 0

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
              <input
                ref={titleRef}
                className="cw-notes-title"
                data-quicknotes-title
                type="text"
                value={titleValue}
                placeholder={editingKind === 'todo' ? '待办清单标题（可选）' : '标题'}
                aria-label="随记标题"
                onChange={(event) => changeTitle(event.target.value)}
              />
              <div className="cw-wnotes-editor-meta">
                <label className="cw-wnotes-meta-field">
                  <span>保存到</span>
                  <select
                    className="cw-notes-target"
                    value={targetValue}
                    aria-label="保存位置"
                    onChange={(event) => changeTarget(event.target.value)}
                  >
                    {targetOptions.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                {collections.length > 0 && (
                  <div className="cw-wnotes-meta-field cw-wnotes-collections-field">
                    <span>分类</span>
                    <div className="cw-wnotes-col-chips">
                      {collections.map((name) => {
                        const included = (activeNote?.collections ?? []).includes(name)
                        return (
                          <button
                            key={name}
                            type="button"
                            className={`cw-wnotes-col-chip ${included ? 'is-active' : ''}`}
                            disabled={!activeNote}
                            title={activeNote ? (included ? `从「${name}」移出` : `归入分类「${name}」`) : '保存后可归入分类'}
                            onClick={() => toggleCollection(name)}
                          >
                            {included ? '✓ ' : ''}
                            {name}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
                <label className="cw-wnotes-meta-field cw-wnotes-tags-field">
                  <span>标签</span>
                  <input
                    type="text"
                    data-quicknotes-tags
                    value={tagsInput}
                    placeholder="多个标签用逗号分隔，例如：综述, 方法"
                    aria-label="随记标签"
                    onChange={(event) => changeTags(event.target.value)}
                  />
                </label>
              </div>

              {editingKind === 'todo' ? (
                <div className="cw-notes-todo" data-quicknotes-todo>
                  <div className="cw-notes-todo-head">
                    <span className="cw-notes-todo-count">
                      {todoTotal > 0 ? `已完成 ${todoDoneCount} / ${todoTotal}` : '暂无待办事项'}
                    </span>
                    <div className="cw-notes-todo-bar" aria-hidden="true">
                      <i style={{ width: `${todoPercent}%` }} />
                    </div>
                    {todoDoneCount > 0 && (
                      <button type="button" className="cw-notes-todo-clear" onClick={clearDoneTodos}>
                        清除已完成
                      </button>
                    )}
                  </div>
                  <div className="cw-notes-todo-list">
                    {todoItems.map((item) => (
                      <div
                        key={item.id}
                        className={`cw-notes-todo-item ${item.done ? 'is-done' : ''}`}
                        data-quicknotes-todo-item={item.id}
                      >
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={item.done}
                          aria-label={item.done ? '标记为未完成' : '标记为已完成'}
                          className="cw-notes-todo-check"
                          data-quicknotes-todo-toggle={item.id}
                          onClick={() => toggleTodoItem(item.id)}
                        >
                          {item.done && (
                            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="3">
                              <path d="m5 12 4.5 4.5L19 7" />
                            </svg>
                          )}
                        </button>
                        <input
                          className="cw-notes-todo-text"
                          type="text"
                          value={item.text}
                          aria-label="待办事项内容"
                          onChange={(event) => changeTodoText(item.id, event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              todoInputRef.current?.focus()
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="cw-notes-todo-del"
                          title="删除该待办事项"
                          aria-label="删除该待办事项"
                          onClick={() => removeTodoItem(item.id)}
                        >
                          ×
                        </button>
                      </div>
                    ))}
                  </div>
                  <div className="cw-notes-todo-add">
                    <input
                      ref={todoInputRef}
                      type="text"
                      className="cw-notes-todo-add-input"
                      data-quicknotes-todo-input
                      value={todoInput}
                      placeholder="添加待办事项，回车确认"
                      aria-label="添加待办事项"
                      onChange={(event) => setTodoInput(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          addTodoItem()
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="cw-notes-todo-add-btn"
                      data-quicknotes-todo-add
                      disabled={!todoInput.trim()}
                      onClick={addTodoItem}
                    >
                      添加
                    </button>
                  </div>
                </div>
              ) : (
                <div className="cw-notes-md" data-quicknotes-content>
                  <RichTextEditor
                    value={editorHtml}
                    onChange={changeContentHtml}
                    placeholder="写点什么…支持 Markdown：输入 # 标题、- 列表、> 引用、**加粗**、代码块"
                    ariaLabel="随记内容"
                  />
                </div>
              )}
            </div>
          </div>
        </div>
        {notice && (
          <div className="cw-notes-notice" role="status">
            {notice}
          </div>
        )}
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
                data-quicknote-row={note.id}
                data-quicknote-kind={note.kind}
                draggable={!isTrashView}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData(LIBRARY_ROWS_MIME, JSON.stringify([note.id]))
                  event.dataTransfer.setData('text/plain', note.id)
                }}
                onClick={() => openNote(note.id)}
              >
                <span className="cw-wnotes-col-title">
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

      {notice && (
        <div className="cw-notes-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}
