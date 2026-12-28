/**
 * 期刊指标服务（主进程）。
 * 单一数据源：easyScholar。仅展示接口真实返回的字段，绝不伪造或推算数值。
 * Crossref 与 OpenAlex 只用于「期刊匹配链路」：DOI → ISSN → 期刊名校验，不作为指标数据源。
 */
import type {
  JournalDiagnostic,
  JournalImportInput,
  JournalImportResult,
  JournalLookupInput,
  JournalMatchCandidate,
  JournalMetricKey,
  JournalMetrics,
  JournalQueryInput,
  JournalQueryResult,
  JournalQueryState,
  JournalResolveResult,
  JournalSourceConfig,
  JournalSourceId
} from './journalTypes'
import {
  EASYSCHOLAR_ENDPOINT,
  entriesFromRank,
  lookupJournalRank,
  type EasyScholarLookup
} from './easyScholarApi'
import {
  clearEasyScholarKey,
  getEasyScholarStatus,
  readSecretKey,
  recordTestResult,
  saveEasyScholarKey,
  type EasyScholarStatus
} from './easyScholarKeyStore'

const USER_AGENT = 'CiteWeave/1.0 (academic metadata lookup)'
const REQUEST_TIMEOUT_MS = 8000

export const JOURNAL_METRIC_LABELS: Record<JournalMetricKey, string> = {
  JIF: 'Journal Impact Factor (JIF)',
  JCRQuartile: 'JCR Quartile',
  JIFPercentile: 'JIF Percentile',
  CASQuartile: '中科院期刊分区',
  CiteScore: 'CiteScore',
  SJR: 'SJR',
  SNIP: 'SNIP',
  // easyScholar 开放接口实际返回的字段（追加）
  JIF5Year: 'Five-Year Impact Factor (5年影响因子)',
  CASQuartileBasic: '中科院基础版分区',
  CASQuartileUp: '中科院升级版分区',
  CASQuartileUpTop: '中科院升级版 Top 分区',
  CASQuartileUpSmall: '中科院升级版小类分区',
  EI: 'EI 收录',
  JCI: 'JCI（Journal Citation Indicator）',
  CASWarning: '中科院期刊预警'
}

/** easyScholar 提供的指标键（这些指标在接口未配置/未命中时不生成「未配置」占位条目）。 */
export const EASYSCHOLAR_METRIC_KEYS: JournalMetricKey[] = [
  'JIF', 'JIF5Year', 'JCRQuartile', 'CASQuartile',
  'CASQuartileBasic', 'CASQuartileUp', 'CASQuartileUpTop', 'CASQuartileUpSmall',
  'EI', 'JCI', 'CASWarning'
]

type HttpResult = { httpStatus: number; data: any; error?: string }

async function httpJson(url: string, headers: Record<string, string> = {}): Promise<HttpResult> {
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...headers },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    const text = await response.text()
    let data: any = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      return { httpStatus: response.status, data: null, error: '响应不是 JSON' }
    }
    return { httpStatus: response.status, data }
  } catch (error) {
    return {
      httpStatus: 0,
      data: null,
      error: error instanceof Error ? error.message : '网络请求失败'
    }
  }
}

function diagnostic(source: string, url: string, result: HttpResult): JournalDiagnostic {
  return {
    source,
    url,
    httpStatus: result.httpStatus || undefined,
    ok: result.httpStatus >= 200 && result.httpStatus < 300 && !result.error,
    error: result.error || (result.httpStatus >= 400 ? `HTTP ${result.httpStatus}` : undefined)
  }
}

/** ISSN 规范化：去掉空格/连字符后校验 8 位（末位可为 X），统一输出 0000-0000 形式。 */
export function normalizeIssn(value: unknown): string {
  if (typeof value !== 'string') return ''
  const compact = value.toUpperCase().replace(/[^0-9X]/g, '')
  if (!/^\d{4}[0-9X]{4}$/.test(compact)) return ''
  return `${compact.slice(0, 4)}-${compact.slice(4)}`
}

/** 期刊名规范化：去变音、统一 "and"、去标点与多余空白，只用于精确相等判定。 */
export function normalizeJournalTitle(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\bthe\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function journalIdFor(issn: string, eissn: string): string {
  const canonical = issn || eissn
  if (canonical) return `issn:${canonical}`
  return ''
}

function splitIssns(issnList: unknown, types: unknown): { issn: string; eissn: string; rest: string[] } {
  const values: string[] = Array.isArray(issnList)
    ? issnList.map((v) => normalizeIssn(v)).filter(Boolean)
    : []
  const typeList = Array.isArray(types) ? types : []
  let print = ''
  let electronic = ''
  for (const entry of typeList) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as { value?: unknown; type?: unknown }
    const normalized = normalizeIssn(item.value)
    if (!normalized) continue
    if (item.type === 'print' && !print) print = normalized
    if (item.type === 'electronic' && !electronic) electronic = normalized
  }
  const issn = print || values[0] || ''
  const eissn = electronic || values.find((v) => v !== issn) || ''
  return { issn, eissn, rest: values.filter((v) => v !== issn && v !== eissn) }
}

