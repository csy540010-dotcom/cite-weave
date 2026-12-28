import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { basename, extname, join } from 'node:path'
import {
  PLUGIN_CATEGORIES,
  type InstalledPlugin,
  type PluginCatalogUpdate,
  type PluginInstallResult,
  type PluginManifest,
  type PluginSettingDefinition,
  type PluginSettingValues,
  type ZoteroPluginInfo
} from '../../shared/pluginTypes'
import { convertZoteroXpi, isZipBuffer } from './zoteroXpi'

const MANIFEST_FILE = 'manifest.json'
const STATE_FILE = 'state.json'
const CATALOG_FILE = 'catalog.json'
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024
const MAX_PACKAGE_BYTES = 32 * 1024 * 1024
const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,63}$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/
const KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]*$/

type PluginState = {
  enabled: boolean
  installedAt: string
  updatedAt: string
  settings: PluginSettingValues
}

type PluginStateFile = {
  version: 1
  plugins: Record<string, PluginState>
}

export const PLUGIN_MANIFEST_TEMPLATE = JSON.stringify(
  {
    id: 'example.note-templates',
    name: '示例笔记模板',
    version: '1.0.0',
    description: '声明式插件示例：提供笔记模板与可配置项，不执行任何脚本。',
    author: 'Cite Weave',
    category: '文献管理',
    homepage: 'https://example.com/plugin',
    settings: [
      {
        key: 'prefix',
        label: '标题前缀',
        type: 'string',
        default: '阅读笔记 · ',
        description: '插入模板时附加在标题前面的文字'
      },
      {
        key: 'includeMeta',
        label: '包含元数据',
        type: 'boolean',
        default: true
      },
      {
        key: 'format',
        label: '导出格式',
        type: 'select',
        options: ['Markdown', '纯文本'],
        default: 'Markdown'
      }
    ],
    noteTemplates: [
      {
        name: '文献精读',
        content: '## 核心观点\n\n## 方法\n\n## 局限与疑问'
      }
    ]
  },
  null,
  2
)

function ensureRoot(rootDir: string): string {
  mkdirSync(rootDir, { recursive: true })
  return rootDir
}

function assertSafeId(id: unknown): string {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw new Error('插件 ID 不合法：需为 2–64 位小写字母、数字、点、下划线或连字符。')
  }
  return id
}

function readJsonFile(filePath: string): unknown {
  const text = readFileSync(filePath, 'utf8')
  if (text.length > MAX_MANIFEST_BYTES) throw new Error('清单文件过大。')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('JSON 格式无效。')
  }
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function normalizeSetting(raw: unknown): PluginSettingDefinition {
  if (!raw || typeof raw !== 'object') throw new Error('settings 项必须是对象。')
  const item = raw as Record<string, unknown>
  const key = asString(item.key)
  const label = asString(item.label)
  if (!KEY_PATTERN.test(key)) throw new Error(`设置项 key 不合法：${key || '(空)'}`)
  if (!label) throw new Error(`设置项 ${key} 缺少 label。`)
  const type = asString(item.type)
  if (!['string', 'boolean', 'number', 'select'].includes(type)) {
    throw new Error(`设置项 ${key} 的 type 不受支持。`)
  }
  if (type === 'number' && item.default !== undefined && typeof item.default !== 'number') {
    throw new Error(`设置项 ${key} 的默认值必须是数字。`)
  }
  if (type === 'boolean' && item.default !== undefined && typeof item.default !== 'boolean') {
    throw new Error(`设置项 ${key} 的默认值必须是布尔值。`)
  }
  if (type === 'string' && item.default !== undefined && typeof item.default !== 'string') {
    throw new Error(`设置项 ${key} 的默认值必须是字符串。`)
  }
  const options = Array.isArray(item.options)
    ? item.options.filter((value): value is string => typeof value === 'string').slice(0, 40)
    : []
  if (type === 'select' && options.length === 0) throw new Error(`设置项 ${key} 缺少选项。`)
  const defaultValue = item.default === undefined
    ? (type === 'select' ? options[0] : type === 'boolean' ? false : type === 'number' ? 0 : '')
    : item.default
  if (type === 'select' && !options.includes(String(defaultValue))) {
    throw new Error(`设置项 ${key} 的默认值不在选项中。`)
  }
  return {
    key,
    label,
    type: type as PluginSettingDefinition['type'],
    default: defaultValue as string | boolean | number,
    options: type === 'select' ? options : undefined,
    description: asString(item.description).slice(0, 300) || undefined
  }
}

