import {
  analyzeLayout,
  cleanText,
  isValidMetadataValue,
  normalizeTitle,
  parsePaper,
  titleSimilarity,
  validateAuthor,
  type FieldSourceCode,
  type PdfTextLine
} from './parsers/index'
import { resolveChineseMetadata, JASMINUM_SIMILARITY_THRESHOLD, type ScoredChineseCandidate } from './providers/chinese/chineseMetadataProvider'
import { extractPdf, assessTextLayerQuality, type TextLayerQuality } from './pdfTextService'
export { extractPdf, assessTextLayerQuality, type TextLayerQuality, type TextLayerQualityOptions, type PdfExtract } from './pdfTextService'
import { detectSyntheticTextLayer, fuseTextLayer, type FusionReport } from './textLayerFusion'
import { normalizePdfLine, normalizePdfText } from '../../shared/pdfText'
import { normalizeSpacedDoisInText } from './parsers/textNormalize'
import { cleanKeywordList } from './parsers/keywordExtractor'
import type { ChineseProviderDiagnostic } from './providers/chinese/types'
import type { AiProviderConfig } from './providers/chinese/aiMetadataProvider'
import {
  buildMetadataLayers,
  computeCompleteness,
  hasLayerValue,
  METADATA_FIELDS,
  type MetadataLayerValues,
  type MetadataLayers
} from './fieldMerge'

export type MetadataStage =
  | 'reading'
  | 'extracting'
  | 'doi'
  | 'matching'
  | 'validating'
  | 'complete'
  | 'failed'

export type MetadataProgress = {
  id: string
  stage: MetadataStage
  percent: number
  message: string
}

export type MetadataInfo = {
  title: string
  /** 文档内嵌 / OCR 提取的原始标题，永远不被数据库匹配覆盖。 */
  originalTitle?: string
  /** 数据库匹配到的标准标题，独立保存，不覆盖 originalTitle。 */
  databaseTitle?: string
  authors: string[]
  year: string
  journal: string
  doi: string
  /** 期刊印刷 ISSN（规范化 1234-567X）。 */
  issn?: string
  /** 期刊电子 eISSN（规范化）。 */
  eissn?: string
  abstract: string
  keywords: string[]
  /** 原文 PDF / OCR 提取的关键词（永不覆盖）。 */
  originalKeywords?: string[]
  /** 数据库（Crossref/OpenAlex/中文源）获取的关键词。 */
  databaseKeywords?: string[]
  /** AI 推荐关键词，只生成一次并缓存，不覆盖原文关键词。 */
  aiKeywords?: string[]
  /** 关键词来源：original_pdf / ocr / crossref / openalex / chinese_db / ai / mixed / none */
  keywordSource?: string
  keywordGeneratedAt?: string
  publisher: string
  volume: string
  issue: string
  pages: string
  source: string
  fieldSources: Record<string, string>
  queriedAt: string
  // 三个互相独立的状态：文本层提取 / 元数据识别（result.status）/ 数据库匹配
  textExtractionStatus: 'success' | 'failed' | 'ocr'
  matchStatus: 'success' | 'failed' | 'skipped'
  confidence: number
  matched: boolean
  // 学术评价指标只作为可选信息保存，不参与基础元数据识别判定
  citationCount?: number
  referenceCount?: number
  // 按数据源独立保存的引用指标；不同平台之间不相加
  citationMetrics?: CitationMetric[]
  /** 版面识别出的独立单位字段；不参与 title/authors 填充。 */
  affiliations?: string[]
  /** 数据库与本地字段冲突记录；本地已验证值始终保留。 */
  conflicts?: string[]
  /** 验证前的原始提取记录；无效值只留在这里，不写入最终字段。 */
  parseDetails?: Record<string, unknown>
  /** 中文数据源候选（含低分/被拒），供用户确认。 */
  chineseCandidates?: MetadataCandidateSummary[]
  /** 中文数据源检索诊断（每个数据源的成败与错误）。 */
  chineseDiagnostics?: ChineseProviderDiagnostic[]
  /** 是否已尝试 AI 多模态识别及其原因。 */
  aiRecognized?: boolean
  aiRecognitionReason?: string
  /** 首页文本层质量（区分正常/乱码/无文本层）。 */
  textLayerQuality?: {
    status: TextLayerQuality['status']
    meaningfulChars: number
    garbledChars: number
    validChars: number
    ratio: number
    confidence: number
  } | null
  /** OCR 阶段状态：not-needed / done / failed（与元数据解析、数据库匹配相互独立）。 */
  ocrStatus?: {
    stage: 'not-needed' | 'done' | 'failed' | 'skipped'
    confidence: number
  }
  /** 字段级识别证据：来源 / OCR 置信度 / 是否数据库验证 / 状态。 */
  fieldConfidences?: Record<string, FieldConfidence>
  /** 分层元数据：PDF 原始 / OCR / 数据库 / 用户手动 / 最终解析，逐字段带 value/source/confidence/verified。 */
  metadataLayers?: MetadataLayers
  /** 本地元数据解析状态（独立于 OCR / 数据库匹配 / 最终状态）。 */
  localParseStatus?: 'success' | 'partial' | 'failed'
  /** 最终元数据完整度 0–100（标题/作者等核心字段加权，摘要关键词缺失不判失败）。 */
  completeness?: number
  /** 五类独立状态：PDF 文本提取 / OCR / 本地解析 / 数据库匹配 / 完整度。 */
  recognitionStatus?: {
    pdfText: 'success' | 'empty' | 'garbled' | 'failed'
    ocr: 'not-needed' | 'done' | 'failed' | 'skipped'
    localParse: 'success' | 'partial' | 'failed'
    databaseMatch: 'success' | 'failed' | 'skipped'
    completeness: number
  }
  /**
   * 合成文字层纠错记录：内嵌文字层来自第三方 OCR 时，用自有 OCR 与文档内自投票
   * 逐处修正的说明。用于审计——不修正只读原文，修正是有据可查的。
   */
  textLayerRepair?: {
    /** 判定依据（PDF 生产工具标识）。 */
    signal: string
    /** 修复处数。 */
    repairs: number
    /** 改写的行数。 */
    linesRepaired: number
    /** 从 OCR 回填的拉丁/数字字符数。 */
    latinCharsRestored: number
  }
}

/** 提供给渲染层用户的候选摘要（不含内部大字段）。 */
export type MetadataCandidateSummary = {
  source: FieldSourceCode
  sourceLabel: string
  title: string
  authors: string[]
  journal?: string
  year?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  abstract?: string
  keywords?: string[]
  publisher?: string
  url?: string
  itemType?: string
  score: number
  exactTitle: boolean
  authorMatch: number
  yearMatch: boolean
}

export type CitationMetricStatus = 'success' | 'failed' | 'unsupported'

// 明确的失败原因分类：前端据此显示具体文案，而不是一律「获取失败」
export type CitationErrorKind =
  | 'rate-limit'      // HTTP 429
  | 'forbidden'       // HTTP 403
  | 'not-found'       // HTTP 404
  | 'timeout'         // 请求超时
  | 'network'         // 网络错误 / 其他 HTTP 状态
  | 'parse'           // 返回结构异常
  | 'match'           // 未找到可信论文记录

export type CitationMetric = {
  source: 'Google Scholar' | 'OpenAlex' | 'Semantic Scholar'
  /** 最近一次「成功获取」的引用次数。从未成功时必须为空，绝不写入 0。 */
  count?: number
  /** 兼容旧 localStorage 的别名，始终与 count 同值；新代码统一读 count。 */
  citationCount?: number
  /** 兼容旧 localStorage 的别名，始终与 lastAttemptAt 同值。 */
  queriedAt: string
  /** 最近一次成功获取时间；失败时保持不变。 */
  lastSuccessfulAt?: string
  /** 最近一次查询（尝试）时间，无论成功失败都更新。 */
  lastAttemptAt?: string
  /** 本次查询失败但仍展示上一次成功缓存时为 true。 */
  fromCache?: boolean
  status: CitationMetricStatus
  paperIdentifier: string
  sourceUrl?: string
  /** 仅存放最近一次失败原因；成功时为 undefined。 */
  error?: string
  /** 成功时的附加说明（与失败原因分开，避免把错误信息显示成红色）。 */
  note?: string
  errorKind?: CitationErrorKind
  httpStatus?: number
}

export type CitationQueryInput = {
  doi: string
  title: string
  authors: string[]
  year: string
  // 识别阶段已成功取到的 S2 计数可复用，避免同一篇论文被重复请求触发限流。
  // 手动刷新不传此字段，仍走真实网络。
  s2CitationHint?: { citationCount: number; paperId?: string; doi?: string }
  /** 上一次持久化的各来源指标；服务层据此做统一的成功/失败合并。 */
  previousMetrics?: CitationMetric[]
}

export type MetadataStatus = 'success' | 'partial' | 'failed'

export type MetadataResult = {
  status: MetadataStatus
  metadata: MetadataInfo
  error?: string
}

type Candidate = Partial<MetadataInfo> & {
  title: string
  doi: string
  source: FieldSourceCode
  fieldSources: Record<string, string>
  // S2 论文 ID 仅用于引用指标复用，不参与基础元数据判定
  s2PaperId?: string
}

type ScoreDetail = {
  score: number
  exactDoi: boolean
  title: number
  authorMatch: number
  yearMatch: number
}

const EMPTY_METADATA: MetadataInfo = {
  title: '',
  originalTitle: '',
  databaseTitle: '',
  authors: [],
  year: '',
  journal: '',
  doi: '',
  abstract: '',
  keywords: [],
  originalKeywords: [],
  databaseKeywords: [],
  aiKeywords: [],
  publisher: '',
  volume: '',
  issue: '',
  pages: '',
  source: '',
  fieldSources: {},
  queriedAt: '',
  textExtractionStatus: 'failed',
  matchStatus: 'skipped',
  confidence: 0,
  matched: false,
  citationCount: undefined,
  referenceCount: undefined,
  citationMetrics: [],
  affiliations: [],
  conflicts: [],
  parseDetails: {}
}

const SOURCE_LABELS: Record<FieldSourceCode, string> = {
  local_pdf: '本地 PDF',
  ocr: '本地 OCR',
  crossref: 'Crossref',
  openalex: 'OpenAlex',
  datacite: 'DataCite',
  semantic_scholar: 'Semantic Scholar',
  europe_pmc: 'Europe PMC',
  journal_official: '期刊官网',
  pubscholar: 'PubScholar',
  ncpssd: 'NCPSSD',
  cnki: 'CNKI',
  yiigle: '中华医学期刊',
  ai: 'AI 多模态（推测）',
  manual: '手动修改'
}

/** 中文学术数据源（仅用于「这是数据库匹配」的判定，AI 不算数据库）。 */
const CHINESE_DB_SOURCES: FieldSourceCode[] = ['pubscholar', 'ncpssd', 'cnki', 'yiigle']

/** 单个字段的识别证据：结果由 metadata 本身保存，这里记录来源、置信度与验证状态。 */
export type FieldConfidence = {
  /** 该字段当前值的识别来源（与 fieldSources 一致，便于独立追踪）。 */
  source: FieldSourceCode | string
  /** OCR 置信度 0–100（非 OCR 字段为 0）。 */
  ocrConfidence: number
  /** 是否经过数据库验证（数据库匹配成功且字段来自数据库或与数据库一致）。 */
  databaseVerified: boolean
  /** 该字段当前状态：ok / low-confidence / unresolved。 */
  status: 'ok' | 'low-confidence' | 'unresolved'
}

export type FieldConfidenceMap = Record<string, FieldConfidence>

export type BuildFieldConfidenceInput = {
  ocrUsed: boolean
  ocrConfidence: number
  verified: boolean
  matchStatus: MetadataInfo['matchStatus']
  textLayerStatus: TextLayerQuality['status'] | 'empty'
  acceptedSource?: string
  corroboratedSources: string[]
}

/**
 * 为每个已提取的元数据字段构建独立置信度记录：
 * - 来源来自 fieldSources（本地/OCR/数据库/AI）；
 * - OCR 置信度来自 OCR 平均置信度（仅当字段来源为 ocr）；
 * - 数据库验证：只有数据库来源字段且 matchStatus === success 才标记 true；
 * - OCR 失败 / 元数据解析失败 / 数据库未匹配 三类状态分别记录在 ocrStatus / status / matchStatus 中，不合并。
 */
