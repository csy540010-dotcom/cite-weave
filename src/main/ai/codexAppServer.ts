/**
 * Codex CLI 常驻 app-server 客户端：
 * - 复用同一个 `codex app-server` 进程，预热空线程（thread/start），用户发送时直接开回合，
 *   避免每次请求重新启动 CLI（约节省 5–8 秒冷启动）；
 * - 通过 `item/agentMessage/delta` 做 token 级流式输出，`thread/tokenUsage/updated`
 *   回传本轮 token 用量，`turn/completed` 结束；
 * - 带 threadKey 的连续对话复用同一个常驻线程，后续只发 deltaPrompt（不重传系统提示与历史）；
 *   不带 threadKey（重新生成 / 其它运行场景）仍用一次性临时线程 + 完整提示词；
 * - 任何初始化/建线程失败都回调 fallback，由调用方回退到 `codex exec`。
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import type {
  ExternalAgentEvent,
  ExternalAgentStartPayload,
  ExternalAgentToolResult,
  ExternalAgentToolSpec,
  ExternalAgentUsage,
  RuntimeQuotaInfo,
  RuntimeQuotaWindow
} from '../../shared/aiTypes'
import { cliChildEnv, currentCliProxy } from './cliEnv'
import { codexConfigOverrideArgs, tuningKey } from './aiTuning'
import { shellCommand } from './cliLocate'
import {
  readCodexQuota,
  setCodexQuotaRefresher,
  setLiveRuntimeQuota
} from './runtimeInfo'

const IS_WIN = process.platform === 'win32'
const TURN_TIMEOUT_MS = 180000

type RpcMessage = {
  id?: number | string
  method?: string
  params?: any
  result?: any
  error?: { code?: number; message?: string }
}

type Pending = { resolve: (value: any) => void; reject: (error: Error) => void }

type ActiveTurn = {
  requestId: string
  sender: WebContents
  threadId: string
  turnId: string | null
  content: string
  lastAgentText: string
  usage?: ExternalAgentUsage
  aborted: boolean
  settled: boolean
  timeout: NodeJS.Timeout | null
  onDestroyed?: () => void
  /** 本回合中等待渲染端执行并回传结果的工具调用 id */
  callIds: Set<string>
}

type PendingToolCall = {
  rpcId: number | string
  turn: ActiveTurn
}

/** 复用的 Codex 常驻线程记录（同一段对话连续提问时只发增量，不重传系统提示与历史）。 */
type PersistentThread = {
  threadId: string
  /** 创建线程时注册的工具集指纹；不一致时不能复用。 */
  toolSpecsKey: string
  lastUsed: number
  /** 线程累计 token 用量（用于把 total 换算成本回合增量）。 */
  usageTotal?: ExternalAgentUsage
}

/** 最多保留的常驻线程数（超出按最久未用淘汰）。 */
const MAX_PERSISTENT_THREADS = 8

type ServerState = {
  bin: string
  /** 启动该进程时使用的系统代理地址（用于系统代理切换后自动重启进程） */
  proxyUrl: string | null
  /** 启动时使用的额度调节（服务档位 / 推理强度），变化后需重启进程才能生效 */
  tuningKey: string
  child: ChildProcess
  workDir: string
  buffer: string
  stderr: string
  nextId: number
  pending: Map<number, Pending>
  pendingTools: Map<string, PendingToolCall>
  ready: boolean
  failed: boolean
  closing: boolean
  initialized: Promise<void>
  rejectInit: (error: Error) => void
  settleInit: () => void
  standby: { key: string; promise: Promise<string | null> } | null
  /** 最近一次回合注册的动态工具定义，用于下一回合预热线程 */
  lastToolSpecs: ExternalAgentToolSpec[]
  turnsByThread: Map<string, ActiveTurn>
  turnsById: Map<string, ActiveTurn>
  /** threadKey → 常驻线程（复用线程时保留上下文，不重传历史）。 */
  persistentThreads: Map<string, PersistentThread>
  /** threadId → 常驻线程（按线程查工具指纹与累计用量）。 */
  persistentByThreadId: Map<string, PersistentThread>
}

let state: ServerState | null = null

function codexError(message: string): Error {
  return new Error(message)
}

