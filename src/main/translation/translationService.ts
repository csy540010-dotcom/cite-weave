/**
 * 标题翻译服务：统一管理多个翻译引擎，按配置顺序回退。
 *
 * 现有实现只接了 MyMemory（免费、无需 Key）；本模块扩展为多引擎：
 *   - google：Google Translate 免登录端点（无需 Key），含 googleapis / google.com / google.cn 多端点
 *   - bing：Bing 翻译免登录网页接口（无需 Key），国内可直连
 *   - azure：Azure AI Translator 官方接口（需要订阅密钥，可选区域；即官方 Bing 翻译通道）
 *   - mymemory：MyMemory（无需 Key）
 *   - deepl：DeepL API（需要 apiKey）
 *   - baidu：百度翻译开放平台（需要 apiKey 作为 appid + secret）
 *   - youdao：有道智云（需要 apiKey + secret）
 *   - ai：复用 AI 配置调用 OpenAI 兼容接口（需要 baseURL/apiKey/model）
 *
 * 关键行为：
 * - 所有引擎都失败时，translateText 不再抛硬错误，而是返回原文 + 明确来源提示（degraded=true），
 *   让标题翻译 UI 不显示红色异常；批量翻译仍保留逐段错误，便于定位具体失败项。
 * - 内存缓存 + 并发去重，避免同一标题反复请求；429 走短熔断与退避，不再每次都打爆限流端点。
 * - 绝不伪造译文：降级时 translatedText 一定是原文。
 */

import * as electronModule from 'electron'
import { runCliCompletion } from '../ai/cliRuntime'

export type TranslationEngineId = 'google' | 'bing' | 'azure' | 'mymemory' | 'deepl' | 'baidu' | 'youdao' | 'ai'

export type TranslationConfig = {
  /** 引擎优先顺序（id 列表），未列出的引擎不会被尝试。 */
  order?: TranslationEngineId[]
  /** Azure AI Translator 订阅密钥。 */
  azureKey?: string
  /** Azure 资源区域（如 eastasia；全球资源可留空）。 */
  azureRegion?: string
  /** DeepL API Key。 */
  deeplApiKey?: string
  deeplPro?: boolean
  /** 百度翻译：appid。 */
  baiduAppId?: string
  /** 百度翻译：密钥。 */
  baiduSecret?: string
  /** 有道智云：应用 ID。 */
  youdaoAppId?: string
  /** 有道智云：应用密钥。 */
  youdaoSecret?: string
  /** AI 兼容接口配置（复用设置页 AI 配置）。 */
  ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
}

export type TranslationOutcome = {
  translatedText: string
  source: string
  engine: TranslationEngineId | 'none'
  /** 服务不可用时为 true：translatedText 是原文，不是译文。 */
  degraded?: boolean
  /** 降级 / 失败原因（仅用于诊断，不伪造译文）。 */
  reason?: string
}

/** 服务不可用时 translateText 返回的 source 标记，UI 可据此显示「原文 + 暂不可用」提示。 */
export const TRANSLATION_UNAVAILABLE_SOURCE = '原文（翻译服务暂不可用）'

const DEFAULT_ORDER: TranslationEngineId[] = ['google', 'bing', 'mymemory']

export const DEFAULT_TRANSLATION_ORDER: TranslationEngineId[] = DEFAULT_ORDER

function buildEngineOrder(config?: TranslationConfig): TranslationEngineId[] {
  const order = config?.order?.length ? [...config.order] : [...DEFAULT_ORDER]
  const seen = new Set<TranslationEngineId>()
  return order.filter((id) => {
    if (seen.has(id)) return false
    seen.add(id)
    return true
  })
}

/** 解析 langpair（如 "en|zh-CN"）为源语言/目标语言。 */
function parseLangpair(langpair: string): { source: string; target: string } {
  const [rawSource = 'en', rawTarget = 'zh-CN'] = String(langpair || 'en|zh-CN').split('|')
  const source = normalizeLang(rawSource, true)
  const target = normalizeLang(rawTarget, false)
  return { source, target }
}

function normalizeLang(lang: string, isSource: boolean): string {
  const raw = (lang || '').trim()
  if (!raw) return isSource ? 'auto' : 'zh'
  const lower = raw.toLowerCase()
  if (lower.startsWith('zh') || lower === 'chinese' || raw === '中文') return isSource ? targetZhPrefix(raw) : targetZhPrefix(raw)
  const short = lower.split(/[-_]/)[0]
  return short
}

function targetZhPrefix(lang: string): string {
  return /zh|chinese|中文/i.test(lang) ? 'zh-CN' : lang
}

const electronNet = (electronModule as { net?: any }).net

