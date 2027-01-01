import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  SyncConfig,
  SyncDownloadResult,
  SyncState,
  SyncStatus,
  SyncTestResult,
  SyncUploadResult
} from '../../shared/syncTypes'

/** 坚果云 WebDAV 默认入口。坚果云密码必须填写「应用密码」，不是登录密码。 */
const NUTSTORE_URL = 'https://dav.jianguoyun.com/dav/'
const DEFAULT_REMOTE_DIR = 'CiteWeave'
const REMOTE_FILE_NAME = 'citeweave-sync.json'

const CONFIG_PATH = join(app.getPath('userData'), 'sync-config.json')
const STATE_PATH = join(app.getPath('userData'), 'sync-state.json')

const DEFAULT_CONFIG: SyncConfig = {
  enabled: false,
  provider: 'nutstore',
  url: NUTSTORE_URL,
  username: '',
  password: '',
  remoteDir: DEFAULT_REMOTE_DIR
}

/** 上传包结构：把渲染层收集的 localStorage 键值快照打包成一个 JSON 文件。 */
type SyncPayload = {
  app: 'CiteWeave'
  version: number
  exportedAt: string
  entries: Record<string, string>
}

function readJson<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown
    if (!parsed || typeof parsed !== 'object') return fallback
    return { ...fallback, ...(parsed as object) } as T
  } catch {
    return fallback
  }
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
}

/** 远程目录留空时统一用默认 CiteWeave，保证电脑端与安卓端读写同一个文件。 */
function normalizeRemoteDir(value: unknown): string {
  const dir = typeof value === 'string' ? value.trim().replace(/^\/+|\/+$/g, '') : ''
  return dir || DEFAULT_REMOTE_DIR
}

function getConfig(): SyncConfig {
  const stored = readJson<SyncConfig>(CONFIG_PATH, DEFAULT_CONFIG)
  return { ...stored, remoteDir: normalizeRemoteDir(stored.remoteDir) }
}

function saveConfig(config: SyncConfig): SyncConfig {
  if (!config || typeof config !== 'object') throw new Error('同步配置为空。')
  const normalized: SyncConfig = {
    enabled: Boolean(config.enabled),
    provider: config.provider === 'custom' ? 'custom' : 'nutstore',
    url: typeof config.url === 'string' ? config.url.trim() : '',
    username: typeof config.username === 'string' ? config.username.trim() : '',
    password: typeof config.password === 'string' ? config.password : '',
    remoteDir: normalizeRemoteDir(config.remoteDir)
  }
  writeJson(CONFIG_PATH, normalized)
  return normalized
}

function getState(): SyncState {
  return readJson<SyncState>(STATE_PATH, {})
}

function recordError(message: string): void {
  const state = getState()
  state.lastError = message
  writeJson(STATE_PATH, state)
}

function recordSuccess(
  field: 'lastUploadAt' | 'lastDownloadAt',
  timestamp: string
): void {
  const state = getState()
  state[field] = timestamp
  state.lastSyncAt = timestamp
  state.lastError = undefined
  writeJson(STATE_PATH, state)
}

function getStatus(): SyncStatus {
  const config = getConfig()
  const state = getState()
  return {
    configured: Boolean(config.url && config.username && config.password),
    enabled: config.enabled,
    provider: config.provider,
    remoteDir: config.remoteDir,
    ...state
  }
}

