/**
 * WebDAV 同步快照的凭据脱敏与恢复合并。
 *
 * 安全要求：
 * - 上传：`citeweave.settings.ai` 中的 AI API Key（含 MinerU 云解析 Key）不进入远程快照，
 *   避免任何拿到同步文件的人或设备读到明文密钥；
 * - 下载：远程快照本来就不含密钥，写回时保留本机已有密钥，不能把本机 AI 配置清空；
 *   旧版本上传、仍带明文密钥的历史快照在恢复时同样丢弃远程密钥字段，只沿用本机密钥。
 */

export const AI_SETTINGS_KEY = 'citeweave.settings.ai'

/** 需要从 AI 配置中剔除的凭据字段名（递归匹配属性名）。 */
const SECRET_FIELD_RE = /^(api[-_]?key|secret|secret[-_]?key|password|passwd|token|access[-_]?token)$/i

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function stripSecretFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => stripSecretFields(item))
  if (!isPlainObject(value)) return value
  const out: Record<string, unknown> = {}
  for (const [key, field] of Object.entries(value)) {
    if (SECRET_FIELD_RE.test(key)) continue
    out[key] = stripSecretFields(field)
  }
  return out
}

/** 上传前处理：剔除 AI 配置里的密钥字段，其余键值原样保留。 */
export function sanitizeSnapshotEntry(key: string, value: string): string {
  if (key !== AI_SETTINGS_KEY) return value
  try {
    const parsed = JSON.parse(value) as unknown
    if (!isPlainObject(parsed)) return value
    return JSON.stringify(stripSecretFields(parsed))
  } catch {
    // 不是合法 JSON 时不做猜测，保持原样
    return value
  }
}

export function buildSyncSnapshot(entries: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(entries)) {
    out[key] = typeof value === 'string' ? sanitizeSnapshotEntry(key, value) : String(value)
  }
  return out
}

function readJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    return isPlainObject(parsed) ? parsed : null
  } catch {
    return null
  }
}

/** 恢复 AI 配置：取远程的非密钥字段 + 本机已有的密钥字段（远程旧密钥一律丢弃）。 */
export function mergeAiSettingsForRestore(remoteRaw: string, localRaw: string | null): string {
  const remote = readJsonObject(remoteRaw)
  if (!remote) return remoteRaw
  const merged = stripSecretFields(remote) as Record<string, unknown>
  const local = readJsonObject(localRaw)
  if (local) {
    if (typeof local.apiKey === 'string' && local.apiKey) merged.apiKey = local.apiKey
    const localMineru = local.mineru
    if (isPlainObject(localMineru) && typeof localMineru.apiKey === 'string' && localMineru.apiKey) {
      const remoteMineru = isPlainObject(merged.mineru) ? merged.mineru : {}
      merged.mineru = { ...remoteMineru, apiKey: localMineru.apiKey }
    }
  }
  return JSON.stringify(merged)
}

/** 下载后准备写回的键值：远程 AI 配置与本机合并，其余键直接采用远程值。 */
export function resolveRestoredEntries(
  remote: Record<string, string>,
  localGet: (key: string) => string | null
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(remote)) {
    if (typeof value !== 'string') continue
    out[key] = key === AI_SETTINGS_KEY ? mergeAiSettingsForRestore(value, localGet(key)) : value
  }
  return out
}
