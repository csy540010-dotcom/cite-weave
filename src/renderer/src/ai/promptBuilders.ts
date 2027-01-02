/**
 * AI 助手的提示词拼装（纯函数，无 React / DOM / Electron 依赖，可直接单测）。
 *
 * 省额度约定：
 * - 系统提示词只放「稳定内容」：规则 + 文献元信息 + 与提问无关的稳定正文 + 文献库全部文献索引 +
 *   用户自定义提示词，同一篇文献连续提问时逐字节不变，模型端前缀缓存才能命中；
 * - 随提问变化的补充页、相关文献、检索结果、图表说明等都放到「可变尾部」，
 *   由面板放在本轮用户消息里（Codex 复用线程时只发增量），不打断稳定前缀；
 * - 问候 / 通用问答走轻量提示词（buildLightSystemPrompt），只带摘要走 buildBriefSystemPrompt。
 */
import {
  buildExtraBlock,
  buildPaperReference,
  type AiExtraContext,
  type AiPaperInfo
} from './paperContext'

export type PromptParts = {
  /** 稳定前缀：同一文献与文献库下逐字节不变。 */
  system: string
  /** 可变尾部：随本轮提问变化（可为空串）。 */
  volatile: string
}

export type WorkspacePromptArgs = {
  paper: AiPaperInfo
  pages: string[]
  mineruMarkdown?: string
  query: string
  literatureBlock?: string
  libraryCount?: number
  /** 当前文献正文随提示词附带的字符预算（由 AI 面板「上下文档位」决定）。 */
  budget?: number
  /** 文献库全部文献索引（稳定内容，放在论文正文之后）。 */
  libraryIndex?: string
  /** 文献库中与当前问题相关的其他文献摘要（可变尾部）。 */
  relatedLibraryBlock?: string
}

