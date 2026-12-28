/**
 * easyScholar 密钥安全存储（仅主进程）。
 *
 * 安全要求：
 * - 优先使用 Electron safeStorage.encryptString / decryptString（Windows 走 DPAPI）；
 * - 加密后的 Buffer 落盘到 userData/citeweave-easyscholar-key.bin，绝不存明文；
 * - 若系统不支持安全加密，直接拒绝保存，绝不降级为明文或弱混淆落盘；
 * - 完整密钥只在本模块内解密后交给主进程请求函数使用，绝不回传渲染层、绝不写日志；
 * - 渲染层只能拿到「已配置/未配置」状态与掩码（如 sk-****abcd）。
 */
import { app, safeStorage } from 'electron'
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { maskSecretKey } from './easyScholarApi'

const KEY_FILE = 'citeweave-easyscholar-key.bin'
const STATE_FILE = 'citeweave-easyscholar-state.json'

export type EasyScholarConnection =
  | 'not-tested' | 'valid' | 'invalid-key' | 'network-error' | 'rate-limited' | 'unknown'

export type EasyScholarStatus = {
  configured: boolean
  masked: string
  encryptionAvailable: boolean
  connection: EasyScholarConnection
  lastTestAt?: string
  lastTestHttpStatus?: number
  lastTestApiCode?: number
  error?: string
}

type StoredState = {
  connection?: EasyScholarConnection
  lastTestAt?: string
  lastTestHttpStatus?: number
  lastTestApiCode?: number
}

function keyPath(): string {
  return join(app.getPath('userData'), KEY_FILE)
}

function statePath(): string {
  return join(app.getPath('userData'), STATE_FILE)
}

function ensureDir(filePath: string): void {
  const dir = dirname(filePath)
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
}

function readState(): StoredState {
  try {
    const path = statePath()
    if (!existsSync(path)) return {}
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    return parsed && typeof parsed === 'object' ? (parsed as StoredState) : {}
  } catch {
    return {}
  }
}

function writeState(state: StoredState): void {
  try {
    const path = statePath()
    ensureDir(path)
    writeFileSync(path, JSON.stringify(state), 'utf8')
    try { chmodSync(path, 0o600) } catch { /* Windows 下忽略权限限制 */ }
  } catch {
    // 连接状态是辅助信息，写入失败不影响密钥本身。
  }
}

/** 仅主进程内部调用：解密完整密钥，绝不暴露到 IPC 返回值或日志。 */
export function readSecretKey(): string {
  const path = keyPath()
  if (!existsSync(path) || !safeStorage.isEncryptionAvailable()) return ''
  try {
    return safeStorage.decryptString(readFileSync(path))
  } catch {
    return ''
  }
}

export function getEasyScholarStatus(): EasyScholarStatus {
  const encryptionAvailable = safeStorage.isEncryptionAvailable()
  let masked = ''
  const path = keyPath()
  if (encryptionAvailable && existsSync(path)) {
    const key = readSecretKey()
    masked = maskSecretKey(key)
  }
  const state = readState()
  return {
    configured: Boolean(masked),
    masked,
    encryptionAvailable,
    connection: state.connection ?? 'not-tested',
    lastTestAt: state.lastTestAt,
    lastTestHttpStatus: state.lastTestHttpStatus,
    lastTestApiCode: state.lastTestApiCode,
    error: !encryptionAvailable ? '当前系统不支持安全加密存储，无法保存密钥' : undefined
  }
}

/** 保存密钥：先加密再落盘；不返回也不记录明文。 */
export function saveEasyScholarKey(plainKey: string): EasyScholarStatus {
  const key = typeof plainKey === 'string' ? plainKey.trim() : ''
  if (!key) throw new Error('密钥不能为空。')
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error('当前系统不支持安全加密存储，为保护密钥未保存（绝不明文落盘）。')
  }
  const encrypted = safeStorage.encryptString(key)
  const path = keyPath()
  ensureDir(path)
  writeFileSync(path, encrypted)
  try { chmodSync(path, 0o600) } catch { /* Windows 下忽略权限限制 */ }
  // 更换密钥后旧的连接状态失效。
  writeState({ connection: 'not-tested' })
  return getEasyScholarStatus()
}

export function clearEasyScholarKey(): EasyScholarStatus {
  const path = keyPath()
  if (existsSync(path)) {
    try { unlinkSync(path) } catch { /* 忽略删除失败，状态仍会如实反映 */ }
  }
  writeState({ connection: 'not-tested' })
  return getEasyScholarStatus()
}

export function recordTestResult(result: {
  connection: EasyScholarConnection
  httpStatus?: number
  apiCode?: number
  error?: string
}): EasyScholarStatus {
  writeState({
    connection: result.connection,
    lastTestAt: new Date().toISOString(),
    lastTestHttpStatus: result.httpStatus,
    lastTestApiCode: result.apiCode
  })
  return getEasyScholarStatus()
}