function normalizeBaseUrl(url: string): string {
  const value = typeof url === 'string' ? url.trim() : ''
  if (!value) throw new Error('请先填写 WebDAV 服务地址。')
  if (!/^https?:\/\//i.test(value)) throw new Error('服务地址必须以 http:// 或 https:// 开头。')
  return `${value.replace(/\/+$/, '')}/`
}

function remoteDirSegments(remoteDir: string): string[] {
  return remoteDir
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
}

function assertCredentials(config: SyncConfig): void {
  if (!config.username || !config.password) {
    throw new Error('请先填写用户名和密码（坚果云需使用应用密码）。')
  }
}

function basicAuth(config: SyncConfig): string {
  const token = Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64')
  return `Basic ${token}`
}

/** 统一发起 WebDAV 请求，所有请求都带 Basic Auth。 */
async function davRequest(
  method: string,
  url: string,
  config: SyncConfig,
  headers: Record<string, string> = {},
  body?: string
): Promise<Response> {
  return fetch(url, {
    method,
    headers: {
      Authorization: basicAuth(config),
      ...headers
    },
    body
  })
}

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>'

/** PROPFIND 探测服务是否可用；401/403 明确提示凭据错误。 */
async function testConnection(input?: SyncConfig): Promise<SyncTestResult> {
  const config = input && typeof input === 'object' ? input : getConfig()
  if (!config.url || !config.username || !config.password) {
    return { ok: false, message: '请先填写服务地址、用户名和密码。' }
  }
  try {
    const base = normalizeBaseUrl(config.url)
    const response = await davRequest(
      'PROPFIND',
      base,
      config,
      { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      PROPFIND_BODY
    )
    if (response.ok || response.status === 207) {
      return { ok: true, message: '连接成功', httpStatus: response.status }
    }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: '用户名或应用密码错误', httpStatus: response.status }
    }
    return { ok: false, message: `连接失败（HTTP ${response.status}）`, httpStatus: response.status }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '网络连接失败，请检查服务地址。'
    }
  }
}

/** 逐级 MKCOL 创建远端目录；已存在（405/207）视为成功。 */
async function ensureRemoteDir(config: SyncConfig, base: string, segments: string[]): Promise<string> {
  let current = base
  for (const segment of segments) {
    current += `${encodeURIComponent(segment)}/`
    const response = await davRequest('MKCOL', current, config)
    if (response.ok || response.status === 405 || response.status === 207) continue
    throw new Error(`创建远端目录失败（HTTP ${response.status}）：${segment}`)
  }
  return current
}

function buildDirUrl(base: string, segments: string[]): string {
  return `${base}${segments.map((segment) => encodeURIComponent(segment)).join('/')}${
    segments.length ? '/' : ''
  }`
}

async function upload(entries: Record<string, string>): Promise<SyncUploadResult> {
  const config = getConfig()
  try {
    assertCredentials(config)
    const base = normalizeBaseUrl(config.url)
    const segments = remoteDirSegments(config.remoteDir)
    const dirUrl = await ensureRemoteDir(config, base, segments)
    const exportedAt = new Date().toISOString()
    const payload: SyncPayload = {
      app: 'CiteWeave',
      version: 1,
      exportedAt,
      entries
    }
    const body = JSON.stringify(payload)
    const response = await davRequest(
      'PUT',
      `${dirUrl}${REMOTE_FILE_NAME}`,
      config,
      { 'Content-Type': 'application/json; charset=utf-8' },
      body
    )
    if (!response.ok && response.status !== 201 && response.status !== 204) {
      throw new Error(`上传失败（HTTP ${response.status}）`)
    }
    recordSuccess('lastUploadAt', exportedAt)
    return {
      ok: true,
      message: '上传成功',
      uploadedAt: exportedAt,
      bytes: Buffer.byteLength(body, 'utf8')
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    recordError(message)
    return { ok: false, message, error: message }
  }
}

async function download(): Promise<SyncDownloadResult> {
  const config = getConfig()
  try {
    assertCredentials(config)
    const base = normalizeBaseUrl(config.url)
    const dirUrl = buildDirUrl(base, remoteDirSegments(config.remoteDir))
    const response = await davRequest('GET', `${dirUrl}${REMOTE_FILE_NAME}`, config)
    if (response.status === 404) {
      return { ok: false, message: '远端暂无同步文件', data: null, error: '远端暂无同步文件' }
    }
    if (!response.ok) throw new Error(`下载失败（HTTP ${response.status}）`)

    const parsed = JSON.parse(await response.text()) as { entries?: unknown }
    if (!parsed || typeof parsed !== 'object' || !parsed.entries || typeof parsed.entries !== 'object') {
      throw new Error('远端同步文件格式无效')
    }
    const entries: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed.entries as Record<string, unknown>)) {
      if (typeof value === 'string') entries[key] = value
    }

    const downloadedAt = new Date().toISOString()
    recordSuccess('lastDownloadAt', downloadedAt)
    return { ok: true, message: '下载成功', data: entries, downloadedAt }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    recordError(message)
    return { ok: false, message, data: null, error: message }
  }
}

