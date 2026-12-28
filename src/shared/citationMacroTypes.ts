/**
 * 「引用宏助手」插件的类型：检测 Word / WPS 中是否已安装 CiteWeave 宏。
 *
 * 设计约束：
 * - 只读探测，不修改用户的 Office 配置（不写注册表、不导入模块、不动模板）；
 * - 检测靠扫描模板文件里的 VBA 工程，不依赖「信任对 VBA 工程对象模型的访问」，
 *   因此 Word 与 WPS 都能用。
 */

/** 办公软件套件。 */
export type OfficeSuiteKind = 'word' | 'wps'

/** 单个办公软件的检测结果。 */
export type OfficeSuiteStatus = {
  kind: OfficeSuiteKind
  /** 展示名。 */
  label: string
  /** 是否检测到已安装。 */
  installed: boolean
  /** 当前是否正在运行。 */
  running: boolean
  /** 安装路径（注册表或常见安装目录探测所得）。 */
  installPath?: string
  /** 扫描过的模板目录。 */
  templateDirs: string[]
  /** 检测到宏的模板文件（绝对路径）。 */
  macroFiles: string[]
}

/** 宏安装状态总览。 */
export type CitationMacroStatus = {
  /** 本次检测时间（ISO 字符串）。 */
  checkedAt: string
  /** 各办公软件的检测结果。 */
  suites: OfficeSuiteStatus[]
  /** 是否检测到 CiteWeave 宏。 */
  macroInstalled: boolean
  /** 宏所在的模板文件（跨套件汇总）。 */
  installedIn: string[]
  /** 检测过程中的说明（只读探测，不做任何修改）。 */
  notes: string[]
}

/** 插件 API。 */
export type CitationMacroApi = {
  /** 执行一次检测。 */
  citationMacroStatus: () => Promise<CitationMacroStatus>
  /** 导出宏模块（CiteWeave.bas）并返回文件路径。 */
  citationMacroExport: () => Promise<{ path: string }>
  /** 在文件管理器中打开指定目录。 */
  citationMacroOpenFolder: (path: string) => Promise<{ opened: boolean }>
  /** 订阅状态变化（打开 Word / WPS 后自动推送）。 */
  citationMacroChanged: (callback: (status: CitationMacroStatus) => void) => () => void
}
