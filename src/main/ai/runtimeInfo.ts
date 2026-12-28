/**
 * 本机 CLI 运行时的额度与模型清单读取：
 * - Codex：从 ~/.codex/sessions/**.jsonl 末尾的 rate_limits 事件提取 5 小时 / 每周用量；
 *   可选模型来自 ~/.codex/models_cache.json，默认模型来自 ~/.codex/config.toml；
 * - Claude Code：不提供额度查询（返回 available=false），模型给出官方别名。
 */
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readdirSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import type {
  ExternalAgentRuntimeId,
  ExternalRuntimeModelsInfo,
  RuntimeModelOption,
  RuntimeQuotaInfo,
  RuntimeQuotaWindow
} from '../../shared/aiTypes'

function codexHome(): string {
  const override = process.env.CODEX_HOME
  if (override && existsSync(override)) return override
  return join(homedir(), '.codex')
}

type RawWindow = {
  used_percent?: number
  window_minutes?: number
  resets_at?: number
  resets_in_seconds?: number
}

type RawRateLimits = {
  limit_id?: string
  primary?: RawWindow
  secondary?: RawWindow
  credits?: { has_credits?: boolean; unlimited?: boolean; balance?: string | number }
}

function readTail(file: string, maxBytes = 512 * 1024): { text: string; mtimeMs: number } | null {
  let fd: number | null = null
  try {
    fd = openSync(file, 'r')
    const stat = fstatSync(fd)
    const length = Math.min(stat.size, maxBytes)
    if (length <= 0) return null
    const buffer = Buffer.alloc(length)
    readSync(fd, buffer, 0, length, stat.size - length)
    return { text: buffer.toString('utf8'), mtimeMs: stat.mtimeMs }
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd)
      } catch {
        // 忽略关闭失败
      }
    }
  }
}

function extractBalancedObject(text: string, start: number): string | null {
  if (text[start] !== '{') return null
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return null
}

/** 找到文本中最后一次出现的 `"key": {...}` 并解析为对象。 */
function lastJsonObjectFor(text: string, key: string): unknown | null {
  const marker = `"${key}"`
  let idx = text.lastIndexOf(marker)
  while (idx >= 0) {
    let cursor = idx + marker.length
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++
    if (text[cursor] === ':') {
      cursor++
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++
      if (text[cursor] === '{') {
        const raw = extractBalancedObject(text, cursor)
        if (raw) {
          try {
            return JSON.parse(raw) as unknown
          } catch {
            // 该对象被截断或损坏，继续向前找
          }
        }
      }
    }
    if (idx === 0) break
    idx = text.lastIndexOf(marker, idx - 1)
  }
  return null
}

function recentSessionFiles(home: string, days = 7): string[] {
  const found: Array<{ file: string; mtimeMs: number }> = []
  const now = new Date()
  for (let offset = 0; offset < days; offset++) {
    const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset)
    const dir = join(
      home,
      'sessions',
      String(day.getFullYear()),
      String(day.getMonth() + 1).padStart(2, '0'),
      String(day.getDate()).padStart(2, '0')
    )
    if (!existsSync(dir)) continue
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith('.jsonl')) continue
        const file = join(dir, name)
        try {
          found.push({ file, mtimeMs: statSync(file).mtimeMs })
        } catch {
          // 忽略单个文件读取失败
        }
      }
    } catch {
      // 忽略目录读取失败
    }
  }
  return found
    .sort((a, b) => b.mtimeMs - a.mtimeMs)
    .slice(0, 16)
    .map((item) => item.file)
}

function toWindow(raw: RawWindow | undefined, nowMs: number): RuntimeQuotaWindow | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const used = Number(raw.used_percent)
  const minutes = Number(raw.window_minutes)
  if (!Number.isFinite(used) || !Number.isFinite(minutes) || minutes <= 0) return undefined
  const window: RuntimeQuotaWindow = {
    usedPercent: Math.min(100, Math.max(0, used)),
    windowMinutes: minutes
  }
  if (typeof raw.resets_at === 'number' && Number.isFinite(raw.resets_at) && raw.resets_at > 0) {
    window.resetsAt = raw.resets_at < 1e12 ? raw.resets_at * 1000 : raw.resets_at
  } else if (
    typeof raw.resets_in_seconds === 'number' &&
    Number.isFinite(raw.resets_in_seconds) &&
    raw.resets_in_seconds > 0
  ) {
    window.resetsAt = nowMs + raw.resets_in_seconds * 1000
  }
  return window
}

/** app-server 实时回传的额度快照（比会话文件更新，优先使用）。 */
let liveCodexQuota: RuntimeQuotaInfo | null = null

/** 额度变化时主动推送给所有窗口，界面无需等待下一次轮询。 */
function broadcastQuota(info: RuntimeQuotaInfo): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('ai:runtime-quota-updated', info)
  }
}

export function setLiveRuntimeQuota(info: RuntimeQuotaInfo): void {
  if (info && info.runtime === 'codex' && info.available) {
    liveCodexQuota = info
    broadcastQuota(info)
  }
}

/** 主动读取最新额度的实现由 codexAppServer 注册（account/rateLimits/read）。 */
let codexQuotaRefresher: (() => Promise<RuntimeQuotaInfo | null>) | null = null

