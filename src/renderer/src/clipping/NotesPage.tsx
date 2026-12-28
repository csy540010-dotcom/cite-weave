/**
 * 笔记库：展示保存到「笔记库」的网页/小红书剪藏。
 * 每条笔记包含题目、附件（全部图片）、摘要（AI助手生成）、关键词（标签）与链接。
 */
import { useEffect, useMemo, useState } from 'react'
import type { ClipRecord } from '../../../shared/clippingTypes'
import { readAiConfigForTranslation } from '../settings/translationConfig'
import ClipImageGallery from './ClipImageGallery'
import NotesRelationGraph, { type RelationEdge } from './NotesRelationGraph'
import './clipping.css'

function formatDateTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

function isNotesClip(clip: ClipRecord): boolean {
  return clip.destination !== 'library'
}

/** 类似 Obsidian 的网络树：按共享标签 / 关键词建立连线，保留每个节点最强的若干关联。 */
function relationTerms(clip: ClipRecord): Set<string> {
  const terms = new Set<string>()
  for (const tag of clip.tags ?? []) {
    const value = tag.trim().toLowerCase()
    if (value) terms.add(`t:${value}`)
  }
  const text = `${clip.title} ${clip.summary ?? ''}`.toLowerCase()
  for (const word of text.match(/[a-z0-9]{3,}/g) ?? []) terms.add(`w:${word}`)
  for (const run of text.match(/[\u4e00-\u9fff]{2,}/g) ?? []) {
    for (let i = 0; i < run.length - 1; i += 1) terms.add(`c:${run.slice(i, i + 2)}`)
  }
  return terms
}

function buildClipRelations(clips: ClipRecord[]): RelationEdge[] {
  const termMap = new Map<string, Set<string>>()
  clips.forEach((clip) => {
    termMap.set(clip.id, relationTerms(clip))
  })
  const raw: RelationEdge[] = []
  for (let i = 0; i < clips.length; i += 1) {
    for (let j = i + 1; j < clips.length; j += 1) {
      const a = clips[i]
      const b = clips[j]
      const setA = termMap.get(a.id) ?? new Set<string>()
      const setB = termMap.get(b.id) ?? new Set<string>()
      let tagWeight = 0
      let tokenWeight = 0
      const shared: string[] = []
      for (const term of setA) {
        if (!setB.has(term)) continue
        const isTag = term.startsWith('t:')
        if (isTag) tagWeight += 3
        else tokenWeight += 1
        if (shared.length < 4 && (isTag || shared.length < 2)) {
          shared.push(term.replace(/^[twc]:/, ''))
        }
      }
      const weight = tagWeight + Math.min(4, tokenWeight)
      if (weight <= 0) continue
      raw.push({ a: a.id, b: b.id, weight, shared })
    }
  }
  const kept = new Map<string, RelationEdge[]>()
  raw.sort((x, y) => y.weight - x.weight)
  for (const edge of raw) {
    const listA = kept.get(edge.a) ?? []
    const listB = kept.get(edge.b) ?? []
    if (listA.length >= 3 && listB.length >= 3) continue
    listA.push(edge)
    listB.push(edge)
    kept.set(edge.a, listA)
    kept.set(edge.b, listB)
  }
  const edges = Array.from(new Set(Array.from(kept.values()).flat()))
  return edges
}

