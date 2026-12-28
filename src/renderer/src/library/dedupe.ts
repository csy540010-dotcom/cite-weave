/**
 * 统一文献去重与合并（纯函数，不依赖 Electron）。
 *
 * 优先级：DOI 精确 → 附件 SHA-256 → 标题/作者/年份/期刊联合判定。
 * 只有 DOI 与哈希可以自动合并；标题相似只列为疑似重复，绝不自动合并。
 */

export type MergeableRecord = {
  id: string
  name?: string
  doi?: string
  isbn?: string
  metadata?: {
    title?: string
    authors?: string[]
    year?: string
    journal?: string
    doi?: string
    [key: string]: unknown
  }
  publicationTitle?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  itemType?: string
  coverUrl?: string
  edition?: string
  fileAttachments?: Array<{ id: string; sha256: string; path: string; fileName: string; size: number; addedAt: number }>
  manualFields?: string[]
  duplicateOf?: string
}

export type DedupeAction = 'new' | 'merged' | 'likely-duplicate' | 'skipped-attachment'

export type DedupeDecision = {
  action: DedupeAction
  targetId?: string
  reason: string
  score?: number
}

export function normalizeDoi(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .trim()
    .replace(/^doi:\s*/i, '')
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/[)\].,;]+$/g, '')
    .toLowerCase()
}

