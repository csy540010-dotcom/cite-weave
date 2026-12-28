/**
 * AI 内容进入「笔记 / 大纲」与「批注」前的自动整理：
 * - outlineFromMarkdown：把 AI 回答的 Markdown 拆成层级大纲（# 标题 → 层级、- / 1. 列表 → 子节点、段落 → 节点），
 *   并去掉 ##、**、` 等标记；写进大纲后可直接以「大纲 / 思维导图」形式查看；
 * - markdownToPlainText：把 Markdown 转成干净的纯文本（用于写入批注），只去掉格式标记、保留段落与列表；
 * - normalizeOutlineNodes：清理 AI 通过工具写入的大纲节点（行内标记、重复兄弟节点）。
 */
import type { ReaderNoteOutlineInput } from './readerNotes'

/** 去掉行内 Markdown 标记（加粗 / 斜体 / 行内代码 / 链接等），保留公式、页码引用与正文。 */
export function stripMarkdownInline(input: string): string {
  let text = (input ?? '').replace(/\u00a0/g, ' ')
  if (!text) return ''
  text = text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_match, label: string) => label.trim())
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?(?:sub|sup|u|mark|small|big|em|strong|b|i)>/gi, '')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/~~([^~\n]+)~~/g, '$1')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, '$1$2')
    .replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1')
  return text.replace(/[ \t]{2,}/g, ' ').trim()
}

/** 提取文本中第一个页码引用（[p.3] / [p.1-2] / [第3页]），用于给节点关联页码。 */
export function pageFromOutlineText(text: string): number | undefined {
  if (!text) return undefined
  const patterns = [
    /\[p{1,2}\.\s*(\d{1,4})(?:\s*[-–—~]\s*\d{1,4})?\]/i,
    /\[第\s*(\d{1,4})(?:\s*[-–—~]\s*\d{1,4})?\s*页\]/,
    /第\s*(\d{1,4})\s*页/
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(text)
    if (!match) continue
    const page = Number(match[1])
    if (Number.isFinite(page) && page >= 1) return Math.floor(page)
  }
  return undefined
}

