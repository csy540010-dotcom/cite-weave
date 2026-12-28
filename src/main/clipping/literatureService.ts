/**
 * 文献抓取服务（Zotero 风格，中英文文献页通用）。
 *
 * 1. 通过内置浏览器执行只读题录提取脚本（citation_* / DC / PRISM meta、JSON-LD、
 *    知网/万方/维普/百度学术等中文站点 DOM 与英文出版社页面 DOM、PDF 链接）；
 * 2. 页面字段缺失时按 DOI / 标题在线补全：
 *    - 英文：Crossref（DOI 优先，其次标题匹配）；
 *    - 中文：复用项目已有的 Jasminum 数据源适配（PubScholar / NCPSSD / 中华医学期刊）；
 *    只补充缺失字段，不覆盖页面已识别的值，也不伪造任何字段；
 * 3. 页面提供可下载 PDF 时用内置浏览器会话（保留登录态与 Referer）下载真实 PDF 字节并保存附件；
 *    没有页面链接时，若 DOI 被 OpenAlex 标记为开放获取，才尝试开放获取 PDF，不绕过订阅或登录；
 * 4. 所有失败都如实记录，不创建假附件、不把登录页/HTML 当 PDF。
 */
import { isBuiltinEnabled, getBuiltinSetting } from '../plugins/builtinCapabilities'
import { getGeneralBrowser } from '../community/generalBrowser'
import { saveAttachment } from '../attachments/attachmentStore'
import { fetchOpenAccessPdf } from '../reference/openAccessPdf'
import { resolveChineseMetadata, titleSimilarityScore } from '../metadata/providers/chinese/chineseMetadataProvider'
import type {
  LiteratureAttachment,
  LiteratureCaptureDraft,
  LiteratureItemType
} from '../../shared/clippingTypes'
import { buildLiteratureExtractorScript, type RawLiteratureCapture } from './literatureExtractor'

const MAX_PDF_BYTES = 60 * 1024 * 1024
const PDF_FETCH_TIMEOUT_MS = 25_000
const CROSSREF_TIMEOUT_MS = 8_000
const CHINESE_ENRICH_TIMEOUT_MS = 9_000

type EnrichCandidate = {
  source: string
  title: string
  authors: string[]
  year: string
  journal: string
  publisher: string
  doi: string
  issn: string
  volume: string
  issue: string
  pages: string
  abstract: string
  keywords: string[]
  itemType?: LiteratureItemType
}

type EnrichResult = {
  candidate: EnrichCandidate | null
  source: string
  note?: string
}

function line(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

function cleanDoi(value: unknown): string {
  const s = line(value)
  if (!s) return ''
  const stripped = s.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '').replace(/^doi\s*[:：]\s*/i, '')
  const match = stripped.match(/10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i)
  return match ? match[0].replace(/[)\].,;<>"']+$/g, '') : ''
}

function cleanIssn(value: unknown): string {
  const s = line(value).toUpperCase()
  const match = s.match(/\d{4}\s*[-–—]?\s*\d{3}[\dX]/)
  if (!match) return ''
  const compact = match[0].replace(/[^0-9X]/g, '')
  return compact.length === 8 ? `${compact.slice(0, 4)}-${compact.slice(4)}` : ''
}

function yearOf(value: unknown): string {
  const s = line(value)
  const match = s.match(/(?:19|20)\d{2}/)
  return match ? match[0] : ''
}

function limitText(value: unknown, max: number): string {
  const s = line(value)
  return s.length > max ? s.slice(0, max) : s
}

function normalizeItemType(value: unknown): LiteratureItemType {
  const raw = String(value ?? '')
  if (
    raw === 'journalArticle' ||
    raw === 'conferencePaper' ||
    raw === 'thesis' ||
    raw === 'book' ||
    raw === 'bookChapter' ||
    raw === 'other'
  ) {
    return raw
  }
  return 'other'
}

