/**
 * 阅读器「笔记 / 思维导图」的本地数据层：
 * - 笔记按文献保存（key = recordId:attachmentId），与一级导航的「笔记库」（网页剪藏）互不混用；
 * - 每条笔记记录页码、可选的原文摘录、层级（parentId）与思维导图坐标（x/y）；
 * - 兼容旧数据：旧笔记没有 parentId / x / y 时按顶层节点处理，进入导图后自动布局；
 * - 存储不可用（隐私模式 / 配额满）时静默降级，界面仍可编辑当前会话内的笔记。
 */

import { markdownToPlainText } from './outlineOrganizer'

export type ReaderNote = {
  id: string
  page: number
  /** 新建笔记时 PDF 中选中的原文摘录（可选） */
  quote?: string
  text: string
  createdAt: number
  updatedAt: number
  /** 来源：手动在左侧笔记栏新建，或由 AI助手回答写入。 */
  source?: 'ai'
  /** 大纲层级：父节点 id；null / undefined 表示顶层节点 */
  parentId?: string | null
  /** 思维导图自由拖动后的画布坐标（未拖动时按树形自动布局） */
  x?: number
  y?: number
}

export type ReaderNoteTemplateNode = {
  text: string
  page?: number
  quote?: string
  children?: ReaderNoteTemplateNode[]
}

export type ReaderNoteTemplate = {
  id: string
  name: string
  description?: string
  /** 模板预览的一行提示 */
  hint?: string
  nodes: ReaderNoteTemplateNode[]
  /** 社区模板作者 */
  author?: string
  /** 模板来源 */
  source?: 'builtin' | 'official' | 'community' | 'uploaded' | 'custom'
  /** 社区上传时间 */
  uploadedAt?: string
}

export type ReaderNoteEntry = { docKey: string; note: ReaderNote }

const NOTES_STORAGE_KEY = 'citeweave.reader.notes.v1'
/** 笔记被 AI助手、全屏编辑器等外部来源修改时派发的事件，笔记栏据此刷新。 */
export const READER_NOTES_CHANGED_EVENT = 'citeweave:reader-notes-changed'

