/**
 * 关联：从文献库与文章库记录构建 Obsidian 风格关系网络。
 * 节点 = 文献（浅紫）或文章（黄色），排除回收站与重复条目；
 * 连线来源（可叠加）= 共享关键词 / 标签 / 作者 / 分类 / 期刊或来源，
 * 以及正文（文献摘要、文章正文与 AI 总结）相互提及标题或 DOI。
 */
import type { LibraryRecord } from '../library/LibraryView'

export type RelationNodeKind = 'literature' | 'article'

export type RelationEdgeKind = 'literature' | 'article' | 'mixed'

export type LiteratureNode = {
  id: string
  /** 节点类型：文献（浅紫）/ 文章（黄色）。 */
  kind: RelationNodeKind
  title: string
  authors: string[]
  year: string
  journal: string
  doi: string
  keywords: string[]
  tags: string[]
  collections: string[]
  /** 文章原文链接（文献为空，文献用 doi 展示）。 */
  link: string
  record: LibraryRecord
}

export type LiteratureEdge = {
  a: string
  b: string
  weight: number
  /** 关联依据（展示用），例如「关键词：催化」「作者：张伟」「正文提及文献：……」 */
  shared: string[]
  /** 连线颜色：文献紫 / 文章黄 / 混合渐变。 */
  kind: RelationEdgeKind
}

/** 文章记录判定（与 App 中 isClipRecordOf 保持一致，兼容旧数据 identifierKind=imported）。 */
export function isArticleRecord(record: LibraryRecord): boolean {
  return Boolean(
    record.isClip || record.identifierKind === 'clip' || record.identifierKind === 'imported'
  )
}

export function isLiteratureGraphRecord(record: LibraryRecord): boolean {
  if (record.trashedAt) return false
  if (record.duplicateOf) return false
  return true
}

export function literatureTitle(record: LibraryRecord): string {
  const title = record.metadata?.title || record.name.replace(/\.[a-z0-9]+$/i, '')
  return (title || '未命名文献').trim()
}

function uniqueStrings(values: Array<string | undefined | null>): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const value = String(raw ?? '').trim()
    if (!value) continue
    const key = value.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(value)
  }
  return result
}

export function literatureKeywords(record: LibraryRecord): string[] {
  return uniqueStrings([
    ...(record.keywords ?? []),
    ...(record.metadata?.keywords ?? []),
    ...(record.metadata?.originalKeywords ?? []),
    ...(record.metadata?.databaseKeywords ?? []),
    ...(record.metadata?.aiKeywords ?? [])
  ])
}

export function literatureTags(record: LibraryRecord): string[] {
  return uniqueStrings([...(record.tags ?? []), ...(record.metadata?.tags ?? [])])
}

export function literatureAuthors(record: LibraryRecord): string[] {
  const authors: Array<string | undefined | null> = [...(record.metadata?.authors ?? [])]
  if (authors.length === 0 && isArticleRecord(record)) {
    // 文章没有结构化作者字段：从剪藏保存的「作者/公众号」文本里拆分。
    const raw = String(record.clipAuthor ?? '').trim()
    if (raw) {
      authors.push(...raw.split(/[,，、;；/|]|\s+and\s+/i).map((item) => item.replace(/^[\s:：·\-]+|[\s:：·\-]+$/g, '')))
    }
  }
  return uniqueStrings(authors)
}

function literatureYear(record: LibraryRecord): string {
  const meta = String(record.metadata?.year ?? '').trim()
  if (meta) return meta
  const raw = String(record.clipPublishedAt ?? '').trim()
  if (!raw) return ''
  const match = raw.match(/(?:19|20)\d{2}/)
  return match ? match[0] : ''
}

function literatureJournal(record: LibraryRecord, kind: RelationNodeKind): string {
  if (kind === 'article') {
    return String(record.clipSite || record.metadata?.journal || record.publicationTitle || '').trim()
  }
  return String(record.metadata?.journal || record.publicationTitle || '').trim()
}