function normalizeAuthors(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const name = line(item).slice(0, 80)
    if (!name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
    if (out.length >= 60) break
  }
  return out
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const kw = line(item).replace(/^#+/, '').slice(0, 60)
    if (!kw) continue
    const key = kw.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(kw)
    if (out.length >= 30) break
  }
  return out
}

function uniqueUrls(value: unknown, baseUrl: string): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) continue
    try {
      const resolved = new URL(item.trim(), baseUrl)
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue
      const href = resolved.toString()
      if (!out.includes(href)) out.push(href)
      if (out.length >= 6) break
    } catch {
      /* ignore */
    }
  }
  return out
}

function stripMarkup(value: unknown): string {
  const raw = typeof value === 'string' ? value : ''
  if (!raw) return ''
  return raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

async function fetchJson(url: string, timeoutMs: number): Promise<any | null> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CiteWeave/1.0 (literature capture)'
      },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) return null
    return (await response.json()) as unknown
  } catch {
    return null
  }
}

function crossrefItemToCandidate(item: any, source = 'Crossref'): EnrichCandidate | null {
  if (!item || typeof item !== 'object') return null
  const title = stripMarkup(Array.isArray(item.title) ? item.title[0] : item.title)
  if (!title) return null
  const authors: string[] = []
  if (Array.isArray(item.author)) {
    for (const author of item.author) {
      const name = line(
        author?.name || [author?.given, author?.family].filter(Boolean).join(' ')
      )
      if (name && !authors.includes(name)) authors.push(name)
    }
  }
  const dateParts =
    item.published?.['date-parts']?.[0] ||
    item['published-print']?.['date-parts']?.[0] ||
    item['published-online']?.['date-parts']?.[0] ||
    item.issued?.['date-parts']?.[0] ||
    []
  let issn = ''
  if (Array.isArray(item['issn-type'])) {
    const print = item['issn-type'].find((entry: any) => entry?.type === 'print')?.value
    const electronic = item['issn-type'].find((entry: any) => entry?.type === 'electronic')?.value
    issn = cleanIssn(print) || cleanIssn(electronic)
  }
  if (!issn && Array.isArray(item.ISSN)) issn = cleanIssn(item.ISSN[0])
  const rawType = String(item.type || '')
  let itemType: LiteratureItemType = 'journalArticle'
  if (rawType === 'book' || rawType === 'monograph') itemType = 'book'
  else if (rawType === 'book-chapter' || rawType === 'book-section' || rawType === 'book-part') itemType = 'bookChapter'
  else if (rawType === 'proceedings-article' || rawType === 'proceedings') itemType = 'conferencePaper'
  else if (rawType === 'dissertation') itemType = 'thesis'
  else if (rawType === 'report' || rawType === 'dataset') itemType = 'other'
  return {
    source,
    title,
    authors: authors.slice(0, 60),
    year: dateParts?.[0] ? String(dateParts[0]) : '',
    journal: stripMarkup(
      Array.isArray(item['container-title']) && item['container-title'].length
        ? item['container-title'][0]
        : item['event']?.name || ''
    ),
    publisher: stripMarkup(item.publisher),
    doi: cleanDoi(item.DOI),
    issn,
    volume: line(item.volume),
    issue: line(item.issue),
    pages: line(item.page),
    abstract: stripMarkup(item.abstract),
    keywords: Array.isArray(item.subject) ? item.subject.map((s: unknown) => line(s)).filter(Boolean) : [],
    itemType
  }
}

