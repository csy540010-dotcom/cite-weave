/**
 * Zotero 官方 CSL 样式库（主进程）。
 *
 * - 样式源与 Zotero 完全一致：https://www.zotero.org/styles/<id>
 * - 目录（10800+ 样式）来自 Zotero 样式仓库：https://www.zotero.org/styles-files/styles.json
 * - 依赖样式（dependent，如 JAMA / Nature Medicine / JACS / PLOS ONE 等期刊样式）
 *   安装时自动拉取父样式并拍平成独立样式，保证 citeproc 可直接渲染；
 * - 每个样式自动解析正文角标约定（上标 / 方括号 / 圆括号等），供界面展示与角标渲染；
 * - 安装后的样式保存在用户数据目录，用户可导入本地 .csl、删除已安装样式；
 * - 断网时使用上一次缓存的目录，样式本体缺失时给出明确提示，不伪造样式。
 */
import { app } from 'electron'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import type {
  CitationCatalogEntry,
  CitationCatalogResult,
  CitationMarkerSpec,
  CitationStyleFormat,
  CitationStyleSource,
  CitationStyleSummary
} from '../../shared/citationTypes'
import { flattenDependentStyle, parentStyleId, parseCitationMarkerSpec } from './cslMarker'

/** Zotero 官方样式仓库。 */
const ZOTERO_STYLE_ROOT = 'https://www.zotero.org/styles'
const ZOTERO_CATALOG_URL = 'https://www.zotero.org/styles-files/styles.json'
/** 备用镜像（官方源不可达时使用；内容同源于 CSL 官方样式库）。 */
const STYLE_MIRRORS = [
  (id: string): string => `${ZOTERO_STYLE_ROOT}/${id}`,
  (id: string): string =>
    `https://fastly.jsdelivr.net/gh/citation-style-language/styles@master/${id}.csl`,
  (id: string): string =>
    `https://fastly.jsdelivr.net/gh/citation-style-language/styles@master/dependent/${id}.csl`,
  (id: string): string =>
    `https://gcore.jsdelivr.net/gh/citation-style-language/styles@master/${id}.csl`,
  (id: string): string =>
    `https://gcore.jsdelivr.net/gh/citation-style-language/styles@master/dependent/${id}.csl`
]
const CATALOG_MIRRORS = [
  (): string => ZOTERO_CATALOG_URL,
  (): string => 'https://fastly.jsdelivr.net/gh/citation-style-language/styles@master/independent'
]

const CATALOG_TTL_MS = 24 * 60 * 60 * 1000
const REQUEST_TIMEOUT_MS = 30000
const MAX_STYLE_BYTES = 4 * 1024 * 1024

type CatalogFile = {
  fetchedAt: string
  entries: Array<{
    title: string
    titleShort?: string
    name: string
    dependent: number
    categories: { format?: string; fields?: string[] }
    updated?: string
  }>
}

function userDataDir(): string {
  return join(app.getPath('userData'), 'citation')
}

function stylesDir(): string {
  return join(userDataDir(), 'styles')
}

function cacheDir(): string {
  return join(userDataDir(), 'cache')
}

function ensureDir(dir: string): string {
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 读取 Zotero 目录缓存（可能不存在）。 */
function readCatalogCache(): CatalogFile | null {
  const file = join(cacheDir(), 'zotero-styles.json')
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as CatalogFile
    if (!Array.isArray(parsed?.entries)) return null
    return parsed
  } catch {
    return null
  }
}

function writeCatalogCache(catalog: CatalogFile): void {
  ensureDir(cacheDir())
  writeFileSync(join(cacheDir(), 'zotero-styles.json'), JSON.stringify(catalog), 'utf8')
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    // Zotero 官网只认 */* 或明确的 XML 类型：带 application/json 会返回 406。
    headers: {
      Accept: 'application/xml, text/xml, application/vnd.citationstyles.style+xml;q=0.9, */*;q=0.8'
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > MAX_STYLE_BYTES) throw new Error('样式文件过大')
  return buffer.toString('utf8')
}

