/**
 * 写作 AI 助手：复用「设置 → AI 识别」里已配置的接口，用流式方式调用模型，
 * 提供论文润色、学术化、精简、续写、摘要 / 关键词生成与写作建议。
 */
import { readAiChatConfig, readRuntimeAiConfig } from '../ai/aiChatStore'

export type WritingAiAction =
  | 'polish'
  | 'academic'
  | 'shorten'
  | 'continue'
  | 'abstract'
  | 'keywords'
  | 'advice'

export type WritingAiActionMeta = {
  id: WritingAiAction
  label: string
  hint: string
  /** 建议使用选中文本还是全文 / 摘要。 */
  target: 'selection' | 'body' | 'abstract'
}

export const WRITING_AI_ACTIONS: WritingAiActionMeta[] = [
  { id: 'polish', label: '润色', hint: '提升表达流畅度与学术性，保持原意与引用角标不变', target: 'selection' },
  { id: 'academic', label: '学术化', hint: '改为更规范的学术书面表达', target: 'selection' },
  { id: 'shorten', label: '精简', hint: '压缩冗余表达，保留核心信息', target: 'selection' },
  { id: 'continue', label: '续写', hint: '按上文逻辑续写一段', target: 'body' },
  { id: 'abstract', label: '生成摘要', hint: '依据标题与正文生成摘要', target: 'body' },
  { id: 'keywords', label: '关键词', hint: '生成 4-6 个关键词', target: 'body' },
  { id: 'advice', label: '写作建议', hint: '从结构、论证、表达等方面给出改进建议', target: 'body' }
]

export const WRITING_AI_SYSTEM_PROMPT = [
  '你是一位严谨的中文学术写作助手，帮助研究者润色和打磨论文。',
  '要求：',
  '1. 保持原意、专业术语、数据与引用角标（如 [1]、[2]）不变；',
  '2. 输出规范、简洁、逻辑清晰的学术语言，避免口语化与冗余；',
  '3. 除非用户要求“建议”类内容，否则直接输出可替换原文的正文，不要添加解释、标题或 Markdown 代码块包裹。'
].join('\n')

export function buildWritingAiPrompt(
  action: WritingAiAction,
  input: {
    title: string
    abstract: string
    keywords: string[]
    bodyText: string
    selection: string
  }
): string {
  const selection = input.selection.trim()
  const body = input.bodyText.trim()
  const meta = WRITING_AI_ACTIONS.find((item) => item.id === action)
  const useSelection = meta?.target === 'selection' && selection.length > 0
  const targetText = useSelection ? selection : body
  const contextParts: string[] = []
  if (input.title.trim()) contextParts.push(`论文标题：${input.title.trim()}`)
  if (input.abstract.trim()) contextParts.push(`摘要：${input.abstract.trim().slice(0, 1200)}`)
  if (input.keywords.length) contextParts.push(`关键词：${input.keywords.join('；')}`)
  const context = contextParts.length ? `【论文信息】\n${contextParts.join('\n')}\n\n` : ''

  switch (action) {
    case 'polish':
      return `${context}请对下面的学术文本进行润色（${useSelection ? '选中片段' : '正文全文'}）：保持原意与引用角标，改善措辞、语序与可读性，直接输出润色后的文本。\n\n【原文】\n${targetText}`
    case 'academic':
      return `${context}请把下面的文本改写为更规范、严谨的学术书面表达，保持原意与引用角标，直接输出改写后的文本。\n\n【原文】\n${targetText}`
    case 'shorten':
      return `${context}请在保留核心信息与引用角标的前提下，精简下面的文本，删除冗余与重复，直接输出精简后的文本。\n\n【原文】\n${targetText}`
    case 'continue':
      return `${context}请根据以下论文正文，按其论证思路与文风续写一段（约 150-250 字），直接输出续写内容，不要重复原文。\n\n【正文（节选）】\n${body.slice(-4000)}`
    case 'abstract':
      return `${context}请根据下面的论文正文，撰写一段 200 字左右的中文摘要（不加“摘要”二字，不要出现引用角标），直接输出摘要正文。\n\n【正文（节选）】\n${body.slice(0, 6000)}`
    case 'keywords':
      return `${context}请根据下面的论文内容提炼 4-6 个学术关键词，用中文分号“；”分隔，直接输出关键词，不要编号或解释。\n\n【正文（节选）】\n${body.slice(0, 4000)}`
    case 'advice':
    default:
      return `${context}请阅读下面这篇论文的正文（节选），从结构安排、论证逻辑、表达规范、可补充的内容等角度提出具体、可操作的改进建议，分点列出，每条尽量给出修改方向或示例。\n\n【正文（节选）】\n${body.slice(0, 6000)}`
  }
}

