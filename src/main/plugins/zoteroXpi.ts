import { inflateRawSync } from 'node:zlib'
import type {
  PluginCategory,
  PluginManifest,
  PluginSettingDefinition,
  ZoteroPluginInfo
} from '../../shared/pluginTypes'

const MAX_ZIP_ENTRIES = 6000
const MAX_ZIP_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_PREF_SETTINGS = 40
const MAX_SCRIPT_SCAN_BYTES = 24 * 1024 * 1024
const MAX_PREF_STORE = 500

/** 常见偏好项的中文标签；未登记的直接显示原 key。 */
const PREF_LABELS: Record<string, string> = {
  enable: '启用功能',
  apiBase: 'API 地址',
  apiKey: 'API 密钥',
  model: '模型',
  systemPrompt: '系统提示词',
  logLevel: '日志级别',
  sidebarLayout: '侧栏布局',
  temperaturePrimary: '主模型温度',
  maxTokensPrimary: '主模型最大 Token',
  language: '语言',
  theme: '主题',
  provider: '服务提供方',
  shortcutOpenStandalone: '打开独立对话快捷键',
  shortcutScreenshotAsk: '截图提问快捷键'
}

/** Zotero 插件常见运行时依赖：导入时静态扫描，仅用于兼容性提示，不执行脚本。 */
const RUNTIME_API_RULES: Array<[string, RegExp]> = [
  ['Zotero.PreferencePanes', /PreferencePanes/],
  ['Zotero.Reader', /Zotero\.Reader\b/],
  ['Zotero.ItemPaneManager', /ItemPaneManager/],
  ['Zotero.Translate', /Zotero\.Translate\b/],
  ['Zotero.HTTP', /Zotero\.HTTP\b/],
  ['Zotero.Items', /Zotero\.Items\b/],
  ['Zotero.Notes', /Zotero\.Notes\b/],
  ['Zotero.Collections', /Zotero\.Collections\b/],
  ['Zotero.Prefs', /Zotero\.Prefs\b/],
  ['Zotero.getMainWindow', /getMainWindow/],
  ['Zotero.File', /Zotero\.File\b/],
  ['Zotero.ProtocolHandler', /ProtocolHandler/],
  ['Services.scriptloader', /scriptloader/],
  ['Components.classes / amIAddonManagerStartup', /Components\.classes|amIAddonManagerStartup/],
  ['MozXULElement / XUL 界面', /MozXULElement|createXULElement/],
  ['zotero-plugin-toolkit', /zotero-plugin-toolkit|BasicTool|DialogHelper/]
]

export type XpiArchive = Map<string, Buffer>

export function isZipBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    (buffer[2] === 0x03 || buffer[2] === 0x05 || buffer[2] === 0x07)
  )
}

/** 读取 ZIP/XPI 全部文件到内存（支持 stored 与 deflate，跳过目录项）。 */
export function readZipEntries(buffer: Buffer): XpiArchive {
  if (!isZipBuffer(buffer)) throw new Error('不是有效的 XPI / ZIP 插件包。')
  let eocd = -1
  const minPos = Math.max(0, buffer.length - 65557)
  for (let i = buffer.length - 22; i >= minPos; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('XPI 插件包结构不完整（找不到目录区）。')

  const entryCount = buffer.readUInt16LE(eocd + 10)
  const cdSize = buffer.readUInt32LE(eocd + 12)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (entryCount === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('暂不支持 ZIP64 格式的插件包。')
  }
  if (entryCount > MAX_ZIP_ENTRIES) throw new Error('插件包文件数量过多。')
  if (cdOffset + cdSize > buffer.length) throw new Error('XPI 插件包目录区越界。')

  const files: XpiArchive = new Map()
  let totalBytes = 0
  let cursor = cdOffset
  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error('XPI 插件包目录项损坏。')
    }
    const flags = buffer.readUInt16LE(cursor + 8)
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const uncompressedSize = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer
      .subarray(cursor + 46, cursor + 46 + nameLength)
      .toString('utf8')
      .replace(/\\/g, '/')
    cursor += 46 + nameLength + extraLength + commentLength

    if (!name || name.endsWith('/')) continue
    if (name.startsWith('/') || name.split('/').includes('..')) continue
    if (flags & 0x1) throw new Error('不支持加密的插件包。')
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('XPI 插件包文件头损坏。')
    }
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    if (dataStart + compressedSize > buffer.length) throw new Error('XPI 插件包内容越界。')
    if (uncompressedSize > MAX_ZIP_TOTAL_BYTES - totalBytes) {
      throw new Error('插件包解压后体积超过 64 MB 限制。')
    }

    const compressed = buffer.subarray(dataStart, dataStart + compressedSize)
    let data: Buffer
    if (method === 0) {
      data = Buffer.from(compressed)
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, {
          maxOutputLength: Math.max(1, Math.min(uncompressedSize || MAX_ZIP_TOTAL_BYTES, MAX_ZIP_TOTAL_BYTES))
        })
      } catch {
        throw new Error('插件包解压失败，文件可能已损坏。')
      }
    } else {
      continue
    }
    totalBytes += data.length
    if (totalBytes > MAX_ZIP_TOTAL_BYTES) throw new Error('插件包解压后体积超过 64 MB 限制。')
    files.set(name, data)
  }
  if (files.size === 0) throw new Error('插件包内没有可读取的文件。')
  return files
}