function normalizeZoteroInfo(raw: unknown): ZoteroPluginInfo | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const item = raw as Record<string, unknown>
  const addonId = asString(item.addonId)
  if (!addonId) return undefined
  const preferences: Record<string, string | number | boolean> = {}
  if (item.preferences && typeof item.preferences === 'object' && !Array.isArray(item.preferences)) {
    for (const [key, value] of Object.entries(item.preferences as Record<string, unknown>).slice(0, 500)) {
      if (!/^[A-Za-z][A-Za-z0-9_.-]{0,119}$/.test(key)) continue
      if (typeof value === 'string') preferences[key] = value.slice(0, 2000)
      else if (typeof value === 'number' && Number.isFinite(value)) preferences[key] = value
      else if (typeof value === 'boolean') preferences[key] = value
    }
  }
  const stringList = (value: unknown, max: number): string[] =>
    Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
        .slice(0, max).map((entry) => entry.slice(0, 160))
      : []
  return {
    addonId: addonId.slice(0, 200),
    runtime: 'metadata-only',
    minVersion: asString(item.minVersion).slice(0, 40) || undefined,
    maxVersion: asString(item.maxVersion).slice(0, 40) || undefined,
    updateUrl: asString(item.updateUrl).slice(0, 500) || undefined,
    preferences,
    runtimeApis: stringList(item.runtimeApis, 40),
    scriptFiles: stringList(item.scriptFiles, 60),
    importedAt: asString(item.importedAt, new Date().toISOString())
  }
}

export function normalizeManifest(raw: unknown): PluginManifest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('插件清单必须是 JSON 对象。')
  }
  const value = raw as Record<string, unknown>
  const id = assertSafeId(value.id)
  const name = asString(value.name)
  if (!name || name.length > 120) throw new Error('插件名称不能为空且不能超过 120 字。')
  const version = asString(value.version)
  if (!VERSION_PATTERN.test(version)) throw new Error('插件版本号格式应为 x.y.z。')
  const description = asString(value.description).slice(0, 2000)
  const author = asString(value.author).slice(0, 200)
  const categoryRaw = asString(value.category, '其他')
  const category = PLUGIN_CATEGORIES.includes(categoryRaw as PluginManifest['category'])
    ? categoryRaw as PluginManifest['category']
    : '其他'
  const homepage = asString(value.homepage)
  if (homepage) {
    try {
      const parsed = new URL(homepage)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error()
    } catch {
      throw new Error('homepage 必须是 http/https 地址。')
    }
  }
  const minAppVersion = asString(value.minAppVersion)
  if (minAppVersion && !VERSION_PATTERN.test(minAppVersion)) {
    throw new Error('minAppVersion 版本号格式应为 x.y.z。')
  }
  const settings = Array.isArray(value.settings)
    ? value.settings.slice(0, 40).map(normalizeSetting)
    : []
  const noteTemplates = Array.isArray(value.noteTemplates)
    ? value.noteTemplates.slice(0, 50).map((rawTemplate) => {
      if (!rawTemplate || typeof rawTemplate !== 'object') throw new Error('noteTemplates 项必须是对象。')
      const item = rawTemplate as Record<string, unknown>
      const templateName = asString(item.name)
      const content = typeof item.content === 'string' ? item.content : ''
      if (!templateName || !content) throw new Error('笔记模板需要 name 与 content。')
      return { name: templateName.slice(0, 120), content: content.slice(0, 20000) }
    })
    : []
  return {
    id,
    name,
    version,
    description,
    author,
    category,
    homepage: homepage || undefined,
    minAppVersion: minAppVersion || undefined,
    settings,
    noteTemplates,
    zotero: normalizeZoteroInfo(value.zotero)
  }
}

