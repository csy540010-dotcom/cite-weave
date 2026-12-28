/**
 * 阅读器左侧栏「术语集」面板（内置插件 builtin.terminology 的界面）：
 * - 顶部三个按钮选择术语集使用方式：术语版 / 对照版 / 仅收藏，划词翻译弹层与全文翻译随之为变化；
 * - 收藏「原文术语 → 规范译名」，可搜索、可删除；
 * - 支持从划词工具条 / 翻译弹层预填（draft），阅读中随手收藏；
 * - 修改术语或使用方式后阅读器会刷新术语签名，旧译文自动失效。
 */
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  TERMINOLOGY_MODE_OPTIONS,
  type TermEntry,
  type TerminologyMode
} from '../../../shared/terminologyTypes'

export type TermDraft = {
  source: string
  target: string
  nonce: number
}

type TerminologyPanelProps = {
  terms: TermEntry[]
  /** 内置插件是否开启（关闭时术语不参与翻译）。 */
  pluginEnabled: boolean
  /** 当前术语集使用方式（三个按钮之一）。 */
  mode: TerminologyMode
  draft: TermDraft | null
  onDraftConsumed?: () => void
  onAdd: (input: { source: string; target: string }) => Promise<void> | void
  onRemove: (id: string) => Promise<void> | void
  onModeChange: (mode: TerminologyMode) => Promise<void> | void
}

export default function TerminologyPanel({
  terms,
  pluginEnabled,
  mode,
  draft,
  onDraftConsumed,
  onAdd,
  onRemove,
  onModeChange
}: TerminologyPanelProps) {
  const [source, setSource] = useState('')
  const [target, setTarget] = useState('')
  const [query, setQuery] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [modeSaving, setModeSaving] = useState<TerminologyMode | null>(null)
  const [modeError, setModeError] = useState('')
  const sourceRef = useRef<HTMLInputElement>(null)
  const targetRef = useRef<HTMLInputElement>(null)

  // 从划词 / 翻译弹层带入：英文预填到原文、中文预填到译名，另一侧自动聚焦。
  useEffect(() => {
    if (!draft) return
    setSource(draft.source || '')
    setTarget(draft.target || '')
    setError('')
    if (!draft.target) targetRef.current?.focus()
    else if (!draft.source) sourceRef.current?.focus()
    onDraftConsumed?.()
  }, [draft, onDraftConsumed])

  const changeMode = async (next: TerminologyMode) => {
    if (next === mode || modeSaving) return
    setModeSaving(next)
    setModeError('')
    try {
      await onModeChange(next)
    } catch (caught) {
      setModeError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setModeSaving(null)
    }
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const list = needle
      ? terms.filter(
          (term) =>
            term.source.toLowerCase().includes(needle) ||
            term.target.toLowerCase().includes(needle) ||
            (term.note ?? '').toLowerCase().includes(needle)
        )
      : terms
    return [...list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  }, [terms, query])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const sourceText = source.replace(/\s+/g, ' ').trim()
    const targetText = target.replace(/\s+/g, ' ').trim()
    if (!sourceText || !targetText) {
      setError('请同时填写原文术语和规范译名。')
      return
    }
    setSaving(true)
    setError('')
    try {
      await onAdd({ source: sourceText, target: targetText })
      setSource('')
      setTarget('')
      sourceRef.current?.focus()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="cw-reader-side-head">
        <strong>术语集</strong>
        {terms.length > 0 && <span>{terms.length} 条</span>}
      </div>
      <div className="cw-reader-side-body cw-term-panel">
        <div className="cw-term-modes" role="group" aria-label="术语集使用方式">
          {TERMINOLOGY_MODE_OPTIONS.map((option) => {
            const active = option.id === mode
            const busy = modeSaving === option.id
            return (
              <button
                key={option.id}
                type="button"
                className={`cw-term-mode ${active ? 'active' : ''}`}
                aria-pressed={active}
                data-term-mode={option.id}
                title={option.hint}
                disabled={Boolean(modeSaving) && !busy}
                onClick={() => void changeMode(option.id)}
              >
                {busy ? '保存中…' : option.label}
              </button>
            )
          })}
        </div>
        {!pluginEnabled && (
          <p className="cw-term-hint is-off">术语集插件已关闭</p>
        )}
        {modeError && (
          <div className="cw-term-error" role="alert">
            {modeError}
          </div>
        )}
        <form className="cw-term-form" onSubmit={submit}>
          <input
            ref={sourceRef}
            type="text"
            value={source}
            placeholder="原文术语"
            aria-label="原文术语"
            onChange={(event) => setSource(event.target.value)}
          />
          <input
            ref={targetRef}
            type="text"
            value={target}
            placeholder="规范译名"
            aria-label="规范译名"
            onChange={(event) => setTarget(event.target.value)}
          />
          {error && <div className="cw-term-error" role="alert">{error}</div>}
          <button type="submit" className="cw-term-add" disabled={saving}>
            {saving ? '保存中…' : '添加'}
          </button>
        </form>
        {terms.length > 4 && (
          <input
            type="search"
            className="cw-term-search"
            value={query}
            placeholder="搜索术语…"
            aria-label="搜索术语"
            onChange={(event) => setQuery(event.target.value)}
          />
        )}
        {terms.length === 0 ? (
          <div className="cw-reader-side-empty">
            <strong>还没有术语</strong>
          </div>
        ) : filtered.length === 0 ? (
          <div className="cw-reader-side-empty">
            <strong>没有匹配的术语</strong>
          </div>
        ) : (
          <div className="cw-term-list">
            {filtered.map((term) => (
              <div key={term.id} className="cw-term-row" data-term-id={term.id}>
                <div className="cw-term-pair">
                  <span className="cw-term-source" title={term.source}>{term.source}</span>
                  <span className="cw-term-arrow" aria-hidden="true">→</span>
                  <span className="cw-term-target" title={term.target}>{term.target}</span>
                </div>
                <button
                  type="button"
                  className="cw-term-remove"
                  title={`删除术语「${term.source}」`}
                  aria-label={`删除术语「${term.source}」`}
                  onClick={() => void onRemove(term.id)}
                >
                  ×
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  )
}
