/**
 * 文献库快照转换（渲染层）。
 *
 * 文献库记录只存在于渲染层，主进程与本地连接器取不到；
 * 这里把记录压缩成检索用的最小快照，由 App 推给主进程。
 */
import type { CitationSnapshotRecord } from '../../../shared/citationTypes'
import type { LibraryRecord } from '../library/LibraryView'

/** 文献库记录 → 检索快照（不要求有 PDF：仅题录、剪藏、截图等条目都可被引用）。 */
export function toSnapshotRecord(record: LibraryRecord): CitationSnapshotRecord {
  const meta = record.metadata
  return {
    id: record.id,
    title:
      (meta?.title ?? '').trim() ||
      (record.name ?? '').replace(/\.pdf$/i, '').trim() ||
      '未命名文献',
    authors: Array.isArray(meta?.authors) ? meta!.authors.filter(Boolean) : [],
    year: meta?.year ?? '',
    venue: meta?.journal ?? record.publicationTitle ?? '',
    doi: meta?.doi ?? record.doi ?? '',
    itemType: record.itemType ?? 'journalArticle'
  }
}
