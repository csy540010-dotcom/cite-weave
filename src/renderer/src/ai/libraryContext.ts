/**
 * 文献库「记忆」上下文（纯函数，无 React / DOM / Electron 依赖）：
 * - buildLibraryIndexBlock：把用户文献库里的全部文献压成紧凑索引（标题/作者/年份/期刊/DOI，
 *   预算有余再补摘要节选），作为稳定前缀默认随提问附带，AI 无需用户重复上传就知道库里有什么；
 * - selectRelatedLibraryPapers：按当前提问从文献库中挑出相关度最高的几篇其他文献，附上摘要节选，
 *   让回答可以结合用户的其他文献（排在稳定前缀之后的可变尾部）。
 */

export type LibraryMemoryItem = {
  id: string
  title: string
  authors?: string[]
  year?: string
  venue?: string
  doi?: string
  abstract?: string
}

const TITLE_LIMIT = 120
const ABSTRACT_LIMIT = 120
const RELATED_ABSTRACT_LIMIT = 420
const INDEX_HEAD = '【文献库全部文献索引】'
const RELATED_HEAD = '【文献库中与当前问题相关的其他文献】'
const INDEX_NOTE =
  '（这是用户文献库中全部文献的索引：标题/作者/年份/期刊/DOI，预算允许时附摘要节选；回答涉及用户文献库或其他文献时以此为准，不要编造索引里不存在的文献）'
const RELATED_NOTE =
  '（来自用户文献库，按与当前提问的相关度挑选，仅附摘要节选；引用时请注明标题与作者/年份，未列出的细节不要编造，可用 search_library 进一步检索）'

function normalizeWhitespace(text: string): string {
  return (text || '').replace(/\s+/g, ' ').trim()
}

function clipText(text: string, limit: number): string {
  const value = normalizeWhitespace(text)
  if (value.length <= limit) return value
  return `${value.slice(0, Math.max(0, limit - 1))}…`
}

function cleanItems(items: readonly LibraryMemoryItem[] | undefined): LibraryMemoryItem[] {
  const seen = new Set<string>()
  const out: LibraryMemoryItem[] = []
  for (const raw of items || []) {
    if (!raw || typeof raw !== 'object') continue
    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    const title = normalizeWhitespace(typeof raw.title === 'string' ? raw.title : '')
    if (!id || !title || seen.has(id)) continue
    seen.add(id)
    out.push({
      id,
      title,
      ...(Array.isArray(raw.authors) && raw.authors.length > 0
        ? { authors: raw.authors.filter((name) => typeof name === 'string' && name.trim()) }
        : {}),
      ...(raw.year ? { year: String(raw.year) } : {}),
      ...(raw.venue ? { venue: normalizeWhitespace(String(raw.venue)) } : {}),
      ...(raw.doi ? { doi: String(raw.doi) } : {}),
      ...(raw.abstract && raw.abstract.trim()
        ? { abstract: normalizeWhitespace(String(raw.abstract)) }
        : {})
    })
  }
  // 按 id 稳定排序：文献库顺序变化（例如新导入）不会打乱既有条目的先后，降低前缀缓存失效
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return out
}

function authorLine(item: LibraryMemoryItem, limit = 3): string {
  const names = (item.authors || []).filter(Boolean)
  if (names.length === 0) return ''
  const shown = names.slice(0, limit).join(', ')
  return names.length > limit ? `${shown} 等` : shown
}

function metaLine(item: LibraryMemoryItem): string {
  return [authorLine(item), item.year || '', item.venue || '', item.doi ? `DOI ${item.doi}` : '']
    .filter(Boolean)
    .join(' · ')
}

