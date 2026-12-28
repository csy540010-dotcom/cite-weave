/**
 * 论文导出：把写作编辑器里的论文（结构化字段 + 富文本正文 + 参考文献）转换为
 * 结构化区块树（供主进程生成 .docx）、独立 HTML（供 PDF / HTML 导出）与 Markdown。
 */
import type {
  WritingAlign,
  WritingBlock,
  WritingExportFormat,
  WritingExportPaper,
  WritingExportResult,
  WritingRun
} from '../../../shared/writingTypes'
import { formatReference, type WritingPaper, type WritingReference } from './writingStore'

export type WritingExportPaperInput = Pick<
  WritingPaper,
  'title' | 'authors' | 'affiliation' | 'abstract' | 'keywords' | 'content' | 'references'
>

function pickAlign(el: HTMLElement): WritingAlign | undefined {
  const value = el.style?.textAlign
  if (value === 'center' || value === 'right' || value === 'justify') return value
  return undefined
}

function runsFromChildren(parent: Node, inherited: Partial<WritingRun> = {}): WritingRun[] {
  const runs: WritingRun[] = []
  const push = (text: string, extra: Partial<WritingRun> = {}): void => {
    if (!text) return
    const merged: WritingRun = { text, ...inherited, ...extra }
    // 去掉未设置的字段，保持结构干净
    const clean: WritingRun = { text: merged.text }
    if (merged.bold) clean.bold = true
    if (merged.italic) clean.italic = true
    if (merged.underline) clean.underline = true
    if (merged.strike) clean.strike = true
    if (merged.code) clean.code = true
    if (merged.sup) clean.sup = true
    if (merged.sub) clean.sub = true
    if (merged.highlight) clean.highlight = true
    if (merged.link) clean.link = merged.link
    const last = runs[runs.length - 1]
    if (
      last &&
      !last.link &&
      !clean.link &&
      last.bold === clean.bold &&
      last.italic === clean.italic &&
      last.underline === clean.underline &&
      last.strike === clean.strike &&
      last.code === clean.code &&
      last.sup === clean.sup &&
      last.sub === clean.sub &&
      last.highlight === clean.highlight
    ) {
      last.text += clean.text
      return
    }
    runs.push(clean)
  }
  const walk = (node: Node, inherited: Partial<WritingRun>): void => {
    if (node.nodeType === 3) {
      const text = (node.nodeValue || '').replace(/\u00a0/g, ' ')
      push(text, inherited)
      return
    }
    if (node.nodeType !== 1) return
    const el = node as HTMLElement
    const tag = el.tagName
    if (tag === 'BR') {
      push('\n', inherited)
      return
    }
    if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE') return
    if (tag === 'IMG') {
      const alt = el.getAttribute('alt') || ''
      if (alt) push(`[${alt}]`, inherited)
      return
    }
    const next: Partial<WritingRun> = { ...inherited }
    if (tag === 'STRONG' || tag === 'B') next.bold = true
    if (tag === 'EM' || tag === 'I') next.italic = true
    if (tag === 'U') next.underline = true
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') next.strike = true
    if (tag === 'MARK') next.highlight = true
    if (tag === 'CODE' && el.parentElement?.tagName !== 'PRE') next.code = true
    if (tag === 'SUP') next.sup = true
    if (tag === 'SUB') next.sub = true
    if (tag === 'A') {
      const href = el.getAttribute('href') || ''
      if (href) next.link = href
    }
    for (const child of Array.from(el.childNodes)) walk(child, next)
  }
  for (const child of Array.from(parent.childNodes)) walk(child, inherited)
  return runs
}

function isOnlyImage(el: HTMLElement): HTMLImageElement | null {
  const images = Array.from(el.querySelectorAll('img'))
  if (images.length !== 1) return null
  const text = (el.textContent || '').replace(/\u200b/g, '').trim()
  if (text) return null
  return images[0] as HTMLImageElement
}

const HEADING_TAGS: Record<string, 1 | 2 | 3 | 4> = { H1: 1, H2: 2, H3: 3, H4: 4 }
const BLOCK_NAMES = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'SECTION', 'ARTICLE'])

