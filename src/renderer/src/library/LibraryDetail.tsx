/**
 * 文献详情：标题 / 信息 / PDF 缩略预览 / 摘要 / 期刊指标 / 引用文献。
 * 不重新请求文献元数据；期刊指标沿用单一 easyScholar 面板。
 * 所有栏目共用统一的折叠标题样式，链接直达并入「信息」栏作为普通字段行。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  TITLE_LANGUAGE_OPTIONS,
  isDegradedTranslation,
  resolveDisplayTitle,
  translationCacheKey,
  type TitleLanguage
} from '../reading/translation'
import JournalMetricsPanel from '../journal/journalMetricsPanel'
import {
  STORE_UPDATED_EVENT,
  getJournalEntries,
  getJournalLink
} from '../journal/journalMetricsStore'
import {
  createPdfLoadingTask,
  reportPdfError,
  type PdfPage
} from '../reading/pdfjs'
import { readAiConfigForTranslation } from '../settings/translationConfig'
import { translateReaderBatch, translateReaderText } from '../reading/readerTranslation'
import ClipSummaryView from './ClipSummaryView'
import { htmlToPlainText, sanitizeRichHtml } from '../notes/richText'
import ReferenceListPanel from './ReferenceListPanel'
import type { PaperReferenceItem } from '../../../shared/referencesTypes'
import { normalizeExternalUrl } from '../../../shared/externalUrl'
import type { LibraryRecord, LibraryChineseCandidate } from './LibraryView'
import './libraryDetail.css'

type KeywordEntry = { text: string; origin: 'original' | 'database' | 'ai'; lang: 'zh' | 'en' }

/** 粗略判断一段文本主要语言：中文按汉字数量，英文按拉丁字母占比。 */
function detectContentLanguage(text: string): 'zh' | 'en' {
  const source = (text ?? '').trim()
  if (!source) return 'en'
  const han = (source.match(/[\u3400-\u9fff]/g) ?? []).length
  const latin = (source.match(/[A-Za-z]/g) ?? []).length
  return han > 0 && han * 2 >= latin ? 'zh' : 'en'
}

/** 汇总三类关键词并标注来源与语言；不修改原始数据，只用于展示。 */
function buildKeywordEntries(record: LibraryRecord): KeywordEntry[] {
  const meta = record.metadata
  const entries: KeywordEntry[] = []
  // 全局去重（同一关键词跨来源只显示一次），同类标签绝不重复。
  const seen = new Set<string>()
  const push = (list: string[] | undefined, origin: KeywordEntry['origin']) => {
    for (const raw of list ?? []) {
      const text = (raw ?? '').trim()
      if (!text) continue
      const key = text.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      entries.push({ text, origin, lang: detectContentLanguage(text) })
      if (entries.length >= 24) return
    }
  }
  const isClipRecord = Boolean(record.isClip || record.identifierKind === 'clip')
  // 抓取内容的关键词即页面标签，作为「原文」来源展示。
  if (isClipRecord) push(record.keywords ?? meta?.keywords ?? [], 'original')
  // 三类来源分别展示，互不覆盖：原文 > 数据库 > AI 推荐。
  push(meta?.originalKeywords, 'original')
  push(meta?.databaseKeywords, 'database')
  push(meta?.aiKeywords, 'ai')
  // 兼容历史数据：只有旧 keywords 字段、没有三类拆分时，按条目类型粗分展示。
  if (entries.length === 0 && (meta?.keywords?.length || record.keywords?.length)) {
    const legacy = meta?.keywords?.length ? meta.keywords : record.keywords ?? []
    push(legacy, record.extension === 'pdf' ? 'original' : 'database')
  }
  return entries
}

const KEYWORD_LANG_LABELS: Record<KeywordEntry['lang'], string> = {
  zh: '中文',
  en: 'English'
}

type JournalIf = { display: string; sourceLabel: string; year?: number }

/** 数据来源显示名：只展示真实返回的数据来源，不做任何推算。 */
function journalSourceLabel(source: string): string {
  const text = (source ?? '').trim()
  const lower = text.toLowerCase()
  if (lower.includes('easyscholar')) return 'easyScholar'
  if (lower.includes('user-import') || lower.includes('导入')) return '用户导入'
  return text || '期刊指标'
}

/**
 * 从期刊级缓存里取该文献关联期刊的最高 JIF（仅限 status === 'success' 的真实快照），
 * 同时返回该数值对应的数据来源与年份；没有缓存时返回 null。
 */
function resolveHighestJournalIf(recordId: string): JournalIf | null {
  const link = getJournalLink(recordId)
  if (!link) return null
  const entries = getJournalEntries(link.journalId)
  let best: { numeric: number; raw: string; source: string; year?: number } | null = null
  for (const entry of entries) {
    if (entry.status !== 'success') continue
    const raw: unknown = entry.JIF
    let numeric = Number.NaN
    let display = ''
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      numeric = raw
      display = raw.toLocaleString('zh-CN', { maximumFractionDigits: 3 })
    } else if (typeof raw === 'string' && raw.trim()) {
      const parsed = Number.parseFloat(raw.trim())
      if (Number.isFinite(parsed)) {
        numeric = parsed
        display = raw.trim()
      }
    }
    if (!Number.isFinite(numeric) || !display) continue
    if (!best || numeric > best.numeric) {
      best = {
        numeric,
        raw: display,
        source: entry.source,
        year: entry.JIFYear ?? entry.metricYear
      }
    }
  }
  if (!best) return null
  return {
    display: best.raw,
    sourceLabel: journalSourceLabel(best.source),
    year: best.year
  }
}

type AbstractSegment = { lang: 'zh' | 'en'; text: string }

/**
 * 按语言拆分摘要：如果摘要同时包含中文摘要与英文 Abstract（常见于双语对照排版），
 * 以「摘要：」/「Abstract:」标签切成中英文两段分别展示；否则整体按主要语言归类。
 */
function splitAbstractByLang(text: string): AbstractSegment[] {
  const src = (text ?? '').trim()
  if (!src) return []
  // 以英文 Abstract 标签为切点：前面是中文摘要（可带「摘要：」前缀），后面是英文摘要。
  const abstractMarker = /(?:^|\n)\s*(?:Abstract|ABSTRACT)\s*[:：]?\s*/i
  const markerMatch = abstractMarker.exec(src)
  if (markerMatch) {
    const before = src.slice(0, markerMatch.index).replace(/^摘要\s*[:：]?\s*/i, '').trim()
    const after = src.slice(markerMatch.index + markerMatch[0].length).trim()
    if (before && after) {
      return [
        { lang: 'zh', text: before },
        { lang: 'en', text: after }
      ]
    }
  }
  return [{ lang: detectContentLanguage(src), text: src }]
}

type AttachmentRef = NonNullable<LibraryRecord['fileAttachments']>[number]

type Props = {
  record: LibraryRecord
  favorite: boolean
  onClose: () => void
  onUpdate: (patch: Partial<LibraryRecord>) => void
  onToggleFavorite: () => void
  onOpenAttachment: (ref: AttachmentRef, page?: number) => void
  onLoadAttachment: (ref: AttachmentRef) => Promise<File>
  onAddAttachments: (files: FileList) => void
  onDeleteAttachment: (ref: AttachmentRef) => void
  onTranslate: (
    text: string,
    langpair: string
  ) => Promise<{ translatedText: string; source?: string; degraded?: boolean }>
  /** 在应用内置浏览器打开 URL（右栏浏览器面板）。 */
  onOpenInBrowser: (url: string) => void
  /** 引用文献直接抓取 PDF 并保存到文献库（不打开界面）。 */
  onGrabReferencePdf: (item: PaperReferenceItem) => Promise<{ ok: boolean; message: string }>
  /** 引用文献仅题录加入文献库（无需 PDF，可直接用于插入引用）。 */
  onCiteReference?: (item: PaperReferenceItem) => Promise<{ ok: boolean; message: string }>
  onReidentify?: () => void
  reidentifying?: boolean
  /** 文章 / 视频笔记：打开全屏编辑视图；侧栏详情只做概览展示。 */
  onOpenClipEditor?: () => void
  /** 当前详情所属库：文章库不展示文献式的「信息」元数据区。 */
  scope?: 'library' | 'articles'
}

const thumbnailCache = new Map<string, { src: string; ratio: number }>()
const documentCache = new Map<string, { numPages: number; getPage: (n: number) => Promise<PdfPage> }>()

async function loadPdfDocument(file: File, sha: string) {
  const cached = documentCache.get(sha)
  if (cached) return cached
  const task = createPdfLoadingTask(new Uint8Array(await file.arrayBuffer()))
  const loaded = await task.promise
  const doc = {
    numPages: loaded.numPages,
    getPage: (n: number) => loaded.getPage(n)
  }
  documentCache.set(sha, doc)
  return doc
}

