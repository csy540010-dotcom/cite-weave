/**
 * AI 助手主进程服务：把渲染端的对话请求转发给大模型，并以事件流形式回传增量文本。
 * 通道：
 * - invoke  'ai:chat-start'  { requestId, config, messages, temperature?, maxTokens? }
 * - invoke  'ai:chat-abort'  requestId
 * - event   'ai:chat-event'  { requestId, type: 'delta' | 'done' | 'error', ... }
 */
import { ipcMain, type WebContents } from 'electron'
import { chatMessageText, type AiChatStartPayload, type AiChatStreamEvent } from '../../shared/aiTypes'
import { streamChatCompletion } from './aiClient'

const activeRequests = new Map<string, AbortController>()

function emit(sender: WebContents, event: AiChatStreamEvent): void {
  if (!sender.isDestroyed()) sender.send('ai:chat-event', event)
}

async function runChat(sender: WebContents, payload: AiChatStartPayload): Promise<void> {
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId : ''
  if (!requestId) return
  const controller = new AbortController()
  activeRequests.get(requestId)?.abort()
  activeRequests.set(requestId, controller)
  const onDestroyed = () => controller.abort()
  try {
    sender.once('destroyed', onDestroyed)
  } catch {
    // 忽略已销毁的 sender
  }

  try {
    const config = payload?.config
    if (!config || typeof config !== 'object') throw new Error('AI 请求缺少配置。')
    const baseURL = typeof config.baseURL === 'string' ? config.baseURL.trim() : ''
    const model = typeof config.model === 'string' ? config.model.trim() : ''
    const apiKey = typeof config.apiKey === 'string' ? config.apiKey.trim() : ''
    if (!baseURL || !model) {
      throw new Error('尚未配置 AI 接口，请先在「设置 → AI 识别」填写 Base URL、API Key 与模型。')
    }
    const messages = Array.isArray(payload.messages)
      ? payload.messages.filter((message) => {
          if (
            !message ||
            (message.role !== 'system' &&
              message.role !== 'user' &&
              message.role !== 'assistant')
          ) {
            return false
          }
          return chatMessageText(message.content).length > 0
        })
      : []
    if (messages.length === 0) throw new Error('没有可发送给 AI 的消息。')

    const result = await streamChatCompletion({
      config: {
        baseURL,
        model,
        apiKey,
        provider: typeof config.provider === 'string' ? config.provider : undefined
      },
      messages,
      temperature:
        typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)
          ? payload.temperature
          : 0.3,
      maxTokens:
        typeof payload.maxTokens === 'number' && Number.isFinite(payload.maxTokens)
          ? payload.maxTokens
          : 2048,
      signal: controller.signal,
      onDelta: (delta) => emit(sender, { requestId, type: 'delta', delta })
    })
    emit(sender, {
      requestId,
      type: 'done',
      content: result.content,
      finishReason: result.finishReason,
      ...(result.aborted ? { aborted: true } : {})
    })
  } catch (error) {
    emit(sender, {
      requestId,
      type: 'error',
      message: error instanceof Error ? error.message : String(error)
    })
  } finally {
    try {
      sender.removeListener('destroyed', onDestroyed)
    } catch {
      // 忽略
    }
    if (activeRequests.get(requestId) === controller) activeRequests.delete(requestId)
  }
}

export function registerAiChatHandlers(): void {
  ipcMain.handle('ai:chat-start', (event, payload: AiChatStartPayload) => {
    // 不等待模型返回，结果通过 ai:chat-event 流式推送
    void runChat(event.sender, payload)
    return { started: true }
  })
  ipcMain.handle('ai:chat-abort', (_event, requestId: string) => {
    if (typeof requestId === 'string') activeRequests.get(requestId)?.abort()
    return { ok: true }
  })
}
