/**
 * 官方「版面重构（重排）」共享类型：桌面端、安卓端、中继服务共用同一份数据结构。
 * 安卓端有一份字段一致的拷贝（android-app/src/state/reflowTypes.ts），改动时两边同步。
 */

export const REFLOW_ENGINE_VERSION = 'local-layout-v1'

export type ReflowBlockType =
  | 'heading'
  | 'paragraph'
  | 'formula'
  | 'list'
  | 'caption'
  | 'quote'

export interface ReflowBlock {
  id: string
  type: ReflowBlockType
  text: string
  /** 起始页（从 1 开始），用于对照模式按页对齐 */
  page: number
  /** 结束页（跨页段落会大于 page） */
  pageEnd?: number
  /** 标题层级：1 = 章标题，2 = 节，3 = 小节 */
  level?: number
  /** 列表项（type = list 时使用） */
  items?: string[]
  ordered?: boolean
}

export interface ReflowResult {
  version: 1
  engine: string
  fileHash: string
  title: string
  pages: number
  createdAt: string
  blocks: ReflowBlock[]
  stats: {
    blocks: number
    chars: number
    headings: number
  }
}

export type ReflowJobStatus =
  | 'queued'
  | 'source_ready'
  | 'running'
  | 'done'
  | 'failed'
  | 'canceled'

export interface ReflowJob {
  id: string
  accountId: string
  /** 领取/执行任务的桌面设备 */
  workerDeviceId?: string
  fileHash: string
  title: string
  fileName?: string
  size: number
  pages?: number
  status: ReflowJobStatus
  error?: string
  /** 是否已扣重排次数（失败/取消会退回） */
  charged: boolean
  engineVersion?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
}

export interface ReflowQuota {
  balance: number
  totalGranted: number
  totalUsed: number
}

export interface ReflowDevice {
  id: string
  name: string
  platform: 'desktop' | 'android' | 'web' | string
  accountId: string
  createdAt: string
  lastSeenAt?: string
  online?: boolean
}

export interface ReflowLedgerEntry {
  id: string
  accountId: string
  jobId?: string
  kind: 'grant' | 'consume' | 'refund'
  amount: number
  note?: string
  createdAt: string
}

/** 主进程返回给渲染层的状态（不包含 token 等敏感字段） */
export interface ReflowDesktopState {
  /** 本机内嵌中继是否在运行 */
  localServerRunning: boolean
  /** 本机中继端口 */
  localServerPort?: number
  /** 安卓可填写的服务地址（局域网 IP + 端口） */
  serverUrls: string[]
  /** 当前使用的服务地址（本机中继或远程官方服务） */
  serverUrl: string
  /** 是否使用远程官方服务（填了远程地址即远程） */
  remote: boolean
  loggedIn: boolean
  account?: string
  displayName?: string
  quota?: ReflowQuota
  deviceId?: string
  deviceName?: string
  freeGrant?: number
  /** 本机中继模式下自动生成的本地账号说明 */
  localAccount?: boolean
  lastError?: string
  lastPollAt?: string
  workerBusy?: boolean
  workerJobTitle?: string
}

export interface ReflowPairingCode {
  code: string
  expiresAt: string
  serverUrls: string[]
  port?: number
}
