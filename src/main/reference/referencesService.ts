/**
 * 论文引用文献（参考文献列表）查询（仅主进程）。
 *
 * 多数据源合并（对齐 Zotero Refs 类插件的做法）：
 * - OpenAlex：按 DOI / 标题定位 work，再取 referenced_works；
 * - Crossref：works/{doi} 的 reference 列表（许多出版商只在此提供参考文献）；
 * - Semantic Scholar：references 接口（匿名请求可能限流，失败自动跳过并冷却）；
 * - 本地 PDF 文本层的参考文献表由渲染层解析后作为骨架合并补充（见 pdfBibliography）。
 * 只返回真实返回的字段，不伪造引用文献，不绕过任何订阅或访问限制。
 */
import { cleanText, isValidDoi, normalizeDoi } from './referenceParser'
import type {
  PaperReferenceItem,
  PaperReferencesQuery,
  PaperReferencesResult,
  PaperReferencesStatus
} from '../../shared/referencesTypes'

const OPENALEX_API = 'https://api.openalex.org'
const CROSSREF_API = 'https://api.crossref.org'
const SEMANTIC_SCHOLAR_API = 'https://api.semanticscholar.org/graph/v1'
const USER_AGENT = 'CiteWeave/1.0 (reference list lookup)'
const REQUEST_TIMEOUT_MS = 15000
const SEMANTIC_SCHOLAR_TIMEOUT_MS = 10000
const SEMANTIC_SCHOLAR_COOLDOWN_MS = 10 * 60 * 1000
const BATCH_SIZE = 50
const DEFAULT_LIMIT = 100
const MAX_LIMIT = 200
const MIN_TITLE_MATCH_SCORE = 0.72

let semanticScholarCooldownUntil = 0

type OpenAlexResponse = {
  ok: boolean
  status: number
  data?: any
  error?: string
  rateLimited?: boolean
}

function failure(status: PaperReferencesStatus, message: string): PaperReferencesResult {
  return { status, items: [], message }
}

function stripOpenAlexId(value: unknown): string {
  if (typeof value !== 'string') return ''
  const match = value.trim().match(/(?:openalex\.org\/)?([Ww]\d+)\/?$/)
  return match ? match[1].toUpperCase() : ''
}

function normalizeTitleKey(value: string): string {
  return cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, '')
}

function bigramMap(value: string): Map<string, number> {
  const map = new Map<string, number>()
  for (let i = 0; i < value.length - 1; i += 1) {
    const gram = value.slice(i, i + 2)
    map.set(gram, (map.get(gram) ?? 0) + 1)
  }
  return map
}

/** 标题相似度（0~1）：完全相同为 1，包含关系约 0.9，其余按字符二元组 Dice 系数计算。 */
function titleMatchScore(left: string, right: string): number {
  const a = normalizeTitleKey(left)
  const b = normalizeTitleKey(right)
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.length >= 12 && b.length >= 12 && (a.includes(b) || b.includes(a))) return 0.9
  if (a.length < 2 || b.length < 2) return 0
  const gramsA = bigramMap(a)
  const gramsB = bigramMap(b)
  let overlap = 0
  let totalA = 0
  let totalB = 0
  for (const count of gramsA.values()) totalA += count
  for (const count of gramsB.values()) totalB += count
  for (const [gram, countA] of gramsA.entries()) {
    overlap += Math.min(countA, gramsB.get(gram) ?? 0)
  }
  return (2 * overlap) / (totalA + totalB)
}

function isPrivateHost(host: string): boolean {
  const normalized = host.toLowerCase()
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    /^10\./.test(normalized) ||
    /^192\.168\./.test(normalized) ||
    /^169\.254\./.test(normalized) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(normalized)
  )
}

function safeHttpUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return ''
    if (isPrivateHost(url.hostname)) return ''
    return url.toString()
  } catch {
    return ''
  }
}

function safePdfUrl(value: unknown): string {
  const url = safeHttpUrl(value)
  return url.startsWith('https://') ? url : ''
}