function sendRaw(s: ServerState, message: unknown): boolean {
  if (s.failed || s.closing) return false
  try {
    const stdin = s.child.stdin
    if (!stdin || stdin.destroyed || !stdin.writable) return false
    stdin.write(`${JSON.stringify(message)}\n`)
    return true
  } catch {
    return false
  }
}

function rpc(s: ServerState, method: string, params?: unknown, timeoutMs = 20000): Promise<any> {
  return new Promise((resolve, reject) => {
    if (s.failed || s.closing) {
      reject(codexError('Codex app-server 已退出'))
      return
    }
    const id = s.nextId++
    const timer = setTimeout(() => {
      s.pending.delete(id)
      reject(codexError(`Codex app-server 请求超时：${method}`))
    }, timeoutMs)
    s.pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      reject: (error) => {
        clearTimeout(timer)
        reject(error)
      }
    })
    const ok = sendRaw(s, {
      jsonrpc: '2.0',
      id,
      method,
      ...(params === undefined ? {} : { params })
    })
    if (!ok) {
      s.pending.delete(id)
      clearTimeout(timer)
      reject(codexError('无法写入 Codex app-server'))
    }
  })
}

function notify(s: ServerState, method: string, params?: unknown): void {
  sendRaw(s, { jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) })
}

function emitTurn(turn: ActiveTurn, event: ExternalAgentEvent): void {
  if (!turn.sender.isDestroyed()) turn.sender.send('ai:external-agent-event', event)
}

function readUsageFields(source: any): ExternalAgentUsage | undefined {
  if (!source || typeof source !== 'object') return undefined
  const num = (value: unknown): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined
  const usage: ExternalAgentUsage = {}
  const input = num(source.inputTokens)
  const output = num(source.outputTokens)
  const total = num(source.totalTokens)
  const cached = num(source.cachedInputTokens)
  const reasoning = num(source.reasoningOutputTokens)
  if (input !== undefined) usage.inputTokens = input
  if (output !== undefined) usage.outputTokens = output
  if (total !== undefined) usage.totalTokens = total
  if (cached !== undefined) usage.cachedInputTokens = cached
  if (reasoning !== undefined) usage.reasoningOutputTokens = reasoning
  return Object.keys(usage).length > 0 ? usage : undefined
}

/**
 * 把 tokenUsage 换算成本回合用量：
 * - 新线程（临时线程）：total 即本回合累计；
 * - 复用线程：total 是整个线程累计，需要减去基准 usageBase 得到本回合增量。
 */
function mapUsage(raw: any, usageBase?: ExternalAgentUsage): ExternalAgentUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const hasTotal = Boolean(raw.total && typeof raw.total === 'object')
  const source = hasTotal ? raw.total : raw.last
  const usage = readUsageFields(source)
  if (!usage) return undefined
  if (!usageBase || !hasTotal) return usage
  const diff: ExternalAgentUsage = {}
  const keys: Array<keyof ExternalAgentUsage> = [
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'cachedInputTokens',
    'reasoningOutputTokens'
  ]
  for (const key of keys) {
    const current = usage[key]
    if (current === undefined) continue
    const base = usageBase[key] || 0
    diff[key] = Math.max(0, current - base)
  }
  return Object.keys(diff).length > 0 ? diff : undefined
}

function addUsage(
  current: ExternalAgentUsage | undefined,
  delta: ExternalAgentUsage | undefined
): ExternalAgentUsage | undefined {
  if (!delta) return current
  if (!current) return { ...delta }
  const next: ExternalAgentUsage = { ...current }
  const keys: Array<keyof ExternalAgentUsage> = [
    'inputTokens',
    'outputTokens',
    'totalTokens',
    'cachedInputTokens',
    'reasoningOutputTokens'
  ]
  for (const key of keys) {
    const value = delta[key]
    if (value === undefined) continue
    next[key] = (next[key] || 0) + value
  }
  return next
}