function buildWorkspaceRules(args: {
  paper: AiPaperInfo
  hasPaperContent: boolean
  hasSelectedPaper: boolean
  literatureBlock?: string
  libraryCount: number
  hasLibraryIndex: boolean
}): string[] {
  const { paper, hasPaperContent, hasSelectedPaper, literatureBlock, libraryCount, hasLibraryIndex } =
    args
  const isArticle = paper.kind === 'article'
  const subject = isArticle ? '文章' : '文献'
  const lines = [
    `你是 CiteWeave 的 AI助手，负责协助用户管理整个文献工作区，并基于用户当前选中的${subject}回答问题。`,
    '你可以用工具查看、创建、修改、删除笔记与思维导图，生成笔记模板并等待用户确认加入模板库，也可以检索本地文献库与联网查找学术文献。',
    '回答要求：',
    '1. 使用与用户提问相同的语言回答。',
    '2. 管理笔记前先用 get_notes 查看现有节点与层级；写入类操作要等用户批准。',
    '3. 生成模板时调用 generate_note_template，不要声称已经保存；由用户点击「加入笔记模板」确认。',
    '4. 不确定或没有工具支持的操作要如实说明，不要编造已执行的动作。'
  ]
  if (hasPaperContent) {
    if (isArticle) {
      lines.push(
        '5. 下方「当前选中的文章」就是用户此刻在文章库中选中的文章（网页、公众号或视频笔记剪藏）。用户的「这篇文章 / 当前文章 / 本文」都指它；正文已在下方给出时，直接依据正文回答，绝对不要要求用户再提供链接或全文。',
        '6. 引用文章具体内容时可直接概括或引用原句；文章没有 PDF 页码，不要编造页码。',
        '7. 只有下方确实没有给出正文时，才可以说明只能依据摘要/元信息回答。'
      )
    } else {
      lines.push(
        '5. 下方「当前选中的文献」就是用户此刻在文献库中选中的论文。用户的「这篇论文 / 当前文献 / 本文」都指它；正文已在下方给出时，直接依据正文回答，绝对不要要求用户再上传 PDF 或提供全文链接。',
        '6. 引用当前选中文献的具体内容时，在句末标注页码，格式为 [p.页码]（如 [p.3]；多页写作 [p.3-5]），页码是 PDF 实际页号（从 1 开始）。没有分页文本时用章节标题，不要编造页码。',
        '7. 只有下方确实没有给出正文（例如该文献没有 PDF 附件）时，才可以说明只能依据摘要/元信息回答，并建议用户上传附件。'
      )
    }
  } else if (hasSelectedPaper) {
    lines.push(
      isArticle
        ? '5. 用户当前选中了一篇文章，但尚未读取到它的正文或摘要。回答时请基于已有工具或诚实说明缺少哪些信息，不要编造该文章内容。'
        : '5. 用户当前选中了一篇文献，但尚未读取到它的正文或摘要。回答时请基于已有工具或诚实说明缺少哪些信息，不要编造该论文内容。'
    )
  } else {
    lines.push(
      '5. 当前没有选中任何文献；不要假设已经读过某篇论文。若用户要讨论某篇具体论文，请提示先在文献库中选中它，或使用联网找文献检索。'
    )
  }
  let ruleNo = 6
  if (hasLibraryIndex) {
    lines.push(
      `${ruleNo}. 下方附有用户文献库全部文献的索引（标题、作者、年份、期刊、DOI，部分含摘要节选）。用户问及自己的文献库、其他文献或需要结合其它文献时，优先依据该索引回答；索引没有的细节不要编造，可用 search_library 工具进一步检索。引用文献库中的其他文献时请注明标题与作者/年份。`
    )
    ruleNo += 1
  }
  if (literatureBlock) {
    lines.push(
      `${ruleNo}. 下方附有本次检索到的文献候选（本地库与在线公开数据库：OpenAlex、Semantic Scholar、Europe PMC、Crossref、DOAJ、arXiv）。推荐或讨论这些候选时请给出标题、作者、年份、期刊/DOI 等实际字段，并说明来源（本地文献库或卡片标注的来源）；摘要是公开数据库提供的，不要凭空补充；也不要声称已经把它们加入文献库或下载了 PDF。标注「顶刊」的候选属于 Nature / Science / Cell 等顶级期刊系列或计算机顶会，顶刊标记后带学科（如「医学顶刊」「计算机顶刊」）时优先推荐同方向候选；用户想要顶刊/顶会时优先推荐。`
    )
  }
  lines.push(
    `文献库中共有 ${libraryCount} 篇文献；需要查找本地文献时优先使用 search_library，需要找新论文时使用 search_literature。`
  )
  return lines
}

/**
 * 工作区提示词拆成「稳定前缀 + 可变尾部」：
 * system = 规则 + 选中文献元信息/稳定正文 + 文献库索引；
 * volatile = 本问题相关补充页 + 相关其他文献 + 本次检索到的文献候选。
 */
export function buildWorkspacePromptParts(args: WorkspacePromptArgs): PromptParts {
  const {
    paper,
    pages,
    mineruMarkdown,
    query,
    literatureBlock,
    libraryCount = 0,
    budget,
    libraryIndex,
    relatedLibraryBlock
  } = args
  const hasSelectedPaper = Boolean(paper.recordId && paper.recordId !== 'workspace')
  const subject = paper.kind === 'article' ? '文章' : '文献'
  const referenceArgs: Parameters<typeof buildPaperReference>[0] = {
    paper,
    pages,
    query
  }
  if (mineruMarkdown) referenceArgs.mineruMarkdown = mineruMarkdown
  if (budget) referenceArgs.budget = budget
  const reference = hasSelectedPaper ? buildPaperReference(referenceArgs) : null
  const hasPaperContent = Boolean(
    reference && (reference.metaLines.length > 0 || reference.hasContent)
  )
  const lines = buildWorkspaceRules({
    paper,
    hasPaperContent,
    hasSelectedPaper,
    ...(literatureBlock ? { literatureBlock } : {}),
    libraryCount,
    hasLibraryIndex: Boolean(libraryIndex)
  })

  const systemBlocks: string[] = [lines.join('\n')]
  if (hasPaperContent && reference) {
    systemBlocks.push(
      `【当前选中的${subject}】\n${reference.metaLines.length > 0 ? reference.metaLines.join('\n') : '（无元信息）'}${reference.contextBlock}`
    )
  }
  if (libraryIndex) systemBlocks.push(libraryIndex)

  const volatileBlocks: string[] = []
  if (reference?.supplementBlock) volatileBlocks.push(reference.supplementBlock)
  if (relatedLibraryBlock) volatileBlocks.push(relatedLibraryBlock)
  if (literatureBlock) volatileBlocks.push(literatureBlock)

  return { system: systemBlocks.join('\n\n'), volatile: volatileBlocks.join('\n\n') }
}

