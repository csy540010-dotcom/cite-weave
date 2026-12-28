/**
 * easyScholar 开放接口客户端（仅主进程使用）。
 *
 * 真实接口（多源交叉验证）：
 *   GET https://www.easyscholar.cc/open/getPublicationRank
 *       ?secretKey=<密钥>&publicationName=<URL 编码的期刊名>
 * 来源：
 *   - redleafnew/zotero-updateifsE issue #38（真实返回样例）、issue #156（调用代码）
 *   - MuiseDestiny/zotero-style src/modules/easyscholar.ts（字段映射）
 *   - tanskeran/easyscholar-mcp src/easyscholar_mcp/server.py（字段映射 / 名称变体 / 限流）
 * 合规：
 *   - 该接口只接受期刊名，不返回 ISSN / type；绝不用模糊相似期刊写入指标。
 *   - 密钥只在主进程拼接进请求，绝不写入日志、绝不回传渲染层。
 *   - 只接接口真实返回的字段；CiteScore / SJR / SNIP 接口不提供，不补造。
 */
import type { JournalMatchBasis, JournalMetricKey, JournalMetrics } from './journalTypes'

export const EASYSCHOLAR_ENDPOINT = 'https://www.easyscholar.cc/open/getPublicationRank'
/** 免费接口有频率限制，批量查询时相邻请求至少间隔 650ms。 */
export const REQUEST_GAP_MS = 650
/** 期刊指标约每年更新一次，成功结果本地缓存 30 天，节省接口配额。 */
export const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000

export type EasyScholarRank = Record<string, string>

export type EasyScholarRaw = {
  code?: number
  msg?: string
  data?: {
    officialRank?: { all?: EasyScholarRank; select?: EasyScholarRank }
    customRank?: { rankInfo?: unknown[]; rank?: string[] }
  } | null
}

export type EasyScholarLookupStatus =
  | 'matched' | 'not-found' | 'no-key' | 'invalid-key'
  | 'rate-limited' | 'network-error' | 'http-error'

export type EasyScholarLookup = {
  status: EasyScholarLookupStatus
  rank: EasyScholarRank
  matchedName: string
  /** 使用名称变体（省略 The / & 互换 / 去标点）命中时需要人工确认。 */
  requiresConfirmation: boolean
  httpStatus?: number
  apiCode?: number
  apiMsg?: string
  error?: string
}

/** 仅用于把期刊名规范化后做「精确相等」判定，避免相似期刊串写。 */
export function normalizePublicationName(value: unknown): string {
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

/** 名称变体：原名 → 去开头 The → &/and 互换 → 去标点 / : 改 -。 */
export function buildNameVariants(name: string, max = 4): string[] {
  const n = (typeof name === 'string' ? name : '').replace(/\s+/g, ' ').trim()
  if (!n) return []
  const out: string[] = []
  const add = (value: string): void => {
    const x = value.replace(/\s+/g, ' ').trim()
    if (x && !out.some((o) => o.toLowerCase() === x.toLowerCase())) out.push(x)
  }
  add(n)
  if (out.length >= max) return out.slice(0, max)
  const base = n.replace(/^the\s+/i, '')
  add(base)
  if (out.length >= max) return out.slice(0, max)
  if (base.includes('&')) add(base.replace(/&/g, ' and '))
  else add(base.replace(/\band\b/gi, '&'))
  if (out.length >= max) return out.slice(0, max)
  const clean = base.replace(/['’]/g, '').replace(/[^\w\s&:-]/g, ' ').replace(/\s*:\s*/g, ' - ')
  add(clean)
  return out.slice(0, max)
}

/** 只展示前缀 3 位与后缀 4 位，其余脱敏；绝不用于向渲染层返回完整密钥。 */
export function maskSecretKey(key: string): string {
  if (typeof key !== 'string' || !key.trim()) return ''
  const k = key.trim()
  if (k.length <= 8) return `${k.slice(0, 1)}****${k.slice(-1)}`
  return `${k.slice(0, 3)}****${k.slice(-4)}`
}

export function extractOfficialRank(raw: EasyScholarRaw | null): EasyScholarRank {
  const all = raw?.data?.officialRank?.all
  return all && typeof all === 'object' && !Array.isArray(all) ? (all as EasyScholarRank) : {}
}

let lastRequestAt = 0
const responseCache = new Map<string, { ts: number; raw: EasyScholarRaw | null; httpStatus: number; error?: string }>()

function nowIso(): string {
  return new Date().toISOString()
}

async function throttle(): Promise<void> {
  const wait = REQUEST_GAP_MS - (Date.now() - lastRequestAt)
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
  lastRequestAt = Date.now()
}

type RawGet = { raw: EasyScholarRaw | null; httpStatus: number; error?: string }

async function rawGet(secretKey: string, publicationName: string): Promise<RawGet> {
  await throttle()
  // 注意：URL 中含密钥，任何情况下都不要 console.log / 写入诊断 url 字段。
  const url = `${EASYSCHOLAR_ENDPOINT}?secretKey=${encodeURIComponent(secretKey)}&publicationName=${encodeURIComponent(publicationName)}`
  try {
    const response = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'CiteWeave/1.0 (journal metrics)' },
      signal: AbortSignal.timeout(10000)
    })
    const text = await response.text()
    let raw: EasyScholarRaw | null = null
    try {
      raw = text ? (JSON.parse(text) as EasyScholarRaw) : null
    } catch {
      return { raw: null, httpStatus: response.status, error: '响应不是 JSON' }
    }
    return { raw, httpStatus: response.status }
  } catch (error) {
    return {
      raw: null,
      httpStatus: 0,
      error: error instanceof Error ? error.message : '网络请求失败'
    }
  }
}

