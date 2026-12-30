/**
 * 用户自定义论文模板：
 * - 模板由用户自己创建：在写作编辑器里「存为模板」保存正文结构 / 大纲 / 关键词 / 单位；
 * - 模板可导出为 JSON 文件（.json）分享或备份，也可从 JSON 文件导入；
 * - 不内置大量期刊 / 学校模板，避免体积膨胀与版权素材问题。
 */
import { sanitizeRichHtml } from '../notes/richText'
import type {
  WritingOutlineNode,
  WritingPaper,
  WritingTemplateSection
} from './writingStore'

export type WritingTemplate = {
  id: string
  name: string
  description: string
  affiliation: string
  keywords: string[]
  content: string
  outline: WritingOutlineNode[]
  /** 模板区域（章节槽位）：选模板后大纲节点会填进对应区域，可自由增删改。 */
  sections: WritingTemplateSection[]
  createdAt: number
  updatedAt: number
}

export const WRITING_TEMPLATES_KEY = 'citeweave.writing.templates.v1'
export const WRITING_TEMPLATE_FILE_TYPE = 'citeweave-writing-template'
export const WRITING_TEMPLATE_FILE_VERSION = 1

function asString(value: unknown, max = 400_000): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function asKeywords(value: unknown): string[] {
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

function asOutline(value: unknown, depth = 0): WritingOutlineNode[] {
  if (!Array.isArray(value) || depth > 6) return []
  const out: WritingOutlineNode[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<WritingOutlineNode>
    const text = asString(item.text, 200).trim()
    const children = asOutline(item.children, depth + 1)
    if (!text && children.length === 0) continue
    out.push({
      id: `out-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      text,
      children
    })
    if (out.length >= 200) break
  }
  return out
}

function makeTemplateId(): string {
  return `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function makeTemplateSectionId(): string {
  return `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

/** 从大纲顶层节点推导模板区域（模板未显式定义区域、或用户点「从大纲重建区域」时使用）。 */
export function deriveSectionsFromOutline(outline: WritingOutlineNode[]): WritingTemplateSection[] {
  return (outline || [])
    .map((node) => node.text.trim())
    .filter(Boolean)
    .map((title, index) => ({
      id: `sec-auto-${index}-${title.slice(0, 8)}`,
      title
    }))
}

function asSections(value: unknown, outline: WritingOutlineNode[]): WritingTemplateSection[] {
  if (!Array.isArray(value)) return deriveSectionsFromOutline(outline)
  const out: WritingTemplateSection[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Partial<WritingTemplateSection>
    const title = asString(item.title, 200).trim()
    if (!title) continue
    out.push({
      id: asString(item.id, 80) || makeTemplateSectionId(),
      title,
      ...(asString(item.hint, 400).trim() ? { hint: asString(item.hint, 400).trim() } : {})
    })
    if (out.length >= 40) break
  }
  return out.length > 0 ? out : deriveSectionsFromOutline(outline)
}

function sanitizeTemplate(value: unknown): WritingTemplate | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const item = value as Partial<WritingTemplate>
  const name = asString(item.name, 120).trim()
  if (!name) return null
  const now = Date.now()
  const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : now
  const updatedAt = Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : createdAt
  const outline = asOutline(item.outline)
  return {
    id: asString(item.id, 100) || makeTemplateId(),
    name,
    description: asString(item.description, 400).trim(),
    affiliation: asString(item.affiliation, 500).trim(),
    keywords: asKeywords(item.keywords),
    content: sanitizeRichHtml(asString(item.content)),
    outline,
    sections: asSections(item.sections, outline),
    createdAt,
    updatedAt
  }
}

function n(text: string, children: WritingOutlineNode[] = []): WritingOutlineNode {
  return { id: '', text, children }
}

function outlineHtml(nodes: WritingOutlineNode[], level = 1): string {
  let html = ''
  for (const node of nodes) {
    const tag = `h${Math.min(4, level)}`
    const text = node.text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
    html += `<${tag}>${text}</${tag}>`
    if (node.children.length > 0) html += outlineHtml(node.children, level + 1)
  }
  return html
}

function withOutlineIds(nodes: WritingOutlineNode[], slug: string, counter: { n: number }): WritingOutlineNode[] {
  return nodes.map((node) => {
    counter.n += 1
    return {
      id: `builtin-${slug}-${counter.n}`,
      text: node.text,
      children: withOutlineIds(node.children, slug, counter)
    }
  })
}

function builtinTemplate(
  slug: string,
  name: string,
  description: string,
  rawOutline: WritingOutlineNode[]
): WritingTemplate {
  const now = 0
  const outline = withOutlineIds(rawOutline, slug, { n: 0 })
  return {
    id: `builtin-${slug}`,
    name,
    description,
    affiliation: '',
    keywords: [],
    content: outlineHtml(outline),
    outline,
    sections: deriveSectionsFromOutline(outline),
    createdAt: now,
    updatedAt: now
  }
}

/** 少量常用论文结构模板（不含任何第三方模板素材）。 */
export const BUILTIN_WRITING_TEMPLATES: WritingTemplate[] = [
  builtinTemplate('journal', '期刊论文', '引言 · 方法 · 结果 · 讨论 · 结论', [
    n('1 引言'),
    n('2 材料与方法', [n('2.1 材料与试剂'), n('2.2 实验方法'), n('2.3 数据处理')]),
    n('3 结果与分析'),
    n('4 讨论'),
    n('5 结论')
  ]),
  builtinTemplate('thesis', '学位论文', '章节式结构，含绪论与致谢', [
    n('第1章 绪论', [n('1.1 研究背景与意义'), n('1.2 国内外研究现状'), n('1.3 研究内容与技术路线')]),
    n('第2章 材料与方法'),
    n('第3章 结果与分析'),
    n('第4章 讨论'),
    n('第5章 结论与展望'),
    n('参考文献'),
    n('致谢')
  ]),
  builtinTemplate('review', '文献综述', '研究现状 · 观点分歧 · 述评展望', [
    n('1 引言'),
    n('2 研究现状', [n('2.1 国外研究进展'), n('2.2 国内研究进展')]),
    n('3 主要观点与分歧'),
    n('4 研究述评与展望'),
    n('参考文献')
  ]),
  builtinTemplate('proposal', '开题报告', '选题背景 · 研究内容 · 方法 · 进度', [
    n('一、选题背景与研究意义'),
    n('二、国内外研究现状'),
    n('三、研究目标与内容'),
    n('四、研究方法与技术路线'),
    n('五、预期成果与创新点'),
    n('六、研究进度安排'),
    n('参考文献')
  ]),
  builtinTemplate('experiment', '实验报告', '目的 · 原理 · 步骤 · 结果 · 结论', [
    n('1 实验目的'),
    n('2 实验原理'),
    n('3 材料与仪器'),
    n('4 实验步骤'),
    n('5 结果与讨论'),
    n('6 结论')
  ])
]

export function listBuiltinTemplates(): WritingTemplate[] {
  return BUILTIN_WRITING_TEMPLATES
}

export function loadWritingTemplates(): WritingTemplate[] {
  try {
    const raw = localStorage.getItem(WRITING_TEMPLATES_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .map(sanitizeTemplate)
      .filter((item): item is WritingTemplate => item !== null)
      .sort((a, b) => b.updatedAt - a.updatedAt)
  } catch {
    return []
  }
}

export function saveWritingTemplates(templates: WritingTemplate[]): void {
  try {
    localStorage.setItem(WRITING_TEMPLATES_KEY, JSON.stringify(templates))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
}

/** 从一篇论文生成模板（不包含标题、作者、摘要、参考文献等论文专属内容）。 */
export function templateFromPaper(
  paper: WritingPaper,
  name: string,
  description = ''
): WritingTemplate {
  const now = Date.now()
  const outline = asOutline(paper.outline || [])
  const sections =
    paper.templateSections && paper.templateSections.length > 0
      ? paper.templateSections.map((section) => ({
          id: section.id,
          title: section.title,
          ...(section.hint ? { hint: section.hint } : {})
        }))
      : deriveSectionsFromOutline(outline)
  return {
    id: makeTemplateId(),
    name: name.trim() || '未命名模板',
    description: description.trim(),
    affiliation: paper.affiliation || '',
    keywords: [...(paper.keywords ?? [])],
    content: sanitizeRichHtml(paper.content || ''),
    outline,
    sections,
    createdAt: now,
    updatedAt: now
  }
}

/** 导出为可分享 / 可备份的 JSON 文本。 */
export function serializeTemplateFile(template: WritingTemplate): string {
  return JSON.stringify(
    {
      type: WRITING_TEMPLATE_FILE_TYPE,
      version: WRITING_TEMPLATE_FILE_VERSION,
      exportedAt: new Date().toISOString(),
      template: {
        name: template.name,
        description: template.description,
        affiliation: template.affiliation,
        keywords: template.keywords,
        content: template.content,
        outline: template.outline,
        sections: template.sections
      }
    },
    null,
    2
  )
}

/** 解析导入的模板文件（支持单个模板文件、模板对象或模板数组）。 */
export function parseTemplateFile(text: string): { templates: WritingTemplate[]; error?: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { templates: [], error: '文件不是有效的 JSON 模板文件' }
  }
  const list: unknown[] = []
  if (Array.isArray(parsed)) list.push(...parsed)
  else if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>
    if (obj.type === WRITING_TEMPLATE_FILE_TYPE && obj.template && typeof obj.template === 'object') {
      list.push(obj.template)
    } else if (obj.template && typeof obj.template === 'object') {
      list.push(obj.template)
    } else {
      list.push(obj)
    }
  }
  const templates: WritingTemplate[] = []
  for (const raw of list) {
    const item = sanitizeTemplate(raw)
    if (item) templates.push({ ...item, id: makeTemplateId(), createdAt: Date.now(), updatedAt: Date.now() })
  }
  if (templates.length === 0) {
    return { templates: [], error: '模板文件里没有可用的模板（需要 name 字段）' }
  }
  return { templates }
}