/** 文献库全部文献索引；预算不足时优先保证标题行，摘要按条目顺序尽量补。 */
export function buildLibraryIndexBlock(
  items: readonly LibraryMemoryItem[] | undefined,
  options: { budget?: number; selectedId?: string } = {}
): string {
  const list = cleanItems(items)
  if (list.length === 0) return ''
  const budget = Number.isFinite(options.budget) && (options.budget as number) > 0
    ? Math.floor(options.budget as number)
    : 5000

  const header = `${INDEX_HEAD}（共 ${list.length} 篇）\n${INDEX_NOTE}\n`
  const titleLines: string[] = []
  const usedChars: number[] = []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    const selected = options.selectedId && options.selectedId === item.id ? '（当前选中）' : ''
    const summary = metaLine(item)
    titleLines.push(
      `- [${index + 1}]（id=${item.id}）${clipText(item.title, TITLE_LIMIT)}${selected}${summary ? ` — ${summary}` : ''}`
    )
    usedChars.push(titleLines[titleLines.length - 1].length + 1)
  }

  const totalTitleChars = usedChars.reduce((sum, value) => sum + value, 0)
  let body = ''
  let remaining = budget - header.length
  let included = 0
  if (totalTitleChars > remaining) {
    // 标题行都放不下：尽量多放标题，末尾注明省略数量
    // 预留 80 字符给末尾「其余 N 篇…」说明，同时保证整体不超预算
    for (let index = 0; index < titleLines.length; index += 1) {
      const cost = usedChars[index]
      if (cost + 80 > remaining) break
      body += `${titleLines[index]}\n`
      remaining -= cost
      included += 1
    }
    const omitted = list.length - included
    if (omitted > 0) body += `…（其余 ${omitted} 篇因上下文额度省略；可让用户缩小范围或用 search_library 检索）\n`
    return `${header}${body}`.trimEnd()
  }

  body = `${titleLines.join('\n')}\n`
  remaining -= totalTitleChars
  included = list.length

  // 预算有余：按顺序补摘要节选（每条带 id 便于对应）
  const abstractLines: string[] = []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (!item.abstract) continue
    const snippet = clipText(item.abstract, ABSTRACT_LIMIT)
    if (!snippet) continue
    const line = `  · ${item.title.slice(0, 24)}${item.title.length > 24 ? '…' : ''} 摘要：${snippet}`
    const cost = line.length + 1
    if (cost > remaining) break
    abstractLines.push(line)
    remaining -= cost
  }
  if (abstractLines.length > 0) {
    body += `\n【摘要节选（${abstractLines.length}/${included} 篇）】\n${abstractLines.join('\n')}`
  }
  return `${header}${body}`.trimEnd()
}

function queryTokens(query: string): string[] {
  const lower = (query || '').toLowerCase()
  const tokens = new Set<string>()
  for (const word of lower.match(/[a-z][a-z0-9-]{2,}/g) || []) {
    if (word.length >= 3) tokens.add(word)
  }
  for (const run of lower.match(/[\u3400-\u9fff]{2,}/g) || []) {
    if (run.length <= 4) tokens.add(run)
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2))
  }
  return [...tokens]
}

export type RelatedLibraryResult = {
  items: LibraryMemoryItem[]
  block: string
}

/** 从文献库中挑出与提问相关的其他文献（排除当前文献），附摘要节选。 */
export function selectRelatedLibraryPapers(
  items: readonly LibraryMemoryItem[] | undefined,
  query: string,
  options: { excludeId?: string; budget?: number; limit?: number } = {}
): RelatedLibraryResult {
  const list = cleanItems(items).filter((item) => !options.excludeId || item.id !== options.excludeId)
  if (list.length === 0) return { items: [], block: '' }
  const tokens = queryTokens(query)
  if (tokens.length === 0) return { items: [], block: '' }
  const limit = Math.max(1, Math.min(6, Math.floor(options.limit ?? 3)))
  const budget = Number.isFinite(options.budget) && (options.budget as number) > 0
    ? Math.floor(options.budget as number)
    : 2000

  const scored = list
    .map((item) => {
      const title = item.title.toLowerCase()
      const abstract = (item.abstract || '').toLowerCase()
      const meta = `${(item.authors || []).join(' ')} ${item.venue || ''} ${item.doi || ''}`.toLowerCase()
      let score = 0
      for (const token of tokens) {
        if (title.includes(token)) score += 4
        if (abstract.includes(token)) score += 1
        if (meta.includes(token)) score += 1
      }
      return { item, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || (a.item.id < b.item.id ? -1 : a.item.id > b.item.id ? 1 : 0))
    .slice(0, limit)

  if (scored.length === 0) return { items: [], block: '' }

  const picked: LibraryMemoryItem[] = []
  const lines: string[] = []
  let used = 0
  for (const { item } of scored) {
    const summary = metaLine(item)
    const abstractSnippet = item.abstract
      ? clipText(item.abstract, RELATED_ABSTRACT_LIMIT)
      : ''
    const entry = [
      `[${picked.length + 1}] ${clipText(item.title, TITLE_LIMIT)}（id=${item.id}）${summary ? ` — ${summary}` : ''}`,
      ...(abstractSnippet ? [`摘要：${abstractSnippet}`] : [])
    ].join('\n')
    if (picked.length > 0 && used + entry.length + 2 > budget) break
    picked.push(item)
    lines.push(entry)
    used += entry.length + 2
  }
  if (picked.length === 0) return { items: [], block: '' }
  const block = `${RELATED_HEAD}\n${RELATED_NOTE}\n${lines.join('\n\n')}`
  return { items: picked, block }
}
