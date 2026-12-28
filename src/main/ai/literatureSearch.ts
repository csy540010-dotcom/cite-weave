/**
 * AI助手「找文献」：在线并行检索多个公开学术元数据源，按 DOI / 标题去重合并。
 * - 数据源：OpenAlex、Crossref、Semantic Scholar、Europe PMC、arXiv、DOAJ；
 * - 不下载 PDF、不绕过付费墙，只返回标题 / 作者 / 年份 / 期刊 / DOI / 摘要等公开信息；
 * - 支持「顶刊」模式：只保留 Nature / Science / Cell 等顶级期刊系列的论文；
 * - 由渲染端在对话中作为上下文注入，或在 Agent 模式下作为工具结果返回。
 */
import { ipcMain } from 'electron'
import type { AiLiteratureCandidate, AiLiteratureSearchResult } from '../../shared/aiTypes'
import { detectTopFieldPhrase, TOP_FIELD_WORD_PATTERN, type TopField } from '../../shared/topFields'
import {
  classifyTopVenue,
  getTopJournalIssns,
  isTopField,
  matchesTopField,
  topFieldLabel
} from './topJournals'

export { isTopJournalVenue } from './topJournals'

const SEARCH_TIMEOUT_MS = 9000
const USER_AGENT = 'CiteWeave/1.0 (literature search; mailto:citeweave@example.com)'

function clip(text: string, limit: number): string {
  const value = (text || '').replace(/\s+/g, ' ').trim()
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value
}

function stripDoi(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : ''
  return raw.replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, num: string) => String.fromCodePoint(Number(num)))
    .replace(/&amp;/g, '&')
}

// ---------------------------------------------------------------- HTTP

async function fetchWithTimeout(
  url: string,
  accept: string,
  timeoutMs = SEARCH_TIMEOUT_MS,
  extraHeaders: Record<string, string> = {}
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        Accept: accept,
        'User-Agent': USER_AGENT,
        ...extraHeaders
      }
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response
  } finally {
    clearTimeout(timer)
  }
}

async function fetchJson(
  url: string,
  extraHeaders: Record<string, string> = {},
  timeoutMs = SEARCH_TIMEOUT_MS
): Promise<unknown> {
  const response = await fetchWithTimeout(url, 'application/json', timeoutMs, extraHeaders)
  return await response.json()
}

// ---------------------------------------------------------------- 顶刊识别

/** 给候选打上顶刊标记，并记录所属学科（综合/医学/计算机等）。 */
function markTopJournal(candidate: AiLiteratureCandidate): AiLiteratureCandidate {
  const field = classifyTopVenue(candidate.venue)
  if (!field) return candidate
  return { ...candidate, topJournal: true, topField: topFieldLabel(field) }
}

// ---------------------------------------------------------------- 数据源解析

/** OpenAlex 的 abstract_inverted_index → 正常摘要文本。 */
function reconstructAbstract(index: unknown): string | undefined {
  if (!index || typeof index !== 'object' || Array.isArray(index)) return undefined
  const positions: Array<[number, string]> = []
  for (const [word, value] of Object.entries(index as Record<string, unknown>)) {
    if (!Array.isArray(value)) continue
    for (const pos of value) {
      const indexNumber = Number(pos)
      if (Number.isFinite(indexNumber)) positions.push([indexNumber, word])
    }
  }
  if (positions.length === 0) return undefined
  positions.sort((a, b) => a[0] - b[0])
  const text = positions.map((entry) => entry[1]).join(' ').replace(/\s+/g, ' ').trim()
  return text ? clip(text, 600) : undefined
}

