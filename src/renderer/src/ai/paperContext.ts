/**
 * AI助手论文上下文：把 PDF 按页文本按预算裁剪成提示词上下文（省额度 + 可缓存）。
 *
 * 省额度关键：系统提示词的「稳定主体」完全不依赖用户提问（固定顺序摘录 + 等间隔补齐），
 * 同一篇论文连续提问时这段前缀逐字节不变，模型端自动前缀缓存（OpenAI / DeepSeek / Codex）可命中；
 * 与提问相关的补充页只作为「可变尾部」追加在稳定主体之后，且不重复稳定主体里已有的页。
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

/**
 * 可变尾部「本问题相关补充页」的最大字符预算。
 * 稳定主体已占用主要预算，尾部只做少量补充，避免把随提问变化的文本插到稳定前缀中间。
 */
export const VARIABLE_PAGE_BUDGET = 2000

/** 可变尾部块的开头说明（导出便于单测断言尾部位置）。 */
export const SUPPLEMENT_BLOCK_HEAD =
  '【本问题可能相关的补充页】（以下页面不在上方正文摘录中，按与当前提问的相关度挑选，不是全文；页号从 1 开始）'

/**
 * 把文档正文总预算拆成「稳定主体 + 可变尾部」：
 * 尾部最多占 1/4 且不超过 VARIABLE_PAGE_BUDGET，其余留给与提问无关的稳定主体。
 */
export function splitContextBudget(budget: number): {
  stableBudget: number
  variableBudget: number
} {
  if (!Number.isFinite(budget) || budget <= 0) return { stableBudget: 0, variableBudget: 0 }
  const total = Math.floor(budget)
  const variableBudget = Math.min(VARIABLE_PAGE_BUDGET, Math.floor(total / 4))
  return { stableBudget: total - variableBudget, variableBudget }
}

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