async function fetchOpenAlexJson(url: string): Promise<OpenAlexResponse> {
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    const text = await response.text().catch(() => '')
    let data: any = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!response.ok) {
      const rateLimited =
        response.status === 429 ||
        response.status === 403 ||
        /rate limit|too many requests|daily budget/i.test(text)
      const detail = cleanText(
        typeof data?.message === 'string'
          ? data.message
          : typeof data?.error === 'string'
            ? data.error
            : text.slice(0, 200)
      )
      return {
        ok: false,
        status: response.status,
        error: detail || `HTTP ${response.status}`,
        rateLimited
      }
    }
    return { ok: true, status: response.status, data }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : '网络请求失败'
    }
  }
}

async function fetchJson(url: string, timeoutMs: number): Promise<{
  ok: boolean
  status: number
  data?: any
  error?: string
  rateLimited?: boolean
}> {
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(timeoutMs)
    })
    const text = await response.text().catch(() => '')
    let data: any = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = null
    }
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error:
          cleanText(
            typeof data?.message === 'string'
              ? data.message
              : typeof data?.error === 'string'
                ? data.error
                : text.slice(0, 200)
          ) || `HTTP ${response.status}`,
        rateLimited: response.status === 429 || response.status === 403
      }
    }
    return { ok: true, status: response.status, data }
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : '网络请求失败'
    }
  }
}

const WORK_SELECT = 'id,doi,title,publication_year,referenced_works,referenced_works_count'

type ResolveWorkOutcome = { work?: any; error?: PaperReferencesResult }

async function resolveWork(query: PaperReferencesQuery): Promise<ResolveWorkOutcome> {
  const doi = normalizeDoi(query.doi ?? '')
  const title = cleanText(query.title ?? '')

  if (isValidDoi(doi)) {
    const byDoi = await fetchOpenAlexJson(
      `${OPENALEX_API}/works/doi:${encodeURIComponent(doi)}?select=${WORK_SELECT}`
    )
    if (byDoi.ok && byDoi.data?.id) return { work: byDoi.data }
    if (byDoi.rateLimited) {
      return {
        error: failure(
          'rate-limit',
          `OpenAlex 请求受限（共享免费额度已用尽或被限流），请稍后重试。${byDoi.error ? `（${byDoi.error}）` : ''}`
        )
      }
    }
    if (byDoi.status === 0) {
      return {
        error: failure('network', `无法连接 OpenAlex：${byDoi.error || '网络请求失败'}`)
      }
    }
    if (byDoi.status !== 404) {
      return {
        error: failure('http-error', `OpenAlex 查询失败（HTTP ${byDoi.status}）。`)
      }
    }
  }

  if (!title) {
    return {
      error: failure(
        'not-found',
        isValidDoi(doi)
          ? 'OpenAlex 未收录该 DOI（中文期刊等数据可能未被收录），无法获取引用文献列表。'
          : '该条目缺少 DOI 与标题，无法查询引用文献。'
      )
    }
  }

  const byTitle = await fetchOpenAlexJson(
    `${OPENALEX_API}/works?search=${encodeURIComponent(title)}&per-page=5&select=${WORK_SELECT}`
  )
  if (!byTitle.ok) {
    if (byTitle.rateLimited) {
      return {
        error: failure('rate-limit', `OpenAlex 请求受限，请稍后重试。${byTitle.error ? `（${byTitle.error}）` : ''}`)
      }
    }
    if (byTitle.status === 0) {
      return { error: failure('network', `无法连接 OpenAlex：${byTitle.error || '网络请求失败'}`) }
    }
    return { error: failure('http-error', `OpenAlex 查询失败（HTTP ${byTitle.status}）。`) }
  }

  const results: any[] = Array.isArray(byTitle.data?.results) ? byTitle.data.results : []
  let best: any = null
  let bestScore = 0
  for (const result of results) {
    const score = titleMatchScore(title, typeof result?.title === 'string' ? result.title : '')
    if (score > bestScore) {
      bestScore = score
      best = result
    }
  }
  if (!best || bestScore < MIN_TITLE_MATCH_SCORE) {
    return {
      error: failure(
        'not-found',
        isValidDoi(doi)
          ? 'OpenAlex 未收录该 DOI，按标题也未找到匹配的文献，无法获取引用文献列表。'
          : 'OpenAlex 中未找到与该标题匹配的文献，无法获取引用文献列表。'
      )
    }
  }
  return { work: best }
}

