/**
 * 社区讨论 / 评论的轻量 Markdown 渲染（安全白名单式转换）。
 * 先对原始文本做 HTML 转义，再只转换标题、列表、引用、代码块、链接、强调等常见语法，
 * 不执行任何脚本或内联事件，输出可直接放入 dangerouslySetInnerHTML。
 */
function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInline(escaped: string): string {
  const stash: string[] = []
  const hold = (html: string): string => {
    const token = `\u0000${stash.length}\u0001`
    stash.push(html)
    return token
  }

  let text = escaped.replace(/`([^`\n]+)`/g, (_match, code: string) =>
    hold(`<code>${code}</code>`)
  )
  text = text.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g,
    (_match, label: string, url: string) =>
      hold(
        `<a href="${url}" target="_blank" rel="noreferrer noopener">${label}</a>`
      )
  )
  text = text.replace(
    /(^|[\s(])(https?:\/\/[^\s<)]+)/g,
    (_match, prefix: string, url: string) =>
      `${prefix}${hold(
        `<a href="${url}" target="_blank" rel="noreferrer noopener">${url}</a>`
      )}`
  )
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
  text = text.replace(/__([^_\n]+)__/g, '<strong>$1</strong>')
  text = text.replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
  text = text.replace(/(^|[^\w*])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>')
  text = text.replace(/(^|[^\w_])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>')
  text = text.replace(/\u0000(\d+)\u0001/g, (_match, index: string) => stash[Number(index)] ?? '')
  return text
}

function isBlockStart(line: string): boolean {
  return (
    /^\s*```/.test(line) ||
    /^\s*#{1,4}\s+/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*(?:[-*+]|\d+\.)\s+/.test(line) ||
    /^\s*(?:---|\*\*\*|___)\s*$/.test(line)
  )
}

export function renderCommunityMarkdown(source: string): string {
  const lines = (source || '').replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    const fence = /^\s*```(\w+)?\s*$/.exec(line)
    if (fence) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i])
        i += 1
      }
      if (i < lines.length) i += 1
      const lang = fence[1] ? ` class="language-${escapeHtml(fence[1])}"` : ''
      out.push(`<pre><code${lang}>${escapeHtml(codeLines.join('\n'))}</code></pre>`)
      continue
    }

    if (/^\s*$/.test(line)) {
      i += 1
      continue
    }

    const heading = /^\s*#{1,4}\s+(.+?)\s*#*\s*$/.exec(line)
    if (heading) {
      out.push(`<h4>${renderInline(escapeHtml(heading[1]))}</h4>`)
      i += 1
      continue
    }

    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      out.push('<hr />')
      i += 1
      continue
    }

    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ''))
        i += 1
      }
      const inner = quoteLines
        .filter((item) => item.trim().length > 0)
        .map((item) => `<p>${renderInline(escapeHtml(item))}</p>`)
        .join('')
      out.push(`<blockquote>${inner || '<p></p>'}</blockquote>`)
      continue
    }

    const listMatch = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.+)$/.exec(line)
    if (listMatch) {
      const ordered = Boolean(listMatch[3])
      const items: string[] = []
      while (i < lines.length) {
        const current = /^(\s*)(?:([-*+])|(\d+)\.)\s+(.+)$/.exec(lines[i])
        if (!current) break
        if (Boolean(current[3]) !== ordered) break
        let content = current[4]
        const task = /^\[([ xX])\]\s+(.*)$/.exec(content)
        if (task) {
          const checked = task[1].toLowerCase() === 'x'
          content = `<span class="cw-md-task">${checked ? '☑' : '☐'}</span> ${renderInline(
            escapeHtml(task[2])
          )}`
        } else {
          content = renderInline(escapeHtml(content))
        }
        items.push(`<li>${content}</li>`)
        i += 1
      }
      out.push(ordered ? `<ol>${items.join('')}</ol>` : `<ul>${items.join('')}</ul>`)
      continue
    }

    const paragraphLines: string[] = [line]
    i += 1
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !isBlockStart(lines[i])) {
      paragraphLines.push(lines[i])
      i += 1
    }
    out.push(
      `<p>${paragraphLines.map((item) => renderInline(escapeHtml(item))).join('<br />')}</p>`
    )
  }

  return out.join('\n')
}