function applyRateLimits(raw: any): void {
  if (!raw || typeof raw !== 'object') return
  const mapWindow = (window: any): RuntimeQuotaWindow | undefined => {
    if (!window || typeof window !== 'object') return undefined
    const used = Number(window.usedPercent ?? window.used_percent)
    const minutes = Number(window.windowDurationMins ?? window.window_minutes)
    if (!Number.isFinite(used) || !Number.isFinite(minutes) || minutes <= 0) return undefined
    const resets = Number(window.resetsAt ?? window.resets_at)
    const resetsAt =
      Number.isFinite(resets) && resets > 0 ? (resets < 1e12 ? resets * 1000 : resets) : undefined
    return {
      usedPercent: Math.max(0, Math.min(100, used)),
      windowMinutes: minutes,
      ...(resetsAt ? { resetsAt } : {})
    }
  }
  const primary = mapWindow(raw.primary)
  const secondary = mapWindow(raw.secondary)
  if (!primary && !secondary) return
  const creditsRaw = raw.credits
  const credits =
    creditsRaw && typeof creditsRaw === 'object'
      ? {
          hasCredits: Boolean(creditsRaw.hasCredits ?? creditsRaw.has_credits),
          unlimited: Boolean(creditsRaw.unlimited),
          ...(creditsRaw.balance !== undefined ? { balance: String(creditsRaw.balance) } : {})
        }
      : undefined
  setLiveRuntimeQuota({
    runtime: 'codex',
    available: true,
    ...(primary ? { primary } : {}),
    ...(secondary ? { secondary } : {}),
    ...(credits ? { credits } : {}),
    capturedAt: Date.now()
  })
}

/** 向常驻 app-server 主动读取最新额度并推送给界面（回合结束后 / 打开面板时调用）。 */
async function refreshQuotaFromServer(s: ServerState): Promise<RuntimeQuotaInfo | null> {
  if (!s || !s.ready || s.failed || s.closing) return null
  try {
    const result = await rpc(s, 'account/rateLimits/read', {}, 6000)
    applyRateLimits(result?.rateLimits)
    return readCodexQuota()
  } catch {
    return null
  }
}

setCodexQuotaRefresher(async () => {
  const s = state
  return s ? refreshQuotaFromServer(s) : null
})

function describeFailure(s: ServerState, fallback: string): string {
  const detail = s.stderr.trim().split(/\r?\n/).slice(-2).join(' ').slice(0, 240)
  return detail ? `${fallback}：${detail}` : fallback
}

function toolSpecsKey(specs: ExternalAgentToolSpec[] | undefined): string {
  if (!specs || specs.length === 0) return ''
  return specs
    .map((spec) => `${spec.name}:${spec.description}:${JSON.stringify(spec.inputSchema)}`)
    .join('\u0001')
}

/** 回复 app-server 的 `item/tool/call` 请求（成功或失败）。 */
function respondToolCall(
  s: ServerState,
  rpcId: number | string,
  ok: boolean,
  text: string
): void {
  sendRaw(s, {
    jsonrpc: '2.0',
    id: rpcId,
    result: {
      contentItems: [{ type: 'inputText', text: text || (ok ? '完成' : '工具执行失败') }],
      success: ok
    }
  })
}

/** 结束回合并清理其挂起的工具调用（避免 app-server 一直等待响应）。 */
function failTurnTools(s: ServerState, turn: ActiveTurn, reason: string): void {
  for (const callId of turn.callIds) {
    const pending = s.pendingTools.get(callId)
    if (!pending) continue
    s.pendingTools.delete(callId)
    respondToolCall(s, pending.rpcId, false, reason)
  }
  turn.callIds.clear()
}

/** 渲染端执行完工具后回传结果；返回是否匹配到挂起请求。 */
export function resolveCodexToolCall(payload: ExternalAgentToolResult): boolean {
  const s = state
  if (!s || !payload || typeof payload.callId !== 'string') return false
  const pending = s.pendingTools.get(payload.callId)
  if (!pending) return false
  s.pendingTools.delete(payload.callId)
  pending.turn.callIds.delete(payload.callId)
  if (s.failed || s.closing) return false
  respondToolCall(s, pending.rpcId, Boolean(payload.ok), String(payload.text || ''))
  return true
}