/** Electron 主进程用 Chromium 网络栈（自动跟随系统代理），非 Electron 环境回退到 fetch。 */
function fetchJsonOrThrow(url: string, init: RequestInit, timeoutMs = 10000): Promise<unknown> {
  if (electronNet?.request) {
    return new Promise((resolve, reject) => {
      let settled = false
      const finish = (error?: Error, value?: unknown) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(value)
      }
      const request = electronNet.request({
        url,
        method: init.method || 'GET',
        headers: (init.headers as Record<string, string>) || {}
      })
      const timer = setTimeout(() => {
        try { request.abort() } catch { /* ignore */ }
        finish(new Error('翻译服务请求超时'))
      }, timeoutMs)
      let body = ''
      request.on('data', (chunk: Buffer | string) => (body += String(chunk)))
      request.on('error', (error: Error) => finish(error))
      request.on('response', (response: any) => {
        if (response.statusCode === 429) return finish(new Error('翻译服务请求过于频繁（HTTP 429），请稍后重试'))
        if (response.statusCode === 403) return finish(new Error('翻译服务访问被拒绝（HTTP 403）'))
        if (response.statusCode !== 200) return finish(new Error(`翻译服务不可用（HTTP ${response.statusCode}）`))
        response.on('data', (chunk: Buffer | string) => (body += String(chunk)))
        response.on('end', () => {
          try { finish(undefined, JSON.parse(body)) }
          catch { finish(new Error('翻译服务返回格式异常')) }
        })
      })
      if (typeof init.body === 'string') request.write(init.body)
      request.end()
    })
  }
  return (async () => {
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    if (response.status === 429) throw new Error('翻译服务请求过于频繁（HTTP 429），请稍后重试')
    if (response.status === 403) throw new Error('翻译服务访问被拒绝（HTTP 403）')
    if (!response.ok) throw new Error(`翻译服务不可用（HTTP ${response.status}）`)
    try {
      return await response.json()
    } catch {
      throw new Error('翻译服务返回格式异常')
    }
  })()
}

// ---------- Google（免登录端点） ----------
/**
 * 公开流传的 Google 翻译免登录 tk 参数算法（非官方接口、未获 Google 授权或认可，
 * 仅作不可用时的兜底通道；不是对任何第三方插件的代码复用）。
 */
function googleTk(text: string): string {
  const b = 406644
  const b1 = 3293161072
  const rl = (a: number, chars: string): number => {
    for (let c = 0; c < chars.length - 2; c += 3) {
      const raw = chars.charAt(c + 2)
      const d = raw >= 'a' ? raw.charCodeAt(0) - 87 : Number(raw)
      const shifted = chars.charAt(c + 1) === '+' ? a >>> d : a << d
      a = chars.charAt(c) === '+' ? (a + shifted) & 4294967295 : a ^ shifted
    }
    return a
  }
  const bytes: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index)
    if (code < 128) bytes.push(code)
    else if (code < 2048) bytes.push((code >> 6) | 192, (code & 63) | 128)
    else if (code >= 55296 && code <= 56319 && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 56320 && next <= 57343) {
        code = 65536 + ((code & 1023) << 10) + (next & 1023)
        index += 1
        bytes.push((code >> 18) | 240, ((code >> 12) & 63) | 128, ((code >> 6) & 63) | 128, (code & 63) | 128)
      } else {
        bytes.push((code >> 12) | 224, ((code >> 6) & 63) | 128, (code & 63) | 128)
      }
    } else {
      bytes.push((code >> 12) | 224, ((code >> 6) & 63) | 128, (code & 63) | 128)
    }
  }
  let a = b
  for (const byte of bytes) a = rl(a + byte, '+-a^+6')
  a = rl(a, '+-3^+b+-f')
  a ^= b1
  if (a < 0) a = (a & 2147483647) + 2147483648
  a %= 1e6
  return `${a}.${a ^ b}`
}

/**
 * Google 翻译的免登录端点（非官方公开接口，按可用性依次尝试）：
 * - googleapis(gtx)：不需要 tk，全球通用且最稳定，优先；
 * - google.com(gtx + tk)：需要公开流传的 tk 参数算法，googleapis 不可达时兜底；
 * - google.cn(gtx + tk)：中国大陆可直连的镜像端点，很多翻译插件靠它工作；
 * - googleapis(chrome)：gtx 被限流时用 client=chrome 再试一次。
 * 由 Electron net.request 发起，自动跟随系统代理；全部失败才回退到其他引擎。
 */
async function translateGoogle(text: string, langpair: string): Promise<TranslationOutcome> {
  const { source, target } = parseLangpair(langpair)
  const lang = `sl=${encodeURIComponent(source === 'auto' ? 'auto' : source)}&tl=${encodeURIComponent(target)}`
  const tk = encodeURIComponent(googleTk(text))
  const encodedQuery = encodeURIComponent(text)
  const fullQuery =
    `dt=at&dt=bd&dt=ex&dt=ld&dt=md&dt=qca&dt=rw&dt=rm&dt=ss&dt=t` +
    `&source=bh&ssel=0&tsel=0&kc=1&tk=${tk}&q=${encodedQuery}`
  const endpoints = [
    { label: 'googleapis', url: `https://translate.googleapis.com/translate_a/single?client=gtx&${lang}&hl=en&dt=t&q=${encodedQuery}` },
    {
      label: 'google.com',
      url: `https://translate.google.com/translate_a/single?client=gtx&${lang}&hl=en&${fullQuery}`
    },
    {
      label: 'google.cn',
      url: `https://translate.google.cn/translate_a/single?client=gtx&${lang}&hl=en&${fullQuery}`
    },
    {
      label: 'googleapis(chrome)',
      url: `https://translate.googleapis.com/translate_a/single?client=chrome&${lang}&hl=en&dt=t&q=${encodedQuery}`
    }
  ]
  const errors: string[] = []
  for (const endpoint of endpoints) {
    try {
      const data = await fetchJsonOrThrow(
        endpoint.url,
        { headers: { Accept: 'application/json', 'User-Agent': 'Mozilla/5.0' } },
        6000
      ) as unknown[][]
      if (!Array.isArray(data) || !Array.isArray(data[0])) throw new Error('翻译服务未返回有效译文')
      const translated = (data[0] as unknown[][])
        .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
        .join('')
        .trim()
      if (!translated) throw new Error('翻译服务未返回有效译文')
      return { translatedText: translated, source: 'Google', engine: 'google' }
    } catch (error) {
      errors.push(`${endpoint.label}: ${(error as Error).message}`)
    }
  }
  throw new Error(errors.join('；'))
}

