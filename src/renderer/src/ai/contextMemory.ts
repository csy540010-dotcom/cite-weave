/**
 * AI 助手会话记忆 / 线程复用的纯工具函数（无 React / DOM / Electron 依赖）：
 * - hashStableText：对稳定系统提示词取指纹，用于判断是否可复用同一个 Codex 线程；
 * - buildThreadKey：把会话、论文范围、运行时、模型、Agent 开关与稳定提示词指纹组合成线程键；
 * - buildEarlierQuestionsDigest：超出历史窗口的更早提问压成简短清单，保留跨轮记忆又几乎不耗 token。
 */

/** FNV-1a 32 位两路哈希（不同初值），输出 16 位十六进制字符串，足够区分提示词版本。 */
export function hashStableText(text: string): string {
  const value = typeof text === 'string' ? text : ''
  let a = 0x811c9dc5
  let b = 0x01000193 ^ 0x5bd1e995
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    a ^= code
    a = Math.imul(a, 0x01000193)
    b ^= code + index
    b = Math.imul(b, 0x85ebca6b)
    b ^= b >>> 13
  }
  const part = (n: number): string => (n >>> 0).toString(16).padStart(8, '0')
  return `${part(a)}${part(b)}`
}

export type ThreadKeyInput = {
  scope: string
  conversationId?: string | null
  runtime: string
  model?: string
  agent?: boolean
  stableSystem: string
}

/**
 * Codex 线程键：任一会话/文献/模型/Agent/稳定提示词（含文献库索引）变化都会换线程，
 * 线程内每轮只发送增量；键相同则复用线程，不重传系统提示词与历史。
 */
export function buildThreadKey(input: ThreadKeyInput): string {
  const conversation = input.conversationId || 'new'
  const stableHash = hashStableText(input.stableSystem || '')
  const parts = [
    'cw',
    input.scope || '',
    conversation,
    input.runtime || '',
    input.model || '',
    input.agent ? 'agent' : 'plain',
    stableHash
  ]
  return parts.join(':')
}

/** 单条更早提问保留的最大字符数。 */
export const EARLIER_QUESTION_CHAR_LIMIT = 80
/** 更早提问清单最多保留的条数（取最近的若干条）。 */
export const EARLIER_QUESTION_MAX_ITEMS = 12

/**
 * 把超出历史窗口的更早提问压成简短清单（只保留用户问过什么，不保留回答），
 * 让模型知道此前聊过哪些主题，同时只占很少 token。
 */
export function buildEarlierQuestionsDigest(
  messages: readonly { role: string; content: string }[],
  windowSize: number,
  options: { maxItems?: number; charLimit?: number } = {}
): string {
  const list = Array.isArray(messages) ? messages : []
  const keep = Math.max(0, Math.floor(windowSize))
  const earlier = keep > 0 ? list.slice(0, Math.max(0, list.length - keep)) : list
  const questions = earlier
    .filter((message) => message?.role === 'user' && typeof message.content === 'string')
    .map((message) => message.content.replace(/\s+/g, ' ').trim())
    .filter((text) => text.length > 0)
  if (questions.length === 0) return ''
  const maxItems = Math.max(1, Math.floor(options.maxItems ?? EARLIER_QUESTION_MAX_ITEMS))
  const charLimit = Math.max(12, Math.floor(options.charLimit ?? EARLIER_QUESTION_CHAR_LIMIT))
  const recent = questions.slice(-maxItems)
  const lines = recent.map((text, index) => {
    const clipped = text.length > charLimit ? `${text.slice(0, Math.max(0, charLimit - 1))}…` : text
    return `${index + 1}. ${clipped}`
  })
  return `【更早的提问】（已超出最近对话窗口，仅保留提问摘要，回答未附；需要细节时请让用户补充）\n${lines.join('\n')}`
}
