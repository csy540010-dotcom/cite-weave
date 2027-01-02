/**
 * AI助手会话本地存储：
 * - 历史对话列表（citeweave.ai.conversations.v2）：按 scope（文献 / 工作区）保存多条对话，
 *   自动按首条提问生成标题，旧版单会话数据（citeweave.ai.chats.v1）首次读取时自动迁移；
 * - AI 接口配置复用「设置 → AI 识别」保存的 citeweave.settings.ai。
 */
import type {
  AiChatConfig,
  AiLiteratureCandidate,
  ExternalAgentRuntimeId,
  ExternalAgentUsage,
  MineruConfig
} from '../../../shared/aiTypes'
import type { ReaderNote } from '../reading/readerNotes'

/** Agent 工具调用轨迹（附加在回答气泡内展示）。 */
export type AiToolTrace = {
  id: string
  name: string
  arguments: Record<string, unknown>
  status: 'pending' | 'awaiting-approval' | 'running' | 'done' | 'error' | 'denied'
  result?: string
  /** 写入类工具涉及的笔记 id（用于撤销与界面展示）。 */
  noteId?: string
  /** 写入类工具执行前的完整笔记快照，用于「撤销写入」。 */
  undoSnapshot?: ReaderNote[]
  /** 写入是否已被撤销。 */
  undone?: boolean
  /** AI 生成的模板草稿：用户确认后才写入模板库。 */
  templateProposal?: {
    name: string
    nodes: import('../reading/readerNotes').ReaderNoteTemplateNode[]
    description?: string
  }
  /** 模板草稿是否已被用户加入模板库。 */
  templateAdded?: boolean
  /** 联网找文献返回的候选（用于展示链接与导入按钮）。 */
  literature?: AiLiteratureCandidate[]
}

function sanitizeLiterature(value: unknown): AiLiteratureCandidate[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: AiLiteratureCandidate[] = []
  for (const entry of value) {
    if (out.length >= 10) break
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    const title = typeof raw.title === 'string' ? raw.title.trim() : ''
    if (!title) continue
    const authors = Array.isArray(raw.authors)
      ? raw.authors.filter((item): item is string => typeof item === 'string').slice(0, 10)
      : []
    const text = (key: string, limit: number) =>
      typeof raw[key] === 'string' && (raw[key] as string).trim()
        ? (raw[key] as string).slice(0, limit)
        : undefined
    const url = text('url', 500)
    const pdfUrl = text('pdfUrl', 500)
    const doi = text('doi', 120)
    const year = text('year', 12)
    const venue = text('venue', 200)
    const abstract = text('abstract', 700)
    const source = text('source', 40)
    out.push({
      title: title.slice(0, 240),
      authors,
      ...(year ? { year } : {}),
      ...(venue ? { venue } : {}),
      ...(doi ? { doi } : {}),
      ...(url ? { url } : {}),
      ...(typeof raw.citedByCount === 'number' && Number.isFinite(raw.citedByCount)
        ? { citedByCount: raw.citedByCount }
        : {}),
      ...(abstract ? { abstract } : {}),
      ...(source ? { source } : {}),
      ...(raw.isOpenAccess === true ? { isOpenAccess: true } : {}),
      ...(pdfUrl ? { pdfUrl } : {})
    })
  }
  return out.length > 0 ? out : undefined
}

function sanitizeUndoSnapshot(value: unknown): ReaderNote[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({ ...(item as unknown as ReaderNote) }))
}

/** assistant 回答的一个候选版本（重新生成 / 编辑重发时追加，可左右切换）。 */
export type AiMessageVersion = {
  id: string
  content: string
  createdAt: number
  /** 产生该版本的用户提问（多版本可能来自不同提问）。 */
  prompt?: string
  error?: string
  aborted?: boolean
  usage?: ExternalAgentUsage
  skill?: string
}

