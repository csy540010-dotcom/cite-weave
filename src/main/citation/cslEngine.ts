/**
 * CSL 格式化引擎（主进程）。
 *
 * - 使用 citeproc-js（Zotero 同款 CSL 处理器）按 Zotero 官方样式渲染引文与参考文献；
 * - 文献库记录 → CSL-JSON 的转换在这里统一完成，Word / WPS 侧只存 CSL-JSON；
 * - 数字型样式按「引用顺序」编号（与 Word 中的上角标序号一致），
 *   同时抽出参考文献条目的标签（[1] / 1. 等），供交叉引用书签使用；
 * - 角标样式（上标 / 方括号 / 圆括号）可跟随期刊样式自身的约定，也可手动覆盖；
 * - 每个 citation 输出 markerText / markerSuperscript，调用方直接写入文档即可。
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  BibliographyEntry,
  CitationClusterInput,
  CitationFormatResult,
  CitationItem,
  CitationMarkerMode,
  CitationMarkerSpec,
  CitationMergeMode,
  CitationRecordInput,
  CitationStyleFormat,
  FormattedCitation
} from '../../shared/citationTypes'
import { parseCitationMarkerSpec } from './cslMarker'
import { readStyleXml } from './cslStyleStore'

// citeproc-js 无官方类型声明，只有 CommonJS 导出；体积较大，首次真正渲染引文时才加载。
type CslModule = {
  Engine: new (sys: CslSys, style: string, lang: string, forceLang?: boolean) => CslEngine
}
let cslModule: CslModule | null = null
function getCsl(): CslModule {
  if (!cslModule) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cslModule = require('citeproc') as CslModule
  }
  return cslModule
}

type CslSys = {
  retrieveLocale: (lang: string) => string
  retrieveItem: (id: string) => unknown
}

type CslEngine = {
  setOutputFormat: (mode: string) => void
  updateItems: (ids: string[]) => void
  appendCitationCluster: (cluster: unknown) => Array<[number, string, string]>
  makeBibliography: () => [CslBibliographyParams, string[]]
}

type CslBibliographyParams = {
  entry_ids?: string[][]
  maxoffset?: number
  entryspacing?: number
  linespacing?: number
  'second-field-align'?: string
  bibstart?: string
  bibend?: string
  bibliography_errors?: unknown[]
}

const LOCALE_MIRRORS = [
  (lang: string): string =>
    `https://fastly.jsdelivr.net/gh/citation-style-language/locales@master/locales-${lang}.xml`,
  (lang: string): string =>
    `https://cdn.jsdelivr.net/gh/citation-style-language/locales@master/locales-${lang}.xml`,
  (lang: string): string =>
    `https://gcore.jsdelivr.net/gh/citation-style-language/locales@master/locales-${lang}.xml`,
  (lang: string): string =>
    `https://raw.githubusercontent.com/citation-style-language/locales/master/locales-${lang}.xml`
]
const REQUEST_TIMEOUT_MS = 30000
const DEFAULT_LOCALE = 'zh-CN'
const FALLBACK_LOCALE = 'en-US'

function localesDir(): string {
  const dir = join(app.getPath('userData'), 'citation', 'locales')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 读取本地缓存的 locale XML。 */
