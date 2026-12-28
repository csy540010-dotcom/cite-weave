/**
 * PubScholar（公益学术平台）Provider。
 *
 * 移植自 Jasminum（AGPL-3.0-or-later）src/modules/services/pubscholar.ts
 * 的数据源适配逻辑（API 签名、查询构建、字段映射、结果解析），
 * 移除 Zotero.Translate / RIS 导入依赖，改为直接返回结构化结果。
 */

import type { ChineseProvider, ChineseProviderResult, ChineseSearchQuery } from './types'

const BASE_URL = 'https://pubscholar.cn'
const PUBSCHOLAR_ARTICLES_URL = `${BASE_URL}/hky/open/resources/api/v1/articles`
/**
 * 请求签名密钥不再硬编码在源码中：由用户通过环境变量 CITEWEAVE_PUBSCHOLAR_SIGNATURE_SECRET
 * 或主进程从 userData 配置注入（见 configurePubScholarSignatureSecret）。未配置时跳过该来源并给出诊断，
 * 其余中文数据源（NCPSSD / CNKI / 中华医学期刊）与 AI 兜底照常工作。
 */
const PUBSCHOLAR_SECRET_ENV = 'CITEWEAVE_PUBSCHOLAR_SIGNATURE_SECRET'

/** 未配置签名密钥时抛出：上层按「未配置」记录诊断并跳过，不会发出必然失败的请求。 */
export class PubScholarUnconfiguredError extends Error {
  readonly code = 'PUBSCHOLAR_UNCONFIGURED'
  constructor() {
    super(`未配置 PubScholar 签名密钥（请设置环境变量 ${PUBSCHOLAR_SECRET_ENV} 或在 userData 的 pubscholar-config.json 中填写 signatureSecret），已跳过该来源`)
    this.name = 'PubScholarUnconfiguredError'
  }
}

/** 由主进程启动/更新配置时注入（运行期不落源码）；为空时回退到环境变量。 */
let injectedSignatureSecret = ''

export function configurePubScholarSignatureSecret(secret: string | null | undefined): void {
  injectedSignatureSecret = typeof secret === 'string' ? secret.trim() : ''
}

/** 读取当前生效的签名密钥（仅主进程/验收脚本使用，绝不回传渲染层或写日志）。 */
export function getPubScholarSignatureSecret(): string {
  if (injectedSignatureSecret) return injectedSignatureSecret
  return (process.env[PUBSCHOLAR_SECRET_ENV] ?? '').trim()
}

export function isPubScholarConfigured(): boolean {
  return Boolean(getPubScholarSignatureSecret())
}

export type PubScholarArticle = {
  abstracts?: string
  abstracts_abbreviation?: string
  article_type?: string
  author?: string[]
  authors?: Array<{ name?: string; institution?: string[] }>
  date?: string
  doi?: string
  first_page?: string
  id?: string
  institution?: string[]
  issue?: string
  keywords?: string[]
  last_page?: string
  links?: Array<{ name?: string; url?: string }>
  source?: string
  title?: string
  type?: string
  volume?: string
  year?: string | number
}

