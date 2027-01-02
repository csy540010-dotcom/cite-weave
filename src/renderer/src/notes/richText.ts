/**
 * 笔记富文本（HTML）工具（零依赖，仅使用浏览器内置 DOMParser）：
 * - sanitizeRichHtml：白名单式 XSS 清理（去掉 script/on* / javascript: 等，链接统一 target=_blank rel=noopener noreferrer）；
 * - 兼容旧数据：旧纯文本按换行转段落/br，旧 HTML 原样安全清理后渲染；
 * - noteContentToPlainText：给列表摘要 / 搜索提供纯文本，避免把 HTML 标签当正文；
 * - markdownToHtml / markdownOrTextToHtml：粘贴 Markdown 或纯文本时合理转换并保留换行。
 */
export type NoteContentFormat = 'html' | 'plain'

const ALLOWED_TAGS = new Set([
  'p',
  'div',
  'br',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'strike',
  'del',
  'mark',
  'code',
  'pre',
  'blockquote',
  'ul',
  'ol',
  'li',
  'a',
  'img',
  'hr',
  'sub',
  'sup',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'colgroup',
  'col'
])

/** 这些标签连同内容一起丢弃，避免脚本、样式、外链资源与表单注入。 */
const DROP_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'link',
  'meta',
  'base',
  'form',
  'input',
  'button',
  'textarea',
  'select',
  'option',
  'optgroup',
  'svg',
  'math',
  'template',
  'noscript',
  'title',
  'head',
  'picture',
  'video',
  'audio',
  'source',
  'track',
  'canvas',
  'map',
  'area',
  'portal',
  'dialog'
])

const STYLE_TAGS = new Set(['p', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'blockquote', 'li'])

const COLOR_RE =
  /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)|[a-z]{3,20})$/i

const STYLE_RULES: Array<[string, RegExp]> = [
  ['text-align', /^(left|right|center|justify)$/i],
  ['font-weight', /^(normal|bold|bolder|lighter|[1-9]00)$/i],
  ['font-style', /^(normal|italic|oblique)$/i],
  ['text-decoration', /^(none|underline|line-through|underline line-through)$/i],
  ['background-color', COLOR_RE],
  ['color', COLOR_RE]
]

const HTML_HINT_RE =
  /<\/?(?:p|div|br|h[1-6]|ul|ol|li|blockquote|pre|code|strong|b|em|i|u|s|strike|del|mark|a|hr|span|sub|sup)\b[^>]*>/i

const MARKDOWN_BLOCK_HINT = /(^|\n)\s{0,3}(#{1,4}\s|>\s?|[-*+]\s|\d{1,3}[.)]\s|```)/
const MARKDOWN_INLINE_HINT = /\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)/

export function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function isProbablyHtml(text: string): boolean {
  return Boolean(text) && HTML_HINT_RE.test(text)
}

/** 校验并规范化链接；允许 http/https/mailto 与文献库内部链接 citeweave://library|article/<id>，其余返回 null。 */
export function normalizeLinkUrl(raw: string): string | null {
  const value = String(raw || '').trim()
  if (!value) return null
  if (/^citeweave:\/\/(?:library|article)\/[A-Za-z0-9_.:-]{1,120}$/.test(value)) return value
  if (/^(https?:\/\/|mailto:)/i.test(value)) return value
  if (value.startsWith('//')) return null
  if (/^www\./i.test(value)) return `https://${value}`
  if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/i.test(value)) return `https://${value}`
  return null
}

function copySafeStyle(source: HTMLElement, target: HTMLElement): void {
  const style = source.style
  if (!style || style.length === 0) return
  for (const [prop, rule] of STYLE_RULES) {
    const value = style.getPropertyValue(prop).trim()
    if (!value || !rule.test(value)) continue
    target.style.setProperty(prop, value)
  }
}