function readCachedLocale(lang: string): string | null {
  const file = join(localesDir(), `${lang}.xml`)
  if (!existsSync(file)) return null
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

async function fetchLocale(lang: string): Promise<string> {
  const cached = readCachedLocale(lang)
  if (cached) return cached
  let lastError: unknown = null
  for (const make of LOCALE_MIRRORS) {
    try {
      const response = await fetch(make(lang), {
        headers: { Accept: 'application/xml' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const xml = await response.text()
      if (!/<locale\b/i.test(xml)) throw new Error('locale 内容异常')
      writeFileSync(join(localesDir(), `${lang}.xml`), xml, 'utf8')
      return xml
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(
    `无法获取语言包 ${lang}：${lastError instanceof Error ? lastError.message : String(lastError)}`
  )
}

/** 读取样式声明的默认语言。 */
function styleDefaultLocale(styleXml: string): string {
  const match = styleXml.match(/default-locale\s*=\s*"([^"]+)"/i)
  return match ? match[1] : ''
}

/**
 * 文献类型映射：CiteWeave 的 itemType → CSL 类型。
 */
function mapItemType(input: CitationRecordInput): string {
  const raw = (input.itemType ?? '').toLowerCase()
  if (raw === 'book') return 'book'
  if (raw === 'bookchapter' || raw === 'chapter' || raw === 'book_chapter') return 'chapter'
  if (raw === 'conferencepaper' || raw === 'conference' || raw === 'paper-conference') {
    return 'paper-conference'
  }
  if (raw === 'thesis' || raw === 'dissertation') return 'thesis'
  if (raw === 'report' || raw === 'techreport') return 'report'
  if (raw === 'webpage' || raw === 'web' || raw === 'post' || raw === 'blog') return 'webpage'
  if (raw === 'patent') return 'patent'
  if (raw === 'standard') return 'standard'
  if (raw === 'dataset') return 'dataset'
  return 'article-journal'
}

/**
 * 姓名解析：
 * - "Family, Given" → family/given
 * - "Given Family"（含空格）→ 末词为姓
 * - "张伟"（无空格）→ 整体作为姓，符合中文文献习惯
 */
function parseAuthor(name: string): { family: string; given: string } {
  const trimmed = (name ?? '').trim()
  if (!trimmed) return { family: '', given: '' }
  const commaIndex = trimmed.indexOf(',')
  if (commaIndex > 0) {
    return {
      family: trimmed.slice(0, commaIndex).trim(),
      given: trimmed.slice(commaIndex + 1).trim()
    }
  }
  const spaceIndex = trimmed.lastIndexOf(' ')
  if (spaceIndex > 0) {
    return {
      family: trimmed.slice(spaceIndex + 1).trim(),
      given: trimmed.slice(0, spaceIndex).trim()
    }
  }
  return { family: trimmed, given: '' }
}

/** 文献库记录 → CSL-JSON。 */
export function toCslItem(input: CitationRecordInput): CitationItem {
  const item: CitationItem = {
    id: input.id,
    type: mapItemType(input)
  }
  if (input.title) item.title = input.title
  const authors = (input.authors ?? [])
    .map((name) => parseAuthor(name))
    .filter((author) => Boolean(author.family))
  if (authors.length) item.author = authors
  const year = Number.parseInt((input.year ?? '').trim(), 10)
  if (Number.isFinite(year)) item.issued = { 'date-parts': [[year]] }
  if (input.publicationTitle) item['container-title'] = input.publicationTitle
  if (input.doi) item.DOI = input.doi.trim()
  if (input.isbn) item.ISBN = input.isbn.trim()
  if (input.issn) item.ISSN = input.issn.trim()
  if (input.publisher) item.publisher = input.publisher.trim()
  if (input.volume) item.volume = input.volume.trim()
  if (input.issue) item.issue = input.issue.trim()
  if (input.pages) item.page = input.pages.trim()
  if (input.abstract) item.abstract = input.abstract
  if (input.keywords?.length) item.keyword = input.keywords.join(', ')
  if (input.url) item.URL = input.url
  if (input.language) item.language = input.language
  return item
}

/** 去掉引文外层包裹符号，得到上标显示文本（[1,2] → 1,2）。 */
export function toSuperscriptText(text: string): string {
  const trimmed = (text ?? '').trim()
  const match = trimmed.match(/^[[(（【]\s*(.+?)\s*[\])）】]$/)
  if (match) return match[1]
  return trimmed
}

/**
 * 按用户选择的合并方式渲染一组数字型引用编号：
 * - comma：1,2,3
 * - range：连续编号折叠为区间（1-3；两个连续也写作 1-2）
 * - enum：1、2、3
 * （style 表示跟随样式，由调用方决定保留 CSL 原生结果，不会传到这里。）
 */
export function mergeCitationNumbers(numbers: number[], mode: CitationMergeMode): string {
  const unique = Array.from(new Set(numbers.filter((value) => Number.isFinite(value)))).sort(
    (a, b) => a - b
  )
  if (unique.length <= 1) return unique.length ? String(unique[0]) : ''
  if (mode === 'enum') return unique.join('、')
  if (mode === 'comma') return unique.join(',')
  const parts: string[] = []
  let index = 0
  while (index < unique.length) {
    let end = index
    while (end + 1 < unique.length && unique[end + 1] === unique[end] + 1) end += 1
    if (end > index) parts.push(`${unique[index]}-${unique[end]}`)
    else parts.push(String(unique[index]))
    index = end + 1
  }
  return parts.join(',')
}

/** 解析某种角标模式对应的上标标记与外层括号。 */
function resolveMarkerConfig(
  mode: CitationMarkerMode,
  spec: CitationMarkerSpec
): { superscript: boolean; prefix: string; suffix: string } {
  switch (mode) {
    case 'style':
      return { superscript: spec.superscript, prefix: spec.prefix, suffix: spec.suffix }
    case 'sup':
      return { superscript: true, prefix: '', suffix: '' }
    case 'sup-bracket':
      return { superscript: true, prefix: '[', suffix: ']' }
    case 'sup-paren':
      return { superscript: true, prefix: '(', suffix: ')' }
    case 'bracket':
      return { superscript: false, prefix: '[', suffix: ']' }
    case 'paren':
      return { superscript: false, prefix: '(', suffix: ')' }
    default:
      return { superscript: false, prefix: '', suffix: '' }
  }
}

/** 抽取引文中的数字（数字型样式的编号）。 */
export function extractNumbers(text: string): number[] {
  const matches = (text ?? '').match(/\d+/g)
  if (!matches) return []
  return matches
    .map((value) => Number.parseInt(value, 10))
    .filter((value) => Number.isFinite(value))
}

/** 拆分参考文献条目的标签（[1] / 1. / (1)）与正文。 */
export function splitBibliographyLabel(entryText: string): { label: string; text: string } {
  const cleaned = (entryText ?? '').replace(/\s+$/, '')
  const match = cleaned.match(
    /^\s*(\[[^\]]{1,16}\]|\([^)]{1,16}\)|[（(][^)）]{1,16}[)）]|\d{1,4}\s*[.、)）])/
  )
  if (!match) return { label: '', text: cleaned.trim() }
  const label = match[1].trim()
  const rest = cleaned.slice(match[0].length).trim()
  return { label, text: rest || cleaned.trim() }
}

/** 交给 citeproc-js 的引文簇（appendCitationCluster 的入参）。 */
type CiteprocCluster = {
  citationItems: Record<string, unknown>[]
  properties: { noteIndex: number }
}

/** 组装 citeproc-js 的引文簇。 */
function buildCluster(cluster: BuiltCluster, items: Map<string, CitationItem>): CiteprocCluster | null {
  const citationItems = cluster.items
    .map((item) => {
      if (!items.has(item.id)) return null
      const entry: Record<string, unknown> = { id: item.id }
      if (cluster.locator) entry.locator = cluster.locator
      if (cluster.label) entry.label = cluster.label
      if (cluster.prefix) entry.prefix = cluster.prefix
      if (cluster.suffix) entry.suffix = cluster.suffix
      if (cluster.suppressAuthor) entry['suppress-author'] = true
      if (cluster['author-only']) entry['author-only'] = true
      return entry
    })
    .filter((entry): entry is Record<string, unknown> => Boolean(entry))
  if (!citationItems.length) return null
  return {
    citationItems,
    properties: { noteIndex: 0 }
  }
}

/** 已归一化的引文簇（内部使用）。 */
type BuiltCluster = {
  prefix?: string
  suffix?: string
  locator?: string
  label?: string
  suppressAuthor?: boolean
  'author-only'?: boolean
  items: CitationItem[]
}

async function loadLocales(
  styleXml: string,
  requestedLocale: string
): Promise<{ locales: Map<string, string>; locale: string }> {
  const locales = new Map<string, string>()
  const load = async (lang: string): Promise<void> => {
    if (!lang || locales.has(lang)) return
    try {
      locales.set(lang, await fetchLocale(lang))
    } catch {
      // 缺失的语言包退回到默认语言包，渲染仍可继续。
    }
  }
  await load(requestedLocale)
  await load(styleDefaultLocale(styleXml))
  await load(FALLBACK_LOCALE)
  if (!locales.has(requestedLocale) && locales.size) {
    locales.set(requestedLocale, [...locales.values()][0])
  }
  if (!locales.size) throw new Error('缺少可用的 CSL 语言包。')
  return { locales, locale: requestedLocale }
}

const CJK_CHARACTER = /[\u3400-\u9fff\uf900-\ufaff]/

/**
 * 判断条目是否为中文文献：优先采用条目自带的 language 字段，
 * 未设置时按作者、标题、刊名等字段是否含汉字判断。
 */
function isChineseItem(item: CitationItem | undefined): boolean {
  if (!item) return false
  const rawLanguage = typeof item.language === 'string' ? item.language.trim().toLowerCase() : ''
  if (rawLanguage) {
    if (rawLanguage.startsWith('zh') || rawLanguage.includes('chinese')) return true
    return false
  }
  const fields = ['title', 'container-title', 'publisher', 'note', 'title-short']
  for (const field of fields) {
    const value = item[field]
    if (typeof value === 'string' && CJK_CHARACTER.test(value)) return true
  }
  const authors = Array.isArray(item.author) ? item.author : []
  for (const author of authors) {
    if (!author || typeof author !== 'object') continue
    const literal = (author as { literal?: string }).literal ?? ''
    const family = (author as { family?: string }).family ?? ''
    if (CJK_CHARACTER.test(literal) || CJK_CHARACTER.test(family)) return true
  }
  return false
}

/**
 * 中文样式（如 GB/T 7714，default-locale=zh-CN）下，CSL 术语 «et-al» 会统一取中文语言包里的「等」。
 * 西文文献按规范应写作 «et al.»：这里用强制 en-US 语言包再渲染一遍参考文献表，
 * 逐条替换非中文文献的条目文本；中文文献仍保留「等」。其他术语（如 and others）也随之正确。
 */
function localizeWesternEntries(args: {
  styleXml: string
  items: Map<string, CitationItem>
  builtClusters: CiteprocCluster[]
  locales: Map<string, string>
  entries: string[]
  entryIds: string[][]
}): string[] {
  const { styleXml, items, builtClusters, locales, entries, entryIds } = args
  if (!entries.length || !locales.has(FALLBACK_LOCALE)) return entries
  if (![...items.values()].some((item) => !isChineseItem(item))) return entries
  let westernEntries: string[] = []
  let westernIds: string[][] = []
  try {
    const sys: CslSys = {
      retrieveLocale: (lang: string) =>
        locales.get(lang) ?? locales.get(FALLBACK_LOCALE) ?? [...locales.values()][0],
      retrieveItem: (id: string) => items.get(id)
    }
    const westernEngine = new (getCsl().Engine)(sys, styleXml, FALLBACK_LOCALE, true)
    westernEngine.setOutputFormat('text')
    westernEngine.updateItems([...items.keys()])
    for (const built of builtClusters) westernEngine.appendCitationCluster(built)
    const [params, rendered] = westernEngine.makeBibliography()
    westernEntries = rendered
    westernIds = params?.entry_ids ?? []
  } catch {
    return entries
  }
  const westernById = new Map<string, string>()
  westernEntries.forEach((text, index) => {
    for (const id of westernIds[index] ?? []) {
      if (id && !westernById.has(id)) westernById.set(id, text)
    }
  })
  return entries.map((text, index) => {
    const itemId = entryIds[index]?.[0]
    if (!itemId) return text
    const item = items.get(itemId)
    if (!item || isChineseItem(item)) return text
    return westernById.get(itemId) ?? text
  })
}

/**
 * 核心渲染：直接使用 CSL-JSON 条目渲染引文与参考文献表。
 * 文档读回的引用本身就是 CSL-JSON，刷新时无需再转换一次。
 */
export async function formatCslClusters(payload: {
  styleId: string
  locale?: string
  superscript?: boolean
  /** 角标样式：不传时走旧版逻辑（上标去括号 + 合并方式），传了则按期刊样式或指定样式输出。 */
  markerMode?: CitationMarkerMode
  /** 上标合并开关与合并方式（默认开启；合并方式默认跟随样式）。 */
  mergeSuperscript?: boolean
  mergeMode?: CitationMergeMode
  clusters: BuiltCluster[]
}): Promise<CitationFormatResult> {
  const styleXml = readStyleXml(payload.styleId)
  const styleMeta = readStyleMeta(styleXml)
  /** 当前样式在 CSL XML 里声明的正文角标约定。 */
  const styleMarker = parseCitationMarkerSpec(styleXml, styleMeta.format)
  const requestedLocale = (payload.locale ?? '').trim() || DEFAULT_LOCALE
  const { locales, locale } = await loadLocales(styleXml, requestedLocale)

  const items = new Map<string, CitationItem>()
  for (const cluster of payload.clusters ?? []) {
    for (const item of cluster.items ?? []) {
      if (!items.has(item.id)) items.set(item.id, item)
    }
  }
  if (!items.size) {
    return {
      styleId: payload.styleId,
      styleTitle: styleMeta.title,
      format: styleMeta.format,
      locale,
      citations: [],
      bibliography: [],
      warnings: ['尚未选择任何文献。']
    }
  }

  const sys: CslSys = {
    retrieveLocale: (lang: string) => locales.get(lang) ?? [...locales.values()][0],
    retrieveItem: (id: string) => items.get(id)
  }

  const engine = new (getCsl().Engine)(sys, styleXml, locale)
  engine.setOutputFormat('text')
  engine.updateItems([...items.keys()])

  const citations: FormattedCitation[] = []
  const warnings: string[] = []
  const builtClusters: CiteprocCluster[] = []
  let clusterIndex = 0
  for (const cluster of payload.clusters ?? []) {
    const built = buildCluster(cluster, items)
    if (!built) continue
    builtClusters.push(built)
    const result = engine.appendCitationCluster(built)
    const last = result[result.length - 1]
    const text = typeof last?.[1] === 'string' ? last[1] : ''
    citations.push({
      index: clusterIndex,
      text,
      superscriptText: toSuperscriptText(text),
      numbers: extractNumbers(text),
      itemIds: cluster.items.map((item) => item.id),
      prefix: cluster.prefix,
      suffix: cluster.suffix
    })
    clusterIndex += 1
  }

  const [params, renderedEntries] = engine.makeBibliography()
  const entryIds = params?.entry_ids ?? []
  // 中文界面/中文样式下，把西文文献里的「等」换回「et al.」等英文术语；中文文献保持「等」。
  const entries = locale.toLowerCase().startsWith('zh')
    ? localizeWesternEntries({
        styleXml,
        items,
        builtClusters,
        locales,
        entries: renderedEntries,
        entryIds
      })
    : renderedEntries
  const numberByItem = new Map<string, number>()
  const bibliography: BibliographyEntry[] = entries.map((entryText, index) => {
    const ids = entryIds[index] ?? []
    // 标签（[1] / 1. 等）单独拆出来：写进文档时用它做交叉引用书签，
    // 条目正文则不含标签，避免出现「[1] [1] 作者...」的重复。
    const { label, text } = splitBibliographyLabel(entryText)
    const labelNumber = extractNumbers(label)[0]
    const number = Number.isFinite(labelNumber) ? labelNumber : index + 1
    for (const id of ids) {
      if (id && !numberByItem.has(id)) numberByItem.set(id, number)
    }
    return {
      index: index + 1,
      itemId: ids[0] ?? '',
      label,
      text
    }
  })

  // 数字型样式：从参考文献条目标签拿到每篇文献的真实序号（样式自带的区间折叠
  // 会让引文文本里只剩首尾数字，不能直接从引文文本抽取），再按角标样式与合并方式重排。
  const mergeOn = payload.mergeSuperscript !== false
  const mergeMode: CitationMergeMode = payload.mergeMode ?? 'comma'
  if (styleMeta.format === 'numeric') {
    const markerMode = payload.markerMode
    const markerCfg = markerMode ? resolveMarkerConfig(markerMode, styleMarker) : null
    for (const citation of citations) {
      const numbers = citation.itemIds
        .map((id) => numberByItem.get(id))
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
      if (numbers.length) citation.numbers = numbers

      // 兼容字段：旧版的「上标文本」保持原有行为（去掉外层括号并按需合并）。
      if (mergeOn && mergeMode !== 'style' && numbers.length > 1) {
        citation.superscriptText = mergeCitationNumbers(numbers, mergeMode)
      }

      if (!markerMode) {
        // 旧版调用方（只传 superscript 布尔值）：上标时用去掉括号的文本，否则保持原样。
        citation.markerText = payload.superscript
          ? citation.superscriptText || toSuperscriptText(citation.text)
          : citation.text
        citation.markerSuperscript = Boolean(payload.superscript)
        continue
      }

      if (markerMode === 'style' && (mergeMode === 'style' || !mergeOn)) {
        // 跟随期刊样式且不覆盖合并：直接使用 CSL 原生输出（如 Nature 的 1–3、IEEE 的 [1], [2]）。
        citation.markerText = citation.text
        citation.markerSuperscript = styleMarker.superscript
        continue
      }

      let body: string
      if (!mergeOn) {
        // 不做合并重排：保留 CSL 原生折叠结果，仅按角标模式重新包裹。
        body = toSuperscriptText(citation.text)
      } else if (mergeMode !== 'style' && numbers.length) {
        body = mergeCitationNumbers(numbers, mergeMode)
      } else if (numbers.length) {
        body = mergeCitationNumbers(numbers, 'comma')
      } else {
        body = toSuperscriptText(citation.text)
      }
      const cfg = markerCfg ?? resolveMarkerConfig(markerMode, styleMarker)
      citation.markerText = `${cfg.prefix}${body}${cfg.suffix}`
      citation.markerSuperscript = cfg.superscript
    }
  } else {
    for (const citation of citations) {
      citation.markerText = citation.text
      citation.markerSuperscript = false
    }
  }

  if (payload.markerMode !== undefined && payload.markerMode !== 'style' && styleMeta.format !== 'numeric') {
    warnings.push('当前样式不是数字顺序制，角标设置仅对数字型样式生效，正文按样式原样显示。')
  } else if (payload.markerMode === undefined && payload.superscript && styleMeta.format !== 'numeric') {
    warnings.push('当前样式不是数字顺序制，已按原样显示；上标仅对数字型样式生效。')
  }
  if (params?.bibliography_errors?.length) {
    warnings.push(`样式报告 ${params.bibliography_errors.length} 处参考文献问题。`)
  }

  return {
    styleId: payload.styleId,
    styleTitle: styleMeta.title,
    format: styleMeta.format,
    locale,
    citations,
    bibliography,
    styleMarker,
    warnings
  }
}

/**
 * 格式化引文与参考文献表（文献库记录入口）。
 */
export async function formatCitations(payload: {
  styleId: string
  locale?: string
  superscript?: boolean
  markerMode?: CitationMarkerMode
  mergeSuperscript?: boolean
  mergeMode?: CitationMergeMode
  clusters: CitationClusterInput[]
}): Promise<CitationFormatResult> {
  const clusters: BuiltCluster[] = (payload.clusters ?? []).map((cluster) => ({
    prefix: cluster.prefix,
    suffix: cluster.suffix,
    locator: cluster.locator,
    label: cluster.label,
    suppressAuthor: cluster.suppressAuthor,
    'author-only': cluster['author-only'],
    items: (cluster.items ?? []).map((record) => toCslItem(record))
  }))
  return formatCslClusters({ ...payload, clusters })
}

/** 从样式 XML 读取标题与类型（避免重复解析实现）。 */
function readStyleMeta(styleXml: string): { title: string; format: CitationStyleFormat } {
  const info = styleXml.match(/<info\b[\s\S]*?<\/info>/i)?.[0] ?? styleXml
  const title = info.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? ''
  const format: CitationStyleFormat = /variable\s*=\s*"citation-number"/i.test(styleXml)
    ? 'numeric'
    : /<style[^>]*class\s*=\s*"note"/i.test(styleXml)
      ? 'note'
      : 'author-date'
  return { title: title.replace(/<[^>]+>/g, ''), format }
}
