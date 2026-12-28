/**
 * 社区共享池（主进程）。
 *
 * 设计目标：不依赖自建服务器，也能让「别人上传的内容」出现在所有人的社区页。
 * 做法是把社区条目（插件 / 模板 / 讨论 / 回复）逐个写成共享 WebDAV 目录下的
 * 独立 JSON 文件：
 *   <remoteDir>/items/<kind>-<md5(kind:id)>.json
 * - 上传：每个条目一个文件，天然避免多人同时上传互相覆盖（PUT 幂等）；
 * - 拉取：PROPFIND 列出 items/ 下的文件，再逐个 GET 并合并；
 * - 删除：写一条 kind='delete' 的墓碑条目，合并时过滤；
 * - 底层复用与「同步」页一致的 WebDAV 访问方式（Basic Auth，坚果云用应用密码）。
 */
import { app, ipcMain } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  COMMUNITY_POOL_DEFAULT_DIR,
  COMMUNITY_POOL_DEFAULT_URL,
  type CommunityPoolConfig,
  type CommunityPoolItem,
  type CommunityPoolItemKind,
  type CommunityPoolPullResult,
  type CommunityPoolPushResult,
  type CommunityPoolStatus,
  type CommunityPoolTestResult
} from '../../shared/communityPoolTypes'

const CONFIG_PATH = join(app.getPath('userData'), 'community-pool-config.json')
const STATE_PATH = join(app.getPath('userData'), 'community-pool-state.json')
const ITEMS_DIR_NAME = 'items'
const VALID_KINDS: CommunityPoolItemKind[] = ['plugin', 'template', 'post', 'reply', 'delete']
const MAX_ITEMS_PER_PULL = 2000
const PULL_CONCURRENCY = 4

const DEFAULT_CONFIG: CommunityPoolConfig = {
  enabled: false,
  url: COMMUNITY_POOL_DEFAULT_URL,
  username: '',
  password: '',
  remoteDir: COMMUNITY_POOL_DEFAULT_DIR
}

type PoolState = {
  lastPullAt?: string
  lastPushAt?: string
  lastError?: string
}

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><propfind xmlns="DAV:"><prop><resourcetype/></prop></propfind>'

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

function getConfig(): CommunityPoolConfig {
  const stored = readJson<Partial<CommunityPoolConfig>>(CONFIG_PATH, {})
  return {
    enabled: Boolean(stored.enabled),
    url: typeof stored.url === 'string' ? stored.url : DEFAULT_CONFIG.url,
    username: typeof stored.username === 'string' ? stored.username : '',
    password: typeof stored.password === 'string' ? stored.password : '',
    remoteDir: typeof stored.remoteDir === 'string' ? stored.remoteDir : DEFAULT_CONFIG.remoteDir
  }
}

function saveConfig(input: Partial<CommunityPoolConfig>): CommunityPoolConfig {
  const normalized: CommunityPoolConfig = {
    enabled: Boolean(input.enabled),
    url: typeof input.url === 'string' ? input.url.trim() : DEFAULT_CONFIG.url,
    username: typeof input.username === 'string' ? input.username.trim() : '',
    password: typeof input.password === 'string' ? input.password : '',
    remoteDir:
      typeof input.remoteDir === 'string' && input.remoteDir.trim()
        ? input.remoteDir.trim()
        : DEFAULT_CONFIG.remoteDir
  }
  writeJson(CONFIG_PATH, normalized)
  return normalized
}

function getState(): PoolState {
  return readJson<PoolState>(STATE_PATH, {})
}

function updateState(patch: Partial<PoolState>): void {
  const state = { ...getState(), ...patch }
  if (!('lastError' in patch)) delete state.lastError
  writeJson(STATE_PATH, state)
}

function getStatus(): CommunityPoolStatus {
  const config = getConfig()
  const state = getState()
  return {
    configured: Boolean(config.url && config.username && config.password),
    enabled: config.enabled,
    remoteDir: config.remoteDir,
    ...state
  }
}

