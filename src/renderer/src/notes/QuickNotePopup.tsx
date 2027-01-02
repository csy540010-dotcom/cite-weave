/**
 * 随记浮窗（独立置顶小窗 #quick-note）：
 * - 全局快捷键（Ctrl+Alt+N）在软件内外都可唤出；无边框自绘标题栏，可拖拽移动、任意缩放；
 * - 类型切换：文本笔记 / 待办清单；正文为富文本编辑器（与随记内页一致），支持 Markdown 快捷输入；
 * - 保存位置 + 随记库分类 + 标签（可点选已有标签）与随记内页保持同一套表单样式；
 * - 保存后写入共享的 localStorage 随记库，主界面「随记」页与阅读器侧栏立即同步。
 */
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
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
  subscribeQuickNotes,
  updateQuickNote,
  type QuickNote,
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

/** 在浮窗里选择 / 切换已有随记的方式：上下滑动（纵向列表）/ 左右翻页（一次一条）。 */
type BrowseMode = 'scroll' | 'pager'
const POPUP_BROWSE_KEY = 'citeweave.quicknote.browse-mode'

function noteTitleOf(note: QuickNote): string {
  return note.title || (note.kind === 'todo' ? '未命名待办' : '未命名随记')
}

function noteMetaOf(note: QuickNote): string {
  if (note.target.kind !== 'standalone') return quickNoteTargetLabel(note.target)
  return note.collections?.[0] || '随记库'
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
  const [browseMode, setBrowseMode] = useState<BrowseMode>(() => {
    try {
      return localStorage.getItem(POPUP_BROWSE_KEY) === 'pager' ? 'pager' : 'scroll'
    } catch {
      return 'scroll'
    }
  })
  /** 随记库（不含回收站），供「选择已有随记继续写」使用。 */
  const [notes, setNotes] = useState<QuickNote[]>(() =>
    loadQuickNotes().filter((note) => !note.trashedAt)
  )
  const swipeXRef = useRef<number | null>(null)
  const editorRef = useRef<RichTextEditorHandle>(null)
  const contentHtmlRef = useRef('')
  const editingIdRef = useRef<string | null>(null)
  const titleRef = useRef<HTMLInputElement>(null)
  const todoInputRef = useRef<HTMLInputElement>(null)

  const baseOptions = useMemo(() => buildTargetOptions(), [])
  const collections = useMemo(() => readCollections('quicknotes'), [])
  useEffect(
    () =>
      subscribeQuickNotes(() => {
        setNotes(loadQuickNotes().filter((note) => !note.trashedAt))
      }),
    []
  )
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

  const switchBrowseMode = (mode: BrowseMode): void => {
    setBrowseMode(mode)
    try {
      localStorage.setItem(POPUP_BROWSE_KEY, mode)
    } catch {
      /* 本地存储不可用时仅本次会话生效 */
    }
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
    setNotice(`正在编辑已有随记：${noteTitleOf(note)}`)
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

  /** 汇总当前浮窗里的表单内容；没有可保存内容时返回 null。 */
  const collectInput = (): {
    kind: QuickNoteKind
    title: string
    content?: string
    todoItems?: QuickTodoItem[]
    tags: string[]
    collections: string[]
    target: QuickNoteTarget
  } | null => {
    const selected = options.find((item) => item.value === targetValue)
    // 编辑已有随记且保存位置未变时沿用原 target，避免丢失文献标题 / 页码等附加信息
    const sameTarget =
      editingNote && targetValue === optionValueOf(editingNote.target) ? editingNote.target : null
    const target = sameTarget ?? selected?.target ?? { kind: 'standalone' as const }
    const targetCollections = target.kind === 'standalone' && folder ? [folder] : []
    if (kind === 'todo') {
      // 未填写文字的空行不保存
      const filled = todoItems.filter((item) => item.text.trim())
      const pendingDraft = todoDraft.trim()
      const items = pendingDraft ? [...filled, makeTodoItem(pendingDraft)] : filled
      if (items.length === 0) return null
      return {
        kind: 'todo',
        title: title.trim(),
        todoItems: items,
        tags,
        collections: targetCollections,
        target,
        content: ''
      }
    }
    const text = htmlToMarkdown(contentHtml).trim()
    if (!text && !title.trim()) return null
    return {
      kind: 'text',
      title: title.trim(),
      content: text,
      tags,
      collections: targetCollections,
      target
    }
  }

  /** 当前表单是否相对正在编辑的随记（或新建空白）有改动。 */
  const isDirty = (): boolean => {
    const input = collectInput()
    if (!editingId || !editingNote) return Boolean(input)
    if (!input) return true
    const todoKey = (items: QuickTodoItem[]): string =>
      items.map((item) => `${item.done ? 1 : 0}:${item.text}`).join('\n')
    return (
      input.kind !== editingNote.kind ||
      input.title.trim() !== editingNote.title.trim() ||
      (input.content ?? '') !== (editingNote.kind === 'text' ? editingNote.content : '') ||
      todoKey(input.todoItems ?? []) !== (editingNote.kind === 'todo' ? todoKey(editingNote.todoItems) : '') ||
      input.tags.join('\n') !== editingNote.tags.join('\n') ||
      input.collections.join('\n') !== (editingNote.collections ?? []).join('\n') ||
      optionValueOf(input.target) !== optionValueOf(editingNote.target)
    )
  }

  /** 写入随记库；新建成功后转为编辑该随记，避免再次保存产生重复随记。 */
  const persist = (silent: boolean): QuickNote | null => {
    const input = collectInput()
    if (!input) {
      if (!silent) {
        setNotice(kind === 'todo' ? '先添加至少一条待办事项' : '先写点什么，或填一个标题')
        if (kind === 'todo') todoInputRef.current?.focus()
        else editorRef.current?.focusEnd()
      }
      return null
    }
    const editing = editingIdRef.current
    let saved: QuickNote | null = null
    let updated = false
    if (editing) {
      saved = updateQuickNote(editing, input)
      if (saved) updated = true
    }
    if (!saved) {
      saved = createQuickNote(input)
      editingIdRef.current = saved.id
      setEditingId(saved.id)
    }
    if (silent) {
      setNotice(`已自动保存当前随记：${noteTitleOf(saved)}`)
    } else {
      setNotice(`${updated ? '已更新' : '已保存到'} ${quickNoteTargetLabel(saved.target)}`)
    }
    return saved
  }

  const save = (): void => {
    const saved = persist(false)
    if (!saved) return
    window.setTimeout(() => close(), 260)
  }

  /** 切换到另一条随记（或新建）：切换前先自动保存未保存的修改，避免翻页丢失内容。 */
  const switchToNote = (id: string | null): void => {
    const current = editingIdRef.current
    if ((id ?? null) === (current ?? null)) return
    if (isDirty() && collectInput()) persist(true)
    loadNote(id ?? '')
  }

  const currentIndex = editingId ? notes.findIndex((note) => note.id === editingId) : -1

  /** 左右翻页：step=-1 上一条，step=1 下一条。 */
  const pageBy = (step: -1 | 1): void => {
    if (notes.length === 0) return
    const current = editingIdRef.current
    if (!current) {
      if (step > 0) switchToNote(notes[0].id)
      return
    }
    const index = notes.findIndex((note) => note.id === current)
    const next = index + step
    if (index < 0 || next < 0 || next >= notes.length) return
    switchToNote(notes[next].id)
  }

  // 左右翻页方式下支持键盘 ← / → 切换随记（输入框 / 富文本编辑区内不接管）。
  useEffect(() => {
    if (browseMode !== 'pager') return
    const onKey = (event: KeyboardEvent): void => {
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
      event.preventDefault()
      pageBy(event.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const onPagerPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    swipeXRef.current = event.clientX
  }

  const onPagerPointerUp = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const start = swipeXRef.current
    swipeXRef.current = null
    if (start === null) return
    const delta = event.clientX - start
    if (Math.abs(delta) < 48) return
    pageBy(delta > 0 ? -1 : 1)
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
        {/* 选择随记库里的已有随记继续写：支持上下滑动列表 / 左右翻页两种方式 */}
        <div className="cw-qn-browse" data-quicknote-browse>
          <div className="cw-qn-browse-head">
            <button
              type="button"
              className={`cw-qn-browse-new${editingId ? '' : ' is-active'}`}
              data-quicknote-new
              onClick={() => switchToNote(null)}
            >
              ＋ 新建
            </button>
            <div className="cw-qn-browse-mode" role="group" aria-label="选择随记的方式">
              <button
                type="button"
                className={`cw-qn-browse-mode-btn${browseMode === 'scroll' ? ' is-active' : ''}`}
                data-quicknote-browse-scroll
                aria-pressed={browseMode === 'scroll'}
                title="上下滑动浏览随记"
                onClick={() => switchBrowseMode('scroll')}
              >
                上下滑动
              </button>
              <button
                type="button"
                className={`cw-qn-browse-mode-btn${browseMode === 'pager' ? ' is-active' : ''}`}
                data-quicknote-browse-pager
                aria-pressed={browseMode === 'pager'}
                title="左右翻页切换随记（← / →）"
                onClick={() => switchBrowseMode('pager')}
              >
                左右翻页
              </button>
            </div>
            <span className="cw-qn-browse-tip" data-quicknote-editing={editingId ? 'true' : 'false'}>
              {editingNote
                ? `正在编辑：${noteTitleOf(editingNote)}（保存会更新原随记）`
                : notes.length === 0
                  ? '随记库还没有随记，直接写一条吧'
                  : '新建随记，或选择已有随记继续写'}
            </span>
          </div>
          {browseMode === 'scroll' ? (
            <div className="cw-qn-note-list" data-quicknote-browse-list>
              {notes.length === 0 ? (
                <span className="cw-qn-note-list-empty">还没有已有随记</span>
              ) : (
                notes.map((note) => (
                  <button
                    key={note.id}
                    type="button"
                    className={`cw-qn-note-item${note.id === editingId ? ' is-active' : ''}`}
                    data-quicknote-note-item={note.id}
                    title={`${noteTitleOf(note)} · ${noteMetaOf(note)}`}
                    onClick={() => switchToNote(note.id)}
                  >
                    <span className="cw-qn-note-item-ico" aria-hidden="true">
                      {note.kind === 'todo' ? '☑' : '📝'}
                    </span>
                    <span className="cw-qn-note-item-title">{noteTitleOf(note)}</span>
                    <span className="cw-qn-note-item-meta">{noteMetaOf(note)}</span>
                  </button>
                ))
              )}
            </div>
          ) : (
            <div
              className="cw-qn-pager"
              data-quicknote-browse-pager
              onPointerDown={onPagerPointerDown}
              onPointerUp={onPagerPointerUp}
            >
              <button
                type="button"
                className="cw-qn-pager-btn"
                data-quicknote-page-prev
                disabled={notes.length === 0 || currentIndex <= 0}
                title="上一条（←）"
                aria-label="上一条随记"
                onClick={() => pageBy(-1)}
              >
                ‹
              </button>
              <div className="cw-qn-pager-card" data-quicknote-pager-card>
                {editingNote ? (
                  <>
                    <strong>{noteTitleOf(editingNote)}</strong>
                    <span>
                      第 {currentIndex + 1} / {notes.length} 条 · {noteMetaOf(editingNote)}
                    </span>
                  </>
                ) : (
                  <>
                    <strong>＋ 新建随记</strong>
                    <span>
                      {notes.length > 0
                        ? `共 ${notes.length} 条已有随记，可左右翻页或点箭头切换`
                        : '随记库还没有随记'}
                    </span>
                  </>
                )}
              </div>
              <button
                type="button"
                className="cw-qn-pager-btn"
                data-quicknote-page-next
                disabled={notes.length === 0 || (currentIndex >= 0 && currentIndex >= notes.length - 1)}
                title="下一条（→）"
                aria-label="下一条随记"
                onClick={() => pageBy(1)}
              >
                ›
              </button>
            </div>
          )}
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
