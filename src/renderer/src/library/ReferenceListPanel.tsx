/**
 * 文献详情「引用文献」栏目：展示论文引用的参考文献列表。
 * - 数据来源：主进程多源合并（OpenAlex + Crossref + Semantic Scholar）并叠加本地 PDF 文本层的参考文献表；
 * - 每条可通过内置浏览器或系统外部浏览器直达；
 * - 有 DOI 或开放获取 PDF 地址时可直接抓取 PDF 并保存到文献库（不打开阅读器/浏览器）；
 * - 没有 PDF 的条目也可以「引用」：仅把题录加入文献库，之后在引用选文献窗里可直接选用。
 */
import { useEffect, useRef, useState } from 'react'
import type { PaperReferenceItem, PaperReferencesResult } from '../../../shared/referencesTypes'
import {
  mergePdfWithApiReferences,
  parsePdfBibliography,
  type PdfBibliographyEntry
} from './pdfBibliography'
import { normalizeExternalUrl } from '../../../shared/externalUrl'

const referenceCache = new Map<string, PaperReferencesResult>()

/** 该条引用可直达的地址：原始链接 → DOI → 开放获取 PDF，全部规范化并校验协议。 */
function referenceDirectUrl(item: PaperReferenceItem): string {
  return (
    normalizeExternalUrl(item.url) ||
    normalizeExternalUrl(item.doi ? `https://doi.org/${encodeURI(item.doi)}` : '') ||
    normalizeExternalUrl(item.openAccessPdfUrl)
  )
}

/** 没有直达地址时的兜底入口：百度学术按标题 + 第一作者 + 年份检索。 */
function referenceScholarUrl(item: PaperReferenceItem): string {
  const query = [item.title, item.authors?.[0] ?? '', item.year].filter(Boolean).join(' ').trim()
  return query ? `https://xueshu.baidu.com/s?wd=${encodeURIComponent(query)}` : ''
}