export type AiChatItem = {
  id: string
  role: 'user' | 'assistant'
  content: string
  createdAt: number
  /** 请求失败时的错误说明。 */
  error?: string
  /** 用户点击「停止」或中止时标记，界面显示「已停止生成」。 */
  aborted?: boolean
  /** Agent 模式下本轮使用的技能 id。 */
  skill?: string
  /** Agent 工具调用轨迹。 */
  tools?: AiToolTrace[]
  /** 联网找文献的候选卡片（预检索模式下附加在回答下方）。 */
  literature?: AiLiteratureCandidate[]
  /** 本模型调用消耗的 token 用量（Codex 由 app-server 回传）。 */
  usage?: ExternalAgentUsage
  /** 多版本回答；当长度 > 1 时界面显示 ‹ n/m › 切换。 */
  versions?: AiMessageVersion[]
  /** 当前激活版本下标（对应 versions）。 */
  versionIndex?: number
  /** 本条回答生成时实际使用的上下文级别（none 通用问答 / brief 仅摘要 / full 含正文与文献库）。 */
  contextLevel?: 'none' | 'brief' | 'full'
}

const CONVERSATIONS_KEY = 'citeweave.ai.conversations.v2'
const LEGACY_CHATS_KEY = 'citeweave.ai.chats.v1'
const AI_CONFIG_KEY = 'citeweave.settings.ai'
const MAX_MESSAGES_PER_CONVERSATION = 80
const MAX_CONVERSATIONS_PER_SCOPE = 30
const MAX_CONVERSATIONS_TOTAL = 80

/** 设置页保存 AI 配置后广播，已挂载的 AI助手 面板据此立即刷新「已配置」状态。 */
export const AI_CONFIG_CHANGED_EVENT = 'citeweave:ai-config-changed'

type StoredConversation = {
  id: string
  scope: string
  title: string
  /** 用户重命名过标题（后续不再被自动标题覆盖）。 */
  titleCustom?: boolean
  pinned?: boolean
  createdAt: number
  updatedAt: number
  messages: AiChatItem[]
}

type ConversationStore = {
  conversations: StoredConversation[]
  active: Record<string, string>
}

/** 历史对话列表项（按 scope 过滤，最近更新在前）。 */
export type AiConversationSummary = {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  messageCount: number
  preview: string
  pinned?: boolean
}

function sanitizeUsage(value: unknown): ExternalAgentUsage | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const raw = value as Record<string, unknown>
  const out: ExternalAgentUsage = {}
  const read = (key: keyof ExternalAgentUsage, field: string) => {
    const num = raw[field]
    if (typeof num === 'number' && Number.isFinite(num) && num >= 0) out[key] = num
  }
  read('inputTokens', 'inputTokens')
  read('outputTokens', 'outputTokens')
  read('totalTokens', 'totalTokens')
  read('cachedInputTokens', 'cachedInputTokens')
  read('reasoningOutputTokens', 'reasoningOutputTokens')
  return Object.keys(out).length > 0 ? out : undefined
}

function sanitizeVersions(value: unknown): AiMessageVersion[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: AiMessageVersion[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Partial<AiMessageVersion>
    if (typeof raw.content !== 'string' && typeof raw.error !== 'string') continue
    const usage = sanitizeUsage(raw.usage)
    out.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `v-${out.length}-${Date.now()}`,
      content: typeof raw.content === 'string' ? raw.content : '',
      createdAt: typeof raw.createdAt === 'number' ? raw.createdAt : Date.now(),
      ...(typeof raw.prompt === 'string' && raw.prompt ? { prompt: raw.prompt } : {}),
      ...(typeof raw.error === 'string' && raw.error ? { error: raw.error } : {}),
      ...(raw.aborted === true ? { aborted: true } : {}),
      ...(usage ? { usage } : {}),
      ...(typeof raw.skill === 'string' && raw.skill ? { skill: raw.skill } : {})
    })
    if (out.length >= 12) break
  }
  return out.length > 0 ? out : undefined
}

