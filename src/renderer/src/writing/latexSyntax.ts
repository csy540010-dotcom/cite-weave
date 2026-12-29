/**
 * 论文 LaTeX 子集语法：
 * - 供「排版工作室」左侧源码与正文富文本互转，以及 LaTeX 文件导出复用；
 * - 只覆盖论文常用结构：标题/小节、段落、列表、引用、代码、表格、图片、行内格式与 \cite；
 * - 解析尽量宽松，识别不了的命令会被忽略而不是报错，避免用户改源码时把整篇内容弄丢。
 */
import type { WritingBlock, WritingRun } from '../../../shared/writingTypes'

export type ImageAsset = {
  /** 写入编译工作目录时的文件名（含扩展名）。 */
  name?: string
  src: string
  alt: string
  width?: number
  height?: number
}

export type ImageAssetMap = Record<string, ImageAsset>

export type LatexInlineOptions = {
  /** 把 \cite{key} 转成正文 HTML（默认输出 [key] 文本）。 */
  resolveCite?: (keyText: string) => string
  /** 高亮命令：源码用 \hl{...}，导出 .tex 时用 \colorbox{yellow}{...}。 */
  highlight?: 'hl' | 'colorbox'
}

export type LatexBlockOptions = LatexInlineOptions & {
  /** 引用条目 id → LaTeX \cite 键。 */
  citeKeys?: Record<string, string>
  /** 图片块转 LaTeX 代码块（由调用方决定如何登记资源）。 */
  onImage?: (asset: ImageAsset) => string
  /** cite：输出 \cite{key}（源码编辑用）；text：按已排版文本输出（.tex 导出用，避免未定义引用键）。 */
  renderCitations?: 'cite' | 'text'
  /** 标题使用 \section* 不自动编号（大纲文本已自带编号时避免重复）。 */
  sectionStar?: boolean
}

