/**
 * 外部智能体访问服务（主进程）：
 * - 维护渲染层推送的「智能体快照」（文献记录 + 附件路径 + 笔记）；
 * - 通过本地连接器 HTTP 接口提供：搜索、文献详情、按页读 PDF、读/写笔记、生成引用；
 * - 写笔记通过 agentBridge 回到渲染层执行，界面与 localStorage 实时同步；
 * - 仅监听回环地址并复用连接器令牌（见 connectorServer.ts）。
 */
import { app, ipcMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  AgentOwnNote,
  AgentReaderNote,
  AgentRecord,
  AgentRecordSummary,
  AgentSettings,
  AgentSetupInfo,
  AgentSnapshot,
  AgentWriteNoteInput
} from '../../shared/agentTypes'
import { formatCslClusters, toCslItem } from '../citation/cslEngine'
import { getCitationSettings } from '../citation/citationService'
import { requestRendererAction } from './agentBridge'
import { readPdfPages } from './agentPdf'

const DEFAULT_STYLE = 'china-national-standard-gb-t-7714-2015-numeric'
const MAX_RECORDS = 5000
const MAX_OWN_NOTES = 2000
const MAX_READER_NOTES = 20000

let snapshot: AgentSnapshot | null = null
let settings: AgentSettings | null = null

function agentDir(): string {
  return join(app.getPath('userData'), 'agent')
}
function snapshotFile(): string {
  return join(agentDir(), 'snapshot.json')
}
function settingsFile(): string {
  return join(agentDir(), 'settings.json')
}
function connectorFile(): string {
  return join(app.getPath('userData'), 'citation', 'connector.json')
}

function text(value: unknown, max = 500): string {
  return String(value ?? '').trim().slice(0, max)
}

function stringList(value: unknown, maxItems = 64, maxLen = 200): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => text(item, maxLen))
    .filter(Boolean)
    .slice(0, maxItems)
}

function normalizeRecord(raw: unknown): AgentRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const input = raw as Partial<AgentRecord>
  const id = text(input.id, 120)
  const title = text(input.title, 1000)
  if (!id || !title) return null
  const attachments = (Array.isArray(input.attachments) ? input.attachments : [])
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const attachment = item as Partial<AgentRecord['attachments'][number]>
      const path = text(attachment.path, 1000)
      if (!path) return null
      const kind =
        attachment.kind === 'translation' || attachment.kind === 'screenshot'
          ? attachment.kind
          : attachment.kind === 'pdf'
            ? 'pdf'
            : undefined
      return {
        id: text(attachment.id, 160),
        fileName: text(attachment.fileName, 300) || 'document.pdf',
        path,
        ...(kind ? { kind } : {}),
        ...(Number.isFinite(Number(attachment.size)) ? { size: Number(attachment.size) } : {})
      }
    })
    .filter((item): item is AgentRecord['attachments'][number] => Boolean(item))
  return {
    id,
    title,
    authors: stringList(input.authors, 64, 160),
    year: text(input.year, 16),
    venue: text(input.venue, 500),
    doi: text(input.doi, 200),
    itemType: text(input.itemType, 40) || 'journalArticle',
    ...(input.abstract ? { abstract: text(input.abstract, 4000) } : {}),
    keywords: stringList(input.keywords, 40, 80),
    tags: stringList(input.tags, 40, 60),
    ...(input.volume ? { volume: text(input.volume, 40) } : {}),
    ...(input.issue ? { issue: text(input.issue, 40) } : {}),
    ...(input.pages ? { pages: text(input.pages, 80) } : {}),
    ...(input.publisher ? { publisher: text(input.publisher, 200) } : {}),
    ...(input.isbn ? { isbn: text(input.isbn, 40) } : {}),
    ...(input.issn ? { issn: text(input.issn, 40) } : {}),
    ...(input.url ? { url: text(input.url, 1000) } : {}),
    ...(input.language ? { language: text(input.language, 40) } : {}),
    ...(Number.isFinite(Number(input.createdAt)) ? { createdAt: Number(input.createdAt) } : {}),
    attachments
  }
}

