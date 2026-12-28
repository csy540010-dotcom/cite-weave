/**
 * 阅读笔记模板库与社区模板：
 * - 模板收藏（favorites）：阅读器笔记栏「模板」栏目只显示收藏的模板；
 * - 下载到本地的社区模板（custom）保存在 localStorage；
 * - 社区上传的模板（community）保存在 localStorage，供社区板块展示与下载。
 */
import {
  READER_NOTE_TEMPLATES,
  findReaderNoteTemplate,
  type ReaderNoteTemplate,
  type ReaderNoteTemplateNode
} from './readerNotes'
import {
  COMMUNITY_POOL_EVENT,
  getPoolDeletedKeys,
  getPoolItems,
  pushCommunityPoolItem
} from '../community/communityPool'

export type CommunityNoteTemplate = ReaderNoteTemplate & {
  id: string
  name: string
  author: string
  source: 'official' | 'uploaded'
  uploadedAt?: string
}

const FAVORITES_KEY = 'citeweave.reader.note.templateFavorites.v1'
const CUSTOM_KEY = 'citeweave.reader.note.customTemplates.v1'
const COMMUNITY_KEY = 'citeweave.community.noteTemplates.v1'
export const NOTE_TEMPLATES_CHANGED_EVENT = 'citeweave:note-templates-changed'

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* ignore */
  }
}

function notifyChanged(): void {
  try {
    window.dispatchEvent(new CustomEvent(NOTE_TEMPLATES_CHANGED_EVENT))
  } catch {
    /* ignore */
  }
}

function sanitizeNodes(raw: unknown, depth = 0): ReaderNoteTemplateNode[] {
  if (!Array.isArray(raw) || depth > 8) return []
  const out: ReaderNoteTemplateNode[] = []
  raw.forEach((entry) => {
    if (out.length >= 300) return
    if (!entry || typeof entry !== 'object') return
    const item = entry as Record<string, unknown>
    const text = typeof item.text === 'string' ? item.text.trim() : ''
    if (!text) return
    const quote =
      typeof item.quote === 'string' && item.quote.trim() ? item.quote.trim() : undefined
    const page = Number(item.page)
    const node: ReaderNoteTemplateNode = {
      text,
      ...(quote ? { quote } : {}),
      ...(Number.isFinite(page) && page >= 1 ? { page: Math.floor(page) } : {}),
      ...(Array.isArray(item.children)
        ? { children: sanitizeNodes(item.children, depth + 1) }
        : {})
    }
    out.push(node)
  })
  return out
}

function sanitizeCustomTemplate(raw: unknown): ReaderNoteTemplate | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const name = typeof item.name === 'string' ? item.name.trim() : ''
  const nodes = sanitizeNodes(item.nodes)
  if (!id || !name || nodes.length === 0) return null
  return {
    id,
    name,
    nodes,
    ...(typeof item.author === 'string' && item.author.trim() ? { author: item.author.trim() } : {}),
    ...(typeof item.uploadedAt === 'string' && item.uploadedAt
      ? { uploadedAt: item.uploadedAt }
      : {}),
    source: 'custom'
  }
}

function sanitizeUploadedTemplate(raw: unknown): CommunityNoteTemplate | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = typeof item.id === 'string' ? item.id.trim() : ''
  const name = typeof item.name === 'string' ? item.name.trim() : ''
  const nodes = sanitizeNodes(item.nodes)
  if (!id || !name || nodes.length === 0) return null
  return {
    id,
    name,
    nodes,
    author: typeof item.author === 'string' && item.author.trim() ? item.author.trim() : '本机用户',
    source: 'uploaded',
    uploadedAt:
      typeof item.uploadedAt === 'string' && item.uploadedAt ? item.uploadedAt : undefined
  }
}

export function loadCustomTemplates(): ReaderNoteTemplate[] {
  const parsed = readJson(CUSTOM_KEY)
  if (!Array.isArray(parsed)) return []
  return parsed
    .map(sanitizeCustomTemplate)
    .filter((template): template is ReaderNoteTemplate => template !== null)
}

