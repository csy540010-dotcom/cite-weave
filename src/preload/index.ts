import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { electronAPI } from '@electron-toolkit/preload'
import type {
  BuiltinCapability,
  InstalledPlugin,
  PluginCatalogUpdate,
  PluginDownloadProgress,
  PluginDownloadResult,
  PluginInstallResult,
  PluginManifest,
  PluginSettingValues
} from '../shared/pluginTypes'
import type { AppPathsInfo } from '../shared/appPaths'
import type { AppUpdateCheckResult, AppUpdateDownloadResult, AppUpdateProgress } from '../shared/updateTypes'
import type { QuickNoteContext } from '../shared/quickNoteTypes'
import type {
  AgentActionRequest,
  AgentActionResponse,
  AgentSettings,
  AgentSetupInfo,
  AgentSnapshot
} from '../shared/agentTypes'
import type {
  SyncConfig,
  SyncDownloadResult,
  SyncStatus,
  SyncTestResult,
  SyncUploadResult
} from '../shared/syncTypes'
import type {
  CommunityPoolConfig,
  CommunityPoolItem,
  CommunityPoolPullResult,
  CommunityPoolPushResult,
  CommunityPoolStatus,
  CommunityPoolTestResult
} from '../shared/communityPoolTypes'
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
} from '../shared/communityGithubTypes'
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
} from '../shared/clippingTypes'
import type { ZoteroFindResult, ZoteroImportResult } from '../shared/zoteroTypes'
import type { ExportRunRequest, ExportRunResult } from '../shared/exportTypes'
import type { WritingExportRequest, WritingExportResult } from '../shared/writingTypes'
import type { TypesetCompileRequest, TypesetCompileResult } from '../shared/typesetTypes'
import type { JournalTemplateImportResult } from '../shared/journalLayout'
import type {
  TermEntry,
  TerminologySaveResult,
  TerminologyStatus
} from '../shared/terminologyTypes'
import type {
  PaperReferencesQuery,
  PaperReferencesResult
} from '../shared/referencesTypes'
import type {
  LauncherEmbedRect,
  LauncherEmbedResult,
  LauncherEmbedState,
  LauncherLaunchResult,
  LauncherListResult
} from '../shared/launcherTypes'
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
} from '../shared/aiTypes'
import type {
  CitationCatalogResult,
  CitationClusterInput,
  CitationDocumentState,
  CitationFormatResult,
  CitationMarkerMode,
  CitationMergeMode,
  CitationPickerOptions,
  CitationPickerState,
  CitationPickerSubmit,
  CitationRecordInput,
  CitationSettings,
  CitationSnapshotRecord,
  CitationStyleSummary,
  DocumentCitationResult,
  CitationConvertResult
} from '../shared/citationTypes'
import type { CitationMacroStatus } from '../shared/citationMacroTypes'

type IdentifyPdfPayload = {
  id: string
  fileName: string
  bytes: Uint8Array
  ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
  chineseSourceOrder?: Array<'pubscholar' | 'cnki' | 'ncpssd' | 'yiigle'>
  enableChineseSources?: boolean
}

type MetadataProgress = {
  id: string
  stage: 'reading' | 'extracting' | 'doi' | 'matching' | 'validating' | 'complete' | 'failed'
  percent: number
  message: string
}