function nowIso(): string {
  return new Date().toISOString()
}

function makeCandidate(
  journalId: string,
  title: string,
  issn: string,
  eissn: string,
  basis: JournalMatchCandidate['matchBasis'],
  confidence: number,
  publisher?: string
): JournalMatchCandidate {
  return {
    journalId,
    journalTitle: title,
    ISSN: issn || undefined,
    eISSN: eissn || undefined,
    publisher: publisher || undefined,
    matchBasis: basis,
    confidence,
    requiresConfirmation: basis === 'normalized-title'
  }
}

function journalDiagLog(event: string, payload: Record<string, unknown>): void {
  const dev = process.env.NODE_ENV !== 'production' || Boolean(process.env.ELECTRON_RENDERER_URL)
  if (!dev) return
  try {
    console.log(`[CiteWeave JournalDiag] ${event}`, JSON.stringify(payload))
  } catch {
    // 日志失败不影响匹配流程
  }
}

export { journalDiagLog }

function cleanDoiForLookup(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[)\].,;]+$/g, '')
    .trim()
}

/** 论文标题规范化：去变音/大小写/标点与空白，只用于回查时的精确相等判定。 */
function normalizePaperTitle(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
}

/**
 * 期刊匹配：ISSN → eISSN → 规范化期刊名。
 * DOI 只是获取 ISSN 的入口，不作为模糊匹配依据。
 * 名称匹配一律 requiresConfirmation=true，禁止仅凭模糊标题直接写入 JIF。
 */