/**
 * 按期刊名查询 easyScholar。返回状态区分：无密钥 / 密钥错误 / 限流 / 网络错误 / 无数据 / 匹配成功。
 * 命中后只接受「名称精确相等」（含允许的规范变体），不因相似期刊写入任何指标。
 */
export async function lookupJournalRank(secretKey: string, publicationName: string): Promise<EasyScholarLookup> {
  if (!secretKey.trim()) {
    return { status: 'no-key', rank: {}, matchedName: '', requiresConfirmation: false, error: '尚未配置 easyScholar 密钥' }
  }
  const variants = buildNameVariants(publicationName, 4)
  if (!variants.length) {
    return { status: 'not-found', rank: {}, matchedName: '', requiresConfirmation: false, error: '缺少期刊名称' }
  }

  let lastHttpStatus: number | undefined
  let lastApiCode: number | undefined
  let lastApiMsg: string | undefined

  for (let index = 0; index < variants.length; index += 1) {
    const name = variants[index]
    const cacheKey = normalizePublicationName(name)
    let fetched = responseCache.get(cacheKey)
    if (!fetched || Date.now() - fetched.ts > CACHE_TTL_MS) {
      const result = await rawGet(secretKey, name)
      fetched = { ts: Date.now(), ...result }
    }
    const { raw, httpStatus, error } = fetched
    lastHttpStatus = httpStatus

    if (httpStatus === 429) {
      return {
        status: 'rate-limited', rank: {}, matchedName: '', requiresConfirmation: false,
        httpStatus, error: error || 'HTTP 429 请求过于频繁，请稍后再试'
      }
    }
    if (error || httpStatus < 200 || httpStatus >= 300) {
      return {
        status: httpStatus === 0 ? 'network-error' : 'http-error',
        rank: {},
        matchedName: '',
        requiresConfirmation: false,
        httpStatus,
        error: error || `HTTP ${httpStatus}`
      }
    }

    const code = Number(raw?.code)
    lastApiCode = code
    lastApiMsg = typeof raw?.msg === 'string' ? raw.msg : undefined
    if (code === 40005 || code === 40002) {
      return {
        status: 'invalid-key', rank: {}, matchedName: '', requiresConfirmation: false,
        httpStatus, apiCode: code, apiMsg: lastApiMsg, error: lastApiMsg || '密钥无效'
      }
    }
    if (code === 40006) {
      return {
        status: 'rate-limited', rank: {}, matchedName: '', requiresConfirmation: false,
        httpStatus, apiCode: code, apiMsg: lastApiMsg, error: lastApiMsg || '请求频繁，请稍后再试'
      }
    }
    if (code !== 200) {
      return {
        status: 'http-error', rank: {}, matchedName: '', requiresConfirmation: false,
        httpStatus, apiCode: code, apiMsg: lastApiMsg, error: lastApiMsg || `接口返回 code ${code}`
      }
    }

    const rank = extractOfficialRank(raw)
    if (Object.keys(rank).length > 0) {
      // 只缓存成功命中的真实响应；错误/密钥无效/无数据不缓存，避免污染后续请求。
      responseCache.set(cacheKey, { ts: Date.now(), raw, httpStatus })
      return {
        status: 'matched',
        rank,
        matchedName: name,
        requiresConfirmation: index > 0,
        httpStatus,
        apiCode: code,
        apiMsg: lastApiMsg
      }
    }
  }

  return {
    status: 'not-found', rank: {}, matchedName: '', requiresConfirmation: false,
    httpStatus: lastHttpStatus, apiCode: lastApiCode, apiMsg: lastApiMsg,
    error: '该期刊在 easyScholar 暂无对应指标'
  }
}

