import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  InstalledPlugin,
  PluginDownloadProgress,
  PluginDownloadResult,
  PluginInstallResult,
  PluginManifest,
  PluginSettingValues
} from '../../shared/pluginTypes'
import { OFFICIAL_PLUGIN_IDS } from '../../shared/pluginTypes'
import { OFFICIAL_PLUGIN_DESCRIPTIONS } from '../../shared/officialPluginMeta'
import { getDownloadDir } from '../appPaths'
import {
  PLUGIN_MANIFEST_TEMPLATE,
  checkPluginUpdates,
  compareVersions,
  getPluginSetting,
  installPluginFromPath,
  isPluginEnabled,
  listPlugins,
  normalizeManifest,
  savePluginSettings,
  setPluginEnabled,
  uninstallPlugin
} from './pluginStore'
import { syncCitationMacroWatcher } from './citationMacroHelper'

export function getPluginRoot(): string {
  return join(app.getPath('userData'), 'plugins')
}

function notifyPluginChanged(): void {
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send('plugin:changed')
  }
  // 官方可选插件的启用状态变了，同步它的后台轮询（例如「引用宏助手」）。
  syncCitationMacroWatcher()
}

function findPlugin(id: string): InstalledPlugin | undefined {
  return listPlugins(getPluginRoot()).find((plugin) => plugin.manifest.id === id)
}

/** 官方插件的界面说明跟随应用内置文案，避免已安装的旧清单一直显示旧的长段说明。 */
function applyOfficialDescription(plugin: InstalledPlugin): InstalledPlugin {
  const description = OFFICIAL_PLUGIN_DESCRIPTIONS[plugin.manifest.id]
  if (!description || plugin.manifest.description === description) return plugin
  return { ...plugin, manifest: { ...plugin.manifest, description } }
}

/** 主进程能力统一从这里判断官方可选插件是否可用。 */
export function isOfficialPluginEnabled(id: string): boolean {
  return isPluginEnabled(getPluginRoot(), id)
}

export function getOfficialPluginSetting<T extends string | boolean | number>(
  id: string,
  key: string
): T | undefined {
  return getPluginSetting<T>(getPluginRoot(), id, key)
}

/**
 * 社区下载后自动安装并启用（Zotero 风格）。
 * 已安装同版本或更高版本时复用本地插件并启用，避免把新版降级。
 */
export function installDownloadedManifest(
  rootDir: string,
  manifest: PluginManifest,
  packagePath: string,
  currentAppVersion?: string
): PluginDownloadResult {
  const normalized = normalizeManifest(manifest)
  const existing = listPlugins(rootDir).find((plugin) => plugin.manifest.id === normalized.id)
  let plugin: InstalledPlugin
  let reusedInstalled = false

  if (existing && compareVersions(existing.manifest.version, normalized.version) >= 0) {
    plugin = existing
    reusedInstalled = true
  } else {
    plugin = installPluginFromPath(rootDir, packagePath, currentAppVersion).plugin
  }

  if (!plugin.enabled || plugin.error) {
    plugin = setPluginEnabled(rootDir, normalized.id, true)
  }
  return {
    saved: true,
    filePath: packagePath,
    installed: true,
    reusedInstalled,
    plugin: applyOfficialDescription(plugin)
  }
}

export function registerPluginHandlers(): void {
  ipcMain.handle('plugin:github-list', async (_, page: number) =>
    (await import('./githubCatalog')).listPublicPlugins(page)
  )
  // 「内容总结」已并入内置 AI助手，旧安装数据不再展示，避免和 AI助手重复。
  // 官方插件的说明统一以当前应用内置文案为准，已安装的旧清单也能立即看到精简后的说明。
  ipcMain.handle('plugin:list', () =>
    listPlugins(getPluginRoot())
      .filter((plugin) => plugin.manifest.id !== OFFICIAL_PLUGIN_IDS.contentSummary)
      .map(applyOfficialDescription)
  )

  ipcMain.handle('plugin:install', async (): Promise<PluginInstallResult | null> => {
    const result = await dialog.showOpenDialog({
      title: '选择插件清单或插件目录',
      buttonLabel: '安装',
      properties: ['openFile', 'openDirectory'],
      filters: [
        { name: '插件清单', extensions: ['json', 'cwplugin'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    const installed = installPluginFromPath(getPluginRoot(), result.filePaths[0], app.getVersion())
    notifyPluginChanged()
    return installed
  })

  ipcMain.handle('plugin:uninstall', (_event, id: string) => {
    const result = uninstallPlugin(getPluginRoot(), id)
    notifyPluginChanged()
    return result
  })

  ipcMain.handle('plugin:set-enabled', (_event, payload: { id: string; enabled: boolean }) => {
    if (!payload || typeof payload.id !== 'string') throw new Error('插件 ID 无效。')
    const updated = setPluginEnabled(getPluginRoot(), payload.id, Boolean(payload.enabled))
    notifyPluginChanged()
    return updated
  })

  ipcMain.handle('plugin:save-settings', (
    _event,
    payload: { id: string; values: PluginSettingValues }
  ) => {
    if (!payload || typeof payload.id !== 'string') throw new Error('插件 ID 无效。')
    const updated = savePluginSettings(getPluginRoot(), payload.id, payload.values)
    notifyPluginChanged()
    return updated
  })

  ipcMain.handle('plugin:check-updates', () =>
    checkPluginUpdates(getPluginRoot()).filter(
      (item) => item.id !== OFFICIAL_PLUGIN_IDS.contentSummary
    )
  )

  ipcMain.handle('plugin:open-homepage', async (_event, id: string) => {
    const plugin = findPlugin(id)
    if (!plugin?.manifest.homepage) return { opened: false }
    try {
      const parsed = new URL(plugin.manifest.homepage)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return { opened: false }
    } catch {
      return { opened: false }
    }
    await shell.openExternal(plugin.manifest.homepage)
    return { opened: true }
  })

  ipcMain.handle('plugin:manifest-template', () => PLUGIN_MANIFEST_TEMPLATE)

  // 社区插件下载：一键静默保存 .cwplugin 并自动安装启用，和 Zotero 的插件安装体验一致。
  ipcMain.handle('plugin:download', async (_event, manifest: unknown): Promise<PluginDownloadResult> => {
    const normalized = normalizeManifest(manifest)
    const emit = (percent: number, stage: string): void => {
      const payload: PluginDownloadProgress = { pluginId: normalized.id, percent, stage }
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) window.webContents.send('plugin:download-progress', payload)
      }
    }

    emit(8, '正在准备插件包')
    const downloadDir = getDownloadDir()
    const filePath = join(downloadDir, `${normalized.id}-${normalized.version}.cwplugin`)
    emit(36, `写入 ${downloadDir}`)
    writeFileSync(filePath, JSON.stringify(normalized, null, 2), 'utf8')
    emit(68, '正在安装插件')
    const result = installDownloadedManifest(getPluginRoot(), normalized, filePath, app.getVersion())
    emit(90, '正在启用插件')
    notifyPluginChanged()
    emit(100, '完成')
    return result
  })
}
