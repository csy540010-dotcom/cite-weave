/**
 * 「写作」模块的数据层：
 * - 论文（WritingPaper）保存在 localStorage，结构与文件管理栏行兼容（collections / tags / trashedAt）；
 * - 旧「笔记」栏目里的自建笔记在首次打开写作页时自动迁移为论文（保留标题、正文与标签）；
 * - 引用文献（WritingReference）来自文献库记录或手工条目，用于正文引用角标与文末参考文献。
 */
import type { FileManagerRow } from '../library/fileManager'
import type { LibraryRecord } from '../library/LibraryView'
import type { CitationMarkerMode } from '../../../shared/citationTypes'
import { toExportItem } from '../export/exportFormats'
import { loadOwnNotes } from '../notes/ownNotes'
import {
  htmlToPlainText,
  noteContentToEditorHtml,
  sanitizeRichHtml
} from '../notes/richText'

export type WritingReference = {
  id: string
  /** 来自文献库时的记录 id（同一记录重复引用时复用同一条）。 */
  recordId?: string
  /** 文献类型（CSL 渲染用，如 journalArticle / book / thesis）。 */
  itemType?: string
  authors: string
  title: string
  /** 期刊 / 会议 / 出版社 / 来源站点。 */
  source: string
  year: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  url?: string
}

/** 论文大纲 / 思维导图节点（树形，写作导航栏与思维导图共用）。 */
export type WritingOutlineNode = {
  id: string
  text: string
  children: WritingOutlineNode[]
}

/** 模板区域：模板里的一个章节槽位，写作时把大纲节点对应到这些区域里。 */
export type WritingTemplateSection = {
  id: string
  title: string
  hint?: string
}

export type WritingPaper = FileManagerRow & {
  id: string
  title: string
  /** 作者（逗号分隔的展示字符串）。 */
  authors: string
  /** 作者单位。 */
  affiliation: string
  abstract: string
  keywords: string[]
  /** 正文富文本 HTML（可含表格、图片、引用角标 sup[data-cite-id]）。 */
  content: string
  /** 论文大纲（思维导图同源），保存章节规划。 */
  outline: WritingOutlineNode[]
  /** 使用的模板（新建时选中的模板，或手动保存的模板名）。 */
  templateId?: string
  templateName?: string
  /** 模板区域（可自由增删改；大纲节点按标题 / 顺序对应到这些区域）。 */
  templateSections?: WritingTemplateSection[]
  /** 大纲是否跟随正文标题自动同步。 */
  outlineFollow?: boolean
  references: WritingReference[]
  /** 当前论文使用的 CSL 引用样式（不填时跟随引用工作台设置）。 */
  citationStyleId?: string
  /** 渲染语言（CSL locale）。 */
  citationLocale?: string
  /** 正文角标约定（默认跟随期刊样式）。 */
  citationMarkerMode?: CitationMarkerMode
  tags: string[]
  collections: string[]
  trashedAt?: number
  createdAt: number
  updatedAt: number
}

export const WRITING_STORAGE_KEY = 'citeweave.writing.papers.v1'
export const WRITING_FAVORITES_KEY = 'citeweave-writing-favorites'
export const WRITING_CHANGED_EVENT = 'citeweave:writing-changed'

const MARKER_MODES: CitationMarkerMode[] = [
  'style',
  'sup',
  'sup-bracket',
  'sup-paren',
  'bracket',
  'paren',
  'plain'
]

function sanitizeMarkerMode(value: unknown): CitationMarkerMode {
  return MARKER_MODES.includes(value as CitationMarkerMode) ? (value as CitationMarkerMode) : 'style'
}

function asString(value: unknown, max = 200_000): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function sanitizeKeywords(value: unknown): string[] {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，;；\n]/)
      : []
  const out: string[] = []
  for (const item of list) {
    if (typeof item !== 'string') continue
    const keyword = item.trim().slice(0, 40)
    if (!keyword || out.includes(keyword)) continue
    out.push(keyword)
    if (out.length >= 30) break
  }
  return out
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