function finishTurn(
  s: ServerState,
  turn: ActiveTurn,
  outcome: { aborted?: boolean; error?: string }
): void {
  if (turn.settled) return
  turn.settled = true
  if (turn.timeout) clearTimeout(turn.timeout)
  if (turn.onDestroyed) {
    try {
      turn.sender.removeListener('destroyed', turn.onDestroyed)
    } catch {
      // 忽略
    }
  }
  failTurnTools(s, turn, outcome.aborted ? '用户已停止生成' : '回合已结束')
  s.turnsByThread.delete(turn.threadId)
  if (turn.turnId) s.turnsById.delete(turn.turnId)
  if (outcome.error) {
    emitTurn(turn, { requestId: turn.requestId, type: 'error', message: outcome.error })
  } else {
    const content = turn.lastAgentText || turn.content
    emitTurn(turn, {
      requestId: turn.requestId,
      type: 'done',
      content,
      ...(outcome.aborted ? { aborted: true } : {}),
      ...(turn.usage ? { usage: turn.usage } : {})
    })
  }
  if (!s.closing && !s.failed) {
    ensureStandby(s)
    // 回合结束后立刻拉取最新额度并推给界面，避免额度显示停留在回合开始前
    void refreshQuotaFromServer(s)
  }
}

function handleServerDown(s: ServerState, reason: string): void {
  if (s.failed) return
  s.failed = true
  if (state === s) state = null
  s.rejectInit(codexError(reason))
  for (const pending of s.pending.values()) pending.reject(codexError(reason))
  s.pending.clear()
  for (const turn of [...s.turnsByThread.values()]) {
    if (turn.aborted) finishTurn(s, turn, { aborted: true })
    else finishTurn(s, turn, { error: describeFailure(s, reason) })
  }
  s.pendingTools.clear()
}

function handleMessage(s: ServerState, message: RpcMessage): void {
  if (
    typeof message.id === 'number' &&
    (message.result !== undefined || message.error !== undefined)
  ) {
    const pending = s.pending.get(message.id)
    if (!pending) return
    s.pending.delete(message.id)
    if (message.error) {
      pending.reject(codexError(message.error.message || 'Codex app-server 返回错误'))
    } else {
      pending.resolve(message.result)
    }
    return
  }
  const method = message.method
  if (!method) return
  const params = message.params && typeof message.params === 'object' ? message.params : {}
  if (method === 'item/tool/call') {
    const rpcId = message.id
    const threadId = typeof params.threadId === 'string' ? params.threadId : ''
    const turn = s.turnsByThread.get(threadId)
    const tool = typeof params.tool === 'string' ? params.tool.trim() : ''
    const rawArgs = params.arguments
    const args =
      rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
        ? (rawArgs as Record<string, unknown>)
        : {}
    const callId =
      typeof params.callId === 'string' && params.callId.trim() ? params.callId.trim() : ''
    if (rpcId === undefined || !turn || turn.settled || !tool || !callId) {
      if (rpcId !== undefined) {
        respondToolCall(s, rpcId, false, '工具调用无法执行：回合已结束或参数无效')
      }
      return
    }
    turn.callIds.add(callId)
    s.pendingTools.set(callId, { rpcId, turn })
    emitTurn(turn, { requestId: turn.requestId, type: 'tool-call', callId, tool, arguments: args })
    return
  }
  if (method === 'item/agentMessage/delta') {
    const turn = s.turnsByThread.get(String(params.threadId || ''))
    if (!turn || turn.settled) return
    const delta = typeof params.delta === 'string' ? params.delta : ''
    if (!delta) return
    turn.content += delta
    emitTurn(turn, { requestId: turn.requestId, type: 'delta', delta })
    return
  }
  if (method === 'item/completed') {
    const turn = s.turnsByThread.get(String(params.threadId || ''))
    const item = params.item
    if (turn && item?.type === 'agentMessage' && typeof item.text === 'string' && item.text.trim()) {
      turn.lastAgentText = item.text
    }
    return
  }
  if (method === 'thread/tokenUsage/updated') {
    const threadId = String(params.threadId || '')
    const turn = s.turnsByThread.get(threadId)
    if (turn) {
      const entry = s.persistentByThreadId.get(threadId)
      if (entry) {
        // 复用线程：total 是线程累计，换算成本回合增量并累加（一个回合可能有多次模型调用）
        const delta = mapUsage(params.tokenUsage, entry.usageTotal)
        if (delta) turn.usage = addUsage(turn.usage, delta)
        if (params.tokenUsage?.total) {
          const snapshot = readUsageFields(params.tokenUsage.total)
          if (snapshot) entry.usageTotal = snapshot
        }
      } else {
        const usage = mapUsage(params.tokenUsage)
        if (usage) turn.usage = usage
      }
    }
    return
  }
  if (method === 'account/rateLimits/updated') {
    applyRateLimits(params.rateLimits)
    return
  }
  if (method === 'turn/started') {
    const turn = s.turnsByThread.get(String(params.threadId || ''))
    const turnId = typeof params.turn?.id === 'string' ? params.turn.id : ''
    if (turn && turnId) {
      turn.turnId = turnId
      s.turnsById.set(turnId, turn)
      if (turn.aborted) void interruptTurn(s, turn)
    }
    return
  }
  if (method === 'turn/completed') {
    const turn = s.turnsByThread.get(String(params.threadId || ''))
    if (!turn || turn.settled) return
    const turnInfo = params.turn && typeof params.turn === 'object' ? params.turn : {}
    const status = typeof turnInfo.status === 'string' ? turnInfo.status : ''
    if (turn.aborted || status === 'interrupted') {
      finishTurn(s, turn, { aborted: true })
      return
    }
    if (status === 'failed' || turnInfo.error) {
      const message =
        typeof turnInfo.error?.message === 'string' && turnInfo.error.message.trim()
          ? turnInfo.error.message.trim()
          : `Codex 回合失败（${status || '未知状态'}）`
      finishTurn(s, turn, { error: message })
      return
    }
    const content = turn.lastAgentText || turn.content
    if (!content.trim()) {
      finishTurn(s, turn, { error: 'Codex 未返回内容' })
      return
    }
    finishTurn(s, turn, { aborted: false })
    return
  }
  if (method === 'error') {
    const info = params.error || params
    const text = typeof info?.message === 'string' ? info.message.trim() : ''
    const willRetry = Boolean(params.willRetry ?? info?.willRetry)
    if (text && !willRetry) {
      for (const turn of s.turnsByThread.values()) {
        if (!turn.settled) turn.lastAgentText = turn.lastAgentText || ''
      }
      s.stderr = `${s.stderr}\n${text}`.slice(-2000)
    }
  }
}

