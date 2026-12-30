/**
 * 「知识整理 · 随记」管理页：普通笔记式布局。
 * - 左侧：搜索 + 新建 + 随记列表（标题、摘要、时间），底部可切换回收站；
 * - 右侧：直接编辑当前随记（标题、内容、保存位置、置顶 / 删除 / 恢复），自动保存；
 * - 与独立浮窗（全局快捷键 Ctrl+Alt+N）写入的随记实时同步。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { QuickNoteTarget } from '../../../shared/quickNoteTypes'
import {
  createQuickNote,
  deleteQuickNote,
  loadQuickNotes,
  quickNoteTargetLabel,
  subscribeQuickNotes,
  updateQuickNote,
  type QuickNote
} from './quickNotes'
import './quickNotes.css'

type SortKey = 'updatedAt' | 'createdAt' | 'title'
type TargetOption = { value: string; label: string; target: QuickNoteTarget }

type RawRecord = {
  id?: string
  name?: string
  isClip?: boolean
  identifierKind?: string
  isArticleMoved?: boolean
  metadata?: { title?: string }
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

function previewOf(note: Pick<QuickNote, 'title' | 'content'>): string {
  const text = String(note.content || '').replace(/\s+/g, ' ').trim()
  if (!text) return '暂无内容'
  return text.length > 70 ? `${text.slice(0, 70)}…` : text
}

export default function QuickNotesPage() {
  const [notes, setNotes] = useState<QuickNote[]>(() => loadQuickNotes())
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('updatedAt')
  const [showTrash, setShowTrash] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<{ title: string; content: string } | null>(null)
  const [draftTarget, setDraftTarget] = useState('standalone')
  const [notice, setNotice] = useState('')
  const [targetOptions, setTargetOptions] = useState<TargetOption[]>(() => buildTargetOptions())
  const titleRef = useRef<HTMLInputElement>(null)

  useEffect(() => subscribeQuickNotes(() => setNotes(loadQuickNotes())), [])

  const activeNote = useMemo(
    () => (selectedId ? notes.find((note) => note.id === selectedId) ?? null : null),
    [notes, selectedId]
  )

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    let list = notes.filter((note) => (showTrash ? Boolean(note.trashedAt) : !note.trashedAt))
    if (keyword) {
      list = list.filter((note) =>
        [note.title, note.content, quickNoteTargetLabel(note.target)]
          .join('\n')
          .toLowerCase()
          .includes(keyword)
      )
    }
    list = [...list].sort((a, b) => {
      if (!showTrash) {
        const pinDiff = Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))
        if (pinDiff !== 0) return pinDiff
      }
      if (sortKey === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      return sortKey === 'createdAt' ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt
    })
    return list
  }, [notes, query, sortKey, showTrash])

  const trashCount = useMemo(() => notes.filter((note) => note.trashedAt).length, [notes])

  const flash = (text: string): void => {
    setNotice(text)
    window.setTimeout(() => setNotice(''), 1800)
  }

  const selectNote = (id: string): void => {
    setSelectedId(id)
    setDraft(null)
    setTargetOptions(buildTargetOptions())
  }

  const openNew = (): void => {
    setShowTrash(false)
    setSelectedId(null)
    setDraft({ title: '', content: '' })
    setDraftTarget('standalone')
    setTargetOptions(buildTargetOptions())
    window.setTimeout(() => titleRef.current?.focus(), 40)
  }

  /** 新建草稿的第一次输入才真正落库，避免产生空随记。 */
  const ensureDraftSaved = (patch: { title?: string; content?: string }): QuickNote | null => {
    if (!draft) return null
    const nextDraft = { ...draft, ...patch }
    if (!nextDraft.title.trim() && !nextDraft.content.trim()) {
      setDraft(nextDraft)
      return null
    }
    const selected = targetOptions.find((item) => item.value === draftTarget)
    const created = createQuickNote({
      title: nextDraft.title,
      content: nextDraft.content,
      target: selected?.target ?? { kind: 'standalone' }
    })
    setDraft(null)
    setSelectedId(created.id)
    return created
  }

  const changeTitle = (value: string): void => {
    if (selectedId) updateQuickNote(selectedId, { title: value })
    else ensureDraftSaved({ title: value })
  }

  const changeContent = (value: string): void => {
    if (selectedId) updateQuickNote(selectedId, { content: value })
    else ensureDraftSaved({ content: value })
  }

  const changeTarget = (value: string): void => {
    if (selectedId) {
      const selected = targetOptions.find((item) => item.value === value)
      updateQuickNote(selectedId, { target: selected?.target ?? { kind: 'standalone' } })
    } else {
      setDraftTarget(value)
    }
  }

  const togglePin = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { pinned: !activeNote.pinned })
  }

  const trashActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: Date.now() })
    flash('已移入回收站')
    const next = visible.find((note) => note.id !== activeNote.id)
    setSelectedId(next ? next.id : null)
  }

  const restoreActive = (): void => {
    if (!activeNote) return
    updateQuickNote(activeNote.id, { trashedAt: null })
    flash('已恢复随记')
    const next = visible.find((note) => note.id !== activeNote.id)
    setSelectedId(next ? next.id : null)
  }

  const deleteActive = (): void => {
    if (!activeNote) return
    deleteQuickNote(activeNote.id)
    flash('已彻底删除')
    const next = visible.find((note) => note.id !== activeNote.id)
    setSelectedId(next ? next.id : null)
  }

  const editing = activeNote || draft
  const titleValue = activeNote ? activeNote.title : draft?.title ?? ''
  const contentValue = activeNote ? activeNote.content : draft?.content ?? ''
  const targetValue = activeNote ? targetValueOf(activeNote.target) : draftTarget

  return (
    <div className="cw-notes-app" data-quicknotes-page>
      <aside className="cw-notes-side" aria-label="随记列表">
        <div className="cw-notes-side-head">
          <div className="cw-notes-search">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="11" cy="11" r="7" />
              <path d="m20 20-3.5-3.5" />
            </svg>
            <input
              type="text"
              value={query}
              placeholder="搜索随记…"
              aria-label="搜索随记"
              onChange={(event) => setQuery(event.target.value)}
            />
            {query && (
              <button type="button" className="cw-notes-search-clear" aria-label="清空搜索" onClick={() => setQuery('')}>
                ×
              </button>
            )}
          </div>
          <button type="button" className="cw-notes-new-btn" data-quicknotes-new onClick={openNew}>
            ＋ 新建
          </button>
        </div>
        <div className="cw-notes-list" role="list">
          {visible.length === 0 ? (
            <div className="cw-notes-list-empty">
              {showTrash
                ? '回收站是空的'
                : query.trim()
                  ? '没有匹配的随记'
                  : '还没有随记，点右上角「＋ 新建」，或按 Ctrl+Alt+N 随时记下。'}
            </div>
          ) : (
            visible.map((note) => (
              <button
                key={note.id}
                type="button"
                className={`cw-notes-item ${selectedId === note.id ? 'is-active' : ''} ${note.pinned ? 'is-pinned' : ''}`}
                data-quicknote-row={note.id}
                onClick={() => selectNote(note.id)}
              >
                <span className="cw-notes-item-title">
                  {note.pinned && <em title="已置顶">★</em>}
                  {note.title || '未命名随记'}
                </span>
                <span className="cw-notes-item-preview">{previewOf(note)}</span>
                <span className="cw-notes-item-meta">
                  <span>{formatTime(note.updatedAt)}</span>
                  {note.target.kind !== 'standalone' && (
                    <span className="cw-notes-item-target">{quickNoteTargetLabel(note.target)}</span>
                  )}
                </span>
              </button>
            ))
          )}
        </div>
        <div className="cw-notes-side-foot">
          <button
            type="button"
            className={`cw-notes-trash-toggle ${showTrash ? 'is-active' : ''}`}
            data-quicknotes-filter={showTrash ? 'all' : 'trash'}
            onClick={() => {
              setShowTrash((value) => !value)
              setDraft(null)
            }}
          >
            {showTrash ? '← 返回全部随记' : `回收站${trashCount > 0 ? `（${trashCount}）` : ''}`}
          </button>
          <select
            className="cw-notes-sort"
            value={sortKey}
            aria-label="排序方式"
            onChange={(event) => setSortKey(event.target.value as SortKey)}
          >
            <option value="updatedAt">最近更新</option>
            <option value="createdAt">最近创建</option>
            <option value="title">按标题</option>
          </select>
        </div>
      </aside>

      <section className="cw-notes-editor" aria-label="随记编辑">
        {!editing ? (
          <div className="cw-notes-empty">
            <svg viewBox="0 0 24 24" width="44" height="44" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
              <path d="M5 3h10l4 4v14H5z" />
              <path d="M15 3v5h4" />
              <path d="M8 12h8M8 16h6" />
            </svg>
            <strong>选择一条随记，或新建一条</strong>
            <span>随记就是普通笔记：随时记下想法、摘录或待办，按 Ctrl+Alt+N 在软件外也能写。</span>
          </div>
        ) : (
          <>
            <input
              ref={titleRef}
              className="cw-notes-title"
              data-quicknotes-title
              type="text"
              value={titleValue}
              placeholder="标题"
              aria-label="随记标题"
              onChange={(event) => changeTitle(event.target.value)}
            />
            <div className="cw-notes-meta">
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
              {activeNote && <span className="cw-notes-updated">{formatTime(activeNote.updatedAt)}</span>}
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
                    删除
                  </button>
                ))}
            </div>
            <textarea
              className="cw-notes-content"
              data-quicknotes-content
              value={contentValue}
              placeholder="写点什么…"
              aria-label="随记内容"
              onChange={(event) => changeContent(event.target.value)}
            />
          </>
        )}
      </section>

      {notice && (
        <div className="cw-notes-notice" role="status">
          {notice}
        </div>
      )}
    </div>
  )
}
