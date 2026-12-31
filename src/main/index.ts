// 必须是第一个导入：在其它模块读取 app.getPath('userData') 之前完成自定义数据目录的迁移与切换
import './userDataLocation'
import { extractPdfPageTexts } from './metadata/pdfTextService'
import { app, shell, BrowserWindow, ipcMain, globalShortcut, Menu, type MenuItemConstructorOptions } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import {
  extractPdfTextFields,
  identifyPdf,
  queryCitationMetrics,
  type CitationQueryInput
} from './metadata/metadataService'
import {
  translateText,
  translateTexts,
  type TranslationEngineId
} from './translation/translationService'
import { generateAiKeywords } from './metadata/providers/chinese/keywordProvider'
import {
  checkNativeOcrEnvironment,
  cleanNativeOcrCache,
  disposeNativeOcr,
  runNativeOcr
} from './metadata/nativeOcrService'
import {
  cleanPopplerCache,
  disposePopplerProcess,
  getPopplerVersion
} from './metadata/popplerService'
import { parseReferenceFile } from './reference/referenceParser'
import { lookupIdentifier } from './reference/identifierService'
import { fetchOpenAccessPdf } from './reference/openAccessPdf'
import { fetchPaperReferences } from './reference/referencesService'
import {
  deleteAttachments,
  readAttachment,
  resolveAttachmentPath,
  saveAttachment,
  sha256Bytes
} from './attachments/attachmentStore'
import {
  queryJournalMetrics,
  importJournalMetrics,
  getEasyScholarConfigStatus,
  setEasyScholarSecretKey,
  removeEasyScholarSecretKey,
  testEasyScholarConnection
} from './journal/journalMetricsService'
import type { JournalImportInput, JournalQueryInput } from './journal/journalTypes'
import { registerAblesciBrowserHandlers, getAblesciBrowser } from './community/ablesciBrowser'
import { registerGeneralBrowserHandlers } from './community/generalBrowser'
import { registerPluginHandlers } from './plugins/pluginManager'
import { registerAppPathHandlers } from './appPaths'
import { registerAppUpdateHandlers } from './updater'
import { registerSyncHandlers } from './sync/webdavSyncService'
import { initReflowService, registerReflowHandlers } from './reflow/service'
import { registerCommunityPoolHandlers } from './community/communityPool'
import { registerCommunityGithubHandlers } from './community/communityGithub'
import {
  registerCitationMacroHandlers,
  stopCitationMacroWatcher,
  syncCitationMacroWatcher
} from './plugins/citationMacroHelper'
import { registerBuiltinCapabilityHandlers } from './plugins/builtinCapabilities'
import { registerClippingHandlers } from './clipping/clippingService'
import { registerLinkImportHandlers } from './clipping/linkImportService'
import { registerLinkReaderHandlers } from './clipping/linkReaderService'
import { registerExportHandlers } from './export/exportService'
import { registerWritingHandlers } from './writing/writingExportService'
import { registerTypesetHandlers } from './writing/typesetEngine'
import { registerZoteroImportHandlers } from './zotero/zoteroImportService'
import { registerTerminologyHandlers } from './terminology/terminologyService'
import { registerLauncherHandlers } from './launcher/desktopLauncher'
import { registerLauncherEmbedHandlers } from './launcher/windowEmbed'
import { registerAiChatHandlers } from './ai/aiChatService'
import { registerMineruHandlers } from './ai/mineruService'
import { registerExternalAgentHandlers } from './ai/externalAgent'
import { registerRuntimeInfoHandlers } from './ai/runtimeInfo'
import { registerAiTuningHandlers } from './ai/aiTuning'
import { registerLiteratureSearchHandlers } from './ai/literatureSearch'
import { registerPdf2zhHandlers } from './pdf2zh/pdf2zhService'
import { registerCitationHandlers } from './citation/citationService'
import { registerAgentHandlers } from './agent/agentService'
import { registerAgentBridgeHandlers } from './agent/agentBridge'
import { loadPubScholarSignatureSecret, getPubScholarSecretStatus } from './metadata/pubScholarSecret'
import { startConnectorServer, warmUpCitationStyles } from './citation/connectorServer'
import { installWpsAddin } from './citation/wpsAddin'
import {
  closeCitationPicker,
  registerCitationHotkey,
  registerCitationPickerHandlers
} from './citation/citationPicker'
import {
  closeQuickNoteWindow,
  registerQuickNoteHandlers,
  registerQuickNoteHotkey
} from './quickNotes'
import { extractDocxText, extractPptxText } from './ai/documentText'
import {
  confirmCnkiVerified,
  isCnkiVerified,
  openCnkiVerificationWindow
} from './metadata/providers/chinese/cnkiVerification'

