/// <reference types="vite/client" />
import type { TypesetCompileRequest, TypesetCompileResult } from '../../shared/typesetTypes'
import type {
  BuiltinCapability,
  InstalledPlugin,
  PluginCatalogUpdate,
  PluginDownloadProgress,
  PluginDownloadResult,
  PluginInstallResult,
  PluginSettingValues
} from '../../shared/pluginTypes'
import type { AppPathsInfo } from '../../shared/appPaths'
import type { QuickNoteContext } from '../../shared/quickNoteTypes'
import type {
  AgentActionRequest,
  AgentActionResponse,
  AgentSettings,
  AgentSetupInfo,
  AgentSnapshot
} from '../../shared/agentTypes'
import type {
  SyncConfig,
  SyncDownloadResult,
  SyncStatus,
  SyncTestResult,
  SyncUploadResult
} from '../../shared/syncTypes'
import type {
  CommunityPoolConfig,
  CommunityPoolItem,
  CommunityPoolPullResult,
  CommunityPoolPushResult,
  CommunityPoolStatus,
  CommunityPoolTestResult
} from '../../shared/communityPoolTypes'
import type {
  CommunityAuthStatus,
  CommunityDeviceLoginStart,
  CommunityDiscussion,
  CommunityDiscussionInput,
  CommunityListResult,
  CommunityMutationResult,
  CommunityPluginPublishInput,
  CommunityPluginSubmission,
  CommunityReactionContent,
  CommunityReactionState,
  CommunityReply
} from '../../shared/communityGithubTypes'
import type {
  ClipCaptureDraft,
  ClipRecord,
  ClipSaveInput,
  ClipSummaryInput,
  ClipSummaryResult,
  ClipUpdatePatch,
  LiteratureCaptureDraft,
  LinkImportResult,
  LinkReaderRequest,
  LinkReaderResult
} from '../../shared/clippingTypes'
import type { ZoteroFindResult, ZoteroImportResult } from '../../shared/zoteroTypes'
import type { ExportRunRequest, ExportRunResult } from '../../shared/exportTypes'
import type { WritingExportRequest, WritingExportResult } from '../../shared/writingTypes'
import type { JournalTemplateImportResult } from '../../shared/journalLayout'
import type {
  TermEntry,
  TerminologySaveResult,
  TerminologyStatus
} from '../../shared/terminologyTypes'
import type {
  LauncherEmbedRect,
  LauncherEmbedResult,
  LauncherEmbedState,
  LauncherLaunchResult,
  LauncherListResult
} from '../../shared/launcherTypes'
import type {
  AiChatStartPayload,
  AiChatStreamEvent,
  AiLiteratureSearchResult,
  AiTuning,
  ExternalAgentEvent,
  ExternalAgentRuntimeId,
  ExternalAgentRuntimeInfo,
  ExternalAgentStartPayload,
  ExternalAgentToolResult,
  ExternalAgentToolSpec,
  ExternalRuntimeModelsInfo,
  ExtractDocumentPayload,
  MineruConfig,
  MineruParsePayload,
  MineruParseResult,
  MineruTestResult,
  RuntimeQuotaInfo
} from '../../shared/aiTypes'
import type {
  CitationCatalogResult,
  CitationClusterInput,
  CitationConvertResult,
  CitationMarkerMode,
  CitationMergeMode,
  CitationDocumentState,
  CitationFormatResult,
  CitationPickerOptions,
  CitationPickerState,
  CitationPickerSubmit,
  CitationRecordInput,
  CitationSettings,
  CitationSnapshotRecord,
  CitationStyleSummary,
  DocumentCitationResult
} from '../../shared/citationTypes'
import type { CitationMacroStatus } from '../../shared/citationMacroTypes'

type CiteWeaveAblesciBounds = { x: number; y: number; width: number; height: number }

type CiteWeaveAblesciState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
}

type CiteWeaveAblesciResult = {
  ok: boolean
  state?: CiteWeaveAblesciState
}

type CiteWeaveAblesciAttachResult = {
  ok: boolean
  state?: CiteWeaveAblesciState
  error?: string
}

