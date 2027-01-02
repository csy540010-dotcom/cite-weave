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

export type QuickNoteKind = 'text' | 'todo'

export type QuickTodoItem = {
  id: string
  text: string
  done: boolean
  createdAt: number
  doneAt?: number
}

export type QuickNote = {
  id: string
  /** 笔记类型：普通文本 / 待办清单（旧数据默认文本）。 */
  kind: QuickNoteKind
  title: string
  /** 文本笔记正文（待办笔记为空）。 */
  content: string
  /** 待办清单项（仅 kind='todo'）。 */
  todoItems: QuickTodoItem[]
  tags: string[]
  /** 所属分类（文件夹，对应左侧文件管理栏；旧数据为空）。 */
  collections: string[]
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

function sanitizeCollections(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const name = item.trim().slice(0, 60)
    if (!name || out.includes(name)) continue
    out.push(name)
    if (out.length >= 30) break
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

function deriveTodoTitle(items: QuickTodoItem[]): string {
  const first = items.find((item) => item.text.trim())?.text.trim()
  return (first || '未命名待办').slice(0, 60)
}

export function makeTodoItem(text: string): QuickTodoItem {
  return {
    id: `ti-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    text: String(text || '').trim().slice(0, 500),
    done: false,
    createdAt: Date.now()
  }
}

function sanitizeTodoItems(value: unknown): QuickTodoItem[] {
  if (!Array.isArray(value)) return []
  const out: QuickTodoItem[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<QuickTodoItem>
    const text = asString(item.text, 500).trim()
    if (!text) continue
    const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now()
    out.push({
      id: asString(item.id, 100) || `ti-${Date.now().toString(36)}-${out.length}`,
      text,
      done: item.done === true,
      createdAt,
      ...(item.done === true && Number.isFinite(Number(item.doneAt)) ? { doneAt: Number(item.doneAt) } : {})
    })
    if (out.length >= 500) break
  }
  return out
}

/** 待办统计（用于列表进度、待办管理视图）。 */
export function todoStats(note: Pick<QuickNote, 'todoItems'>): { total: number; done: number; pending: number } {
  const total = note.todoItems?.length || 0
  const done = (note.todoItems || []).filter((item) => item.done).length
  return { total, done, pending: total - done }
}

function sanitizeNote(value: unknown): QuickNote | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<QuickNote>
  const kind: QuickNoteKind = raw.kind === 'todo' ? 'todo' : 'text'
  const todoItems = kind === 'todo' ? sanitizeTodoItems(raw.todoItems) : []
  const content = kind === 'todo' ? '' : asString(raw.content, 200_000)
  const title = asString(raw.title, 200).trim()
  if (!title && !content.trim() && todoItems.length === 0) return null
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now()
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt
  return {
    id: asString(raw.id, 100) || makeId(),
    kind,
    title: title || (kind === 'todo' ? deriveTodoTitle(todoItems) : deriveTitle(content)),
    content,
    todoItems,
    tags: sanitizeTags(raw.tags),
    collections: sanitizeCollections(raw.collections),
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
  kind?: QuickNoteKind
  title?: string
  content?: string
  todoItems?: QuickTodoItem[]
  tags?: string[] | string
  collections?: string[]
  target?: QuickNoteTarget | QuickNoteContext
}): QuickNote {
  const now = Date.now()
  const kind: QuickNoteKind = input.kind === 'todo' ? 'todo' : 'text'
  const todoItems = kind === 'todo' ? sanitizeTodoItems(input.todoItems) : []
  const content = kind === 'todo' ? '' : String(input.content || '').slice(0, 200_000)
  const title = String(input.title || '').trim().slice(0, 200)
  const note: QuickNote = {
    id: makeId(),
    kind,
    title: title || (kind === 'todo' ? deriveTodoTitle(todoItems) : deriveTitle(content)),
    content,
    todoItems,
    tags: sanitizeTags(input.tags),
    collections: sanitizeCollections(input.collections),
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
    kind: QuickNoteKind
    title: string
    content: string
    todoItems: QuickTodoItem[]
    tags: string[] | string
    collections: string[]
    target: QuickNoteTarget
    pinned: boolean
    trashedAt: number | null
  }>
): QuickNote | null {
  const notes = loadQuickNotes()
  const index = notes.findIndex((note) => note.id === id)
  if (index < 0) return null
  const current = notes[index]
  const nextKind: QuickNoteKind = patch.kind ?? current.kind
  const next: QuickNote = {
    ...current,
    kind: nextKind,
    ...(patch.title !== undefined ? { title: String(patch.title).slice(0, 200) } : {}),
    ...(patch.content !== undefined ? { content: String(patch.content).slice(0, 200_000) } : {}),
    ...(patch.todoItems !== undefined ? { todoItems: sanitizeTodoItems(patch.todoItems) } : {}),
    ...(patch.tags !== undefined ? { tags: sanitizeTags(patch.tags) } : {}),
    ...(patch.collections !== undefined ? { collections: sanitizeCollections(patch.collections) } : {}),
    ...(patch.target !== undefined ? { target: normalizeQuickNoteTarget(patch.target) } : {}),
    ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
    updatedAt: Date.now()
  }
  if (nextKind === 'text') {
    next.todoItems = []
  } else {
    next.content = ''
  }
  // 标题由用户输入时保持原样（不 trim、不自动派生），否则输入空格或清空重输时会被覆盖。
  if (patch.title === undefined && !next.title.trim()) {
    next.title = nextKind === 'todo' ? deriveTodoTitle(next.todoItems) : deriveTitle(next.content)
  }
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

/** 更新单条待办项（勾选 / 改文字 / 删除）。 */
export function patchQuickTodoItem(
  noteId: string,
  itemId: string,
  patch: Partial<Pick<QuickTodoItem, 'text' | 'done'>>
): QuickNote | null {
  const note = loadQuickNotes().find((item) => item.id === noteId)
  if (!note) return null
  const items = note.todoItems.map((item) => {
    if (item.id !== itemId) return item
    const next: QuickTodoItem = { ...item }
    if (patch.text !== undefined) next.text = String(patch.text).slice(0, 500)
    if (patch.done !== undefined) {
      next.done = patch.done
      if (patch.done) next.doneAt = Date.now()
      else delete next.doneAt
    }
    return next
  })
  return updateQuickNote(noteId, { todoItems: items })
}

export function deleteQuickNote(id: string): void {
  writeStore(loadQuickNotes().filter((note) => note.id !== id))
  notify()
}

/** 恢复一条被彻底删除的随记（撤销「彻底删除」用）：按原 id / 时间戳写回。 */
export function restoreQuickNote(note: QuickNote): void {
  const existing = loadQuickNotes().filter((item) => item.id !== note.id)
  writeStore([note, ...existing])
  notify()
}

export type QuickNoteMergeResult = {
  note: QuickNote
  sources: QuickNote[]
}

/**
 * 合并多条随记（按传入顺序）：
 * - 全是待办：待办项按顺序合并成一条待办清单；
 * - 其它情况：合并成一条文本笔记，每条原随记作为一节（标题 + 正文，待办转成 Markdown 任务列表）；
 * - 标签、分类取并集；原随记移入回收站（撤销合并时恢复）。
 */
export function mergeQuickNotes(ids: string[]): QuickNoteMergeResult | null {
  const order: string[] = []
  for (const id of ids) if (id && !order.includes(id)) order.push(id)
  const all = loadQuickNotes()
  const sources = order
    .map((id) => all.find((note) => note.id === id && !note.trashedAt))
    .filter((note): note is QuickNote => Boolean(note))
  if (sources.length < 2) return null
  const tags: string[] = []
  for (const note of sources) for (const tag of note.tags) if (!tags.includes(tag)) tags.push(tag)
  const collections: string[] = []
  for (const note of sources) {
    for (const name of note.collections ?? []) if (!collections.includes(name)) collections.push(name)
  }
  const first = sources[0]
  const allTodo = sources.every((note) => note.kind === 'todo')
  const fallbackTitle = allTodo ? '合并待办' : '合并随记'
  const title = (first.title || '').trim() || fallbackTitle
  let note: QuickNote
  if (allTodo) {
    const todoItems = sources.flatMap((source) => source.todoItems)
    note = createQuickNote({
      kind: 'todo',
      title,
      todoItems,
      tags,
      collections,
      target: first.target
    })
  } else {
    const sections = sources.map((source) => {
      const heading = `## ${(source.title || (source.kind === 'todo' ? '待办清单' : '未命名随记')).trim()}`
      const body =
        source.kind === 'todo'
          ? source.todoItems
              .filter((item) => item.text.trim())
              .map((item) => `- [${item.done ? 'x' : ' '}] ${item.text.trim()}`)
              .join('\n')
          : (source.content || '').trim()
      return body ? `${heading}\n\n${body}` : heading
    })
    note = createQuickNote({
      kind: 'text',
      title,
      content: sections.join('\n\n---\n\n'),
      tags,
      collections,
      target: first.target
    })
  }
  if (sources.some((source) => source.pinned)) updateQuickNote(note.id, { pinned: true })
  const now = Date.now()
  for (const source of sources) updateQuickNote(source.id, { trashedAt: now })
  return { note, sources }
}

/** 收集全部随记里出现过的标签（供「点选添加标签」使用），按使用次数降序。 */
export function collectQuickNoteTags(notes: QuickNote[]): string[] {
  const counts = new Map<string, { name: string; count: number }>()
  for (const note of notes) {
    if (note.trashedAt) continue
    for (const raw of note.tags ?? []) {
      const name = String(raw ?? '').trim()
      if (!name) continue
      const key = name.toLowerCase()
      const existing = counts.get(key)
      if (existing) existing.count += 1
      else counts.set(key, { name, count: 1 })
    }
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN'))
    .map((item) => item.name)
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