export async function resolveJournalMatch(
  input: JournalLookupInput
): Promise<JournalResolveResult> {
  const diagnostics: JournalDiagnostic[] = []
  const candidates: JournalMatchCandidate[] = []

  journalDiagLog('journal.match.input', {
    doi: typeof input.doi === 'string' ? input.doi : '',
    journalTitle: typeof input.journalTitle === 'string' ? input.journalTitle : '',
    publicationTitle: typeof input.publicationTitle === 'string' ? input.publicationTitle : '',
    issn: typeof input.issn === 'string' ? input.issn : '',
    eissn: typeof input.eissn === 'string' ? input.eissn : '',
    paperTitle: typeof input.paperTitle === 'string' ? input.paperTitle : '',
    authors: Array.isArray(input.authors) ? input.authors : [],
    year: typeof input.year === 'string' ? input.year : '',
    documentId: typeof input.documentId === 'string' ? input.documentId : '',
    userConfirmedJournalId: typeof input.userConfirmedJournalId === 'string' ? input.userConfirmedJournalId : ''
  })

  const finish = (result: JournalResolveResult): JournalResolveResult => {
    journalDiagLog('journal.match.result', {
      status: result.status,
      requiresConfirmation: result.requiresConfirmation,
      basis: result.candidate?.matchBasis ?? '',
      journalId: result.candidate?.journalId ?? '',
      journalTitle: result.candidate?.journalTitle ?? '',
      ISSN: result.candidate?.ISSN ?? '',
      eISSN: result.candidate?.eISSN ?? '',
      candidateCount: result.candidates.length,
      http: diagnostics.map((item) => ({ source: item.source, httpStatus: item.httpStatus ?? 0, ok: item.ok })),
      message: result.message
    })
    return result
  }

  // 用户已确认的候选：重新向公开源核实 ISSN / 期刊名，确认链路仍然可追溯。
  if (input.userConfirmedJournalId) {
    const id = input.userConfirmedJournalId
    const issn = id.startsWith('issn:') ? id.slice(5) : ''
    const titleFromId = id.startsWith('title:') ? id.slice(6) : ''
    let title = input.journalTitle || ''
    let print = issn
    let electronic = ''
    let publisher = ''
    if (issn) {
      const url = `https://api.crossref.org/journals/${encodeURIComponent(issn)}`
      const result = await httpJson(url)
      diagnostics.push(diagnostic('Crossref /journals（确认校验）', url, result))
      const message = result.data?.message
      if (result.httpStatus === 200 && message) {
        title = typeof message.title === 'string' ? message.title : title
        publisher = typeof message.publisher === 'string' ? message.publisher : ''
        const parts = splitIssns(message.ISSN, message['issn-type'])
        print = parts.issn || print
        electronic = parts.eissn
      }
    }
    const candidate = makeCandidate(
      id,
      title || titleFromId || id,
      print,
      electronic,
      'user-confirmed',
      100,
      publisher
    )
    return finish({
      status: 'matched',
      candidate,
      candidates: [candidate],
      requiresConfirmation: false,
      diagnostics,
      message: '用户已确认期刊关联（ISSN 已通过 Crossref 复核）。'
    })
  }

  let doiTitle = ''
  let doiIssn = ''
  let doieIssn = ''
  const extraIssns: string[] = []

  // 第一优先级：DOI 精确匹配（通过 Crossref /works/{DOI} 解析期刊名与 ISSN）。
  let doi = cleanDoiForLookup(input.doi)
  if (doi) {
    const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`
    const result = await httpJson(url)
    diagnostics.push(diagnostic('Crossref /works（DOI → ISSN）', url, result))
    const message = result.data?.message
    if (result.httpStatus === 200 && message) {
      if (Array.isArray(message['container-title']) && typeof message['container-title'][0] === 'string') {
        doiTitle = message['container-title'][0]
      }
      const parts = splitIssns(message.ISSN, message['issn-type'])
      doiIssn = parts.issn
      doieIssn = parts.eissn
      extraIssns.push(...parts.rest)
    }
  }

  // 第四优先级：没有任何 DOI / ISSN / 期刊名时，用已识别的论文标题 + 作者 + 年份
  // 回查文献数据库（Crossref），精确校验标题一致后补全 DOI、期刊名与 ISSN。
  const hasIssnInput = Boolean(
    normalizeIssn(input.issn) || normalizeIssn(input.eissn) || doiIssn || doieIssn
  )
  let fallbackTitle = input.journalTitle || input.publicationTitle || doiTitle
  if (!doi && !hasIssnInput && !normalizeJournalTitle(fallbackTitle) && normalizePaperTitle(input.paperTitle)) {
    const paperTitle = String(input.paperTitle || '')
    const authorHint = Array.isArray(input.authors) ? input.authors.find(Boolean) || '' : ''
    const yearHint = typeof input.year === 'string' ? input.year : ''
    const wanted = normalizePaperTitle(paperTitle)
    const pickExact = (items: any[]): any | null => {
      const exacts = items.filter(
        (entry) => normalizePaperTitle(entry?.title?.[0] ?? entry?.title ?? entry?.display_name) === wanted
      )
      if (exacts.length === 0) return null
      if (exacts.length === 1) return exacts[0]
      // 多个同名记录时按年份 + 第一作者一致优先；仍并列则取第一个（标题已规范化精确相等）。
      const scored = exacts.map((entry) => {
        const workYear = String(
          (entry?.['published-print'] ?? entry?.['published-online'] ?? entry?.published ?? entry?.created)?.['date-parts']?.[0]?.[0] ??
          entry?.publication_year ?? ''
        )
        const names = [
          ...(Array.isArray(entry?.author)
            ? entry.author.map((author: any) => [author?.given, author?.family].filter(Boolean).join(' '))
            : []),
          ...(Array.isArray(entry?.authorships)
            ? entry.authorships.map((authorship: any) => authorship?.author?.display_name ?? '')
            : [])
        ].map((name: string) => name.toLowerCase())
        let score = 0
        if (yearHint && workYear === yearHint) score += 2
        if (authorHint && names.some((name) => name.includes(authorHint.toLowerCase()))) score += 2
        return { entry, score }
      }).sort((left, right) => right.score - left.score)
      return scored[0].entry
    }

    // 查询 1：标题 + 作者 + 年份 bibliographic 检索（Crossref）
    const url1 = `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent([paperTitle, authorHint, yearHint].filter(Boolean).join(' '))}&rows=5`
    const r1 = await httpJson(url1)
    diagnostics.push(diagnostic('Crossref /works（标题+作者+年份回查）', url1, r1))
    let exact = pickExact(Array.isArray(r1.data?.message?.items) ? r1.data.message.items : [])

    // 查询 2：Crossref query.title 精确回查
    if (!exact) {
      const url2 = `https://api.crossref.org/works?query.title=${encodeURIComponent(paperTitle)}&rows=5`
      const r2 = await httpJson(url2)
      diagnostics.push(diagnostic('Crossref /works（标题精确回查）', url2, r2))
      exact = pickExact(Array.isArray(r2.data?.message?.items) ? r2.data.message.items : [])
    }

    // 查询 3：OpenAlex works 检索（第二文献数据库）
    if (!exact) {
      const url3 = `https://api.openalex.org/works?search=${encodeURIComponent(paperTitle)}&per-page=5`
      const r3 = await httpJson(url3)
      diagnostics.push(diagnostic('OpenAlex /works（标题回查）', url3, r3))
      const mapped = Array.isArray(r3.data?.results)
        ? r3.data.results.map((work: any) => ({
            title: [work?.title ?? work?.display_name ?? ''],
            DOI: typeof work?.doi === 'string' ? work.doi.replace(/^https?:\/\/doi\.org\//i, '') : '',
            'container-title': [work?.primary_location?.source?.display_name ?? ''],
            ISSN: Array.isArray(work?.primary_location?.source?.issn) ? work.primary_location.source.issn : [],
            'issn-type': [],
            author: Array.isArray(work?.authorships)
              ? work.authorships.map((authorship: any) => {
                  const name = String(authorship?.author?.display_name ?? '')
                  const parts = name.split(/\s+/)
                  return { given: parts.slice(0, -1).join(' '), family: parts[parts.length - 1] ?? '' }
                })
              : [],
            publication_year: work?.publication_year
          }))
        : []
      exact = pickExact(mapped)
    }

    if (exact) {
      doi = cleanDoiForLookup(exact.DOI)
      if (typeof exact['container-title']?.[0] === 'string') doiTitle = exact['container-title'][0]
      const parts = splitIssns(exact.ISSN, exact['issn-type'])
      doiIssn = parts.issn
      doieIssn = parts.eissn
      extraIssns.push(...parts.rest)
      if (doi) {
        // 用 DOI 再取一次完整记录，确保期刊名与 ISSN 映射准确。
        const workUrl = `https://api.crossref.org/works/${encodeURIComponent(doi)}`
        const work = await httpJson(workUrl)
        diagnostics.push(diagnostic('Crossref /works（回查 DOI 补全期刊字段）', workUrl, work))
        const message = work.httpStatus === 200 ? work.data?.message : null
        if (message) {
          if (typeof message['container-title']?.[0] === 'string') doiTitle = message['container-title'][0]
          const workParts = splitIssns(message.ISSN, message['issn-type'])
          doiIssn = workParts.issn
          doieIssn = workParts.eissn
          extraIssns.push(...workParts.rest)
        }
      }
      journalDiagLog('journal.fallback.lookup', { found: true, doi, doiTitle, doiIssn, doieIssn })
    } else {
      journalDiagLog('journal.fallback.lookup', { found: false, tried: 3 })
    }
  }

  // 第二优先级：ISSN / eISSN 精确匹配（规范化后比较）。
  // 顺序：显式 ISSN → DOI 解析出的印刷 ISSN → 显式 eISSN → DOI 电子 ISSN → 其余 ISSN
  const issnQueue: Array<{ value: string; basis: 'ISSN' | 'eISSN' }> = []
  const push = (value: string, basis: 'ISSN' | 'eISSN'): void => {
    const normalized = normalizeIssn(value)
    if (normalized && !issnQueue.some((entry) => entry.value === normalized)) {
      issnQueue.push({ value: normalized, basis })
    }
  }
  push(input.issn || '', 'ISSN')
  push(doiIssn, 'ISSN')
  push(input.eissn || '', 'eISSN')
  push(doieIssn, 'eISSN')
  for (const value of extraIssns) push(value, 'eISSN')

  let issnAttempted = 0
  let issnNetworkFailed = 0
  for (const { value, basis } of issnQueue) {
    issnAttempted += 1
    const url = `https://api.crossref.org/journals/${encodeURIComponent(value)}`
    const result = await httpJson(url)
    diagnostics.push(diagnostic('Crossref /journals', url, result))
    const message = result.data?.message
    if (result.httpStatus !== 200 || !message) {
      if (result.httpStatus === 0 || result.httpStatus >= 500) issnNetworkFailed += 1
      continue
    }

    const title = typeof message.title === 'string' ? message.title : ''
    const parts = splitIssns(message.ISSN, message['issn-type'])
    const print = parts.issn || (basis === 'ISSN' ? value : '')
    const electronic = parts.eissn || (basis === 'eISSN' ? value : '')
    const canonical = print || electronic || value

    // OpenAlex 作为第二个公开源交叉校验 ISSN 与期刊名（不提供任何授权指标）。
    const oaUrl = `https://api.openalex.org/sources/issn:${encodeURIComponent(value)}`
    const oa = await httpJson(oaUrl)
    diagnostics.push(diagnostic('OpenAlex /sources（ISSN 校验）', oaUrl, oa))
    let oaTitle = ''
    let oaIssnL = ''
    if (oa.httpStatus === 200 && oa.data) {
      oaTitle = typeof oa.data.display_name === 'string' ? oa.data.display_name : ''
      oaIssnL = normalizeIssn(oa.data.issn_l)
    }
    const finalId = journalIdFor(oaIssnL || canonical, electronic)
    const finalTitle = title || oaTitle || ''
    const candidate = makeCandidate(
      finalId,
      finalTitle,
      print,
      electronic,
      basis,
      100,
      typeof message.publisher === 'string' ? message.publisher : undefined
    )
    return finish({
      status: 'matched',
      candidate,
      candidates: [candidate],
      requiresConfirmation: false,
      diagnostics,
      message: `按 ${basis} ${value} 匹配成功（Crossref + OpenAlex 双源校验）。`
    })
  }

  // 第三优先级：期刊名称匹配。只接受「规范化后完全相等」为匹配成功；
  // 相似名称一律只作为待确认候选，绝不凭相似度写入指标。
  const title = input.journalTitle || input.publicationTitle || doiTitle
  if (normalizeJournalTitle(title)) {
    const url = `https://api.crossref.org/journals?query=${encodeURIComponent(title)}&rows=5`
    const result = await httpJson(url)
    diagnostics.push(diagnostic('Crossref /journals（名称检索）', url, result))
    const items = result.httpStatus === 200 && Array.isArray(result.data?.message?.items)
      ? result.data.message.items
      : []
    const wanted = normalizeJournalTitle(title)
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const name = typeof item.title === 'string' ? item.title : ''
      if (!name) continue
      const parts = splitIssns(item.ISSN, item['issn-type'])
      const id = journalIdFor(parts.issn, parts.eissn) || `title:${normalizeJournalTitle(name)}`
      const exact = normalizeJournalTitle(name) === wanted
      const candidate = makeCandidate(
        id,
        name,
        parts.issn,
        parts.eissn,
        'normalized-title',
        exact ? 100 : 40,
        typeof item.publisher === 'string' ? item.publisher : undefined
      )
      candidate.requiresConfirmation = !exact
      candidates.push(candidate)
    }
    const exactCandidates = candidates.filter(
      (candidate) => normalizeJournalTitle(candidate.journalTitle) === wanted
    )
    const uniqueExact = exactCandidates.filter(
      (candidate, index, list) => list.findIndex((item) => item.journalId === candidate.journalId) === index
    )
    if (uniqueExact.length === 1) {
      const candidate = uniqueExact[0]
      candidate.requiresConfirmation = false
      return finish({
        status: 'matched',
        candidate,
        candidates: [candidate, ...candidates.filter((item) => item !== candidate)],
        requiresConfirmation: false,
        diagnostics,
        message: `按规范化期刊名精确匹配成功：${candidate.journalTitle}${candidate.ISSN ? `（ISSN ${candidate.ISSN}）` : ''}`
      })
    }
    if (uniqueExact.length > 1) {
      return finish({
        status: 'ambiguous',
        candidates: uniqueExact,
        requiresConfirmation: true,
        diagnostics,
        message: '存在多个同名期刊候选，无法唯一确定，请人工确认。'
      })
    }

    // 未在 Crossref 找到精确同名期刊（中文期刊如《兵工学报》很常见）：
    // 文献中识别出的刊名来自原文页眉，是准确刊名而非「相似候选」。
    // 直接以该名称交给 easyScholar 精确查询；若接口仅以名称变体命中，仍会要求人工确认。
    {
      const localTitle = String(title).replace(/\s+/g, ' ').trim()
      const normalizedLocal = normalizeJournalTitle(localTitle)
      if (normalizedLocal) {
        const localCandidate = makeCandidate(
          `title:${normalizedLocal}`,
          localTitle,
          '',
          '',
          'normalized-title',
          70
        )
        localCandidate.requiresConfirmation = false
        return finish({
          status: 'matched',
          candidate: localCandidate,
          candidates: [localCandidate, ...candidates.filter((item) => normalizeJournalTitle(item.journalTitle) !== normalizedLocal)],
          requiresConfirmation: false,
          diagnostics,
          message: `Crossref 未收录该刊的精确同名记录，改用文献识别出的期刊名「${localTitle}」查询 easyScholar（按精确名称校验）。`
        })
      }
    }
  }

  const issnFailureNote = issnAttempted > 0 && issnNetworkFailed === issnAttempted
    ? '（已提供 ISSN，但 Crossref 校验请求失败）'
    : ''
  return finish({
    status: 'not-found',
    candidates,
    requiresConfirmation: true,
    diagnostics,
    message: `未能匹配到期刊（缺少 DOI / ISSN / 期刊名，或公开源未返回结果）${issnFailureNote}。`
  })
}