async function lookupCrossref(doi: string, title: string, authors: string[], year: string): Promise<EnrichResult> {
  if (doi) {
    const byDoi = await fetchJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, CROSSREF_TIMEOUT_MS)
    const candidate = byDoi?.message ? crossrefItemToCandidate(byDoi.message, 'Crossref') : null
    if (candidate) return { candidate, source: 'Crossref' }
  }
  if (!title || title.length < 6) return { candidate: null, source: 'Crossref', note: '缺少可检索标题' }
  const url =
    'https://api.crossref.org/works?rows=4&select=DOI,title,author,issued,published,container-title,volume,issue,page,publisher,abstract,subject,ISSN,issn-type,type&query.bibliographic=' +
    encodeURIComponent(title)
  const data = await fetchJson(url, CROSSREF_TIMEOUT_MS)
  const items: any[] = Array.isArray(data?.message?.items) ? data.message.items : []
  let best: { candidate: EnrichCandidate; score: number } | null = null
  for (const item of items) {
    const candidate = crossrefItemToCandidate(item, 'Crossref')
    if (!candidate) continue
    const similarity = titleSimilarityScore(title, candidate.title)
    if (similarity < 0.9) continue
    let score = similarity
    if (year && candidate.year) {
      if (candidate.year === year) score += 0.05
      else if (Math.abs(Number(candidate.year) - Number(year)) > 2) score -= 0.2
    }
    if (authors.length && candidate.authors.length) {
      const set = new Set(candidate.authors.map((name) => name.toLowerCase().replace(/\s+/g, '')))
      const hit = authors.some((name) => set.has(name.toLowerCase().replace(/\s+/g, '')))
      if (hit) score += 0.03
    }
    if (!best || score > best.score) best = { candidate, score }
  }
  if (best && best.score >= 0.9) return { candidate: best.candidate, source: 'Crossref' }
  return { candidate: null, source: 'Crossref', note: 'Crossref 未找到标题足够接近的记录' }
}

function looksChinese(title: string, abstract: string, siteName: string): boolean {
  if (/[\u4e00-\u9fff]/.test(title) || /[\u4e00-\u9fff]/.test(abstract.slice(0, 2000))) return true
  return /(知网|万方|维普|百度学术|超星|中华医学|PubScholar|哲学社会科学)/.test(siteName)
}

async function lookupChinese(
  title: string,
  authors: string[],
  year: string
): Promise<EnrichResult> {
  if (!title || title.length < 4) return { candidate: null, source: '中文数据源', note: '缺少可检索标题' }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CHINESE_ENRICH_TIMEOUT_MS)
  try {
    const outcome = await resolveChineseMetadata(
      {
        title,
        authors,
        year,
        // 跳过 CNKI（需要人工验证，抓取时不能弹窗阻塞）；其余为公开中文数据源。
        sourceOrder: ['pubscholar', 'ncpssd', 'yiigle'],
        signal: controller.signal
      }
    )
    const candidate = outcome.recommended
    if (!candidate) {
      const reason = outcome.diagnostics.find((d) => !d.ok)?.error
      return { candidate: null, source: '中文数据源', note: reason ? `中文数据源未命中：${reason}` : '中文数据源未匹配到可信记录' }
    }
    const mapped: EnrichCandidate = {
      source: candidate.sourceLabel || '中文数据源',
      title: line(candidate.title),
      authors: normalizeAuthors(candidate.authors),
      year: yearOf(candidate.year),
      journal: line(candidate.journal),
      publisher: line(candidate.publisher),
      doi: cleanDoi(candidate.doi),
      issn: '',
      volume: line(candidate.volume),
      issue: line(candidate.issue),
      pages: line(candidate.pages),
      abstract: line(candidate.abstract),
      keywords: normalizeKeywords(candidate.keywords),
      itemType: normalizeItemType(candidate.itemType)
    }
    return { candidate: mapped, source: mapped.source }
  } catch (error) {
    return {
      candidate: null,
      source: '中文数据源',
      note: error instanceof Error ? error.message : '中文数据源检索失败'
    }
  } finally {
    clearTimeout(timer)
  }
}

function isPdfBytes(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 5) return false
  // 部分 PDF 前面有少量空白/UTF-8 BOM；在前 1024 字节内查找 %PDF- 头部标记。
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 1024))).toString('latin1')
  return head.includes('%PDF-')
}