/** 简单语义版本比较：只比较数字段，预发布版按字典序排在正式版之前。 */
export function compareVersions(left: string, right: string): number {
  const split = (value: string) => {
    const [core, suffix = ''] = value.split(/[-+]/, 2)
    return { parts: core.split('.').map((part) => Number(part) || 0), suffix }
  }
  const a = split(left)
  const b = split(right)
  for (let index = 0; index < 3; index += 1) {
    if (a.parts[index] !== b.parts[index]) return a.parts[index] > b.parts[index] ? 1 : -1
  }
  if (a.suffix === b.suffix) return 0
  if (!a.suffix) return 1
  if (!b.suffix) return -1
  return a.suffix > b.suffix ? 1 : -1
}

function readState(rootDir: string): PluginStateFile {
  const statePath = join(rootDir, STATE_FILE)
  if (!existsSync(statePath)) return { version: 1, plugins: {} }
  const parsed = readJsonFile(statePath) as Partial<PluginStateFile> | null
  if (!parsed || typeof parsed !== 'object' || !parsed.plugins || typeof parsed.plugins !== 'object') {
    return { version: 1, plugins: {} }
  }
  return { version: 1, plugins: parsed.plugins as Record<string, PluginState> }
}

function writeState(rootDir: string, state: PluginStateFile): void {
  const target = join(rootDir, STATE_FILE)
  const temporary = join(rootDir, `${STATE_FILE}.tmp`)
  writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8')
  renameSync(temporary, target)
}

function defaultSettings(manifest: PluginManifest): PluginSettingValues {
  const values: PluginSettingValues = {}
  for (const setting of manifest.settings ?? []) {
    values[setting.key] = setting.default ?? ''
  }
  return values
}

function readPluginAt(rootDir: string, id: string, state: PluginStateFile): InstalledPlugin {
  const path = join(rootDir, id)
  let manifest: PluginManifest
  let error: string | undefined
  try {
    manifest = normalizeManifest(readJsonFile(join(path, MANIFEST_FILE)))
  } catch (caught) {
    error = caught instanceof Error ? caught.message : '清单读取失败。'
    manifest = {
      id,
      name: '（清单损坏）' + id,
      version: '0.0.0',
      description: error,
      author: '',
      category: '其他'
    }
  }
  const saved = state.plugins[id]
  const installedAt = saved?.installedAt ?? statSync(path).birthtime.toISOString()
  return {
    manifest,
    enabled: saved?.enabled ?? true,
    installedAt,
    updatedAt: saved?.updatedAt ?? installedAt,
    settings: { ...defaultSettings(manifest), ...(saved?.settings ?? {}) },
    path,
    error
  }
}

export function listPlugins(rootDir: string): InstalledPlugin[] {
  ensureRoot(rootDir)
  const state = readState(rootDir)
  const entries = readdirSync(rootDir, { withFileTypes: true })
  const plugins = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('.') === false)
    .map((entry) => readPluginAt(rootDir, entry.name, state))
    .sort((a, b) => a.manifest.name.localeCompare(b.manifest.name, 'zh-CN'))
  // 清理已经不存在的插件状态，避免 state.json 无限增长。
  const ids = new Set(plugins.map((plugin) => plugin.manifest.id))
  const stale = Object.keys(state.plugins).filter((id) => !ids.has(id))
  if (stale.length > 0) {
    for (const id of stale) delete state.plugins[id]
    writeState(rootDir, state)
  }
  return plugins
}

function directorySize(directory: string): number {
  let total = 0
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      total += directorySize(fullPath)
    } else {
      total += statSync(fullPath).size
    }
    if (total > MAX_PACKAGE_BYTES) throw new Error('插件目录超过 32 MB 限制。')
  }
  return total
}