export function buildFieldConfidences(
  metadata: MetadataInfo,
  input: BuildFieldConfidenceInput
): FieldConfidenceMap {
  const fields: Array<keyof MetadataInfo> = [
    'title',
    'authors',
    'year',
    'journal',
    'doi',
    'abstract',
    'keywords',
    'affiliations',
    'volume',
    'issue',
    'pages',
    'publisher'
  ]
  const map: FieldConfidenceMap = {}
  const dbVerifiedSources = new Set<string>([
    ...(input.acceptedSource ? [input.acceptedSource] : []),
    ...input.corroboratedSources
  ])
  for (const field of fields) {
    const rawValue = (metadata as unknown as Record<string, unknown>)[field as string]
    const hasValue = Array.isArray(rawValue)
      ? rawValue.length > 0
      : typeof rawValue === 'string' && rawValue.trim().length > 0
    const source = metadata.fieldSources?.[field as string] ?? ''
    const isOcr = source === 'ocr'
    const isDbSource = source !== '' && source !== 'local_pdf' && source !== 'ocr' && source !== 'manual' && source !== 'ai'
    const databaseVerified = isDbSource && input.matchStatus === 'success' && (dbVerifiedSources.size === 0 || dbVerifiedSources.has(source))
    let status: FieldConfidence['status']
    if (!hasValue) status = 'unresolved'
    else if (isOcr && input.ocrConfidence > 0 && input.ocrConfidence < 60) status = 'low-confidence'
    else if (isOcr && input.textLayerStatus === 'garbled') status = 'low-confidence'
    else status = 'ok'
    map[field as string] = {
      source,
      ocrConfidence: isOcr ? input.ocrConfidence : 0,
      databaseVerified,
      status
    }
  }
  return map
}

function filteredText(value: unknown): string {
  const text = cleanText(value)
  return isValidMetadataValue(text) ? text : ''
}

function filteredList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => cleanText(item))
    .filter((item) => isValidMetadataValue(item))
}

function cleanDoi(value: string): string {
  return value
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[)\].,;]+$/g, '')
    .trim()
}

/** ISSN 规范化：去空格/连字符，校验 8 位（末位可为 X），统一输出 0000-0000。 */
export function normalizeIssnValue(value: unknown): string {
  if (typeof value !== 'string') return ''
  const compact = value.toUpperCase().replace(/[^0-9X]/g, '')
  if (!/^\d{4}[0-9X]{4}$/.test(compact)) return ''
  return `${compact.slice(0, 4)}-${compact.slice(4)}`
}

/** ISSN 校验位验证（末位 0-9 或 X），避免把文章编号/页码误当 ISSN。 */
function isValidIssnCheckDigit(value: string): boolean {
  const compact = value.replace(/[^0-9X]/gi, '').toUpperCase()
  if (!/^\d{7}[\dX]$/.test(compact)) return false
  let sum = 0
  for (let index = 0; index < 7; index += 1) sum += Number(compact[index]) * (8 - index)
  const remainder = sum % 11
  const check = remainder === 0 ? '0' : remainder === 1 ? 'X' : String(11 - remainder)
  return compact[7] === check
}

/**
 * 从正文/OCR 文本中提取印刷 ISSN 与电子 ISSN/eISSN（用于无数据库匹配时的本地兜底）。
 * 中文期刊首页通常只排「文章编号：1000-1093（2026）01-250235-20」，
 * 其前 8 位就是该刊印刷 ISSN；仅在通过校验位验证后采信。
 */
export function extractIssnsFromText(text: string): { issn: string; eissn: string } {
  const source = (text ?? '').replace(/\s+/g, ' ')
  const eMatch = source.match(
    /(?:e-?issn|electronic\s+issn|online\s+issn|电子(?:版)?\s*issn)\s*[:：]?\s*(\d{4}\s*[-–—]?\s*\d{3}[\dXx])/i
  )
  const eissn = eMatch ? normalizeIssnValue(eMatch[1]) : ''
  const all: string[] = []
  for (const match of source.matchAll(/(?<![A-Za-z0-9-])issn\s*[:：]?\s*(\d{4}\s*[-–—]?\s*\d{3}[\dXx])/gi)) {
    const value = normalizeIssnValue(match[1])
    if (value && !all.includes(value)) all.push(value)
  }
  let issn = all.find((value) => value !== eissn) || ''
  if (!issn) {
    const articleNoMatch = source.match(
      /文章编号\s*[:：]?\s*(\d{4}\s*[-–—]\s*\d{3}[\dXx])(?=\s*[（(]\s*(?:19|20)\d{2})/
    )
    const candidate = articleNoMatch ? normalizeIssnValue(articleNoMatch[1]) : ''
    if (candidate && isValidIssnCheckDigit(candidate)) issn = candidate
  }
  return { issn, eissn }
}

/** 从正文中提取明确的出版者/主办单位字样；没有就返回空串，绝不猜测。 */
export function extractPublisherFromText(text: string): string {
  const source = (text ?? '').replace(/\s+/g, ' ')
  const patterns: RegExp[] = [
    /(?:出版者|出版商|出版单位|出版机构)\s*[:：]\s*([^\s，,；;。]{2,40})/,
    /主办单位\s*[:：]\s*([^\s，,；;。]{2,40})/,
    /(?:Published\s+by|Publisher\s*[:：])\s*([^,;.\n]{2,80})/i
  ]
  for (const pattern of patterns) {
    const match = source.match(pattern)
    const value = match?.[1]?.trim().replace(/[。.；;，,]+$/g, '')
    if (value && value.length >= 2) return value
  }
  return ''
}

/** Crossref 的 ISSN / issn-type 字段拆分为印刷 ISSN 与电子 ISSN。 */
function splitCrossrefIssns(issnList: unknown, issnTypes: unknown): { issn: string; eissn: string } {
  const values = Array.isArray(issnList)
    ? issnList.map(normalizeIssnValue).filter(Boolean)
    : []
  let print = ''
  let electronic = ''
  if (Array.isArray(issnTypes)) {
    for (const entry of issnTypes) {
      if (!entry || typeof entry !== 'object') continue
      const typed = entry as { value?: unknown; type?: unknown }
      const value = normalizeIssnValue(typed.value)
      if (!value) continue
      if (typed.type === 'print' && !print) print = value
      if (typed.type === 'electronic' && !electronic) electronic = value
    }
  }
  const issn = print || values.find((value) => value !== electronic) || ''
  const eissn = electronic || values.find((value) => value !== issn) || ''
  return { issn, eissn }
}

function hasValue(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === 'string') return value.trim().length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

function fieldSourceMap(source: FieldSourceCode, fields: Record<string, unknown>): Record<string, string> {
  const map: Record<string, string> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (hasValue(value)) map[key] = source
  }
  return map
}

function extractDoi(text: string): string {
  // PDF 排版可能把 DOI 的标点/数字逐字拉开（「10. 12382 / bgxb. 2025. 0235」）：
  // 先做局部空白归一化，再按标准 DOI 形态提取。
  const source = normalizeSpacedDoisInText(text)
  const match = source.match(/\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i)
  return match ? cleanDoi(match[0]) : ''
}

function crossrefCandidate(item: any): Candidate | null {
  const title = cleanText(item?.title?.[0])
  if (!title) return null

  const authors = Array.isArray(item.author)
    ? item.author
        .map((author: any) => [author.given, author.family].filter(Boolean).join(' ').trim())
        .filter(Boolean)
    : []

  // 只接受明确出版字段；created 是登记时间，不是发表年份。
  const dateParts =
    item.published?.['date-parts']?.[0] ??
    item['published-print']?.['date-parts']?.[0] ??
    item['published-online']?.['date-parts']?.[0] ??
    []

  const issns = splitCrossrefIssns(item.ISSN, item['issn-type'])

  const fields = {
    title,
    authors,
    year: dateParts[0] ? String(dateParts[0]) : '',
    journal: cleanText(item['container-title']?.[0]),
    doi: cleanDoi(String(item.DOI ?? '')),
    issn: issns.issn,
    eissn: issns.eissn,
    abstract: cleanText(item.abstract),
    keywords: Array.isArray(item.subject) ? item.subject.map(cleanText).filter(Boolean) : [],
    publisher: cleanText(item.publisher),
    volume: cleanText(item.volume),
    issue: cleanText(item.issue),
    pages: cleanText(item.page)
  }

  return { ...fields, source: 'crossref', fieldSources: fieldSourceMap('crossref', fields) }
}

function openAlexCandidate(item: any): Candidate | null {
  const title = cleanText(item?.title)
  if (!title) return null

  const authors = Array.isArray(item.authorships)
    ? item.authorships
        .map((entry: any) => cleanText(entry.author?.display_name))
        .filter(Boolean)
    : []

  const sourceInfo = item.primary_location?.source
  const biblio = item.biblio ?? {}
  const oaIssns = Array.isArray(sourceInfo?.issn)
    ? sourceInfo.issn.map(normalizeIssnValue).filter(Boolean)
    : []
  const oaIssnL = normalizeIssnValue(sourceInfo?.issn_l)
  const oaIssn = oaIssnL || oaIssns.find((value: string) => value !== '') || ''
  const oaEissn = oaIssns.find((value: string) => value !== oaIssn) || ''

  const fields = {
    title,
    authors,
    year: item.publication_year ? String(item.publication_year) : '',
    journal: cleanText(sourceInfo?.display_name),
    doi: cleanDoi(String(item.doi ?? '')),
    issn: oaIssn,
    eissn: oaEissn,
    abstract: '',
    keywords: Array.isArray(item.concepts)
      ? item.concepts.slice(0, 8).map((entry: any) => cleanText(entry.display_name)).filter(Boolean)
      : [],
    publisher: cleanText(sourceInfo?.host_organization_name),
    volume: cleanText(biblio.volume),
    issue: cleanText(biblio.issue),
    pages: [biblio.first_page, biblio.last_page].filter(Boolean).join('-')
  }

  return { ...fields, source: 'openalex', fieldSources: fieldSourceMap('openalex', fields) }
}

// Semantic Scholar：补充论文元数据、摘要，以及独立的引用/参考文献计数
function semanticScholarCandidate(item: any): Candidate | null {
  const title = cleanText(item?.title)
  if (!title) return null

  const authors = Array.isArray(item.authors)
    ? item.authors.map((entry: any) => cleanText(entry?.name)).filter(Boolean)
    : []

  const fields = {
    title,
    authors,
    year: item.year ? String(item.year) : '',
    journal: cleanText(item.venue),
    doi: cleanDoi(String(item.externalIds?.DOI ?? item.externalIds?.doi ?? '')),
    abstract: cleanText(item.abstract),
    keywords: Array.isArray(item.fieldsOfStudy)
      ? item.fieldsOfStudy.slice(0, 8).map(cleanText).filter(Boolean)
      : [],
    publisher: '',
    volume: '',
    issue: '',
    pages: ''
  }

  return {
    ...fields,
    source: 'semantic_scholar',
    fieldSources: fieldSourceMap('semantic_scholar', fields),
    citationCount: typeof item.citationCount === 'number' ? item.citationCount : undefined,
    referenceCount: typeof item.referenceCount === 'number' ? item.referenceCount : undefined,
    s2PaperId: typeof item.paperId === 'string' ? item.paperId : undefined
  }
}

// DataCite：覆盖 Crossref 未收录的 DataCite DOI
function dataCiteCandidate(item: any): Candidate | null {
  const attributes = item?.attributes ?? {}
  const title = cleanText(attributes.titles?.[0]?.title)
  if (!title) return null

  const authors = Array.isArray(attributes.creators)
    ? attributes.creators.map((entry: any) => cleanText(entry?.name)).filter(Boolean)
    : []

  const fields = {
    title,
    authors,
    year: attributes.publicationYear ? String(attributes.publicationYear) : '',
    journal: cleanText(attributes.container?.title ?? attributes.containerTitle),
    doi: cleanDoi(String(attributes.doi ?? '')),
    abstract: '',
    keywords: [],
    publisher: cleanText(attributes.publisher),
    volume: '',
    issue: '',
    pages: ''
  }

  return { ...fields, source: 'datacite', fieldSources: fieldSourceMap('datacite', fields) }
}

// Europe PMC：生命科学与生物医学文献，含摘要
function europePmcCandidate(item: any): Candidate | null {
  const title = cleanText(item?.title)
  if (!title) return null

  const fields = {
    title,
    authors: cleanText(item.authorString).split(/,\s*/).filter(Boolean),
    year: item.pubYear ? String(item.pubYear) : '',
    journal: cleanText(item.journalTitle),
    doi: cleanDoi(String(item.doi ?? '')),
    abstract: cleanText(item.abstractText),
    keywords: [],
    publisher: '',
    volume: cleanText(item.journalVolume),
    issue: cleanText(item.issue),
    pages: cleanText(item.pageInfo)
  }

  return { ...fields, source: 'europe_pmc', fieldSources: fieldSourceMap('europe_pmc', fields) }
}

// ---------------------------------------------------------------------------
// 期刊官网（DOI 落地页）：覆盖 Crossref / OpenAlex / 中文源均未收录的中文期刊。
// 许多中国学术期刊使用方正出版平台（co-journal.com 等），论文页内嵌 citation_* /
// dcterms.* meta 标签与期刊 basicInfo（主办单位 organizerUnit），可作为官方元数据源。
// 只接受 DOI 与目标页 DOI 一致的结果，字段全部来自页面本身，不猜测。
// ---------------------------------------------------------------------------
function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = Number(dec)
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
}