export function escapeLatex(value: string): string {
  const map: Record<string, string> = {
    '\\': '\\textbackslash{}',
    '{': '\\{',
    '}': '\\}',
    '%': '\\%',
    '&': '\\&',
    '#': '\\#',
    '_': '\\_',
    $: '\\$',
    '^': '\\textasciicircum{}',
    '~': '\\textasciitilde{}'
  }
  return String(value ?? '').replace(/[\\{}%&#_$^~]/g, (ch) => map[ch] || ch)
}

export function escapeHtmlText(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeHtmlAttr(value: string): string {
  return escapeHtmlText(value).replace(/'/g, '&#39;')
}

/** 把 LaTeX 原始参数里的转义还原成普通文本（用于 \href 地址等）。 */
export function unescapeLatexRaw(value: string): string {
  return String(value ?? '')
    .replace(/\\textbackslash\{\}/g, '\\')
    .replace(/\\textasciicircum\{\}/g, '^')
    .replace(/\\textasciitilde\{\}/g, '~')
    .replace(/\\([{}%&#_$])/g, '$1')
}

function textToLatex(text: string): string {
  return String(text ?? '')
    .split('\n')
    .map((line) => escapeLatex(line))
    .join(' \\\\ ')
}

export function runsToLatex(runs: WritingRun[], options: LatexBlockOptions = {}): string {
  return (runs || [])
    .map((run) => {
      if (run.citeId && options.renderCitations !== 'text') {
        const key = options.citeKeys?.[run.citeId] || run.citeId
        return `\\cite{${escapeLatex(key)}}`
      }
      let out = textToLatex(run.text || '')
      if (run.code) out = `\\texttt{${out}}`
      if (run.bold) out = `\\textbf{${out}}`
      if (run.italic) out = `\\emph{${out}}`
      if (run.underline) out = `\\underline{${out}}`
      if (run.strike) out = `\\sout{${out}}`
      if (run.highlight) {
        out = options.highlight === 'colorbox' ? `\\colorbox{yellow}{${out}}` : `\\hl{${out}}`
      }
      if (run.sub) out = `\\textsubscript{${out}}`
      if (run.sup) out = `\\textsuperscript{${out}}`
      if (run.link) out = `\\href{${escapeLatex(run.link)}}{${out}}`
      return out
    })
    .join('')
}

function tableToLatex(block: Extract<WritingBlock, { type: 'table' }>, options: LatexBlockOptions): string {
  const rows = (block.rows || []).filter((row) => row && row.length > 0)
  if (!rows.length) return ''
  const cols = Math.max(...rows.map((row) => row.length))
  if (!cols) return ''
  const spec = 'c'.repeat(cols)
  const renderRow = (row: WritingRun[][]): string => {
    const cells = Array.from({ length: cols }, (_, col) =>
      runsToLatex(row[col] || [], options).replace(/\n/g, ' ')
    )
    return `${cells.join(' & ')} \\\\`
  }
  const lines: string[] = [`\\begin{tabular}{${spec}}`, '\\hline']
  const headerRow = block.header ? rows[0] : null
  const bodyRows = block.header ? rows.slice(1) : rows
  if (headerRow) {
    lines.push(renderRow(headerRow))
    if (bodyRows.length) lines.push('\\hline')
  }
  bodyRows.forEach((row) => lines.push(renderRow(row)))
  lines.push('\\hline', '\\end{tabular}')
  return lines.join('\n')
}

/** 把结构化论文区块转成 LaTeX 正文（不含 \documentclass 等导言区）。 */
export function blocksToLatex(blocks: WritingBlock[], options: LatexBlockOptions = {}): string {
  const chunks: string[] = []
  for (const block of blocks || []) {
    switch (block.type) {
      case 'heading': {
        const cmds = ['', 'section', 'subsection', 'subsubsection', 'paragraph'] as const
        const cmd = cmds[Math.min(4, Math.max(1, block.level))]
        const text = runsToLatex(block.runs, options)
        if (text.trim()) chunks.push(`\\${cmd}${options.sectionStar ? '*' : ''}{${text}}`)
        break
      }
      case 'paragraph': {
        const text = runsToLatex(block.runs, options)
        if (!text.trim()) break
        if (block.align === 'center') chunks.push(`\\begin{center}\n${text}\n\\end{center}`)
        else if (block.align === 'right') chunks.push(`\\begin{flushright}\n${text}\n\\end{flushright}`)
        else chunks.push(text)
        break
      }
      case 'quote': {
        const text = runsToLatex(block.runs, options)
        if (text.trim()) chunks.push(`\\begin{quote}\n${text}\n\\end{quote}`)
        break
      }
      case 'code':
        chunks.push(`\\begin{verbatim}\n${block.text || ''}\n\\end{verbatim}`)
        break
      case 'list': {
        const env = block.ordered ? 'enumerate' : 'itemize'
        const items = (block.items || [])
          .map((item) => `\\item ${runsToLatex(item, options)}`)
          .join('\n')
        chunks.push(`\\begin{${env}}\n${items}\n\\end{${env}}`)
        break
      }
      case 'table': {
        const table = tableToLatex(block, options)
        if (table) chunks.push(table)
        break
      }
      case 'image': {
        const asset: ImageAsset = {
          src: block.src || '',
          alt: block.alt || '',
          width: block.width,
          height: block.height
        }
        const out = options.onImage?.(asset)
        if (out) chunks.push(out)
        break
      }
      case 'hr':
        chunks.push('\\begin{center}\n\\rule{0.5\\linewidth}{0.4pt}\n\\end{center}')
        break
      default:
        break
    }
  }
  return chunks.join('\n\n')
}

/** 按未转义的 & 拆分表格行（\& 不拆）。 */
export function splitTableCells(rowText: string): string[] {
  const cells: string[] = []
  let current = ''
  let i = 0
  while (i < rowText.length) {
    const ch = rowText[i]
    if (ch === '\\') {
      current += ch
      if (i + 1 < rowText.length) {
        current += rowText[i + 1]
        i += 2
        continue
      }
      i += 1
      continue
    }
    if (ch === '&') {
      cells.push(current)
      current = ''
      i += 1
      continue
    }
    current += ch
    i += 1
  }
  cells.push(current)
  return cells
}

/** 解析行内 LaTeX 子集，输出安全 HTML。 */
export function parseLatexInline(input: string, options: LatexInlineOptions = {}): string {
  const text = String(input ?? '')
  let i = 0
  const len = text.length
  const esc = (ch: string): string => escapeHtmlText(ch)

  const parseSequence = (stopOnBrace: boolean): string => {
    let out = ''
    while (i < len) {
      const ch = text[i]
      if (stopOnBrace && ch === '}') break
      if (ch === '\\') {
        const next = text[i + 1]
        if (next === undefined) {
          i += 1
          out += '\\'
          continue
        }
        if (next === '\\') {
          i += 2
          out += '<br/>'
          continue
        }
        if ('{}%&#_$'.includes(next)) {
          i += 2
          out += esc(next)
          continue
        }
        if (next === ' ' || next === ',' || next === ';' || next === ':') {
          i += 2
          out += ' '
          continue
        }
        if (/[a-zA-Z]/.test(next)) {
          let j = i + 1
          while (j < len && /[a-zA-Z]/.test(text[j])) j += 1
          const name = text.slice(i + 1, j)
          i = j
          switch (name) {
            case 'textbf':
              out += `<strong>${parseGroup()}</strong>`
              break
            case 'textit':
            case 'emph':
              out += `<em>${parseGroup()}</em>`
              break
            case 'underline':
              out += `<u>${parseGroup()}</u>`
              break
            case 'sout':
              out += `<s>${parseGroup()}</s>`
              break
            case 'texttt':
              out += `<code>${parseGroup()}</code>`
              break
            case 'textsuperscript':
              out += `<sup>${parseGroup()}</sup>`
              break
            case 'textsubscript':
              out += `<sub>${parseGroup()}</sub>`
              break
            case 'hl':
              out += `<mark>${parseGroup()}</mark>`
              break
            case 'colorbox':
              // \colorbox{yellow}{内容}
              parseRawArg()
              out += `<mark>${parseGroup()}</mark>`
              break
            case 'href': {
              const url = unescapeLatexRaw(parseRawArg().trim())
              const label = parseGroup()
              out += `<a href="${escapeHtmlAttr(url)}">${label || esc(url)}</a>`
              break
            }
            case 'cite': {
              const key = parseRawArg().trim()
              out += options.resolveCite ? options.resolveCite(key) : `[${esc(key)}]`
              break
            }
            case 'textbackslash':
              out += '\\'
              break
            case 'textasciitilde':
              out += '~'
              break
            case 'textasciicircum':
              out += '^'
              break
            default:
              // 未识别命令：忽略命令本身，后面若跟 {参数} 会作为普通文本继续解析
              break
          }
          continue
        }
        i += 2
        out += esc(next)
        continue
      }
      if (ch === '{') {
        i += 1
        const inner = parseSequence(true)
        if (text[i] === '}') i += 1
        out += inner
        continue
      }
      if (ch === '}') {
        i += 1
        continue
      }
      if (ch === '&') {
        i += 1
        out += '&amp;'
        continue
      }
      if (ch === '~') {
        i += 1
        out += ' '
        continue
      }
      out += esc(ch)
      i += 1
    }
    return out
  }

  const skipSpaces = (): void => {
    while (i < len && /\s/.test(text[i])) i += 1
  }

  function parseRawArg(): string {
    skipSpaces()
    if (text[i] !== '{') return ''
    i += 1
    const start = i
    let depth = 1
    while (i < len) {
      const ch = text[i]
      if (ch === '\\') {
        i += 2
        continue
      }
      if (ch === '{') depth += 1
      else if (ch === '}') {
        depth -= 1
        if (depth === 0) {
          const raw = text.slice(start, i)
          i += 1
          return raw
        }
      }
      i += 1
    }
    return text.slice(start)
  }

  function parseGroup(): string {
    skipSpaces()
    if (text[i] !== '{') return ''
    i += 1
    const inner = parseSequence(true)
    if (text[i] === '}') i += 1
    return inner
  }

  return parseSequence(false)
}
