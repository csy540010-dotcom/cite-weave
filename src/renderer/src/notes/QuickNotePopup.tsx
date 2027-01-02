/**
 * 随记浮窗（独立置顶小窗 #quick-note）：
 * - 全局快捷键（Ctrl+Alt+N）在软件内外都可唤出；无边框自绘标题栏，可拖拽移动、任意缩放；
 * - 类型切换：文本笔记 / 待办清单；正文为富文本编辑器（与随记内页一致），支持 Markdown 快捷输入；
 * - 保存位置 + 随记库分类 + 标签（可点选已有标签）与随记内页保持同一套表单样式；
 * - 保存后写入共享的 localStorage 随记库，主界面「随记」页与阅读器侧栏立即同步。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { readCollections } from '../library/fileManager'
import type { QuickNoteContext, QuickNoteTarget } from '../../../shared/quickNoteTypes'
import RichTextEditor, { type RichTextEditorHandle } from './RichTextEditor'
import QuickNoteTagEditor from './QuickNoteTagEditor'
import {
  collectQuickNoteTags,
  createQuickNote,
  loadQuickNotes,
  makeTodoItem,
  quickNoteTargetLabel,
  updateQuickNote,
  type QuickNoteKind,
  type QuickTodoItem
} from './quickNotes'
import {
  htmlToMarkdown,
  isProbablyHtml,
  markdownOrTextToHtml,
  plainTextToHtml,
  sanitizeRichHtml
} from './richText'
import QuickTodoEditor from './QuickTodoEditor'
import './notes.css'
import './quickNotes.css'
import './quickNotesDesktop.css'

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
  const [contentHtml, setContentHtml] = useState('')
  const [title, setTitle] = useState('')
  const [todoItems, setTodoItems] = useState<QuickTodoItem[]>([])
  const [todoDraft, setTodoDraft] = useState('')
  const [tags, setTags] = useState<string[]>([])
  const [folder, setFolder] = useState('')
  const [targetValue, setTargetValue] = useState('standalone')
  const [context, setContext] = useState<QuickNoteContext>({ kind: 'standalone' })
  const [notice, setNotice] = useState('')
  const [maximized, setMaximized] = useState(false)
  /** 正在编辑的已有随记 id；为空表示新建。 */
  const [editingId, setEditingId] = useState<string | null>(null)
  const editorRef = useRef<RichTextEditorHandle>(null)
  const contentHtmlRef = useRef('')
  const editingIdRef = useRef<string | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const todoInputRef = useRef<HTMLInputElement>(null)

  const baseOptions = useMemo(() => buildTargetOptions(), [])
  const collections = useMemo(() => readCollections('quicknotes'), [])
  /** 随记库（不含回收站），供「选择已有随记继续写」使用。 */
  const notes = useMemo(() => loadQuickNotes().filter((note) => !note.trashedAt), [])
  const editingNote = useMemo(
    () => (editingId ? notes.find((note) => note.id === editingId) ?? null : null),
    [notes, editingId]
  )
  const tagSuggestions = useMemo(() => collectQuickNoteTags(notes), [notes])
  contentHtmlRef.current = contentHtml
  editingIdRef.current = editingId
  const options = useMemo(() => {
    const buildBase = (): TargetOption[] => {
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
    }
    const base = buildBase()
    // 正在编辑的已有随记可能属于某个未列出的文献 / 文章：补进选项避免「保存到」显示错位。
    if (!editingNote) return base
    const value = optionValueOf(editingNote.target)
    if (base.some((item) => item.value === value)) return base
    const kindLabel = editingNote.target.kind === 'article' ? '文章' : '文献'
    const titleText = editingNote.target.title || '当前文档'
    return [
      base[0],
      {
        value,
        label: `${kindLabel} · ${titleText}（随记所属）`,
        target: editingNote.target
      },
      ...base.slice(1)
    ]
  }, [baseOptions, context, editingNote])

  const applyContext = (next: QuickNoteContext): void => {
    setContext(next)
    setTargetValue(optionValueOf(next))
    if (next.text && !contentHtmlRef.current && !editingIdRef.current) {
      setContentHtml(plainTextToHtml(next.text))
    }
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
      editorRef.current?.focusEnd()
    }, 80)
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
      else editorRef.current?.focusEnd()
    }, 30)
  }

  /** 选择随记库里的已有随记：载入标题、正文、标签、分类与保存位置，保存时更新原随记。 */
  const loadNote = (id: string): void => {
    if (!id) {
      setEditingId(null)
      setKind('text')
      setTitle('')
      setContentHtml('')
      setTodoItems([])
      setTodoDraft('')
      setTags([])
      setFolder('')
      setTargetValue(options[0]?.value ?? 'standalone')
      setNotice('')
      window.setTimeout(() => editorRef.current?.focusEnd(), 60)
      return
    }
    const note = notes.find((item) => item.id === id)
    if (!note) return
    setEditingId(note.id)
    setKind(note.kind)
    setTitle(note.title)
    setTags(note.tags)
    setFolder(note.collections?.[0] ?? '')
    setTargetValue(optionValueOf(note.target))
    setTodoItems(note.kind === 'todo' ? note.todoItems : [])
    setTodoDraft('')
    setContentHtml(
      note.kind === 'text'
        ? isProbablyHtml(note.content)
          ? sanitizeRichHtml(note.content)
          : markdownOrTextToHtml(note.content)
        : ''
    )
    setNotice(`正在编辑已有随记：${note.title || '未命名随记'}`)
    window.setTimeout(() => {
      if (note.kind === 'todo') todoInputRef.current?.focus()
      else editorRef.current?.focusEnd()
    }, 60)
  }

  /**
   * 添加行：追加到列表末尾并保持输入框聚焦（连续录入）。
   * 单项回车插入 / 空项退格删除 / 失焦移除等交互由共用的 QuickTodoEditor 处理。
   */
  const addTodoDraft = (): void => {
    const text = todoDraft.trim()
    if (!text) return
    setTodoItems((prev) => [...prev, makeTodoItem(text)])
    setTodoDraft('')
    todoInputRef.current?.focus()
  }

  const save = (): void => {
    const selected = options.find((item) => item.value === targetValue)
    const target = selected?.target ?? { kind: 'standalone' as const }
    const targetCollections = target.kind === 'standalone' && folder ? [folder] : []
    const editing = editingIdRef.current
    const saveNote = (input: {
      kind: QuickNoteKind
      title: string
      content?: string
      todoItems?: QuickTodoItem[]
      tags: string[]
      collections: string[]
      target: QuickNoteTarget
    }) => {
      if (editing) {
        const updated = updateQuickNote(editing, input)
        if (updated) return { note: updated, updated: true }
      }
      return {
        note: createQuickNote({ ...input, kind: input.kind }),
        updated: false
      }
    }
    if (kind === 'todo') {
      // 未填写文字的空行不保存
      const filled = todoItems.filter((item) => item.text.trim())
      const pendingDraft = todoDraft.trim()
      const items = pendingDraft ? [...filled, makeTodoItem(pendingDraft)] : filled
      if (items.length === 0) {
        setNotice('先添加至少一条待办事项')
        todoInputRef.current?.focus()
        return
      }
      const result = saveNote({
        kind: 'todo',
        title: title.trim(),
        todoItems: items,
        tags,
        collections: targetCollections,
        target,
        content: ''
      })
      setTodoItems([])
      setTodoDraft('')
      setTags([])
      setNotice(
        `${result.updated ? '已更新' : '已保存到'} ${quickNoteTargetLabel(result.note.target)}`
      )
      window.setTimeout(() => close(), 260)
      return
    }
    const text = htmlToMarkdown(contentHtml).trim()
    if (!text && !title.trim()) {
      setNotice('先写点什么，或填一个标题')
      editorRef.current?.focusEnd()
      return
    }
    const result = saveNote({
      kind: 'text',
      title: title.trim(),
      content: text,
      tags,
      collections: targetCollections,
      target
    })
    setNotice(`${result.updated ? '已更新' : '已保存到'} ${quickNoteTargetLabel(result.note.target)}`)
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
  /** 只统计已填写文字的待办（空行不计入进度）。 */
  const filledTodoCount = todoItems.filter((item) => item.text.trim()).length
  const doneCount = todoItems.filter((item) => item.done && item.text.trim()).length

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
        {/* 选择随记库里的已有随记继续写；默认新建 */}
        <div className="cw-qn-source">
          <label className="cw-qn-source-field">
            <span>载入随记</span>
            <select
              className="cw-qn-source-select"
              value={editingId ?? ''}
              aria-label="从随记库选择已有随记继续编辑"
              data-quicknote-open
              onChange={(event) => loadNote(event.target.value)}
            >
              <option value="">＋ 新建随记</option>
              {notes.map((note) => (
                <option key={note.id} value={note.id}>
                  {note.kind === 'todo' ? '☑ ' : '📝 '}
                  {(note.title || (note.kind === 'todo' ? '未命名待办' : '未命名随记')).slice(0, 40)}
                  {note.target.kind !== 'standalone'
                    ? ` · ${quickNoteTargetLabel(note.target)}`
                    : note.collections?.[0]
                      ? ` · ${note.collections[0]}`
                      : ''}
                </option>
              ))}
            </select>
          </label>
          <span className="cw-qn-source-tip" data-quicknote-editing={editingId ? 'true' : 'false'}>
            {editingNote
              ? '正在编辑已有随记，保存会更新原随记'
              : notes.length === 0
                ? '随记库还没有随记，直接写一条吧'
                : '新建随记，或选择已有随记继续写'}
          </span>
        </div>
        {/* 标题 + 正文 / 待办同处一个圆角卡片，与随记内页保持一致 */}
        <div className={`cw-qn-card is-${kind}`} data-quicknote-card>
          <input
            ref={titleRef}
            className="cw-qn-title"
            type="text"
            value={title}
            placeholder="标题（可选）"
            aria-label="随记标题"
            onChange={(event) => setTitle(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              if (kind === 'todo') todoInputRef.current?.focus()
              else editorRef.current?.focusEnd()
            }}
          />
          {kind === 'text' ? (
            <div className="cw-qn-md">
              <RichTextEditor
                handleRef={editorRef}
                value={contentHtml}
                onChange={setContentHtml}
                placeholder="记点什么…支持 Markdown / 富文本"
                ariaLabel="随记内容"
              />
            </div>
          ) : (
            <QuickTodoEditor
              scope="popup"
              className="cw-todo--qn"
              items={todoItems}
              onChange={setTodoItems}
              addValue={todoDraft}
              onAddValueChange={setTodoDraft}
              onAdd={addTodoDraft}
              addInputRef={todoInputRef}
            />
          )}
        </div>
      </div>

      <footer className="cw-qn-foot">
        <div className="cw-qn-meta">
          <label className="cw-wnotes-meta-field cw-qn-meta-field">
            <span>保存到</span>
            <select
              className="cw-wnotes-folder-select"
              value={targetValue}
              aria-label="选择随记保存位置"
              data-quicknote-target
              onChange={(event) => {
                setTargetValue(event.target.value)
                if (event.target.value !== 'standalone') setFolder('')
              }}
            >
              {options.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          {targetValue === 'standalone' && (
            <label className="cw-wnotes-meta-field cw-qn-meta-field">
              <span>分类</span>
              <select
                className="cw-wnotes-folder-select"
                value={folder}
                aria-label="随记库分类"
                data-quicknote-folder
                onChange={(event) => setFolder(event.target.value)}
              >
                <option value="">随记库（根目录）</option>
                {collections.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="cw-wnotes-meta-field cw-wnotes-tags-field cw-qn-meta-tags">
            <span>标签</span>
            <QuickNoteTagEditor
              tags={tags}
              suggestions={tagSuggestions}
              onChange={setTags}
              testPrefix="quicknote"
            />
          </div>
        </div>
        <div className="cw-qn-foot-row">
          <span className="cw-qn-notice" role="status">
            {notice ||
              (kind === 'todo'
                ? filledTodoCount > 0
                  ? `${doneCount}/${filledTodoCount} 项已完成`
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
            {kind === 'todo'
              ? editingId
                ? '更新待办'
                : '保存待办'
              : editingId
                ? '更新随记'
                : '保存随记'}
          </button>
        </div>
      </footer>
    </div>
  )
}