export function setCodexQuotaRefresher(fn: () => Promise<RuntimeQuotaInfo | null>): void {
  codexQuotaRefresher = fn
}

/** 先向常驻 app-server 主动读取最新额度，不可用时回退缓存 / 会话文件。 */
export async function refreshCodexQuota(): Promise<RuntimeQuotaInfo> {
  if (codexQuotaRefresher) {
    try {
      const info = await codexQuotaRefresher()
      if (info) return info
    } catch {
      // 主动读取失败时退回缓存
    }
  }
  return readCodexQuota()
}

export function readCodexQuota(): RuntimeQuotaInfo {
  if (liveCodexQuota) return liveCodexQuota
  const home = codexHome()
  const files = recentSessionFiles(home, 7)
  for (const file of files) {
    const tail = readTail(file)
    if (!tail) continue
    const limits = lastJsonObjectFor(tail.text, 'rate_limits') as RawRateLimits | null
    if (!limits || typeof limits !== 'object') continue
    const nowMs = Date.now()
    const primary = toWindow(limits.primary, nowMs)
    const secondary = toWindow(limits.secondary, nowMs)
    if (!primary && !secondary) continue
    const creditsRaw = limits.credits
    const credits =
      creditsRaw && typeof creditsRaw === 'object'
        ? {
            hasCredits: creditsRaw.has_credits === true,
            unlimited: creditsRaw.unlimited === true,
            ...(creditsRaw.balance !== undefined
              ? { balance: String(creditsRaw.balance) }
              : {})
          }
        : undefined
    return {
      runtime: 'codex',
      available: true,
      ...(primary ? { primary } : {}),
      ...(secondary ? { secondary } : {}),
      ...(credits ? { credits } : {}),
      capturedAt: Math.round(tail.mtimeMs)
    }
  }
  return { runtime: 'codex', available: false, message: '暂无额度记录，对话一次后更新' }
}

export function readCodexModels(): ExternalRuntimeModelsInfo {
  const home = codexHome()
  let defaultModel = ''
  try {
    const toml = readFileSync(join(home, 'config.toml'), 'utf8')
    const matched = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(toml)
    if (matched) defaultModel = matched[1].trim()
  } catch {
    // 无 config.toml 时忽略默认模型
  }
  const models: RuntimeModelOption[] = []
  try {
    const cache = JSON.parse(readFileSync(join(home, 'models_cache.json'), 'utf8')) as {
      models?: Array<{ slug?: unknown; display_name?: unknown; visibility?: unknown; description?: unknown }>
    }
    for (const item of Array.isArray(cache.models) ? cache.models : []) {
      if (!item || typeof item.slug !== 'string' || !item.slug.trim()) continue
      if (typeof item.visibility === 'string' && item.visibility !== 'list') continue
      const label =
        typeof item.display_name === 'string' && item.display_name.trim()
          ? item.display_name.trim()
          : item.slug.trim()
      models.push({
        id: item.slug.trim(),
        label,
        ...(typeof item.description === 'string' && item.description.trim()
          ? { note: item.description.trim().slice(0, 48) }
          : {})
      })
    }
  } catch {
    // models_cache.json 缺失或损坏时仅保留默认模型
  }
  if (defaultModel && !models.some((item) => item.id === defaultModel)) {
    models.unshift({ id: defaultModel, label: defaultModel, note: '默认模型' })
  }
  return { runtime: 'codex', ...(defaultModel ? { defaultModel } : {}), models }
}

const CLAUDE_MODELS: RuntimeModelOption[] = [
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'opus', label: 'Opus' },
  { id: 'haiku', label: 'Haiku' }
]

export function readClaudeModels(): ExternalRuntimeModelsInfo {
  return { runtime: 'claude', models: CLAUDE_MODELS.map((item) => ({ ...item })) }
}

const GEMINI_MODELS: RuntimeModelOption[] = [
  { id: 'auto', label: 'Auto', note: '默认' },
  { id: 'pro', label: 'Pro', note: '复杂推理' },
  { id: 'flash', label: 'Flash', note: '快速均衡' },
  { id: 'flash-lite', label: 'Flash Lite', note: '最快' }
]

export function readGeminiModels(): ExternalRuntimeModelsInfo {
  return { runtime: 'gemini', models: GEMINI_MODELS.map((item) => ({ ...item })) }
}

export function registerRuntimeInfoHandlers(): void {
  ipcMain.handle('ai:runtime-quota', async (_event, runtime: ExternalAgentRuntimeId) => {
    if (runtime === 'claude') {
      return {
        runtime: 'claude',
        available: false,
        message: 'Claude Code 暂不支持额度查询'
      } satisfies RuntimeQuotaInfo
    }
    if (runtime === 'gemini') {
      return {
        runtime: 'gemini',
        available: false,
        message: 'Gemini CLI 暂不支持额度查询'
      } satisfies RuntimeQuotaInfo
    }
    return refreshCodexQuota()
  })
  ipcMain.handle('ai:runtime-models', (_event, runtime: ExternalAgentRuntimeId) => {
    if (runtime === 'claude') return readClaudeModels()
    if (runtime === 'gemini') return readGeminiModels()
    return readCodexModels()
  })
}