function openAlexCandidate(item: any): AiLiteratureCandidate | null {
  if (!item || typeof item !== 'object') return null
  const title = String(item.title || item.display_name || '').trim()
  if (!title) return null
  const authorships = Array.isArray(item.authorships) ? item.authorships : []
  const authors = authorships
    .map((entry: any) => String(entry?.author?.display_name || '').trim())
    .filter(Boolean)
  const venue = String(item?.primary_location?.source?.display_name || '').trim() || undefined
  const doi = stripDoi(item.doi) || undefined
  const year =
    typeof item.publication_year === 'number' && item.publication_year > 0
      ? String(item.publication_year)
      : undefined
  const abstract = reconstructAbstract(item.abstract_inverted_index)
  const pdfUrl = String(
    item?.best_oa_location?.pdf_url || item?.open_access?.oa_url || ''
  ).trim()
  const url =
    String(item?.primary_location?.landing_page_url || '').trim() ||
    (doi ? `https://doi.org/${doi}` : undefined)
  return {
    title: clip(title, 220),
    authors: authors.slice(0, 8),
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
    ...(typeof item.cited_by_count === 'number' ? { citedByCount: item.cited_by_count } : {}),
    ...(abstract ? { abstract } : {}),
    source: 'OpenAlex',
    ...(item?.open_access?.is_oa === true ? { isOpenAccess: true } : {}),
    ...(pdfUrl ? { pdfUrl } : {})
  }
}

function crossrefCandidate(item: any): AiLiteratureCandidate | null {
  if (!item || typeof item !== 'object') return null
  const titleRaw = Array.isArray(item.title) ? item.title[0] : item.title
  const title = decodeHtmlEntities(String(titleRaw || '').trim())
  if (!title) return null
  const authors = Array.isArray(item.author)
    ? item.author
        .map((entry: any) => [entry?.given, entry?.family].filter(Boolean).join(' ').trim())
        .filter(Boolean)
    : []
  const venueRaw = Array.isArray(item['container-title']) ? item['container-title'][0] : ''
  const venue = String(venueRaw || '').trim() || undefined
  const year =
    typeof item?.issued?.['date-parts']?.[0]?.[0] === 'number'
      ? String(item.issued['date-parts'][0][0])
      : undefined
  const doi = stripDoi(item.DOI) || undefined
  const abstractRaw = typeof item.abstract === 'string' ? item.abstract.replace(/<[^>]+>/g, ' ') : ''
  const abstract = abstractRaw.trim() ? clip(decodeHtmlEntities(abstractRaw), 600) : undefined
  return {
    title: clip(title, 220),
    authors: authors.slice(0, 8),
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    ...(doi ? { doi } : {}),
    ...(doi ? { url: `https://doi.org/${doi}` } : {}),
    ...(typeof item['is-referenced-by-count'] === 'number'
      ? { citedByCount: item['is-referenced-by-count'] }
      : {}),
    ...(abstract ? { abstract } : {}),
    source: 'Crossref'
  }
}

function semanticScholarCandidate(item: any): AiLiteratureCandidate | null {
  if (!item || typeof item !== 'object') return null
  const title = String(item.title || '').trim()
  if (!title) return null
  const authors = Array.isArray(item.authors)
    ? item.authors.map((entry: any) => String(entry?.name || '').trim()).filter(Boolean)
    : []
  const doi = stripDoi(item?.externalIds?.DOI) || undefined
  const pdfUrl = String(item?.openAccessPdf?.url || '').trim()
  const url =
    String(item?.url || '').trim() || (doi ? `https://doi.org/${doi}` : undefined)
  const abstract = item.abstract ? clip(String(item.abstract), 600) : undefined
  return {
    title: clip(title, 220),
    authors: authors.slice(0, 8),
    ...(typeof item.year === 'number' && item.year > 0 ? { year: String(item.year) } : {}),
    ...(item.venue ? { venue: String(item.venue).trim() } : {}),
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
    ...(typeof item.citationCount === 'number' ? { citedByCount: item.citationCount } : {}),
    ...(abstract ? { abstract } : {}),
    source: 'Semantic Scholar',
    ...(pdfUrl ? { isOpenAccess: true, pdfUrl } : {})
  }
}

