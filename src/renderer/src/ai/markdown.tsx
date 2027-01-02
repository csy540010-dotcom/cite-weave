/**
 * 轻量 Markdown 渲染（用于 AI 回答，完全由 React 节点构成，不使用 innerHTML）：
 * - 支持段落、标题、列表、引用、代码块（常见语言高亮 + 一键复制）、行内代码、加粗/斜体与链接；
 * - 数学公式：$...$ 行内公式与 $$...$$ 块级公式由 KaTeX 渲染；
 * - 将 [p.3] / [p.3-5] / [第3页] 渲染为可点击的页码按钮，用于跳回 PDF 对应页。
 */
import { Fragment, useState, type ReactElement, type ReactNode } from 'react'
import katex from 'katex'
import { UiIcon } from '../components/UiIcon'
import 'katex/dist/katex.min.css'

export type MarkdownOptions = {
  onCite?: (page: number) => void
  onOpenLink?: (url: string) => void
  /** 代码块（尤其是 AI 整理出的 text / TXT）一键原样写入当前文献注释 */
  onSaveCodeBlock?: (code: string) => void | Promise<void>
}

const INLINE_PATTERN =
  /(\*\*[^*\n]+\*\*|`[^`\n]+`|\*[^*\n]+\*|\$(?:[^$\n\\]|\\.){1,160}?\$|\\\((?:(?:\\[^\n])|[^\\\n]){1,400}?\\\)|\\\[(?:(?:\\[^\n])|[^\\\n]){1,400}?\\\]|\[(?:p{1,2}\.\s*\d{1,4}(?:\s*[-–—~]\s*\d{1,4})?|第\s*\d{1,4}(?:\s*[-–—~]\s*\d{1,4})?\s*页)\]|\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))/g

function parseCitation(token: string): { start: number; end: number } | null {
  const match = token.match(
    /^\[(?:p{1,2}\.\s*(\d{1,4})(?:\s*[-–—~]\s*(\d{1,4}))?|第\s*(\d{1,4})(?:\s*[-–—~]\s*(\d{1,4}))?\s*页)\]$/
  )
  if (!match) return null
  const start = Number(match[1] ?? match[3])
  const rawEnd = Number(match[2] ?? match[4] ?? start)
  if (!Number.isFinite(start) || start < 1) return null
  const end = Number.isFinite(rawEnd) ? Math.max(start, Math.min(rawEnd, 9999)) : start
  return { start: Math.min(start, 9999), end }
}

function looksLikeMath(latex: string): boolean {
  const value = latex.trim()
  if (!value) return false
  // 常见单字母变量（如 $x$、$v$、$dx$）同样按公式渲染；含数字开头（如 $5$）时仍按金额处理
  if (/^[A-Za-z]{1,2}$/.test(value)) return true
  return /\\[a-zA-Z]+|[_^=<>+\-*/']|\\(frac|sum|int|sqrt|alpha|beta|gamma|lambda|mu|sigma|theta|pi)/.test(
    value
  )
}

function MathFormula({
  latex,
  display
}: {
  latex: string
  display?: boolean
}): ReactElement {
  let html = ''
  try {
    html = katex.renderToString(latex.trim(), {
      displayMode: Boolean(display),
      throwOnError: false,
      strict: 'ignore',
      trust: false
    })
  } catch {
    html = ''
  }
  if (!html) {
    return (
      <code className="cw-ai-code">{display ? `$$${latex}$$` : `$${latex}$`}</code>
    )
  }
  return (
    <span
      className={display ? 'cw-ai-math-block' : 'cw-ai-math-inline'}
      // KaTeX 输出由本地库生成，且已禁用 trust 扩展与输入劫持
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

// ---------------------------------------------------------------- 代码高亮

const KEYWORDS = new Set(
  (
    'function const let var return if else for while class import from export default async await ' +
    'try catch finally throw new type interface extends implements public private protected static ' +
    'def lambda none true false pass break continue in is not and or with as yield self struct impl ' +
    'fn mut pub match enum trait use mod crate package func go defer fallthrough chan range select ' +
    'case switch do sizeof include namespace using void int float double char bool boolean long short ' +
    'string number any unknown never readonly null undefined print echo ' +
    'select where join group order by limit insert into values update set delete create table and ' +
    'count sum avg max min distinct union all left inner outer on like as between exists'
  ).split(/\s+/)
)

function isPlainLang(lang: string): boolean {
  const value = lang.toLowerCase()
  return !value || ['text', 'txt', 'plain', 'markdown', 'md', 'log', 'output'].includes(value)
}

function hashCommentLang(lang: string): boolean {
  const value = lang.toLowerCase()
  return /^(py|python|sh|bash|zsh|shell|yaml|yml|ruby|rb|r|perl|pl|toml|dockerfile|makefile)$/.test(value)
}

function highlightCode(code: string, lang: string): ReactNode[] {
  if (!code) return []
  if (isPlainLang(lang)) return [code]
  const pattern = new RegExp(
    hashCommentLang(lang)
      ? '(#[^\\n]*|//[^\\n]*|/\\*[\\s\\S]*?\\*/|"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`|\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Za-z_$][A-Za-z0-9_$]*\\b)'
      : '(//[^\\n]*|/\\*[\\s\\S]*?\\*/|"(?:\\\\.|[^"\\\\])*"|\'(?:\\\\.|[^\'\\\\])*\'|`(?:\\\\.|[^`\\\\])*`|\\b\\d+(?:\\.\\d+)?\\b|\\b[A-Za-z_$][A-Za-z0-9_$]*\\b)',
    'g'
  )
  const out: ReactNode[] = []
  let lastIndex = 0
  let tokenIndex = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(code)) !== null) {
    const token = match[0]
    if (match.index > lastIndex) out.push(code.slice(lastIndex, match.index))
    let cls = ''
    if (
      token.startsWith('//') ||
      token.startsWith('/*') ||
      (hashCommentLang(lang) && token.startsWith('#'))
    ) {
      cls = 'com'
    } else if (/^["'`]/.test(token)) {
      cls = 'str'
    } else if (/^\d/.test(token)) {
      cls = 'num'
    } else if (KEYWORDS.has(token.toLowerCase())) {
      cls = 'kw'
    }
    if (cls) {
      out.push(
        <span key={`tok-${tokenIndex++}`} className={`cw-ai-tok ${cls}`}>
          {token}
        </span>
      )
    } else {
      out.push(token)
    }
    lastIndex = match.index + token.length
  }
  if (lastIndex < code.length) out.push(code.slice(lastIndex))
  return out
}