function pdfFileNameFromUrl(url: string): string {
  try {
    const parsed = new URL(url)
    const last = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '')
    if (last && /\.pdf$/i.test(last)) return last.slice(0, 120)
    // 知网等下载链接常把文件名放在查询参数中（如 download.aspx?file=xxx.pdf）。
    for (const key of ['file', 'filename', 'fileName', 'name', 'download']) {
      const candidate = decodeURIComponent(parsed.searchParams.get(key) || '').trim()
      const base = candidate.split(/[\\/]/).pop() || ''
      if (base && /\.pdf$/i.test(base) && base.length <= 120) return base
    }
    if (last && last.length <= 80 && /^[A-Za-z0-9._-]+$/.test(last)) return `${last}.pdf`
  } catch {
    /* ignore */
  }
  return ''
}

function safePdfName(title: string): string {
  const cleaned = (title || 'document')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
  return `${cleaned || 'document'}.pdf`
}

function safeScreenshotName(title: string): string {
  const cleaned = (title || '文献页面')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
  return `${cleaned || '文献页面'}-网页截图.png`
}

/** 页面没有可下载 PDF（如付费墙/订阅页）时，保存当前可见页面截图作为替代附件。 */
async function tryCapturePageScreenshot(
  pageUrl: string,
  draftId: string,
  title: string
): Promise<{ attachment?: LiteratureAttachment; error?: string }> {
  try {
    const shot = await getGeneralBrowser().capturePagePng()
    if (!shot.ok) return { error: shot.error }
    const fileName = safeScreenshotName(title)
    const saved = saveAttachment(draftId, fileName, shot.bytes)
    return {
      attachment: {
        id: saved.id,
        fileName: saved.fileName,
        path: saved.path,
        sha256: saved.sha256,
        size: saved.size,
        addedAt: saved.addedAt,
        sourceUrl: pageUrl,
        kind: 'screenshot'
      }
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : '页面截图保存失败' }
  }
}

async function tryDownloadPagePdf(
  candidates: string[],
  pageUrl: string,
  draftId: string,
  title: string
): Promise<{ attachment?: LiteratureAttachment; error?: string; attempted: boolean }> {
  if (candidates.length === 0) return { attempted: false }
  let lastError = ''
  for (const candidate of candidates.slice(0, 4)) {
    const fetched = await getGeneralBrowser().fetchDocument(candidate, pageUrl, {
      accept: 'application/pdf,application/octet-stream,*/*;q=0.8',
      maxBytes: MAX_PDF_BYTES,
      timeoutMs: PDF_FETCH_TIMEOUT_MS
    })
    if (!fetched.ok) {
      lastError = `PDF 下载失败（${fetched.error}）`
      continue
    }
    const contentType = fetched.contentType.toLowerCase()
    if (contentType.includes('text/html')) {
      lastError = 'PDF 链接返回了登录/验证页面，未能保存附件'
      continue
    }
    if (!isPdfBytes(fetched.bytes)) {
      lastError = 'PDF 链接返回的内容不是 PDF 文件'
      continue
    }
    const fileName = pdfFileNameFromUrl(candidate) || safePdfName(title)
    const saved = saveAttachment(draftId, fileName, fetched.bytes)
    return {
      attempted: true,
      attachment: {
        id: saved.id,
        fileName: saved.fileName,
        path: saved.path,
        sha256: saved.sha256,
        size: saved.size,
        addedAt: saved.addedAt,
        sourceUrl: candidate
      }
    }
  }
  return { attempted: true, error: lastError || 'PDF 下载失败' }
}

