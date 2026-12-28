/**
 * AI 推荐关键词：当原文与数据库都没有关键词、且用户已配置 AI 时，
 * 基于论文摘要 / 全文片段让大模型生成 3–8 个推荐关键词。
 *
 * 约束：
 * - 只生成推荐关键词（aiKeywords），绝不覆盖 originalKeywords / databaseKeywords；
 * - 结果会由渲染层写入 metadata 缓存（aiKeywords + keywordGeneratedAt），再次打开不再请求；
 * - 未配置 AI 或请求失败时抛出明确错误，由调用方保持「暂无可用关键词」。
 */

import type { AiProviderConfig } from './aiMetadataProvider'
import { runCliCompletion } from '../../../ai/cliRuntime'

export type KeywordGenerationInput = {
  title: string
  abstract?: string
  /** 论文全文片段（PDF 文本层 / OCR 文本），用于在无摘要时生成关键词。 */
  fullText?: string
  language?: string
}

const SYSTEM_PROMPT = `你是学术文献关键词抽取助手。
根据给定论文的标题、摘要与正文片段，提取 3–8 个最能概括该论文主题的关键词。
规则：
1. 只输出 JSON 对象：{"keywords": ["关键词1", "关键词2", ...]}，不要任何解释或Markdown。
2. 关键词语言与论文主要语言一致：中文论文输出中文关键词，英文论文输出英文关键词。
3. 关键词要具体、专业、可检索，避免「研究」「分析」「方法」这类过于宽泛的词。
4. 不要重复、不要编号、不要拼接多个概念；每个关键词 2–12 个字（英文为 1–5 个单词）。
5. 只依据提供的文本，不要编造文本中没有体现的主题。`

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('AI 推荐关键词未返回 JSON')
  return JSON.parse(candidate.slice(start, end + 1))
}

function normalizeKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const cleaned = item.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '').trim()
    if (!cleaned || cleaned.length > 40) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= 8) break
  }
  return out
}

export async function generateAiKeywords(
  input: KeywordGenerationInput,
  config: AiProviderConfig,
  signal?: AbortSignal
): Promise<string[]> {
  const baseURL = (config.baseURL || '').trim().replace(/\/+$/, '')
  const apiKey = (config.apiKey || '').trim()
  const model = (config.model || '').trim()
  const cliRuntime = config.runtime === 'codex' || config.runtime === 'claude' ? config.runtime : undefined
  if (!cliRuntime && (!baseURL || !apiKey || !model)) {
    throw new Error('AI 关键词未配置（需要 baseURL / apiKey / model）')
  }
  const title = (input.title || '').trim()
  if (!title) throw new Error('缺少标题，无法生成推荐关键词')

  const abstract = (input.abstract || '').trim().slice(0, 2000)
  const fullText = (input.fullText || '').trim().slice(0, 4000)
  const languageHint = input.language === 'zh' ? '中文' : input.language === 'en' ? '英文' : '与论文原文一致'

  const userPrompt = [
    `论文标题：${title}`,
    abstract ? `摘要：${abstract}` : '',
    fullText && !abstract ? `正文片段：${fullText}` : '',
    `关键词语言：${languageHint}`,
    '请按要求输出 JSON。'
  ].filter(Boolean).join('\n')

  let content: string | null = null
  if (cliRuntime) {
    content = await runCliCompletion({
      runtime: cliRuntime,
      model,
      system: SYSTEM_PROMPT,
      prompt: userPrompt,
      timeoutMs: 45000,
      ...(signal ? { signal } : {})
    })
  } else {
    const body = {
      model,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userPrompt }
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' }
    }
    const response = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      signal: signal ?? AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    if (!response.ok) {
      const message = response.status === 429 ? 'AI 接口请求过于频繁（HTTP 429）' : `AI 接口 HTTP ${response.status}`
      throw new Error(message)
    }
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
    content = data?.choices?.[0]?.message?.content ?? null
  }
  if (!content) throw new Error('AI 未返回内容')
  const parsed = extractJsonObject(content) as { keywords?: unknown }
  const keywords = normalizeKeywords(parsed?.keywords)
  if (!keywords.length) throw new Error('AI 未返回有效关键词')
  return keywords
}