async function fetchFirst(
  urls: Array<() => string>,
  run: (url: string) => Promise<string>
): Promise<string> {
  let lastError: unknown = null
  for (const make of urls) {
    try {
      return await run(make())
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('请求失败')
}

/** 把 Zotero 目录里的 format 字段映射到本项目的样式类型。 */
function normalizeFormat(raw: string | undefined): CitationStyleFormat {
  const value = (raw ?? '').toLowerCase()
  if (value === 'numeric') return 'numeric'
  if (value === 'label') return 'label'
  if (value === 'note') return 'note'
  return 'author-date'
}

/** 从 CSL XML 里粗略判断样式类型（用于本地导入的样式）。 */
function inferFormatFromXml(xml: string): CitationStyleFormat {
  if (/variable\s*=\s*"citation-number"/i.test(xml)) return 'numeric'
  const isNote = /<style[^>]*class\s*=\s*"note"/i.test(xml)
  if (isNote) return 'note'
  return 'author-date'
}

function readTag(xml: string, tag: string): string {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`, 'i'))
  if (!match) return ''
  return match[1]
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 解析 CSL 样式 XML 的元信息。 */
export function parseStyleMeta(
  xml: string,
  fallbackId: string
): {
  id: string
  title: string
  shortTitle?: string
  updated?: string
  format: CitationStyleFormat
  dependent: boolean
  marker: CitationMarkerSpec
} {
  const infoBlock = (() => {
    const match = xml.match(/<info\b[\s\S]*?<\/info>/i)
    return match ? match[0] : xml
  })()
  const id = readTag(infoBlock, 'id') || fallbackId
  const title = readTag(infoBlock, 'title') || fallbackId
  const shortTitle = readTag(infoBlock, 'title-short')
  const updated = readTag(infoBlock, 'updated')
  const selfLink = infoBlock.match(/<link\b[^>]*rel=["']self["'][^>]*>/i)
  const href = selfLink?.[0].match(/href=["']([^"']+)["']/i)?.[1] ?? ''
  const styleId = href
    ? href
        .replace(/^https?:\/\/www\.zotero\.org\/styles\//i, '')
        .replace(/^.*\/styles\//i, '')
        .trim()
    : id
  const format = inferFormatFromXml(xml)
  return {
    id: styleId || fallbackId,
    title,
    shortTitle: shortTitle || undefined,
    updated: updated || undefined,
    format,
    dependent: /<link\b[^>]*rel=["']independent-parent["']/i.test(infoBlock),
    marker: parseCitationMarkerSpec(xml, format)
  }
}

/** 已安装样式列表（读取用户样式目录）。 */
export function listInstalledStyles(): CitationStyleSummary[] {
  const dir = stylesDir()
  if (!existsSync(dir)) return []
  const results: CitationStyleSummary[] = []
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.csl')) continue
    const path = join(dir, name)
    try {
      const xml = readFileSync(path, 'utf8')
      const meta = parseStyleMeta(xml, name.replace(/\.csl$/i, ''))
      results.push({
        id: meta.id,
        title: meta.title,
        shortTitle: meta.shortTitle,
        format: meta.format,
        fields: [],
        updated: meta.updated,
        dependent: meta.dependent,
        marker: meta.marker,
        installed: true,
        source: 'local',
        path
      })
    } catch {
      // 损坏的样式文件跳过，不影响其它样式。
    }
  }
  results.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'))
  return results
}

function styleFileName(id: string): string {
  return `${id.replace(/[^A-Za-z0-9._-]/g, '-')}.csl`
}

/** 读取已安装样式的 XML 内容。 */
export function readStyleXml(id: string): string {
  const dir = stylesDir()
  if (!existsSync(dir)) throw new Error('样式目录不存在。')
  const wanted = styleFileName(id).toLowerCase()
  for (const name of readdirSync(dir)) {
    if (name.toLowerCase() !== wanted) continue
    return readFileSync(join(dir, name), 'utf8')
  }
  throw new Error(`未安装样式：${id}`)
}

/** 是否已安装某样式。 */
export function isStyleInstalled(id: string): boolean {
  const dir = stylesDir()
  if (!existsSync(dir)) return false
  const wanted = styleFileName(id).toLowerCase()
  return readdirSync(dir).some((name) => name.toLowerCase() === wanted)
}

async function fetchStyleSource(id: string): Promise<string> {
  return fetchFirst(
    STYLE_MIRRORS.map((make) => () => make(id)),
    fetchText
  )
}

/**
 * 从 Zotero 官方样式库安装样式。
 * 主源为 Zotero 官方地址，失败时回退到 CSL 官方样式库的只读镜像。
 * 若是期刊依赖样式（dependent style），自动拉取父样式并拍平后再保存，
 * 这样 JAMA / Nature Medicine / JACS / PLOS ONE 等期刊样式可直接使用。
 */
export async function installStyleFromZotero(id: string): Promise<CitationStyleSummary> {
  const styleId = id.trim()
  if (!styleId) throw new Error('样式 ID 为空。')
  let xml = await fetchStyleSource(styleId)
  if (!/<style\b/i.test(xml)) throw new Error('下载到的内容不是有效的 CSL 样式。')
  if (/rel\s*=\s*["']independent-parent["']/i.test(xml)) {
    const parentId = parentStyleId(xml)
    if (!parentId) throw new Error('依赖样式缺少父样式地址，无法安装。')
    let parentXml = ''
    try {
      parentXml = await fetchStyleSource(parentId)
    } catch (error) {
      throw new Error(
        `无法获取父样式 ${parentId}：${error instanceof Error ? error.message : String(error)}`,
        { cause: error }
      )
    }
    if (!/<citation\b/i.test(parentXml)) {
      throw new Error(`父样式 ${parentId} 不是独立样式，无法合并。`)
    }
    xml = flattenDependentStyle(xml, parentXml)
  }
  return saveStyleXml(xml, styleId, 'zotero')
}

/** 保存样式文件到用户样式目录。 */
export function saveStyleXml(
  xml: string,
  fallbackId: string,
  source: CitationStyleSource
): CitationStyleSummary {
  const meta = parseStyleMeta(xml, fallbackId)
  const dir = ensureDir(stylesDir())
  const path = join(dir, styleFileName(meta.id))
  writeFileSync(path, xml, 'utf8')
  return {
    id: meta.id,
    title: meta.title,
    shortTitle: meta.shortTitle,
    format: meta.format,
    fields: [],
    updated: meta.updated,
    dependent: meta.dependent,
    marker: meta.marker,
    installed: true,
    source,
    path
  }
}

/** 从本地文件导入样式（调用方负责读取文件内容）。 */
export function importStyleXml(xml: string, fileName: string): CitationStyleSummary {
  if (!/<style\b/i.test(xml)) throw new Error('该文件不是有效的 CSL 样式（.csl）。')
  const fallbackId = fileName.replace(/\.csl$/i, '')
  return saveStyleXml(xml, fallbackId, 'local')
}

/** 删除已安装样式。 */
export function removeStyle(id: string): { ok: boolean } {
  const dir = stylesDir()
  if (!existsSync(dir)) return { ok: true }
  const wanted = styleFileName(id).toLowerCase()
  for (const name of readdirSync(dir)) {
    if (name.toLowerCase() !== wanted) continue
    rmSync(join(dir, name), { force: true })
    return { ok: true }
  }
  return { ok: true }
}

/**
 * 获取 Zotero 样式目录。
 * 网络可用时刷新缓存；不可用时回退到上一次缓存，并标记 cached。
 */
export async function fetchCatalog(force = false): Promise<CitationCatalogResult> {
  const cached = readCatalogCache()
  const fresh = cached && !force && Date.now() - Date.parse(cached.fetchedAt || '') < CATALOG_TTL_MS
  if (fresh && cached) {
    return buildCatalogResult(cached, true)
  }
  try {
    const raw = await fetchFirst(
      CATALOG_MIRRORS.map((make) => () => make()),
      fetchText
    )
    const parsed = JSON.parse(raw) as CatalogFile['entries']
    if (!Array.isArray(parsed)) throw new Error('目录格式异常')
    const catalog: CatalogFile = {
      fetchedAt: new Date().toISOString(),
      entries: parsed.map((entry) => ({
        title: entry.title,
        titleShort: entry.titleShort,
        name: entry.name,
        dependent: entry.dependent,
        categories: entry.categories ?? {},
        updated: entry.updated
      }))
    }
    writeCatalogCache(catalog)
    return buildCatalogResult(catalog, false)
  } catch (error) {
    if (cached) return buildCatalogResult(cached, true)
    throw new Error(
      `无法获取 Zotero 样式目录：${error instanceof Error ? error.message : String(error)}`,
      { cause: error }
    )
  }
}

function buildCatalogResult(catalog: CatalogFile, cached: boolean): CitationCatalogResult {
  const installed = new Set(listInstalledStyles().map((style) => style.id))
  const entries: CitationCatalogEntry[] = catalog.entries.map((entry) => ({
    id: entry.name,
    title: entry.title,
    format: normalizeFormat(entry.categories?.format),
    fields: Array.isArray(entry.categories?.fields) ? entry.categories.fields : [],
    updated: entry.updated,
    dependent: entry.dependent === 1,
    installed: installed.has(entry.name)
  }))
  return {
    entries,
    total: entries.length,
    source: 'Zotero 官方样式库（citation-style-language/styles）',
    cached,
    fetchedAt: catalog.fetchedAt
  }
}

/** 目录中某个样式的详情（含 XML），用于安装前的预览。 */
export async function fetchStylePreview(
  id: string
): Promise<{ xml: string; meta: ReturnType<typeof parseStyleMeta> }> {
  let xml = await fetchStyleSource(id)
  if (/rel\s*=\s*["']independent-parent["']/i.test(xml)) {
    const parentId = parentStyleId(xml)
    if (parentId) {
      try {
        xml = flattenDependentStyle(xml, await fetchStyleSource(parentId))
      } catch {
        // 预览失败时保留原始内容，由调用方展示错误。
      }
    }
  }
  return { xml, meta: parseStyleMeta(xml, id) }
}

/** 样式文件指纹，用于判断文档中的样式是否被改动过。 */
export function styleFingerprint(id: string): string {
  try {
    return createHash('sha1').update(readStyleXml(id)).digest('hex').slice(0, 12)
  } catch {
    return ''
  }
}

/** 已安装样式目录（供外部读取文件大小等）。 */
export function installedStyleStats(): { count: number; bytes: number } {
  const dir = stylesDir()
  if (!existsSync(dir)) return { count: 0, bytes: 0 }
  let count = 0
  let bytes = 0
  for (const name of readdirSync(dir)) {
    if (!name.toLowerCase().endsWith('.csl')) continue
    count += 1
    try {
      bytes += statSync(join(dir, name)).size
    } catch {
      // 忽略统计失败的条目。
    }
  }
  return { count, bytes }
}