function mapReferenceWork(work: any, fallbackId: string): PaperReferenceItem | null {
  const id = stripOpenAlexId(work?.id) || fallbackId
  const title = cleanText(typeof work?.title === 'string' ? work.title : '')
  if (!title) return null
  const authors: string[] = Array.isArray(work?.authorships)
    ? work.authorships
        .map((authorship: any) =>
          cleanText(
            typeof authorship?.author?.display_name === 'string'
              ? authorship.author.display_name
              : typeof authorship?.raw_author_name === 'string'
                ? authorship.raw_author_name
                : ''
          )
        )
        .filter((name: string) => Boolean(name))
    : []
  const rawDoi = typeof work?.doi === 'string' ? work.doi : ''
  const doi = isValidDoi(rawDoi) ? normalizeDoi(rawDoi) : ''
  const venue = cleanText(
    typeof work?.primary_location?.source?.display_name === 'string'
      ? work.primary_location.source.display_name
      : ''
  )
  const landing = safeHttpUrl(work?.primary_location?.landing_page_url)
  const openAccessPdfUrl =
    safePdfUrl(work?.best_oa_location?.pdf_url) || safePdfUrl(work?.primary_location?.pdf_url)
  const url =
    landing ||
    (doi ? `https://doi.org/${encodeURI(doi)}` : id ? `https://openalex.org/${id}` : '')
  return {
    id: id || `${doi || title}`,
    title,
    authors,
    year: work?.publication_year ? String(work.publication_year) : '',
    venue,
    doi,
    url,
    openAccessPdfUrl,
    source: 'OpenAlex',
    sources: ['OpenAlex']
  }
}

async function fetchOpenAlexReferences(
  query: PaperReferencesQuery,
  limit: number
): Promise<PaperReferencesResult> {
  const resolved = await resolveWork(query ?? {})
  if (resolved.error) return resolved.error
  const work = resolved.work
  if (!work) return failure('not-found', '未找到该文献，无法获取引用文献列表。')

  const rawIds: unknown[] = Array.isArray(work.referenced_works) ? work.referenced_works : []
  const referencedIds = rawIds.map(stripOpenAlexId).filter((id) => Boolean(id))
  const total =
    typeof work.referenced_works_count === 'number' && Number.isFinite(work.referenced_works_count)
      ? Math.max(work.referenced_works_count, referencedIds.length)
      : referencedIds.length

  if (referencedIds.length === 0) {
    return {
      status: 'empty',
      source: 'OpenAlex',
      items: [],
      total: 0,
      message: 'OpenAlex 未返回该文献的参考文献列表（可能未被数据库收录参考文献条目）。'
    }
  }

  const selectedIds = referencedIds.slice(0, limit)
  const workById = new Map<string, any>()
  let failedBatches = 0
  let rateLimited = false
  let lastError = ''

  for (let index = 0; index < selectedIds.length; index += BATCH_SIZE) {
    const chunk = selectedIds.slice(index, index + BATCH_SIZE)
    const filter = `openalex_id:${chunk.join('|')}`
    const url =
      `${OPENALEX_API}/works?filter=${filter}&per-page=${chunk.length}` +
      '&select=id,doi,title,publication_year,authorships,primary_location,best_oa_location'
    const response = await fetchOpenAlexJson(url)
    if (!response.ok) {
      failedBatches += 1
      lastError = response.error || lastError
      if (response.rateLimited) rateLimited = true
      continue
    }
    const results: any[] = Array.isArray(response.data?.results) ? response.data.results : []
    for (const result of results) {
      const id = stripOpenAlexId(result?.id)
      if (id) workById.set(id, result)
    }
  }

  if (workById.size === 0 && failedBatches > 0) {
    const status: PaperReferencesStatus = rateLimited
      ? 'rate-limit'
      : /abort|timeout|fetch failed|network/i.test(lastError)
        ? 'network'
        : 'http-error'
    const message =
      status === 'rate-limit'
        ? `OpenAlex 请求受限，无法获取引用文献详情，请稍后重试。${lastError ? `（${lastError}）` : ''}`
        : status === 'network'
          ? `获取引用文献详情时网络请求失败：${lastError || '网络异常'}`
          : `获取引用文献详情失败：${lastError || '数据源返回异常'}`
    return failure(status, message)
  }

  const items: PaperReferenceItem[] = []
  for (const id of selectedIds) {
    const workItem = workById.get(id)
    if (!workItem) continue
    const mapped = mapReferenceWork(workItem, id)
    if (mapped) items.push(mapped)
  }

  if (items.length === 0) {
    return failure('empty', 'OpenAlex 返回了参考文献标识，但未获取到可展示的文献详情。')
  }

  const notes: string[] = []
  if (failedBatches > 0) notes.push(`有 ${failedBatches} 批请求失败，结果可能不完整。`)
  if (total > items.length) notes.push(`共 ${total} 条，当前显示前 ${items.length} 条。`)
  return {
    status: 'success',
    source: 'OpenAlex',
    items,
    total,
    message: `已从 OpenAlex 获取 ${items.length} 条引用文献。${notes.length ? ` ${notes.join(' ')}` : ''}`
  }
}

