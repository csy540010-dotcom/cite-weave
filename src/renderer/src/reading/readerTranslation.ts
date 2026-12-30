/**
 * 阅读器翻译（选中文字翻译 + 全文翻译）：
 * - 复用「设置 → 翻译」中的引擎顺序与密钥，以及 AI 配置；
 * - 主进程翻译接口避免渲染层 CORS，失败时返回明确错误，绝不伪造译文；
 * - 相同原文/语言只翻译一次（内存缓存），全文翻译按段切块控制长度与并发。
 */
import {
  loadTranslationSettings,
  readAiConfigForTranslation,
  translationEngineOrder
} from '../settings/translationConfig'
import type { TermEntry, TerminologyMode } from '../../../shared/terminologyTypes'

export type ReaderTranslationTarget = 'zh' | 'en'

export type ReaderTranslationOutcome = {
  translatedText: string
  source: string
}

export function looksMostlyChinese(text: string): boolean {
  const sample = text.slice(0, 600)
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latin = (sample.match(/[A-Za-z]/g) ?? []).length
  return cjk > 0 && cjk * 2 >= latin
}

/** 选中文字翻译的默认目标语言：中文译英文，其余译中文。 */
export function resolveSelectionTarget(text: string): ReaderTranslationTarget {
  return looksMostlyChinese(text) ? 'en' : 'zh'
}

export function langpairForTarget(target: ReaderTranslationTarget): string {
  return target === 'zh' ? 'en|zh-CN' : 'zh-CN|en'
}

const translationCache = new Map<string, ReaderTranslationOutcome>()
const MAX_CACHE_ENTRIES = 240
/** 译文缓存持久化：重启应用后再次打开同一批注 / 同段选区无需重新请求翻译。 */
const TRANSLATION_CACHE_STORAGE_KEY = 'cw.readerTranslationCache.v1'
const MAX_PERSISTED_ENTRIES = 160
let translationCacheHydrated = false
let persistTimer: ReturnType<typeof setTimeout> | null = null

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && !!localStorage
  } catch {
    return false
  }
}

function hydrateTranslationCache(): void {
  if (translationCacheHydrated) return
  translationCacheHydrated = true
  if (!hasLocalStorage()) return
  try {
    const raw = localStorage.getItem(TRANSLATION_CACHE_STORAGE_KEY)
    if (!raw) return
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const [key, value] = entry as [unknown, unknown]
      if (typeof key !== 'string' || !key) continue
      if (!value || typeof value !== 'object') continue
      const outcome = value as Partial<ReaderTranslationOutcome>
      if (typeof outcome.translatedText !== 'string' || !outcome.translatedText) continue
      if (typeof outcome.source !== 'string') continue
      if (translationCache.size >= MAX_CACHE_ENTRIES) break
      translationCache.set(key, { translatedText: outcome.translatedText, source: outcome.source })
    }
  } catch {
    /* 本地存储不可用或内容损坏时忽略，使用空缓存 */
  }
}

function persistTranslationCacheNow(): void {
  if (!hasLocalStorage()) return
  try {
    const entries = [...translationCache.entries()].slice(-MAX_PERSISTED_ENTRIES)
    localStorage.setItem(TRANSLATION_CACHE_STORAGE_KEY, JSON.stringify(entries))
  } catch {
    /* 存储配额不足等情况下放弃持久化，不影响本次译文显示 */
  }
}

function schedulePersistTranslationCache(): void {
  if (!hasLocalStorage()) return
  if (persistTimer !== null) return
  persistTimer = globalThis.setTimeout(() => {
    persistTimer = null
    persistTranslationCacheNow()
  }, 400)
}

function cacheTranslation(key: string, value: ReaderTranslationOutcome): void {
  if (translationCache.has(key)) translationCache.delete(key)
  if (translationCache.size >= MAX_CACHE_ENTRIES) {
    const first = translationCache.keys().next().value
    if (first !== undefined) translationCache.delete(first)
  }
  translationCache.set(key, value)
  schedulePersistTranslationCache()
}

// 模块首次加载时恢复上次运行持久化的译文缓存
hydrateTranslationCache()

function translationCacheKey(text: string, target: ReaderTranslationTarget): string {
  return `${langpairForTarget(target)}\u0000${flattenSourceText(text.trim())}`
}

/**
 * 只查缓存、不发起请求：用于批注等场景复用已翻译过的原文，避免重复调用翻译服务。
 */