// ---------- Bing（免登录网页接口） ----------
/**
 * Bing 翻译网页版（bing.com/translator）的免 Key 接口：
 * - 先 GET 页面拿到 ig / IID / AbusePrevention 的 key 与 token（同时获得会话 Cookie）；
 * - 再 POST /ttranslatev3 获取译文，单次上限约 1000 字符；
 * - 走 Node 原生 fetch 直连（Bing 国内可直连，不经过系统代理，避免部分代理出口 IP 被风控返回 403）；
 * - 页面参数缓存 5 分钟，请求失败时立即刷新参数重试一次。
 */
const BING_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const BING_SESSION_TTL_MS = 5 * 60 * 1000

type BingSession = {
  origin: string
  ig: string
  iid: string
  key: string
  token: string
  cookie: string
  referer: string
  expiresAt: number
}

let bingSession: BingSession | null = null
let bingSessionTask: Promise<BingSession> | null = null

async function fetchBingSession(): Promise<BingSession> {
  const response = await fetch('https://www.bing.com/translator', {
    headers: {
      'User-Agent': BING_USER_AGENT,
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      Accept: 'text/html,application/xhtml+xml'
    },
    redirect: 'follow',
    signal: AbortSignal.timeout(8000)
  })
  if (!response.ok) throw new Error(`Bing 翻译页面不可用（HTTP ${response.status}）`)
  const html = await response.text()
  const ig = html.match(/"ig":"(.*?)"/)?.[1] ?? ''
  const iidMatches = [...html.matchAll(/data-iid="(.*?)"/g)]
  const iid = iidMatches[iidMatches.length - 1]?.[1] ?? ''
  const helper = html.match(/params_AbusePreventionHelper\s*=\s*\[(.*?),"(.*?)",/)
  if (!ig || !iid || !helper) throw new Error('Bing 翻译页面参数解析失败')
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  const cookie = cookies
    .map((item) => item.split(';')[0])
    .filter(Boolean)
    .join('; ')
  return {
    origin: new URL(response.url).origin,
    ig,
    iid,
    key: helper[1],
    token: helper[2],
    cookie,
    referer: response.url,
    expiresAt: Date.now() + BING_SESSION_TTL_MS
  }
}

async function getBingSession(force = false): Promise<BingSession> {
  if (!force && bingSession && bingSession.expiresAt > Date.now()) return bingSession
  if (!force && bingSessionTask) return bingSessionTask
  const task = fetchBingSession()
    .then((session) => {
      bingSession = session
      return session
    })
    .finally(() => {
      if (bingSessionTask === task) bingSessionTask = null
    })
  bingSessionTask = task
  return task
}

function bingTargetLang(target: string): string {
  const lower = target.toLowerCase()
  if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-hans') return 'zh-Hans'
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') return 'zh-Hant'
  return target
}

async function translateBingPiece(text: string, langpair: string): Promise<string> {
  const { source, target } = parseLangpair(langpair)
  const fromLang = source === 'auto' ? 'auto-detect' : source
  const to = bingTargetLang(target)
  const errors: string[] = []
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const session = await getBingSession(attempt > 0)
      const body = new URLSearchParams({
        fromLang,
        to,
        text: text.slice(0, 1000),
        token: session.token,
        key: session.key
      })
      const response = await fetch(
        `${session.origin}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(session.iid)}`,
        {
          method: 'POST',
          headers: {
            'User-Agent': BING_USER_AGENT,
            'Content-Type': 'application/x-www-form-urlencoded',
            Cookie: session.cookie,
            Referer: session.referer,
            Origin: session.origin,
            Accept: '*/*',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
          },
          body: body.toString(),
          signal: AbortSignal.timeout(8000)
        }
      )
      if (response.status === 429) throw new Error('翻译服务请求过于频繁（HTTP 429），请稍后重试')
      if (!response.ok) throw new Error(`Bing 翻译不可用（HTTP ${response.status}）`)
      const data = (await response.json()) as Array<{ translations?: Array<{ text?: string }> }>
      const translated = data?.[0]?.translations?.[0]?.text?.trim() ?? ''
      if (!translated) throw new Error('翻译服务未返回有效译文')
      return translated
    } catch (error) {
      errors.push((error as Error).message)
      // 会话失效 / 风控时刷新页面参数再试一次
      bingSession = null
    }
  }
  throw new Error(errors.join('；') || 'Bing 翻译失败')
}

async function translateBing(text: string, langpair: string): Promise<TranslationOutcome> {
  const pieces = text.length > 1000 ? splitTextForTranslation(text, 900) : [text]
  const parts: string[] = []
  for (const piece of pieces) parts.push(await translateBingPiece(piece, langpair))
  return { translatedText: joinTranslatedParts(parts, langpair), source: 'Bing', engine: 'bing' }
}

// ---------- Azure AI Translator（官方 Bing 翻译通道，需要订阅密钥） ----------
function azureTargetLang(target: string): string {
  const lower = target.toLowerCase()
  if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-hans') return 'zh-Hans'
  if (lower === 'zh-tw' || lower === 'zh-hk' || lower === 'zh-hant') return 'zh-Hant'
  return target
}