/** 工作区模式系统提示词（保持旧接口：稳定前缀 + 可变尾部拼接）。 */
export function buildWorkspaceSystemPrompt(args: WorkspacePromptArgs): string {
  const parts = buildWorkspacePromptParts(args)
  return parts.volatile ? `${parts.system}\n\n${parts.volatile}` : parts.system
}

export type PaperPromptArgs = {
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
  /** 文献库全部文献索引（稳定前缀）。 */
  libraryIndex?: string
  /** 文献库中与当前问题相关的其他文献摘要（可变尾部）。 */
  relatedLibraryBlock?: string
}

function buildPaperRules(args: { extraCount: number; hasLibraryIndex: boolean }): string[] {
  const rules = [
    '你是 CiteWeave 的 AI助手，当前正在阅读器中协助用户阅读、理解、解释和讨论打开的论文。',
    '回答要求：',
    '1. 使用与用户提问相同的语言回答（用户用中文提问就用中文，用英文提问就用英文）。',
    '2. 优先依据下方提供的论文原文与元信息回答，不要编造原文没有的数据、结论或文献；原文未提及或无法确定时请明确说明。',
    '3. 回答条理清晰、简洁准确，可使用 Markdown 小标题、列表与加粗。',
    '4. 引用当前论文具体内容时，在相应句子末尾标注页码，格式为 [p.页码]（例如 [p.3]；连续多页写作 [p.3-5]）。页码必须是 PDF 的实际页号（从 1 开始），不要使用「第3页」等其他格式。',
    '5. 若正文来自 MinerU 解析 Markdown 而没有页码，请用章节标题代替页码，不要编造 [p.N]。'
  ]
  let ruleNo = 6
  if (args.extraCount > 0) {
    rules.push(
      `${ruleNo}. 用户附加了其他论文或文件：需要对比或引用它们时，请使用其方括号标签（如「文献 B」或文件名）并在其后标注页码，例如「文献 B [p.2]」；当前论文仍使用 [p.N]。`
    )
    ruleNo += 1
  }
  if (args.hasLibraryIndex) {
    rules.push(
      `${ruleNo}. 下方附有用户文献库全部文献的索引（标题、作者、年份、期刊、DOI，部分含摘要节选）。用户问及自己的文献库、其他文献，或需要结合其他文献来讨论当前论文时，优先依据该索引回答；需要更完整的条目时可用 search_library 工具检索。索引/摘要里没有的内容不要编造，引用其他文献时请注明标题与作者/年份。`
    )
  }
  return rules
}

/**
 * 阅读器提示词拆成「稳定前缀 + 可变尾部」：
 * system = 规则 + 【当前论文】元信息 + 稳定正文 + 文献库索引；
 * volatile = 本问题相关补充页 + 附加对比文献/文件（按提问选页）+ 相关其他文献摘要。
 */