// 当前运行环境无可用 GPU，GPU 进程会反复崩溃导致窗口无法启动。
// PDF 通过 pdfjs 的 CPU canvas 渲染，禁用 GPU 不影响阅读与缩略图。
// 必须在 app.ready 之前追加命令行开关。
app.commandLine.appendSwitch('disable-gpu')
app.commandLine.appendSwitch('disable-gpu-sandbox')
app.commandLine.appendSwitch('disable-software-rasterizer')
// Electron 44 跨源 iframe（如 DeepSeek 微信扫码登录的 open.weixin.qq.com 框架）会以
// net::ERR_ABORTED 失败导致二维码空白；关闭站点隔离，让跨源 iframe 与主页面同进程渲染。
app.commandLine.appendSwitch('disable-site-isolation-trials')
app.commandLine.appendSwitch('disable-features', 'IsolateOrigins,site-per-process')

type IdentifyPdfPayload = {
  id: string
  fileName: string
  bytes: Uint8Array
  ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
  chineseSourceOrder?: Array<'pubscholar' | 'cnki' | 'ncpssd' | 'yiigle'>
  enableChineseSources?: boolean
}

function registerMetadataHandlers(): void {
  ipcMain.handle('metadata:identify-pdf', async (event, payload: IdentifyPdfPayload) => {
    if (!payload || typeof payload.id !== 'string' || typeof payload.fileName !== 'string') {
      throw new Error('识别请求缺少文件信息。')
    }

    if (!(payload.bytes instanceof Uint8Array) || payload.bytes.byteLength === 0) {
      throw new Error('没有收到有效的 PDF 文件数据。')
    }

    if (payload.bytes.byteLength > 100 * 1024 * 1024) {
      throw new Error('单个 PDF 文件不能超过 100 MB。')
    }

    if (!payload.fileName.toLowerCase().endsWith('.pdf')) {
      throw new Error('当前元数据识别服务仅支持 PDF 文件。')
    }

    const result = await identifyPdf(
      payload.fileName,
      payload.bytes,
      (progress) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('metadata:progress', {
            id: payload.id,
            ...progress
          })
        }
      },
      {
        aiConfig: payload.ai,
        chineseSourceOrder: payload.chineseSourceOrder,
        enableChineseSources: payload.enableChineseSources
      }
    )
    // 开发诊断：记录当前文献 ID 与识别出的期刊身份字段（正式界面不显示）。
    if (is.dev) {
      console.log(
        '[CiteWeave JournalDiag] metadata.identify',
        JSON.stringify({
          recordId: payload.id,
          status: result.status,
          title: result.metadata.title || '',
          doi: result.metadata.doi || '',
          journal: result.metadata.journal || '',
          issn: result.metadata.issn || '',
          eissn: result.metadata.eissn || '',
          authors: (result.metadata.authors || []).slice(0, 5),
          year: result.metadata.year || '',
          queriedAt: result.metadata.queriedAt || ''
        })
      )
    }
    return result
  })

  // 轻量提取本地 PDF 摘要 / 关键词：详情页对缺失摘要的历史记录自动补全，不联网、不 OCR。
  ipcMain.handle(
    'metadata:extract-pdf-fields',
    async (_event, payload: { fileName?: string; bytes?: Uint8Array }) => {
      if (!payload || typeof payload.fileName !== 'string') {
        throw new Error('提取请求缺少文件名。')
      }
      if (!(payload.bytes instanceof Uint8Array) || payload.bytes.byteLength === 0) {
        throw new Error('没有收到有效的 PDF 文件数据。')
      }
      if (payload.bytes.byteLength > 100 * 1024 * 1024) {
        throw new Error('单个 PDF 文件不能超过 100 MB。')
      }
      return extractPdfTextFields(payload.fileName, payload.bytes)
    }
  )

  // AI 推荐关键词：仅在原文与数据库均无关键词且用户已配置 AI 时调用。
  // 只返回推荐结果（不落盘）；渲染层负责写入 aiKeywords + keywordGeneratedAt 缓存。
  ipcMain.handle(
    'metadata:generate-keywords',
    async (
      _event,
      payload: {
        title?: string
        abstract?: string
        fullText?: string
        language?: string
        ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
      }
    ) => {
      const ai = payload?.ai
      const aiRuntime = ai?.runtime === 'codex' || ai?.runtime === 'claude' ? ai.runtime : undefined
      if (!ai || (!aiRuntime && (!ai.baseURL || !ai.apiKey || !ai.model))) {
        throw new Error('AI 关键词未配置（需要 baseURL / apiKey / model，或切换到 Codex / Claude CLI 运行时）')
      }
      if (typeof payload?.title !== 'string' || !payload.title.trim()) {
        throw new Error('缺少标题，无法生成推荐关键词。')
      }
      const keywords = await generateAiKeywords(
        {
          title: payload.title,
          abstract: typeof payload.abstract === 'string' ? payload.abstract : '',
          fullText: typeof payload.fullText === 'string' ? payload.fullText : '',
          language: typeof payload.language === 'string' ? payload.language : ''
        },
        ai
      )
      return { keywords }
    }
  )

  // OCR 环境自检：返回 Tesseract / Poppler(pdftoppm) 是否可用与语言包。
  ipcMain.handle('ocr:environment', () => {
    const env = checkNativeOcrEnvironment()
    return {
      ...env,
      poppler: { version: getPopplerVersion(), available: Boolean(getPopplerVersion()) }
    }
  })

  // 手动触发原生 OCR 并生成可搜索 PDF 副本（用于验证/调试）。
  ipcMain.handle(
    'ocr:run-native',
    async (
      _event,
      payload: {
        bytes: Uint8Array
        pages: number[]
        language?: string
        buildSearchablePdf?: boolean
      }
    ) => {
      const bytes =
        payload?.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload?.bytes ?? [])
      return runNativeOcr(bytes, {
        pages: Array.isArray(payload?.pages) ? payload.pages : [1],
        language: typeof payload?.language === 'string' ? payload.language : 'chi_sim+eng',
        buildSearchablePdf: Boolean(payload?.buildSearchablePdf)
      })
    }
  )

  // 清理 OCR 与 Poppler 缓存（设置页「OCR 缓存管理」）。
  ipcMain.handle('ocr:clean-cache', async () => {
    const poppler = await cleanPopplerCache(0)
    const native = await cleanNativeOcrCache()
    return { removed: poppler + native }
  })

  // 单篇手动刷新引用指标：只重新查询三个引用源，不触碰基础元数据。
  ipcMain.handle('metadata:refresh-citations', async (_event, payload: CitationQueryInput) => {
    if (!payload || typeof payload.title !== 'string') {
      throw new Error('刷新引用请求缺少论文信息。')
    }
    const hint = payload.s2CitationHint
    return queryCitationMetrics({
      doi: typeof payload.doi === 'string' ? payload.doi : '',
      title: payload.title,
      authors: Array.isArray(payload.authors) ? payload.authors : [],
      year: typeof payload.year === 'string' ? payload.year : '',
      s2CitationHint:
        hint && typeof hint.citationCount === 'number'
          ? {
              citationCount: hint.citationCount,
              paperId: typeof hint.paperId === 'string' ? hint.paperId : undefined,
              doi: typeof hint.doi === 'string' ? hint.doi : undefined
            }
          : undefined,
      // 交给服务层统一合并：失败时保留上一次成功获取的引用次数与成功时间。
      previousMetrics: Array.isArray(payload.previousMetrics) ? payload.previousMetrics : undefined
    })
  })
}

