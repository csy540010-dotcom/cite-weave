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
import {
  resolveJournalLayout,
  type JournalLayoutSpec,
  type JournalTextStyle
} from '../../../shared/journalLayout'
import type { CitationMarkerMode } from '../../../shared/citationTypes'
import { formatReference, type WritingPaper, type WritingReference } from './writingStore'
import { buildPaperLatex } from './paperLatex'
import {
  applyCitationMarkers,
  formatWritingCitations,
  referenceDisplayEntries,
  resolveWritingCitationConfig
} from './writingCitations'

export type WritingExportPaperInput = Pick<
  WritingPaper,
  'title' | 'authors' | 'affiliation' | 'abstract' | 'keywords' | 'content' | 'references'
> & {
  citationStyleId?: string
  citationLocale?: string
  citationMarkerMode?: CitationMarkerMode
}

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
    if (merged.citeId) clean.citeId = merged.citeId
    const last = runs[runs.length - 1]
    if (
      last &&
      !last.link &&
      !clean.link &&
      !clean.citeId &&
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
    if (tag === 'SUP') {
      const citeId = el.getAttribute('data-cite-id')
      if (citeId) next.citeId = citeId
      // CSL 著者-年份制的行内引文以基线显示（data-cite-sup="0"），不当作上标导出。
      if (el.getAttribute('data-cite-sup') !== '0') next.sup = true
    }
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

export type PreparedWritingExport = {
  content: string
  references: string[]
  referenceNumbering: boolean
}

/** 用当前 CSL 样式预排版正文引文与参考文献；失败时返回 null（调用方按默认版式导出）。 */
export async function prepareWritingExport(paper: WritingExportPaperInput): Promise<PreparedWritingExport | null> {
  const references = paper.references || []
  if (!references.length) return null
  let styleId = paper.citationStyleId || ''
  let locale = paper.citationLocale || ''
  let markerMode = paper.citationMarkerMode
  if (!styleId) {
    try {
      const settings = await window.api.citationSettings()
      styleId = settings.styleId
      if (!locale) locale = settings.locale
      if (!markerMode) markerMode = settings.markerMode
    } catch {
      /* 读取不到设置时用默认样式 */
    }
  }
  const config = resolveWritingCitationConfig({
    citationStyleId: styleId,
    citationLocale: locale,
    citationMarkerMode: markerMode
  })
  const outcome = await formatWritingCitations(paper.content || '', references, config)
  if (!outcome.result) return null
  const entries = referenceDisplayEntries(references, outcome.result)
  return {
    content: applyCitationMarkers(paper.content || '', outcome.result, references),
    references: entries.map((entry) => entry.display),
    referenceNumbering: false
  }
}

export function buildExportPaper(
  paper: WritingExportPaperInput,
  prepared?: PreparedWritingExport | null
): WritingExportPaper {
  return {
    title: String(paper.title || '').trim(),
    authors: String(paper.authors || '').trim(),
    affiliation: String(paper.affiliation || '').trim(),
    abstract: String(paper.abstract || '').trim(),
    keywords: (paper.keywords || []).map((item) => String(item).trim()).filter(Boolean),
    blocks: paperToBlocks(prepared ? prepared.content : paper.content || ''),
    references: prepared ? prepared.references : referenceStrings(paper.references || []),
    ...(prepared && !prepared.referenceNumbering ? { referenceNumbering: false } : {})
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
      if (run.sup) html = `<sup${run.citeId ? ` data-cite-id="${escapeHtml(run.citeId)}"` : ''}>${html}</sup>`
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
.paper-refs ol.paper-refs-csl { list-style: none; padding-left: 0; }
.paper-refs li { margin-bottom: 5px; font-size: 10pt; line-height: 1.7; color: #222222; }
a { color: #2c5aa0; text-decoration: none; }
mark { background: #fff2a8; padding: 0 1px; }
`

/** 无模板时正文字体栈（与默认版式一致）。 */
const CSS_FALLBACK_FONT = '"Times New Roman", "SimSun", "Songti SC", "Noto Serif CJK SC", serif'

const CJK_FONT_STACKS: Record<string, string[]> = {
  '宋体': ['SimSun', 'Songti SC', 'Noto Serif CJK SC'],
  SimSun: ['SimSun', 'Songti SC', 'Noto Serif CJK SC'],
  '黑体': ['SimHei', 'Heiti SC', 'Noto Sans CJK SC'],
  SimHei: ['SimHei', 'Heiti SC', 'Noto Sans CJK SC'],
  '楷体': ['KaiTi', 'Kaiti SC', 'STKaiti'],
  KaiTi: ['KaiTi', 'Kaiti SC', 'STKaiti'],
  '仿宋': ['FangSong', 'STFangsong'],
  FangSong: ['FangSong', 'STFangsong'],
  '微软雅黑': ['Microsoft YaHei', 'PingFang SC'],
  'Microsoft YaHei': ['Microsoft YaHei', 'PingFang SC']
}

function fontStackFor(style: JournalTextStyle | undefined, fallback: string): string {
  const stack: string[] = []
  const push = (name: string): void => {
    const clean = name.trim().replace(/^["']|["']$/g, '')
    if (clean && !stack.includes(clean)) stack.push(clean)
  }
  if (style?.fontAscii) push(style.fontAscii)
  if (style?.fontEastAsia) {
    const mapped = CJK_FONT_STACKS[style.fontEastAsia]
    if (mapped) mapped.forEach(push)
    else push(style.fontEastAsia)
  }
  if (stack.length === 0) return fallback
  const quoted = stack.map((name) => (/[\s\u4e00-\u9fff]/.test(name) ? `"${name}"` : name))
  return `${quoted.join(', ')}, ${fallback}`
}

function numOr(value: number | undefined, fallback: number): number {
  return value === undefined ? fallback : value
}

/** 根据期刊模板生成覆盖默认版式的打印 CSS（字体、字号、行距、段距、缩进、分栏等）。 */
function buildLayoutCss(layout: JournalLayoutSpec): string {
  const spec = resolveJournalLayout(layout)
  const page = spec.page
  const st = spec.styles
  const body = st.body || {}
  const bodyStack = fontStackFor(body, CSS_FALLBACK_FONT)
  const stackOf = (style?: JournalTextStyle): string => {
    if (style?.fontAscii || style?.fontEastAsia) return fontStackFor(style, CSS_FALLBACK_FONT)
    return bodyStack
  }
  const mm = (twips: number): string =>
    (Math.round((twips / 1440) * 25.4 * 10) / 10).toString()
  const rules: string[] = []
  rules.push(`@page { size: ${mm(page.widthTwips)}mm ${mm(page.heightTwips)}mm; }`)
  rules.push('.paper { max-width: none; margin: 0; padding: 0; }')
  rules.push(
    `@media screen { .paper { padding: ${mm(page.marginTopTwips)}mm ${mm(page.marginRightTwips)}mm ${mm(page.marginBottomTwips)}mm ${mm(page.marginLeftTwips)}mm; } }`
  )
  rules.push(
    `@media screen { .paper { padding: ${mm(page.marginTopTwips)}mm ${mm(page.marginRightTwips)}mm ${mm(page.marginBottomTwips)}mm ${mm(page.marginLeftTwips)}mm; } }`
  )
  rules.push(
    `body { font-family: ${bodyStack}; font-size: ${numOr(body.sizePt, 12)}pt; line-height: ${numOr(body.lineSpacing, 1.5)}; }`
  )

  const title = st.title || {}
  rules.push(
    `.paper-title { font-family: ${stackOf(title)}; font-size: ${numOr(title.sizePt, 18)}pt; font-weight: ${title.bold ? 700 : 400}; font-style: ${title.italic ? 'italic' : 'normal'}; text-align: ${title.align || 'center'}; line-height: ${numOr(title.lineSpacing, 1.45)}; margin: ${numOr(title.spaceBeforePt, 0)}pt 0 ${numOr(title.spaceAfterPt, 12)}pt; text-transform: ${title.caps ? 'uppercase' : 'none'};${title.color ? ` color: #${title.color};` : ''} }`
  )

  const authors = st.authors || {}
  rules.push(
    `.paper-authors { font-family: ${stackOf(authors)}; font-size: ${numOr(authors.sizePt, 12)}pt; font-weight: ${authors.bold ? 700 : 400}; font-style: ${authors.italic ? 'italic' : 'normal'}; text-align: ${authors.align || 'center'}; line-height: ${numOr(authors.lineSpacing, 1.5)}; margin: ${numOr(authors.spaceBeforePt, 0)}pt 0 ${numOr(authors.spaceAfterPt, 4)}pt;${authors.color ? ` color: #${authors.color};` : ''} }`
  )

  const affiliation = st.affiliation || {}
  rules.push(
    `.paper-affiliation { font-family: ${stackOf(affiliation)}; font-size: ${numOr(affiliation.sizePt, 10.5)}pt; font-weight: ${affiliation.bold ? 700 : 400}; font-style: ${affiliation.italic ? 'italic' : 'normal'}; text-align: ${affiliation.align || 'center'}; line-height: ${numOr(affiliation.lineSpacing, 1.5)}; margin: ${numOr(affiliation.spaceBeforePt, 0)}pt 0 ${numOr(affiliation.spaceAfterPt, 12)}pt; color: ${affiliation.color ? `#${affiliation.color}` : '#444444'}; }`
  )

  const abstract = st.abstract || {}
  rules.push(
    `.paper-abstract { font-family: ${stackOf(abstract)}; font-size: ${numOr(abstract.sizePt, 12)}pt; font-weight: ${abstract.bold ? 700 : 400}; font-style: ${abstract.italic ? 'italic' : 'normal'}; text-align: ${abstract.align || 'justify'}; line-height: ${numOr(abstract.lineSpacing, 1.75)}; margin: 0 0 ${numOr(abstract.spaceAfterPt, 6)}pt; padding: 0 ${numOr(abstract.rightIndentChars, 1)}em 0 ${numOr(abstract.leftIndentChars, 1)}em;${abstract.color ? ` color: #${abstract.color};` : ''} }`
  )

  const keywords = st.keywords || {}
  rules.push(
    `.paper-keywords { font-family: ${stackOf(keywords)}; font-size: ${numOr(keywords.sizePt, 12)}pt; font-weight: ${keywords.bold ? 700 : 400}; font-style: ${keywords.italic ? 'italic' : 'normal'}; text-align: ${keywords.align || 'left'}; line-height: ${numOr(keywords.lineSpacing, 1.5)}; margin: 0 0 ${numOr(keywords.spaceAfterPt, 12)}pt; padding: 0 ${numOr(keywords.rightIndentChars, 1)}em 0 ${numOr(keywords.leftIndentChars, 1)}em;${keywords.color ? ` color: #${keywords.color};` : ''} }`
  )

  const headingDefaults: Array<{ size: number; before: number; after: number }> = [
    { size: 15, before: 18, after: 8 },
    { size: 13.5, before: 14, after: 6 },
    { size: 12, before: 12, after: 4 },
    { size: 12, before: 12, after: 4 }
  ]
  for (let level = 1; level <= 4; level += 1) {
    const style = st[`heading${level}` as 'heading1'] || {}
    const fallback = headingDefaults[level - 1]
    rules.push(
      `.paper-body h${level} { font-family: ${stackOf(style)}; font-size: ${numOr(style.sizePt, fallback.size)}pt; font-weight: ${style.bold ? 700 : 400}; font-style: ${style.italic ? 'italic' : 'normal'}; text-align: ${style.align || 'left'}; line-height: ${numOr(style.lineSpacing, 1.5)}; margin: ${numOr(style.spaceBeforePt, fallback.before)}pt 0 ${numOr(style.spaceAfterPt, fallback.after)}pt; text-indent: 0;${style.color ? ` color: #${style.color};` : ''} }`
    )
  }

  rules.push(
    `.paper-body p { font-family: ${bodyStack}; font-size: ${numOr(body.sizePt, 12)}pt; line-height: ${numOr(body.lineSpacing, 1.85)}; text-align: ${body.align || 'left'}; text-indent: ${numOr(body.firstLineIndentChars, 0)}em; margin: 0 0 ${numOr(body.spaceAfterPt, 9)}pt; }`
  )
  rules.push(
    '.paper-body p[style*="text-align:center"], .paper-body p[style*="text-align:right"] { text-indent: 0; }'
  )

  const refHeading = st.referencesHeading || {}
  rules.push(
    `.paper-refs h2 { font-family: ${stackOf(refHeading)}; font-size: ${numOr(refHeading.sizePt, 14)}pt; font-weight: ${refHeading.bold ? 700 : 400}; font-style: ${refHeading.italic ? 'italic' : 'normal'}; text-align: ${refHeading.align || 'left'}; line-height: ${numOr(refHeading.lineSpacing, 1.5)}; margin: ${numOr(refHeading.spaceBeforePt, 0)}pt 0 ${numOr(refHeading.spaceAfterPt, 8)}pt; }`
  )
  rules.push('.paper-refs { margin-top: 0; padding-top: 0; border-top: 0; }')
  const reference = st.reference || {}
  rules.push(
    `.paper-refs li { font-family: ${stackOf(reference)}; font-size: ${numOr(reference.sizePt, 10)}pt; line-height: ${numOr(reference.lineSpacing, 1.7)}; margin-bottom: ${numOr(reference.spaceAfterPt, 5)}pt;${reference.color ? ` color: #${reference.color};` : ''} }`
  )

  const quote = st.quote || {}
  rules.push(
    `.paper-body blockquote { font-family: ${stackOf(quote)}; font-size: ${numOr(quote.sizePt, 12)}pt; font-style: ${quote.italic ? 'italic' : 'normal'}; line-height: ${numOr(quote.lineSpacing, 1.5)}; margin-left: ${(quote.leftIndentChars ?? 2) * 1}em; color: ${quote.color ? `#${quote.color}` : '#555555'}; }`
  )

  if (page.columns > 1) {
    rules.push(
      `.paper-flow { column-count: ${page.columns}; column-gap: ${mm(page.columnSpaceTwips)}mm; }`
    )
    rules.push('.paper-flow h1, .paper-flow h2, .paper-flow h3, .paper-flow h4 { break-after: avoid; }')
    rules.push('.paper-flow table, .paper-flow .paper-image, .paper-refs li { break-inside: avoid; }')
  }
  return rules.join('\n')
}

/** 生成用于导出 HTML / 打印 PDF 的完整独立文档。传入期刊模板时按模板版式输出。 */
export function buildPaperHtml(paper: WritingExportPaper, layout?: JournalLayoutSpec | null): string {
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
  const cslReferences = paper.referenceNumbering === false
  const references =
    paper.references.length > 0
      ? `<section class="paper-refs"><h2>参考文献</h2><ol${cslReferences ? ' class="paper-refs-csl"' : ''}>${paper.references
          .map((item) => `<li>${escapeHtml(item)}</li>`)
          .join('')}</ol></section>`
      : ''
  const title = paper.title
    ? `<h1 class="paper-title">${escapeHtml(paper.title)}</h1>`
    : ''
  const bodySection = `<section class="paper-body">\n${blocksToHtml(paper.blocks)}\n</section>`
  const flow = layout
    ? `<div class="paper-flow">\n${bodySection}\n${references}\n</div>`
    : `${bodySection}\n${references}`
  const css = layout ? `${PAPER_EXPORT_CSS}\n${buildLayoutCss(layout)}` : PAPER_EXPORT_CSS
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>${escapeHtml(paper.title || '论文')}</title>
<style>${css}</style>
</head>
<body>
<article class="paper">
${title}
${authors}
${affiliation}
${abstract}
${keywords}
${flow}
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
    const lines =
      paper.referenceNumbering === false
        ? paper.references.map((item) => `- ${item}`)
        : paper.references.map((item, index) => `${index + 1}. ${item}`)
    sections.push(`## 参考文献\n\n${lines.join('\n')}`)
  }
  return sections.join('\n\n').trim() + '\n'
}

// ---------------------------------------------------------------- 调用主进程

export const WRITING_EXPORT_OPTIONS: Array<{ format: WritingExportFormat; label: string; hint: string }> = [
  { format: 'docx', label: 'Word 文档 (.docx)', hint: '可继续在 Word / WPS 中编辑' },
  { format: 'pdf', label: 'PDF 文档 (.pdf)', hint: 'A4 打印版式，适合直接分享' },
  { format: 'markdown', label: 'Markdown (.md)', hint: '纯文本，便于版本管理与复用' },
  { format: 'html', label: 'HTML 网页 (.html)', hint: '自带排版的独立网页' },
  { format: 'tex', label: 'LaTeX 文档 (.tex)', hint: '可用 XeLaTeX 编译，或上传 Overleaf 使用' }
]

export type WritingExportOptions = {
  /** 期刊排版模板；不传按默认通用版式导出。 */
  layout?: JournalLayoutSpec | null
  /** 排版工作室真引擎编译出的 PDF base64。 */
  pdfBase64?: string
}

export async function exportWritingPaper(
  paper: WritingExportPaperInput,
  format: WritingExportFormat,
  options: WritingExportOptions = {}
): Promise<WritingExportResult> {
  const prepared = await prepareWritingExport(paper)
  const exportPaper = buildExportPaper(paper, prepared)
  const titleStem = (exportPaper.title || '未命名论文').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60)
  const layout = options.layout ?? null
  const latex = format === 'tex' ? buildPaperLatex(exportPaper, layout) : null
  const extension =
    format === 'docx' ? 'docx' : format === 'pdf' ? 'pdf' : format === 'markdown' ? 'md' : format === 'html' ? 'html' : 'tex'
  const payload = {
    format,
    fileName: `${titleStem}.${extension}`,
    paper: exportPaper,
    ...(layout ? { layout } : {}),
    ...(format === 'pdf' || format === 'html' ? { text: buildPaperHtml(exportPaper, layout) } : {}),
    ...(format === 'markdown' ? { text: buildPaperMarkdown(exportPaper) } : {}),
    ...(latex ? { text: latex.text, ...(latex.assets.length ? { assets: latex.assets } : {}) } : {}),
    ...(format === 'pdf' && options.pdfBase64 ? { pdfBase64: options.pdfBase64 } : {})
  }
  try {
    return await window.api.writingExport(payload)
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}
