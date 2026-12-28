/** 内置浏览器抓取（文献抓取 / 文章抓取）与 AI助手摘要的数据结构（主进程与渲染层共用）。 */

export type ClipSite = 'xiaohongshu' | 'web'
export type ClipDestination = 'notes' | 'library'

/** 文献条目类型（与 Zotero 常用类型对应，用于文献库展示与筛选）。 */
export type LiteratureItemType =
  | 'journalArticle'
  | 'conferencePaper'
  | 'thesis'
  | 'book'
  | 'bookChapter'
  | 'other'

export type LiteratureAttachment = {
  id: string
  fileName: string
  /** 保存在 userData/attachments 下的绝对路径。 */
  path: string
  sha256: string
  size: number
  addedAt: number
  /** 实际下载 PDF 的地址。 */
  sourceUrl?: string
  /** pdf = 抓取/下载的 PDF 附件；screenshot = 无可用 PDF（如付费墙）时保存的当前页面截图。 */
  kind?: 'pdf' | 'screenshot'
}

export type LiteratureCaptureDraft = {
  draftId: string
  title: string
  /** 原页地址，用于「原页跳转」与去重。 */
  url: string
  authors: string[]
  year: string
  journal: string
  publisher: string
  doi: string
  issn: string
  volume: string
  issue: string
  pages: string
  abstract: string
  keywords: string[]
  /** 从页面检测到的首个 PDF 下载地址（仅页面公开提供时）。 */
  pdfUrl?: string
  itemType: LiteratureItemType
  /** 来源站点名称（如 中国知网、万方数据、PubMed、ScienceDirect）。 */
  siteName: string
  /** 已下载保存的 PDF 附件；未下载/下载失败时为空。 */
  attachment?: LiteratureAttachment
  /** 无可用 PDF（付费墙 / 无 PDF 页面）时自动保存的当前页面截图（PNG）。 */
  screenshot?: LiteratureAttachment
  /** 截图失败原因。 */
  screenshotError?: string
  /** PDF 下载失败原因（不伪造附件）。 */
  attachmentError?: string
  /** 用户禁用了「保存 PDF 附件」时为 true。 */
  attachmentSkipped?: boolean
  /** 元数据在线补全结果（仅记录实际发生的情况）。 */
  enrichment?: {
    applied: boolean
    sources: string[]
    filledFields: string[]
    note?: string
  }
  capturedAt: string
}

export type LiteratureSavePayload = LiteratureCaptureDraft & {
  savedAt: string
  /** 文献库记录 ID（与文献库条目一致）。 */
  libraryRecordId: string
}

export type ClipImageRef = {
  id: string
  fileName: string
  /** 保存在 userData/attachments 下的绝对路径。 */
  path: string
  sha256: string
  size: number
  addedAt: number
  /** 图片原始地址，便于展示来源与排查。 */
  sourceUrl: string
}

/** 抓取页面的整页快照（类似 Zotero 的网页快照）：整篇文章页面的一张长截图。 */
export type ClipSnapshotRef = {
  id: string
  fileName: string
  /** 保存在 userData/attachments 下的绝对路径。 */
  path: string
  sha256: string
  size: number
  addedAt: number
  width: number
  height: number
}

/** 视频笔记的视频信息：只记录时长/分辨率等元数据，不下载视频文件（正文来自字幕文稿，总结交给 AI）。 */
export type ClipVideoInfo = {
  /** 视频时长（秒），页面能识别时记录。 */
  durationSec?: number
  /** 视频宽高（像素），页面能识别时记录。 */
  width?: number
  height?: number
}

export type ClipCaptureDraft = {
  draftId: string
  title: string
  url: string
  site: ClipSite
  author?: string
  publishedAt?: string
  description?: string
  /** 正文文本（网页正文 / 小红书笔记文字）。 */
  text: string
  /** 抓取时页面中的选中文本（如有）。 */
  selection?: string
  tags: string[]
  images: ClipImageRef[]
  /** 下载失败或超过上限而未保存的图片数量。 */
  failedImages: number
  /** 抓取时的整页快照（长截图）；抓取失败时缺省。 */
  snapshot?: ClipSnapshotRef
  /** 视频笔记的视频信息（时长/分辨率）；页面没有视频时为空。不保存视频文件本身。 */
  video?: ClipVideoInfo
  capturedAt: string
}

export type ClipRecord = ClipCaptureDraft & {
  /** 与 draftId 相同的稳定记录 ID。 */
  id: string
  summary: string
  summaryGeneratedAt?: string
  summaryError?: string
  destination: ClipDestination
  savedAt: string
  /** 存入文献库时对应的文献记录 ID。 */
  libraryRecordId?: string
}

export type ClipSaveInput = {
  draftId: string
  title: string
  url: string
  site: ClipSite
  author?: string
  publishedAt?: string
  description?: string
  text: string
  selection?: string
  tags: string[]
  images: ClipImageRef[]
  failedImages: number
  snapshot?: ClipSnapshotRef
  video?: ClipVideoInfo
  summary: string
  summaryGeneratedAt?: string
  summaryError?: string
  destination: ClipDestination
  libraryRecordId?: string
}

export type ClipSummaryInput = {
  purpose?: 'overview' | 'interpretation'
  title: string
  text: string
  tags?: string[]
  /** 视频笔记（按「视频总结」结构化提示生成） */
  video?: boolean
  ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
  summaryLength?: '简短' | '适中' | '详细'
  summaryLanguage?: '中文' | '跟随原文' | 'English'
}

export type ClipSummaryResult = {
  summary: string
  keywords: string[]
}

export type ClipUpdatePatch = Partial<
  Pick<ClipRecord, 'title' | 'summary' | 'text' | 'tags' | 'destination'>
>

/** 链接转资料被用户取消时，IPC 返回的固定错误标识。 */
export const LINK_IMPORT_CANCELLED = 'LINK_IMPORT_CANCELLED'

/** 官方可选插件「链接转资料」的转换结果。 */
export type LinkImportResult = ClipRecord & {
  siteLabel: string
  markdownLength: number
}

/** 官方可选插件「链接解读」的请求参数与结果。 */
export type LinkReaderRequest = {
  url: string
  requestId?: string
  ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
  summaryLength?: '简短' | '适中' | '详细'
  summaryLanguage?: '中文' | '跟随原文' | 'English'
}

export type LinkReaderResult = ClipRecord & {
  siteLabel: string
  host: string
  /** 是否成功调用 AI 生成了总结（未配置 AI 时为 false，仅保存正文/字幕文稿）。 */
  summaryGenerated: boolean
}

/** 链接解读过程中的进度提示（主进程 → 渲染层）。 */
export type LinkReaderProgress = {
  requestId: string
  text: string
}
