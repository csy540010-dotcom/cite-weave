import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, normalize } from 'node:path'
import type { AppPathsInfo } from '../shared/appPaths'
import {
  clearBootNotice,
  getBootNotice,
  getDefaultUserDataDir,
  isUserDataCustom,
  scheduleUserDataMigration
} from './userDataLocation'

/** 资源下载目录配置：只保存用户显式设置的目录，默认仍落在 userData。 */
const CONFIG_PATH = join(app.getPath('userData'), 'paths.json')

function readConfig(): { downloadDir?: string } {
  try {
    if (!existsSync(CONFIG_PATH)) return {}
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as { downloadDir?: string }
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeConfig(config: { downloadDir?: string }): void {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true })
  writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8')
}

export function getDefaultDownloadDir(): string {
  return join(app.getPath('userData'), 'downloads')
}

/** 所有资源下载统一读取这里，设置页改完立即生效。 */
export function getDownloadDir(): string {
  const configured = readConfig().downloadDir
  if (configured && isAbsolute(configured)) {
    const resolved = normalize(configured)
    try {
      mkdirSync(resolved, { recursive: true })
      if (existsSync(resolved)) return resolved
    } catch {
      // 目录不可写时回退到默认位置
    }
  }
  const fallback = getDefaultDownloadDir()
  mkdirSync(fallback, { recursive: true })
  return fallback
}

export function setDownloadDir(dir: string): AppPathsInfo {
  const value = typeof dir === 'string' ? dir.trim() : ''
  if (!value || !isAbsolute(value)) throw new Error('请选择有效的本地目录。')
  const resolved = normalize(value)
  mkdirSync(resolved, { recursive: true })
  if (!existsSync(resolved)) throw new Error('目录创建失败，请检查权限。')
  writeConfig({ downloadDir: resolved })
  return getAppPathsInfo()
}

export function resetDownloadDir(): AppPathsInfo {
  writeConfig({})
  return getAppPathsInfo()
}

export function getAppPathsInfo(): AppPathsInfo {
  const configured = readConfig().downloadDir
  const custom = Boolean(configured && isAbsolute(configured))
  const notice = getBootNotice()
  if (notice) clearBootNotice()
  return {
    appPath: app.isPackaged ? dirname(app.getPath('exe')) : app.getAppPath(),
    userDataPath: app.getPath('userData'),
    defaultUserDataPath: getDefaultUserDataDir(),
    userDataCustom: isUserDataCustom(),
    userDataNotice: notice?.message,
    userDataNoticeType: notice?.type,
    exePath: app.getPath('exe'),
    downloadDir: getDownloadDir(),
    downloadDirCustom: custom
  }
}

export async function chooseDownloadDir(): Promise<string | null> {
  const parent = BrowserWindow.getFocusedWindow()
  const options: Electron.OpenDialogOptions = {
    title: '选择资源下载目录',
    buttonLabel: '选择此目录',
    properties: ['openDirectory', 'createDirectory']
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

export async function chooseUserDataDir(): Promise<string | null> {
  const parent = BrowserWindow.getFocusedWindow()
  const options: Electron.OpenDialogOptions = {
    title: '选择新的用户数据目录（建议新建一个空文件夹）',
    buttonLabel: '选择此目录',
    properties: ['openDirectory', 'createDirectory']
  }
  const result = parent
    ? await dialog.showOpenDialog(parent, options)
    : await dialog.showOpenDialog(options)
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0]
}

/** 安排迁移并在短暂延时后重启（给渲染层一点时间显示“正在重启”）。 */
function relaunchForMigration(): void {
  setTimeout(() => {
    app.relaunch()
    app.quit()
  }, 700)
}

export function registerAppPathHandlers(): void {
  ipcMain.handle('app:get-paths', () => getAppPathsInfo())
  ipcMain.handle('app:choose-download-dir', async () => chooseDownloadDir())
  ipcMain.handle('app:set-download-dir', (_event, dir: string) => setDownloadDir(dir))
  ipcMain.handle('app:reset-download-dir', () => resetDownloadDir())
  ipcMain.handle('app:choose-user-data-dir', async () => chooseUserDataDir())
  ipcMain.handle('app:set-user-data-dir', (_event, dir: string) => {
    scheduleUserDataMigration(dir, 'move')
    relaunchForMigration()
    return { ok: true, restarting: true }
  })
  ipcMain.handle('app:reset-user-data-dir', () => {
    scheduleUserDataMigration(getDefaultUserDataDir(), 'reset')
    relaunchForMigration()
    return { ok: true, restarting: true }
  })
}
