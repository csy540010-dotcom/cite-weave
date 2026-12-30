/**
 * 随记浮窗（独立置顶小窗 #quick-note）：
 * - 全局快捷键（Ctrl+Alt+N）在软件内外都可唤出；无边框自绘标题栏，可拖拽移动、任意缩放；
 * - 类型切换：文本笔记 / 待办清单；标题可选 + 正文或待办项 + 保存位置；
 * - 保存后写入共享的 localStorage 随记库，主界面「随记」页与阅读器侧栏立即同步。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { QuickNoteContext, QuickNoteTarget } from '../../../shared/quickNoteTypes'
import { createQuickNote, makeTodoItem, quickNoteTargetLabel, type QuickNoteKind, type QuickTodoItem } from './quickNotes'
import './quickNotes.css'

type TargetOption = {
  value: string
  label: string
  target: QuickNoteTarget
}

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
  for (const record of library.slice(0, 120)) {
    const title = recordTitle(record)
    options.push({
      value: `library:${record.id}`,
      label: `文献 · ${title}`,
      target: { kind: 'library', recordId: String(record.id), title }
    })
  }
  for (const record of articles.slice(0, 120)) {
    const title = recordTitle(record)
    options.push({
      value: `article:${record.id}`,
      label: `文章 · ${title}`,
      target: { kind: 'article', recordId: String(record.id), title }
    })
  }
  return options
}

function optionValueOf(context: QuickNoteContext): string {
  if (context.kind === 'library' && context.recordId) return `library:${context.recordId}`
  if (context.kind === 'article' && context.recordId) return `article:${context.recordId}`
  return 'standalone'
}

export default function QuickNotePopup() {
  const [kind, setKind] = useState<QuickNoteKind>('text')
  const [content, setContent] = useState('')
  const [title, setTitle] = useState('')
  const [todoItems, setTodoItems] = useState<QuickTodoItem[]>([])
  const [todoDraft, setTodoDraft] = useState('')
  const [targetValue, setTargetValue] = useState('standalone')
  const [context, setContext] = useState<QuickNoteContext>({ kind: 'standalone' })
  const [notice, setNotice] = useState('')
  const [maximized, setMaximized] = useState(false)
  const contentRef = useRef<HTMLTextAreaElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const todoInputRef = useRef<HTMLInputElement>(null)

  const baseOptions = useMemo(() => buildTargetOptions(), [])
  const options = useMemo(() => {
    // 从阅读器带入的当前文献 / 文章：补上 docKey / 页码，并保证一定可选
    if (context.kind === 'standalone' || !context.recordId) return baseOptions
    const value = optionValueOf(context)
    const extra = {
      ...(context.docKey ? { docKey: context.docKey } : {}),
      ...(context.title ? { title: context.title } : {}),
      ...(context.page ? { page: context.page } : {})
    }
    if (baseOptions.some((item) => item.value === value)) {
      return baseOptions.map((item) =>
        item.value === value ? { ...item, target: { ...item.target, ...extra } } : item
      )
    }
    const kindLabel = context.kind === 'article' ? '文章' : '文献'
    const titleText = context.title || '当前文档'
    return [
      baseOptions[0],
      {
        value,
        label: `${kindLabel} · ${titleText}（当前）`,
        target: {
          kind: context.kind,
          recordId: context.recordId,
          ...extra
        }
      },
      ...baseOptions.slice(1)
    ]
  }, [baseOptions, context])

  const applyContext = (next: QuickNoteContext): void => {
    setContext(next)
    setTargetValue(optionValueOf(next))
    if (next.text && !contentRef.current?.value) setContent(next.text)
  }

  useEffect(() => {
    let alive = true
    void window.api
      .quickNoteContext()
      .then((ctx) => {
        if (!alive) return
        applyContext(ctx)
      })
      .catch(() => undefined)
    const unsubscribe = window.api.quickNoteContextChanged((ctx) => applyContext(ctx))
    return () => {
      alive = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    window.setTimeout(() => {
      const target = contentRef.current
      if (!target) return
      target.focus()
      const length = target.value.length
      try {
        target.setSelectionRange(length, length)
      } catch {
        /* ignore */
      }
    }, 60)
  }, [])

  const close = (): void => {
    void window.api.quickNoteClose()
  }

  const minimize = (): void => {
    void window.api.quickNoteMinimize()
  }

  const toggleMaximize = (): void => {
    void window.api.quickNoteToggleMaximize().then((result) => {
      if (result && typeof result.maximized === 'boolean') setMaximized(result.maximized)
    })
  }

  const switchKind = (next: QuickNoteKind): void => {
    setKind(next)
    window.setTimeout(() => {
      if (next === 'todo') todoInputRef.current?.focus()
      else contentRef.current?.focus()
    }, 30)
  }

  const addTodoDraft = (): void => {
    const text = todoDraft.trim()
    if (!text) return
    setTodoItems((prev) => [...prev, makeTodoItem(text)])
    setTodoDraft('')
    todoInputRef.current?.focus()
  }

  const toggleTodoDraft = (id: string): void => {
    setTodoItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item
        if (item.done) {
          return { id: item.id, text: item.text, done: false, createdAt: item.createdAt }
        }
        return { ...item, done: true, doneAt: Date.now() }
      })
    )
  }

  const removeTodoDraft = (id: string): void => {
    setTodoItems((prev) => prev.filter((item) => item.id !== id))
  }

  const save = (): void => {
    const selected = options.find((item) => item.value === targetValue)
    const target = selected?.target ?? { kind: 'standalone' as const }
    if (kind === 'todo') {
      const pendingDraft = todoDraft.trim()
      const items = pendingDraft ? [...todoItems, makeTodoItem(pendingDraft)] : todoItems
      if (items.length === 0) {
        setNotice('先添加至少一条待办事项')
        todoInputRef.current?.focus()
        return
      }
      const saved = createQuickNote({ kind: 'todo', title: title.trim(), todoItems: items, target })
      setTodoItems([])
      setTodoDraft('')
      setNotice(`已保存到 ${quickNoteTargetLabel(saved.target)}`)
      window.setTimeout(() => close(), 260)
      return
    }
    const text = content.trim()
    if (!text && !title.trim()) {
      setNotice('先写点什么，或填一个标题')
      contentRef.current?.focus()
      return
    }
    const saved = createQuickNote({ kind: 'text', title: title.trim(), content: text, target })
    setNotice(`已保存到 ${quickNoteTargetLabel(saved.target)}`)
    window.setTimeout(() => close(), 260)
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      save()
    }
  }

  const selectedOption = options.find((item) => item.value === targetValue)
  const doneCount = todoItems.filter((item) => item.done).length

  return (
    <div className={`cw-qn ${kind === 'todo' ? 'is-todo' : ''}`} onKeyDown={onKeyDown} data-quicknote-kind={kind}>
      <header className="cw-qn-bar">
        <div className="cw-qn-brand">
          <span className="cw-qn-logo" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9">
              <path d="M5 19h3l9.5-9.5-3-3L5 16z" />
              <path d="m14.5 6.5 3 3" />
            </svg>
          </span>
          <span>随记</span>
        </div>
        <div className="cw-qn-kind" role="tablist" aria-label="随记类型">
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'text'}
            className={`cw-qn-kind-btn ${kind === 'text' ? 'is-active' : ''}`}
            data-quicknote-kind-text
            onClick={() => switchKind('text')}
          >
            文本
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={kind === 'todo'}
            className={`cw-qn-kind-btn ${kind === 'todo' ? 'is-active' : ''}`}
            data-quicknote-kind-todo
            onClick={() => switchKind('todo')}
          >
            待办
          </button>
        </div>
        <div className="cw-qn-controls">
          <button
            type="button"
            className="cw-qn-winbtn"
            title="最小化"
            aria-label="最小化"
            data-quicknote-min
            onClick={minimize}
          >
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M5 12h14" />
            </svg>
          </button>
          <button
            type="button"
            className="cw-qn-winbtn"
            title={maximized ? '还原' : '最大化'}
            aria-label={maximized ? '还原' : '最大化'}
            data-quicknote-max
            onClick={toggleMaximize}
          >
            {maximized ? (
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="5" y="8" width="10" height="10" rx="1" />
                <path d="M8 8V5h11v11h-3" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8">
                <rect x="5" y="5" width="14" height="14" rx="1.5" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="cw-qn-winbtn is-close"
            title="关闭 (Esc)"
            aria-label="关闭"
            data-quicknote-close
            onClick={close}
          >
            <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>
      </header>

      <div className="cw-qn-main">
        <input
          ref={titleRef}
          className="cw-qn-title"
          type="text"
          value={title}
          placeholder={kind === 'todo' ? '待办清单标题（可选）' : '标题（可选，留空自动取第一行）'}
          aria-label="随记标题"
          onChange={(event) => setTitle(event.target.value)}
        />
        {kind === 'text' ? (
          <textarea
            ref={contentRef}
            className="cw-qn-content"
            value={content}
            placeholder="记点什么…"
            aria-label="随记内容"
            onChange={(event) => setContent(event.target.value)}
          />
        ) : (
          <div className="cw-qn-todo" data-quicknote-todo>
            <div className="cw-qn-todo-list">
              {todoItems.length === 0 ? (
                <p className="cw-qn-todo-empty">还没有待办事项，在下方输入后按回车添加。</p>
              ) : (
                todoItems.map((item) => (
                  <div key={item.id} className={`cw-qn-todo-item ${item.done ? 'is-done' : ''}`}>
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={item.done}
                      aria-label={item.done ? '标记为未完成' : '标记为已完成'}
                      className="cw-qn-todo-check"
                      onClick={() => toggleTodoDraft(item.id)}
                    >
                      {item.done && (
                        <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="3">
                          <path d="m5 12 4.5 4.5L19 7" />
                        </svg>
                      )}
                    </button>
                    <span className="cw-qn-todo-text">{item.text}</span>
                    <button
                      type="button"
                      className="cw-qn-todo-del"
                      title="删除该待办"
                      aria-label="删除该待办"
                      onClick={() => removeTodoDraft(item.id)}
                    >
                      ×
                    </button>
                  </div>
                ))
              )}
            </div>
            <div className="cw-qn-todo-add">
              <input
                ref={todoInputRef}
                type="text"
                className="cw-qn-todo-input"
                data-quicknote-todo-input
                value={todoDraft}
                placeholder="添加待办事项，回车确认"
                aria-label="添加待办事项"
                onChange={(event) => setTodoDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey) {
                    event.preventDefault()
                    addTodoDraft()
                  }
                }}
              />
              <button
                type="button"
                className="cw-qn-todo-add-btn"
                data-quicknote-todo-add
                disabled={!todoDraft.trim()}
                onClick={addTodoDraft}
              >
                添加
              </button>
            </div>
          </div>
        )}
      </div>

      <footer className="cw-qn-foot">
        <label className="cw-qn-target">
          <span>保存到</span>
          <select
            value={targetValue}
            aria-label="选择随记保存位置"
            data-quicknote-target
            onChange={(event) => setTargetValue(event.target.value)}
          >
            {options.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <div className="cw-qn-foot-row">
          <span className="cw-qn-notice" role="status">
            {notice ||
              (kind === 'todo'
                ? todoItems.length > 0
                  ? `${doneCount}/${todoItems.length} 项已完成`
                  : selectedOption
                    ? `保存到：${selectedOption.label}`
                    : ''
                : selectedOption
                  ? `保存到：${selectedOption.label}`
                  : '')}
          </span>
          <span className="cw-qn-tip">Ctrl+Enter 保存 · Esc 关闭</span>
          <button type="button" className="cw-qn-btn" onClick={close}>
            取消
          </button>
          <button type="button" className="cw-qn-btn is-primary" data-quicknote-save onClick={save}>
            {kind === 'todo' ? '保存待办' : '保存随记'}
          </button>
        </div>
      </footer>
    </div>
  )
}
