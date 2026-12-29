/**
 * 双引擎期刊 / 会议模板预设：
 * - 导言区（preamble）由模板 + 版式参数生成，正文源码保持引擎原生语法；
 * - 切换模板时只替换导言区，用户在正文里写的内容原样保留。
 */
import type { JournalLayoutSpec } from './journalLayout'
import type { TypesetEngine, TypesetTemplateId } from './typesetTypes'

export type TypesetTemplateOption = {
  id: TypesetTemplateId
  name: string
  hint: string
}

export const TYPESET_TEMPLATES: TypesetTemplateOption[] = [
  { id: 'default', name: '通用论文', hint: '简洁单栏 / 适合草稿与中文写作' },
  { id: 'ieee', name: 'IEEE 会议', hint: '双栏、10pt、会议论文风格' },
  { id: 'acm', name: 'ACM 会议', hint: '双栏、9pt、sigconf 风格' },
  { id: 'cn-journal', name: '中文期刊', hint: 'ctex 中文版式、双栏可选' }
]

export function typesetTemplateName(id: TypesetTemplateId): string {
  return TYPESET_TEMPLATES.find((item) => item.id === id)?.name || '通用论文'
}

function mmFromTwips(twips: number): number {
  return Math.max(8, Math.min(60, Math.round((twips / 1440) * 25.4)))
}

/** 生成 Typst 导言区（含页面、字体、行距与分栏设置）。 */
export function buildTypstPreamble(templateId: TypesetTemplateId, layout: JournalLayoutSpec): string {
  const page = layout.page
  const body = layout.styles.body || {}
  const margin = mmFromTwips(page.marginTopTwips)
  const columns = Math.max(1, Math.min(3, page.columns || 1))
  const sizePt = Math.max(7, Math.min(18, body.sizePt ?? 11))
  const leading = Math.max(0.4, Math.min(3, (body.lineSpacing ?? 1.5) * 0.65))
  const lines = [
    `// 模板：${typesetTemplateName(templateId)} · Typst`,
    `#set page(paper: "a4", margin: ${margin}mm, columns: ${columns})`,
    `#set text(font: ("Microsoft YaHei", "SimSun", "New Computer Modern"), lang: "zh", size: ${sizePt}pt)`,
    `#set par(justify: true, leading: ${leading.toFixed(2)}em)`
  ]
  if (templateId === 'ieee' || templateId === 'acm') {
    lines.push('#show heading: it => block(above: 0.8em, below: 0.4em, it)')
  }
  return lines.join('\n')
}

/** 生成 LaTeX 导言区（含 ctex 中文、页面、行距、行号与分栏）。 */
export function buildLatexPreamble(templateId: TypesetTemplateId, layout: JournalLayoutSpec): string {
  const page = layout.page
  const body = layout.styles.body || {}
  const margin = mmFromTwips(page.marginTopTwips)
  const columns = Math.max(1, Math.min(3, page.columns || 1))
  const sizePt = Math.max(7, Math.min(18, Math.round(body.sizePt ?? 11)))
  const spacing = Math.max(1, Math.min(3, body.lineSpacing ?? 1.5))
  const twoColumn = columns > 1 ? ',twocolumn' : ''
  let documentClass = `\\documentclass[UTF8,${sizePt}pt,a4paper${twoColumn}]{ctexart}`
  if (templateId === 'ieee') {
    documentClass = `\\documentclass[${sizePt}pt${columns > 1 ? ',conference' : ''}]{IEEEtran}`
  } else if (templateId === 'acm') {
    documentClass = `\\documentclass[${sizePt}pt${columns > 1 ? ',sigconf' : ''}]{acmart}`
  }
  const lines = [
    `% 模板：${typesetTemplateName(templateId)} · LaTeX`,
    documentClass,
    '\\usepackage{amsmath,amssymb,graphicx,booktabs,geometry,enumitem}'
  ]
  if (templateId === 'ieee') {
    lines.push('\\usepackage[UTF8]{ctex}')
  } else if (templateId === 'acm') {
    lines.push('\\usepackage[UTF8]{ctex}')
  }
  lines.push(`\\geometry{top=${margin}mm,bottom=${margin}mm,left=${margin}mm,right=${margin}mm}`)
  lines.push(`\\linespread{${spacing.toFixed(2)}}\\selectfont`)
  lines.push(
    '\\providecommand{\\affiliation}[1]{}',
    '\\providecommand{\\keywords}[1]{\\par\\vspace{4pt}{\\small 关键词：#1}\\par}'
  )
  if (page.lineNumbers && templateId !== 'ieee' && templateId !== 'acm') {
    lines.push('\\usepackage{lineno}', '\\linenumbers')
  }
  lines.push('\\date{}')
  lines.push('')
  return lines.join('\n')
}

export function buildTypesetPreamble(
  engine: TypesetEngine,
  templateId: TypesetTemplateId,
  layout: JournalLayoutSpec
): string {
  return engine === 'typst'
    ? buildTypstPreamble(templateId, layout)
    : buildLatexPreamble(templateId, layout)
}

/**
 * 切换模板 / 引擎时替换导言区，保留用户正文：
 * - Typst：跳过开头的 #set / #show / 注释，保留其余内容；
 * - LaTeX：从 \begin{document} 起保留其余内容。
 */
export function replaceTypesetPreamble(
  _engine: TypesetEngine,
  source: string,
  preamble: string
): string {
  const normalized = String(source ?? '').replace(/\r\n?/g, '\n')
  if (normalized.includes('\\begin{document}')) {
    const idx = normalized.indexOf('\\begin{document}')
    const body = normalized.slice(idx)
    const metaLines = normalized
      .slice(0, idx)
      .split('\n')
      .filter((line) => /^\\(title|author|affiliation)\{/.test(line.trim()))
    const head = [preamble.trim(), ...metaLines.map((line) => line.trim())].filter(Boolean).join('\n')
    return `${head}\n\n${body.startsWith('\n') ? '' : '\n'}${body}`
  }
  const lines = normalized.split('\n')
  let cut = 0
  while (cut < lines.length) {
    const line = lines[cut].trim()
    if (!line || line.startsWith('//') || line.startsWith('#set ') || line.startsWith('#show ')) {
      cut += 1
      continue
    }
    break
  }
  const body = lines.slice(cut).join('\n').replace(/^\n+/, '')
  return `${preamble}\n\n${body}`
}