function attachServer(
  bin: string,
  child: ChildProcess,
  workDir: string,
  key: string
): ServerState {
  let settleInit: () => void = () => {}
  let rejectInit: (error: Error) => void = () => {}
  const initialized = new Promise<void>((resolve, reject) => {
    settleInit = resolve
    rejectInit = reject
  })
  // 防止未处理的 rejection（调用方通常已 await；这里兜底避免进程崩溃）
  initialized.catch(() => {})

  const s: ServerState = {
    bin,
    proxyUrl: currentCliProxy(),
    tuningKey: key,
    child,
    workDir,
    buffer: '',
    stderr: '',
    nextId: 1,
    pending: new Map(),
    pendingTools: new Map(),
    ready: false,
    failed: false,
    closing: false,
    initialized,
    rejectInit: (error) => rejectInit(error),
    settleInit: () => settleInit(),
    standby: null,
    lastToolSpecs: [],
    turnsByThread: new Map(),
    turnsById: new Map(),
    persistentThreads: new Map(),
    persistentByThreadId: new Map()
  }

  child.stdout?.on('data', (chunk: Buffer) => {
    s.buffer += chunk.toString('utf8')
    let index = s.buffer.indexOf('\n')
    while (index >= 0) {
      const line = s.buffer.slice(0, index).trim()
      s.buffer = s.buffer.slice(index + 1)
      index = s.buffer.indexOf('\n')
      if (!line) continue
      let message: RpcMessage
      try {
        message = JSON.parse(line) as RpcMessage
      } catch {
        continue
      }
      try {
        handleMessage(s, message)
      } catch (error) {
        console.warn('[CiteWeave AI] 处理 Codex app-server 消息失败', error)
      }
    }
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    s.stderr = `${s.stderr}${chunk.toString('utf8')}`.slice(-2000)
  })
  child.on('error', (error) => {
    handleServerDown(s, `Codex app-server 启动失败：${error.message}`)
  })
  child.on('exit', (code, signal) => {
    if (s.closing) return
    handleServerDown(
      s,
      `Codex app-server 已退出（${code !== null ? `退出码 ${code}` : signal || '未知原因'}）`
    )
  })

  // 握手：initialize → initialized 通知
  void (async () => {
    try {
      await rpc(
        s,
        'initialize',
        {
          clientInfo: { name: 'citeweave', title: 'CiteWeave', version: '1.0.0' },
          capabilities: { experimentalApi: true, requestAttestation: false }
        },
        15000
      )
      notify(s, 'initialized')
      if (s.failed) {
        s.rejectInit(codexError('Codex app-server 初始化中断'))
        return
      }
      s.ready = true
      s.settleInit()
      // 连接就绪后立即读取一次额度，界面打开即可看到最新值
      void refreshQuotaFromServer(s)
    } catch (error) {
      s.rejectInit(error instanceof Error ? error : codexError(String(error)))
    }
  })()

  return s
}