function readManifestFromSource(rootDir: string, sourcePath: string): { manifest: PluginManifest; stagedDir: string } {
  if (!existsSync(sourcePath)) throw new Error('找不到所选文件或目录。')
  const stats = lstatSync(sourcePath)
  const stagedDir = mkdtempSync(join(ensureRoot(rootDir), '.install-'))
  try {
    if (stats.isDirectory()) {
      directorySize(sourcePath)
      cpSync(sourcePath, stagedDir, {
        recursive: true,
        dereference: false,
        filter: (source) => {
          if (lstatSync(source).isSymbolicLink()) return false
          const name = basename(source)
          return name !== STATE_FILE && name !== CATALOG_FILE && name !== '.git'
        }
      })
    } else if (stats.isFile()) {
      const rawBuffer = readFileSync(sourcePath)
      const extension = extname(sourcePath).toLowerCase()
      if (isZipBuffer(rawBuffer) || extension === '.xpi') {
        if (rawBuffer.length > MAX_PACKAGE_BYTES) throw new Error('插件包超过 32 MB 限制。')
        const { manifest: converted } = convertZoteroXpi(
          rawBuffer,
          basename(sourcePath, extension) || 'zotero-plugin'
        )
        writeFileSync(join(stagedDir, MANIFEST_FILE), JSON.stringify(converted, null, 2), 'utf8')
        // 保留原始 XPI，供后续 Zotero 运行时扩展使用；当前仅导入元数据与偏好设置。
        mkdirSync(join(stagedDir, 'zotero'), { recursive: true })
        writeFileSync(join(stagedDir, 'zotero', 'package.xpi'), rawBuffer)
      } else {
        if (rawBuffer.length > MAX_MANIFEST_BYTES) throw new Error('插件清单文件过大。')
        writeFileSync(join(stagedDir, MANIFEST_FILE), rawBuffer.toString('utf8'), 'utf8')
      }
    } else {
      throw new Error('不支持的插件来源类型。')
    }
    const manifest = normalizeManifest(readJsonFile(join(stagedDir, MANIFEST_FILE)))
    return { manifest, stagedDir }
  } catch (error) {
    rmSync(stagedDir, { recursive: true, force: true })
    throw error
  }
}

export function installPluginFromPath(
  rootDir: string,
  sourcePath: string,
  currentAppVersion?: string
): PluginInstallResult {
  ensureRoot(rootDir)
  const { manifest, stagedDir } = readManifestFromSource(rootDir, sourcePath)
  const state = readState(rootDir)
  const targetDir = join(rootDir, manifest.id)
  const backupDir = join(rootDir, `.backup-${manifest.id}-${Date.now()}`)
  const previous = state.plugins[manifest.id]
  const updated = existsSync(targetDir)
  try {
    if (updated && previous) {
      const previousManifestPath = join(targetDir, MANIFEST_FILE)
      const previousVersion = existsSync(previousManifestPath)
        ? normalizeManifest(readJsonFile(previousManifestPath)).version
        : '0.0.0'
      if (compareVersions(manifest.version, previousVersion) <= 0) {
        throw new Error(`已安装 ${previousVersion} 版本，新版本必须高于当前版本。`)
      }
    }
    if (manifest.minAppVersion && currentAppVersion
      && compareVersions(currentAppVersion, manifest.minAppVersion) < 0) {
      throw new Error(`插件要求 Cite Weave ${manifest.minAppVersion} 或更高版本。`)
    }
    if (updated) renameSync(targetDir, backupDir)
    renameSync(stagedDir, targetDir)
    const now = new Date().toISOString()
    const settings = { ...defaultSettings(manifest), ...(previous?.settings ?? {}) }
    state.plugins[manifest.id] = {
      enabled: previous?.enabled ?? true,
      installedAt: previous?.installedAt ?? now,
      updatedAt: now,
      settings
    }
    writeState(rootDir, state)
    rmSync(backupDir, { recursive: true, force: true })
    return { plugin: readPluginAt(rootDir, manifest.id, state), updated }
  } catch (error) {
    rmSync(stagedDir, { recursive: true, force: true })
    if (existsSync(backupDir) && !existsSync(targetDir)) renameSync(backupDir, targetDir)
    throw error
  }
}

