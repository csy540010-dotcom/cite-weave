/** 应用内检查更新 / 下载安装包 IPC 的共享类型。 */

export type AppUpdateAsset = {
  name: string
  size: number
  downloadUrl: string
  kind: 'standard' | 'lite'
}

export type AppUpdateCheckResult = {
  ok: boolean
  /** 当前运行版本，例如 1.0.0 */
  currentVersion: string
  /** 最新 Release 的版本号（去掉前导 v） */
  latestVersion?: string
  hasUpdate?: boolean
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  releaseUrl?: string
  /** 与当前构建匹配的安装包（标准版选标准包，精简版选精简包）。 */
  asset?: AppUpdateAsset
  /** 当前构建是否为精简版（不含 pdf2zh 运行时）。 */
  isLite?: boolean
  error?: string
}

export type AppUpdateProgress = {
  phase: 'downloading' | 'verifying' | 'ready' | 'installing' | 'error'
  received: number
  total: number
  percent: number
  message?: string
}

export type AppUpdateDownloadResult = {
  ok: boolean
  filePath?: string
  error?: string
}
