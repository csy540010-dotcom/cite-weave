/**
 * 引用工作台相关类型：主进程 / preload / 渲染层共用。
 *
 * 设计目标：
 * - 引用格式（CSL 样式）直接使用 Zotero 官方样式包，安装源与 Zotero 一致；
 * - 引文与参考文献在 Word / WPS 中以域（Field）形式写入，文档自带可重算的数据，
 *   因此支持「CiteWeave → 文档」与「文档 → CiteWeave」双向联用；
 * - 数字型样式支持上标编号与交叉引用（书签 + REF 域）。
 */

/** CSL 样式类型：数字顺序制 / 作者-年份制 / 注释制 / 标签制。 */
export type CitationStyleFormat = 'numeric' | 'author-date' | 'note' | 'label'

/** 样式来源：Zotero 官方样式库 / 用户本地导入。 */
export type CitationStyleSource = 'zotero' | 'local'

/** 相邻上标引用的合并方式：跟随期刊样式 / 逗号（1,2）/ 连续区间（1-3）/ 顿号（1、2）。 */
export type CitationMergeMode = 'style' | 'comma' | 'range' | 'enum'

/**
 * 正文角标样式：
 * - style：跟随期刊样式（用 CSL 样式自身的上标 / 括号约定，默认）；
 * - sup：上标 + 无括号（Nature / Cell / AMA 风格，1,2）；
 * - sup-bracket：上标 + 方括号（GB/T 7714 顺序编码制风格，[1,2]）；
 * - sup-paren：上标 + 圆括号（(1,2)）；
 * - bracket：基线 + 方括号（IEEE / PLOS 风格，[1,2]）；
 * - paren：基线 + 圆括号（Science / Vancouver 风格，(1,2)）；
 * - plain：基线 + 纯数字（1,2）。
 */
export type CitationMarkerMode =
  | 'style'
  | 'sup'
  | 'sup-bracket'
  | 'sup-paren'
  | 'bracket'
  | 'paren'
  | 'plain'

/** 从 CSL 样式 XML 解析出的角标约定。 */
export type CitationMarkerSpec = {
  /** 样式自身的引文是否使用上标（vertical-align="sup"）。 */
  superscript: boolean
  /** 引文外层前缀 / 后缀（如 [ ] / ( )）。 */
  prefix: string
  suffix: string
  /** 同一处引用多个编号时的分隔符。 */
  delimiter: string
  /** CSL collapse 属性（citation-number 表示连续编号折叠为区间）。 */
  collapse: string
  /** 引用编号是否斜体（如 Science）。 */
  italic: boolean
  /** 括号是否逐条重复（如 IEEE 的 [1], [2]）。 */
  perItem: boolean
  /** 角标示例，例如 [1,2] / 1,2 / (1,2)。 */
  sample: string
  /** 中文说明，例如「上标 · 方括号」「基线 · 圆括号」「著者-年份（正文不编号）」。 */
  label: string
}

/** 已安装样式的概要信息。 */
export type CitationStyleSummary = {
  /** Zotero 样式 ID（如 china-national-standard-gb-t-7714-2015-numeric）。 */
  id: string
  title: string
  shortTitle?: string
  format: CitationStyleFormat
  /** 适用学科（Zotero 目录里的 fields 字段）。 */
  fields: string[]
  updated?: string
  /** Zotero 标记的依赖样式（依赖其它样式的派生样式）。 */
  dependent: boolean
  /** 该样式的正文角标约定（从 CSL XML 解析）。 */
  marker?: CitationMarkerSpec
  installed: boolean
  source: CitationStyleSource
  /** 本地文件绝对路径（已安装样式）。 */
  path?: string
}

/** Zotero 样式库目录中的一条记录（未安装也可浏览）。 */
export type CitationCatalogEntry = {
  id: string
  title: string
  format: CitationStyleFormat
  fields: string[]
  updated?: string
  dependent: boolean
  installed: boolean
}

/** 样式库列表。 */
export type CitationCatalogResult = {
  entries: CitationCatalogEntry[]
  total: number
  /** 目录来源说明（Zotero 官方样式库）。 */
  source: string
  /** 目录是否来自本地缓存。 */
  cached: boolean
  fetchedAt: string
}