async function tryOpenAccessPdf(
  doi: string,
  title: string,
  draftId: string
): Promise<{ attachment?: LiteratureAttachment; error?: string; attempted: boolean; status?: string }> {
  if (!doi) return { attempted: false }
  try {
    const result = await fetchOpenAccessPdf(doi, title)
    if (result.status === 'found' && Array.isArray(result.bytes) && result.bytes.length > 0) {
      const bytes = new Uint8Array(result.bytes)
      if (!isPdfBytes(bytes)) return { attempted: true, error: '开放获取 PDF 返回的内容不是 PDF 文件', status: result.status }
      const saved = saveAttachment(draftId, result.fileName || safePdfName(title), bytes)
      return {
        attempted: true,
        status: result.status,
        attachment: {
          id: saved.id,
          fileName: saved.fileName,
          path: saved.path,
          sha256: saved.sha256,
          size: saved.size,
          addedAt: saved.addedAt,
          sourceUrl: doi ? `https://doi.org/${encodeURIComponent(doi)}` : undefined
        }
      }
    }
    return {
      attempted: true,
      status: result.status,
      error: result.error || '未能下载开放获取 PDF'
    }
  } catch (error) {
    return {
      attempted: true,
      error: error instanceof Error ? error.message : '开放获取 PDF 下载失败'
    }
  }
}