function parseHtmlMetaTags(html: string): Map<string, string[]> {
  const tags = new Map<string, string[]>()
  const metaRegex = /<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi
  for (const tag of html.match(metaRegex) ?? []) {
    const attrs: Record<string, string> = {}
    for (const match of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[match[1].toLowerCase()] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? '')
    }
    const key = (attrs.name || attrs.property || '').trim().toLowerCase()
    const content = (attrs.content || '').trim()
    if (!key || !content) continue
    const list = tags.get(key) ?? []
    list.push(content)
    tags.set(key, list)
  }
  return tags
}

export function officialJournalCandidate(html: string): Candidate | null {
  const meta = parseHtmlMetaTags(html)
  const first = (...keys: string[]): string => {
    for (const key of keys) {
      const value = meta.get(key.toLowerCase())?.find((item) => item.trim().length > 0)
      if (value) return value
    }
    return ''
  }
  const title = cleanText(first('citation_title', 'dc.title', 'og:title'))
  if (!title) return null

  const authors = Array.from(new Set(
    (meta.get('citation_author') ?? meta.get('dc.creator') ?? [])
      .map((name) => cleanText(name))
      .filter(Boolean)
  ))
  const yearSource = first('citation_year', 'citation_date', 'citation_online_date', 'dcterms.date')
  const year = yearSource.match(/(?:19|20)\d{2}/)?.[0] ?? ''
  const keywords = Array.from(new Set(
    (meta.get('citation_keywords') ?? [])
      .flatMap((entry) => entry.split(/[;；,，]/))
      .map((word) => cleanText(word))
      .filter(Boolean)
  )).slice(0, 12)
  const firstPage = cleanText(first('citation_firstpage'))
  const lastPageRaw = cleanText(first('citation_lastpage'))
  const lastPage = /^\d+$/.test(lastPageRaw) && lastPageRaw !== firstPage ? lastPageRaw : ''
  const pages = firstPage ? (lastPage ? `${firstPage}-${lastPage}` : firstPage) : ''
  // 出版商：优先 citation_publisher；中文期刊页面该字段常为空，回退到页面
  // basicInfo.organizerUnit（主办单位，例如「中国兵工学会」）。两者都没有时留空。
  const metaPublisher = cleanText(first('citation_publisher'))
  const organizer = decodeHtmlEntities(html.match(/organizerUnit\s*:\s*"([^"]+)"/)?.[1] ?? '')
  const publisher = metaPublisher || cleanText(organizer)

  const fields = {
    title,
    authors,
    year,
    journal: cleanText(first('citation_journal_title', 'prism.publicationname')),
    doi: cleanDoi(first('citation_doi', 'prism.doi', 'dc.identifier')),
    issn: normalizeIssnValue(first('citation_issn', 'prism.issn')),
    abstract: cleanText(first('citation_abstract', 'dcterms.abstract', 'dc.description', 'description')),
    keywords,
    publisher,
    volume: cleanText(first('citation_volume')),
    issue: cleanText(first('citation_issue')),
    pages
  }
  return {
    ...fields,
    source: 'journal_official',
    fieldSources: fieldSourceMap('journal_official', fields)
  }
}

async function fetchHtml(url: string, timeoutMs = 4000): Promise<string | null> {
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
        'User-Agent': 'CiteWeave/1.0 (academic metadata lookup)'
      },
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) return null
    const contentType = response.headers.get('content-type') ?? ''
    if (contentType && !/html|xml|text\/plain/i.test(contentType)) return null
    const declaredLength = Number(response.headers.get('content-length') ?? 0)
    if (Number.isFinite(declaredLength) && declaredLength > 3_000_000) return null
    const html = await response.text()
    return html.length > 3_000_000 ? null : html
  } catch {
    return null
  }
}

async function queryOfficialJournalByDoi(doi: string): Promise<Candidate | null> {
  if (!doi) return null
  const handle = await fetchJson(`https://doi.org/api/handles/${encodeURIComponent(doi)}`, 5000)
  const values = Array.isArray(handle?.values) ? handle.values : []
  const urlEntry = values.find((entry: any) => entry?.type === 'URL' && typeof entry?.data?.value === 'string')
  const landingUrl = typeof urlEntry?.data?.value === 'string' ? urlEntry.data.value : ''
  if (!/^https?:\/\//i.test(landingUrl)) return null
  const urls = landingUrl.startsWith('http://')
    ? [landingUrl.replace(/^http:\/\//i, 'https://'), landingUrl]
    : [landingUrl]
  for (const url of urls) {
    // 期刊官网偶发超时/连接重置：重试一次，避免一次瞬时失败丢掉出版商与官网元数据。
    let html = await fetchHtml(url, 4000)
    if (!html) {
      await new Promise((resolve) => setTimeout(resolve, 300))
      html = await fetchHtml(url, 4000)
    }
    if (!html) continue
    const candidate = officialJournalCandidate(html)
    // 只接受 DOI 一致（或页面未标注 DOI 但标题明确）的结果，避免落地页跳转错配。
    if (candidate && (!candidate.doi || cleanDoi(candidate.doi).toLowerCase() === cleanDoi(doi).toLowerCase())) {
      return candidate
    }
  }
  return null
}

async function fetchJson(url: string, timeoutMs = 8000): Promise<any | null> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CiteWeave/1.0 (academic metadata lookup)'
      },
      signal: AbortSignal.timeout(timeoutMs)
    })

    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// 引用查询专用 fetch：与基础识别的 fetchJson 分开。
// fetchJson 把所有非 2xx 都吞成 null，无法区分 429 / 403 / 404 / 超时，
// 这正是界面上「所有来源都笼统显示获取失败」的根因。这里保留真实状态码与错误类别。
// ---------------------------------------------------------------------------
type CitationFetchResult = {
  ok: boolean
  status?: number
  data?: any
  kind?: CitationErrorKind
  /** 响应头 Retry-After 换算出的等待毫秒数（有上界）。 */
  retryAfterMs?: number
}

// ---------------------------------------------------------------------------
// 请求策略：按数据源限流 + 遵守 Retry-After + 429 有界指数退避。
// 全局最多 2 个引用请求在途，且同一来源串行（每个来源最多 1 个在途），
// 避免「多个来源同时打满」把无密钥公共 API 打到限流。
// ---------------------------------------------------------------------------
type CitationSourceKey = 'OpenAlex' | 'Semantic Scholar' | 'other'

function citationSourceOf(url: string): CitationSourceKey {
  if (url.includes('api.openalex.org')) return 'OpenAlex'
  if (url.includes('api.semanticscholar.org')) return 'Semantic Scholar'
  return 'other'
}

type Limiter = { run: <T>(task: () => Promise<T>) => Promise<T> }

function createLimiter(max: number): Limiter {
  let active = 0
  const waiters: Array<() => void> = []
  const acquire = (): Promise<void> => new Promise((resolve) => {
    if (active < max) {
      active += 1
      resolve()
    } else {
      // 槽位直接移交给等待者，active 保持不变。
      waiters.push(resolve)
    }
  })
  const release = (): void => {
    const next = waiters.shift()
    if (next) next()
    else active -= 1
  }
  return {
    run: async <T,>(task: () => Promise<T>): Promise<T> => {
      await acquire()
      try {
        return await task()
      } finally {
        release()
      }
    }
  }
}

const citationGlobalLimiter = createLimiter(2)
const citationSourceLimiters = new Map<CitationSourceKey, Limiter>()

function sourceLimiter(source: CitationSourceKey): Limiter {
  let limiter = citationSourceLimiters.get(source)
  if (!limiter) {
    limiter = createLimiter(1)
    citationSourceLimiters.set(source, limiter)
  }
  return limiter
}

export function parseRetryAfter(raw: string | null): number | undefined {
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return Math.max(0, Math.min(seconds * 1000, 30_000))
  const date = Date.parse(raw)
  if (!Number.isFinite(date)) return undefined
  return Math.max(0, Math.min(date - Date.now(), 30_000))
}

async function rawFetchCitationData(url: string): Promise<CitationFetchResult> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CiteWeave/1.0 (academic metadata lookup)'
      },
      signal: AbortSignal.timeout(8000)
    })

    if (!response.ok) {
      const kind: CitationErrorKind =
        response.status === 429 ? 'rate-limit' :
        response.status === 403 ? 'forbidden' :
        response.status === 404 ? 'not-found' : 'network'
      return {
        ok: false,
        status: response.status,
        kind,
        retryAfterMs: kind === 'rate-limit' ? parseRetryAfter(response.headers.get('retry-after')) : undefined
      }
    }

    try {
      return { ok: true, status: response.status, data: await response.json() }
    } catch {
      return { ok: false, status: response.status, kind: 'parse' }
    }
  } catch (error) {
    const name = error instanceof Error ? error.name : ''
    const kind: CitationErrorKind = name === 'TimeoutError' || name === 'AbortError'
      ? 'timeout'
      : 'network'
    return { ok: false, kind }
  }
}

/** 单次真实请求探针（不做退避）：供验收测试记录真实 HTTP 状态码与错误分类。 */
export async function probeCitationEndpoint(url: string): Promise<CitationFetchResult> {
  return citationGlobalLimiter.run(() =>
    sourceLimiter(citationSourceOf(url)).run(() => rawFetchCitationData(url))
  )
}

// 1s / 2s / 4s 有界指数退避，最多 3 次重试；429 同时遵守 Retry-After（上限 8s）。
// 403 / 404 / parse / match 重试没有意义，直接返回明确原因。
const CITATION_RETRY_DELAYS = [1000, 2000, 4000]

async function fetchCitationData(url: string): Promise<CitationFetchResult> {
  let result = await citationGlobalLimiter.run(() =>
    sourceLimiter(citationSourceOf(url)).run(() => rawFetchCitationData(url))
  )

  for (let attempt = 0; attempt < CITATION_RETRY_DELAYS.length; attempt += 1) {
    if (result.kind !== 'rate-limit' && result.kind !== 'timeout') break
    const base = CITATION_RETRY_DELAYS[attempt]
    const retryAfter = result.kind === 'rate-limit'
      ? Math.min(result.retryAfterMs ?? 0, 8000)
      : 0
    await new Promise((resolve) => setTimeout(resolve, Math.max(base, retryAfter)))
    result = await citationGlobalLimiter.run(() =>
      sourceLimiter(citationSourceOf(url)).run(() => rawFetchCitationData(url))
    )
  }
  return result
}

export function citationErrorText(kind: CitationErrorKind | undefined, status?: number): string {
  switch (kind) {
    case 'rate-limit': return `请求过于频繁（HTTP ${status ?? 429}），请稍后重试`
    case 'forbidden': return `访问被拒绝（HTTP ${status ?? 403}）`
    case 'not-found': return `未找到论文（HTTP ${status ?? 404}）`
    case 'timeout': return '请求超时'
    case 'parse': return '返回格式异常'
    case 'match': return '未找到可信论文记录'
    case 'network':
    default:
      return typeof status === 'number' ? `网络请求失败（HTTP ${status}）` : '网络连接失败'
  }
}

async function queryCrossrefByDoi(doi: string): Promise<Candidate | null> {
  if (!doi) return null
  const data = await fetchJson(`https://api.crossref.org/works/${encodeURIComponent(doi)}`)
  return data?.message ? crossrefCandidate(data.message) : null
}

type TitleQueryOptions = { author?: string; year?: string }

function validYearOption(year?: string): string {
  return year && /^(?:19|20)\d{2}$/.test(year.trim()) ? year.trim() : ''
}

async function queryCrossrefByTitle(title: string, options: TitleQueryOptions = {}): Promise<Candidate[]> {
  if (!title) return []
  const author = (options.author ?? '').trim()
  const year = validYearOption(options.year)
  const run = async (withAuthor: boolean, withYear: boolean): Promise<Candidate[]> => {
    const params = new URLSearchParams({ 'query.title': title, rows: '5' })
    if (withAuthor && author) params.set('query.author', author)
    if (withYear && year) params.set('filter', `from-pub-date:${year}-01-01,until-pub-date:${year}-12-31`)
    const data = await fetchJson(`https://api.crossref.org/works?${params.toString()}`)
    const items = data?.message?.items
    return Array.isArray(items)
      ? items.map(crossrefCandidate).filter(Boolean) as Candidate[]
      : []
  }
  // 标题 + 作者联合匹配优先；无结果时依次退回「标题 + 年份」「仅标题」，避免字段组合过严而漏检。
  if (author) {
    const withAuthor = await run(true, false)
    if (withAuthor.length) return withAuthor
  }
  if (year) {
    const withYear = await run(false, true)
    if (withYear.length) return withYear
  }
  return run(false, false)
}

