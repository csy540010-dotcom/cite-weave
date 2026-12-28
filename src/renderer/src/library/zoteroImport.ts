/**
 * Zotero 导入适配：把 Zotero 条目规范化成 Cite Weave 自己的文献记录格式，
 * 归并同一篇文献的重复条目（Zotero 里常见的网页副本 / 预印本副本 / 旧导入记录），
 * 并把子笔记转换成阅读器笔记。
 *
 * 纯函数模块，不访问 DOM / IPC，便于单测与复用。
 */
import type { LiteratureItemType } from '../../../shared/clippingTypes'
import type { ZoteroImportedAnnotation, ZoteroImportedItem, ZoteroImportedNote } from '../../../shared/zoteroTypes'
import { makeReaderNote, type ReaderNote } from '../reading/readerNotes'
import { mergeIntoTarget, normalizeDoi, type MergeableRecord } from './dedupe'

export type ZoteroRecordLike = {
  id: string
  name?: string
  extension?: string
  size?: number
  source?: string
  status?: string
  createdAt?: number
  itemType?: 'journalArticle' | 'book' | 'bookChapter' | 'other'
  literatureItemType?: LiteratureItemType
  identifierKind?: string
  doi?: string
  isbn?: string
  issn?: string
  publicationTitle?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  /** 标签（Zotero 条目标签）：独立于关键词保存。 */
  tags?: string[]
  collections?: string[]
  manualFields?: string[]
  metadata?: Record<string, any>
  fileAttachments?: Array<Record<string, any>>
  [key: string]: any
}

export type ZoteroComparable = {
  title: string
  authors: string[]
  year: string
  journal: string
  doi: string
}

export type ZoteroMergedGroup = {
  /** 合并后代表该文献的条目（字段取最完整的那条）。 */
  item: ZoteroImportedItem
  /** 参与合并的全部 Zotero 条目 key（含代表条目）。 */
  memberKeys: string[]
  /** 被合并掉的重复条目数。 */
  mergedCount: number
}

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    const text = String(value ?? '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
  }
  return out
}

