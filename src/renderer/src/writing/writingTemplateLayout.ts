/**
 * 模板区域 ↔ 大纲 ↔ 正文的联动工具：
 * - 模板区域（WritingTemplateSection）是章节槽位，大纲顶层节点按标题 / 顺序填入对应区域；
 * - 「按大纲排版」把大纲（含子节点）写成正文标题，并把当前正文里同标题的段落保留到对应章节下；
 * - 「大纲跟随正文」时用 outlineFromContent 从正文标题反向同步大纲。
 */
import type { WritingOutlineNode, WritingTemplateSection } from './writingStore'

export function normalizeHeading(text: string): string {
  return String(text || '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

function escapeHtml(text: string): string {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** 把正文按标题拆成「标题 → 该标题下的内容 HTML」映射（用于排版时保留已有正文）。 */
export function splitContentByHeadings(content: string): {
  preamble: string
  chunks: Map<string, string>
} {
  const chunks = new Map<string, string>()
  let preamble = ''
  if (!content || !content.trim()) return { preamble, chunks }
  let container: Element | null = null
  try {
    const doc = new DOMParser().parseFromString(`<div>${content}</div>`, 'text/html')
    container = doc.body.firstElementChild
  } catch {
    return { preamble, chunks }
  }
  if (!container) return { preamble, chunks }
  let currentKey: string | null = null
  let buffer: string[] = []
  const flush = (): void => {
    const html = buffer.join('')
    if (currentKey === null) preamble += html
    else chunks.set(currentKey, (chunks.get(currentKey) || '') + html)
    buffer = []
  }
  for (const node of Array.from(container.childNodes)) {
    if (node.nodeType === 1 && /^H[1-6]$/.test((node as Element).tagName)) {
      flush()
      currentKey = normalizeHeading((node.textContent || '').trim())
    } else if (node.nodeType === 1) {
      buffer.push((node as Element).outerHTML)
    } else if (node.nodeType === 3) {
      buffer.push(escapeHtml(node.textContent || ''))
    }
  }
  flush()
  return { preamble, chunks }
}

/** 找到模板区域对应的大纲顶层节点：先按标题匹配，否则按顺序取尚未使用的顶层节点。 */
export function resolveSectionOutlineNode(
  section: WritingTemplateSection,
  index: number,
  outline: WritingOutlineNode[],
  usedIds: Set<string>
): WritingOutlineNode | undefined {
  const key = normalizeHeading(section.title)
  const byTitle = outline.find((node) => normalizeHeading(node.text) === key)
  if (byTitle) return byTitle
  const candidate = outline[index]
  if (candidate && !usedIds.has(candidate.id)) return candidate
  return undefined
}

/** 模板区域对应的正文内容块（按区域标题 / 对应大纲节点标题查找）。 */
export function sectionContentText(
  section: WritingTemplateSection,
  outline: WritingOutlineNode[],
  content: string,
  index: number,
  usedIds: Set<string>
): string {
  const { chunks } = splitContentByHeadings(content)
  const node = resolveSectionOutlineNode(section, index, outline, usedIds)
  const keys = [section.title, node?.text || ''].map(normalizeHeading).filter(Boolean)
  for (const key of keys) {
    const html = chunks.get(key)
    if (html && html.replace(/<[^>]+>/g, '').trim()) return html
  }
  return ''
}

/**
 * 按模板区域 + 大纲生成正文 HTML：
 * - 每个区域输出一个大纲顶层标题（没有对应大纲节点时用区域标题）及其子标题；
 * - 已有正文里同标题的段落保留在对应章节下；
 * - 模板里没有的大纲顶层节点、旧正文里没匹配上的段落追加在末尾，避免丢内容。
 */
export function buildBodyFromTemplate(
  sections: WritingTemplateSection[],
  outline: WritingOutlineNode[],
  currentContent: string
): string {
  const { preamble, chunks } = splitContentByHeadings(currentContent)
  const usedChunks = new Set<string>()
  const usedRootIds = new Set<string>()
  const emitNode = (node: WritingOutlineNode, level: number): string => {
    const tag = `h${Math.min(4, Math.max(1, level))}`
    const key = normalizeHeading(node.text)
    const body = chunks.get(key) || ''
    if (body.trim()) usedChunks.add(key)
    let html = `<${tag}>${escapeHtml(node.text)}</${tag}>${body}`
    for (const child of node.children || []) html += emitNode(child, level + 1)
    return html
  }
  let html = preamble.trim()
  if (sections.length === 0) {
    for (const node of outline) html += emitNode(node, 1)
  } else {
    sections.forEach((section, index) => {
      const node = resolveSectionOutlineNode(section, index, outline, usedRootIds)
      if (node) {
        usedRootIds.add(node.id)
        html += emitNode(node, 1)
      } else {
        const title = section.title.trim()
        if (!title) return
        const key = normalizeHeading(title)
        const body = chunks.get(key) || ''
        if (body.trim()) usedChunks.add(key)
        html += `<h1>${escapeHtml(title)}</h1>${body}`
      }
    })
  }
  for (const node of outline) {
    if (!usedRootIds.has(node.id)) html += emitNode(node, 1)
  }
  for (const [key, body] of chunks) {
    if (!usedChunks.has(key) && body.replace(/<[^>]+>/g, '').trim()) html += body
  }
  return html
}