function cleanHeadingText(raw: string): string {
  return stripMarkdownInline(raw)
    .replace(/\s+#+\s*$/, '')
    .replace(/[：:]\s*$/, '')
    .trim()
}

/** 合并 Markdown 软换行：中文直接拼接，英文之间补空格。 */
function joinWrappedLines(lines: string[]): string {
  let out = ''
  for (const raw of lines) {
    const part = raw.trim()
    if (!part) continue
    if (!out) {
      out = part
      continue
    }
    const needSpace = /[A-Za-z0-9)\].,;:!?]$/.test(out) && /^[A-Za-z0-9([]/.test(part)
    out += needSpace ? ` ${part}` : part
  }
  return out
}

function produceListPrefix(marker: string, depth: number): string {
  const bullet = ['•', '◦', '▪'][Math.min(depth, 2)]
  if (/^[-*+•·]/.test(marker)) return bullet + ' '
  return marker.replace(/\s+$/, '') + ' '
}

function measureIndent(raw: string): number {
  return raw.replace(/\t/g, '  ').length
}

function signature(text: string): string {
  return text.replace(/\s+/g, ' ').replace(/[。；;]\s*$/, '').trim().toLowerCase()
}

const ATX_HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const LIST_LINE_RE = /^([ \t]*)([-*+•·]\s+|\d+[.)]\s+|\d+、\s*|（\d+）\s*|\(\d+\)\s*)(.+)$/
const HR_RE = /^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/
const FENCE_RE = /^\s*(```|~~~)/
const BOLD_LINE_RE = /^(?:\*\*|__)([^*_\n]+?)(?:\*\*|__)[：:]?\s*$/
const TABLE_SEPARATOR_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/

function boldHeadingText(line: string): string | null {
  const match = BOLD_LINE_RE.exec(line.trim())
  if (!match) return null
  const inner = stripMarkdownInline(match[1])
    .replace(/[：:]\s*$/, '')
    .trim()
  if (!inner || inner.length > 48) return null
  if (/[。！？.!?；;，,、]$/.test(inner)) return null
  return inner
}

function isTableLine(line: string): boolean {
  const trimmed = line.trim()
  return trimmed.startsWith('|') && trimmed.indexOf('|', 1) > 0
}

function tableRowText(line: string): string {
  const cells = line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => stripMarkdownInline(cell))
    .filter(Boolean)
  return cells.join(' ｜ ')
}

function isMarkdownTableBlock(lines: string[]): boolean {
  if (lines.length < 2) return false
  return lines.some((line) => TABLE_SEPARATOR_RE.test(line))
}

function convertTableBlock(lines: string[]): string {
  const rows: string[] = []
  for (const line of lines) {
    if (TABLE_SEPARATOR_RE.test(line)) continue
    const row = tableRowText(line)
    if (row) rows.push(row)
  }
  return rows.join('\n')
}

type FlatOutlineBlock = {
  kind: 'heading' | 'item' | 'para' | 'table' | 'code'
  text: string
  depth: number
  page?: number
}

/** 把 AI 回答的 Markdown 解析成嵌套大纲节点（已去除 Markdown 标记并按标题 / 列表分层）。 */
export function outlineFromMarkdown(markdown: string): ReaderNoteOutlineInput[] {
  const raw = (markdown ?? '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) return []
  const lines = raw.split('\n')
  const flat: FlatOutlineBlock[] = []
  let i = 0
  let inCode = false
  let codeLines: string[] = []
  let paraLines: string[] = []
  let blankSinceLast = false
  let rawHeadingStack: Array<{ raw: number; depth: number }> = []
  let realHeadingDepth = 0
  let lastHeadingDepth = 0
  let listIndents: number[] = []
  let lastItem: FlatOutlineBlock | null = null
  let lastItemIndent = 0

  const pushBlock = (block: FlatOutlineBlock) => {
    if (!block.text) return
    flat.push(block)
  }

  const flushParagraph = () => {
    if (paraLines.length === 0) return
    const text = joinWrappedLines(paraLines)
    paraLines = []
    if (!text) return
    const page = pageFromOutlineText(text)
    const block: FlatOutlineBlock = {
      kind: 'para',
      text,
      depth: Math.max(1, lastHeadingDepth + 1),
      ...(page ? { page } : {})
    }
    pushBlock(block)
  }

  const pushHeading = (text: string, depth: number) => {
    if (!text) return
    listIndents = []
    lastItem = null
    lastHeadingDepth = Math.max(1, depth)
    const page = pageFromOutlineText(text)
    pushBlock({
      kind: 'heading',
      text,
      depth: lastHeadingDepth,
      ...(page ? { page } : {})
    })
  }

  // 统一去掉引用块前缀（>），再按普通 Markdown 行处理
  const stripQuote = (line: string): string => line.replace(/^(?:>\s?)+/, '')

  while (i < lines.length) {
    let line = stripQuote(lines[i])

    if (inCode) {
      if (/^\s*(```|~~~)\s*$/.test(line)) {
        inCode = false
        const code = codeLines.join('\n').trimEnd()
        codeLines = []
        if (code) {
          pushBlock({ kind: 'code', text: code, depth: Math.max(1, lastHeadingDepth + 1) })
        }
        lastItem = null
      } else {
        codeLines.push(line)
      }
      i += 1
      continue
    }

    if (!line.trim()) {
      flushParagraph()
      blankSinceLast = true
      i += 1
      continue
    }

    if (FENCE_RE.test(line)) {
      flushParagraph()
      listIndents = []
      lastItem = null
      inCode = true
      codeLines = []
      blankSinceLast = false
      i += 1
      continue
    }

    if (HR_RE.test(line)) {
      flushParagraph()
      listIndents = []
      lastItem = null
      blankSinceLast = false
      i += 1
      continue
    }

    if (isTableLine(line)) {
      flushParagraph()
      listIndents = []
      lastItem = null
      const tableLines: string[] = []
      while (i < lines.length) {
        const next = stripQuote(lines[i])
        if (!isTableLine(next)) break
        tableLines.push(next)
        i += 1
      }
      const text = isMarkdownTableBlock(tableLines)
        ? convertTableBlock(tableLines)
        : tableLines.map((item) => tableRowText(item)).filter(Boolean).join('\n')
      if (text) {
        const page = pageFromOutlineText(text)
        pushBlock({
          kind: 'table',
          text,
          depth: Math.max(1, lastHeadingDepth + 1),
          ...(page ? { page } : {})
        })
      }
      blankSinceLast = false
      continue
    }

    const atx = ATX_HEADING_RE.exec(line)
    if (atx) {
      flushParagraph()
      blankSinceLast = false
      const text = cleanHeadingText(atx[2])
      if (text) {
        const level = atx[1].length
        while (rawHeadingStack.length > 0 && rawHeadingStack[rawHeadingStack.length - 1].raw >= level) {
          rawHeadingStack.pop()
        }
        const depth = rawHeadingStack.length > 0 ? rawHeadingStack[rawHeadingStack.length - 1].depth + 1 : 1
        rawHeadingStack.push({ raw: level, depth })
        realHeadingDepth = depth
        pushHeading(text, depth)
      }
      i += 1
      continue
    }

    const boldHeading = boldHeadingText(line)
    if (boldHeading) {
      flushParagraph()
      blankSinceLast = false
      pushHeading(boldHeading, realHeadingDepth + 1)
      i += 1
      continue
    }

    const listMatch = LIST_LINE_RE.exec(line)
    if (listMatch) {
      flushParagraph()
      blankSinceLast = false
      const indent = measureIndent(listMatch[1])
      const itemText = stripMarkdownInline(listMatch[3])
      if (!itemText) {
        i += 1
        continue
      }
      while (listIndents.length > 0 && listIndents[listIndents.length - 1] > indent) {
        listIndents.pop()
      }
      if (listIndents.length === 0 || listIndents[listIndents.length - 1] < indent) {
        listIndents.push(indent)
      }
      const depth = Math.max(1, lastHeadingDepth + listIndents.length)
      const block: FlatOutlineBlock = { kind: 'item', text: itemText, depth }
      pushBlock(block)
      lastItem = block
      lastItemIndent = indent
      i += 1
      continue
    }

    // 列表项的缩进续行：并入上一个列表节点
    const indent = measureIndent(line.match(/^[ \t]*/)?.[0] ?? '')
    if (lastItem && !blankSinceLast && indent > lastItemIndent) {
      const continuation = stripMarkdownInline(line)
      if (continuation) lastItem.text = joinWrappedLines([lastItem.text, continuation])
      i += 1
      continue
    }

    if (paraLines.length === 0) {
      listIndents = []
      lastItem = null
    }
    const paragraphLine = stripMarkdownInline(line)
    if (paragraphLine) paraLines.push(paragraphLine)
    blankSinceLast = false
    i += 1
  }

  if (inCode) {
    const code = codeLines.join('\n').trimEnd()
    if (code) pushBlock({ kind: 'code', text: code, depth: Math.max(1, lastHeadingDepth + 1) })
  }
  flushParagraph()

  const roots: ReaderNoteOutlineInput[] = []
  const stack: Array<{ depth: number; node: ReaderNoteOutlineInput }> = []
  for (const block of flat) {
    const node: ReaderNoteOutlineInput = {
      text: block.text,
      ...(block.page ? { page: block.page } : {})
    }
    while (stack.length > 0 && stack[stack.length - 1].depth >= block.depth) stack.pop()
    const parent = stack.length > 0 ? stack[stack.length - 1].node : null
    const siblings = parent ? (parent.children ?? (parent.children = [])) : roots
    const previous = siblings[siblings.length - 1]
    if (previous && signature(previous.text) === signature(node.text)) continue
    siblings.push(node)
    stack.push({ depth: block.depth, node })
  }
  return roots
}