function sanitizeMessages(value: unknown): AiChatItem[] {
  if (!Array.isArray(value)) return []
  const out: AiChatItem[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Partial<AiChatItem>
    if (item.role !== 'user' && item.role !== 'assistant') continue
    if (typeof item.content !== 'string') continue
    const versions = sanitizeVersions(item.versions)
    if (
      item.role === 'assistant' &&
      !item.content.trim() &&
      !item.error &&
      !(versions && versions.some((version) => version.content.trim() || version.error))
    ) {
      continue
    }
    const usage = sanitizeUsage(item.usage)
    const literature = sanitizeLiterature(item.literature)
    const versionIndex =
      versions && versions.length > 0
        ? Math.min(versions.length - 1, Math.max(0, Math.floor(Number(item.versionIndex) || 0)))
        : undefined
    out.push({
      id: typeof item.id === 'string' && item.id ? item.id : `m-${out.length}-${Date.now()}`,
      role: item.role,
      content: item.content,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
      ...(typeof item.error === 'string' && item.error ? { error: item.error } : {}),
      ...(item.aborted === true ? { aborted: true } : {}),
      ...(typeof item.skill === 'string' && item.skill ? { skill: item.skill } : {}),
      ...(usage ? { usage } : {}),
      ...(literature ? { literature } : {}),
      ...(versions ? { versions } : {}),
      ...(versionIndex !== undefined ? { versionIndex } : {}),
      ...(item.contextLevel === 'none' || item.contextLevel === 'brief' || item.contextLevel === 'full'
        ? { contextLevel: item.contextLevel }
        : {}),
      ...(Array.isArray(item.tools) && item.tools.length > 0
        ? {
            tools: item.tools
              .filter((trace): trace is AiToolTrace => Boolean(trace) && typeof trace === 'object')
              .map((trace) => {
                const undoSnapshot = sanitizeUndoSnapshot(trace.undoSnapshot)
                const traceLiterature = sanitizeLiterature(trace.literature)
                return {
                  id: typeof trace.id === 'string' ? trace.id : `tool-${Date.now()}`,
                  name: typeof trace.name === 'string' ? trace.name : 'unknown',
                  arguments:
                    trace.arguments &&
                    typeof trace.arguments === 'object' &&
                    !Array.isArray(trace.arguments)
                      ? trace.arguments
                      : {},
                  status: trace.status,
                  ...(typeof trace.result === 'string' ? { result: trace.result } : {}),
                  ...(typeof trace.noteId === 'string' ? { noteId: trace.noteId } : {}),
                  ...(undoSnapshot !== undefined ? { undoSnapshot } : {}),
                  ...(trace.undone === true ? { undone: true } : {}),
                  ...(trace.templateProposal &&
                  typeof trace.templateProposal === 'object' &&
                  typeof (trace.templateProposal as { name?: unknown }).name === 'string' &&
                  Array.isArray((trace.templateProposal as { nodes?: unknown }).nodes)
                    ? { templateProposal: trace.templateProposal }
                    : {}),
                  ...(trace.templateAdded === true ? { templateAdded: true } : {}),
                  ...(traceLiterature ? { literature: traceLiterature } : {})
                }
              })
          }
        : {})
    })
    if (out.length >= MAX_MESSAGES_PER_CONVERSATION) break
  }
  return out
}