async function queryOpenAlexByTitle(title: string, options: TitleQueryOptions = {}): Promise<Candidate[]> {
  if (!title) return []
  const year = validYearOption(options.year)
  const author = (options.author ?? '').trim()
  const run = async (withYear: boolean): Promise<Candidate[]> => {
    const filter = withYear && year && !author ? `&filter=publication_year:${year}` : ''
    const url = `https://api.openalex.org/works?search=${encodeURIComponent(title)}&per-page=5${filter}`
    const data = await fetchJson(url)
    const items = data?.results
    return Array.isArray(items)
      ? items.map(openAlexCandidate).filter(Boolean) as Candidate[]
      : []
  }
  if (year && !author) {
    const withYear = await run(true)
    if (withYear.length) return withYear
  }
  return run(false)
}

const SEMANTIC_SCHOLAR_FIELDS =
  'title,authors,year,venue,abstract,externalIds,fieldsOfStudy,citationCount,referenceCount'

async function querySemanticScholarByDoi(doi: string): Promise<Candidate | null> {
  if (!doi) return null
  const url = `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doi)}?fields=${SEMANTIC_SCHOLAR_FIELDS}`
  // 基础识别也使用带退避的请求，避免与引用查询叠加成突发流量。
  const result = await fetchS2WithRetry(url)
  return result.ok && result.data?.title ? semanticScholarCandidate(result.data) : null
}

async function querySemanticScholarByTitle(title: string): Promise<Candidate[]> {
  if (!title) return []
  const url = `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(title)}&limit=5&fields=${SEMANTIC_SCHOLAR_FIELDS}`
  const result = await fetchS2WithRetry(url)
  const items = result.data?.data
  return Array.isArray(items)
    ? items.map(semanticScholarCandidate).filter(Boolean) as Candidate[]
    : []
}

async function queryDataCiteByDoi(doi: string): Promise<Candidate | null> {
  if (!doi) return null
  const data = await fetchJson(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`)
  return data?.data ? dataCiteCandidate(data.data) : null
}

async function queryEuropePmcByDoi(doi: string): Promise<Candidate[]> {
  if (!doi) return []
  const query = `DOI:"${doi.replace(/"/g, '')}"`
  const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&pageSize=5`
  const data = await fetchJson(url)
  const items = data?.resultList?.result
  return Array.isArray(items)
    ? items.map(europePmcCandidate).filter(Boolean) as Candidate[]
    : []
}

async function queryEuropePmcByTitle(title: string, options: TitleQueryOptions = {}): Promise<Candidate[]> {
  if (!title) return []
  const author = (options.author ?? '').trim()
  const year = validYearOption(options.year)
  const base = `TITLE:"${title.replace(/"/g, '').slice(0, 180)}"`
  const run = async (query: string): Promise<Candidate[]> => {
    const url = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&pageSize=5`
    const data = await fetchJson(url)
    const items = data?.resultList?.result
    return Array.isArray(items)
      ? items.map(europePmcCandidate).filter(Boolean) as Candidate[]
      : []
  }
  if (author) {
    const withAuthor = await run(`${base} AND AUTH:"${author.replace(/"/g, '')}"`)
    if (withAuthor.length) return withAuthor
  }
  if (year) {
    const withYear = await run(`${base} AND PUB_YEAR:${year}`)
    if (withYear.length) return withYear
  }
  return run(base)
}

function scoreCandidate(
  candidate: Candidate,
  local: { title: string; authors: string[]; year: string; doi: string }
): ScoreDetail {
  const exactDoi = Boolean(
    local.doi &&
    candidate.doi &&
    cleanDoi(local.doi).toLowerCase() === cleanDoi(candidate.doi).toLowerCase()
  )
  if (exactDoi) {
    return { score: 1, exactDoi: true, title: 1, authorMatch: 1, yearMatch: 1 }
  }

  const title = titleSimilarity(local.title, candidate.title)
  const localAuthors = local.authors.map((name) => normalizeTitle(name)).filter(Boolean)
  const candidateAuthors = (candidate.authors ?? []).map((name) => normalizeTitle(name)).filter(Boolean)
  const authorMatch = localAuthors.length && candidateAuthors.length
    ? localAuthors.filter((name) => candidateAuthors.some((candidateName) =>
        candidateName.includes(name) || name.includes(candidateName)
      )).length / Math.max(1, Math.min(localAuthors.length, candidateAuthors.length))
    : 0

  const yearMatch = local.year && candidate.year && local.year === candidate.year ? 1 : 0
  return {
    score: Math.min(1, title * 0.76 + authorMatch * 0.14 + yearMatch * 0.10),
    exactDoi: false,
    title,
    authorMatch,
    yearMatch
  }
}

function samePaper(a: Candidate, b: Candidate): boolean {
  if (a.doi && b.doi && cleanDoi(a.doi).toLowerCase() === cleanDoi(b.doi).toLowerCase()) return true
  return titleSimilarity(a.title, b.title) >= 0.9 &&
    (!a.year || !b.year || a.year === b.year)
}

function buildMetadata(
  local: MetadataInfo,
  accepted: Candidate | null,
  corroborating: Candidate[],
  confidence: number,
  matchStatus: MetadataInfo['matchStatus'],
  queriedAt: string,
  textExtractionStatus: MetadataInfo['textExtractionStatus'],
  titleFromFallback: boolean
): MetadataInfo {
  const result: MetadataInfo = { ...local }
  const sources: Record<string, string> = { ...local.fieldSources }
  const conflicts = [...(local.conflicts ?? [])]

  // 标题优先级：正文版面标题 > 数据库标准标题 > 文件名。
  // 本地已验证标题绝不覆盖，数据库标题另存到 databaseTitle。
  const localTitle = titleFromFallback ? '' : local.title.trim()
  result.originalTitle = localTitle
  result.databaseTitle = ''
  if (localTitle && !sources.title) sources.title = 'local_pdf'

  const assignDbField = (key: string, value: unknown, source: FieldSourceCode) => {
    const filtered = key === 'authors' || key === 'keywords'
      ? filteredList(value)
      : typeof value === 'string'
        ? filteredText(value)
        : value
    if (!hasValue(filtered)) return

    const current = (result as unknown as Record<string, unknown>)[key]
    if (hasValue(current)) {
      if (normalizeTitle(String(Array.isArray(filtered) ? filtered.join(' ') : filtered)) !==
          normalizeTitle(String(Array.isArray(current) ? current.join(' ') : current))) {
        conflicts.push(`${key}: 保留本地已验证值，${SOURCE_LABELS[source]} 值未覆盖`)
      }
      return
    }
    ;(result as unknown as Record<string, unknown>)[key] = filtered
    sources[key] = source
  }

  if (accepted) {
    const candidateFields: Array<[string, unknown]> = [
      ['authors', accepted.authors],
      ['year', accepted.year],
      ['journal', accepted.journal],
      ['doi', accepted.doi],
      ['issn', accepted.issn],
      ['eissn', accepted.eissn],
      ['abstract', accepted.abstract],
      ['keywords', accepted.keywords],
      ['publisher', accepted.publisher],
      ['volume', accepted.volume],
      ['issue', accepted.issue],
      ['pages', accepted.pages]
    ]
    for (const [key, value] of candidateFields) assignDbField(key, value, accepted.source)

    const dbTitle = filteredText(accepted.title)
    if (dbTitle) {
      result.databaseTitle = dbTitle
      if (!localTitle) {
        result.title = dbTitle
        sources.title = accepted.source
      } else {
        conflicts.push(`title: 保留本地已验证标题，${SOURCE_LABELS[accepted.source]} 标准标题仅存 databaseTitle`)
      }
    }
    if (typeof accepted.citationCount === 'number') assignDbField('citationCount', accepted.citationCount, accepted.source)
    if (typeof accepted.referenceCount === 'number') assignDbField('referenceCount', accepted.referenceCount, accepted.source)
  }

  // 其他来源只补充空的摘要/关键词与学术指标，不覆盖核心字段，也不跨论文拼接。
  for (const candidate of corroborating) {
    assignDbField('abstract', candidate.abstract, candidate.source)
    assignDbField('keywords', candidate.keywords, candidate.source)
    // 期刊身份字段：主候选没有而交叉印证候选有时补齐（DOI 查询出的 journal → ISSN 链路）。
    assignDbField('journal', candidate.journal, candidate.source)
    assignDbField('issn', candidate.issn, candidate.source)
    assignDbField('eissn', candidate.eissn, candidate.source)
    if (typeof result.citationCount !== 'number' && typeof candidate.citationCount === 'number') {
      assignDbField('citationCount', candidate.citationCount, candidate.source)
    }
    if (typeof result.referenceCount !== 'number' && typeof candidate.referenceCount === 'number') {
      assignDbField('referenceCount', candidate.referenceCount, candidate.source)
    }
  }

  // 数据库关键词单独保存：只有来自数据库的关键词才进入 databaseKeywords，原文关键词永不覆盖。
  const dbKeywordFields: Array<{ keywords?: string[]; source: FieldSourceCode }> = [
    ...(accepted ? [{ keywords: accepted.keywords, source: accepted.source }] : []),
    ...corroborating.map((candidate) => ({ keywords: candidate.keywords, source: candidate.source }))
  ]
  const databaseKeywords: string[] = []
  const seenDb = new Set<string>()
  let databaseKeywordSource = ''
  for (const entry of dbKeywordFields) {
    const list = cleanKeywordList(filteredList(entry.keywords), { max: 12 })
    if (!list.length) continue
    for (const keyword of list) {
      const key = keyword.toLowerCase()
      if (seenDb.has(key)) continue
      seenDb.add(key)
      databaseKeywords.push(keyword)
    }
    if (!databaseKeywordSource) {
      databaseKeywordSource = entry.source === 'cnki' || entry.source === 'ncpssd' || entry.source === 'pubscholar' || entry.source === 'yiigle'
        ? 'chinese_db'
        : entry.source
    }
  }
  result.databaseKeywords = databaseKeywords
  const hasOriginalKeywords = (result.originalKeywords ?? []).length > 0
  result.keywordSource = hasOriginalKeywords
    ? (databaseKeywords.length ? 'original_pdf+database' : (textExtractionStatus === 'ocr' ? 'ocr' : 'original_pdf'))
    : (databaseKeywords.length ? databaseKeywordSource || 'database' : '')
  result.keywordGeneratedAt = databaseKeywords.length || hasOriginalKeywords ? new Date().toISOString() : undefined

  const databaseCodes = Array.from(new Set(
    Object.values(sources).filter((source) => source !== 'local_pdf' && source !== 'ocr')
  )) as FieldSourceCode[]

  return {
    ...result,
    source: databaseCodes.length
      ? databaseCodes.map((code) => SOURCE_LABELS[code]).join(' · ')
      : textExtractionStatus === 'ocr'
        ? '本地 OCR'
        : (!titleFromFallback && local.title ? '本地 PDF' : ''),
    fieldSources: sources,
    conflicts,
    queriedAt,
    textExtractionStatus,
    matchStatus,
    // 没有数据库接受候选时，confidence 不是「本地识别可信度」，不得显示 35%。
    confidence: accepted ? Math.round(confidence * 100) : 0,
    matched: Boolean(accepted)
  }
}