function europePmcCandidate(item: any): AiLiteratureCandidate | null {
  if (!item || typeof item !== 'object') return null
  const title = decodeHtmlEntities(String(item.title || '').replace(/<[^>]+>/g, ' ')).trim()
  if (!title) return null
  const authors = String(item.authorString || '')
    .split(/,\s*/)
    .map((name: string) => name.trim().replace(/\.$/, ''))
    .filter(Boolean)
  const venueRaw =
    item?.journalInfo?.journal?.title ||
    item?.journalInfo?.journal?.medlineAbbreviation ||
    item?.journalTitle ||
    ''
  const venue = String(venueRaw || '').trim() || undefined
  const doi = stripDoi(item.doi) || undefined
  const year = /^\d{4}$/.test(String(item.pubYear || '')) ? String(item.pubYear) : undefined
  const abstractRaw = typeof item.abstractText === 'string' ? item.abstractText.replace(/<[^>]+>/g, ' ') : ''
  const abstract = abstractRaw.trim() ? clip(decodeHtmlEntities(abstractRaw), 600) : undefined
  const openFlag = String(item.isOpenAccess || '').toUpperCase() === 'Y'
  const urls = Array.isArray(item?.fullTextUrlList?.fullTextUrl) ? item.fullTextUrlList.fullTextUrl : []
  const freeEntry = (entry: any) => {
    const code = String(entry?.availabilityCode || '').toUpperCase()
    const availability = String(entry?.availability || '')
    return code === 'F' || code === 'OA' || /free|open/i.test(availability)
  }
  const pdfEntry = urls.find(
    (entry: any) => String(entry?.documentStyle || '').toLowerCase() === 'pdf' && freeEntry(entry)
  )
  const pdfUrl = String(pdfEntry?.url || '').trim() || undefined
  const pmcid = String(item.pmcid || '').trim()
  const url =
    (doi ? `https://doi.org/${doi}` : '') ||
    (pmcid ? `https://europepmc.org/article/PMC/${pmcid}` : '')
  const literal = /literal/i.test(String(item.source || ''))
  if (literal) return null
  return {
    title: clip(title, 220),
    authors: authors.slice(0, 8),
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
    ...(typeof item.citedByCount === 'number' ? { citedByCount: item.citedByCount } : {}),
    ...(abstract ? { abstract } : {}),
    source: 'Europe PMC',
    ...(openFlag || pdfUrl ? { isOpenAccess: true } : {}),
    ...(pdfUrl ? { pdfUrl } : {})
  }
}

function decodeXmlEntities(text: string): string {
  return decodeHtmlEntities(text)
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/\s+/g, ' ')
    .trim()
}

function arxivEntries(xml: string): string[] {
  const entries: string[] = []
  const pattern = /<entry>([\s\S]*?)<\/entry>/gi
  let match = pattern.exec(xml)
  while (match) {
    entries.push(match[1])
    match = pattern.exec(xml)
  }
  return entries
}