/** 渲染层传给主进程的文献条目（来自 CiteWeave 文献库）。 */
export type CitationRecordInput = {
  /** 文献库记录 ID。 */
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

/** CSL-JSON 条目（citeproc-js 的输入结构）。 */
export type CitationItem = {
  id: string
  type: string
  [key: string]: unknown
}

/** 一次引用（可包含多条文献）。 */
export type CitationClusterInput = {
  /** 前缀文本（如「参见」）。 */
  prefix?: string
  /** 后缀文本（如「，见第 3 页」）。 */
  suffix?: string
  /** 页码等定位信息。 */
  locator?: string
  /** 定位标签（如 p / para / chapter）。 */
  label?: string
  /** 抑制作者名。 */
  suppressAuthor?: boolean
  /** 作者名-年份样式下的前缀作者名。 */
  'author-only'?: boolean
  /** 参与本次引用的文献条目。 */
  items: CitationRecordInput[]
}

/** 渲染后的单条引用。 */
export type FormattedCitation = {
  /** 引文序号（从 1 开始，按引用顺序）。 */
  index: number
  /** 渲染后的正文引文字符串。 */
  text: string
  /** 上标模式下的字符串（去掉括号等包裹符号）。 */
  superscriptText?: string
  /** 按当前角标样式最终写入正文的文本（如 [1,2] / 1,2 / (1,2)）。 */
  markerText?: string
  /** 该文本在文档中是否以上标呈现。 */
  markerSuperscript?: boolean
  /** 数字型样式下每个条目对应的编号（按引用顺序）。 */
  numbers: number[]
  /** 该引用包含的文献条目 ID。 */
  itemIds: string[]
  prefix?: string
  suffix?: string
}

/** 渲染后的参考文献条目。 */
export type BibliographyEntry = {
  /** 条目在参考文献表中的序号（从 1 开始）。 */
  index: number
  /** 条目对应的文献 ID。 */
  itemId: string
  /** 标签文本（如 "[1]"），供交叉引用书签使用。 */
  label: string
  /** 完整条目文本。 */
  text: string
}

/** 一次完整的格式化结果。 */
export type CitationFormatResult = {
  styleId: string
  styleTitle: string
  format: CitationStyleFormat
  locale: string
  citations: FormattedCitation[]
  bibliography: BibliographyEntry[]
  /** 当前样式自身的正文角标约定（供界面提示）。 */
  styleMarker?: CitationMarkerSpec
  /** 样式不支持当前操作时的提示（如作者-年份样式不支持上标）。 */
  warnings: string[]
}

/** Word / WPS 文档连接状态。 */
export type CitationDocumentState = {
  /** 已连接到的办公软件。 */
  app: 'word' | 'wps' | 'none'
  /** 是否存在可操作的文档。 */
  ready: boolean
  documentName?: string
  documentPath?: string
  saved?: boolean
  /** 文档内已存在的引用域数量。 */
  citationCount: number
  /** 文档内是否已有 CiteWeave 插入的参考文献表。 */
  hasBibliography: boolean
  message?: string
}

/** 文档中读回的一条引用。 */
export type DocumentCitation = {
  /** 文档内顺序（从 1 开始）。 */
  index: number
  /** 域中携带的引用数据（CSL-JSON）。 */
  items: CitationItem[]
  /** 域当前显示的文本。 */
  text: string
  /** 是否为上标。 */
  superscript: boolean
}

/** 读回文档的结果（双向联用的「文档 → CiteWeave」）。 */
export type DocumentCitationResult = {
  state: CitationDocumentState
  citations: DocumentCitation[]
  /** 文档内参考文献表的原始条目文本。 */
  bibliography: string[]
}

/** 插入引用到文档的请求。 */
export type InsertCitationRequest = {
  /** 引文文本（已按样式渲染）。 */
  text: string
  /** 上标模式。 */
  superscript: boolean
  /** 写入域代码的引用数据。 */
  payload: unknown
}

/** 插入参考文献表的请求。 */
export type InsertBibliographyRequest = {
  /** 条目文本（已按样式渲染）。 */
  entries: Array<{ itemId: string; label: string; text: string }>
  /** 标题（如「参考文献」）。 */
  heading?: string
}

/** 交叉引用请求。 */
export type CrossReferenceRequest = {
  /** 目标书签名（参考文献条目或正文引用角标）。 */
  bookmark: string
  /** 交叉引用显示的文本（可选；REF 域默认按书签内容自动显示）。 */
  text?: string
  /** 目标为正文上标引用角标时，交叉引用结果也设为上标。 */
  superscript?: boolean
}

/** 「正常引用 → 自动引用」转换结果。 */
export type CitationConvertResult = {
  state: CitationDocumentState
  /** 转换后文档里剩余的 CiteWeave 正常引用（通常为空）。 */
  citations: DocumentCitation[]
  /** 成功转成 REF 域的引用处数。 */
  converted: number
  /** 未转换（缺编号书签或域为空）的处数。 */
  skipped: number
  /** 文档中 CiteWeave 正常引用总数。 */
  total: number
}

/** 文档内选文献的默认全局快捷键。 */
export const DEFAULT_CITATION_HOTKEY = 'Ctrl+Alt+I'

/**
 * 默认快捷键被占用时依次尝试的候选键。
 * 前两个保持「Ctrl+Alt+字母」的顺手组合，后面的组合键冲突概率更低。
 */
export const CITATION_HOTKEY_FALLBACKS = [
  'Ctrl+Alt+I',
  'Ctrl+Alt+Shift+I',
  'Ctrl+Alt+C',
  'Ctrl+Alt+Shift+C',
  'Ctrl+Shift+Alt+V'
]

/** 引用工作台设置。 */
export type CitationSettings = {
  /** 当前使用的样式 ID。 */
  styleId: string
  /** 渲染语言（CSL locale）。 */
  locale: string
  /** 文档内选文献的全局快捷键（Electron accelerator）。 */
  hotkey: string
  /** 数字型样式下是否使用上标（旧字段，保留兼容；以 markerMode 为准）。 */
  superscript: boolean
  /** 正文角标样式：跟随期刊样式 / 上标 / 方括号等。 */
  markerMode: CitationMarkerMode
  /** 相邻插入的上标引用是否合并为同一上标组。 */
  mergeSuperscript: boolean
  /** 上标合并方式：跟随样式 / 逗号分隔 / 连续区间折叠 / 顿号分隔。 */
  mergeMode: CitationMergeMode
  /** 引用排序方式。 */
  sortBy: 'citation' | 'author' | 'year'
}

/**
 * 文献库快照条目。
 * 渲染层的文献库存在 localStorage，主进程与连接器取不到，
 * 因此由渲染层主动推送快照，供文档内选文献窗口检索。
 */
export type CitationSnapshotRecord = {
  id: string
  title: string
  authors: string[]
  year: string
  venue: string
  doi: string
  itemType: string
}

/** 文档内选文献窗口提交的结果。 */
export type CitationPickerSubmit = {
  /** 触发来源：快捷键 / 主窗口按钮走应用侧插入；宏触发时由宏自己写入。 */
  source: 'hotkey' | 'window' | 'macro'
  records: CitationRecordInput[]
  /** 已按当前样式渲染的引文文本。 */
  text: string
  /** 上标模式。 */
  superscript: boolean
  styleId: string
  locale: string
}

/** 选文献窗口打开时需要的初始参数。 */
export type CitationPickerOptions = {
  source: CitationPickerSubmit['source']
  styleId: string
  locale: string
  superscript: boolean
  /** 正文角标样式（跟随期刊样式 / 上标 / 方括号等）。 */
  markerMode?: CitationMarkerMode
  /** 初始检索关键词（宏触发时可直接带上用户输入的词）。 */
  keyword?: string
  /** 已在主窗口选中的文献 ID（预填勾选）。 */
  preselected?: string[]
}

/** 选文献窗口读取到的完整初始参数（比打开参数多一份预填文献条目）。 */
export type CitationPickerState = CitationPickerOptions & {
  /** 预填勾选的文献条目。 */
  preselectedRecords?: CitationSnapshotRecord[]
}

/** 引用工作台 API（preload 暴露给渲染层）。 */
export type CitationApi = {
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
  citationInsertBibliography: (request: InsertBibliographyRequest) => Promise<CitationDocumentState>
  citationReadDocument: () => Promise<DocumentCitationResult>
  citationRefreshDocument: (payload: {
    styleId: string
    locale?: string
    superscript?: boolean
  }) => Promise<DocumentCitationResult & { updated: number }>
  citationInsertCrossReference: (request: CrossReferenceRequest) => Promise<CitationDocumentState>
  /** 把文档中全部正常引用（CiteWeave 引用域）原位转成自动引用（REF 域）。 */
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
  /** 把渲染层的文献库快照推给主进程，供文档内选文献窗口检索。 */
  citationSyncLibrary: (records: CitationSnapshotRecord[]) => Promise<{ count: number }>
  /** 检索文献库快照。 */
  citationSearchLibrary: (keyword?: string) => Promise<CitationSnapshotRecord[]>
  /** 打开置顶的选文献窗口；确认后由应用侧写入 Word / WPS。 */
  citationOpenPicker: (
    options?: Partial<CitationPickerOptions>
  ) => Promise<{ inserted: boolean; documentName?: string; message?: string }>
  /** 选文献窗口提交结果（picker → 主进程）。 */
  citationPickerSubmit: (payload: CitationPickerSubmit) => Promise<{ ok: boolean }>
  /** 选文献窗口读取初始参数。 */
  citationPickerOptions: () => Promise<CitationPickerState>
  /** 选文献窗口已打开时，主进程推送新的检索条件。 */
  citationPickerOptionsChanged: (callback: (options: CitationPickerState) => void) => () => void
  /** 注册 / 读取文档内选文献的全局快捷键。 */
  citationHotkey: (
    accelerator?: string
  ) => Promise<{ accelerator: string; registered: boolean; message?: string }>
}
