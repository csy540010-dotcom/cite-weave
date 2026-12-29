/**
 * LaTeX 文件导出：把渲染好的论文结构（含 CSL 参考文献与已排版的引文角标）转成可直接用
 * XeLaTeX 编译的 .tex；页面尺寸、页边距、字号、行距、分栏、行号来自当前期刊模板。
 * 正文图片会作为伴随资源写到 .tex 同目录的「<文件名>_assets」文件夹。
 */
import type { WritingExportPaper } from '../../../shared/writingTypes'
import { resolveJournalLayout, type JournalLayoutSpec } from '../../../shared/journalLayout'
import { blocksToLatex, escapeLatex } from './latexSyntax'

export type LatexAsset = {
  name: string
  dataUrl: string
}

export type LatexDocumentResult = {
  text: string
  assets: LatexAsset[]
}

function twipsToMm(twips: number): number {
  return Math.round((twips / 1440) * 25.4 * 10) / 10
}

function fontOption(sizePt: number | undefined): string {
  const value = sizePt ?? 12
  if (value <= 10.5) return '10pt'
  if (value <= 11.5) return '11pt'
  return '12pt'
}

export function buildPaperLatex(
  paper: WritingExportPaper,
  layout?: JournalLayoutSpec | null
): LatexDocumentResult {
  const spec = resolveJournalLayout(layout ?? null)
  const page = spec.page
  const body = spec.styles.body || {}
  const assets: LatexAsset[] = []

  const onImage = (asset: { src: string; alt: string; width?: number; height?: number }): string => {
    const match = /^data:image\/(png|jpe?g|gif|webp);base64,([a-z0-9+/=\s]+)$/i.exec(asset.src || '')
    const caption = asset.alt ? `\\caption{${escapeLatex(asset.alt)}}` : ''
    if (!match) {
      return `\\begin{figure}[htbp]\n\\centering\n\\fbox{${escapeLatex(asset.alt || '图片')}}\n${caption}\n\\end{figure}`
    }
    const rawExt = match[1].toLowerCase()
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt
    assets.push({ name: `image${assets.length + 1}.${ext}`, dataUrl: asset.src })
    return `\\begin{figure}[htbp]\n\\centering\n\\includegraphics[width=0.8\\linewidth]{cw-assets/image${assets.length}.${ext}}\n${caption}\n\\end{figure}`
  }

  const bodyLatex = blocksToLatex(paper.blocks || [], {
    highlight: 'colorbox',
    renderCitations: 'text',
    onImage
  }).trim()

  const preamble: string[] = [
    '% !TeX program = xelatex',
    `\\documentclass[${fontOption(body.sizePt)}]{article}`,
    '\\usepackage{ctex}',
    `\\usepackage[paperwidth=${twipsToMm(page.widthTwips)}mm,paperheight=${twipsToMm(page.heightTwips)}mm,left=${twipsToMm(page.marginLeftTwips)}mm,right=${twipsToMm(page.marginRightTwips)}mm,top=${twipsToMm(page.marginTopTwips)}mm,bottom=${twipsToMm(page.marginBottomTwips)}mm]{geometry}`,
    '\\usepackage{graphicx}',
    '\\usepackage{xcolor}',
    '\\usepackage[normalem]{ulem}'
  ]
  if (page.columns > 1) preamble.push('\\usepackage{multicol}')
  if (page.lineNumbers) preamble.push('\\usepackage{lineno}')
  preamble.push('\\usepackage[unicode,hidelinks]{hyperref}')
  preamble.push(`\\linespread{${body.lineSpacing ?? 1.5}}\\selectfont`)
  preamble.push(`\\setlength{\\parindent}{${body.firstLineIndentChars ?? 0}em}`)
  preamble.push(`\\setlength{\\parskip}{${body.spaceAfterPt ?? 9}pt}`)
  preamble.push('')
  preamble.push(`\\title{${escapeLatex(paper.title || '')}}`)
  if (paper.authors) preamble.push(`\\author{${escapeLatex(paper.authors)}}`)
  preamble.push('\\date{}')

  const documentLines: string[] = []
  documentLines.push('\\begin{document}')
  if (paper.title) documentLines.push('\\maketitle')
  if (paper.authors && !paper.title) {
    documentLines.push(`\\begin{center}${escapeLatex(paper.authors)}\\end{center}`)
  }
  if (paper.affiliation) {
    documentLines.push(`\\begin{center}\\small ${escapeLatex(paper.affiliation)}\\end{center}`)
  }
  if (paper.abstract) {
    const paragraphs = paper.abstract
      .split(/\n+/)
      .map((line) => escapeLatex(line.trim()))
      .filter(Boolean)
    if (paragraphs.length) {
      documentLines.push('\\begin{abstract}')
      documentLines.push(paragraphs.join('\n\n'))
      documentLines.push('\\end{abstract}')
    }
  }
  if (paper.keywords.length) {
    documentLines.push(`\\noindent\\textbf{关键词：}${escapeLatex(paper.keywords.join('；'))}\\par`)
  }
  if (page.lineNumbers) documentLines.push('\\linenumbers')
  const mainParts: string[] = []
  if (bodyLatex) mainParts.push(bodyLatex)
  if (paper.references.length) {
    const refs = paper.references
      .map((item) => `\\noindent\\hangindent=2em\\hangafter=1 ${escapeLatex(item)}\\par`)
      .join('\n')
    mainParts.push(`\\section*{参考文献}\n{\\setlength{\\parindent}{0pt}\\setlength{\\parskip}{4pt}\n${refs}\n}`)
  }
  if (mainParts.length) {
    const main = mainParts.join('\n\n')
    if (page.columns > 1) {
      documentLines.push(`\\begin{multicols}{${Math.min(3, Math.max(2, page.columns))}}`)
      documentLines.push(main)
      documentLines.push('\\end{multicols}')
    } else {
      documentLines.push(main)
    }
  }
  documentLines.push('\\end{document}')

  const text = [preamble.join('\n'), documentLines.join('\n'), ''].join('\n\n')
  return { text, assets }
}