/** 把嵌套大纲重新展开成缩进文本（每行 `- 文本`，用于复用大纲粘贴的缩进解析）。 */
export function outlineToIndentedText(nodes: ReaderNoteOutlineInput[]): string {
  const lines: string[] = []
  const walk = (list: ReaderNoteOutlineInput[], depth: number) => {
    for (const node of list) {
      const text = node.text.replace(/\s*\n+\s*/g, ' ').trim()
      if (text) lines.push(`${'  '.repeat(depth)}- ${text}`)
      if (node.children && node.children.length > 0) walk(node.children, depth + 1)
    }
  }
  walk(nodes, 0)
  return lines.join('\n')
}

/** 判断一段文本是否值得按 Markdown 大纲解析（含 # 标题或独立加粗小标题）。 */
export function looksLikeMarkdownOutline(text: string): boolean {
  const raw = (text ?? '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) return false
  if (/(^|\n)\s{0,3}#{1,6}\s+\S/.test(raw)) return true
  return raw.split('\n').some((line) => boldHeadingText(line) !== null)
}

/**
 * 把 Markdown 转为干净的纯文本（用于写入批注）：
 * 去掉 # / ** / ` / 链接语法，标题与段落各占一行，列表保留圆点或原有序号，表格按行展开。
 */
export function markdownToPlainText(markdown: string): string {
  const raw = (markdown ?? '').replace(/\r\n?/g, '\n')
  if (!raw.trim()) return ''
  const lines = raw.split('\n')
  const blocks: string[] = []
  let pendingBlank = false
  let paraLines: string[] = []
  let inCode = false
  let codeLines: string[] = []
  let listIndents: number[] = []

  const pushBlock = (text: string) => {
    if (!text) return
    if (pendingBlank && blocks.length > 0) blocks.push('')
    pendingBlank = false
    blocks.push(text)
  }

  const flushParagraph = () => {
    if (paraLines.length === 0) return
    const text = joinWrappedLines(paraLines)
    paraLines = []
    if (text) pushBlock(text)
  }

  const stripQuote = (line: string): string => line.replace(/^(?:>\s?)+/, '')

  let i = 0
  while (i < lines.length) {
    let line = stripQuote(lines[i])

    if (inCode) {
      if (/^\s*(```|~~~)\s*$/.test(line)) {
        inCode = false
        const code = codeLines.join('\n').trimEnd()
        codeLines = []
        if (code) pushBlock(code)
      } else {
        codeLines.push(line)
      }
      i += 1
      continue
    }

    if (!line.trim()) {
      flushParagraph()
      listIndents = []
      pendingBlank = true
      i += 1
      continue
    }

    if (FENCE_RE.test(line)) {
      flushParagraph()
      inCode = true
      codeLines = []
      i += 1
      continue
    }

    if (HR_RE.test(line)) {
      flushParagraph()
      listIndents = []
      i += 1
      continue
    }

    if (isTableLine(line)) {
      flushParagraph()
      listIndents = []
      const tableLines: string[] = []
      while (i < lines.length) {
        const next = stripQuote(lines[i])
        if (!isTableLine(next)) break
        tableLines.push(next)
        i += 1
      }
      const text = isMarkdownTableBlock(tableLines)
        ? convertTableBlock(tableLines)
        : tableLines.map((item) => tableRowText(item)).filter(Boolean).join('\n')
      if (text) pushBlock(text)
      continue
    }

    const atx = ATX_HEADING_RE.exec(line)
    if (atx) {
      flushParagraph()
      listIndents = []
      const text = cleanHeadingText(atx[2])
      if (text) pushBlock(text)
      i += 1
      continue
    }

    const boldHeading = boldHeadingText(line)
    if (boldHeading) {
      flushParagraph()
      listIndents = []
      pushBlock(boldHeading)
      i += 1
      continue
    }

    const listMatch = LIST_LINE_RE.exec(line)
    if (listMatch) {
      flushParagraph()
      const indent = measureIndent(listMatch[1])
      const content = stripMarkdownInline(listMatch[3])
      if (content) {
        while (listIndents.length > 0 && listIndents[listIndents.length - 1] > indent) {
          listIndents.pop()
        }
        if (listIndents.length === 0 || listIndents[listIndents.length - 1] < indent) {
          listIndents.push(indent)
        }
        const depth = listIndents.length - 1
        const prefix = produceListPrefix(listMatch[2], depth)
        pushBlock(`${'  '.repeat(depth)}${prefix}${content}`)
      }
      i += 1
      continue
    }

    listIndents = []
    const paragraphLine = stripMarkdownInline(line)
    if (paragraphLine) paraLines.push(paragraphLine)
    i += 1
  }

  if (inCode) {
    const code = codeLines.join('\n').trimEnd()
    if (code) pushBlock(code)
  }
  flushParagraph()

  return blocks.join('\n').trim()
}

/** 清理 AI 通过工具写入的大纲节点：去掉行内 Markdown 标记、去掉重复兄弟节点。 */
export function normalizeOutlineNodes(
  nodes: ReaderNoteOutlineInput[],
  depth = 0
): ReaderNoteOutlineInput[] {
  if (!Array.isArray(nodes) || depth > 8) return []
  const out: ReaderNoteOutlineInput[] = []
  const seen = new Set<string>()
  for (const entry of nodes) {
    if (!entry || typeof entry !== 'object') continue
    const rawText = typeof entry.text === 'string' ? entry.text.replace(/\r\n?/g, '\n') : ''
    const text = rawText
      .split('\n')
      .map((line) => stripMarkdownInline(line.replace(/^\s{0,3}#{1,6}\s+/, '')))
      .filter((line) => line.length > 0)
      .join('\n')
      .trim()
    const quote =
      typeof entry.quote === 'string' && entry.quote.trim()
        ? stripMarkdownInline(entry.quote)
        : undefined
    if (!text && !quote) continue
    const key = signature(text || quote || '')
    if (key && seen.has(key)) continue
    if (key) seen.add(key)
    const pageRaw = Number(entry.page)
    const children = Array.isArray(entry.children)
      ? normalizeOutlineNodes(entry.children, depth + 1)
      : []
    out.push({
      text,
      ...(quote ? { quote } : {}),
      ...(Number.isFinite(pageRaw) && pageRaw >= 1 ? { page: Math.floor(pageRaw) } : {}),
      ...(children.length > 0 ? { children } : {})
    })
  }
  return out
}
