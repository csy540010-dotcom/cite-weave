import { ElectronAPI } from '@electron-toolkit/preload'

type CiteWeaveMetadataProgress = {
  id: string
  stage: 'reading' | 'extracting' | 'doi' | 'matching' | 'validating' | 'complete' | 'failed'
  percent: number
  message: string
}

type CiteWeaveMetadataInfo = {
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
  abstractZh?: string
  keywords: string[]
  originalKeywords?: string[]
  databaseKeywords?: string[]
  aiKeywords?: string[]
  keywordTranslations?: Record<string, string>
  keywordSource?: string
  keywordGeneratedAt?: string
  publisher: string
  volume: string
  issue: string
  pages: string
  source: string
  originalTitle?: string
  databaseTitle?: string
  fieldSources: Record<string, string>
  queriedAt: string
  textExtractionStatus: 'success' | 'failed' | 'ocr'
  matchStatus: 'success' | 'failed' | 'skipped'
  confidence: number
  matched: boolean
  citationCount?: number
  referenceCount?: number
  citationMetrics?: CiteWeaveCitationMetric[]
  affiliations?: string[]
  conflicts?: string[]
  parseDetails?: Record<string, unknown>
  chineseCandidates?: CiteWeaveChineseCandidate[]
  chineseDiagnostics?: CiteWeaveChineseDiagnostic[]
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
}