function normalizeSnapshot(raw: unknown): AgentSnapshot {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<AgentSnapshot>
  const records = (Array.isArray(input.records) ? input.records : [])
    .slice(0, MAX_RECORDS)
    .map(normalizeRecord)
    .filter((item): item is AgentRecord => Boolean(item))
  const ownNotes: AgentOwnNote[] = (Array.isArray(input.ownNotes) ? input.ownNotes : [])
    .slice(0, MAX_OWN_NOTES)
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const note = item as Partial<AgentOwnNote>
      const id = text(note.id, 120)
      if (!id) return null
      return {
        id,
        title: text(note.title, 200) || '未命名笔记',
        content: text(note.content, 60000),
        tags: stringList(note.tags, 20, 40),
        updatedAt: Number(note.updatedAt) || Date.now()
      }
    })
    .filter((item): item is AgentOwnNote => Boolean(item))
  const readerNotes: AgentReaderNote[] = (Array.isArray(input.readerNotes) ? input.readerNotes : [])
    .slice(0, MAX_READER_NOTES)
    .map((item): AgentReaderNote | null => {
      if (!item || typeof item !== 'object') return null
      const note = item as Partial<AgentReaderNote>
      const id = text(note.id, 120)
      const docKey = text(note.docKey, 200)
      if (!id || !docKey) return null
      return {
        id,
        docKey,
        page: Math.max(1, Math.floor(Number(note.page)) || 1),
        text: text(note.text, 20000),
        ...(note.quote ? { quote: text(note.quote, 4000) } : {}),
        ...(note.parentId ? { parentId: text(note.parentId, 120) } : {}),
        ...(note.source === 'ai' ? { source: 'ai' as const } : {}),
        updatedAt: Number(note.updatedAt) || Date.now()
      }
    })
    .filter((item): item is AgentReaderNote => Boolean(item))
  return {
    records,
    ownNotes,
    readerNotes,
    updatedAt: Number(input.updatedAt) || Date.now()
  }
}

export function loadAgentSnapshot(): AgentSnapshot {
  if (snapshot) return snapshot
  try {
    const raw = readFileSync(snapshotFile(), 'utf8')
    snapshot = normalizeSnapshot(JSON.parse(raw))
  } catch {
    snapshot = normalizeSnapshot(null)
  }
  return snapshot
}

export function updateAgentSnapshot(raw: unknown): { ok: true; counts: AgentSetupInfo['counts']; updatedAt: number } {
  snapshot = normalizeSnapshot(raw)
  snapshot.updatedAt = Date.now()
  try {
    mkdirSync(agentDir(), { recursive: true })
    writeFileSync(snapshotFile(), JSON.stringify(snapshot), 'utf8')
  } catch {
    // 落盘失败不影响内存中的快照
  }
  return {
    ok: true,
    counts: {
      records: snapshot.records.length,
      ownNotes: snapshot.ownNotes.length,
      readerNotes: snapshot.readerNotes.length
    },
    updatedAt: snapshot.updatedAt
  }
}

export function getAgentSettings(): AgentSettings {
  if (settings) return settings
  try {
    const raw = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Partial<AgentSettings>
    // 默认关闭：外部智能体（Claude Code / Codex / MCP 客户端）必须由用户显式开启后才能访问文献库。
    settings = {
      enabled: raw.enabled === true,
      writesEnabled: raw.writesEnabled === true
    }
  } catch {
    settings = { enabled: false, writesEnabled: false }
  }
  return settings
}

export function saveAgentSettings(patch: Partial<AgentSettings>): AgentSettings {
  const current = getAgentSettings()
  settings = {
    enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
    writesEnabled:
      patch.writesEnabled === undefined ? current.writesEnabled : Boolean(patch.writesEnabled)
  }
  try {
    mkdirSync(agentDir(), { recursive: true })
    writeFileSync(settingsFile(), JSON.stringify(settings, null, 2), 'utf8')
  } catch {
    // 忽略写入失败（内存设置仍生效）
  }
  return settings
}

function recordHasPdf(record: AgentRecord): boolean {
  return record.attachments.some((attachment) => isPdfAttachment(attachment))
}

function isPdfAttachment(attachment: AgentRecord['attachments'][number]): boolean {
  if (attachment.kind === 'translation' || attachment.kind === 'screenshot') return false
  if (attachment.kind === 'pdf') return true
  return /\.pdf$/i.test(attachment.fileName) || /\.pdf$/i.test(attachment.path)
}

function termsOf(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean)
}

function matchesAll(haystack: string, terms: string[]): boolean {
  const lower = haystack.toLowerCase()
  return terms.every((term) => lower.includes(term))
}

function excerptAround(source: string, terms: string[], size = 80): string {
  const plain = source.replace(/\s+/g, ' ').trim()
  if (!plain) return ''
  const lower = plain.toLowerCase()
  let index = -1
  for (const term of terms) {
    const found = lower.indexOf(term)
    if (found >= 0 && (index < 0 || found < index)) index = found
  }
  if (index < 0) return plain.slice(0, size * 2)
  const start = Math.max(0, index - 30)
  return `${start > 0 ? '…' : ''}${plain.slice(start, start + size * 2)}${start + size * 2 < plain.length ? '…' : ''}`
}