export function peekReaderTranslation(
  text: string,
  target: ReaderTranslationTarget
): ReaderTranslationOutcome | null {
  const input = flattenSourceText(text.trim())
  if (!input) return null
  return translationCache.get(translationCacheKey(input, target)) ?? null
}

/**
 * 记录已经拿到的译文（例如全文对照翻译的段落译文）：
 * 之后同一段原文再被划词 / 写入批注时可直接复用缓存，不再重复请求翻译服务。
 */
export function rememberReaderTranslation(
  text: string,
  target: ReaderTranslationTarget,
  outcome: ReaderTranslationOutcome
): void {
  const input = flattenSourceText(text.trim())
  const translatedText = outcome.translatedText?.trim()
  if (!input || !translatedText) return
  cacheTranslation(translationCacheKey(input, target), {
    translatedText,
    source: outcome.source || '全文对照翻译'
  })
}

const LATIN_WORD = /[A-Za-z0-9]/

function isLatinWord(char: string): boolean {
  return LATIN_WORD.test(char)
}

/** 清理中英文混排的多余空格与标点前空格。 */
function tidyTranslatedSpacing(text: string): string {
  let out = text.replace(/[ \t]{2,}/g, ' ')
  // 去掉中文标点前的空格
  out = out.replace(/[ \t]+([，。！？：；、）】》」』…—])/g, '$1')
  // 去掉中文开引号/括号后的空格
  out = out.replace(/([（【《「『])[ \t]+/g, '$1')
  // 中英文之间补一个空格（只补一次，避免叠加）
  out = out.replace(/([\u3400-\u9fff])([A-Za-z0-9])/g, '$1 $2')
  out = out.replace(/([A-Za-z0-9])([\u3400-\u9fff])/g, '$1 $2')
  // 上面补空格后可能又把空格推到了中文标点前，再收一次
  out = out.replace(/[ \t]+([，。！？：；、）】》」』…—])/g, '$1')
  return out.trim()
}

/**
 * 译文排版：翻译引擎返回的文本常带硬换行、重复空格和中英混排问题，
 * 这里统一整理成可直接阅读的段落（保留段落分隔，合并被换行拆断的句子）。
 */
export function formatTranslatedText(raw: string): string {
  if (!raw) return ''
  const normalized = raw
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
  const blocks = normalized.split(/\n{2,}/)
  const formatted: string[] = []
  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .filter(Boolean)
    if (lines.length === 0) continue
    let merged = lines[0]
    for (let i = 1; i < lines.length; i += 1) {
      const line = lines[i]
      const prevChar = merged[merged.length - 1] ?? ''
      const nextChar = line[0] ?? ''
      // 英文单词被连字符断行时还原
      if (prevChar === '-' && /[a-z]/.test(nextChar)) {
        merged = merged.slice(0, -1) + line
        continue
      }
      // 只有两侧都是拉丁字母/数字时才用空格连接，其余（中文）直接相连
      merged += isLatinWord(prevChar) && isLatinWord(nextChar) ? ` ${line}` : line
    }
    const tidy = tidyTranslatedSpacing(merged)
    if (tidy) formatted.push(tidy)
  }
  return formatted.join('\n\n')
}

/**
 * 把选中的多行文本整理成适合翻译的单段文本：
 * - PDF 文本层按视觉行断行，直接送翻译引擎（尤其 MyMemory）会被拆段并重复拼接；
 * - 行尾连字符断词还原；中英文相邻不补空格，英文单词之间补一个空格。
 */
export function flattenSourceText(text: string): string {
  const lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
  const cjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/
  let out = ''
  for (const line of lines) {
    if (!out) {
      out = line
      continue
    }
    const prev = out[out.length - 1]
    const next = line[0]
    if (/[-‐‑–—]$/.test(out) && /^[a-z]/.test(line)) {
      out = out.slice(0, -1) + line
    } else if (cjk.test(prev) || cjk.test(next)) {
      out += line
    } else {
      out += ` ${line}`
    }
  }
  return out
}


type TranslatePayload = {
  text: string
  langpair: string
  engineOrder?: string[]
  azureKey?: string
  azureRegion?: string
  deeplApiKey?: string
  deeplPro?: boolean
  baiduAppId?: string
  baiduSecret?: string
  youdaoAppId?: string
  youdaoSecret?: string
  ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
}

