/**
 * 文献库快照（主进程）。
 *
 * 文献库记录保存在渲染层的 localStorage，主进程与本地连接器取不到；
 * 渲染层在文献库变化时把快照推过来，这里负责保存与检索，
 * 供文档内的选文献窗口（以及连接器的宏接口）使用。
 */
import { app } from 'electron'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CitationSnapshotRecord } from '../../shared/citationTypes'

const MAX_RECORDS = 20000
const MAX_TEXT_LENGTH = 500

let snapshot: CitationSnapshotRecord[] = []
let loaded = false

function snapshotFile(): string {
  return join(app.getPath('userData'), 'citation', 'library-snapshot.json')
}

/** 规范化单条快照记录。 */
function normalizeRecord(raw: unknown): CitationSnapshotRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Partial<CitationSnapshotRecord>
  const id = String(record.id ?? '').trim()
  const title = String(record.title ?? '')
    .trim()
    .slice(0, MAX_TEXT_LENGTH)
  if (!id || !title) return null
  return {
    id,
    title,
    authors: Array.isArray(record.authors)
      ? record.authors
          .map((name) => String(name ?? '').trim())
          .filter(Boolean)
          .slice(0, 64)
      : [],
    year: String(record.year ?? '')
      .trim()
      .slice(0, 16),
    venue: String(record.venue ?? '')
      .trim()
      .slice(0, MAX_TEXT_LENGTH),
    doi: String(record.doi ?? '')
      .trim()
      .slice(0, 200),
    itemType: String(record.itemType ?? 'journalArticle')
  }
}

/** 从磁盘载入快照（应用启动时调用一次）。 */
export function loadLibrarySnapshot(): CitationSnapshotRecord[] {
  if (loaded) return snapshot
  loaded = true
  try {
    const raw = readFileSync(snapshotFile(), 'utf8')
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      snapshot = parsed
        .map((record) => normalizeRecord(record))
        .filter((record): record is CitationSnapshotRecord => Boolean(record))
    }
  } catch {
    snapshot = []
  }
  return snapshot
}

/** 用渲染层推送的快照覆盖当前快照。 */
export function updateLibrarySnapshot(records: unknown[]): number {
  const next = (Array.isArray(records) ? records : [])
    .slice(0, MAX_RECORDS)
    .map((record) => normalizeRecord(record))
    .filter((record): record is CitationSnapshotRecord => Boolean(record))
  snapshot = next
  loaded = true
  try {
    const dir = join(app.getPath('userData'), 'citation')
    mkdirSync(dir, { recursive: true })
    writeFileSync(snapshotFile(), JSON.stringify(next), 'utf8')
  } catch {
    // 落盘失败不影响内存中的快照。
  }
  return snapshot.length
}

/** 当前快照。 */
export function getLibrarySnapshot(): CitationSnapshotRecord[] {
  return loadLibrarySnapshot()
}

/**
 * 检索快照：按标题、作者、年份、期刊、DOI 模糊匹配。
 * 关键词为空时返回最近更新的前 200 条。
 */
export function searchLibrarySnapshot(keyword?: string, limit = 200): CitationSnapshotRecord[] {
  const records = loadLibrarySnapshot()
  const query = (keyword ?? '').trim().toLowerCase()
  if (!query) return records.slice(0, limit)
  const terms = query.split(/\s+/).filter(Boolean)
  const matched = records.filter((record) => {
    const haystack = [record.title, record.venue, record.doi, record.year, ...record.authors]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => haystack.includes(term))
  })
  return matched.slice(0, limit)
}