function summarizeRecord(
  record: AgentRecord,
  matchedNotes: AgentRecordSummary['matchedNotes']
): AgentRecordSummary {
  return {
    id: record.id,
    title: record.title,
    authors: record.authors,
    year: record.year,
    venue: record.venue,
    doi: record.doi,
    itemType: record.itemType,
    attachmentCount: record.attachments.length,
    hasPdf: recordHasPdf(record),
    ...(matchedNotes?.length ? { matchedNotes } : {})
  }
}

function readerNotesFor(recordId: string, readerNotes: AgentReaderNote[]): AgentReaderNote[] {
  return readerNotes.filter(
    (note) => note.docKey === recordId || note.docKey.startsWith(`${recordId}:`)
  )
}

function searchLibrary(query: string, limit: number): AgentRecordSummary[] {
  const snap = loadAgentSnapshot()
  const terms = termsOf(query)
  const max = Math.max(1, Math.min(50, Math.floor(limit) || 12))
  if (!terms.length) {
    return snap.records.slice(0, max).map((record) => summarizeRecord(record, undefined))
  }
  const results: Array<{ score: number; summary: AgentRecordSummary }> = []
  for (const record of snap.records) {
    const haystack = [
      record.title,
      record.venue,
      record.doi,
      record.year,
      record.abstract ?? '',
      ...record.authors,
      ...(record.keywords ?? []),
      ...(record.tags ?? [])
    ].join(' ')
    const metaMatch = matchesAll(haystack, terms)
    const matchedNotes: NonNullable<AgentRecordSummary['matchedNotes']> = []
    for (const note of readerNotesFor(record.id, snap.readerNotes)) {
      const noteText = `${note.text} ${note.quote ?? ''}`
      if (matchesAll(noteText, terms)) {
        matchedNotes.push({
          type: 'reader',
          id: note.id,
          page: note.page,
          excerpt: excerptAround(noteText, terms)
        })
        if (matchedNotes.length >= 3) break
      }
    }
    if (!metaMatch && matchedNotes.length === 0) continue
    let score = 0
    const titleLower = record.title.toLowerCase()
    if (matchesAll(titleLower, terms)) score += 5
    for (const term of terms) {
      if (titleLower.includes(term)) score += 2
      if (record.doi.toLowerCase().includes(term)) score += 3
      if (record.authors.some((author) => author.toLowerCase().includes(term))) score += 1
    }
    if (matchedNotes.length) score += 2
    results.push({ score, summary: summarizeRecord(record, matchedNotes) })
  }
  results.sort(
    (a, b) =>
      b.score - a.score ||
      Number(b.summary.year || 0) - Number(a.summary.year || 0) ||
      a.summary.title.localeCompare(b.summary.title)
  )
  return results.slice(0, max).map((item) => item.summary)
}

/** 检索我的笔记（自建笔记，不与文献关联）。 */
function searchOwnNotes(query: string, limit: number): AgentOwnNote[] {
  const snap = loadAgentSnapshot()
  const terms = termsOf(query)
  const max = Math.max(1, Math.min(50, Math.floor(limit) || 12))
  if (!terms.length) return snap.ownNotes.slice(0, max)
  return snap.ownNotes
    .filter((note) => matchesAll(`${note.title} ${note.content} ${note.tags.join(' ')}`, terms))
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, max)
}

function resolveRecordOrThrow(id: string): AgentRecord {
  const record = loadAgentSnapshot().records.find((item) => item.id === id)
  if (!record) throw Object.assign(new Error(`未找到文献记录：${id}`), { status: 404 })
  return record
}

function connectorInfo(): { port: number; file: string } {
  const file = connectorFile()
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { port?: number }
    return { port: Number(raw.port) || 0, file }
  } catch {
    return { port: 0, file }
  }
}

function resolveAgentCli(name: string): string {
  const candidates = [
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'agent-cli', name),
    join(process.resourcesPath, 'resources', 'agent-cli', name),
    join(app.getAppPath(), 'resources', 'agent-cli', name)
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[candidates.length - 1]
}