async function translateAzure(
  text: string,
  langpair: string,
  config: TranslationConfig
): Promise<TranslationOutcome> {
  const key = (config.azureKey || '').trim()
  if (!key) throw new Error('未配置 Azure 翻译密钥')
  const region = (config.azureRegion || '').trim()
  const { source, target } = parseLangpair(langpair)
  const params = new URLSearchParams({ 'api-version': '3.0', to: azureTargetLang(target) })
  if (source !== 'auto') params.set('from', source)
  const headers: Record<string, string> = {
    'Ocp-Apim-Subscription-Key': key,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  }
  // 区域资源必须带区域请求头；全球资源（Global）可不填。
  if (region) headers['Ocp-Apim-Subscription-Region'] = region
  const data = await fetchJsonOrThrow(
    `https://api.cognitive.microsofttranslator.com/translate?${params.toString()}`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify([{ Text: text }])
    }
  ) as Array<{ translations?: Array<{ text?: string }> }>
  const translated =
    (Array.isArray(data) ? data[0]?.translations?.[0]?.text?.trim() ?? '' : '') || ''
  if (!translated) throw new Error('翻译服务未返回有效译文')
  return { translatedText: translated, source: 'Azure 翻译', engine: 'azure' }
}

// ---------- MyMemory ----------
/**
 * MyMemory 对带换行/多行的输入会按片段重复拼出译文（如整句译文后再追加半句），
 * 因此发送前先把所有换行折叠成空格，按单段文本请求。
 */
function normalizeMyMemoryQuery(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

async function translateMyMemory(text: string, langpair: string): Promise<TranslationOutcome> {
  const query = normalizeMyMemoryQuery(text)
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(query)}&langpair=${encodeURIComponent(langpair)}`
  const data = await fetchJsonOrThrow(url, {
    headers: { Accept: 'application/json' }
  }) as { responseData?: { translatedText?: string } }
  const translated = typeof data?.responseData?.translatedText === 'string'
    ? data.responseData.translatedText.trim()
    : ''
  // MyMemory 配额耗尽时仍返回 HTTP 200，但译文位置是一段 WARNING，必须当作失败处理，
  // 否则会把配额提示当成译文展示给用户（也是此前“翻译质量不好/乱码”的来源之一）。
  if (!translated || /MYMEMORY WARNING|QUERY LENGTH LIMIT|QUOTA/i.test(translated)) {
    throw new Error('MyMemory 免费配额已用完或请求被拒绝')
  }
  return { translatedText: translated, source: 'MyMemory', engine: 'mymemory' }
}

// ---------- DeepL ----------
async function translateDeepL(text: string, langpair: string, config: TranslationConfig): Promise<TranslationOutcome> {
  const apiKey = (config.deeplApiKey || '').trim()
  if (!apiKey) throw new Error('未配置 DeepL API Key')
  const { source, target } = parseLangpair(langpair)
  const base = config.deeplPro
    ? 'https://api.deepl.com/v2/translate'
    : 'https://api-free.deepl.com/v2/translate'
  const body = new URLSearchParams()
  body.append('text', text)
  body.append('target_lang', target === 'zh-CN' ? 'ZH' : target.toUpperCase())
  if (source !== 'auto') body.append('source_lang', source.toUpperCase())
  const data = await fetchJsonOrThrow(base, {
    method: 'POST',
    headers: {
      Authorization: `DeepL-Auth-Key ${apiKey}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body
  }) as { translations?: Array<{ text?: string }> }
  const translated = data?.translations?.[0]?.text?.trim() ?? ''
  if (!translated) throw new Error('翻译服务未返回有效译文')
  return { translatedText: translated, source: 'DeepL', engine: 'deepl' }
}

// ---------- 百度翻译 ----------
function md5Hex(input: string): string {
  // 轻量 MD5（百度签名需要），无外部依赖。
  const msg = utf8Bytes(input)
  const s = buildShiftTable()
  const K = buildKTable()
  let a = 0x67452301
  let b = 0xefcdab89
  let c = 0x98badcfe
  let d = 0x10325476
  const padded = padMessage(msg)
  for (let i = 0; i < padded.length; i += 64) {
    const M = new Int32Array(16)
    for (let j = 0; j < 16; j += 1) {
      M[j] = (padded[i + j * 4]) | (padded[i + j * 4 + 1] << 8) | (padded[i + j * 4 + 2] << 16) | (padded[i + j * 4 + 3] << 24)
    }
    let A = a; let B = b; let C = c; let D = d
    for (let j = 0; j < 64; j += 1) {
      let F = 0; let g = 0
      if (j < 16) { F = (B & C) | (~B & D); g = j }
      else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) % 16 }
      else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) % 16 }
      else { F = C ^ (B | ~D); g = (7 * j) % 16 }
      const tmp = D
      D = C
      C = B
      B = (B + leftRotate((A + F + K[j] + M[g]) | 0, s[j])) | 0
      A = tmp
    }
    a = (a + A) | 0; b = (b + B) | 0; c = (c + C) | 0; d = (d + D) | 0
  }
  return [a, b, c, d].map((v) => bytesToHexLE(v)).join('')
}

