/** 元数据与引用指标的渲染层共享类型。 */
export type MetadataLayerValues = Partial<Record<string, string | string[]>>
export type MetadataFieldEvidence = {
  value: string | string[]
  source: string
  layer: 'pdf' | 'ocr' | 'database' | 'user' | 'fallback'
  confidence: number
  verified: boolean
  status: 'resolved' | 'empty'
}
export type MetadataLayers = {
  pdfMetadata: MetadataLayerValues
  ocrMetadata: MetadataLayerValues
  databaseMetadata: MetadataLayerValues
  userOverrides: MetadataLayerValues
  resolvedMetadata: MetadataLayerValues
  fieldEvidence: Record<string, MetadataFieldEvidence>
}

export type MetadataInfo = {
  title: string
  authors: string[]
  year: string
  journal: string
  doi: string
  /** 期刊印刷 ISSN（规范化 1234-567X）。 */
  issn?: string
  /** 期刊电子 eISSN（规范化）。 */
  eissn?: string
  abstract: string
  /** 英文摘要自动翻译得到的中文摘要（原文保留，不覆盖 abstract）。 */
  abstractZh?: string
  keywords: string[]
  /** 标签（如 Zotero 条目标签）：与关键词分开保存，可在文件管理栏按标签筛选。 */
  tags?: string[]
  /** 原文 PDF / OCR 提取的关键词（永不覆盖）。 */
  originalKeywords?: string[]
  /** 数据库获取的关键词。 */
  databaseKeywords?: string[]
  /** AI 推荐关键词（缓存，不覆盖原文）。 */
  aiKeywords?: string[]
  /** 英文关键词 → 中文译文的缓存映射。 */
  keywordTranslations?: Record<string, string>
  /** 关键词来源标识。 */
  keywordSource?: string
  /** 关键词生成时间。 */
  keywordGeneratedAt?: string
  publisher: string
  volume: string
  issue: string
  pages: string
  source: string
  /** PDF 内嵌 / 本地 OCR 识别到的标题；数据库匹配不得覆盖。 */
  originalTitle?: string
  /** Crossref / OpenAlex 等数据库匹配到的标准标题，独立保存。 */
  databaseTitle?: string
  fieldSources?: Record<string, string>
  queriedAt?: string
  textExtractionStatus?: 'success' | 'failed' | 'ocr'
  matchStatus?: 'success' | 'failed' | 'skipped'
  confidence: number
  matched: boolean
  citationCount?: number
  referenceCount?: number
  citationMetrics?: CitationMetric[]
  affiliations?: string[]
  conflicts?: string[]
  chineseCandidates?: Array<{
    source: string; sourceLabel: string; title: string; authors: string[]; journal?: string; year?: string;
    volume?: string; issue?: string; pages?: string; doi?: string; abstract?: string; keywords?: string[];
    publisher?: string; url?: string; itemType?: string; score: number; exactTitle: boolean; authorMatch: number; yearMatch: boolean
  }>
  chineseDiagnostics?: Array<{ source: string; ok: boolean; count: number; error?: string; httpStatus?: number; errorKind?: string }>
  aiRecognized?: boolean
  aiRecognitionReason?: string
  textLayerQuality?: {
    status: 'good' | 'garbled' | 'empty'
    meaningfulChars: number
    garbledChars: number
    validChars: number
    ratio: number
    confidence: number
  } | null
  ocrStatus?: {
    stage: 'not-needed' | 'done' | 'failed' | 'skipped'
    confidence: number
  }
  fieldConfidences?: Record<
    string,
    { source: string; ocrConfidence: number; databaseVerified: boolean; status: 'ok' | 'low-confidence' | 'unresolved' }
  >
  metadataLayers?: MetadataLayers
  localParseStatus?: 'success' | 'partial' | 'failed'
  completeness?: number
  recognitionStatus?: {
    pdfText: 'success' | 'empty' | 'garbled' | 'failed'
    ocr: 'not-needed' | 'done' | 'failed' | 'skipped'
    localParse: 'success' | 'partial' | 'failed'
    databaseMatch: 'success' | 'failed' | 'skipped'
    completeness: number
  }
}

export type CitationMetric = {
  source: 'Google Scholar' | 'OpenAlex' | 'Semantic Scholar'
  count?: number
  citationCount?: number
  queriedAt: string
  lastSuccessfulAt?: string
  lastAttemptAt?: string
  fromCache?: boolean
  status: 'success' | 'failed' | 'unsupported'
  paperIdentifier: string
  sourceUrl?: string
  error?: string
  note?: string
  errorKind?: 'rate-limit' | 'forbidden' | 'not-found' | 'timeout' | 'network' | 'parse' | 'match'
  httpStatus?: number
}
