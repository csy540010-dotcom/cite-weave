/**
 * Agent 工具协议（渲染端实现）：
 * - 提示词约定：需要调用工具时，模型只输出
 *   <tool_call>{"name":"工具名","arguments":{...}}</tool_call>
 *   渲染端解析后执行工具，并把结果作为观察再次发给模型，直到给出最终回答（最多 2 轮）。
 * - 读工具自动执行；写工具（write_note）由界面先请求用户批准。
 * - 工具结果回传前截断，避免撑爆上下文。
 */
import type { AiExtraContext } from './paperContext'
import type { AiLiteratureCandidate } from '../../../shared/aiTypes'
import { TOP_FIELD_ORDER, TOP_FIELD_LABELS } from '../../../shared/topFields'
import { BUILTIN_SKILLS, describeSkills, findSkill } from './skills'
import {
  applyReaderNoteTemplate,
  buildNotesFromOutline,
  deleteReaderNote,
  loadReaderNotes,
  replaceReaderNotes,
  updateReaderNote,
  type ReaderNote,
  type ReaderNoteOutlineInput
} from '../reading/readerNotes'
import { findAvailableTemplate, loadAllTemplates } from '../reading/noteTemplates'
import type { ReaderNoteTemplateNode } from '../reading/readerNotes'
import { markdownToPlainText, normalizeOutlineNodes } from '../reading/outlineOrganizer'

/** Agent 工具调用最大轮次（原 4 轮；每多一轮都要重发整段系统提示词与历史，2 轮已足够绝大多数找文献/写笔记场景）。 */
export const AGENT_MAX_ROUNDS = 2

export type AgentToolCall = { name: string; arguments: Record<string, unknown> }

export type AgentToolDef = {
  name: string
  label: string
  kind: 'read' | 'write' | 'propose'
  description: string
  args: string
  /** JSON Schema（Codex 原生 dynamicTools 使用） */
  inputSchema: Record<string, unknown>
}

const schemaObject = (
  properties: Record<string, unknown>,
  required: string[] = []
): Record<string, unknown> => ({
  type: 'object',
  properties,
  ...(required.length > 0 ? { required } : {})
})

const schemaString = (description: string): Record<string, unknown> => ({
  type: 'string',
  description
})

const schemaInteger = (description: string): Record<string, unknown> => ({
  type: 'integer',
  description
})

const schemaOutlineNodes = (description: string): Record<string, unknown> => ({
  type: 'array',
  description,
  items: {
    type: 'object',
    properties: {
      text: { type: 'string', description: '节点文本' },
      page: { type: 'integer', description: '关联页码' },
      quote: { type: 'string', description: '引用原文' },
      children: { type: 'array', items: { type: 'object' }, description: '子节点（递归嵌套）' }
    },
    required: ['text']
  }
})

const schemaMode: Record<string, unknown> = {
  type: 'string',
  enum: ['append', 'replace'],
  description: 'append 追加（默认）或 replace 替换现有内容'
}

