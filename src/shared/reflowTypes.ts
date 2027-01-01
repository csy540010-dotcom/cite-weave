/**
 * 官方「版面重构（重排）」共享类型：桌面端、安卓端、中继服务共用同一份数据结构。
 * 安卓端有一份字段一致的拷贝（android-app/src/state/reflowTypes.ts），改动时两边同步。
 */

export const REFLOW_ENGINE_VERSION = 'local-layout-v2'

export type ReflowBlockType =
  | 'heading'
  | 'paragraph'
  | 'formula'
  | 'list'
  | 'caption'
  | 'quote'
  | 'figure'

/** 图表区域渲染出的图片（base64，不含 data: 前缀） */
export interface ReflowFigure {
  mime: 'image/png' | 'image/jpeg'
  data: string
  /** 像素尺寸（像素宽高，按原比例缩放） */
  width: number
  height: number
}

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
  /** 公式的 LaTeX 源码（type = formula） */
  latex?: string
  /** 由 KaTeX 预渲染的 HTML，配合中继提供的 katex.min.css 展示 */
  formulaHtml?: string
  /** 图表内嵌图片（type = figure） */
  figure?: ReflowFigure
}

export interface ReflowResult {
  version: 1
  engine: string
  /** 实际产出结果的引擎说明（如「本地规则引擎」/「AI 增强（Codex CLI）」） */
  engineLabel?: string
  fileHash: string
  title: string
  pages: number
  createdAt: string
  blocks: ReflowBlock[]
  stats: {
    blocks: number
    chars: number
    headings: number
    figures?: number
    formulas?: number
  }
}

export type ReflowJobStatus =
  | 'queued'
  | 'source_ready'
  | 'running'
  | 'preview_ready'
  | 'done'
  | 'failed'
  | 'canceled'

/** 重排引擎：local = 本地规则引擎（免费、离线）；ai = 用电脑上已登录的 Codex/Claude 或已配置的云端模型增强 */
export type ReflowEngineMode = 'local' | 'ai'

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
  /** 所选引擎（缺省为 local） */
  engine?: ReflowEngineMode
  /**
   * 是否已扣 1 次「发送次数」：任务发送（创建）时就先扣并记为 true；
   * 预览结果不满意取消、重排失败或超时会退回并变回 false。
   */
  charged: boolean
  engineVersion?: string
  createdAt: string
  updatedAt: string
  startedAt?: string
  finishedAt?: string
}

export interface ReflowQuota {
  /** 可用发送次数（发送时已扣，取消 / 失败 / 超时会退回） */
  balance: number
  totalGranted: number
  totalUsed: number
  /** 兼容旧客户端保留，恒为 0（发送即扣，不再单独预留） */
  held?: number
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
  /** 桌面端当前可用的 AI 增强后端（跟随「设置 → AI」里的对话运行时） */
  aiRuntime?: string
  aiAvailable?: boolean
  aiSummary?: string
}

export interface ReflowPairingCode {
  code: string
  expiresAt: string
  serverUrls: string[]
  port?: number
}

/** 供渲染层同步给主进程的 AI 运行时配置（Codex/Claude CLI 或内置云端模型） */
export interface ReflowAiRuntimeConfig {
  /** builtin = 云端/兼容接口；codex / claude = 电脑上已登录的 CLI */
  runtime: 'builtin' | 'codex' | 'claude'
  model?: string
  baseURL?: string
  apiKey?: string
}