export function paperToBlocks(contentHtml: string): WritingBlock[] {
  if (!contentHtml) return []
  let doc: Document
  try {
    doc = new DOMParser().parseFromString(
      `<!doctype html><html><body>${contentHtml}</body></html>`,
      'text/html'
    )
  } catch {
    return []
  }
  const blocks: WritingBlock[] = []

  const walkBlock = (el: HTMLElement): void => {
    const tag = el.tagName
    if (HEADING_TAGS[tag]) {
      const runs = runsFromChildren(el)
      if (runs.some((run) => run.text.trim())) {
        blocks.push({ type: 'heading', level: HEADING_TAGS[tag], runs, ...(pickAlign(el) ? { align: pickAlign(el) } : {}) })
      }
      return
    }
    if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE') {
      const hasBlockChild = Array.from(el.children).some((child) => BLOCK_NAMES.has((child as HTMLElement).tagName))
      if (hasBlockChild) {
        for (const child of Array.from(el.children)) walkBlock(child as HTMLElement)
        return
      }
      const image = isOnlyImage(el)
      if (image) {
        const src = image.getAttribute('src') || ''
        if (src) {
          const width = Number(image.getAttribute('width')) || image.naturalWidth || 480
          const height = Number(image.getAttribute('height')) || image.naturalHeight || 320
          blocks.push({
            type: 'image',
            src,
            alt: image.getAttribute('alt') || '',
            width: width || 480,
            height: height || 320
          })
        }
        return
      }
      const runs = runsFromChildren(el)
      if (runs.some((run) => run.text.trim())) {
        blocks.push({ type: 'paragraph', runs, ...(pickAlign(el) ? { align: pickAlign(el) } : {}) })
      }
      return
    }
    if (tag === 'BLOCKQUOTE') {
      const runs = runsFromChildren(el)
      if (runs.some((run) => run.text.trim())) blocks.push({ type: 'quote', runs })
      return
    }
    if (tag === 'PRE') {
      blocks.push({ type: 'code', text: el.textContent || '' })
      return
    }
    if (tag === 'UL' || tag === 'OL') {
      const items: WritingRun[][] = []
      for (const li of Array.from(el.children)) {
        if ((li as HTMLElement).tagName !== 'LI') continue
        items.push(runsFromChildren(li))
      }
      if (items.length) blocks.push({ type: 'list', ordered: tag === 'OL', items })
      return
    }
    if (tag === 'TABLE') {
      const rows: WritingRun[][][] = []
      let hasHeader = false
      const allRows = Array.from(el.querySelectorAll('tr'))
      for (const tr of allRows) {
        const cells: WritingRun[][] = []
        for (const cell of Array.from(tr.children)) {
          const cellTag = (cell as HTMLElement).tagName
          if (cellTag !== 'TD' && cellTag !== 'TH') continue
          if (tr.parentElement?.tagName === 'THEAD' || cellTag === 'TH') hasHeader = true
          cells.push(runsFromChildren(cell))
        }
        if (cells.length) rows.push(cells)
      }
      if (rows.length) blocks.push({ type: 'table', rows, header: hasHeader })
      return
    }
    if (tag === 'HR') {
      blocks.push({ type: 'hr' })
      return
    }
    // 其它行内元素：包成段落
    const runs = runsFromChildren(el)
    if (runs.some((run) => run.text.trim())) blocks.push({ type: 'paragraph', runs })
  }

  for (const child of Array.from(doc.body.childNodes)) {
    if (child.nodeType === 1) walkBlock(child as HTMLElement)
    else if (child.nodeType === 3) {
      const text = child.nodeValue || ''
      if (text.trim()) blocks.push({ type: 'paragraph', runs: [{ text }] })
    }
  }
  return blocks
}

export function referenceStrings(refs: WritingReference[]): string[] {
  return (refs || []).map(formatReference)
}

export function buildExportPaper(paper: WritingExportPaperInput): WritingExportPaper {
  return {
    title: String(paper.title || '').trim(),
    authors: String(paper.authors || '').trim(),
    affiliation: String(paper.affiliation || '').trim(),
    abstract: String(paper.abstract || '').trim(),
    keywords: (paper.keywords || []).map((item) => String(item).trim()).filter(Boolean),
    blocks: paperToBlocks(paper.content || ''),
    references: referenceStrings(paper.references || [])
  }
}

// ---------------------------------------------------------------- HTML

