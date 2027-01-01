/**
 * 桌面端「重排服务」：内嵌本机中继 + 账号/配对 + 接单工作线程。
 *
 * - 默认本机中继模式（无需服务器）：在 userData/reflow-relay 启动中继，自动创建本机账号；
 *   安卓填桌面端展示的地址 + 配对码即可加入同一账号。
 * - 在设置里填写远程服务地址后切换为官方服务模式：不再启动本机中继，改为登录/注册官方账号。
 * - 工作线程每 2.5 秒向中继领取重排任务，在本地跑重排引擎并回传结果。
 *   未登录/未开启时不做任何事，不影响桌面端其它功能。
 */
import { app, ipcMain, shell } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { reflowPdf } from './engine'
import { startRelayServer, type RelayServerHandle } from './relayServer'
import { describeAiRuntime, runAiEnhance } from './aiEnhance'
import type {
  ReflowAiRuntimeConfig,
  ReflowDesktopState,
  ReflowDevice,
  ReflowJob,
  ReflowPairingCode,
  ReflowQuota,
  ReflowResult
} from '../../shared/reflowTypes'

type ServiceConfig = {
  /** 空 = 本机中继；非空 = 远程官方服务地址 */
  serverUrl: string
  token: string
  account: string
  displayName: string
  deviceId: string
  deviceName: string
  localAccount: { account: string; password: string } | null
  /** 渲染层同步过来的 AI 运行时配置（Codex/Claude CLI 或云端模型） */
  ai: ReflowAiRuntimeConfig | null
}

const DEFAULT_CONFIG: ServiceConfig = {
  serverUrl: '',
  token: '',
  account: '',
  displayName: '',
  deviceId: '',
  deviceName: '',
  localAccount: null,
  ai: null
}

let config: ServiceConfig = { ...DEFAULT_CONFIG }
let configPath = ''
let relay: RelayServerHandle | null = null
let pollTimer: NodeJS.Timeout | null = null
let polling = false
let workerBusy = false
let workerJobTitle = ''
let lastError = ''
let lastPollAt = ''
let quota: ReflowQuota | undefined
let freeGrant: number | undefined
let loggedIn = false
let serverUrls: string[] = []
let localPort = 0

function readConfig(): ServiceConfig {
  try {
    if (!existsSync(configPath)) return { ...DEFAULT_CONFIG }
    const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Partial<ServiceConfig>
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      localAccount:
        parsed.localAccount && typeof parsed.localAccount.account === 'string'
          ? { account: parsed.localAccount.account, password: String(parsed.localAccount.password ?? '') }
          : null,
      ai:
        parsed.ai &&
        typeof parsed.ai === 'object' &&
        (parsed.ai.runtime === 'codex' || parsed.ai.runtime === 'claude' || parsed.ai.runtime === 'builtin')
          ? {
              runtime: parsed.ai.runtime,
              model: typeof parsed.ai.model === 'string' ? parsed.ai.model : undefined,
              baseURL: typeof parsed.ai.baseURL === 'string' ? parsed.ai.baseURL : undefined,
              apiKey: typeof parsed.ai.apiKey === 'string' ? parsed.ai.apiKey : undefined
            }
          : null
    }
  } catch {
    return { ...DEFAULT_CONFIG }
  }
}

function saveConfig(): void {
  try {
    mkdirSync(join(configPath, '..'), { recursive: true })
    writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf8')
  } catch {
    // 忽略写入失败
  }
}

function baseUrl(): string {
  if (config.serverUrl) return config.serverUrl.replace(/\/+$/, '')
  return localPort ? `http://127.0.0.1:${localPort}` : ''
}

type ApiResult = { ok: boolean; status: number; data: Record<string, unknown> }