export function uninstallPlugin(rootDir: string, id: string): { ok: boolean } {
  assertSafeId(id)
  const state = readState(ensureRoot(rootDir))
  const targetDir = join(rootDir, id)
  if (!existsSync(targetDir)) throw new Error('插件未安装。')
  rmSync(targetDir, { recursive: true, force: true })
  delete state.plugins[id]
  writeState(rootDir, state)
  return { ok: true }
}

/** 主进程能力门禁：插件必须已安装、清单存在且处于启用状态。 */
export function isPluginEnabled(rootDir: string, id: string): boolean {
  if (!ID_PATTERN.test(id)) return false
  const directory = join(ensureRoot(rootDir), id)
  if (!existsSync(join(directory, MANIFEST_FILE))) return false
  const state = readState(rootDir)
  return state.plugins[id]?.enabled ?? true
}

/** 读取官方可选插件的设置值；未安装或清单损坏时返回 undefined。 */
export function getPluginSetting<T extends string | boolean | number>(
  rootDir: string,
  id: string,
  key: string
): T | undefined {
  if (!isPluginEnabled(rootDir, id)) return undefined
  const state = readState(rootDir)
  return state.plugins[id]?.settings?.[key] as T | undefined
}

export function setPluginEnabled(rootDir: string, id: string, enabled: boolean): InstalledPlugin {
  assertSafeId(id)
  const state = readState(ensureRoot(rootDir))
  if (!existsSync(join(rootDir, id))) throw new Error('插件未安装。')
  const previous = state.plugins[id] ?? {
    enabled: true,
    installedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    settings: {}
  }
  state.plugins[id] = { ...previous, enabled, updatedAt: new Date().toISOString() }
  writeState(rootDir, state)
  return readPluginAt(rootDir, id, state)
}

export function savePluginSettings(
  rootDir: string,
  id: string,
  values: PluginSettingValues
): InstalledPlugin {
  assertSafeId(id)
  const state = readState(ensureRoot(rootDir))
  const plugin = readPluginAt(rootDir, id, state)
  if (plugin.error) throw new Error(plugin.error)
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('设置格式无效。')
  const merged: PluginSettingValues = { ...plugin.settings }
  for (const definition of plugin.manifest.settings ?? []) {
    if (!(definition.key in values)) continue
    const value = values[definition.key]
    if (definition.type === 'boolean' && typeof value !== 'boolean') {
      throw new Error(`${definition.label} 需要布尔值。`)
    }
    if (definition.type === 'number' && typeof value !== 'number') {
      throw new Error(`${definition.label} 需要数字。`)
    }
    if (definition.type === 'string' && typeof value !== 'string') {
      throw new Error(`${definition.label} 需要文本。`)
    }
    if (definition.type === 'select' && !(definition.options ?? []).includes(String(value))) {
      throw new Error(`${definition.label} 的选项无效。`)
    }
    merged[definition.key] = value
  }
  const previous = state.plugins[id] ?? {
    enabled: plugin.enabled,
    installedAt: plugin.installedAt,
    updatedAt: plugin.updatedAt,
    settings: merged
  }
  state.plugins[id] = { ...previous, settings: merged, updatedAt: new Date().toISOString() }
  writeState(rootDir, state)
  return readPluginAt(rootDir, id, state)
}

export function checkPluginUpdates(rootDir: string): PluginCatalogUpdate[] {
  ensureRoot(rootDir)
  const catalogPath = join(rootDir, CATALOG_FILE)
  if (!existsSync(catalogPath)) return []
  const parsed = readJsonFile(catalogPath) as { updates?: unknown } | null
  const entries = Array.isArray(parsed?.updates) ? parsed.updates : []
  const installed = listPlugins(rootDir)
  const result: PluginCatalogUpdate[] = []
  for (const raw of entries) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const id = asString(item.id)
    const version = asString(item.version)
    const current = installed.find((plugin) => plugin.manifest.id === id)
    if (!current || !VERSION_PATTERN.test(version)) continue
    if (compareVersions(version, current.manifest.version) <= 0) continue
    result.push({
      id,
      version,
      notes: asString(item.notes).slice(0, 1000) || undefined,
      url: asString(item.url).slice(0, 1000) || undefined
    })
  }
  return result
}
