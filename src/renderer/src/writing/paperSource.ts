/**
 * 论文源码（LaTeX 子集）与论文数据之间的双向转换：
 * - buildPaperSource：把论文 + 大纲/思维导图合成左侧源码，大纲节点会变成 \section / \subsection 等章节，
 *   正文内容按标题匹配填入对应章节，只有大纲没有正文的章节留空等待填写；
 * - parsePaperSource：把编辑后的源码解析回标题、作者、摘要、关键词与正文富文本 HTML；
 * - 生成的源码可以直接作为左侧编辑区内容，解析结果会实时回写到论文并用于右侧排版预览。
 */
import type { WritingBlock } from '../../../shared/writingTypes'
import type { WritingExportPaperInput } from './paperExport'
import { paperToBlocks } from './paperExport'
import type { WritingOutlineNode, WritingReference } from './writingStore'
import {
  blocksToLatex,
  escapeLatex,
  escapeHtmlText,
  parseLatexInline,
  splitTableCells,
  type ImageAsset,
  type ImageAssetMap
} from './latexSyntax'

export type ParsedPaperSource = {
  title: string
  authors: string
  affiliation: string
  abstract: string
  keywords: string[]
  content: string
}

export type PaperSourceBuild = {
  text: string
  images: ImageAssetMap
  /** 参考文献 id → \cite 键（ref1、ref2…）。 */
  citeKeys: Record<string, string>
}

export type PaperSourceContext = {
  images?: ImageAssetMap
  references?: WritingReference[]
  citeKeys?: Record<string, string>
}

export function normalizeHeading(value: string): string {
  return String(value || '')
    .replace(/\s+/g, '')
    .replace(/[：:。.、,，;；]/g, '')
    .toLowerCase()
}

function headingText(block: WritingBlock): string {
  if (block.type !== 'heading') return ''
  return (block.runs || []).map((run) => run.text || '').join('')
}

/**
 * 大纲决定章节顺序与层级；已有正文中标题相同的章节内容会被搬到对应大纲节点下，
 * 不在大纲里的内容保留在文末，避免编辑源码时意外丢内容。
 */
export function mergeOutlineBlocks(blocks: WritingBlock[], outline: WritingOutlineNode[]): WritingBlock[] {
  if (!outline || outline.length === 0) return blocks
  const preamble: WritingBlock[] = []
  type Section = { block: WritingBlock; body: WritingBlock[] }
  const sections: Section[] = []
  const queues = new Map<string, Section[]>()
  let current: Section | null = null
  for (const block of blocks) {
    if (block.type === 'heading') {
      current = { block, body: [] }
      sections.push(current)
      const key = normalizeHeading(headingText(block))
      const queue = queues.get(key) || []
      queue.push(current)
      queues.set(key, queue)
      continue
    }
    if (current) current.body.push(block)
    else preamble.push(block)
  }
  const out: WritingBlock[] = []
  out.push(...preamble)
  const consumed = new Set<Section>()
  const walk = (nodes: WritingOutlineNode[], depth: number): void => {
    for (const node of nodes) {
      const text = String(node.text || '').trim()
      if (text) {
        const level = Math.min(4, Math.max(1, depth)) as 1 | 2 | 3 | 4
        out.push({ type: 'heading', level, runs: [{ text }] })
        const key = normalizeHeading(text)
        const queue = queues.get(key)
        const match = queue?.shift()
        if (match) {
          consumed.add(match)
          out.push(...match.body)
        }
      }
      if (node.children?.length) walk(node.children, depth + 1)
    }
  }
  walk(outline, 1)
  for (const section of sections) {
    if (!consumed.has(section)) {
      out.push(section.block)
      out.push(...section.body)
    }
  }
  return out
}

/**
 * 合成左侧源码：标题 / 作者 / 摘要 / 关键词 + 大纲章节 + 正文。
 * 没有正文的大纲节点只输出标题，方便按大纲逐节填写。
 */