function registerReferenceHandlers(): void {
  // 结构化文献数据解析：内容由渲染层以文本传入，不读取本地文件、不触碰 PDF。
  ipcMain.handle(
    'reference:parse-file',
    async (_event, payload: { fileName: string; content: string }) => {
      if (!payload || typeof payload.fileName !== 'string' || typeof payload.content !== 'string') {
        throw new Error('文献数据解析请求缺少文件内容。')
      }
      if (payload.content.length > 5 * 1024 * 1024) {
        throw new Error('单个文献数据文件不能超过 5 MB。')
      }
      return parseReferenceFile(payload.fileName, payload.content)
    }
  )

  // DOI / ISBN 在线检索：真实查询外部数据源并返回明确的错误分类。
  ipcMain.handle('reference:lookup-identifier', async (_event, payload: { raw: string }) => {
    if (!payload || typeof payload.raw !== 'string') {
      throw new Error('标识符检索请求为空。')
    }
    return lookupIdentifier(payload.raw)
  })

  // DOI / 开放获取 PDF 地址下载：只取出版方/仓储公开提供的 PDF，不绕过订阅限制。
  ipcMain.handle(
    'reference:fetch-open-pdf',
    async (_event, payload: { doi: string; title?: string; pdfUrl?: string }) => {
      if (!payload || (typeof payload.doi !== 'string' && typeof payload.pdfUrl !== 'string')) {
        throw new Error('开放 PDF 下载请求缺少 DOI 或 PDF 地址。')
      }
      return fetchOpenAccessPdf(
        typeof payload.doi === 'string' ? payload.doi : '',
        typeof payload.title === 'string' ? payload.title : '',
        typeof payload.pdfUrl === 'string' ? payload.pdfUrl : ''
      )
    }
  )

  // 论文引用文献（参考文献列表）：真实查询 OpenAlex，返回明确状态与条目。
  ipcMain.handle(
    'reference:fetch-paper-references',
    async (
      _event,
      payload: { doi?: string; title?: string; authors?: string[]; year?: string; limit?: number }
    ) => {
      if (!payload || typeof payload !== 'object') {
        throw new Error('引用文献查询请求为空。')
      }
      return fetchPaperReferences({
        doi: typeof payload.doi === 'string' ? payload.doi : '',
        title: typeof payload.title === 'string' ? payload.title : '',
        authors: Array.isArray(payload.authors)
          ? payload.authors.filter((item): item is string => typeof item === 'string')
          : [],
        year: typeof payload.year === 'string' ? payload.year : '',
        limit: typeof payload.limit === 'number' ? payload.limit : undefined
      })
    }
  )
}

