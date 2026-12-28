/** WebDAV 同步：共享类型（主进程 / preload / 渲染层共用）。 */

/** 服务商：坚果云使用内置默认地址，custom 使用用户自定义 WebDAV 服务。 */
export type SyncProvider = 'nutstore' | 'custom'

/** 同步配置：明文保存在 userData/sync-config.json，仅本机可见。 */
export type SyncConfig = {
  enabled: boolean
  provider: SyncProvider
  url: string
  username: string
  password: string
  remoteDir: string
}

/** 主进程内部持久化的同步状态。 */
export type SyncState = {
  lastSyncAt?: string
  lastUploadAt?: string
  lastDownloadAt?: string
  lastError?: string
}

/** 渲染层展示用的同步状态。 */
export type SyncStatus = SyncState & {
  configured: boolean
  enabled: boolean
  provider: SyncProvider
  remoteDir: string
}

/** 测试连接结果。 */
export type SyncTestResult = {
  ok: boolean
  message: string
  httpStatus?: number
}

/** 上传结果。 */
export type SyncUploadResult = {
  ok: boolean
  message: string
  uploadedAt?: string
  bytes?: number
  error?: string
}

/** 下载结果：data 为 localStorage 键值快照，由渲染层写回。 */
export type SyncDownloadResult = {
  ok: boolean
  message: string
  data: Record<string, string> | null
  downloadedAt?: string
  error?: string
}