/** 内置笔记模板：点击后生成带层级的大纲，也可直接切换成思维导图。 */
export const READER_NOTE_TEMPLATES: ReaderNoteTemplate[] = [
  {
    id: 'literature',
    name: '文献精读',
    description: '按研究问题、方法、结果、讨论梳理全文',
    hint: '适合完整精读一篇论文',
    nodes: [
      {
        text: '研究问题',
        children: [
          { text: '本文试图解决什么问题？' },
          { text: '背景与动机' },
          { text: '研究缺口' }
        ]
      },
      {
        text: '方法与设计',
        children: [
          { text: '数据 / 材料与方法' },
          { text: '实验或分析设置' },
          { text: '关键变量与指标' }
        ]
      },
      {
        text: '主要结果',
        children: [
          { text: '核心发现' },
          { text: '关键数据与图表' },
          { text: '结果如何支持结论' }
        ]
      },
      {
        text: '讨论与局限',
        children: [
          { text: '作者的解释' },
          { text: '研究局限' },
          { text: '我的评价与疑问' }
        ]
      },
      {
        text: '可延伸',
        children: [
          { text: '可借鉴的方法 / 观点' },
          { text: '可继续验证的问题' },
          { text: '相关文献线索' }
        ]
      }
    ]
  },
  {
    id: 'cornell',
    name: '康奈尔笔记',
    description: '线索、笔记、总结三栏结构，便于复习回顾',
    hint: '适合课堂或组会记录',
    nodes: [
      {
        text: '线索栏',
        children: [{ text: '核心概念' }, { text: '关键问题' }]
      },
      {
        text: '笔记栏',
        children: [{ text: '要点记录' }, { text: '论据与例子' }, { text: '推导与细节' }]
      },
      {
        text: '总结',
        children: [{ text: '一句话总结' }, { text: '我的理解与思考' }]
      }
    ]
  },
  {
    id: 'argument',
    name: '论证拆解',
    description: '拆出论点、论据、前提与反驳，形成自己的判断',
    hint: '适合理论或观点类文献',
    nodes: [
      { text: '核心论点', children: [{ text: '作者主张什么？' }] },
      { text: '前提与假设', children: [{ text: '成立需要哪些前提？' }] },
      { text: '支撑论据', children: [{ text: '证据 / 数据 / 引用' }] },
      { text: '反驳与反例', children: [{ text: '可能的质疑' }] },
      { text: '我的判断', children: [{ text: '是否成立？为什么？' }] }
    ]
  },
  {
    id: 'mindmap',
    name: '主题发散',
    description: '围绕背景、方法、结果、讨论、结论发散分支',
    hint: '适合直接切换思维导图整理',
    nodes: [
      {
        text: '背景与问题',
        children: [{ text: '研究背景' }, { text: '核心问题' }]
      },
      {
        text: '方法与数据',
        children: [{ text: '方法路线' }, { text: '数据来源' }]
      },
      {
        text: '主要结果',
        children: [{ text: '关键发现' }, { text: '数据支撑' }]
      },
      {
        text: '讨论与意义',
        children: [{ text: '理论意义' }, { text: '应用价值' }]
      },
      {
        text: '局限与下一步',
        children: [{ text: '局限性' }, { text: '后续问题' }]
      }
    ]
  },
  {
    id: 'free',
    name: '自由笔记',
    description: '想法、摘录、疑问、待办四项自由记录',
    hint: '适合边读边记',
    nodes: [
      { text: '想法', children: [{ text: '…' }] },
      { text: '摘录', children: [{ text: '值得回看的原句' }] },
      { text: '疑问', children: [{ text: '还没想明白的地方' }] },
      { text: '待办', children: [{ text: '需要进一步查证的内容' }] }
    ]
  }
]

export function findReaderNoteTemplate(templateId: string): ReaderNoteTemplate | undefined {
  return READER_NOTE_TEMPLATES.find((template) => template.id === templateId)
}

function readStore(): Record<string, ReaderNote[]> {
  try {
    const raw = localStorage.getItem(NOTES_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, ReaderNote[]>
  } catch {
    return {}
  }
}

function sanitizeNote(value: unknown): ReaderNote | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<ReaderNote>
  const rawText = typeof item.text === 'string' ? item.text : ''
  // AI 写入的笔记统一去掉 Markdown 标记（旧版本可能残留 ## / ** 等）
  const text = item.source === 'ai' ? markdownToPlainText(rawText) || rawText : rawText
  const quote = typeof item.quote === 'string' && item.quote.trim() ? item.quote.trim() : undefined
  if (!text.trim() && !quote) return null
  const page = Number.isFinite(item.page) ? Math.max(1, Math.floor(Number(item.page))) : 1
  const createdAt = Number.isFinite(item.createdAt) ? Number(item.createdAt) : Date.now()
  const parentId =
    typeof item.parentId === 'string' && item.parentId.trim() ? item.parentId.trim() : undefined
  const x = Number.isFinite(item.x) ? Number(item.x) : undefined
  const y = Number.isFinite(item.y) ? Number(item.y) : undefined
  return {
    id: typeof item.id === 'string' && item.id ? item.id : `note-${createdAt.toString(36)}`,
    page,
    quote,
    text,
    createdAt,
    updatedAt: Number.isFinite(item.updatedAt) ? Number(item.updatedAt) : createdAt,
    ...(item.source === 'ai' ? { source: 'ai' as const } : {}),
    ...(parentId && parentId !== item.id ? { parentId } : {}),
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {})
  }
}