function makeConversationId(): string {
  return `conv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function deriveConversationTitle(messages: AiChatItem[]): string {
  const first = messages.find((item) => item.role === 'user' && item.content.trim())
  if (!first) return '新对话'
  const text = first.content.replace(/\s+/g, ' ').trim()
  return text.length > 28 ? `${text.slice(0, 28)}…` : text
}

function sanitizeStoredConversation(value: unknown): StoredConversation | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<StoredConversation>
  if (typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.scope !== 'string' || !raw.scope) return null
  const messages = sanitizeMessages(raw.messages)
  if (messages.length === 0) return null
  const updatedAt =
    typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt)
      ? raw.updatedAt
      : messages[messages.length - 1].createdAt
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
      ? raw.createdAt
      : messages[0].createdAt || updatedAt
  return {
    id: raw.id,
    scope: raw.scope,
    title:
      typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : deriveConversationTitle(messages),
    ...(raw.titleCustom === true ? { titleCustom: true } : {}),
    ...(raw.pinned === true ? { pinned: true } : {}),
    createdAt,
    updatedAt,
    messages
  }
}

/** 旧版按文献单会话结构（citeweave.ai.chats.v1）迁移为历史对话列表。 */
function migrateLegacyChats(store: ConversationStore): boolean {
  let raw: string | null = null
  try {
    raw = window.localStorage.getItem(LEGACY_CHATS_KEY)
  } catch {
    return false
  }
  if (!raw) return false
  let changed = false
  try {
    const parsed = JSON.parse(raw) as Record<string, { messages?: unknown; updatedAt?: unknown }>
    for (const [scope, entry] of Object.entries(parsed || {})) {
      const messages = sanitizeMessages(entry?.messages)
      if (!scope || messages.length === 0) continue
      const id = `conv-legacy-${scope.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}`
      if (store.conversations.some((conv) => conv.id === id)) continue
      const updatedAt =
        typeof entry?.updatedAt === 'number' && Number.isFinite(entry.updatedAt)
          ? entry.updatedAt
          : messages[messages.length - 1].createdAt
      store.conversations.push({
        id,
        scope,
        title: deriveConversationTitle(messages),
        createdAt: messages[0]?.createdAt || updatedAt,
        updatedAt,
        messages
      })
      if (!(scope in store.active)) store.active[scope] = id
      changed = true
    }
  } catch {
    // 旧数据损坏时直接丢弃
  }
  try {
    window.localStorage.removeItem(LEGACY_CHATS_KEY)
  } catch {
    // 忽略
  }
  return changed
}

function writeConvStore(store: ConversationStore): void {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      window.localStorage.setItem(CONVERSATIONS_KEY, JSON.stringify(store))
      return
    } catch {
      // 存储配额不足：丢弃最久未更新的非当前对话后重试
      const activeIds = new Set(Object.values(store.active).filter(Boolean))
      const candidates = store.conversations
        .filter((conv) => !activeIds.has(conv.id))
        .sort((a, b) => a.updatedAt - b.updatedAt)
      if (candidates.length === 0) return
      const drop = candidates[0]
      store.conversations = store.conversations.filter((conv) => conv.id !== drop.id)
      if (store.active[drop.scope] === drop.id) delete store.active[drop.scope]
    }
  }
}

function readConvStore(): ConversationStore {
  let store: ConversationStore | null = null
  try {
    const raw = window.localStorage.getItem(CONVERSATIONS_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as { conversations?: unknown; active?: unknown }
      const conversations: StoredConversation[] = []
      if (Array.isArray(parsed?.conversations)) {
        for (const entry of parsed.conversations) {
          const conv = sanitizeStoredConversation(entry)
          if (conv) conversations.push(conv)
        }
      }
      const active: Record<string, string> = {}
      if (parsed?.active && typeof parsed.active === 'object' && !Array.isArray(parsed.active)) {
        for (const [scope, id] of Object.entries(parsed.active as Record<string, unknown>)) {
          if (typeof id === 'string') active[scope] = id
        }
      }
      store = { conversations, active }
    }
  } catch {
    store = null
  }
  if (!store) store = { conversations: [], active: {} }
  if (migrateLegacyChats(store)) writeConvStore(store)
  return store
}

function pruneConversations(store: ConversationStore): void {
  const byScope = new Map<string, StoredConversation[]>()
  for (const conv of store.conversations) {
    const list = byScope.get(conv.scope) || []
    list.push(conv)
    byScope.set(conv.scope, list)
  }
  const keep = new Set<string>()
  for (const [scope, list] of byScope) {
    list.sort((a, b) => b.updatedAt - a.updatedAt)
    const activeId = store.active[scope]
    for (let i = 0; i < list.length; i++) {
      if (i < MAX_CONVERSATIONS_PER_SCOPE || (activeId && list[i].id === activeId)) {
        keep.add(list[i].id)
      }
    }
  }
  const activeIds = new Set(Object.values(store.active).filter(Boolean))
  const sorted = store.conversations
    .filter((conv) => keep.has(conv.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  let remaining = sorted.length
  for (let i = sorted.length - 1; i >= 0 && remaining > MAX_CONVERSATIONS_TOTAL; i--) {
    const conv = sorted[i]
    if (activeIds.has(conv.id)) continue
    keep.delete(conv.id)
    remaining--
  }
  store.conversations = store.conversations.filter((conv) => keep.has(conv.id))
  for (const [scope, id] of Object.entries(store.active)) {
    if (!id) continue
    if (!store.conversations.some((conv) => conv.id === id && conv.scope === scope)) {
      delete store.active[scope]
    }
  }
}

function resolveActiveId(store: ConversationStore, scope: string): string | null {
  const activeId = store.active[scope]
  if (activeId === '') return null
  const scoped = store.conversations.filter((conv) => conv.scope === scope)
  if (activeId && scoped.some((conv) => conv.id === activeId)) return activeId
  if (scoped.length === 0) return null
  scoped.sort((a, b) => b.updatedAt - a.updatedAt)
  return scoped[0].id
}

/** 当前 scope（文献 / 工作区）下的历史对话列表，最近更新在前。 */
export function listConversations(scope: string): AiConversationSummary[] {
  if (!scope) return []
  const store = readConvStore()
  return store.conversations
    .filter((conv) => conv.scope === scope)
    .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
    .map((conv) => {
      const last = [...conv.messages].reverse().find((item) => item.content.trim())
      return {
        id: conv.id,
        title: conv.title || deriveConversationTitle(conv.messages),
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
        messageCount: conv.messages.length,
        preview: last ? last.content.replace(/\s+/g, ' ').trim().slice(0, 60) : '',
        ...(conv.pinned === true ? { pinned: true } : {})
      }
    })
}

/** 当前激活对话 id；用户点「新对话」后为 null（直到发出第一条消息）。 */
export function getActiveConversationId(scope: string): string | null {
  if (!scope) return null
  return resolveActiveId(readConvStore(), scope)
}

export function setActiveConversation(scope: string, id: string | null): void {
  if (!scope) return
  const store = readConvStore()
  store.active[scope] = id ?? ''
  writeConvStore(store)
}

export function loadConversationById(scope: string, id: string): AiChatItem[] {
  if (!scope || !id) return []
  const store = readConvStore()
  const conv = store.conversations.find((item) => item.id === id && item.scope === scope)
  return conv ? sanitizeMessages(conv.messages) : []
}

/** 写入指定对话（id 为空时新建），自动生成标题并设为当前激活对话；返回实际对话 id。 */
export function saveConversationById(
  scope: string,
  id: string | null,
  messages: AiChatItem[]
): string | null {
  if (!scope || messages.length === 0) return id
  const store = readConvStore()
  const now = Date.now()
  let conv = id
    ? store.conversations.find((item) => item.id === id && item.scope === scope)
    : undefined
  if (!conv) {
    const freshId = id && !store.conversations.some((item) => item.id === id) ? id : makeConversationId()
    conv = {
      id: freshId,
      scope,
      title: '',
      createdAt: messages[0]?.createdAt || now,
      updatedAt: now,
      messages: []
    }
    store.conversations.push(conv)
  }
  const trimmed = messages.slice(-MAX_MESSAGES_PER_CONVERSATION)
  conv.messages = trimmed
  conv.updatedAt = now
  if (!conv.titleCustom && (!conv.title || conv.title === '新对话')) {
    conv.title = deriveConversationTitle(trimmed)
  }
  store.active[scope] = conv.id
  pruneConversations(store)
  writeConvStore(store)
  return conv.id
}

/** 删除一条历史对话；若删除的是当前激活对话，返回接替的对话 id（没有则为 null）。 */
export function deleteConversation(scope: string, id: string): string | null {
  if (!scope || !id) return getActiveConversationId(scope)
  const store = readConvStore()
  const wasActive = store.active[scope] === id || resolveActiveId(store, scope) === id
  store.conversations = store.conversations.filter(
    (conv) => !(conv.id === id && conv.scope === scope)
  )
  if (wasActive) store.active[scope] = ''
  const nextActive = resolveActiveId(store, scope)
  if (wasActive) store.active[scope] = nextActive ?? ''
  writeConvStore(store)
  return nextActive
}

/** 兼容旧调用：读取当前激活对话的消息。 */
export function loadConversation(scope: string): AiChatItem[] {
  const id = getActiveConversationId(scope)
  return id ? loadConversationById(scope, id) : []
}

/** 兼容旧调用：写入当前激活对话。 */
export function saveConversation(scope: string, messages: AiChatItem[]): void {
  const id = getActiveConversationId(scope)
  saveConversationById(scope, id, messages)
}

/** 兼容旧调用：清空该 scope 下的所有历史对话。 */
export function clearConversation(scope: string): void {
  if (!scope) return
  const store = readConvStore()
  store.conversations = store.conversations.filter((conv) => conv.scope !== scope)
  store.active[scope] = ''
  writeConvStore(store)
}

/** 重命名历史对话（保留用户自定义标题，不再被自动标题覆盖）。 */
export function renameConversation(scope: string, id: string, title: string): boolean {
  const nextTitle = (title || '').replace(/\s+/g, ' ').trim().slice(0, 60)
  if (!scope || !id || !nextTitle) return false
  const store = readConvStore()
  const conv = store.conversations.find((item) => item.id === id && item.scope === scope)
  if (!conv) return false
  conv.title = nextTitle
  conv.titleCustom = true
  writeConvStore(store)
  return true
}

/** 置顶 / 取消置顶历史对话。 */
export function setConversationPinned(scope: string, id: string, pinned: boolean): boolean {
  if (!scope || !id) return false
  const store = readConvStore()
  const conv = store.conversations.find((item) => item.id === id && item.scope === scope)
  if (!conv) return false
  if (pinned) conv.pinned = true
  else delete conv.pinned
  writeConvStore(store)
  return true
}

/** 把历史对话导出为 Markdown 文本（包含所有回答版本，标注当前版本）。 */
export function exportConversationMarkdown(scope: string, id: string): string {
  const store = readConvStore()
  const conv = store.conversations.find((item) => item.id === id && item.scope === scope)
  if (!conv) return ''
  const lines: string[] = [
    `# ${conv.title || deriveConversationTitle(conv.messages)}`,
    '',
    `> 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}`,
    ''
  ]
  for (const item of conv.messages) {
    if (item.role === 'user') {
      lines.push('## 用户', '', item.content.trim(), '')
      continue
    }
    lines.push('## AI 助手', '')
    const list = item.versions && item.versions.length > 0 ? item.versions : null
    if (list) {
      const active = typeof item.versionIndex === 'number' ? item.versionIndex : list.length - 1
      list.forEach((version, index) => {
        lines.push(`### 版本 ${index + 1}${index === active ? '（当前）' : ''}`, '')
        if (version.prompt) lines.push(`> 提问：${version.prompt}`, '')
        lines.push(version.content.trim() || '（无内容）', '')
        if (version.error) lines.push(`> 错误：${version.error}`, '')
      })
    } else {
      lines.push(item.content.trim() || '（无内容）', '')
      if (item.error) lines.push(`> 错误：${item.error}`, '')
    }
  }
  return lines.join('\n').trimEnd() + '\n'
}