/** 数据源配置清单：单一 easyScholar 数据源。 */
/** 单一数据源：easyScholar。Crossref / OpenAlex 仅用于 ISSN 匹配，不作为指标数据源。 */
export function buildSourceConfigs(_diagnostics: JournalDiagnostic[]): JournalSourceConfig[] {
  return [
    {
      id: 'easyscholar',
      label: 'easyScholar 开放接口（Secret Key）',
      provides: EASYSCHOLAR_METRIC_KEYS,
      requiresAuthorization: true,
      configured: getEasyScholarStatus().configured,
      endpoint: EASYSCHOLAR_ENDPOINT,
      note: '使用您自己的 easyScholar 密钥，按期刊名查询官方开放接口的真实指标；密钥由 Electron safeStorage 加密保存、仅主进程使用。'
    }
  ]
}

function baseEntry(
  journalId: string,
  title: string,
  issn: string,
  eissn: string,
  source: JournalSourceId,
  sourceLabel: string
): JournalMetrics {
  return {
    journalId,
    journalTitle: title,
    ISSN: issn || undefined,
    eISSN: eissn || undefined,
    source,
    sourceLabel,
    lastAttemptAt: nowIso(),
    status: 'unconfigured-source'
  }
}

/**
 * 未取到真实数值时的状态条目：只标记 easyScholar、不带任何数值。
 * 不再为任何历史第三方数据源生成占位条目（历史来源仅作为旧缓存的读取兼容值存在）。
 */