export function buildPaperPromptParts(args: PaperPromptArgs): PromptParts {
  const {
    paper,
    pages,
    mineruMarkdown,
    extras = [],
    query,
    budget,
    extraBudget,
    libraryIndex,
    relatedLibraryBlock
  } = args
  const referenceArgs: Parameters<typeof buildPaperReference>[0] = {
    paper,
    pages,
    query
  }
  if (mineruMarkdown) referenceArgs.mineruMarkdown = mineruMarkdown
  if (budget !== undefined) referenceArgs.budget = budget
  const { metaLines: meta, contextBlock, supplementBlock } = buildPaperReference(referenceArgs)

  const extraBlocks: string[] = []
  if (extras.length > 0) {
    const perExtra = Math.max(800, Math.floor((extraBudget ?? 6000) / Math.max(1, extras.length)))
    for (const extra of extras) {
      const block = buildExtraBlock(extra, query, perExtra)
      if (block) extraBlocks.push(block)
    }
  }
  const extrasBlock =
    extraBlocks.length > 0
      ? `【对比文献与附加文件】（以下为额外上下文，不是当前论文正文）\n${extraBlocks.join('\n\n')}`
      : ''

  const rules = buildPaperRules({
    extraCount: extraBlocks.length,
    hasLibraryIndex: Boolean(libraryIndex)
  })

  const systemBlocks = [
    rules.join('\n'),
    `【当前论文】\n${meta.length > 0 ? meta.join('\n') : '（无元信息）'}${contextBlock}`
  ]
  if (libraryIndex) systemBlocks.push(libraryIndex)

  const volatileBlocks: string[] = []
  if (supplementBlock) volatileBlocks.push(supplementBlock)
  if (extrasBlock) volatileBlocks.push(extrasBlock)
  if (relatedLibraryBlock) volatileBlocks.push(relatedLibraryBlock)

  return { system: systemBlocks.join('\n\n'), volatile: volatileBlocks.join('\n\n') }
}

/** 阅读器系统提示词（保持旧接口：稳定前缀 + 可变尾部拼接）。 */
export function buildPaperSystemPrompt(args: PaperPromptArgs): string {
  const parts = buildPaperPromptParts(args)
  return parts.volatile ? `${parts.system}\n\n${parts.volatile}` : parts.system
}

/** 轻量系统提示词：通用问答 / 问候，不带任何文献正文与文献库内容。 */
export function buildLightSystemPrompt(args: { workspaceMode?: boolean } = {}): string {
  const lines = [
    '你是 CiteWeave 的 AI助手。',
    '本轮按「通用问答」处理：为节省额度，没有附带任何文献正文、文献库索引或检索结果。',
    '回答要求：',
    '1. 使用与用户提问相同的语言回答，简洁准确。',
    '2. 不要假设已经读过用户的任何文献，也不要编造文献内容或页码。',
    '3. 如果问题实际需要结合用户的某篇文献或文献库，请直接回答能回答的部分，并提示用户可以直接就那篇文献提问（涉及文献的问题会自动附带对应上下文）。'
  ]
  if (args.workspaceMode) {
    lines.push('4. 你仍然可以管理笔记与模板；需要检索文献或联网找文献时可调用相应工具。')
  }
  return lines.join('\n')
}

/** 精简系统提示词：只带当前文献的元信息与摘要（不附正文），用于通用知识类问题。 */
export function buildBriefSystemPrompt(args: {
  paper: AiPaperInfo
  workspaceMode?: boolean
  libraryCount?: number
}): string {
  const { paper, workspaceMode, libraryCount = 0 } = args
  const hasSelectedPaper = Boolean(paper.recordId && paper.recordId !== 'workspace')
  if (!hasSelectedPaper) {
    return buildLightSystemPrompt({ ...(workspaceMode ? { workspaceMode: true } : {}) })
  }
  const isArticle = paper.kind === 'article'
  const subject = isArticle ? '文章' : '文献'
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
  const lines = [
    `你是 CiteWeave 的 AI助手，当前正在协助用户阅读${subject}。`,
    '本轮为节省额度只附带当前选中文献的元信息与摘要，没有附带正文、页码或文献库索引。',
    '回答要求：',
    '1. 使用与用户提问相同的语言回答，简洁准确。',
    '2. 通用知识类问题直接回答，不必强行联系这篇文献；不要编造该文献正文里的数据、页码或结论。',
    `3. 如果用户实际想讨论这篇${subject}的正文细节，请说明本轮未读取正文，并请用户直接针对该${subject}提问（例如「这篇论文的方法是什么」「第 3 页写了什么」），下一轮会自动附带正文。`,
    '',
    `【当前选中的${subject}】（仅元信息与摘要）\n${meta.length > 0 ? meta.join('\n') : '（无元信息）'}`
  ]
  if (workspaceMode && libraryCount > 0) {
    lines.push(`文献库中共有 ${libraryCount} 篇文献；需要时可用 search_library 工具检索。`)
  }
  return lines.join('\n')
}