export function getAgentSetupInfo(): AgentSetupInfo {
  const snap = loadAgentSnapshot()
  const current = getAgentSettings()
  const connector = connectorInfo()
  const mcpPath = resolveAgentCli('citeweave-mcp.mjs')
  const cliPath = resolveAgentCli('citeweave.mjs')
  const mcpConfig = {
    mcpServers: {
      citeweave: {
        command: 'node',
        args: [mcpPath],
        env: { CITEWEAVE_CONNECTOR_FILE: connector.file }
      }
    }
  }
  const escapeCmd = (value: string): string => `"${value.replace(/"/g, '\\"')}"`
  return {
    settings: current,
    counts: {
      records: snap.records.length,
      ownNotes: snap.ownNotes.length,
      readerNotes: snap.readerNotes.length
    },
    updatedAt: snap.updatedAt,
    connectorPort: connector.port,
    connectorFile: connector.file,
    cliPath,
    mcpPath,
    mcpConfigJson: JSON.stringify(mcpConfig, null, 2),
    mcpAddCommand: `claude mcp add citeweave --env CITEWEAVE_CONNECTOR_FILE=${escapeCmd(connector.file)} -- node ${escapeCmd(mcpPath)}`
  }
}

export function registerAgentHandlers(): void {
  ipcMain.handle('agent:sync-snapshot', (_event, payload: unknown) => updateAgentSnapshot(payload))
  ipcMain.handle('agent:setup', () => getAgentSetupInfo())
  ipcMain.handle('agent:save-settings', (_event, patch: Partial<AgentSettings>) =>
    saveAgentSettings(patch ?? {})
  )
}

type RouteResult = { status: number; body: Record<string, unknown> }

function fail(status: number, error: string): RouteResult {
  return { status, body: { ok: false, error } }
}

function ensureEnabled(): RouteResult | null {
  if (!getAgentSettings().enabled) {
    return fail(403, '外部智能体访问未启用：请在 CiteWeave「设置 → AI」中开启「允许外部智能体访问」。')
  }
  return null
}