function arxivCandidate(entry: string): AiLiteratureCandidate | null {
  const pick = (pattern: RegExp): string => {
    const found = pattern.exec(entry)
    return found ? decodeXmlEntities(found[1]) : ''
  }
  const title = pick(/<title>([\s\S]*?)<\/title>/i)
  if (!title) return null
  const summary = pick(/<summary>([\s\S]*?)<\/summary>/i)
  const idRaw = pick(/<id>([\s\S]*?)<\/id>/i)
  const url = idRaw
    ? idRaw.replace(/^http:\/\//i, 'https://').replace(/v\d+$/i, '')
    : ''
  const pdfMatch = /<link[^>]*title="pdf"[^>]*href="([^"]+)"/i.exec(entry)
  const pdfUrl = pdfMatch
    ? decodeXmlEntities(pdfMatch[1]).replace(/^http:\/\//i, 'https://')
    : url
      ? `${url}.pdf`
      : ''
  const authors: string[] = []
  const authorPattern = /<author>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi
  let authorMatch = authorPattern.exec(entry)
  while (authorMatch) {
    const name = decodeXmlEntities(authorMatch[1])
    if (name) authors.push(name)
    authorMatch = authorPattern.exec(entry)
  }
  const published = pick(/<published>([\s\S]*?)<\/published>/i)
  const year = /^\d{4}/.test(published) ? published.slice(0, 4) : undefined
  const doiRaw = pick(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/i)
  const doi = stripDoi(doiRaw) || undefined
  const journalRef = pick(/<arxiv:journal_ref[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/i)
  return {
    title: clip(title, 220),
    authors: authors.slice(0, 8),
    ...(year ? { year } : {}),
    ...(journalRef ? { venue: clip(journalRef, 80) } : {}),
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
    ...(summary ? { abstract: clip(summary, 600) } : {}),
    source: 'arXiv',
    isOpenAccess: true,
    ...(pdfUrl ? { pdfUrl } : {})
  }
}

function doajCandidate(item: any): AiLiteratureCandidate | null {
  const bib = item?.bibjson
  if (!bib || typeof bib !== 'object') return null
  const title = decodeHtmlEntities(String(bib.title || '').trim())
  if (!title) return null
  const authors = Array.isArray(bib.author)
    ? bib.author.map((entry: any) => String(entry?.name || '').trim()).filter(Boolean)
    : []
  const identifiers = Array.isArray(bib.identifier) ? bib.identifier : []
  const doiEntry = identifiers.find((entry: any) => String(entry?.type || '').toLowerCase() === 'doi')
  const doi = stripDoi(doiEntry?.id) || undefined
  const links = Array.isArray(bib.link) ? bib.link : []
  const fulltext = links.find((entry: any) => String(entry?.type || '').toLowerCase() === 'fulltext')
  const pdfLink = links.find(
    (entry: any) =>
      String(entry?.type || '').toLowerCase() === 'fulltext' && /\.pdf(\?|$)/i.test(String(entry?.url || ''))
  )
  const url = String(fulltext?.url || '').trim() || (doi ? `https://doi.org/${doi}` : '')
  const venue = String(bib?.journal?.title || '').trim() || undefined
  const year = /^\d{4}$/.test(String(bib.year || '')) ? String(bib.year) : undefined
  const abstract = bib.abstract ? clip(decodeHtmlEntities(String(bib.abstract)), 600) : undefined
  return {
    title: clip(title, 220),
    authors: authors.slice(0, 8),
    ...(year ? { year } : {}),
    ...(venue ? { venue } : {}),
    ...(doi ? { doi } : {}),
    ...(url ? { url } : {}),
    ...(abstract ? { abstract } : {}),
    source: 'DOAJ',
    isOpenAccess: true,
    ...(pdfLink?.url ? { pdfUrl: String(pdfLink.url) } : {})
  }
}

// ---------------------------------------------------------------- 各数据源检索

async function searchOpenAlex(
  query: string,
  limit: number,
  topJournals: boolean,
  topField: TopField | null = null
): Promise<AiLiteratureCandidate[]> {
  const issns = topJournals ? getTopJournalIssns(topField) : []
  const filter = issns.length
    ? `&filter=${encodeURIComponent(`primary_location.source.issn:${issns.join('|')}`)}`
    : ''
  const url =
    'https://api.openalex.org/works?search=' +
    encodeURIComponent(query) +
    `&per-page=${Math.min(10, Math.max(1, limit))}${filter}` +
    '&select=id,doi,title,display_name,publication_year,authorships,primary_location,cited_by_count,abstract_inverted_index,open_access,best_oa_location'
  const json = (await fetchJson(url)) as { results?: unknown[] }
  return Array.isArray(json?.results)
    ? (json.results.map(openAlexCandidate).filter(Boolean) as AiLiteratureCandidate[])
    : []
}

async function searchCrossref(query: string, limit: number): Promise<AiLiteratureCandidate[]> {
  const url =
    'https://api.crossref.org/works?rows=' +
    String(Math.min(10, Math.max(1, limit))) +
    '&select=DOI,title,author,issued,container-title,abstract,is-referenced-by-count&query=' +
    encodeURIComponent(query)
  const json = (await fetchJson(url, {}, 5500)) as { message?: { items?: unknown[] } }
  return Array.isArray(json?.message?.items)
    ? (json.message.items.map(crossrefCandidate).filter(Boolean) as AiLiteratureCandidate[])
    : []
}

async function searchSemanticScholar(
  query: string,
  limit: number
): Promise<AiLiteratureCandidate[]> {
  const url =
    'https://api.semanticscholar.org/graph/v1/paper/search?query=' +
    encodeURIComponent(query) +
    `&limit=${Math.min(20, Math.max(1, limit))}` +
    '&fields=title,authors,year,venue,externalIds,abstract,citationCount,openAccessPdf,url'
  const apiKey = (process.env.SEMANTIC_SCHOLAR_API_KEY || '').trim()
  const json = (await fetchJson(url, apiKey ? { 'x-api-key': apiKey } : {}, 4500)) as { data?: unknown[] }
  return Array.isArray(json?.data)
    ? (json.data.map(semanticScholarCandidate).filter(Boolean) as AiLiteratureCandidate[])
    : []
}

async function searchEuropePmc(query: string, limit: number): Promise<AiLiteratureCandidate[]> {
  const url =
    'https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=' +
    encodeURIComponent(query) +
    `&format=json&pageSize=${Math.min(25, Math.max(1, limit))}&resultType=core`
  const json = (await fetchJson(url)) as { resultList?: { result?: unknown[] } }
  return Array.isArray(json?.resultList?.result)
    ? (json.resultList.result.map(europePmcCandidate).filter(Boolean) as AiLiteratureCandidate[])
    : []
}

async function searchArxiv(query: string, limit: number): Promise<AiLiteratureCandidate[]> {
  const terms = query
    .replace(/[^\p{L}\p{N}\s-]+/gu, ' ')
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean)
    .slice(0, 8)
  if (terms.length === 0) return []
  const searchQuery = terms.map((term) => `all:"${term}"`).join('+AND+')
  const url =
    'https://export.arxiv.org/api/query?search_query=' +
    searchQuery +
    `&start=0&max_results=${Math.min(10, Math.max(1, limit))}&sortBy=relevance`
  const response = await fetchWithTimeout(url, 'application/atom+xml', 4000)
  const xml = await response.text()
  return arxivEntries(xml)
    .map(arxivCandidate)
    .filter(Boolean) as AiLiteratureCandidate[]
}

