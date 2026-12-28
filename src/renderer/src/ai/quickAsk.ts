/**
 * 划词 / 截图「问 AI」轻量通道：
 * - PdfReader 的选区浮框 / 截图浮框把问题投递到总线（requestQuickAsk）；
 * - 已经挂载的 AiAssistantPanel 按文献 scope 认领请求，复用面板自己的发送、检索、
 *   上下文与流式回答链路，保证右侧栏与原地浮框看到的是同一条问答；
 * - 面板把对应助手消息的实时状态（生成中 / 完成 / 出错）发回总线，浮框据此渲染答案。
 * 全部状态只在渲染进程内存中流转，不落盘。
 */

export type QuickAskImage = { name: string; dataUrl: string }

export type QuickAskRequest = {
  id: number
  /** 与 AiAssistantPanel 的 scope 对齐：阅读器内为 paper.recordId，工作区为 'workspace'。 */
  scope: string
  text: string
  images?: QuickAskImage[]
}

export type QuickAskPhase = 'sending' | 'streaming' | 'done' | 'error'

export type QuickAskUpdate = {
  id: number
  scope: string
  phase: QuickAskPhase
  /** 用户提问（浮框展示 / 复制用，面板首次投递时写入）。 */
  question: string
  answer: string
  error?: string
  startedAt: number
}

type Deliverer = {
  scope: string
  /** 返回 true 表示已认领（不再排队）；false 表示面板正忙，稍后重试。 */
  deliver: (request: QuickAskRequest) => boolean
}

let sequence = 0
const pending: QuickAskRequest[] = []
const deliverers = new Set<Deliverer>()
const updates = new Map<number, QuickAskUpdate>()
const updateListeners = new Set<(update: QuickAskUpdate) => void>()

function notifyUpdate(update: QuickAskUpdate): void {
  for (const listener of Array.from(updateListeners)) {
    try {
      listener(update)
    } catch {
      /* 单个订阅者异常不影响其它订阅者 */
    }
  }
}

export function getQuickAskUpdate(id: number): QuickAskUpdate | null {
  return updates.get(id) ?? null
}

export function publishQuickAskUpdate(update: QuickAskUpdate): void {
  updates.set(update.id, update)
  // 仅保留最近 40 条，避免长时间会话无限增长
  if (updates.size > 40) {
    const stale = Array.from(updates.keys()).slice(0, updates.size - 40)
    for (const key of stale) {
      const entry = updates.get(key)
      if (entry && entry.phase !== 'sending' && entry.phase !== 'streaming') updates.delete(key)
    }
  }
  notifyUpdate(update)
}

/** 合并式更新：面板只需回传变化的 phase / answer / error。 */
export function patchQuickAskUpdate(
  id: number,
  patch: Partial<Pick<QuickAskUpdate, 'phase' | 'answer' | 'error'>>
): QuickAskUpdate | null {
  const current = updates.get(id)
  if (!current) return null
  const next: QuickAskUpdate = {
    ...current,
    ...patch,
    ...(patch.error === undefined && patch.phase !== 'error' ? { error: undefined } : {})
  }
  publishQuickAskUpdate(next)
  return next
}

export function subscribeQuickAskUpdate(
  id: number,
  listener: (update: QuickAskUpdate) => void
): () => void {
  const entry = (update: QuickAskUpdate) => {
    if (update.id === id) listener(update)
  }
  updateListeners.add(entry)
  const current = updates.get(id)
  if (current) listener(current)
  return () => {
    updateListeners.delete(entry)
  }
}

/** 投递一条提问（返回请求 id，用于订阅流式答案）。 */
export function requestQuickAsk(input: {
  scope: string
  text: string
  images?: QuickAskImage[]
}): number {
  const id = ++sequence
  const request: QuickAskRequest = {
    id,
    scope: input.scope,
    text: input.text,
    ...(input.images && input.images.length > 0 ? { images: input.images } : {})
  }
  updates.set(id, {
    id,
    scope: input.scope,
    phase: 'sending',
    question: input.text,
    answer: '',
    startedAt: Date.now()
  })
  pending.push(request)
  flushQuickAsk()
  return id
}

/** 面板挂载 / 空闲时调用：把排队中的请求交给同 scope 且空闲的面板认领。 */
export function flushQuickAsk(): void {
  if (pending.length === 0 || deliverers.size === 0) return
  for (let index = 0; index < pending.length; index++) {
    const request = pending[index]
    let accepted = false
    for (const entry of Array.from(deliverers)) {
      if (entry.scope !== request.scope) continue
      try {
        accepted = entry.deliver(request) === true
      } catch {
        accepted = false
      }
      if (accepted) break
    }
    if (accepted) {
      pending.splice(index, 1)
      index--
    }
  }
}

export function subscribeQuickAsk(scope: string, deliver: Deliverer['deliver']): () => void {
  const entry: Deliverer = { scope, deliver }
  deliverers.add(entry)
  flushQuickAsk()
  return () => {
    deliverers.delete(entry)
  }
}
