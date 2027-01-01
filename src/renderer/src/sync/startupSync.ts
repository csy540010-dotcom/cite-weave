/**
 * 桌面端同步编排（与安卓端 startupSync 同一套逻辑）：
 * 1. 启动时（或手动点击同步）：读取本地快照，与上次同步基线比对，标出本地改动；
 * 2. 拉取云端 citeweave-sync.json：
 *    - 云端是另一台设备推送的新版本（rev > 本地 lastRev）→ 弹框「发现更新」，点「确定」才继续，点「取消」保持现状；
 *    - 没有更新 → 不弹框；
 * 3. 确认后按条目合并（谁后改谁生效，删除走回收站 / 墓碑），把合并结果写回本地并推送（如有变化）；
 * 4. 写回后刷新界面（重载窗口）。
 */
import {
  buildLocalDoc,
  buildSyncPrompt,
  desktopEntriesToSnapshot,
  docFromSnapshot,
  ensureMeta,
  finalizeMeta,
  fingerprintDoc,
  mergeDocs,
  normalizeRemoteFile,
  type SyncDevice,
  type SyncDoc,
  type SyncMeta,
  type SyncRemoteFile
} from '../../../shared/sync/canonical'
import { applyDocToLocal, readLocalSnapshot } from './syncAdapter'

const META_KEY = 'cw-sync-meta-v2'

export type SyncTrigger = 'startup' | 'upload' | 'download'
export type SyncRunResult = {
  ok: boolean
  message: string
  prompted?: boolean
  synced?: boolean
}

