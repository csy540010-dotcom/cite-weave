/**
 * 给 CLI 子进程（Codex CLI / Claude Code / Gemini CLI）准备环境变量。
 *
 * 背景：CLI 用 Rust/Node 网络栈（reqwest 等），只认 HTTP_PROXY / HTTPS_PROXY 环境变量，
 * 不会读取 Windows「系统代理」；而 Electron 内核会自动使用系统代理。
 * 因此在只开了系统代理（如 Clash / v2ray 的「系统代理」开关）的机器上，
 * 应用内网页能联网，CLI 却会一直重连超时。
 * 这里用 Electron 的 session.resolveProxy 读取系统代理并注入子进程环境；
 * 若系统代理生效，则以系统代理为准（覆盖宿主进程继承来的旧代理变量）。
 */
import { session } from 'electron'

type SystemProxy = { url: string } | { url: null }

// '' 表示「尚未解析」；null 表示解析过且为直连
let cached: SystemProxy | null = null
let inflight: Promise<SystemProxy> | null = null
let resolvedAt = 0
const PROXY_TTL_MS = 5 * 60 * 1000

/** 解析 Chromium resolveProxy 的返回：形如 `PROXY 127.0.0.1:7890` 或 `DIRECT`，多组以分号分隔。 */
export function parseResolvedProxy(raw: string): string | null {
  const entries = String(raw || '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
  for (const entry of entries) {
    const match = entry.match(/^(PROXY|HTTPS?)\s+(\S+)$/i)
    if (!match) continue
    const address = match[2].includes('://') ? match[2] : `http://${match[2]}`
    return address
  }
  return null
}

async function resolveSystemProxy(): Promise<SystemProxy> {
  try {
    const raw = await session.defaultSession.resolveProxy('https://api.openai.com')
    return { url: parseResolvedProxy(raw) }
  } catch {
    return { url: null }
  }
}

/** 刷新系统代理缓存（应用启动与每次运行检测时调用；过期自动重查）。 */
export async function refreshCliProxy(force = false): Promise<void> {
  if (!force && cached && Date.now() - resolvedAt < PROXY_TTL_MS) return
  if (inflight) return inflight.then(() => undefined)
  inflight = resolveSystemProxy()
    .then((result) => {
      cached = result
      resolvedAt = Date.now()
      return result
    })
    .finally(() => {
      inflight = null
    })
  await inflight
}

function hasAnyEnv(env: NodeJS.ProcessEnv, names: string[]): boolean {
  return Object.keys(env).some((key) => names.includes(key.toLowerCase()) && Boolean(env[key]))
}

/** 当前缓存中的系统代理地址（直连 / 尚未解析时为 null）。 */
export function currentCliProxy(): string | null {
  return cached?.url ?? null
}

/**
 * 组装 CLI 子进程环境：
 * - 去掉可能让 CLI 走错代理的引用；
 * - 系统代理生效时以系统代理为准：宿主进程（终端 / IDE / 外部启动器）自带的
 *   HTTP(S)_PROXY / ALL_PROXY 往往只是宿主自己的网络通道（可能带访问策略），
 *   CLI 走它会一直连不上 OpenAI，表现为反复重连超时；
 * - 没有系统代理时保留环境里原有的代理设置（用户自己配的代理仍可用）。
 */
export function cliChildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    NO_COLOR: '1',
    FORCE_COLOR: '0'
  }
  const proxy = cached?.url
  if (!proxy) return env
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy']) {
    delete env[key]
  }
  env.HTTP_PROXY = proxy
  env.HTTPS_PROXY = proxy
  env.http_proxy = proxy
  env.https_proxy = proxy
  if (!hasAnyEnv(env, ['no_proxy'])) {
    env.NO_PROXY = '127.0.0.1,localhost,::1'
  }
  return env
}