async function ensureServer(bin: string): Promise<ServerState> {
  const proxyUrl = currentCliProxy()
  const key = tuningKey()
  if (state && state.bin === bin && !state.failed && !state.closing) {
    if (state.proxyUrl !== proxyUrl || state.tuningKey !== key) {
      // 系统代理或额度调节变了（例如关闭 Fast / 改推理强度）：旧进程参数已固定，重启才能生效
      closeServer(state)
    } else {
      if (state.ready) return state
      await state.initialized
      if (state.ready) return state
      throw codexError('Codex app-server 尚未就绪')
    }
  }
  if (state) closeServer(state)
  const workDir = mkdtempSync(join(tmpdir(), 'citeweave-codex-'))
  // -c 覆盖：关闭/开启 Fast（service_tier）与推理强度（model_reasoning_effort）
  const child = spawn(
    shellCommand(bin),
    ['app-server', '--listen', 'stdio://', ...codexConfigOverrideArgs()],
    {
      cwd: workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: IS_WIN,
      env: { ...cliChildEnv(), RUST_LOG: process.env.RUST_LOG || 'error' }
    }
  )
  const server = attachServer(bin, child, workDir, key)
  state = server
  try {
    await server.initialized
  } catch (error) {
    handleServerDown(
      server,
      `Codex app-server 初始化失败：${error instanceof Error ? error.message : String(error)}`
    )
    throw error
  }
  if (!server.ready) throw codexError('Codex app-server 尚未就绪')
  return server
}

function closeServer(s: ServerState): void {
  s.closing = true
  if (state === s) state = null
  for (const pending of s.pending.values()) pending.reject(codexError('Codex app-server 已关闭'))
  s.pending.clear()
  s.pendingTools.clear()
  try {
    s.child.kill()
  } catch {
    // 忽略
  }
}

async function createThread(
  s: ServerState,
  toolSpecs: ExternalAgentToolSpec[] = [],
  ephemeral = true
): Promise<string> {
  const result = await rpc(
    s,
    'thread/start',
    {
      cwd: s.workDir,
      approvalPolicy: 'never',
      sandbox: 'read-only',
      ...(ephemeral ? { ephemeral: true } : {}),
      ...(toolSpecs.length > 0 ? { dynamicTools: toolSpecs } : {})
    },
    20000
  )
  const threadId = typeof result?.thread?.id === 'string' ? result.thread.id : ''
  if (!threadId) throw codexError('Codex 未返回会话 id')
  return threadId
}

/** 淘汰最久未用的常驻线程（正在运行的线程不淘汰）。 */
function prunePersistentThreads(s: ServerState): void {
  if (s.persistentThreads.size <= MAX_PERSISTENT_THREADS) return
  const candidates = [...s.persistentThreads.entries()]
    .filter(([, entry]) => !s.turnsByThread.has(entry.threadId))
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  while (s.persistentThreads.size > MAX_PERSISTENT_THREADS && candidates.length > 0) {
    const [key, entry] = candidates.shift() as [string, PersistentThread]
    s.persistentThreads.delete(key)
    s.persistentByThreadId.delete(entry.threadId)
  }
}

/** 为一个对话线程键新建常驻线程（不设 ephemeral，线程在本进程生命周期内保留上下文）。 */
async function createPersistentThread(
  s: ServerState,
  threadKey: string,
  toolSpecs: ExternalAgentToolSpec[],
  specsKey: string
): Promise<string> {
  const threadId = await createThread(s, toolSpecs, false)
  const entry: PersistentThread = {
    threadId,
    toolSpecsKey: specsKey,
    lastUsed: Date.now()
  }
  s.persistentThreads.set(threadKey, entry)
  s.persistentByThreadId.set(threadId, entry)
  prunePersistentThreads(s)
  return threadId
}