function normalizeBaseUrl(url: string): string {
  const value = (url || '').trim()
  if (!value) throw new Error('请先填写 WebDAV 服务地址。')
  if (!/^https?:\/\//i.test(value)) throw new Error('服务地址必须以 http:// 或 https:// 开头。')
  return `${value.replace(/\/+$/, '')}/`
}

function dirSegments(remoteDir: string): string[] {
  return remoteDir
    .split('/')
    .map((segment) => segment.trim())
    .filter(Boolean)
}

function assertCredentials(config: CommunityPoolConfig): void {
  if (!config.username || !config.password) {
    throw new Error('请先填写共享池的账号和应用密码。')
  }
}

function basicAuth(config: CommunityPoolConfig): string {
  return `Basic ${Buffer.from(`${config.username}:${config.password}`, 'utf8').toString('base64')}`
}

async function davRequest(
  method: string,
  url: string,
  config: CommunityPoolConfig,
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

function buildDirUrl(base: string, segments: string[]): string {
  return `${base}${segments.map((segment) => encodeURIComponent(segment)).join('/')}${
    segments.length ? '/' : ''
  }`
}

/** 逐级 MKCOL 创建远端目录；已存在（405/207）视为成功。 */
async function ensureRemoteDir(
  config: CommunityPoolConfig,
  base: string,
  segments: string[]
): Promise<string> {
  let current = base
  for (const segment of segments) {
    current += `${encodeURIComponent(segment)}/`
    const response = await davRequest('MKCOL', current, config)
    if (response.ok || response.status === 405 || response.status === 207) continue
    if (response.status === 401 || response.status === 403) {
      throw new Error('账号或应用密码错误')
    }
    throw new Error(`创建共享目录失败（HTTP ${response.status}）：${segment}`)
  }
  return current
}

function itemFileName(item: Pick<CommunityPoolItem, 'kind' | 'id'>): string {
  const digest = createHash('md5').update(`${item.kind}:${item.id}`).digest('hex').slice(0, 20)
  return `${item.kind}-${digest}.json`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeItem(raw: unknown): CommunityPoolItem | null {
  if (!isRecord(raw)) return null
  const kind = raw.kind
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!VALID_KINDS.includes(kind as CommunityPoolItemKind) || !id) return null
  return {
    kind: kind as CommunityPoolItemKind,
    id,
    updatedAt:
      typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : new Date().toISOString(),
    data: isRecord(raw.data) ? raw.data : {}
  }
}

/** 从 PROPFIND 的 multistatus 里取出 .json 文件的 href。 */
function parsePropfindJsonHrefs(xml: string): string[] {
  const hrefs: string[] = []
  const regex = /<[^>\s:]*:?href[^>]*>([^<]+)<\/[^>\s:]*:?href>/gi
  let match: RegExpExecArray | null
  while ((match = regex.exec(xml))) {
    const raw = match[1].trim()
    if (!raw) continue
    const decoded = (() => {
      try {
        return decodeURIComponent(raw)
      } catch {
        return raw
      }
    })()
    if (!/\.json$/i.test(decoded)) continue
    hrefs.push(raw)
  }
  return hrefs
}

async function testConnection(
  input?: Partial<CommunityPoolConfig>
): Promise<CommunityPoolTestResult> {
  const config = input ? { ...getConfig(), ...input } : getConfig()
  if (!config.url || !config.username || !config.password) {
    return { ok: false, message: '请先填写服务地址、账号和应用密码。' }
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
    if (response.ok || response.status === 207) return { ok: true, message: '连接成功' }
    if (response.status === 401 || response.status === 403) {
      return { ok: false, message: '账号或应用密码错误' }
    }
    return { ok: false, message: `连接失败（HTTP ${response.status}）` }
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : '网络连接失败，请检查服务地址。'
    }
  }
}

async function pull(): Promise<CommunityPoolPullResult> {
  const config = getConfig()
  if (!config.enabled) {
    return { ok: false, items: [], message: '社区共享池未启用（当前仅本机可见）' }
  }
  try {
    assertCredentials(config)
    const base = normalizeBaseUrl(config.url)
    const segments = [...dirSegments(config.remoteDir), ITEMS_DIR_NAME]
    const itemsUrl = buildDirUrl(base, segments)
    const response = await davRequest(
      'PROPFIND',
      itemsUrl,
      config,
      { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      PROPFIND_BODY
    )
    if (response.status === 404) {
      const syncedAt = new Date().toISOString()
      updateState({ lastPullAt: syncedAt })
      return { ok: true, items: [], message: '共享池里还没有内容', syncedAt }
    }
    if (response.status === 401 || response.status === 403) {
      throw new Error('账号或应用密码错误')
    }
    if (!response.ok && response.status !== 207) {
      throw new Error(`拉取共享池失败（HTTP ${response.status}）`)
    }
    const xml = await response.text()
    const hrefs = parsePropfindJsonHrefs(xml).slice(0, MAX_ITEMS_PER_PULL)
    const items: CommunityPoolItem[] = []
    const failed: string[] = []
    let cursor = 0
    const worker = async (): Promise<void> => {
      while (cursor < hrefs.length) {
        const href = hrefs[cursor++]
        let fileUrl: string
        try {
          fileUrl = new URL(href, itemsUrl).toString()
        } catch {
          continue
        }
        try {
          const itemResponse = await davRequest('GET', fileUrl, config)
          if (!itemResponse.ok) {
            failed.push(href)
            continue
          }
          const text = await itemResponse.text()
          const parsed: unknown = JSON.parse(text)
          const normalized = normalizeItem(parsed)
          if (normalized) items.push(normalized)
        } catch {
          failed.push(href)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PULL_CONCURRENCY, hrefs.length) }, () => worker()))
    const syncedAt = new Date().toISOString()
    updateState({ lastPullAt: syncedAt })
    return {
      ok: true,
      items,
      message: failed.length
        ? `已拉取 ${items.length} 条（${failed.length} 条读取失败）`
        : `已拉取 ${items.length} 条社区内容`,
      syncedAt
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    updateState({ lastError: message })
    return { ok: false, items: [], message }
  }
}

async function push(input: CommunityPoolItem[]): Promise<CommunityPoolPushResult> {
  const config = getConfig()
  if (!config.enabled) {
    return { ok: false, message: '社区共享池未启用（当前仅本机可见）' }
  }
  try {
    assertCredentials(config)
    const list = Array.isArray(input)
      ? input.map(normalizeItem).filter((item): item is CommunityPoolItem => item !== null)
      : []
    if (!list.length) return { ok: false, message: '没有可上传的条目。' }
    const base = normalizeBaseUrl(config.url)
    const segments = [...dirSegments(config.remoteDir), ITEMS_DIR_NAME]
    const itemsUrl = await ensureRemoteDir(config, base, segments)
    let pushed = 0
    for (const item of list) {
      const payload = JSON.stringify({ ...item, app: 'CiteWeave', version: 1 })
      const response = await davRequest(
        'PUT',
        `${itemsUrl}${itemFileName(item)}`,
        config,
        { 'Content-Type': 'application/json; charset=utf-8' },
        payload
      )
      if (!response.ok && response.status !== 201 && response.status !== 204) {
        throw new Error(`上传失败（HTTP ${response.status}）`)
      }
      pushed++
    }
    updateState({ lastPushAt: new Date().toISOString() })
    return { ok: true, message: `已上传 ${pushed} 条到社区共享池`, pushed }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    updateState({ lastError: message })
    return { ok: false, message }
  }
}

export function registerCommunityPoolHandlers(): void {
  ipcMain.handle('community-pool:get-config', () => getConfig())
  ipcMain.handle('community-pool:set-config', (_event, config: Partial<CommunityPoolConfig>) =>
    saveConfig(config ?? {})
  )
  ipcMain.handle('community-pool:test', (_event, config?: Partial<CommunityPoolConfig>) =>
    testConnection(config)
  )
  ipcMain.handle('community-pool:pull', () => pull())
  ipcMain.handle('community-pool:push', (_event, items: CommunityPoolItem[]) => push(items ?? []))
  ipcMain.handle('community-pool:status', () => getStatus())
}