function ReferenceActionIcon({
  name
}: {
  name: 'pdf' | 'browser' | 'external' | 'search' | 'download' | 'cite'
}) {
  const base = {
    width: 14,
    height: 14,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  if (name === 'pdf') {
    return (
      <svg {...base}>
        <path d="M7 3h7l4 4v14H7z" />
        <path d="M14 3v4h4" />
        <path d="M9.5 13h5M9.5 16.5h5" />
      </svg>
    )
  }
  if (name === 'browser') {
    return (
      <svg {...base}>
        <circle cx="12" cy="12" r="8" />
        <path d="M4 12h16" />
        <path d="M12 4c2.5 2.4 2.5 13.6 0 16M12 4c-2.5 2.4-2.5 13.6 0 16" />
      </svg>
    )
  }
  if (name === 'external') {
    return (
      <svg {...base}>
        <path d="M14 5h5v5" />
        <path d="M19 5l-8 8" />
        <path d="M11 7H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-4" />
      </svg>
    )
  }
  if (name === 'search') {
    return (
      <svg {...base}>
        <circle cx="11" cy="11" r="6" />
        <path d="M20 20l-4.2-4.2" />
      </svg>
    )
  }
  if (name === 'cite') {
    return (
      <svg {...base}>
        <path d="M9.5 6.5c-2.4.8-4 2.9-4 5.4v5.6h5v-5h-3c0-1.6.9-2.9 2.6-3.5z" />
        <path d="M18.5 6.5c-2.4.8-4 2.9-4 5.4v5.6h5v-5h-3c0-1.6.9-2.9 2.6-3.5z" />
      </svg>
    )
  }
  return (
    <svg {...base}>
      <path d="M12 4v10" />
      <path d="M8 11l4 4 4-4" />
      <path d="M5 20h14" />
    </svg>
  )
}

type GrabState = { busy?: boolean; ok?: boolean; message?: string }

type Props = {
  recordId: string
  doi: string
  title: string
  authors: string[]
  year: string
  open: boolean
  onToggleOpen: () => void
  onOpenInBrowser: (url: string) => void
  onGrabPdf: (item: PaperReferenceItem) => Promise<{ ok: boolean; message: string }>
  /** 仅把题录加入文献库（无需 PDF），保存后即可在引用中选用。 */
  onCiteReference?: (item: PaperReferenceItem) => Promise<{ ok: boolean; message: string }>
  /** 读取当前条目 PDF 附件的逐页文本，用于解析论文自己的参考文献表。 */
  loadPdfText?: () => Promise<string[]>
  /** 打开当前条目 PDF 附件并定位到指定页（PDF 解析出的参考文献条目）。 */
  onOpenPdfPage?: (page: number) => void
}

function formatAuthors(authors: string[]): string {
  if (!authors.length) return ''
  if (authors.length <= 3) return authors.join(', ')
  return `${authors.slice(0, 3).join(', ')} 等 ${authors.length} 人`
}

export default function ReferenceListPanel({
  recordId,
  doi,
  title,
  authors,
  year,
  open,
  onToggleOpen,
  onOpenInBrowser,
  onGrabPdf,
  onCiteReference,
  loadPdfText,
  onOpenPdfPage
}: Props) {
  const cacheKey = `${recordId}|${doi.trim().toLowerCase()}|${title.trim()}`
  const [result, setResult] = useState<PaperReferencesResult | null>(
    () => referenceCache.get(cacheKey) ?? null
  )
  const [loading, setLoading] = useState(!referenceCache.has(cacheKey))
  const [error, setError] = useState('')
  const [grabStates, setGrabStates] = useState<Record<string, GrabState>>({})
  const [citeStates, setCiteStates] = useState<Record<string, GrabState>>({})
  const requestRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      requestRef.current += 1
    }
  }, [])

  const load = async (force: boolean): Promise<void> => {
    const cached = referenceCache.get(cacheKey)
    if (!force && cached) {
      setResult(cached)
      setError('')
      setLoading(false)
      return
    }
    const requestId = ++requestRef.current
    setLoading(true)
    setError('')
    try {
      const apiPromise = window.api?.fetchPaperReferences
        ? window.api.fetchPaperReferences({
            doi,
            title,
            authors,
            year,
            limit: 100
          })
        : Promise.reject(new Error('引用文献接口未就绪，请重启应用后重试。'))
      const pdfPromise = loadPdfText
        ? loadPdfText()
            .then((pages) => parsePdfBibliography(pages))
            .catch(() => [] as PdfBibliographyEntry[])
        : Promise.resolve([] as PdfBibliographyEntry[])
      const [apiSettled, pdfEntries] = await Promise.all([
        apiPromise.then(
          (value) => ({ ok: true as const, value }),
          (reason) => ({
            ok: false as const,
            error: reason instanceof Error ? reason : new Error(String(reason))
          })
        ),
        pdfPromise
      ])
      if (!mountedRef.current || requestId !== requestRef.current) return

      const apiResult = apiSettled.ok ? apiSettled.value : null
      const apiItems = apiResult?.status === 'success' ? apiResult.items : []
      const merged = mergePdfWithApiReferences(pdfEntries, apiItems)
      if (merged.length > 0) {
        const sources = Array.from(
          new Set(
            merged.flatMap((item) =>
              item.sources && item.sources.length ? item.sources : item.source ? [item.source] : []
            )
          )
        )
        const notes: string[] = []
        if (apiResult?.status === 'success' && apiResult.message) notes.push(apiResult.message)
        if (pdfEntries.length > 0) notes.push(`已合并本地 PDF 参考文献表（解析 ${pdfEntries.length} 条）。`)
        if (!apiResult || apiResult.status !== 'success') {
          if (apiSettled.ok && apiResult?.message) notes.push(`在线数据源：${apiResult.message}`)
          if (!apiSettled.ok) notes.push(`在线数据源不可用：${apiSettled.error.message}`)
        }
        const next: PaperReferencesResult = {
          status: 'success',
          source: sources.join(' + '),
          items: merged,
          total: Math.max(apiResult?.total ?? 0, merged.length),
          message: notes.join(' ')
        }
        referenceCache.set(cacheKey, next)
        setResult(next)
      } else if (apiResult) {
        referenceCache.set(cacheKey, apiResult)
        setResult(apiResult)
      } else if (!apiSettled.ok) {
        throw apiSettled.error
      }
    } catch (err) {
      if (!mountedRef.current || requestId !== requestRef.current) return
      setError(err instanceof Error ? err.message : '引用文献查询失败')
    } finally {
      if (mountedRef.current && requestId === requestRef.current) setLoading(false)
    }
  }

  useEffect(() => {
    setGrabStates({})
    setCiteStates({})
    setError('')
    setResult(referenceCache.get(cacheKey) ?? null)
    void load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey])

  const grabPdf = async (item: PaperReferenceItem): Promise<void> => {
    setGrabStates((prev) => ({ ...prev, [item.id]: { busy: true } }))
    try {
      const outcome = await onGrabPdf(item)
      if (!mountedRef.current) return
      setGrabStates((prev) => ({ ...prev, [item.id]: { ...outcome } }))
    } catch (err) {
      if (!mountedRef.current) return
      setGrabStates((prev) => ({
        ...prev,
        [item.id]: { ok: false, message: err instanceof Error ? err.message : '抓取失败' }
      }))
    }
  }

  const citeReference = async (item: PaperReferenceItem): Promise<void> => {
    if (!onCiteReference) return
    setCiteStates((prev) => ({ ...prev, [item.id]: { busy: true } }))
    try {
      const outcome = await onCiteReference(item)
      if (!mountedRef.current) return
      setCiteStates((prev) => ({ ...prev, [item.id]: { ...outcome } }))
    } catch (err) {
      if (!mountedRef.current) return
      setCiteStates((prev) => ({
        ...prev,
        [item.id]: { ok: false, message: err instanceof Error ? err.message : '加入文献库失败' }
      }))
    }
  }

  const summaryCount =
    result?.status === 'success'
      ? result.total && result.total > result.items.length
        ? `${result.items.length}/${result.total}`
        : String(result.items.length)
      : null

  const hasList = result?.status === 'success' && result.items.length > 0
  const sourceLabel =
    result?.status === 'success' && result.source
      ? result.source.split('+').length > 1
        ? '多源'
        : result.source
      : '多源'

  return (
    <div className="reference-section">
      <div className="detail-section-head">
        <button
          className="detail-section-toggle"
          type="button"
          aria-expanded={open}
          onClick={onToggleOpen}
        >
          <span className={open ? 'detail-caret open' : 'detail-caret'}>▸</span>
          <span>引用文献</span>
          {summaryCount !== null && <span className="detail-section-count">{summaryCount}</span>}
          <span
            className="reference-source-tag"
            title="引用文献来源：OpenAlex / Crossref / Semantic Scholar / 本地 PDF 文本层"
          >
            {sourceLabel}
          </span>
        </button>
        <button
          className="detail-section-action"
          type="button"
          disabled={loading}
          title="刷新引用文献"
          aria-label="刷新引用文献"
          onClick={() => { void load(true) }}
        >
          {loading ? '获取中…' : '刷新'}
        </button>
      </div>

      {open && (
        <div className="reference-body">
          {loading && !result && (
            <div className="reference-state">正在查询引用文献（OpenAlex / Crossref / Semantic Scholar + 本地 PDF）…</div>
          )}

          {loading && result && (
            <div className="reference-state subtle">正在刷新引用文献…</div>
          )}

          {error && !hasList && (
            <div className="reference-state error">{error}</div>
          )}

          {result && result.status !== 'success' && (
            <div className={`reference-state ${result.status === 'empty' ? '' : 'error'}`}>
              {result.message}
            </div>
          )}

          {result && result.status === 'success' && (
            <>
              {error && <div className="reference-state error">{error}</div>}
              {hasList && (
                <ol className="reference-list">
                  {result.items.map((item, index) => {
                    const grab = grabStates[item.id]
                    const cite = citeStates[item.id]
                    const canGrabPdf = Boolean(item.doi || item.openAccessPdfUrl)
                    const directUrl = referenceDirectUrl(item)
                    const scholarUrl = referenceScholarUrl(item)
                    const authorText = formatAuthors(item.authors)
                    const sourceText = (
                      item.sources && item.sources.length
                        ? item.sources
                        : item.source
                          ? [item.source]
                          : []
                    ).join(' · ')
                    return (
                      <li className="reference-item" key={`${item.id}-${index}`}>
                        <span className="reference-index">{index + 1}</span>
                        <div className="reference-main">
                          {directUrl || scholarUrl ? (
                            <button
                              type="button"
                              className="reference-title reference-title-link"
                              title={
                                (item.raw ? `${item.title}\n${item.raw}\n\n` : `${item.title}\n\n`) +
                                (directUrl
                                  ? `点击在内置浏览器打开：${directUrl}`
                                  : `未找到原文链接，点击在内置浏览器用百度学术搜索该文献`)
                              }
                              onClick={() => onOpenInBrowser(directUrl || scholarUrl)}
                            >
                              {item.title}
                            </button>
                          ) : (
                            <div
                              className="reference-title"
                              title={item.raw ? `${item.title}\n${item.raw}` : item.title}
                            >
                              {item.title}
                            </div>
                          )}
                          {(authorText || item.year || item.venue || item.doi || sourceText) && (
                            <div className="reference-meta">
                              {authorText && <span>{authorText}</span>}
                              {item.year && <span>{item.year}</span>}
                              {item.venue && <span className="reference-venue">{item.venue}</span>}
                              {item.doi && <span className="reference-doi">DOI {item.doi}</span>}
                              {sourceText && <span className="reference-source">{sourceText}</span>}
                            </div>
                          )}
                          <div className="reference-actions">
                            {item.page && onOpenPdfPage && (
                              <button
                                className="reference-icon-action"
                                type="button"
                                title={`在当前 PDF 第 ${item.page} 页查看该参考文献`}
                                aria-label={`在当前 PDF 第 ${item.page} 页查看该参考文献`}
                                onClick={() => onOpenPdfPage(item.page as number)}
                              >
                                <ReferenceActionIcon name="pdf" />
                                <span className="reference-action-text">第 {item.page} 页</span>
                              </button>
                            )}
                            <button
                              className="reference-icon-action"
                              type="button"
                              disabled={!directUrl}
                              title={directUrl ? `在内置浏览器打开：${directUrl}` : '该条目没有可直达的链接'}
                              aria-label="在内置浏览器打开该文献"
                              onClick={() => { if (directUrl) onOpenInBrowser(directUrl) }}
                            >
                              <ReferenceActionIcon name="browser" />
                            </button>
                            <button
                              className="reference-icon-action"
                              type="button"
                              disabled={!directUrl}
                              title={directUrl ? `使用系统默认浏览器打开：${directUrl}` : '该条目没有可直达的链接'}
                              aria-label="在系统默认浏览器打开该文献"
                              onClick={() => {
                                if (directUrl) void window.api.openExternalUrl(directUrl)
                              }}
                            >
                              <ReferenceActionIcon name="external" />
                            </button>
                            {scholarUrl && (
                              <button
                                className="reference-icon-action"
                                type="button"
                                title={`在百度学术搜索：${item.title}`}
                                aria-label="在百度学术搜索该文献"
                                onClick={() => onOpenInBrowser(scholarUrl)}
                              >
                                <ReferenceActionIcon name="search" />
                              </button>
                            )}
                            {onCiteReference && (
                              <button
                                className="reference-icon-action"
                                type="button"
                                disabled={Boolean(cite?.busy)}
                                title="引用该文献：仅把题录加入文献库（无需 PDF，可直接在引用中选用）"
                                aria-label="引用该文献（仅题录加入文献库）"
                                onClick={() => { void citeReference(item) }}
                              >
                                <ReferenceActionIcon name="cite" />
                                {cite?.busy && <span className="reference-action-text">加入中…</span>}
                              </button>
                            )}
                            {canGrabPdf && (
                              <button
                                className="reference-icon-action primary"
                                type="button"
                                disabled={Boolean(grab?.busy)}
                                title={item.doi ? '查找并直接抓取开放获取 PDF（不打开界面）' : '直接抓取该开放获取 PDF（不打开界面）'}
                                aria-label="直接抓取开放获取 PDF"
                                onClick={() => { void grabPdf(item) }}
                              >
                                <ReferenceActionIcon name="download" />
                                {grab?.busy && <span className="reference-action-text">抓取中…</span>}
                              </button>
                            )}
                          </div>
                          {grab?.message && (
                            <div className={`reference-grab-status ${grab.ok ? 'ok' : 'error'}`}>
                              {grab.message}
                            </div>
                          )}
                          {cite?.message && (
                            <div className={`reference-grab-status ${cite.ok ? 'ok' : 'error'}`}>
                              {cite.message}
                            </div>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ol>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