/** Crossref reference 字段：出版商提交的参考文献列表，常含 DOI 与结构化字段。 */
async function fetchCrossrefReferences(
  query: PaperReferencesQuery,
  limit: number
): Promise<{ items: PaperReferenceItem[]; total?: number; error?: string }> {
  const doi = normalizeDoi(query.doi ?? '')
  if (!isValidDoi(doi)) return { items: [] }
  const response = await fetchJson(
    `${CROSSREF_API}/works/${encodeURIComponent(doi)}`,
    REQUEST_TIMEOUT_MS
  )
  if (!response.ok) return { items: [], error: response.error }
  const message = response.data?.message
  const references: any[] = Array.isArray(message?.reference) ? message.reference : []
  if (references.length === 0) return { items: [] }
  const items: PaperReferenceItem[] = []
  for (const ref of references) {
    if (items.length >= limit) break
    if (!ref || typeof ref !== 'object') continue
    const raw = cleanText(
      typeof ref.unstructured === 'string'
        ? ref.unstructured
        : typeof ref['article-title'] === 'string'
          ? ref['article-title']
          : ''
    )
    const unstructured = typeof ref.unstructured === 'string' ? cleanText(ref.unstructured) : ''
    const rawDoi = typeof ref.DOI === 'string' ? ref.DOI : ''
    const doiFromText = unstructured.match(/10\.\d{4,9}\/[^\s,;]+/i)?.[0] ?? ''
    const doiValue = normalizeDoi(rawDoi || doiFromText)
    const doiValid = isValidDoi(doiValue) ? doiValue : ''
    const title =
      cleanText(
        typeof ref['article-title'] === 'string'
          ? ref['article-title']
          : typeof ref['volume-title'] === 'string'
            ? ref['volume-title']
            : ''
      ) ||
      unstructured.replace(/^.*?\(\d{4}[a-z]?\)\.?\s*/i, '').trim() ||
      raw
    if (!title) continue
    const authorRaw =
      typeof ref.author === 'string'
        ? ref.author
        : Array.isArray(ref.author)
          ? ref.author.join('; ')
          : ''
    const authors = cleanText(authorRaw)
      .split(/\s*;\s*|\s+and\s+/i)
      .map((name) => name.trim())
      .filter(Boolean)
    const yearMatch = unstructured.match(/\b(?:19|20)\d{2}\b/)
    const year = ref.year ? String(ref.year) : yearMatch?.[0] ?? ''
    const venue = cleanText(
      typeof ref['journal-title'] === 'string' ? ref['journal-title'] : ''
    )
    const url = doiValid ? `https://doi.org/${encodeURI(doiValid)}` : ''
    items.push({
      id: doiValid || `crossref-${items.length}-${normalizeTitleKey(title).slice(0, 40)}`,
      title,
      authors,
      year,
      venue,
      doi: doiValid,
      url,
      openAccessPdfUrl: '',
      source: 'Crossref',
      sources: ['Crossref'],
      raw: unstructured || undefined
    })
  }
  return { items, total: references.length }
}

