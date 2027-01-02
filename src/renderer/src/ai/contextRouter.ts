/**
 * AI 助手「本轮要带多少上下文」判定（纯函数，无 React / DOM / Electron 依赖）：
 * - 打招呼、道谢、询问身份、通用翻译/计算/写作等「通用问答」不再附带文献正文与文献库索引；
 * - 只在元信息与摘要就够的通用知识问题走「brief」（只带当前文献的标题/作者/摘要）；
 * - 涉及当前文献正文、页码、图表，或涉及文献库/其他文献的问题走「full」
 *   （当前文献稳定正文 + 文献库全部文献索引 + 自动带出的相关文献摘要）。
 *
 * 目标是省额度：省掉没必要的上下文，同时保证与文献相关的问题仍有足够依据。
 */

import type { AiContextLevel } from '../../../shared/aiTypes'

export type ContextLevel = AiContextLevel

export type ContextPlan = {
  level: 'none' | 'brief' | 'full'
  includePaperMeta: boolean
  includePaperBody: boolean
  includeLibraryIndex: boolean
  includeRelatedLibrary: boolean
  /** 便于界面提示与测试断言的原因标签。 */
  reason:
    | 'empty'
    | 'greeting'
    | 'identity'
    | 'general-question'
    | 'follow-up'
    | 'paper-reference'
    | 'library-intent'
    | 'paper-keyword'
    | 'workspace-library'
    | 'default-paper'
    | 'default-library'
    | 'default-light'
}

export type ContextPlanInput = {
  question: string
  /** 当前是否选中了一篇具体文献 / 文章（工作区未选中任何文献时为 false）。 */
  hasPaper: boolean
  workspaceMode?: boolean
  libraryCount?: number
  /** 是否是已有对话的后续提问。 */
  hasHistory?: boolean
  /** 上一轮实际使用的上下文级别（用于延续追问）。 */
  lastLevel?: ContextPlan['level'] | null
  paperTitle?: string
  paperAbstract?: string
}

const GREETING_PATTERN =
  /^(你好|您好|hi|hello|hey|嗨|哈喽|在吗|在不在|早上好|上午好|中午好|下午好|晚上好|谢谢|多谢|感谢|thanks|thank you|thx|好的|好滴|行|ok|okay|嗯|嗯嗯|收到|明白|知道了|再见|拜拜|bye|晚安)[\s!！。.,，、~～?？…]*$/i

const IDENTITY_PATTERN =
  /^(你是谁|你叫什么(名字)?|你能做什么|你会什么|你能干嘛|可以做什么|怎么用你|介绍一下你自己|你的功能|帮助)[\s!！。.,，~～?？]*$/i

const PAPER_REFERENCE_PATTERN =
  /这篇|本文|该文|该论文|这篇文章|这篇论文|该文章|本文中|文中|原文|论文中|文章中|作者|第一作者|通讯作者|第\s*[0-9一二三四五六七八九十百]+\s*页|页码|图\s*[0-9一二三四五六七八九十]+|表\s*[0-9一二三四五六七八九十]+|摘要|引言|绪论|研究方法|实验方法|实验设计|结果|结论|讨论|参考文献|样本量|数据来源|公式|方程|补充材料|\b(this|that|the|current|selected)\s+(paper|article|study|manuscript|work|report)\b|\b(the\s+)?authors?\b|\bfig(ure)?\.?\s*\d|\btable\s*\d|\babstract\b|\bintroduction\b|\bmethods?\b|\bresults?\b|\bconclusions?\b|\bdiscussion\b|\breferences?\b|\bpages?\s*\d|\bp\.\s*\d/i

const LIBRARY_INTENT_PATTERN =
  /文献库|我的文献|其它文献|其他文献|别的文献|相关文献|相似文献|类似文献|参考文献|找文献|查文献|搜文献|检索文献|推荐.{0,8}(文献|论文|文章|期刊|书)|哪些文献|哪几篇|我(收集|收藏|存|保存)的|literature|my library|library|search (the )?library/i

const FOLLOW_UP_PATTERN =
  /^(它|这|那|其|该|为什么|为啥|怎么|如何|然后|还有|继续|接着|展开|详细|具体|举例|比如|例如|再|上面|上述|前面|刚才)/i