export function buildPaperSource(
  input: WritingExportPaperInput,
  outline: WritingOutlineNode[],
  references: WritingReference[] = []
): PaperSourceBuild {
  const citeKeys: Record<string, string> = {}
  references.forEach((ref, index) => {
    citeKeys[ref.id] = `ref${index + 1}`
  })
  const images: ImageAssetMap = {}
  let imageSeq = 0
  const blocks = mergeOutlineBlocks(paperToBlocks(input.content || ''), outline || [])
  const body = blocksToLatex(blocks, {
    sectionStar: true,
    citeKeys,
    onImage: (asset: ImageAsset) => {
      imageSeq += 1
      const ext = /^data:image\/([a-z0-9.+-]+);/i.exec(asset.src || '')?.[1]
      const name = `img${imageSeq}.${ext === 'jpeg' ? 'jpg' : ext || 'png'}`
      images[name] = { ...asset, name }
      return `\\includegraphics[width=0.8\\linewidth]{${name}}`
    }
  })
  const chunks: string[] = []
  const title = String(input.title || '').trim()
  const authors = String(input.authors || '').trim()
  const affiliation = String(input.affiliation || '').trim()
  const abstract = String(input.abstract || '').trim()
  const keywords = (input.keywords || []).map((item) => String(item || '').trim()).filter(Boolean)
  chunks.push(`\\title{${escapeLatex(title)}}`)
  if (authors) chunks.push(`\\author{${escapeLatex(authors)}}`)
  if (affiliation) chunks.push(`\\affiliation{${escapeLatex(affiliation)}}`)
  chunks.push('\\begin{document}')
  chunks.push('\\maketitle')
  if (abstract) {
    const paragraphs = abstract
      .split(/\n+/)
      .map((line) => escapeLatex(line.trim()))
      .filter(Boolean)
    if (paragraphs.length) {
      chunks.push(`\\begin{abstract}\n${paragraphs.join('\n\n')}\n\\end{abstract}`)
    }
  }
  if (keywords.length) {
    chunks.push(`\\keywords{${keywords.map((item) => escapeLatex(item)).join('；')}}`)
  }
  if (body.trim()) chunks.push(body.trim())
  if (references.length) {
    chunks.push('\\bibliographystyle{plain}')
    chunks.push('\\bibliography{refs}')
  }
  chunks.push('\\end{document}')
  return { text: `${chunks.join('\n\n')}\n`, images, citeKeys }
}

// ---------------------------------------------------------------- 解析

function joinSourceLines(lines: string[]): string {
  let out = ''
  const cjk = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (!out) {
      out = line
      continue
    }
    const prev = out[out.length - 1]
    const next = line[0]
    if (out.endsWith('\\')) out += line
    else if (cjk.test(prev) || cjk.test(next)) out += line
    else out += ` ${line}`
  }
  return out
}

function isBlockStart(line: string): boolean {
  return /^\\(begin|end|title|author|affiliation|keywords|section|subsection|subsubsection|paragraph|includegraphics|rule|hrule|item)(?![a-zA-Z])/.test(
    line
  )
}