type CiteWeaveBrowserBounds = { x: number; y: number; width: number; height: number }

type CiteWeaveBrowserEntry = { url: string; title: string; visitedAt?: string; category?: string }

type CiteWeaveBrowserTab = { id: string; title: string; url: string }

type CiteWeaveBrowserState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
  tabs?: CiteWeaveBrowserTab[]
  activeTabId?: string
}

type CiteWeaveBrowserData = {
  favorites: CiteWeaveBrowserEntry[]
  history: CiteWeaveBrowserEntry[]
  recommended: CiteWeaveBrowserEntry[]
  seedVersion?: number
}

type CiteWeaveBrowserDownload = {
  id: string
  filename: string
  url: string
  path: string
  totalBytes: number
  receivedBytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  startTime: number
  endTime?: number
}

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
  keywords: string[]
  originalKeywords?: string[]
  databaseKeywords?: string[]
  aiKeywords?: string[]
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
    {
      source: string
      ocrConfidence: number
      databaseVerified: boolean
      status: 'ok' | 'low-confidence' | 'unresolved'
    }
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
  'rate-limit' | 'forbidden' | 'not-found' | 'timeout' | 'network' | 'parse' | 'match'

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
    api: {
      identifyPdf: (payload: {
        id: string
        fileName: string
        bytes: Uint8Array
        ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
        chineseSourceOrder?: Array<'pubscholar' | 'cnki' | 'ncpssd' | 'yiigle'>
        enableChineseSources?: boolean
      }) => Promise<CiteWeaveMetadataResult>
      extractPdfFields: (payload: {
        fileName: string
        bytes: Uint8Array
      }) => Promise<{ abstract: string; keywords: string[] }>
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
      onMetadataProgress: (callback: (progress: CiteWeaveMetadataProgress) => void) => () => void
      parseReferenceFile: (payload: {
        fileName: string
        content: string
      }) => Promise<CiteWeaveReferenceParseResult>
      lookupIdentifier: (payload: { raw: string }) => Promise<CiteWeaveIdentifierLookupResult>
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
      openAbleSci: () => Promise<{ opened: boolean }>
      openExternalUrl: (url: string) => Promise<{ opened: boolean }>

      // 插件管理
      pluginGithubList: (page: number) => Promise<{ plugins: PluginManifest[]; more: boolean }>
      pluginList: () => Promise<InstalledPlugin[]>
      pluginInstall: () => Promise<PluginInstallResult | null>
      pluginUninstall: (id: string) => Promise<{ ok: boolean }>
      pluginSetEnabled: (id: string, enabled: boolean) => Promise<InstalledPlugin>
      pluginSaveSettings: (id: string, values: PluginSettingValues) => Promise<InstalledPlugin>
      pluginCheckUpdates: () => Promise<PluginCatalogUpdate[]>
      pluginOpenHomepage: (id: string) => Promise<{ opened: boolean }>
      pluginManifestTemplate: () => Promise<string>
      pluginDownload: (
        manifest: import('../../shared/pluginTypes').PluginManifest
      ) => Promise<PluginDownloadResult>
      onPluginsChanged: (listener: () => void) => () => void
      onPluginDownloadProgress: (listener: (progress: PluginDownloadProgress) => void) => () => void
      appGetPaths: () => Promise<AppPathsInfo>
      appChooseDownloadDir: () => Promise<string | null>
      appSetDownloadDir: (dir: string) => Promise<AppPathsInfo>
      appResetDownloadDir: () => Promise<AppPathsInfo>
      appChooseUserDataDir: () => Promise<string | null>
      appSetUserDataDir: (dir: string) => Promise<{ ok: boolean; restarting: boolean }>
      appResetUserDataDir: () => Promise<{ ok: boolean; restarting: boolean }>

      // 应用内更新（设置 → 关于 → 检查更新）
      appUpdateVersion: () => Promise<{ version: string; isLite: boolean; packaged: boolean }>
      appUpdateCheck: () => Promise<import('../../shared/updateTypes').AppUpdateCheckResult>
      appUpdateDownload: () => Promise<import('../../shared/updateTypes').AppUpdateDownloadResult>
      appUpdateInstall: () => Promise<{ ok: boolean; error?: string }>
      appUpdateOpenRelease: () => Promise<{ ok: boolean }>
      onAppUpdateProgress: (
        listener: (progress: import('../../shared/updateTypes').AppUpdateProgress) => void
      ) => () => void

      // 官方重排服务（本机中继 / 远程官方服务）
      reflowGetState: () => Promise<import('../../shared/reflowTypes').ReflowDesktopState>
      reflowSetServerUrl: (url: string) => Promise<import('../../shared/reflowTypes').ReflowDesktopState>
      reflowRegister: (payload: {
        account: string
        password: string
        name?: string
      }) => Promise<import('../../shared/reflowTypes').ReflowDesktopState>
      reflowLogin: (payload: {
        account: string
        password: string
      }) => Promise<import('../../shared/reflowTypes').ReflowDesktopState>
      reflowLogout: () => Promise<import('../../shared/reflowTypes').ReflowDesktopState>
      reflowCreatePairingCode: () => Promise<import('../../shared/reflowTypes').ReflowPairingCode>
      reflowListDevices: () => Promise<import('../../shared/reflowTypes').ReflowDevice[]>
      reflowUnbindDevice: (id: string) => Promise<import('../../shared/reflowTypes').ReflowDesktopState>
      reflowListJobs: () => Promise<import('../../shared/reflowTypes').ReflowJob[]>
      reflowOpenDataDir: () => Promise<string>
      reflowSetAiConfig: (
        payload: import('../../shared/reflowTypes').ReflowAiRuntimeConfig | null
      ) => Promise<import('../../shared/reflowTypes').ReflowDesktopState>

      // AI助手（阅读器内论文对话，主进程流式转发）
      aiChatStart: (payload: AiChatStartPayload) => Promise<{ started: boolean }>
      aiChatAbort: (requestId: string) => Promise<{ ok: boolean }>
      onAiChatEvent: (callback: (event: AiChatStreamEvent) => void) => () => void

      // MinerU 解析 / 缓存
      mineruParse?: (payload: MineruParsePayload) => Promise<MineruParseResult>
      mineruTest?: (config: MineruConfig) => Promise<MineruTestResult>
      mineruClearCache?: () => Promise<{ ok: boolean }>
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

      // 附加文件文本抽取（docx / pptx / txt）
      extractDocumentText?: (
        payload: ExtractDocumentPayload
      ) => Promise<{ ok: boolean; text?: string; error?: string }>

      // 外部 Agent 运行时（Codex CLI / Claude Code CLI）
      aiRuntimeDetect?: () => Promise<ExternalAgentRuntimeInfo[]>
      aiRuntimeQuota?: (runtime: ExternalAgentRuntimeId) => Promise<RuntimeQuotaInfo>
      onAiRuntimeQuotaUpdated?: (callback: (info: RuntimeQuotaInfo) => void) => () => void
      aiRuntimeModels?: (runtime: ExternalAgentRuntimeId) => Promise<ExternalRuntimeModelsInfo>
      aiTuningGet?: () => Promise<AiTuning>
      aiTuningSet?: (patch: Partial<AiTuning>) => Promise<AiTuning>
      aiSearchLiterature?: (
        query: string,
        limit?: number,
        topJournals?: boolean,
        topField?: string
      ) => Promise<AiLiteratureSearchResult>
      aiRuntimePrewarm?: (
        runtime: ExternalAgentRuntimeId,
        toolSpecs?: ExternalAgentToolSpec[]
      ) => Promise<{ ok: boolean }>
      aiExternalStart?: (payload: ExternalAgentStartPayload) => Promise<{ started: boolean }>
      aiExternalAbort?: (requestId: string) => Promise<{ ok: boolean }>
      aiExternalToolResult?: (payload: ExternalAgentToolResult) => Promise<{ ok: boolean }>
      onAiExternalEvent?: (callback: (event: ExternalAgentEvent) => void) => () => void

      // 内置原生能力
      builtinList: () => Promise<BuiltinCapability[]>
      builtinSetEnabled: (id: string, enabled: boolean) => Promise<BuiltinCapability>
      builtinSaveSettings: (id: string, values: PluginSettingValues) => Promise<BuiltinCapability>

      // 内置浏览器抓取 / 总结 / 笔记库
      clipCapture: () => Promise<ClipCaptureDraft>
      clipCaptureArticle: () => Promise<ClipCaptureDraft>
      clipCaptureLiterature: () => Promise<LiteratureCaptureDraft>
      clipSummarize: (input: ClipSummaryInput) => Promise<ClipSummaryResult>
      clipSnapshotPdf: (payload: {
        recordId: string
        snapshotPath: string
        title?: string
      }) => Promise<{
        id: string
        fileName: string
        path: string
        sha256: string
        size: number
        addedAt: number
        duplicate: boolean
        kind?: string
        pages: number
      }>
      clipSave: (input: ClipSaveInput) => Promise<ClipRecord>
      clipList: () => Promise<ClipRecord[]>
      linkImportConvert: (url: string, requestId?: string) => Promise<LinkImportResult>
      linkImportCancel: (requestId: string) => Promise<{ ok: boolean }>
      linkReaderInterpret: (payload: LinkReaderRequest) => Promise<LinkReaderResult>
      linkReaderCancel: (requestId: string) => Promise<{ ok: boolean }>
      onLinkReaderProgress?: (
        listener: (progress: { requestId: string; text: string }) => void
      ) => () => void
      exportRun: (payload: ExportRunRequest) => Promise<ExportRunResult>
      exportReveal: (target: string) => Promise<{ ok: boolean; error?: string }>
      writingExport: (payload: WritingExportRequest) => Promise<WritingExportResult>
      writingImportLayoutTemplate: () => Promise<JournalTemplateImportResult>
      writingTypesetCompile: (payload: TypesetCompileRequest) => Promise<TypesetCompileResult>
      zoteroFind: () => Promise<ZoteroFindResult>
      zoteroChoose: () => Promise<{ ok: boolean; path: string }>
      zoteroRead: (dbPath: string) => Promise<ZoteroImportResult>
      zoteroReadAttachment: (filePath: string) => Promise<Uint8Array>
      terminologyList: () => Promise<TermEntry[]>
      terminologySave: (terms: TermEntry[]) => Promise<TerminologySaveResult>
      terminologyStatus: () => Promise<TerminologyStatus>
      clipUpdate: (id: string, patch: ClipUpdatePatch) => Promise<ClipRecord>
      clipDelete: (id: string) => Promise<{ ok: boolean; removedImages: number }>
      clipDiscardImages: (paths: string[]) => Promise<number>

      // 桌面启动器
      launcherList: () => Promise<LauncherListResult>
      launcherRefresh: () => Promise<LauncherListResult>
      launcherCandidates: (force?: boolean) => Promise<LauncherListResult>
      launcherSetSelected: (paths: string[]) => Promise<LauncherListResult>
      launcherIcon: (path: string) => Promise<string>
      launcherLaunch: (path: string) => Promise<LauncherLaunchResult>
      launcherAdd: () => Promise<LauncherListResult>
      launcherRemove: (path: string) => Promise<LauncherListResult>
      launcherEmbedOpen: (path: string, rect: LauncherEmbedRect) => Promise<LauncherEmbedResult>
      launcherEmbedMove: (rect: LauncherEmbedRect) => Promise<{ ok: boolean; gone?: boolean }>
      launcherEmbedSetVisible: (visible: boolean) => Promise<{ ok: boolean; gone?: boolean }>
      launcherEmbedDetach: () => Promise<{ ok: boolean }>
      launcherEmbedStatus: () => Promise<LauncherEmbedState>
      onLauncherEmbedState: (callback: (state: LauncherEmbedState) => void) => () => void

      // 科研通内置浏览器（WebContentsView）
      ablesciAttach: (bounds: CiteWeaveAblesciBounds) => Promise<CiteWeaveAblesciAttachResult>
      ablesciSetBounds: (bounds: CiteWeaveAblesciBounds) => Promise<{ ok: boolean }>
      ablesciShow: () => Promise<CiteWeaveAblesciResult>
      ablesciHide: () => Promise<{ ok: boolean }>
      ablesciGoBack: () => Promise<CiteWeaveAblesciResult>
      ablesciGoForward: () => Promise<CiteWeaveAblesciResult>
      ablesciReload: () => Promise<CiteWeaveAblesciResult>
      ablesciStop: () => Promise<CiteWeaveAblesciResult>
      ablesciZoomIn: () => Promise<CiteWeaveAblesciResult>
      ablesciZoomOut: () => Promise<CiteWeaveAblesciResult>
      ablesciZoomReset: () => Promise<CiteWeaveAblesciResult>
      ablesciGetState: () => Promise<CiteWeaveAblesciResult>
      ablesciDestroy: () => Promise<{ ok: boolean }>
      ablesciOpenExternal: (url: string) => Promise<{ opened: boolean }>
      onAblesciState: (callback: (state: CiteWeaveAblesciState) => void) => () => void

      // 通用内置浏览器（右栏「浏览器」按钮）
      browserAttach: (
        bounds: CiteWeaveBrowserBounds
      ) => Promise<{ ok: boolean; state?: CiteWeaveBrowserState; error?: string }>
      browserSetBounds: (bounds: CiteWeaveBrowserBounds) => Promise<{ ok: boolean }>
      browserSetBoundsSync: (bounds: CiteWeaveBrowserBounds) => boolean
      browserShow: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserHide: () => Promise<{ ok: boolean }>
      browserDestroy: () => Promise<{ ok: boolean }>
      browserGetState: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserNavigate: (input: string) => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserNewTab: (input: string) => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserSelectTab: (id: string) => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserCloseTab: (id: string) => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserGoBack: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserGoForward: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserReload: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserStop: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserZoomIn: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserZoomOut: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserZoomReset: () => Promise<{ ok: boolean; state?: CiteWeaveBrowserState }>
      browserGetData: () => Promise<{ ok: boolean; data?: CiteWeaveBrowserData }>
      browserToggleFavorite: (
        entry: CiteWeaveBrowserEntry
      ) => Promise<{ ok: boolean; data?: CiteWeaveBrowserData }>
      browserClearHistory: () => Promise<{ ok: boolean; data?: CiteWeaveBrowserData }>
      browserAddRecommended: (
        entry: CiteWeaveBrowserEntry
      ) => Promise<{ ok: boolean; data?: CiteWeaveBrowserData }>
      browserRemoveRecommended: (
        url: string
      ) => Promise<{ ok: boolean; data?: CiteWeaveBrowserData }>
      browserGetDownloads: () => Promise<{ ok: boolean; downloads?: CiteWeaveBrowserDownload[] }>
      browserDownloadOpen: (id: string) => Promise<{ ok: boolean; error?: string }>
      browserDownloadShow: (id: string) => Promise<{ ok: boolean; error?: string }>
      browserDownloadRemove: (
        id: string
      ) => Promise<{ ok: boolean; downloads?: CiteWeaveBrowserDownload[] }>
      browserDownloadClear: () => Promise<{ ok: boolean; downloads?: CiteWeaveBrowserDownload[] }>
      onBrowserState: (callback: (state: CiteWeaveBrowserState) => void) => () => void
      onBrowserData: (callback: (data: CiteWeaveBrowserData) => void) => () => void
      onBrowserDownloads: (callback: (downloads: CiteWeaveBrowserDownload[]) => void) => () => void

      // CNKI 人工验证（外部浏览器完成，独立会话承载 Cookie）
      cnkiOpenVerification: () => Promise<{ opened: boolean; url: string }>
      cnkiConfirmVerified: () => Promise<{ ok: boolean; verified: boolean }>
      cnkiGetStatus: () => Promise<{ verified: boolean }>

      // 引用工作台：Zotero 样式库 + Word / WPS 双向联用
      citationCatalog: (keyword?: string) => Promise<CitationCatalogResult>
      citationInstalledStyles: () => Promise<CitationStyleSummary[]>
      citationInstallStyle: (id: string) => Promise<CitationStyleSummary>
      citationImportStyleFile: () => Promise<CitationStyleSummary | null>
      citationRemoveStyle: (id: string) => Promise<{ ok: boolean }>
      citationReadStyleXml: (id: string) => Promise<{ xml: string }>
      citationFormat: (payload: {
        styleId: string
        locale?: string
        superscript?: boolean
        markerMode?: CitationMarkerMode
        mergeSuperscript?: boolean
        mergeMode?: CitationMergeMode
        clusters: CitationClusterInput[]
      }) => Promise<CitationFormatResult>
      citationDocumentState: () => Promise<CitationDocumentState>
      citationInsertCitation: (request: {
        text: string
        superscript: boolean
        records: CitationRecordInput[]
        styleId?: string
        locale?: string
      }) => Promise<CitationDocumentState>
      citationInsertBibliography: (request: {
        entries: Array<{ itemId: string; label: string; text: string }>
        heading?: string
      }) => Promise<CitationDocumentState>
      citationReadDocument: () => Promise<DocumentCitationResult>
      citationRefreshDocument: (payload: {
        styleId: string
        locale?: string
        superscript?: boolean
        markerMode?: CitationMarkerMode
      }) => Promise<DocumentCitationResult & { updated: number }>
      citationInsertCrossReference: (request: {
        bookmark: string
        text?: string
        superscript?: boolean
      }) => Promise<CitationDocumentState>
      citationConvertCitations: () => Promise<CitationConvertResult>
      citationSettings: () => Promise<CitationSettings>
      citationSaveSettings: (settings: Partial<CitationSettings>) => Promise<CitationSettings>
      citationExportModule: () => Promise<{ path: string }>
      citationQueueAdd: (payload: {
        label?: string
        text: string
        superscript: boolean
        records: CitationRecordInput[]
      }) => Promise<{ queued: number }>
      citationSyncLibrary: (records: CitationSnapshotRecord[]) => Promise<{ count: number }>
      citationSearchLibrary: (keyword?: string) => Promise<CitationSnapshotRecord[]>
      citationOpenPicker: (options?: Partial<CitationPickerOptions>) => Promise<{
        inserted: boolean
        documentName?: string
        message?: string
      }>
      citationPickerSubmit: (payload: CitationPickerSubmit) => Promise<{ ok: boolean }>
      citationPickerOptions: () => Promise<CitationPickerState>
      citationPickerOptionsChanged: (
        callback: (options: CitationPickerState) => void
      ) => () => void
      citationHotkey: (accelerator?: string) => Promise<{
        accelerator: string
        registered: boolean
        message?: string
      }>

      // 随记（全局快捷键浮窗 + 主界面 / 阅读器侧栏共用）
      quickNoteOpen: (context?: QuickNoteContext) => Promise<{ ok: boolean }>
      quickNoteContext: () => Promise<QuickNoteContext>
      quickNoteMinimize: () => Promise<{ ok: boolean }>
      quickNoteToggleMaximize: () => Promise<{ ok: boolean; maximized: boolean }>
      quickNoteClose: () => Promise<{ ok: boolean }>
      quickNoteContextChanged: (callback: (context: QuickNoteContext) => void) => () => void
      quickNoteHotkeyStatus: () => Promise<{
        accelerator: string
        registered: boolean
        message?: string
      }>
      quickNoteOpenLink: (href: string) => Promise<{ ok: boolean }>
      onAppOpenLink: (callback: (href: string) => void) => () => void

      // 引用宏助手（官方可选插件，只读检测 Word / WPS 里的宏）
      citationMacroStatus: () => Promise<CitationMacroStatus>
      citationMacroExport: () => Promise<{ path: string }>
      citationMacroOpenFolder: (path: string) => Promise<{ opened: boolean }>
      citationMacroChanged: (callback: (status: CitationMacroStatus) => void) => () => void

      // 外部智能体访问（本地 CLI / MCP）
      agentSyncSnapshot: (
        snapshot: AgentSnapshot
      ) => Promise<{ ok: boolean; counts: AgentSetupInfo['counts']; updatedAt: number }>
      agentGetSetup: () => Promise<AgentSetupInfo>
      agentSaveSettings: (settings: Partial<AgentSettings>) => Promise<AgentSettings>
      agentOnActionRequest: (callback: (request: AgentActionRequest) => void) => () => void
      agentRespondAction: (response: AgentActionResponse) => void

      // WebDAV 同步
      syncGetConfig: () => Promise<SyncConfig>
      syncSetConfig: (config: SyncConfig) => Promise<SyncConfig>
      syncTest: (config?: SyncConfig) => Promise<SyncTestResult>
      syncUpload: (entries: Record<string, string>) => Promise<SyncUploadResult>
      syncDownload: () => Promise<SyncDownloadResult>
      syncStatus: () => Promise<SyncStatus>
      syncRemoteGet: () => Promise<{
        ok: boolean
        exists: boolean
        file?: unknown
        error?: string
      }>
      syncRemotePut: (
        file: unknown
      ) => Promise<{ ok: boolean; uploadedAt?: string; bytes?: number; error?: string }>
      syncPrompt: (options: { title?: string; message?: string; detail?: string }) => Promise<boolean>
      communityPoolGetConfig: () => Promise<CommunityPoolConfig>
      communityPoolSetConfig: (config: Partial<CommunityPoolConfig>) => Promise<CommunityPoolConfig>
      communityPoolTest: (config?: Partial<CommunityPoolConfig>) => Promise<CommunityPoolTestResult>
      communityPoolPull: () => Promise<CommunityPoolPullResult>
      communityPoolPush: (items: CommunityPoolItem[]) => Promise<CommunityPoolPushResult>
      communityPoolStatus: () => Promise<CommunityPoolStatus>

      // GitHub 社区（Issues 驱动；读匿名，写需 GitHub 登录）
      communityGithubAuthStatus: () => Promise<CommunityAuthStatus>
      communityGithubStartLogin: () => Promise<CommunityDeviceLoginStart>
      communityGithubCancelLogin: () => Promise<{ ok: boolean }>
      communityGithubLogout: () => Promise<CommunityAuthStatus>
      onCommunityAuthChanged: (listener: (status: CommunityAuthStatus) => void) => () => void
      communityGithubListDiscussions: (
        page?: number
      ) => Promise<CommunityListResult<CommunityDiscussion>>
      communityGithubListComments: (
        discussionNumber: number
      ) => Promise<CommunityListResult<CommunityReply>>
      communityGithubCreateDiscussion: (
        input: CommunityDiscussionInput
      ) => Promise<CommunityMutationResult<CommunityDiscussion>>
      communityGithubReplyDiscussion: (
        discussionNumber: number,
        body: string
      ) => Promise<CommunityMutationResult<CommunityReply>>
      communityGithubDeleteReply: (
        commentId: number
      ) => Promise<{ ok: boolean; error?: string; authRequired?: boolean }>
      communityGithubListPlugins: (
        page?: number
      ) => Promise<CommunityListResult<CommunityPluginSubmission>>
      communityGithubPublishPlugin: (
        input: CommunityPluginPublishInput
      ) => Promise<CommunityMutationResult<CommunityPluginSubmission>>
      communityGithubListReactions: (issueNumber: number) => Promise<CommunityReactionState>
      communityGithubToggleReaction: (
        issueNumber: number,
        content: CommunityReactionContent
      ) => Promise<CommunityReactionState>
      communityGithubListCommentReactions: (
        commentId: number
      ) => Promise<CommunityReactionState>
      communityGithubToggleCommentReaction: (
        commentId: number,
        content: CommunityReactionContent
      ) => Promise<CommunityReactionState>
    }
  }
}

export {}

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

type CiteWeaveLookupDiagnostic = {
  source: string
  httpStatus?: number
  ok: boolean
  error?: string
}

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
  status:
    | 'found'
    | 'not-open-access'
    | 'not-found'
    | 'invalid-doi'
    | 'invalid-format'
    | 'too-large'
    | 'http-error'
    | 'network'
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