export const AGENT_TOOLS: AgentToolDef[] = [
  {
    name: 'search_paper',
    label: '检索论文',
    kind: 'read',
    description: '在当前论文与附加文献中按关键词检索，返回命中的页码与片段',
    args: '{"query": string}',
    inputSchema: schemaObject({ query: schemaString('检索关键词') }, ['query'])
  },
  {
    name: 'read_pages',
    label: '读取页面',
    kind: 'read',
    description: '按页码读取当前论文的正文（一次最多 4 页）',
    args: '{"pages": number[]}',
    inputSchema: schemaObject(
      {
        pages: {
          type: 'array',
          items: { type: 'integer', minimum: 1 },
          description: '页码列表，从 1 开始，一次最多 4 页'
        }
      },
      ['pages']
    )
  },
  {
    name: 'list_papers',
    label: '列出文献',
    kind: 'read',
    description: '列出当前论文与已附加的对比文献/文件',
    args: '{}',
    inputSchema: schemaObject({})
  },
  {
    name: 'read_attachment',
    label: '读取附件',
    kind: 'read',
    description: '读取某个附加文献/文件的正文摘录',
    args: '{"id": string, "pages"?: number[]}',
    inputSchema: schemaObject(
      {
        id: schemaString('附件 id，可通过 list_papers 获取'),
        pages: { type: 'array', items: { type: 'integer', minimum: 1 }, description: '可选页码' }
      },
      ['id']
    )
  },
  {
    name: 'get_notes',
    label: '查看笔记',
    kind: 'read',
    description: '查看当前论文已有的阅读笔记与思维导图层级（含节点 id）',
    args: '{}',
    inputSchema: schemaObject({})
  },
  {
    name: 'list_note_templates',
    label: '查看笔记模板',
    kind: 'read',
    description: '列出可用的阅读笔记 / 思维导图模板',
    args: '{}',
    inputSchema: schemaObject({})
  },
  {
    name: 'search_library',
    label: '检索文献库',
    kind: 'read',
    description: '在用户本地文献库中按关键词检索标题、作者、期刊、摘要与 DOI，返回匹配条目',
    args: '{"query": string}',
    inputSchema: schemaObject({ query: schemaString('检索关键词，可用中文或英文') }, ['query'])
  },
  {
    name: 'search_literature',
    label: '联网找文献',
    kind: 'read',
    description:
      '联网检索公开学术文献（OpenAlex / Semantic Scholar / Europe PMC / Crossref / DOAJ / arXiv 多源合并去重），返回候选标题、作者、年份、期刊、DOI、被引与摘要；设 topJournals=true 时只保留顶刊/顶会（按学科细分：综合、医学、生命科学、化学、物理、材料、计算机、经管、数学、地学；可用 field 限定学科）；不会自动下载或加入文献库',
    args: '{"query": string, "limit"?: number, "topJournals"?: boolean, "field"?: string}',
    inputSchema: schemaObject(
      {
        query: schemaString('检索词（只写主题词，不要写“顶刊”“Nature 上”等修饰）；中文主题会自动转成英文检索式'),
        limit: { type: 'integer', minimum: 1, maximum: 12, description: '返回条数，默认 6' },
        topJournals: {
          type: 'boolean',
          description: '用户要求找顶刊 / 顶级期刊 / 顶会 / 某学科顶刊 / CNS 时传 true，只返回对应顶刊顶会论文'
        },
        field: {
          type: 'string',
          enum: TOP_FIELD_ORDER,
          description:
            '限定学科（仅 topJournals=true 时有意义）：general 综合、medicine 医学、life 生命科学、chemistry 化学、physics 物理、materials 材料、computer 计算机（含顶会）、economics 经管、mathematics 数学、geoscience 地学；用户未限定学科时不要传'
        }
      },
      ['query']
    )
  },
  {
    name: 'load_skill',
    label: '加载技能',
    kind: 'read',
    description: '按名称加载完整技能指引',
    args: '{"name": string}',
    inputSchema: schemaObject({ name: schemaString('技能名称') }, ['name'])
  },
  {
    name: 'write_note',
    label: '写入笔记',
    kind: 'write',
    description: '向当前论文的阅读笔记追加一条笔记，可用 parentId 指定父节点（需用户批准）',
    args: '{"text": string, "page"?: number, "quote"?: string, "parentId"?: string | null}',
    inputSchema: schemaObject(
      {
        text: schemaString('笔记内容'),
        page: schemaInteger('页码'),
        quote: schemaString('引用原文'),
        parentId: {
          type: ['string', 'null'],
          description: '父节点 id；省略或 null 表示顶层'
        }
      },
      ['text']
    )
  },
  {
    name: 'create_note_outline',
    label: '创建笔记大纲',
    kind: 'write',
    description:
      '创建或重整笔记大纲与思维导图结构（嵌套 nodes；mode=replace 时替换现有全部笔记，append 时追加；需用户批准）',
    args:
      '{"nodes": [{"text": string, "page"?: number, "quote"?: string, "children"?: [...]}], "mode"?: "append" | "replace"}',
    inputSchema: schemaObject(
      {
        nodes: schemaOutlineNodes('大纲节点（嵌套结构）'),
        mode: schemaMode
      },
      ['nodes']
    )
  },
  {
    name: 'update_note',
    label: '修改笔记',
    kind: 'write',
    description:
      '修改一条笔记的内容、页码、摘录或父节点（调整大纲 / 思维导图层级；需用户批准）',
    args: '{"id": string, "text"?: string, "page"?: number, "quote"?: string, "parentId"?: string | null}',
    inputSchema: schemaObject(
      {
        id: schemaString('笔记节点 id'),
        text: schemaString('新内容'),
        page: schemaInteger('页码'),
        quote: schemaString('引用原文'),
        parentId: { type: ['string', 'null'], description: '新的父节点 id；null 表示顶层' }
      },
      ['id']
    )
  },
  {
    name: 'delete_note',
    label: '删除笔记',
    kind: 'write',
    description: '删除一条笔记节点（其子节点会自动提升到父级；需用户批准）',
    args: '{"id": string}',
    inputSchema: schemaObject({ id: schemaString('要删除的笔记节点 id') }, ['id'])
  },
  {
    name: 'apply_note_template',
    label: '应用笔记模板',
    kind: 'write',
    description: '把内置笔记模板应用到当前论文（mode=append 追加 / replace 替换；需用户批准）',
    args: '{"templateId": string, "mode"?: "append" | "replace"}',
    inputSchema: schemaObject(
      {
        templateId: schemaString('模板 id，可通过 list_note_templates 获取'),
        mode: schemaMode
      },
      ['templateId']
    )
  },
  {
    name: 'generate_note_template',
    label: '生成笔记模板',
    kind: 'propose',
    description:
      '根据用户需求生成一个笔记模板草稿，展示给用户确认；用户点击「加入笔记模板」后才写入模板库',
    args: '{"name": string, "nodes": [{"text": string, "children"?: [...]}], "description"?: string}',
    inputSchema: schemaObject(
      {
        name: schemaString('模板名称'),
        nodes: schemaOutlineNodes('模板大纲节点（嵌套结构）'),
        description: schemaString('模板说明')
      },
      ['name', 'nodes']
    )
  }
]

