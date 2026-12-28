/**
 * 轻量流式大模型客户端（主进程 / 纯 TS，不依赖 Electron）。
 *
 * 支持三类协议，按配置自动识别：
 * - OpenAI 兼容：POST {base}/chat/completions（DeepSeek、SiliconFlow、通义、Moonshot、本地 Ollama 等）
 * - Anthropic Messages：POST {base}/v1/messages
 * - Google Gemini：POST {base}/v1beta/models/{model}:streamGenerateContent?alt=sse
 *
 * 说明：协议适配思路参考开源项目 LLM-for-Zotero（AGPL-3.0）的多协议支持，
 * 此处为面向 CiteWeave 主进程的独立实现，未直接复制其源码。
 */
import { chatMessageText, type AiChatConfig, type AiChatMessage } from '../../shared/aiTypes'

export type AiProtocol = 'openai' | 'anthropic' | 'gemini'

export type AiStreamOptions = {
  config: AiChatConfig
  messages: AiChatMessage[]
  temperature?: number
  maxTokens?: number
  signal: AbortSignal
  onDelta: (delta: string) => void
}

export type AiStreamResult = {
  content: string
  finishReason?: string
  aborted: boolean
  endpoint: string
}

export function detectProtocol(config: AiChatConfig): AiProtocol {
  const provider = (config.provider || '').toLowerCase()
  const base = (config.baseURL || '').toLowerCase()
  if (/anthropic|claude/.test(provider) || /anthropic\.com|claude/.test(base)) return 'anthropic'
  if (/gemini|google/.test(provider) || /generativelanguage\.googleapis\.com/.test(base))
    return 'gemini'
  return 'openai'
}

function trimBase(baseURL: string): string {
  return (baseURL || '').trim().replace(/\/+$/, '')
}

/** 生成候选请求地址：兼容用户只填域名、漏写 /v1 或直接粘贴完整端点的情况。 */
function buildEndpointCandidates(protocol: AiProtocol, config: AiChatConfig): string[] {
  const base = trimBase(config.baseURL)
  if (!base) return []
  if (protocol === 'anthropic') {
    if (/\/messages$/i.test(base)) return [base]
    if (/\/v1$/i.test(base)) return [`${base}/messages`]
    return [`${base}/v1/messages`, `${base}/messages`]
  }
  if (protocol === 'gemini') {
    const model = encodeURIComponent(config.model.trim())
    const key = encodeURIComponent(config.apiKey.trim())
    if (/:streamGenerateContent/i.test(base)) {
      const hasQuery = base.includes('?')
      const joiner = hasQuery ? '&' : '?'
      const withAlt = /[?&]alt=sse/i.test(base) ? base : `${base}${joiner}alt=sse`
      const withKey = /[?&]key=/i.test(withAlt) ? withAlt : `${withAlt}${joiner}key=${key}`
      return [withKey]
    }
    const root = base.replace(/\/v1(beta)?$/i, '')
    return [`${root}/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${key}`]
  }
  if (/\/chat\/completions$/i.test(base)) return [base]
  if (/\/v1$/i.test(base)) return [`${base}/chat/completions`]
  return [`${base}/chat/completions`, `${base}/v1/chat/completions`]
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true
  const name = (error as { name?: string } | null)?.name
  return name === 'AbortError'
}

function friendlyHttpError(status: number, rawBody: string): string {
  let detail = rawBody.trim()
  try {
    const parsed = JSON.parse(rawBody) as {
      error?: { message?: string } | string
      message?: string
    }
    if (parsed && typeof parsed === 'object') {
      if (typeof parsed.error === 'string') detail = parsed.error
      else if (parsed.error && typeof parsed.error.message === 'string')
        detail = parsed.error.message
      else if (typeof parsed.message === 'string') detail = parsed.message
    }
  } catch {
    // 非 JSON 错误体，保留原文
  }
  detail = detail.replace(/\s+/g, ' ').trim().slice(0, 180)
  const prefix =
    status === 401 || status === 403
      ? 'AI 接口鉴权失败，请检查 API Key'
      : status === 404
        ? 'AI 接口地址或模型不存在'
        : status === 429
          ? 'AI 接口请求过于频繁或额度不足'
          : status >= 500
            ? 'AI 服务暂时不可用'
            : 'AI 接口请求失败'
  return `${prefix}（HTTP ${status}）${detail ? `：${detail}` : ''}`
}

function stringifyContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part
        if (
          part &&
          typeof part === 'object' &&
          typeof (part as { text?: unknown }).text === 'string'
        ) {
          return (part as { text: string }).text
        }
        return ''
      })
      .join('')
  }
  return ''
}

function buildOpenAiBody(options: AiStreamOptions) {
  return {
    model: options.config.model,
    messages: options.messages.map((message) => ({ role: message.role, content: message.content })),
    stream: true,
    temperature: options.temperature ?? 0.3,
    max_tokens: options.maxTokens ?? 2048
  }
}

function buildAnthropicBody(options: AiStreamOptions) {
  const system = options.messages
    .filter((message) => message.role === 'system')
    .map((message) => chatMessageText(message.content))
    .join('\n\n')
  const turns: Array<{ role: 'user' | 'assistant'; content: string }> = []
  for (const message of options.messages) {
    if (message.role === 'system') continue
    const role = message.role === 'assistant' ? 'assistant' : 'user'
    const last = turns[turns.length - 1]
    const text = chatMessageText(message.content)
    if (last && last.role === role) last.content += `\n\n${text}`
    else turns.push({ role, content: text })
  }
  if (turns.length === 0 || turns[0].role !== 'user') {
    turns.unshift({ role: 'user', content: '请开始。' })
  }
  return {
    model: options.config.model,
    max_tokens: options.maxTokens ?? 2048,
    temperature: options.temperature ?? 0.3,
    stream: true,
    ...(system ? { system } : {}),
    messages: turns
  }
}

function buildGeminiBody(options: AiStreamOptions) {
  const system = options.messages
    .filter((message) => message.role === 'system')
    .map((message) => chatMessageText(message.content))
    .join('\n\n')
  const contents = options.messages
    .filter((message) => message.role !== 'system')
    .map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: chatMessageText(message.content) }]
    }))
  return {
    ...(system ? { system_instruction: { parts: [{ text: system }] } } : {}),
    contents,
    generationConfig: {
      temperature: options.temperature ?? 0.3,
      maxOutputTokens: options.maxTokens ?? 2048
    }
  }
}