async function api(
  method: string,
  path: string,
  body?: unknown,
  options: { token?: string; base?: string; raw?: boolean } = {}
): Promise<ApiResult> {
  const base = (options.base ?? baseUrl()).replace(/\/+$/, '')
  if (!base) throw new Error('重排服务尚未就绪')
  const headers: Record<string, string> = {}
  const token = options.token ?? config.token
  if (token) headers.Authorization = `Bearer ${token}`
  let payload: BodyInit | undefined
  if (body instanceof Uint8Array) {
    headers['Content-Type'] = 'application/pdf'
    payload = body as unknown as BodyInit
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const response = await fetch(`${base}${path}`, { method, headers, body: payload })
  const text = await response.text()
  let data: Record<string, unknown> = {}
  try {
    const parsed = JSON.parse(text) as unknown
    if (parsed && typeof parsed === 'object') data = parsed as Record<string, unknown>
  } catch {
    data = { raw: text }
  }
  return { ok: response.ok, status: response.status, data }
}

function setQuotaFrom(data: Record<string, unknown>): void {
  const q = data.quota as ReflowQuota | undefined
  if (q && typeof q.balance === 'number') quota = q
  const grant = data.freeGrant
  if (typeof grant === 'number') freeGrant = grant
}

async function refreshMe(): Promise<boolean> {
  if (!config.token) {
    loggedIn = false
    return false
  }
  try {
    const res = await api('GET', '/api/me')
    if (!res.ok) {
      if (res.status === 401) {
        loggedIn = false
        return false
      }
      throw new Error(String(res.data.message ?? '获取账号信息失败'))
    }
    const account = res.data.account as { account?: string; name?: string } | undefined
    config.account = account?.account ?? config.account
    config.displayName = account?.name ?? config.displayName
    setQuotaFrom(res.data)
    loggedIn = true
    lastError = ''
    return true
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    loggedIn = false
    return false
  }
}

function deviceName(): string {
  if (!config.deviceName) config.deviceName = hostname() || '桌面端'
  return config.deviceName
}

async function ensureLocalAccount(): Promise<void> {
  if (!localPort) return
  const base = `http://127.0.0.1:${localPort}`
  // 先试已有 token
  if (config.token) {
    const me = await api('GET', '/api/me', undefined, { token: config.token, base }).catch(() => null)
    if (me?.ok) {
      config.account = (me.data.account as { account?: string })?.account ?? config.account
      config.displayName = (me.data.account as { name?: string })?.name ?? config.displayName
      setQuotaFrom(me.data)
      loggedIn = true
      lastError = ''
      return
    }
  }
  if (!config.localAccount) {
    const account = `local_${randomBytes(4).toString('hex')}`
    const password = randomBytes(12).toString('hex')
    const res = await api('POST', '/api/auth/register', { account, password, name: '本机账号' }, { base })
    if (!res.ok) throw new Error(String(res.data.message ?? '创建本机账号失败'))
    config.localAccount = { account, password }
    config.token = String(res.data.token ?? '')
    config.account = account
    config.displayName = '本机账号'
    setQuotaFrom(res.data)
    loggedIn = true
    lastError = ''
    saveConfig()
    return
  }
  const login = await api(
    'POST',
    '/api/auth/login',
    { account: config.localAccount.account, password: config.localAccount.password, deviceName: deviceName() },
    { base }
  )
  if (!login.ok) throw new Error(String(login.data.message ?? '登录本机账号失败'))
  config.token = String(login.data.token ?? '')
  config.deviceId = String(login.data.deviceId ?? config.deviceId ?? '')
  config.account = config.localAccount.account
  setQuotaFrom(login.data)
  loggedIn = true
  lastError = ''
  saveConfig()
}

async function startLocalRelay(): Promise<void> {
  if (relay) {
    localPort = relay.port
    serverUrls = relay.urls
    return
  }
  const dataDir = join(app.getPath('userData'), 'reflow-relay')
  relay = await startRelayServer({
    dataDir,
    katexDir: join(app.getAppPath(), 'node_modules', 'katex', 'dist'),
    log: (message) => console.log(message)
  })
  localPort = relay.port
  serverUrls = relay.urls
}

async function stopLocalRelay(): Promise<void> {
  if (!relay) return
  const handle = relay
  relay = null
  localPort = 0
  serverUrls = []
  try {
    await handle.close()
  } catch {
    // ignore
  }
}

async function applyMode(): Promise<void> {
  if (config.serverUrl) {
    await stopLocalRelay()
    await refreshMe()
  } else {
    await startLocalRelay()
    await ensureLocalAccount()
  }
}

function startPolling(): void {
  if (pollTimer) return
  pollTimer = setInterval(() => {
    void pollOnce()
  }, 2500)
  void pollOnce()
}


async function pollOnce(): Promise<void> {
  if (polling || workerBusy || !loggedIn || !baseUrl()) return
  polling = true
  try {
    const res = await api('POST', '/api/desktop/claim', { deviceId: config.deviceId || undefined })
    lastPollAt = new Date().toISOString()
    if (res.status === 401) {
      loggedIn = false
      return
    }
    if (!res.ok) return
    setQuotaFrom(res.data)
    const job = res.data.job as ReflowJob | null
    if (!job) return
    await runJob(job)
  } catch {
    // 网络抖动：下一轮继续
  } finally {
    polling = false
  }
}

async function runJob(job: ReflowJob): Promise<void> {
  workerBusy = true
  workerJobTitle = job.title || job.fileName || '未命名文档'
  try {
    const base = baseUrl()
    const headers: Record<string, string> = { Authorization: `Bearer ${config.token}` }
    const sourceRes = await fetch(`${base}/api/reflow/jobs/${job.id}/source`, { headers })
    if (!sourceRes.ok) throw new Error('无法下载任务文件')
    const data = new Uint8Array(await sourceRes.arrayBuffer())
    const assetsDir = join(app.getAppPath(), 'node_modules', 'pdfjs-dist')
    let result: ReflowResult = await reflowPdf({
      data,
      fileHash: job.fileHash,
      fileName: job.fileName,
      title: job.title,
      assetsDir
    })
    // AI 增强：手机端选了「AI 增强」时，用电脑上已登录的 Codex/Claude 或已配置的云端模型再整理一遍；
    // 失败则保留本地规则引擎的结果，不阻断任务。
    if (job.engine === 'ai') {
      if (config.ai) {
        try {
          result = await runAiEnhance(result, config.ai)
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          result = { ...result, engineLabel: `本地规则引擎（AI 增强失败，已回退：${message.slice(0, 80)}）` }
          lastError = `AI 增强失败，已回退本地：${message}`
        }
      } else {
        result = { ...result, engineLabel: '本地规则引擎（桌面端未配置 AI，已回退本地）' }
      }
    }
    const put = await api('PUT', `/api/reflow/jobs/${job.id}/result`, { result })
    if (!put.ok) throw new Error(String(put.data.message ?? '回传重排结果失败'))
    setQuotaFrom(put.data)
    lastError = ''
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    lastError = `重排失败：${message}`
    try {
      await api('POST', `/api/reflow/jobs/${job.id}/fail`, { error: message })
    } catch {
      // 失败上报失败时等待服务端超时回收
    }
  } finally {
    workerBusy = false
    workerJobTitle = ''
  }
}

export function getReflowState(): ReflowDesktopState {
  return {
    localServerRunning: Boolean(relay),
    localServerPort: localPort || undefined,
    serverUrls,
    serverUrl: baseUrl(),
    remote: Boolean(config.serverUrl),
    loggedIn,
    account: config.account || undefined,
    displayName: config.displayName || undefined,
    quota,
    deviceId: config.deviceId || undefined,
    deviceName: config.deviceName || undefined,
    freeGrant,
    localAccount: !config.serverUrl && Boolean(config.localAccount),
    lastError: lastError || undefined,
    lastPollAt: lastPollAt || undefined,
    workerBusy,
    workerJobTitle: workerJobTitle || undefined,
    aiRuntime: config.ai?.runtime,
    aiAvailable: Boolean(describeAiRuntime(config.ai)),
    aiSummary: describeAiRuntime(config.ai) || undefined
  }
}

function fail(error: unknown): never {
  throw new Error(error instanceof Error ? error.message : String(error))
}

export async function initReflowService(): Promise<void> {
  configPath = join(app.getPath('userData'), 'reflow-service.json')
  config = readConfig()
  try {
    await applyMode()
  } catch (error) {
    lastError = error instanceof Error ? error.message : String(error)
    console.error('[reflow] 初始化失败：', lastError)
  }
  startPolling()
}

export function registerReflowHandlers(): void {
  ipcMain.handle('reflow:get-state', () => getReflowState())

  // 渲染层同步「设置 → AI」里的对话运行时配置（Codex/Claude CLI 或内置云端模型），供接单时做 AI 增强
  ipcMain.handle('reflow:set-ai-config', (_event, payload: unknown) => {
    const raw = (payload ?? null) as Partial<ReflowAiRuntimeConfig> | null
    if (
      !raw ||
      typeof raw !== 'object' ||
      (raw.runtime !== 'codex' && raw.runtime !== 'claude' && raw.runtime !== 'builtin')
    ) {
      config.ai = null
    } else {
      config.ai = {
        runtime: raw.runtime,
        model: typeof raw.model === 'string' ? raw.model.trim() : undefined,
        baseURL: typeof raw.baseURL === 'string' ? raw.baseURL.trim() : undefined,
        apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : undefined
      }
    }
    saveConfig()
    return getReflowState()
  })

  ipcMain.handle('reflow:set-server-url', async (_event, url: unknown) => {
    const value = typeof url === 'string' ? url.trim().replace(/\/+$/, '') : ''
    if (value && !/^https?:\/\//i.test(value)) {
      throw new Error('服务地址需以 http:// 或 https:// 开头。')
    }
    if (value !== config.serverUrl) {
      config.serverUrl = value
      config.token = ''
      config.account = ''
      config.displayName = ''
      config.deviceId = ''
      loggedIn = false
      quota = undefined
      lastError = ''
      saveConfig()
      try {
        await applyMode()
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error)
      }
    }
    return getReflowState()
  })

  ipcMain.handle('reflow:register', async (_event, payload: unknown) => {
    const body = (payload ?? {}) as { account?: string; password?: string; name?: string }
    if (config.serverUrl) {
      const res = await api('POST', '/api/auth/register', {
        account: body.account,
        password: body.password,
        name: body.name
      })
      if (!res.ok) fail(res.data.message ?? '注册失败')
      config.token = String(res.data.token ?? '')
      config.account = String((res.data.account as { account?: string })?.account ?? '')
      config.displayName = String((res.data.account as { name?: string })?.name ?? '')
      setQuotaFrom(res.data)
      loggedIn = true
      lastError = ''
      saveConfig()
    }
    return getReflowState()
  })

  ipcMain.handle('reflow:login', async (_event, payload: unknown) => {
    const body = (payload ?? {}) as { account?: string; password?: string }
    if (config.serverUrl) {
      const res = await api('POST', '/api/auth/login', {
        account: body.account,
        password: body.password,
        deviceName: deviceName()
      })
      if (!res.ok) fail(res.data.message ?? '登录失败')
      config.token = String(res.data.token ?? '')
      config.deviceId = String(res.data.deviceId ?? config.deviceId ?? '')
      config.account = String((res.data.account as { account?: string })?.account ?? '')
      config.displayName = String((res.data.account as { name?: string })?.name ?? '')
      setQuotaFrom(res.data)
      loggedIn = true
      lastError = ''
      saveConfig()
    }
    return getReflowState()
  })

  ipcMain.handle('reflow:logout', async () => {
    if (config.serverUrl) {
      config.token = ''
      config.account = ''
      config.displayName = ''
      config.deviceId = ''
      loggedIn = false
      quota = undefined
      saveConfig()
    }
    return getReflowState()
  })

  ipcMain.handle('reflow:create-pairing-code', async (): Promise<ReflowPairingCode> => {
    const res = await api('POST', '/api/desktop/pairing-code', {
      deviceId: config.deviceId || undefined,
      deviceName: deviceName()
    })
    if (!res.ok) fail(res.data.message ?? '生成配对码失败')
    config.deviceId = String(res.data.deviceId ?? config.deviceId ?? '')
    saveConfig()
    return {
      code: String(res.data.code ?? ''),
      expiresAt: String(res.data.expiresAt ?? ''),
      serverUrls: config.serverUrl ? [config.serverUrl] : serverUrls,
      port: localPort || undefined
    }
  })

  ipcMain.handle('reflow:list-devices', async (): Promise<ReflowDevice[]> => {
    const res = await api('GET', '/api/devices')
    if (!res.ok) fail(res.data.message ?? '获取设备列表失败')
    return (res.data.devices as ReflowDevice[]) ?? []
  })

  ipcMain.handle('reflow:unbind-device', async (_event, id: unknown) => {
    const res = await api('DELETE', `/api/devices/${encodeURIComponent(String(id ?? ''))}`)
    if (!res.ok) fail(res.data.message ?? '解绑设备失败')
    return getReflowState()
  })

  ipcMain.handle('reflow:list-jobs', async (): Promise<ReflowJob[]> => {
    const res = await api('GET', '/api/reflow/jobs')
    if (!res.ok) fail(res.data.message ?? '获取任务列表失败')
    setQuotaFrom(res.data)
    return (res.data.jobs as ReflowJob[]) ?? []
  })

  ipcMain.handle('reflow:open-data-dir', async () => {
    const dir = join(app.getPath('userData'), 'reflow-relay')
    mkdirSync(dir, { recursive: true })
    await shell.openPath(dir)
    return dir
  })
}