/** Semantic Scholar references：匿名 API 容易 429，失败后冷却 10 分钟避免持续打扰。 */
async function fetchSemanticScholarReferences(
  query: PaperReferencesQuery,
  limit: number
): Promise<{ items: PaperReferenceItem[]; error?: string }> {
  const doi = normalizeDoi(query.doi ?? '')
  if (!isValidDoi(doi)) return { items: [] }
  if (Date.now() < semanticScholarCooldownUntil) return { items: [] }
  const fields = 'title,authors,year,venue,externalIds,openAccessPdf,url'
  const response = await fetchJson(
    `${SEMANTIC_SCHOLAR_API}/paper/DOI:${encodeURIComponent(doi)}/references?fields=${fields}&limit=${limit}`,
    SEMANTIC_SCHOLAR_TIMEOUT_MS
  )
  if (!response.ok) {
    if (response.rateLimited || response.status === 429) {
      semanticScholarCooldownUntil = Date.now() + SEMANTIC_SCHOLAR_COOLDOWN_MS
    }
    return { items: [], error: response.error }
  }
  const list: any[] = Array.isArray(response.data?.data) ? response.data.data : []
  const items: PaperReferenceItem[] = []
  for (const entry of list) {
    if (items.length >= limit) break
    const paper = entry?.citedPaper ?? entry
    const title = cleanText(typeof paper?.title === 'string' ? paper.title : '')
    if (!title) continue
    const authors: string[] = Array.isArray(paper?.authors)
      ? paper.authors.map((a: any) => cleanText(typeof a?.name === 'string' ? a.name : '')).filter(Boolean)
      : []
    const rawDoi = paper?.externalIds?.DOI
    const doiValue = typeof rawDoi === 'string' && isValidDoi(rawDoi) ? normalizeDoi(rawDoi) : ''
    const pdfUrl = safePdfUrl(paper?.openAccessPdf?.url)
    const url = safeHttpUrl(paper?.url) || (doiValue ? `https://doi.org/${encodeURI(doiValue)}` : '')
    items.push({
      id: doiValue || `s2-${items.length}-${normalizeTitleKey(title).slice(0, 40)}`,
      title,
      authors,
      year: paper?.year ? String(paper.year) : '',
      venue: cleanText(typeof paper?.venue === 'string' ? paper.venue : ''),
      doi: doiValue,
      url,
      openAccessPdfUrl: pdfUrl,
      source: 'Semantic Scholar',
      sources: ['Semantic Scholar']
    })
  }
  return { items }
}