const FOLLOW_UP_EN_PATTERN = /^(so|then|why|how|what about|and|continue|go on|more|elaborate|explain|example|also)\b/i

/** 明确的通用任务请求（翻译、计算、写代码/文案等），不需要文献上下文。 */
const GENERAL_TASK_PATTERN =
  /^(请|帮我|帮忙|麻烦)?\s*(翻译(一下|下)?|把.{0,30}翻译|计算|算一下|帮我算|求一下|写一段|写个|写一个|帮我写|改写|润色|校对|纠错|出(几)?道题|做个表格|写代码|用python|用\s*js|正则)/i

/** 通用知识提问（定义、介绍、科普）。 */
const GENERAL_KNOWLEDGE_PATTERN =
  /^(请|帮我|简单|简单说说)?\s*(什么是|什么叫|是什么|是谁|介绍一下|解释一下|科普一下|讲讲|说一下|如何理解|怎么理解|什么是.{0,20}的意思)|(是什么意思|是什么东西|的定义|是什么|是谁)[\s?？。.!！]*$/i

const EN_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'what', 'which', 'who', 'when', 'where',
  'why', 'how', 'are', 'is', 'was', 'were', 'has', 'have', 'had', 'does', 'did', 'can', 'could',
  'would', 'should', 'about', 'into', 'your', 'you', 'please', 'tell', 'explain', 'paper',
  'article', 'study', 'does', 'between', 'using', 'used', 'use', 'they', 'their', 'them', 'its',
  'our', 'not', 'but', 'all', 'any', 'more', 'most', 'some', 'such', 'than', 'then', 'there',
  'these', 'those', 'one', 'two', 'also', 'been', 'being', 'other', 'only', 'very', 'just'
])

const ZH_STOPWORDS = new Set([
  '什么', '怎么', '为什', '么是', '如何', '可以', '这个', '那个', '一个', '我们', '你们', '他们',
  '一下', '的是', '不是', '没有', '哪些', '哪个', '请问', '帮我', '解释', '介绍', '关于', '论文',
  '文献', '文章', '这篇', '那篇', '意思', '为什么', '是怎样的', '怎么样', '是否', '能不能', '可不可以'
])

