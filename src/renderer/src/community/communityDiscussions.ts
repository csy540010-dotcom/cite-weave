/**
 * 社区讨论数据层（GitHub Issues 驱动，零自建服务器）。
 *
 * 数据源：csy540010-dotcom/citeweave-community 的公开 Issues。
 * - 看帖：主进程匿名读取 REST + 本地 ETag 缓存（无需登录）；
 * - 发帖/回复/删除自己的回复：需 GitHub 登录（令牌只留在主进程）。
 * 原先的 localStorage + WebDAV 共享池讨论实现已移除。
 */
import type {
  CommunityDiscussion,
  CommunityDiscussionCategory,
  CommunityDiscussionInput,
  CommunityListResult,
  CommunityMutationResult,
  CommunityReply
} from '../../../shared/communityGithubTypes'

export type DiscussionCategory = CommunityDiscussionCategory
export type DiscussionPost = CommunityDiscussion
export type DiscussionReply = CommunityReply

export const DISCUSSION_CATEGORIES: ReadonlyArray<{
  id: DiscussionCategory
  label: string
  description: string
}> = [
  { id: 'knowledge', label: '知识讨论', description: '研究方法、文献解读、写作经验等学术话题' },
  { id: 'bug', label: '软件功能讨论', description: '功能建议、使用问题与 Bug 反馈' }
]

/** 自动标签规则：关键词 -> 标签名，同时为所属分类计分。 */
const AUTO_TAG_RULES: ReadonlyArray<{
  tag: string
  category: DiscussionCategory
  keywords: string[]
}> = [
  {
    tag: 'Bug 反馈',
    category: 'bug',
    keywords: ['bug', '报错', '错误', '崩溃', '闪退', '异常', '失败', '无法', '不能', '打不开', '卡死', '白屏', '乱码', '失效', '不管用', '出问题']
  },
  {
    tag: '功能建议',
    category: 'bug',
    keywords: ['建议', '希望', '可否', '能不能', 'feature', '需求', '增加', '新增功能', '优化', '改进']
  },
  {
    tag: '使用问题',
    category: 'bug',
    keywords: ['怎么', '如何', '为什么', '求助', '设置', '安装', '配置', '导出', '导入', '同步', '快捷键']
  },
  {
    tag: '文献管理',
    category: 'knowledge',
    keywords: ['文献', '题录', '条目', '引用', '参考文献', 'bibtex', 'doi', 'isbn', '元数据', '分类']
  },
  {
    tag: '阅读批注',
    category: 'knowledge',
    keywords: ['pdf', '阅读', '高亮', '下划线', '批注', '笔记', '翻译', '划词', '注释']
  },
  {
    tag: '研究方法',
    category: 'knowledge',
    keywords: ['研究', '论文', '综述', '实验', '方法', '写作', '期刊', '学术', '数据', '分析']
  }
]

/** 系统自动判定分类并生成标签；标题权重更高。 */
export function detectDiscussionMeta(
  title: string,
  body: string
): { category: DiscussionCategory; tags: string[] } {
  const text = `${title}\n${title}\n${body}`.toLowerCase()
  const scores: Record<DiscussionCategory, number> = { knowledge: 0, bug: 0 }
  const tags: string[] = []
  for (const rule of AUTO_TAG_RULES) {
    const hit = rule.keywords.some((keyword) => text.includes(keyword.toLowerCase()))
    if (!hit) continue
    scores[rule.category] += 1
    tags.push(rule.tag)
  }
  const category: DiscussionCategory = scores.bug > scores.knowledge ? 'bug' : 'knowledge'
  const primary = category === 'bug' ? '软件功能讨论' : '知识讨论'
  const unique = [primary, ...tags.filter((tag) => tag !== primary)].slice(0, 4)
  return { category, tags: unique.length > 0 ? unique : [primary] }
}

export function loadGithubDiscussions(
  page = 1
): Promise<CommunityListResult<CommunityDiscussion>> {
  return window.api.communityGithubListDiscussions(page)
}

export function loadGithubReplies(
  discussionNumber: number
): Promise<CommunityListResult<CommunityReply>> {
  return window.api.communityGithubListComments(discussionNumber)
}

export function publishGithubDiscussion(
  input: CommunityDiscussionInput
): Promise<CommunityMutationResult<CommunityDiscussion>> {
  return window.api.communityGithubCreateDiscussion(input)
}

export function replyGithubDiscussion(
  discussionNumber: number,
  body: string
): Promise<CommunityMutationResult<CommunityReply>> {
  return window.api.communityGithubReplyDiscussion(discussionNumber, body)
}

export function deleteGithubReply(
  commentId: number
): Promise<{ ok: boolean; error?: string; authRequired?: boolean }> {
  return window.api.communityGithubDeleteReply(commentId)
}
