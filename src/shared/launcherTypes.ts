/** 桌面启动器：扫描本机桌面与开始菜单快捷方式，由用户确认后启动。 */

export type LauncherAppSource = 'desktop' | 'public-desktop' | 'start-menu' | 'custom'

export type LauncherApp = {
  id: string
  name: string
  path: string
  ext: string
  source: LauncherAppSource
  /** 系统提供的快捷方式图标（PNG data URL）；获取失败时省略。 */
  iconDataUrl?: string
}

export type LauncherListResult = {
  enabled: boolean
  apps: LauncherApp[]
  scannedAt: string
  errors: string[]
}

export type LauncherLaunchResult = {
  ok: boolean
  error?: string
}

/** 右侧边栏占位区域（相对窗口内容区的 CSS/DIP 像素）。 */
export type LauncherEmbedRect = {
  x: number
  y: number
  width: number
  height: number
}

export type LauncherEmbedResult = {
  ok: boolean
  error?: string
  appPath?: string
  appName?: string
  title?: string
}

export type LauncherEmbedState = {
  active: boolean
  appPath?: string
  appName?: string
  title?: string
  /** 非用户主动退出时的原因，例如 window-closed。 */
  reason?: string
}