function buildTranslatePayload(
  text: string,
  langpair: string,
  options?: { excludeAi?: boolean }
): TranslatePayload {
  const settings = loadTranslationSettings()
  const allowAi = options?.excludeAi !== true
  const ai = allowAi ? readAiConfigForTranslation() : undefined
  return {
    text,
    langpair,
    engineOrder: translationEngineOrder(settings.order, allowAi),
    azureKey: settings.azureKey,
    azureRegion: settings.azureRegion,
    deeplApiKey: settings.deeplApiKey,
    deeplPro: settings.deeplPro,
    baiduAppId: settings.baiduAppId,
    baiduSecret: settings.baiduSecret,
    youdaoAppId: settings.youdaoAppId,
    youdaoSecret: settings.youdaoSecret,
    ai
  }
}

async function requestSingleTranslation(
  input: string,
  langpair: string,
  options?: { excludeAi?: boolean }
): Promise<{ translatedText?: string; source?: string }> {
  const api = window.api as typeof window.api & {
    translateText?: typeof window.api.translateTitle
  }
  const translate = api.translateText ?? api.translateTitle
  if (typeof translate !== 'function') throw new Error('翻译服务不可用')
  return translate(buildTranslatePayload(input, langpair, options))
}

/** 调用主进程翻译文本；自动带上设置页配置的引擎顺序与密钥。 */
export async function translateReaderText(
  text: string,
  target: ReaderTranslationTarget,
  options?: { signal?: AbortSignal; fresh?: boolean; excludeAi?: boolean }
): Promise<ReaderTranslationOutcome> {
  const input = flattenSourceText(text.trim())
  if (!input) throw new Error('没有可翻译的文字')
  const langpair = langpairForTarget(target)
  const cacheKey = `${langpair}\u0000${input}`
  if (options?.signal?.aborted) throw new Error('已取消翻译')
  const cached = options?.fresh ? undefined : translationCache.get(cacheKey)
  if (cached) return cached

  // 主进程单次最多翻译 500 字符；长选区按句子分块翻译后合并，避免后半段被截断。
  if (input.length > 500) {
    const chunks = splitTranslationChunks(input, 480)
    if (chunks.length > 1) {
      const parts: string[] = []
      let firstSource = ''
      for (const chunk of chunks) {
        const piece = await translateReaderText(chunk, target, options)
        parts.push(piece.translatedText)
        if (!firstSource) firstSource = piece.source
      }
      const outcome: ReaderTranslationOutcome = {
        translatedText: formatTranslatedText(parts.join(target === 'zh' ? '' : ' ')),
        source: firstSource || '翻译服务'
      }
      cacheTranslation(cacheKey, outcome)
      return outcome
    }
  }

  const request = requestSingleTranslation(input, langpair, options)

  // 外部 AbortSignal 只影响等待，不取消已发出的主进程请求（避免误判为失败）
  const result = options?.signal
    ? await new Promise<Awaited<typeof request>>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new Error('已取消翻译'))
          return
        }
        const onAbort = () => reject(new Error('已取消翻译'))
        options.signal?.addEventListener('abort', onAbort, { once: true })
        request.then(
          (value) => {
            options.signal?.removeEventListener('abort', onAbort)
            resolve(value)
          },
          (error) => {
            options.signal?.removeEventListener('abort', onAbort)
            reject(error)
          }
        )
      })
    : await request

  const translatedText = typeof result?.translatedText === 'string' ? result.translatedText.trim() : ''
  if (!translatedText) throw new Error('翻译服务未返回有效译文')
  const outcome: ReaderTranslationOutcome = {
    // 统一排版：合并被换行拆断的句子、清理中英文间距，避免译文显示得支离破碎。
    translatedText: formatTranslatedText(translatedText),
    source: typeof result?.source === 'string' && result.source ? result.source : '翻译服务'
  }
  cacheTranslation(cacheKey, outcome)
  return outcome
}

// ---------- 划词翻译 · 术语集三种使用方式 ----------

export type SelectionTermPair = { source: string; target: string }