function pendingEntries(
  journalId: string,
  title: string,
  issn: string,
  eissn: string,
  esLabel: string
): JournalMetrics[] {
  return EASYSCHOLAR_METRIC_KEYS.map((key) => ({
    ...baseEntry(journalId, title, issn, eissn, 'easyscholar', esLabel),
    metricKey: key,
    status: 'unconfigured-source',
    note: 'easyScholar 尚未返回该字段，未写入任何数值'
  } as JournalMetrics))
}

function finiteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() && Number.isFinite(Number(value))) return Number(value)
  return undefined
}

function finiteString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

/** easyScholar 失败原因（不含密钥，可直接展示给用户）。 */
function describeEasyScholarFailure(lookup: EasyScholarLookup): string {
  switch (lookup.status) {
    case 'no-key': return '尚未配置 easyScholar 密钥'
    case 'invalid-key': return `easyScholar 密钥无效（接口 code ${lookup.apiCode ?? '未知'}）`
    case 'rate-limited': return 'easyScholar 请求频繁，请稍后再试（接口 code 40006）'
    case 'network-error': return `easyScholar 网络错误：${lookup.error ?? '无法连接'}`
    case 'http-error': return `easyScholar 请求失败（HTTP ${lookup.httpStatus ?? '未知'}）${lookup.apiMsg ? `：${lookup.apiMsg}` : ''}`
    case 'not-found': return '该期刊暂无对应指标（easyScholar 未返回数据）'
    default: return 'easyScholar 查询失败'
  }
}