function appendCleanChildren(source: Node, target: Node): void {
  for (const child of Array.from(source.childNodes)) {
    const cleaned = cleanNode(child)
    if (cleaned) target.appendChild(cleaned)
  }
}

function unwrapChildren(source: Node): DocumentFragment {
  const fragment = document.createDocumentFragment()
  appendCleanChildren(source, fragment)
  return fragment
}

function cleanNode(node: Node): Node | null {
  if (node.nodeType === 3) return document.createTextNode(node.nodeValue || '')
  if (node.nodeType !== 1) return null
  const source = node as HTMLElement
  const tag = source.tagName.toLowerCase()
  if (DROP_TAGS.has(tag)) return null
  if (!ALLOWED_TAGS.has(tag)) return unwrapChildren(source)

  if (tag === 'a') {
    const href = normalizeLinkUrl(source.getAttribute('href') || '')
    if (!href) return unwrapChildren(source)
    const link = document.createElement('a')
    link.setAttribute('href', href)
    link.setAttribute('target', '_blank')
    link.setAttribute('rel', 'noopener noreferrer')
    const title = source.getAttribute('title')
    if (title) link.setAttribute('title', title.slice(0, 200))
    appendCleanChildren(source, link)
    return link
  }

  if (tag === 'img') {
    const src = (source.getAttribute('src') || '').trim()
    const safeSrc =
      /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(src) ||
      /^https?:\/\/[^\s"'<>]+$/i.test(src)
    if (!safeSrc) return null
    const image = document.createElement('img')
    image.setAttribute('src', src)
    const alt = source.getAttribute('alt')
    if (alt) image.setAttribute('alt', alt.slice(0, 200))
    const title = source.getAttribute('title')
    if (title) image.setAttribute('title', title.slice(0, 200))
    return image
  }

  const clean = document.createElement(tag)
  if (tag === 'ul' || tag === 'ol') {
    if (source.getAttribute('data-todo') === 'true') clean.setAttribute('data-todo', 'true')
    if (tag === 'ol') {
      const start = source.getAttribute('start')
      if (start && /^\d{1,4}$/.test(start)) clean.setAttribute('start', start)
    }
  } else if (tag === 'li') {
    const checked = source.getAttribute('data-checked')
    if (checked === 'true' || checked === 'false') clean.setAttribute('data-checked', checked)
  } else if (tag === 'sup' || tag === 'span') {
    // 论文正文引用角标：data-cite-id 指向 references 里的文献条目；
    // data-cite-sup="0" 表示当前 CSL 样式使用基线引文（如著者-年份制）。
    const citeId = source.getAttribute('data-cite-id')
    if (citeId && /^[\w-]{1,100}$/.test(citeId)) {
      clean.setAttribute('data-cite-id', citeId)
      if (source.getAttribute('data-cite-sup') === '0') clean.setAttribute('data-cite-sup', '0')
    }
  } else if (tag === 'td' || tag === 'th') {
    for (const attr of ['colspan', 'rowspan'] as const) {
      const value = source.getAttribute(attr)
      if (value && /^\d{1,2}$/.test(value)) clean.setAttribute(attr, value)
    }
  }
  if (STYLE_TAGS.has(tag)) copySafeStyle(source, clean)
  if (tag === 'span' && !clean.getAttribute('style') && !clean.getAttribute('data-cite-id')) {
    return unwrapChildren(source)
  }
  appendCleanChildren(source, clean)
  return clean
}

/**
 * 白名单清理富文本 HTML：去掉危险标签/属性/协议，保留常见排版标签与有限的安全内联样式。
 * 输出可直接插入编辑器或写入本地存储。
 */
export function sanitizeRichHtml(html: string): string {
  if (!html) return ''
  try {
    const doc = new DOMParser().parseFromString(
      `<!doctype html><html><body>${html}</body></html>`,
      'text/html'
    )
    const container = document.createElement('div')
    appendCleanChildren(doc.body, container)
    return container.innerHTML
  } catch {
    return escapeHtml(html)
  }
}

const PLAIN_BLOCK_TAGS = new Set([
  'p',
  'div',
  'h1',
  'h2',
  'h3',
  'h4',
  'blockquote',
  'pre',
  'li',
  'ul',
  'ol',
  'tr',
  'section',
  'article'
])

/** 从富文本 HTML 提取纯文本（用于列表摘要、搜索与标题兜底）。 */
export function htmlToPlainText(html: string): string {
  if (!html) return ''
  try {
    const doc = new DOMParser().parseFromString(
      `<!doctype html><html><body>${html}</body></html>`,
      'text/html'
    )
    const parts: string[] = []
    const walk = (node: Node): void => {
      if (node.nodeType === 3) {
        parts.push(node.nodeValue || '')
        return
      }
      if (node.nodeType !== 1) return
      const element = node as Element
      const tag = element.tagName.toLowerCase()
      if (tag === 'script' || tag === 'style' || tag === 'template' || tag === 'noscript') return
      if (tag === 'br' || tag === 'hr') {
        parts.push('\n')
        return
      }
      for (const child of Array.from(element.childNodes)) walk(child)
      if (PLAIN_BLOCK_TAGS.has(tag)) parts.push('\n')
    }
    for (const child of Array.from(doc.body.childNodes)) walk(child)
    return parts
      .join('')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  } catch {
    return html.replace(/<[^>]*>/g, ' ').trim()
  }
}

export function isRichContent(content: string, format?: NoteContentFormat): boolean {
  if (!content) return false
  if (format === 'html') return true
  if (format === 'plain') return false
  // 旧数据没有 format 字段：识别到常见排版标签时按 HTML 处理，否则按纯文本处理。
  return isProbablyHtml(content)
}

/** 把旧纯文本按换行转为段落/br，并转义 HTML 特殊字符。 */
export function plainTextToHtml(text: string): string {
  if (!text) return ''
  const normalized = text.replace(/\r\n?/g, '\n')
  const paragraphs = normalized.split(/\n{2,}/)
  return paragraphs
    .map((paragraph) => {
      const lines = paragraph.split('\n')
      const html = lines.map((line) => escapeHtml(line)).join('<br>')
      return `<p>${html || '<br>'}</p>`
    })
    .join('')
}

/** 兼容旧数据：把笔记存储内容转为可放入 contenteditable 的安全 HTML。 */
export function noteContentToEditorHtml(content: string, format?: NoteContentFormat): string {
  if (!content) return ''
  if (isRichContent(content, format)) return sanitizeRichHtml(content)
  return plainTextToHtml(content)
}

/** 兼容旧数据：把笔记存储内容转为用于展示/搜索的纯文本。 */
export function noteContentToPlainText(content: string, format?: NoteContentFormat): string {
  if (!content) return ''
  if (isRichContent(content, format)) return htmlToPlainText(content)
  return content
}

export function looksLikeMarkdown(text: string): boolean {
  if (!text) return false
  return MARKDOWN_BLOCK_HINT.test(text) || MARKDOWN_INLINE_HINT.test(text)
}

function renderInline(raw: string): string {
  const tokens: string[] = []
  const stash = (html: string): string => {
    tokens.push(html)
    return `\u0000${tokens.length - 1}\u0000`
  }
  let text = String(raw || '')
  text = text.replace(/`([^`]+)`/g, (_match, code: string) => stash(`<code>${escapeHtml(code)}</code>`))
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g, (match, label: string, url: string) => {
    const safe = normalizeLinkUrl(url)
    if (!safe) return match
    return stash(
      `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`
    )
  })
  text = escapeHtml(text)
  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>')
  text = text.replace(/~~([^~]+)~~/g, '<s>$1</s>')
  text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
  text = text.replace(/(^|[^_])_([^_\n]+)_/g, '$1<em>$2</em>')
  text = text.replace(/\u0000(\d+)\u0000/g, (_match, index: string) => tokens[Number(index)] ?? '')
  return text
}

/** 轻量 Markdown -> HTML（支持标题、引用、列表、待办、代码块、行内代码、粗斜体、删除线、链接、分隔线）。 */
export function markdownToHtml(markdown: string): string {
  const lines = String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const html: string[] = []
  const isBlank = (line: string): boolean => !line.trim()
  const isBlockStart = (line: string): boolean =>
    /^\s*(```|#{1,4}\s|>\s?|[-*+]\s|\d{1,3}[.)]\s)/.test(line) ||
    /^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)

  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (isBlank(line)) {
      index += 1
      continue
    }
    const fence = line.match(/^\s*```\s*[\w-]*\s*$/)
    if (fence) {
      index += 1
      const codeLines: string[] = []
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) {
        codeLines.push(lines[index])
        index += 1
      }
      if (index < lines.length) index += 1
      html.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
      continue
    }
    const heading = line.match(/^\s{0,3}(#{1,4})\s+(.*)$/)
    if (heading) {
      const level = heading[1].length
      html.push(`<h${level}>${renderInline(heading[2].trim())}</h${level}>`)
      index += 1
      continue
    }
    if (/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      html.push('<hr>')
      index += 1
      continue
    }
    if (/^\s*[-*+]\s+\[[ xX]\]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length) {
        const item = lines[index].match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/)
        if (!item) break
        const checked = item[1].toLowerCase() === 'x' ? 'true' : 'false'
        items.push(`<li data-checked="${checked}">${renderInline(item[2].trim())}</li>`)
        index += 1
      }
      html.push(`<ul data-todo="true">${items.join('')}</ul>`)
      continue
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length) {
        const item = lines[index].match(/^\s*[-*+]\s+(.*)$/)
        if (!item) break
        items.push(`<li>${renderInline(item[1].trim())}</li>`)
        index += 1
      }
      html.push(`<ul>${items.join('')}</ul>`)
      continue
    }
    if (/^\s*\d{1,3}[.)]\s+/.test(line)) {
      const items: string[] = []
      while (index < lines.length) {
        const item = lines[index].match(/^\s*\d{1,3}[.)]\s+(.*)$/)
        if (!item) break
        items.push(`<li>${renderInline(item[1].trim())}</li>`)
        index += 1
      }
      html.push(`<ol>${items.join('')}</ol>`)
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ''))
        index += 1
      }
      html.push(`<blockquote><p>${quoteLines.map((item) => renderInline(item)).join('<br>')}</p></blockquote>`)
      continue
    }

    const paragraphLines: string[] = []
    while (index < lines.length && !isBlank(lines[index]) && !isBlockStart(lines[index])) {
      paragraphLines.push(lines[index])
      index += 1
    }
    if (paragraphLines.length === 0) {
      // 以块级符号开头但未命中上述规则的行（如 "#标签"），按普通段落保留。
      paragraphLines.push(lines[index])
      index += 1
    }
    html.push(`<p>${paragraphLines.map((item) => renderInline(item)).join('<br>')}</p>`)
  }
  return html.join('')
}

/** 粘贴纯文本时：像 Markdown 就转换，否则保留换行。返回值已做安全清理。 */
export function markdownOrTextToHtml(text: string): string {
  if (!text) return ''
  if (!looksLikeMarkdown(text)) return plainTextToHtml(text)
  return sanitizeRichHtml(markdownToHtml(text))
}

function inlineNodeToMarkdown(node: Node): string {
  if (node.nodeType === 3) return (node.textContent ?? '').replace(/\u00a0/g, ' ')
  if (node.nodeType !== 1) return ''
  const el = node as HTMLElement
  const tag = el.tagName
  const children = (): string => Array.from(el.childNodes).map(inlineNodeToMarkdown).join('')
  if (tag === 'BR') return '\n'
  if (tag === 'STRONG' || tag === 'B') {
    const inner = children()
    return inner.trim() ? `**${inner}**` : inner
  }
  if (tag === 'EM' || tag === 'I') {
    const inner = children()
    return inner.trim() ? `*${inner}*` : inner
  }
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') {
    const inner = children()
    return inner.trim() ? `~~${inner}~~` : inner
  }
  if (tag === 'CODE') return `\`${(el.textContent ?? '').replace(/`/g, '\\`')}\``
  if (tag === 'A') {
    const href = el.getAttribute('href') ?? ''
    const inner = children() || href
    return href ? `[${inner}](${href})` : inner
  }
  if (tag === 'IMG') {
    const alt = el.getAttribute('alt') || '图片'
    return `[${alt}]`
  }
  // u / mark / span 等 Markdown 无对应语法：保留文字，富文本 HTML 另行完整保存。
  return children()
}