function normalizeText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .replace(/\b(the|a|an|of|in|on|for|and)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function tokens(value: unknown): string[] {
  return normalizeText(value).split(' ').filter((word) => word.length > 2)
}

function titleSimilarity(a: unknown, b: unknown): number {
  const left = tokens(a)
  const right = tokens(b)
  if (!left.length || !right.length) return 0
  const rightSet = new Set(right)
  const overlap = left.filter((word) => rightSet.has(word)).length
  return overlap / Math.max(1, Math.min(left.length, right.length))
}

function authorsOverlap(a: string[] = [], b: string[] = []): boolean {
  if (!a.length || !b.length) return false
  const surname = (name: string) => normalizeText(name).split(' ').filter(Boolean).slice(-1)[0] ?? ''
  const right = new Set(b.map(surname).filter(Boolean))
  return a.map(surname).some((name) => name && right.has(name))
}

function yearClose(a?: string, b?: string): boolean {
  const y1 = Number(a || 0)
  const y2 = Number(b || 0)
  if (!y1 || !y2) return true // 缺年份时不据此否定，但仍需标题与作者达标
  return Math.abs(y1 - y2) <= 1
}

function journalClose(a?: string, b?: string): boolean {
  if (!a || !b) return true
  return normalizeText(a) === normalizeText(b)
}

function titleOf(record: MergeableRecord): string {
  return record.metadata?.title || record.name || ''
}

function authorsOf(record: MergeableRecord): string[] {
  return record.metadata?.authors ?? []
}

function yearOf(record: MergeableRecord): string {
  return record.metadata?.year || ''
}

function journalOf(record: MergeableRecord): string {
  return record.publicationTitle || record.metadata?.journal || ''
}

/**
 * 判定单条待导入记录与已有记录的关系。
 */
export function detectDuplicate(
  incoming: MergeableRecord,
  existing: MergeableRecord[]
): DedupeDecision {
  const doi = normalizeDoi(incoming.doi || incoming.metadata?.doi)
  if (doi) {
    const hit = existing.find((item) => normalizeDoi(item.doi || item.metadata?.doi) === doi)
    if (hit) {
      return { action: 'merged', targetId: hit.id, reason: 'DOI 精确匹配，自动合并到已有文献。' }
    }
  }

  const hashes = new Set((incoming.fileAttachments ?? []).map((item) => item.sha256))
  if (hashes.size) {
    for (const item of existing) {
      const shared = (item.fileAttachments ?? []).some((ref) => hashes.has(ref.sha256))
      if (shared) {
        return {
          action: 'merged',
          targetId: item.id,
          reason: '附件 SHA-256 与已有附件一致，合并文献并跳过重复附件。'
        }
      }
    }
  }

  let best: { record: MergeableRecord; score: number } | null = null
  for (const item of existing) {
    const titleScore = titleSimilarity(titleOf(incoming), titleOf(item))
    if (titleScore < 0.86) continue
    if (!authorsOverlap(authorsOf(incoming), authorsOf(item))) continue
    if (!yearClose(yearOf(incoming), yearOf(item))) continue
    if (!journalClose(journalOf(incoming), journalOf(item))) continue
    // 不同 DOI 不能自动合并；若两边 DOI 都存在且不同，直接排除。
    const theirDoi = normalizeDoi(item.doi || item.metadata?.doi)
    if (doi && theirDoi && doi !== theirDoi) continue
    if (!best || titleScore > best.score) best = { record: item, score: titleScore }
  }

  if (best) {
    return {
      action: 'likely-duplicate',
      targetId: best.record.id,
      score: best.score,
      reason: '标题/作者/年份/期刊高度相似，需人工确认后才能合并。'
    }
  }

  return { action: 'new', reason: '未发现匹配记录，创建新的文献条目。' }
}

export type MergeResult = {
  patch: Partial<MergeableRecord>
  conflicts: string[]
  addedAttachments: NonNullable<MergeableRecord['fileAttachments']>
  skippedAttachments: number
}

const FIELD_KEYS = [
  'name', 'doi', 'isbn', 'publicationTitle', 'publisher', 'volume', 'issue',
  'pages', 'abstract', 'itemType', 'coverUrl', 'edition'
] as const

/**
 * 把 incoming 合并到 target：手工字段绝对不覆盖；空字段可补全；
 * 冲突保留原值并记录字段名；附件按 SHA-256 去重后追加。
 */
export function mergeIntoTarget(
  target: MergeableRecord,
  incoming: MergeableRecord
): MergeResult {
  const patch: Partial<MergeableRecord> = {}
  const conflicts: string[] = []
  const manual = new Set(target.manualFields ?? [])

  const fill = (key: string, value: unknown) => {
    const current = (target as unknown as Record<string, unknown>)[key]
    if (manual.has(key)) {
      if (value && JSON.stringify(current) !== JSON.stringify(value)) conflicts.push(key)
      return
    }
    if (current === undefined || current === '' || (Array.isArray(current) && current.length === 0)) {
      if (value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)) {
        (patch as unknown as Record<string, unknown>)[key] = value
      }
    } else if (JSON.stringify(current) !== JSON.stringify(value) && value) {
      conflicts.push(key)
    }
  }

  for (const key of FIELD_KEYS) {
    fill(key, (incoming as unknown as Record<string, unknown>)[key])
  }
  fill('keywords', incoming.keywords)

  const targetMeta = target.metadata ?? {}
  const incomingMeta = incoming.metadata ?? {}
  const metaPatch: Record<string, unknown> = {}
  for (const key of ['title', 'authors', 'year', 'journal', 'doi']) {
    const metaKey = `metadata.${key}`
    const current = (targetMeta as Record<string, unknown>)[key]
    const value = (incomingMeta as Record<string, unknown>)[key]
    if (manual.has(metaKey)) {
      if (value && JSON.stringify(current) !== JSON.stringify(value)) conflicts.push(metaKey)
      continue
    }
    if (current === undefined || current === '' || (Array.isArray(current) && current.length === 0)) {
      if (value !== undefined && value !== '' && !(Array.isArray(value) && value.length === 0)) {
        metaPatch[key] = value
      }
    } else if (JSON.stringify(current) !== JSON.stringify(value) && value) {
      conflicts.push(metaKey)
    }
  }
  if (Object.keys(metaPatch).length) {
    patch.metadata = { ...targetMeta, ...metaPatch } as MergeableRecord['metadata']
  }

  const existingHashes = new Set((target.fileAttachments ?? []).map((ref) => ref.sha256))
  const addedAttachments: NonNullable<MergeableRecord['fileAttachments']> = []
  let skippedAttachments = 0
  for (const ref of incoming.fileAttachments ?? []) {
    if (existingHashes.has(ref.sha256)) {
      skippedAttachments += 1
      continue
    }
    existingHashes.add(ref.sha256)
    addedAttachments.push(ref)
  }
  if (addedAttachments.length) {
    patch.fileAttachments = [...(target.fileAttachments ?? []), ...addedAttachments]
  }
  if (conflicts.length) patch.duplicateOf = undefined

  return { patch, conflicts, addedAttachments, skippedAttachments }
}