type CiteWeaveChineseCandidate = {
  source: string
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

type CiteWeaveChineseDiagnostic = {
  source: string
  ok: boolean
  count: number
  error?: string
  httpStatus?: number
  errorKind?: string
}

type CiteWeaveCitationErrorKind =
  | 'rate-limit' | 'forbidden' | 'not-found' | 'timeout'
  | 'network' | 'parse' | 'match'

type CiteWeaveCitationMetric = {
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
  errorKind?: CiteWeaveCitationErrorKind
  httpStatus?: number
}

type CiteWeaveCitationQueryInput = {
  doi: string
  title: string
  authors: string[]
  year: string
  s2CitationHint?: { citationCount: number; paperId?: string; doi?: string }
  previousMetrics?: CiteWeaveCitationMetric[]
}

type CiteWeaveMetadataResult = {
  status: 'success' | 'partial' | 'failed'
  metadata: CiteWeaveMetadataInfo
  error?: string
}

declare global {
  interface Window {
    electron: ElectronAPI
    api: {
      identifyPdf: (payload: {
        id: string
        fileName: string
        bytes: Uint8Array
        ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
        chineseSourceOrder?: Array<'pubscholar' | 'cnki' | 'ncpssd' | 'yiigle'>
        enableChineseSources?: boolean
      }) => Promise<CiteWeaveMetadataResult>
      ocrEnvironment: () => Promise<{
        tesseract: { available: boolean; version?: string }
        pdftoppm: { available: boolean }
        poppler: { available: boolean; version: string | null }
        languages: string[]
        engine: string
      }>
      ocrRunNative: (payload: {
        bytes: Uint8Array
        pages: number[]
        language?: string
        buildSearchablePdf?: boolean
      }) => Promise<{
        pages: Array<{ pageNumber: number; text: string; confidence: number }>
        text: string
        failedPages: number[]
        cacheHit: boolean
        engine: string
        language: string
        dpi: number
        ocrPdfPath?: string
      }>
      ocrCleanCache: () => Promise<{ removed: number }>
      captureWindow: () => Promise<{
        ok: boolean
        dataUrl?: string
        width?: number
        height?: number
        error?: string
      }>
      generateKeywords: (payload: {
        title: string
        abstract?: string
        fullText?: string
        language?: string
        ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
      }) => Promise<{ keywords: string[] }>
      refreshCitations: (payload: CiteWeaveCitationQueryInput) => Promise<CiteWeaveCitationMetric[]>
      onMetadataProgress: (
        callback: (progress: CiteWeaveMetadataProgress) => void
      ) => () => void
      parseReferenceFile: (payload: {
        fileName: string
        content: string
      }) => Promise<CiteWeaveReferenceParseResult>
      lookupIdentifier: (payload: {
        raw: string
      }) => Promise<CiteWeaveIdentifierLookupResult>
      fetchOpenAccessPdf: (payload: {
        doi: string
        title?: string
        pdfUrl?: string
      }) => Promise<CiteWeaveOpenPdfResult>
      fetchPaperReferences: (payload: {
        doi?: string
        title?: string
        authors?: string[]
        year?: string
        limit?: number
      }) => Promise<CiteWeavePaperReferencesResult>
      saveAttachment: (payload: {
        recordId: string
        fileName: string
        bytes: number[] | Uint8Array
      }) => Promise<CiteWeaveAttachmentRef>
      pdfPageTexts: (bytes: Uint8Array) => Promise<string[]>
      extractPdfFields: (payload: {
        fileName: string
        bytes: Uint8Array
      }) => Promise<{ abstract: string; keywords: string[] }>
      readAttachment: (payload: { path: string }) => Promise<Uint8Array>
      deleteAttachments: (payload: { paths: string[] }) => Promise<number>
      hashAttachment: (payload: { bytes: number[] }) => Promise<string>
      openAttachmentFile: (payload: { path: string }) => Promise<{ opened: boolean; error?: string }>
      translateTitle: (payload: {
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
      }) => Promise<{
        translatedText: string
        source: string
        langpair?: string
      }>
      translateText: (payload: {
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
      }) => Promise<{
        translatedText: string
        source: string
        langpair?: string
      }>
      translateBatch: (payload: {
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
      }) => Promise<{
        items: Array<{ translatedText: string; error?: string }>
        source: string
        langpair?: string
      }>
      pdf2zhDetect?: () => Promise<{ available: boolean; label: string }>
      pdf2zhTranslate?: (payload: {
        requestId: string
        bytes: Uint8Array
        langIn?: string
        langOut?: string
        service?: string
        model?: string
        api?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
        translationConfig?: {
          order?: string[]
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
        threads?: number
      }) => Promise<{
        ok: boolean
        dual?: Uint8Array
        mono?: Uint8Array
        dualPath?: string
        monoPath?: string
        error?: string
        engine?: string
      }>
      onPdf2zhProgress?: (
        callback: (event: { requestId: string; done: number; total: number; message: string }) => void
      ) => () => void
      openAbleSci: () => Promise<{ opened: boolean }>
      pubScholarStatus: () => Promise<{ configured: boolean; source: 'env' | 'config' | 'none'; masked: string }>
      openExternalUrl: (url: string) => Promise<{ opened: boolean }>

      // 科研通内置浏览器（WebContentsView）
      ablesciAttach: (bounds: AblesciBrowserBounds) => Promise<AblesciAttachResult>
      ablesciSetBounds: (bounds: AblesciBrowserBounds) => Promise<{ ok: boolean }>
      ablesciShow: () => Promise<AblesciBrowserResult>
      ablesciHide: () => Promise<{ ok: boolean }>
      ablesciGoBack: () => Promise<AblesciBrowserResult>
      ablesciGoForward: () => Promise<AblesciBrowserResult>
      ablesciReload: () => Promise<AblesciBrowserResult>
      ablesciStop: () => Promise<AblesciBrowserResult>
      ablesciZoomIn: () => Promise<AblesciBrowserResult>
      ablesciZoomOut: () => Promise<AblesciBrowserResult>
      ablesciZoomReset: () => Promise<AblesciBrowserResult>
      ablesciGetState: () => Promise<AblesciBrowserResult>
      ablesciDestroy: () => Promise<{ ok: boolean }>
      ablesciOpenExternal: (url: string) => Promise<{ opened: boolean }>
      onAblesciState: (callback: (state: AblesciBrowserState) => void) => () => void

      // CNKI 人工验证（外部浏览器完成，独立会话承载 Cookie）
      cnkiOpenVerification: () => Promise<{ opened: boolean; url: string }>
      cnkiConfirmVerified: () => Promise<{ ok: boolean; verified: boolean }>
      cnkiGetStatus: () => Promise<{ verified: boolean }>

      // ===== 引用工作台：Zotero 样式库 + Word / WPS 双向联用 =====
      citationCatalog: (keyword?: string) => Promise<CiteWeaveCitationCatalogResult>
      citationInstalledStyles: () => Promise<CiteWeaveCitationStyleSummary[]>
      citationInstallStyle: (id: string) => Promise<CiteWeaveCitationStyleSummary>
      citationImportStyleFile: () => Promise<CiteWeaveCitationStyleSummary | null>
      citationRemoveStyle: (id: string) => Promise<{ ok: boolean }>
      citationReadStyleXml: (id: string) => Promise<{ xml: string }>
      citationFormat: (payload: {
        styleId: string
        locale?: string
        superscript?: boolean
        markerMode?: CiteWeaveCitationMarkerMode
        mergeSuperscript?: boolean
        mergeMode?: CiteWeaveCitationMergeMode
        clusters: CiteWeaveCitationClusterInput[]
      }) => Promise<CiteWeaveCitationFormatResult>
      citationDocumentState: () => Promise<CiteWeaveCitationDocumentState>
      citationInsertCitation: (request: {
        text: string
        superscript: boolean
        records: CiteWeaveCitationRecordInput[]
        styleId?: string
        locale?: string
      }) => Promise<CiteWeaveCitationDocumentState>
      citationInsertBibliography: (request: {
        entries: Array<{ itemId: string; label: string; text: string }>
        heading?: string
      }) => Promise<CiteWeaveCitationDocumentState>
      citationReadDocument: () => Promise<CiteWeaveDocumentCitationResult>
      citationRefreshDocument: (payload: {
        styleId: string
        locale?: string
        superscript?: boolean
      }) => Promise<CiteWeaveDocumentCitationResult & { updated: number }>
      citationInsertCrossReference: (request: {
        bookmark: string
        text?: string
        superscript?: boolean
      }) => Promise<CiteWeaveCitationDocumentState>
      citationConvertCitations: () => Promise<{
        state: CiteWeaveCitationDocumentState
        citations: CiteWeaveDocumentCitation[]
        converted: number
        skipped: number
        total: number
      }>
      citationSettings: () => Promise<CiteWeaveCitationSettings>
      citationSaveSettings: (
        settings: Partial<CiteWeaveCitationSettings>
      ) => Promise<CiteWeaveCitationSettings>
      citationExportModule: () => Promise<{ path: string }>
      citationQueueAdd: (payload: {
        label?: string
        text: string
        superscript: boolean
        records: CiteWeaveCitationRecordInput[]
      }) => Promise<{ queued: number }>
      citationSyncLibrary: (records: CiteWeaveCitationSnapshotRecord[]) => Promise<{ count: number }>
      citationSearchLibrary: (keyword?: string) => Promise<CiteWeaveCitationSnapshotRecord[]>
      citationOpenPicker: (options?: Partial<CiteWeaveCitationPickerOptions>) => Promise<{
        inserted: boolean
        documentName?: string
        message?: string
      }>
      citationPickerSubmit: (payload: CiteWeaveCitationPickerSubmit) => Promise<{ ok: boolean }>
      citationPickerOptions: () => Promise<CiteWeaveCitationPickerState>
      citationPickerOptionsChanged: (
        callback: (options: CiteWeaveCitationPickerState) => void
      ) => () => void
      citationHotkey: (accelerator?: string) => Promise<{
        accelerator: string
        registered: boolean
        message?: string
      }>

      // 引用宏助手（官方可选插件）
      citationMacroStatus: () => Promise<CiteWeaveCitationMacroStatus>
      citationMacroExport: () => Promise<{ path: string }>
      citationMacroOpenFolder: (path: string) => Promise<{ opened: boolean }>
      citationMacroChanged: (
        callback: (status: CiteWeaveCitationMacroStatus) => void
      ) => () => void
    }
  }
}

type CiteWeaveOfficeSuiteKind = 'word' | 'wps'

type CiteWeaveOfficeSuiteStatus = {
  kind: CiteWeaveOfficeSuiteKind
  label: string
  installed: boolean
  running: boolean
  installPath?: string
  templateDirs: string[]
  macroFiles: string[]
}

type CiteWeaveCitationMacroStatus = {
  checkedAt: string
  suites: CiteWeaveOfficeSuiteStatus[]
  macroInstalled: boolean
  installedIn: string[]
  notes: string[]
}

type CiteWeaveCitationStyleFormat = 'numeric' | 'author-date' | 'note' | 'label'

type CiteWeaveCitationMergeMode = 'style' | 'comma' | 'range' | 'enum'

type CiteWeaveCitationMarkerMode =
  | 'style'
  | 'sup'
  | 'sup-bracket'
  | 'sup-paren'
  | 'bracket'
  | 'paren'
  | 'plain'

type CiteWeaveCitationMarkerSpec = {
  superscript: boolean
  prefix: string
  suffix: string
  delimiter: string
  collapse: string
  italic: boolean
  perItem: boolean
  sample: string
  label: string
}

type CiteWeaveCitationStyleSummary = {
  id: string
  title: string
  shortTitle?: string
  format: CiteWeaveCitationStyleFormat
  fields: string[]
  updated?: string
  dependent: boolean
  marker?: CiteWeaveCitationMarkerSpec
  installed: boolean
  source: 'zotero' | 'local'
  path?: string
}

type CiteWeaveCitationCatalogEntry = {
  id: string
  title: string
  format: CiteWeaveCitationStyleFormat
  fields: string[]
  updated?: string
  dependent: boolean
  installed: boolean
}

type CiteWeaveCitationCatalogResult = {
  entries: CiteWeaveCitationCatalogEntry[]
  total: number
  source: string
  cached: boolean
  fetchedAt: string
}

type CiteWeaveCitationRecordInput = {
  id: string
  itemType?: string
  title: string
  authors: string[]
  year?: string
  publicationTitle?: string
  doi?: string
  isbn?: string
  issn?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  url?: string
  language?: string
}

type CiteWeaveCitationClusterInput = {
  prefix?: string
  suffix?: string
  locator?: string
  label?: string
  suppressAuthor?: boolean
  'author-only'?: boolean
  items: CiteWeaveCitationRecordInput[]
}

type CiteWeaveFormattedCitation = {
  index: number
  text: string
  superscriptText?: string
  markerText?: string
  markerSuperscript?: boolean
  numbers: number[]
  itemIds: string[]
  prefix?: string
  suffix?: string
}

type CiteWeaveBibliographyEntry = {
  index: number
  itemId: string
  label: string
  text: string
}

type CiteWeaveCitationFormatResult = {
  styleId: string
  styleTitle: string
  format: CiteWeaveCitationStyleFormat
  locale: string
  citations: CiteWeaveFormattedCitation[]
  bibliography: CiteWeaveBibliographyEntry[]
  styleMarker?: CiteWeaveCitationMarkerSpec
  warnings: string[]
}

type CiteWeaveCitationDocumentState = {
  app: 'word' | 'wps' | 'none'
  ready: boolean
  documentName?: string
  documentPath?: string
  saved?: boolean
  citationCount: number
  hasBibliography: boolean
  message?: string
}

type CiteWeaveDocumentCitation = {
  index: number
  items: Array<Record<string, unknown>>
  text: string
  superscript: boolean
}

type CiteWeaveDocumentCitationResult = {
  state: CiteWeaveCitationDocumentState
  citations: CiteWeaveDocumentCitation[]
  bibliography: string[]
}

type CiteWeaveCitationSettings = {
  styleId: string
  locale: string
  superscript: boolean
  markerMode?: CiteWeaveCitationMarkerMode
  mergeSuperscript?: boolean
  mergeMode?: CiteWeaveCitationMergeMode
  sortBy: 'citation' | 'author' | 'year'
}

type CiteWeaveCitationSnapshotRecord = {
  id: string
  title: string
  authors: string[]
  year: string
  venue: string
  doi: string
  itemType: string
}

type CiteWeaveCitationPickerSubmit = {
  source: 'hotkey' | 'window' | 'macro'
  records: CiteWeaveCitationRecordInput[]
  text: string
  superscript: boolean
  styleId: string
  locale: string
}

type CiteWeaveCitationPickerOptions = {
  source: 'hotkey' | 'window' | 'macro'
  styleId: string
  locale: string
  superscript: boolean
  markerMode?: CiteWeaveCitationMarkerMode
  keyword?: string
  preselected?: string[]
}

type CiteWeaveCitationPickerState = CiteWeaveCitationPickerOptions & {
  preselectedRecords?: CiteWeaveCitationSnapshotRecord[]
}

type AblesciBrowserBounds = { x: number; y: number; width: number; height: number }

type AblesciBrowserState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
}

type AblesciBrowserResult = {
  ok: boolean
  state?: AblesciBrowserState
}

type AblesciAttachResult = {
  ok: boolean
  state?: AblesciBrowserState
  error?: string
}

// 文献数据导入 / 标识符检索（追加声明，引用指标类型保持不变）
type CiteWeaveReferenceItemType = 'journalArticle' | 'book' | 'bookChapter' | 'other'

type CiteWeaveParsedReference = {
  itemType: CiteWeaveReferenceItemType
  title: string
  authors: string[]
  year: string
  publicationTitle?: string
  doi?: string
  isbn?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  attachments?: Array<{ path: string; kind?: string }>
  coverUrl?: string
  edition?: string
  parseError?: string
}

type CiteWeaveReferenceFormat = 'BibTeX' | 'RIS' | 'EndNote Tagged' | 'EndNote XML'

type CiteWeaveReferenceParseResult = {
  format: CiteWeaveReferenceFormat
  records: CiteWeaveParsedReference[]
  error?: string
}

type CiteWeaveIdentifierKind = 'doi' | 'isbn'

type CiteWeaveIdentifierErrorKind =
  | 'invalid-format'
  | 'invalid-checksum'
  | 'http-404'
  | 'http-429'
  | 'http-error'
  | 'network'
  | 'not-found'
  | 'parse'

type CiteWeaveAttachmentRef = {
  id: string
  fileName: string
  path: string
  sha256: string
  size: number
  addedAt: number
  duplicate: boolean
}

type CiteWeaveOpenPdfResult = {
  status: 'found' | 'not-open-access' | 'not-found' | 'invalid-doi' | 'invalid-format' | 'too-large' | 'http-error' | 'network'
  fileName?: string
  bytes?: number[]
  source?: string
  error?: string
}

type CiteWeavePaperReferenceItem = {
  id: string
  title: string
  authors: string[]
  year: string
  venue: string
  doi: string
  url: string
  openAccessPdfUrl: string
  source?: string
  sources?: string[]
  page?: number
  raw?: string
}

type CiteWeavePaperReferencesResult = {
  status:
    | 'success'
    | 'empty'
    | 'not-found'
    | 'no-identifier'
    | 'rate-limit'
    | 'http-error'
    | 'network'
  source?: string
  items: CiteWeavePaperReferenceItem[]
  total?: number
  message: string
}

type CiteWeaveLookupDiagnostic = {
  source: string
  httpStatus?: number
  ok: boolean
  error?: string
}

type CiteWeaveIdentifierLookupResult = {
  kind: CiteWeaveIdentifierKind
  normalized: string
  status: 'success' | 'partial' | 'failed'
  record: CiteWeaveParsedReference | null
  metadataSources: string[]
  diagnostics: CiteWeaveLookupDiagnostic[]
  errorKind?: CiteWeaveIdentifierErrorKind
  error?: string
}

// ===== 期刊指标（追加声明，不改动 CitationMetric 等既有类型） =====
type CiteWeaveJournalMetricStatus =
  | 'success' | 'failed' | 'unconfigured-source' | 'pending-confirmation' | 'unsupported'

type CiteWeaveJournalSourceId =
  | 'clarivate-jcr' | 'elsevier-scopus' | 'scimago' | 'cas-import'
  | 'crossref' | 'openalex' | 'user-import' | 'easyscholar'

type CiteWeaveJournalMetricKey =
  | 'JIF' | 'JCRQuartile' | 'JIFPercentile' | 'CASQuartile' | 'CiteScore' | 'SJR' | 'SNIP'
  // easyScholar 开放接口实际返回的字段（追加）
  | 'JIF5Year' | 'CASQuartileBasic' | 'CASQuartileUp' | 'CASQuartileUpTop'
  | 'CASQuartileUpSmall' | 'EI' | 'JCI' | 'CASWarning'

type CiteWeaveJournalMatchBasis = 'ISSN' | 'eISSN' | 'normalized-title' | 'user-confirmed'

type CiteWeaveJournalMetrics = {
  journalId: string
  journalTitle: string
  ISSN?: string
  eISSN?: string
  JIF?: number
  JIFYear?: number
  JCRQuartile?: string
  JCRCategory?: string
  JIFPercentile?: number
  CASQuartile?: string
  CASYear?: number
  CiteScore?: number
  CiteScoreYear?: number
  SJR?: number
  SNIP?: number
  // easyScholar 开放接口实际返回的字段（追加；未返回时保持 undefined）
  JIF5Year?: number
  CASQuartileBasic?: string
  CASQuartileUp?: string
  CASQuartileUpTop?: string
  CASQuartileUpSmall?: string
  EI?: string
  JCI?: number
  CASWarning?: string
  source: CiteWeaveJournalSourceId
  sourceLabel: string
  lastSuccessfulAt?: string
  lastAttemptAt: string
  status: CiteWeaveJournalMetricStatus
  metricYear?: number
  category?: string
  SJRYear?: number
  SNIPYear?: number
  metricKey?: CiteWeaveJournalMetricKey
  matchBasis?: CiteWeaveJournalMatchBasis
  httpStatus?: number
  sourceUrl?: string
  note?: string
  error?: string
}

type CiteWeaveJournalSourceConfig = {
  id: CiteWeaveJournalSourceId
  label: string
  provides: CiteWeaveJournalMetricKey[]
  requiresAuthorization: boolean
  configured: boolean
  keyEnvVar?: string
  endpoint?: string
  note: string
  httpStatus?: number
}

type CiteWeaveJournalDiagnostic = {
  source: string
  url: string
  httpStatus?: number
  ok: boolean
  error?: string
}

type CiteWeaveJournalMatchCandidate = {
  journalId: string
  journalTitle: string
  ISSN?: string
  eISSN?: string
  publisher?: string
  matchBasis: CiteWeaveJournalMatchBasis
  confidence: number
  requiresConfirmation: boolean
}

type CiteWeaveJournalResolveResult = {
  status: 'matched' | 'ambiguous' | 'not-found'
  candidate?: CiteWeaveJournalMatchCandidate
  candidates: CiteWeaveJournalMatchCandidate[]
  requiresConfirmation: boolean
  diagnostics: CiteWeaveJournalDiagnostic[]
  message: string
}

type CiteWeaveJournalLookupInput = {
  doi?: string
  journalTitle?: string
  publicationTitle?: string
  issn?: string
  eissn?: string
  paperTitle?: string
  authors?: string[]
  year?: string
  documentId?: string
  userConfirmedJournalId?: string
}

type CiteWeaveJournalQueryState =
  | 'journal-not-matched'
  | 'easyscholar-unconfigured'
  | 'easyscholar-failed'
  | 'easyscholar-rate-limited'
  | 'matched-no-data'
  | 'success'

type CiteWeaveJournalQueryResult = {
  journalId?: string
  entries: CiteWeaveJournalMetrics[]
  sourceConfigs: CiteWeaveJournalSourceConfig[]
  diagnostics: CiteWeaveJournalDiagnostic[]
  resolve: CiteWeaveJournalResolveResult
  state: CiteWeaveJournalQueryState
  easyScholarHttpStatus?: number
  message: string
}

type CiteWeaveJournalImportResult = {
  entries: CiteWeaveJournalMetrics[]
  imported: number
  rejected: number
  diagnostics: CiteWeaveJournalDiagnostic[]
  message: string
}

type CiteWeaveEasyScholarConnection =
  | 'not-tested' | 'valid' | 'invalid-key' | 'network-error' | 'rate-limited' | 'unknown'

/** 渲染层只能拿到状态与掩码，绝不接收完整密钥。 */
type CiteWeaveEasyScholarStatus = {
  configured: boolean
  masked: string
  encryptionAvailable: boolean
  connection: CiteWeaveEasyScholarConnection
  lastTestAt?: string
  lastTestHttpStatus?: number
  lastTestApiCode?: number
  error?: string
}

type CiteWeaveEasyScholarTestResult = {
  status: 'valid' | 'invalid-key' | 'network-error' | 'rate-limited' | 'no-data' | 'not-configured'
  httpStatus?: number
  apiCode?: number
  message: string
  state: CiteWeaveEasyScholarStatus
}

declare global {
  interface Window {
    journalApi: {
      queryMetrics: (payload: CiteWeaveJournalLookupInput) => Promise<CiteWeaveJournalQueryResult>
      importMetrics: (payload: {
        journalId: string
        journalTitle: string
        text: string
        format: 'csv' | 'json'
      }) => Promise<CiteWeaveJournalImportResult>
      easyScholarStatus: () => Promise<CiteWeaveEasyScholarStatus>
      easyScholarSetKey: (key: string) => Promise<CiteWeaveEasyScholarStatus>
      easyScholarClearKey: () => Promise<CiteWeaveEasyScholarStatus>
      easyScholarTest: () => Promise<CiteWeaveEasyScholarTestResult>
    }
  }
}

