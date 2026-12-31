/**
 * 应用内更新（设置 → 关于 → 检查更新）：
 * - 从 GitHub Releases 拉取最新版本，与当前 app.getVersion() 比较；
 * - 按当前构建自动选择安装包（标准版 / 精简版），下载到 userData/updates 并回报进度；
 * - 下载完成后以静默方式启动 NSIS 安装包（/S），退出当前进程由安装器覆盖升级。
 * 覆盖安装不会触碰用户数据：默认数据目录已在 userDataLocation.ts 固定为 %APPDATA%/cite-weave，
 * 自定义数据目录记录在 %APPDATA%/cite-weave-data-location.json，升级后照常读取。
 */
import { app, BrowserWindow, ipcMain, net, shell } from 'electron'
import { createWriteStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { finished } from 'node:stream/promises'
import { spawn } from 'node:child_process'
import type {
  AppUpdateAsset,
  AppUpdateCheckResult,
  AppUpdateDownloadResult,
  AppUpdateProgress
} from '../shared/updateTypes'

const REPO = 'csy540010-dotcom/cite-weave'
const RELEASE_API = `https://api.github.com/repos/${REPO}/releases/latest`
const RELEASE_PAGE = `https://github.com/${REPO}/releases/latest`
const DOWNLOAD_TIMEOUT_MS = 30 * 60 * 1000

function parseVersion(value: string | undefined | null): [number, number, number] | null {
  if (!value) return null
  const match = /v?(\d+)\.(\d+)\.(\d+)/.exec(String(value).trim())
  if (!match) return null
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

/** 返回 latest 是否比 current 新。 */
function isNewerVersion(
  latest: [number, number, number] | null,
  current: [number, number, number] | null
): boolean {
  const a = latest
  const b = current
  if (!a || !b) return false
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i]
  }
  return false
}

/** 精简版没有内置 pdf2zh 运行时；标准版有。 */
function detectLiteBuild(): boolean {
  if (!app.isPackaged) return false
  try {
    return !existsSync(join(process.resourcesPath, 'pdf2zh-runtime'))
  } catch {
    return false
  }
}

function updatesDir(): string {
  const dir = join(app.getPath('userData'), 'updates')
  mkdirSync(dir, { recursive: true })
  return dir
}

function emitProgress(progress: AppUpdateProgress): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('app-update:progress', progress)
  }
}

function pickAsset(
  assets: Array<{ name?: string; size?: number; browser_download_url?: string }>,
  isLite: boolean
): AppUpdateAsset | undefined {
  const candidates = assets
    .filter(
      (asset) =>
        typeof asset.name === 'string' &&
        typeof asset.browser_download_url === 'string' &&
        /\.exe$/i.test(asset.name)
    )
    .map((asset) => ({
      name: String(asset.name),
      size: Number(asset.size) || 0,
      downloadUrl: String(asset.browser_download_url)
    }))
  const standard = candidates.find((asset) => /setup\.exe$/i.test(asset.name))
  const lite = candidates.find((asset) => /setup-lite\.exe$/i.test(asset.name))
  const chosen = isLite ? lite ?? standard : standard ?? lite
  if (!chosen) return undefined
  return { ...chosen, kind: /setup-lite\.exe$/i.test(chosen.name) ? 'lite' : 'standard' }
}

export async function checkForAppUpdate(): Promise<AppUpdateCheckResult> {
  const currentVersion = app.getVersion()
  const isLite = detectLiteBuild()
  if (!app.isPackaged) {
    return {
      ok: false,
      currentVersion,
      isLite,
      error: '开发模式不支持应用内更新，请使用安装版检查更新。'
    }
  }
  try {
    const response = await net.fetch(RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `CiteWeave/${currentVersion}`
      },
      signal: AbortSignal.timeout(15_000)
    })
    if (!response.ok) {
      return {
        ok: false,
        currentVersion,
        isLite,
        error:
          response.status === 404
            ? '暂时没有可用的发布版本。'
            : `检查更新失败（HTTP ${response.status}），请检查网络或代理设置。`
      }
    }
    const release = (await response.json()) as {
      tag_name?: string
      name?: string
      body?: string
      html_url?: string
      published_at?: string
      assets?: Array<{ name?: string; size?: number; browser_download_url?: string }>
    }
    const latestVersion = String(release.tag_name || '').replace(/^v/i, '')
    const latestParts = parseVersion(latestVersion)
    const currentParts = parseVersion(currentVersion)
    if (!latestParts) {
      return { ok: false, currentVersion, isLite, error: '读取最新版本号失败。' }
    }
    const hasUpdate = isNewerVersion(latestParts, currentParts)
    return {
      ok: true,
      currentVersion,
      latestVersion,
      hasUpdate,
      isLite,
      releaseName: release.name || `v${latestVersion}`,
      releaseNotes: typeof release.body === 'string' ? release.body.slice(0, 4000) : '',
      publishedAt: release.published_at,
      releaseUrl: release.html_url || RELEASE_PAGE,
      asset: hasUpdate ? pickAsset(release.assets || [], isLite) : undefined
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      currentVersion,
      isLite,
      error: /abort|timeout/i.test(message)
        ? '检查更新超时，请检查网络后重试。'
        : '无法连接 GitHub Releases，请检查网络或代理后重试。'
    }
  }
}

