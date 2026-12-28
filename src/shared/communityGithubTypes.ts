/**
 * GitHub 社区（Issues 驱动）共享类型。
 *
 * 社区仓库：csy540010-dotcom/citeweave-community（可用环境变量 CITEWEAVE_COMMUNITY_REPO 临时覆盖）。
 * - 讨论 = 带 `<!-- citeweave:discussion:v1 <base64-json> -->` 标记的 Issue，回复 = Issue 评论；
 * - 插件 = 带 `<!-- citeweave:plugin:v1 <base64-json> -->` 标记的 Issue（清单存 Issue 正文，.cwplugin 仍是声明式 JSON）；
 * - 读：匿名公开 REST + 本地 ETag 缓存（看帖无需登录）；写：GitHub OAuth Device Flow（发帖/回复/上传需要登录）。
 */
import type { PluginCategory, PluginManifest } from './pluginTypes'

export const COMMUNITY_GITHUB_OWNER = 'csy540010-dotcom'
export const COMMUNITY_GITHUB_REPO_NAME = 'citeweave-community'
export const COMMUNITY_GITHUB_DEFAULT_REPO = `${COMMUNITY_GITHUB_OWNER}/${COMMUNITY_GITHUB_REPO_NAME}`
/**
 * GitHub OAuth App 的 Client ID（公开值，非密钥）。
 * 可在 GitHub → Settings → Developer settings → OAuth Apps 创建并勾选 Enable Device Flow 后填入；
 * 开发时亦可用环境变量 CITEWEAVE_GITHUB_CLIENT_ID 覆盖。Device Flow 不需要 Client Secret。
 */
export const COMMUNITY_GITHUB_CLIENT_ID = 'Ov23likbdxEiHXucE8Q6'
export const COMMUNITY_GITHUB_OAUTH_SCOPE = 'public_repo'

export type CommunityAuthor = {
  login: string
  avatarUrl?: string
  htmlUrl?: string
}

/** GitHub 反应（评价）类型。 */
export type CommunityReactionContent =
  | '+1'
  | '-1'
  | 'laugh'
  | 'hooray'
  | 'confused'
  | 'heart'
  | 'rocket'
  | 'eyes'

/** 列表里附带的评价计数汇总（来自 Issue 对象自带的 reactions 字段，无需额外请求）。 */
export type CommunityReactionSnapshot = {
  total: number
  counts: Partial<Record<CommunityReactionContent, number>>
}

/** 详情里的一项评价统计（含当前登录用户是否已选择）。 */
export type CommunityReactionSummary = {
  content: CommunityReactionContent
  count: number
  reacted: boolean
}

export type CommunityReactionState = {
  ok: boolean
  reactions: CommunityReactionSummary[]
  error?: string
  authRequired?: boolean
}

export type CommunityDiscussionCategory = 'knowledge' | 'bug'

export type CommunityDiscussion = {
  /** GitHub Issue number（仓库内唯一，用于评论与外部链接）。 */
  number: number
  title: string
  body: string
  excerpt: string
  author: CommunityAuthor | null
  createdAt: string
  updatedAt: string
  category: CommunityDiscussionCategory
  tags: string[]
  comments: number
  state: 'open' | 'closed'
  htmlUrl: string
  locked: boolean
  isOwn: boolean
  /** 关联插件 ID（插件反馈帖可选）。 */
  pluginId?: string
  reactions: CommunityReactionSnapshot
}

export type CommunityReply = {
  id: number
  discussionNumber: number
  author: CommunityAuthor | null
  body: string
  createdAt: string
  updatedAt: string
  htmlUrl: string
  isOwn: boolean
  authorAssociation?: string
  /** 回复（Issue 评论）上的评价汇总（有用 / 有帮助等），来自评论列表自带的 reactions。 */
  reactions: CommunityReactionSnapshot
}

export type CommunityListResult<T> = {
  ok: boolean
  items: T[]
  page: number
  hasMore: boolean
  fromCache: boolean
  fetchedAt: string
  repo: string
  repoUrl: string
  /** 有缓存但本次刷新失败时仍返回缓存数据，并附带错误说明。 */
  error?: string
}

export type CommunityMutationResult<T> = {
  ok: boolean
  item?: T
  error?: string
  authRequired?: boolean
}

export type CommunityAuthStatus = {
  loggedIn: boolean
  login?: string
  name?: string
  avatarUrl?: string
  htmlUrl?: string
  /** 是否已配置 OAuth Client ID。 */
  clientConfigured: boolean
  /** 系统是否提供安全存储；不可用时令牌不落盘、仅本次运行有效。 */
  encryptionAvailable: boolean
  scopes?: string[]
  error?: string
}

export type CommunityDeviceLoginStart = {
  ok: boolean
  userCode?: string
  verificationUri?: string
  verificationUriComplete?: string
  expiresIn?: number
  interval?: number
  error?: string
}

export type CommunityPluginSubmission = {
  /** GitHub Issue number（社区仓库内）。 */
  number: number
  id: string
  name: string
  version: string
  author: string
  category: PluginCategory
  summary: string
  homepage?: string
  license?: string
  sourceRepo?: string
  manifest: PluginManifest
  issueAuthor: CommunityAuthor | null
  createdAt: string
  updatedAt: string
  htmlUrl: string
  isOwn: boolean
  state: 'open' | 'closed'
  /** 插件 Issue 下的评论数。 */
  comments: number
  /** 插件 Issue 上的评价（推荐 / 喜欢 / 好用等）汇总。 */
  reactions: CommunityReactionSnapshot
}

export type CommunityDiscussionInput = {
  title: string
  body: string
  category: CommunityDiscussionCategory
  tags: string[]
  pluginId?: string
}

export type CommunityPluginPublishInput = {
  manifest: PluginManifest
  license?: string
  sourceRepo?: string
  changelog?: string
}