function attachMetadataLayers(
  metadata: MetadataInfo,
  local: MetadataInfo,
  accepted: Candidate | null,
  corroborating: Candidate[],
  options: {
    exactDoi: boolean
    verified: boolean
    ocrUsed: boolean
    ocrConfidence: number
    titleFromFallback: boolean
    fallbackTitle: string
    textLayerQuality: TextLayerQuality | null
  }
): void {
  const pdfLayer: MetadataLayerValues = {}
  const ocrLayer: MetadataLayerValues = {}
  for (const field of METADATA_FIELDS) {
    if (field === 'title' && options.titleFromFallback) continue
    const value = (local as unknown as Record<string, unknown>)[field]
    if (!hasLayerValue(value as never)) continue
    const origin = local.fieldSources?.[field]
    const normalized = Array.isArray(value)
      ? (value as string[]).filter((item) => typeof item === 'string' && item.trim().length > 0)
      : String(value).trim()
    if (Array.isArray(normalized) ? normalized.length === 0 : !normalized) continue
    if (origin === 'ocr') ocrLayer[field] = normalized
    else pdfLayer[field] = normalized
  }

  const databaseLayer: MetadataLayerValues = {}
  const databaseSources: Record<string, string> = {}
  const dbCandidates: Candidate[] = []
  if (accepted) dbCandidates.push(accepted)
  dbCandidates.push(...corroborating)
  for (const candidate of dbCandidates) {
    for (const field of METADATA_FIELDS) {
      if (databaseLayer[field] !== undefined) continue
      const value = (candidate as unknown as Record<string, unknown>)[field]
      if (!hasLayerValue(value as never)) continue
      databaseLayer[field] = Array.isArray(value)
        ? (value as string[]).map((item) => String(item).trim()).filter(Boolean)
        : String(value).trim()
      databaseSources[field] = candidate.source
    }
  }

  const layers = buildMetadataLayers({
    pdf: pdfLayer,
    ocr: ocrLayer,
    database: databaseLayer,
    databaseSources,
    exactDoi: options.exactDoi,
    databaseVerified: options.verified,
    ocrConfidence: options.ocrConfidence,
    fallbackTitle: options.titleFromFallback ? options.fallbackTitle : undefined
  })

  // 将最终解析结果与分层结果对齐：除关键词以外，分层优先级就是最终展示口径。
  for (const field of METADATA_FIELDS) {
    if (field === 'keywords') continue
    const resolved = layers.resolvedMetadata[field]
    if (hasLayerValue(resolved as never)) {
      ;(metadata as unknown as Record<string, unknown>)[field] = resolved
      const evidence = layers.fieldEvidence[field]
      // 文件名回退只用于界面展示，不记录为可信字段来源，也不得进入 originalTitle。
      if (evidence?.source && evidence.layer !== 'fallback') metadata.fieldSources[field] = evidence.source
    }
  }
  // 关键词保持三类分离：resolvedMetadata.keywords 记录原文关键词（无原文时记录数据库/AI 兼容值）。
  const originalKw = metadata.originalKeywords ?? []
  const dbKw = metadata.databaseKeywords ?? []
  if (originalKw.length) layers.resolvedMetadata.keywords = originalKw
  else if (dbKw.length) layers.resolvedMetadata.keywords = dbKw
  if (originalKw.length) layers.fieldEvidence.keywords = {
    value: originalKw,
    source: metadata.fieldSources?.keywords ?? (options.ocrUsed ? 'ocr' : 'local_pdf'),
    layer: options.ocrUsed ? 'ocr' : 'pdf',
    confidence: options.ocrUsed ? Math.max(40, options.ocrConfidence) : 88,
    verified: false,
    status: 'resolved'
  }
  metadata.metadataLayers = layers
  const completeness = computeCompleteness({
    title: metadata.title,
    authors: metadata.authors,
    year: metadata.year,
    journal: metadata.journal,
    doi: metadata.doi,
    volume: metadata.volume,
    issue: metadata.issue,
    pages: metadata.pages,
    abstract: metadata.abstract,
    keywords: originalKw.length ? originalKw : dbKw
  })
  metadata.completeness = completeness

  const localHasAny = Boolean(
    (!options.titleFromFallback && metadata.originalTitle?.trim()) ||
    local.authors.length ||
    local.year ||
    local.doi ||
    local.journal
  )
  const localCore = Boolean(
    (!options.titleFromFallback && metadata.originalTitle?.trim()) &&
    (local.authors.length > 0 || Boolean(local.doi))
  )
  metadata.localParseStatus = localCore ? 'success' : localHasAny ? 'partial' : 'failed'
  const pdfTextStatus: 'success' | 'empty' | 'garbled' | 'failed' =
    options.textLayerQuality?.status === 'good'
      ? 'success'
      : options.textLayerQuality?.status === 'garbled'
        ? 'garbled'
        : options.textLayerQuality?.status === 'empty'
          ? 'empty'
          : 'failed'
  metadata.recognitionStatus = {
    pdfText: pdfTextStatus,
    ocr: metadata.ocrStatus?.stage ?? (options.ocrUsed ? 'done' : 'not-needed'),
    localParse: metadata.localParseStatus,
    databaseMatch: metadata.matchStatus,
    completeness
  }
}

// ---------------------------------------------------------------------------
// 学术引用指标（独立于基础元数据识别；结果写入 metadata.citationMetrics）
//
// Google Scholar 没有官方公开引用次数 API。Zotero 官方 Google Scholar translator
// （AGPL-3.0）通过抓取 Scholar 页面补全书目信息，且内置 2s 延迟；它本身并不读取
// "Cited by N"。本环境对该页面的真实请求被 302 重定向到 google.com/sorry 验证码
// 拦截页。为遵守服务条款，这里不抓取、不绕过，明确标记 unsupported，绝不伪造数字。
// ---------------------------------------------------------------------------

function citationIdentifier(input: CitationQueryInput): string {
  return cleanDoi(input.doi) || normalizeTitle(input.title).slice(0, 80)
}

function citationFailure(
  source: CitationMetric['source'],
  input: CitationQueryInput,
  kind: CitationErrorKind,
  status?: number
): CitationMetric {
  const at = new Date().toISOString()
  return {
    source,
    count: undefined,
    citationCount: undefined,
    queriedAt: at,
    lastAttemptAt: at,
    status: 'failed',
    fromCache: false,
    paperIdentifier: citationIdentifier(input),
    error: citationErrorText(kind, status),
    errorKind: kind,
    httpStatus: status
  }
}

function citationSuccess(
  source: CitationMetric['source'],
  citationCount: number,
  identifier: string,
  sourceUrl: string,
  note?: string
): CitationMetric {
  const at = new Date().toISOString()
  return {
    source,
    count: citationCount,
    citationCount,
    queriedAt: at,
    lastAttemptAt: at,
    lastSuccessfulAt: at,
    fromCache: false,
    status: 'success',
    paperIdentifier: identifier,
    sourceUrl,
    note
  }
}

function scholarUnsupported(input: CitationQueryInput): CitationMetric {
  const at = new Date().toISOString()
  return {
    source: 'Google Scholar',
    count: undefined,
    citationCount: undefined,
    queriedAt: at,
    lastAttemptAt: at,
    status: 'unsupported',
    fromCache: false,
    paperIdentifier: citationIdentifier(input),
    note: 'Google Scholar 无官方公开引用次数 API；自动访问会触发验证码拦截，未抓取、不伪造数据。'
  }
}

// ---------------------------------------------------------------------------
// 缓存与时间管理：唯一的合并入口。
// 识别流程与手动刷新都经由 queryCitationMetrics -> mergeCitationMetrics，
// 保证两条路径的「成功覆盖 / 失败保留缓存」行为完全一致。
// ---------------------------------------------------------------------------

/** 读取归一化：兼容只有 citationCount / queriedAt 的旧 localStorage 记录。 */
export function normalizeCitationMetric(metric: CitationMetric): CitationMetric {
  const count = typeof metric.count === 'number'
    ? metric.count
    : typeof metric.citationCount === 'number' ? metric.citationCount : undefined
  const lastAttemptAt = metric.lastAttemptAt || metric.queriedAt || ''
  const lastSuccessfulAt = metric.lastSuccessfulAt ||
    (metric.status === 'success' && typeof count === 'number'
      ? metric.queriedAt || lastAttemptAt || undefined
      : undefined)

  return {
    ...metric,
    count,
    citationCount: count,
    queriedAt: lastAttemptAt,
    lastAttemptAt,
    lastSuccessfulAt,
    error: metric.status === 'success' ? undefined : metric.error
  }
}

/**
 * 成功：count / lastSuccessfulAt / lastAttemptAt 全部更新，清除 error，status=success。
 * 失败：保留之前真实的 count 与 lastSuccessfulAt，只更新 lastAttemptAt / status / error，
 *       并把 fromCache 置为 true 供前端提示「正在显示缓存数据」。
 * 从未成功：count 保持 undefined，绝不把 null/undefined 转成 0。
 */
export function mergeCitationMetrics(
  previous: CitationMetric[] | undefined,
  fresh: CitationMetric[]
): CitationMetric[] {
  const oldBySource = new Map<CitationMetric['source'], CitationMetric>()
  for (const entry of previous ?? []) {
    if (entry && entry.source) oldBySource.set(entry.source, normalizeCitationMetric(entry))
  }

  return fresh.map((entry) => {
    const next = normalizeCitationMetric(entry)
    const old = oldBySource.get(next.source)

    if (next.status === 'success' && typeof next.count === 'number') {
      return {
        ...(old ?? {}),
        ...next,
        count: next.count,
        citationCount: next.count,
        lastSuccessfulAt: next.lastSuccessfulAt ?? next.lastAttemptAt,
        lastAttemptAt: next.lastAttemptAt,
        queriedAt: next.lastAttemptAt || next.queriedAt,
        fromCache: false,
        error: undefined,
        errorKind: undefined,
        httpStatus: next.httpStatus
      }
    }

    if (next.status === 'unsupported') {
      return {
        ...(old ?? {}),
        ...next,
        count: undefined,
        citationCount: undefined,
        lastSuccessfulAt: undefined,
        fromCache: false
      }
    }

    const cachedCount = old && old.status !== 'unsupported' ? old.count : undefined
    const hasCache = typeof cachedCount === 'number'
    return {
      ...(old ?? {}),
      ...next,
      count: hasCache ? cachedCount : undefined,
      citationCount: hasCache ? cachedCount : undefined,
      lastSuccessfulAt: hasCache ? (old?.lastSuccessfulAt ?? old?.queriedAt) : undefined,
      lastAttemptAt: next.lastAttemptAt,
      queriedAt: next.lastAttemptAt || next.queriedAt,
      fromCache: hasCache
    }
  })
}

// 数据新鲜度：仅依据 lastSuccessfulAt，绝不因为数据较旧就判定引用次数错误或清空它。
export type CitationFreshnessLevel = 'latest' | 'normal' | 'stale' | 'outdated' | 'unknown'

export const citationFreshnessLabels: Record<CitationFreshnessLevel, string> = {
  latest: '最新',
  normal: '正常',
  stale: '可能过期',
  outdated: '数据较旧',
  unknown: '无成功记录'
}

const DAY_MS = 24 * 60 * 60 * 1000

export function citationFreshness(
  lastSuccessfulAt?: string,
  now: number = Date.now()
): { level: CitationFreshnessLevel; label: string; ageMs?: number } {
  if (!lastSuccessfulAt) return { level: 'unknown', label: citationFreshnessLabels.unknown }
  const timestamp = Date.parse(lastSuccessfulAt)
  if (!Number.isFinite(timestamp)) return { level: 'unknown', label: citationFreshnessLabels.unknown }
  const ageMs = Math.max(0, now - timestamp)
  const level: CitationFreshnessLevel =
    ageMs < DAY_MS ? 'latest' :
    ageMs < 7 * DAY_MS ? 'normal' :
    ageMs < 30 * DAY_MS ? 'stale' : 'outdated'
  return { level, label: citationFreshnessLabels[level], ageMs }
}

// titleMatch：DOI 精确命中时不再做标题相似度过滤。
// 之前 DOI 返回的正式标题（带副标题）与 PDF 短标题相似度可能低于 0.5，
// 明明 DOI 已经精确命中却被判为「不匹配」，这是引用数据丢失的隐蔽原因之一。
function doiMatches(returnedDoi: string, queryDoi: string): boolean {
  const left = cleanDoi(returnedDoi).toLowerCase()
  const right = cleanDoi(queryDoi).toLowerCase()
  return left.length > 0 && left === right
}

function sameS2Paper(input: CitationQueryInput, paper: any): boolean {
  if (paper?.externalIds?.DOI) {
    return doiMatches(String(paper.externalIds.DOI), input.doi)
  }
  if (!input.title || !paper?.title) return true
  return titleSimilarity(input.title, paper.title) >= 0.5
}

async function queryOpenAlexCitation(input: CitationQueryInput): Promise<CitationMetric> {
  try {
    let work: any = null

    if (input.doi) {
      const doiValue = cleanDoi(input.doi)
      // 两种写法 OpenAlex 都返回 200；保留 encodeURIComponent 以兼容 DOI 中的特殊字符。
      const byDoi = await fetchCitationData(
        `https://api.openalex.org/works/doi:${encodeURIComponent(doiValue)}`
      )
      if (byDoi.ok && byDoi.data?.id) {
        if (!doiMatches(String(byDoi.data.doi ?? ''), doiValue) && byDoi.data.doi) {
          // DOI 返回了另一篇论文，属于错配，绝不能取它的引用数。
          return citationFailure('OpenAlex', input, 'match')
        }
        work = byDoi.data
      }
    }

    // DOI 精确查询没有结果且不是网络失败时，用标题检索并按作者/年份验证。
    if (!work && input.title) {
      // 429/403 时不应立即再发一个标题请求，会加剧限流；直接返回明确原因。
      const data = await fetchCitationData(
        `https://api.openalex.org/works?search=${encodeURIComponent(input.title)}&per-page=5`
      )
      if (!data.ok && (data.kind === 'rate-limit' || data.kind === 'forbidden')) {
        return citationFailure('OpenAlex', input, data.kind ?? 'network', data.status)
      }
      const items: any[] = Array.isArray(data?.data?.results) ? data.data.results : []
      work = items.find((item) => {
        if (titleSimilarity(input.title, item.title) < 0.72) return false
        const authors = Array.isArray(item.authorships)
          ? item.authorships.map((entry: any) => normalizeTitle(entry.author?.display_name ?? ''))
          : []
        const localAuthors = input.authors.map(normalizeTitle)
        const authorMatch = localAuthors.length > 0 && authors.length > 0 &&
          localAuthors.some((name) => authors.some((other) => other.includes(name) || name.includes(other)))
        const yearMatch = Boolean(input.year && String(item.publication_year) === input.year)
        return authorMatch || yearMatch
      })
      if (!work && !data.ok) {
        return citationFailure('OpenAlex', input, data.kind ?? 'network', data.status)
      }
    }

    if (work && typeof work.cited_by_count === 'number') {
      return citationSuccess(
        'OpenAlex',
        work.cited_by_count,
        String(work.doi ?? work.id ?? citationIdentifier(input)),
        String(work.id ?? '')
      )
    }

    return citationFailure('OpenAlex', input, 'match')
  } catch {
    return citationFailure('OpenAlex', input, 'network')
  }
}