function sanitizeReferences(value: unknown): WritingReference[] {
  if (!Array.isArray(value)) return []
  const out: WritingReference[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<WritingReference>
    const title = asString(item.title, 400).trim()
    if (!title) continue
    out.push({
      id: asString(item.id, 80) || `ref-${out.length + 1}-${Date.now().toString(36)}`,
      ...(item.recordId ? { recordId: asString(item.recordId, 120) } : {}),
      ...(item.itemType ? { itemType: asString(item.itemType, 40).trim() } : {}),
      authors: asString(item.authors, 400).trim(),
      title,
      source: asString(item.source, 300).trim(),
      year: asString(item.year, 20).trim(),
      ...(item.volume ? { volume: asString(item.volume, 60).trim() } : {}),
      ...(item.issue ? { issue: asString(item.issue, 60).trim() } : {}),
      ...(item.pages ? { pages: asString(item.pages, 60).trim() } : {}),
      ...(item.doi ? { doi: asString(item.doi, 200).trim() } : {}),
      ...(item.url ? { url: asString(item.url, 500).trim() } : {})
    })
    if (out.length >= 300) break
  }
  return out
}

function sanitizeOutline(value: unknown, depth = 0): WritingOutlineNode[] {
  if (!Array.isArray(value) || depth > 6) return []
  const out: WritingOutlineNode[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<WritingOutlineNode>
    const text = asString(item.text, 200).trim()
    const children = sanitizeOutline(item.children, depth + 1)
    if (!text && children.length === 0) continue
    out.push({
      id: asString(item.id, 80) || `out-${Date.now().toString(36)}-${out.length}`,
      text,
      children
    })
    if (out.length >= 200) break
  }
  return out
}

function sanitizeTemplateSections(value: unknown): WritingTemplateSection[] {
  if (!Array.isArray(value)) return []
  const out: WritingTemplateSection[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<WritingTemplateSection>
    const title = asString(item.title, 200).trim()
    if (!title) continue
    out.push({
      id: asString(item.id, 80) || `sec-${Date.now().toString(36)}-${out.length}`,
      title,
      ...(asString(item.hint, 400).trim() ? { hint: asString(item.hint, 400).trim() } : {})
    })
    if (out.length >= 40) break
  }
  return out
}

function sanitizePaper(value: unknown): WritingPaper | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<WritingPaper>
  const title = asString(item.title, 300).trim()
  const content = sanitizeRichHtml(asString(item.content))
  const abstract = asString(item.abstract, 20_000)
  if (!title && !content.trim() && !abstract.trim() && !asString(item.id)) return null
  const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now()
  const updatedAt = Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : createdAt
  return {
    id: asString(item.id, 120) || makeWritingPaperId(),
    title,
    authors: asString(item.authors, 500),
    affiliation: asString(item.affiliation, 500),
    abstract,
    keywords: sanitizeKeywords(item.keywords),
    content,
    outline: sanitizeOutline(item.outline),
    ...(item.templateId ? { templateId: asString(item.templateId, 120) } : {}),
    ...(item.templateName ? { templateName: asString(item.templateName, 160).trim() } : {}),
    ...(Array.isArray(item.templateSections)
      ? { templateSections: sanitizeTemplateSections(item.templateSections) }
      : {}),
    ...(item.outlineFollow ? { outlineFollow: true } : {}),
    references: sanitizeReferences(item.references),
    ...(item.citationStyleId
      ? { citationStyleId: asString(item.citationStyleId, 160).trim() }
      : {}),
    ...(item.citationLocale ? { citationLocale: asString(item.citationLocale, 20).trim() } : {}),
    ...(item.citationMarkerMode
      ? { citationMarkerMode: sanitizeMarkerMode(item.citationMarkerMode) }
      : {}),
    tags: sanitizeTags(item.tags),
    collections: Array.isArray(item.collections)
      ? item.collections.filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      : [],
    ...(typeof item.trashedAt === 'number' ? { trashedAt: item.trashedAt } : {}),
    createdAt,
    updatedAt
  }
}