// ---------------- 同步 v2（启动检测 / 条目级合并用）：原样读写远端 JSON 文件 ----------------

type RemoteGetResult = { ok: boolean; exists: boolean; file?: unknown; error?: string }
type RemotePutResult = { ok: boolean; uploadedAt?: string; bytes?: number; error?: string }
type SyncPromptOptions = { title?: string; message?: string; detail?: string }

async function getRemoteFile(): Promise<RemoteGetResult> {
  const config = getConfig()
  try {
    assertCredentials(config)
    const base = normalizeBaseUrl(config.url)
    const dirUrl = buildDirUrl(base, remoteDirSegments(config.remoteDir))
    const response = await davRequest('GET', `${dirUrl}${REMOTE_FILE_NAME}`, config)
    if (response.status === 404) return { ok: true, exists: false }
    if (!response.ok) throw new Error(`读取云端同步文件失败（HTTP ${response.status}）`)
    const text = await response.text()
    let file: unknown
    try {
      file = JSON.parse(text)
    } catch {
      throw new Error('云端同步文件不是合法 JSON')
    }
    return { ok: true, exists: true, file }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    recordError(message)
    return { ok: false, exists: false, error: message }
  }
}

async function putRemoteFile(file: unknown): Promise<RemotePutResult> {
  const config = getConfig()
  try {
    assertCredentials(config)
    if (!file || typeof file !== 'object') throw new Error('同步数据为空。')
    const base = normalizeBaseUrl(config.url)
    const segments = remoteDirSegments(config.remoteDir)
    const dirUrl = await ensureRemoteDir(config, base, segments)
    const body = JSON.stringify(file)
    const response = await davRequest(
      'PUT',
      `${dirUrl}${REMOTE_FILE_NAME}`,
      config,
      { 'Content-Type': 'application/json; charset=utf-8' },
      body
    )
    if (!response.ok && response.status !== 201 && response.status !== 204) {
      throw new Error(`上传同步文件失败（HTTP ${response.status}）`)
    }
    const uploadedAt = new Date().toISOString()
    recordSuccess('lastUploadAt', uploadedAt)
    return { ok: true, uploadedAt, bytes: Buffer.byteLength(body, 'utf8') }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    recordError(message)
    return { ok: false, error: message }
  }
}

/** 启动同步确认框：两端同一套文案与按钮（取消 / 确定）。返回 true 表示用户点了「确定」。 */
async function promptSync(options: SyncPromptOptions): Promise<boolean> {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: ['取消', '确定'],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
    title: options.title || '发现更新',
    message: options.message || '检测到新的同步数据，是否立即同步？',
    detail: options.detail || ''
  }
  const result = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return result.response === 1
}

export function registerSyncHandlers(): void {
  ipcMain.handle('sync:get-config', () => getConfig())
  ipcMain.handle('sync:set-config', (_event, config: SyncConfig) => saveConfig(config))
  ipcMain.handle('sync:test', async (_event, config?: SyncConfig) => testConnection(config))
  ipcMain.handle(
    'sync:upload',
    async (_event, entries: Record<string, string>) => upload(entries ?? {})
  )
  ipcMain.handle('sync:download', async () => download())
  ipcMain.handle('sync:status', () => getStatus())
  ipcMain.handle('sync:remote-get', async () => getRemoteFile())
  ipcMain.handle('sync:remote-put', async (_event, file: unknown) => putRemoteFile(file))
  ipcMain.handle('sync:prompt', async (_event, options: SyncPromptOptions) => promptSync(options ?? {}))
}
