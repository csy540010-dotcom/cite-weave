/**
 * AI助手论文上下文：把 PDF 按页文本按预算裁剪成提示词上下文。
 * 长论文按提问关键词（英文词 + 中文双字）给页打分，优先选相关页，
 * 并保留首页/次页；仍有预算时按等间隔补齐，尽量覆盖全文。
 */

import { AI_CONTEXT_BUDGETS, AI_EXTRA_CONTEXT_BUDGETS } from '../../../shared/aiTypes'

export type AiPaperInfo = {
  recordId: string
  /** paper：文献库 PDF 论文；article：文章库/剪藏文章（正文为抓取到的文本，无 PDF 页码）。 */
  kind?: 'paper' | 'article'
  title?: string
  authors?: string[]
  year?: string
  venue?: string
  abstract?: string
  doi?: string
}

export type ContextPage = { page: number; text: string }

/** 额外附加上下文：其他已打开的论文标签，或用户上传的本地文件。 */
export type AiExtraContext = {
  id: string
  kind: 'paper' | 'file'
  /** 展示给用户与模型引用的标签（如「文献 B：标题」「附件：notes.md」）。 */
  label: string
  /** 详细说明（如来源路径、页数）。 */
  detail?: string
  pages?: string[]
  /** 无分页文本时（如 Markdown/TXT、仅有 full.md 的 MinerU 结果）的整段文本。 */
  text?: string
}

/** 附加文献/文件的上下文预算（相对单篇论文较小，按附件数量均分）。 */
export const EXTRA_CONTEXT_BUDGET = AI_EXTRA_CONTEXT_BUDGETS.standard

/** 单次请求随系统提示词附带的论文正文字符上限（标准档；实际预算由 AI 面板「上下文档位」决定）。 */
export const PAPER_CONTEXT_BUDGET = AI_CONTEXT_BUDGETS.standard

function normalizePages(pages: string[]): string[] {
  return pages.map((page) => (typeof page === 'string' ? page.replace(/\r\n/g, '\n').trim() : ''))
}

function tokenizeQuery(query: string): string[] {
  const lower = (query || '').toLowerCase()
  const tokens = new Set<string>()
  for (const word of lower.match(/[a-z0-9][a-z0-9-]{1,}/g) || []) {
    if (word.length >= 3) tokens.add(word)
  }
  for (const run of lower.match(/[\u3400-\u9fff]{2,}/g) || []) {
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2))
    if (run.length <= 4) tokens.add(run)
  }
  return [...tokens]
}

export function selectContextPages(
  pages: string[],
  query: string,
  budget: number = PAPER_CONTEXT_BUDGET
): ContextPage[] {
  const normalized = normalizePages(pages)
  if (normalized.length === 0 || budget <= 0) return []
  const total = normalized.reduce((sum, text) => sum + text.length + 16, 0)
  if (total <= budget) {
    return normalized
      .map((text, index) => ({ page: index + 1, text }))
      .filter((entry) => entry.text.length > 0)
  }

  const chosen = new Map<number, string>()
  let used = 0
  const addPage = (index: number) => {
    if (chosen.has(index) || used >= budget) return
    const raw = normalized[index]
    if (!raw) return
    const remaining = budget - used
    const text = raw.length > remaining ? `${raw.slice(0, Math.max(0, remaining - 1))}…` : raw
    if (!text) return
    chosen.set(index, text)
    used += text.length + 16
  }

  // 标题 / 摘要 / 引言通常在首页与次页，始终优先纳入
  addPage(0)
  if (normalized.length > 1) addPage(1)

  const tokens = tokenizeQuery(query)
  const scores: Array<[number, number]> = []
  if (tokens.length > 0) {
    normalized.forEach((text, index) => {
      if (!text || chosen.has(index)) return
      const lower = text.toLowerCase()
      let score = 0
      for (const token of tokens) {
        if (lower.includes(token)) score += 1
      }
      if (score > 0) scores.push([index, score])
    })
  }
  scores.sort((a, b) => b[1] - a[1] || a[0] - b[0])
  for (const [index] of scores) addPage(index)

  // 仍有预算（或没有关键词命中）：按等间隔补齐，尽量覆盖全文而不是只读开头
  const remainingIndexes = normalized
    .map((_, index) => index)
    .filter((index) => !chosen.has(index) && normalized[index].length > 0)
  if (remainingIndexes.length > 0 && budget - used > 600) {
    const average =
      remainingIndexes.reduce((sum, index) => sum + normalized[index].length, 0) /
      remainingIndexes.length
    const slots = Math.max(1, Math.floor((budget - used) / Math.max(400, average + 16)))
    if (slots >= remainingIndexes.length) {
      remainingIndexes.forEach(addPage)
    } else {
      for (let slot = 0; slot < slots; slot += 1) {
        const position = Math.floor(((slot + 0.5) * remainingIndexes.length) / slots)
        addPage(remainingIndexes[Math.min(remainingIndexes.length - 1, position)])
      }
    }
  }

  return [...chosen.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([index, text]) => ({ page: index + 1, text }))
}

function buildExtraBlock(extra: AiExtraContext, query: string, budget: number): string {
  let body = ''
  if (extra.pages && extra.pages.length > 0) {
    const selected = selectContextPages(extra.pages, query, budget)
    body = selected.map((entry) => `[第 ${entry.page} 页]\n${entry.text}`).join('\n\n')
  } else if (extra.text && extra.text.trim()) {
    const value = extra.text.trim()
    body = value.length > budget ? `${value.slice(0, Math.max(0, budget - 1))}…` : value
  }
  if (!body) return ''
  const head = `【${extra.label}】${extra.detail ? `（${extra.detail}）` : ''}`
  const pageNote = extra.pages && extra.pages.length > 0 ? '\n（按页摘录，页号从 1 开始）' : ''
  return `${head}${pageNote}\n${body}`
}