/** 预热一个备用线程；用户发送时可直接复用，隐藏 thread/start 耗时。 */
function ensureStandby(s: ServerState, toolSpecs?: ExternalAgentToolSpec[]): void {
  if (s.closing || s.failed || !s.ready) return
  const specs = toolSpecs ?? s.lastToolSpecs
  const key = toolSpecsKey(specs)
  if (s.standby && s.standby.key === key) return
  s.standby = {
    key,
    promise: createThread(s, specs).catch(() => null)
  }
}

async function claimThread(
  s: ServerState,
  toolSpecs?: ExternalAgentToolSpec[]
): Promise<string> {
  const specs = toolSpecs ?? []
  s.lastToolSpecs = specs
  const key = toolSpecsKey(specs)
  const standby = s.standby
  if (standby && standby.key === key) {
    s.standby = null
    const threadId = await standby.promise
    if (threadId) {
      ensureStandby(s, specs)
      return threadId
    }
  }
  const threadId = await createThread(s, specs)
  ensureStandby(s, specs)
  return threadId
}

async function interruptTurn(s: ServerState, turn: ActiveTurn): Promise<void> {
  if (!turn.turnId || s.failed || s.closing) return
  try {
    await rpc(s, 'turn/interrupt', { threadId: turn.threadId, turnId: turn.turnId }, 6000)
  } catch {
    // 中断失败时交由超时兜底
  }
}

/** 预热 Codex app-server（后台进行，不影响其它功能）。 */
export function prewarmCodexAppServer(
  bin: string,
  toolSpecs?: ExternalAgentToolSpec[]
): void {
  void (async () => {
    try {
      const s = await ensureServer(bin)
      ensureStandby(s, Array.isArray(toolSpecs) ? toolSpecs : s.lastToolSpecs)
    } catch (error) {
      console.warn(
        '[CiteWeave AI] Codex app-server 预热失败，将回退到 codex exec：',
        error instanceof Error ? error.message : String(error)
      )
    }
  })()
}

/** 中止某个正在运行的 app-server 回合；返回是否由 app-server 接管。 */
export function abortCodexAppServerTurn(requestId: string): boolean {
  const s = state
  if (!s) return false
  let target: ActiveTurn | undefined
  for (const turn of s.turnsByThread.values()) {
    if (turn.requestId === requestId) {
      target = turn
      break
    }
  }
  if (!target) return false
  target.aborted = true
  void interruptTurn(s, target)
  const pendingTurn = target
  setTimeout(() => {
    if (!pendingTurn.settled) finishTurn(s, pendingTurn, { aborted: true })
  }, 2500)
  return true
}

export type CodexAppServerTurnOptions = {
  bin: string
  sender: WebContents
  payload: ExternalAgentStartPayload
  /** app-server 不可用时回退到 codex exec。 */
  fallback: () => void
}

/** 在指定线程上开始一个回合；返回回合 id（没有则视为异步处理）。 */
async function startCodexTurn(
  s: ServerState,
  turn: ActiveTurn,
  inputText: string,
  model?: string
): Promise<void> {
  const response = await rpc(
    s,
    'turn/start',
    {
      threadId: turn.threadId,
      input: [{ type: 'text', text: inputText, text_elements: [] }],
      ...(typeof model === 'string' && model.trim() ? { model: model.trim() } : {})
    },
    20000
  )
  const turnId = typeof response?.turn?.id === 'string' ? response.turn.id : ''
  if (turnId) {
    turn.turnId = turnId
    s.turnsById.set(turnId, turn)
    if (turn.aborted) void interruptTurn(s, turn)
  }
}

/**
 * 用 app-server 执行一个对话回合；失败且尚未产生内容时回退到 exec。
 * - 带 threadKey：同一对话复用常驻线程，复用成功时只发送 deltaPrompt；线程失效时自动新建线程并用完整 prompt 重试一次；
 * - 不带 threadKey：沿用一次性临时线程 + 完整 prompt。
 */