/** 本机 / 内网地址允许免密（如 Ollama、本地 vLLM），公网服务必须填写 API Key。 */
function isLocalBaseURL(baseURL: string): boolean {
  try {
    const normalized = baseURL.includes('://') ? baseURL : `http://${baseURL}`
    const host = new URL(normalized).hostname.toLowerCase()
    if (!host) return false
    if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0') {
      return true
    }
    if (host.endsWith('.local') || host.endsWith('.lan')) return true
    if (/^10\./.test(host) || /^192\.168\./.test(host)) return true
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true
    return false
  } catch {
    return false
  }
}

/** 读取「设置 → AI 识别」保存的接口配置；requirement：baseURL + model，公网服务还需 API Key。 */
export function readAiChatConfig(): (AiChatConfig & { provider?: string }) | undefined {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    if (!raw) return undefined
    const parsed = JSON.parse(raw) as {
      provider?: string
      baseURL?: string
      apiKey?: string
      model?: string
    }
    const baseURL = typeof parsed.baseURL === 'string' ? parsed.baseURL.trim() : ''
    const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : ''
    const model = typeof parsed.model === 'string' ? parsed.model.trim() : ''
    if (!baseURL || !model) return undefined
    if (!apiKey && !isLocalBaseURL(baseURL)) return undefined
    return {
      baseURL,
      apiKey,
      model,
      ...(typeof parsed.provider === 'string' && parsed.provider
        ? { provider: parsed.provider }
        : {})
    }
  } catch {
    return undefined
  }
}