function parseJsonObject(buffer: Buffer | undefined): Record<string, unknown> | null {
  if (!buffer) return null
  try {
    const parsed: unknown = JSON.parse(buffer.toString('utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function cleanText(value: unknown, max = 2000): string {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || /^__[A-Za-z0-9_]+__$/.test(text)) return ''
  return text.slice(0, max)
}

function rdfTag(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  if (!match) return ''
  return match[1].replace(/<[^>]+>/g, '').trim()
}

type ZoteroSourceFields = {
  addonId: string
  name: string
  version: string
  description: string
  author: string
  homepage?: string
  minVersion?: string
  maxVersion?: string
  updateUrl?: string
}

function readZoteroSource(files: XpiArchive, fallbackName: string): ZoteroSourceFields {
  const webext = parseJsonObject(files.get('manifest.json'))
  const applications = webext?.applications as Record<string, unknown> | undefined
  const bss = webext?.browser_specific_settings as Record<string, unknown> | undefined
  const zotero = (applications?.zotero ?? bss?.zotero) as Record<string, unknown> | undefined
  const installRdf = files.get('install.rdf')?.toString('utf8') ?? ''

  if (!zotero && !installRdf) {
    throw new Error('该插件包不是 Zotero 插件：清单中缺少 applications.zotero 或 install.rdf。')
  }

  if (zotero || webext) {
    const authorRaw = webext?.author
    const author =
      typeof authorRaw === 'string'
        ? cleanText(authorRaw, 200)
        : cleanText((authorRaw as Record<string, unknown> | undefined)?.name, 200)
    return {
      addonId: cleanText(zotero?.id) || cleanText(installRdf && rdfTag(installRdf, 'em:id')),
      name: cleanText(webext?.name, 120) || cleanText(rdfTag(installRdf, 'em:name'), 120) || fallbackName,
      version: cleanText(webext?.version, 40) || cleanText(rdfTag(installRdf, 'em:version'), 40) || '1.0.0',
      description:
        cleanText(webext?.description, 2000) || cleanText(rdfTag(installRdf, 'em:description'), 2000),
      author: author || cleanText(rdfTag(installRdf, 'em:creator'), 200) || 'Zotero 插件作者',
      homepage:
        cleanText(webext?.homepage_url, 500) || cleanText(rdfTag(installRdf, 'em:homepageURL'), 500) || undefined,
      minVersion: cleanText(zotero?.strict_min_version, 40) || undefined,
      maxVersion: cleanText(zotero?.strict_max_version, 40) || undefined,
      updateUrl: cleanText(zotero?.update_url, 500) || undefined
    }
  }

  return {
    addonId: cleanText(rdfTag(installRdf, 'em:id')),
    name: cleanText(rdfTag(installRdf, 'em:name'), 120) || fallbackName,
    version: cleanText(rdfTag(installRdf, 'em:version'), 40) || '1.0.0',
    description: cleanText(rdfTag(installRdf, 'em:description'), 2000),
    author: cleanText(rdfTag(installRdf, 'em:creator'), 200) || 'Zotero 插件作者',
    homepage: cleanText(rdfTag(installRdf, 'em:homepageURL'), 500) || undefined
  }
}

/** 解析 Zotero prefs.js：pref("key", value); */
export function parseZoteroPrefs(text: string): Record<string, string | number | boolean> {
  const prefs: Record<string, string | number | boolean> = {}
  const pattern = /^\s*pref\s*\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*(true|false|-?\d+(?:\.\d+)?|"(?:[^"\\]|\\.)*")\s*\)/gm
  let match: RegExpExecArray | null
  let count = 0
  while ((match = pattern.exec(text)) !== null && count < MAX_PREF_STORE) {
    const key = match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,119}$/.test(key)) continue
    const raw = match[2]
    let value: string | number | boolean
    if (raw === 'true') value = true
    else if (raw === 'false') value = false
    else if (raw.startsWith('"')) {
      try {
        value = JSON.parse(raw) as string
      } catch {
        value = raw.slice(1, -1)
      }
      if (value.length > 2000) value = value.slice(0, 2000)
    } else {
      value = Number(raw)
      if (!Number.isFinite(value)) continue
    }
    prefs[key] = value
    count += 1
  }
  return prefs
}

