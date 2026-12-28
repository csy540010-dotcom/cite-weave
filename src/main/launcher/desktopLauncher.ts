/**
 * 桌面启动器（官方可选插件能力）：
 * - 扫描当前用户桌面、公共桌面与开始菜单中的快捷方式作为「候选」；
 * - 由用户自行勾选要映射到右侧边栏启动器的程序（也可手动添加 .lnk / .url / .exe / .bat / .cmd）；
 * - 只允许启动用户已选择且实际存在的项，通过 shell.openPath 交给系统执行；
 * - 不下载、不安装软件，不执行任意命令行。
 */
import { app, dialog, ipcMain, nativeImage, shell } from 'electron'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
  type Dirent
} from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'
import type {
  LauncherApp,
  LauncherAppSource,
  LauncherLaunchResult,
  LauncherListResult
} from '../../shared/launcherTypes'
import { OFFICIAL_PLUGIN_IDS } from '../../shared/pluginTypes'
import { getOfficialPluginSetting, isOfficialPluginEnabled } from '../plugins/pluginManager'

const ALLOWED_EXTENSIONS = new Set(['.lnk', '.url', '.exe', '.bat', '.cmd', '.appref-ms'])
const SKIP_DIR_NAMES = new Set(['startup', '启动'])
const SKIP_NAME_PATTERN = /(unins|卸载|帮助|help|readme|说明|文档|website|官网|网站|license|许可)/i
const MAX_SCAN_DEPTH = 5
const MAX_CANDIDATES = 2000

type CustomApp = { path: string; name: string; ext: string }
type LauncherDataFile = {
  version: 2
  /** 用户勾选映射到启动器的程序路径（保持选择顺序）。 */
  selectedPaths: string[]
  /** 用户通过文件选择框手动添加的程序入口（作为候选保留）。 */
  customApps: CustomApp[]
}
type LegacyDataFile = {
  version?: number
  customApps?: CustomApp[]
  hiddenPaths?: string[]
  selectedPaths?: string[]
}

type ScannedEntry = {
  path: string
  name: string
  ext: string
  source: LauncherAppSource
}

let candidateApps: LauncherApp[] = []
let candidateMap = new Map<string, LauncherApp>()
let candidateScannedAt = ''
let candidateErrors: string[] = []
let candidateFlags = ''
let scanning: Promise<void> | null = null
const iconCache = new Map<string, string | undefined>()

function dataDir(): string {
  return join(app.getPath('userData'), 'launcher')
}

function dataFile(): string {
  return join(dataDir(), 'launcher-data.json')
}

function pathKey(value: string): string {
  return resolve(value).toLowerCase()
}

function normalizeCustomApps(value: unknown): CustomApp[] {
  if (!Array.isArray(value)) return []
  const out: CustomApp[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const raw = item as Partial<CustomApp>
    if (typeof raw.path !== 'string' || !raw.path.trim()) continue
    const target = resolve(raw.path)
    const key = pathKey(target)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({
      path: target,
      name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : basename(target, extname(target)),
      ext: typeof raw.ext === 'string' && raw.ext ? raw.ext : extname(target).slice(1).toLowerCase()
    })
  }
  return out
}

function normalizePathList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) continue
    const target = resolve(item)
    const key = pathKey(target)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(target)
  }
  return out
}

function readData(): LauncherDataFile {
  const file = dataFile()
  if (!existsSync(file)) return { version: 2, selectedPaths: [], customApps: [] }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as LegacyDataFile | null
    const customApps = normalizeCustomApps(parsed?.customApps)
    if (parsed && parsed.version === 2) {
      return { version: 2, selectedPaths: normalizePathList(parsed.selectedPaths), customApps }
    }
    // 旧版（v1）扫描结果即列表：升级后改由用户自行选择；此前手动添加的项默认保留为已选择。
    return { version: 2, selectedPaths: customApps.map((item) => item.path), customApps }
  } catch {
    return { version: 2, selectedPaths: [], customApps: [] }
  }
}