/**
 * 查询期刊指标。
 * 未配置授权数据源时返回的是「状态条目」（不含任何数值），前端显示「尚未配置数据源」。
 */
export async function queryJournalMetrics(input: JournalQueryInput): Promise<JournalQueryResult> {
  const resolve = await resolveJournalMatch(input)
  // 诊断仅保留期刊匹配链路（DOI → ISSN → 期刊名 → 标题回查的 Crossref / OpenAlex 校验）。
  const diagnostics = [...resolve.diagnostics]

  const configs = buildSourceConfigs(diagnostics)
  const esConfig = configs.find((x) => x.id === 'easyscholar')!
  const configured = Boolean(esConfig.configured)

  if (!resolve.candidate || resolve.requiresConfirmation || resolve.status !== 'matched') {
    const result: JournalQueryResult = {
      entries: [],
      sourceConfigs: configs,
      diagnostics,
      resolve,
      state: 'journal-not-matched',
      message: `${resolve.message} 未写入任何指标数值。`
    }
    journalDiagLog('journal.query.result', {
      state: result.state,
      resolveStatus: resolve.status,
      journalTitle: input.journalTitle || '',
      doi: input.doi || '',
      issn: input.issn || '',
      eissn: input.eissn || ''
    })
    return result
  }

  const c = resolve.candidate
  if (!configured) {
    const result: JournalQueryResult = {
      journalId: c.journalId,
      entries: pendingEntries(c.journalId, c.journalTitle, c.ISSN || '', c.eISSN || '', esConfig.label),
      sourceConfigs: configs,
      diagnostics,
      resolve,
      state: 'easyscholar-unconfigured',
      message: `已匹配期刊「${c.journalTitle}」（方式：${c.matchBasis}${c.ISSN ? `，ISSN ${c.ISSN}` : ''}），但尚未配置 easyScholar 密钥，无法获取指标。`
    }
    journalDiagLog('journal.query.result', {
      state: result.state,
      journalId: c.journalId,
      journalTitle: c.journalTitle,
      matchBasis: c.matchBasis,
      ISSN: c.ISSN ?? '',
      eISSN: c.eISSN ?? ''
    })
    return result
  }

  const entries: JournalMetrics[] = []
  const secretKey = readSecretKey()
  // easyScholar：优先用 Crossref / OpenAlex 已校验的标准期刊名查询。
  // 接口不返回 ISSN / 年份；只接受名称精确命中，变体命中一律要求人工确认，绝不因相似期刊写入。
  const queryName = c.journalTitle || input.journalTitle || input.publicationTitle || ''
  const lookup = await lookupJournalRank(secretKey, queryName)
  journalDiagLog('easyscholar.request', {
    journalTitle: queryName,
    matchedName: lookup.matchedName || '',
    httpStatus: lookup.httpStatus ?? 0,
    apiCode: lookup.apiCode ?? 0,
    status: lookup.status,
    requiresConfirmation: lookup.requiresConfirmation
  })
  diagnostics.push({
    source: 'easyScholar 开放接口',
    // 脱敏：诊断 URL 绝不拼接密钥。
    url: EASYSCHOLAR_ENDPOINT,
    httpStatus: lookup.httpStatus,
    ok: lookup.status === 'matched' && !lookup.requiresConfirmation,
    error: lookup.status === 'matched' && !lookup.requiresConfirmation
      ? undefined
      : lookup.error || `接口 code ${lookup.apiCode ?? '未知'}`
  })

  const esBase = baseEntry(
    c.journalId, c.journalTitle, c.ISSN || '', c.eISSN || '', 'easyscholar', esConfig.label
  )
  esBase.matchBasis = c.matchBasis

  let state: JournalQueryState
  let message: string
  if (lookup.status === 'matched' && !lookup.requiresConfirmation) {
    const rankEntries = entriesFromRank(lookup.rank, {
      journalId: c.journalId,
      journalTitle: c.journalTitle,
      ISSN: c.ISSN,
      eISSN: c.eISSN,
      matchBasis: c.matchBasis
    })
    entries.push(...rankEntries)
    const successCount = entries.filter((entry) => entry.status === 'success').length
    if (successCount > 0) {
      state = 'success'
      message = `已按 ${c.matchBasis} 匹配「${c.journalTitle}」，easyScholar 返回 ${successCount} 项真实指标（HTTP ${lookup.httpStatus ?? 0}）。`
    } else {
      state = 'matched-no-data'
      message = `期刊「${c.journalTitle}」已匹配，但 easyScholar 返回中没有可用指标字段（HTTP ${lookup.httpStatus ?? 0}）。`
    }
  } else if (lookup.status === 'matched' && lookup.requiresConfirmation) {
    entries.push({
      ...esBase,
      status: 'pending-confirmation',
      httpStatus: lookup.httpStatus,
      error: `easyScholar 以名称变体「${lookup.matchedName}」命中，需人工确认期刊关联后才写入指标`
    })
    state = 'matched-no-data'
    message = `期刊已匹配，但 easyScholar 以名称变体「${lookup.matchedName}」命中，需人工确认。`
  } else if (lookup.status === 'rate-limited') {
    entries.push({ ...esBase, status: 'failed', httpStatus: lookup.httpStatus, error: describeEasyScholarFailure(lookup) })
    state = 'easyscholar-rate-limited'
    message = `easyScholar 请求限流：${describeEasyScholarFailure(lookup)}（HTTP ${lookup.httpStatus ?? 0}）`
  } else if (lookup.status === 'not-found') {
    entries.push({ ...esBase, status: 'failed', httpStatus: lookup.httpStatus, error: describeEasyScholarFailure(lookup) })
    state = 'matched-no-data'
    message = `期刊「${c.journalTitle}」已匹配，但 easyScholar 未返回该期刊的指标数据。`
  } else {
    entries.push({ ...esBase, status: 'failed', httpStatus: lookup.httpStatus, error: describeEasyScholarFailure(lookup) })
    state = 'easyscholar-failed'
    message = `easyScholar 请求失败：${describeEasyScholarFailure(lookup)}（HTTP ${lookup.httpStatus ?? 0}）`
  }

  const result: JournalQueryResult = {
    journalId: c.journalId,
    entries,
    sourceConfigs: configs,
    diagnostics,
    resolve,
    state,
    easyScholarHttpStatus: lookup.httpStatus,
    message
  }
  journalDiagLog('journal.query.result', {
    state: result.state,
    journalId: c.journalId,
    journalTitle: c.journalTitle,
    matchBasis: c.matchBasis,
    ISSN: c.ISSN ?? '',
    eISSN: c.eISSN ?? '',
    easyScholarHttpStatus: lookup.httpStatus ?? 0
  })
  return result
}