export type SelectionTerminologyOutcome = {
  /** 按当前使用方式决定的主译文（术语译文或普通译文）。 */
  translatedText: string
  source: string
  mode: TerminologyMode
  /** 套用术语表后的译文（仅术语译文 / 术语对照且命中术语时存在）。 */
  termText?: string
  /** 不使用术语表的普通译文（术语对照时用于并排展示）。 */
  plainText?: string
  /** 选区里实际命中的术语（仅列出翻译引擎保留了占位符的条目）。 */
  matchedTerms: SelectionTermPair[]
  /** 术语是否真的生效；占位符被引擎改写时回退为普通译文。 */
  termsApplied: boolean
  /** 命中的术语中有多少处未能生效（引擎破坏了占位符）。 */
  termsMissing: number
}

type PreparedTerminologyText = {
  maskedText: string
  replacements: Array<{ token: string; source: string; target: string }>
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 把原文里的术语替换成翻译引擎不会翻译的占位符（CWTK0X），
 * 译文返回后再按规范译名回填——这样不依赖引擎自身的术语表能力，Google / Bing / MyMemory / AI 都能落实术语。
 * 中译英时反向使用：用规范译名（中文）匹配原文，回填为收藏的原文术语。
 */
export function prepareTerminologyText(
  text: string,
  target: ReaderTranslationTarget,
  terms: TermEntry[]
): PreparedTerminologyText | null {
  if (!text || terms.length === 0) return null
  const pairs: SelectionTermPair[] = []
  for (const term of terms) {
    const rawSource = target === 'en' ? term.target : term.source
    const rawTarget = target === 'en' ? term.source : term.target
    const source = (rawSource ?? '').replace(/\s+/g, ' ').trim()
    const display = (rawTarget ?? '').replace(/\s+/g, ' ').trim()
    if (!source || !display) continue
    pairs.push({ source, target: display })
  }
  if (pairs.length === 0) return null

  // 同一原文术语只保留一条；长术语优先匹配，避免短术语先拆走长术语的一部分。
  const unique = new Map<string, SelectionTermPair>()
  for (const pair of pairs) {
    const key = pair.source.toLowerCase()
    if (!unique.has(key)) unique.set(key, pair)
  }
  const ordered = [...unique.values()].sort((a, b) => b.source.length - a.source.length)

  const replacements: PreparedTerminologyText['replacements'] = []
  let working = text
  for (const pair of ordered) {
    const body = escapeRegExpLiteral(pair.source).replace(/ /g, '\\s+')
    const first = pair.source[0] ?? ''
    const last = pair.source[pair.source.length - 1] ?? ''
    // 拉丁术语按词边界匹配（避免 attention 命中 attentional）；中文术语直接子串匹配。
    const prefix = /[A-Za-z0-9]/.test(first) ? '(?<![A-Za-z0-9])' : ''
    const suffix = /[A-Za-z0-9]/.test(last) ? '(?![A-Za-z0-9])' : ''
    const pattern = new RegExp(`${prefix}${body}${suffix}`, 'gi')
    working = working.replace(pattern, () => {
      const token = `CWTK${replacements.length}X`
      replacements.push({ token, source: pair.source, target: pair.target })
      return token
    })
  }
  if (replacements.length === 0) return null
  return { maskedText: working, replacements }
}

function fillTermPlaceholders(
  translated: string,
  replacements: PreparedTerminologyText['replacements']
): { text: string; applied: SelectionTermPair[]; missing: number } {
  let out = translated
  const applied: SelectionTermPair[] = []
  let appliedCount = 0
  for (const item of replacements) {
    const pattern = new RegExp(`([ \\t]*)${item.token}([ \\t]*)`, 'gi')
    if (!pattern.test(out)) continue
    const replacementIsCjk = /[\u3400-\u9fff]/.test(item.target)
    out = out.replace(new RegExp(`([ \\t]*)${item.token}([ \\t]*)`, 'gi'), (_match, before: string, after: string) => {
      appliedCount += 1
      if (replacementIsCjk) return item.target
      return `${before ? ' ' : ''}${item.target}${after ? ' ' : ''}`
    })
    applied.push({ source: item.source, target: item.target })
  }
  // 残余占位符（引擎改了大小写或插了空格）一律清掉，绝不把占位符露给用户。
  out = out.replace(/CWTK\s*\d+\s*X/gi, '')
  if (appliedCount === 0) return { text: translated, applied: [], missing: replacements.length }
  const uniqueApplied: SelectionTermPair[] = []
  for (const pair of applied) {
    if (!uniqueApplied.some((item) => item.source === pair.source)) uniqueApplied.push(pair)
  }
  return { text: formatTranslatedText(out), applied: uniqueApplied, missing: replacements.length - appliedCount }
}

/**
 * 划词翻译（带术语集）：
 * - collect-only：只做普通翻译，术语不参与；
 * - term-only：用占位符套用术语表，只返回术语译文；占位符失效时回退普通译文；
 * - compare：并行请求术语译文与普通译文，两者各自可读，供弹层对照展示。
 */
export async function translateSelectionWithTerminology(
  text: string,
  target: ReaderTranslationTarget,
  options: { mode: TerminologyMode; terms: TermEntry[] }
): Promise<SelectionTerminologyOutcome> {
  const { mode } = options
  const runPlain = (): Promise<ReaderTranslationOutcome> => translateReaderText(text, target)
  const plainOutcome = async (): Promise<SelectionTerminologyOutcome> => {
    const outcome = await runPlain()
    return {
      translatedText: outcome.translatedText,
      source: outcome.source,
      mode,
      plainText: outcome.translatedText,
      matchedTerms: [],
      termsApplied: false,
      termsMissing: 0
    }
  }
  if (mode === 'collect-only' || options.terms.length === 0) return plainOutcome()

  const prepared = prepareTerminologyText(text, target, options.terms)
  if (!prepared) return plainOutcome()

  const runTerm = async (
    fallbackPlain?: () => Promise<ReaderTranslationOutcome>
  ): Promise<{ text: string; source: string; applied: SelectionTermPair[] }> => {
    const masked = await translateReaderText(prepared.maskedText, target)
    const filled = fillTermPlaceholders(masked.translatedText, prepared.replacements)
    if (filled.applied.length === 0) {
      // 引擎改写了占位符：退回普通译文，不能把未套用术语的结果标成「术语译文」。
      const fallback = fallbackPlain ? await fallbackPlain() : await runPlain()
      return { text: fallback.translatedText, source: fallback.source, applied: [] }
    }
    return { text: filled.text, source: masked.source, applied: filled.applied }
  }

  if (mode === 'term-only') {
    const term = await runTerm()
    const applied = term.applied.length > 0
    return {
      translatedText: term.text,
      source: term.source,
      mode,
      ...(applied ? { termText: term.text } : { plainText: term.text }),
      matchedTerms: applied ? term.applied : [],
      termsApplied: applied,
      termsMissing: applied ? prepared.replacements.length - term.applied.length : prepared.replacements.length
    }
  }

  // compare：术语译文与普通译文并行获取，避免串行等待两次翻译。
  const plainTask = runPlain()
  const [term, plain] = await Promise.all([runTerm(() => plainTask), plainTask])
  const applied = term.applied.length > 0
  return {
    translatedText: term.text,
    source: term.source || plain.source,
    mode,
    termText: term.text,
    plainText: plain.translatedText,
    matchedTerms: applied ? term.applied : [],
    termsApplied: applied,
    termsMissing: applied ? prepared.replacements.length - term.applied.length : prepared.replacements.length
  }
}

const MAX_CHUNK_CHARS = 1200

/** 整理 PDF 页面文本：压缩行内空白、合并多余空行，便于分块与展示。 */
export function normalizePageText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 按段落 / 句子把整页文本切成不超过 maxChars 的翻译块。 */
export function splitTranslationChunks(text: string, maxChars = MAX_CHUNK_CHARS): string[] {
  const normalized = normalizePageText(text)
  if (!normalized) return []
  const paragraphs = normalized.split(/\n+/).map((line) => line.trim()).filter(Boolean)
  const chunks: string[] = []
  for (const paragraph of paragraphs) {
    if (paragraph.length <= maxChars) {
      chunks.push(paragraph)
      continue
    }
    const sentences = paragraph.split(/(?<=[.!?。！？；;])\s+/)
    let current = ''
    const flush = () => {
      const value = current.trim()
      if (value) chunks.push(value)
      current = ''
    }
    for (const sentence of sentences) {
      if (sentence.length > maxChars) {
        flush()
        for (let start = 0; start < sentence.length; start += maxChars) {
          chunks.push(sentence.slice(start, start + maxChars))
        }
        continue
      }
      if (current && current.length + sentence.length + 1 > maxChars) flush()
      current = current ? `${current} ${sentence}` : sentence
    }
    flush()
  }
  return chunks
}

export type FullPageTranslation = {
  page: number
  original: string
  translated: string
  error?: string
}

/** 全文翻译结果缓存（页面关闭后再次打开仍可看到上次结果）。 */
const fullTranslationCache = new Map<string, FullPageTranslation[]>()

export function fullTranslationCacheKey(docKey: string, target: ReaderTranslationTarget): string {
  return `${docKey}|${target}`
}

export function loadCachedFullTranslation(
  docKey: string,
  target: ReaderTranslationTarget
): FullPageTranslation[] | null {
  return fullTranslationCache.get(fullTranslationCacheKey(docKey, target)) ?? null
}

export function saveCachedFullTranslation(
  docKey: string,
  target: ReaderTranslationTarget,
  pages: FullPageTranslation[]
): void {
  if (fullTranslationCache.size >= 12) {
    const first = fullTranslationCache.keys().next().value
    if (first !== undefined) fullTranslationCache.delete(first)
  }
  fullTranslationCache.set(fullTranslationCacheKey(docKey, target), pages)
}

/** 清洗主进程抛出的错误信息（ipcMain 错误常带 "Error invoking remote method..." 前缀）。 */
export function describeTranslationError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || '翻译失败')
  return raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim() || '翻译失败'
}