type MetadataInfo = {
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
  citationMetrics?: CitationMetric[]
  affiliations?: string[]
  conflicts?: string[]
  parseDetails?: Record<string, unknown>
  chineseCandidates?: Array<{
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
  }>
  chineseDiagnostics?: Array<{
    source: string
    ok: boolean
    count: number
    error?: string
    httpStatus?: number
    errorKind?: string
  }>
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

type CitationErrorKind =
  'rate-limit' | 'forbidden' | 'not-found' | 'timeout' | 'network' | 'parse' | 'match'

type CitationMetric = {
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
  errorKind?: CitationErrorKind
  httpStatus?: number
}

type CitationQueryInput = {
  doi: string
  title: string
  authors: string[]
  year: string
  s2CitationHint?: { citationCount: number; paperId?: string; doi?: string }
  previousMetrics?: CitationMetric[]
}

type MetadataResult = {
  status: 'success' | 'partial' | 'failed'
  metadata: MetadataInfo
  error?: string
}

type CiteWeaveBrowserBounds = { x: number; y: number; width: number; height: number }

type CiteWeaveBrowserEntry = { url: string; title: string; visitedAt?: string; category?: string }

type CiteWeaveBrowserState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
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

const api = {
  identifyPdf: (payload: IdentifyPdfPayload): Promise<MetadataResult> =>
    ipcRenderer.invoke('metadata:identify-pdf', payload),

  /** 轻量提取本地 PDF 摘要 / 关键词（不联网、不 OCR）。 */
  extractPdfFields: (payload: {
    fileName: string
    bytes: Uint8Array
  }): Promise<{ abstract: string; keywords: string[] }> =>
    ipcRenderer.invoke('metadata:extract-pdf-fields', payload),

  ocrEnvironment: (): Promise<{
    tesseract: { available: boolean; version?: string }
    pdftoppm: { available: boolean }
    poppler: { available: boolean; version: string | null }
    languages: string[]
    engine: string
  }> => ipcRenderer.invoke('ocr:environment'),

  ocrRunNative: (payload: {
    bytes: Uint8Array
    pages: number[]
    language?: string
    buildSearchablePdf?: boolean
  }): Promise<{
    pages: Array<{ pageNumber: number; text: string; confidence: number }>
    text: string
    failedPages: number[]
    cacheHit: boolean
    engine: string
    language: string
    dpi: number
    ocrPdfPath?: string
  }> => ipcRenderer.invoke('ocr:run-native', payload),

  ocrCleanCache: (): Promise<{ removed: number }> => ipcRenderer.invoke('ocr:clean-cache'),

  /** 抓取当前窗口画面（不落盘）；渲染层用于裁剪后直接发给 AI。 */
  captureWindow: (): Promise<{
    ok: boolean
    dataUrl?: string
    width?: number
    height?: number
    error?: string
  }> => ipcRenderer.invoke('window:capture'),

  generateKeywords: (payload: {
    title: string
    abstract?: string
    fullText?: string
    language?: string
    ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
  }): Promise<{ keywords: string[] }> => ipcRenderer.invoke('metadata:generate-keywords', payload),

  refreshCitations: (payload: CitationQueryInput): Promise<CitationMetric[]> =>
    ipcRenderer.invoke('metadata:refresh-citations', payload),

  onMetadataProgress: (callback: (progress: MetadataProgress) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, progress: MetadataProgress) => {
      callback(progress)
    }

    ipcRenderer.on('metadata:progress', listener)
    return () => ipcRenderer.removeListener('metadata:progress', listener)
  },

  parseReferenceFile: (payload: {
    fileName: string
    content: string
  }): Promise<ReferenceParseResult> => ipcRenderer.invoke('reference:parse-file', payload),

  lookupIdentifier: (payload: { raw: string }): Promise<IdentifierLookupResult> =>
    ipcRenderer.invoke('reference:lookup-identifier', payload),

  fetchOpenAccessPdf: (payload: {
    doi: string
    title?: string
    pdfUrl?: string
  }): Promise<OpenPdfFetchResult> => ipcRenderer.invoke('reference:fetch-open-pdf', payload),

  fetchPaperReferences: (payload: PaperReferencesQuery): Promise<PaperReferencesResult> =>
    ipcRenderer.invoke('reference:fetch-paper-references', payload),

  saveAttachment: (payload: {
    recordId: string
    fileName: string
    bytes: number[] | Uint8Array
  }): Promise<AttachmentRefApi> => ipcRenderer.invoke('attachment:save', payload),
  pdfPageTexts: (bytes: Uint8Array): Promise<string[]> =>
    ipcRenderer.invoke('pdf:page-texts', bytes),
  readAttachment: (payload: { path: string }): Promise<Uint8Array> =>
    ipcRenderer.invoke('attachment:read', payload),
  deleteAttachments: (payload: { paths: string[] }): Promise<number> =>
    ipcRenderer.invoke('attachment:delete', payload),
  hashAttachment: (payload: { bytes: number[] }): Promise<string> =>
    ipcRenderer.invoke('attachment:hash', payload),
  openAttachmentFile: (payload: { path: string }): Promise<{ opened: boolean; error?: string }> =>
    ipcRenderer.invoke('attachment:open', payload),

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
  }): Promise<{
    translatedText: string
    source: string
    langpair?: string
  }> => ipcRenderer.invoke('translation:translate-title', payload),

  /** 通用文本翻译（阅读器选中翻译 / 全文翻译），与标题翻译共用多引擎配置。 */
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
  }): Promise<{
    translatedText: string
    source: string
    langpair?: string
  }> => ipcRenderer.invoke('translation:translate-text', payload),

  /** 批量文本翻译（全文对照翻译按页提交段落，主进程去重并发）。 */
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
  }): Promise<{
    items: Array<{ translatedText: string; error?: string }>
    source: string
    langpair?: string
  }> => ipcRenderer.invoke('translation:translate-batch', payload),

  openAbleSci: (): Promise<{ opened: boolean }> => ipcRenderer.invoke('community:open-ablesci'),

  // PubScholar 签名密钥外置状态：只返回是否已配置与掩码，密钥本身永不回传渲染层。
  pubScholarStatus: (): Promise<{ configured: boolean; source: 'env' | 'config' | 'none'; masked: string }> =>
    ipcRenderer.invoke('pubscholar:get-status'),

  openExternalUrl: (url: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke('community:open-external-url', url),

  // 插件管理：仅管理声明式清单与静态资源，不执行插件脚本。
  pluginGithubList: (page: number) => ipcRenderer.invoke('plugin:github-list', page),
  pluginList: (): Promise<InstalledPlugin[]> => ipcRenderer.invoke('plugin:list'),
  pluginInstall: (): Promise<PluginInstallResult | null> => ipcRenderer.invoke('plugin:install'),
  pluginUninstall: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('plugin:uninstall', id),
  pluginSetEnabled: (id: string, enabled: boolean): Promise<InstalledPlugin> =>
    ipcRenderer.invoke('plugin:set-enabled', { id, enabled }),
  pluginSaveSettings: (id: string, values: PluginSettingValues): Promise<InstalledPlugin> =>
    ipcRenderer.invoke('plugin:save-settings', { id, values }),
  pluginCheckUpdates: (): Promise<PluginCatalogUpdate[]> =>
    ipcRenderer.invoke('plugin:check-updates'),
  pluginOpenHomepage: (id: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke('plugin:open-homepage', id),
  pluginManifestTemplate: (): Promise<string> => ipcRenderer.invoke('plugin:manifest-template'),
  pluginDownload: (manifest: PluginManifest): Promise<PluginDownloadResult> =>
    ipcRenderer.invoke('plugin:download', manifest),
  onPluginsChanged: (listener: () => void): (() => void) => {
    const handler = (): void => listener()
    ipcRenderer.on('plugin:changed', handler)
    return () => ipcRenderer.removeListener('plugin:changed', handler)
  },
  onPluginDownloadProgress: (listener: (progress: PluginDownloadProgress) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, progress: PluginDownloadProgress): void =>
      listener(progress)
    ipcRenderer.on('plugin:download-progress', handler)
    return () => ipcRenderer.removeListener('plugin:download-progress', handler)
  },

  // 应用路径与资源下载目录
  appGetPaths: (): Promise<AppPathsInfo> => ipcRenderer.invoke('app:get-paths'),
  appChooseDownloadDir: (): Promise<string | null> =>
    ipcRenderer.invoke('app:choose-download-dir'),
  appSetDownloadDir: (dir: string): Promise<AppPathsInfo> =>
    ipcRenderer.invoke('app:set-download-dir', dir),
  appResetDownloadDir: (): Promise<AppPathsInfo> => ipcRenderer.invoke('app:reset-download-dir'),
  appChooseUserDataDir: (): Promise<string | null> =>
    ipcRenderer.invoke('app:choose-user-data-dir'),
  appSetUserDataDir: (dir: string): Promise<{ ok: boolean; restarting: boolean }> =>
    ipcRenderer.invoke('app:set-user-data-dir', dir),
  appResetUserDataDir: (): Promise<{ ok: boolean; restarting: boolean }> =>
    ipcRenderer.invoke('app:reset-user-data-dir'),

  // 应用内更新（设置 → 关于 → 检查更新）
  appUpdateVersion: (): Promise<{ version: string; isLite: boolean; packaged: boolean }> =>
    ipcRenderer.invoke('app-update:version'),
  appUpdateCheck: (): Promise<AppUpdateCheckResult> => ipcRenderer.invoke('app-update:check'),
  appUpdateDownload: (): Promise<AppUpdateDownloadResult> =>
    ipcRenderer.invoke('app-update:download'),
  appUpdateInstall: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('app-update:install'),
  appUpdateOpenRelease: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('app-update:open-release'),
  onAppUpdateProgress: (listener: (progress: AppUpdateProgress) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, progress: AppUpdateProgress): void =>
      listener(progress)
    ipcRenderer.on('app-update:progress', handler)
    return () => ipcRenderer.removeListener('app-update:progress', handler)
  },

  // 官方重排服务（本机中继 / 远程官方服务）
  reflowGetState: (): Promise<import('../shared/reflowTypes').ReflowDesktopState> =>
    ipcRenderer.invoke('reflow:get-state'),
  reflowSetServerUrl: (url: string): Promise<import('../shared/reflowTypes').ReflowDesktopState> =>
    ipcRenderer.invoke('reflow:set-server-url', url),
  reflowRegister: (payload: {
    account: string
    password: string
    name?: string
  }): Promise<import('../shared/reflowTypes').ReflowDesktopState> =>
    ipcRenderer.invoke('reflow:register', payload),
  reflowLogin: (payload: {
    account: string
    password: string
  }): Promise<import('../shared/reflowTypes').ReflowDesktopState> =>
    ipcRenderer.invoke('reflow:login', payload),
  reflowLogout: (): Promise<import('../shared/reflowTypes').ReflowDesktopState> =>
    ipcRenderer.invoke('reflow:logout'),
  reflowCreatePairingCode: (): Promise<import('../shared/reflowTypes').ReflowPairingCode> =>
    ipcRenderer.invoke('reflow:create-pairing-code'),
  reflowListDevices: (): Promise<import('../shared/reflowTypes').ReflowDevice[]> =>
    ipcRenderer.invoke('reflow:list-devices'),
  reflowUnbindDevice: (id: string): Promise<import('../shared/reflowTypes').ReflowDesktopState> =>
    ipcRenderer.invoke('reflow:unbind-device', id),
  reflowListJobs: (): Promise<import('../shared/reflowTypes').ReflowJob[]> =>
    ipcRenderer.invoke('reflow:list-jobs'),
  reflowOpenDataDir: (): Promise<string> => ipcRenderer.invoke('reflow:open-data-dir'),
  reflowSetAiConfig: (
    payload: import('../shared/reflowTypes').ReflowAiRuntimeConfig | null
  ): Promise<import('../shared/reflowTypes').ReflowDesktopState> =>
    ipcRenderer.invoke('reflow:set-ai-config', payload),

  // WebDAV 同步：配置保存在主进程 userData，数据打包由渲染层收集后经 IPC 传输
  syncGetConfig: (): Promise<SyncConfig> => ipcRenderer.invoke('sync:get-config'),
  syncSetConfig: (config: SyncConfig): Promise<SyncConfig> =>
    ipcRenderer.invoke('sync:set-config', config),
  syncTest: (config?: SyncConfig): Promise<SyncTestResult> =>
    ipcRenderer.invoke('sync:test', config),
  syncUpload: (entries: Record<string, string>): Promise<SyncUploadResult> =>
    ipcRenderer.invoke('sync:upload', entries),
  syncDownload: (): Promise<SyncDownloadResult> => ipcRenderer.invoke('sync:download'),
  syncStatus: (): Promise<SyncStatus> => ipcRenderer.invoke('sync:status'),
  syncRemoteGet: (): Promise<{
    ok: boolean
    exists: boolean
    file?: unknown
    error?: string
  }> => ipcRenderer.invoke('sync:remote-get'),
  syncRemotePut: (
    file: unknown
  ): Promise<{ ok: boolean; uploadedAt?: string; bytes?: number; error?: string }> =>
    ipcRenderer.invoke('sync:remote-put', file),
  syncPrompt: (options: { title?: string; message?: string; detail?: string }): Promise<boolean> =>
    ipcRenderer.invoke('sync:prompt', options),

  // 社区共享池：把社区上传内容写到共享 WebDAV 目录，供所有配置了同一目录的用户同步看到
  communityPoolGetConfig: (): Promise<CommunityPoolConfig> =>
    ipcRenderer.invoke('community-pool:get-config'),
  communityPoolSetConfig: (config: Partial<CommunityPoolConfig>): Promise<CommunityPoolConfig> =>
    ipcRenderer.invoke('community-pool:set-config', config),
  communityPoolTest: (
    config?: Partial<CommunityPoolConfig>
  ): Promise<CommunityPoolTestResult> => ipcRenderer.invoke('community-pool:test', config),
  communityPoolPull: (): Promise<CommunityPoolPullResult> =>
    ipcRenderer.invoke('community-pool:pull'),
  communityPoolPush: (items: CommunityPoolItem[]): Promise<CommunityPoolPushResult> =>
    ipcRenderer.invoke('community-pool:push', items),
  communityPoolStatus: (): Promise<CommunityPoolStatus> =>
    ipcRenderer.invoke('community-pool:status'),

  // GitHub 社区（Issues）：读帖匿名可用，发帖/回复/上传插件需 GitHub 登录
  communityGithubAuthStatus: (): Promise<CommunityAuthStatus> =>
    ipcRenderer.invoke('community:github-auth-status'),
  communityGithubStartLogin: (): Promise<CommunityDeviceLoginStart> =>
    ipcRenderer.invoke('community:github-start-login'),
  communityGithubCancelLogin: (): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('community:github-cancel-login'),
  communityGithubLogout: (): Promise<CommunityAuthStatus> =>
    ipcRenderer.invoke('community:github-logout'),
  onCommunityAuthChanged: (listener: (status: CommunityAuthStatus) => void): (() => void) => {
    const handler = (_event: IpcRendererEvent, status: CommunityAuthStatus): void => listener(status)
    ipcRenderer.on('community:auth-changed', handler)
    return () => ipcRenderer.removeListener('community:auth-changed', handler)
  },
  communityGithubListDiscussions: (
    page?: number
  ): Promise<CommunityListResult<CommunityDiscussion>> =>
    ipcRenderer.invoke('community:github-list-discussions', page ?? 1),
  communityGithubListComments: (
    discussionNumber: number
  ): Promise<CommunityListResult<CommunityReply>> =>
    ipcRenderer.invoke('community:github-list-comments', discussionNumber),
  communityGithubCreateDiscussion: (
    input: CommunityDiscussionInput
  ): Promise<CommunityMutationResult<CommunityDiscussion>> =>
    ipcRenderer.invoke('community:github-create-discussion', input),
  communityGithubReplyDiscussion: (
    discussionNumber: number,
    body: string
  ): Promise<CommunityMutationResult<CommunityReply>> =>
    ipcRenderer.invoke('community:github-reply-discussion', { discussionNumber, body }),
  communityGithubDeleteReply: (
    commentId: number
  ): Promise<{ ok: boolean; error?: string; authRequired?: boolean }> =>
    ipcRenderer.invoke('community:github-delete-reply', commentId),
  communityGithubListPlugins: (
    page?: number
  ): Promise<CommunityListResult<CommunityPluginSubmission>> =>
    ipcRenderer.invoke('community:github-list-plugins', page ?? 1),
  communityGithubPublishPlugin: (
    input: CommunityPluginPublishInput
  ): Promise<CommunityMutationResult<CommunityPluginSubmission>> =>
    ipcRenderer.invoke('community:github-publish-plugin', input),
  communityGithubListReactions: (issueNumber: number): Promise<CommunityReactionState> =>
    ipcRenderer.invoke('community:github-list-reactions', issueNumber),
  communityGithubToggleReaction: (
    issueNumber: number,
    content: CommunityReactionContent
  ): Promise<CommunityReactionState> =>
    ipcRenderer.invoke('community:github-toggle-reaction', { issueNumber, content }),
  communityGithubListCommentReactions: (commentId: number): Promise<CommunityReactionState> =>
    ipcRenderer.invoke('community:github-list-comment-reactions', commentId),
  communityGithubToggleCommentReaction: (
    commentId: number,
    content: CommunityReactionContent
  ): Promise<CommunityReactionState> =>
    ipcRenderer.invoke('community:github-toggle-comment-reaction', { commentId, content }),

  // 内置原生能力开关与设置（文献抓取 / 文章抓取）
  builtinList: (): Promise<BuiltinCapability[]> => ipcRenderer.invoke('builtin:list'),
  builtinSetEnabled: (id: string, enabled: boolean): Promise<BuiltinCapability> =>
    ipcRenderer.invoke('builtin:set-enabled', { id, enabled }),
  builtinSaveSettings: (id: string, values: PluginSettingValues): Promise<BuiltinCapability> =>
    ipcRenderer.invoke('builtin:save-settings', { id, values }),

  // 内置浏览器抓取（文章抓取 → 笔记库；文献抓取 → 文献库）+ AI助手摘要
  clipCapture: (): Promise<ClipCaptureDraft> => ipcRenderer.invoke('clip:capture'),
  clipCaptureArticle: (): Promise<ClipCaptureDraft> => ipcRenderer.invoke('clip:capture-article'),
  clipCaptureLiterature: (): Promise<LiteratureCaptureDraft> =>
    ipcRenderer.invoke('clip:capture-literature'),
  clipSummarize: (input: ClipSummaryInput): Promise<ClipSummaryResult> =>
    ipcRenderer.invoke('clip:summarize', input),
  clipSnapshotPdf: (payload: {
    recordId: string
    snapshotPath: string
    title?: string
  }): Promise<{
    id: string
    fileName: string
    path: string
    sha256: string
    size: number
    addedAt: number
    duplicate: boolean
    kind?: string
    pages: number
  }> => ipcRenderer.invoke('clip:snapshot-pdf', payload),
  clipSave: (input: ClipSaveInput): Promise<ClipRecord> => ipcRenderer.invoke('clip:save', input),
  clipList: (): Promise<ClipRecord[]> => ipcRenderer.invoke('clip:list'),
  linkImportConvert: (url: string, requestId?: string): Promise<LinkImportResult> =>
    ipcRenderer.invoke('link-import:convert', { url, requestId }),
  linkImportCancel: (requestId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('link-import:cancel', requestId),
  linkReaderInterpret: (payload: LinkReaderRequest): Promise<LinkReaderResult> =>
    ipcRenderer.invoke('link-reader:interpret', payload),
  linkReaderCancel: (requestId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('link-reader:cancel', requestId),
  onLinkReaderProgress: (
    listener: (progress: { requestId: string; text: string }) => void
  ): (() => void) => {
    const handler = (
      _event: IpcRendererEvent,
      progress: { requestId: string; text: string }
    ): void => listener(progress)
    ipcRenderer.on('link-reader:progress', handler)
    return () => ipcRenderer.removeListener('link-reader:progress', handler)
  },
  exportRun: (payload: ExportRunRequest): Promise<ExportRunResult> =>
    ipcRenderer.invoke('export:run', payload),
  exportReveal: (target: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('export:reveal', target),
  writingExport: (payload: WritingExportRequest): Promise<WritingExportResult> =>
    ipcRenderer.invoke('writing:export', payload),
  writingImportLayoutTemplate: (): Promise<JournalTemplateImportResult> =>
    ipcRenderer.invoke('writing:import-layout-template'),
  writingTypesetCompile: (payload: TypesetCompileRequest): Promise<TypesetCompileResult> =>
    ipcRenderer.invoke('writing:typeset-compile', payload),
  zoteroFind: (): Promise<ZoteroFindResult> => ipcRenderer.invoke('zotero:find'),
  zoteroChoose: (): Promise<{ ok: boolean; path: string }> => ipcRenderer.invoke('zotero:choose'),
  zoteroRead: (dbPath: string): Promise<ZoteroImportResult> => ipcRenderer.invoke('zotero:read', dbPath),
  zoteroReadAttachment: (filePath: string): Promise<Uint8Array> =>
    ipcRenderer.invoke('zotero:readAttachment', filePath),
  // 专业术语集（内置插件 builtin.terminology）
  terminologyList: (): Promise<TermEntry[]> => ipcRenderer.invoke('terminology:list'),
  terminologySave: (terms: TermEntry[]): Promise<TerminologySaveResult> =>
    ipcRenderer.invoke('terminology:save', terms),
  terminologyStatus: (): Promise<TerminologyStatus> => ipcRenderer.invoke('terminology:status'),
  clipUpdate: (id: string, patch: ClipUpdatePatch): Promise<ClipRecord> =>
    ipcRenderer.invoke('clip:update', { id, patch }),
  clipDelete: (id: string): Promise<{ ok: boolean; removedImages: number }> =>
    ipcRenderer.invoke('clip:delete', id),
  clipDiscardImages: (paths: string[]): Promise<number> =>
    ipcRenderer.invoke('clip:discard-images', paths),

  // 桌面启动器
  launcherList: (): Promise<LauncherListResult> => ipcRenderer.invoke('launcher:list'),
  launcherRefresh: (): Promise<LauncherListResult> => ipcRenderer.invoke('launcher:refresh'),
  launcherCandidates: (force?: boolean): Promise<LauncherListResult> =>
    ipcRenderer.invoke('launcher:candidates', Boolean(force)),
  launcherSetSelected: (paths: string[]): Promise<LauncherListResult> =>
    ipcRenderer.invoke('launcher:set-selected', paths),
  launcherIcon: (path: string): Promise<string> => ipcRenderer.invoke('launcher:icon', path),
  launcherLaunch: (path: string): Promise<LauncherLaunchResult> =>
    ipcRenderer.invoke('launcher:launch', path),
  launcherAdd: (): Promise<LauncherListResult> => ipcRenderer.invoke('launcher:add'),
  launcherRemove: (path: string): Promise<LauncherListResult> =>
    ipcRenderer.invoke('launcher:remove', path),
  launcherEmbedOpen: (path: string, rect: LauncherEmbedRect): Promise<LauncherEmbedResult> =>
    ipcRenderer.invoke('launcher:embed-open', path, rect),
  launcherEmbedMove: (rect: LauncherEmbedRect): Promise<{ ok: boolean; gone?: boolean }> =>
    ipcRenderer.invoke('launcher:embed-move', rect),
  launcherEmbedSetVisible: (visible: boolean): Promise<{ ok: boolean; gone?: boolean }> =>
    ipcRenderer.invoke('launcher:embed-set-visible', visible),
  launcherEmbedDetach: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('launcher:embed-detach'),
  launcherEmbedStatus: (): Promise<LauncherEmbedState> =>
    ipcRenderer.invoke('launcher:embed-status'),
  onLauncherEmbedState: (callback: (state: LauncherEmbedState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: LauncherEmbedState) =>
      callback(state)
    ipcRenderer.on('launcher:embed-state', listener)
    return () => ipcRenderer.removeListener('launcher:embed-state', listener)
  },

  // CNKI 人工验证（外部浏览器完成，独立会话承载 Cookie）
  cnkiOpenVerification: (): Promise<{ opened: boolean; url: string }> =>
    ipcRenderer.invoke('cnki:open-verification'),

  cnkiConfirmVerified: (): Promise<{ ok: boolean; verified: boolean }> =>
    ipcRenderer.invoke('cnki:confirm-verified'),

  cnkiGetStatus: (): Promise<{ verified: boolean }> => ipcRenderer.invoke('cnki:get-status'),

  // 科研通内置浏览器（WebContentsView）控制接口。
  ablesciAttach: (
    bounds: AblesciBrowserBounds
  ): Promise<{ ok: boolean; state?: AblesciBrowserState; error?: string }> =>
    ipcRenderer.invoke('ablesci:attach', bounds),

  ablesciSetBounds: (bounds: AblesciBrowserBounds): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ablesci:set-bounds', bounds),

  ablesciShow: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:show'),

  ablesciHide: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('ablesci:hide'),

  ablesciGoBack: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:go-back'),

  ablesciGoForward: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:go-forward'),

  ablesciReload: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:reload'),

  ablesciStop: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:stop'),

  ablesciZoomIn: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:zoom-in'),

  ablesciZoomOut: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:zoom-out'),

  ablesciZoomReset: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:zoom-reset'),

  ablesciGetState: (): Promise<{ ok: boolean; state?: AblesciBrowserState }> =>
    ipcRenderer.invoke('ablesci:get-state'),

  ablesciDestroy: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('ablesci:destroy'),

  ablesciOpenExternal: (url: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke('ablesci:open-external', url),

  onAblesciState: (callback: (state: AblesciBrowserState) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, state: AblesciBrowserState) => {
      callback(state)
    }
    ipcRenderer.on('ablesci:state', listener)
    return () => ipcRenderer.removeListener('ablesci:state', listener)
  },

  // 通用内置浏览器（右栏「浏览器」按钮）
  browserAttach: (bounds: CiteWeaveBrowserBounds) => ipcRenderer.invoke('browser:attach', bounds),
  browserSetBounds: (bounds: CiteWeaveBrowserBounds) =>
    ipcRenderer.invoke('browser:set-bounds', bounds),
  browserSetBoundsSync: (bounds: CiteWeaveBrowserBounds) =>
    ipcRenderer.sendSync('browser:set-bounds-sync', bounds),
  browserShow: () => ipcRenderer.invoke('browser:show'),
  browserHide: () => ipcRenderer.invoke('browser:hide'),
  browserDestroy: () => ipcRenderer.invoke('browser:destroy'),
  browserGetState: () => ipcRenderer.invoke('browser:get-state'),
  browserNavigate: (input: string) => ipcRenderer.invoke('browser:navigate', input),
  browserNewTab: (input: string) => ipcRenderer.invoke('browser:new-tab', input),
  browserSelectTab: (id: string) => ipcRenderer.invoke('browser:select-tab', id),
  browserCloseTab: (id: string) => ipcRenderer.invoke('browser:close-tab', id),
  browserGoBack: () => ipcRenderer.invoke('browser:go-back'),
  browserGoForward: () => ipcRenderer.invoke('browser:go-forward'),
  browserReload: () => ipcRenderer.invoke('browser:reload'),
  browserStop: () => ipcRenderer.invoke('browser:stop'),
  browserZoomIn: () => ipcRenderer.invoke('browser:zoom-in'),
  browserZoomOut: () => ipcRenderer.invoke('browser:zoom-out'),
  browserZoomReset: () => ipcRenderer.invoke('browser:zoom-reset'),
  browserGetData: () => ipcRenderer.invoke('browser:get-data'),
  browserToggleFavorite: (entry: CiteWeaveBrowserEntry) =>
    ipcRenderer.invoke('browser:toggle-favorite', entry),
  browserClearHistory: () => ipcRenderer.invoke('browser:clear-history'),
  browserAddRecommended: (entry: CiteWeaveBrowserEntry) =>
    ipcRenderer.invoke('browser:add-recommended', entry),
  browserRemoveRecommended: (url: string) => ipcRenderer.invoke('browser:remove-recommended', url),
  browserGetDownloads: () => ipcRenderer.invoke('browser:get-downloads'),
  browserDownloadOpen: (id: string) => ipcRenderer.invoke('browser:download-open', id),
  browserDownloadShow: (id: string) => ipcRenderer.invoke('browser:download-show', id),
  browserDownloadRemove: (id: string) => ipcRenderer.invoke('browser:download-remove', id),
  browserDownloadClear: () => ipcRenderer.invoke('browser:download-clear'),
  onBrowserState: (callback: (state: CiteWeaveBrowserState) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, state: CiteWeaveBrowserState) => callback(state)
    ipcRenderer.on('browser:state', listener)
    return () => ipcRenderer.removeListener('browser:state', listener)
  },
  onBrowserData: (callback: (data: CiteWeaveBrowserData) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, data: CiteWeaveBrowserData) => callback(data)
    ipcRenderer.on('browser:data', listener)
    return () => ipcRenderer.removeListener('browser:data', listener)
  },
  onBrowserDownloads: (callback: (downloads: CiteWeaveBrowserDownload[]) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, downloads: CiteWeaveBrowserDownload[]) =>
      callback(downloads)
    ipcRenderer.on('browser:downloads', listener)
    return () => ipcRenderer.removeListener('browser:downloads', listener)
  },

  // AI 助手：主进程流式请求大模型
  aiChatStart: (payload: AiChatStartPayload): Promise<{ started: boolean }> =>
    ipcRenderer.invoke('ai:chat-start', payload),
  aiChatAbort: (requestId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ai:chat-abort', requestId),
  onAiChatEvent: (callback: (event: AiChatStreamEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: AiChatStreamEvent) => callback(payload)
    ipcRenderer.on('ai:chat-event', listener)
    return () => ipcRenderer.removeListener('ai:chat-event', listener)
  },

  // MinerU PDF 解析（云端 / 本地）与缓存
  mineruParse: (payload: MineruParsePayload): Promise<MineruParseResult> =>
    ipcRenderer.invoke('mineru:parse-pdf', payload),
  mineruTest: (config: MineruConfig): Promise<MineruTestResult> =>
    ipcRenderer.invoke('mineru:test', config),
  mineruClearCache: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('mineru:cache-clear'),

  // 全文对照翻译：复用 PDFMathTranslate（pdf2zh）生成保留版式的双语 PDF
  pdf2zhDetect: (): Promise<{ available: boolean; label: string }> =>
    ipcRenderer.invoke('pdf2zh:detect'),
  pdf2zhTranslate: (payload: {
    requestId: string
    bytes: Uint8Array
    langIn?: string
    langOut?: string
    service?: string
    model?: string
    api?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
    threads?: number
  }): Promise<{
    ok: boolean
    dual?: Uint8Array
    mono?: Uint8Array
    dualPath?: string
    monoPath?: string
    error?: string
    engine?: string
  }> => ipcRenderer.invoke('pdf2zh:translate', payload),
  onPdf2zhProgress: (
    callback: (event: { requestId: string; done: number; total: number; message: string }) => void
  ): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: { requestId: string; done: number; total: number; message: string }) =>
      callback(payload)
    ipcRenderer.on('pdf2zh:progress', listener)
    return () => ipcRenderer.removeListener('pdf2zh:progress', listener)
  },

  // 附加文件（docx / pptx / txt）
  extractDocumentText: (
    payload: ExtractDocumentPayload
  ): Promise<{ ok: boolean; text?: string; error?: string }> =>
    ipcRenderer.invoke('ai:extract-document-text', payload),

  // 外部 Agent 运行时（Codex CLI / Claude Code CLI）
  aiRuntimeDetect: (): Promise<ExternalAgentRuntimeInfo[]> =>
    ipcRenderer.invoke('ai:runtime-detect'),
  aiRuntimeQuota: (runtime: ExternalAgentRuntimeId): Promise<RuntimeQuotaInfo> =>
    ipcRenderer.invoke('ai:runtime-quota', runtime),
  onAiRuntimeQuotaUpdated: (callback: (info: RuntimeQuotaInfo) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, info: RuntimeQuotaInfo) => callback(info)
    ipcRenderer.on('ai:runtime-quota-updated', listener)
    return () => ipcRenderer.removeListener('ai:runtime-quota-updated', listener)
  },
  aiRuntimeModels: (runtime: ExternalAgentRuntimeId): Promise<ExternalRuntimeModelsInfo> =>
    ipcRenderer.invoke('ai:runtime-models', runtime),
  // AI 额度调节（推理强度 / 服务档位 / 上下文档位）：主进程持久化，所有 Codex CLI 调用统一生效
  aiTuningGet: (): Promise<AiTuning> => ipcRenderer.invoke('ai:tuning-get'),
  aiTuningSet: (patch: Partial<AiTuning>): Promise<AiTuning> =>
    ipcRenderer.invoke('ai:tuning-set', patch),
  aiSearchLiterature: (
    query: string,
    limit?: number,
    topJournals?: boolean,
    topField?: string
  ): Promise<AiLiteratureSearchResult> =>
    ipcRenderer.invoke('ai:search-literature', { query, limit, topJournals, topField }),
  aiRuntimePrewarm: (
    runtime: ExternalAgentRuntimeId,
    toolSpecs?: ExternalAgentToolSpec[]
  ): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ai:runtime-prewarm', runtime, toolSpecs),
  aiExternalStart: (payload: ExternalAgentStartPayload): Promise<{ started: boolean }> =>
    ipcRenderer.invoke('ai:external-agent-start', payload),
  aiExternalAbort: (requestId: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ai:external-agent-abort', requestId),
  aiExternalToolResult: (payload: ExternalAgentToolResult): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('ai:external-agent-tool-result', payload),
  onAiExternalEvent: (callback: (event: ExternalAgentEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, payload: ExternalAgentEvent) => callback(payload)
    ipcRenderer.on('ai:external-agent-event', listener)
    return () => ipcRenderer.removeListener('ai:external-agent-event', listener)
  },

  // ===== 引用工作台：Zotero 样式库 + Word / WPS 双向联用 =====
  citationCatalog: (keyword?: string): Promise<CitationCatalogResult> =>
    ipcRenderer.invoke('citation:catalog', keyword),
  citationInstalledStyles: (): Promise<CitationStyleSummary[]> =>
    ipcRenderer.invoke('citation:installed-styles'),
  citationInstallStyle: (id: string): Promise<CitationStyleSummary> =>
    ipcRenderer.invoke('citation:install-style', id),
  citationImportStyleFile: (): Promise<CitationStyleSummary | null> =>
    ipcRenderer.invoke('citation:import-style-file'),
  citationRemoveStyle: (id: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('citation:remove-style', id),
  citationReadStyleXml: (id: string): Promise<{ xml: string }> =>
    ipcRenderer.invoke('citation:read-style-xml', id),
  citationFormat: (payload: {
    styleId: string
    locale?: string
    superscript?: boolean
    markerMode?: CitationMarkerMode
    mergeSuperscript?: boolean
    mergeMode?: CitationMergeMode
    clusters: CitationClusterInput[]
  }): Promise<CitationFormatResult> => ipcRenderer.invoke('citation:format', payload),
  citationDocumentState: (): Promise<CitationDocumentState> =>
    ipcRenderer.invoke('citation:document-state'),
  citationInsertCitation: (request: {
    text: string
    superscript: boolean
    records: CitationRecordInput[]
    styleId?: string
    locale?: string
  }): Promise<CitationDocumentState> => ipcRenderer.invoke('citation:insert-citation', request),
  citationInsertBibliography: (request: {
    entries: Array<{ itemId: string; label: string; text: string }>
    heading?: string
  }): Promise<CitationDocumentState> => ipcRenderer.invoke('citation:insert-bibliography', request),
  citationReadDocument: (): Promise<DocumentCitationResult> =>
    ipcRenderer.invoke('citation:read-document'),
  citationRefreshDocument: (payload: {
    styleId: string
    locale?: string
    superscript?: boolean
  }): Promise<DocumentCitationResult & { updated: number }> =>
    ipcRenderer.invoke('citation:refresh-document', payload),
  citationInsertCrossReference: (request: {
    bookmark: string
    text?: string
    superscript?: boolean
  }): Promise<CitationDocumentState> => ipcRenderer.invoke('citation:insert-crossref', request),
  citationConvertCitations: () =>
    ipcRenderer.invoke('citation:convert-citations') as Promise<CitationConvertResult>,
  citationSettings: (): Promise<CitationSettings> => ipcRenderer.invoke('citation:settings'),
  citationSaveSettings: (settings: Partial<CitationSettings>): Promise<CitationSettings> =>
    ipcRenderer.invoke('citation:save-settings', settings),
  citationExportModule: (): Promise<{ path: string }> => ipcRenderer.invoke('citation:export-module'),
  citationQueueAdd: (payload: {
    label?: string
    text: string
    superscript: boolean
    records: CitationRecordInput[]
  }): Promise<{ queued: number }> => ipcRenderer.invoke('citation:queue-add', payload),
  citationSyncLibrary: (records: CitationSnapshotRecord[]): Promise<{ count: number }> =>
    ipcRenderer.invoke('citation:sync-library', records),
  citationSearchLibrary: (keyword?: string): Promise<CitationSnapshotRecord[]> =>
    ipcRenderer.invoke('citation:search-library', keyword),
  citationOpenPicker: (
    options?: Partial<CitationPickerOptions>
  ): Promise<{ inserted: boolean; documentName?: string; message?: string }> =>
    ipcRenderer.invoke('citation:open-picker', options),
  citationPickerSubmit: (payload: CitationPickerSubmit): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('citation-picker:submit', payload),
  citationPickerOptions: (): Promise<CitationPickerState> =>
    ipcRenderer.invoke('citation-picker:options'),
  citationPickerOptionsChanged: (callback: (options: CitationPickerState) => void): (() => void) => {
    const listener = (_event: unknown, options: CitationPickerState): void => callback(options)
    ipcRenderer.on('citation-picker:options-changed', listener)
    return () => {
      ipcRenderer.removeListener('citation-picker:options-changed', listener)
    }
  },
  citationHotkey: (
    accelerator?: string
  ): Promise<{ accelerator: string; registered: boolean; message?: string }> =>
    ipcRenderer.invoke('citation:hotkey', accelerator),

  // ===== 随记（全局快捷键浮窗 + 主界面 / 阅读器侧栏共用） =====
  quickNoteOpen: (context?: QuickNoteContext): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('quick-note:open', context),
  quickNoteContext: (): Promise<QuickNoteContext> => ipcRenderer.invoke('quick-note:context'),
  quickNoteMinimize: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('quick-note:minimize'),
  quickNoteToggleMaximize: (): Promise<{ ok: boolean; maximized: boolean }> =>
    ipcRenderer.invoke('quick-note:toggle-maximize'),
  quickNoteClose: (): Promise<{ ok: boolean }> => ipcRenderer.invoke('quick-note:close'),
  quickNoteContextChanged: (callback: (context: QuickNoteContext) => void): (() => void) => {
    const listener = (_event: unknown, context: QuickNoteContext): void => callback(context)
    ipcRenderer.on('quick-note:context-changed', listener)
    return () => {
      ipcRenderer.removeListener('quick-note:context-changed', listener)
    }
  },
  quickNoteHotkeyStatus: (): Promise<{ accelerator: string; registered: boolean; message?: string }> =>
    ipcRenderer.invoke('quick-note:hotkey-status'),
  quickNoteOpenLink: (href: string): Promise<{ ok: boolean }> =>
    ipcRenderer.invoke('quick-note:open-link', href),
  /** 主窗口监听：来自浮窗 / 其它窗口转发的文献库链接 citeweave://library|article/<id>。 */
  onAppOpenLink: (callback: (href: string) => void): (() => void) => {
    const listener = (_event: unknown, href: string): void => callback(href)
    ipcRenderer.on('app:open-link', listener)
    return () => {
      ipcRenderer.removeListener('app:open-link', listener)
    }
  },

  // ===== 引用宏助手（官方可选插件，只读检测 Word / WPS 里的宏） =====
  citationMacroStatus: (): Promise<CitationMacroStatus> =>
    ipcRenderer.invoke('citation-macro:status'),
  citationMacroExport: (): Promise<{ path: string }> =>
    ipcRenderer.invoke('citation-macro:export'),
  citationMacroOpenFolder: (path: string): Promise<{ opened: boolean }> =>
    ipcRenderer.invoke('citation-macro:open-folder', path),
  citationMacroChanged: (callback: (status: CitationMacroStatus) => void): (() => void) => {
    const listener = (_event: unknown, status: CitationMacroStatus): void => callback(status)
    ipcRenderer.on('citation-macro:changed', listener)
    return () => {
      ipcRenderer.removeListener('citation-macro:changed', listener)
    }
  },

  // ===== 外部智能体访问（本地 CLI / MCP 读取文献库与写回笔记） =====
  agentSyncSnapshot: (
    snapshot: AgentSnapshot
  ): Promise<{ ok: boolean; counts: AgentSetupInfo['counts']; updatedAt: number }> =>
    ipcRenderer.invoke('agent:sync-snapshot', snapshot),
  agentGetSetup: (): Promise<AgentSetupInfo> => ipcRenderer.invoke('agent:setup'),
  agentSaveSettings: (settings: Partial<AgentSettings>): Promise<AgentSettings> =>
    ipcRenderer.invoke('agent:save-settings', settings),
  agentOnActionRequest: (callback: (request: AgentActionRequest) => void): (() => void) => {
    const listener = (_event: unknown, request: AgentActionRequest): void => callback(request)
    ipcRenderer.on('agent:action-request', listener)
    return () => {
      ipcRenderer.removeListener('agent:action-request', listener)
    }
  },
  agentRespondAction: (response: AgentActionResponse): void => {
    ipcRenderer.send('agent:action-response', response)
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', electronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore - exposed for renderer when context isolation is disabled
  window.electron = electronAPI
  // @ts-ignore - exposed for renderer when context isolation is disabled
  window.api = api
}

// 文献数据导入 / 标识符检索（在文件末尾追加，不触碰引用指标类型声明）
type ReferenceItemType = 'journalArticle' | 'book' | 'bookChapter' | 'other'

type ParsedReference = {
  itemType: ReferenceItemType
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

type ReferenceFormat = 'BibTeX' | 'RIS' | 'EndNote Tagged' | 'EndNote XML'

type ReferenceParseResult = {
  format: ReferenceFormat
  records: ParsedReference[]
  error?: string
}

type IdentifierKind = 'doi' | 'isbn'

type IdentifierErrorKind =
  | 'invalid-format'
  | 'invalid-checksum'
  | 'http-404'
  | 'http-429'
  | 'http-error'
  | 'network'
  | 'not-found'
  | 'parse'

type LookupDiagnostic = {
  source: string
  httpStatus?: number
  ok: boolean
  error?: string
}

type AttachmentRefApi = {
  id: string
  fileName: string
  path: string
  sha256: string
  size: number
  addedAt: number
  duplicate: boolean
}

type OpenPdfFetchResult = {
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

type IdentifierLookupResult = {
  kind: IdentifierKind
  normalized: string
  status: 'success' | 'partial' | 'failed'
  record: ParsedReference | null
  metadataSources: string[]
  diagnostics: LookupDiagnostic[]
  errorKind?: IdentifierErrorKind
  error?: string
}

// ===== 期刊指标：独立桥接命名空间（追加，不改动 citation / reference 相关声明） =====
type JournalMetricStatus =
  'success' | 'failed' | 'unconfigured-source' | 'pending-confirmation' | 'unsupported'

type JournalSourceId =
  | 'clarivate-jcr'
  | 'elsevier-scopus'
  | 'scimago'
  | 'cas-import'
  | 'crossref'
  | 'openalex'
  | 'user-import'
  | 'easyscholar'

type JournalMetricKey =
  | 'JIF'
  | 'JCRQuartile'
  | 'JIFPercentile'
  | 'CASQuartile'
  | 'CiteScore'
  | 'SJR'
  | 'SNIP'
  // easyScholar 开放接口实际返回的字段（追加）
  | 'JIF5Year'
  | 'CASQuartileBasic'
  | 'CASQuartileUp'
  | 'CASQuartileUpTop'
  | 'CASQuartileUpSmall'
  | 'EI'
  | 'JCI'
  | 'CASWarning'

type JournalMatchBasis = 'ISSN' | 'eISSN' | 'normalized-title' | 'user-confirmed'

type JournalMetrics = {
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
  source: JournalSourceId
  sourceLabel: string
  lastSuccessfulAt?: string
  lastAttemptAt: string
  status: JournalMetricStatus
  metricYear?: number
  category?: string
  SJRYear?: number
  SNIPYear?: number
  metricKey?: JournalMetricKey
  matchBasis?: JournalMatchBasis
  httpStatus?: number
  sourceUrl?: string
  note?: string
  error?: string
}

type JournalSourceConfig = {
  id: JournalSourceId
  label: string
  provides: JournalMetricKey[]
  requiresAuthorization: boolean
  configured: boolean
  keyEnvVar?: string
  endpoint?: string
  note: string
  httpStatus?: number
}

type JournalDiagnostic = {
  source: string
  url: string
  httpStatus?: number
  ok: boolean
  error?: string
}

type JournalMatchCandidate = {
  journalId: string
  journalTitle: string
  ISSN?: string
  eISSN?: string
  publisher?: string
  matchBasis: JournalMatchBasis
  confidence: number
  requiresConfirmation: boolean
}

type JournalResolveResult = {
  status: 'matched' | 'ambiguous' | 'not-found'
  candidate?: JournalMatchCandidate
  candidates: JournalMatchCandidate[]
  requiresConfirmation: boolean
  diagnostics: JournalDiagnostic[]
  message: string
}

type JournalLookupInput = {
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

type JournalQueryState =
  | 'journal-not-matched'
  | 'easyscholar-unconfigured'
  | 'easyscholar-failed'
  | 'easyscholar-rate-limited'
  | 'matched-no-data'
  | 'success'

type JournalQueryResult = {
  journalId?: string
  entries: JournalMetrics[]
  sourceConfigs: JournalSourceConfig[]
  diagnostics: JournalDiagnostic[]
  resolve: JournalResolveResult
  state: JournalQueryState
  easyScholarHttpStatus?: number
  message: string
}

type JournalImportResult = {
  entries: JournalMetrics[]
  imported: number
  rejected: number
  diagnostics: JournalDiagnostic[]
  message: string
}

type EasyScholarConnection =
  'not-tested' | 'valid' | 'invalid-key' | 'network-error' | 'rate-limited' | 'unknown'

/** 渲染层只能拿到状态与掩码，绝不接收完整密钥。 */
type EasyScholarStatus = {
  configured: boolean
  masked: string
  encryptionAvailable: boolean
  connection: EasyScholarConnection
  lastTestAt?: string
  lastTestHttpStatus?: number
  lastTestApiCode?: number
  error?: string
}

type EasyScholarTestResult = {
  status: 'valid' | 'invalid-key' | 'network-error' | 'rate-limited' | 'no-data' | 'not-configured'
  httpStatus?: number
  apiCode?: number
  message: string
  state: EasyScholarStatus
}

const journalApi = {
  queryMetrics: (payload: JournalLookupInput): Promise<JournalQueryResult> =>
    ipcRenderer.invoke('journal:query-metrics', payload),
  importMetrics: (payload: {
    journalId: string
    journalTitle: string
    text: string
    format: 'csv' | 'json'
  }): Promise<JournalImportResult> => ipcRenderer.invoke('journal:import-metrics', payload),
  // easyScholar 配置：明文密钥仅随 setKey 请求进入主进程，返回值只有状态与掩码。
  easyScholarStatus: (): Promise<EasyScholarStatus> => ipcRenderer.invoke('easyscholar:get-status'),
  easyScholarSetKey: (key: string): Promise<EasyScholarStatus> =>
    ipcRenderer.invoke('easyscholar:set-key', { key }),
  easyScholarClearKey: (): Promise<EasyScholarStatus> =>
    ipcRenderer.invoke('easyscholar:clear-key'),
  easyScholarTest: (): Promise<EasyScholarTestResult> => ipcRenderer.invoke('easyscholar:test')
}

if (process.contextIsolated) {
  contextBridge.exposeInMainWorld('journalApi', journalApi)
} else {
  // @ts-ignore - exposed for renderer when context isolation is disabled
  window.journalApi = journalApi
}