export default function NotesPage({
  onOpenInBrowser
}: {
  /** 在应用内置浏览器打开原文；不传时只提供系统浏览器入口。 */
  onOpenInBrowser?: (url: string) => void
} = {}) {
  const [clips, setClips] = useState<ClipRecord[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [aiBusy, setAiBusy] = useState(false)
  const [aiError, setAiError] = useState('')
  const [editingSummary, setEditingSummary] = useState(false)
  const [summaryDraft, setSummaryDraft] = useState('')
  const [textExpanded, setTextExpanded] = useState(false)
  const [notice, setNotice] = useState('')
  const [viewMode, setViewMode] = useState<'list' | 'relation'>('list')

  const aiConfig = readAiConfigForTranslation()

  const refresh = async (preferId?: string | null) => {
    setError('')
    try {
      const list = await window.api.clipList()
      const notes = list.filter(isNotesClip)
      setClips(notes)
      setSelectedId((previous) => {
        const candidate = preferId ?? previous
        if (candidate && notes.some((item) => item.id === candidate)) return candidate
        return notes[0]?.id ?? null
      })
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return clips
    return clips.filter((clip) =>
      [clip.title, clip.author ?? '', clip.url, clip.text, clip.summary, clip.tags.join(' ')]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    )
  }, [clips, query])

  const selected = clips.find((clip) => clip.id === selectedId) ?? null

  const relationEdges = useMemo(() => buildClipRelations(filtered), [filtered])

  useEffect(() => {
    setEditingSummary(false)
    setSummaryDraft(selected?.summary ?? '')
    setAiError('')
    setTextExpanded(false)
  }, [selectedId, selected?.summary])

  const replaceClip = (record: ClipRecord) => {
    setClips((previous) => previous.map((item) => (item.id === record.id ? record : item)))
  }

  const generateSummary = async () => {
    if (!selected || aiBusy) return
    if (!aiConfig) {
      setAiError('尚未配置 AI 接口，请先在「设置 → AI 识别」中完成配置。')
      return
    }
    setAiBusy(true)
    setAiError('')
    try {
      const result = await window.api.clipSummarize({
        title: selected.title,
        text: selected.text || selected.selection || selected.description || '',
        tags: selected.tags,
        ai: aiConfig
      })
      const patch: { summary: string; tags?: string[] } = { summary: result.summary }
      if (selected.tags.length === 0 && result.keywords.length > 0) {
        patch.tags = result.keywords.slice(0, 12)
      }
      const updated = await window.api.clipUpdate(selected.id, patch)
      replaceClip(updated)
      setSummaryDraft(updated.summary)
      setNotice('已用 AI助手生成摘要')
    } catch (caught) {
      setAiError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setAiBusy(false)
    }
  }

  const saveSummary = async () => {
    if (!selected) return
    try {
      const updated = await window.api.clipUpdate(selected.id, { summary: summaryDraft.trim() })
      replaceClip(updated)
      setEditingSummary(false)
      setNotice('摘要已保存')
    } catch (caught) {
      setAiError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const removeClip = async () => {
    if (!selected) return
    if (!window.confirm(`确定删除「${selected.title}」？保存的图片附件也会一并删除。`)) return
    try {
      await window.api.clipDelete(selected.id)
      setNotice('已删除该笔记')
      await refresh(null)
    } catch (caught) {
      setAiError(caught instanceof Error ? caught.message : String(caught))
    }
  }

  const openUrl = (url: string) => {
    if (!url) return
    if (onOpenInBrowser) onOpenInBrowser(url)
    else void window.api.openExternalUrl(url)
  }

  return (
    <div className="cw-notes-page">
      <aside className="cw-notes-list-pane" aria-label="笔记列表">
        <div className="cw-notes-list-head">
          <h1>笔记库</h1>
          <input
            className="cw-notes-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索题目、正文、标签"
            aria-label="搜索笔记"
          />
        </div>
        {viewMode === 'list' ? (
          <div
            className="cw-notes-list"
            onClick={(event) => {
              if (event.target === event.currentTarget) {
                setSelectedId(null)
                setNotice('')
              }
            }}
          >
            {loading ? (
              <div className="cw-notes-empty"><span>正在读取笔记…</span></div>
            ) : filtered.length === 0 ? (
              <div className="cw-notes-empty">
                <strong>{clips.length === 0 ? '还没有笔记' : '没有匹配的笔记'}</strong>
              </div>
            ) : (
              filtered.map((clip) => (
                <button
                  key={clip.id}
                  type="button"
                  className={`cw-notes-item ${clip.id === selectedId ? 'active' : ''}`}
                  onClick={() => { setSelectedId(clip.id); setNotice('') }}
                >
                  <span className="cw-notes-item-title">{clip.title}</span>
                  <span className="cw-notes-item-meta">
                    <span className={`cw-clip-site-badge site-${clip.site}`}>
                      {clip.site === 'xiaohongshu' ? '小红书' : '文章'}
                    </span>
                    <span>{formatDateTime(clip.savedAt)}</span>
                    {clip.images.length > 0 && <span>{clip.images.length} 图</span>}
                  </span>
                  {(clip.summary || clip.text) && (
                    <span className="cw-notes-item-summary">{clip.summary || clip.text}</span>
                  )}
                </button>
              ))
            )}
          </div>
        ) : (
          <div className="cw-notes-relation" aria-label="关联模式">
            <NotesRelationGraph
              clips={filtered}
              edges={relationEdges}
              selectedId={selectedId}
              onSelect={(id) => {
                setSelectedId(id)
                setNotice('')
              }}
              onClear={() => {
                setSelectedId(null)
                setNotice('')
              }}
            />
          </div>
        )}
        <div className="cw-notes-list-foot">
          <div className="cw-notes-mode-switch" role="group" aria-label="笔记库视图">
            <button
              type="button"
              className={viewMode === 'list' ? 'active' : ''}
              onClick={() => setViewMode('list')}
            >
              列表
            </button>
            <button
              type="button"
              className={viewMode === 'relation' ? 'active' : ''}
              onClick={() => setViewMode('relation')}
            >
              关联模式
            </button>
          </div>
        </div>
      </aside>

      <section className="cw-notes-detail-pane" aria-label="笔记详情">
        {error && <div className="cw-notes-error">{error}</div>}
        {!selected ? (
          <div className="cw-notes-empty">
            <strong>选择左侧笔记查看详情</strong>
          </div>
        ) : (
          <div className="cw-notes-detail">
            <div className="cw-notes-detail-head">
              <h2>{selected.title}</h2>
              <div className="cw-notes-detail-actions">
                <button type="button" className="cw-notes-btn primary" onClick={() => openUrl(selected.url)} title="在应用内置浏览器打开原文">
                  内置浏览器打开原文
                </button>
                <button
                  type="button"
                  className="cw-notes-btn"
                  onClick={() => { if (selected.url) void window.api.openExternalUrl(selected.url) }}
                  title="在系统浏览器打开原链接"
                >
                  系统浏览器
                </button>
                <button
                  type="button"
                  className="cw-notes-btn"
                  onClick={() => {
                    if (navigator.clipboard) {
                      void navigator.clipboard.writeText(selected.url)
                      setNotice('已复制链接')
                    }
                  }}
                >
                  复制链接
                </button>
                <button type="button" className="cw-notes-btn danger" onClick={() => { void removeClip() }}>
                  删除
                </button>
              </div>
            </div>

            {notice && <div className="cw-notes-hint">{notice}</div>}

            <section className="cw-notes-section">
              <h3>信息</h3>
              <div className="cw-notes-meta-grid">
                <div className="cw-notes-meta-item"><span>题目</span><strong>{selected.title}</strong></div>
                <div className="cw-notes-meta-item">
                  <span>站点</span>
                  <strong>{selected.site === 'xiaohongshu' ? '小红书' : '文章'}</strong>
                </div>
                <div className="cw-notes-meta-item"><span>作者</span><strong>{selected.author || '未识别'}</strong></div>
                <div className="cw-notes-meta-item"><span>发布时间</span><strong>{selected.publishedAt || '未识别'}</strong></div>
                <div className="cw-notes-meta-item"><span>抓取时间</span><strong>{formatDateTime(selected.savedAt)}</strong></div>
                <div className="cw-notes-meta-item">
                  <span>链接</span>
                  <strong>
                    <a
                      className="cw-notes-link"
                      href={selected.url}
                      title={selected.url}
                      onClick={(event) => {
                        event.preventDefault()
                        openUrl(selected.url)
                      }}
                    >
                      {selected.url}
                    </a>
                  </strong>
                </div>
              </div>
            </section>

            <section className="cw-notes-section">
              <h3>附件（图片 {selected.images.length} 张）</h3>
              {selected.failedImages > 0 && (
                <div className="cw-notes-hint">
                  有 {selected.failedImages} 张图片未能下载（可能受站点防盗链或登录限制）。
                </div>
              )}
              <ClipImageGallery images={selected.images} emptyText="该条剪藏没有可预览的图片" />
            </section>

            <section className="cw-notes-section">
              <div className="cw-clip-field-head">
                <h3>摘要（AI助手）</h3>
                <span className="cw-clip-field-actions">
                  {!editingSummary && (
                    <button
                      type="button"
                      className="cw-clip-link-btn"
                      onClick={() => { setSummaryDraft(selected.summary); setEditingSummary(true) }}
                    >
                      编辑
                    </button>
                  )}
                  <button
                    type="button"
                    className="cw-clip-link-btn"
                    onClick={() => { void generateSummary() }}
                    disabled={aiBusy || editingSummary || !aiConfig}
                    title={aiConfig ? '调用 AI助手生成摘要与关键词' : '请先在设置页配置 AI 接口'}
                  >
                    {aiBusy ? '正在生成摘要…' : selected.summary ? '重新生成摘要' : 'AI 生成摘要'}
                  </button>
                </span>
              </div>
              {!aiConfig && (
                <div className="cw-notes-hint">尚未配置 AI 接口，可先在「设置 → AI 识别」配置后生成摘要。</div>
              )}
              {aiError && <div className="cw-notes-error">{aiError}</div>}
              {editingSummary ? (
                <>
                  <textarea
                    className="cw-notes-edit-textarea"
                    value={summaryDraft}
                    onChange={(event) => setSummaryDraft(event.target.value)}
                    placeholder="填写或编辑摘要"
                  />
                  <div className="cw-clip-field-actions">
                    <button type="button" className="cw-notes-btn primary" onClick={() => { void saveSummary() }}>保存</button>
                    <button
                      type="button"
                      className="cw-notes-btn"
                      onClick={() => { setEditingSummary(false); setSummaryDraft(selected.summary) }}
                    >
                      取消
                    </button>
                  </div>
                </>
              ) : selected.summary ? (
                <p className="cw-notes-text">{selected.summary}</p>
              ) : (
                <div className="cw-notes-hint">暂无总结</div>
              )}
            </section>

            <section className="cw-notes-section">
              <h3>关键词（标签）</h3>
              {selected.tags.length > 0 ? (
                <div className="cw-notes-tags">
                  {selected.tags.map((tag) => <span className="cw-notes-tag" key={tag}>#{tag}</span>)}
                </div>
              ) : (
                <div className="cw-notes-hint">暂无标签</div>
              )}
            </section>

            <section className="cw-notes-section">
              <div className="cw-clip-field-head">
                <h3>正文</h3>
                {selected.text.length > 900 && (
                  <button type="button" className="cw-clip-link-btn" onClick={() => setTextExpanded((value) => !value)}>
                    {textExpanded ? '收起' : '展开全文'}
                  </button>
                )}
              </div>
              {selected.text ? (
                <p className={`cw-notes-text ${selected.text.length > 900 && !textExpanded ? 'clamped' : ''}`}>
                  {selected.text}
                </p>
              ) : (
                <div className="cw-notes-hint">未抓取到正文文本</div>
              )}
            </section>
          </div>
        )}
      </section>
    </div>
  )
}