function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function runsToHtml(runs: WritingRun[]): string {
  return (runs || [])
    .map((run) => {
      let html = escapeHtml(run.text).replace(/\n/g, '<br/>')
      if (run.code) html = `<code>${html}</code>`
      if (run.bold) html = `<strong>${html}</strong>`
      if (run.italic) html = `<em>${html}</em>`
      if (run.underline) html = `<u>${html}</u>`
      if (run.strike) html = `<s>${html}</s>`
      if (run.highlight) html = `<mark>${html}</mark>`
      if (run.sup) html = `<sup>${html}</sup>`
      if (run.sub) html = `<sub>${html}</sub>`
      if (run.link) html = `<a href="${escapeHtml(run.link)}">${html}</a>`
      return html
    })
    .join('')
}

function blocksToHtml(blocks: WritingBlock[]): string {
  return (blocks || [])
    .map((block) => {
      switch (block.type) {
        case 'heading': {
          const level = Math.min(4, Math.max(1, block.level))
          return `<h${level}${block.align ? ` style="text-align:${block.align}"` : ''}>${runsToHtml(block.runs)}</h${level}>`
        }
        case 'paragraph':
          return `<p${block.align ? ` style="text-align:${block.align}"` : ''}>${runsToHtml(block.runs)}</p>`
        case 'quote':
          return `<blockquote>${runsToHtml(block.runs)}</blockquote>`
        case 'code':
          return `<pre><code>${escapeHtml(block.text)}</code></pre>`
        case 'list': {
          const tag = block.ordered ? 'ol' : 'ul'
          return `<${tag}>${block.items.map((item) => `<li>${runsToHtml(item)}</li>`).join('')}</${tag}>`
        }
        case 'table': {
          const rows = block.rows || []
          const headerRow = block.header ? rows[0] : null
          const bodyRows = block.header ? rows.slice(1) : rows
          const ths = headerRow
            ? `<thead><tr>${headerRow.map((cell) => `<th>${runsToHtml(cell)}</th>`).join('')}</tr></thead>`
            : ''
          const trs = bodyRows
            .map((row) => `<tr>${row.map((cell) => `<td>${runsToHtml(cell)}</td>`).join('')}</tr>`)
            .join('')
          return `<table>${ths}<tbody>${trs}</tbody></table>`
        }
        case 'image':
          return `<p class="paper-image"><img src="${escapeHtml(block.src)}" alt="${escapeHtml(block.alt || '')}"${block.width ? ` width="${Math.round(block.width)}"` : ''}${block.height ? ` height="${Math.round(block.height)}"` : ''}/></p>`
        case 'hr':
          return '<hr/>'
        default:
          return ''
      }
    })
    .join('\n')
}