async function renderThumbnail(file: File, sha: string, page: number): Promise<{ src: string; ratio: number }> {
  const key = `${sha}:${page}`
  const cached = thumbnailCache.get(key)
  if (cached) return cached
  const doc = await loadPdfDocument(file, sha)
  const pdfPage = await doc.getPage(page)
  const viewport = pdfPage.getViewport({ scale: 0.42 })
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('无法创建缩略图画布')
  await pdfPage.render({ canvas, canvasContext: context, viewport }).promise
  const result = {
    src: canvas.toDataURL('image/jpeg', 0.82),
    ratio: canvas.height / canvas.width
  }
  thumbnailCache.set(key, result)
  return result
}

function PdfThumbnail({
  attachment,
  loadFile,
  onOpen,
  onDelete
}: {
  attachment: AttachmentRef
  loadFile: (ref: AttachmentRef) => Promise<File>
  onOpen: (ref: AttachmentRef, page: number) => void
  onDelete: (ref: AttachmentRef) => void
}) {
  const [numPages, setNumPages] = useState(0)
  const [page, setPage] = useState(1)
  const [thumb, setThumb] = useState<{ src: string; ratio: number } | null>(null)
  const [error, setError] = useState('')
  const aliveRef = useRef(true)
  // 新记录用 kind 标记；历史记录没有该字段时按文件名后缀兜底识别。
  const isTranslation =
    attachment.kind === 'translation' || /_双语对照\.pdf$/i.test(attachment.fileName)
  /** 网页截图附件（付费/无 PDF 页面抓取时保存的 PNG），直接按图片预览，不做 PDF 渲染。 */
  const isScreenshot =
    attachment.kind === 'screenshot' || /\.(png|jpe?g|webp|gif)$/i.test(attachment.fileName)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    let cancelled = false
    let objectUrl = ''
    void (async () => {
      if (isScreenshot) {
        try {
          const file = await loadFile(attachment)
          if (cancelled) return
          objectUrl = URL.createObjectURL(file)
          setThumb({ src: objectUrl, ratio: 0.62 })
          setNumPages(0)
          setError('')
        } catch (err) {
          if (!cancelled) setError(reportPdfError('read', err, attachment.fileName))
        }
        return
      }
      let file: File
      try {
        file = await loadFile(attachment)
      } catch (err) {
        if (!cancelled) setError(reportPdfError('read', err, attachment.fileName))
        return
      }
      try {
        const doc = await loadPdfDocument(file, attachment.sha256)
        if (cancelled) return
        setNumPages(doc.numPages)
      } catch (err) {
        // parse 阶段会进一步识别 Worker 加载失败，避免笼统报「预览失败」。
        if (!cancelled) setError(reportPdfError('parse', err, attachment.fileName))
        return
      }
      try {
        const result = await renderThumbnail(file, attachment.sha256, 1)
        if (!cancelled && aliveRef.current) {
          setThumb(result)
          setError('')
        }
      } catch (err) {
        if (!cancelled) setError(reportPdfError('render', err, attachment.fileName))
      }
    })()
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [attachment, loadFile, isScreenshot])

  useEffect(() => {
    if (isScreenshot || page === 1 || numPages === 0) return
    let cancelled = false
    void (async () => {
      try {
        const file = await loadFile(attachment)
        const result = await renderThumbnail(file, attachment.sha256, page)
        if (!cancelled && aliveRef.current) {
          setThumb(result)
          setError('')
        }
      } catch (err) {
        if (!cancelled) setError(reportPdfError('render', err, `${attachment.fileName} 第 ${page} 页`))
      }
    })()
    return () => { cancelled = true }
  }, [page, numPages, attachment, loadFile])

  const turn = (delta: number) => (event: React.MouseEvent) => {
    event.stopPropagation()
    setPage((current) => Math.min(numPages, Math.max(1, current + delta)))
  }

  return (
    <div className="detail-thumb-wrap">
      <div
        className="detail-thumb"
        role="button"
        tabIndex={0}
        title={
          isScreenshot
            ? `${attachment.fileName}（网页截图，点击查看）`
            : isTranslation
              ? `${attachment.fileName}（译文附件，点击打开）`
              : attachment.fileName
        }
        onClick={() => onOpen(attachment, page)}
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); onOpen(attachment, page) }
        }}
      >
        {thumb ? (
          <img
            className="detail-thumb-page"
            src={thumb.src}
            alt={isScreenshot ? `${attachment.fileName} 网页截图` : `${attachment.fileName} 第 ${page} 页`}
            style={{ aspectRatio: `1 / ${thumb.ratio}` }}
          />
        ) : (
          <div className="detail-thumb-placeholder">{error || '正在生成预览…'}</div>
        )}
        {!isScreenshot && numPages > 1 && (
          <>
            <button className="detail-thumb-arrow prev" type="button" aria-label="上一页" onClick={turn(-1)} disabled={page <= 1}>‹</button>
            <button className="detail-thumb-arrow next" type="button" aria-label="下一页" onClick={turn(1)} disabled={page >= numPages}>›</button>
          </>
        )}
        {!isScreenshot && <span className="detail-thumb-page-no">{page}/{numPages || 1}</span>}
        {(isTranslation || isScreenshot) && (
          <span
            className="detail-thumb-kind"
            title={isScreenshot ? '抓取时保存的当前页面截图（未能下载 PDF）' : '全文翻译生成的双语对照 PDF'}
            style={{
              position: 'absolute',
              top: 6,
              left: 6,
              padding: '2px 7px',
              borderRadius: 10,
              background: isScreenshot ? '#fdf4e6' : '#efeafb',
              color: isScreenshot ? '#8a6326' : '#5b46a6',
              fontSize: 10,
              fontWeight: 600,
              pointerEvents: 'none'
            }}
          >
            {isScreenshot ? '截图' : '译文'}
          </span>
        )}
      </div>
      <button
        className="detail-thumb-remove"
        type="button"
        title="移除该附件"
        onClick={(event) => { event.stopPropagation(); onDelete(attachment) }}
      >×</button>
    </div>
  )
}

function formatClipDuration(seconds?: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return ''
  const total = Math.round(seconds)
  const min = Math.floor(total / 60)
  const sec = total % 60
  return min > 0 ? `${min}:${String(sec).padStart(2, '0')}` : `${sec} 秒`
}