export function parsePaperSource(source: string, context: PaperSourceContext = {}): ParsedPaperSource {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n')
  const state = {
    title: '',
    authors: '',
    affiliation: '',
    abstract: '',
    keywords: [] as string[]
  }
  const images = context.images || {}
  const references = context.references || []
  const reverseCite = new Map<string, string>()
  for (const [id, key] of Object.entries(context.citeKeys || {})) {
    reverseCite.set(key, id)
  }
  const citeIndex = new Map<string, number>()
  references.forEach((ref, index) => citeIndex.set(ref.id, index))

  const resolveCite = (rawKeys: string): string => {
    const keys = String(rawKeys || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    return keys
      .map((key) => {
        const id = reverseCite.get(key) || key
        const index = citeIndex.get(id)
        if (index === undefined) return `[${escapeHtmlText(key)}]`
        const safeId = escapeHtmlText(id).replace(/"/g, '&quot;')
        return `<sup data-cite-id="${safeId}">[${index + 1}]</sup>`
      })
      .join('')
  }
  const inlineOpts = { resolveCite }

  const plainFromLatex = (value: string): string => {
    const html = parseLatexInline(value, inlineOpts)
    try {
      return (new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html').body.textContent || '').trim()
    } catch {
      return html.replace(/<[^>]+>/g, '').trim()
    }
  }

  const consumeBraced = (start: number, offset: number): { arg: string; next: number } => {
    let buffer = ''
    let depth = 0
    let started = false
    let lineIdx = start
    let pos = offset
    while (lineIdx < lines.length) {
      const line = lines[lineIdx]
      if (!started) {
        while (pos < line.length && /\s/.test(line[pos])) pos += 1
        if (pos >= line.length) {
          lineIdx += 1
          pos = 0
          if (lineIdx < lines.length) buffer += '\n'
          continue
        }
        if (line[pos] === '{') {
          started = true
          depth = 1
          pos += 1
        } else {
          return { arg: line.slice(pos), next: lineIdx + 1 }
        }
      }
      while (pos < line.length) {
        const ch = line[pos]
        if (ch === '\\') {
          if (pos + 1 < line.length) {
            buffer += ch + line[pos + 1]
            pos += 2
          } else {
            buffer += ch
            pos += 1
          }
          continue
        }
        if (ch === '{') {
          depth += 1
          buffer += ch
          pos += 1
          continue
        }
        if (ch === '}') {
          depth -= 1
          if (depth === 0) return { arg: buffer, next: lineIdx + 1 }
          buffer += ch
          pos += 1
          continue
        }
        buffer += ch
        pos += 1
      }
      lineIdx += 1
      if (lineIdx < lines.length) buffer += '\n'
      pos = 0
    }
    return { arg: buffer, next: lineIdx }
  }

  const collectEnv = (start: number, env: string): { inner: string[]; next: number } => {
    const beginToken = `\\begin{${env}}`
    const endToken = `\\end{${env}}`
    const firstLine = lines[start]
    const beginAt = firstLine.indexOf(beginToken)
    let line = beginAt >= 0 ? firstLine.slice(beginAt + beginToken.length) : firstLine
    let depth = 1
    const inner: string[] = []
    let i = start
    while (true) {
      let pos = 0
      let outLine = ''
      let ended = false
      while (pos <= line.length) {
        const b = line.indexOf(beginToken, pos)
        const e = line.indexOf(endToken, pos)
        if (b < 0 && e < 0) {
          outLine += line.slice(pos)
          break
        }
        const nextPos = b < 0 ? e : e < 0 ? b : Math.min(b, e)
        outLine += line.slice(pos, nextPos)
        if (nextPos === e) {
          depth -= 1
          pos = nextPos + endToken.length
          if (depth === 0) {
            ended = true
            break
          }
        } else {
          depth += 1
          pos = nextPos + beginToken.length
        }
      }
      if (ended) {
        if (outLine.trim()) inner.push(outLine)
        return { inner, next: i + 1 }
      }
      if (i > start) inner.push(outLine)
      else if (outLine.trim()) inner.push(outLine)
      i += 1
      if (i >= lines.length) return { inner, next: i }
      line = lines[i]
    }
  }

  const paragraphsFromLines = (inner: string[]): string[] => {
    const paragraphs: string[] = []
    let buf: string[] = []
    const flush = (): void => {
      if (!buf.length) return
      paragraphs.push(plainFromLatex(joinSourceLines(buf)))
      buf = []
    }
    for (const raw of inner) {
      const t = raw.trim()
      if (!t) {
        flush()
        continue
      }
      if (t.startsWith('%')) continue
      buf.push(t)
    }
    flush()
    return paragraphs.filter(Boolean)
  }

  const parseListItems = (inner: string[]): string[] => {
    const items: string[] = []
    let current: string[] | null = null
    for (const raw of inner) {
      const line = raw.trim()
      if (!line || line.startsWith('%')) continue
      const match = /^\\item(?:\[[^\]]*\])?\s*(.*)$/.exec(line)
      if (match) {
        if (current) items.push(joinSourceLines(current))
        current = []
        if (match[1].trim()) current.push(match[1].trim())
      } else if (current) {
        current.push(line)
      } else {
        current = [line]
      }
    }
    if (current) items.push(joinSourceLines(current))
    return items.map((item) => parseLatexInline(item, inlineOpts).trim()).filter(Boolean)
  }

  const parseTabular = (inner: string[]): string => {
    let rowsInput = inner.map((line) => line.trim())
    if (rowsInput.length && /^\{[^}]*\}$/.test(rowsInput[0])) rowsInput = rowsInput.slice(1)
    const rows: string[][] = []
    let header = false
    let boundaryRow = -1
    for (const rawLine of rowsInput) {
      if (!rawLine) continue
      if (/^(\\hline\s*)+$/.test(rawLine)) {
        boundaryRow = rows.length
        continue
      }
      let rowText = rawLine.replace(/\\hline/g, '').trim()
      if (!rowText) continue
      if (/\\\\\s*$/.test(rowText)) rowText = rowText.replace(/\\\\\s*$/, '').trim()
      if (!rowText) continue
      if (rows.length === 1 && boundaryRow === 1) header = true
      const cells = splitTableCells(rowText).map((cell) =>
        parseLatexInline(cell.trim(), inlineOpts).trim()
      )
      if (cells.length) rows.push(cells)
    }
    if (!rows.length) return ''
    const cols = Math.max(...rows.map((row) => row.length))
    const padRow = (row: string[]): string[] =>
      Array.from({ length: cols }, (_, index) => row[index] ?? '')
    const cellHtml = (tag: 'td' | 'th', content: string): string =>
      `<${tag}>${content || '<br/>'}</${tag}>`
    let html = '<table>'
    if (header) {
      const [head, ...body] = rows
      html += `<thead><tr>${padRow(head).map((cell) => cellHtml('th', cell)).join('')}</tr></thead>`
      html += `<tbody>${body
        .map((row) => `<tr>${padRow(row).map((cell) => cellHtml('td', cell)).join('')}</tr>`)
        .join('')}</tbody>`
    } else {
      html += `<tbody>${rows
        .map((row) => `<tr>${padRow(row).map((cell) => cellHtml('td', cell)).join('')}</tr>`)
        .join('')}</tbody>`
    }
    html += '</table>'
    return html
  }

  const parseBlocks = (blockLines: string[], options: { top: boolean; align?: 'center' | 'right' }): string => {
    const parts: string[] = []
    const alignStyle =
      options.align === 'center'
        ? ' style="text-align:center"'
        : options.align === 'right'
          ? ' style="text-align:right"'
          : ''
    let i = 0
    while (i < blockLines.length) {
      const raw = blockLines[i]
      const line = raw.trim()
      if (!line || line.startsWith('%')) {
        i += 1
        continue
      }
      if (options.top && /^\\(?:bibliographystyle|bibliography)(?![a-zA-Z])/.test(line)) {
        i += 1
        continue
      }

      if (options.top) {
        const fm = /^\\(title|author|affiliation|keywords)(?![a-zA-Z])/.exec(line)
        if (fm) {
          const cmd = fm[1]
          const idx = raw.indexOf(`\\${cmd}`)
          const res = consumeBraced(i, idx + 1 + cmd.length)
          const plain = plainFromLatex(res.arg)
          if (cmd === 'title') state.title = plain
          else if (cmd === 'author') state.authors = plain
          else if (cmd === 'affiliation') state.affiliation = plain
          else {
            state.keywords = plain
              .split(/[;；,，]/)
              .map((item) => item.trim())
              .filter(Boolean)
          }
          i = res.next
          continue
        }
      }

      const hm = /^\\(section|subsection|subsubsection|paragraph)\*?(?![a-zA-Z])/.exec(line)
      if (hm) {
        const idx = raw.indexOf(`\\${hm[1]}`)
        let prefix = idx + 1 + hm[1].length
        if (raw[prefix] === '*') prefix += 1
        const res = consumeBraced(i, prefix)
        const level = hm[1] === 'section' ? 1 : hm[1] === 'subsection' ? 2 : hm[1] === 'subsubsection' ? 3 : 4
        const html = parseLatexInline(res.arg, inlineOpts).trim()
        if (html) parts.push(`<h${level}>${html}</h${level}>`)
        i = res.next
        continue
      }

      const envMatch = /^\\begin\{([a-zA-Z*]+)\}/.exec(line)
      if (envMatch) {
        const env = envMatch[1]
        if (env === 'abstract' && options.top) {
          const res = collectEnv(i, 'abstract')
          state.abstract = paragraphsFromLines(res.inner).join('\n')
          i = res.next
          continue
        }
        const res = collectEnv(i, env)
        if (env === 'itemize' || env === 'enumerate') {
          const items = parseListItems(res.inner)
          if (items.length) {
            const tag = env === 'enumerate' ? 'ol' : 'ul'
            parts.push(`<${tag}>${items.map((item) => `<li>${item}</li>`).join('')}</${tag}>`)
          }
        } else if (env === 'document') {
          const inner = parseBlocks(res.inner, { top: true, align: options.align })
          if (inner.trim()) parts.push(inner)
        } else if (env === 'quote') {
          const inner = parseBlocks(res.inner, { top: false, align: options.align })
          if (inner.trim()) parts.push(`<blockquote>${inner}</blockquote>`)
        } else if (env === 'verbatim') {
          parts.push(`<pre><code>${escapeHtmlText(res.inner.join('\n'))}</code></pre>`)
        } else if (env === 'tabular') {
          const table = parseTabular(res.inner)
          if (table) parts.push(table)
        } else if (env === 'center' || env === 'flushright') {
          const inner = parseBlocks(res.inner, {
            top: false,
            align: env === 'center' ? 'center' : 'right'
          })
          if (inner.trim()) parts.push(inner)
        } else {
          const inner = parseBlocks(res.inner, { top: false, align: options.align })
          if (inner.trim()) parts.push(inner)
        }
        i = res.next
        continue
      }

      if (/^\\end\{/.test(line)) {
        i += 1
        continue
      }

      const incMatch = /^\\includegraphics(?:\[[^\]]*\])?\{([^}]*)\}/.exec(line)
      if (incMatch) {
        const key = incMatch[1].trim()
        const asset = images[key]
        if (asset) {
          const attrs = [
            `src="${escapeHtmlText(asset.src).replace(/"/g, '&quot;')}"`,
            `alt="${escapeHtmlText(asset.alt || '').replace(/"/g, '&quot;')}"`
          ]
          if (asset.width) attrs.push(`width="${Math.round(asset.width)}"`)
          if (asset.height) attrs.push(`height="${Math.round(asset.height)}"`)
          parts.push(`<p${alignStyle}><img ${attrs.join(' ')}/></p>`)
        }
        i += 1
        continue
      }

      if (/^\\rule\{[^}]*\}\{[^}]*\}/.test(line) || /^\\hrule(?![a-zA-Z])/.test(line)) {
        parts.push('<hr/>')
        i += 1
        continue
      }

      const paraLines: string[] = []
      while (i < blockLines.length) {
        const t = blockLines[i].trim()
        if (!t) break
        if (t.startsWith('%')) break
        if (paraLines.length > 0 && isBlockStart(t)) break
        paraLines.push(t)
        i += 1
      }
      const text = parseLatexInline(joinSourceLines(paraLines), inlineOpts).trim()
      if (text) parts.push(`<p${alignStyle}>${text}</p>`)
    }
    return parts.join('\n')
  }

  const content = parseBlocks(lines, { top: true })
  return { ...state, content }
}