/** 供各 AI 功能（摘要 / 翻译 / 元数据识别 / 助手）共用的接口配置。 */
export type RuntimeAiEndpoint = {
  baseURL: string
  apiKey: string
  model: string
  /** codex / claude 表示经本机 CLI 完成请求，baseURL / apiKey 可留空（Gemini 运行时暂只用于对话，不影响这些能力）。 */
  runtime?: 'codex' | 'claude'
}

/**
 * 按当前「对话运行时」读取 AI 接口配置：
 * - Codex / Claude CLI：无需 baseURL 与 API Key，model 为可选的 CLI 模型覆盖；
 * - 内置模型：需要 baseURL + model（公网服务还需 API Key，本地/内网可免密）。
 */
export function readRuntimeAiConfig(): RuntimeAiEndpoint | null {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    const parsed = raw
      ? (JSON.parse(raw) as {
          baseURL?: string
          apiKey?: string
          model?: string
          agentRuntime?: string
          agentModel?: string
        })
      : {}
    const runtime =
      parsed.agentRuntime === 'codex' || parsed.agentRuntime === 'claude'
        ? parsed.agentRuntime
        : 'builtin'
    if (runtime !== 'builtin') {
      return {
        baseURL: '',
        apiKey: '',
        model: typeof parsed.agentModel === 'string' ? parsed.agentModel.trim() : '',
        runtime
      }
    }
    const baseURL = typeof parsed.baseURL === 'string' ? parsed.baseURL.trim() : ''
    const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : ''
    const model = typeof parsed.model === 'string' ? parsed.model.trim() : ''
    if (!baseURL || !model) return null
    if (!apiKey && !isLocalBaseURL(baseURL)) return null
    return { baseURL, apiKey, model }
  } catch {
    return null
  }
}