const PAPER_EXPORT_CSS = `
@page { size: A4; }
* { box-sizing: border-box; }
body { margin: 0; padding: 0; background: #ffffff; color: #1c1c1c; font-family: "Times New Roman", "SimSun", "Songti SC", "Noto Serif CJK SC", serif; font-size: 12pt; line-height: 1.85; }
.paper { max-width: 760px; margin: 0 auto; padding: 44px 54px 60px; }
.paper-title { margin: 0 0 12px; text-align: center; font-family: "SimHei", "Heiti SC", "Noto Sans CJK SC", sans-serif; font-size: 21pt; font-weight: 700; line-height: 1.45; }
.paper-authors { margin: 0 0 4px; text-align: center; font-size: 12pt; }
.paper-affiliation { margin: 0 0 18px; text-align: center; font-size: 10.5pt; color: #444444; }
.paper-abstract { margin: 0 0 8px; padding: 0 10px; text-align: justify; font-size: 10.5pt; line-height: 1.75; color: #222222; }
.paper-abstract .label, .paper-keywords .label { font-family: "SimHei", "Heiti SC", "Noto Sans CJK SC", sans-serif; font-weight: 700; }
.paper-keywords { margin: 0 0 20px; padding: 0 10px; font-size: 10.5pt; color: #222222; }
.paper-body h1, .paper-body h2, .paper-body h3, .paper-body h4 { font-family: "SimHei", "Heiti SC", "Noto Sans CJK SC", sans-serif; font-weight: 700; line-height: 1.5; margin: 18px 0 8px; }
.paper-body h1 { font-size: 15pt; }
.paper-body h2 { font-size: 13.5pt; }
.paper-body h3 { font-size: 12pt; }
.paper-body h4 { font-size: 12pt; }
.paper-body p { margin: 0 0 9px; text-align: justify; text-indent: 2em; }
.paper-body p[style*="text-align:center"] { text-indent: 0; }
.paper-body blockquote { margin: 10px 22px; padding: 2px 0 2px 12px; border-left: 3px solid #b8a8e0; color: #555555; }
.paper-body pre { margin: 10px 0; padding: 10px 12px; background: #f5f4f9; border-radius: 6px; font-family: Consolas, "Courier New", monospace; font-size: 9.5pt; white-space: pre-wrap; word-break: break-word; line-height: 1.6; }
.paper-body code { font-family: Consolas, "Courier New", monospace; font-size: 0.92em; background: #f3f2f7; padding: 0 3px; border-radius: 3px; }
.paper-body pre code { background: transparent; padding: 0; }
.paper-body ul, .paper-body ol { margin: 0 0 10px; padding-left: 2em; }
.paper-body li { margin-bottom: 3px; }
.paper-body table { width: 100%; margin: 12px auto; border-collapse: collapse; font-size: 10.5pt; border-top: 1.6pt solid #111111; border-bottom: 1.6pt solid #111111; }
.paper-body thead th { padding: 6px 8px; text-align: center; font-weight: 700; border-bottom: 0.8pt solid #111111; }
.paper-body tbody td { padding: 5px 8px; text-align: center; }
.paper-image { margin: 12px 0; text-align: center; text-indent: 0; }
.paper-image img { max-width: 100%; height: auto; }
.paper-body hr { margin: 16px 0; border: 0; border-top: 1px solid #d9d9d9; }
.paper-body sup { font-size: 0.72em; vertical-align: super; color: #5b3fa8; font-family: "Times New Roman", serif; }
.paper-refs { margin-top: 26px; padding-top: 8px; border-top: 0.8pt solid #cccccc; }
.paper-refs h2 { margin: 0 0 8px; font-family: "SimHei", "Heiti SC", "Noto Sans CJK SC", sans-serif; font-size: 14pt; font-weight: 700; }
.paper-refs ol { margin: 0; padding-left: 1.8em; }
.paper-refs li { margin-bottom: 5px; font-size: 10pt; line-height: 1.7; color: #222222; }
a { color: #2c5aa0; text-decoration: none; }
mark { background: #fff2a8; padding: 0 1px; }
`

/** 生成用于导出 HTML / 打印 PDF 的完整独立文档。 */
export function buildPaperHtml(paper: WritingExportPaper): string {
  const authors = paper.authors ? `<div class="paper-authors">${escapeHtml(paper.authors)}</div>` : ''
  const affiliation = paper.affiliation
    ? `<div class="paper-affiliation">${escapeHtml(paper.affiliation)}</div>`
    : ''
  const abstract = paper.abstract
    ? `<div class="paper-abstract"><span class="label">摘要：</span>${escapeHtml(paper.abstract).replace(/\n/g, '<br/>')}</div>`
    : ''
  const keywords =
    paper.keywords.length > 0
      ? `<div class="paper-keywords"><span class="label">关键词：</span>${escapeHtml(paper.keywords.join('；'))}</div>`
      : ''
  const references =
    paper.references.length > 0
      ? `<section class="paper-refs"><h2>参考文献</h2><ol>${paper.references
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join('')}</ol></section>`
      : ''
  const title = paper.title
    ? `<h1 class="paper-title">${escapeHtml(paper.title)}</h1>`
    : ''
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(paper.title || '论文')}</title>
<style>${PAPER_EXPORT_CSS}</style>
</head>
<body>
<article class="paper">
${title}
${authors}
${affiliation}
${abstract}
${keywords}
<section class="paper-body">
${blocksToHtml(paper.blocks)}
</section>
${references}
</article>
</body>
</html>`
}

// ---------------------------------------------------------------- Markdown

function runsToMarkdown(runs: WritingRun[]): string {
  return (runs || [])
    .map((run) => {
      let text = String(run.text ?? '')
      if (run.code) text = `\`${text.replace(/`/g, '\\`')}\``
      if (run.bold && text.trim()) text = `**${text}**`
      if (run.italic && text.trim()) text = `*${text}*`
      if (run.strike && text.trim()) text = `~~${text}~~`
      if (run.sup) text = `<sup>${text}</sup>`
      if (run.sub) text = `<sub>${text}</sub>`
      if (run.highlight && text.trim()) text = `==${text}==`
      if (run.link) text = `[${text}](${run.link})`
      return text
    })
    .join('')
}