/** AI 生成模板后由用户确认加入模板库；仅在用户点击时使用。 */
export function saveGeneratedTemplate(input: {
  name: string
  nodes: ReaderNoteTemplateNode[]
  description?: string
}): ReaderNoteTemplate | null {
  const name = input.name.trim()
  const nodes = sanitizeNodes(input.nodes)
  if (!name || nodes.length === 0) return null
  const id = `ai-tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const template: ReaderNoteTemplate = {
    id,
    name,
    nodes,
    author: 'AI助手',
    source: 'custom',
    ...(typeof input.description === 'string' && input.description.trim()
      ? { description: input.description.trim() }
      : {})
  }
  const custom = loadCustomTemplates()
  saveCustomTemplates([template, ...custom.filter((item) => item.id !== id)])
  favoriteTemplate(id)
  return template
}

function saveCustomTemplates(list: ReaderNoteTemplate[]): void {
  writeJson(CUSTOM_KEY, list)
}

export function loadFavoriteTemplateIds(): string[] {
  const parsed = readJson(FAVORITES_KEY)
  if (Array.isArray(parsed)) {
    return parsed.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
  }
  // 首次使用：默认收藏内置模板
  return READER_NOTE_TEMPLATES.map((template) => template.id)
}

function saveFavoriteTemplateIds(ids: string[]): void {
  writeJson(FAVORITES_KEY, Array.from(new Set(ids)))
}

export function loadUploadedCommunityTemplates(): CommunityNoteTemplate[] {
  const parsed = readJson(COMMUNITY_KEY)
  if (!Array.isArray(parsed)) return []
  return parsed
    .map(sanitizeUploadedTemplate)
    .filter((template): template is CommunityNoteTemplate => template !== null)
}

function saveUploadedCommunityTemplates(list: CommunityNoteTemplate[]): void {
  writeJson(COMMUNITY_KEY, list)
}

/** 社区板块展示的模板：用户上传（含共享池里别人的上传）在前，官方内置模板在后。 */
export function loadCommunityTemplates(): CommunityNoteTemplate[] {
  const byId = new Map<string, CommunityNoteTemplate>()
  for (const template of loadUploadedCommunityTemplates()) byId.set(template.id, template)
  for (const item of getPoolItems('template')) {
    const remote = sanitizeUploadedTemplate({
      ...item.data,
      uploadedAt:
        typeof item.data.uploadedAt === 'string' && item.data.uploadedAt
          ? item.data.uploadedAt
          : item.updatedAt
    })
    if (!remote) continue
    const existing = byId.get(remote.id)
    if (!existing || String(remote.uploadedAt || '') >= String(existing.uploadedAt || '')) {
      byId.set(remote.id, remote)
    }
  }
  for (const key of getPoolDeletedKeys()) {
    if (key.startsWith('template:')) byId.delete(key.slice('template:'.length))
  }
  const uploaded = Array.from(byId.values()).sort((a, b) =>
    String(b.uploadedAt || '').localeCompare(String(a.uploadedAt || ''))
  )
  const uploadedIds = new Set(uploaded.map((template) => template.id))
  const official: CommunityNoteTemplate[] = READER_NOTE_TEMPLATES.map((template) => ({
    ...template,
    author: 'Cite Weave',
    source: 'official' as const
  }))
  return [...uploaded, ...official.filter((template) => !uploadedIds.has(template.id))]
}

/** 全部可用模板（内置 + 本地下载/自定义），供 AI 与查找使用。 */
export function loadAllTemplates(): ReaderNoteTemplate[] {
  const builtinIds = new Set(READER_NOTE_TEMPLATES.map((template) => template.id))
  const custom = loadCustomTemplates().filter((template) => !builtinIds.has(template.id))
  return [...READER_NOTE_TEMPLATES, ...custom]
}

export function findAvailableTemplate(
  templateId: string
): ReaderNoteTemplate | undefined {
  const builtin = findReaderNoteTemplate(templateId)
  if (builtin) return builtin
  return loadCustomTemplates().find((template) => template.id === templateId)
}

/** 阅读器「模板」栏目展示的收藏模板（保持收藏顺序）。 */
export function loadFavoriteTemplates(): ReaderNoteTemplate[] {
  const byId = new Map<string, ReaderNoteTemplate>()
  READER_NOTE_TEMPLATES.forEach((template) => byId.set(template.id, template))
  loadCustomTemplates().forEach((template) => byId.set(template.id, template))
  return loadFavoriteTemplateIds()
    .map((id) => byId.get(id))
    .filter((template): template is ReaderNoteTemplate => Boolean(template))
}

export function isTemplateFavorite(templateId: string): boolean {
  return loadFavoriteTemplateIds().includes(templateId)
}

export function unfavoriteTemplate(templateId: string): void {
  const favorites = loadFavoriteTemplateIds()
  if (!favorites.includes(templateId)) return
  saveFavoriteTemplateIds(favorites.filter((id) => id !== templateId))
  notifyChanged()
}

export function favoriteTemplate(templateId: string): void {
  const favorites = loadFavoriteTemplateIds()
  if (favorites.includes(templateId)) return
  saveFavoriteTemplateIds([templateId, ...favorites])
  notifyChanged()
}

/** 从社区下载模板：加入本地模板库并收藏。 */
export function downloadCommunityTemplate(template: CommunityNoteTemplate): {
  ok: boolean
  already: boolean
} {
  const builtinExists = READER_NOTE_TEMPLATES.some((item) => item.id === template.id)
  if (!builtinExists) {
    const custom = loadCustomTemplates()
    if (!custom.some((item) => item.id === template.id)) {
      const stored = sanitizeCustomTemplate({
        ...template,
        source: 'custom'
      })
      if (stored) saveCustomTemplates([stored, ...custom])
    }
  }
  const favorites = loadFavoriteTemplateIds()
  const already = favorites.includes(template.id)
  if (!already) saveFavoriteTemplateIds([template.id, ...favorites])
  notifyChanged()
  return { ok: true, already }
}

/** 将用户模板（名称 + 大纲节点）上传到社区模板板块。 */
export function publishCommunityTemplate(input: {
  name: string
  nodes: ReaderNoteTemplateNode[]
  author?: string
}): CommunityNoteTemplate | null {
  const name = input.name.trim()
  const nodes = sanitizeNodes(input.nodes)
  if (!name || nodes.length === 0) return null
  const now = Date.now()
  const id = `community-tpl-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const entry: CommunityNoteTemplate = {
    id,
    name,
    nodes,
    author: input.author?.trim() || '本机用户',
    source: 'uploaded',
    uploadedAt: new Date(now).toISOString()
  }
  const existing = loadUploadedCommunityTemplates()
  saveUploadedCommunityTemplates([entry, ...existing.filter((item) => item.id !== id)])
  notifyChanged()
  void pushCommunityPoolItem('template', entry.id, entry as unknown as Record<string, unknown>)
  return entry
}

