/**
 * 随记浮窗（独立置顶小窗 #quick-note）：
 * - 全局快捷键（默认 Ctrl+Alt+N）在软件内外都可唤出；
 * - 极简笔记：标题（可选）+ 内容 + 保存位置（随记库 / 某篇文献 / 某篇文章）；
 * - 保存后写入共享的 localStorage 随记库，主界面「随记」页与阅读器侧栏立即同步。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { QuickNoteContext, QuickNoteTarget } from '../../../shared/quickNoteTypes'
import { createQuickNote, quickNoteTargetLabel } from './quickNotes'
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
  const [content, setContent] = useState('')
  const [title, setTitle] = useState('')
  const [targetValue, setTargetValue] = useState('standalone')
  const [context, setContext] = useState<QuickNoteContext>({ kind: 'standalone' })
  const [notice, setNotice] = useState('')
  const contentRef = useRef<HTMLTextAreaElement>(null)
  const titleRef = useRef<HTMLInputElement>(null)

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

  const save = (): void => {
    const text = content.trim()
    if (!text && !title.trim()) {
      setNotice('先写点什么，或填一个标题')
      contentRef.current?.focus()
      return
    }
    const selected = options.find((item) => item.value === targetValue)
    const target = selected?.target ?? { kind: 'standalone' as const }
    const saved = createQuickNote({ title: title.trim(), content: text, target })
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

  return (
    <div className="cw-quicknote-popup" onKeyDown={onKeyDown}>
      <div className="cw-quicknote-body">
        <input
          ref={titleRef}
          className="cw-quicknote-title"
          type="text"
          value={title}
          placeholder="标题（可选，留空自动取第一行）"
          aria-label="随记标题"
          onChange={(event) => setTitle(event.target.value)}
        />
        <textarea
          ref={contentRef}
          className="cw-quicknote-content"
          value={content}
          placeholder="记点什么…"
          aria-label="随记内容"
          onChange={(event) => setContent(event.target.value)}
        />
        <label className="cw-quicknote-field cw-quicknote-target-field">
          <span>保存位置</span>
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
      </div>
      <footer className="cw-quicknote-foot">
        <span className="cw-quicknote-notice" role="status">
          {notice || (selectedOption ? `保存到：${selectedOption.label}` : '')}
        </span>
        <span className="cw-quicknote-tip">Ctrl+Enter 保存 · Esc 关闭</span>
        <button type="button" className="cw-quicknote-btn" onClick={close}>
          取消
        </button>
        <button
          type="button"
          className="cw-quicknote-btn is-primary"
          data-quicknote-save
          onClick={save}
        >
          保存随记
        </button>
      </footer>
    </div>
  )
}