/** 只切换对话运行时（不改动其余 AI 配置），并广播让面板即时刷新。 */
export function writeAgentRuntime(runtime: 'builtin' | ExternalAgentRuntimeId): void {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    const parsed: Record<string, unknown> = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    window.localStorage.setItem(
      AI_CONFIG_KEY,
      JSON.stringify({ ...(parsed && typeof parsed === 'object' ? parsed : {}), agentRuntime: runtime })
    )
    window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT))
  } catch {
    // 存储不可用时静默
  }
}

/** 读取 MinerU 解析配置（与 AI 接口配置同存于 citeweave.settings.ai，但仅描述 MinerU 本身）。 */
export function readMineruConfig(): MineruConfig {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    if (!raw) return { enabled: false, mode: 'local' }
    const parsed = JSON.parse(raw) as { mineru?: Partial<MineruConfig> }
    const mineru = parsed?.mineru
    if (!mineru || typeof mineru !== 'object') return { enabled: false, mode: 'local' }
    return {
      enabled: mineru.enabled === true,
      mode: mineru.mode === 'cloud' ? 'cloud' : 'local',
      ...(typeof mineru.apiKey === 'string' && mineru.apiKey ? { apiKey: mineru.apiKey } : {}),
      ...(typeof mineru.baseURL === 'string' && mineru.baseURL ? { baseURL: mineru.baseURL } : {}),
      ...(mineru.backend === 'vlm' || mineru.backend === 'hybrid' || mineru.backend === 'pipeline'
        ? { backend: mineru.backend }
        : {})
    }
  } catch {
    return { enabled: false, mode: 'local' }
  }
}