// 标题翻译：支持多个翻译引擎（Google / Bing / MyMemory / DeepL / 百度 / 有道 / AI），
// 由主进程发起以避免渲染层 CORS；失败时返回明确错误，渲染层保留原始标题并提示「翻译暂不可用」，绝不伪造译文。
type TranslateTitlePayload = {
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

type TranslateBatchPayload = Omit<TranslateTitlePayload, 'text'> & { texts: string[] }

function registerTranslationHandlers(): void {
  const handleTranslate = async (_event: unknown, payload: TranslateTitlePayload) => {
    if (!payload || typeof payload.text !== 'string' || !payload.text.trim()) {
      throw new Error('翻译内容为空。')
    }
    const langpair = typeof payload.langpair === 'string' ? payload.langpair : 'en|zh-CN'
    const order =
      Array.isArray(payload.engineOrder) && payload.engineOrder.length > 0
        ? (payload.engineOrder as TranslationEngineId[])
        : undefined
    const result = await translateText(payload.text, langpair, {
      order,
      azureKey: payload.azureKey,
      azureRegion: payload.azureRegion,
      deeplApiKey: payload.deeplApiKey,
      deeplPro: payload.deeplPro,
      baiduAppId: payload.baiduAppId,
      baiduSecret: payload.baiduSecret,
      youdaoAppId: payload.youdaoAppId,
      youdaoSecret: payload.youdaoSecret,
      ai: payload.ai
    })
    return { translatedText: result.translatedText, source: result.source, langpair }
  }
  // 批量翻译：全文对照翻译按页一次提交多个段落，由主进程去重、分块并并发请求引擎。
  const handleTranslateBatch = async (_event: unknown, payload: TranslateBatchPayload) => {
    const texts = Array.isArray(payload?.texts)
      ? payload.texts.filter((item): item is string => typeof item === 'string')
      : []
    const langpair = typeof payload?.langpair === 'string' ? payload.langpair : 'en|zh-CN'
    const order =
      Array.isArray(payload?.engineOrder) && payload.engineOrder.length > 0
        ? (payload.engineOrder as TranslationEngineId[])
        : undefined
    return translateTexts(texts, langpair, {
      order,
      azureKey: payload?.azureKey,
      azureRegion: payload?.azureRegion,
      deeplApiKey: payload?.deeplApiKey,
      deeplPro: payload?.deeplPro,
      baiduAppId: payload?.baiduAppId,
      baiduSecret: payload?.baiduSecret,
      youdaoAppId: payload?.youdaoAppId,
      youdaoSecret: payload?.youdaoSecret,
      ai: payload?.ai
    })
  }
  // 标题翻译沿用的旧通道 + 通用文本翻译（阅读器选中翻译 / 全文翻译）
  ipcMain.handle('translation:translate-title', handleTranslate)
  ipcMain.handle('translation:translate-text', handleTranslate)
  ipcMain.handle('translation:translate-batch', handleTranslateBatch)
}

// 期刊指标：独立 IPC 命名空间，与引用指标 / 文献导入互不干扰。
function registerJournalHandlers(): void {
  ipcMain.handle('journal:query-metrics', async (_event, payload: JournalQueryInput) => {
    if (!payload || typeof payload !== 'object') {
      throw new Error('期刊指标查询请求为空。')
    }
    return queryJournalMetrics({
      doi: typeof payload.doi === 'string' ? payload.doi : '',
      journalTitle: typeof payload.journalTitle === 'string' ? payload.journalTitle : '',
      publicationTitle:
        typeof payload.publicationTitle === 'string' ? payload.publicationTitle : '',
      issn: typeof payload.issn === 'string' ? payload.issn : '',
      eissn: typeof payload.eissn === 'string' ? payload.eissn : '',
      paperTitle: typeof payload.paperTitle === 'string' ? payload.paperTitle : '',
      authors: Array.isArray(payload.authors)
        ? payload.authors.filter((item): item is string => typeof item === 'string')
        : [],
      year: typeof payload.year === 'string' ? payload.year : '',
      documentId: typeof payload.documentId === 'string' ? payload.documentId : '',
      userConfirmedJournalId:
        typeof payload.userConfirmedJournalId === 'string' ? payload.userConfirmedJournalId : ''
    })
  })

  ipcMain.handle('journal:import-metrics', async (_event, payload: JournalImportInput) => {
    if (!payload || typeof payload.journalId !== 'string' || typeof payload.text !== 'string') {
      throw new Error('期刊指标导入请求缺少期刊 ID 或文件内容。')
    }
    if (payload.text.length > 5 * 1024 * 1024) {
      throw new Error('单个导入文件不能超过 5 MB。')
    }
    return importJournalMetrics({
      journalId: payload.journalId,
      journalTitle: typeof payload.journalTitle === 'string' ? payload.journalTitle : '',
      text: payload.text,
      format: payload.format === 'json' ? 'json' : 'csv'
    })
  })
}

// easyScholar 密钥配置：明文只在 IPC 请求体中出现一次，随即由主进程加密落盘；
// 所有返回值仅含「已配置/未配置」状态与掩码，渲染层拿不到完整密钥。
function registerEasyScholarHandlers(): void {
  ipcMain.handle('easyscholar:get-status', () => getEasyScholarConfigStatus())

  ipcMain.handle('easyscholar:set-key', (_event, payload: { key: string }) => {
    if (!payload || typeof payload.key !== 'string') {
      throw new Error('密钥输入为空。')
    }
    return setEasyScholarSecretKey(payload.key)
  })

  ipcMain.handle('easyscholar:clear-key', () => removeEasyScholarSecretKey())

  ipcMain.handle('easyscholar:test', async () => testEasyScholarConnection())
}

// 科研通内置浏览器（WebContentsView）：仅作为普通网页浏览器使用。
// 会话、导航与安全边界全部在 ./community/ablesciBrowser 中维护。

function createWindow(): void {
  const mainWindow = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 900,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    // 只把网页 / 邮件链接交给系统默认程序；weixin:// 等自定义协议不在这里打开，避免意外拉起外部客户端。
    try {
      const parsed = new URL(details.url)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
        void shell.openExternal(details.url)
      }
    } catch {
      /* 忽略非法链接 */
    }
    return { action: 'deny' }
  })

  mainWindow.on('closed', () => {
    // 主窗口关闭时释放内置浏览器视图。
    getAblesciBrowser().destroy()
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function registerAttachmentHandlers(): void {
  ipcMain.handle(
    'attachment:save',
    (_event, payload: { recordId: string; fileName: string; bytes: Uint8Array | number[] }) => {
      if (
        !payload ||
        typeof payload.recordId !== 'string' ||
        typeof payload.fileName !== 'string'
      ) {
        throw new Error('附件保存参数不完整。')
      }
      const bytes =
        payload.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload.bytes ?? [])
      if (bytes.length === 0) throw new Error('附件内容为空。')
      return saveAttachment(payload.recordId, payload.fileName, bytes)
    }
  )

  ipcMain.handle('pdf:page-texts', async (_event, bytes: Uint8Array) => {
    if (!(bytes instanceof Uint8Array)) throw new Error('PDF 数据无效')
    return extractPdfPageTexts(bytes)
  })

  ipcMain.handle('attachment:read', (_event, payload: { path: string }) => {
    if (!payload || typeof payload.path !== 'string') throw new Error('附件路径无效。')
    // 直接传 Uint8Array（结构化克隆），避免 9MB PDF 被展开成 900 万个 number 导致打开缓慢/失败。
    return readAttachment(payload.path)
  })

  ipcMain.handle('attachment:delete', (_event, payload: { paths: string[] }) => {
    if (!payload || !Array.isArray(payload.paths)) return 0
    return deleteAttachments(payload.paths)
  })

  ipcMain.handle('attachment:hash', (_event, payload: { bytes: Uint8Array | number[] }) => {
    const bytes =
      payload?.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array(payload?.bytes ?? [])
    return sha256Bytes(bytes)
  })

  // 用系统默认程序打开非 PDF 附件（网页截图 PNG 等）；仅允许附件目录内的文件。
  ipcMain.handle('attachment:open', async (_event, payload: { path: string }) => {
    if (!payload || typeof payload.path !== 'string') return { opened: false, error: '附件路径无效' }
    const resolved = resolveAttachmentPath(payload.path)
    if (!resolved) return { opened: false, error: '附件文件不存在或路径不在附件目录中' }
    const error = await shell.openPath(resolved)
    return error ? { opened: false, error } : { opened: true }
  })
}

/** 截图问 AI：抓取当前窗口可见内容为位图（不落盘），由渲染层自行框选裁剪。 */
function registerWindowHandlers(): void {
  ipcMain.handle(
    'window:capture',
    async (event): Promise<{ ok: boolean; dataUrl?: string; width?: number; height?: number; error?: string }> => {
      const window = BrowserWindow.fromWebContents(event.sender)
      if (!window || window.isDestroyed()) return { ok: false, error: '当前窗口不可用，无法截图。' }
      try {
        const image = await window.webContents.capturePage()
        if (!image || image.isEmpty()) return { ok: false, error: '窗口截图为空，请重试。' }
        const size = image.getSize()
        return { ok: true, dataUrl: image.toDataURL(), width: size.width, height: size.height }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    }
  )
}

/**
 * 隐藏式应用菜单：只保留系统原生编辑 role，提供 Ctrl+A/C/V/X/Z/Y 等常规快捷键。
 * 窗口开启 autoHideMenuBar，平时不可见，不影响界面布局。
 */
function installStandardApplicationMenu(): void {
  const editSubmenu: MenuItemConstructorOptions[] = [
    { role: 'undo', label: '撤销' },
    { role: 'redo', label: '重做' },
    { type: 'separator' },
    { role: 'cut', label: '剪切' },
    { role: 'copy', label: '复制' },
    { role: 'paste', label: '粘贴' },
    { type: 'separator' },
    { role: 'selectAll', label: '全选' }
  ]
  const template: MenuItemConstructorOptions[] =
    process.platform === 'darwin'
      ? [
          { role: 'appMenu' },
          { label: '编辑', submenu: editSubmenu },
          {
            label: '窗口',
            submenu: [{ role: 'minimize', label: '最小化' }, { role: 'close', label: '关闭窗口' }]
          }
        ]
      : [
          { label: '编辑', submenu: editSubmenu },
          {
            label: '窗口',
            submenu: [{ role: 'minimize', label: '最小化' }, { role: 'close', label: '关闭窗口' }]
          }
        ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.citeweave.app')
  installStandardApplicationMenu()
  // PubScholar 签名密钥外置：启动时从环境变量 / userData 用户配置装载（源码不含密钥）。
  loadPubScholarSignatureSecret()
  ipcMain.handle('pubscholar:get-status', () => getPubScholarSecretStatus())

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  registerMetadataHandlers()
  registerReferenceHandlers()
  registerAttachmentHandlers()
  registerWindowHandlers()
  registerJournalHandlers()
  registerEasyScholarHandlers()
  registerTranslationHandlers()
  registerAblesciBrowserHandlers()
  registerGeneralBrowserHandlers()
  registerPluginHandlers()
  registerAppPathHandlers()
  registerAppUpdateHandlers()
  registerSyncHandlers()
  registerReflowHandlers()
  registerCommunityPoolHandlers()
  registerCommunityGithubHandlers()
  registerCitationMacroHandlers()
  registerBuiltinCapabilityHandlers()
  registerClippingHandlers()
  registerLinkImportHandlers()
  registerLinkReaderHandlers()
  registerExportHandlers()
  registerWritingHandlers()
  registerTypesetHandlers()
  registerZoteroImportHandlers()
  registerTerminologyHandlers()
  registerLauncherHandlers()
  registerLauncherEmbedHandlers()
  registerAiChatHandlers()
  registerMineruHandlers()
  registerExternalAgentHandlers()
  registerRuntimeInfoHandlers()
  registerAiTuningHandlers()
  registerLiteratureSearchHandlers()
  registerPdf2zhHandlers()
  registerCitationHandlers()
  registerCitationPickerHandlers()
  registerQuickNoteHandlers()
  registerAgentBridgeHandlers()
  registerAgentHandlers()
  // 官方重排服务：本机中继 + 接单工作线程（未配置/未登录时静默空闲，不影响其它功能）。
  void initReflowService()

  // 引用工作台：本地连接器服务（供 Word / WPS 的 VBA 模块与 WPS JS 加载项调用）+ 常用样式预装。
  void startConnectorServer().then((connector) => {
    if (connector) {
      console.log(`[citation] 本地连接器已启动：http://127.0.0.1:${connector.port}`)
      const wps = installWpsAddin(connector.port, connector.token)
      if (wps.installed) {
        console.log(`[citation] WPS 加载项已登记：${wps.url}`)
      } else if (wps.error) {
        console.warn(`[citation] WPS 加载项登记失败：${wps.error}`)
      }
    }
  })
  void warmUpCitationStyles()

  // 文档内选文献：全局快捷键（Word / WPS 内零安装，按下即弹出置顶选文献窗）。
  const hotkey = registerCitationHotkey()
  if (hotkey.registered) {
    console.log(`[citation] 文档内选文献快捷键：${hotkey.accelerator}`)
  } else {
    console.warn(`[citation] 快捷键注册失败：${hotkey.message ?? '未知原因'}`)
  }

  // 随记：全局快捷键（软件内外均可唤出置顶随记浮窗）。
  const quickNoteHotkey = registerQuickNoteHotkey()
  if (quickNoteHotkey.registered) {
    console.log(`[quick-note] 随记快捷键：${quickNoteHotkey.accelerator}`)
  } else {
    console.warn(`[quick-note] 快捷键注册失败：${quickNoteHotkey.message ?? '未知原因'}`)
  }

  // 引用宏助手（官方可选插件）：启用后自动感知 Word / WPS 的开关与宏安装变化。
  syncCitationMacroWatcher()

  ipcMain.handle(
    'ai:extract-document-text',
    async (_event, payload: { bytes: Uint8Array; fileName: string }) => {
      try {
        const bytes = payload?.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array()
        if (bytes.length === 0) return { ok: false, error: '文件内容为空。' }
        const fileName = String(payload?.fileName || '').toLowerCase()
        const buffer = Buffer.from(bytes)
        if (/\.(docx)$/.test(fileName)) return { ok: true, text: extractDocxText(buffer) }
        if (/\.(pptx)$/.test(fileName)) return { ok: true, text: extractPptxText(buffer) }
        if (/\.(txt|md|markdown|csv|json)$/.test(fileName)) {
          return { ok: true, text: buffer.toString('utf8').slice(0, 200000) }
        }
        return { ok: false, error: '仅支持 PDF、DOCX、PPTX、TXT 与 Markdown 文件。' }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    }
  )

  // CNKI 人工验证：独立验证窗口加载 CNKI 页面，用户自行完成登录/滑块验证；
  // 验证会话与 Provider 请求共用同一 session（不读取、不导出 Cookie）。
  ipcMain.handle('cnki:open-verification', () => openCnkiVerificationWindow())
  ipcMain.handle('cnki:confirm-verified', () => {
    confirmCnkiVerified()
    return { ok: true, verified: isCnkiVerified() }
  })
  ipcMain.handle('cnki:get-status', () => ({ verified: isCnkiVerified() }))
  ipcMain.on('ping', () => console.log('pong'))

  createWindow()

  app.on('activate', function () {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// OCR worker 是长期存活的 worker_threads，退出前主动释放，避免残留子进程。
app.on('before-quit', () => {
  // 退出前释放全局快捷键与选文献窗口，避免残留后台占用。
  try {
    globalShortcut.unregisterAll()
  } catch {
    /* ignore */
  }
  try {
    closeCitationPicker()
  } catch {
    /* ignore */
  }
  try {
    closeQuickNoteWindow()
  } catch {
    /* ignore */
  }
  try {
    stopCitationMacroWatcher()
  } catch {
    /* ignore */
  }
  // 释放可能仍在运行的 Poppler / 原生 Tesseract 子进程
  try {
    disposePopplerProcess()
  } catch {
    /* ignore */
  }
  try {
    disposeNativeOcr()
  } catch {
    /* ignore */
  }
})