/** 读取某篇文献的阅读笔记（保留保存时的大纲顺序；旧数据保持原有顺序）。 */
export function loadReaderNotes(docKey: string): ReaderNote[] {
  const list = readStore()[docKey]
  if (!Array.isArray(list)) return []
  return list.map(sanitizeNote).filter((note): note is ReaderNote => note !== null)
}

/** 读取某条文献记录（含其所有附件）下的全部笔记，供文献库条目作为子集展示。 */
export function listReaderNoteEntries(
  recordId: string,
  attachmentIds: string[] = []
): ReaderNoteEntry[] {
  const store = readStore()
  const keys = new Set<string>()
  const addKey = (key?: string) => {
    if (!key) return
    if (store[key] !== undefined) keys.add(key)
  }
  addKey(recordId)
  addKey(`${recordId}:`)
  attachmentIds.forEach((id) => addKey(`${recordId}:${id}`))
  Object.keys(store).forEach((key) => {
    if (key === recordId || key.startsWith(`${recordId}:`)) keys.add(key)
  })
  const entries: ReaderNoteEntry[] = []
  keys.forEach((docKey) => {
    const list = store[docKey]
    if (!Array.isArray(list)) return
    list.forEach((raw) => {
      const note = sanitizeNote(raw)
      if (note) entries.push({ docKey, note })
    })
  })
  return entries.sort((a, b) => b.note.updatedAt - a.note.updatedAt)
}

/** 读取全部文献的阅读笔记（「笔记」栏目用于汇总展示，按更新时间倒序）。 */
export function listAllReaderNotes(): ReaderNoteEntry[] {
  const store = readStore()
  const entries: ReaderNoteEntry[] = []
  Object.keys(store).forEach((docKey) => {
    const list = store[docKey]
    if (!Array.isArray(list)) return
    list.forEach((raw) => {
      const note = sanitizeNote(raw)
      if (note) entries.push({ docKey, note })
    })
  })
  return entries.sort((a, b) => b.note.updatedAt - a.note.updatedAt)
}