/** 去掉 Zotero 标题里的内联富文本标签（如 <i>…</i>）并压缩空白。 */
function plainTitle(value: string): string {
  return String(value ?? '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * 清理 Zotero 标签名：Zotero 7 的彩色富文本标签会把标签名存成
 * `<span class="Highlight">xxx</span>`，这里剥掉内联标签并还原常见实体。
 */
function plainTag(value: string): string {
  return String(value ?? '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
}

/** 标签专用的去重：先剥离富文本再按小写去重。 */
function uniqueTags(values: Array<string | undefined | null>): string[] {
  return uniqueStrings(values.map((value) => plainTag(String(value ?? ''))))
}

export function normalizeZoteroTitle(value: string): string {
  return plainTitle(value)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ')
    .trim()
}

function titleTokens(value: string): string[] {
  return normalizeZoteroTitle(value).split(' ').filter((word) => word.length > 1)
}

function titleSimilarity(a: string, b: string): number {
  const na = normalizeZoteroTitle(a)
  const nb = normalizeZoteroTitle(b)
  if (!na || !nb) return 0
  if (na === nb) return 1
  const ta = new Set(titleTokens(a))
  const tb = new Set(titleTokens(b))
  if (!ta.size || !tb.size) return 0
  let overlap = 0
  ta.forEach((token) => {
    if (tb.has(token)) overlap += 1
  })
  return overlap / Math.max(1, Math.min(ta.size, tb.size))
}

function surnameOf(name: string): string {
  const tokens = normalizeZoteroTitle(name).split(' ').filter(Boolean)
  return tokens[tokens.length - 1] ?? ''
}

function authorsCompatible(a: string[], b: string[]): boolean {
  if (a.length === 0 || b.length === 0) return true
  const left = new Set(a.map(surnameOf).filter(Boolean))
  const right = new Set(b.map(surnameOf).filter(Boolean))
  if (!left.size || !right.size) return true
  let overlap = false
  left.forEach((name) => {
    if (right.has(name)) overlap = true
  })
  return overlap
}

function yearCompatible(a: string, b: string): boolean {
  const ya = Number(String(a || '').match(/\d{4}/)?.[0] || 0)
  const yb = Number(String(b || '').match(/\d{4}/)?.[0] || 0)
  if (!ya || !yb) return true
  return Math.abs(ya - yb) <= 1
}

export function comparableFromZoteroItem(item: ZoteroImportedItem): ZoteroComparable {
  return {
    title: item.title || '',
    authors: item.authors ?? [],
    year: item.year || '',
    journal: item.journal || item.journalAbbreviation || '',
    doi: item.doi || ''
  }
}

export function comparableFromRecord(record: ZoteroRecordLike): ZoteroComparable {
  const meta = record.metadata ?? {}
  return {
    title: String(meta.title || record.name || ''),
    authors: Array.isArray(meta.authors) ? (meta.authors as string[]) : [],
    year: String(meta.year || ''),
    journal: String(meta.journal || record.publicationTitle || ''),
    doi: String(record.doi || meta.doi || '')
  }
}

/**
 * 判断两条 Zotero 文献是否为同一篇：
 * - 双方都有 DOI：仅 DOI 相同才合并（不同 DOI 绝不合，避免把勘误 / 预印本误并）；
 * - 一方缺 DOI：标题（规范化后相同或高度相似）+ 作者 / 年份不冲突才合并；
 * - 缺失作者 / 年份不算冲突（网页副本常常没有这些字段）。
 */
export function isSameZoteroWork(a: ZoteroComparable, b: ZoteroComparable): boolean {
  const doiA = normalizeDoi(a.doi)
  const doiB = normalizeDoi(b.doi)
  if (doiA && doiB) return doiA === doiB
  if (titleSimilarity(a.title, b.title) < 0.9) return false
  if (!authorsCompatible(a.authors ?? [], b.authors ?? [])) return false
  if (!yearCompatible(a.year, b.year)) return false
  return true
}

export function mapZoteroItemType(raw: string): {
  itemType: 'journalArticle' | 'book' | 'bookChapter' | 'other'
  literatureItemType: LiteratureItemType
} {
  switch (String(raw || '').toLowerCase()) {
    case 'journalarticle':
    case 'article':
    case 'newspaperarticle':
    case 'magazinearticle':
      return { itemType: 'journalArticle', literatureItemType: 'journalArticle' }
    case 'book':
      return { itemType: 'book', literatureItemType: 'book' }
    case 'booksection':
    case 'bookchapter':
      return { itemType: 'bookChapter', literatureItemType: 'bookChapter' }
    case 'conferencepaper':
      return { itemType: 'other', literatureItemType: 'conferencePaper' }
    case 'thesis':
      return { itemType: 'other', literatureItemType: 'thesis' }
    default:
      return { itemType: 'other', literatureItemType: 'other' }
  }
}

function yearOf(value: string): string {
  return String(value || '').match(/\d{4}/)?.[0] || ''
}

/** 构造一条符合 Cite Weave 文献记录规范的 Zotero 条目。 */
export function buildZoteroRecord(item: ZoteroImportedItem, now = Date.now()): ZoteroRecordLike {
  const type = mapZoteroItemType(item.itemType)
  const title = plainTitle(String(item.title || '')) || '(无标题)'
  const authors = uniqueStrings(item.authors ?? [])
  const year = yearOf(item.year || '')
  const journal = String(item.journal || item.journalAbbreviation || '').replace(/\s+/g, ' ').trim()
  // Zotero 的 tags 是条目标签，不是关键词：单独存到 tags 栏，关键词留给用户 / AI 生成。
  const keywords: string[] = []
  const tags = uniqueTags(item.tags ?? [])
  const collections = uniqueStrings(item.collections ?? [])
  const doi = String(item.doi || '').trim()
  const isbn = String(item.isbn || '').trim()
  const issn = String(item.issn || '').trim()
  const abstract = String(item.abstract || '').trim()
  const publisher = String(item.publisher || '').replace(/\s+/g, ' ').trim()
  const volume = String(item.volume || '').trim()
  const issue = String(item.issue || '').trim()
  const pages = String(item.pages || '').trim()
  const sourceLabel = 'Zotero'
  const fieldSources: Record<string, string> = {
    title: sourceLabel,
    authors: sourceLabel,
    year: sourceLabel,
    journal: sourceLabel,
    doi: sourceLabel,
    issn: sourceLabel,
    publisher: sourceLabel,
    volume: sourceLabel,
    issue: sourceLabel,
    pages: sourceLabel,
    abstract: sourceLabel,
    keywords: sourceLabel,
    tags: sourceLabel
  }
  return {
    id: `zotero-${item.key}`,
    name: title,
    extension: 'zotero',
    size: 0,
    source: 'Zotero 导入',
    status: 'success',
    createdAt: now,
    metadataStatus: 'success',
    metadataStage: 'complete',
    metadataProgress: 100,
    metadataMessage: '已从 Zotero 导入',
    itemType: type.itemType,
    literatureItemType: type.literatureItemType,
    identifierKind: 'zotero',
    doi,
    isbn,
    issn,
    publicationTitle: journal,
    publisher,
    volume,
    issue,
    pages,
    abstract,
    keywords,
    tags,
    collections,
    metadataSources: ['Zotero'],
    metadata: {
      title,
      originalTitle: title,
      authors,
      year,
      journal,
      doi,
      issn,
      abstract,
      keywords,
      tags,
      originalKeywords: [...keywords],
      databaseKeywords: [],
      aiKeywords: [],
      publisher,
      volume,
      issue,
      pages,
      source: 'Zotero',
      fieldSources,
      queriedAt: new Date(now).toISOString(),
      textExtractionStatus: 'skipped',
      matchStatus: 'skipped',
      confidence: 1,
      matched: false,
      citationMetrics: []
    }
  }
}

function zoteroItemScore(item: ZoteroImportedItem): number {
  let score = 0
  if (item.doi) score += 4
  if (item.attachmentPaths.length > 0) score += 4
  if (item.notes.length > 0) score += 2
  if (String(item.itemType || '').toLowerCase() === 'journalarticle') score += 3
  if (item.authors.length > 0) score += 1
  if (item.journal) score += 1
  if (yearOf(item.year)) score += 1
  if (item.volume || item.pages) score += 1
  return score
}

function firstNonEmpty(values: Array<string | undefined>): string {
  for (const value of values) {
    const text = String(value ?? '').trim()
    if (text) return text
  }
  return ''
}

function mergeZoteroGroup(rawItems: ZoteroImportedItem[]): ZoteroMergedGroup {
  const sorted = rawItems
    .map((item, index) => ({ item, index, score: zoteroItemScore(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
  const ordered = sorted.map((entry) => entry.item)
  const master = ordered[0]
  const notes: ZoteroImportedNote[] = []
  const noteKeys = new Set<string>()
  const noteTexts = new Set<string>()
  for (const item of ordered) {
    for (const note of item.notes ?? []) {
      const text = String(note.text || '').trim()
      if (!text) continue
      const textKey = normalizeZoteroTitle(text)
      if ((note.key && noteKeys.has(note.key)) || noteTexts.has(textKey)) continue
      if (note.key) noteKeys.add(note.key)
      noteTexts.add(textKey)
      notes.push(note)
    }
  }
  // 合并组内所有条目的 PDF 注释（同一篇文献的网页副本 / 预印本副本可能各自带注释）。
  const annotations: ZoteroImportedAnnotation[] = []
  const annotationKeys = new Set<string>()
  for (const item of ordered) {
    for (const annotation of item.annotations ?? []) {
      if (annotationKeys.has(annotation.key)) continue
      annotationKeys.add(annotation.key)
      annotations.push(annotation)
    }
  }
  const merged: ZoteroImportedItem = {
    ...master,
    key: master.key,
    title: firstNonEmpty(ordered.map((item) => item.title)) || master.title,
    itemType: master.itemType || firstNonEmpty(ordered.map((item) => item.itemType)),
    authors: ordered.find((item) => item.authors.length > 0)?.authors ?? [],
    year: firstNonEmpty(ordered.map((item) => item.year)),
    journal: firstNonEmpty(ordered.map((item) => item.journal || item.journalAbbreviation)),
    journalAbbreviation: firstNonEmpty(ordered.map((item) => item.journalAbbreviation)),
    doi: firstNonEmpty(ordered.map((item) => item.doi)),
    isbn: firstNonEmpty(ordered.map((item) => item.isbn)),
    issn: firstNonEmpty(ordered.map((item) => item.issn)),
    abstract: firstNonEmpty(ordered.map((item) => item.abstract)),
    volume: firstNonEmpty(ordered.map((item) => item.volume)),
    issue: firstNonEmpty(ordered.map((item) => item.issue)),
    pages: firstNonEmpty(ordered.map((item) => item.pages)),
    publisher: firstNonEmpty(ordered.map((item) => item.publisher)),
    url: firstNonEmpty(ordered.map((item) => item.url)),
    language: firstNonEmpty(ordered.map((item) => item.language)),
    tags: uniqueTags(ordered.flatMap((item) => item.tags ?? [])),
    collections: uniqueStrings(ordered.flatMap((item) => item.collections ?? [])),
    attachmentPaths: uniqueStrings(ordered.flatMap((item) => item.attachmentPaths ?? [])),
    notes,
    annotations
  }
  return {
    item: merged,
    memberKeys: ordered.map((item) => item.key),
    mergedCount: Math.max(0, ordered.length - 1)
  }
}

/**
 * Zotero 插件（如阅读时长统计）用来存放自身数据的占位条目（computerProgram / Addon item），
 * 不是文献，导入时跳过并清理其在库中的旧记录。
 */
export function isZoteroPluginItem(item: ZoteroImportedItem): boolean {
  const title = normalizeZoteroTitle(item.title || '')
  if (title !== 'addon item') return false
  if (String(item.doi || '').trim()) return false
  return true
}

/** 把选中条目里同一篇文献的多个 Zotero 条目归并成一组（网页副本 / 预印本副本等）。 */
export function groupZoteroItems(items: ZoteroImportedItem[]): ZoteroMergedGroup[] {
  const buckets: ZoteroImportedItem[][] = []
  for (const item of items) {
    const target = buckets.find((bucket) =>
      bucket.some(
        (existing) =>
          existing.key === item.key ||
          isSameZoteroWork(comparableFromZoteroItem(existing), comparableFromZoteroItem(item))
      )
    )
    if (target) target.push(item)
    else buckets.push([item])
  }
  return buckets.map((bucket) => mergeZoteroGroup(bucket))
}

/** Zotero 子笔记 → Cite Weave 阅读器笔记（纯文本，不带 AI 标记，按原顺序）。 */
export function buildZoteroReaderNotes(notes: ZoteroImportedNote[]): ReaderNote[] {
  const out: ReaderNote[] = []
  for (const note of notes) {
    const text = String(note.text || '').trim()
    if (!text) continue
    out.push(makeReaderNote({ page: 1, text }))
  }
  return out
}

function isEmptyValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  )
}

/**
 * 已有文献记录（尤其是旧版 Zotero 导入的 `zotero-*` 记录）吸收最新 Zotero 数据：
 * - `zotero-*` 旧记录：以 Zotero 字段为准刷新（完整期刊名、卷期页码、ISSN、类型…），
 *   但用户手动改过的字段（manualFields）保持不变；
 * - 其他来源的已有记录：只在空字段上补齐，不覆盖已有内容；也不改它的来源 / 类型标记。
 */
export function refreshZoteroRecordPatch(
  target: ZoteroRecordLike,
  item: ZoteroImportedItem,
  options: { hasPdf?: boolean; forcePdfExtension?: boolean } = {}
): Record<string, any> {
  const refresh = target.id.startsWith('zotero-') || target.identifierKind === 'zotero'
  const manual = new Set(Array.isArray(target.manualFields) ? target.manualFields : [])
  const targetMeta = target.metadata ?? {}
  const patch: Record<string, any> = {}
  const metaPatch: Record<string, any> = {}
  const filledFields: string[] = []

  const type = mapZoteroItemType(item.itemType)
  const title = plainTitle(String(item.title || ''))
  const authors = uniqueStrings(item.authors ?? [])
  const year = yearOf(item.year || '')
  const journal = String(item.journal || item.journalAbbreviation || '').replace(/\s+/g, ' ').trim()
  const doi = String(item.doi || '').trim()
  const isbn = String(item.isbn || '').trim()
  const issn = String(item.issn || '').trim()
  const abstract = String(item.abstract || '').trim()
  const publisher = String(item.publisher || '').trim()
  const volume = String(item.volume || '').trim()
  const issue = String(item.issue || '').trim()
  const pages = String(item.pages || '').trim()

  const bind = (
    topKey: string | undefined,
    metaKey: string | undefined,
    value: unknown,
    manualKeys: string[],
    fieldName?: string
  ) => {
    if (isEmptyValue(value)) return
    if (manualKeys.some((key) => manual.has(key))) return
    if (topKey) {
      if (refresh || isEmptyValue(target[topKey])) {
        patch[topKey] = value
        if (fieldName) filledFields.push(fieldName)
      }
    }
    if (metaKey) {
      if (refresh || isEmptyValue(targetMeta[metaKey])) {
        metaPatch[metaKey] = value
        if (fieldName) filledFields.push(fieldName)
      }
    }
  }

  bind('name', 'title', title, ['name', 'title', 'metadata.title'], 'title')
  bind(undefined, 'authors', authors, ['authors', 'metadata.authors'], 'authors')
  bind(undefined, 'year', year, ['year', 'metadata.year'], 'year')
  bind('publicationTitle', 'journal', journal, ['journal', 'publicationTitle', 'metadata.journal'], 'journal')
  bind('doi', 'doi', doi, ['doi', 'metadata.doi'], 'doi')
  bind('isbn', undefined, isbn, ['isbn'], undefined)
  bind('issn', 'issn', issn, ['issn', 'metadata.issn'], 'issn')
  bind('abstract', 'abstract', abstract, ['abstract', 'metadata.abstract'], 'abstract')
  bind('publisher', 'publisher', publisher, ['publisher', 'metadata.publisher'], 'publisher')
  bind('volume', 'volume', volume, ['volume', 'metadata.volume'], 'volume')
  bind('issue', 'issue', issue, ['issue', 'metadata.issue'], 'issue')
  bind('pages', 'pages', pages, ['pages', 'metadata.pages'], 'pages')

  // 条目类型：Zotero 旧记录按新类型修正；其他来源记录只在原本是 other / 缺失时补类型。
  if (!manual.has('itemType') && !manual.has('literatureItemType')) {
    if (refresh) {
      patch.itemType = type.itemType
      patch.literatureItemType = type.literatureItemType
    } else {
      if (isEmptyValue(target.itemType) || target.itemType === 'other') patch.itemType = type.itemType
      if (isEmptyValue(target.literatureItemType) || target.literatureItemType === 'other') {
        patch.literatureItemType = type.literatureItemType
      }
    }
  }

  // 标签：Zotero 的 tags 是条目标签，单独存进 tags（与关键词分开）；合并已有标签，保留用户自己加过的。
  const incomingTags = uniqueTags(item.tags ?? [])
  const mergedTags = uniqueTags([
    ...(Array.isArray(target.tags) ? target.tags : []),
    ...(Array.isArray(targetMeta.tags) ? (targetMeta.tags as string[]) : []),
    ...incomingTags
  ])
  if (!manual.has('tags') && !manual.has('metadata.tags') && mergedTags.length > 0) {
    patch.tags = mergedTags
    metaPatch.tags = mergedTags
    if (incomingTags.length > 0) filledFields.push('tags')
  }

  // 关键词：不再把 Zotero 标签写成关键词。旧版导入曾把标签混进关键词，
  // 再次导入时把与标签同名的词从关键词里移出（手动改过关键词则不动），只留真正的关键词。
  if (!manual.has('keywords') && !manual.has('metadata.keywords') && refresh && mergedTags.length > 0) {
    const tagKeys = new Set(mergedTags.map((tag) => tag.trim().toLowerCase()))
    const withoutTagNames = (list: unknown): string[] =>
      uniqueStrings(
        (Array.isArray(list) ? (list as string[]) : []).filter(
          (value) => !tagKeys.has(String(value).trim().toLowerCase())
        )
      )
    const topKeywords = Array.isArray(target.keywords) ? (target.keywords as string[]) : []
    const metaKeywords = Array.isArray(targetMeta.keywords) ? (targetMeta.keywords as string[]) : []
    const originalKeywords = Array.isArray(targetMeta.originalKeywords)
      ? (targetMeta.originalKeywords as string[])
      : []
    const nextTop = withoutTagNames(topKeywords)
    const nextMeta = withoutTagNames(metaKeywords)
    const nextOriginal = withoutTagNames(originalKeywords)
    if (nextTop.length !== topKeywords.length) patch.keywords = nextTop
    if (nextMeta.length !== metaKeywords.length) metaPatch.keywords = nextMeta
    if (nextOriginal.length !== originalKeywords.length) metaPatch.originalKeywords = nextOriginal
  }

  // 分类：Zotero 分类并入已有分类。
  if (!manual.has('collections')) {
    const mergedCollections = uniqueStrings([
      ...(Array.isArray(target.collections) ? target.collections : []),
      ...(item.collections ?? [])
    ])
    if (mergedCollections.length > 0) patch.collections = mergedCollections
  }

  // Zotero 专属身份标记：只刷新旧 Zotero 记录，避免把手动导入 / 抓取的记录改成 Zotero 来源。
  if (refresh) {
    patch.identifierKind = 'zotero'
    patch.source = 'Zotero 导入'
    patch.metadataStatus = 'success'
    patch.metadataStage = 'complete'
    patch.metadataProgress = 100
    patch.metadataMessage = '已从 Zotero 更新'
  }

  if (options.hasPdf || options.forcePdfExtension) patch.extension = 'pdf'

  const mergedSources = uniqueStrings([
    ...(Array.isArray(target.metadataSources) ? target.metadataSources : []),
    'Zotero'
  ])
  patch.metadataSources = mergedSources

  if (refresh || isEmptyValue(targetMeta.source)) metaPatch.source = 'Zotero'
  if (
    !manual.has('originalTitle') &&
    !manual.has('metadata.originalTitle') &&
    (refresh || isEmptyValue(targetMeta.originalTitle))
  ) {
    metaPatch.originalTitle = title || targetMeta.originalTitle
  }

  const existingFieldSources = (targetMeta.fieldSources ?? {}) as Record<string, string>
  const nextFieldSources: Record<string, string> = { ...existingFieldSources }
  for (const field of filledFields) {
    if (refresh || !nextFieldSources[field]) nextFieldSources[field] = 'Zotero'
  }
  if (Object.keys(nextFieldSources).length > 0) metaPatch.fieldSources = nextFieldSources

  if (Object.keys(metaPatch).length > 0) {
    patch.metadata = { ...targetMeta, ...metaPatch }
  }
  return patch
}

/** 把旧库里被判定为重复的已有记录（source）合并进主记录（target）：只补空字段 + 合并附件。 */
export function mergeRecordIntoPatch(
  target: ZoteroRecordLike,
  source: ZoteroRecordLike
): Record<string, any> {
  const result = mergeIntoTarget(target as MergeableRecord, source as MergeableRecord)
  const patch: Record<string, any> = { ...result.patch }
  const targetMeta = target.metadata ?? {}
  const sourceMeta = source.metadata ?? {}
  const mergedKeywords = uniqueStrings([
    ...(Array.isArray(target.keywords) ? target.keywords : []),
    ...(Array.isArray(targetMeta.keywords) ? (targetMeta.keywords as string[]) : []),
    ...(Array.isArray(source.keywords) ? source.keywords : []),
    ...(Array.isArray(sourceMeta.keywords) ? (sourceMeta.keywords as string[]) : [])
  ])
  if (mergedKeywords.length > 0) {
    patch.keywords = mergedKeywords
    patch.metadata = { ...(patch.metadata ?? targetMeta), keywords: mergedKeywords }
  }
  const mergedTags = uniqueTags([
    ...(Array.isArray(target.tags) ? target.tags : []),
    ...(Array.isArray(targetMeta.tags) ? (targetMeta.tags as string[]) : []),
    ...(Array.isArray(source.tags) ? source.tags : []),
    ...(Array.isArray(sourceMeta.tags) ? (sourceMeta.tags as string[]) : [])
  ])
  if (mergedTags.length > 0) {
    patch.tags = mergedTags
    patch.metadata = { ...(patch.metadata ?? targetMeta), tags: mergedTags }
  }
  const mergedCollections = uniqueStrings([
    ...(Array.isArray(target.collections) ? target.collections : []),
    ...(Array.isArray(source.collections) ? source.collections : [])
  ])
  if (mergedCollections.length > 0) patch.collections = mergedCollections
  const mergedSources = uniqueStrings([
    ...(Array.isArray(target.metadataSources) ? target.metadataSources : []),
    ...(Array.isArray(source.metadataSources) ? source.metadataSources : [])
  ])
  if (mergedSources.length > 0) patch.metadataSources = mergedSources
  return patch
}

/** 合并已有记录快照：仅用于选择保留哪条作为主记录时评分。 */
export function existingRecordScore(record: ZoteroRecordLike): number {
  let score = 4
  if (record.fileAttachments?.length) score += 4
  if (String(record.doi || record.metadata?.doi || '').trim()) score += 3
  if (record.metadata?.journal || record.publicationTitle) score += 1
  if (record.metadata?.authors?.length) score += 1
  if (record.metadata?.abstract) score += 1
  return score
}
