/**
 * 「随记」数据层：
 * - 额外笔记统一存放在 localStorage（与主界面 / 随记浮框共享同一份数据）；
 * - 每条随记可归到「随记库（独立）」或某篇文献 / 文章下，支持标签、置顶、回收站；
 * - 通过自定义事件 + storage 事件同步主界面、阅读器侧栏与独立浮框。
 */
import type {
  QuickNoteContext,
  QuickNoteTarget,
  QuickNoteTargetKind
} from '../../../shared/quickNoteTypes'

export type QuickNote = {
  id: string
  title: string
  content: string
  tags: string[]
  target: QuickNoteTarget
  pinned?: boolean
  createdAt: number
  updatedAt: number
  trashedAt?: number
}

export const QUICK_NOTES_KEY = 'citeweave.quick.notes.v1'
export const QUICK_NOTES_CHANGED_EVENT = 'citeweave:quick-notes-changed'

const TARGET_KINDS: QuickNoteTargetKind[] = ['standalone', 'library', 'article']

function asString(value: unknown, max = 200_000): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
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

export function normalizeQuickNoteTarget(value: unknown): QuickNoteTarget {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<QuickNoteTarget>
  const kind = TARGET_KINDS.includes(raw.kind as QuickNoteTargetKind)
    ? (raw.kind as QuickNoteTargetKind)
    : 'standalone'
  const recordId = asString(raw.recordId, 160).trim()
  const docKey = asString(raw.docKey, 200).trim()
  const title = asString(raw.title, 300).trim()
  const page = Number.isFinite(Number(raw.page)) && Number(raw.page) > 0 ? Number(raw.page) : undefined
  if (kind === 'standalone') return { kind: 'standalone' }
  return {
    kind,
    ...(recordId ? { recordId } : {}),
    ...(docKey ? { docKey } : {}),
    ...(title ? { title } : {}),
    ...(page ? { page } : {})
  }
}

export function quickNoteTargetLabel(target: QuickNoteTarget): string {
  if (target.kind === 'standalone') return '随记库'
  const kindLabel = target.kind === 'article' ? '文章' : '文献'
  const title = target.title?.trim()
  if (title) return `${kindLabel} · ${title.length > 28 ? `${title.slice(0, 28)}…` : title}`
  return target.kind === 'article' ? '文章库' : '文献库'
}

export function quickNoteTargetMatches(note: QuickNote, target?: QuickNoteContext | null): boolean {
  if (!target) return false
  const kind = target.kind ?? 'standalone'
  if (kind === 'standalone') return note.target.kind === 'standalone'
  if (note.target.kind !== kind) return false
  if (target.recordId && note.target.recordId) return target.recordId === note.target.recordId
  if (target.docKey && note.target.docKey) return target.docKey === note.target.docKey
  return false
}

function makeId(): string {
  return `qn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function deriveTitle(content: string): string {
  const first = content
    .split(/\r?\n/)
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  return (first || '未命名随记').slice(0, 60)
}

function sanitizeNote(value: unknown): QuickNote | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<QuickNote>
  const content = asString(raw.content, 200_000)
  const title = asString(raw.title, 200).trim()
  if (!title && !content.trim()) return null
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now()
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt
  return {
    id: asString(raw.id, 100) || makeId(),
    title: title || deriveTitle(content),
    content,
    tags: sanitizeTags(raw.tags),
    target: normalizeQuickNoteTarget(raw.target),
    ...(raw.pinned ? { pinned: true } : {}),
    createdAt,
    updatedAt,
    ...(raw.trashedAt ? { trashedAt: Number(raw.trashedAt) } : {})
  }
}

function writeStore(notes: QuickNote[]): void {
  try {
    localStorage.setItem(QUICK_NOTES_KEY, JSON.stringify(notes))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
}

function notify(): void {
  try {
    window.dispatchEvent(new CustomEvent(QUICK_NOTES_CHANGED_EVENT))
  } catch {
    /* 忽略事件派发失败 */
  }
}

export function loadQuickNotes(): QuickNote[] {
  try {
    const raw = localStorage.getItem(QUICK_NOTES_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(sanitizeNote)
      .filter((note): note is QuickNote => note !== null)
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt)
  } catch {
    return []
  }
}

export function createQuickNote(input: {
  title?: string
  content?: string
  tags?: string[] | string
  target?: QuickNoteTarget | QuickNoteContext
}): QuickNote {
  const now = Date.now()
  const content = String(input.content || '').slice(0, 200_000)
  const title = String(input.title || '').trim().slice(0, 200)
  const note: QuickNote = {
    id: makeId(),
    title: title || deriveTitle(content),
    content,
    tags: sanitizeTags(input.tags),
    target: normalizeQuickNoteTarget(input.target),
    createdAt: now,
    updatedAt: now
  }
  writeStore([note, ...loadQuickNotes()])
  notify()
  return note
}

export function updateQuickNote(
  id: string,
  patch: Partial<{
    title: string
    content: string
    tags: string[] | string
    target: QuickNoteTarget
    pinned: boolean
    trashedAt: number | null
  }>
): QuickNote | null {
  const notes = loadQuickNotes()
  const index = notes.findIndex((note) => note.id === id)
  if (index < 0) return null
  const current = notes[index]
  const next: QuickNote = {
    ...current,
    ...(patch.title !== undefined ? { title: String(patch.title).trim().slice(0, 200) } : {}),
    ...(patch.content !== undefined ? { content: String(patch.content).slice(0, 200_000) } : {}),
    ...(patch.tags !== undefined ? { tags: sanitizeTags(patch.tags) } : {}),
    ...(patch.target !== undefined ? { target: normalizeQuickNoteTarget(patch.target) } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    updatedAt: Date.now()
  }
  if (!next.title.trim()) next.title = deriveTitle(next.content)
  if (patch.trashedAt !== undefined) {
    if (patch.trashedAt) next.trashedAt = patch.trashedAt
    else delete next.trashedAt
  }
  if (!next.pinned) delete next.pinned
  const updated = [...notes]
  updated[index] = next
  writeStore(updated)
  notify()
  return next
}

export function deleteQuickNote(id: string): void {
  writeStore(loadQuickNotes().filter((note) => note.id !== id))
  notify()
}

/** 订阅随记变更：本窗口自定义事件 + 其它窗口写入触发的 storage 事件。 */
export function subscribeQuickNotes(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === QUICK_NOTES_KEY || event.key === null) listener()
  }
  window.addEventListener(QUICK_NOTES_CHANGED_EVENT, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(QUICK_NOTES_CHANGED_EVENT, listener)
    window.removeEventListener('storage', onStorage)
  }
}