function writeData(data: LauncherDataFile): void {
  mkdirSync(dataDir(), { recursive: true })
  const tmp = `${dataFile()}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  renameSync(tmp, dataFile())
}

function appIdFor(path: string): string {
  return createHash('sha1').update(pathKey(path)).digest('hex').slice(0, 16)
}

function cleanShortcutName(fileName: string): string {
  return basename(fileName, extname(fileName))
    .replace(/\s*[-–—]\s*(快捷方式|Shortcut)$/i, '')
    .replace(/\.(lnk|url|exe|bat|cmd|appref-ms)$/i, '')
    .trim() || basename(fileName)
}

function shouldSkipFile(fileName: string): boolean {
  if (fileName.startsWith('.') || fileName.startsWith('~$')) return true
  return SKIP_NAME_PATTERN.test(fileName)
}

function walkDirectory(
  dir: string,
  source: LauncherAppSource,
  depth: number,
  out: ScannedEntry[],
  errors: string[]
): void {
  if (!dir || !existsSync(dir) || depth > MAX_SCAN_DEPTH || out.length >= MAX_CANDIDATES) return
  let entries: Dirent[]
  try {
    entries = readdirSync(dir, { withFileTypes: true }) as Dirent[]
  } catch (error) {
    errors.push(`无法读取目录：${dir}（${error instanceof Error ? error.message : '未知错误'}）`)
    return
  }
  for (const entry of entries) {
    if (out.length >= MAX_CANDIDATES) return
    if (entry.isSymbolicLink()) continue
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (SKIP_DIR_NAMES.has(entry.name.toLowerCase())) continue
      walkDirectory(fullPath, source, depth + 1, out, errors)
      continue
    }
    const ext = extname(entry.name).toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(ext)) continue
    if (ext !== '.lnk' && ext !== '.url') continue
    if (shouldSkipFile(entry.name)) continue
    out.push({ path: fullPath, name: cleanShortcutName(entry.name), ext: ext.slice(1), source })
  }
}

function imageToIconUrl(image: Electron.NativeImage): string | undefined {
  try {
    if (!image || image.isEmpty()) return undefined
    const size = image.getSize()
    const resized = size.width === 32 && size.height === 32 ? image : image.resize({ width: 32, height: 32 })
    return resized.toDataURL()
  } catch {
    return undefined
  }
}

/** 从图片文件（.ico / .png / .jpg）读取原生图标。 */
function iconFromImageFile(iconPath: string): string | undefined {
  try {
    if (!existsSync(iconPath)) return undefined
    return imageToIconUrl(nativeImage.createFromPath(iconPath))
  } catch {
    return undefined
  }
}

/** 用系统接口读取可执行文件自身嵌入的图标。 */
let iconQueue = Promise.resolve()
async function iconFromExecutable(targetPath: string): Promise<string | undefined> {
  const task = iconQueue.then(() => extractIcon(targetPath))
  iconQueue = task.then(() => undefined, () => undefined)
  return task
}

async function extractIcon(targetPath: string): Promise<string | undefined> {
  try {
    // Electron sometimes returns the generic application icon for a Windows executable.
    if (process.platform === 'win32' && extname(targetPath).toLowerCase() === '.exe') {
      const png = await new Promise<string>(resolveIcon => {
        execFile(join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
          ['-NoProfile', '-NonInteractive', '-Command',
            'Add-Type -AssemblyName System.Drawing; $i=[Drawing.Icon]::ExtractAssociatedIcon($env:CW_ICON_FILE); if($i){$b=$i.ToBitmap(); $s=New-Object IO.MemoryStream; $b.Save($s,[Drawing.Imaging.ImageFormat]::Png); [Console]::Write([Convert]::ToBase64String($s.ToArray())); $s.Dispose(); $b.Dispose(); $i.Dispose()}'],
          { windowsHide: true, timeout: 5000, env: { ...process.env, CW_ICON_FILE: targetPath } },
          (error, stdout) => resolveIcon(error ? '' : stdout.trim()))
      })
      if (png.startsWith('iVBOR')) return 'data:image/png;base64,' + png
    }
    const icon = await app.getFileIcon(targetPath, { size: 'large' })
    return imageToIconUrl(icon)
  } catch {
    return undefined
  }
}

/** 解析 .lnk 的目标程序与自定义图标位置。 */
function readShortcutInfo(shortcutPath: string): { target?: string; iconPath?: string } {
  try {
    const info = shell.readShortcutLink(shortcutPath)
    let target = typeof info.target === 'string' ? info.target.trim() : ''
    if (target && !existsSync(target)) target = ''
    let iconPath = typeof info.icon === 'string' ? info.icon.trim() : ''
    if (iconPath.includes(',')) iconPath = iconPath.slice(0, iconPath.lastIndexOf(',')).trim()
    iconPath = iconPath.replace(/^"|"$/g, '')
    return { target: target || undefined, iconPath: iconPath || undefined }
  } catch {
    return {}
  }
}

/** 解析 .url（Internet 快捷方式）中指定的图标文件。 */
function readUrlShortcutIcon(shortcutPath: string): string | undefined {
  try {
    const raw = readFileSync(shortcutPath, 'utf8').replace(/^\uFEFF/, '')
    const match = raw.match(/^IconFile=(.+)$/mi)
    if (!match || !match[1]) return undefined
    const candidate = match[1].trim().replace(/^"|"$/g, '').split(',')[0].trim()
    if (!candidate || !existsSync(candidate)) return undefined
    return /\.(ico|png|jpg|jpeg)$/i.test(candidate) ? candidate : undefined
  } catch {
    return undefined
  }
}

const IMAGE_ICON_EXT = /\.(ico|png|jpg|jpeg)$/i

async function iconFor(path: string): Promise<string | undefined> {
  if (iconCache.has(path)) return iconCache.get(path)
  let url: string | undefined
  const ext = extname(path).toLowerCase()
  try {
    if (ext === '.lnk') {
      let { target, iconPath } = readShortcutInfo(path)
      if (target && extname(target).toLowerCase() === '.lnk') {
        const nested = readShortcutInfo(target)
        target = nested.target
        iconPath = iconPath || nested.iconPath
      }
      // 1) 快捷方式指定的 .ico 图标
      if (iconPath && IMAGE_ICON_EXT.test(iconPath)) url = iconFromImageFile(iconPath)
      // 2) 目标程序自身的原生图标（.exe 嵌入图标 / .ico 等）
      if (!url && target && existsSync(target)) {
        if (extname(target).toLowerCase() === '.exe') url = await iconFromExecutable(target)
        else if (IMAGE_ICON_EXT.test(target)) url = iconFromImageFile(target)
        else url = await iconFromExecutable(target)
      }
      // 3) 回退到快捷方式本身的系统图标
      if (!url) url = await iconFromExecutable(path)
    } else if (ext === '.url') {
      const iconPath = readUrlShortcutIcon(path)
      if (iconPath) url = iconFromImageFile(iconPath)
      if (!url) url = await iconFromExecutable(path)
    } else if (IMAGE_ICON_EXT.test(path)) {
      url = iconFromImageFile(path)
      if (!url) url = await iconFromExecutable(path)
    } else {
      url = await iconFromExecutable(path)
    }
  } catch {
    url = undefined
  }
  iconCache.set(path, url)
  return url
}

function scanFlags(): string {
  const scanDesktop = getOfficialPluginSetting<boolean>(OFFICIAL_PLUGIN_IDS.desktopLauncher, 'scanDesktop') !== false
  const scanStartMenu = getOfficialPluginSetting<boolean>(OFFICIAL_PLUGIN_IDS.desktopLauncher, 'scanStartMenu') !== false
  return `${scanDesktop ? '1' : '0'}|${scanStartMenu ? '1' : '0'}`
}

async function scanCandidates(): Promise<void> {
  const flags = scanFlags()
  const scanDesktop = flags.startsWith('1|')
  const scanStartMenu = flags.endsWith('|1')
  const errors: string[] = []
  const found: ScannedEntry[] = []

  if (scanDesktop) {
    const desktop = app.getPath('desktop')
    walkDirectory(desktop, 'desktop', 0, found, errors)
    const publicDesktop = process.env.PUBLIC ? join(process.env.PUBLIC, 'Desktop') : ''
    if (publicDesktop && existsSync(publicDesktop)) {
      walkDirectory(publicDesktop, 'public-desktop', 0, found, errors)
    }
  }
  if (scanStartMenu && process.platform === 'win32') {
    const userPrograms = join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs')
    walkDirectory(userPrograms, 'start-menu', 0, found, errors)
    const commonPrograms = process.env.ProgramData
      ? join(process.env.ProgramData, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
      : ''
    if (commonPrograms && existsSync(commonPrograms)) {
      walkDirectory(commonPrograms, 'start-menu', 0, found, errors)
    }
  }

  // 全量保留候选，不做按名称截断（避免「微信」等靠后的程序被截掉）；
  // 同名快捷方式按 用户桌面 > 公共桌面 > 开始菜单 的优先级去重。
  const seenPath = new Map<string, ScannedEntry>()
  const seenName = new Set<string>()
  for (const entry of found) {
    const key = pathKey(entry.path)
    if (seenPath.has(key)) continue
    const nameKey = entry.name.toLowerCase()
    if (seenName.has(nameKey)) continue
    seenName.add(nameKey)
    seenPath.set(key, entry)
  }

  const data = readData()
  for (const custom of data.customApps) {
    const target = resolve(custom.path)
    if (!existsSync(target)) continue
    const key = pathKey(target)
    const entry: ScannedEntry = {
      path: target,
      name: custom.name || cleanShortcutName(target),
      ext: custom.ext || extname(target).slice(1).toLowerCase(),
      source: 'custom'
    }
    // 手动添加的路径与扫描结果重合时，以手动添加来源展示。
    seenPath.set(key, entry)
  }

  const sourceOrder: Record<LauncherAppSource, number> = {
    desktop: 0,
    'public-desktop': 1,
    'start-menu': 2,
    custom: 3
  }
  const list = Array.from(seenPath.values())
    .sort((a, b) =>
      sourceOrder[a.source] - sourceOrder[b.source] || a.name.localeCompare(b.name, 'zh-CN'))
    .slice(0, MAX_CANDIDATES)
  candidateApps = list.map((entry) => ({
    id: appIdFor(entry.path),
    name: entry.name,
    path: entry.path,
    ext: entry.ext,
    source: entry.source
  }))
  candidateMap = new Map(candidateApps.map((item) => [pathKey(item.path), item]))
  candidateErrors = errors
  candidateFlags = flags
  candidateScannedAt = new Date().toISOString()
}

async function ensureCandidates(force: boolean): Promise<void> {
  const flags = scanFlags()
  if (!force && candidateScannedAt && candidateFlags === flags) return
  if (scanning) {
    await scanning
    if (!force && candidateScannedAt && candidateFlags === flags) return
  }
  scanning = scanCandidates().finally(() => {
    scanning = null
  })
  await scanning
}

function selectedAppList(): LauncherApp[] {
  const data = readData()
  const out: LauncherApp[] = []
  const seen = new Set<string>()
  for (const rawPath of data.selectedPaths) {
    const key = pathKey(rawPath)
    if (seen.has(key)) continue
    const candidate = candidateMap.get(key)
    if (!candidate) continue
    seen.add(key)
    out.push({ ...candidate })
  }
  return out
}

function disabledResult(): LauncherListResult {
  return { enabled: false, apps: [], scannedAt: '', errors: [] }
}

function resetCache(): void {
  candidateApps = []
  candidateMap = new Map()
  candidateScannedAt = ''
  candidateErrors = []
  candidateFlags = ''
}

async function listLauncherApps(force = false): Promise<LauncherListResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) {
    resetCache()
    return disabledResult()
  }
  await ensureCandidates(force)
  return {
    enabled: true,
    apps: selectedAppList(),
    scannedAt: candidateScannedAt,
    errors: candidateErrors
  }
}

async function listLauncherCandidates(force = false): Promise<LauncherListResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) {
    resetCache()
    return disabledResult()
  }
  await ensureCandidates(force)
  return {
    enabled: true,
    apps: candidateApps.map((item) => ({ ...item })),
    scannedAt: candidateScannedAt,
    errors: candidateErrors
  }
}

async function setSelectedLauncherApps(rawPaths: unknown): Promise<LauncherListResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) {
    resetCache()
    return disabledResult()
  }
  await ensureCandidates(false)
  const requested = normalizePathList(rawPaths)
  const selected: string[] = []
  const seen = new Set<string>()
  for (const rawPath of requested) {
    const key = pathKey(rawPath)
    if (seen.has(key)) continue
    const candidate = candidateMap.get(key)
    if (!candidate) continue
    seen.add(key)
    selected.push(candidate.path)
  }
  const data = readData()
  data.selectedPaths = selected
  writeData(data)
  return {
    enabled: true,
    apps: selectedAppList(),
    scannedAt: candidateScannedAt,
    errors: candidateErrors
  }
}

async function getLauncherIcon(rawPath: unknown): Promise<string> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) return ''
  if (typeof rawPath !== 'string' || !rawPath.trim()) return ''
  if (!candidateScannedAt) await ensureCandidates(false)
  const candidate = candidateMap.get(pathKey(rawPath))
  if (!candidate) return ''
  return (await iconFor(candidate.path)) || ''
}

/** 校验并返回用户已添加到启动器的候选程序（供窗口映射使用）。 */
export async function getSelectedLauncherApp(rawPath: string): Promise<LauncherApp | null> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) return null
  if (typeof rawPath !== 'string' || !rawPath.trim()) return null
  await ensureCandidates(false)
  const key = pathKey(resolve(rawPath))
  const data = readData()
  if (!data.selectedPaths.some((item) => pathKey(item) === key)) return null
  return candidateMap.get(key) || null
}

export async function launchLauncherApp(rawPath: string): Promise<LauncherLaunchResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) {
    return { ok: false, error: '桌面启动器插件已在插件页禁用，请先启用。' }
  }
  if (typeof rawPath !== 'string' || !rawPath.trim()) return { ok: false, error: '缺少程序路径。' }
  const target = resolve(rawPath)
  await ensureCandidates(false)
  const key = pathKey(target)
  const candidate = candidateMap.get(key)
  if (!candidate) return { ok: false, error: '该程序不在桌面或开始菜单候选中，请重新选择。' }
  const data = readData()
  if (!data.selectedPaths.some((item) => pathKey(item) === key)) {
    return { ok: false, error: '该程序尚未添加到启动器，请先在「添加程序」中勾选并保存。' }
  }
  if (!existsSync(candidate.path)) return { ok: false, error: '程序路径不存在或已移动，请刷新后重新选择。' }
  try {
    const error = await shell.openPath(candidate.path)
    if (error) return { ok: false, error }
    return { ok: true }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function addLauncherApps(): Promise<LauncherListResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) {
    resetCache()
    return disabledResult()
  }
  const result = await dialog.showOpenDialog({
    title: '添加程序或快捷方式',
    buttonLabel: '添加',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: '程序与快捷方式', extensions: ['lnk', 'url', 'exe', 'bat', 'cmd', 'appref-ms'] },
      { name: '所有文件', extensions: ['*'] }
    ]
  })
  if (result.canceled || result.filePaths.length === 0) return listLauncherCandidates(false)
  const data = readData()
  const existing = new Set(data.customApps.map((item) => pathKey(item.path)))
  const errors: string[] = []
  for (const filePath of result.filePaths) {
    const target = resolve(filePath)
    if (!existsSync(target)) {
      errors.push(`文件不存在：${target}`)
      continue
    }
    const ext = extname(target).toLowerCase()
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      errors.push(`不支持的文件类型：${basename(target)}`)
      continue
    }
    try {
      if (!statSync(target).isFile()) continue
    } catch {
      continue
    }
    const key = pathKey(target)
    if (!existing.has(key)) {
      existing.add(key)
      data.customApps.push({ path: target, name: cleanShortcutName(target), ext: ext.slice(1) })
    }
    iconCache.delete(target)
  }
  writeData(data)
  // 重新扫描候选并返回候选列表；是否勾选由用户在「添加程序」中确认后保存。
  await ensureCandidates(true)
  return {
    enabled: true,
    apps: candidateApps.map((item) => ({ ...item })),
    scannedAt: candidateScannedAt,
    errors: [...candidateErrors, ...errors]
  }
}

async function removeLauncherApp(rawPath: unknown): Promise<LauncherListResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) {
    resetCache()
    return disabledResult()
  }
  if (typeof rawPath !== 'string' || !rawPath.trim()) return listLauncherApps(false)
  const key = pathKey(rawPath)
  const data = readData()
  data.selectedPaths = data.selectedPaths.filter((item) => pathKey(item) !== key)
  writeData(data)
  return listLauncherApps(false)
}

export function registerLauncherHandlers(): void {
  ipcMain.handle('launcher:list', () => listLauncherApps())
  ipcMain.handle('launcher:refresh', () => listLauncherApps(true))
  ipcMain.handle('launcher:candidates', (_event, force: unknown) => listLauncherCandidates(Boolean(force)))
  ipcMain.handle('launcher:set-selected', (_event, paths: unknown) => setSelectedLauncherApps(paths))
  ipcMain.handle('launcher:icon', (_event, rawPath: unknown) => getLauncherIcon(rawPath))
  ipcMain.handle('launcher:launch', (_event, rawPath: unknown) =>
    launchLauncherApp(typeof rawPath === 'string' ? rawPath : ''))
  ipcMain.handle('launcher:add', () => addLauncherApps())
  ipcMain.handle('launcher:remove', (_event, rawPath: unknown) => removeLauncherApp(rawPath))
}
