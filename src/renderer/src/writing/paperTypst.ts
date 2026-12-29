/**
 * Typst 源码与论文数据之间的双向转换：
 * - buildPaperTypst：标题 / 作者 / 摘要 / 关键词 + 大纲章节 + 正文 → 可直接由 typst.exe 编译的 .typ；
 * - parsePaperTypst：把编辑后的 Typst 源码解析回论文字段与富文本 HTML，供大纲同步与 Word/HTML 导出使用。
 */
import type { JournalLayoutSpec } from '../../../shared/journalLayout'
import type { TypesetTemplateId } from '../../../shared/typesetTypes'
import type { WritingBlock, WritingRun } from '../../../shared/writingTypes'
import { buildTypstPreamble } from '../../../shared/typesetTemplates'
import type { WritingExportPaperInput } from './paperExport'
import { paperToBlocks } from './paperExport'
import type { ParsedPaperSource, PaperSourceBuild } from './paperSource'
import { mergeOutlineBlocks } from './paperSource'
import type { WritingOutlineNode, WritingReference } from './writingStore'
import { escapeHtmlText, type ImageAsset, type ImageAssetMap } from './latexSyntax'

function escapeTypst(value: string): string {
  return String(value ?? '')
    .replace(/\\/g, '\\textbackslash ')
    .replace(/([#\[\]*_<>])/g, '\\$1')
    .replace(/\r\n?/g, '\n')
}

function escapeTypstBracket(value: string): string {
  return escapeTypst(value).replace(/\]/g, '\\]')
}

function runsToTypst(runs: WritingRun[], citeKeys: Record<string, string>): string {
  return (runs || [])
    .map((run) => {
      let text = String(run.text || '')
      if (run.citeId) {
        const key = citeKeys[run.citeId] || run.citeId
        return `@${key}`
      }
      if (run.code) return `\`${text.replace(/`/g, '')}\``
      if (run.link) return `#link("${run.link.replace(/"/g, '\\"')}")[${escapeTypstBracket(text)}]`
      if (run.sup) return `#super[${escapeTypstBracket(text)}]`
      if (run.sub) return `#sub[${escapeTypstBracket(text)}]`
      text = escapeTypst(text)
      if (run.bold) text = `*${text}*`
      if (run.italic) text = `_${text}_`
      if (run.underline) text = `#underline[${text}]`
      return text
    })
    .join('')
}

function blocksToTypst(
  blocks: WritingBlock[],
  citeKeys: Record<string, string>,
  onImage: (asset: ImageAsset) => string
): string {
  const out: string[] = []
  for (const block of blocks || []) {
    if (block.type === 'heading') {
      const eq = '='.repeat(Math.min(4, Math.max(1, block.level)))
      out.push(`${eq} ${runsToTypst(block.runs, citeKeys)}`)
    } else if (block.type === 'paragraph') {
      const text = runsToTypst(block.runs, citeKeys).trim()
      if (text) {
        if (block.align === 'center') out.push(`#align(center)[${text}]`)
        else if (block.align === 'right') out.push(`#align(right)[${text}]`)
        else out.push(text)
      }
    } else if (block.type === 'quote') {
      const text = runsToTypst(block.runs, citeKeys).trim()
      if (text) out.push(`#quote[${text}]`)
    } else if (block.type === 'code') {
      out.push('```', String(block.text || ''), '```')
    } else if (block.type === 'list') {
      const bullet = block.ordered ? '+' : '-'
      for (const item of block.items || []) {
        const text = runsToTypst(item, citeKeys).trim()
        if (text) out.push(`${bullet} ${text}`)
      }
    } else if (block.type === 'table') {
      const rows = block.rows || []
      const cols = Math.max(1, ...rows.map((row) => row.length))
      const cells = rows.flatMap((row) =>
        Array.from({ length: cols }, (_, index) => `[${runsToTypst(row[index] || [], citeKeys).trim()}]`)
      )
      out.push(`#table(columns: ${cols}, ${cells.join(', ')})`)
    } else if (block.type === 'image') {
      out.push(onImage({ src: block.src, alt: block.alt || '', width: block.width, height: block.height }))
    } else if (block.type === 'hr') {
      out.push('#line(length: 100%)')
    }
  }
  return out.join('\n\n')
}