function contentTokens(text: string): { latin: string[]; cjk: string[] } {
  const lower = (text || '').toLowerCase()
  const latin = new Set<string>()
  for (const word of lower.match(/[a-z][a-z0-9-]{2,}/g) || []) {
    if (word.length >= 4 && !EN_STOPWORDS.has(word)) latin.add(word)
  }
  const cjk = new Set<string>()
  for (const run of lower.match(/[\u3400-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i += 1) {
      const pair = run.slice(i, i + 2)
      if (!ZH_STOPWORDS.has(pair)) cjk.add(pair)
    }
  }
  return { latin: [...latin], cjk: [...cjk] }
}

/** 问题与当前文献（标题 + 摘要）的词面重合数：>0 说明大概率在问这篇文献。 */
export function paperKeywordOverlap(
  question: string,
  paperTitle?: string,
  paperAbstract?: string
): number {
  const reference = `${paperTitle || ''} ${paperAbstract || ''}`.toLowerCase()
  if (!reference.trim()) return 0
  const { latin, cjk } = contentTokens(question)
  let hits = 0
  for (const word of latin) {
    if (reference.includes(word)) hits += 1
  }
  for (const pair of cjk) {
    if (reference.includes(pair)) hits += 1
  }
  return hits
}

function isFollowUp(question: string): boolean {
  if (FOLLOW_UP_PATTERN.test(question) || FOLLOW_UP_EN_PATTERN.test(question)) return true
  // 很短且含指代/疑问的追问（如「为什么？」「那它呢」）
  return question.length <= 12 && /[它这个该那?？]/.test(question)
}

function makePlan(
  level: ContextPlan['level'],
  reason: ContextPlan['reason'],
  flags: {
    hasPaper: boolean
    libraryCount: number
    libraryIntent?: boolean
  }
): ContextPlan {
  const libraryCount = Math.max(0, flags.libraryCount || 0)
  if (level === 'none') {
    return {
      level,
      reason,
      includePaperMeta: false,
      includePaperBody: false,
      includeLibraryIndex: false,
      includeRelatedLibrary: false
    }
  }
  if (level === 'brief') {
    return {
      level,
      reason,
      includePaperMeta: flags.hasPaper,
      includePaperBody: false,
      includeLibraryIndex: false,
      includeRelatedLibrary: false
    }
  }
  return {
    level,
    reason,
    includePaperMeta: flags.hasPaper,
    includePaperBody: flags.hasPaper,
    includeLibraryIndex: libraryCount > 0,
    includeRelatedLibrary: libraryCount > 0
  }
}

/**
 * 判定本轮提问需要的最小上下文。
 * 规则顺序：空问题 → 问候 → 身份/能力 → 明确文献/文献库指向 → 追问延续 → 通用任务/常识 → 关键词重合 → 默认。
 */
export function resolveContextPlan(input: ContextPlanInput): ContextPlan {
  const question = (input?.question || '').trim()
  const hasPaper = Boolean(input?.hasPaper)
  const workspaceMode = Boolean(input?.workspaceMode)
  const libraryCount = Math.max(0, input?.libraryCount || 0)
  const flags = { hasPaper, libraryCount }

  if (!question) return makePlan('none', 'empty', flags)

  if (GREETING_PATTERN.test(question)) return makePlan('none', 'greeting', flags)
  if (IDENTITY_PATTERN.test(question)) return makePlan('none', 'identity', flags)

  const referencesPaper = PAPER_REFERENCE_PATTERN.test(question)
  const targetsLibrary = LIBRARY_INTENT_PATTERN.test(question)

  if (referencesPaper) return makePlan('full', 'paper-reference', flags)
  if (targetsLibrary) {
    // 文献库相关问题：有文献库索引才有意义；没有文献库时退回当前文献/轻量问答
    if (libraryCount > 0) return makePlan('full', 'library-intent', flags)
    return makePlan(hasPaper ? 'brief' : 'none', 'library-intent', flags)
  }

  // 追问：延续上一轮的上下文级别；上一轮是通用问答则最多补到 brief（带摘要）
  if (input?.hasHistory && isFollowUp(question)) {
    const last = input.lastLevel
    if (last === 'full') return makePlan('full', 'follow-up', flags)
    if (last === 'brief') return makePlan('brief', 'follow-up', flags)
    if (last === 'none') {
      return makePlan(hasPaper ? 'brief' : 'none', 'follow-up', flags)
    }
    if (hasPaper) return makePlan('full', 'follow-up', flags)
    if (libraryCount > 0) return makePlan('full', 'follow-up', flags)
    return makePlan('none', 'follow-up', flags)
  }

  const generalTask = GENERAL_TASK_PATTERN.test(question)
  const generalKnowledge = GENERAL_KNOWLEDGE_PATTERN.test(question)
  if (generalTask || generalKnowledge) {
    // 通用问题若能命中当前文献关键词，说明其实在问这篇文献，仍给全文
    if (hasPaper && paperKeywordOverlap(question, input.paperTitle, input.paperAbstract) > 0) {
      return makePlan('full', 'paper-keyword', flags)
    }
    // 明确的通用任务（翻译 / 计算 / 写代码等）不需要文献上下文；通用常识最多只带元信息与摘要
    if (generalTask && !generalKnowledge) return makePlan('none', 'general-question', flags)
    if (hasPaper) return makePlan('brief', 'general-question', flags)
    return makePlan('none', 'general-question', flags)
  }

  if (hasPaper && paperKeywordOverlap(question, input.paperTitle, input.paperAbstract) > 0) {
    return makePlan('full', 'paper-keyword', flags)
  }

  if (hasPaper) {
    // 默认保守：带论文上下文，保证回答质量
    return makePlan('full', 'default-paper', flags)
  }
  if (workspaceMode && libraryCount > 0) {
    return makePlan('full', 'workspace-library', flags)
  }
  if (libraryCount > 0) {
    return makePlan('full', 'default-library', flags)
  }
  return makePlan(isFollowUp(question) ? 'none' : 'brief', 'default-light', flags)
}