/**
 * 按预算选页。
 * - query 为空串时结果与提问无关（首页 + 次页 + 等间隔补齐），同一输入的输出完全确定 —— 用作稳定主体；
 * - query 非空时按关键词给页打分优先选相关页（保留旧行为）。
 */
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
  const addPage = (index: number): void => {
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

/**
 * 只挑「与提问相关、且不在稳定主体里」的页（可变尾部用）：
 * 按关键词命中数降序、页号升序，受 budget 限制；结果按页号升序返回，保证同一输入输出确定。
 */
export function selectRelatedPages(
  pages: string[],
  query: string,
  budget: number,
  excludePages: Iterable<number> = []
): ContextPage[] {
  const normalized = normalizePages(pages)
  if (normalized.length === 0 || budget <= 0) return []
  const tokens = tokenizeQuery(query)
  if (tokens.length === 0) return []
  const excluded = new Set<number>(excludePages)

  const scores: Array<[number, number]> = []
  normalized.forEach((text, index) => {
    const page = index + 1
    if (!text || excluded.has(page)) return
    const lower = text.toLowerCase()
    let score = 0
    for (const token of tokens) {
      if (lower.includes(token)) score += 1
    }
    if (score > 0) scores.push([page, score])
  })
  scores.sort((a, b) => b[1] - a[1] || a[0] - b[0])

  const picked: ContextPage[] = []
  let used = 0
  for (const [page] of scores) {
    const remaining = budget - used
    if (remaining < 80) break
    const raw = normalized[page - 1]
    if (!raw) continue
    const text = raw.length > remaining ? `${raw.slice(0, Math.max(0, remaining - 1))}…` : raw
    if (!text) continue
    picked.push({ page, text })
    used += text.length + 16
  }
  return picked.sort((a, b) => a.page - b.page)
}

function formatPages(entries: ContextPage[]): string {
  return entries.map((entry) => `[第 ${entry.page} 页]\n${entry.text}`).join('\n\n')
}

export function buildExtraBlock(extra: AiExtraContext, query: string, budget: number): string {
  let body = ''
  if (extra.pages && extra.pages.length > 0) {
    const selected = selectContextPages(extra.pages, query, budget)
    body = formatPages(selected)
  } else if (extra.text && extra.text.trim()) {
    const value = extra.text.trim()
    body = value.length > budget ? `${value.slice(0, Math.max(0, budget - 1))}…` : value
  }
  if (!body) return ''
  const head = `【${extra.label}】${extra.detail ? `（${extra.detail}）` : ''}`
  const pageNote = extra.pages && extra.pages.length > 0 ? '\n（按页摘录，页号从 1 开始）' : ''
  return `${head}${pageNote}\n${body}`
}

export type PaperReference = {
  metaLines: string[]
  /** 稳定正文块：只依赖论文本身（页文本 / MinerU Markdown）与档位预算，与 query 无关。 */
  contextBlock: string
  /** 可变尾部：与本次提问相关的补充页（不在稳定正文里的页）；无则为空串。 */
  supplementBlock: string
  hasPages: boolean
  hasContent: boolean
}

/** 组装当前文献的元信息与正文块（阅读器与工作区共用）：稳定主体 + 可变尾部两段式。 */
export function buildPaperReference(args: {
  paper: AiPaperInfo
  pages: string[]
  /** MinerU 解析得到的完整 Markdown（优先用于覆盖表格/公式，无分页时作为整篇正文）。 */
  mineruMarkdown?: string
  query: string
  budget?: number
}): PaperReference {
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

  const { stableBudget, variableBudget } = splitContextBudget(budget)
  // 文章 / MinerU Markdown 只有稳定正文、没有可变尾部，直接用满整份预算
  const fullBudget = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : 0
  const hasPages = pages.some((text) => text && text.trim())
  let contextBlock = ''
  let supplementBlock = ''
  if (hasPages && paper.kind === 'article') {
    const joined = pages
      .map((text) => (text || '').trim())
      .filter(Boolean)
      .join('\n\n')
    const clipped =
      fullBudget <= 0
        ? ''
        : joined.length > fullBudget
          ? `${joined.slice(0, Math.max(0, fullBudget - 1))}…`
          : joined
    if (clipped) contextBlock = `\n\n【文章正文】\n${clipped}`
  } else if (hasPages) {
    // 稳定主体：固定选页（首页 + 次页 + 等间隔补齐），与提问无关
    const stablePages = selectContextPages(pages, '', stableBudget)
    if (stablePages.length > 0) {
      contextBlock = `\n\n【论文正文】（按 PDF 页顺序摘录，页号从 1 开始；省略号表示该页被截断或未摘录）\n${formatPages(stablePages)}`
      // 可变尾部：本问题相关、且不在稳定正文里的补充页，附在稳定正文之后
      if (variableBudget > 0 && (query || '').trim()) {
        const related = selectRelatedPages(
          pages,
          query,
          variableBudget,
          stablePages.map((entry) => entry.page)
        )
        if (related.length > 0) {
          supplementBlock = `${SUPPLEMENT_BLOCK_HEAD}\n${formatPages(related)}`
        }
      }
    }
  } else if (mineruMarkdown && mineruMarkdown.trim()) {
    const markdown = mineruMarkdown.trim()
    const clipped =
      fullBudget <= 0
        ? ''
        : markdown.length > fullBudget
          ? `${markdown.slice(0, Math.max(0, fullBudget - 1))}…`
          : markdown
    if (clipped) contextBlock = `\n\n【论文正文（MinerU 解析 Markdown，未分页）】\n${clipped}`
  }
  return {
    metaLines: meta,
    contextBlock,
    supplementBlock,
    hasPages,
    hasContent: Boolean(contextBlock || supplementBlock)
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
  const {
    metaLines: meta,
    contextBlock,
    supplementBlock
  } = buildPaperReference({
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
      ? `【对比文献与附加文件】（以下为额外上下文，不是当前论文正文）\n${extraBlocks.join('\n\n')}`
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

  // 稳定前缀：规则 + 【当前论文】元信息 + 稳定正文（与 query 无关，连续提问可命中前缀缓存）
  const stablePrompt = [
    ...rules,
    '',
    `【当前论文】\n${meta.length > 0 ? meta.join('\n') : '（无元信息）'}${contextBlock}`
  ].join('\n')

  // 可变尾部：本问题相关补充页 → 附加对比文献 / 文件（按 query 选页时同样是可变的）
  const tailBlocks: string[] = []
  if (supplementBlock) tailBlocks.push(supplementBlock)
  if (extrasBlock) tailBlocks.push(extrasBlock)
  return tailBlocks.length > 0 ? `${stablePrompt}\n\n${tailBlocks.join('\n\n')}` : stablePrompt
}