export default function LibraryDetail({
  record,
  favorite,
  onClose,
  onUpdate,
  onToggleFavorite,
  onOpenAttachment,
  onLoadAttachment,
  onAddAttachments,
  onDeleteAttachment,
  onTranslate,
  onOpenInBrowser,
  onGrabReferencePdf,
  onCiteReference,
  onReidentify,
  reidentifying = false,
  onOpenClipEditor,
  scope = 'library'
}: Props) {
  const [infoOpen, setInfoOpen] = useState(true)
  const [attachmentsOpen, setAttachmentsOpen] = useState(true)
  const [abstractOpen, setAbstractOpen] = useState(true)
  const [keywordsOpen, setKeywordsOpen] = useState(true)
  const [tagsOpen, setTagsOpen] = useState(true)
  const [referencesOpen, setReferencesOpen] = useState(true)
  const [journalTick, setJournalTick] = useState(0)
  const [abstractExpanded, setAbstractExpanded] = useState(false)
  /** 文章摘要：默认折叠为几行，点「展开全文」再看完整内容。 */
  const [clipSummaryExpanded, setClipSummaryExpanded] = useState(false)
  const [editingAbstract, setEditingAbstract] = useState(false)
  // 摘要/关键词等可能只在 metadata 中（重新识别后顶层字段未回写的历史记录），
  // 详情面板统一以「顶层非空优先、否则 metadata」取值，避免显示成「添加摘要」。
  const abstractText = (record.abstract?.trim() || record.metadata?.abstract?.trim() || '')
  const [abstractDraft, setAbstractDraft] = useState(abstractText)
  const [language, setLanguage] = useState<TitleLanguage>('auto')
  const [langMenuOpen, setLangMenuOpen] = useState(false)
  const [langBusy, setLangBusy] = useState(false)
  const [langError, setLangError] = useState('')
  const [linkMenuOpen, setLinkMenuOpen] = useState(false)
  const [copiedInfo, setCopiedInfo] = useState('')
  const langRootRef = useRef<HTMLSpanElement>(null)
  const linkRootRef = useRef<HTMLSpanElement>(null)
  const copiedInfoTimerRef = useRef(0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [selectedCandidateIndex, setSelectedCandidateIndex] = useState<number | null>(null)
  const [cnkiStatus, setCnkiStatus] = useState('')
  const [applyingCandidate, setApplyingCandidate] = useState(false)
  const [keywordGenerating, setKeywordGenerating] = useState(false)
  const [keywordError, setKeywordError] = useState('')
  const [keywordCopied, setKeywordCopied] = useState('')
  const [tagCopied, setTagCopied] = useState('')
  const [tagDraft, setTagDraft] = useState('')
  const [clipSummaryBusy, setClipSummaryBusy] = useState(false)
  const [clipSummaryError, setClipSummaryError] = useState('')

  const isClip = Boolean(record.isClip || record.identifierKind === 'clip')
  /** 文章库条目不展示「信息」区：作者/期刊/DOI 等是文献元数据，文章不需要。 */
  const hideInfoSection = isClip || scope === 'articles'
  const clipVideo = record.clipVideo
  const clipBodyText = (record.clipText ?? '').trim()
  /** 视频笔记：正文含字幕文稿，摘要由 AI 从字幕写成一段简单摘要。 */
  const isVideoClip = Boolean(clipVideo) || /【视频字幕\s*·/.test(clipBodyText)
  const isExcerpt = record.identifierKind === 'imported' && record.metadata?.fieldSources?.abstract === 'clip'
  const clipSummaryLabel = !isClip ? '摘要' : isExcerpt && abstractText ? '原文摘录' : 'AI 摘要'
  /** 文章摘要的富文本 HTML（在「笔记」同款编辑器里保存过才有）。 */
  const clipSummaryHtml = isClip ? (record.metadata?.abstractHtml ?? '').trim() : ''
  const keywordEntries = useMemo(() => buildKeywordEntries(record), [record])
  // 标签（Zotero 的 tags）独立于关键词展示，放在关键词栏目下方。
  const recordTags = useMemo(() => {
    const out: string[] = []
    const seen = new Set<string>()
    for (const raw of [...(record.tags ?? []), ...(record.metadata?.tags ?? [])]) {
      const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      const key = text.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(text)
    }
    return out
  }, [record.tags, record.metadata?.tags])
  const recordIf = useMemo(() => resolveHighestJournalIf(record.id), [record.id, journalTick])
  const aiConfigured = Boolean(readAiConfigForTranslation())

  // 自动补全 / 翻译回调在异步完成后读取最新 record，避免闭包里的旧记录覆盖用户的并发修改。
  const recordRef = useRef(record)
  recordRef.current = record
  const onUpdateRef = useRef(onUpdate)
  onUpdateRef.current = onUpdate
  const onLoadAttachmentRef = useRef(onLoadAttachment)
  onLoadAttachmentRef.current = onLoadAttachment

  // 关键词只按语言展示（中文在前、英文在后），不再区分原文 / 数据库 / AI 来源。
  const keywordTranslations = record.metadata?.keywordTranslations ?? {}
  const zhKeywordList = useMemo(() => {
    const out: string[] = []
    const seen = new Set<string>()
    const push = (raw: string | undefined) => {
      const text = (raw ?? '').trim()
      if (!text) return
      const key = text.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      out.push(text)
    }
    for (const entry of keywordEntries) {
      if (entry.lang === 'zh') push(entry.text)
    }
    for (const entry of keywordEntries) {
      if (entry.lang === 'en') push(keywordTranslations[entry.text])
    }
    return out
  }, [keywordEntries, keywordTranslations])
  const enKeywordList = useMemo(
    () => keywordEntries.filter((entry) => entry.lang === 'en').map((entry) => entry.text),
    [keywordEntries]
  )
  const missingKeywordTranslations = useMemo(
    () => enKeywordList.filter((text) => !(keywordTranslations[text] ?? '').trim()),
    [enKeywordList, keywordTranslations]
  )
  const missingKeywordKey = missingKeywordTranslations.join('\u0000')

  // 历史记录若缺少摘要 / 关键词，打开详情时自动从本地 PDF 文字层解析补全（不联网、不 OCR）。
  const autoExtractAttemptedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (isClip) return
    const attachment = record.fileAttachments?.[0]
    if (!attachment) return
    const manual = new Set(record.manualFields ?? [])
    const needsAbstract = !abstractText.trim() && !manual.has('metadata.abstract')
    const needsKeywords = keywordEntries.length === 0 && !manual.has('metadata.keywords')
    if (!needsAbstract && !needsKeywords) return
    const key = `${record.id}:${attachment.id}`
    if (autoExtractAttemptedRef.current.has(key)) return
    autoExtractAttemptedRef.current.add(key)
    const recordId = record.id
    void (async () => {
      try {
        const file = await onLoadAttachmentRef.current(attachment)
        const bytes = new Uint8Array(await file.arrayBuffer())
        const extracted = await window.api.extractPdfFields({
          fileName: attachment.fileName,
          bytes
        })
        const latest = recordRef.current
        if (latest.id !== recordId) return
        const meta = latest.metadata
        const extractedAbstract = (extracted.abstract ?? '').trim()
        const extractedKeywords = (extracted.keywords ?? []).map((item) => item.trim()).filter(Boolean)
        const latestManual = new Set(latest.manualFields ?? [])
        const latestHasAbstract = Boolean(latest.abstract?.trim() || meta?.abstract?.trim())
        const latestHasKeywords = Boolean(
          latest.keywords?.length ||
          meta?.keywords?.length ||
          meta?.originalKeywords?.length ||
          meta?.databaseKeywords?.length ||
          meta?.aiKeywords?.length
        )
        const patch: Partial<LibraryRecord> = {}
        if (extractedAbstract && !latestHasAbstract && !latestManual.has('metadata.abstract')) {
          patch.abstract = extractedAbstract
        }
        if (extractedKeywords.length && !latestHasKeywords && !latestManual.has('metadata.keywords')) {
          patch.keywords = extractedKeywords
        }
        if (!patch.abstract && !patch.keywords) return
        if (meta) {
          const nextMeta: NonNullable<LibraryRecord['metadata']> = { ...meta }
          const fieldSources = { ...(meta.fieldSources ?? {}) }
          if (patch.abstract) {
            nextMeta.abstract = patch.abstract
            nextMeta.abstractZh = ''
            fieldSources.abstract = 'local_pdf'
          }
          if (patch.keywords) {
            nextMeta.originalKeywords = patch.keywords.slice()
            nextMeta.keywords = patch.keywords.slice()
            fieldSources.keywords = 'local_pdf'
          }
          nextMeta.fieldSources = fieldSources
          patch.metadata = nextMeta
        }
        onUpdateRef.current(patch)
      } catch {
        // 自动补全失败时保持原样，用户仍可手动填写摘要 / 编辑关键词。
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isClip, abstractText, keywordEntries.length, record.id])

  // 摘要分段：有中文时先中文再英文；英文摘要自动翻译后把中文译文放在英文原文之前。
  const abstractSegments = useMemo(() => splitAbstractByLang(abstractText), [abstractText])
  const abstractZh = (record.metadata?.abstractZh ?? '').trim()
  const abstractSourceEn =
    !isClip && abstractSegments.length > 0 && !abstractSegments.some((segment) => segment.lang === 'zh')
      ? (abstractSegments.find((segment) => segment.lang === 'en')?.text ?? '')
      : ''
  const abstractDisplaySegments = useMemo<AbstractSegment[]>(() => {
    if (abstractZh && abstractSourceEn) {
      return [
        { lang: 'zh', text: abstractZh },
        { lang: 'en', text: abstractSourceEn }
      ]
    }
    return abstractSegments
  }, [abstractSegments, abstractZh, abstractSourceEn])

  const abstractTranslateAttemptedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!abstractSourceEn || abstractZh) return
    const key = `${record.id}:${abstractSourceEn.slice(0, 80)}`
    if (abstractTranslateAttemptedRef.current.has(key)) return
    abstractTranslateAttemptedRef.current.add(key)
    const recordId = record.id
    void translateReaderText(abstractSourceEn, 'zh')
      .then((outcome) => {
        const translated = outcome.translatedText.trim()
        if (!translated) return
        const latest = recordRef.current
        if (latest.id !== recordId) return
        const meta = latest.metadata
        if (!meta) return
        onUpdateRef.current({ metadata: { ...meta, abstractZh: translated } })
      })
      .catch(() => undefined)
  }, [abstractSourceEn, abstractZh, record.id])

  // 英文关键词自动翻译成中文，写入 metadata.keywordTranslations 缓存（不覆盖原文关键词）。
  const keywordTranslateAttemptedRef = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (isClip || missingKeywordTranslations.length === 0) return
    const key = `${record.id}:${missingKeywordKey.slice(0, 160)}`
    if (keywordTranslateAttemptedRef.current.has(key)) return
    keywordTranslateAttemptedRef.current.add(key)
    const recordId = record.id
    const targets = missingKeywordTranslations.slice()
    void translateReaderBatch(targets, 'zh')
      .then((outcomes) => {
        const added: Record<string, string> = {}
        outcomes.forEach((outcome, index) => {
          const translated = (outcome?.translatedText ?? '').trim()
          const source = targets[index]
          if (translated && source) added[source] = translated
        })
        if (Object.keys(added).length === 0) return
        const latest = recordRef.current
        if (latest.id !== recordId) return
        const meta = latest.metadata
        if (!meta) return
        onUpdateRef.current({
          metadata: {
            ...meta,
            keywordTranslations: { ...(meta.keywordTranslations ?? {}), ...added }
          }
        })
      })
      .catch(() => undefined)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isClip, record.id, missingKeywordKey])

  // 期刊指标后台查询完成后刷新信息栏里的 IF（数据仅来自已缓存的真实快照）。
  useEffect(() => {
    const refresh = () => setJournalTick((value) => value + 1)
    window.addEventListener(STORE_UPDATED_EVENT, refresh)
    return () => window.removeEventListener(STORE_UPDATED_EVENT, refresh)
  }, [])

  // 切换文献时重置候选选择。
  useEffect(() => {
    setSelectedCandidateIndex(null)
  }, [record.id])

  const chineseCandidates = record.metadata?.chineseCandidates ?? []

  /**
   * 用户确认一个中文候选：把该候选字段写入条目元数据，并保留每个字段的来源。
   * - 来源标记为候选数据源（pubscholar / ncpssd / cnki / yiigle / ai）。
   * - AI 来源始终标为「AI 多模态（推测）」，不标为数据库匹配。
   * - 不覆盖用户手改过的字段。
   */
  const applyChineseCandidate = (candidate: LibraryChineseCandidate) => {
    setApplyingCandidate(true)
    try {
      const manual = new Set(record.manualFields ?? [])
      const previous = record.metadata
      if (!previous) return
      const fieldSources: Record<string, string> = { ...(previous.fieldSources ?? {}) }
      const nextMetadata: NonNullable<LibraryRecord['metadata']> = { ...previous }
      const patch: Partial<LibraryRecord> = { metadata: nextMetadata }
      const isAi = candidate.source === 'ai'
      const sourceLabel = isAi ? 'AI 多模态（推测）' : candidate.sourceLabel

      const setIfPresent = (key: string, value: string | undefined, manualKey: string) => {
        const trimmed = (value ?? '').trim()
        if (!trimmed) return
        if (manual.has(manualKey)) return
        if (key === 'title') {
          nextMetadata.title = trimmed
        } else {
          ;(nextMetadata as unknown as Record<string, unknown>)[key] = trimmed
        }
        fieldSources[key] = candidate.source
      }

      // 标题：候选标题作为数据库/来源标准标题，同时保留原始标题。
      if (!manual.has('metadata.title')) {
        nextMetadata.title = candidate.title || nextMetadata.title
        nextMetadata.databaseTitle = candidate.title || nextMetadata.databaseTitle
        fieldSources.title = candidate.source
      }
      if (candidate.authors.length && !manual.has('metadata.authors')) {
        nextMetadata.authors = candidate.authors.slice()
        fieldSources.authors = candidate.source
      }
      setIfPresent('year', candidate.year, 'metadata.year')
      setIfPresent('journal', candidate.journal, 'metadata.journal')
      setIfPresent('doi', candidate.doi, 'metadata.doi')
      setIfPresent('publisher', candidate.publisher, 'metadata.publisher')
      setIfPresent('volume', candidate.volume, 'metadata.volume')
      setIfPresent('issue', candidate.issue, 'metadata.issue')
      setIfPresent('pages', candidate.pages, 'metadata.pages')

      if (candidate.abstract && !manual.has('metadata.abstract') && !abstractText) {
        nextMetadata.abstract = candidate.abstract
        nextMetadata.abstractZh = ''
        fieldSources.abstract = candidate.source
        patch.abstract = candidate.abstract
      }
      if (candidate.keywords?.length && !manual.has('metadata.keywords')) {
        // 数据库/候选关键词只进入 databaseKeywords，不覆盖原文关键词。
        const previousDb = nextMetadata.databaseKeywords ?? []
        const mergedDb = Array.from(new Set([...previousDb, ...candidate.keywords]))
        nextMetadata.databaseKeywords = mergedDb.slice(0, 24)
        const originalKw = nextMetadata.originalKeywords ?? []
        nextMetadata.keywords = originalKw.length ? originalKw.slice() : mergedDb.slice(0, 24)
        fieldSources.keywords = candidate.source
        if (nextMetadata.metadataLayers) {
          const layers = nextMetadata.metadataLayers
          layers.databaseMetadata = { ...layers.databaseMetadata, keywords: mergedDb.slice(0, 24) }
          layers.userOverrides = { ...layers.userOverrides, keywords: candidate.keywords.slice() }
          layers.resolvedMetadata = { ...layers.resolvedMetadata, keywords: nextMetadata.keywords }
          layers.fieldEvidence = {
            ...layers.fieldEvidence,
            keywords: {
              value: nextMetadata.keywords,
              source: isAi ? 'ai' : candidate.source,
              layer: 'user',
              confidence: isAi ? 55 : 92,
              verified: !isAi,
              status: 'resolved'
            }
          }
        }
      }

      // 镜像到顶层字段，保证「信息」区的卷期页码/期刊/出版商显示一致。
      patch.publicationTitle = nextMetadata.journal
      patch.publisher = nextMetadata.publisher
      patch.volume = nextMetadata.volume
      patch.issue = nextMetadata.issue
      patch.pages = nextMetadata.pages

      nextMetadata.fieldSources = fieldSources
      const previousSource = nextMetadata.source ?? ''
      nextMetadata.source = isAi
        ? (previousSource ? `${previousSource} · ${sourceLabel}` : sourceLabel)
        : previousSource.includes(sourceLabel)
          ? previousSource
          : previousSource
            ? `${previousSource} · ${sourceLabel}`
            : sourceLabel
      // AI 结果不标为数据库匹配；数据源候选才保持/标记为已匹配。
      if (isAi) {
        nextMetadata.matched = false
        nextMetadata.matchStatus = 'failed'
        nextMetadata.confidence = 0
      } else {
        nextMetadata.matched = true
        nextMetadata.matchStatus = 'success'
      }
      nextMetadata.aiRecognized = isAi ? true : nextMetadata.aiRecognized

      onUpdate(patch)
    } finally {
      setApplyingCandidate(false)
    }
  }

  const originalTitle = record.metadata?.title || record.name.replace(/\.pdf$/i, '')
  const titleView = useMemo(
    () => resolveDisplayTitle(originalTitle, language, record.titleTranslations),
    [originalTitle, language, record.titleTranslations]
  )

  useEffect(() => {
    setAbstractDraft(abstractText)
    setEditingAbstract(false)
  }, [abstractText, record.id])

  useEffect(() => {
    setKeywordError('')
    setKeywordCopied('')
    setTagCopied('')
    setTagDraft('')
    setClipSummaryError('')
  }, [record.id])

  /** 抓取条目：调用全局 AI助手重新生成理解性整理与标签。 */
  // Preserve legacy rich-text notes before replacing the former shared abstract.
  const legacyReading = isClip && record.clipInterpretation === undefined && clipSummaryHtml
    ? { clipInterpretationHtml: clipSummaryHtml, clipInterpretation: abstractText }
    : {}
  const generateClipSummary = async () => {
    if (!isClip || clipSummaryBusy) return
    // 摘要总结的是阅读页里的「AI 理解性长文（详细解读）」；还没有解读时才退回原文正文。
    const legacyInterpretationHtml = (
      record.clipInterpretationHtml ??
      (record.clipInterpretation === undefined ? record.metadata?.abstractHtml : '') ??
      ''
    ).trim()
    const interpretationSource =
      record.clipInterpretation?.trim() ||
      (legacyInterpretationHtml ? htmlToPlainText(legacyInterpretationHtml).trim() : '')
    const summarySource = interpretationSource || (record.clipText ?? '').trim()
    if (!summarySource) {
      return setClipSummaryError('缺少文章正文与详细解读，无法生成摘要。')
    }
    const ai = readAiConfigForTranslation()
    if (!ai) {
      setClipSummaryError('尚未配置 AI 接口，请先在「设置 → AI 识别」中完成配置。')
      return
    }
    setClipSummaryBusy(true)
    setClipSummaryError('')
    try {
      const result = await window.api.clipSummarize({
        title: record.metadata?.title || record.name,
        purpose: 'overview',
        text: summarySource,
        tags: record.keywords ?? record.metadata?.keywords ?? [],
        video: isVideoClip,
        ai
      })
      const previous = record.metadata
      const hasKeywords = (record.keywords?.length ?? 0) > 0 || (previous?.keywords?.length ?? 0) > 0
      const nextMetadata = previous
        ? {
            ...previous,
            abstract: result.summary,
            // 新的 AI 总结是 Markdown 文本，清掉旧的富文本 HTML，避免读视图继续显示旧内容。
            abstractHtml: '',
            fieldSources: { ...(previous.fieldSources ?? {}), abstract: 'ai' },
            // 原文没有关键词时，顺手写入 AI 总结附带的标签，和 Get 笔记一样自动打上要点标签。
            ...(!hasKeywords && result.keywords.length > 0
              ? { aiKeywords: result.keywords.slice(), keywordSource: 'ai', keywordGeneratedAt: new Date().toISOString() }
              : {})
          }
        : previous
      onUpdate({
        ...legacyReading,
        abstract: result.summary,
        ...(nextMetadata ? { metadata: nextMetadata } : {})
      })
      setAbstractDraft(result.summary)
      setAbstractExpanded(false)
    } catch (error) {
      setClipSummaryError(error instanceof Error ? error.message : String(error))
    } finally {
      setClipSummaryBusy(false)
    }
  }

  /** AI 推荐关键词：只生成一次并写入 aiKeywords 缓存；不覆盖原文/数据库关键词。 */
  const generateKeywords = async () => {
    if (keywordGenerating) return
    const ai = readAiConfigForTranslation()
    if (!ai) {
      setKeywordError('尚未配置 AI 接口，无法生成推荐关键词。')
      return
    }
    setKeywordGenerating(true)
    setKeywordError('')
    try {
      const meta = record.metadata
      const result = await window.api.generateKeywords({
        title: meta?.title || record.name.replace(/\.pdf$/i, ''),
        abstract: abstractText,
        // 不再把已有/截断的关键词当「全文」喂给模型；没有摘要时模型只依据标题生成。
        language: detectContentLanguage(meta?.title || record.name),
        ai
      })
      if (result.keywords.length > 0 && meta) {
        onUpdate({
          metadata: {
            ...meta,
            aiKeywords: result.keywords.slice(),
            keywordSource: 'ai',
            keywordGeneratedAt: new Date().toISOString()
          }
        })
      }
    } catch (error) {
      setKeywordError(`生成推荐关键词失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setKeywordGenerating(false)
    }
  }

  useEffect(() => {
    if (!langMenuOpen && !linkMenuOpen) return
    const close = (event: globalThis.MouseEvent) => {
      const target = event.target as Node
      if (!langRootRef.current?.contains(target)) setLangMenuOpen(false)
      if (!linkRootRef.current?.contains(target)) setLinkMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [langMenuOpen, linkMenuOpen])

  // 切换文献时清掉上一条的翻译错误提示。
  useEffect(() => {
    setLangError('')
  }, [record.id])

  useEffect(() => () => window.clearTimeout(copiedInfoTimerRef.current), [])

  /**
   * 请求标题译文并写入 titleTranslations 缓存。
   * 翻译服务降级时主进程返回原文而不是抛错，必须拦截，不能把原文当译文缓存。
   */
  const translateTitleInto = async (
    target: 'zh' | 'en',
    sourceText: string
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const langpair = target === 'zh' ? 'en|zh-CN' : 'zh-CN|en'
      const result = await onTranslate(sourceText, langpair)
      if (isDegradedTranslation(sourceText, result)) {
        return { ok: false, error: '翻译服务暂不可用，请稍后重试或到「设置 → 翻译」更换引擎' }
      }
      const key = translationCacheKey(sourceText, target)
      const latest = recordRef.current
      onUpdateRef.current({
        titleTranslations: { ...(latest.titleTranslations ?? {}), [key]: result.translatedText.trim() }
      })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '请检查网络连接' }
    }
  }

  // 记录已尝试过翻译的「文献 + 语言 + 原文标题」，避免重复请求或失败后死循环。
  const autoTitleAttemptedRef = useRef<Set<string>>(new Set())

  const applyLanguage = async (next: TitleLanguage) => {
    setLangMenuOpen(false)
    setLangError('')
    if (next === language) return
    const previous = language
    // 是否需要翻译必须按「目标语言」判断：旧 language 算出的 titleView 不能用来判断
    const needsTranslate =
      next !== 'auto' && resolveDisplayTitle(originalTitle, next, record.titleTranslations).unavailable
    setLanguage(next)
    if (!needsTranslate) return
    autoTitleAttemptedRef.current.add(`${record.id}:${next}:${originalTitle}`)
    setLangBusy(true)
    const outcome = await translateTitleInto(next, originalTitle)
    setLangBusy(false)
    if (!outcome.ok) {
      // 翻译失败退回之前的显示语言并明确提示，避免按钮显示「中」但标题仍是原文
      setLanguage(previous)
      setLangError(`标题翻译失败：${outcome.error ?? '请稍后重试'}`)
    }
  }

  // 标题语言选择在切换文献后保留：新文献还没有对应译文时自动补翻译一次。
  useEffect(() => {
    if (language === 'auto' || !titleView.unavailable || langBusy) return
    const key = `${record.id}:${language}:${originalTitle}`
    if (autoTitleAttemptedRef.current.has(key)) return
    autoTitleAttemptedRef.current.add(key)
    setLangBusy(true)
    void (async () => {
      const outcome = await translateTitleInto(language, originalTitle)
      setLangBusy(false)
      if (!outcome.ok) {
        setLanguage('auto')
        setLangError(`标题翻译失败：${outcome.error ?? '请稍后重试'}`)
      }
    })()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.id, language, titleView.unavailable, originalTitle, langBusy])

  const saveAbstract = () => {
    setEditingAbstract(false)
    const value = abstractDraft.trim()
    if (value === abstractText.trim()) return
    const previous = record.metadata
    const nextMetadata = previous
      ? {
          ...previous,
          abstract: value,
          ...(isClip ? { abstractHtml: '' } : {}),
          abstractZh: '',
          fieldSources: { ...(previous.fieldSources ?? {}), abstract: 'manual' },
          metadataLayers: previous.metadataLayers
            ? {
                ...previous.metadataLayers,
                userOverrides: { ...previous.metadataLayers.userOverrides, abstract: value },
                resolvedMetadata: { ...previous.metadataLayers.resolvedMetadata, abstract: value },
                fieldEvidence: {
                  ...previous.metadataLayers.fieldEvidence,
                  abstract: {
                    value,
                    source: 'manual',
                    layer: 'user' as const,
                    confidence: 100,
                    verified: true,
                    status: 'resolved' as const
                  }
                }
              }
            : previous.metadataLayers
        }
      : previous
    onUpdate({
      ...legacyReading,
      abstract: value,
      ...(nextMetadata ? { metadata: nextMetadata } : {}),
      manualFields: Array.from(new Set([...(record.manualFields ?? []), 'metadata.abstract']))
    })
  }

  /** 保存标签列表：顶层与 metadata 双写，并标记为手动维护，避免再次从 Zotero 导入时被覆盖。 */
  const commitTags = (nextTags: string[]) => {
    const clean: string[] = []
    const seen = new Set<string>()
    for (const raw of nextTags) {
      const text = String(raw ?? '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      const key = text.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      clean.push(text.slice(0, 60))
    }
    const previous = record.metadata
    const nextMetadata = previous
      ? {
          ...previous,
          tags: clean,
          fieldSources: { ...(previous.fieldSources ?? {}), tags: 'manual' }
        }
      : previous
    onUpdate({
      tags: clean,
      ...(nextMetadata ? { metadata: nextMetadata } : {}),
      manualFields: Array.from(
        new Set([...(record.manualFields ?? []), 'tags', 'metadata.tags'])
      )
    })
  }

  /** 支持一次输入多个标签（逗号 / 分号 / 换行分隔），回车或点「添加」生效。 */
  const addTagDraft = () => {
    const parts = tagDraft
      .split(/[,，;；\n]+/)
      .map((part) => part.replace(/^#+\s*/, '').trim())
      .filter(Boolean)
    if (parts.length === 0) return
    commitTags([...recordTags, ...parts])
    setTagDraft('')
  }

  const removeTag = (tag: string) => {
    commitTags(recordTags.filter((item) => item !== tag))
  }

  const meta = record.metadata
  const doi = meta?.doi || record.doi || ''
  const volume = meta?.volume || record.volume || ''
  const issue = meta?.issue || record.issue || ''
  const pages = meta?.pages || record.pages || ''
  const journal = meta?.journal || record.publicationTitle || ''
  const publisher = meta?.publisher || record.publisher || ''
  const issn = meta?.issn || record.issn || ''
  // 信息区只展示实际存在的字段，不再填充「— / 未标注」占位。
  type InfoItem = { label: string; value: string; hint?: string; link?: string; meta?: string; copy?: string }
  const infoItems: InfoItem[] = []
  const authors = meta?.authors ?? []
  const directLink =
    normalizeExternalUrl(record.link) ||
    normalizeExternalUrl(doi ? `https://doi.org/${encodeURI(doi)}` : '')
  if (isClip) {
    // 抓取内容（网页 / 小红书）：题目、作者、站点、发布时间、链接与附件数量。
    infoItems.push({ label: '题目', value: originalTitle || record.name })
    const clipAuthor = record.clipAuthor || authors.join(', ')
    if (clipAuthor) infoItems.push({ label: '作者', value: clipAuthor })
    if (journal) infoItems.push({ label: '站点', value: journal })
    const clipTime = record.clipPublishedAt || meta?.year || ''
    if (clipTime) infoItems.push({ label: '发布时间', value: clipTime })
    if (directLink) {
      infoItems.push({ label: '链接直达', value: record.link || directLink, hint: directLink, link: directLink })
    }
    if (clipVideo) {
      const videoParts = [
        formatClipDuration(clipVideo.durationSec),
        clipVideo.width && clipVideo.height ? `${clipVideo.width}×${clipVideo.height}` : ''
      ].filter(Boolean)
      if (videoParts.length > 0) {
        infoItems.push({
          label: '视频',
          value: `视频笔记（${videoParts.join(' · ')}）`,
          hint: '视频不保存文件，正文为其字幕文稿，可由 AI 整理'
        })
      }
    }
  } else {
    if (authors.length) {
      infoItems.push({
        label: '作者',
        value: `${authors.slice(0, 3).join(', ')}${authors.length > 3 ? ' 等' : ''}`,
        hint: authors.join(', ')
      })
    }
    if (meta?.year) infoItems.push({ label: '年份', value: meta.year })
    if (journal) {
      const journalLabel =
        record.literatureItemType === 'thesis'
          ? '学位授予单位'
          : record.literatureItemType === 'conferencePaper'
            ? '会议名称'
            : record.literatureItemType === 'book' || record.literatureItemType === 'bookChapter'
              ? '图书/丛书'
              : '期刊'
      infoItems.push({ label: journalLabel, value: journal })
    }
    if (recordIf) {
      infoItems.push({
        label: '影响因子',
        value: `IF ${recordIf.display}`,
        meta: recordIf.sourceLabel,
        hint: `${recordIf.year ? `${recordIf.year} 年 · ` : ''}${recordIf.sourceLabel}`
      })
    }
    if (publisher) infoItems.push({ label: '出版商', value: publisher })
    if (doi) infoItems.push({ label: 'DOI', value: doi, hint: `${doi}（点击复制）`, copy: doi })
    if (issn) infoItems.push({ label: 'ISSN', value: issn })
    const volIssuePages = [volume, issue, pages].filter(Boolean).join(' · ')
    if (volIssuePages) infoItems.push({ label: '卷期页码', value: volIssuePages })
    const literatureTypeLabel =
      record.literatureItemType === 'thesis' ? '学位论文'
        : record.literatureItemType === 'conferencePaper' ? '会议论文'
          : record.literatureItemType === 'book' ? '图书'
            : record.literatureItemType === 'bookChapter' ? '书籍章节'
              : record.literatureItemType === 'other' ? '其他'
                : record.itemType === 'book' ? '图书' : record.itemType === 'bookChapter' ? '书籍章节' : '期刊文章'
    infoItems.push({ label: '文献类型', value: literatureTypeLabel })
    if (directLink) {
      infoItems.push({ label: '链接直达', value: directLink, hint: directLink, link: directLink })
    }
  }
  const attachments = record.fileAttachments ?? []

  const copyInfoValue = (label: string, value: string) => {
    void navigator.clipboard?.writeText(value)
    setCopiedInfo(label)
    window.clearTimeout(copiedInfoTimerRef.current)
    copiedInfoTimerRef.current = window.setTimeout(() => {
      setCopiedInfo((current) => (current === label ? '' : current))
    }, 1600)
  }

  const renderInfoItem = (item: InfoItem) => (
    <div className="detail-info-item" key={item.label}>
      <span>{item.label}</span>
      {item.link ? (
        <strong className="detail-info-link" title={item.link}>
          <a
            href={item.link}
            onClick={(event) => {
              event.preventDefault()
              if (item.link) onOpenInBrowser(item.link)
            }}
          >
            {item.value}
          </a>
        </strong>
      ) : item.copy ? (
        <strong className="detail-info-copy">
          <button
            type="button"
            className="detail-info-copy-btn"
            title={`点击复制 ${item.label}`}
            aria-label={`复制 ${item.label} ${item.copy}`}
            onClick={() => copyInfoValue(item.label, item.copy ?? '')}
          >
            <span className="detail-info-copy-text">{item.value}</span>
            <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
              <rect x="8" y="8" width="12" height="12" rx="2" fill="none" stroke="currentColor" strokeWidth="1.8" />
              <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" fill="none" stroke="currentColor" strokeWidth="1.8" />
            </svg>
          </button>
          {copiedInfo === item.label && <span className="detail-info-copied" role="status">已复制</span>}
        </strong>
      ) : (
        <strong title={item.hint || item.value}>
          {item.value}
          {item.meta && <span className="detail-info-meta">{item.meta}</span>}
        </strong>
      )}
    </div>
  )

  /** 侧栏摘要与阅读页详细解读独立保存。 */
  const clipSummaryLong = isClip && abstractText.length > 140
  const clipSummaryCollapsed = clipSummaryLong && !clipSummaryExpanded
  const renderSummarySection = () => (
    <section className="detail-section" key="summary">
      <div className="detail-section-head">
        <button
          className="detail-section-toggle"
          type="button"
          aria-expanded={abstractOpen}
          onClick={() => setAbstractOpen((v) => !v)}
        >
          <span className={abstractOpen ? 'detail-caret open' : 'detail-caret'}>▸</span>
          <span>{clipSummaryLabel}</span>
        </button>
        {isClip && !editingAbstract && (
          <span className="detail-icon-actions">
            <button
              type="button"
              className="detail-icon-btn"
              disabled={clipSummaryBusy}
              title="编辑摘要"
              aria-label="编辑摘要"
              onClick={() => setEditingAbstract(true)}
            >
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"
                  fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M18.4 2.6a1.4 1.4 0 0 1 2 2L11 14l-2.8.8.8-2.8 9.4-9.4z"
                  fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
            {abstractText && (
              <button
                type="button"
                className="detail-icon-btn"
                disabled={clipSummaryBusy}
                title="重新生成摘要"
                aria-label="重新生成摘要"
                onClick={() => { if (window.confirm('用新摘要替换当前摘要？内页详细解读会保留。')) void generateClipSummary() }}
              >
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                  <path d="M20 12a8 8 0 1 1-2.3-5.7"
                    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                  <path d="M20 4v4.5h-4.5"
                    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            )}
          </span>
        )}
      </div>
      {abstractOpen && (
        <div
          className={`detail-abstract${isClip ? ' clip-summary-wrap' : ''}${clipSummaryCollapsed ? ' is-collapsed' : ''}`}
        >
          {editingAbstract ? (
            <>
              <textarea
                value={abstractDraft}
                rows={isClip ? 8 : undefined}
                placeholder={isClip ? '可直接修改摘要' : undefined}
                onChange={(event) => setAbstractDraft(event.target.value)}
                autoFocus
              />
              <div className="detail-abstract-actions">
                <button type="button" onClick={saveAbstract}>保存</button>
                <button type="button" onClick={() => { setEditingAbstract(false); setAbstractDraft(abstractText) }}>取消</button>
                {isClip && <span className="clip-summary-edit-hint">回车换行，保存后立即生效</span>}
              </div>
            </>
          ) : abstractText ? (
            <>
              {isClip ? (
                clipSummaryHtml ? (
                  <div
                    className="clip-rich clip-summary-rich"
                    // 来自本地保存的富文本总结，已通过 sanitizeRichHtml 白名单清理
                    dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(clipSummaryHtml) }}
                  />
                ) : (
                  <ClipSummaryView text={abstractText} />
                )
              ) : (
                <div className="detail-abstract-layers">
                  {abstractDisplaySegments.map((segment, index) => (
                    <div className="detail-abstract-layer" key={`${segment.lang}-${index}`}>
                      <div className="detail-abstract-lang-label">
                        {segment.lang === 'zh' ? '中文' : 'English'}
                      </div>
                      <p className={abstractExpanded ? 'expanded' : ''}>{segment.text}</p>
                    </div>
                  ))}
                </div>
              )}
              <div className="detail-abstract-actions">
                {isClip && clipSummaryLong && (
                  <button type="button" onClick={() => setClipSummaryExpanded((v) => !v)}>
                    {clipSummaryExpanded ? '收起' : '展开全文'}
                  </button>
                )}
                {!isClip && abstractText.length > 160 && (
                  <button type="button" onClick={() => setAbstractExpanded((v) => !v)}>
                    {abstractExpanded ? '收起' : '展开全文'}
                  </button>
                )}
                {!isClip && (
                  <button type="button" onClick={() => setEditingAbstract(true)}>编辑</button>
                )}
              </div>
            </>
          ) : isClip ? (
            <div className="detail-clip-summary-empty">
              <button
                type="button"
                className="detail-add-abstract primary"
                disabled={clipSummaryBusy || !aiConfigured}
                title={aiConfigured ? '调用 AI 助手整理这篇内容与标签' : '请先在设置页配置 AI 接口'}
                onClick={() => { void generateClipSummary() }}
              >
                {clipSummaryBusy ? '摘要生成中…' : '生成摘要'}
              </button>
              {onOpenClipEditor && (
                <button type="button" className="detail-add-abstract" onClick={onOpenClipEditor}>
                  进入详细解读
                </button>
              )}
              {!aiConfigured && <span className="detail-clip-summary-hint">尚未配置 AI 接口，可先在「设置 → AI 识别」配置。</span>}
            </div>
          ) : (
            <button type="button" className="detail-add-abstract" onClick={() => setEditingAbstract(true)}>添加摘要</button>
          )}
          {clipSummaryError && <div className="detail-clip-summary-error">{clipSummaryError}</div>}
        </div>
      )}
    </section>
  )

  return (
      <section className="detail-panel detail-panel-inline">
        <header className="detail-header">
          <div className="detail-title-row">
            <h2>{titleView.text}</h2>
            <button className="detail-close" type="button" onClick={onClose} aria-label="关闭">×</button>
          </div>
          {/* 文章条目：阅读页已提供收藏、原页打开、语言与重新识别，侧栏头部不再重复放这些按钮 */}
          {!isClip && (
            <div className="detail-actions">
              <span className="detail-lang-root" ref={langRootRef}>
                <button
                  className={`detail-lang-trigger ${langBusy ? 'busy' : ''}`}
                  type="button"
                  aria-label="切换标题语言"
                  title={langBusy ? '正在翻译标题…' : '切换标题语言'}
                  onClick={() => setLangMenuOpen((v) => !v)}
                >
                  {language === 'zh' ? '中' : language === 'en' ? 'EN' : '文'} <span>▾</span>
                </button>
                {langMenuOpen && (
                  <span className="detail-lang-menu">
                    {TITLE_LANGUAGE_OPTIONS.map((option) => (
                      <button
                        type="button"
                        key={option.value}
                        className={language === option.value ? 'selected' : ''}
                        disabled={langBusy}
                        onClick={() => { void applyLanguage(option.value) }}
                      >{option.label}</button>
                    ))}
                  </span>
                )}
              </span>
              <button
                className={`detail-action ${favorite ? 'active' : ''}`}
                type="button"
                aria-pressed={favorite}
                onClick={onToggleFavorite}
              >
                {favorite ? '★ 已收藏' : '☆ 收藏'}
              </button>
              {/* 内置 / 系统浏览器是同一个打开动作的两个去向：合成一个分段按钮，主按钮走内置浏览器 */}
              <span className="detail-link-root" ref={linkRootRef}>
                <button
                  className="detail-action detail-link-main"
                  type="button"
                  disabled={!directLink}
                  onClick={() => { if (directLink) onOpenInBrowser(directLink) }}
                  title={directLink ? '在应用内置浏览器打开原页面' : '该条目没有原页链接'}
                >
                  打开原页
                </button>
                <button
                  className="detail-action detail-link-caret"
                  type="button"
                  disabled={!directLink}
                  aria-label="更多打开方式"
                  aria-expanded={linkMenuOpen}
                  title="更多打开方式"
                  onClick={() => setLinkMenuOpen((v) => !v)}
                >▾</button>
                {linkMenuOpen && directLink && (
                  <span className="detail-link-menu">
                    <button type="button" onClick={() => { setLinkMenuOpen(false); onOpenInBrowser(directLink) }}>
                      内置浏览器打开
                    </button>
                    <button type="button" onClick={() => { setLinkMenuOpen(false); void window.api.openExternalUrl(directLink) }}>
                      系统浏览器打开
                    </button>
                  </span>
                )}
              </span>
              {onReidentify && (
                <button
                  className="detail-action"
                  type="button"
                  disabled={reidentifying || attachments.length === 0}
                  title="重新执行 PDF 文本提取 / OCR / 元数据解析 / 期刊匹配 / EasyScholar 指标查询"
                  onClick={onReidentify}
                >
                  {reidentifying ? '重新识别中…' : '重新识别'}
                </button>
              )}
            </div>
          )}
          {(langBusy || langError) && (
            <div className={`detail-lang-note ${langError ? 'is-error' : ''}`} role="status">
              {langError || '正在翻译标题…'}
            </div>
          )}
        </header>

        <div className="detail-scroll">
          {!hideInfoSection && (
            <section className="detail-section">
              <div className="detail-section-head">
                <button
                  className="detail-section-toggle"
                  type="button"
                  aria-expanded={infoOpen}
                  onClick={() => setInfoOpen((v) => !v)}
                >
                  <span className={infoOpen ? 'detail-caret open' : 'detail-caret'}>▸</span>
                  <span>信息</span>
                </button>
              </div>
              {infoOpen && (
                <div className={`detail-info-grid ${infoItems.length <= 1 ? 'single' : ''}`}>
                  {infoItems.map(renderInfoItem)}
                </div>
              )}
            </section>
          )}

          {isClip && renderSummarySection()}

          {/* 文章条目侧栏只做概览：只保留 AI 总结（简介）；正文与图片附件在全屏编辑页里查看 */}
          {!isClip && (
            <section className="detail-section">
              <div className="detail-section-head">
                <button
                  className="detail-section-toggle"
                  type="button"
                  aria-expanded={attachmentsOpen}
                  onClick={() => setAttachmentsOpen((v) => !v)}
                >
                  <span className={attachmentsOpen ? 'detail-caret open' : 'detail-caret'}>▸</span>
                  <span>附件预览</span>
                </button>
                <button className="detail-add-attachment" type="button" onClick={() => fileInputRef.current?.click()}>
                  添加 PDF
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="application/pdf,.pdf"
                  multiple
                  hidden
                  onChange={(event) => {
                    if (event.target.files?.length) onAddAttachments(event.target.files)
                    event.target.value = ''
                  }}
                />
              </div>
              {attachmentsOpen && (attachments.length === 0 ? (
                <div className="detail-empty-attachments">尚无 PDF 附件，可点击「添加 PDF」关联本地文件。</div>
              ) : (
                <div className="detail-thumbs">
                  {attachments.map((attachment) => (
                    <PdfThumbnail
                      key={attachment.id}
                      attachment={attachment}
                      loadFile={onLoadAttachment}
                      onOpen={onOpenAttachment}
                      onDelete={onDeleteAttachment}
                    />
                  ))}
                </div>
              ))}
            </section>
          )}

          {!isClip && renderSummarySection()}

          {(keywordEntries.length > 0 || keywordGenerating || aiConfigured) && (
          <section className="detail-section detail-keywords">
            <div className="detail-section-head">
              <button
                className="detail-section-toggle"
                type="button"
                aria-expanded={keywordsOpen}
                onClick={() => setKeywordsOpen((v) => !v)}
              >
                <span className={keywordsOpen ? 'detail-caret open' : 'detail-caret'}>▸</span>
                <span>关键词</span>
                {keywordEntries.length > 0 && (
                  <span className="detail-section-count">{keywordEntries.length}</span>
                )}
              </button>
            </div>
            {keywordsOpen && (<>
            {keywordEntries.length > 0 ? (
              /* 关键词只按语言分组（中文在前、英文在后），不再展示数据来源说明。 */
              <div className="detail-info-grid single">
                <div className="detail-info-col">
                  {([
                    ['zh', zhKeywordList],
                    ['en', enKeywordList]
                  ] as const).map(([lang, list]) => {
                    if (list.length === 0) return null
                    return (
                      <div className="detail-info-item" key={lang}>
                        <span>{KEYWORD_LANG_LABELS[lang]}</span>
                        <strong>
                          <span className="detail-keyword-line">
                            {list.map((text) => (
                              <span className="detail-keyword-entry" key={`${lang}-${text}`}>
                                <button
                                  type="button"
                                  className="detail-keyword-text"
                                  title={`点击复制「${text}」`}
                                  aria-label={`复制关键词 ${text}`}
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(text)
                                    setKeywordCopied(text)
                                    window.setTimeout(() => {
                                      setKeywordCopied((current) => (current === text ? '' : current))
                                    }, 1200)
                                  }}
                                >
                                  {text}
                                </button>
                              </span>
                            ))}
                          </span>
                        </strong>
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : keywordGenerating ? (
              <div className="detail-keywords-empty">正在根据论文摘要生成推荐关键词…</div>
            ) : aiConfigured ? (
              <div className="detail-keywords-empty">
                <span>暂无可用关键词</span>
                <button
                  type="button"
                  className="detail-keyword-generate"
                  onClick={() => { void generateKeywords() }}
                >
                  生成推荐关键词
                </button>
              </div>
            ) : (
              <div className="detail-keywords-empty">暂无可用关键词</div>
            )}
            {keywordError && <div className="detail-keyword-error">{keywordError}</div>}
            {keywordCopied && <div className="detail-keyword-copied">已复制「{keywordCopied}」</div>}
            </>)}
          </section>
          )}

          <section className="detail-section detail-tags">
            <div className="detail-section-head">
              <button
                className="detail-section-toggle"
                type="button"
                aria-expanded={tagsOpen}
                onClick={() => setTagsOpen((v) => !v)}
              >
                <span className={tagsOpen ? 'detail-caret open' : 'detail-caret'}>▸</span>
                <span>标签</span>
                {recordTags.length > 0 && (
                  <span className="detail-section-count">{recordTags.length}</span>
                )}
              </button>
            </div>
            {tagsOpen && (<>
              {recordTags.length > 0 ? (
                <div className="detail-tag-line">
                  {recordTags.map((tag) => (
                    <span className="detail-tag-chip" key={tag}>
                      <button
                        type="button"
                        className="detail-tag-copy"
                        title={`点击复制「${tag}」`}
                        aria-label={`复制标签 ${tag}`}
                        onClick={() => {
                          void navigator.clipboard?.writeText(tag)
                          setTagCopied(tag)
                          window.setTimeout(() => {
                            setTagCopied((current) => (current === tag ? '' : current))
                          }, 1200)
                        }}
                      >
                        <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true">
                          <path
                            d="M3.5 11.2V4a.5.5 0 0 1 .5-.5h7.2l9 9a1 1 0 0 1 0 1.4l-6.8 6.8a1 1 0 0 1-1.4 0z"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinejoin="round"
                          />
                          <circle cx="7.6" cy="7.6" r="1.3" fill="currentColor" />
                        </svg>
                        <span>{tag}</span>
                      </button>
                      <button
                        type="button"
                        className="detail-tag-remove"
                        title={`删除标签「${tag}」`}
                        aria-label={`删除标签 ${tag}`}
                        onClick={() => removeTag(tag)}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="detail-tag-editor">
                <input
                  type="text"
                  className="detail-tag-input"
                  value={tagDraft}
                  placeholder="添加标签，回车确认"
                  aria-label="添加标签"
                  onChange={(event) => setTagDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault()
                      addTagDraft()
                    } else if (event.key === 'Escape') {
                      setTagDraft('')
                    }
                  }}
                />
                <button
                  type="button"
                  className="detail-tag-add"
                  disabled={!tagDraft.trim()}
                  title={tagDraft.trim() ? '添加到标签' : '请先输入标签'}
                  onClick={addTagDraft}
                >
                  添加
                </button>
              </div>
              {tagCopied && <div className="detail-keyword-copied">已复制标签「{tagCopied}」</div>}
            </>)}
          </section>

          {chineseCandidates.length > 0 && (
            <section className="detail-section detail-candidates">
              <div className="detail-section-head static">
                <span className="detail-caret detail-caret-spacer" aria-hidden="true">▸</span>
                <span>中文数据源候选</span>
                <span className="detail-candidates-hint">请确认后写入</span>
              </div>
              <div className="detail-candidate-list">
                {chineseCandidates.map((candidate, index) => {
                  const sourceLabel = candidate.source === 'ai' ? 'AI 多模态（推测）' : candidate.sourceLabel
                  return (
                    <div className={`detail-candidate ${selectedCandidateIndex === index ? 'selected' : ''}`} key={`${candidate.source}-${candidate.title}-${index}`}>
                      <label className="detail-candidate-main">
                        <input
                          type="radio"
                          name="chinese-candidate"
                          checked={selectedCandidateIndex === index}
                          onChange={() => setSelectedCandidateIndex(index)}
                        />
                        <span className="detail-candidate-title">{candidate.title}</span>
                      </label>
                      <div className="detail-candidate-meta">
                        <span>{sourceLabel}</span>
                        <span>匹配度 {Math.round(candidate.score * 100)}%</span>
                        {candidate.exactTitle && <span>标题精确</span>}
                        {candidate.yearMatch && <span>年份一致</span>}
                      </div>
                      <div className="detail-candidate-fields">
                        {candidate.authors.length > 0 && <span>作者：{candidate.authors.join('; ')}</span>}
                        {candidate.journal && <span>期刊：{candidate.journal}</span>}
                        {candidate.year && <span>年份：{candidate.year}</span>}
                        {(candidate.volume || candidate.issue || candidate.pages) && (
                          <span>卷期页码：{[candidate.volume, candidate.issue, candidate.pages].filter(Boolean).join(' / ')}</span>
                        )}
                        {candidate.doi && <span>DOI：{candidate.doi}</span>}
                      </div>
                    </div>
                  )
                })}
              </div>
              <div className="detail-candidate-actions">
                <button
                  type="button"
                  className="detail-candidate-apply"
                  disabled={selectedCandidateIndex === null || applyingCandidate}
                  onClick={() => {
                    if (selectedCandidateIndex === null) return
                    applyChineseCandidate(chineseCandidates[selectedCandidateIndex])
                  }}
                >
                  采用所选候选
                </button>
                <span className="detail-candidates-note">AI 结果为推测，不会标记为数据库匹配。</span>
              </div>
            </section>
          )}

          {record.metadata?.chineseDiagnostics && record.metadata.chineseDiagnostics.length > 0 && (
            <section className="detail-section">
              <div className="detail-section-head static">
                <span className="detail-caret detail-caret-spacer" aria-hidden="true">▸</span>
                <span>中文数据源检索</span>
              </div>
              <div className="detail-diagnostics">
                {record.metadata.chineseDiagnostics.map((diagnostic) => (
                  <div key={diagnostic.source} className={`detail-diagnostic ${diagnostic.ok ? 'ok' : 'failed'}`}>
                    <span>{diagnostic.source}</span>
                    <span>{diagnostic.ok ? `命中 ${diagnostic.count} 条` : diagnostic.error || '失败'}</span>
                  </div>
                ))}
              </div>
              {record.metadata.chineseDiagnostics.some((d) => d.source === 'cnki' && !d.ok) && (
                <div className="detail-cnki-verify">
                  <button
                    type="button"
                    className="detail-cnki-open"
                    onClick={() => {
                      void window.api.cnkiOpenVerification().then((r) => {
                        if (r.opened) setCnkiStatus('已在外部浏览器打开 CNKI，请完成登录/验证后点击「我已完成验证」')
                      })
                    }}
                  >
                    去 CNKI 验证
                  </button>
                  <button
                    type="button"
                    className="detail-cnki-confirm"
                    onClick={() => {
                      void window.api.cnkiConfirmVerified().then((r) => {
                        if (r.verified) setCnkiStatus('已记录验证状态，请重新识别以重新检索 CNKI')
                      })
                    }}
                  >
                    我已完成验证
                  </button>
                  {cnkiStatus && <span className="detail-cnki-hint">{cnkiStatus}</span>}
                </div>
              )}
            </section>
          )}

          {/* 期刊指标栏目已移除：仅保留后台取数（结果只用于信息栏里的 IF 行） */}
          {!isClip && (
            <div className="detail-journal-auto" hidden aria-hidden="true">
              <JournalMetricsPanel item={record} embedded open={false} />
            </div>
          )}

          {!isClip && (
            <section className="detail-section detail-references">
              <ReferenceListPanel
                recordId={record.id}
                doi={doi}
                title={meta?.title || record.name.replace(/\.pdf$/i, '')}
                authors={authors}
                year={meta?.year || ''}
                open={referencesOpen}
                onToggleOpen={() => setReferencesOpen((v) => !v)}
                onOpenInBrowser={onOpenInBrowser}
                onGrabPdf={onGrabReferencePdf}
                onCiteReference={onCiteReference}
                loadPdfText={
                  attachments[0]
                    ? async () => {
                        const file = await onLoadAttachment(attachments[0])
                        return window.api.pdfPageTexts(new Uint8Array(await file.arrayBuffer()))
                      }
                    : undefined
                }
                onOpenPdfPage={
                  attachments[0]
                    ? (page) => onOpenAttachment(attachments[0], page)
                    : undefined
                }
              />
            </section>
          )}
        </div>
      </section>
  )
}