export function toLiteratureNode(record: LibraryRecord): LiteratureNode {
  const kind: RelationNodeKind = isArticleRecord(record) ? 'article' : 'literature'
  return {
    id: record.id,
    kind,
    title: literatureTitle(record),
    authors: literatureAuthors(record),
    year: literatureYear(record),
    journal: literatureJournal(record, kind),
    doi: String(record.metadata?.doi || record.doi || '').trim(),
    keywords: literatureKeywords(record),
    tags: literatureTags(record),
    collections: (record.collections ?? []).map((item) => item.trim()).filter(Boolean),
    link: kind === 'article' ? String(record.link ?? '').trim() : '',
    record
  }
}

export function buildLiteratureNodes(records: LibraryRecord[]): LiteratureNode[] {
  return records.filter(isLiteratureGraphRecord).map(toLiteratureNode)
}

export function literatureMatchesQuery(node: LiteratureNode, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  return [
    node.kind === 'article' ? '文章' : '文献',
    node.title,
    node.authors.join(' '),
    node.year,
    node.journal,
    node.doi,
    node.link,
    node.keywords.join(' '),
    node.tags.join(' '),
    node.collections.join(' ')
  ]
    .join(' ')
    .toLowerCase()
    .includes(needle)
}

type TermEntry = { key: string; label: string; weight: number }

function nodeTerms(node: LiteratureNode): TermEntry[] {
  const entries: TermEntry[] = []
  const seen = new Set<string>()
  const add = (key: string, label: string, weight: number) => {
    if (seen.has(key)) return
    seen.add(key)
    entries.push({ key, label, weight })
  }
  for (const keyword of node.keywords) {
    add(`k:${keyword.toLowerCase()}`, `关键词：${keyword}`, 3)
  }
  // 标签与关键词共用词表命名空间，让「文章标签」也能与「文献关键词」连起来。
  for (const tag of node.tags) {
    add(`k:${tag.toLowerCase()}`, `标签：${tag}`, 2)
  }
  for (const author of node.authors) {
    add(`a:${author.toLowerCase()}`, `作者：${author}`, 2)
  }
  for (const collection of node.collections) {
    add(`c:${collection.toLowerCase()}`, `分类：${collection}`, 1.5)
  }
  if (node.journal) {
    add(
      `j:${node.journal.toLowerCase()}`,
      `${node.kind === 'article' ? '来源' : '期刊'}：${node.journal}`,
      1
    )
  }
  return entries
}

const MENTION_TEXT_LIMIT = 24000

function plainTextFromHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
}

/** 节点可被「提及」的正文文本：文章取正文 + 摘要 + AI 总结；文献取摘要与 AI 摘要。 */
function nodeMentionText(node: LiteratureNode): string {
  const record = node.record
  const parts: string[] =
    node.kind === 'article'
      ? [
          record.clipText ?? '',
          record.abstract ?? '',
          record.metadata?.abstract ?? '',
          record.metadata?.abstractZh ?? '',
          record.clipInterpretation ?? '',
          plainTextFromHtml(record.clipInterpretationHtml ?? ''),
          plainTextFromHtml(record.metadata?.abstractHtml ?? '')
        ]
      : [
          record.abstract ?? '',
          record.metadata?.abstract ?? '',
          record.metadata?.abstractZh ?? '',
          plainTextFromHtml(record.metadata?.abstractHtml ?? '')
        ]
  return parts
    .join('\n')
    .slice(0, MENTION_TEXT_LIMIT)
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function normalizeTitle(title: string): string {
  return title.toLowerCase().replace(/\s+/g, ' ').trim()
}

function normalizeDoi(doi: string): string {
  return doi
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '')
}

function shortTitle(title: string): string {
  return title.length > 22 ? `${title.slice(0, 21)}…` : title
}