/** 处理本地连接器中的 /agent/* 请求。令牌校验由 connectorServer 完成。 */
export async function handleAgentRoute(input: {
  method: string
  pathname: string
  url: URL
  body: Record<string, unknown>
}): Promise<RouteResult> {
  const { method, pathname, url, body } = input
  if (pathname === '/agent/status' && method === 'GET') {
    const info = getAgentSetupInfo()
    return {
      status: 200,
      body: { ok: true, app: 'CiteWeave', version: app.getVersion(), ...info }
    }
  }
  const disabled = ensureEnabled()
  if (disabled) return disabled

  if (pathname === '/agent/search' && method === 'GET') {
    const query = url.searchParams.get('q') ?? ''
    const limit = Number(url.searchParams.get('limit') ?? 12)
    const scope = url.searchParams.get('scope') ?? 'library'
    if (scope === 'notes') {
      const notes = searchOwnNotes(query, limit)
      return { status: 200, body: { ok: true, query, scope, ownNotes: notes } }
    }
    const items = searchLibrary(query, limit)
    return { status: 200, body: { ok: true, query, count: items.length, items } }
  }

  if (pathname === '/agent/library' && method === 'GET') {
    const query = url.searchParams.get('q') ?? ''
    const limit = Number(url.searchParams.get('limit') ?? 50)
    const items = searchLibrary(query, limit)
    return { status: 200, body: { ok: true, count: items.length, items } }
  }

  if (pathname === '/agent/record' && method === 'GET') {
    const id = url.searchParams.get('id') ?? ''
    try {
      const record = resolveRecordOrThrow(id)
      const snap = loadAgentSnapshot()
      const attachments = record.attachments.map((attachment) => ({
        ...attachment,
        isPdf: isPdfAttachment(attachment)
      }))
      return {
        status: 200,
        body: {
          ok: true,
          record: { ...record, attachments },
          readerNotes: readerNotesFor(record.id, snap.readerNotes)
        }
      }
    } catch (error) {
      return fail(404, error instanceof Error ? error.message : String(error))
    }
  }

  if (pathname === '/agent/read' && method === 'GET') {
    const id = url.searchParams.get('id') ?? url.searchParams.get('recordId') ?? ''
    const attachmentId = url.searchParams.get('attachmentId') ?? ''
    const pages = url.searchParams.get('pages') ?? undefined
    let record: AgentRecord
    try {
      record = resolveRecordOrThrow(id)
    } catch (error) {
      return fail(404, error instanceof Error ? error.message : String(error))
    }
    const candidates = record.attachments.filter((attachment) => isPdfAttachment(attachment))
    if (!candidates.length) {
      return fail(
        404,
        `文献「${record.title}」没有 PDF 附件，只有题录信息：${JSON.stringify({
          title: record.title,
          authors: record.authors,
          year: record.year,
          venue: record.venue,
          doi: record.doi,
          abstract: record.abstract ?? ''
        })}`
      )
    }
    const attachment = attachmentId
      ? candidates.find((item) => item.id === attachmentId)
      : candidates[0]
    if (!attachment) return fail(404, `未找到指定 PDF 附件：${attachmentId}`)
    try {
      const result = await readPdfPages(attachment.path, pages)
      return {
        status: 200,
        body: {
          ok: true,
          recordId: record.id,
          title: record.title,
          attachment: { id: attachment.id, fileName: attachment.fileName },
          ...result
        }
      }
    } catch (error) {
      return fail(500, error instanceof Error ? error.message : String(error))
    }
  }

  if (pathname === '/agent/notes' && method === 'GET') {
    const snap = loadAgentSnapshot()
    const recordId = url.searchParams.get('recordId') ?? ''
    const type = url.searchParams.get('type') ?? 'all'
    const ownNotes = type === 'reader' ? [] : snap.ownNotes.slice(0, 100)
    const readerNotes =
      type === 'own'
        ? []
        : recordId
          ? readerNotesFor(recordId, snap.readerNotes)
          : snap.readerNotes.slice(0, 200)
    return {
      status: 200,
      body: { ok: true, ownNotes, readerNotes }
    }
  }

  if (pathname === '/agent/notes' && method === 'POST') {
    if (!getAgentSettings().writesEnabled) {
      return fail(403, '外部智能体写入已关闭：请在 CiteWeave「设置 → AI」中开启「允许外部智能体写回笔记」。')
    }
    const payload = body as Partial<AgentWriteNoteInput>
    const content = text(payload.content, 50000)
    if (!content) return fail(400, 'content 不能为空。')
    const type = payload.type === 'reader' ? 'reader' : 'own'
    try {
      if (type === 'own') {
        const created = await requestRendererAction('create-own-note', {
          title: text(payload.title, 200),
          content,
          tags: payload.tags ?? []
        })
        return { status: 200, body: { ok: true, note: created } }
      }
      const recordId = text(payload.recordId, 120)
      const docKey = text(payload.docKey, 200) || (recordId ? `${recordId}:` : '')
      if (!docKey) return fail(400, '写入阅读笔记需要 recordId 或 docKey。')
      const created = await requestRendererAction('add-reader-note', {
        docKey,
        recordId,
        page: Number(payload.page) || 1,
        text: content,
        quote: text(payload.quote, 4000),
        parentId: text(payload.parentId, 120) || null
      })
      return { status: 200, body: { ok: true, note: created } }
    } catch (error) {
      return fail(500, error instanceof Error ? error.message : String(error))
    }
  }

  if (pathname === '/agent/cite' && method === 'POST') {
    const ids = Array.isArray(body.ids)
      ? body.ids.map((item) => text(item, 120)).filter(Boolean)
      : []
    if (!ids.length) return fail(400, 'ids 不能为空（要引用的文献记录 id 列表）。')
    const snap = loadAgentSnapshot()
    const records: AgentRecord[] = []
    for (const id of ids) {
      const record = snap.records.find((item) => item.id === id)
      if (!record) return fail(404, `未找到文献记录：${id}`)
      records.push(record)
    }
    const settings = getCitationSettings()
    const styleId = text(body.styleId, 120) || settings.styleId || DEFAULT_STYLE
    const locale = text(body.locale, 20) || settings.locale || 'zh-CN'
    try {
      const result = await formatCslClusters({
        styleId,
        locale,
        clusters: records.map((record) => ({
          items: [
            toCslItem({
              id: record.id,
              itemType: record.itemType,
              title: record.title,
              authors: record.authors,
              year: record.year,
              publicationTitle: record.venue,
              doi: record.doi,
              isbn: record.isbn,
              issn: record.issn,
              publisher: record.publisher,
              volume: record.volume,
              issue: record.issue,
              pages: record.pages,
              abstract: record.abstract,
              keywords: record.keywords,
              url: record.url,
              language: record.language
            })
          ]
        })) as never
      })
      return {
        status: 200,
        body: {
          ok: true,
          styleId: result.styleId,
          styleTitle: result.styleTitle,
          locale: result.locale,
          citations: result.citations.map((citation) => ({
            itemIds: citation.itemIds,
            text: citation.markerText || citation.text
          })),
          bibliography: result.bibliography.map((entry) => ({
            index: entry.index,
            itemId: entry.itemId,
            label: entry.label,
            text: entry.text
          })),
          warnings: result.warnings
        }
      }
    } catch (error) {
      return fail(500, error instanceof Error ? error.message : String(error))
    }
  }

  return fail(404, `未知的外部智能体接口：${method} ${pathname}`)
}