export type ReaderBatchOutcome = {
  translatedText: string
  source: string
  error?: string
}

type BatchTranslateResponse = {
  items?: Array<{ translatedText?: string; error?: string }>
  source?: string
}

/** 进行中的相同原文请求（并发页面出现重复文字时只发一次） */
const inflightTranslations = new Map<string, Promise<ReaderTranslationOutcome>>()

/**
 * 批量翻译（全文对照翻译用）：
 * - 一次 IPC 把整页段落交给主进程，由主进程分块、去重并并发请求引擎；
 * - 渲染层按 langpair + 原文缓存，并合并进行中的重复请求；
 * - 返回顺序与传入 texts 一致，单条失败只标记该条 error。
 */
export async function translateReaderBatch(
  texts: string[],
  target: ReaderTranslationTarget,
  options?: { signal?: AbortSignal; fresh?: boolean; excludeAi?: boolean }
): Promise<ReaderBatchOutcome[]> {
  const langpair = langpairForTarget(target)
  const inputs = texts.map((text) => flattenSourceText((text ?? '').trim()))
  const outputs: ReaderBatchOutcome[] = inputs.map(() => ({ translatedText: '', source: '' }))
  const waiting: Array<{ key: string; input: string; indices: number[] }> = []
  const waitingByInput = new Map<string, { key: string; input: string; indices: number[] }>()

  inputs.forEach((input, index) => {
    if (!input) {
      outputs[index] = { translatedText: '', source: '', error: '没有可翻译的文字' }
      return
    }
    const cacheKey = `${langpair}\u0000${input}`
    if (!options?.fresh) {
      const cached = translationCache.get(cacheKey)
      if (cached) {
        outputs[index] = { translatedText: cached.translatedText, source: cached.source }
        return
      }
    }
    const existing = waitingByInput.get(input)
    if (existing) {
      existing.indices.push(index)
      return
    }
    const entry = { key: cacheKey, input, indices: [index] }
    waitingByInput.set(input, entry)
    waiting.push(entry)
  })

  if (waiting.length === 0) return outputs
  if (options?.signal?.aborted) throw new Error('已取消翻译')

  const needRequest: typeof waiting = []
  for (const entry of waiting) {
    const pending = inflightTranslations.get(entry.key)
    if (pending && !options?.fresh) {
      try {
        const outcome = await pending
        for (const index of entry.indices) {
          outputs[index] = { translatedText: outcome.translatedText, source: outcome.source }
        }
      } catch (error) {
        const message = describeTranslationError(error)
        for (const index of entry.indices) {
          outputs[index] = { translatedText: '', source: '', error: message }
        }
      }
    } else {
      needRequest.push(entry)
    }
  }
  if (needRequest.length === 0) return outputs
  if (options?.signal?.aborted) throw new Error('已取消翻译')

  const batchPromise: Promise<Map<string, ReaderBatchOutcome>> = (async () => {
    const result = new Map<string, ReaderBatchOutcome>()
    const api = window.api as typeof window.api & {
      translateBatch?: (payload: {
        texts: string[]
        langpair: string
        engineOrder?: string[]
        azureKey?: string
        azureRegion?: string
        deeplApiKey?: string
        deeplPro?: boolean
        baiduAppId?: string
        baiduSecret?: string
        youdaoAppId?: string
        youdaoSecret?: string
        ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
      }) => Promise<BatchTranslateResponse>
    }
    try {
      if (typeof api.translateBatch === 'function') {
        const settings = loadTranslationSettings()
        const allowAi = options?.excludeAi !== true
        const ai = allowAi ? readAiConfigForTranslation() : undefined
        const response = await api.translateBatch({
          texts: needRequest.map((entry) => entry.input),
          langpair,
          engineOrder: translationEngineOrder(settings.order, allowAi),
          azureKey: settings.azureKey,
          azureRegion: settings.azureRegion,
          deeplApiKey: settings.deeplApiKey,
          deeplPro: settings.deeplPro,
          baiduAppId: settings.baiduAppId,
          baiduSecret: settings.baiduSecret,
          youdaoAppId: settings.youdaoAppId,
          youdaoSecret: settings.youdaoSecret,
          ai
        })
        const items = Array.isArray(response?.items) ? response.items : []
        needRequest.forEach((entry, index) => {
          const item = items[index]
          const translatedText =
            typeof item?.translatedText === 'string' ? item.translatedText.trim() : ''
          if (translatedText) {
            const outcome: ReaderTranslationOutcome = {
              translatedText,
              source: response?.source || '翻译服务'
            }
            cacheTranslation(entry.key, outcome)
            result.set(entry.input, { translatedText, source: outcome.source })
          } else {
            result.set(entry.input, {
              translatedText: '',
              source: '',
              error: item?.error || '翻译服务未返回有效译文'
            })
          }
        })
      } else {
        // 兼容旧接口 / 测试桩：没有批量通道时并发调用单条接口
        const settled = await Promise.allSettled(
          needRequest.map(async (entry) => {
            const response = await requestSingleTranslation(entry.input, langpair, options)
            const translatedText =
              typeof response?.translatedText === 'string' ? response.translatedText.trim() : ''
            if (!translatedText) throw new Error('翻译服务未返回有效译文')
            const outcome: ReaderTranslationOutcome = {
              translatedText,
              source: typeof response?.source === 'string' && response.source ? response.source : '翻译服务'
            }
            cacheTranslation(entry.key, outcome)
            result.set(entry.input, { translatedText, source: outcome.source })
          })
        )
        settled.forEach((item, index) => {
          if (item.status === 'rejected') {
            result.set(needRequest[index].input, {
              translatedText: '',
              source: '',
              error: describeTranslationError(item.reason)
            })
          }
        })
      }
    } catch (error) {
      const message = describeTranslationError(error)
      for (const entry of needRequest) {
        if (!result.has(entry.input)) {
          result.set(entry.input, { translatedText: '', source: '', error: message })
        }
      }
    }
    return result
  })()

  for (const entry of needRequest) {
    const promise = batchPromise.then((map) => {
      const outcome = map.get(entry.input)
      if (!outcome || !outcome.translatedText) {
        throw new Error(outcome?.error || '翻译服务未返回有效译文')
      }
      return { translatedText: outcome.translatedText, source: outcome.source }
    })
    // 避免无人等待的 inflight promise 触发 unhandledRejection
    promise.catch(() => undefined)
    inflightTranslations.set(entry.key, promise)
    void promise.finally(() => {
      if (inflightTranslations.get(entry.key) === promise) inflightTranslations.delete(entry.key)
    }).catch(() => undefined)
  }

  const results = options?.signal
    ? await new Promise<Map<string, ReaderBatchOutcome>>((resolve, reject) => {
        if (options.signal?.aborted) {
          reject(new Error('已取消翻译'))
          return
        }
        const onAbort = () => reject(new Error('已取消翻译'))
        options.signal?.addEventListener('abort', onAbort, { once: true })
        batchPromise.then(
          (value) => {
            options.signal?.removeEventListener('abort', onAbort)
            resolve(value)
          },
          (error) => {
            options.signal?.removeEventListener('abort', onAbort)
            reject(error)
          }
        )
      })
    : await batchPromise

  for (const entry of needRequest) {
    const outcome = results.get(entry.input)
    for (const index of entry.indices) {
      outputs[index] = outcome
        ? { translatedText: outcome.translatedText, source: outcome.source, error: outcome.error }
        : { translatedText: '', source: '', error: '翻译服务未返回有效译文' }
    }
  }
  return outputs
}