async function searchDoaj(query: string, limit: number): Promise<AiLiteratureCandidate[]> {
  const url =
    'https://doaj.org/api/search/articles/' +
    encodeURIComponent(query) +
    `?pageSize=${Math.min(20, Math.max(1, limit))}`
  const json = (await fetchJson(url, {}, 4500)) as { results?: unknown[] }
  return Array.isArray(json?.results)
    ? (json.results.map(doajCandidate).filter(Boolean) as AiLiteratureCandidate[])
    : []
}

// ---------------------------------------------------------------- 合并去重

function normalizeDoiForMerge(value?: string): string {
  return stripDoi(value).trim().toLowerCase()
}

function normalizeTitleForMerge(value?: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/** 同一篇文献来自多个源时，用更完整的字段补齐已有候选。 */
function mergeCandidateFields(base: AiLiteratureCandidate, extra: AiLiteratureCandidate): void {
  if (!base.doi && extra.doi) base.doi = extra.doi
  if (!base.venue && extra.venue) base.venue = extra.venue
  if (!base.year && extra.year) base.year = extra.year
  if ((!base.authors || base.authors.length === 0) && extra.authors?.length) {
    base.authors = extra.authors
  }
  if (!base.abstract && extra.abstract) base.abstract = extra.abstract
  if (!base.url && extra.url) base.url = extra.url
  if (!base.pdfUrl && extra.pdfUrl) base.pdfUrl = extra.pdfUrl
  if (extra.isOpenAccess) base.isOpenAccess = true
  if (typeof extra.citedByCount === 'number') {
    if (typeof base.citedByCount !== 'number' || extra.citedByCount > base.citedByCount) {
      base.citedByCount = extra.citedByCount
    }
  }
  if (!base.topJournal && extra.topJournal) base.topJournal = true
}

/** 各源结果按轮询顺序合并：既保留每个源的相关度排序，又避免单一源霸榜。 */
function mergeSourceResults(
  lists: AiLiteratureCandidate[][],
  opts: { limit: number; topJournals: boolean; topField?: TopField | null }
): AiLiteratureCandidate[] {
  const merged = new Map<string, AiLiteratureCandidate>()
  const order: string[] = []
  const maxLength = lists.reduce((max, list) => Math.max(max, list.length), 0)
  for (let position = 0; position < maxLength; position += 1) {
    for (const list of lists) {
      const item = list[position]
      if (!item) continue
      const key =
        (item.doi && `doi:${normalizeDoiForMerge(item.doi)}`) ||
        `title:${normalizeTitleForMerge(item.title)}`
      if (!key || key === 'title:') continue
      const existing = merged.get(key)
      if (existing) {
        mergeCandidateFields(existing, item)
      } else {
        const copy: AiLiteratureCandidate = { ...item, authors: [...(item.authors || [])] }
        merged.set(key, copy)
        order.push(key)
      }
    }
  }
  let results = order.map((key) => markTopJournal(merged.get(key)!))
  if (opts.topJournals) {
    const field = opts.topField ?? null
    results = results.filter(
      (item) => item.topJournal === true && matchesTopField(item.venue, field)
    )
    if (field) {
      // 按学科检索时，候选的学科标签统一成限定学科
      const label = topFieldLabel(field)
      results = results.map((item) => ({ ...item, topField: label }))
    }
  }
  return results.slice(0, opts.limit)
}

// ---------------------------------------------------------------- 中文查询转写

const CJK_PATTERN = /[\u3400-\u9fff]/
const TRANSLATE_TIMEOUT_MS = 5000

/**
 * OpenAlex / Crossref 等对中文检索词召回质量很差，中文提问先用公开翻译接口转成英文检索式；
 * 失败或超时则原样检索，不影响主流程。
 */
async function translateToEnglish(query: string): Promise<string | null> {
  if (!CJK_PATTERN.test(query)) return null
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TRANSLATE_TIMEOUT_MS)
  try {
    const url =
      'https://api.mymemory.translated.net/get?q=' +
      encodeURIComponent(query) +
      '&langpair=zh-CN%7Cen'
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } })
    if (!response.ok) return null
    const json = (await response.json()) as { responseData?: { translatedText?: string } }
    const raw = typeof json?.responseData?.translatedText === 'string' ? json.responseData.translatedText : ''
    const text = decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim()
    if (!text || CJK_PATTERN.test(text)) return null
    if (/^(MYMEMORY WARNING|QUOTA|INVALID|PLEASE SELECT)/i.test(text)) return null
    return text.length > 200 ? text.slice(0, 200) : text
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