/** 文本 sourceText（已小写归一）是否提及 target 的标题或 DOI。 */
function mentionHit(
  sourceText: string,
  source: LiteratureNode,
  target: LiteratureNode
): { label: string; weight: number } | null {
  if (!sourceText) return null
  const targetLabel = target.kind === 'article' ? '文章' : '文献'
  const prefix = source.kind === 'article' ? '正文提及' : '摘要提及'
  const titleNeedle = normalizeTitle(target.title)
  if (titleNeedle.length >= 8 && sourceText.includes(titleNeedle)) {
    return {
      label: `${prefix}${targetLabel}：${shortTitle(target.title)}`,
      weight: source.kind === 'article' ? 4 : 3
    }
  }
  const doiNeedle = normalizeDoi(target.doi)
  if (doiNeedle.length >= 8 && sourceText.includes(doiNeedle)) {
    return {
      label: `${prefix}${targetLabel} DOI：${target.doi}`,
      weight: source.kind === 'article' ? 4 : 3
    }
  }
  return null
}

function edgeKindOf(a: LiteratureNode, b: LiteratureNode): RelationEdgeKind {
  if (a.kind === 'article' && b.kind === 'article') return 'article'
  if (a.kind === 'literature' && b.kind === 'literature') return 'literature'
  return 'mixed'
}

/** 每个节点保留最强的最多 4 条关联，避免中心节点附近过度拥挤。 */
const MAX_EDGES_PER_NODE = 4

/** shared 展示上限（提及类依据优先展示）。 */
const MAX_SHARED_LABELS = 4

export function buildLiteratureEdges(nodes: LiteratureNode[]): LiteratureEdge[] {
  if (nodes.length < 2) return []
  const termLists = nodes.map((node) => nodeTerms(node))
  const texts = nodes.map((node) => nodeMentionText(node))
  const raw: LiteratureEdge[] = []
  for (let i = 0; i < nodes.length; i += 1) {
    for (let j = i + 1; j < nodes.length; j += 1) {
      const nodeA = nodes[i]
      const nodeB = nodes[j]
      let weight = 0
      const termShared: string[] = []
      const mentionShared: string[] = []

      const listA = termLists[i]
      const listB = termLists[j]
      if (listA.length > 0 && listB.length > 0) {
        const indexB = new Map(listB.map((entry) => [entry.key, entry]))
        for (const entry of listA) {
          const other = indexB.get(entry.key)
          if (!other) continue
          weight += entry.weight
          if (termShared.length < MAX_SHARED_LABELS) termShared.push(entry.label)
        }
      }

      // 正文相互提及：文章正文/摘要 -> 文献或其他文章；文献摘要 -> 文章。
      if (texts[i]) {
        const hit = mentionHit(texts[i], nodeA, nodeB)
        if (hit) {
          weight += hit.weight
          mentionShared.push(hit.label)
        }
      }
      if (texts[j]) {
        const hit = mentionHit(texts[j], nodeB, nodeA)
        if (hit) {
          weight += hit.weight
          mentionShared.push(hit.label)
        }
      }

      if (weight <= 0) continue
      const shared = [...mentionShared, ...termShared].slice(0, MAX_SHARED_LABELS)
      raw.push({
        a: nodeA.id,
        b: nodeB.id,
        weight,
        shared,
        kind: edgeKindOf(nodeA, nodeB)
      })
    }
  }
  raw.sort((x, y) => y.weight - x.weight || x.a.localeCompare(y.a) || x.b.localeCompare(y.b))
  const degree = new Map<string, number>()
  const kept: LiteratureEdge[] = []
  for (const edge of raw) {
    const countA = degree.get(edge.a) ?? 0
    const countB = degree.get(edge.b) ?? 0
    if (countA >= MAX_EDGES_PER_NODE && countB >= MAX_EDGES_PER_NODE) continue
    kept.push(edge)
    degree.set(edge.a, countA + 1)
    degree.set(edge.b, countB + 1)
  }
  return kept
}