/** 转换为 Codex 原生 dynamicTools 规格。 */
export function buildExternalToolSpecs(): Array<{
  name: string
  description: string
  inputSchema: Record<string, unknown>
}> {
  return AGENT_TOOLS.map((tool) => ({
    name: tool.name,
    description: `${tool.description}（参数示例：${tool.args}）`,
    inputSchema: tool.inputSchema
  }))
}

export function buildAgentSystemPrompt(
  activeSkillId?: string,
  options?: { nativeTools?: boolean }
): string {
  const nativeTools = Boolean(options?.nativeTools)
  const tools = AGENT_TOOLS.map(
    (tool) =>
      `- ${tool.name}（${tool.label}，${tool.kind === 'write' ? '写入需用户批准' : tool.kind === 'propose' ? '生成草稿，用户确认后加入' : '只读'}）：${tool.description}；参数 ${tool.args}`
  ).join('\n')
  const activeSkill = activeSkillId ? findSkill(activeSkillId) : undefined
  const protocolLines = nativeTools
    ? [
        '以上工具已作为应用内原生工具提供：需要时直接调用对应函数，不要输出 <tool_call> 文本。',
        '工具返回结果后，继续判断是否还需要调用其他工具，或直接给出最终回答。',
        '只使用上述应用内工具获取数据；不要尝试执行终端命令、读写本地文件，也不要编造文献、DOI 或笔记内容。'
      ]
    : [
        '工具调用格式：当且仅当需要调用工具时，只输出一行 XML 标签，不要附带其他文字：',
        '<tool_call>{"name":"工具名","arguments":{...}}</tool_call>',
        '收到工具结果（以【工具结果】开头的用户消息）后，继续判断是否还需要调用工具，或直接给出最终回答。',
        `最多连续调用 ${AGENT_MAX_ROUNDS} 轮。`
      ]
  const lines = [
    '',
    '【Agent 模式】你可以使用工具来完成需要查阅原文、对比文献或写入笔记的任务。',
    '可用工具：',
    tools,
    `可用技能（可先用 load_skill 加载完整指引）：\n${describeSkills()}`,
    ...protocolLines,
    '写入笔记必须调用 write_note / create_note_outline / update_note / delete_note / apply_note_template，不要仅在回答中声称已写入。',
    '管理笔记与思维导图时：先用 get_notes 查看现有节点 id 与层级；整理结构优先用 create_note_outline（mode=replace 会替换现有全部笔记，append 为追加）；单条修改用 update_note，删除用 delete_note，套用模板可先 list_note_templates 再 apply_note_template。',
    '用户要求生成笔记模板时，调用 generate_note_template 输出 name 与嵌套 nodes；不要声称已加入模板库，界面会显示「加入笔记模板」按钮，由用户确认。',
    '使用 search_literature 找到候选后，界面会自动展示带链接与「导入文献库」按钮的文献卡片；回答中用 [1][2] 等编号引用即可，不必编造或重复长链接。',
    '用户明确要找顶刊 / 顶级期刊 / 顶会 / 某学科顶刊 / CNS / Nature / Science / Cell 上的论文时，调用 search_literature 并传 topJournals=true：query 只保留主题词；用户限定了学科（如“医学顶刊”“计算机顶会”“计算机顶刊”）时把 field 一并传出（medicine / computer / …）；标注了顶刊的候选优先推荐。',
    '最终回答仍遵守页码引用格式 [p.N]。'
  ]
  if (activeSkill) {
    lines.push(
      '',
      `【当前启用技能：${activeSkill.title}（${activeSkill.name}）】`,
      activeSkill.instructions
    )
  }
  return lines.join('\n')
}

/** 解析模型输出：提取第一个工具调用，并去掉所有 tool_call 标签得到可展示文本。 */
export function parseAgentOutput(content: string): { text: string; call: AgentToolCall | null } {
  const raw = typeof content === 'string' ? content : ''
  const pattern = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/i
  const match = pattern.exec(raw)
  let call: AgentToolCall | null = null
  if (match) {
    try {
      const parsed = JSON.parse(match[1]) as { name?: unknown; arguments?: unknown }
      if (typeof parsed?.name === 'string' && parsed.name.trim()) {
        const args =
          parsed.arguments &&
          typeof parsed.arguments === 'object' &&
          !Array.isArray(parsed.arguments)
            ? (parsed.arguments as Record<string, unknown>)
            : {}
        call = { name: parsed.name.trim(), arguments: args }
      }
    } catch {
      call = null
    }
  }
  const text = raw.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim()
  return { text, call }
}

