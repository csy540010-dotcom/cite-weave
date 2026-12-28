import type {
  CommunityReactionContent,
  CommunityReactionSnapshot,
  CommunityReactionSummary
} from '../../../shared/communityGithubTypes'

export type ReactionOption = {
  content: CommunityReactionContent
  emoji: string
  label: string
}

/** 插件评价按钮：用 GitHub Reactions 表达推荐程度。 */
export const PLUGIN_REACTION_OPTIONS: readonly ReactionOption[] = [
  { content: '+1', emoji: '👍', label: '推荐' },
  { content: 'heart', emoji: '❤️', label: '喜欢' },
  { content: 'rocket', emoji: '🚀', label: '好用' },
  { content: 'eyes', emoji: '👀', label: '观望' }
]

/** 讨论评价按钮：用 GitHub Reactions 表达讨论质量。 */
export const DISCUSSION_REACTION_OPTIONS: readonly ReactionOption[] = [
  { content: '+1', emoji: '👍', label: '有帮助' },
  { content: 'heart', emoji: '❤️', label: '赞同' },
  { content: 'rocket', emoji: '💡', label: '有启发' },
  { content: 'hooray', emoji: '🎉', label: '支持' }
]

/** 回复/评论上的「有用」按钮对应的评价类型（GitHub Reactions 的 +1）。 */
export const REPLY_USEFUL_CONTENT: CommunityReactionContent = '+1'

/** 一条讨论/回复被多少人觉得有用：有帮助(+1) + 有启发(rocket)。 */
export function helpfulCount(snapshot: CommunityReactionSnapshot | undefined): number {
  return (snapshot?.counts['+1'] ?? 0) + (snapshot?.counts.rocket ?? 0)
}

/**
 * 讨论「有用度」：优先反映内容有没有用（有帮助 > 有启发 > 赞同 > 支持），
 * 回复数只作很小加分；用于讨论列表的「推荐指数」排序。
 */
export function discussionUsefulness(item: {
  reactions?: CommunityReactionSnapshot
  comments?: number
}): number {
  const counts = item.reactions?.counts ?? {}
  return (
    (counts['+1'] ?? 0) * 3 +
    (counts.rocket ?? 0) * 2.5 +
    (counts.heart ?? 0) * 1.5 +
    (counts.hooray ?? 0) * 1.2 +
    (counts.eyes ?? 0) * 0.3 +
    Math.min(Math.max(0, item.comments ?? 0), 20) * 0.4 -
    ((counts['-1'] ?? 0) + (counts.confused ?? 0)) * 2
  )
}

const ALL_CONTENTS: readonly CommunityReactionContent[] = [
  '+1',
  '-1',
  'laugh',
  'hooray',
  'confused',
  'heart',
  'rocket',
  'eyes'
]

export function emptyReactionSummary(): CommunityReactionSummary[] {
  return ALL_CONTENTS.map((content) => ({ content, count: 0, reacted: false }))
}

export function reactionCount(
  reactions: readonly CommunityReactionSummary[],
  content: CommunityReactionContent
): number {
  return reactions.find((item) => item.content === content)?.count ?? 0
}

export function isReactionActive(
  reactions: readonly CommunityReactionSummary[],
  content: CommunityReactionContent
): boolean {
  return Boolean(reactions.find((item) => item.content === content)?.reacted)
}

export function reactionTotal(reactions: readonly CommunityReactionSummary[]): number {
  return reactions.reduce((sum, item) => sum + (item.count || 0), 0)
}

export function snapshotCount(
  snapshot: CommunityReactionSnapshot | undefined,
  content: CommunityReactionContent
): number {
  return snapshot?.counts?.[content] ?? 0
}

export function snapshotToReactionSummary(
  snapshot: CommunityReactionSnapshot | undefined
): CommunityReactionSummary[] {
  return ALL_CONTENTS.map((content) => ({
    content,
    count: snapshot?.counts?.[content] ?? 0,
    reacted: false
  }))
}

export function snapshotFromReactions(
  reactions: readonly CommunityReactionSummary[]
): CommunityReactionSnapshot {
  const counts: Partial<Record<CommunityReactionContent, number>> = {}
  let total = 0
  for (const item of reactions) {
    const count = Number(item.count) || 0
    if (count > 0) counts[item.content] = count
    total += count
  }
  return { total, counts }
}

export type PluginRecommendation = {
  score: number
  /** 正向评价数（推荐 + 喜欢 + 好用 + 支持）。 */
  positive: number
  /** 负向评价数（不推荐 + 困惑）。 */
  negative: number
  /** 好评率（有评价时 0–100）；暂无评价为 null。 */
  approvalRate: number | null
  reactionTotal: number
  commentCount: number
}

/** 根据 Reactions 与评论数计算插件的推荐指数，用于社区插件排序与推荐标签。 */
export function pluginRecommendation(plugin: {
  reactions?: CommunityReactionSnapshot
  comments?: number
}): PluginRecommendation {
  const counts = plugin.reactions?.counts ?? {}
  const plusOne = counts['+1'] ?? 0
  const heart = counts.heart ?? 0
  const rocket = counts.rocket ?? 0
  const hooray = counts.hooray ?? 0
  const eyes = counts.eyes ?? 0
  const negative = (counts['-1'] ?? 0) + (counts.confused ?? 0)
  const comments = Math.max(0, plugin.comments ?? 0)
  const positive = plusOne + heart + rocket + hooray
  const score =
    plusOne * 3 +
    heart * 2 +
    rocket * 2.5 +
    hooray * 1 +
    eyes * 0.5 +
    Math.min(comments, 12) * 0.8 -
    negative * 2
  const totalVotes = positive + negative
  return {
    score: Math.round(score * 10) / 10,
    positive,
    negative,
    approvalRate: totalVotes > 0 ? Math.round((positive / totalVotes) * 100) : null,
    reactionTotal: plugin.reactions?.total ?? positive + eyes + negative,
    commentCount: comments
  }
}

/** GitHub Issue 评论的 author_association 中文标签。 */
export function associationLabel(value?: string): string {
  switch ((value || '').toUpperCase()) {
    case 'OWNER':
      return '管理员'
    case 'MEMBER':
      return '社区成员'
    case 'COLLABORATOR':
      return '协作者'
    case 'CONTRIBUTOR':
      return '贡献者'
    case 'FIRST_TIME_CONTRIBUTOR':
    case 'FIRST_TIMER':
      return '新贡献者'
    case 'MANNEQUIN':
      return '已停用用户'
    default:
      return ''
  }
}