/** 读取当前对话运行时：默认内置模型，可选 Codex CLI / Claude Code CLI。 */
export function readAgentRuntime(): 'builtin' | ExternalAgentRuntimeId {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    if (!raw) return 'builtin'
    const parsed = JSON.parse(raw) as { agentRuntime?: string }
    return parsed?.agentRuntime === 'codex' ||
      parsed?.agentRuntime === 'claude' ||
      parsed?.agentRuntime === 'gemini'
      ? parsed.agentRuntime
      : 'builtin'
  } catch {
    return 'builtin'
  }
}

/** 读取 CLI 运行时指定的模型；留空表示使用 CLI 自身默认模型。 */
export function readAgentModel(): string {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    const parsed = raw ? (JSON.parse(raw) as { agentModel?: string }) : null
    return typeof parsed?.agentModel === 'string' ? parsed.agentModel.trim() : ''
  } catch {
    return ''
  }
}

/** 选择 CLI 运行时模型（空串表示使用 CLI 默认模型），并广播让面板即时刷新。 */
export function writeAgentModel(model: string): void {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    const parsed: Record<string, unknown> = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    window.localStorage.setItem(
      AI_CONFIG_KEY,
      JSON.stringify({ ...(parsed && typeof parsed === 'object' ? parsed : {}), agentModel: model.trim() })
    )
    window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT))
  } catch {
    // 存储不可用时静默
  }
}

/** 切换内置模型（修改设置页保存的 model 字段），并广播让面板即时刷新。 */
export function writeChatModel(model: string): void {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    const parsed: Record<string, unknown> = raw ? (JSON.parse(raw) as Record<string, unknown>) : {}
    window.localStorage.setItem(
      AI_CONFIG_KEY,
      JSON.stringify({ ...(parsed && typeof parsed === 'object' ? parsed : {}), model: model.trim() })
    )
    window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT))
  } catch {
    // 存储不可用时静默
  }
}

/** 读取用户自定义提示词，追加到助手系统提示词末尾。 */
export function readCustomPrompt(): string {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    const parsed = raw ? (JSON.parse(raw) as { customPrompt?: string }) : null
    return typeof parsed?.customPrompt === 'string' ? parsed.customPrompt : ''
  } catch {
    return ''
  }
}

/** 保存用户自定义提示词，保留同一份 AI 配置里的其它字段。 */
export function writeCustomPrompt(value: string): void {
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    const parsed: Record<string, unknown> = raw
      ? (JSON.parse(raw) as Record<string, unknown>)
      : {}
    window.localStorage.setItem(AI_CONFIG_KEY, JSON.stringify({ ...parsed, customPrompt: value }))
  } catch {
    // 存储不可用时保持静默，不打断对话
  }
}