export function isWriteTool(name: string): boolean {
  return AGENT_TOOLS.find((tool) => tool.name === name)?.kind === 'write'
}

export function toolLabel(name: string): string {
  return AGENT_TOOLS.find((tool) => tool.name === name)?.label || name
}

export type AgentLibraryItem = {
  id: string
  title: string
  authors?: string[]
  year?: string
  venue?: string
  doi?: string
  abstract?: string
}

export type AgentToolContext = {
  docKey: string
  currentPage: number
  currentTitle?: string
  getPages: () => Promise<string[]>
  extras: AiExtraContext[]
  /** 本地文献库快照（用于 search_library）。 */
  library?: AgentLibraryItem[]
  /** 联网检索公开学术文献（用于 search_literature）。 */
  searchLiterature?: (
    query: string,
    limit?: number,
    options?: { topJournals?: boolean; topField?: string }
  ) => Promise<AiLiteratureCandidate[]>
  writeNote: (input: {
    text: string
    page: number
    quote?: string
    parentId?: string | null
  }) => ReaderNote
}

export type AgentToolResult = {
  observation: string
  noteId?: string
  /** 写入类工具执行前的笔记快照，用于「撤销写入」。 */
  undoSnapshot?: ReaderNote[]
  /** 生成模板草稿，等待用户确认后写入模板库。 */
  templateProposal?: {
    name: string
    nodes: ReaderNoteTemplateNode[]
    description?: string
  }
  /** 在线找文献返回的候选：界面据此渲染带链接与「导入文献库」按钮的卡片。 */
  literature?: AiLiteratureCandidate[]
}

function collectOutlineNodes(raw: unknown, depth = 0): ReaderNoteOutlineInput[] {
  if (!Array.isArray(raw) || depth > 6) return []
  const out: ReaderNoteOutlineInput[] = []
  raw.forEach((entry) => {
    if (!entry || typeof entry !== 'object') return
    const item = entry as Record<string, unknown>
    const text = typeof item.text === 'string' ? item.text.trim() : ''
    const quote = typeof item.quote === 'string' && item.quote.trim() ? item.quote.trim() : undefined
    if (!text && !quote) return
    const pageRaw = Number(item.page)
    const node: ReaderNoteOutlineInput = {
      text,
      ...(quote ? { quote } : {}),
      ...(Number.isFinite(pageRaw) && pageRaw >= 1 ? { page: Math.floor(pageRaw) } : {}),
      ...(Array.isArray(item.children)
        ? { children: collectOutlineNodes(item.children, depth + 1) }
        : {})
    }
    out.push(node)
  })
  return out
}

function formatNotesOutline(notes: ReaderNote[]): string {
  const byId = new Map(notes.map((note) => [note.id, note]))
  const childrenMap = new Map<string | null, ReaderNote[]>()
  notes.forEach((note) => {
    const parentId =
      note.parentId && note.parentId !== note.id && byId.has(note.parentId) ? note.parentId : null
    const list = childrenMap.get(parentId)
    if (list) list.push(note)
    else childrenMap.set(parentId, [note])
  })
  const lines: string[] = []
  const visited = new Set<string>()
  const walk = (parentId: string | null, depth: number) => {
    const list = childrenMap.get(parentId) ?? []
    list.forEach((note) => {
      if (visited.has(note.id)) return
      visited.add(note.id)
      const text = note.text.trim() || note.quote || ''
      const quotePart =
        note.quote && note.text.trim() ? ` ｜摘录：${clip(note.quote, 80)}` : ''
      lines.push(
        `${'  '.repeat(depth)}- [id=${note.id}] 第 ${note.page} 页${note.source === 'ai' ? '（AI 写入）' : ''}：${clip(text, 160)}${quotePart}`
      )
      walk(note.id, depth + 1)
    })
  }
  walk(null, 0)
  notes.forEach((note) => {
    if (!visited.has(note.id)) {
      lines.push(`- [id=${note.id}] 第 ${note.page} 页：${clip(note.text || note.quote || '', 160)}`)
    }
  })
  return lines.join('\n')
}

/** 检索词分词：英文单词 + 中文双字，用于本地文献库匹配。 */
export function tokenizeSearchQuery(query: string): string[] {
  const lower = (query || '').toLowerCase()
  const tokens = new Set<string>()
  for (const word of lower.match(/[a-z0-9][a-z0-9-]{1,}/g) || []) {
    if (word.length >= 2) tokens.add(word)
  }
  for (const run of lower.match(/[\u3400-\u9fff]{2,}/g) || []) {
    if (run.length <= 4) tokens.add(run)
    for (let i = 0; i < run.length - 1; i += 1) tokens.add(run.slice(i, i + 2))
  }
  return [...tokens]
}