const TOP_INTENT_PATTERN =
  /(顶刊|顶级期刊|顶尖期刊|顶级刊物|高水平期刊|顶级论文|顶会|顶级会议|顶尖会议|顶级会议论文|\bCNS\b|\bNSC\b)/i

/** 识别「顶刊 / 顶会 / 医学顶刊 / CNS / Nature 期刊」检索意图，并去掉这些词得到主题检索式。 */
function detectTopJournalsIntent(query: string): {
  topJournals: boolean
  topic: string
  topField: TopField | null
} {
  const raw = (query || '').replace(/\s+/g, ' ').trim()
  const mentionsJournal =
    /\b(nature|science|cell)\b[\s\S]{0,10}(上|里|中|期刊|杂志|正刊|子刊|系列)/i.test(raw) ||
    /(nature|science|cell)\s*(期刊|杂志|正刊|子刊|系列)/i.test(raw)
  const topJournals = TOP_INTENT_PATTERN.test(raw) || mentionsJournal
  if (!topJournals) return { topJournals: false, topic: raw, topField: null }
  const topField = detectTopFieldPhrase(raw)
  const fieldPrefix = `(?:${TOP_FIELD_WORD_PATTERN})?\\s*(?:类的?|领域的?|方向的?|学科的?|专业)?\\s*`
  let topic = raw
    .replace(new RegExp(`${fieldPrefix}${TOP_INTENT_PATTERN.source}\\s*(上的?|里的?|中的?)?`, 'gi'), ' ')
    .replace(/\b(nature|science|cell)\s*(期刊|杂志|正刊|子刊|系列)?\s*(上|里|中|的)?\s*(关于|有关)?/gi, ' ')
    .replace(/^(关于|有关)\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!topic) topic = raw
  return { topJournals, topic, topField }
}

