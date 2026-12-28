/**
 * 导出中心：把文献库 / 文章库记录转换为通用题录文件。
 *
 * 支持的格式：
 * - BibTeX (.bib)        Zotero / EndNote / JabRef / LaTeX 通用
 * - RIS (.ris)           Zotero / EndNote / NoteExpress / Mendeley 通用
 * - EndNote 题录 (.enw)  EndNote / EndNote Web 导入
 * - CSL-JSON (.json)     Pandoc / Zotero / Citation.js 等结构化消费
 * - Markdown (.md)       人读归档：元数据 + 摘要/总结 + 文章正文摘录
 * - CSV (.csv)           Excel / WPS 表格（UTF-8 BOM）
 */
import type { ExportAttachmentPayload, ExportFormat } from '../../../shared/exportTypes'
import type { LibraryRecord } from '../library/LibraryView'

export type ExportItem = {
  id: string
  kind: 'literature' | 'article'
  itemType: string
  title: string
  authors: string[]
  year: string
  journal: string
  volume: string
  issue: string
  pages: string
  publisher: string
  doi: string
  isbn: string
  issn: string
  url: string
  abstract: string
  keywords: string[]
  text: string
  createdAt: number
  attachments: ExportAttachmentPayload[]
}

export type ExportFormatMeta = {
  id: ExportFormat
  label: string
  ext: string
  filterName: string
  description: string
  bom?: boolean
}

export const EXPORT_FORMATS: ExportFormatMeta[] = [
  {
    id: 'bibtex',
    label: 'BibTeX',
    ext: 'bib',
    filterName: 'BibTeX 题录',
    description: 'Zotero、EndNote、JabRef、LaTeX 通用题录格式'
  },
  {
    id: 'ris',
    label: 'RIS',
    ext: 'ris',
    filterName: 'RIS 题录',
    description: 'Zotero、EndNote、NoteExpress、Mendeley 通用'
  },
  {
    id: 'enw',
    label: 'EndNote 题录',
    ext: 'enw',
    filterName: 'EndNote Tagged 题录',
    description: 'EndNote / EndNote Web 可直接导入的 Tagged 格式'
  },
  {
    id: 'csl-json',
    label: 'CSL-JSON',
    ext: 'json',
    filterName: 'CSL-JSON 数据',
    description: 'Pandoc、Zotero、Citation.js 使用的结构化数据'
  },
  {
    id: 'markdown',
    label: 'Markdown',
    ext: 'md',
    filterName: 'Markdown 文档',
    description: '便于阅读与归档：题录信息 + 摘要/总结 + 文章正文摘录'
  },
  {
    id: 'csv',
    label: 'CSV 表格',
    ext: 'csv',
    filterName: 'CSV 表格',
    description: 'Excel / WPS 可直接打开，方便统计与筛选（UTF-8 BOM）',
    bom: true
  }
]

export function exportFormatMeta(format: ExportFormat): ExportFormatMeta {
  return EXPORT_FORMATS.find((item) => item.id === format) ?? EXPORT_FORMATS[0]
}