function utf8Bytes(s: string): number[] {
  const out: number[] = []
  for (let i = 0; i < s.length; i += 1) {
    let c = s.charCodeAt(i)
    if (c < 0x80) out.push(c)
    else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)) }
    else if (c < 0xd800 || c >= 0xe000) { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)) }
    else {
      i += 1
      const c2 = 0x10000 + (((c & 0x3ff) << 10) | (s.charCodeAt(i) & 0x3ff))
      out.push(0xf0 | (c2 >> 18), 0x80 | ((c2 >> 12) & 0x3f), 0x80 | ((c2 >> 6) & 0x3f), 0x80 | (c2 & 0x3f))
    }
  }
  return out
}

function padMessage(msg: number[]): number[] {
  const l = msg.length
  const bitLen = l * 8
  const out = msg.slice()
  out.push(0x80)
  while (out.length % 64 !== 56) out.push(0)
  // 追加 64 位小端长度
  for (let i = 0; i < 4; i += 1) out.push((bitLen >>> (8 * i)) & 0xff)
  for (let i = 0; i < 4; i += 1) out.push(Math.floor(bitLen / 0x100000000) >>> (8 * i) & 0xff)
  return out
}

function buildKTable(): number[] {
  const K: number[] = []
  for (let i = 0; i < 64; i += 1) {
    K.push(Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) | 0)
  }
  return K
}

function leftRotate(x: number, c: number): number {
  return (x << c) | (x >>> (32 - c))
}

