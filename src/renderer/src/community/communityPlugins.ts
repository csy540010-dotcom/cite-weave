import {
  OFFICIAL_PLUGIN_IDS,
  type InstalledPlugin,
  type PluginCategory,
  type PluginManifest
} from '../../../shared/pluginTypes'
import { OFFICIAL_PLUGIN_DESCRIPTIONS } from '../../../shared/officialPluginMeta'
import type {
  CommunityListResult,
  CommunityMutationResult,
  CommunityPluginSubmission,
  CommunityReactionSnapshot
} from '../../../shared/communityGithubTypes'

export type CommunityPlugin = {
  id: string
  name: string
  version: string
  author: string
  category: PluginCategory
  /** 卡片上的一句话说明，完整说明放到详情弹框。 */
  tagline?: string
  summary: string
  source: 'official' | 'example' | 'uploaded'
  uploadedAt?: string
  homepage?: string
  /** 完整插件清单，用于社区下载 .cwplugin；示例插件下载时按字段合成。 */
  manifest?: PluginManifest
  /** 来自 GitHub 社区的记录信息（官方内置插件没有）。 */
  issueNumber?: number
  htmlUrl?: string
  updatedAt?: string
  license?: string
  sourceRepo?: string
  isOwn?: boolean
  issueAuthor?: string
  /** 插件 Issue 的评论数（用于推荐排序与卡片展示）。 */
  comments?: number
  /** 插件 Issue 上的评价汇总（👍 / ❤️ / 🚀 等 Reactions）。 */
  reactions?: CommunityReactionSnapshot
}

export type UploadedCommunityPlugin = CommunityPlugin & {
  source: 'uploaded'
  uploadedAt: string
  manifest: PluginManifest
}

/**
 * 官方可选插件：只出现在社区下载区，不随应用内置。
 * 下载 .cwplugin 后需在「插件」页安装并启用，禁用或卸载不影响其它功能。
 */
const LINK_READER_MANIFEST: PluginManifest = {
  id: OFFICIAL_PLUGIN_IDS.linkReader,
  name: '链接解读',
  version: '0.1.0',
  description: OFFICIAL_PLUGIN_DESCRIPTIONS[OFFICIAL_PLUGIN_IDS.linkReader],
  author: 'Cite Weave 官方',
  category: 'AI 工具',
  settings: [
    {
      key: 'includeImages',
      label: '保存图片',
      type: 'boolean',
      default: true,
      description: '把页面图片保存到本地附件目录'
    },
    {
      key: 'maxImages',
      label: '最多保存图片数',
      type: 'number',
      default: 30,
      description: '单篇最多保存的图片数量（1–60）'
    },
    {
      key: 'includeVideos',
      label: '读取视频字幕并生成视频总结',
      type: 'boolean',
      default: true,
      description: '视频笔记只读取字幕文稿（不保存视频文件），交给 AI 生成「视频总结」；关闭后仅基于标题与文案生成总结'
    },
    {
      key: 'summaryLength',
      label: '总结长度',
      type: 'select',
      default: '适中',
      options: ['简短', '适中', '详细'],
      optionLabels: {
        简短: '简短（2–3 句）',
        适中: '适中（主题 + 核心要点）',
        详细: '详细（分点更细）'
      },
      description: 'AI 生成总结的篇幅'
    }
  ],
  noteTemplates: [
    {
      name: '链接解读笔记',
      content: '## 一句话总结\n\n## 核心要点\n\n## 可延伸查阅\n'
    }
  ]
}

const LINK_TO_MARKDOWN_MANIFEST: PluginManifest = {
  id: OFFICIAL_PLUGIN_IDS.linkToMarkdown,
  name: '链接转资料',
  version: '0.1.0',
  description: OFFICIAL_PLUGIN_DESCRIPTIONS[OFFICIAL_PLUGIN_IDS.linkToMarkdown],
  author: 'Cite Weave 官方',
  category: '数据处理',
  settings: [
    {
      key: 'includeImages',
      label: '保存图片',
      type: 'boolean',
      default: true,
      description: '把页面图片保存到本地附件目录'
    },
    {
      key: 'maxImages',
      label: '最多保存图片数',
      type: 'number',
      default: 30,
      description: '单篇最多保存的图片数量（1–60）'
    }
  ],
  noteTemplates: [
    {
      name: '链接资料整理',
      content: '## 原文信息\n\n## 核心观点\n\n## 可复用资料\n\n## 待核实'
    }
  ]
}

const DESKTOP_LAUNCHER_MANIFEST: PluginManifest = {
  id: OFFICIAL_PLUGIN_IDS.desktopLauncher,
  name: '桌面启动器',
  version: '1.2.0',
  description: OFFICIAL_PLUGIN_DESCRIPTIONS[OFFICIAL_PLUGIN_IDS.desktopLauncher],
  author: 'Cite Weave 官方',
  category: '其他',
  settings: [
    {
      key: 'scanDesktop',
      label: '添加程序时列出桌面内容',
      type: 'boolean',
      default: true,
      description: '读取当前用户桌面与公共桌面上的 .lnk / .url 快捷方式'
    },
    {
      key: 'scanStartMenu',
      label: '添加程序时列出开始菜单',
      type: 'boolean',
      default: true,
      description: '读取开始菜单程序目录中的快捷方式'
    }
  ]
}