/** 生成参考文献 BibTeX（供 Typst 的 #bibliography 与 Tectonic 共用）。 */
export function buildTypstBibliography(references: WritingReference[], citeKeys: Record<string, string>): string {
  return references
    .map((ref) => {
      const key = citeKeys[ref.id] || ref.id
      const type = String(ref.itemType || '').toLowerCase()
      const entryType =
        type.includes('book') ? 'book' :
        type.includes('conference') || type.includes('proceedings') ? 'inproceedings' :
        type.includes('thesis') ? 'phdthesis' : 'article'
      const fields: string[] = []
      const add = (name: string, value?: string): void => {
        const v = String(value || '').trim()
        if (v) fields.push(`  ${name} = {${v.replace(/[{}]/g, '')}}`)
      }
      add('author', ref.authors)
      add('title', ref.title)
      if (entryType === 'article') add('journal', ref.source)
      else if (entryType === 'inproceedings') add('booktitle', ref.source)
      else add('publisher', ref.source)
      add('year', ref.year)
      add('volume', ref.volume)
      add('number', ref.issue)
      add('pages', ref.pages)
      add('doi', ref.doi)
      add('url', ref.url)
      return `@${entryType}{${key},\n${fields.join(',\n')}\n}`
    })
    .join('\n\n')
}

export type PaperTypstBuild = PaperSourceBuild & {
  bibliography: string
}

export function buildPaperTypst(
  input: WritingExportPaperInput,
  outline: WritingOutlineNode[],
  references: WritingReference[] = [],
  layout: JournalLayoutSpec,
  templateId: TypesetTemplateId
): PaperTypstBuild {
  const citeKeys: Record<string, string> = {}
  references.forEach((ref, index) => {
    citeKeys[ref.id] = `ref${index + 1}`
  })
  const images: ImageAssetMap = {}
  let imageSeq = 0
  const blocks = mergeOutlineBlocks(paperToBlocks(input.content || ''), outline || [])
  const body = blocksToTypst(blocks, citeKeys, (asset: ImageAsset) => {
    imageSeq += 1
    const ext = /^data:image\/([a-z0-9.+-]+);/i.exec(asset.src || '')?.[1]
    const name = `img${imageSeq}.${ext === 'jpeg' ? 'jpg' : ext || 'png'}`
    images[name] = { ...asset }
    return `#figure(image("${name}"), caption: [${escapeTypstBracket(asset.alt || '')}])`
  })
  const preamble = buildTypstPreamble(templateId, layout)
  const title = String(input.title || '').trim()
  const authors = String(input.authors || '').trim()
  const affiliation = String(input.affiliation || '').trim()
  const abstract = String(input.abstract || '').trim()
  const keywords = (input.keywords || []).map((item) => String(item || '').trim()).filter(Boolean)
  const header = [
    title ? `#align(center)[#text(size: 17pt, weight: "bold")[${escapeTypstBracket(title)}]]` : '',
    authors ? `#align(center)[${escapeTypstBracket(authors)}]` : '',
    affiliation ? `#align(center)[${escapeTypstBracket(affiliation)}]` : '',
    abstract ? `#align(center)[*摘要*：${escapeTypstBracket(abstract)}]` : '',
    keywords.length ? `#align(center)[关键词：${escapeTypstBracket(keywords.join('；'))}]` : ''
  ].filter(Boolean)
  const chunks = [preamble, ...header, body.trim()]
  if (references.length) chunks.push('#bibliography("refs.bib")')
  return {
    text: `${chunks.filter(Boolean).join('\n\n')}\n`,
    images,
    citeKeys,
    bibliography: buildTypstBibliography(references, citeKeys)
  }
}

// ---------------------------------------------------------------- 解析