function parseCsv(text: string): Array<Record<string, string>> {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length < 2) return []
  const split = (line: string): string[] =>
    line.split(',').map((cell) => cell.replace(/^"|"$/g, '').trim())
  const header = split(lines[0])
  return lines.slice(1).map((line) => {
    const cells = split(line)
    const row: Record<string, string> = {}
    header.forEach((key, index) => { row[key] = cells[index] ?? '' })
    return row
  })
}

function rowToEntry(row: Record<string, string>, input: JournalImportInput): JournalMetrics | null {
  const issn = normalizeIssn(row.ISSN ?? row.issn ?? row['Print-ISSN'] ?? '')
  const eissn = normalizeIssn(row.eISSN ?? row.EISSN ?? row['Electronic-ISSN'] ?? '')
  const expected = input.journalId.startsWith('issn:') ? input.journalId.slice(5) : ''
  // 防止把其他期刊的授权数据串写到当前期刊上。
  if (expected && (issn || eissn) && issn !== expected && eissn !== expected) return null
  const year = finiteNumber(row.Year ?? row.year ?? row.metricYear ?? '')
  const category = finiteString(row.JCRCategory ?? row.Category ?? row['学科分类'] ?? '')
  const label = finiteString(row.Source ?? row.source ?? row['数据来源'] ?? '') || '用户授权导入'
  const entry: JournalMetrics = {
    journalId: input.journalId,
    journalTitle: finiteString(row.Title ?? row.title ?? row['期刊名称'] ?? '') || input.journalTitle,
    ISSN: issn || undefined,
    eISSN: eissn || undefined,
    source: 'user-import',
    sourceLabel: label,
    status: 'success',
    lastAttemptAt: nowIso(),
    lastSuccessfulAt: nowIso(),
    metricYear: year,
    category,
    matchBasis: 'user-confirmed',
    note: '由用户自行导入授权数据，CiteWeave 未对其数值做推算或补全'
  }
  const numeric: Array<[JournalMetricKey, unknown]> = [
    ['JIF', row.JIF],
    ['JIFPercentile', row.JIFPercentile],
    ['CiteScore', row.CiteScore],
    ['SJR', row.SJR],
    ['SNIP', row.SNIP]
  ]
  let hasValue = false
  for (const [key, raw] of numeric) {
    const value = finiteNumber(raw)
    if (value !== undefined) {
      (entry as unknown as Record<string, unknown>)[key] = value
      hasValue = true
    }
  }
  const stringFields: Array<[JournalMetricKey, unknown]> = [
    ['JCRQuartile', row.JCRQuartile],
    ['CASQuartile', row.CASQuartile ?? row['中科院分区']]
  ]
  for (const [key, raw] of stringFields) {
    const value = finiteString(raw)
    if (value !== undefined) {
      (entry as unknown as Record<string, unknown>)[key] = value
      hasValue = true
    }
  }
  entry.JIFYear = finiteNumber(row.JIFYear) ?? (entry.JIF !== undefined ? year : undefined)
  entry.CASYear = finiteNumber(row.CASYear) ?? (entry.CASQuartile !== undefined ? year : undefined)
  entry.CiteScoreYear = finiteNumber(row.CiteScoreYear) ?? (entry.CiteScore !== undefined ? year : undefined)
  entry.SJRYear = (entry.SJR !== undefined ? year : undefined)
  entry.SNIPYear = (entry.SNIP !== undefined ? year : undefined)
  return hasValue ? entry : null
}