function clipText(value: string | undefined, max: number): string {
  const text = String(value || '').trim()
  if (!text) return ''
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 把一条文献库/文章库记录整理为导出项（附带可复制的附件清单）。 */
export function toExportItem(record: LibraryRecord, index: number): ExportItem {
  const isArticle = Boolean(record.isClip || record.identifierKind === 'clip')
  const title = (record.metadata?.title || record.name || '').trim() || record.id
  const authors = (record.metadata?.authors ?? []).filter((name) => name && name.trim())
  const keywords = Array.from(
    new Set(
      [...(record.metadata?.keywords ?? []), ...(record.keywords ?? []), ...(record.tags ?? [])]
        .map((tag) => String(tag || '').trim())
        .filter(Boolean)
    )
  )
  const attachments: ExportAttachmentPayload[] = []
  if (isArticle) {
    for (const image of record.clipImages ?? []) {
      if (image.path) {
        attachments.push({
          folder: `${String(index + 1).padStart(3, '0')}-${title}`,
          fileName: image.fileName || 'image',
          path: image.path
        })
      }
    }
  } else {
    for (const ref of record.fileAttachments ?? []) {
      if (ref.path) {
        attachments.push({
          folder: `${String(index + 1).padStart(3, '0')}-${title}`,
          fileName: ref.fileName || 'attachment.pdf',
          path: ref.path
        })
      }
    }
  }
  return {
    id: record.id,
    kind: isArticle ? 'article' : 'literature',
    itemType: isArticle
      ? 'webpage'
      : record.literatureItemType || record.itemType || 'other',
    title,
    authors,
    year: String(record.metadata?.year || '').trim(),
    journal: String(
      isArticle ? record.clipSite || record.source || '' : record.publicationTitle || record.metadata?.journal || ''
    ).trim(),
    volume: String(record.volume || record.metadata?.volume || '').trim(),
    issue: String(record.issue || record.metadata?.issue || '').trim(),
    pages: String(record.pages || record.metadata?.pages || '').trim(),
    publisher: String(record.publisher || record.metadata?.publisher || '').trim(),
    doi: String(record.metadata?.doi || record.doi || '').trim(),
    isbn: String(record.isbn || '').trim(),
    issn: String(record.issn || record.metadata?.issn || '').trim(),
    url: String(record.link || record.doi || '').trim(),
    abstract: String(
      isArticle ? record.abstract || record.metadata?.abstract || '' : record.abstract || record.metadata?.abstract || ''
    ).trim(),
    keywords,
    text: isArticle ? String(record.clipText || '') : '',
    createdAt: Number(record.createdAt) || 0,
    attachments
  }
}

/** 生成导出项序列，并保证附件分组名唯一。 */
export function buildExportItems(records: LibraryRecord[]): ExportItem[] {
  return records.map((record, index) => toExportItem(record, index))
}

function bibEscape(value: string): string {
  return String(value || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/([&%#_])/g, '\\$1')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .trim()
}

function bibType(item: ExportItem): string {
  if (item.kind === 'article') return 'misc'
  switch (item.itemType) {
    case 'journalArticle':
      return 'article'
    case 'book':
      return 'book'
    case 'bookChapter':
      return 'incollection'
    case 'conferencePaper':
      return 'inproceedings'
    case 'thesis':
      return 'phdthesis'
    default:
      return 'misc'
  }
}

function bibKeyBase(item: ExportItem, index: number): string {
  const firstAuthor = item.authors[0] || ''
  const surname = /[A-Za-z]/.test(firstAuthor)
    ? firstAuthor.split(/[\s,]+/).pop() || ''
    : ''
  const titleWord = (item.title.match(/[A-Za-z][A-Za-z0-9-]{2,}/) || [''])[0]
  const base = `${surname}${item.year || ''}${titleWord}`.replace(/[^A-Za-z0-9]/g, '')
  return base || `citeweave_${String(index + 1).padStart(3, '0')}`
}

function buildBibtex(items: ExportItem[]): string {
  const used = new Map<string, number>()
  const entries = items.map((item, index) => {
    const base = bibKeyBase(item, index)
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    const key = count === 0 ? base : `${base}-${count + 1}`
    const fields: Array<[string, string]> = []
    if (item.title) fields.push(['title', `{${bibEscape(item.title)}}`])
    if (item.authors.length) {
      fields.push(['author', `{${item.authors.map((name) => bibEscape(name)).join(' and ')}}`])
    }
    if (item.year) fields.push(['year', `{${bibEscape(item.year)}}`])
    if (item.kind === 'article') {
      if (item.journal) fields.push(['howpublished', `{${bibEscape(item.journal)}}`])
      if (item.url) fields.push(['url', item.url])
      fields.push(['note', '{CiteWeave 文章库}'])
    } else {
      if (item.journal) fields.push(['journal', `{${bibEscape(item.journal)}}`])
      if (item.volume) fields.push(['volume', `{${bibEscape(item.volume)}}`])
      if (item.issue) fields.push(['number', `{${bibEscape(item.issue)}}`])
      if (item.pages) fields.push(['pages', `{${bibEscape(item.pages)}}`])
      if (item.publisher) fields.push(['publisher', `{${bibEscape(item.publisher)}}`])
      if (item.doi) fields.push(['doi', `{${bibEscape(item.doi)}}`])
      if (item.isbn) fields.push(['isbn', `{${bibEscape(item.isbn)}}`])
      if (item.issn) fields.push(['issn', `{${bibEscape(item.issn)}}`])
      if (item.url) fields.push(['url', item.url])
    }
    if (item.keywords.length) fields.push(['keywords', `{${bibEscape(item.keywords.join(', '))}}`])
    if (item.abstract) fields.push(['abstract', `{${bibEscape(item.abstract)}}`])
    const body = fields.map(([name, value]) => `  ${name} = ${value}`).join(',\n')
    return `@${bibType(item)}{${key},\n${body}\n}`
  })
  return `${entries.join('\n\n')}\n`
}

function risType(item: ExportItem): string {
  if (item.kind === 'article') return 'ELEC'
  switch (item.itemType) {
    case 'journalArticle':
      return 'JOUR'
    case 'book':
      return 'BOOK'
    case 'bookChapter':
      return 'CHAP'
    case 'conferencePaper':
      return 'CONF'
    case 'thesis':
      return 'THES'
    default:
      return 'GEN'
  }
}

function buildRis(items: ExportItem[]): string {
  const blocks = items.map((item) => {
    const lines: string[] = [`TY  - ${risType(item)}`]
    if (item.title) lines.push(`TI  - ${item.title.replace(/\r?\n+/g, ' ')}`)
    for (const author of item.authors) lines.push(`AU  - ${author}`)
    if (item.year) lines.push(`PY  - ${item.year}`)
    if (item.kind === 'article') {
      if (item.journal) lines.push(`JO  - ${item.journal}`)
      if (item.abstract) lines.push(`AB  - ${item.abstract.replace(/\r?\n+/g, ' ')}`)
      if (item.url) lines.push(`UR  - ${item.url}`)
      for (const keyword of item.keywords) lines.push(`KW  - ${keyword}`)
    } else {
      if (item.journal) lines.push(`JO  - ${item.journal}`)
      if (item.volume) lines.push(`VL  - ${item.volume}`)
      if (item.issue) lines.push(`IS  - ${item.issue}`)
      if (item.pages) lines.push(`SP  - ${item.pages}`)
      if (item.publisher) lines.push(`PB  - ${item.publisher}`)
      if (item.doi) lines.push(`DO  - ${item.doi}`)
      if (item.isbn || item.issn) lines.push(`SN  - ${item.isbn || item.issn}`)
      if (item.abstract) lines.push(`AB  - ${item.abstract.replace(/\r?\n+/g, ' ')}`)
      for (const keyword of item.keywords) lines.push(`KW  - ${keyword}`)
      if (item.url) lines.push(`UR  - ${item.url}`)
    }
    lines.push('ER  - ')
    return lines.join('\r\n')
  })
  return `${blocks.join('\r\n\r\n')}\r\n`
}

function enwType(item: ExportItem): string {
  if (item.kind === 'article') return 'Web Page'
  switch (item.itemType) {
    case 'journalArticle':
      return 'Journal Article'
    case 'book':
      return 'Book'
    case 'bookChapter':
      return 'Book Section'
    case 'conferencePaper':
      return 'Conference Paper'
    case 'thesis':
      return 'Thesis'
    default:
      return 'Generic'
  }
}

function buildEnw(items: ExportItem[]): string {
  const blocks = items.map((item) => {
    const lines: string[] = [`%0 ${enwType(item)}`]
    for (const author of item.authors) lines.push(`%A ${author}`)
    if (item.title) lines.push(`%T ${item.title.replace(/\r?\n+/g, ' ')}`)
    if (item.kind === 'article') {
      if (item.journal) lines.push(`%J ${item.journal}`)
      if (item.year) lines.push(`%D ${item.year}`)
      if (item.abstract) lines.push(`%X ${item.abstract.replace(/\r?\n+/g, ' ')}`)
      for (const keyword of item.keywords) lines.push(`%K ${keyword}`)
      if (item.url) lines.push(`%U ${item.url}`)
    } else {
      if (item.journal) lines.push(`%J ${item.journal}`)
      if (item.year) lines.push(`%D ${item.year}`)
      if (item.volume) lines.push(`%V ${item.volume}`)
      if (item.issue) lines.push(`%N ${item.issue}`)
      if (item.pages) lines.push(`%P ${item.pages}`)
      if (item.publisher) lines.push(`%I ${item.publisher}`)
      if (item.doi) lines.push(`%R ${item.doi}`)
      if (item.isbn || item.issn) lines.push(`%@ ${item.isbn || item.issn}`)
      if (item.abstract) lines.push(`%X ${item.abstract.replace(/\r?\n+/g, ' ')}`)
      for (const keyword of item.keywords) lines.push(`%K ${keyword}`)
      if (item.url) lines.push(`%U ${item.url}`)
    }
    return lines.join('\r\n')
  })
  return `${blocks.join('\r\n\r\n')}\r\n`
}

function cslType(item: ExportItem): string {
  if (item.kind === 'article') return 'webpage'
  switch (item.itemType) {
    case 'journalArticle':
      return 'article-journal'
    case 'book':
      return 'book'
    case 'bookChapter':
      return 'chapter'
    case 'conferencePaper':
      return 'paper-conference'
    case 'thesis':
      return 'thesis'
    default:
      return 'document'
  }
}

function cslAuthor(name: string): Record<string, string> {
  const text = name.trim()
  if (!text) return { literal: '' }
  if (text.includes(',')) {
    const [family, ...rest] = text.split(',')
    const given = rest.join(',').trim()
    return given ? { family: family.trim(), given } : { literal: text }
  }
  const parts = text.split(/\s+/)
  if (parts.length === 1) return { literal: text }
  return { family: parts[parts.length - 1], given: parts.slice(0, -1).join(' ') }
}

function buildCslJson(items: ExportItem[]): string {
  const list = items.map((item, index) => {
    const yearNum = Number(item.year)
    const entry: Record<string, unknown> = {
      id: item.id || `item-${index + 1}`,
      type: cslType(item),
      title: item.title
    }
    if (item.authors.length) entry.author = item.authors.map(cslAuthor)
    if (Number.isFinite(yearNum) && yearNum > 0) entry.issued = { 'date-parts': [[yearNum]] }
    if (item.kind === 'article') {
      if (item.journal) entry['container-title'] = item.journal
      if (item.url) entry.URL = item.url
      if (item.abstract) entry.abstract = item.abstract
      if (item.keywords.length) entry.keyword = item.keywords.join(', ')
    } else {
      if (item.journal) entry['container-title'] = item.journal
      if (item.volume) entry.volume = item.volume
      if (item.issue) entry.issue = item.issue
      if (item.pages) entry.page = item.pages
      if (item.publisher) entry.publisher = item.publisher
      if (item.doi) entry.DOI = item.doi
      if (item.isbn) entry.ISBN = item.isbn
      if (item.issn) entry.ISSN = item.issn
      if (item.url) entry.URL = item.url
      if (item.abstract) entry.abstract = item.abstract
      if (item.keywords.length) entry.keyword = item.keywords.join(', ')
    }
    return entry
  })
  return `${JSON.stringify(list, null, 2)}\n`
}

function mdLine(label: string, value: string): string {
  return value ? `- **${label}**：${value.replace(/\r?\n+/g, ' ')}` : ''
}

function buildMarkdown(items: ExportItem[]): string {
  const out: string[] = []
  out.push('# CiteWeave 导出')
  out.push('')
  out.push(`> 导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })} ｜ 共 ${items.length} 条记录`)
  out.push('')
  items.forEach((item, index) => {
    out.push(`## ${index + 1}. ${item.title}`)
    out.push('')
    const meta = [
      mdLine('来源', item.kind === 'article' ? `文章库${item.journal ? ` · ${item.journal}` : ''}` : '文献库'),
      mdLine('类型', item.itemType),
      mdLine('作者', item.authors.join('、')),
      mdLine('年份', item.year),
      mdLine('期刊 / 来源', item.journal),
      mdLine('卷 / 期 / 页码', [item.volume, item.issue, item.pages].filter(Boolean).join(' / ')),
      mdLine('出版社', item.publisher),
      mdLine('DOI', item.doi),
      mdLine('ISBN', item.isbn),
      mdLine('ISSN', item.issn),
      mdLine('链接', item.url),
      mdLine('关键词 / 标签', item.keywords.join('、')),
      mdLine(item.kind === 'article' ? '总结' : '摘要', item.abstract)
    ].filter(Boolean)
    out.push(...meta)
    if (item.kind === 'article' && item.text.trim()) {
      out.push('')
      out.push('### 正文')
      out.push('')
      out.push(clipText(item.text, 40_000))
    }
    out.push('')
  })
  return `${out.join('\n').trim()}\n`
}

function csvCell(value: string): string {
  const text = String(value ?? '').replace(/\r?\n+/g, ' ')
  return `"${text.replace(/"/g, '""')}"`
}

function buildCsv(items: ExportItem[]): string {
  const headers = [
    '编号',
    '库',
    '类型',
    '标题',
    '作者',
    '年份',
    '期刊/来源',
    '卷',
    '期',
    '页码',
    '出版社',
    'DOI',
    'ISBN',
    'ISSN',
    '链接',
    '关键词/标签',
    '摘要/总结',
    '正文摘录'
  ]
  const rows = items.map((item, index) => [
    String(index + 1),
    item.kind === 'article' ? '文章库' : '文献库',
    item.itemType,
    item.title,
    item.authors.join('; '),
    item.year,
    item.journal,
    item.volume,
    item.issue,
    item.pages,
    item.publisher,
    item.doi,
    item.isbn,
    item.issn,
    item.url,
    item.keywords.join('; '),
    item.abstract,
    clipText(item.text, 5000)
  ])
  return `${[headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`
}

export function buildExportContent(
  format: ExportFormat,
  items: ExportItem[]
): { content: string; fileName: string; filterName: string; bom: boolean } {
  const meta = exportFormatMeta(format)
  let content = ''
  switch (format) {
    case 'bibtex':
      content = buildBibtex(items)
      break
    case 'ris':
      content = buildRis(items)
      break
    case 'enw':
      content = buildEnw(items)
      break
    case 'csl-json':
      content = buildCslJson(items)
      break
    case 'markdown':
      content = buildMarkdown(items)
      break
    case 'csv':
      content = buildCsv(items)
      break
    default:
      content = buildBibtex(items)
  }
  return {
    content,
    fileName: `citeweave-export.${meta.ext}`,
    filterName: meta.filterName,
    bom: meta.bom === true
  }
}