function unescapeTypst(value: string): string {
  return String(value ?? '')
    .replace(/\\([\\#\[\]*_<>])/g, '$1')
    .replace(/\\textbackslash\s/g, '\\')
}

export function parseTypstInline(
  value: string,
  options: { resolveCite?: (key: string) => string } = {}
): string {
  const source = String(value ?? '')
  let html = ''
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === '\\' && i + 1 < source.length) {
      const next = source[i + 1]
      if (next === 'textbackslash') {
        html += '\\'
        i += next.length + 2
        continue
      }
      if (/[#\[\]*_<>]/.test(next)) {
        html += escapeHtmlText(next)
        i += 2
        continue
      }
      html += escapeHtmlText(ch)
      i += 1
      continue
    }
    if (ch === '@') {
      const m = /^@([a-zA-Z0-9_:-]+)/.exec(source.slice(i))
      if (m) {
        html += options.resolveCite ? options.resolveCite(m[1]) : escapeHtmlText(m[0])
        i += m[0].length
        continue
      }
    }
    if (ch === '*' || ch === '_') {
      const end = source.indexOf(ch, i + 1)
      if (end > i + 1 && source[i + 1] !== ' ') {
        html += ch === '*' ? '<strong>' : '<em>'
        html += parseTypstInline(source.slice(i + 1, end), options)
        html += ch === '*' ? '</strong>' : '</em>'
        i = end + 1
        continue
      }
    }
    if (ch === '`') {
      const end = source.indexOf('`', i + 1)
      if (end > i) {
        html += `<code>${escapeHtmlText(source.slice(i + 1, end))}</code>`
        i = end + 1
        continue
      }
    }
    if (ch === '$') {
      const end = source.indexOf('$', i + 1)
      if (end > i) {
        html += `<span>${escapeHtmlText(source.slice(i, end + 1))}</span>`
        i = end + 1
        continue
      }
    }
    if (source.startsWith('#super[', i) || source.startsWith('#sub[', i)) {
      const isSup = source.startsWith('#super[', i)
      const start = i + (isSup ? 7 : 5)
      const end = source.indexOf(']', start)
      if (end > start) {
        const tag = isSup ? 'sup' : 'sub'
        html += `<${tag}>${parseTypstInline(source.slice(start, end), options)}</${tag}>`
        i = end + 1
        continue
      }
    }
    if (source.startsWith('#link(', i)) {
      const m = /^#link\("([^"]*)"\)\[([^\]]*)\]/.exec(source.slice(i))
      if (m) {
        html += `<a href="${escapeHtmlText(m[1]).replace(/"/g, '&quot;')}">${parseTypstInline(m[2], options)}</a>`
        i += m[0].length
        continue
      }
    }
    html += escapeHtmlText(ch)
    i += 1
  }
  return html
}

function matchBracket(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '\\') {
      i += 1
      continue
    }
    if (text[i] === '[') depth += 1
    else if (text[i] === ']') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return -1
}

export function parsePaperTypst(
  source: string,
  context: { images?: ImageAssetMap; references?: WritingReference[]; citeKeys?: Record<string, string> } = {}
): ParsedPaperSource {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n')
  const state: ParsedPaperSource = {
    title: '',
    authors: '',
    affiliation: '',
    abstract: '',
    keywords: [],
    content: ''
  }
  const images = context.images || {}
  const references = context.references || []
  const reverseCite = new Map<string, string>()
  for (const [id, key] of Object.entries(context.citeKeys || {})) reverseCite.set(key, id)
  const citeIndex = new Map<string, number>()
  references.forEach((ref, index) => citeIndex.set(ref.id, index))
  const resolveCite = (rawKey: string): string => {
    const id = reverseCite.get(rawKey) || rawKey
    const index = citeIndex.get(id)
    if (index === undefined) return `[${escapeHtmlText(rawKey)}]`
    const safeId = escapeHtmlText(id).replace(/"/g, '&quot;')
    return `<sup data-cite-id="${safeId}">[${index + 1}]</sup>`
  }
  const inlineOpts = { resolveCite }
  const plain = (value: string): string => unescapeTypst(value).trim()

  const headerParts: string[] = []
  const bodyLines: string[] = []
  let inCodeFence = false
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('```')) {
      inCodeFence = !inCodeFence
      bodyLines.push(raw)
      continue
    }
    if (!inCodeFence && /^#(?:set|show|align\(center\)\[#text|align\(center\)\[|bibliography\()/.test(line)) {
      const centerMatch = /^#align\(center\)\[(.*)\]$/.exec(line)
      if (centerMatch) {
        const inner = centerMatch[1]
        const titleMatch = /^#text\([^)]*\)\[(.*)\]$/.exec(inner)
        if (titleMatch && !state.title) state.title = plain(titleMatch[1])
        else if (inner.startsWith('*摘要*：') || inner.startsWith('*Abstract*:') || inner.startsWith('*Abstract*：')) {
          state.abstract = plain(inner.replace(/^\*[^*]+\*[：:]\s*/, ''))
        } else if (inner.startsWith('关键词：') || inner.startsWith('Keywords:')) {
          state.keywords = plain(inner.replace(/^(关键词|Keywords)[：:]\s*/, ''))
            .split(/[;；,，]/)
            .map((item) => item.trim())
            .filter(Boolean)
        } else if (!state.authors && !state.affiliation && !state.title) {
          // 标题行中的 #text 已在上面处理；此处保留给普通居中元数据。
          headerParts.push(inner)
        } else if (!state.authors) {
          state.authors = plain(inner)
        } else if (!state.affiliation) {
          state.affiliation = plain(inner)
        }
        continue
      }
      if (line.startsWith('#set ') || line.startsWith('#show ') || line.startsWith('#bibliography(')) {
        continue
      }
    }
    bodyLines.push(raw)
  }

  const parseBlocks = (blockLines: string[]): string => {
    const parts: string[] = []
    let i = 0
    while (i < blockLines.length) {
      const line = blockLines[i].trim()
      if (!line || line.startsWith('//')) {
        i += 1
        continue
      }
      if (line.startsWith('```')) {
        const code: string[] = []
        i += 1
        while (i < blockLines.length && !blockLines[i].trim().startsWith('```')) {
          code.push(blockLines[i])
          i += 1
        }
        i += 1
        parts.push(`<pre><code>${escapeHtmlText(code.join('\n'))}</code></pre>`)
        continue
      }
      const hm = /^(={1,4})\s+(.+)$/.exec(line)
      if (hm) {
        const level = hm[1].length
        parts.push(`<h${level}>${parseTypstInline(hm[2], inlineOpts).trim()}</h${level}>`)
        i += 1
        continue
      }
      const listMatch = /^([-+])\s+(.+)$/.exec(line)
      if (listMatch) {
        const ordered = listMatch[1] === '+'
        const items: string[] = []
        const marker = listMatch[1]
        while (i < blockLines.length) {
          const cur = blockLines[i].trim()
          const m = new RegExp(`^\\${marker}\\s+(.+)$`).exec(cur)
          if (m) items.push(parseTypstInline(m[1], inlineOpts).trim())
          else if (!cur || cur.startsWith('//')) break
          else if (items.length) items[items.length - 1] += ' ' + parseTypstInline(cur, inlineOpts).trim()
          i += 1
        }
        const tag = ordered ? 'ol' : 'ul'
        parts.push(`<${tag}>${items.map((item) => `<li>${item}</li>`).join('')}</${tag}>`)
        continue
      }
      const figMatch = /^#figure\(image\("([^"]+)"[^)]*\)(?:,\s*caption:\s*\[([^\]]*)\])?\)\s*$/.exec(line)
      if (figMatch) {
        const asset = images[figMatch[1]]
        if (asset) {
          const attrs = [
            `src="${escapeHtmlText(asset.src).replace(/"/g, '&quot;')}"`,
            `alt="${escapeHtmlText(asset.alt || figMatch[2] || '').replace(/"/g, '&quot;')}"`
          ]
          if (asset.width) attrs.push(`width="${Math.round(asset.width)}"`)
          if (asset.height) attrs.push(`height="${Math.round(asset.height)}"`)
          parts.push(`<p><img ${attrs.join(' ')}/></p>`)
        }
        i += 1
        continue
      }
      if (line.startsWith('#table(')) {
        const full = blockLines.slice(i).join('\n')
        const open = full.indexOf('[')
        if (open >= 0) {
          const cells: string[] = []
          let cursor = open
          while (cursor < full.length) {
            const start = full.indexOf('[', cursor)
            if (start < 0) break
            const end = matchBracket(full, start)
            if (end < 0) break
            cells.push(parseTypstInline(full.slice(start + 1, end), inlineOpts).trim())
            cursor = end + 1
          }
          const colsMatch = /#table\(columns:\s*(\d+)/.exec(full)
          const cols = Math.max(1, Number(colsMatch?.[1]) || 1)
          if (cells.length >= cols) {
            const rows: string[][] = []
            for (let c = 0; c < cells.length; c += cols) rows.push(cells.slice(c, c + cols))
            const rowHtml = (tag: 'th' | 'td', row: string[]): string =>
              `<tr>${Array.from({ length: cols }, (_, c) => `<${tag}>${row[c] || '<br/>'}</${tag}>`).join('')}</tr>`
            parts.push(`<table><thead>${rowHtml('th', rows[0])}</thead><tbody>${rows.slice(1).map((row) => rowHtml('td', row)).join('')}</tbody></table>`)
          }
        }
        i += 1
        continue
      }
      if (/^#(?:line|v|pagebreak|linebreak)\(/.test(line)) {
        if (line.startsWith('#line(')) parts.push('<hr/>')
        i += 1
        continue
      }
      const centerMatch = /^#align\((center|right)\)\[(.*)\]$/.exec(line)
      if (centerMatch) {
        const inner = parseTypstInline(centerMatch[2], inlineOpts).trim()
        if (inner) {
          const style = centerMatch[1] === 'center' ? ' style="text-align:center"' : ' style="text-align:right"'
          parts.push(`<p${style}>${inner}</p>`)
        }
        i += 1
        continue
      }
      const para: string[] = []
      while (i < blockLines.length) {
        const cur = blockLines[i].trim()
        if (!cur || cur.startsWith('//')) break
        if (para.length > 0 && /^(={1,4}\s|[-+]\s|#|```)/.test(cur)) break
        para.push(cur)
        i += 1
      }
      const text = parseTypstInline(para.join('\n'), inlineOpts).trim()
      if (text) parts.push(`<p>${text}</p>`)
    }
    return parts.join('\n')
  }
  state.content = parseBlocks(bodyLines)
  return state
}