function buildSettingsFromPrefs(prefs: Record<string, string | number | boolean>): PluginSettingDefinition[] {
  const priority = (key: string): number => {
    if (key in PREF_LABELS) return 0
    if (/api|key|model|prompt|enable|language|shortcut|layout|provider/i.test(key)) return 1
    return 2
  }
  const ordered = Object.entries(prefs).sort((a, b) => priority(a[0]) - priority(b[0]))
  const settings: PluginSettingDefinition[] = []
  for (const [key, value] of ordered) {
    if (settings.length >= MAX_PREF_SETTINGS) break
    const label = (PREF_LABELS[key] ?? key).slice(0, 80)
    const description = `Zotero 偏好设置：${key}`
    if (typeof value === 'boolean') {
      settings.push({ key, label, type: 'boolean', default: value, description })
    } else if (typeof value === 'number') {
      settings.push({ key, label, type: 'number', default: value, description })
    } else {
      settings.push({ key, label, type: 'string', default: value, description })
    }
  }
  return settings
}

function detectCategory(text: string): PluginCategory {
  if (/\bLLM\b|\bAI\b|GPT|ChatGPT|大模型|人工智能|摘要|summary|research agent|chat|ollama/i.test(text)) {
    return 'AI 工具'
  }
  if (/翻译|translate|PDF|高亮|批注|annotation|reader|阅读/i.test(text)) return '阅读增强'
  if (/引用|参考文献|citation|BibTeX|CSL|格式化/i.test(text)) return '文献管理'
  if (/清洗|CSV|数据|export|import|导出|导入/i.test(text)) return '数据处理'
  if (/分享|协作|share|sync/i.test(text)) return '分享插件'
  return '其他'
}

function normalizeVersion(raw: string): string {
  const match = raw.trim().match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?([-+][0-9A-Za-z.-]+)?$/)
  if (!match) return '1.0.0'
  const base = `${match[1]}.${match[2] ?? '0'}.${match[3] ?? '0'}`
  const suffix = (match[4] ?? '').slice(0, 40).replace(/[^0-9A-Za-z.+-]/g, '')
  return `${base}${suffix}`
}

function buildPluginId(addonId: string, name: string, fallbackName: string): string {
  const local = (addonId.split('@')[0] || name || fallbackName)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9-]+$/g, '')
  const slug = (local || 'addon').slice(0, 56)
  return `zotero.${slug}`.slice(0, 64)
}

function normalizeHomepage(value: string | undefined): string | undefined {
  if (!value) return undefined
  try {
    const parsed = new URL(value)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return value
  } catch {
    // ignore
  }
  return undefined
}

function scanRuntimeApis(files: XpiArchive): { apis: string[]; scripts: string[] } {
  const scripts = [...files.keys()]
    .filter((name) => /\.(?:m?js)$/i.test(name) && !/(^|\/)prefs\.js$/i.test(name))
    .sort()
  let scanned = 0
  const chunks: string[] = []
  for (const name of scripts) {
    const data = files.get(name)
    if (!data || scanned + data.length > MAX_SCRIPT_SCAN_BYTES) continue
    scanned += data.length
    chunks.push(data.toString('utf8'))
  }
  const blob = chunks.join('\n')
  return {
    apis: RUNTIME_API_RULES.filter(([, pattern]) => pattern.test(blob)).map(([label]) => label),
    scripts: scripts.slice(0, 40)
  }
}

export type ZoteroXpiConversion = {
  manifest: PluginManifest
  archive: XpiArchive
}

/** 将 Zotero 7 .xpi / 旧版 install.rdf 插件包转换为 CiteWeave 声明式清单（仅元数据与偏好设置）。 */
export function convertZoteroXpi(buffer: Buffer, fallbackName = 'zotero-plugin'): ZoteroXpiConversion {
  const archive = readZipEntries(buffer)
  const fields = readZoteroSource(archive, fallbackName)
  const prefsText =
    archive.get('prefs.js')?.toString('utf8') ??
    archive.get('defaults/preferences/prefs.js')?.toString('utf8') ??
    ''
  const preferences = parseZoteroPrefs(prefsText)
  const { apis, scripts } = scanRuntimeApis(archive)
  const name = fields.name
  const description =
    fields.description || `从 Zotero 插件「${name}」导入（仅元数据与偏好设置）。`
  const zotero: ZoteroPluginInfo = {
    addonId: fields.addonId || `unknown@${buildPluginId(fields.addonId, name, fallbackName).slice(7)}`,
    runtime: 'metadata-only',
    minVersion: fields.minVersion,
    maxVersion: fields.maxVersion,
    updateUrl: fields.updateUrl,
    preferences,
    runtimeApis: apis,
    scriptFiles: scripts,
    importedAt: new Date().toISOString()
  }
  const manifest: PluginManifest = {
    id: buildPluginId(fields.addonId, name, fallbackName),
    name,
    version: normalizeVersion(fields.version),
    description,
    author: fields.author,
    category: detectCategory(`${name} ${description}`),
    homepage: normalizeHomepage(fields.homepage),
    settings: buildSettingsFromPrefs(preferences),
    zotero
  }
  return { manifest, archive }
}
