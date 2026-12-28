/**
 * 文章「AI 整理」（解读）的结构化展示：按行解析导语段落、`## 小标题`、要点列表，
 * 支持 `- ` 无序条目、`1. ` 有序条目与 `**加粗**` / `` `行内代码` `` 行内样式。
 * 纯文本安全渲染（不注入 HTML），供文章库详情直接编辑前后的预览使用。
 */
import { Fragment, type ReactNode } from 'react'

type Block =
  | { kind: 'paragraph'; lines: string[] }
  | { kind: 'list'; ordered: boolean; items: string[] }
  | { kind: 'heading'; level: number; text: string }

const BULLET_RE = /^\s*(?:[-*•·]|\d+[.、)])\s+(.*)$/

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = []
  // 依次匹配 **加粗** 与 `行内代码`，其余按纯文本输出
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let last = 0
  let match: RegExpExecArray | null
  let seq = 0
  while ((match = pattern.exec(text))) {
    if (match.index > last) nodes.push(text.slice(last, match.index))
    const token = match[0]
    if (token.startsWith('**')) {
      nodes.push(<strong key={`b-${seq++}`}>{token.slice(2, -2)}</strong>)
    } else {
      nodes.push(<code key={`c-${seq++}`}>{token.slice(1, -1)}</code>)
    }
    last = match.index + token.length
  }
  if (last < text.length) nodes.push(text.slice(last))
  return nodes
}

function parseBlocks(text: string): Block[] {
  const blocks: Block[] = []
  let paragraph: string[] = []
  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push({ kind: 'paragraph', lines: paragraph })
      paragraph = []
    }
  }
  for (const rawLine of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.replace(/\s+$/g, '')
    if (!line.trim()) {
      flushParagraph()
      continue
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line.trim())
    if (heading) {
      flushParagraph()
      blocks.push({ kind: 'heading', level: heading[1].length, text: heading[2] })
      continue
    }
    const bullet = BULLET_RE.exec(line)
    if (bullet) {
      flushParagraph()
      const content = bullet[1]
      const previous = blocks[blocks.length - 1]
      const ordered = /^\s*\d+[.、)]/.test(line)
      if (previous && previous.kind === 'list' && previous.ordered === ordered) {
        previous.items.push(content)
      } else {
        blocks.push({ kind: 'list', ordered, items: [content] })
      }
      continue
    }
    paragraph.push(line)
  }
  flushParagraph()
  return blocks
}

export default function ClipSummaryView({ text }: { text: string }) {
  const blocks = parseBlocks(text)
  return (
    <div className="clip-summary">
      {blocks.map((block, index) =>
        block.kind === 'heading' ? (
          block.level <= 2 ? (
            <h4 key={`h-${index}`}>{renderInline(block.text)}</h4>
          ) : (
            <h5 key={`h-${index}`}>{renderInline(block.text)}</h5>
          )
        ) : block.kind === 'paragraph' ? (
          <p key={`p-${index}`}>
            {block.lines.map((line, lineIndex) => (
              <Fragment key={lineIndex}>
                {lineIndex > 0 && <br />}
                {renderInline(line)}
              </Fragment>
            ))}
          </p>
        ) : block.ordered ? (
          <ol key={`l-${index}`}>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderInline(item)}</li>
            ))}
          </ol>
        ) : (
          <ul key={`l-${index}`}>
            {block.items.map((item, itemIndex) => (
              <li key={itemIndex}>{renderInline(item)}</li>
            ))}
          </ul>
        )
      )}
    </div>
  )
}