/** 保存某篇文献的阅读笔记；空列表时删除该文献的存储项。不派发变更事件。 */
export function saveReaderNotes(docKey: string, notes: ReaderNote[]): void {
  try {
    const store = readStore()
    if (notes.length > 0) store[docKey] = notes
    else delete store[docKey]
    localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
}

export function makeReaderNote(input: {
  page: number
  quote?: string
  text?: string
  source?: 'ai'
  parentId?: string | null
}): ReaderNote {
  const now = Date.now()
  const quote = input.quote?.trim()
  const parentId = input.parentId?.trim()
  return {
    id: `note-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    page: Math.max(1, Math.floor(Number(input.page)) || 1),
    quote: quote || undefined,
    text: input.text ?? '',
    createdAt: now,
    updatedAt: now,
    ...(input.source === 'ai' ? { source: 'ai' as const } : {}),
    ...(parentId ? { parentId } : {})
  }
}

/** 通知其它笔记视图刷新；origin 用于让发起方忽略自己派发的事件。 */
export function notifyReaderNotesChanged(docKey: string, origin?: string): void {
  try {
    window.dispatchEvent(
      new CustomEvent(READER_NOTES_CHANGED_EVENT, { detail: { docKey, origin } })
    )
  } catch {
    // 忽略事件派发失败
  }
}

/** 整体替换某篇文献的笔记（AI 重新整理大纲 / 撤销写入）。 */
export function replaceReaderNotes(docKey: string, notes: ReaderNote[]): void {
  saveReaderNotes(docKey, notes)
  notifyReaderNotesChanged(docKey)
}

/** 追加一条笔记（AI 回答写入等外部来源），并通知已打开的「笔记」栏目刷新。 */
export function appendReaderNote(docKey: string, note: ReaderNote): void {
  const existing = loadReaderNotes(docKey)
  saveReaderNotes(docKey, [note, ...existing.filter((item) => item.id !== note.id)])
  notifyReaderNotesChanged(docKey)
}

function noteDedupeSignature(note: ReaderNote): string {
  return (note.text || '').replace(/\s+/g, ' ').trim() || (note.quote || '').replace(/\s+/g, ' ').trim()
}

/** 批量追加笔记（Zotero 导入等）：按正文去重，保留已有笔记顺序，新笔记排在最前。 */
export function appendReaderNotes(docKey: string, notes: ReaderNote[]): number {
  const existing = loadReaderNotes(docKey)
  const seen = new Set(existing.map(noteDedupeSignature).filter(Boolean))
  const fresh: ReaderNote[] = []
  for (const note of notes) {
    const signature = noteDedupeSignature(note)
    if (!signature || seen.has(signature)) continue
    seen.add(signature)
    fresh.push(note)
  }
  if (fresh.length === 0) return 0
  saveReaderNotes(docKey, [...fresh, ...existing])
  notifyReaderNotesChanged(docKey)
  return fresh.length
}

/**
 * 把某些文献记录（含旧版 Zotero 导入写在 `${recordId}:` 下的笔记、被合并掉的重复条目笔记）
 * 迁移到目标阅读器 docKey（`${recordId}:${attachmentId}` 或 `${recordId}:`）。
 * 迁移后删除来源键，避免同一批笔记在文献库展开时重复出现。
 */
export function moveReaderNotesForRecords(
  recordIds: string[],
  toDocKey: string,
  options: { clearAiSource?: boolean } = {}
): number {
  const ids = Array.from(new Set(recordIds.filter(Boolean)))
  if (ids.length === 0 || !toDocKey) return 0
  const matches = (key: string): boolean =>
    ids.some((id) => key === id || key === `${id}:` || key.startsWith(`${id}:`))
  const store = readStore()
  const sourceKeys = Object.keys(store).filter((key) => key !== toDocKey && matches(key))
  if (sourceKeys.length === 0) return 0

  const existing = (Array.isArray(store[toDocKey]) ? store[toDocKey] : [])
    .map(sanitizeNote)
    .filter((note): note is ReaderNote => note !== null)
  const seen = new Set(existing.map(noteDedupeSignature).filter(Boolean))
  let moved = 0
  for (const key of sourceKeys) {
    const list = Array.isArray(store[key]) ? store[key] : []
    for (const raw of list) {
      const note = sanitizeNote(raw)
      if (!note) continue
      if (options.clearAiSource && note.source === 'ai') delete note.source
      const signature = noteDedupeSignature(note)
      if (!signature || seen.has(signature)) continue
      seen.add(signature)
      existing.push(note)
      moved += 1
    }
    delete store[key]
  }
  if (existing.length > 0) store[toDocKey] = existing
  else delete store[toDocKey]
  try {
    localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 存储不可用时仅更新内存态 */
  }
  notifyReaderNotesChanged(toDocKey)
  return moved
}

/** Zotero 阅读时长类插件写入的 JSON 数据笔记（readingTime），不是用户的阅读笔记。 */
export function isPluginJunkReaderNote(text: string): boolean {
  const value = String(text || '')
  return /"readingTime"\s*:\s*\{/.test(value) && value.length < 6000
}

/** 清理已有 Zotero 记录下的插件垃圾笔记（旧版导入曾把它们写进阅读器笔记）。 */
export function purgeJunkReaderNotes(recordIds: string[]): number {
  const ids = Array.from(new Set(recordIds.filter(Boolean)))
  if (ids.length === 0) return 0
  const matches = (key: string): boolean => ids.some((id) => key === id || key.startsWith(`${id}:`))
  const store = readStore()
  let removed = 0
  let changed = false
  for (const key of Object.keys(store)) {
    if (!matches(key) || !Array.isArray(store[key])) continue
    const kept = store[key].filter((raw) => {
      const note = sanitizeNote(raw)
      if (!note) return false
      if (isPluginJunkReaderNote(note.text)) {
        removed += 1
        return false
      }
      return true
    })
    if (kept.length === store[key].length) continue
    changed = true
    if (kept.length > 0) store[key] = kept
    else delete store[key]
  }
  if (!changed) return 0
  try {
    localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 存储不可用时仅更新内存态 */
  }
  return removed
}

/**
 * 旧版导入把 Zotero 子笔记都标成了 `source: 'ai'`（界面显示「AI 写入」）。
 * 再次导入时，对目标 docKey 下与 Zotero 笔记正文一致的旧笔记去掉 AI 标记。
 */
export function stripAiSourceForNotes(docKey: string, incoming: ReaderNote[]): number {
  if (!docKey || incoming.length === 0) return 0
  const signatures = new Set(incoming.map(noteDedupeSignature).filter(Boolean))
  if (signatures.size === 0) return 0
  const store = readStore()
  const list = Array.isArray(store[docKey]) ? store[docKey] : []
  if (list.length === 0) return 0
  let stripped = 0
  const next = list.map((raw) => {
    const note = sanitizeNote(raw)
    if (!note) return null
    if (note.source === 'ai' && signatures.has(noteDedupeSignature(note))) {
      delete note.source
      stripped += 1
    }
    return note
  }).filter((note): note is ReaderNote => note !== null)
  if (stripped === 0) return 0
  store[docKey] = next
  try {
    localStorage.setItem(NOTES_STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 存储不可用时仅更新内存态 */
  }
  notifyReaderNotesChanged(docKey)
  return stripped
}

/** 判断 parentId 是否位于 noteId 的子树中，避免把节点挂到自己的后代下。 */
function isDescendant(notes: ReaderNote[], noteId: string, candidateParentId: string): boolean {
  const byId = new Map(notes.map((note) => [note.id, note]))
  const seen = new Set<string>()
  let current: string | undefined = candidateParentId
  while (current) {
    if (current === noteId) return true
    if (seen.has(current)) return true
    seen.add(current)
    current = byId.get(current)?.parentId ?? undefined
  }
  return false
}

/** 更新一条笔记的文本 / 页码 / 摘录 / 层级 / 坐标。 */
export function updateReaderNote(
  docKey: string,
  noteId: string,
  patch: Partial<Pick<ReaderNote, 'text' | 'page' | 'quote' | 'parentId' | 'x' | 'y'>>
): ReaderNote | null {
  const existing = loadReaderNotes(docKey)
  const target = existing.find((note) => note.id === noteId)
  if (!target) return null
  if (
    patch.parentId !== undefined &&
    patch.parentId !== null &&
    patch.parentId !== noteId &&
    existing.some((note) => note.id === patch.parentId) &&
    isDescendant(existing, noteId, patch.parentId)
  ) {
    return null
  }
  const next = existing.map((note) => {
    if (note.id !== noteId) return note
    const updated: ReaderNote = { ...note, updatedAt: Date.now() }
    if (patch.text !== undefined) updated.text = patch.text
    if (patch.page !== undefined) {
      updated.page = Math.max(1, Math.floor(Number(patch.page)) || 1)
    }
    if (patch.quote !== undefined) {
      const quote = patch.quote.trim()
      if (quote) updated.quote = quote
      else delete updated.quote
    }
    if (patch.parentId !== undefined) {
      if (patch.parentId && patch.parentId !== note.id) updated.parentId = patch.parentId
      else delete updated.parentId
    }
    if (patch.x !== undefined) {
      if (Number.isFinite(patch.x)) updated.x = Number(patch.x)
      else delete updated.x
    }
    if (patch.y !== undefined) {
      if (Number.isFinite(patch.y)) updated.y = Number(patch.y)
      else delete updated.y
    }
    return updated
  })
  saveReaderNotes(docKey, next)
  notifyReaderNotesChanged(docKey)
  return next.find((note) => note.id === noteId) ?? null
}

/** 删除一条笔记（撤销 AI 写入 / 界面删除）；有子节点时把子节点提升到被删节点的父级。 */
export function deleteReaderNote(docKey: string, noteId: string): void {
  const existing = loadReaderNotes(docKey)
  const target = existing.find((note) => note.id === noteId)
  if (!target) return
  const next = existing
    .filter((item) => item.id !== noteId)
    .map((item) =>
      item.parentId === noteId
        ? (() => {
            const promoted: ReaderNote = { ...item, updatedAt: Date.now() }
            if (target.parentId) promoted.parentId = target.parentId
            else delete promoted.parentId
            return promoted
          })()
        : item
    )
  saveReaderNotes(docKey, next)
  notifyReaderNotesChanged(docKey)
}

/** 将模板节点展开成带层级的笔记列表（供界面与 AI 共用）。 */
export function buildTemplateNotes(
  template: ReaderNoteTemplate,
  options: {
    page?: number
    baseTime?: number
    parentId?: string | null
  } = {}
): ReaderNote[] {
  return buildNotesFromOutline(template.nodes, options)
}

export type ReaderNoteOutlineInput = {
  text: string
  page?: number
  quote?: string
  children?: ReaderNoteOutlineInput[]
}

/** 把嵌套大纲（模板 / AI 输出）展开成带 id 与 parentId 的笔记列表。 */
export function buildNotesFromOutline(
  nodes: ReaderNoteOutlineInput[],
  options: {
    page?: number
    baseTime?: number
    parentId?: string | null
    source?: 'ai'
  } = {}
): ReaderNote[] {
  const base = options.baseTime ?? Date.now()
  const basePage = Math.max(1, Math.floor(Number(options.page)) || 1)
  const out: ReaderNote[] = []
  let order = 0
  const walk = (list: ReaderNoteOutlineInput[], parentId?: string | null) => {
    list.forEach((node) => {
      if (!node || typeof node !== 'object') return
      const text = typeof node.text === 'string' ? node.text.trim() : ''
      const quote = typeof node.quote === 'string' && node.quote.trim() ? node.quote.trim() : undefined
      if (!text && !quote) return
      const createdAt = base + order
      const id = `note-${base.toString(36)}-${order.toString(36)}-${Math.random()
        .toString(36)
        .slice(2, 6)}`
      const pageValue = Number(node.page)
      const note: ReaderNote = {
        id,
        page: Number.isFinite(pageValue) && pageValue >= 1 ? Math.floor(pageValue) : basePage,
        text,
        createdAt,
        updatedAt: createdAt,
        ...(quote ? { quote } : {}),
        ...(parentId ? { parentId } : {}),
        ...(options.source === 'ai' ? { source: 'ai' as const } : {})
      }
      order += 1
      out.push(note)
      if (Array.isArray(node.children) && node.children.length > 0) walk(node.children, id)
    })
  }
  walk(nodes, options.parentId ?? null)
  return out
}

/** 应用模板：append 追加到现有笔记后，replace 覆盖现有笔记。支持内置模板 id 或模板对象。 */
export function applyReaderNoteTemplate(
  docKey: string,
  templateOrId: string | ReaderNoteTemplate,
  options: { mode?: 'append' | 'replace'; page?: number } = {}
): { notes: ReaderNote[]; count: number } {
  const template =
    typeof templateOrId === 'string' ? findReaderNoteTemplate(templateOrId) : templateOrId
  if (!template) return { notes: loadReaderNotes(docKey), count: 0 }
  const existing = loadReaderNotes(docKey)
  const mode = options.mode ?? (existing.length > 0 ? 'append' : 'replace')
  const created = buildTemplateNotes(template, {
    page: options.page ?? 1,
    baseTime: Date.now(),
    parentId: null
  })
  const next = mode === 'replace' ? created : [...existing, ...created]
  saveReaderNotes(docKey, next)
  notifyReaderNotesChanged(docKey)
  return { notes: next, count: created.length }
}