/**
 * 清理 TXT 块里残留的 Markdown 标记（标题 ###、加粗 ** / __、行内代码 `），
 * 只去掉标记本身，保留原始换行、缩进与空行，避免破坏 AI 整理出的 TXT 结构。
 */
function cleanPlainTextMarkup(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      line
        .replace(/^(\s*)#{1,6}\s+/, '$1')
        .replace(/\*\*([^*\n]+)\*\*/g, '$1')
        .replace(/__([^_\n]+)__/g, '$1')
        .replace(/`([^`\n]+)`/g, '$1')
    )
    .join('\n')
}

function CodeBlock({
  code,
  lang,
  onSaveAnnotation
}: {
  code: string
  lang: string
  onSaveAnnotation?: (code: string) => void | Promise<void>
}): ReactElement {
  const [copied, setCopied] = useState(false)
  const label = lang.trim() || 'text'
  const plain = isPlainLang(label)
  // TXT 代码块展示 / 复制 / 写入注释时去掉 Markdown 标记，但保留换行、缩进与空行结构。
  const displayCode = plain ? cleanPlainTextMarkup(code) : code
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(displayCode)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // 剪贴板不可用时静默
    }
  }
  return (
    <div className={`cw-ai-codeblock${plain ? ' is-plain' : ''}`}>
      <div className="cw-ai-codeblock-head">
        {plain ? (
          <span className="cw-ai-codeblock-lang" aria-hidden="true" />
        ) : (
          <span className="cw-ai-codeblock-lang">{label}</span>
        )}
        <span className="cw-ai-codeblock-actions">
          {plain && onSaveAnnotation && displayCode.trim() && (
            <button
              type="button"
              className="cw-ai-codeblock-copy cw-icon-btn"
              onClick={() => void onSaveAnnotation(displayCode)}
              aria-label="写入注释"
              title="写入注释（保留换行、缩进与空行）"
            >
              <UiIcon name="note-plus" size={14} />
            </button>
          )}
          <button
            type="button"
            className="cw-ai-codeblock-copy cw-icon-btn"
            onClick={() => void copy()}
            aria-label={copied ? '已复制' : '复制'}
            title={copied ? '已复制' : '复制'}
          >
            <UiIcon name={copied ? 'check' : 'copy'} size={14} />
          </button>
        </span>
      </div>
      <pre className="cw-ai-pre">
        <code>{plain ? displayCode : highlightCode(code, label)}</code>
      </pre>
    </div>
  )
}

function renderPlainText(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split('\n')
  return parts.map((part, index) => (
    <Fragment key={`${keyPrefix}-n${index}`}>
      {index > 0 && <br />}
      {part}
    </Fragment>
  ))
}

function renderInline(
  text: string,
  options: MarkdownOptions,
  keyPrefix: string,
  allowNested: boolean
): ReactNode[] {
  const nodes: ReactNode[] = []
  const pattern = new RegExp(INLINE_PATTERN.source, 'g')
  let lastIndex = 0
  let index = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const token = match[0]
    const start = match.index
    if (start > lastIndex) nodes.push(...renderPlainText(text.slice(lastIndex, start), `${keyPrefix}-t${index}`))
    const key = `${keyPrefix}-m${index}`

    if (token.startsWith('**') && token.endsWith('**') && token.length > 4) {
      const inner = token.slice(2, -2)
      nodes.push(
        <strong key={key}>
          {allowNested ? renderInline(inner, options, key, false) : inner}
        </strong>
      )
    } else if (token.startsWith('$') && token.endsWith('$') && token.length > 2) {
      const latex = token.slice(1, -1)
      if (looksLikeMath(latex)) {
        nodes.push(<MathFormula key={key} latex={latex} />)
      } else {
        nodes.push(...renderPlainText(token, `${keyPrefix}-d${index}`))
      }
    } else if (
      (token.startsWith('\\(') && token.endsWith('\\)') && token.length > 4) ||
      (token.startsWith('\\[') && token.endsWith('\\]') && token.length > 4)
    ) {
      // \( ... \) / \[ ... \] 行内出现的公式（不少模型会输出这种分隔符而不是 $...$）
      nodes.push(<MathFormula key={key} latex={token.slice(2, -2)} />)
    } else if (token.startsWith('`') && token.endsWith('`') && token.length > 2) {
      nodes.push(
        <code key={key} className="cw-ai-code">
          {token.slice(1, -1)}
        </code>
      )
    } else if (token.startsWith('*') && token.endsWith('*') && token.length > 2) {
      const inner = token.slice(1, -1)
      nodes.push(<em key={key}>{allowNested ? renderInline(inner, options, key, false) : inner}</em>)
    } else if (token.startsWith('[') && token.includes('](')) {
      const link = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/)
      if (link) {
        const label = link[1]
        const url = link[2]
        nodes.push(
          options.onOpenLink ? (
            <button
              key={key}
              type="button"
              className="cw-ai-link"
              title={url}
              onClick={() => options.onOpenLink?.(url)}
            >
              {label}
            </button>
          ) : (
            <span key={key} className="cw-ai-link">
              {label}
            </span>
          )
        )
      } else {
        nodes.push(...renderPlainText(token, `${keyPrefix}-u${index}`))
      }
    } else {
      const cite = parseCitation(token)
      if (cite && options.onCite) {
        const range = cite.end > cite.start ? `-${cite.end}` : ''
        nodes.push(
          <button
            key={key}
            type="button"
            className="cw-ai-cite"
            title={`跳转到第 ${cite.start}${range} 页`}
            aria-label={`跳转到第 ${cite.start} 页`}
            onClick={() => options.onCite?.(cite.start)}
          >
            p.{cite.start}
            {range}
          </button>
        )
      } else {
        nodes.push(
          <span key={key} className="cw-ai-cite-plain">
            {token}
          </span>
        )
      }
    }

    lastIndex = start + token.length
    index += 1
  }
  if (lastIndex < text.length) nodes.push(...renderPlainText(text.slice(lastIndex), `${keyPrefix}-t${index}`))
  return nodes
}

export default function Markdown({
  text,
  onCite,
  onOpenLink,
  onSaveCodeBlock
}: { text: string } & MarkdownOptions): ReactElement | null {
  const options: MarkdownOptions = { onCite, onOpenLink, onSaveCodeBlock }
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let cursor = 0
  let key = 0
  let paragraph: string[] = []

  const flushParagraph = () => {
    if (paragraph.length === 0) return
    const content = paragraph.join('\n').trim()
    paragraph = []
    if (!content) return
    const blockKey = `p${key++}`
    blocks.push(<p key={blockKey}>{renderInline(content, options, blockKey, true)}</p>)
  }

  while (cursor < lines.length) {
    const line = lines[cursor]
    const trimmed = line.trim()

    if (/^```/.test(trimmed)) {
      flushParagraph()
      const lang = trimmed.replace(/^```/, '').trim().split(/\s+/)[0] || ''
      const codeLines: string[] = []
      cursor += 1
      while (cursor < lines.length && !/^```/.test(lines[cursor].trim())) {
        codeLines.push(lines[cursor])
        cursor += 1
      }
      if (cursor < lines.length) cursor += 1
      blocks.push(
        <CodeBlock
          key={`code${key++}`}
          code={codeLines.join('\n')}
          lang={lang}
          onSaveAnnotation={onSaveCodeBlock}
        />
      )
      continue
    }

    // 块级公式：\[ ... \]（单行或多行；部分模型会用这种分隔符）
    if (trimmed.startsWith('\\[')) {
      flushParagraph()
      const rest = trimmed.slice(2)
      let math = ''
      const inlineEnd = rest.indexOf('\\]')
      if (inlineEnd >= 0) {
        math = rest.slice(0, inlineEnd)
        cursor += 1
      } else {
        const parts: string[] = []
        if (rest.trim()) parts.push(rest)
        cursor += 1
        while (cursor < lines.length) {
          const current = lines[cursor]
          const endIndex = current.indexOf('\\]')
          if (endIndex >= 0) {
            parts.push(current.slice(0, endIndex))
            cursor += 1
            break
          }
          parts.push(current)
          cursor += 1
        }
        math = parts.join('\n')
      }
      blocks.push(
        <div key={`mathblock${key++}`} className="cw-ai-math-block-wrap">
          <MathFormula latex={math} display />
        </div>
      )
      continue
    }

    // 块级公式：\begin{equation} / \begin{align} 等环境（多行直到对应的 \end{...}）
    const mathEnv = trimmed.match(
      /^\\begin\{(equation\*?|align\*?|alignat\*?|gather\*?|multline\*?|flalign\*?|aligned|alignedat|gathered|split|cases|dcases|rcases|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|array)\b/
    )
    if (mathEnv) {
      flushParagraph()
      const env = mathEnv[1]
      const endToken = `\\end{${env}}`
      const parts: string[] = []
      let current = trimmed
      let closed = false
      for (;;) {
        const endIndex = current.indexOf(endToken)
        if (endIndex >= 0) {
          parts.push(current.slice(0, endIndex + endToken.length))
          cursor += 1
          closed = true
          break
        }
        parts.push(current)
        cursor += 1
        if (cursor >= lines.length) break
        current = lines[cursor]
      }
      const math = closed ? parts.join('\n') : trimmed
      if (!closed) {
        // 没找到对应的 \end：不要吞掉后面的段落，还原游标并按普通文本处理
        cursor -= parts.length
      }
      if (closed) {
        blocks.push(
          <div key={`mathblock${key++}`} className="cw-ai-math-block-wrap">
            <MathFormula latex={math} display />
          </div>
        )
        continue
      }
    }

    // 块级公式：$$ ... $$（单行或多行）
    if (trimmed.startsWith('$$')) {
      flushParagraph()
      const sameLine = trimmed.length > 4 && trimmed.endsWith('$$')
      const first = trimmed.slice(2, sameLine ? trimmed.length - 2 : undefined)
      cursor += 1
      let math = first
      if (!sameLine) {
        const parts: string[] = []
        if (first.trim()) parts.push(first)
        while (cursor < lines.length) {
          const current = lines[cursor]
          const endIndex = current.indexOf('$$')
          if (endIndex >= 0) {
            parts.push(current.slice(0, endIndex))
            cursor += 1
            break
          }
          parts.push(current)
          cursor += 1
        }
        math = parts.join('\n')
      }
      blocks.push(
        <div key={`mathblock${key++}`} className="cw-ai-math-block-wrap">
          <MathFormula latex={math} display />
        </div>
      )
      continue
    }

    if (!trimmed) {
      flushParagraph()
      cursor += 1
      continue
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      flushParagraph()
      const level = heading[1].length
      const blockKey = `h${key++}`
      const content = renderInline(heading[2], options, blockKey, true)
      if (level <= 1) blocks.push(<h3 key={blockKey}>{content}</h3>)
      else if (level === 2) blocks.push(<h4 key={blockKey}>{content}</h4>)
      else blocks.push(<h5 key={blockKey}>{content}</h5>)
      cursor += 1
      continue
    }

    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      flushParagraph()
      blocks.push(<hr key={`hr${key++}`} />)
      cursor += 1
      continue
    }

    const listMatch = trimmed.match(/^([-*+•]|\d{1,3}[.)])\s+(.+)$/)
    if (listMatch) {
      flushParagraph()
      const ordered = /\d/.test(listMatch[1])
      const items: string[] = []
      while (cursor < lines.length) {
        const itemLine = lines[cursor].trim()
        const item = itemLine.match(/^([-*+•]|\d{1,3}[.)])\s+(.+)$/)
        if (!item || /\d/.test(item[1]) !== ordered) break
        items.push(item[2])
        cursor += 1
      }
      const listKey = `list${key++}`
      blocks.push(
        ordered ? (
          <ol key={listKey}>
            {items.map((item, index) => (
              <li key={`${listKey}-${index}`}>{renderInline(item, options, `${listKey}-${index}`, true)}</li>
            ))}
          </ol>
        ) : (
          <ul key={listKey}>
            {items.map((item, index) => (
              <li key={`${listKey}-${index}`}>{renderInline(item, options, `${listKey}-${index}`, true)}</li>
            ))}
          </ul>
        )
      )
      continue
    }

    if (/^>\s?/.test(trimmed)) {
      flushParagraph()
      const quoteLines: string[] = []
      while (cursor < lines.length && /^>\s?/.test(lines[cursor].trim())) {
        quoteLines.push(lines[cursor].trim().replace(/^>\s?/, ''))
        cursor += 1
      }
      const quoteKey = `q${key++}`
      blocks.push(
        <blockquote key={quoteKey} className="cw-ai-quote">
          {renderInline(quoteLines.join('\n'), options, quoteKey, true)}
        </blockquote>
      )
      continue
    }

    paragraph.push(line)
    cursor += 1
  }
  flushParagraph()

  if (blocks.length === 0) return null
  return <div className="cw-ai-md">{blocks}</div>
}
