/**
 * 渲染层：外部智能体桥接。
 * - 把文献库记录 + 笔记整理成主进程可用的快照（主进程读不到 localStorage）；
 * - 接收主进程转来的写笔记请求，写入 localStorage 并派发变更事件，界面实时刷新。
 */
import type {
  AgentActionRequest,
  AgentOwnNote,
  AgentReaderNote,
  AgentRecord,
  AgentSnapshot
} from '../../../shared/agentTypes'
import type { LibraryRecord } from '../library/LibraryView'
import { createOwnNote, loadOwnNotes } from '../notes/ownNotes'
import { noteContentToPlainText } from '../notes/richText'
import { appendReaderNote, listAllReaderNotes, makeReaderNote } from '../reading/readerNotes'

/** 文献库记录 → 外部智能体可见的记录（只暴露安全的 PDF 附件路径）。 */
export function toAgentRecord(record: LibraryRecord): AgentRecord {
  const meta = record.metadata
  const attachments = (record.fileAttachments ?? [])
    .filter((attachment) => {
      if (!attachment.path) return false
      if (attachment.kind === 'screenshot') return false
      if (attachment.kind === 'translation' || attachment.kind === 'pdf') return true
      return /\.pdf$/i.test(attachment.fileName) || /\.pdf$/i.test(attachment.path)
    })
    .map((attachment) => ({
      id: attachment.id,
      fileName: attachment.fileName,
      path: attachment.path,
      kind: attachment.kind === 'translation' ? ('translation' as const) : ('pdf' as const),
      size: attachment.size
    }))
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
    itemType: record.literatureItemType ?? record.itemType ?? 'journalArticle',
    ...(meta?.abstract || record.abstract ? { abstract: meta?.abstract || record.abstract } : {}),
    keywords: meta?.keywords?.length ? meta.keywords : record.keywords ?? [],
    tags: record.tags?.length ? record.tags : meta?.tags ?? [],
    ...(meta?.volume || record.volume ? { volume: meta?.volume || record.volume } : {}),
    ...(meta?.issue || record.issue ? { issue: meta?.issue || record.issue } : {}),
    ...(meta?.pages || record.pages ? { pages: meta?.pages || record.pages } : {}),
    ...(meta?.publisher || record.publisher
      ? { publisher: meta?.publisher || record.publisher }
      : {}),
    ...(record.isbn ? { isbn: record.isbn } : {}),
    ...(record.issn || meta?.issn ? { issn: record.issn || meta?.issn } : {}),
    ...(record.link ? { url: record.link } : {}),
    ...(Number.isFinite(record.createdAt) ? { createdAt: record.createdAt } : {}),
    attachments
  }
}

function ownNotesSnapshot(): AgentOwnNote[] {
  return loadOwnNotes().map((note) => ({
    id: note.id,
    title: note.title,
    content: noteContentToPlainText(note.content, note.format),
    tags: note.tags,
    updatedAt: note.updatedAt
  }))
}

function readerNotesSnapshot(): AgentReaderNote[] {
  return listAllReaderNotes().map((entry) => ({
    id: entry.note.id,
    docKey: entry.docKey,
    page: entry.note.page,
    text: entry.note.text,
    ...(entry.note.quote ? { quote: entry.note.quote } : {}),
    ...(entry.note.parentId ? { parentId: entry.note.parentId } : {}),
    ...(entry.note.source === 'ai' ? { source: 'ai' as const } : {}),
    updatedAt: entry.note.updatedAt
  }))
}

export function buildAgentSnapshot(records: AgentRecord[]): AgentSnapshot {
  return {
    records,
    ownNotes: ownNotesSnapshot(),
    readerNotes: readerNotesSnapshot(),
    updatedAt: Date.now()
  }
}

/** 处理主进程转来的写操作请求（注册一次即可）。 */
export function installAgentActionHandler(): () => void {
  if (typeof window.api?.agentOnActionRequest !== 'function') return () => undefined
  return window.api.agentOnActionRequest((request: AgentActionRequest) => {
    const payload = request.payload ?? {}
    const respond = (ok: boolean, result?: unknown, error?: string): void => {
      window.api.agentRespondAction({ id: request.id, ok, result, error })
    }
    try {
      if (request.action === 'create-own-note') {
        const created = createOwnNote({
          title: String(payload.title ?? ''),
          content: String(payload.content ?? ''),
          format: 'plain',
          tags: payload.tags as string[] | string | undefined
        })
        respond(true, {
          id: created.id,
          title: created.title,
          tags: created.tags,
          updatedAt: created.updatedAt
        })
        return
      }
      if (request.action === 'add-reader-note') {
        const recordId = String(payload.recordId ?? '')
        const docKey = String(payload.docKey ?? '') || (recordId ? `${recordId}:` : '')
        if (!docKey) throw new Error('缺少 recordId / docKey，无法写入阅读笔记。')
        const note = makeReaderNote({
          page: Math.max(1, Math.floor(Number(payload.page)) || 1),
          text: String(payload.text ?? ''),
          quote: payload.quote ? String(payload.quote) : undefined,
          parentId: payload.parentId ? String(payload.parentId) : null,
          source: 'ai'
        })
        appendReaderNote(docKey, note)
        respond(true, {
          id: note.id,
          docKey,
          page: note.page,
          updatedAt: note.updatedAt
        })
        return
      }
      respond(false, undefined, `未知操作：${request.action}`)
    } catch (error) {
      respond(false, undefined, error instanceof Error ? error.message : String(error))
    }
  })
}