/** 在本地文献库中按关键词打分筛选（标题命中权重更高）。 */
export function searchAgentLibrary(
  library: AgentLibraryItem[],
  query: string,
  limit = 8
): AgentLibraryItem[] {
  const list = Array.isArray(library) ? library : []
  if (list.length === 0) return []
  const tokens = tokenizeSearchQuery(query)
  if (tokens.length === 0) return list.slice(0, limit)
  const scored = list
    .map((item) => {
      const title = (item.title || '').toLowerCase()
      const authors = (item.authors || []).join(' ').toLowerCase()
      const venue = (item.venue || '').toLowerCase()
      const abstract = (item.abstract || '').toLowerCase()
      let score = 0
      for (const token of tokens) {
        if (title.includes(token)) score += 4
        if (authors.includes(token)) score += 1.5
        if (venue.includes(token)) score += 1.5
        if (abstract.includes(token)) score += 1
      }
      return { item, score }
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((entry) => entry.item)
}

/** 把候选文献格式化成提示词 / 工具观察文本。 */
export function formatLiteratureCandidates(
  candidates: AiLiteratureCandidate[],
  limit = 6
): string {
  const list = Array.isArray(candidates) ? candidates.slice(0, limit) : []
  if (list.length === 0) return ''
  return list
    .map((item, index) => {
      const authors = item.authors?.length
        ? item.authors.slice(0, 5).join(', ') + (item.authors.length > 5 ? ' 等' : '')
        : '作者未知'
      const meta = [
        authors,
        item.year || '',
        item.venue || '',
        item.topJournal
          ? item.topField && item.topField !== '综合'
            ? `${item.topField}顶刊`
            : '顶刊'
          : '',
        typeof item.citedByCount === 'number' ? `被引 ${item.citedByCount}` : '',
        item.doi ? `DOI ${item.doi}` : '',
        item.isOpenAccess ? '开放获取' : '',
        item.source ? `来源 ${item.source}` : ''
      ]
        .filter(Boolean)
        .join(' · ')
      const lines = [`[${index + 1}] ${item.title}`, `    ${meta}`]
      if (item.abstract) lines.push(`    摘要：${item.abstract}`)
      if (item.url) lines.push(`    链接：${item.url}`)
      if (item.pdfUrl) lines.push(`    PDF：${item.pdfUrl}`)
      return lines.join('\n')
    })
    .join('\n')
}

export function formatAgentLibraryMatches(items: AgentLibraryItem[], limit = 8): string {
  return items
    .slice(0, limit)
    .map((item, index) => {
      const authors = item.authors?.length ? item.authors.slice(0, 4).join(', ') : ''
      const meta = [authors, item.year || '', item.venue || '', item.doi ? `DOI ${item.doi}` : '']
        .filter(Boolean)
        .join(' · ')
      return `- [${index + 1}]（id=${item.id}）${item.title}${meta ? ` — ${meta}` : ''}`
    })
    .join('\n')
}

const MAX_OBSERVATION = 5000

function clip(text: string, limit: number): string {
  const value = (text || '').trim()
  if (value.length <= limit) return value
  return `${value.slice(0, limit)}…`
}

function findSnippets(text: string, keyword: string, limit = 2): string[] {
  const lower = text.toLowerCase()
  const needle = keyword.toLowerCase()
  const out: string[] = []
  let from = 0
  while (out.length < limit) {
    const index = lower.indexOf(needle, from)
    if (index < 0) break
    const start = Math.max(0, index - 80)
    const end = Math.min(text.length, index + needle.length + 140)
    out.push(text.slice(start, end).replace(/\s+/g, ' ').trim())
    from = index + Math.max(1, needle.length)
  }
  return out
}

function formatExtraName(extra: AiExtraContext): string {
  return extra.label || extra.id
}

/** 执行 Agent 工具并返回给模型的观察文本（截断）。write_note 仅在调用方已获批准时执行。 */
export async function executeAgentTool(
  call: AgentToolCall,
  ctx: AgentToolContext
): Promise<AgentToolResult> {
  const name = call.name
  const args = call.arguments || {}
  try {
    if (name === 'list_papers') {
      const lines = [
        `- [当前论文] ${ctx.currentTitle || '当前论文'}（当前第 ${ctx.currentPage} 页）`
      ]
      ctx.extras.forEach((extra) => {
        const pages = extra.pages?.length ? `，${extra.pages.length} 页` : ''
        lines.push(`- [${formatExtraName(extra)}]（id=${extra.id}，${extra.kind}${pages}）`)
      })
      return { observation: lines.join('\n') }
    }
    if (name === 'search_paper') {
      const query = String(args.query || '').trim()
      if (!query) return { observation: '错误：缺少 query 参数。' }
      const terms = query
        .split(/\s+/)
        .map((term) => term.trim())
        .filter((term) => term.length >= 2)
        .slice(0, 4)
      const lines: string[] = []
      const pages = await ctx.getPages()
      for (let index = 0; index < pages.length && lines.length < 8; index += 1) {
        for (const term of terms.length > 0 ? terms : [query]) {
          const snippets = findSnippets(pages[index], term, 1)
          for (const snippet of snippets) {
            lines.push(`[第 ${index + 1} 页 · 命中「${term}」] ${snippet}`)
            if (lines.length >= 8) break
          }
          if (lines.length >= 8) break
        }
      }
      for (const extra of ctx.extras) {
        if (lines.length >= 12) break
        const text = extra.text || (extra.pages || []).join('\n')
        if (!text) continue
        for (const term of terms.length > 0 ? terms : [query]) {
          const snippets = findSnippets(text, term, 1)
          if (snippets.length > 0) {
            lines.push(`[附加 ${formatExtraName(extra)} · 命中「${term}」] ${snippets[0]}`)
            break
          }
        }
      }
      return {
        observation:
          lines.length > 0
            ? clip(lines.join('\n'), MAX_OBSERVATION)
            : `未找到与「${query}」相关的原文。`
      }
    }
    if (name === 'read_pages') {
      const raw = Array.isArray(args.pages)
        ? args.pages
        : typeof args.pages === 'number'
          ? [args.pages]
          : []
      const pages = await ctx.getPages()
      const requested = raw
        .map((value) => Math.floor(Number(value)))
        .filter(
          (value) => Number.isFinite(value) && value >= 1 && value <= Math.max(1, pages.length)
        )
        .slice(0, 4)
      if (requested.length === 0)
        return { observation: `错误：pages 应为 1–${Math.max(1, pages.length)} 的页码数组。` }
      const out = requested.map((page) => `[第 ${page} 页]\n${clip(pages[page - 1] || '', 1600)}`)
      return { observation: clip(out.join('\n\n'), MAX_OBSERVATION) }
    }
    if (name === 'read_attachment') {
      const id = String(args.id || '').trim()
      const extra =
        ctx.extras.find((item) => item.id === id) ||
        ctx.extras.find((item) => item.label.includes(id))
      if (!extra) {
        return {
          observation: `未找到附件 ${id || '（空）'}。可用附件：${ctx.extras.map((item) => `${item.id}(${item.label})`).join('、') || '无'}`
        }
      }
      if (Array.isArray(args.pages) && args.pages.length > 0 && extra.pages?.length) {
        const requested = args.pages
          .map((value) => Math.floor(Number(value)))
          .filter((value) => Number.isFinite(value) && value >= 1 && value <= extra.pages!.length)
          .slice(0, 4)
        const text = requested.map(
          (page) =>
            `[${formatExtraName(extra)} 第 ${page} 页]\n${clip(extra.pages![page - 1] || '', 1500)}`
        )
        return { observation: clip(text.join('\n\n') || '该附件没有指定页内容。', MAX_OBSERVATION) }
      }
      const text =
        extra.text ||
        (extra.pages || []).map((page, index) => `[第 ${index + 1} 页]\n${page}`).join('\n\n')
      return { observation: clip(text || '该附件没有可用文本。', MAX_OBSERVATION) }
    }
    if (name === 'get_notes') {
      const notes = loadReaderNotes(ctx.docKey)
      if (notes.length === 0) return { observation: '当前论文还没有阅读笔记。' }
      const header = `当前论文共有 ${notes.length} 个笔记 / 导图节点，层级如下（id 可用于 update_note / delete_note / write_note 的 parentId）：`
      return {
        observation: clip(`${header}\n${formatNotesOutline(notes)}`, MAX_OBSERVATION)
      }
    }
    if (name === 'list_note_templates') {
      const lines = loadAllTemplates().map((template) => {
        const branches = template.nodes.map((node) => node.text).join('、')
        const desc = [template.description, template.hint].filter(Boolean).join('；')
        return `- ${template.id}：${template.name}${desc ? ` — ${desc}` : ''}（分支：${branches}）`
      })
      return {
        observation: clip(
          `可用笔记模板（templateId）：\n${lines.join('\n')}`,
          MAX_OBSERVATION
        )
      }
    }
    if (name === 'search_library') {
      const query = String(args.query || '').trim()
      if (!query) return { observation: '错误：缺少 query 参数。' }
      const library = ctx.library || []
      if (library.length === 0) return { observation: '本地文献库当前为空，可以改用 search_literature 联网找文献。' }
      const matches = searchAgentLibrary(library, query, 8)
      if (matches.length === 0) {
        return {
          observation: `本地文献库中未找到与「${query}」相关的文献（共 ${library.length} 篇）。可尝试更换关键词，或用 search_literature 联网检索。`
        }
      }
      return {
        observation: clip(
          `本地文献库匹配到 ${matches.length} 篇（关键词：${query}）：\n${formatAgentLibraryMatches(matches)}`,
          MAX_OBSERVATION
        )
      }
    }
    if (name === 'search_literature') {
      const query = String(args.query || '').trim()
      if (!query) return { observation: '错误：缺少 query 参数。' }
      if (typeof ctx.searchLiterature !== 'function') {
        return { observation: '当前环境不支持联网检索文献。' }
      }
      const rawLimit = Number(args.limit)
      const limit = Number.isFinite(rawLimit) ? Math.min(10, Math.max(1, Math.floor(rawLimit))) : 6
      const topJournals = args.topJournals === true
      const rawField = typeof args.field === 'string' ? args.field : ''
      const topField = topJournals && (TOP_FIELD_ORDER as string[]).includes(rawField)
        ? rawField
        : undefined
      try {
        const candidates = await ctx.searchLiterature(query, limit, { topJournals, topField })
        if (!candidates || candidates.length === 0) {
          const scope = topField ? `${TOP_FIELD_LABELS[topField as keyof typeof TOP_FIELD_LABELS]}顶刊/顶会` : '顶刊/顶会'
          return {
            observation: topJournals
              ? `${scope}范围内未检索到与「${query}」相关的文献，可换更通用的主题关键词、换学科限定或去掉顶刊限制再试。`
              : `联网未检索到与「${query}」相关的文献，可尝试换用英文关键词。`
          }
        }
        const sources = [...new Set(candidates.map((item) => item.source).filter(Boolean))].join('、')
        const topCount = candidates.filter((item) => item.topJournal).length
        const scopeNote = topJournals
          ? `仅限${topField ? `${TOP_FIELD_LABELS[topField as keyof typeof TOP_FIELD_LABELS]}顶刊/顶会` : '顶刊/顶会'}`
          : topCount > 0
            ? `其中 ${topCount} 篇为顶刊论文`
            : ''
        return {
          observation: clip(
            `联网检索到 ${candidates.length} 篇候选（来源：${sources || '公开学术数据库'}${scopeNote ? `；${scopeNote}` : ''}；未自动加入文献库，界面会在下方显示带链接与「导入文献库」按钮的卡片）：\n${formatLiteratureCandidates(candidates, limit)}`,
            MAX_OBSERVATION
          ),
          literature: candidates.slice(0, limit)
        }
      } catch (error) {
        return {
          observation: `联网检索失败：${error instanceof Error ? error.message : String(error)}`
        }
      }
    }
    if (name === 'load_skill') {
      const key = String(args.name || args.id || '').trim()
      const skill = findSkill(key)
      if (!skill) {
        return {
          observation: `未找到技能「${key}」。可用技能：${BUILTIN_SKILLS.map((item) => `${item.name}(${item.title})`).join('、')}`
        }
      }
      return { observation: `技能 ${skill.name}（${skill.title}）指引：\n${skill.instructions}` }
    }
    if (name === 'write_note') {
      const text = markdownToPlainText(String(args.text || '')).trim()
      if (!text) return { observation: '错误：write_note 的 text 不能为空。' }
      const pageRaw = Number(args.page)
      const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? Math.floor(pageRaw) : ctx.currentPage
      const quote =
        typeof args.quote === 'string' && args.quote.trim() ? args.quote.trim() : undefined
      const before = loadReaderNotes(ctx.docKey)
      let parentId: string | null = null
      if (args.parentId !== undefined && args.parentId !== null) {
        const candidate = String(args.parentId || '').trim()
        if (candidate) {
          if (!before.some((note) => note.id === candidate)) {
            return { observation: `错误：parentId=${candidate} 不存在。` }
          }
          parentId = candidate
        }
      }
      const note = ctx.writeNote({ text, page, quote, parentId })
      return {
        observation: `已写入第 ${note.page} 页笔记（id=${note.id}${parentId ? `，父节点=${parentId}` : ''}）。`,
        noteId: note.id,
        undoSnapshot: before
      }
    }
    if (name === 'create_note_outline') {
      const nodes = normalizeOutlineNodes(collectOutlineNodes(args.nodes))
      if (nodes.length === 0) {
        return { observation: '错误：create_note_outline 的 nodes 不能为空。' }
      }
      const mode = args.mode === 'replace' ? 'replace' : 'append'
      const before = loadReaderNotes(ctx.docKey)
      const created = buildNotesFromOutline(nodes, {
        page: ctx.currentPage,
        baseTime: Date.now(),
        parentId: null,
        source: 'ai'
      })
      if (created.length === 0) {
        return { observation: '错误：nodes 中没有有效的笔记内容。' }
      }
      const next = mode === 'replace' ? created : [...before, ...created]
      replaceReaderNotes(ctx.docKey, next)
      return {
        observation: `已${mode === 'replace' ? '替换为' : '追加'} ${created.length} 个笔记 / 导图节点（首个 id=${created[0].id}，层级为 ${nodes.length} 个顶层分支）。`,
        noteId: created[0].id,
        undoSnapshot: before
      }
    }
    if (name === 'update_note') {
      const id = String(args.id || '').trim()
      if (!id) return { observation: '错误：update_note 缺少 id。' }
      const before = loadReaderNotes(ctx.docKey)
      if (!before.some((note) => note.id === id)) {
        return { observation: `错误：未找到 id=${id} 的笔记。可先用 get_notes 查看节点 id。` }
      }
      const patch: Partial<Pick<ReaderNote, 'text' | 'page' | 'quote' | 'parentId'>> = {}
      if (typeof args.text === 'string') {
        const text = args.text.trim()
        if (!text) return { observation: '错误：update_note 的 text 不能为空。' }
        patch.text = text
      }
      if (args.page !== undefined && args.page !== null) {
        const pageRaw = Number(args.page)
        if (!Number.isFinite(pageRaw) || pageRaw < 1) {
          return { observation: '错误：update_note 的 page 应为正整数。' }
        }
        patch.page = Math.floor(pageRaw)
      }
      if (typeof args.quote === 'string') patch.quote = args.quote
      if ('parentId' in args) {
        if (args.parentId === null || args.parentId === '') {
          patch.parentId = null
        } else {
          const parentId = String(args.parentId).trim()
          if (parentId) {
            if (parentId === id) return { observation: '错误：不能把笔记挂到自己下面。' }
            if (!before.some((note) => note.id === parentId)) {
              return { observation: `错误：parentId=${parentId} 不存在。` }
            }
            patch.parentId = parentId
          }
        }
      }
      if (Object.keys(patch).length === 0) {
        return { observation: '错误：update_note 没有可修改字段（text / page / quote / parentId）。' }
      }
      const updated = updateReaderNote(ctx.docKey, id, patch)
      if (!updated) {
        return { observation: '错误：无法更新该笔记（可能形成了循环的父子层级）。' }
      }
      return {
        observation: `已更新笔记（id=${id}，第 ${updated.page} 页）。`,
        noteId: id,
        undoSnapshot: before
      }
    }
    if (name === 'delete_note') {
      const id = String(args.id || '').trim()
      if (!id) return { observation: '错误：delete_note 缺少 id。' }
      const before = loadReaderNotes(ctx.docKey)
      const target = before.find((note) => note.id === id)
      if (!target) {
        return { observation: `错误：未找到 id=${id} 的笔记。可先用 get_notes 查看节点 id。` }
      }
      deleteReaderNote(ctx.docKey, id)
      const childCount = before.filter((note) => note.parentId === id).length
      return {
        observation: `已删除笔记（id=${id}${childCount > 0 ? `，${childCount} 个子节点已提升到父级` : ''}）。`,
        noteId: id,
        undoSnapshot: before
      }
    }
    if (name === 'generate_note_template') {
      const templateName = String(args.name || '').trim()
      const nodes = normalizeOutlineNodes(collectOutlineNodes(args.nodes))
      if (!templateName) return { observation: '错误：generate_note_template 缺少 name。' }
      if (nodes.length === 0)
        return { observation: '错误：generate_note_template 的 nodes 不能为空。' }
      const description =
        typeof args.description === 'string' && args.description.trim()
          ? args.description.trim()
          : undefined
      return {
        observation: `已生成笔记模板「${templateName}」（${nodes.length} 个顶层分支）。请在助手面板点击「加入笔记模板」确认保存。`,
        templateProposal: { name: templateName, nodes, ...(description ? { description } : {}) }
      }
    }
    if (name === 'apply_note_template') {
      const templateId = String(args.templateId || args.id || '').trim()
      const template = findAvailableTemplate(templateId)
      if (!template) {
        return {
          observation: `错误：未找到模板「${templateId || '（空）'}」。可用模板：${loadAllTemplates().map((item) => `${item.id}(${item.name})`).join('、')}`
        }
      }
      const mode = args.mode === 'replace' ? 'replace' : 'append'
      const before = loadReaderNotes(ctx.docKey)
      const result = applyReaderNoteTemplate(ctx.docKey, template, {
        mode,
        page: ctx.currentPage
      })
      const createdCount = result.count
      const createdFirst = result.notes.find((note) => !before.some((old) => old.id === note.id))
      return {
        observation: `已${mode === 'replace' ? '替换为' : '追加'}「${template.name}」模板（${createdCount} 个节点）。`,
        ...(createdFirst ? { noteId: createdFirst.id } : {}),
        undoSnapshot: before
      }
    }
    return {
      observation: `未知工具：${name}。可用工具：${AGENT_TOOLS.map((tool) => tool.name).join('、')}`
    }
  } catch (error) {
    return {
      observation: `工具执行失败：${error instanceof Error ? error.message : String(error)}`
    }
  }
}
