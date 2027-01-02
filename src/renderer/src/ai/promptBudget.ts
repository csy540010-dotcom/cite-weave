/**
 * AI 助手「省额度」相关的纯函数与常量（无 React / DOM / Electron 依赖，可直接单测）：
 * - 历史消息条数上限与发送副本的截断规则（界面与存储里的消息保持原样）；
 * - 本会话累计 token 统计（读取每条消息已保存的 usage 求和）；
 * - 图表自动截页开关的本地存储 key（默认关）与上下文档位字数的统一展示格式。
 */
import type { ExternalAgentUsage } from '../../../shared/aiTypes'

/** 连同本次提问一起发送给模型的历史消息条数上限（原先 12 条，额度消耗过大）。 */
export const MAX_HISTORY_MESSAGES = 6

/** 历史里的 assistant 回答超过该字符数时截断（仅发送副本）。 */
export const HISTORY_ASSISTANT_CHAR_LIMIT = 600

/** 历史里的 user 提问超过该字符数时截断（仅发送副本；最后一条用户消息不截断）。 */
export const HISTORY_USER_CHAR_LIMIT = 1200

/** 图表自动截页开关的本地存储 key：'1' 开启，其它/未设置 = 关闭（默认关）。 */
export const FIGURE_AUTO_CAPTURE_KEY = 'citeweave.ai.figure.auto.v1'

/** 按角色截断历史文本；超出上限时保留前若干字符并追加省略号。 */
export function clipHistoryText(text: string, role: string): string {
  const value = typeof text === 'string' ? text : ''
  const limit = role === 'assistant' ? HISTORY_ASSISTANT_CHAR_LIMIT : HISTORY_USER_CHAR_LIMIT
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}…`
}

/**
 * 生成发送给模型的历史消息副本：
 * - 最后一条 user 消息（就是本次提问）保持原文，避免截断当前问题；
 * - 其余消息按 clipHistoryText 截断；未超限的消息沿用原对象，不修改入参数组与元素。
 */
export function clipHistoryMessages<T extends { role: string; content: string }>(
  messages: readonly T[]
): T[] {
  let lastUserIndex = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') {
      lastUserIndex = index
      break
    }
  }
  return messages.map((message, index) => {
    if (index === lastUserIndex) return message
    const next = clipHistoryText(message.content, message.role)
    return next === message.content ? message : ({ ...message, content: next } as T)
  })
}

export type UsageTotals = {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens: number
  reasoningOutputTokens: number
  /** 至少有一个非零数值时才为 true（用于决定面板是否显示累计用量）。 */
  hasUsage: boolean
}

function positive(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/** 汇总本会话消息里已保存的 usage（缺失 usage、部分字段缺失都按 0 处理）。 */
export function sumUsage(messages: ReadonlyArray<{ usage?: ExternalAgentUsage }>): UsageTotals {
  let inputTokens = 0
  let outputTokens = 0
  let totalTokens = 0
  let cachedInputTokens = 0
  let reasoningOutputTokens = 0
  for (const message of messages || []) {
    const usage = message?.usage
    if (!usage || typeof usage !== 'object') continue
    const input = positive(usage.inputTokens)
    const output = positive(usage.outputTokens)
    const explicitTotal = positive(usage.totalTokens)
    inputTokens += input
    outputTokens += output
    totalTokens += explicitTotal > 0 ? explicitTotal : input + output
    cachedInputTokens += positive(usage.cachedInputTokens)
    reasoningOutputTokens += positive(usage.reasoningOutputTokens)
  }
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedInputTokens,
    reasoningOutputTokens,
    hasUsage:
      inputTokens > 0 ||
      outputTokens > 0 ||
      totalTokens > 0 ||
      cachedInputTokens > 0 ||
      reasoningOutputTokens > 0
  }
}

export function formatTokenCount(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '0'
  return Math.round(value).toLocaleString('en-US')
}

/** 面板上的累计用量文案；没有 usage 时返回空串（不显示）。 */
export function formatSessionUsage(totals: UsageTotals): string {
  if (!totals || !totals.hasUsage) return ''
  const parts = [
    `本会话累计 ${formatTokenCount(totals.totalTokens)} tokens`,
    `输入 ${formatTokenCount(totals.inputTokens)}`,
    `输出 ${formatTokenCount(totals.outputTokens)}`
  ]
  return `${parts[0]}（${parts.slice(1).join(' / ')}）`
}

/** 累计用量的悬停说明：有缓存命中 / 推理 token 时补充说明。 */
export function formatSessionUsageTitle(totals: UsageTotals): string {
  if (!totals || !totals.hasUsage) return ''
  const lines = [
    `本会话累计 ${formatTokenCount(totals.totalTokens)} tokens`,
    `输入：${formatTokenCount(totals.inputTokens)} tokens`,
    `输出：${formatTokenCount(totals.outputTokens)} tokens`
  ]
  if (totals.cachedInputTokens > 0) {
    lines.push(`其中缓存命中输入：${formatTokenCount(totals.cachedInputTokens)} tokens`)
  }
  if (totals.reasoningOutputTokens > 0) {
    lines.push(`其中推理输出：${formatTokenCount(totals.reasoningOutputTokens)} tokens`)
  }
  lines.push('（仅统计本机记录到的每条回答用量）')
  return lines.join('\n')
}

/** 上下文档位字数的统一展示：6000 → 6k 字，10000 → 10k 字，36000 → 36k 字。 */
export function formatContextBudgetChars(chars: number): string {
  if (!Number.isFinite(chars) || chars <= 0) return '0 字'
  if (chars >= 1000) {
    const k = chars / 1000
    return `${Number.isInteger(k) ? k : k.toFixed(1)}k 字`
  }
  return `${Math.round(chars)} 字`
}