/** 仅把接口真实返回的字段映射为独立指标条目；没有返回的字段不写入任何数值。 */
const FIELD_MAP: Array<{ field: string; key: JournalMetricKey; kind: 'number' | 'string'; label: string }> = [
  { field: 'sciif', key: 'JIF', kind: 'number', label: 'Journal Impact Factor' },
  { field: 'sciif5', key: 'JIF5Year', kind: 'number', label: 'Five-Year Impact Factor' },
  { field: 'sci', key: 'JCRQuartile', kind: 'string', label: 'JCR Quartile' },
  { field: 'sciBase', key: 'CASQuartileBasic', kind: 'string', label: '中科院基础版分区' },
  { field: 'sciUp', key: 'CASQuartileUp', kind: 'string', label: '中科院升级版分区' },
  { field: 'sciUpTop', key: 'CASQuartileUpTop', kind: 'string', label: '中科院升级版 Top 分区' },
  { field: 'sciUpSmall', key: 'CASQuartileUpSmall', kind: 'string', label: '中科院升级版小类分区' },
  { field: 'eii', key: 'EI', kind: 'string', label: 'EI 收录' },
  { field: 'jci', key: 'JCI', kind: 'number', label: 'JCI' },
  { field: 'sciwarn', key: 'CASWarning', kind: 'string', label: '中科院期刊预警' }
]

export type EasyScholarEntryBase = {
  journalId: string
  journalTitle: string
  ISSN?: string
  eISSN?: string
  matchBasis: JournalMatchBasis
}

export function entriesFromRank(rank: EasyScholarRank, base: EasyScholarEntryBase): JournalMetrics[] {
  const entries: JournalMetrics[] = []
  for (const { field, key, kind, label } of FIELD_MAP) {
    const raw = rank[field]
    if (typeof raw !== 'string' || !raw.trim()) continue
    const value = kind === 'number' ? Number(raw) : raw.trim()
    if (kind === 'number' && !Number.isFinite(value)) continue
    entries.push({
      journalId: base.journalId,
      journalTitle: base.journalTitle,
      ISSN: base.ISSN,
      eISSN: base.eISSN,
      source: 'easyscholar',
      sourceLabel: 'easyScholar 开放接口',
      status: 'success',
      metricKey: key,
      matchBasis: base.matchBasis,
      lastAttemptAt: nowIso(),
      lastSuccessfulAt: nowIso(),
      note: `${label} · easyScholar 官方数据集字段 ${field}（原样写入；接口未返回年份，年份不补造）`
    } as JournalMetrics)
  }
  // 中科院综合分区以升级版大类为准，缺失时退回基础版；仍属于接口真实字段。
  const cas = rank.sciUp || rank.sciBase
  if (cas) {
    entries.push({
      journalId: base.journalId,
      journalTitle: base.journalTitle,
      ISSN: base.ISSN,
      eISSN: base.eISSN,
      source: 'easyscholar',
      sourceLabel: 'easyScholar 开放接口',
      status: 'success',
      metricKey: 'CASQuartile',
      matchBasis: base.matchBasis,
      lastAttemptAt: nowIso(),
      lastSuccessfulAt: nowIso(),
      note: '中科院期刊分区 · easyScholar 官方字段（升级版大类优先，缺失时取基础版）',
      CASQuartile: cas
    } as JournalMetrics)
  }
  // 逐项写入真实数值（不借助索引推断，避免覆盖错误字段）。
  for (const { field, key, kind } of FIELD_MAP) {
    const raw = rank[field]
    if (typeof raw !== 'string' || !raw.trim()) continue
    const entry = entries.find((item) => item.metricKey === key)
    if (!entry) continue
    ;(entry as unknown as Record<string, unknown>)[key] = kind === 'number' ? Number(raw) : raw.trim()
  }
  return entries
}