function mergeReferenceItems(
  groups: Array<{ source: string; items: PaperReferenceItem[] }>
): PaperReferenceItem[] {
  const merged: PaperReferenceItem[] = []
  const byDoi = new Map<string, PaperReferenceItem>()
  const byTitle = new Map<string, PaperReferenceItem>()
  for (const group of groups) {
    for (const item of group.items) {
      const titleKey = normalizeTitleKey(item.title)
      const doiKey = item.doi ? item.doi.toLowerCase() : ''
      if (titleKey.length < 4 && !doiKey) continue
      const existing = doiKey ? byDoi.get(doiKey) : titleKey ? byTitle.get(titleKey) : undefined
      // 近似标题去重：不同数据源对同一篇文献的标题可能差一个前缀/副标题（如 Crossref 的 unstructured 残缺标题）
      const fuzzyExisting =
        existing ??
        (titleKey.length >= 8
          ? merged.find((candidate) => titleMatchScore(candidate.title, item.title) >= 0.85)
          : undefined)
      const crossExisting = fuzzyExisting
      if (crossExisting) {
        const sources = new Set([...(crossExisting.sources ?? []), group.source])
        crossExisting.sources = Array.from(sources)
        if (!crossExisting.doi && item.doi) crossExisting.doi = item.doi
        if (!crossExisting.url && item.url) crossExisting.url = item.url
        if (!crossExisting.venue && item.venue) crossExisting.venue = item.venue
        if (!crossExisting.year && item.year) crossExisting.year = item.year
        if (crossExisting.authors.length === 0 && item.authors.length) crossExisting.authors = item.authors
        if (!crossExisting.openAccessPdfUrl && item.openAccessPdfUrl) {
          crossExisting.openAccessPdfUrl = item.openAccessPdfUrl
        }
        if (!crossExisting.raw && item.raw) crossExisting.raw = item.raw
        if (crossExisting.doi) byDoi.set(crossExisting.doi.toLowerCase(), crossExisting)
        if (titleKey) byTitle.set(normalizeTitleKey(crossExisting.title), crossExisting)
        continue
      }
      merged.push(item)
      if (doiKey) byDoi.set(doiKey, item)
      if (titleKey) byTitle.set(titleKey, item)
    }
  }
  return merged
}

/** 查询一篇论文的参考文献列表（OpenAlex + Crossref + Semantic Scholar 合并）。 */
export async function fetchPaperReferences(
  query: PaperReferencesQuery
): Promise<PaperReferencesResult> {
  const rawLimit = Number(query?.limit)
  const limit = Number.isFinite(rawLimit)
    ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(rawLimit)))
    : DEFAULT_LIMIT
  const safeQuery: PaperReferencesQuery = query ?? {}

  const [openAlex, crossref, semanticScholar] = await Promise.all([
    fetchOpenAlexReferences(safeQuery, limit).catch((error) =>
      failure('network', error instanceof Error ? error.message : 'OpenAlex 查询失败')
    ),
    fetchCrossrefReferences(safeQuery, limit).catch(
      (): { items: PaperReferenceItem[]; total?: number } => ({ items: [] })
    ),
    fetchSemanticScholarReferences(safeQuery, limit).catch(() => ({
      items: [] as PaperReferenceItem[]
    }))
  ])

  const groups: Array<{ source: string; items: PaperReferenceItem[] }> = []
  if (openAlex.status === 'success' && openAlex.items.length > 0) {
    groups.push({ source: 'OpenAlex', items: openAlex.items })
  }
  if (crossref.items.length > 0) groups.push({ source: 'Crossref', items: crossref.items })
  if (semanticScholar.items.length > 0) {
    groups.push({ source: 'Semantic Scholar', items: semanticScholar.items })
  }
  const items = mergeReferenceItems(groups)

  if (items.length > 0) {
    const usedSources = Array.from(
      new Set(items.flatMap((item) => item.sources ?? (item.source ? [item.source] : [])))
    )
    const total = Math.max(openAlex.total ?? 0, crossref.total ?? 0, items.length)
    const notes: string[] = []
    if (total > items.length) notes.push(`共 ${total} 条，当前显示 ${items.length} 条。`)
    if (openAlex.status !== 'success' && openAlex.message) {
      notes.push(`OpenAlex 未返回完整列表：${openAlex.message}`)
    }
    return {
      status: 'success',
      source: usedSources.join(' + '),
      items,
      total,
      message: `已合并 ${usedSources.join('、')} 的 ${items.length} 条引用文献。${notes.length ? ` ${notes.join(' ')}` : ''}`
    }
  }

  if (openAlex.status === 'empty' || openAlex.status === 'not-found') {
    return { ...openAlex, items: [] }
  }
  if (openAlex.status === 'success' && openAlex.items.length === 0) {
    return { ...openAlex, status: 'empty', items: [] }
  }
  return {
    ...openAlex,
    items: [],
    source: 'OpenAlex / Crossref / Semantic Scholar',
    message: openAlex.message || '未能从 OpenAlex、Crossref、Semantic Scholar 获取引用文献列表。'
  }
}

export { normalizeTitleKey, titleMatchScore }