export function makeWritingPaperId(): string {
  return `paper-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

function readRawPapers(): WritingPaper[] | null {
  try {
    const raw = localStorage.getItem(WRITING_STORAGE_KEY)
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(sanitizePaper)
      .filter((paper): paper is WritingPaper => paper !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  } catch {
    return []
  }
}

/** 首次打开写作页时，把旧「笔记」栏目里的自建笔记迁移为论文（只迁移一次，不删除旧数据）。 */
function migrateOwnNotes(): WritingPaper[] {
  let notes: ReturnType<typeof loadOwnNotes> = []
  try {
    notes = loadOwnNotes()
  } catch {
    notes = []
  }
  return notes.map((note) => {
    const content = sanitizeRichHtml(noteContentToEditorHtml(note.content, note.format))
    return {
      id: `paper-from-note-${note.id}`,
      title: note.title || '未命名论文',
      authors: '',
      affiliation: '',
      abstract: '',
      keywords: [],
      content,
      outline: [],
      references: [],
      tags: note.tags ?? [],
      collections: [],
      createdAt: note.createdAt,
      updatedAt: note.updatedAt
    }
  })
}

export function loadWritingPapers(): WritingPaper[] {
  const stored = readRawPapers()
  if (stored !== null) return stored
  const migrated = migrateOwnNotes()
  try {
    localStorage.setItem(WRITING_STORAGE_KEY, JSON.stringify(migrated))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
  return migrated
}

export function saveWritingPapers(papers: WritingPaper[]): void {
  try {
    localStorage.setItem(WRITING_STORAGE_KEY, JSON.stringify(papers))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
  try {
    window.dispatchEvent(new CustomEvent(WRITING_CHANGED_EVENT))
  } catch {
    /* 忽略事件派发失败 */
  }
}

export function readWritingFavorites(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(WRITING_FAVORITES_KEY) || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, boolean> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value) out[key] = true
    }
    return out
  } catch {
    return {}
  }
}

export function writeWritingFavorites(favorites: Record<string, boolean>): void {
  try {
    localStorage.setItem(WRITING_FAVORITES_KEY, JSON.stringify(favorites))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
}

/** 论文字数：正文与摘要的可见字符数（不计空白）。 */
export function paperWordCount(paper: Pick<WritingPaper, 'content' | 'abstract'>): number {
  const body = htmlToPlainText(paper.content || '').replace(/\s+/g, '')
  const abstract = String(paper.abstract || '').replace(/\s+/g, '')
  return body.length + abstract.length
}

/** 论文纯文本正文（供 AI 润色 / 建议使用）。 */
export function paperPlainText(paper: Pick<WritingPaper, 'content'>): string {
  return htmlToPlainText(paper.content || '')
}

export function displayKeywordsInput(keywords: string[]): string {
  return keywords.join('；')
}

export function parseKeywordsInput(value: string): string[] {
  return sanitizeKeywords(value)
}

/** 从文献库记录生成一条参考文献。 */
export function referenceFromRecord(record: LibraryRecord): WritingReference {
  const item = toExportItem(record, 0)
  const authors = item.authors.length > 0 ? item.authors.join(', ') : ''
  const source = item.journal || item.publisher || ''
  const url = record.link || (item.doi ? `https://doi.org/${item.doi.replace(/^https?:\/\/doi\.org\//i, '')}` : '')
  return {
    id: `ref-rec-${record.id}-${Date.now().toString(36)}`,
    recordId: record.id,
    ...(record.itemType ? { itemType: record.itemType } : {}),
    authors,
    title: item.title,
    source,
    year: item.year,
    ...(item.volume ? { volume: item.volume } : {}),
    ...(item.issue ? { issue: item.issue } : {}),
    ...(item.pages ? { pages: item.pages } : {}),
    ...(item.doi ? { doi: item.doi } : {}),
    ...(item.url ? { url: item.url } : url ? { url } : {})
  }
}

/** 参考文献格式化（近似 GB/T 7714 顺序编码制：作者. 题名. 刊名, 年, 卷(期): 页码. DOI.）。 */
export function formatReference(ref: WritingReference): string {
  const clean = (value: string): string => value.trim().replace(/[.。]\s*$/, '')
  const author = ref.authors.trim()
  const title = clean(ref.title)
  let body = `${author ? `${clean(author)}. ` : ''}${title}.`
  const segments: string[] = []
  if (ref.source) segments.push(ref.source)
  if (ref.year) segments.push(ref.year)
  let detail = ''
  if (ref.volume) detail += ref.volume
  if (ref.issue) detail += `(${ref.issue})`
  if (ref.pages) detail += `${detail ? ': ' : ''}${ref.pages}`
  if (detail) segments.push(detail)
  if (segments.length) body += ` ${segments.join(', ')}.`
  if (ref.doi) body += ` DOI: ${ref.doi}.`
  else if (ref.url) body += ` ${ref.url}.`
  return body.replace(/\s+/g, ' ').trim()
}