function requestForEndpoint(
  protocol: AiProtocol,
  endpoint: string,
  config: AiChatConfig,
  options: AiStreamOptions
) {
  if (protocol === 'anthropic') {
    return {
      url: endpoint,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.apiKey.trim(),
        'anthropic-version': '2023-06-01'
      } as Record<string, string>,
      body: buildAnthropicBody(options)
    }
  }
  if (protocol === 'gemini') {
    return {
      url: endpoint,
      headers: { 'Content-Type': 'application/json' } as Record<string, string>,
      body: buildGeminiBody(options)
    }
  }
  return {
    url: endpoint,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey.trim()}`
    } as Record<string, string>,
    body: buildOpenAiBody(options)
  }
}

type SseOutcome = { rawText: string }

/** 逐块读取 SSE：每个 data: 负载交给 onData；返回完整原始文本供非流式回退。 */
async function readSse(
  response: Response,
  onData: (payload: string) => void,
  onActivity?: () => void
): Promise<SseOutcome> {
  const body = response.body as ReadableStream<Uint8Array> | null | undefined
  if (!body) {
    const rawText = await response.text()
    onActivity?.()
    for (const line of rawText.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed.startsWith('data:')) {
        const payload = trimmed.slice(5).trim()
        if (payload && payload !== '[DONE]') onData(payload)
      }
    }
    return { rawText }
  }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let rawText = ''
  let buffer = ''
  const handleLine = (line: string) => {
    const normalized = line.endsWith('\r') ? line.slice(0, -1) : line
    if (!normalized || normalized.startsWith(':')) return
    if (!normalized.startsWith('data:')) return
    const payload = normalized.slice(5).trim()
    if (payload && payload !== '[DONE]') onData(payload)
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value) {
        onActivity?.()
        const text = decoder.decode(value, { stream: true })
        rawText += text
        buffer += text
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          handleLine(buffer.slice(0, newline))
          buffer = buffer.slice(newline + 1)
          newline = buffer.indexOf('\n')
        }
      }
    }
    const tail = buffer + decoder.decode()
    if (tail) {
      rawText += ''
      for (const line of tail.split(/\r?\n/)) handleLine(line)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // 忽略已释放的读取锁
    }
  }
  return { rawText }
}

type ChunkMeta = { delta: string; finishReason?: string }

function parseProtocolPayload(protocol: AiProtocol, payload: string): ChunkMeta {
  let json: any
  try {
    json = JSON.parse(payload)
  } catch {
    return { delta: '' }
  }
  if (protocol === 'anthropic') {
    if (json?.type === 'error') {
      throw new Error(`Anthropic 返回错误：${json?.error?.message || '未知错误'}`)
    }
    if (json?.type === 'content_block_delta') {
      return { delta: typeof json?.delta?.text === 'string' ? json.delta.text : '' }
    }
    if (json?.type === 'message_delta' && typeof json?.delta?.stop_reason === 'string') {
      return { delta: '', finishReason: json.delta.stop_reason }
    }
    // 部分代理会直接返回非流式 Messages 结构
    if (Array.isArray(json?.content)) {
      const text = json.content
        .map((block: { text?: unknown }) => (typeof block?.text === 'string' ? block.text : ''))
        .join('')
      return {
        delta: text,
        finishReason: typeof json?.stop_reason === 'string' ? json.stop_reason : undefined
      }
    }
    return { delta: '' }
  }
  if (protocol === 'gemini') {
    if (json?.error) {
      throw new Error(`Gemini 返回错误：${json.error.message || '未知错误'}`)
    }
    const candidate = Array.isArray(json?.candidates) ? json.candidates[0] : null
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
    const delta = parts
      .map((part: { text?: unknown }) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
    return {
      delta,
      finishReason: typeof candidate?.finishReason === 'string' ? candidate.finishReason : undefined
    }
  }
  // OpenAI 兼容
  if (json?.error) {
    const message = typeof json.error === 'string' ? json.error : json.error.message
    throw new Error(`AI 接口返回错误：${message || '未知错误'}`)
  }
  const choice = Array.isArray(json?.choices) ? json.choices[0] : null
  const delta = stringifyContent(
    choice?.delta?.content ?? choice?.message?.content ?? json?.content
  )
  return {
    delta,
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined
  }
}

function extractNonStreamContent(
  protocol: AiProtocol,
  payload: unknown
): { content: string; finishReason?: string } {
  const json = payload as any
  if (protocol === 'anthropic') {
    if (Array.isArray(json?.content)) {
      const content = json.content
        .map((block: { text?: unknown }) => (typeof block?.text === 'string' ? block.text : ''))
        .join('')
      return {
        content,
        finishReason: typeof json?.stop_reason === 'string' ? json.stop_reason : undefined
      }
    }
    return { content: '' }
  }
  if (protocol === 'gemini') {
    const candidate = Array.isArray(json?.candidates) ? json.candidates[0] : null
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []
    const content = parts
      .map((part: { text?: unknown }) => (typeof part?.text === 'string' ? part.text : ''))
      .join('')
    return {
      content,
      finishReason: typeof candidate?.finishReason === 'string' ? candidate.finishReason : undefined
    }
  }
  const choice = Array.isArray(json?.choices) ? json.choices[0] : null
  return {
    content: stringifyContent(choice?.message?.content ?? choice?.delta?.content ?? json?.content),
    finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : undefined
  }
}

/** 连接 / 等待响应头超时（毫秒）；国内部分服务或代理在不可用时表现为长时间挂起。 */
const CONNECT_TIMEOUT_MS = 30000
/** 流式响应空闲超时（毫秒）：连续多久没有收到任何新数据就停止等待。 */
const STREAM_IDLE_TIMEOUT_MS = 60000

function timeoutError(kind: 'connect' | 'stream'): Error {
  return new Error(
    kind === 'connect'
      ? `AI 接口响应超时：${Math.round(CONNECT_TIMEOUT_MS / 1000)} 秒内未收到响应，请检查 Base URL、网络或代理是否可用，或更换模型服务。`
      : `AI 接口响应中断：连续 ${Math.round(STREAM_IDLE_TIMEOUT_MS / 1000)} 秒未收到新内容，已停止等待。请检查 AI 服务是否可用或稍后重试。`
  )
}

/**
 * 发起一次流式对话请求；返回完整回答文本。
 * 用户主动中止（AbortSignal）不视为错误，返回 aborted=true 与已生成的片段。
 * 内置连接超时与流式空闲超时，避免接口不可用时无限等待。
 */
export async function streamChatCompletion(options: AiStreamOptions): Promise<AiStreamResult> {
  const protocol = detectProtocol(options.config)
  const endpoints = buildEndpointCandidates(protocol, options.config)
  if (endpoints.length === 0) throw new Error('AI 接口未配置 Base URL。')
  if (!options.config.model.trim()) throw new Error('AI 接口未配置模型。')
  if (!options.config.apiKey.trim() && protocol !== 'openai')
    throw new Error('AI 接口未配置 API Key。')

  let lastNetworkError: unknown = null
  for (let index = 0; index < endpoints.length; index += 1) {
    const endpoint = endpoints[index]
    const request = requestForEndpoint(protocol, endpoint, options.config, options)
    const controller = new AbortController()
    let timeoutKind: 'connect' | 'stream' | null = null
    let connectTimer: ReturnType<typeof setTimeout> | null = null
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const armIdleTimer = (): void => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        timeoutKind = 'stream'
        controller.abort()
      }, STREAM_IDLE_TIMEOUT_MS)
    }
    const clearTimers = (): void => {
      if (connectTimer) clearTimeout(connectTimer)
      if (idleTimer) clearTimeout(idleTimer)
      connectTimer = null
      idleTimer = null
    }
    const abortByUser = (): void => controller.abort()
    if (options.signal.aborted) controller.abort()
    else options.signal.addEventListener('abort', abortByUser, { once: true })

    try {
      connectTimer = setTimeout(() => {
        timeoutKind = 'connect'
        controller.abort()
      }, CONNECT_TIMEOUT_MS)
      let response: Response
      try {
        response = await fetch(request.url, {
          method: 'POST',
          headers: request.headers,
          body: JSON.stringify(request.body),
          signal: controller.signal
        })
      } catch (error) {
        clearTimers()
        if (timeoutKind) throw timeoutError(timeoutKind)
        if (isAbortError(error, options.signal)) {
          return { content: '', aborted: true, endpoint }
        }
        lastNetworkError = error
        continue
      }
      if (connectTimer) clearTimeout(connectTimer)
      connectTimer = null

      if (!response.ok) {
        const raw = await response.text().catch(() => '')
        if (timeoutKind) throw timeoutError(timeoutKind)
        if (response.status === 404 && index < endpoints.length - 1) continue
        throw new Error(friendlyHttpError(response.status, raw))
      }

      armIdleTimer()
      const contentType = (response.headers.get('content-type') || '').toLowerCase()
      let content = ''
      let finishReason: string | undefined
      let aborted = false

      try {
        if (contentType.includes('application/json')) {
          const payload = await response.json()
          armIdleTimer()
          const extracted = extractNonStreamContent(protocol, payload)
          content = extracted.content
          finishReason = extracted.finishReason
          if (content) options.onDelta(content)
        } else {
          const { rawText } = await readSse(
            response,
            (data) => {
              const chunk = parseProtocolPayload(protocol, data)
              if (chunk.finishReason) finishReason = chunk.finishReason
              if (chunk.delta) {
                content += chunk.delta
                options.onDelta(chunk.delta)
              }
            },
            armIdleTimer
          )
          if (!content) {
            // 非流式 JSON 但 Content-Type 未声明：按完整响应回退解析
            const trimmed = rawText.trim()
            if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
              try {
                const extracted = extractNonStreamContent(protocol, JSON.parse(trimmed))
                if (extracted.content) {
                  content = extracted.content
                  finishReason = extracted.finishReason
                  options.onDelta(content)
                }
              } catch {
                // 无法解析为 JSON 则忽略，最终由下方统一报错
              }
            }
          }
        }
      } catch (error) {
        if (timeoutKind) throw timeoutError(timeoutKind)
        if (isAbortError(error, options.signal)) {
          return { content, aborted: true, endpoint, finishReason }
        }
        throw error
      }

      if (!content) {
        throw new Error('AI 接口未返回内容，请检查模型名称与接口地址。')
      }
      return { content, finishReason, aborted, endpoint }
    } finally {
      clearTimers()
      options.signal.removeEventListener('abort', abortByUser)
    }
  }

  const reason =
    lastNetworkError instanceof Error
      ? lastNetworkError.message
      : String(lastNetworkError || '网络错误')
  throw new Error(`无法连接 AI 接口（${reason}），请检查 Base URL 与网络。`)
}