// 引用指标只需要计数字段。S2 对含 abstract/fieldsOfStudy 的重字段请求会返回 429，
// 因此这里使用独立的精简字段列表，与基础识别的 SEMANTIC_SCHOLAR_FIELDS 分开。
const CITATION_S2_FIELDS = 'title,citationCount,referenceCount,year,externalIds,paperId'

// S2 无密钥接口对突发请求返回 429。退避策略已统一收敛到 fetchCitationData：
// 1s/2s/4s 有界指数退避 + Retry-After；403 / 404 / 解析错误不重试，
// 也绝不把失败伪装成 0。基础识别的 S2 请求复用同一限流器。
async function fetchS2WithRetry(url: string): Promise<CitationFetchResult> {
  return fetchCitationData(url)
}

async function querySemanticScholarCitation(input: CitationQueryInput): Promise<CitationMetric> {
  // 复用识别阶段已经真实取到的 S2 计数，避免同一篇论文短时间内被请求多次触发 429。
  // hint 只在计数为真实数字时生效，绝不构造数字。
  if (input.s2CitationHint && typeof input.s2CitationHint.citationCount === 'number') {
    const hint = input.s2CitationHint
    return citationSuccess(
      'Semantic Scholar',
      hint.citationCount,
      cleanDoi(String(hint.doi ?? '')) || String(hint.paperId ?? citationIdentifier(input)),
      hint.paperId ? `https://www.semanticscholar.org/paper/${hint.paperId}` : '',
      '复用本次识别已获取的计数，未重复请求'
    )
  }

  try {
    let paper: any = null
    let lastFailure: CitationFetchResult | null = null

    if (input.doi) {
      const doiValue = cleanDoi(input.doi)
      const byDoi = await fetchS2WithRetry(
        `https://api.semanticscholar.org/graph/v1/paper/DOI:${encodeURIComponent(doiValue)}?fields=${CITATION_S2_FIELDS}`
      )
      if (byDoi.ok && byDoi.data?.title) {
        if (!sameS2Paper(input, byDoi.data)) {
          return citationFailure('Semantic Scholar', input, 'match')
        }
        paper = byDoi.data
      } else if (!byDoi.ok) {
        lastFailure = byDoi
      }
    }

    // DOI 明确 404 或没有 DOI 时才回退标题检索；429/403 直接暴露原因，不叠加请求。
    const canFallbackByTitle = !paper && input.title && (
      !lastFailure || lastFailure.kind === 'not-found' || lastFailure.kind === 'match'
    )
    if (canFallbackByTitle) {
      const data = await fetchS2WithRetry(
        `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(input.title)}&limit=5&fields=${CITATION_S2_FIELDS}`
      )
      if (data.ok) {
        const items: any[] = Array.isArray(data.data?.data) ? data.data.data : []
        paper = items.find((item) => {
          if (titleSimilarity(input.title, item.title) < 0.72) return false
          const authors = Array.isArray(item.authors)
            ? item.authors.map((entry: any) => normalizeTitle(entry.name ?? ''))
            : []
          const localAuthors = input.authors.map(normalizeTitle)
          const authorMatch = localAuthors.length > 0 && authors.length > 0 &&
            localAuthors.some((name) => authors.some((other) => other.includes(name) || name.includes(other)))
          const yearMatch = Boolean(input.year && String(item.year) === input.year)
          return authorMatch || yearMatch
        })
      } else if (!lastFailure) {
        lastFailure = data
      }
    }

    if (paper && typeof paper.citationCount === 'number') {
      const paperId = String(paper.paperId ?? '')
      const doi = cleanDoi(String(paper.externalIds?.DOI ?? paper.externalIds?.doi ?? ''))
      return citationSuccess(
        'Semantic Scholar',
        paper.citationCount,
        doi || paperId || citationIdentifier(input),
        paperId ? `https://www.semanticscholar.org/paper/${paperId}` : '',
        typeof paper.referenceCount === 'number'
          ? `参考文献数 ${paper.referenceCount}（独立指标，不参与识别判定）`
          : undefined
      )
    }

    if (lastFailure && lastFailure.kind) {
      return citationFailure('Semantic Scholar', input, lastFailure.kind, lastFailure.status)
    }
    return citationFailure('Semantic Scholar', input, 'match')
  } catch {
    return citationFailure('Semantic Scholar', input, 'network')
  }
}

// 进程内短期去重/缓存：同一 DOI（或同一标题）在 30s 内的重复查询合并为同一个 Promise，
// 既避免识别流程与手动刷新叠加请求，也不会把失败结果长期缓存掉（失败即清除，保留恢复机制）。
const CITATION_QUERY_TTL_MS = 30_000
const citationQueryCache = new Map<string, { at: number; promise: Promise<CitationMetric[]> }>()

function citationQueryKey(input: CitationQueryInput): string {
  return [
    cleanDoi(input.doi).toLowerCase(),
    normalizeTitle(input.title),
    input.year,
    input.authors.length,
    input.s2CitationHint ? 'hint' : 'live'
  ].join('|')
}

async function runCitationQueries(input: CitationQueryInput): Promise<CitationMetric[]> {
  // 每个来源都包一层 catch：一个来源抛异常不会阻断其他来源。
  const [openAlex, semanticScholar] = await Promise.all([
    queryOpenAlexCitation(input).catch(() => citationFailure('OpenAlex', input, 'network')),
    querySemanticScholarCitation(input).catch(() => citationFailure('Semantic Scholar', input, 'network'))
  ])

  return [scholarUnsupported(input), openAlex, semanticScholar]
}

/**
 * 三个引用数据源的公共入口。每个来源独立查询、独立失败；不修改基础元数据，
 * 也不把不同来源的引用次数相加。Google Scholar 固定为 unsupported。
 * 返回值是「已与 previousMetrics 合并」的最终指标，渲染层直接使用即可。
 */
export async function queryCitationMetrics(input: CitationQueryInput): Promise<CitationMetric[]> {
  const key = citationQueryKey(input)
  const cached = citationQueryCache.get(key)
  let promise: Promise<CitationMetric[]>

  if (cached && Date.now() - cached.at < CITATION_QUERY_TTL_MS) {
    promise = cached.promise
  } else {
    promise = runCitationQueries(input)
    citationQueryCache.set(key, { at: Date.now(), promise })
  }

  const fresh = await promise
  // 全部失败时不占用缓存，下一次刷新仍会真实重试（必须保留失败恢复机制）。
  if (fresh.every((metric) => metric.status !== 'success')) citationQueryCache.delete(key)

  return mergeCitationMetrics(input.previousMetrics, fresh)
}

/**
 * 终态判定的唯一入口。App.tsx 只展示这里返回的 status，不再自行重判。
 *
 * 标题是否来自文件本身由 titleFromFallback 标记决定，而不是和文件名做字符串比较：
 * PDF 内嵌标题恰好等于文件名时，仍是真实提取到的标题。
 * 摘要与关键词是可选字段，不参与成功判定，也不因缺失而降级。
 */
function determineMetadataStatus(
  local: MetadataInfo,
  merged: MetadataInfo,
  verified: boolean,
  titleFromFallback: boolean,
  matchStatus: MetadataInfo['matchStatus']
): MetadataStatus {
  const hasLocalEvidence = Boolean(
    (!titleFromFallback && isValidMetadataValue(local.title)) ||
    local.authors.some(isValidMetadataValue) ||
    isValidMetadataValue(local.year) ||
    isValidMetadataValue(local.doi)
  )

  // 标题、作者都是占位文字时，即使数字上取到了两个字段也不能算部分识别成功。
  if (!hasLocalEvidence && matchStatus !== 'success') return 'failed'

  const titleIsReal = !titleFromFallback || matchStatus === 'success'
  const keyFieldsComplete = Boolean(
    titleIsReal &&
    isValidMetadataValue(merged.title) &&
    merged.authors.some(isValidMetadataValue) &&
    isValidMetadataValue(merged.year) &&
    (isValidMetadataValue(merged.doi) || isValidMetadataValue(merged.journal))
  )

  return keyFieldsComplete && verified && matchStatus === 'success' ? 'success' : 'partial'
}

export type IdentifyPdfAiOptions = {
  /** AI 多模态识别配置（baseURL / apiKey / model）；无可靠数据库结果时才调用。 */
  aiConfig?: AiProviderConfig
  /** 自定义中文源顺序；默认 PubScholar → NCPSSD → CNKI → Yiigle。 */
  chineseSourceOrder?: Array<'pubscholar' | 'cnki' | 'ncpssd' | 'yiigle'>
  /** 是否启用中文数据源（默认 true）。 */
  enableChineseSources?: boolean
}

/**
 * 原生 Tesseract 只返回页文本（无逐词坐标）时，把 OCR 文本按行重建为 PdfTextLine，
 * 结构与 PDF.js / tesseract.js 的行一致，供版面分析与元数据解析使用。
 */
function rebuildOcrLinesFromText(
  text: string,
  pageNumber: number,
  pageSize: { width: number; height: number; rotation: number } | undefined,
  startIndex: number
): PdfTextLine[] {
  const size = pageSize ?? { width: 612, height: 792, rotation: 0 }
  const lines: PdfTextLine[] = []
  const rowHeight = 18
  let y = size.height - 60
  let index = startIndex
  // OCR 文本没有字号，靠位置与内容推断标题行：页面上部、长度适中、不像是摘要/关键词/单位/DOI 的
  // 第一段文字行，给较大字号，让版面分析的标题评分能选中它。
  const rawLines = text.split('\n').map((line) => line.trim())
  let titleCandidateIndex = -1
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]
    if (!line) continue
    if (/^(?:摘要|abstract|关键词|keywords?|doi|收稿|基金|作者简介|中图分类号)/i.test(line)) break
    if (line.length >= 6 && line.length <= 60 && /[\p{Script=Han}A-Za-z]/u.test(line)) {
      titleCandidateIndex = i
      break
    }
  }
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]
    if (!line) { y -= rowHeight * 0.5; continue }
    const isTitleCandidate = i === titleCandidateIndex
    const fontSize = isTitleCandidate ? 21 : 12
    lines.push({
      text: line,
      x: isTitleCandidate ? 90 : 48,
      y,
      width: Math.max(40, Math.min(size.width - 96, line.length * fontSize * 0.62)),
      fontSize,
      fontName: isTitleCandidate ? 'ocr-title' : 'ocr',
      bold: isTitleCandidate,
      pageNumber,
      index: index++,
      pageWidth: size.width,
      pageHeight: size.height,
      rotation: 0,
      column: 0
    })
    y -= rowHeight
  }
  return lines
}

export type PdfTextFieldExtraction = {
  abstract: string
  keywords: string[]
}

/**
 * 轻量提取本地 PDF 的摘要 / 关键词（仅解析前两页本地文字层，不联网、不 OCR）。
 * 用于详情页对历史记录补全缺失摘要，避免重新执行完整识别流程。
 */
export async function extractPdfTextFields(
  fileName: string,
  bytes: Uint8Array
): Promise<PdfTextFieldExtraction> {
  const extracted = await extractPdf(bytes, 2)
  const text = extracted.text
  if (!text.trim()) return { abstract: '', keywords: [] }
  const pageTexts = [...extracted.pageTexts]
  const lines = [...extracted.lines]
    .sort((a, b) => a.pageNumber - b.pageNumber || a.index - b.index)
    .map((line, index) => ({ ...line, index }))
  const analysis = analyzeLayout(lines)
  const embeddedTitle = typeof extracted.info.Title === 'string' ? extracted.info.Title : ''
  const parsed = parsePaper({
    lines,
    text,
    pageTexts,
    fileName,
    embeddedTitle,
    sourceHint: 'local_pdf',
    analysis
  })
  const abstract = normalizePdfLine(normalizePdfText(parsed.metadata.abstract).replace(/\n/g, ' '))
  const keywords = (parsed.metadata.keywords ?? [])
    .map((item) => normalizePdfLine(item))
    .filter(Boolean)
  return { abstract, keywords }
}