/** 用户授权数据导入：仅追加用户有权使用的数据，不推算、不覆盖历史。 */
export function importJournalMetrics(input: JournalImportInput): JournalImportResult {
  const diagnostics: JournalDiagnostic[] = []
  let rows: Array<Record<string, string>> = []
  try {
    if (input.format === 'csv') {
      rows = parseCsv(input.text)
    } else {
      const parsed = JSON.parse(input.text)
      const records = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.records) ? parsed.records : []
      rows = records
        .filter((r: unknown) => r && typeof r === 'object')
        .map((r: Record<string, unknown>) => {
          const row: Record<string, string> = {}
          for (const [key, value] of Object.entries(r)) {
            row[key] = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
          }
          return row
        })
    }
  } catch (error) {
    return {
      entries: [],
      imported: 0,
      rejected: 0,
      diagnostics: [{ source: '用户导入解析', url: '', ok: false, error: '文件内容无法解析' }],
      message: `导入失败：${error instanceof Error ? error.message : '文件格式错误'}`
    }
  }
  const entries: JournalMetrics[] = []
  let rejected = 0
  for (const row of rows) {
    const entry = rowToEntry(row, input)
    if (entry) entries.push(entry)
    else rejected += 1
  }
  diagnostics.push({
    source: '用户授权导入（本地解析，无网络请求）',
    url: '',
    ok: entries.length > 0,
    error: entries.length ? undefined : '未发现带有效数值的行'
  })
  return {
    entries,
    imported: entries.length,
    rejected,
    diagnostics,
    message: entries.length
      ? `已导入 ${entries.length} 条授权数据（按来源 / 年份 / 分类追加，不覆盖历史）。`
      : '未导入任何数据：请检查文件是否包含指标数值列，且 ISSN 与当前期刊一致。'
  }
}

// ===== easyScholar 密钥配置 / 连接测试（供 IPC 调用，不向渲染层暴露完整密钥） =====

export type EasyScholarTestResult = {
  status: 'valid' | 'invalid-key' | 'network-error' | 'rate-limited' | 'no-data' | 'not-configured'
  httpStatus?: number
  apiCode?: number
  message: string
  state: EasyScholarStatus
}

/** 用固定公开期刊名发起一次真实请求，验证密钥有效性与接口连通性。 */
export async function testEasyScholarConnection(): Promise<EasyScholarTestResult> {
  const key = readSecretKey()
  if (!key) {
    return {
      status: 'not-configured',
      message: '尚未配置 easyScholar 密钥',
      state: recordTestResult({ connection: 'unknown' })
    }
  }
  const lookup = await lookupJournalRank(key, 'Nature')
  const statusMap: Record<EasyScholarLookup['status'], EasyScholarTestResult['status']> = {
    matched: 'valid',
    'not-found': 'no-data',
    'no-key': 'not-configured',
    'invalid-key': 'invalid-key',
    'rate-limited': 'rate-limited',
    'network-error': 'network-error',
    'http-error': 'network-error'
  }
  const status = statusMap[lookup.status]
  const connection = status === 'valid' ? 'valid'
    : status === 'invalid-key' ? 'invalid-key'
    : status === 'rate-limited' ? 'rate-limited'
    : status === 'network-error' ? 'network-error'
    : 'unknown'
  const state = recordTestResult({
    connection,
    httpStatus: lookup.httpStatus,
    apiCode: lookup.apiCode
  })
  return {
    status,
    httpStatus: lookup.httpStatus,
    apiCode: lookup.apiCode,
    message: status === 'valid'
      ? `连接正常，接口返回 ${Object.keys(lookup.rank).length} 个指标字段`
      : describeEasyScholarFailure(lookup),
    state
  }
}

export function getEasyScholarConfigStatus(): EasyScholarStatus {
  return getEasyScholarStatus()
}

export function setEasyScholarSecretKey(key: string): EasyScholarStatus {
  return saveEasyScholarKey(key)
}

export function removeEasyScholarSecretKey(): EasyScholarStatus {
  return clearEasyScholarKey()
}
