/**
 * Agent 技能（Skills）：可被 `/` 直接选用，也可由 Agent 通过 load_skill 工具加载。
 * 每个技能是一段领域指引，不执行任何脚本。
 */

export type AiSkill = {
  id: string
  /** 展示名（中文） */
  title: string
  /** 给模型看的英文标识与简短描述 */
  name: string
  description: string
  instructions: string
}

export const BUILTIN_SKILLS: AiSkill[] = [
  {
    id: 'evidence-based-qa',
    name: 'evidence-based-qa',
    title: '证据问答',
    description: 'Retrieve missing evidence for specific paper questions',
    instructions: [
      '回答关于论文的具体问题时，先确认原文是否提供了直接证据。',
      '若当前上下文没有相关段落，调用 search_paper 或 read_pages 检索原文后再作答。',
      '每个关键结论后标注页码 [p.N]；找不到证据时明确说明「原文未提及」，不要臆测。'
    ].join('\n')
  },
  {
    id: 'compare-papers',
    name: 'compare-papers',
    title: '多篇对比',
    description: 'Compare multiple papers using batched reads and focused retrieval',
    instructions: [
      '先列出参与对比的文献名称（当前论文与附件中的其他论文/文件）。',
      '按统一维度逐项比较：研究问题、数据/材料、方法、主要发现、局限。',
      '对比时可使用 Markdown 表格；引用当前论文用 [p.N]，引用附加文献写「文献标签 + 页码/章节」。',
      '最后给出综合结论，指出一致与分歧之处，不要编造未提供的文献内容。'
    ].join('\n')
  },
  {
    id: 'analyze-figures',
    name: 'analyze-figures',
    title: '图表解读',
    description: 'Interpret figures and tables using extracted text and captions',
    instructions: [
      '找到与图表相关的正文描述、图题、表题与注释（可调用 search_paper 搜索「图」「表」「Fig」「Table」）。',
      '说明图表类型、坐标/变量、主要趋势或对比结论，并标注页码。',
      '若只有文字解析（如 MinerU 的 Markdown/表格文本）而没有图像，请说明结论仅依据文本与表格内容。'
    ].join('\n')
  },
  {
    id: 'write-note',
    name: 'write-note',
    title: '写入笔记',
    description: 'Write reading notes for the current paper',
    instructions: [
      '将回答整理为结构化笔记：先给出一句话要点，再列关键论据/方法/结论，并附带页码。',
      '调用 write_note 工具写入笔记（写入需要用户在界面中批准）。',
      '一次只写一条聚焦的笔记；笔记内容用 Markdown，不要包含与论文无关的寒暄。'
    ].join('\n')
  },
  {
    id: 'literature-review',
    name: 'literature-review',
    title: '文献综述',
    description: 'Conduct a structured literature review across attached papers',
    instructions: [
      '围绕综述主题梳理：研究背景 → 主要路线分类 → 各文献贡献 → 争议与空白 → 未来方向。',
      '按主题组织而非逐篇罗列；每处观点标注来源（当前论文 [p.N]，附加文献写标签）。',
      '只使用已提供的论文与附件内容，不引入未提供的文献。'
    ].join('\n')
  }
]

export function findSkill(idOrName: string): AiSkill | undefined {
  const key = idOrName.trim().toLowerCase()
  return BUILTIN_SKILLS.find(
    (skill) => skill.id.toLowerCase() === key || skill.name.toLowerCase() === key
  )
}

export function describeSkills(): string {
  return BUILTIN_SKILLS.map(
    (skill) => `- ${skill.name}（${skill.title}）：${skill.description}`
  ).join('\n')
}

/** 输入框以 `/` 开头时匹配技能（用于斜杠菜单过滤）。 */
export function matchSkills(input: string): AiSkill[] {
  const trimmed = input.trimStart()
  if (!trimmed.startsWith('/')) return []
  const keyword = trimmed.slice(1).split(/\s/)[0].toLowerCase()
  if (!keyword) return BUILTIN_SKILLS
  return BUILTIN_SKILLS.filter(
    (skill) =>
      skill.id.toLowerCase().includes(keyword) ||
      skill.title.includes(keyword) ||
      skill.description.toLowerCase().includes(keyword)
  )
}