const CITATION_MACRO_HELPER_MANIFEST: PluginManifest = {
  id: OFFICIAL_PLUGIN_IDS.citationMacroHelper,
  name: '引用宏助手',
  version: '1.0.0',
  description: OFFICIAL_PLUGIN_DESCRIPTIONS[OFFICIAL_PLUGIN_IDS.citationMacroHelper],
  author: 'Cite Weave 官方',
  category: '文献管理'
}

export const OFFICIAL_COMMUNITY_PLUGINS: CommunityPlugin[] = [
  {
    id: LINK_READER_MANIFEST.id,
    name: LINK_READER_MANIFEST.name,
    version: LINK_READER_MANIFEST.version,
    author: LINK_READER_MANIFEST.author,
    category: LINK_READER_MANIFEST.category,
    tagline: '粘贴链接，解读文章或视频内容并生成总结',
    summary: LINK_READER_MANIFEST.description,
    source: 'official',
    manifest: LINK_READER_MANIFEST
  },
  {
    id: LINK_TO_MARKDOWN_MANIFEST.id,
    name: LINK_TO_MARKDOWN_MANIFEST.name,
    version: LINK_TO_MARKDOWN_MANIFEST.version,
    author: LINK_TO_MARKDOWN_MANIFEST.author,
    category: LINK_TO_MARKDOWN_MANIFEST.category,
    tagline: '把文章链接转成 Markdown，存入本地笔记',
    summary: LINK_TO_MARKDOWN_MANIFEST.description,
    source: 'official',
    manifest: LINK_TO_MARKDOWN_MANIFEST
  },
  {
    id: DESKTOP_LAUNCHER_MANIFEST.id,
    name: DESKTOP_LAUNCHER_MANIFEST.name,
    version: DESKTOP_LAUNCHER_MANIFEST.version,
    author: DESKTOP_LAUNCHER_MANIFEST.author,
    category: DESKTOP_LAUNCHER_MANIFEST.category,
    tagline: '把常用程序映射到右侧边栏',
    summary: DESKTOP_LAUNCHER_MANIFEST.description,
    source: 'official',
    manifest: DESKTOP_LAUNCHER_MANIFEST
  },
  {
    id: CITATION_MACRO_HELPER_MANIFEST.id,
    name: CITATION_MACRO_HELPER_MANIFEST.name,
    version: CITATION_MACRO_HELPER_MANIFEST.version,
    author: CITATION_MACRO_HELPER_MANIFEST.author,
    category: CITATION_MACRO_HELPER_MANIFEST.category,
    tagline: '检测 Word / WPS 宏，快捷键选文献',
    summary: CITATION_MACRO_HELPER_MANIFEST.description,
    source: 'official',
    manifest: CITATION_MACRO_HELPER_MANIFEST
  }
]

/** 把 GitHub Issue 中的插件发布记录映射成社区卡片数据。 */
export function submissionToCommunityPlugin(
  submission: CommunityPluginSubmission
): UploadedCommunityPlugin {
  const summary = submission.summary || submission.manifest.description || ''
  const firstSentence = summary.split(/[。；;\n]/)[0]?.trim() || ''
  return {
    id: submission.id,
    name: submission.name,
    version: submission.version,
    author: submission.author,
    category: submission.category,
    tagline: firstSentence ? firstSentence.slice(0, 80) : undefined,
    summary,
    source: 'uploaded',
    uploadedAt: submission.updatedAt || submission.createdAt,
    homepage: submission.homepage,
    manifest: submission.manifest,
    issueNumber: submission.number,
    htmlUrl: submission.htmlUrl,
    updatedAt: submission.updatedAt,
    license: submission.license,
    sourceRepo: submission.sourceRepo,
    isOwn: submission.isOwn,
    issueAuthor: submission.issueAuthor?.login,
    comments: submission.comments,
    reactions: submission.reactions
  }
}

/** 匿名读取社区插件列表（GitHub Issues，主进程带 ETag 缓存；无需登录）。 */
export async function loadGithubCommunityPlugins(
  page = 1
): Promise<CommunityListResult<CommunityPlugin>> {
  const result = await window.api.communityGithubListPlugins(page)
  return { ...result, items: result.items.map(submissionToCommunityPlugin) }
}

/**
 * 把已安装插件发布（或更新）到 GitHub 社区插件板块：在主进程调用 GitHub API 新建一个带插件清单标记的 Issue。
 * 需要 GitHub 登录；未登录时返回 authRequired，由调用方引导登录。
 */
export async function publishPluginToCommunity(
  plugin: InstalledPlugin,
  extra?: { license?: string; sourceRepo?: string; changelog?: string }
): Promise<CommunityMutationResult<CommunityPlugin>> {
  const manifest: PluginManifest = JSON.parse(JSON.stringify(plugin.manifest))
  const result = await window.api.communityGithubPublishPlugin({
    manifest,
    ...(extra?.license?.trim() ? { license: extra.license.trim() } : {}),
    ...(extra?.sourceRepo?.trim() ? { sourceRepo: extra.sourceRepo.trim() } : {}),
    ...(extra?.changelog?.trim() ? { changelog: extra.changelog.trim() } : {})
  })
  return {
    ...result,
    item: result.item ? submissionToCommunityPlugin(result.item) : undefined
  }
}

/** 生成可直接保存为 .cwplugin 并再次安装的清单。 */
export function buildDownloadableManifest(plugin: CommunityPlugin): PluginManifest {
  if (plugin.manifest) return plugin.manifest
  return {
    id: plugin.id,
    name: plugin.name,
    version: plugin.version,
    description: plugin.summary,
    author: plugin.author,
    category: plugin.category,
    homepage: plugin.homepage
  }
}