export async function captureCurrentLiterature(): Promise<LiteratureCaptureDraft> {
  if (!isBuiltinEnabled('builtin.literature-clipper')) {
    throw new Error('文献抓取插件已在内置浏览器工具栏的「插件」中禁用，请先启用。')
  }
  const browser = getGeneralBrowser()
  const currentUrl = browser.currentUrl()
  if (!/^https?:\/\//i.test(currentUrl)) {
    throw new Error('请先在内置浏览器中打开文献页面，再点击「抓取当前文献」。')
  }
  const raw = (await browser.runPageScript(buildLiteratureExtractorScript())) as RawLiteratureCapture | null
  if (!raw || typeof raw !== 'object') {
    throw new Error('未能读取当前页面题录，请等待页面加载完成后再试。')
  }
  const pageUrl = typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url) ? raw.url : currentUrl
  if (!raw.title && !raw.doi && (!raw.authors || raw.authors.length === 0) && !raw.journal) {
    throw new Error('当前页面没有识别到文献题录信息，请确认打开的是文献详情页。')
  }

  const draftId = `lit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const pagePdfUrls = uniqueUrls(raw.pdfUrls, pageUrl)
  const rawItemType = normalizeItemType(raw.itemType)
  const siteName = limitText(raw.siteName || raw.host || '网页', 80)

  let draft: LiteratureCaptureDraft = {
    draftId,
    title: limitText(raw.title, 500),
    url: pageUrl.slice(0, 4000),
    authors: normalizeAuthors(raw.authors),
    year: yearOf(raw.year),
    journal: limitText(raw.journal, 300),
    publisher: limitText(raw.publisher, 200),
    doi: cleanDoi(raw.doi),
    issn: cleanIssn(raw.issn),
    volume: limitText(raw.volume, 60),
    issue: limitText(raw.issue, 60),
    pages: limitText(raw.pages, 80),
    abstract: limitText(raw.abstract, 12000),
    keywords: normalizeKeywords(raw.keywords),
    pdfUrl: pagePdfUrls[0],
    itemType: rawItemType,
    siteName,
    enrichment: { applied: false, sources: [], filledFields: [] },
    capturedAt: new Date().toISOString()
  }

  const includeAttachment = getBuiltinSetting<boolean>('builtin.literature-clipper', 'includeAttachment') !== false
  const enrichEnabled = getBuiltinSetting<boolean>('builtin.literature-clipper', 'enrichMetadata') !== false

  const importantMissing: Array<keyof Pick<LiteratureCaptureDraft, 'authors' | 'journal' | 'year' | 'abstract' | 'doi' | 'keywords'>> = [
    'authors',
    'journal',
    'year',
    'abstract',
    'doi',
    'keywords'
  ]
  const needsEnrichment = importantMissing.some((key) => {
    const value = draft[key]
    return Array.isArray(value) ? value.length === 0 : !String(value ?? '').trim()
  })

  const enrichmentPromise: Promise<EnrichResult | null> = (async () => {
    if (!enrichEnabled || !needsEnrichment) return null
    if (looksChinese(draft.title, draft.abstract, draft.siteName)) {
      const chinese = await lookupChinese(draft.title, draft.authors, draft.year)
      if (chinese.candidate) return chinese
      // 中文未命中且没有 DOI 时，若标题不是中文则再试 Crossref；否则保留中文诊断。
      return chinese
    }
    return lookupCrossref(draft.doi, draft.title, draft.authors, draft.year)
  })()

  const pagePdfPromise = includeAttachment
    ? tryDownloadPagePdf(pagePdfUrls, pageUrl, draftId, draft.title)
    : Promise.resolve({ attempted: false } as { attachment?: LiteratureAttachment; error?: string; attempted: boolean })

  const [enrichResult, pagePdfResult] = await Promise.all([enrichmentPromise, pagePdfPromise])

  if (enrichResult && enrichResult.candidate) {
    const candidate = enrichResult.candidate
    const filled: string[] = []
    const fillString = (key: 'title' | 'year' | 'journal' | 'publisher' | 'doi' | 'issn' | 'volume' | 'issue' | 'pages' | 'abstract', value: string): void => {
      const current = String(draft[key] ?? '').trim()
      if (!current && value && value.trim()) {
        draft = { ...draft, [key]: value.trim() }
        filled.push(key)
      }
    }
    const fillList = (key: 'authors' | 'keywords', value: string[]): void => {
      const current = draft[key]
      if ((!current || current.length === 0) && value.length > 0) {
        draft = { ...draft, [key]: value }
        filled.push(key)
      }
    }
    fillString('title', candidate.title)
    fillString('year', candidate.year)
    fillString('journal', candidate.journal)
    fillString('publisher', candidate.publisher)
    fillString('doi', candidate.doi)
    fillString('issn', candidate.issn)
    fillString('volume', candidate.volume)
    fillString('issue', candidate.issue)
    fillString('pages', candidate.pages)
    fillString('abstract', candidate.abstract)
    fillList('authors', candidate.authors)
    fillList('keywords', candidate.keywords)
    if (draft.itemType === 'other' && candidate.itemType && candidate.itemType !== 'other') {
      draft = { ...draft, itemType: candidate.itemType }
      filled.push('itemType')
    }
    if (filled.length > 0) {
      draft.enrichment = {
        applied: true,
        sources: [enrichResult.source],
        filledFields: Array.from(new Set(filled)),
        note: enrichResult.note
      }
    } else {
      draft.enrichment = {
        applied: false,
        sources: [enrichResult.source],
        filledFields: [],
        note: '在线数据与页面字段一致或未补充新字段'
      }
    }
  } else if (enrichResult) {
    draft.enrichment = {
      applied: false,
      sources: [enrichResult.source],
      filledFields: [],
      note: enrichResult.note
    }
  }

  if (!includeAttachment) {
    draft.attachmentSkipped = true
  } else if (pagePdfResult.attachment) {
    draft.attachment = pagePdfResult.attachment
  } else {
    // 页面没有可用 PDF 时，仅对标记为开放获取的 DOI 尝试 OA PDF（不绕过订阅/登录）。
    if (draft.doi) {
      const oa = await tryOpenAccessPdf(draft.doi, draft.title, draftId)
      if (oa.attachment) {
        draft.attachment = oa.attachment
      } else if (pagePdfResult.error) {
        draft.attachmentError = pagePdfResult.error
      } else if (oa.attempted) {
        draft.attachmentError = oa.status === 'not-open-access'
          ? '页面未提供可直接下载的 PDF，且该文献未标记为开放获取（不绕过订阅或登录限制）'
          : (oa.error || '未找到可下载的 PDF 附件')
      }
    } else if (pagePdfResult.error) {
      draft.attachmentError = pagePdfResult.error
    }
  }

  // 免费开放获取：PDF 下载成功即止；付费/订阅或页面无 PDF：仅保存当前页面截图（不绕过付费墙）。
  if (includeAttachment && !draft.attachment) {
    const shot = await tryCapturePageScreenshot(pageUrl, draftId, draft.title)
    if (shot.attachment) {
      draft.screenshot = shot.attachment
    } else {
      draft.screenshotError = shot.error || '页面截图失败'
    }
  }

  return draft
}
