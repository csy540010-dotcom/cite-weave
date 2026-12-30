/**
 * 引用工作台服务（主进程）。
 *
 * 串联「Zotero 样式库 → CSL 渲染 → Word / WPS 文档」三段：
 * - 样式安装与目录浏览（样式源与 Zotero 一致）；
 * - 按样式渲染引文与参考文献表；
 * - 与 Word / WPS 双向联用：写入引用域（上标）、写入参考文献表、读回文档引用、刷新、交叉引用。
 */
import { app, ipcMain, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { bibliographyBookmarkName } from '../../shared/citationBookmark'
import {
  DEFAULT_CITATION_HOTKEY,
  type CitationClusterInput,
  type CitationConvertResult,
  type CitationDocumentState,
  type CitationMarkerMode,
  type CitationMergeMode,
  type CitationPickerOptions,
  type CitationRecordInput,
  type CitationSettings,
  type CitationStyleSummary,
  type DocumentCitation,
  type DocumentCitationResult
} from '../../shared/citationTypes'
import { formatCitations, formatCslClusters, toCslItem } from './cslEngine'
import { enqueueCitation } from './insertQueue'
import { searchLibrarySnapshot, updateLibrarySnapshot } from './librarySnapshot'
import {
  getCitationHotkeyStatus,
  openCitationPicker,
  registerCitationHotkey
} from './citationPicker'
import {
  fetchCatalog,
  importStyleXml,
  installStyleFromZotero,
  listInstalledStyles,
  readStyleXml,
  removeStyle
} from './cslStyleStore'
import { buildCitationFieldCode, readDocument, runBridge, toDocumentState } from './wordBridge'

/** 首次使用时预装的常用样式（全部来自 Zotero 官方样式库）。 */
const RECOMMENDED_STYLE_IDS = [
  'china-national-standard-gb-t-7714-2015-numeric',
  'china-national-standard-gb-t-7714-2015-author-date',
  'china-national-standard-gb-t-7714-2025-numeric',
  'chinese-gb7714-2005-numeric',
  'apa',
  'chicago-author-date',
  'ieee',
  'nature',
  'science',
  'nlm-citation-sequence',
  'harvard-cite-them-right',
  'modern-language-association'
]

const DEFAULT_SETTINGS: CitationSettings = {
  styleId: 'china-national-standard-gb-t-7714-2015-numeric',
  locale: 'zh-CN',
  hotkey: DEFAULT_CITATION_HOTKEY,
  superscript: true,
  markerMode: 'style',
  mergeSuperscript: true,
  mergeMode: 'style',
  sortBy: 'citation'
}

const MERGE_MODES: CitationMergeMode[] = ['style', 'comma', 'range', 'enum']
const MARKER_MODES: CitationMarkerMode[] = [
  'style',
  'sup',
  'sup-bracket',
  'sup-paren',
  'bracket',
  'paren',
  'plain'
]

function normalizeMergeMode(value: unknown): CitationMergeMode {
  return MERGE_MODES.includes(value as CitationMergeMode) ? (value as CitationMergeMode) : 'style'
}

function normalizeMarkerMode(value: unknown): CitationMarkerMode {
  return MARKER_MODES.includes(value as CitationMarkerMode)
    ? (value as CitationMarkerMode)
    : 'style'
}

function settingsFile(): string {
  return join(app.getPath('userData'), 'citation', 'settings.json')
}

/** 读取引用工作台设置。 */
export function getCitationSettings(): CitationSettings {
  const file = settingsFile()
  if (!existsSync(file)) return { ...DEFAULT_SETTINGS }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<CitationSettings>
    // 旧版设置没有 markerMode：迁移为「角标跟随期刊样式」，合并方式也默认跟随样式。
    const legacy = typeof parsed.markerMode !== 'string'
    return {
      styleId: parsed.styleId || DEFAULT_SETTINGS.styleId,
      locale: parsed.locale || DEFAULT_SETTINGS.locale,
      hotkey:
        typeof parsed.hotkey === 'string' && parsed.hotkey.trim()
          ? parsed.hotkey.trim()
          : DEFAULT_SETTINGS.hotkey,
      markerMode: normalizeMarkerMode(parsed.markerMode),
      superscript: typeof parsed.superscript === 'boolean' ? parsed.superscript : true,
      mergeSuperscript:
        typeof parsed.mergeSuperscript === 'boolean' ? parsed.mergeSuperscript : true,
      mergeMode:
        legacy && (parsed.mergeMode === 'comma' || parsed.mergeMode === undefined)
          ? 'style'
          : normalizeMergeMode(parsed.mergeMode),
      sortBy: parsed.sortBy || DEFAULT_SETTINGS.sortBy
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

/** 保存引用工作台设置。 */
export function saveCitationSettings(patch: Partial<CitationSettings>): CitationSettings {
  const previous = getCitationSettings()
  const markerMode = normalizeMarkerMode(
    patch.markerMode === undefined ? previous.markerMode : patch.markerMode
  )
  const usesSuperscript = markerMode !== 'bracket' && markerMode !== 'paren' && markerMode !== 'plain'
  const next: CitationSettings = {
    ...previous,
    ...patch,
    markerMode,
    superscript:
      patch.markerMode === undefined && typeof patch.superscript === 'boolean'
        ? patch.superscript
        : patch.markerMode !== undefined
          ? usesSuperscript
          : previous.superscript,
    mergeMode: normalizeMergeMode(
      patch.mergeMode === undefined ? previous.mergeMode : patch.mergeMode
    )
  }
  const dir = join(app.getPath('userData'), 'citation')
  mkdirSync(dir, { recursive: true })
  writeFileSync(settingsFile(), JSON.stringify(next, null, 2), 'utf8')
  return next
}

/**
 * 确保默认样式已安装。
 * 网络不可用时静默跳过，用户仍可在样式面板中手动安装。
 */
export async function ensureDefaultStyles(): Promise<CitationStyleSummary[]> {
  const installed = listInstalledStyles()
  const have = new Set(installed.map((style) => style.id))
  const missing = RECOMMENDED_STYLE_IDS.filter((id) => !have.has(id))
  const results: CitationStyleSummary[] = [...installed]
  for (const id of missing) {
    try {
      results.push(await installStyleFromZotero(id))
    } catch {
      // 单个样式失败不影响其它样式。
    }
  }
  return results
}

/** 样式目录（支持关键字过滤）。 */
export async function getCitationCatalog(keyword?: string): Promise<{
  entries: Awaited<ReturnType<typeof fetchCatalog>>['entries']
  total: number
  source: string
  cached: boolean
  fetchedAt: string
}> {
  const catalog = await fetchCatalog()
  const query = (keyword ?? '').trim().toLowerCase()
  if (!query) return catalog
  const entries = catalog.entries.filter(
    (entry) =>
      entry.title.toLowerCase().includes(query) ||
      entry.id.toLowerCase().includes(query) ||
      entry.fields.some((field) => field.toLowerCase().includes(query))
  )
  return { ...catalog, entries, total: entries.length }
}

/** 把渲染结果写进文档：上标引用域（传入已是 CSL-JSON 的条目）。 */
export async function insertCitationFields(payload: {
  text: string
  superscript: boolean
  items: unknown[]
}): Promise<CitationDocumentState> {
  // 域代码里保存 CSL-JSON，文档因此可以在不依赖应用的情况下继续被刷新。
  const code = buildCitationFieldCode({
    items: payload.items,
    properties: { noteIndex: 0 }
  })
  // 相邻上标引用的合并由文档桥接脚本完成：把新条目并入紧邻的上一个上标引用域，
  // 随后统一刷新时再按所选合并方式重排编号。
  const settings = getCitationSettings()
  const result = await runBridge('insert-citation', {
    code,
    text: payload.text,
    superscript: Boolean(payload.superscript),
    mergeSuperscript: Boolean(settings.mergeSuperscript),
    mergeMode: settings.mergeMode
  })
  const state = toDocumentState(result.state)
  if (!result.ok) {
    return { ...state, ready: false, message: result.error ?? '插入引用失败。' }
  }
  return state
}

/** 文献库记录入口：先把记录转成 CSL-JSON 再写入文档。 */
export async function insertCitationIntoDocument(payload: {
  text: string
  superscript: boolean
  records: CitationRecordInput[]
  styleId?: string
  locale?: string
}): Promise<CitationDocumentState> {
  const items = (payload.records ?? []).map((record) => toCslItem(record))
  const state = await insertCitationFields({
    text: payload.text,
    superscript: payload.superscript,
    items
  })
  if (!state.ready) return state

  // 数字顺序制的序号取决于文档内的引用顺序，插入后立即整体重排一次，
  // 否则逐条插入时每条都会拿到 [1]。
  const settings = getCitationSettings()
  const refreshed = await refreshDocumentCitations({
    styleId: payload.styleId ?? settings.styleId,
    locale: payload.locale ?? settings.locale,
    superscript: payload.superscript ?? settings.superscript
  })
  return refreshed.state.ready ? refreshed.state : state
}

/** 把参考文献表写进文档（带书签，供交叉引用使用）。 */
export async function insertBibliographyIntoDocument(payload: {
  entries: Array<{ itemId: string; label: string; text: string }>
  heading?: string
}): Promise<CitationDocumentState> {
  const result = await runBridge('insert-bibliography', {
    entries: payload.entries,
    heading: payload.heading ?? '参考文献'
  })
  const state = toDocumentState(result.state)
  if (!result.ok) {
    return { ...state, ready: false, message: result.error ?? '插入参考文献失败。' }
  }
  return state
}

/** 参考文献条目的书签名（规则在 shared/citationBookmark.ts 中统一维护）。 */
export { bibliographyBookmarkName }

/** 插入交叉引用（REF 域指向参考文献书签）。 */
export async function insertCrossReference(payload: {
  bookmark: string
  text?: string
  superscript?: boolean
}): Promise<CitationDocumentState> {
  const result = await runBridge('insert-crossref', {
    bookmark: payload.bookmark,
    text: payload.text ?? '',
    superscript: Boolean(payload.superscript)
  })
  const state = toDocumentState(result.state)
  if (!result.ok) {
    return { ...state, ready: false, message: result.error ?? '插入交叉引用失败。' }
  }
  return state
}

/**
 * 把文档中全部 CiteWeave 正常引用（CITEWEAVE_ITEM 域）原位转成自动引用：
 * 每个角标变成指向参考文献编号书签（CiteWeaveNum_*）的 REF 域，保留上标、外层括号与分隔符。
 */
export async function convertCitationsToAutoRefs(): Promise<CitationConvertResult> {
  const result = await runBridge('convert-citations', {})
  const state = toDocumentState(result.state)
  if (!result.ok) {
    return {
      state: { ...state, ready: false, message: result.error ?? '转换自动引用失败。' },
      citations: [],
      converted: 0,
      skipped: 0,
      total: 0
    }
  }
  return {
    state,
    citations: Array.isArray(result.citations)
      ? (result.citations as DocumentCitation[])
      : [],
    converted: Number(result.converted ?? 0),
    skipped: Number(result.skipped ?? 0),
    total: Number(result.total ?? 0)
  }
}

/**
 * 刷新文档：读回文档里的引用 → 用当前样式重新渲染 → 回写域结果并重建参考文献表。
 */
export async function refreshDocumentCitations(payload: {
  styleId: string
  locale?: string
  superscript?: boolean
  markerMode?: CitationMarkerMode
}): Promise<DocumentCitationResult & { updated: number }> {
  const current = await readDocument()
  if (!current.state.ready) {
    return { ...current, updated: 0 }
  }
  const clusters = current.citations.map((citation) => ({
    items: citation.items,
    prefix: '',
    suffix: ''
  }))
  const settings = getCitationSettings()
  const formatted = await formatCslClusters({
    styleId: payload.styleId,
    locale: payload.locale,
    superscript: payload.superscript,
    markerMode: payload.markerMode ?? settings.markerMode,
    mergeSuperscript: settings.mergeSuperscript,
    mergeMode: settings.mergeMode,
    clusters
  })
  const results = formatted.citations.map((citation) => ({
    text:
      citation.markerText ??
      (payload.superscript && formatted.format === 'numeric'
        ? citation.superscriptText || citation.text
        : citation.text),
    superscript: Boolean(citation.markerSuperscript)
  }))
  const bibliography = formatted.bibliography.map((entry) => ({
    itemId: entry.itemId,
    label: entry.label,
    text: entry.text
  }))
  const result = await runBridge('refresh', {
    results,
    bibliography,
    heading: '参考文献'
  })
  const state = toDocumentState(result.state)
  if (!result.ok) {
    return { state, citations: current.citations, bibliography: current.bibliography, updated: 0 }
  }
  const refreshed = await readDocument()
  return {
    ...refreshed,
    state: state.ready ? refreshed.state : state,
    updated: result.updated ?? 0
  }
}

/** 导出 Word / WPS 用的 VBA 模块，返回文件路径。 */
export function exportWordModule(): { path: string } {
  const candidates = [
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'word', 'CiteWeave.bas'),
    join(process.resourcesPath, 'resources', 'word', 'CiteWeave.bas'),
    join(app.getAppPath(), 'resources', 'word', 'CiteWeave.bas')
  ]
  const source = candidates.find((candidate) => existsSync(candidate))
  if (!source) throw new Error('未找到 VBA 模块文件。')
  const dir = join(app.getPath('userData'), 'citation', 'word')
  mkdirSync(dir, { recursive: true })
  const target = join(dir, 'CiteWeave.bas')
  copyFileSync(source, target)
  try {
    shell.showItemInFolder(target)
  } catch {
    // 打开资源管理器失败不影响导出结果。
  }
  return { path: target }
}

/** 把一条引用送入文档插入队列（供 Word / WPS 内的宏取用）。 */
export function queueCitationForDocument(payload: {
  label?: string
  text: string
  superscript: boolean
  records: CitationRecordInput[]
}): { queued: number } {
  const items = (payload.records ?? []).map((record) => toCslItem(record))
  const queued = enqueueCitation({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    label: payload.label ?? '',
    text: payload.text,
    superscript: Boolean(payload.superscript),
    items
  })
  return { queued }
}

/** 注册引用相关 IPC。 */
export function registerCitationHandlers(): void {
  ipcMain.handle('citation:catalog', (_event, keyword?: string) => getCitationCatalog(keyword))
  ipcMain.handle('citation:installed-styles', () => listInstalledStyles())
  ipcMain.handle('citation:install-style', async (_event, id: string) => {
    const style = await installStyleFromZotero(id)
    return style
  })
  ipcMain.handle('citation:import-style-file', async () => {
    const { dialog } = await import('electron')
    const result = await dialog.showOpenDialog({
      title: '导入 CSL 样式',
      filters: [{ name: 'CSL 样式', extensions: ['csl'] }],
      properties: ['openFile']
    })
    if (result.canceled || !result.filePaths.length) return null
    const filePath = result.filePaths[0]
    const xml = readFileSync(filePath, 'utf8')
    return importStyleXml(xml, filePath.split(/[\\/]/).pop() ?? 'style.csl')
  })
  ipcMain.handle('citation:remove-style', (_event, id: string) => removeStyle(id))
  ipcMain.handle('citation:read-style-xml', (_event, id: string) => ({
    xml: readStyleXml(id)
  }))
  ipcMain.handle(
    'citation:format',
    (
      _event,
      payload: {
        styleId: string
        locale?: string
        superscript?: boolean
        markerMode?: CitationMarkerMode
        mergeSuperscript?: boolean
        mergeMode?: CitationMergeMode
        clusters: CitationClusterInput[]
      }
    ) => {
      const settings = getCitationSettings()
      return formatCitations({
        ...payload,
        // 显式传 markerMode 时按新逻辑；只传旧 superscript 布尔值时保持旧行为；
        // 两者都没传时使用设置里的角标样式。
        markerMode:
          payload.markerMode ?? (payload.superscript === undefined ? settings.markerMode : undefined),
        mergeSuperscript:
          payload.mergeSuperscript === undefined ? settings.mergeSuperscript : payload.mergeSuperscript,
        mergeMode: payload.mergeMode ?? settings.mergeMode
      })
    }
  )
  ipcMain.handle('citation:document-state', async () => {
    const result = await runBridge('detect', {})
    return toDocumentState(result.state)
  })
  ipcMain.handle(
    'citation:insert-citation',
    (
      _event,
      payload: {
        text: string
        superscript: boolean
        records: CitationRecordInput[]
        styleId?: string
        locale?: string
      }
    ) => insertCitationIntoDocument(payload)
  )
  ipcMain.handle(
    'citation:insert-bibliography',
    (
      _event,
      payload: {
        entries: Array<{ itemId: string; label: string; text: string }>
        heading?: string
      }
    ) => insertBibliographyIntoDocument(payload)
  )
  ipcMain.handle('citation:read-document', () => readDocument())
  ipcMain.handle(
    'citation:refresh-document',
    (
      _event,
      payload: {
        styleId: string
        locale?: string
        superscript?: boolean
        markerMode?: CitationMarkerMode
      }
    ) => refreshDocumentCitations(payload)
  )
  ipcMain.handle(
    'citation:insert-crossref',
    (_event, payload: { bookmark: string; text?: string; superscript?: boolean }) =>
      insertCrossReference(payload)
  )
  ipcMain.handle('citation:convert-citations', () => convertCitationsToAutoRefs())
  ipcMain.handle('citation:settings', () => getCitationSettings())
  ipcMain.handle('citation:save-settings', (_event, patch: Partial<CitationSettings>) =>
    saveCitationSettings(patch)
  )
  ipcMain.handle('citation:export-module', () => exportWordModule())
  ipcMain.handle(
    'citation:queue-add',
    (
      _event,
      payload: {
        label?: string
        text: string
        superscript: boolean
        records: CitationRecordInput[]
      }
    ) => queueCitationForDocument(payload)
  )
  ipcMain.handle('citation:sync-library', (_event, records: unknown[]) => ({
    count: updateLibrarySnapshot(records)
  }))
  ipcMain.handle('citation:search-library', (_event, keyword?: string) =>
    searchLibrarySnapshot(keyword)
  )
  ipcMain.handle('citation:hotkey', (_event, accelerator?: string) => {
    if (!accelerator) return getCitationHotkeyStatus()
    const result = registerCitationHotkey(accelerator)
    // 只有注册成功才写入设置，避免把被占用的键记成当前键。
    if (result.registered) saveCitationSettings({ hotkey: result.accelerator })
    return result
  })
  ipcMain.handle(
    'citation:open-picker',
    async (_event, options?: Partial<CitationPickerOptions>) => {
      const result = await openCitationPicker({ ...options, source: 'window' })
      if (!result || !result.records.length) {
        return { inserted: false, message: '已取消选择。' }
      }
      const state = await insertCitationIntoDocument({
        text: result.text,
        superscript: result.superscript,
        records: result.records,
        styleId: result.styleId,
        locale: result.locale
      })
      return {
        inserted: state.ready,
        documentName: state.documentName,
        message: state.ready ? '已在文档中插入引用。' : state.message || '未找到打开的文档。'
      }
    }
  )
}