/** 去掉「帮我找几篇…的文献」等请求措辞，只留检索主题，避免转写后被译成无关句子。 */
function cleanupTopic(value: string): string {
  const cleaned = (value || '')
    .replace(
      /^(请你?|麻烦你?|帮我|帮忙|给我|我想|我要|能不能|可以)?\s*(帮我)?\s*(找一下|找几篇|找|搜一下|搜搜|搜索|搜|检索一下|检索|查一下|查查|查找|查|推荐几篇|推荐|列举|列出|介绍)\s*(一下|一些|几篇|关于|有关)?\s*/i,
      ''
    )
    .replace(/^(please\s+)?(find|search(\s+for)?|recommend|look\s+for)\s+(me\s+)?/i, '')
    .replace(
      /(相关的?|有关的?|最新的?|近期的?|方面的?)?的?\s*(文献|论文|文章|papers?|literature|articles?)\s*$/i,
      ''
    )
    .replace(/^(关于|有关|related\s+to|about|on)\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned.length >= 2 ? cleaned : value
}

// ---------------------------------------------------------------- 主流程

type SourceRunner = {
  name: string
  run: (query: string, limit: number) => Promise<AiLiteratureCandidate[]>
}

const SOURCES: SourceRunner[] = [
  { name: 'OpenAlex', run: (q, n) => searchOpenAlex(q, n, false) },
  { name: 'Semantic Scholar', run: searchSemanticScholar },
  { name: 'Europe PMC', run: searchEuropePmc },
  { name: 'Crossref', run: searchCrossref },
  { name: 'DOAJ', run: searchDoaj },
  { name: 'arXiv', run: searchArxiv }
]

/** 主力数据源：它们返回结果后只再等一小会儿让其它源补充，避免被慢源拖到超时。 */
const PRIMARY_SOURCES = new Set(['OpenAlex', 'Europe PMC'])
const GRACE_AFTER_PRIMARY_MS = 1200

async function searchAllSources(
  query: string,
  limit: number,
  topJournals: boolean,
  topField: TopField | null = null
): Promise<{
  results: AiLiteratureCandidate[]
  sources: string[]
  errors: string[]
  responded: number
}> {
  const perSource = Math.min(10, topJournals ? Math.max(limit + 4, 8) : Math.max(limit, 6))
  const lists: AiLiteratureCandidate[][] = SOURCES.map(() => [])
  const errors: string[] = []
  let settledCount = 0
  let pendingPrimary = SOURCES.filter((source) => PRIMARY_SOURCES.has(source.name)).length
  let resolveDone: () => void = () => {}
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  let finished = false
  let graceTimer: NodeJS.Timeout | null = null
  const overallTimer = setTimeout(() => finish(), SEARCH_TIMEOUT_MS + 1500)
  function finish(): void {
    if (finished) return
    finished = true
    clearTimeout(overallTimer)
    if (graceTimer) clearTimeout(graceTimer)
    resolveDone()
  }
  SOURCES.forEach((source, index) => {
    const task =
      source.name === 'OpenAlex'
        ? searchOpenAlex(query, perSource, topJournals, topField)
        : source.run(query, perSource)
    void task
      .then((list) => {
        lists[index] = list
      })
      .catch((error) => {
        errors.push(`${source.name}: ${error instanceof Error ? error.message : String(error)}`)
      })
      .finally(() => {
        settledCount += 1
        if (PRIMARY_SOURCES.has(source.name)) {
          pendingPrimary -= 1
          if (pendingPrimary === 0 && !graceTimer) {
            const primaryHasResults = SOURCES.some(
              (item, itemIndex) =>
                PRIMARY_SOURCES.has(item.name) && (lists[itemIndex]?.length || 0) > 0
            )
            // 主力源有结果：稍等其它源补充即可返回；主力源无结果：等其它源跑完
            graceTimer = setTimeout(finish, primaryHasResults ? GRACE_AFTER_PRIMARY_MS : SEARCH_TIMEOUT_MS)
          }
        }
        if (settledCount === SOURCES.length) finish()
      })
  })
  await done
  const sources = SOURCES.filter((_, index) => (lists[index]?.length || 0) > 0).map(
    (source) => source.name
  )
  const responded = settledCount
  const results = mergeSourceResults(lists, { limit, topJournals, topField })
  return { results, sources, errors, responded }
}

export async function searchLiteratureOnline(
  query: string,
  limit = 6,
  options: { topJournals?: boolean; topField?: string } = {}
): Promise<AiLiteratureSearchResult> {
  const cleaned = (query || '').replace(/\s+/g, ' ').trim()
  if (!cleaned) return { ok: false, query: '', results: [], error: '检索词为空' }
  const intent = detectTopJournalsIntent(cleaned)
  const topJournals = options.topJournals === true || intent.topJournals
  const topField: TopField | null = topJournals
    ? isTopField(options.topField)
      ? options.topField
      : intent.topField
    : null
  const topic = cleanupTopic(topJournals ? intent.topic : cleaned)
  const translated = await translateToEnglish(topic)
  const searchQuery = translated && translated.toLowerCase() !== topic.toLowerCase() ? translated : topic
  const queries = searchQuery === topic ? [topic] : [searchQuery, topic]
  const targetLimit = Math.min(12, Math.max(1, Math.floor(limit) || 6))
  let lastErrors: string[] = []
  let anySourceResponded = false
  const scopeLabel = topField ? `${topFieldLabel(topField)}顶刊/顶会` : '顶刊（Nature / Science / Cell 等）'
  for (const q of queries) {
    const { results, sources, errors, responded } = await searchAllSources(
      q,
      targetLimit,
      topJournals,
      topField
    )
    lastErrors = errors
    if (responded > 0) anySourceResponded = true
    if (results.length > 0) {
      return {
        ok: true,
        query: cleaned,
        results,
        source: sources.join(' · '),
        ...(topJournals ? { topJournals: true } : {}),
        ...(searchQuery !== topic ? { translatedQuery: searchQuery } : {})
      }
    }
  }
  if (!anySourceResponded && lastErrors.length > 0) {
    return {
      ok: false,
      query: cleaned,
      results: [],
      error: `在线检索失败：${lastErrors[0]}`
    }
  }
  return {
    ok: false,
    query: cleaned,
    results: [],
    error: topJournals
      ? `${scopeLabel}范围内未检索到与「${topic}」相关的文献`
      : '未检索到相关文献'
  }
}

export function registerLiteratureSearchHandlers(): void {
  ipcMain.handle(
    'ai:search-literature',
    async (
      _event,
      payload: { query?: string; limit?: number; topJournals?: boolean; topField?: string }
    ) => {
      const query = typeof payload?.query === 'string' ? payload.query : ''
      const limit = typeof payload?.limit === 'number' ? payload.limit : 6
      const topJournals = payload?.topJournals === true
      const topField = typeof payload?.topField === 'string' ? payload.topField : undefined
      return searchLiteratureOnline(query, limit, { topJournals, topField })
    }
  )
}