/** 从正文标题重建大纲（保留已有节点 id）；用于源码里改标题时同步大纲与思维导图。 */
export function outlineFromContent(content: string, previous: WritingOutlineNode[] = []): WritingOutlineNode[] {
  if (!content) return []
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(`<div>${content}</div>`, 'text/html')
  } catch {
    return []
  }
  const headings = Array.from(doc.querySelectorAll('h1, h2, h3, h4'))
    .map((node) => ({
      level: Math.min(4, Math.max(1, Number(node.tagName.slice(1)) || 1)),
      text: (node.textContent || '').replace(/\s+/g, ' ').trim()
    }))
    .filter((heading) => Boolean(heading.text))
  if (!headings.length) return []
  const idQueues = new Map<string, string[]>()
  const collect = (nodes: WritingOutlineNode[]): void => {
    for (const node of nodes || []) {
      const key = normalizeHeading(node.text)
      const queue = idQueues.get(key) || []
      queue.push(node.id)
      idQueues.set(key, queue)
      if (node.children?.length) collect(node.children)
    }
  }
  collect(previous)
  let seq = 0
  const nextId = (): string => {
    seq += 1
    return `out-${Date.now().toString(36)}-${seq}-${Math.random().toString(36).slice(2, 6)}`
  }
  const roots: WritingOutlineNode[] = []
  const stack: Array<{ level: number; node: WritingOutlineNode }> = []
  for (const heading of headings) {
    const queue = idQueues.get(normalizeHeading(heading.text))
    const id = queue && queue.length > 0 ? queue.shift() || nextId() : nextId()
    const node: WritingOutlineNode = { id, text: heading.text, children: [] }
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop()
    if (stack.length === 0) roots.push(node)
    else stack[stack.length - 1].node.children.push(node)
    stack.push({ level: heading.level, node })
  }
  return roots
}