/** 解析大纲文本：每行一个节点，Tab / 空格缩进表示层级，可选前缀 "- " / "* "。 */
export function parseTemplateOutlineText(raw: string): ReaderNoteTemplateNode[] {
  const text = (raw || '').trim()
  if (!text) return []
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(text)
      const candidate = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { nodes?: unknown }).nodes)
          ? (parsed as { nodes: unknown[] }).nodes
          : null
      if (candidate) {
        const nodes = sanitizeNodes(candidate)
        if (nodes.length > 0) return nodes
      }
    } catch {
      /* 不是 JSON：按大纲文本解析 */
    }
  }
  const roots: ReaderNoteTemplateNode[] = []
  const stack: Array<{ level: number; node: ReaderNoteTemplateNode }> = []
  raw.split(/\r?\n/).forEach((line) => {
    if (!line.trim()) return
    const match = /^([ \t]*)(?:[-*•]\s*)?(.+?)\s*$/.exec(line)
    if (!match) return
    const indent = match[1].replace(/\t/g, '  ').length
    const label = match[2].trim()
    if (!label) return
    while (stack.length > 0 && stack[stack.length - 1].level >= indent) stack.pop()
    const node: ReaderNoteTemplateNode = { text: label }
    const parent = stack[stack.length - 1]
    if (parent) {
      parent.node.children = parent.node.children || []
      parent.node.children.push(node)
    } else {
      roots.push(node)
    }
    stack.push({ level: indent, node })
  })
  return roots
}

export function subscribeNoteTemplates(listener: () => void): () => void {
  const handler = (): void => listener()
  window.addEventListener(NOTE_TEMPLATES_CHANGED_EVENT, handler)
  window.addEventListener('storage', handler)
  window.addEventListener(COMMUNITY_POOL_EVENT, handler)
  return () => {
    window.removeEventListener(NOTE_TEMPLATES_CHANGED_EVENT, handler)
    window.removeEventListener('storage', handler)
    window.removeEventListener(COMMUNITY_POOL_EVENT, handler)
  }
}