export async function downloadAppUpdate(): Promise<AppUpdateDownloadResult> {
  if (!app.isPackaged) return { ok: false, error: '开发模式不支持应用内更新。' }
  try {
    const info = await checkForAppUpdate()
    if (!info.ok) return { ok: false, error: info.error || '检查更新失败。' }
    if (!info.hasUpdate) return { ok: false, error: '当前已是最新版本。' }
    const asset = info.asset
    if (!asset) return { ok: false, error: '未找到与当前版本匹配的安装包，请前往 Releases 页面手动下载。' }
    if (!/^https:\/\/github\.com\/csy540010-dotcom\/cite-weave\//i.test(asset.downloadUrl)) {
      return { ok: false, error: '安装包下载地址校验失败，已取消下载。' }
    }

    const dir = updatesDir()
    // 清理历史安装包，避免占空间
    try {
      for (const name of readdirSync(dir)) {
        if (/\.exe$|\.part$/i.test(name)) rmSync(join(dir, name), { force: true })
      }
    } catch {
      // 清理失败不影响本次下载
    }
    const filePath = join(dir, asset.name)
    const partPath = `${filePath}.part`

    emitProgress({ phase: 'downloading', received: 0, total: asset.size || 0, percent: 0 })
    const response = await net.fetch(asset.downloadUrl, {
      headers: { 'User-Agent': `CiteWeave/${app.getVersion()}` },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      redirect: 'follow'
    })
    if (!response.ok || !response.body) {
      emitProgress({ phase: 'error', received: 0, total: asset.size || 0, percent: 0 })
      return { ok: false, error: `下载安装包失败（HTTP ${response.status}）。` }
    }
    const total = Number(response.headers.get('content-length') || 0) || asset.size || 0
    const out = createWriteStream(partPath)
    const reader = response.body.getReader()
    let received = 0
    let lastEmit = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value && value.byteLength > 0) {
          const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          if (!out.write(buf)) {
            await new Promise<void>((resolve) => out.once('drain', () => resolve()))
          }
          received += buf.byteLength
          const now = Date.now()
          if (now - lastEmit >= 220) {
            lastEmit = now
            emitProgress({
              phase: 'downloading',
              received,
              total,
              percent: total > 0 ? Math.min(99, Math.round((received / total) * 100)) : 0
            })
          }
        }
      }
    } finally {
      out.end()
    }
    await finished(out)
    if (asset.size > 0 && received !== asset.size) {
      rmSync(partPath, { force: true })
      emitProgress({ phase: 'error', received, total: asset.size, percent: 0 })
      return { ok: false, error: '安装包下载不完整，请稍后重试。' }
    }
    emitProgress({ phase: 'verifying', received, total: total || received, percent: 99 })
    renameSync(partPath, filePath)
    const sizeOnDisk = statSync(filePath).size
    if (asset.size > 0 && sizeOnDisk !== asset.size) {
      rmSync(filePath, { force: true })
      return { ok: false, error: '安装包校验失败，请重试。' }
    }
    emitProgress({
      phase: 'ready',
      received: sizeOnDisk,
      total: total || sizeOnDisk,
      percent: 100,
      message: asset.name
    })
    return { ok: true, filePath }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    emitProgress({ phase: 'error', received: 0, total: 0, percent: 0 })
    return {
      ok: false,
      error: /abort|timeout/i.test(message) ? '下载超时，请检查网络后重试。' : `下载失败：${message}`
    }
  }
}

export function installDownloadedUpdate(): { ok: boolean; error?: string } {
  if (!app.isPackaged) return { ok: false, error: '开发模式不支持应用内更新。' }
  try {
    const dir = updatesDir()
    const files = readdirSync(dir).filter((name) => /\.exe$/i.test(name))
    if (files.length === 0) return { ok: false, error: '未找到已下载的安装包，请重新下载。' }
    const latest = files
      .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0]
    const filePath = join(dir, latest.name)
    emitProgress({ phase: 'installing', received: 0, total: 0, percent: 100 })
    // 静默参数由 child_process 直接传给 NSIS，不经过 shell，不会被路径转换
    const child = spawn(filePath, ['/S'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })
    child.unref()
    // 留出时间让安装器启动，再退出当前进程释放被占用的 CiteWeave.exe / app.asar
    setTimeout(() => {
      app.quit()
    }, 900)
    return { ok: true }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    emitProgress({ phase: 'error', received: 0, total: 0, percent: 0, message })
    return { ok: false, error: `启动安装程序失败：${message}` }
  }
}

export function registerAppUpdateHandlers(): void {
  ipcMain.handle('app-update:version', () => ({
    version: app.getVersion(),
    isLite: detectLiteBuild(),
    packaged: app.isPackaged
  }))
  ipcMain.handle('app-update:check', () => checkForAppUpdate())
  ipcMain.handle('app-update:download', () => downloadAppUpdate())
  ipcMain.handle('app-update:install', () => installDownloadedUpdate())
  ipcMain.handle('app-update:open-release', async () => {
    try {
      await shell.openExternal(RELEASE_PAGE)
      return { ok: true }
    } catch {
      return { ok: false }
    }
  })
}
