/**
 * 「笔记」栏目里的自建笔记（与文献阅读笔记、批注分开存放）：
 * - 纯本地 localStorage 存储，按需新建 / 编辑 / 删除；
 * - 一条自建笔记包含标题、正文（富文本 HTML；旧数据可能为纯文本）、标签与时间戳；
 * - 提供变更事件，笔记页据此刷新列表。
 */
import { noteContentToPlainText, type NoteContentFormat } from './richText'

export type OwnNote = {
  id: string
  title: string
  content: string
  /** 正文格式：html 为所见即所得富文本；plain 为纯文本；缺省时兼容旧数据（按内容自动识别）。 */
  format?: NoteContentFormat
  tags: string[]
  createdAt: number
  updatedAt: number
}

function deriveFallbackTitle(content: string, format?: NoteContentFormat): string {
  const text = noteContentToPlainText(content, format)
  return text.split(/\r?\n/)[0].trim().slice(0, 40)
}

const STORAGE_KEY = 'citeweave.own.notes.v1'
export const OWN_NOTES_CHANGED_EVENT = 'citeweave:own-notes-changed'

function readRaw(): unknown {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    return JSON.parse(raw)
  } catch {
    return []
  }
}

function sanitizeTags(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，;；]/)
      : []
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const tag = item.trim().replace(/^#+\s*/, '').slice(0, 30)
    if (!tag || out.includes(tag)) continue
    out.push(tag)
    if (out.length >= 20) break
  }
  return out
}

function sanitizeOwnNote(value: unknown): OwnNote | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<OwnNote>
  const title = typeof item.title === 'string' ? item.title.trim().slice(0, 200) : ''
  const content = typeof item.content === 'string' ? item.content.slice(0, 200_000) : ''
  const format: NoteContentFormat | undefined =
    item.format === 'html' || item.format === 'plain' ? item.format : undefined
  if (!title && !content.trim()) return null
  const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now()
  const updatedAt = Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : createdAt
  const note: OwnNote = {
    id: typeof item.id === 'string' && item.id ? item.id : `own-${createdAt.toString(36)}`,
    title: title || '未命名笔记',
    content,
    tags: sanitizeTags(item.tags),
    createdAt,
    updatedAt
  }
  if (format) note.format = format
  return note
}

function writeStore(notes: OwnNote[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(notes))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
}

function notify(): void {
  try {
    window.dispatchEvent(new CustomEvent(OWN_NOTES_CHANGED_EVENT))
  } catch {
    // 忽略事件派发失败
  }
}

export function loadOwnNotes(): OwnNote[] {
  const raw = readRaw()
  if (!Array.isArray(raw)) return []
  return raw
    .map(sanitizeOwnNote)
    .filter((note): note is OwnNote => note !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function makeOwnNoteId(): string {
  return `own-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function createOwnNote(input: {
  title?: string
  content?: string
  format?: NoteContentFormat
  tags?: string[] | string
}): OwnNote {
  const now = Date.now()
  const title = String(input.title || '').trim().slice(0, 200)
  const content = String(input.content || '').slice(0, 200_000)
  const format = input.format
  const note: OwnNote = {
    id: makeOwnNoteId(),
    title: title || deriveFallbackTitle(content, format) || '未命名笔记',
    content,
    tags: sanitizeTags(input.tags),
    createdAt: now,
    updatedAt: now
  }
  if (format) note.format = format
  writeStore([note, ...loadOwnNotes().filter((item) => item.id !== note.id)])
  notify()
  return note
}

export function updateOwnNote(
  id: string,
  patch: Partial<{ title: string; content: string; format: NoteContentFormat; tags: string[] | string }>
): OwnNote | null {
  const notes = loadOwnNotes()
  const index = notes.findIndex((item) => item.id === id)
  if (index < 0) return null
  const current = notes[index]
  const title = patch.title !== undefined ? String(patch.title).trim().slice(0, 200) : current.title
  const content = patch.content !== undefined ? String(patch.content).slice(0, 200_000) : current.content
  const format = patch.format !== undefined ? patch.format : current.format
  const tags = patch.tags !== undefined ? sanitizeTags(patch.tags) : current.tags
  const updated: OwnNote = {
    ...current,
    title: title || deriveFallbackTitle(content, format) || '未命名笔记',
    content,
    tags,
    updatedAt: Date.now()
  }
  if (format) updated.format = format
  notes[index] = updated
  writeStore(notes)
  notify()
  return updated
}

export function deleteOwnNote(id: string): void {
  const notes = loadOwnNotes().filter((item) => item.id !== id)
  writeStore(notes)
  notify()
}