export async function identifyPdf(
  fileName: string,
  bytes: Uint8Array,
  onProgress: (progress: Omit<MetadataProgress, 'id'>) => void,
  aiOptions: IdentifyPdfAiOptions = {}
): Promise<MetadataResult> {
  const report = (stage: MetadataStage, percent: number, message: string) => {
    onProgress({ stage, percent, message })
  }

  const fallbackTitle = fileName.replace(/\.pdf$/i, '')
  // 深拷贝可变字段，避免同进程多次识别共享 EMPTY_METADATA 的 fieldSources 对象。
  const localMetadata: MetadataInfo = {
    ...EMPTY_METADATA,
    title: fallbackTitle,
    authors: [],
    keywords: [],
    affiliations: [],
    conflicts: [],
    parseDetails: {},
    fieldSources: {}
  }
  let textExtractionStatus: MetadataInfo['textExtractionStatus'] = 'failed'
  let titleFromFallback = true
  let queriedAt = ''
  // 三个独立状态：文本层/OCR 提取 → 元数据解析 → 数据库匹配，互不混淆。
  let ocrStage: 'not-needed' | 'done' | 'failed' | 'skipped' = 'not-needed'
  let ocrConfidence = 0
  let textLayerQuality: TextLayerQuality | null = null

  try {
    report('reading', 8, '正在读取 PDF 文件')
    const extracted = await extractPdf(bytes)
    report('extracting', 28, '正在提取文档文本与 PDF 内嵌信息')
    const pageTexts = [...extracted.pageTexts]
    let text = extracted.text
    // PDF Info.Title 只是一路候选；正文版面标题优先，由解析器/验证器仲裁。
    const embeddedTitle = filteredText(extracted.info.Title)
    let ocrUsed = false
    let ocrText = ''
    const ocrLines: PdfTextLine[] = []

    // 逐页判断文本层是否足够：混合型 PDF（部分文字页 + 部分扫描页）也必须 OCR。
    // 质量分类：good=可解析；garbled=有文本但乱码，不直接判为无文本层，尝试 OCR 修复；
    // empty=几乎无有效文本（可能没有文本层）。
    const pageQualities = extracted.pageQualities

    const ocrTriggerPages: Array<{ page: number; reason: 'empty' | 'garbled' | 'low-text' }> = []
    pageQualities.forEach((quality, index) => {
      if (quality.status === 'garbled') {
        ocrTriggerPages.push({ page: index + 1, reason: 'garbled' })
      } else if (quality.status === 'empty') {
        // 几乎没有有效文本（可能是扫描页或空白页）才触发 OCR。
        ocrTriggerPages.push({ page: index + 1, reason: 'empty' })
      }
    })
    // 注意：不再用「字数少」当 OCR 触发条件——真实论文封面页常常只有 30–60 个字（标题/作者/日期），
    // 文本层是好的，OCR 反而会引入噪声并破坏标题。只有空页 / 乱码页 / 文本层几乎无内容才 OCR。
    const pagesNeedingOcr = ocrTriggerPages.map((entry) => entry.page)
    // 记录文本层质量，供后续字段置信度与诊断使用（不改动既有字段语义）。
    extracted.pageQualities = pageQualities

    if (pagesNeedingOcr.length > 0) {
      try {
        report('extracting', 33, `检测到 ${pagesNeedingOcr.length} 页文本不足，正在启动本地 OCR`)
        // 唯一 OCR 路径：随应用分发的原生 Tesseract（pdftoppm 渲染 + tesseract.exe 识别）。
        const native = await import('./nativeOcrService')
        if (!native.isNativeOcrAvailable()) {
          console.error('[CiteWeave NativeOCR] 本地 OCR 组件不可用，跳过识别')
          report('extracting', 44, '本地 OCR 组件不可用，跳过识别')
          ocrStage = 'failed'
        } else {
          const res = await native.runNativeOcr(bytes, {
            pages: pagesNeedingOcr,
            language: 'chi_sim+eng',
            onProgress: (progress) => {
              report('extracting', 34 + Math.round(progress.percent * 0.1), progress.message)
            }
          })
          for (const page of res.pages) {
            const recognized = page.text.trim()
            if (!recognized) continue
            const index = page.pageNumber - 1
            const existing = (pageTexts[index] ?? '').trim()
            pageTexts[index] = existing && existing !== recognized
              ? `${existing}\n${recognized}`
              : recognized
            ocrUsed = true
            // 原生 Tesseract 不返回逐词坐标（除非 tsv），用页文本重建行信息。
            ocrLines.push(...rebuildOcrLinesFromText(recognized, page.pageNumber, extracted.pageSizes[index], extracted.lines.length + ocrLines.length))
          }
          ocrText = res.text
          text = pageTexts.join('\n\n')
          const conf = res.pages.map((p) => p.confidence).filter((v) => v > 0)
          ocrConfidence = conf.length ? Math.round(conf.reduce((s, v) => s + v, 0) / conf.length) : 0
          ocrStage = res.failedPages.length === pagesNeedingOcr.length ? 'failed' : 'done'
          if (res.cacheHit) report('extracting', 44, '已复用本地 OCR 缓存')
        }
      } catch (err) {
        // OCR 失败不改变失败语义，只记录日志，避免把空文本伪装成成功。
        console.error('[CiteWeave OCR] 本地 OCR 识别失败', err)
        report('extracting', 44, 'OCR 识别失败，将继续使用已有文本')
        ocrStage = 'failed'
      }
    }

    // 合成文字层纠错：扫描件转出的 PDF（CAJ→PDF 等）内嵌的是第三方 OCR 文字层，
    // 汉字有错字、数字与拉丁字母整体丢失。这里用自有 OCR 与文档内自投票做逐处裁决，
    // 而不是整层覆盖——实测两路 OCR 各有对错，覆盖式替换会让正文更差。
    const synthetic = detectSyntheticTextLayer(extracted.info)
    let fusionReport: FusionReport | null = null
    if (synthetic.synthetic) {
      try {
        const native = await import('./nativeOcrService')
        if (native.isNativeOcrAvailable()) {
          const ocrPagesNeeded = Array.from(
            { length: Math.min(3, Math.max(1, extracted.pageTexts.length)) },
            (_, index) => index + 1
          )
          report('extracting', 45, '检测到第三方 OCR 文字层，正在核对并纠错')
          const res = await native.runNativeOcr(bytes, {
            pages: ocrPagesNeeded,
            language: 'chi_sim+eng',
            onProgress: (progress) => {
              report('extracting', 46 + Math.round(progress.percent * 0.02), progress.message)
            }
          })
          const baseLines = [...extracted.lines, ...ocrLines]
          const fused = fuseTextLayer({
            lines: baseLines.map((line) => ({
              pageNumber: line.pageNumber,
              text: line.text,
              index: line.index
            })),
            pageTexts,
            extraPageTexts: extracted.allPageTexts.slice(extracted.pageTexts.length),
            ocrPages: res.pages,
            info: extracted.info
          })
          if (fused.report.repairs.length) {
            fused.lines.forEach((fusedLine, index) => {
              const target = baseLines[index]
              if (target && target.text !== fusedLine.text) target.text = fusedLine.text
            })
            pageTexts.splice(0, pageTexts.length, ...fused.pageTexts)
            text = pageTexts.join('\n\n')
            fusionReport = fused.report
            console.log(
              '[CiteWeave 合成文字层纠错]',
              fused.report.signal,
              `修复 ${fused.report.repairs.length} 处，改写 ${fused.report.stats.linesRepaired} 行，` +
              `回填 ASCII ${fused.report.stats.latinCharsRestored} 个`
            )
          }
        }
      } catch (err) {
        // 纠错失败不影响原有提取结果，只记录日志。
        console.error('[CiteWeave 合成文字层纠错] 失败，保留原始文字层', err)
      }
    }

    // 扫描页 OCR 词坐标与文本层行统一进入版面分析，避免两套解析逻辑。
    const allLines = [...extracted.lines, ...ocrLines]
      .sort((a, b) => a.pageNumber - b.pageNumber || a.index - b.index)
      .map((line, index) => ({ ...line, index }))
    textExtractionStatus = ocrUsed ? 'ocr' : text.trim() ? 'success' : 'failed'
    // 记录首页/整体文本层质量，供字段置信度使用（不改变已有提取逻辑）。
    textLayerQuality = pageQualities[0] ?? assessTextLayerQuality(text)

    const analysis = analyzeLayout(allLines)
    const parsed = parsePaper({
      lines: allLines,
      text,
      pageTexts,
      fileName,
      embeddedTitle,
      sourceHint: ocrUsed ? 'ocr' : 'local_pdf',
      analysis
    })
    const validated = {
      ...parsed.metadata,
      title: normalizePdfLine(parsed.metadata.title),
      abstract: normalizePdfLine(normalizePdfText(parsed.metadata.abstract).replace(/\n/g, ' ')),
      keywords: parsed.metadata.keywords.map(normalizePdfLine)
    }
    titleFromFallback = !validated.title
    const localTitle = validated.title

    const originOf = (value: string | string[]): FieldSourceCode => {
      if (!ocrUsed) return 'local_pdf'
      const values = Array.isArray(value) ? value : [value]
      return values.some((item) => item && ocrText.includes(item)) ? 'ocr' : 'local_pdf'
    }

    const embeddedAuthors = filteredList(String(extracted.info.Author ?? '').split(/[;,，；]/))
      .map(validateAuthor)
      .filter(Boolean)
    const authors = validated.authors.length ? validated.authors : embeddedAuthors
    const localDoi = extractDoi(text) || cleanDoi(String(extracted.info.DOI ?? extracted.publicationDoi ?? ''))
    const localYear = validated.year
    // 本地解析出的期刊名/卷期页码此前没有并入 localMetadata（字段映射遗漏），
    // 导致中文论文识别出刊名后期刊指标模块仍拿到空 journalTitle。
    const localJournal = /^(?:学位论文|会议论文)$/.test(validated.journal) ? '' : validated.journal
    const localIssns = extractIssnsFromText(text)
    const localPublisher = extractPublisherFromText(text)
    const localFields: Array<[string, string | string[]]> = [
      ['title', localTitle],
      ['authors', authors],
      ['year', localYear],
      ['doi', localDoi],
      ['abstract', validated.abstract],
      ['keywords', validated.keywords],
      ['affiliations', validated.affiliations],
      ['journal', localJournal],
      ['volume', validated.volume],
      ['issue', validated.issue],
      ['pages', validated.pages],
      ['issn', localIssns.issn],
      ['eissn', localIssns.eissn],
      ['publisher', localPublisher]
    ]

    localMetadata.title = localTitle || fallbackTitle
    localMetadata.authors = authors
    localMetadata.year = localYear
    localMetadata.doi = localDoi
    localMetadata.abstract = validated.abstract
    localMetadata.keywords = validated.keywords
    localMetadata.journal = localJournal
    localMetadata.volume = validated.volume
    localMetadata.issue = validated.issue
    localMetadata.pages = validated.pages
    localMetadata.issn = localIssns.issn || undefined
    localMetadata.eissn = localIssns.eissn || undefined
    localMetadata.publisher = localPublisher
    // 原文关键词单独保存：来自 PDF 文本层 / 本地 OCR，永不与数据库/AI 关键词混用。
    localMetadata.originalKeywords = validated.keywords.slice()
    localMetadata.affiliations = validated.affiliations
    localMetadata.textExtractionStatus = textExtractionStatus
    localMetadata.parseDetails = {
      language: validated.language,
      raw: parsed.raw,
      diagnostics: parsed.diagnostics
    }
    for (const [key, value] of localFields) {
      if (hasValue(value)) localMetadata.fieldSources[key] = originOf(value)
    }

    // 文本层失败只是 OCR 状态，不再直接抛出并判成识别失败；
    // 只要 PDF 内嵌标题存在，就继续尝试数据库查询。
    report('doi', 46, localDoi ? `已检测到 DOI：${localDoi}` : '未发现 DOI，将按标题检索')

    const candidates: Candidate[] = []

    if (localDoi) {
      report('matching', 58, '正在按 DOI 查询 Crossref、DataCite、Semantic Scholar、Europe PMC 与期刊官网')
      // 每个数据源独立超时与容错：一个慢源不拖垮整次识别（Crossref 通常最快）。
      const safe = <T,>(p: Promise<T>, fallback: T): Promise<T> =>
        Promise.race([
          p.catch(() => fallback),
          new Promise<T>((resolve) => setTimeout(() => resolve(fallback), 6000))
        ])
      const doiResults = await Promise.all([
        safe(queryCrossrefByDoi(localDoi), null),
        safe(queryDataCiteByDoi(localDoi), null),
        safe(querySemanticScholarByDoi(localDoi), null),
        safe(queryEuropePmcByDoi(localDoi), []),
        safe(queryOfficialJournalByDoi(localDoi), null)
      ])
      candidates.push(...doiResults.flat().filter((item): item is Candidate => Boolean(item)))
      queriedAt = new Date().toISOString()
    }

    // DOI 查询没有任何结果时才回退到标题检索。
    if (candidates.length === 0 && localTitle) {
      report('matching', 58, 'DOI 查询无结果，改用标题并结合作者与年份进行检索')
      const safe = <T,>(p: Promise<T>, fallback: T): Promise<T> =>
        Promise.race([
          p.catch(() => fallback),
          new Promise<T>((resolve) => setTimeout(() => resolve(fallback), 6000))
        ])
      const firstAuthor = localMetadata.authors[0] ?? ''
      const titleOptions = { author: firstAuthor, year: localYear }
      const titleResults = await Promise.all([
        safe(queryCrossrefByTitle(localTitle, titleOptions), []),
        safe(queryOpenAlexByTitle(localTitle, titleOptions), []),
        safe(querySemanticScholarByTitle(localTitle), []),
        safe(queryEuropePmcByTitle(localTitle, titleOptions), [])
      ])
      candidates.push(...titleResults.flat())
      queriedAt = new Date().toISOString()
    }

    // ------------------------------------------------------------------
    // 中文文献数据源（PubScholar / NCPSSD / CNKI / Yiigle / AI 兜底）
    // 仅当本地文本/OCR 判定为中文文献、且尚无可靠英文库匹配时触发。
    // ------------------------------------------------------------------
    const paperLanguage = (validated.language ?? '') as string
    const isChinesePaper = ocrUsed
      ? /[\p{Script=Han}]/u.test(text.slice(0, 4000))
      : paperLanguage === 'zh' || paperLanguage === 'mixed'
    let chineseOutcome: Awaited<ReturnType<typeof resolveChineseMetadata>> | null = null
    let aiRecognized = false
    let aiReason: string | undefined

    if (aiOptions.enableChineseSources !== false && isChinesePaper && localTitle) {
      const zhScored = candidates.map((candidate) => ({
        candidate,
        ...scoreCandidate(candidate, {
          title: localTitle,
          authors: localMetadata.authors,
          year: localYear,
          doi: localDoi
        })
      }))
      // 英文库已有可靠匹配（≥0.6，Jasminum 阈值）时不再请求中文源。
      const zhBest = zhScored.find((entry) => entry.score >= JASMINUM_SIMILARITY_THRESHOLD)
      if (!zhBest) {
        report('matching', 62, '检测到中文文献，正在检索中文数据源（PubScholar → NCPSSD → CNKI → 中华医学期刊）')
        chineseOutcome = await resolveChineseMetadata({
          title: localTitle,
          authors: localMetadata.authors,
          year: localYear,
          journal: undefined,
          pdfBytes: aiOptions.aiConfig ? bytes : undefined,
          aiConfig: aiOptions.aiConfig,
          sourceOrder: aiOptions.chineseSourceOrder,
          isInterrupted: () => false
        })
        aiRecognized = chineseOutcome.aiTried
        aiReason = chineseOutcome.aiReason
      }
    }

    const scored = candidates
      .map((candidate) => ({
        candidate,
        ...scoreCandidate(candidate, {
          title: localTitle,
          authors: localMetadata.authors,
          year: localYear,
          doi: localDoi
        })
      }))
      .sort((left, right) => right.score - left.score)

    // 中文数据源候选 → 统一 Candidate（字段来源为对应数据源码；source 为准入标记来源）。
    const chineseToCandidate = (item: ScoredChineseCandidate): Candidate => ({
      title: item.title,
      authors: item.authors,
      year: item.year ?? '',
      journal: item.journal ?? '',
      doi: item.doi ?? '',
      abstract: item.abstract ?? '',
      keywords: item.keywords ?? [],
      publisher: item.publisher ?? '',
      volume: item.volume ?? '',
      issue: item.issue ?? '',
      pages: item.pages ?? '',
      source: item.source,
      fieldSources: {}
    })
    const chineseScored = (chineseOutcome?.candidates ?? []).map((item) => ({
      candidate: chineseToCandidate(item),
      score: item.score,
      exactDoi: false,
      title: 1,
      authorMatch: item.authorMatch,
      yearMatch: item.yearMatch ? 1 : 0,
      item
    }))

    const allScored: Array<{
      candidate: Candidate
      score: number
      exactDoi: boolean
      title: number
      authorMatch: number
      yearMatch: number
      item?: ScoredChineseCandidate
    }> = [...scored, ...chineseScored]
    // 数据库匹配候选只取「数据源」类来源：AI 结果永远不作为数据库匹配。
    const dbScored = allScored.filter((entry) => entry.candidate.source !== 'ai')
    const isAcceptableMatch = (entry: (typeof allScored)[number]): boolean => {
      if (entry.exactDoi) return true
      const candidate = entry.candidate
      // AI 结果不参与数据库匹配。
      if (candidate.source === 'ai') return false
      const titleSim = entry.title
      const hasLocalAuthor = localMetadata.authors.length > 0
      const authorMatch = entry.authorMatch
      const yearMatch = entry.yearMatch > 0
      const score = entry.score
      if (score < JASMINUM_SIMILARITY_THRESHOLD) return false
      // 中文源候选自带相似度评分（title 字段恒为 1），仍要求其综合分达阈值。
      if (candidate.source === 'pubscholar' || candidate.source === 'ncpssd' || candidate.source === 'cnki' || candidate.source === 'yiigle') {
        return Boolean(entry.item?.exactTitle) || score >= JASMINUM_SIMILARITY_THRESHOLD
      }
      // 标题相同/几乎相同：直接接受。
      if (titleSim >= 0.9) return true
      // 不能仅凭「较高标题相似度」合并不同论文：需要作者或年份至少一项支持。
      if (titleSim >= 0.78 && (authorMatch >= 0.34 || yearMatch)) return true
      if (titleSim >= 0.7 && authorMatch >= 0.5) return true
      if (authorMatch >= 0.5 && yearMatch && titleSim >= 0.62) return true
      if (!hasLocalAuthor && yearMatch && titleSim >= 0.76) return true
      return false
    }
    const best = dbScored.filter(isAcceptableMatch).sort((left, right) => right.score - left.score)[0]
    const accepted = best ?? null

    // 只从已接受候选之外的同论文结果补充可选字段，避免把不同论文字段拼到一起。
    let corroborating = accepted
      ? dbScored.filter((entry) =>
          entry !== accepted &&
          entry.score >= JASMINUM_SIMILARITY_THRESHOLD &&
          entry.candidate.source !== accepted.candidate.source &&
          samePaper(entry.candidate, accepted.candidate)
        )
      : []

    // 移除原先「拿到 DOI 后再查一次 S2 补摘要」的重复请求：
    // 摘要已不在详情界面展示，且引用指标阶段会复用已取的 S2 计数。
    // 同一 IP 短时间内多次 S2 请求是触发 429 的主因，这里不再额外发起。

    const corroboratedSources = new Set([
      ...(accepted ? [accepted.candidate.source] : []),
      ...corroborating.map((entry) => entry.candidate.source)
    ])

    // 高可信路径：DOI 精确匹配、分数足够高，或多个来源交叉印证同一篇论文。
    const verified = Boolean(accepted && (
      accepted.exactDoi ||
      accepted.score >= 0.78 ||
      corroboratedSources.size >= 2 ||
      (CHINESE_DB_SOURCES.includes(accepted.candidate.source) && accepted.score >= JASMINUM_SIMILARITY_THRESHOLD)
    ))

    const matchStatus: MetadataInfo['matchStatus'] = accepted
      ? 'success'
      : allScored.length > 0 ? 'failed' : 'skipped'

    report('validating', 88, accepted
      ? `已找到候选记录（${corroboratedSources.size} 个来源），正在交叉验证标题、作者、年份与 DOI`
      : '数据库未返回足够可信的匹配，正在整理本地提取结果')

    // 每次识别都有独立时间戳：重新识别后前端据此重新触发期刊匹配与 EasyScholar 查询。
    if (!queriedAt) queriedAt = new Date().toISOString()

    const metadata = buildMetadata(
      localMetadata,
      accepted?.candidate ?? null,
      corroborating.map((entry) => entry.candidate),
      accepted?.score ?? (localTitle || localDoi ? 0.35 : 0),
      matchStatus,
      queriedAt,
      textExtractionStatus,
      titleFromFallback
    )
    attachMetadataLayers(metadata, localMetadata, accepted?.candidate ?? null, corroborating.map((entry) => entry.candidate), {
      exactDoi: Boolean(accepted?.exactDoi),
      verified,
      ocrUsed,
      ocrConfidence,
      titleFromFallback,
      fallbackTitle,
      textLayerQuality
    })
    // 合成文字层纠错结果随元数据一起保存，供界面与日志审计。
    if (fusionReport) {
      metadata.textLayerRepair = {
        signal: fusionReport.signal,
        repairs: fusionReport.repairs.length,
        linesRepaired: fusionReport.stats.linesRepaired,
        latinCharsRestored: fusionReport.stats.latinCharsRestored
      }
    }

    // 中文候选（含被拒/AI）提供给用户确认；AI 不进入数据库匹配判定。
    if (chineseOutcome) {
      metadata.chineseCandidates = chineseOutcome.candidates.map((item) => ({
        source: item.source as FieldSourceCode,
        sourceLabel: item.sourceLabel,
        title: item.title,
        authors: item.authors,
        journal: item.journal,
        year: item.year,
        volume: item.volume,
        issue: item.issue,
        pages: item.pages,
        doi: item.doi,
        abstract: item.abstract,
        keywords: item.keywords,
        publisher: item.publisher,
        url: item.url,
        itemType: item.itemType,
        score: item.score,
        exactTitle: item.exactTitle,
        authorMatch: item.authorMatch,
        yearMatch: item.yearMatch
      }))
      metadata.chineseDiagnostics = chineseOutcome.diagnostics
      if (chineseOutcome.recommended && !accepted) {
        metadata.matchStatus = 'failed' // AI 结果不标为数据库匹配
      }
    }
    metadata.aiRecognized = aiRecognized
    metadata.aiRecognitionReason = aiReason

    // 字段级置信度 / 识别来源 / 是否经数据库验证 / OCR 状态，三类状态互不混淆。
    metadata.textLayerQuality = textLayerQuality
      ? {
          status: textLayerQuality.status,
          meaningfulChars: textLayerQuality.meaningfulChars,
          garbledChars: textLayerQuality.garbledChars,
          validChars: textLayerQuality.validChars,
          ratio: textLayerQuality.ratio,
          confidence: textLayerQuality.confidence
        }
      : null
    metadata.ocrStatus = {
      stage: ocrStage,
      confidence: ocrConfidence
    }
    metadata.fieldConfidences = buildFieldConfidences(metadata, {
      ocrUsed,
      ocrConfidence,
      verified,
      matchStatus,
      textLayerStatus: textLayerQuality?.status ?? 'empty',
      acceptedSource: accepted ? accepted.candidate.source : undefined,
      corroboratedSources: Array.from(corroboratedSources)
    })

    const status = determineMetadataStatus(localMetadata, metadata, verified, titleFromFallback, matchStatus)

    const completeMessage = status === 'success'
      ? '元数据识别完成，核心字段已通过匹配验证'
      : status === 'partial'
        ? '已获得部分有效元数据，但核心字段不完整或可信度不足'
        : '未能获得有效的文献元数据'
    report('complete', 100, completeMessage)

    const error = status === 'partial'
      ? '已获得部分有效元数据，但核心字段不完整或未通过交叉验证。请人工核对；摘要和关键词缺失不影响识别状态。'
      : status === 'failed'
        ? '未能获得有效的文献元数据。可检查 PDF 是否需要 OCR，或数据库是否收录该文献。'
        : undefined

    // 引用指标独立于基础识别结果：查询失败不会改写上面已经确定的 status。
    // 识别过程中只复用已取到的 S2 计数，不再阻塞等待引用网络查询；
    // 引用指标由渲染层在识别完成后异步触发（不阻塞元数据识别完成）。
    const s2Candidate = [
      accepted?.candidate,
      ...corroborating.map((entry) => entry.candidate)
    ].find((candidate) => candidate?.source === 'semantic_scholar' &&
      typeof candidate.citationCount === 'number')

    metadata.citationMetrics = s2Candidate
      ? await queryCitationMetrics({
          doi: metadata.doi,
          title: metadata.title,
          authors: metadata.authors,
          year: metadata.year,
          s2CitationHint: {
            citationCount: s2Candidate.citationCount as number,
            paperId: s2Candidate.s2PaperId,
            doi: s2Candidate.doi
          }
        })
      : []

    return { status, metadata, error }
  } catch (error) {
    const message = error instanceof Error ? error.message : '元数据识别失败'
    report('failed', 100, message)

    const matchStatus: MetadataInfo['matchStatus'] = queriedAt ? 'failed' : 'skipped'
    const metadata = buildMetadata(
      localMetadata,
      null,
      [],
      0,
      matchStatus,
      queriedAt,
      textExtractionStatus,
      titleFromFallback
    )
    attachMetadataLayers(metadata, localMetadata, null, [], {
      exactDoi: false,
      verified: false,
      ocrUsed: false,
      ocrConfidence: 0,
      titleFromFallback,
      fallbackTitle,
      textLayerQuality
    })
    const status = determineMetadataStatus(
      localMetadata,
      metadata,
      false,
      titleFromFallback,
      matchStatus
    )
    // 识别异常时也必须给出明确的指标状态，前端才能显示「尚未查询」而不是空白。
    metadata.citationMetrics = []

    return { status, metadata, error: message }
  }
}