/** 组装当前文献的元信息与正文块（阅读器与工作区共用）。 */
export function buildPaperReference(args: {
  paper: AiPaperInfo
  pages: string[]
  /** MinerU 解析得到的完整 Markdown（优先用于覆盖表格/公式，无分页时作为整篇正文）。 */
  mineruMarkdown?: string
  query: string
  budget?: number
}): { metaLines: string[]; contextBlock: string; hasPages: boolean; hasContent: boolean } {
  const { paper, pages, mineruMarkdown, query, budget = PAPER_CONTEXT_BUDGET } = args
  const meta: string[] = []
  if (paper.title) meta.push(`标题：${paper.title}`)
  if (paper.authors?.length) {
    const authors = paper.authors.slice(0, 12).join(', ')
    meta.push(`作者：${authors}${paper.authors.length > 12 ? ' 等' : ''}`)
  }
  if (paper.year) meta.push(`年份：${paper.year}`)
  if (paper.venue) meta.push(`来源：${paper.venue}`)
  if (paper.doi) meta.push(`DOI：${paper.doi}`)
  if (paper.abstract) meta.push(`摘要：${paper.abstract.trim()}`)

  const hasPages = pages.some((text) => text && text.trim())
  let contextBlock = ''
  if (hasPages && paper.kind === 'article') {
    const joined = pages
      .map((text) => (text || '').trim())
      .filter(Boolean)
      .join('\n\n')
    const clipped = joined.length > budget ? `${joined.slice(0, Math.max(0, budget - 1))}…` : joined
    contextBlock = `\n\n【文章正文】\n${clipped}`
  } else if (hasPages) {
    const contextPages = selectContextPages(pages, query, budget)
    contextBlock = `\n\n【论文正文】（按 PDF 页顺序摘录，页号从 1 开始；省略号表示该页被截断或未摘录）\n${contextPages
      .map((entry) => `[第 ${entry.page} 页]\n${entry.text}`)
      .join('\n\n')}`
  } else if (mineruMarkdown && mineruMarkdown.trim()) {
    const markdown = mineruMarkdown.trim()
    const clipped = markdown.length > budget ? `${markdown.slice(0, budget - 1)}…` : markdown
    contextBlock = `\n\n【论文正文（MinerU 解析 Markdown，未分页）】\n${clipped}`
  }
  return {
    metaLines: meta,
    contextBlock,
    hasPages,
    hasContent: Boolean(contextBlock)
  }
}

export function buildPaperSystemPrompt(args: {
  paper: AiPaperInfo
  pages: string[]
  /** MinerU 解析得到的完整 Markdown（优先用于覆盖表格/公式，无分页时作为整篇正文）。 */
  mineruMarkdown?: string
  /** 额外对比文献 / 附加文件。 */
  extras?: AiExtraContext[]
  query: string
  budget?: number
  /** 附加对比文献 / 上传文件的总字符预算（缺省为标准档）。 */
  extraBudget?: number
}): string {
  const {
    paper,
    pages,
    mineruMarkdown,
    extras = [],
    query,
    budget = PAPER_CONTEXT_BUDGET,
    extraBudget = EXTRA_CONTEXT_BUDGET
  } = args
  const { metaLines: meta, contextBlock } = buildPaperReference({
    paper,
    pages,
    ...(mineruMarkdown ? { mineruMarkdown } : {}),
    query,
    budget
  })

  const extraBlocks: string[] = []
  if (extras.length > 0) {
    const perExtra = Math.max(800, Math.floor(extraBudget / extras.length))
    for (const extra of extras) {
      const block = buildExtraBlock(extra, query, perExtra)
      if (block) extraBlocks.push(block)
    }
  }
  const extrasBlock =
    extraBlocks.length > 0
      ? `\n\n【对比文献与附加文件】（以下为额外上下文，不是当前论文正文）\n${extraBlocks.join('\n\n')}`
      : ''

  const rules = [
    '你是 CiteWeave 的 AI助手，当前正在阅读器中协助用户阅读、理解、解释和讨论打开的论文。',
    '回答要求：',
    '1. 使用与用户提问相同的语言回答（用户用中文提问就用中文，用英文提问就用英文）。',
    '2. 优先依据下方提供的论文原文与元信息回答，不要编造原文没有的数据、结论或文献；原文未提及或无法确定时请明确说明。',
    '3. 回答条理清晰、简洁准确，可使用 Markdown 小标题、列表与加粗。',
    '4. 引用当前论文具体内容时，在相应句子末尾标注页码，格式为 [p.页码]（例如 [p.3]；连续多页写作 [p.3-5]）。页码必须是 PDF 的实际页号（从 1 开始），不要使用「第3页」等其他格式。',
    '5. 若正文来自 MinerU 解析 Markdown 而没有页码，请用章节标题代替页码，不要编造 [p.N]。'
  ]
  if (extraBlocks.length > 0) {
    rules.push(
      '6. 用户附加了其他论文或文件：需要对比或引用它们时，请使用其方括号标签（如「文献 B」或文件名）并在其后标注页码，例如「文献 B [p.2]」；当前论文仍使用 [p.N]。'
    )
  }

  return [
    ...rules,
    '',
    `【当前论文】\n${meta.length > 0 ? meta.join('\n') : '（无元信息）'}${contextBlock}${extrasBlock}`
  ].join('\n')
}
