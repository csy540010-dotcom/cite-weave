/**
 * 文献抓取弹窗：展示并编辑从内置浏览器提取的文献题录（题目/作者/年份/期刊/DOI/摘要/关键词等）
 * 与已下载的 PDF 附件；固定保存到「文献库」，并提供原页跳转。
 */
import { useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type {
  LiteratureCaptureDraft,
  LiteratureItemType,
  LiteratureSavePayload
} from '../../../shared/clippingTypes'
import './clipping.css'

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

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

const ITEM_TYPE_OPTIONS: Array<{ value: LiteratureItemType; label: string }> = [
  { value: 'journalArticle', label: '期刊文章' },
  { value: 'conferencePaper', label: '会议论文' },
  { value: 'thesis', label: '学位论文' },
  { value: 'book', label: '图书' },
  { value: 'bookChapter', label: '书籍章节' },
  { value: 'other', label: '其他' }
]

const FIELD_LABELS: Record<string, string> = {
  title: '题目',
  authors: '作者',
  year: '年份',
  journal: '期刊/来源',
  publisher: '出版商',
  doi: 'DOI',
  issn: 'ISSN',
  volume: '卷',
  issue: '期',
  pages: '页码',
  abstract: '摘要',
  keywords: '关键词',
  itemType: '文献类型'
}

export default function LiteratureClipDialog({
  draft,
  onCancel,
  onSaved
}: {
  draft: LiteratureCaptureDraft
  onCancel: () => void
  onSaved: (payload: LiteratureSavePayload) => void
}) {
  const [title, setTitle] = useState(draft.title || '')
  const [authorsText, setAuthorsText] = useState((draft.authors ?? []).join(', '))
  const [year, setYear] = useState(draft.year || '')
  const [journal, setJournal] = useState(draft.journal || '')
  const [publisher, setPublisher] = useState(draft.publisher || '')
  const [doi, setDoi] = useState(draft.doi || '')
  const [issn, setIssn] = useState(draft.issn || '')
  const [volume, setVolume] = useState(draft.volume || '')
  const [issue, setIssue] = useState(draft.issue || '')
  const [pages, setPages] = useState(draft.pages || '')
  const [abstractText, setAbstractText] = useState(draft.abstract || '')
  const [keywords, setKeywords] = useState<string[]>(draft.keywords ?? [])
  const [keywordInput, setKeywordInput] = useState('')
  const [itemType, setItemType] = useState<LiteratureItemType>(draft.itemType || 'other')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const attachment = draft.attachment
  const screenshot = draft.screenshot
  const enrichment = draft.enrichment

  const journalLabel = itemType === 'thesis' ? '学位授予单位' : itemType === 'conferencePaper' ? '会议名称' : itemType === 'book' || itemType === 'bookChapter' ? '图书/丛书' : '期刊'

  const addKeywords = (raw: string) => {
    const parts = raw
      .split(/[,，;；\n#]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= 60)
    if (parts.length === 0) return
    setKeywords((previous) => {
      const next = [...previous]
      for (const part of parts) {
        if (!next.some((item) => item.toLowerCase() === part.toLowerCase())) next.push(part)
      }
      return next.slice(0, 30)
    })
    setKeywordInput('')
  }

  const handleCancel = () => {
    if (saving) return
    const discard = [attachment?.path, screenshot?.path].filter((item): item is string => Boolean(item))
    if (discard.length > 0) {
      void window.api.clipDiscardImages(discard).catch(() => 0)
    }
    onCancel()
  }

  const handleSave = () => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      const finalTitle = title.trim() || draft.title || draft.url
      let mergedKeywords = keywords
      if (keywordInput.trim()) {
        const extra = keywordInput
          .split(/[,，;；\n#]+/)
          .map((item) => item.trim())
          .filter((item) => item.length > 0 && item.length <= 60)
        mergedKeywords = [...keywords]
        for (const part of extra) {
          if (!mergedKeywords.some((item) => item.toLowerCase() === part.toLowerCase())) mergedKeywords.push(part)
        }
        mergedKeywords = mergedKeywords.slice(0, 30)
      }
      const authors = authorsText
        .split(/[,，;；、\n]+/)
        .map((item) => item.trim())
        .filter((item) => item.length > 0 && item.length <= 80)
        .slice(0, 60)
      const payload: LiteratureSavePayload = {
        ...draft,
        title: finalTitle,
        authors,
        year: year.trim(),
        journal: journal.trim(),
        publisher: publisher.trim(),
        doi: doi.trim().replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi\s*[:：]\s*/i, '').trim(),
        issn: issn.trim(),
        volume: volume.trim(),
        issue: issue.trim(),
        pages: pages.trim(),
        abstract: abstractText.trim(),
        keywords: mergedKeywords,
        itemType,
        savedAt: new Date().toISOString(),
        libraryRecordId: `litlib-${draft.draftId}`
      }
      onSaved(payload)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const enrichmentSummary = useMemo(() => {
    if (!enrichment) return ''
    if (enrichment.applied && enrichment.filledFields.length > 0) {
      const labels = enrichment.filledFields.map((field) => FIELD_LABELS[field] || field)
      return `已通过 ${enrichment.sources.join('、')} 补全：${labels.join('、')}`
    }
    if (enrichment.note) return enrichment.note
    return ''
  }, [enrichment])

  const openOriginal = () => {
    if (draft.url) void window.api.openExternalUrl(draft.url)
  }

  return createPortal(
    <div className="cw-clip-backdrop">
      <div className="cw-clip-dialog" role="dialog" aria-modal="true" aria-label="抓取文献题录">
        <header className="cw-clip-head">
          <div className="cw-clip-head-text">
            <span className="cw-clip-site-badge site-literature">文献</span>
            <strong>文献抓取</strong>
            <span className="cw-clip-head-url" title={draft.url}>{draft.siteName || draft.url}</span>
            <button type="button" className="cw-clip-link-btn" onClick={openOriginal} title="在系统浏览器打开原页面">
              原页跳转
            </button>
          </div>
          <button type="button" className="cw-clip-close" title="关闭" aria-label="关闭文献抓取弹窗" onClick={handleCancel} disabled={saving}>×</button>
        </header>

        <div className="cw-clip-body">
          <section className="cw-clip-fields">
            <label className="cw-clip-field">
              <span>题目</span>
              <input
                type="text"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="文献题目"
              />
            </label>

            <div className="cw-clip-grid-2">
              <label className="cw-clip-field">
                <span>作者（逗号分隔）</span>
                <input
                  type="text"
                  value={authorsText}
                  onChange={(event) => setAuthorsText(event.target.value)}
                  placeholder="张三, 李四 或 John Smith, Jane Doe"
                />
              </label>
              <label className="cw-clip-field">
                <span>年份</span>
                <input type="text" value={year} onChange={(event) => setYear(event.target.value)} placeholder="如 2024" />
              </label>
            </div>

            <div className="cw-clip-grid-2">
              <label className="cw-clip-field">
                <span>{journalLabel}</span>
                <input
                  type="text"
                  value={journal}
                  onChange={(event) => setJournal(event.target.value)}
                  placeholder={journalLabel}
                />
              </label>
              <label className="cw-clip-field">
                <span>文献类型</span>
                <select value={itemType} onChange={(event) => setItemType(event.target.value as LiteratureItemType)}>
                  {ITEM_TYPE_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
            </div>

            <div className="cw-clip-grid-3">
              <label className="cw-clip-field">
                <span>DOI</span>
                <input type="text" value={doi} onChange={(event) => setDoi(event.target.value)} placeholder="10.xxxx/xxxxx" />
              </label>
              <label className="cw-clip-field">
                <span>ISSN</span>
                <input type="text" value={issn} onChange={(event) => setIssn(event.target.value)} placeholder="1234-5678" />
              </label>
              <label className="cw-clip-field">
                <span>出版商</span>
                <input type="text" value={publisher} onChange={(event) => setPublisher(event.target.value)} placeholder="出版商" />
              </label>
            </div>

            <div className="cw-clip-grid-3">
              <label className="cw-clip-field">
                <span>卷</span>
                <input type="text" value={volume} onChange={(event) => setVolume(event.target.value)} placeholder="卷" />
              </label>
              <label className="cw-clip-field">
                <span>期</span>
                <input type="text" value={issue} onChange={(event) => setIssue(event.target.value)} placeholder="期" />
              </label>
              <label className="cw-clip-field">
                <span>页码</span>
                <input type="text" value={pages} onChange={(event) => setPages(event.target.value)} placeholder="起止页码" />
              </label>
            </div>

            <label className="cw-clip-field">
              <span>摘要</span>
              <textarea
                className="cw-clip-textarea"
                value={abstractText}
                onChange={(event) => setAbstractText(event.target.value)}
                rows={5}
                placeholder="摘要（可编辑）"
              />
            </label>

            <div className="cw-clip-field">
              <span>关键词</span>
              <div className="cw-clip-tags">
                {keywords.map((keyword) => (
                  <span className="cw-clip-tag" key={keyword}>
                    {keyword}
                    <button
                      type="button"
                      title={`移除关键词 ${keyword}`}
                      aria-label={`移除关键词 ${keyword}`}
                      onClick={() => setKeywords((previous) => previous.filter((item) => item !== keyword))}
                    >×</button>
                  </span>
                ))}
                <input
                  type="text"
                  className="cw-clip-tag-input"
                  value={keywordInput}
                  onChange={(event) => setKeywordInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ',') {
                      event.preventDefault()
                      addKeywords(keywordInput)
                    }
                  }}
                  onBlur={() => { if (keywordInput.trim()) addKeywords(keywordInput) }}
                  placeholder="输入关键词后回车"
                />
              </div>
            </div>
          </section>

          <section className="cw-clip-media">
            <div className="cw-clip-field">
              <span>来源与原页</span>
              <div className="cw-clip-meta">
                <div className="cw-clip-meta-item"><span>来源站点</span><strong>{draft.siteName || '网页'}</strong></div>
                <div className="cw-clip-meta-item"><span>抓取时间</span><strong>{formatDateTime(draft.capturedAt)}</strong></div>
                <div className="cw-clip-meta-item cw-clip-meta-wide">
                  <span>原页</span>
                  <strong title={draft.url}>{draft.url}</strong>
                </div>
              </div>
              <div className="cw-clip-origin-actions">
                <button type="button" className="cw-clip-link-btn" onClick={openOriginal} title="在系统浏览器打开原页面">
                  原页跳转
                </button>
                <button
                  type="button"
                  className="cw-clip-link-btn"
                  onClick={() => {
                    if (navigator.clipboard) void navigator.clipboard.writeText(draft.url)
                  }}
                >
                  复制原页链接
                </button>
              </div>
              {enrichmentSummary && <div className="cw-clip-hint">{enrichmentSummary}</div>}
            </div>

            <div className="cw-clip-field">
              <span>PDF 附件</span>
              {attachment ? (
                <div className="cw-lit-attachment">
                  <strong title={attachment.fileName}>{attachment.fileName}</strong>
                  <small>{formatSize(attachment.size)} · 已保存到本地附件目录</small>
                </div>
              ) : draft.attachmentSkipped ? (
                <div className="cw-clip-hint">已在「插件 → 文献抓取」设置中关闭「保存附件（PDF 或截图）」。</div>
              ) : draft.attachmentError ? (
                <div className="cw-clip-hint warn">{draft.attachmentError}</div>
              ) : (
                <div className="cw-clip-hint">当前页面未检测到可下载的 PDF 附件。</div>
              )}
              {draft.pdfUrl && !attachment && (
                <div className="cw-clip-hint" title={draft.pdfUrl}>
                  页面检测到的 PDF 地址：{draft.pdfUrl}
                </div>
              )}
            </div>

            <div className="cw-clip-field">
              <span>页面截图</span>
              {screenshot ? (
                <div className="cw-lit-attachment">
                  <strong title={screenshot.fileName}>{screenshot.fileName}</strong>
                  <small>{formatSize(screenshot.size)} · 无可用 PDF，已保存当前页面截图（不绕过付费/登录限制）</small>
                </div>
              ) : draft.attachmentSkipped ? (
                <div className="cw-clip-hint">已在「插件 → 文献抓取」设置中关闭「保存附件（PDF 或截图）」，未保存页面截图。</div>
              ) : attachment ? (
                <div className="cw-clip-hint">已保存开放获取 / 页面 PDF，无需页面截图。</div>
              ) : draft.screenshotError ? (
                <div className="cw-clip-hint warn">页面截图失败：{draft.screenshotError}</div>
              ) : (
                <div className="cw-clip-hint">页面没有可下载的 PDF 时，会自动保存当前页面截图作为替代附件。</div>
              )}
            </div>

            <p className="cw-clip-media-note">
              保存后会写入文献库：可在文献详情中查看完整题录、阅读 PDF / 网页截图附件，并通过「原页跳转」回到来源页面。
            </p>
          </section>
        </div>

        <footer className="cw-clip-foot">
          <span className="cw-clip-hint">保存位置：文献库（题录 + PDF 或页面截图附件；不做帖子/文章抓取）。</span>
          <div className="cw-clip-foot-actions">
            {saveError && <span className="cw-clip-hint error">{saveError}</span>}
            <button type="button" onClick={handleCancel} disabled={saving}>取消</button>
            <button type="button" className="cw-clip-primary" onClick={handleSave} disabled={saving}>
              {saving ? '保存中…' : '保存到文献库'}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body
  )
}