export function writingAiConfigAvailable(): boolean {
  return Boolean(readRuntimeAiConfig() ?? readAiChatConfig())
}

let sequence = 0

export function makeWritingAiRequestId(): string {
  sequence += 1
  return `writing-ai-${Date.now().toString(36)}-${sequence}`
}

/** 流式调用模型：返回完整回答文本；未配置接口或调用失败时抛出可读错误。 */
export function runWritingAi(input: {
  requestId: string
  prompt: string
  onDelta?: (fullText: string) => void
  onDone?: (fullText: string) => void
  onError?: (message: string) => void
}): Promise<string> {
  return new Promise((resolve, reject) => {
    const runtimeConfig = readRuntimeAiConfig()
    const config = readAiChatConfig()
    if (!runtimeConfig && !config) {
      reject(new Error('尚未配置 AI 接口：请先在「设置 → AI 识别」填写接口地址、模型与 API Key，或把对话运行时切到已登录的 Codex / Claude CLI。'))
      return
    }
    let settled = false
    let content = ''
    let off = (): void => {}
    const finish = (error?: string): void => {
      if (settled) return
      settled = true
      off()
      if (error) {
        input.onError?.(error)
        reject(new Error(error))
      } else {
        input.onDone?.(content)
        resolve(content)
      }
    }
    if (runtimeConfig?.runtime) {
      // 使用本机 Codex / Claude CLI 运行时（无需 API Key）
      if (typeof window.api?.aiExternalStart !== 'function') {
        reject(new Error('当前环境不支持外部 CLI 运行时。'))
        return
      }
      off = window.api?.onAiExternalEvent?.((event) => {
        if (event.requestId !== input.requestId) return
        if (event.type === 'delta') {
          content += event.delta
          input.onDelta?.(content)
        } else if (event.type === 'done') {
          if (event.content) content = event.content
          finish()
        } else if (event.type === 'error') {
          finish(event.message || 'AI 调用失败')
        }
      }) ?? (() => {})
      void window.api
        ?.aiExternalStart({
          requestId: input.requestId,
          runtime: runtimeConfig.runtime,
          ...(runtimeConfig.model ? { model: runtimeConfig.model } : {}),
          prompt: `${WRITING_AI_SYSTEM_PROMPT}\n\n${input.prompt}`
        })
        .then((result) => {
          if (!result?.started) finish('CLI 运行时未能启动，请先在「设置 → AI 识别」检测 CLI 是否已安装并登录。')
        })
        .catch((error: unknown) => {
          finish(error instanceof Error ? error.message : String(error))
        })
      window.setTimeout(() => {
        if (!settled) finish('AI 响应超时，请稍后重试。')
      }, 180_000)
      return
    }
    if (!config) {
      reject(new Error('尚未配置 AI 接口，请先在「设置 → AI 识别」填写接口地址、模型与 API Key。'))
      return
    }
    if (typeof window.api?.aiChatStart !== 'function') {
      reject(new Error('当前环境不支持 AI 调用。'))
      return
    }
    off = window.api.onAiChatEvent((event) => {
      if (event.requestId !== input.requestId) return
      if (event.type === 'delta') {
        content += event.delta
        input.onDelta?.(content)
      } else if (event.type === 'done') {
        if (event.content) content = event.content
        finish()
      } else if (event.type === 'error') {
        finish(event.message || 'AI 调用失败')
      }
    })
    void window.api
      .aiChatStart({
        requestId: input.requestId,
        config,
        messages: [
          { role: 'system', content: WRITING_AI_SYSTEM_PROMPT },
          { role: 'user', content: input.prompt }
        ],
        temperature: 0.35,
        maxTokens: 2048
      })
      .then((result) => {
        if (!result?.started) finish('AI 服务未能启动，请检查接口配置后重试。')
      })
      .catch((error: unknown) => {
        finish(error instanceof Error ? error.message : String(error))
      })
    // 安全超时：避免网络异常时永远等待
    window.setTimeout(() => {
      if (!settled) finish('AI 响应超时，请稍后重试。')
    }, 120_000)
  })
}
