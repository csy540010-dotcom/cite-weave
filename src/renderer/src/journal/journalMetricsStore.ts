/**
 * 期刊级共享存储（渲染层 localStorage）。
 *
 * - `citeweave-journal-metrics`：Record<journalId, JournalMetrics[]>，指标本体只存一份，
 *   同一期刊的多篇论文通过同一个 journalId 共享，不为每篇论文复制指标。
 * - `citeweave-journal-links`：Record<recordId, JournalLink>，每篇论文仅存一个 journalId。
 *   使用独立关联表而非改动 ImportRecord 类型，是为了与主列表的并行改动完全隔离。
 * - 同一 (来源, 年份, 学科分类, 指标键) 的真实数据只追加、不覆盖；
 *   刷新时仅更新不含数值的状态条目（如「尚未配置数据源」）的尝试时间。
 */
import type { JournalLink, JournalMetrics } from './journalTypes'

export const METRICS_STORAGE_KEY = 'citeweave-journal-metrics'
export const LINKS_STORAGE_KEY = 'citeweave-journal-links'
export const STORE_UPDATED_EVENT = 'citeweave-journal-metrics-updated'

type MetricsStore = Record<string, JournalMetrics[]>
type LinkStore = Record<string, JournalLink>

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as T) : fallback
  } catch {
    return fallback
  }
}

function notify(): void {
  window.dispatchEvent(new CustomEvent(STORE_UPDATED_EVENT))
}

export function readMetricsStore(): MetricsStore {
  return readJson<MetricsStore>(METRICS_STORAGE_KEY, {})
}

export function getJournalEntries(journalId: string): JournalMetrics[] {
  if (!journalId) return []
  const list = readMetricsStore()[journalId]
  return Array.isArray(list) ? list : []
}

/** 追加指标：历史数据永不覆盖；只有纯状态条目在刷新时被替换为最新尝试时间。 */
export function appendJournalEntries(journalId: string, incoming: JournalMetrics[]): JournalMetrics[] {
  if (!journalId || incoming.length === 0) return getJournalEntries(journalId)
  const store = readMetricsStore()
  const existing = Array.isArray(store[journalId]) ? [...store[journalId]] : []

  for (const entry of incoming) {
    const isStatusOnly = entry.status === 'unconfigured-source' || entry.status === 'pending-confirmation'
    const key = `${entry.source}|${entry.metricYear ?? ''}|${entry.category ?? ''}|${entry.metricKey ?? ''}`
    if (isStatusOnly) {
      const index = existing.findIndex((item) =>
        item.status === entry.status &&
        `${item.source}|${item.metricYear ?? ''}|${item.category ?? ''}|${item.metricKey ?? ''}` === key
      )
      if (index >= 0) existing[index] = entry
      else existing.push(entry)
      continue
    }
    // 真实数据：完全相同的来源/年份/分类/数值视为重复，其余一律追加为历史快照。
    const duplicate = existing.some((item) => snapshotKey(item) === snapshotKey(entry))
    if (!duplicate) existing.push(entry)
  }

  store[journalId] = existing
  localStorage.setItem(METRICS_STORAGE_KEY, JSON.stringify(store))
  notify()
  return existing
}

/** 快照身份：来源 + 年份 + 分类 + 指标键 + 全部真实指标数值。 */
export function snapshotKey(entry: JournalMetrics): string {
  const values = [
    entry.JIF, entry.JIFYear, entry.JCRQuartile, entry.JCRCategory, entry.JIFPercentile,
    entry.CASQuartile, entry.CASYear, entry.CiteScore, entry.CiteScoreYear, entry.SJR, entry.SNIP,
    entry.JIF5Year, entry.CASQuartileBasic, entry.CASQuartileUp, entry.CASQuartileUpTop,
    entry.CASQuartileUpSmall, entry.EI, entry.JCI, entry.CASWarning
  ].map((value) => (value === undefined ? '' : String(value))).join('~')
  return `${entry.source}|${entry.metricYear ?? ''}|${entry.category ?? ''}|${entry.metricKey ?? ''}|${entry.status}|${values}`
}

export function readLinkStore(): LinkStore {
  return readJson<LinkStore>(LINKS_STORAGE_KEY, {})
}

export function getJournalLink(recordId: string): JournalLink | null {
  return readLinkStore()[recordId] ?? null
}

export type RecordJif = {
  value: string
  year?: number
  journalTitle: string
}

/**
 * 从期刊级缓存里取该文献关联期刊的 JIF 最新真实快照。
 * 只认 status === 'success' 且 JIF 有值的记录；没有就返回 null，绝不推算。
 */
export function resolveJif(link: JournalLink, entries: JournalMetrics[]): RecordJif | null {
  const candidates: Array<{ entry: JournalMetrics; value: string }> = []
  for (const entry of entries) {
    if (entry.status !== 'success') continue
    const raw: unknown = entry.JIF
    let value: string | undefined
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      value = raw.toLocaleString('zh-CN', { maximumFractionDigits: 3 })
    } else if (typeof raw === 'string' && raw.trim()) {
      value = raw.trim()
    }
    if (value !== undefined) candidates.push({ entry, value })
  }
  if (candidates.length === 0) return null
  candidates.sort(
    (a, b) => (b.entry.JIFYear ?? b.entry.metricYear ?? 0) - (a.entry.JIFYear ?? a.entry.metricYear ?? 0)
  )
  const { entry, value } = candidates[0]
  return {
    value,
    year: entry.JIFYear ?? entry.metricYear,
    journalTitle: link.journalTitle
  }
}

export function getRecordJif(recordId: string): RecordJif | null {
  const link = getJournalLink(recordId)
  if (!link) return null
  return resolveJif(link, getJournalEntries(link.journalId))
}

export function setJournalLink(recordId: string, link: JournalLink): void {
  const store = readLinkStore()
  store[recordId] = link
  localStorage.setItem(LINKS_STORAGE_KEY, JSON.stringify(store))
  notify()
}