function bytesToHexLE(v: number): string {
  return [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function buildShiftTable(): number[] {
  const s: number[] = []
  for (let i = 0; i < 16; i += 1) s.push([7, 12, 17, 22][i % 4])
  for (let i = 0; i < 16; i += 1) s.push([5, 9, 14, 20][i % 4])
  for (let i = 0; i < 16; i += 1) s.push([4, 11, 16, 23][i % 4])
  for (let i = 0; i < 16; i += 1) s.push([6, 10, 15, 21][i % 4])
  return s
}

async function translateBaidu(text: string, langpair: string, config: TranslationConfig): Promise<TranslationOutcome> {
  const appid = (config.baiduAppId || '').trim()
  const secret = (config.baiduSecret || '').trim()
  if (!appid || !secret) throw new Error('未配置百度翻译 AppID/密钥')
  const { source, target } = parseLangpair(langpair)
  const from = source === 'auto' ? 'auto' : source
  const to = target.toLowerCase().startsWith('zh') ? 'zh' : target
  const salt = String(Date.now())
  const sign = md5Hex(appid + text + salt + secret)
  const body = new URLSearchParams({ q: text, from, to, appid, salt, sign })
  const data = await fetchJsonOrThrow('https://fanyi-api.baidu.com/api/trans/vip/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  }) as { trans_result?: Array<{ dst?: string }>; error_code?: string; error_msg?: string }
  if (data?.error_code && data.error_code !== '52000') {
    throw new Error(`百度翻译错误 ${data.error_code}：${data.error_msg ?? ''}`)
  }
  const translated = data?.trans_result
    ?.map((item) => item.dst ?? '')
    .join('\n')
    .trim() ?? ''
  if (!translated) throw new Error('翻译服务未返回有效译文')
  return { translatedText: translated, source: '百度翻译', engine: 'baidu' }
}

// ---------- 有道智云 ----------
async function translateYoudao(text: string, langpair: string, config: TranslationConfig): Promise<TranslationOutcome> {
  const appId = (config.youdaoAppId || '').trim()
  const secret = (config.youdaoSecret || '').trim()
  if (!appId || !secret) throw new Error('未配置有道应用 ID/密钥')
  const { source, target } = parseLangpair(langpair)
  const from = source === 'auto' ? 'auto' : source
  const to = target.toLowerCase().startsWith('zh') ? 'zh-CHS' : target
  const salt = String(Date.now())
  const curtime = String(Math.floor(Date.now() / 1000))
  const truncate = (s: string): string => {
    const len = s.length
    return len <= 20 ? s : s.slice(0, 10) + len + s.slice(len - 10)
  }
  const sign = md5Hex(appId + truncate(text) + salt + curtime + secret)
  const body = new URLSearchParams({
    q: text,
    from,
    to,
    appKey: appId,
    salt,
    sign,
    signType: 'v3',
    curtime
  })
  const data = await fetchJsonOrThrow('https://openapi.youdao.com/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  }) as { translation?: string[]; errorCode?: string }
  if (data?.errorCode && data.errorCode !== '0') throw new Error(`有道翻译错误 ${data.errorCode}`)
  const translated = (data?.translation ?? []).join('\n').trim()
  if (!translated) throw new Error('翻译服务未返回有效译文')
  return { translatedText: translated, source: '有道翻译', engine: 'youdao' }
}

// ---------- AI 兼容接口 ----------
async function translateAi(text: string, langpair: string, config: TranslationConfig): Promise<TranslationOutcome> {
  const ai = config.ai
  const cliRuntime = ai?.runtime === 'codex' || ai?.runtime === 'claude' ? ai.runtime : undefined
  if (!ai) throw new Error('未配置 AI 翻译接口')
  if (!cliRuntime && (!ai.baseURL || !ai.apiKey || !ai.model)) throw new Error('未配置 AI 翻译接口')
  const { source, target } = parseLangpair(langpair)
  const systemPrompt = `你是学术标题翻译助手。把用户输入的文献标题从 ${source === 'auto' ? '源语言' : source} 翻译为 ${target}，只输出译文，不要解释、不要加引号。保持学术术语准确，不增删信息。`
  if (cliRuntime) {
    const translated = (
      await runCliCompletion({
        runtime: cliRuntime,
        model: ai.model,
        system: systemPrompt,
        prompt: text,
        timeoutMs: 45000
      })
    ).trim()
    if (!translated) throw new Error('翻译服务未返回有效译文')
    return { translatedText: translated, source: 'AI', engine: 'ai' }
  }
  const baseURL = ai.baseURL.trim().replace(/\/+$/, '')
  const body = {
    model: ai.model.trim(),
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: text }
    ],
    temperature: 0.2
  }
  const data = await fetchJsonOrThrow(`${baseURL}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ai.apiKey}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(body)
  }, 15000) as { choices?: Array<{ message?: { content?: string } }> }
  const translated = data?.choices?.[0]?.message?.content?.trim() ?? ''
  if (!translated) throw new Error('翻译服务未返回有效译文')
  return { translatedText: translated, source: 'AI', engine: 'ai' }
}

type EngineRunner = (text: string, langpair: string, config: TranslationConfig) => Promise<TranslationOutcome>

const ENGINE_RUNNERS: Record<TranslationEngineId, EngineRunner> = {
  google: translateGoogle,
  bing: translateBing,
  azure: translateAzure,
  mymemory: translateMyMemory,
  deepl: translateDeepL,
  baidu: translateBaidu,
  youdao: translateYoudao,
  ai: translateAi
}

export const TRANSLATION_ENGINE_LABELS: Record<TranslationEngineId, string> = {
  google: 'Google 翻译',
  bing: 'Bing 翻译',
  azure: 'Azure 翻译（官方 Bing）',
  mymemory: 'MyMemory',
  deepl: 'DeepL',
  baidu: '百度翻译',
  youdao: '有道智云',
  ai: 'AI 翻译'
}

/**
 * 引擎熔断：不可达 / 超时 / 被限流后冷却一段时间，后续请求直接跳过该引擎，
 * 避免每次翻译都先等 Google 超时再回退到可用引擎。
 * 429 用更短的熔断窗口（而不是完全不熔断），既能退避限流端点，又能在恢复后快速重试。
 */
const ENGINE_COOLDOWN_MS = 30_000
const RATE_LIMIT_COOLDOWN_MS = 15_000
const RATE_LIMIT_BACKOFF_MS = 400
const engineCooldownUntil = new Map<TranslationEngineId, number>()

function isRateLimitError(message: string): boolean {
  return /429|频繁|too many|rate.?limit/i.test(message)
}

function isEngineCoolingDown(engineId: TranslationEngineId): boolean {
  const until = engineCooldownUntil.get(engineId)
  if (!until) return false
  if (until <= Date.now()) {
    engineCooldownUntil.delete(engineId)
    return false
  }
  return true
}

function markEngineFailure(engineId: TranslationEngineId, message: string): void {
  // 未配置密钥属于配置问题，不熔断（用户可能马上补上 Key）。
  if (/未配置|密钥/.test(message)) return
  const delay = isRateLimitError(message) ? RATE_LIMIT_COOLDOWN_MS : ENGINE_COOLDOWN_MS
  engineCooldownUntil.set(engineId, Date.now() + delay)
}

function orderWithHealth(order: TranslationEngineId[]): TranslationEngineId[] {
  // 全部熔断时返回空列表：真正跳过限流/不可达端点，而不是每次都重新打爆一遍。
  return order.filter((id) => !isEngineCoolingDown(id))
}

const ENGINE_CHAR_LIMIT = 450

/** 引擎单次请求有长度上限：按段落 / 句子切成不超过 limit 字符的片段。 */
export function splitTextForTranslation(text: string, limit = ENGINE_CHAR_LIMIT): string[] {
  const trimmed = String(text ?? '').trim()
  if (!trimmed) return []
  if (trimmed.length <= limit) return [trimmed]
  const out: string[] = []
  const pushPiece = (piece: string) => {
    const value = piece.trim()
    if (value) out.push(value)
  }
  for (const paragraph of trimmed.replace(/\r\n?/g, '\n').split(/\n+/)) {
    const para = paragraph.trim()
    if (!para) continue
    if (para.length <= limit) {
      pushPiece(para)
      continue
    }
    const sentences = para.split(/(?<=[.!?。！？；;])\s*/)
    let current = ''
    const flush = () => {
      pushPiece(current)
      current = ''
    }
    for (const sentence of sentences) {
      if (sentence.length > limit) {
        flush()
        for (let start = 0; start < sentence.length; start += limit) {
          out.push(sentence.slice(start, start + limit))
        }
        continue
      }
      const joiner =
        current && /[A-Za-z0-9]$/.test(current) && /^[A-Za-z0-9]/.test(sentence) ? ' ' : ''
      if (current && current.length + joiner.length + sentence.length > limit) flush()
      current = current ? `${current}${joiner}${sentence}` : sentence
    }
    flush()
  }
  return out.length > 0 ? out : [trimmed.slice(0, limit)]
}

function joinTranslatedParts(parts: string[], langpair: string): string {
  const target = parseLangpair(langpair).target || ''
  return parts.filter(Boolean).join(/^zh/i.test(target) ? '' : ' ')
}

async function translateChunk(
  text: string,
  langpair: string,
  config?: TranslationConfig
): Promise<TranslationOutcome> {
  const trimmed = (text ?? '').trim()
  if (!trimmed) throw new Error('翻译内容为空。')
  const order = orderWithHealth(buildEngineOrder(config))
  if (order.length === 0) {
    throw new Error('所有翻译引擎均处于冷却中，请稍后重试')
  }
  const errors: string[] = []
  const rateLimited: TranslationEngineId[] = []

  for (const engineId of order) {
    const runner = ENGINE_RUNNERS[engineId]
    if (!runner) continue
    try {
      const result = await runner(trimmed, langpair, config ?? {})
      if (result.translatedText) {
        engineCooldownUntil.delete(engineId)
        return result
      }
    } catch (error) {
      const message = (error as Error).message || '翻译失败'
      errors.push(`${engineId}: ${message}`)
      if (isRateLimitError(message)) rateLimited.push(engineId)
      markEngineFailure(engineId, message)
    }
  }

  // 429 是瞬时限流：短暂退避后对限流引擎再试一次，避免直接落到降级。
  if (rateLimited.length > 0) {
    await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_BACKOFF_MS))
    for (const engineId of rateLimited) {
      const runner = ENGINE_RUNNERS[engineId]
      try {
        const result = await runner(trimmed, langpair, config ?? {})
        if (result.translatedText) {
          engineCooldownUntil.delete(engineId)
          return result
        }
      } catch (error) {
        errors.push(`${engineId}(retry): ${(error as Error).message || '翻译失败'}`)
      }
    }
  }
  throw new Error(`所有翻译引擎均失败：${errors.join('；')}`)
}

/**
 * 按配置顺序依次尝试翻译引擎，返回第一个成功的结果。
 * 超过单次长度上限时自动分块翻译并合并，不再截断后半段。
 */
/** 跨页 / 跨批次的相同文本只请求一次，避免并发页面重复翻译。 */
const inflightChunks = new Map<string, Promise<TranslationOutcome>>()

function translateChunkDeduped(
  text: string,
  langpair: string,
  config?: TranslationConfig
): Promise<TranslationOutcome> {
  const key = `${langpair}\u0000${text}`
  const existing = inflightChunks.get(key)
  if (existing) return existing
  const task = translateChunk(text, langpair, config).finally(() => {
    if (inflightChunks.get(key) === task) inflightChunks.delete(key)
  })
  inflightChunks.set(key, task)
  return task
}

type CachedTranslation = { outcome: TranslationOutcome; expiresAt: number }

/** 成功结果缓存较久，失败（降级）结果只缓存很短时间，便于网络恢复后自动重试。 */
const POSITIVE_CACHE_TTL_MS = 6 * 60 * 60 * 1000
const NEGATIVE_CACHE_TTL_MS = 30 * 1000
const TRANSLATION_CACHE_LIMIT = 600
const translationCache = new Map<string, CachedTranslation>()
const inflightTitles = new Map<string, Promise<TranslationOutcome>>()

function translationCacheKey(langpair: string, text: string): string {
  return `${langpair}\u0000${text}`
}

function readTranslationCache(key: string): TranslationOutcome | undefined {
  const entry = translationCache.get(key)
  if (!entry) return undefined
  if (entry.expiresAt <= Date.now()) {
    translationCache.delete(key)
    return undefined
  }
  return entry.outcome
}

function writeTranslationCache(key: string, outcome: TranslationOutcome, success: boolean): void {
  const expiresAt = Date.now() + (success ? POSITIVE_CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS)
  translationCache.set(key, { outcome, expiresAt })
  if (translationCache.size > TRANSLATION_CACHE_LIMIT) {
    const oldest = translationCache.keys().next().value
    if (oldest !== undefined) translationCache.delete(oldest)
  }
}

/**
 * 标题 / 划词翻译入口：
 * - 命中缓存直接返回；并发相同文本只请求一次；
 * - 所有引擎失败时返回「原文 + 明确来源提示」而不是抛错，UI 不会显示红色异常；
 * - 绝不伪造译文：降级时 translatedText 恒为原文。
 */
export async function translateText(
  text: string,
  langpair: string,
  config?: TranslationConfig
): Promise<TranslationOutcome> {
  const trimmed = (text ?? '').trim()
  if (!trimmed) {
    return {
      translatedText: '',
      source: TRANSLATION_UNAVAILABLE_SOURCE,
      engine: 'none',
      degraded: true,
      reason: '翻译内容为空'
    }
  }
  const key = translationCacheKey(langpair, trimmed)
  const cached = readTranslationCache(key)
  if (cached) return cached
  const inflight = inflightTitles.get(key)
  if (inflight) return inflight

  const task = (async (): Promise<TranslationOutcome> => {
    try {
      const chunks = splitTextForTranslation(trimmed)
      const parts: TranslationOutcome[] = []
      for (const chunk of chunks) {
        parts.push(await translateChunkDeduped(chunk, langpair, config))
      }
      const first = parts[0]
      const outcome: TranslationOutcome = {
        translatedText: joinTranslatedParts(parts.map((part) => part.translatedText), langpair),
        source: first.source,
        engine: first.engine
      }
      writeTranslationCache(key, outcome, true)
      return outcome
    } catch (error) {
      const reason = (error as Error).message || '翻译失败'
      const fallback: TranslationOutcome = {
        translatedText: trimmed,
        source: TRANSLATION_UNAVAILABLE_SOURCE,
        engine: 'none',
        degraded: true,
        reason
      }
      writeTranslationCache(key, fallback, false)
      return fallback
    }
  })()
  inflightTitles.set(key, task)
  void task.finally(() => {
    if (inflightTitles.get(key) === task) inflightTitles.delete(key)
  })
  return task
}

export type BatchTranslationItem = {
  translatedText: string
  error?: string
}

export type BatchTranslationResult = {
  items: BatchTranslationItem[]
  source: string
  langpair: string
}

const BATCH_CONCURRENCY = 8
/** MyMemory 免费端点单请求上限 500 字符，留一点余量。 */
const BATCH_QUERY_LIMIT = 480
/** 批量分隔符：MyMemory 会原样保留这个大写标记，便于拆回逐段译文。 */
const BATCH_SPLIT_TOKEN = 'CWBREAKFLAG'
const BATCH_SPLIT_RE = /CWBREAKFLAG/g

type BatchGroup = { chunks: string[]; text: string }

function groupChunksForBatch(chunks: string[]): BatchGroup[] {
  const groups: BatchGroup[] = []
  let current: BatchGroup | null = null
  for (const chunk of chunks) {
    if (!current) {
      current = { chunks: [chunk], text: chunk }
      continue
    }
    const combined = `${current.text}${BATCH_SPLIT_TOKEN} ${chunk}`
    if (combined.length <= BATCH_QUERY_LIMIT) {
      current.chunks.push(chunk)
      current.text = combined
    } else {
      groups.push(current)
      current = { chunks: [chunk], text: chunk }
    }
  }
  if (current) groups.push(current)
  return groups
}

async function translateBatchGroup(
  group: BatchGroup,
  langpair: string,
  config?: TranslationConfig
): Promise<{ results: Map<string, string | { error: string }>; source: string }> {
  const result = new Map<string, string | { error: string }>()
  let groupSource = ''
  try {
    let outcome: TranslationOutcome
    try {
      outcome = await translateChunkDeduped(group.text, langpair, config)
    } catch (error) {
      if (!/429|频繁/.test((error as Error).message || '')) throw error
      await new Promise((resolve) => setTimeout(resolve, 900))
      outcome = await translateChunkDeduped(group.text, langpair, config)
    }
    const pieces = outcome.translatedText.split(BATCH_SPLIT_RE).map((piece) => piece.trim())
    if (pieces.length === group.chunks.length && pieces.every(Boolean)) {
      group.chunks.forEach((chunk, index) => result.set(chunk, pieces[index]))
      return { results: result, source: outcome.source }
    }
    // 分隔符被引擎改写 / 漏掉时，退回逐条翻译，保证段落与译文一一对应
  } catch {
    // 批量失败也退回逐条，避免一段失败影响整页
  }
  await Promise.all(
    group.chunks.map(async (chunk) => {
      try {
        const outcome = await translateChunkDeduped(chunk, langpair, config)
        result.set(chunk, outcome.translatedText)
        groupSource = groupSource || outcome.source
      } catch (error) {
        result.set(chunk, { error: (error as Error).message || '翻译失败' })
      }
    })
  )
  return { results: result, source: groupSource }
}

/**
 * 批量翻译（全文对照翻译用）：
 * - 相同段落跨页只翻一次；短段落合并进一个请求（MyMemory 500 字上限内）；
 * - 并发处理多个请求，段落级失败互不影响；
 * - 返回顺序与传入 texts 一一对应。
 */
export async function translateTexts(
  texts: string[],
  langpair: string,
  config?: TranslationConfig
): Promise<BatchTranslationResult> {
  const list = Array.isArray(texts)
    ? texts.map((item) => (typeof item === 'string' ? item : ''))
    : []
  const perTextChunks = list.map((text) => splitTextForTranslation(text))
  const uniqueChunks: string[] = []
  const seen = new Set<string>()
  for (const chunks of perTextChunks) {
    for (const chunk of chunks) {
      if (!seen.has(chunk)) {
        seen.add(chunk)
        uniqueChunks.push(chunk)
      }
    }
  }

  const groups = groupChunksForBatch(uniqueChunks)
  const translatedByChunk = new Map<string, string | { error: string }>()
  let cursor = 0
  let source = ''
  const worker = async () => {
    while (true) {
      const group = groups[cursor]
      cursor += 1
      if (!group) return
      const { results, source: groupSource } = await translateBatchGroup(group, langpair, config)
      for (const [chunk, value] of results) translatedByChunk.set(chunk, value)
      if (!source && groupSource) source = groupSource
    }
  }
  const workerCount = Math.min(BATCH_CONCURRENCY, Math.max(1, groups.length))
  await Promise.all(Array.from({ length: workerCount }, () => worker()))

  const items: BatchTranslationItem[] = perTextChunks.map((chunks) => {
    if (chunks.length === 0) return { translatedText: '', error: '翻译内容为空。' }
    const parts: string[] = []
    let error = ''
    for (const chunk of chunks) {
      const value = translatedByChunk.get(chunk)
      if (typeof value === 'string' && value) parts.push(value)
      else if (!error) error = (value && typeof value === 'object' ? value.error : '') || '翻译服务未返回有效译文'
    }
    if (parts.length === 0) return { translatedText: '', error: error || '翻译服务未返回有效译文' }
    const joined = joinTranslatedParts(parts, langpair)
    return error ? { translatedText: joined, error } : { translatedText: joined }
  })
  return { items, source: source || '翻译服务', langpair }
}