/**
 * 富文本 HTML → Markdown（用于把笔记编辑器内容同步回可检索、可导出的文本摘要）：
 * 标题、列表（含待办）、引用、代码块、分隔线、加粗/斜体/删除线/行内代码/链接。
 */
export function htmlToMarkdown(html: string): string {
  if (!html) return ''
  if (!isProbablyHtml(html)) return html.trim()
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html')
  } catch {
    return htmlToPlainText(html)
  }
  const blocks: string[] = []
  const blockTags = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'HR', 'SECTION', 'ARTICLE'])
  const walk = (parent: Node): void => {
    for (const node of Array.from(parent.childNodes)) {
      if (node.nodeType === 3) {
        const text = (node.textContent ?? '').trim()
        if (text) blocks.push(text)
        continue
      }
      if (node.nodeType !== 1) continue
      const el = node as HTMLElement
      const tag = el.tagName
      if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'H4') {
        const level = Number(tag[1])
        const inner = Array.from(el.childNodes).map(inlineNodeToMarkdown).join('').trim()
        if (inner) blocks.push(`${'#'.repeat(level)} ${inner}`)
        continue
      }
      if (tag === 'HR') {
        blocks.push('---')
        continue
      }
      if (tag === 'PRE') {
        const code = (el.textContent ?? '').replace(/\n$/, '')
        blocks.push(`\`\`\`\n${code}\n\`\`\``)
        continue
      }
      if (tag === 'BLOCKQUOTE') {
        const inner = Array.from(el.childNodes).map(inlineNodeToMarkdown).join('').trim()
        if (inner) {
          blocks.push(
            inner
              .split('\n')
              .map((line) => `> ${line}`)
              .join('\n')
          )
        }
        continue
      }
      if (tag === 'UL' || tag === 'OL') {
        const ordered = tag === 'OL'
        const todo = el.getAttribute('data-todo') === 'true'
        const items = Array.from(el.children).filter((child) => child.tagName === 'LI')
        const lines = items
          .map((item, index) => {
            const body = Array.from(item.childNodes).map(inlineNodeToMarkdown).join('').trim()
            if (todo) {
              const checked = item.getAttribute('data-checked') === 'true' ? 'x' : ' '
              return `- [${checked}] ${body}`
            }
            return `${ordered ? `${index + 1}.` : '-'} ${body}`
          })
          .filter((line) => line.trim().length > 0)
        if (lines.length) blocks.push(lines.join('\n'))
        continue
      }
      if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
        const hasBlockChild = Array.from(el.children).some((child) => blockTags.has(child.tagName))
        if (hasBlockChild) {
          walk(el)
          continue
        }
        const text = Array.from(el.childNodes).map(inlineNodeToMarkdown).join('').trim()
        if (text) blocks.push(text)
        continue
      }
      const text = inlineNodeToMarkdown(el).trim()
      if (text) blocks.push(text)
    }
  }
  walk(doc.body)
  return blocks
    .join('\n\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