type PubScholarSearchResponse = {
  content?: PubScholarArticle[]
  error?: boolean
  error_code?: string
  error_message?: string
  total?: number
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function normalizeWhitespace(text?: string | null): string {
  return text?.replace(/\s+/g, ' ').trim() ?? ''
}

export function stripHTML(text?: string | null): string {
  return normalizeWhitespace((text ?? '').replace(/<[^>]+>/g, ''))
}

function normalizeSearchTitle(title: string): string {
  return normalizeWhitespace(
    title
      .replace(/\.{2,}|…+/g, ' ')
      .replace(/[_＿]+/g, ' ')
      .replace(/[《》“”"':：,，.。;；()[\]（）【】]/g, ' ')
  )
}

function removeAuthorToken(title: string, author?: string): string {
  if (!author) return title
  return normalizeWhitespace(title.replace(new RegExp(escapeRegExp(author), 'g'), ' '))
}

function splitInformativeTokens(title: string): string[] {
  return normalizeSearchTitle(title)
    .replace(/的/g, ' ')
    .split(/\s+/g)
    .map((token) => token.trim())
    .filter((token) => token)
}

/** 依据标题（可能带「_作者」后缀）构建从精确到宽泛的候选查询，去重后最多 4 条。 */
export function buildSearchQueries(searchOption: { author?: string; title: string }): string[] {
  const queries: string[] = []
  const title = removeAuthorToken(normalizeSearchTitle(searchOption.title), searchOption.author)
  const tokens = splitInformativeTokens(title)

  if (title) queries.push(title)
  if (tokens.length >= 2) {
    queries.push(tokens.join(' '))
    queries.push([tokens[0], tokens[tokens.length - 1]].join(' '))
  }

  return Array.from(new Set(queries)).slice(0, 4)
}

function compactForCompare(text: string): string {
  return text.replace(/\s+/g, '')
}

/** 标题匹配判断：忽略空白与标点差异。 */
export function isTitleMatch(articleTitle: string, targetTitle: string): boolean {
  const a = compactForCompare(normalizeSearchTitle(articleTitle))
  const b = compactForCompare(normalizeSearchTitle(targetTitle))
  if (!a || !b) return false
  return a === b || a.includes(b) || b.includes(a)
}

function randomToken(length: number): string {
  let value = ''
  while (value.length < length) {
    value += Math.random().toString(36).slice(2).toUpperCase()
  }
  return value.slice(0, length)
}

function randomHex(length: number): string {
  let value = ''
  while (value.length < length) {
    value += Math.floor(Math.random() * 16).toString(16)
  }
  return value.slice(0, length)
}

/** 同步 SHA-1 实现（来自 Jasminum，用于 PubScholar 请求签名）。 */
export function sha1Hex(text: string): string {
  const bytes: number[] = []
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes.push(code)
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    }
  }

  const bitLength = bytes.length * 8
  bytes.push(0x80)
  while (bytes.length % 64 !== 56) bytes.push(0)
  const highLength = Math.floor(bitLength / 0x100000000)
  const lowLength = bitLength >>> 0
  for (let i = 3; i >= 0; i--) bytes.push((highLength >>> (i * 8)) & 0xff)
  for (let i = 3; i >= 0; i--) bytes.push((lowLength >>> (i * 8)) & 0xff)

  let h0 = 0x67452301
  let h1 = 0xefcdab89
  let h2 = 0x98badcfe
  let h3 = 0x10325476
  let h4 = 0xc3d2e1f0

  for (let i = 0; i < bytes.length; i += 64) {
    const words = new Array<number>(80)
    for (let j = 0; j < 16; j++) {
      words[j] =
        (bytes[i + j * 4] << 24) |
        (bytes[i + j * 4 + 1] << 16) |
        (bytes[i + j * 4 + 2] << 8) |
        bytes[i + j * 4 + 3]
    }
    for (let j = 16; j < 80; j++) {
      const value = words[j - 3] ^ words[j - 8] ^ words[j - 14] ^ words[j - 16]
      words[j] = (value << 1) | (value >>> 31)
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4

    for (let j = 0; j < 80; j++) {
      let f: number
      let k: number
      if (j < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (j < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (j < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + words[j]) | 0
      e = d
      d = c
      c = (b << 30) | (b >>> 2)
      b = a
      a = temp
    }

    h0 = (h0 + a) | 0
    h1 = (h1 + b) | 0
    h2 = (h2 + c) | 0
    h3 = (h3 + d) | 0
    h4 = (h4 + e) | 0
  }

  return [h0, h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('')
}

export function buildPubScholarHeaders(options: { nonce?: string; timestamp?: string; xsrfToken?: string; finger?: string; secret?: string } = {}) {
  const secret = (options.secret ?? getPubScholarSignatureSecret()).trim()
  if (!secret) throw new PubScholarUnconfiguredError()
  const nonce = options.nonce || randomToken(6)
  const timestamp = options.timestamp || Date.now().toString()
  const xsrfToken = options.xsrfToken || randomHex(32)
  const finger = options.finger || randomHex(32)
  const signature = sha1Hex([secret, timestamp, nonce].sort().join(''))

  return {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'zh-CN,zh;q=0.9',
    'Content-Type': 'application/json;charset=UTF-8',
    Cookie: `XSRF-TOKEN=${xsrfToken}`,
    Origin: BASE_URL,
    Referer: `${BASE_URL}/explore`,
    'User-Agent':
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0',
    nonce,
    signature,
    timestamp,
    'x-finger': finger,
    'x-xsrf-token': xsrfToken
  }
}

function mapItemType(articleType?: string): ChineseProviderResult['itemType'] {
  switch (articleType) {
    case '学位论文':
      return 'thesis'
    case '会议论文':
      return 'conferencePaper'
    case '图书':
      return 'book'
    case '报纸文章':
      return 'other'
    default:
      return 'journalArticle'
  }
}

function getPages(article: PubScholarArticle): string {
  const start = normalizeWhitespace(article.first_page)
  const end = normalizeWhitespace(article.last_page)
  if (start && end) return `${start}-${end}`
  return start || end
}

function getArticleURL(article: PubScholarArticle): string {
  return article.links?.find((link) => link.url)?.url || `${BASE_URL}/explore`
}

function parseAuthors(article: PubScholarArticle): string[] {
  const list = article.author?.map((name) => normalizeWhitespace(name)).filter(Boolean) ?? []
  if (list.length) return list
  return (article.authors ?? []).map((item) => normalizeWhitespace(item.name)).filter(Boolean)
}

/** 文章 JSON → 统一 Provider 结果。 */
export function articleToProviderResult(article: PubScholarArticle): ChineseProviderResult {
  const title = stripHTML(article.title)
  const authors = parseAuthors(article)
  const year = `${article.year ?? article.date ?? ''}`.trim()
  return {
    source: 'pubscholar',
    sourceLabel: 'PubScholar',
    title,
    rawTitle: title,
    authors,
    affiliations: article.authors?.flatMap((a) => a.institution ?? []).filter(Boolean) ?? article.institution ?? [],
    journal: normalizeWhitespace(article.source),
    publisher: normalizeWhitespace(article.source),
    year,
    volume: normalizeWhitespace(article.volume),
    issue: normalizeWhitespace(article.issue),
    pages: getPages(article),
    doi: normalizeWhitespace(article.doi),
    abstract: normalizeWhitespace(article.abstracts),
    keywords: article.keywords ?? [],
    url: getArticleURL(article),
    articleId: normalizeWhitespace(article.id),
    itemType: mapItemType(article.article_type)
  }
}

/** 供验收脚本与单元测试直接调用的纯函数。 */
export function mapPubScholarResponse(response: unknown): ChineseProviderResult[] {
  const data = (response ?? {}) as PubScholarSearchResponse
  if (data.error) return []
  const seen = new Set<string>()
  const results: ChineseProviderResult[] = []
  for (const article of data.content ?? []) {
    const result = articleToProviderResult(article)
    if (!result.title) continue
    const key = result.articleId || `${result.title}-${result.authors.join(',')}-${result.journal ?? ''}`
    if (seen.has(key)) continue
    seen.add(key)
    results.push(result)
  }
  return results
}

/** 进程内限流冷却：PubScholar 返回 A0500 后，在此时间点前不再重复请求。 */
let rateLimitedUntil = 0
const RATE_LIMIT_COOLDOWN_MS = 60_000

async function requestArticles(query: string, orderField: 'default' | 'year', signal?: AbortSignal): Promise<PubScholarArticle[]> {
  // 冷却期内直接报限流，不再阻塞等待（避免识别被拖到冷却结束）。
  if (rateLimitedUntil > Date.now()) {
    const error = new Error('PubScholar 限流冷却中（60 秒内不重复请求）') as Error & { httpStatus?: number }
    error.httpStatus = 429
    throw error
  }
  const headers = buildPubScholarHeaders()
  const response = await fetch(PUBSCHOLAR_ARTICLES_URL, {
    method: 'POST',
    signal,
    headers,
    body: JSON.stringify({
      page: 1,
      size: 20,
      order_field: orderField,
      order_direction: 'desc',
      user_id: headers['x-finger'],
      lang: 'zh',
      query
    })
  })
  if (!response.ok) {
    const error = new Error(`PubScholar HTTP ${response.status}`)
    ;(error as Error & { httpStatus?: number }).httpStatus = response.status
    throw error
  }
  let data: PubScholarSearchResponse
  try {
    data = (await response.json()) as PubScholarSearchResponse
  } catch {
    return []
  }
  if (data.error) {
    const error = new Error(`PubScholar ${data.error_code ?? ''} ${data.error_message ?? '返回错误'}`.trim()) as Error & { httpStatus?: number }
    if (data.error_code === 'A0500' || /frequency|rate|limit/i.test(data.error_message ?? '')) {
      error.httpStatus = 429 // 访问频率限制，冷却期内不再重复请求
      rateLimitedUntil = Date.now() + RATE_LIMIT_COOLDOWN_MS
    }
    throw error
  }
  return data.content || []
}

export const pubScholarProvider: ChineseProvider = {
  id: 'pubscholar',
  label: 'PubScholar',
  /** 签名密钥外置后按实际配置动态报告；未配置时调度器跳过该来源。 */
  get configured() {
    return isPubScholarConfigured()
  },
  async search(query: ChineseSearchQuery, signal?: AbortSignal): Promise<ChineseProviderResult[]> {
    if (!isPubScholarConfigured()) throw new PubScholarUnconfiguredError()
    const queries = buildSearchQueries({ title: query.title, author: query.author })
    const targetTitle = query.title
    const seen = new Set<string>()
    const results: ChineseProviderResult[] = []

    let firstError: unknown = null
    for (const q of queries) {
      for (const orderField of ['default', 'year'] as const) {
        if (signal?.aborted) return results
        try {
          const articles = await requestArticles(q, orderField, signal)
          for (const article of articles) {
            const result = articleToProviderResult(article)
            if (!result.title) continue
            const key = result.articleId || `${result.title}-${result.authors.join(',')}-${result.journal ?? ''}`
            if (seen.has(key)) continue
            seen.add(key)
            results.push(result)
          }
        } catch (error) {
          // 首个错误优先保留；已有结果时保留诊断但仍返回结果。
          if (!firstError) firstError = error
          // 限流错误没有继续尝试其他查询/排序的必要。
          const err = error as Error & { httpStatus?: number }
          if (err.httpStatus === 429 || err.httpStatus === 403) break
        }
        if (targetTitle && results.some((item) => isTitleMatch(item.title, targetTitle))) {
          return results
        }
      }
    }
    // 所有查询都失败且无结果时抛出，让上层记录明确诊断（含 429 限流）。
    if (!results.length && firstError) throw firstError
    return results
  }
}