export function runCodexAppServerTurn(options: CodexAppServerTurnOptions): void {
  const { bin, sender, payload, fallback } = options
  const requestId = payload.requestId
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : ''
  const threadKey =
    typeof payload.threadKey === 'string' && payload.threadKey.trim()
      ? payload.threadKey.trim()
      : ''
  const deltaPrompt =
    typeof payload.deltaPrompt === 'string' && payload.deltaPrompt.trim()
      ? payload.deltaPrompt
      : ''
  const toolSpecs = Array.isArray(payload.toolSpecs) ? payload.toolSpecs : []
  const specsKey = toolSpecsKey(toolSpecs)

  void (async () => {
    let s: ServerState
    let threadId = ''
    let reuseThread = false
    try {
      s = await ensureServer(bin)
      if (threadKey) {
        const existing = s.persistentThreads.get(threadKey)
        if (
          existing &&
          existing.toolSpecsKey === specsKey &&
          !s.turnsByThread.has(existing.threadId)
        ) {
          threadId = existing.threadId
          existing.lastUsed = Date.now()
          reuseThread = true
        } else {
          if (existing) {
            s.persistentThreads.delete(threadKey)
            s.persistentByThreadId.delete(existing.threadId)
          }
          threadId = await createPersistentThread(s, threadKey, toolSpecs, specsKey)
        }
      } else {
        threadId = await claimThread(s, toolSpecs)
      }
    } catch (error) {
      console.warn(
        '[CiteWeave AI] Codex app-server 不可用，回退 codex exec：',
        error instanceof Error ? error.message : String(error)
      )
      fallback()
      return
    }

    const turn: ActiveTurn = {
      requestId,
      sender,
      threadId,
      turnId: null,
      content: '',
      lastAgentText: '',
      aborted: false,
      settled: false,
      timeout: null,
      callIds: new Set()
    }
    const registerTurn = (id: string): void => {
      turn.threadId = id
      s.turnsByThread.set(id, turn)
    }
    registerTurn(threadId)
    turn.onDestroyed = () => {
      turn.aborted = true
      void interruptTurn(s, turn)
      setTimeout(() => {
        if (!turn.settled) finishTurn(s, turn, { aborted: true })
      }, 2500)
    }
    try {
      sender.once('destroyed', turn.onDestroyed)
    } catch {
      // 忽略
    }
    turn.timeout = setTimeout(() => {
      if (turn.settled) return
      turn.aborted = true
      void interruptTurn(s, turn)
      finishTurn(s, turn, { error: 'Codex 响应超时，请重试或换用更快的模型' })
    }, TURN_TIMEOUT_MS)

    try {
      await startCodexTurn(
        s,
        turn,
        reuseThread && deltaPrompt ? deltaPrompt : prompt,
        payload.model
      )
      return
    } catch (error) {
      s.turnsByThread.delete(turn.threadId)
      // 复用线程可能已在 Codex 侧失效（被压缩 / 回收）：丢弃它，新建线程用完整提示词重试一次
      if (reuseThread && threadKey) {
        s.persistentByThreadId.delete(threadId)
        const record = s.persistentThreads.get(threadKey)
        if (record && record.threadId === threadId) s.persistentThreads.delete(threadKey)
        try {
          const freshId = await createPersistentThread(s, threadKey, toolSpecs, specsKey)
          registerTurn(freshId)
          await startCodexTurn(s, turn, prompt, payload.model)
          return
        } catch (retryError) {
          s.turnsByThread.delete(turn.threadId)
          s.persistentThreads.delete(threadKey)
          s.persistentByThreadId.delete(turn.threadId)
          console.warn(
            '[CiteWeave AI] Codex 复用线程失败且新建线程重试失败，回退 codex exec：',
            retryError instanceof Error ? retryError.message : String(retryError)
          )
        }
      } else {
        // 回合尚未启动：交给 exec 回退
        console.warn(
          '[CiteWeave AI] Codex app-server 启动回合失败，回退 codex exec：',
          error instanceof Error ? error.message : String(error)
        )
      }
      if (turn.timeout) clearTimeout(turn.timeout)
      if (turn.onDestroyed) {
        try {
          sender.removeListener('destroyed', turn.onDestroyed)
        } catch {
          // 忽略
        }
      }
      fallback()
    }
  })()
}

/** 应用退出时关闭常驻进程。 */
export function stopCodexAppServer(): void {
  if (state) closeServer(state)
}