function randomId(): string {
  return `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function loadMeta(storage: Storage): SyncMeta {
  let raw: Partial<SyncMeta> | null = null
  try {
    raw = JSON.parse(storage.getItem(META_KEY) || 'null') as Partial<SyncMeta> | null
  } catch {
    raw = null
  }
  const device: SyncDevice = {
    id: typeof raw?.deviceId === 'string' && raw.deviceId ? raw.deviceId : randomId(),
    name: typeof raw?.deviceName === 'string' && raw.deviceName ? raw.deviceName : '电脑',
    platform: 'desktop'
  }
  return ensureMeta(raw, device)
}

function saveMeta(storage: Storage, meta: SyncMeta): void {
  try {
    storage.setItem(META_KEY, JSON.stringify(meta))
  } catch {
    // 本地存储已满等异常：下次启动重新计算基线
  }
}

function isLegacyFile(file: Record<string, unknown>): boolean {
  if (file.version === 2 && file.doc && typeof file.doc === 'object') return false
  return Boolean(file.entries && typeof file.entries === 'object') || file.app === 'CiteWeave'
}

function legacyDocOf(file: Record<string, unknown>, now: number): SyncDoc | null {
  const entries = (file.entries && typeof file.entries === 'object' ? file.entries : {}) as Record<string, unknown>
  const snap = desktopEntriesToSnapshot(entries)
  const exportedAt = typeof file.exportedAt === 'string' ? Date.parse(file.exportedAt) : NaN
  const stamp = Number.isFinite(exportedAt) ? exportedAt : now
  return docFromSnapshot(snap, stamp)
}

export function readDesktopSyncMeta(): { lastSyncAt?: string; deviceName: string; lastRev: number; pendingCount: number } {
  let raw: Partial<SyncMeta> | null = null
  try {
    raw = JSON.parse(window.localStorage.getItem(META_KEY) || 'null') as Partial<SyncMeta> | null
  } catch {
    raw = null
  }
  const pending = raw?.pending
  const pendingCount =
    Object.keys(pending?.papers ?? {}).length +
    Object.keys(pending?.articles ?? {}).length +
    Object.keys(pending?.notes ?? {}).length +
    Object.keys(pending?.extras ?? {}).length
  return {
    lastSyncAt: typeof raw?.lastSyncAt === 'string' ? raw.lastSyncAt : undefined,
    deviceName: typeof raw?.deviceName === 'string' && raw.deviceName ? raw.deviceName : '电脑',
    lastRev: typeof raw?.lastRev === 'number' ? raw.lastRev : 0,
    pendingCount
  }
}

export async function runDesktopSync(trigger: SyncTrigger = 'startup'): Promise<SyncRunResult> {
  if (running) return { ok: false, message: '同步正在进行中，请稍候…' }
  running = true
  try {
    return await doRunDesktopSync(trigger)
  } finally {
    running = false
  }
}

let running = false

async function doRunDesktopSync(trigger: SyncTrigger = 'startup'): Promise<SyncRunResult> {
  const api = window.api
  if (!api?.syncRemoteGet || !api?.syncRemotePut || !api?.syncPrompt) {
    return { ok: false, message: '当前版本不支持跨端同步。' }
  }
  let config
  try {
    config = await api.syncGetConfig()
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '读取同步配置失败' }
  }
  if (!config.url || !config.username || !config.password) {
    return { ok: false, message: '请先填写服务地址、用户名和密码（坚果云需应用密码）再同步。' }
  }
  if (trigger === 'startup' && !config.enabled) {
    return { ok: true, message: '' }
  }

  const storage = window.localStorage
  const now = Date.now()
  let meta = loadMeta(storage)
  const snapshot = readLocalSnapshot(storage)
  const prepared = buildLocalDoc(snapshot, meta, now)
  if (prepared.localChanged) saveMeta(storage, prepared.meta)
  meta = prepared.meta

  const remoteRes = await api.syncRemoteGet()
  if (!remoteRes.ok) {
    return { ok: false, message: remoteRes.error || '读取云端同步文件失败' }
  }

  let remoteDoc: SyncDoc | null = null
  let remoteRev = 0
  let remoteDeviceName: string | undefined
  let remoteUpdatedAt: string | undefined
  let legacy = false
  if (remoteRes.exists && remoteRes.file && typeof remoteRes.file === 'object') {
    const file = remoteRes.file as Record<string, unknown>
    const v2 = normalizeRemoteFile(file)
    if (v2) {
      remoteDoc = v2.doc
      remoteRev = v2.rev
      remoteDeviceName = v2.updatedBy.name
      remoteUpdatedAt = v2.updatedAt
    } else if (isLegacyFile(file)) {
      legacy = true
      remoteDoc = legacyDocOf(file, now)
      remoteDeviceName = '云端旧版数据'
      remoteUpdatedAt = typeof file.exportedAt === 'string' ? file.exportedAt : undefined
    }
  }

  if (!remoteDoc && !prepared.localHasData && trigger === 'startup') {
    return { ok: true, message: '' }
  }

  // 是否需要跳框：云端版本号比本机上次同步的版本新（说明是另一端推送的），
  // 或者云端还是旧版 entries 快照且与本地不一致。没有更新就不跳。
  let needPrompt = false
  if (remoteDoc) {
    if (legacy) {
      needPrompt = fingerprintDoc(mergeDocs(prepared.doc, remoteDoc)) !== fingerprintDoc(prepared.doc)
    } else if (trigger === 'startup' && remoteRev > meta.lastRev) {
      needPrompt = true
    }
  }
  if (trigger === 'startup' && needPrompt) {
    const prompt = buildSyncPrompt({
      deviceName: remoteDeviceName,
      updatedAt: remoteUpdatedAt,
      rev: remoteRev || undefined,
      legacy
    })
    const confirmed = await api.syncPrompt(prompt)
    if (!confirmed) return { ok: true, message: '已取消本次同步。', prompted: true }
  }

  const merged = mergeDocs(prepared.doc, remoteDoc)
  const remoteChanged = Boolean(remoteDoc) && fingerprintDoc(merged) !== fingerprintDoc(prepared.doc)
  const applied = applyDocToLocal(merged, storage, now)
  const needPush =
    !remoteDoc || legacy || fingerprintDoc(merged) !== fingerprintDoc(remoteDoc)
  let nextMeta = finalizeMeta(meta, merged)

  if (needPush) {
    const newRev = (remoteDoc && !legacy ? remoteRev : 0) + 1
    const file: SyncRemoteFile = {
      app: 'CiteWeave',
      version: 2,
      rev: newRev,
      updatedAt: new Date(now).toISOString(),
      updatedBy: { id: meta.deviceId, name: meta.deviceName, platform: 'desktop' },
      doc: merged
    }
    const put = await api.syncRemotePut(file)
    if (!put.ok) {
      // 推送失败：保留旧基线（下次启动会把合并结果当成待同步改动重推），不更新 lastRev
      saveMeta(storage, prepared.meta)
      return {
        ok: false,
        message: put.error || '上传云端同步文件失败，请检查网络后重试。'
      }
    }
    nextMeta.lastRev = newRev
  } else {
    nextMeta.lastRev = Math.max(nextMeta.lastRev, remoteRev)
  }
  nextMeta.lastSyncAt = new Date(now).toISOString()
  saveMeta(storage, nextMeta)

  // 只有云端内容确实合并进了本地（不是本机首次上传自己的数据）才刷新界面，手动同步同样刷新
  if (applied && remoteChanged) {
    window.location.reload()
    return { ok: true, message: '同步完成，正在刷新界面…', prompted: needPrompt, synced: true }
  }
  return {
    ok: true,
    message: applied || needPush ? '同步完成' : '已是最新，无需同步',
    prompted: needPrompt,
    synced: applied || needPush
  }
}
