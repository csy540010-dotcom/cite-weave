/**
 * WPS 文字 JS 加载项登记（主进程）。
 *
 * 个人版 WPS 不提供 KWPS.Application COM 自动化，也默认不带 VBA，
 * 因此 WPS 侧的「可见插件 + 插入引用/交叉引用」通过 WPS 原生 JS 加载项实现：
 * - 加载项资源（manifest.xml / ribbon.xml / index.html / main.js）由本地连接器
 *   以 http://127.0.0.1:<port>/wps-addon/ 直接分发（见 connectorServer.ts），
 *   省去额外端口，也保证端口/令牌每次启动都是最新的；
 * - 在 %APPDATA%\kingsoft\wps\jsaddons\publish.xml 里以 <jspluginonline> 登记，
 *   保留其它已装加载项；
 * - WPS 启动时读取 publish.xml，首次加载会弹出「是否信任」提示，点确定后
 *   顶部功能区即出现「CiteWeave」选项卡。
 */
import { app } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const WPS_ADDIN_NAME = 'CiteWeave'
export const WPS_ADDIN_VERSION = '1.0.0'

export type WpsAddinInstallResult = {
  installed: boolean
  url?: string
  publishXml?: string
  error?: string
}

function appDataDir(): string {
  return process.env['APPDATA'] || join(homedir(), 'AppData', 'Roaming')
}

export function wpsJsAddonsDir(): string {
  return join(appDataDir(), 'kingsoft', 'wps', 'jsaddons')
}

/** 旧版本把加载项文件写到本地目录登记，现已改为连接器在线分发，清理遗留目录。 */
function legacyAddinDir(): string {
  return join(wpsJsAddonsDir(), `${WPS_ADDIN_NAME}_${WPS_ADDIN_VERSION}`)
}

export function wpsAddonUrl(port: number): string {
  return `http://127.0.0.1:${port}/wps-addon/`
}

function resolveAddonSource(file: string): string | null {
  const candidates = [
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'wps-addin', file),
    join(process.resourcesPath, 'resources', 'wps-addin', file),
    join(app.getAppPath(), 'resources', 'wps-addin', file)
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function publishEntryLine(port: number): string {
  return `  <jspluginonline name="${WPS_ADDIN_NAME}" type="wps" url="${wpsAddonUrl(port)}" enable="enable_dev" install="null"/>`
}

/** 把 CiteWeave 加载项写入 publish.xml，保留其它已有加载项。 */
function upsertPublishXml(publishPath: string, port: number): void {
  const entry = publishEntryLine(port)
  let xml = existsSync(publishPath) ? readFileSync(publishPath, 'utf8') : ''
  if (!xml.trim()) {
    xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<jsplugins>\n${entry}\n</jsplugins>\n`
  } else {
    // 去掉旧的 CiteWeave 登记（本地目录式或旧的在线地址），避免重复或端口过期。
    xml = xml.replace(
      /^[ \t]*<jsplugin(?:online)?\b[^>]*\bname="CiteWeave"[^>]*\/>[ \t]*\r?\n?/gm,
      ''
    )
    if (/<\/jsplugins>/i.test(xml)) {
      xml = xml.replace(/<\/jsplugins>/i, `${entry}\n</jsplugins>`)
    } else {
      xml = `${xml.trimEnd()}\n</jsplugins>\n`
    }
  }
  writeFileSync(publishPath, xml, 'utf8')
}

/** 登记/更新 WPS 加载项；每次应用启动（连接器就绪后）调用一次。 */
export function installWpsAddin(port: number, _token?: string): WpsAddinInstallResult {
  if (process.platform !== 'win32') {
    return { installed: false, error: 'WPS 加载项仅支持 Windows。' }
  }
  try {
    const required = ['manifest.xml', 'ribbon.xml', 'index.html', 'main.js']
    const missing = required.filter((file) => !resolveAddonSource(file))
    if (missing.length) {
      return { installed: false, error: `未找到 WPS 加载项资源文件：${missing.join('、')}` }
    }
    const legacy = legacyAddinDir()
    if (existsSync(legacy)) {
      try {
        rmSync(legacy, { recursive: true, force: true })
      } catch {
        // 被占用时忽略，不影响在线登记。
      }
    }
    const publishPath = join(wpsJsAddonsDir(), 'publish.xml')
    upsertPublishXml(publishPath, port)
    return { installed: true, url: wpsAddonUrl(port), publishXml: publishPath }
  } catch (error) {
    return {
      installed: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