function blocksToMarkdown(blocks: WritingBlock[]): string {
  return (blocks || [])
    .map((block) => {
      switch (block.type) {
        case 'heading':
          return `${'#'.repeat(Math.min(6, block.level + 1))} ${runsToMarkdown(block.runs)}`
        case 'paragraph':
          return runsToMarkdown(block.runs)
        case 'quote':
          return runsToMarkdown(block.runs)
            .split('\n')
            .map((line) => `> ${line}`)
            .join('\n')
        case 'code':
          return `\`\`\`\n${block.text}\n\`\`\``
        case 'list':
          return block.items
            .map((item, index) => `${block.ordered ? `${index + 1}.` : '-'} ${runsToMarkdown(item)}`)
            .join('\n')
        case 'table': {
          const rows = block.rows || []
          if (!rows.length) return ''
          const cols = Math.max(...rows.map((row) => row.length))
          const cell = (runs: WritingRun[]): string => runsToMarkdown(runs).replace(/\|/g, '\\|').replace(/\n/g, ' ')
          const lines: string[] = []
          rows.forEach((row, rowIndex) => {
            const cells = Array.from({ length: cols }, (_, col) => cell(row[col] ?? []))
            lines.push(`| ${cells.join(' | ')} |`)
            if (rowIndex === 0 && block.header) {
              lines.push(`| ${Array.from({ length: cols }, () => '---').join(' | ')} |`)
            }
          })
          return lines.join('\n')
        }
        case 'image':
          return `![${(block.alt || '图片').replace(/\]/g, '')}](${block.src})`
        case 'hr':
          return '---'
        default:
          return ''
      }
    })
    .filter((item) => item.trim().length > 0)
    .join('\n\n')
}

export function buildPaperMarkdown(paper: WritingExportPaper): string {
  const sections: string[] = []
  if (paper.title) sections.push(`# ${paper.title}`)
  const meta: string[] = []
  if (paper.authors) meta.push(paper.authors)
  if (paper.affiliation) meta.push(`*${paper.affiliation}*`)
  if (meta.length) sections.push(meta.join('  \n'))
  const front: string[] = []
  if (paper.abstract) front.push(`**摘要：** ${paper.abstract}`)
  if (paper.keywords.length) front.push(`**关键词：** ${paper.keywords.join('；')}`)
  if (front.length) sections.push(front.join('\n\n'))
  const body = blocksToMarkdown(paper.blocks)
  if (body) sections.push(body)
  if (paper.references.length) {
    sections.push(`## 参考文献\n\n${paper.references.map((item, index) => `${index + 1}. ${item}`).join('\n')}`)
  }
  return sections.join('\n\n').trim() + '\n'
}

// ---------------------------------------------------------------- 调用主进程

export const WRITING_EXPORT_OPTIONS: Array<{ format: WritingExportFormat; label: string; hint: string }> = [
  { format: 'docx', label: 'Word 文档 (.docx)', hint: '可继续在 Word / WPS 中编辑' },
  { format: 'pdf', label: 'PDF 文档 (.pdf)', hint: 'A4 打印版式，适合直接分享' },
  { format: 'markdown', label: 'Markdown (.md)', hint: '纯文本，便于版本管理与复用' },
  { format: 'html', label: 'HTML 网页 (.html)', hint: '自带排版的独立网页' }
]

export async function exportWritingPaper(
  paper: WritingExportPaperInput,
  format: WritingExportFormat
): Promise<WritingExportResult> {
  const exportPaper = buildExportPaper(paper)
  const titleStem = (exportPaper.title || '未命名论文').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)
  const payload = {
    format,
    fileName: `${titleStem}.${format === 'docx' ? 'docx' : format === 'pdf' ? 'pdf' : format === 'markdown' ? 'md' : 'html'}`,
    paper: exportPaper,
    ...(format === 'pdf' || format === 'html' ? { text: buildPaperHtml(exportPaper) } : {}),
    ...(format === 'markdown' ? { text: buildPaperMarkdown(exportPaper) } : {})
  }
  try {
    return await window.api.writingExport(payload)
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
