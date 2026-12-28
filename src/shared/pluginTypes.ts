/** 声明式插件类型：插件只提供清单与静态资源，不执行任意脚本。 */

export const PLUGIN_CATEGORIES = ['文献管理', '阅读增强', 'AI 工具', '数据处理', '分享插件', '其他'] as const
export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number]

export type PluginSettingType = 'string' | 'boolean' | 'number' | 'select'

export type PluginSettingDefinition = {
  key: string
  label: string
  type: PluginSettingType
  default?: string | boolean | number
  options?: string[]
  /** 下拉选项的显示文案（值仍使用 options 中的原始值）；缺省时直接显示值。 */
  optionLabels?: Record<string, string>
  /** 仅保留用于读取历史设置，不在插件设置表单中展示。 */
  hidden?: boolean
  description?: string
}

export type PluginNoteTemplate = {
  name: string
  content: string
}

/** 从 Zotero 插件包（.xpi）导入时保留的元数据与偏好设置；原插件 JS 不执行。 */
export type ZoteroPluginInfo = {
  addonId: string
  runtime: 'metadata-only'
  minVersion?: string
  maxVersion?: string
  updateUrl?: string
  preferences: Record<string, string | number | boolean>
  /** 静态扫描到的 Zotero / Gecko 运行时依赖，仅用于提示兼容性。 */
  runtimeApis: string[]
  scriptFiles: string[]
  importedAt: string
}

export type PluginManifest = {
  id: string
  name: string
  version: string
  description: string
  author: string
  category: PluginCategory
  homepage?: string
  minAppVersion?: string
  settings?: PluginSettingDefinition[]
  noteTemplates?: PluginNoteTemplate[]
  /** 仅 Zotero 导入插件存在。 */
  zotero?: ZoteroPluginInfo
}

export type PluginSettingValues = Record<string, string | boolean | number>

/**
 * 官方可选插件。它们不是内置能力：必须从社区下载 .cwplugin 并安装启用后才可用。
 * 未安装、禁用或卸载均不能影响 Cite Weave 的其它功能。
 */
export const OFFICIAL_PLUGIN_IDS = {
  linkToMarkdown: 'official.link-to-markdown',
  /** 链接解读：粘贴文章/视频链接，抓取正文或字幕文稿并由 AI 生成总结（含视频总结），保存到文章库。 */
  linkReader: 'official.link-reader',
  desktopLauncher: 'official.desktop-launcher',
  citationMacroHelper: 'official.citation-macro-helper',
  /** 遗留 ID：内容总结已并入全局 AI助手，仅用于隐藏旧安装数据。 */
  contentSummary: 'official.content-summary'
} as const

export type OfficialPluginId = (typeof OFFICIAL_PLUGIN_IDS)[keyof typeof OFFICIAL_PLUGIN_IDS]

export function isOfficialPluginId(id: string): id is OfficialPluginId {
  return Object.values(OFFICIAL_PLUGIN_IDS).includes(id as OfficialPluginId)
}

export type InstalledPlugin = {
  manifest: PluginManifest
  enabled: boolean
  installedAt: string
  updatedAt: string
  settings: PluginSettingValues
  path: string
  /** 缺少清单或清单损坏时记录错误，界面可提示用户修复。 */
  error?: string
}

export type PluginCatalogUpdate = {
  id: string
  version: string
  notes?: string
  url?: string
}

export type PluginInstallResult = {
  plugin: InstalledPlugin
  /** true 表示覆盖安装为更新。 */
  updated: boolean
}

export type PluginDownloadResult = {
  saved: boolean
  filePath?: string
  /** 社区下载后是否已自动安装并启用。 */
  installed?: boolean
  /** true 表示已安装版本不比下载版本旧，复用了本地版本。 */
  reusedInstalled?: boolean
  plugin?: InstalledPlugin
}

/** 社区插件下载的真实阶段进度（准备 / 写入 / 安装 / 启用）。 */
export type PluginDownloadProgress = {
  pluginId: string
  percent: number
  stage: string
}

export type PluginManagerApi = {
  pluginList: () => Promise<InstalledPlugin[]>
  pluginInstall: () => Promise<PluginInstallResult | null>
  pluginUninstall: (id: string) => Promise<{ ok: boolean }>
  pluginSetEnabled: (id: string, enabled: boolean) => Promise<InstalledPlugin>
  pluginSaveSettings: (id: string, values: PluginSettingValues) => Promise<InstalledPlugin>
  pluginCheckUpdates: () => Promise<PluginCatalogUpdate[]>
  pluginOpenHomepage: (id: string) => Promise<{ opened: boolean }>
  pluginManifestTemplate: () => Promise<string>
}

/** 内置原生能力：随软件提供，由开关与设置控制，不执行任何插件脚本。 */
export type BuiltinCapabilityId =
  | 'builtin.literature-clipper'
  | 'builtin.article-clipper'
  | 'builtin.terminology'

export type BuiltinCapabilityDefinition = {
  id: BuiltinCapabilityId
  name: string
  version: string
  description: string
  author: string
  category: PluginCategory
  /**
   * 能力入口所在作用域：
   * - app：在应用「插件」页管理与配置；
   * - browser：只在内置浏览器工具栏的「插件」浮层中显示与开关（不在应用插件页列出）。
   */
  scope?: 'app' | 'browser'
  /** 开启后功能入口所在位置，如「右侧边栏」「内置浏览器 · 插件」。 */
  surface: string
  settings: PluginSettingDefinition[]
}

export type BuiltinCapability = BuiltinCapabilityDefinition & {
  enabled: boolean
  values: PluginSettingValues
}

export type BuiltinCapabilityApi = {
  builtinList: () => Promise<BuiltinCapability[]>
  builtinSetEnabled: (id: string, enabled: boolean) => Promise<BuiltinCapability>
  builtinSaveSettings: (id: string, values: PluginSettingValues) => Promise<BuiltinCapability>
}
