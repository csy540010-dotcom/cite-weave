/**
 * 阅读器左侧栏「随记」面板（文献库 / 文章库内页，位于术语集下方）：
 * - 快速记录：支持文本随记 / 待办清单两种类型，直接保存到当前文献 / 文章（没有打开文档上下文时保存到随记库）；
 * - 也可点「浮窗」唤出全局随记浮窗，自由选择保存位置；
 * - 列出当前文档的随记与最近随记，可置顶 / 删除（进回收站）。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { QuickNoteContext } from '../../../shared/quickNoteTypes'
import Markdown from '../ai/markdown'
import QuickTodoEditor from './QuickTodoEditor'
import {
  createQuickNote,
  loadQuickNotes,
  makeTodoItem,
  quickNoteTargetLabel,
  subscribeQuickNotes,
  todoStats,
  updateQuickNote,
  type QuickNote,
  type QuickTodoItem
} from './quickNotes'
import './quickNotes.css'

type Props = {
  target?: QuickNoteContext | null
  page?: number
  selectedText?: string
}

function formatTime(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export default function QuickNotesPanel({ target, page, selectedText }: Props) {
  const [notes, setNotes] = useState<QuickNote[]>(() => loadQuickNotes())
  const [kind, setKind] = useState<'text' | 'todo'>('text')
  const [draft, setDraft] = useState('')
  const [todoItems, setTodoItems] = useState<QuickTodoItem[]>([])
  const [todoAdd, setTodoAdd] = useState('')
  const todoAddRef = useRef<HTMLInputElement | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => subscribeQuickNotes(() => setNotes(loadQuickNotes())), [])

  const activeTarget: QuickNoteContext = useMemo(() => {
    if (target && target.kind && target.kind !== 'standalone') {
      return { ...target, ...(page ? { page } : {}) }
    }
    return { kind: 'standalone' }
  }, [target, page])

  const visible = useMemo(() => {
    const active = notes.filter((note) => !note.trashedAt)
    if (activeTarget.kind === 'standalone') return active.slice(0, 40)
    const isDoc = (note: QuickNote): boolean => {
      if (note.target.kind !== activeTarget.kind) return false
      if (activeTarget.recordId && note.target.recordId) return note.target.recordId === activeTarget.recordId
      if (activeTarget.docKey && note.target.docKey) return activeTarget.docKey === note.target.docKey
      return false
    }
    const mine = active.filter(isDoc)
    const others = active.filter((note) => !isDoc(note)).slice(0, 6)
    return [...mine, ...others]
  }, [notes, activeTarget])

  const flashNotice = (text: string): void => {
    setNotice(text)
    window.setTimeout(() => setNotice(''), 2000)
  }

  const saveDraft = (): void => {
    if (kind === 'todo') {
      const items = todoItems
        .map((item) => ({ ...item, text: item.text.trim() }))
        .filter((item) => item.text.length > 0)
      if (items.length === 0) {
        setNotice('先添加一条待办')
        return
      }
      createQuickNote({ kind: 'todo', todoItems: items, target: activeTarget, tags: [] })
      setTodoItems([])
      setTodoAdd('')
      flashNotice('待办已保存')
      return
    }
    const content = draft.trim()
    if (!content) {
      setNotice('先写点什么')
      return
    }
    const saved = createQuickNote({
      content,
      target: activeTarget,
      tags: []
    })
    setDraft('')
    flashNotice(`已保存到 ${quickNoteTargetLabel(saved.target)}`)
  }

  const addTodoDraft = (): void => {
    const text = todoAdd.trim()
    if (!text) return
    setTodoItems((prev) => [...prev, makeTodoItem(text)])
    setTodoAdd('')
    window.setTimeout(() => todoAddRef.current?.focus(), 0)
  }

  const openPopup = (): void => {
    void window.api.quickNoteOpen({
      ...activeTarget,
      ...(selectedText?.trim() ? { text: selectedText.trim().slice(0, 4000) } : {})
    })
  }

  const isDocNote = (note: QuickNote): boolean => {
    if (activeTarget.kind === 'standalone') return note.target.kind === 'standalone'
    if (note.target.kind !== activeTarget.kind) return false
    if (activeTarget.recordId && note.target.recordId) return note.target.recordId === activeTarget.recordId
    if (activeTarget.docKey && note.target.docKey) return activeTarget.docKey === note.target.docKey
    return false
  }

  const toggleTodo = (note: QuickNote, itemId: string): void => {
    const items: QuickTodoItem[] = note.todoItems.map((item) => {
      if (item.id !== itemId) return item
      if (item.done) {
        return { id: item.id, text: item.text, done: false, createdAt: item.createdAt }
      }
      return { ...item, done: true, doneAt: Date.now() }
    })
    updateQuickNote(note.id, { todoItems: items })
  }

  return (
    <div className="cw-reader-panel cw-quicknote-panel" data-quicknote-panel>
      <div className="cw-reader-panel-head">
        <span className="cw-reader-panel-title">随记</span>
        <button
          type="button"
          className="cw-quicknote-pop-btn"
          title="打开随记浮窗，可选择保存位置"
          onClick={openPopup}
        >
          浮窗
        </button>
      </div>
      <div className="cw-quicknote-compose">
        <div className="cw-quicknote-kind" role="tablist" aria-label="记录类型">
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'text'}
            className={`cw-quicknote-kind-btn ${kind === 'text' ? 'is-active' : ''}`}
            data-quicknote-kind-text
            onClick={() => setKind('text')}
          >
            文本
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'todo'}
            className={`cw-quicknote-kind-btn ${kind === 'todo' ? 'is-active' : ''}`}
            data-quicknote-kind-todo
            onClick={() => {
              setKind('todo')
              window.setTimeout(() => todoAddRef.current?.focus(), 0)
            }}
          >
            待办
          </button>
        </div>
        {kind === 'text' ? (
          <textarea
            value={draft}
            placeholder="写点什么…"
            aria-label="新建随记"
            data-quicknote-input
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                saveDraft()
              }
            }}
          />
        ) : (
          <QuickTodoEditor
            items={todoItems}
            onChange={setTodoItems}
            addValue={todoAdd}
            onAddValueChange={setTodoAdd}
            onAdd={addTodoDraft}
            addInputRef={todoAddRef}
            scope="popup"
            className="cw-todo--panel"
          />
        )}
        <div className="cw-quicknote-compose-foot">
          <span className="cw-quicknote-compose-hint">
            {notice || (kind === 'todo' ? '回车添加待办' : 'Ctrl+Enter 保存')}
          </span>
          <button
            type="button"
            className="cw-quicknote-save-btn"
            data-quicknote-save-inline
            onClick={saveDraft}
          >
            {kind === 'todo' ? '保存待办' : '保存'}
          </button>
        </div>
      </div>
      <div className="cw-quicknote-list">
        {visible.length === 0 ? (
          <p className="cw-quicknote-empty">还没有随记</p>
        ) : (
          visible.map((note) => {
            const mine = isDocNote(note)
            const stats = note.kind === 'todo' ? todoStats(note) : null
            return (
              <article
                key={note.id}
                className={`cw-quicknote-item ${mine ? 'is-mine' : ''} ${note.pinned ? 'is-pinned' : ''}`}
                data-quicknote-id={note.id}
                data-quicknote-kind={note.kind}
              >
                <div className="cw-quicknote-item-head">
                  <strong className="cw-quicknote-item-title" title={note.title}>
                    {note.kind === 'todo' && <em className="cw-quicknote-item-kind" title="待办清单">☑ </em>}
                    {note.title}
                  </strong>
                  <div className="cw-quicknote-item-actions">
                    <button
                      type="button"
                      title={note.pinned ? '取消置顶' : '置顶'}
                      aria-label={note.pinned ? '取消置顶' : '置顶'}
                      onClick={() => updateQuickNote(note.id, { pinned: !note.pinned })}
                    >
                      {note.pinned ? '★' : '☆'}
                    </button>
                    <button
                      type="button"
                      title="删除随记（移入回收站）"
                      aria-label="删除随记"
                      onClick={() => updateQuickNote(note.id, { trashedAt: Date.now() })}
                    >
                      ×
                    </button>
                  </div>
                </div>
                {note.kind === 'todo' ? (
                  <div className="cw-quicknote-item-todos">
                    {note.todoItems.slice(0, 6).map((item) => (
                      <div
                        key={item.id}
                        className={`cw-quicknote-item-todo ${item.done ? 'is-done' : ''}`}
                        data-quicknote-panel-todo={item.id}
                      >
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={item.done}
                          aria-label={item.done ? '标记为未完成' : '标记为已完成'}
                          onClick={() => toggleTodo(note, item.id)}
                        >
                          {item.done ? '✓' : ''}
                        </button>
                        <span>{item.text}</span>
                      </div>
                    ))}
                    {note.todoItems.length > 6 && (
                      <span className="cw-quicknote-item-more">还有 {note.todoItems.length - 6} 项…</span>
                    )}
                  </div>
                ) : (
                  note.content &&
                  note.content !== note.title && (
                    <div className="cw-quicknote-item-content">
                      <Markdown text={note.content} />
                    </div>
                  )
                )}
                <div className="cw-quicknote-item-meta">
                  <span>{formatTime(note.updatedAt)}</span>
                  {stats && stats.total > 0 && (
                    <span className="cw-quicknote-item-progress">
                      {stats.done}/{stats.total} 已完成
                    </span>
                  )}
                  <span className="cw-quicknote-item-target">{quickNoteTargetLabel(note.target)}</span>
                </div>
              </article>
            )
          })
        )}
      </div>
    </div>
  )
}
