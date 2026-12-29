/**
 * 「写作」导出（主进程）：
 * - Word (.docx)：零依赖手工生成 OOXML 包（ZIP 由 zlib deflate + 自写中央目录实现），支持标题层级、
 *   加粗/斜体/下划线/上下标、列表、引用、代码块、三线表与嵌入图片；
 * - PDF：隐藏 BrowserWindow 加载渲染层生成的 HTML 后用 printToPDF 输出 A4；
 * - Markdown / HTML：渲染层生成好文本，这里只负责选路径落盘。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { mkdirSync, writeFileSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import type {
  WritingBlock,
  WritingExportPaper,
  WritingExportRequest,
  WritingExportResult,
  WritingRun
} from '../../shared/writingTypes'
import {
  DEFAULT_JOURNAL_PAGE,
  JOURNAL_ROLE_ORDER,
  resolveJournalLayout,
  type JournalLayoutSpec,
  type JournalPageSpec,
  type JournalRole,
  type JournalTemplateImportResult,
  type JournalTextStyle
} from '../../shared/journalLayout'
import { parseJournalDocxFile } from './journalTemplateParser'

const PAGE_W_TWIPS = 11906
const PAGE_MARGIN_TWIPS = 1440
const CONTENT_W_TWIPS = PAGE_W_TWIPS - PAGE_MARGIN_TWIPS * 2

function safeStem(raw: string, fallback: string): string {
  const cleaned = String(raw || '')
    .replace(/\.[a-z0-9]{1,6}$/i, '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim()
  return (cleaned || fallback).slice(0, 80)
}

function xmlEscape(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}

// ---------------------------------------------------------------- ZIP

let crcTable: Uint32Array | null = null

function crc32(buffer: Buffer): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n += 1) {
      let c = n
      for (let k = 0; k < 8; k += 1) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      crcTable[n] = c >>> 0
    }
  }
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i += 1) {
    crc = crcTable[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildZip(files: Array<{ name: string; data: Buffer }>): Buffer {
  const localChunks: Buffer[] = []
  const centralChunks: Buffer[] = []
  let offset = 0
  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8')
    const compressed = deflateRawSync(file.data)
    const crc = crc32(file.data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x21, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(file.data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    localChunks.push(local, nameBuf, compressed)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(8, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x21, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(file.data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    centralChunks.push(central, nameBuf)
    offset += local.length + nameBuf.length + compressed.length
  }
  const centralBuf = Buffer.concat(centralChunks)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)
  return Buffer.concat([...localChunks, centralBuf, eocd])
}

// ---------------------------------------------------------------- DOCX

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Default Extension="jpg" ContentType="image/jpeg"/>
<Default Extension="gif" ContentType="image/gif"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`

const ROOT_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults>
<w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault>
<w:pPrDefault><w:pPr><w:spacing w:line="360" w:lineRule="auto" w:after="0"/></w:pPr></w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:before="120" w:after="240"/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:after="120"/><w:jc w:val="center"/></w:pPr><w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading4"><w:name w:val="heading 4"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="120" w:after="60"/><w:outlineLvl w:val="3"/></w:pPr><w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="480"/></w:pPr><w:rPr><w:i/><w:color w:val="555555"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="40" w:after="40"/><w:ind w:left="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Reference"><w:name w:val="Reference"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:spacing w:line="300" w:lineRule="auto" w:after="60"/><w:ind w:left="480" w:hanging="480"/></w:pPr><w:rPr><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:style>
</w:styles>`

type DocxMedia = { id: string; target: string; data: Buffer; contentType: string }

type DocxContext = {
  media: DocxMedia[]
  drawingId: number
}

function rPrOf(run: WritingRun): string {
  const props: string[] = []
  if (run.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>')
  if (run.bold) props.push('<w:b/>')
  if (run.italic) props.push('<w:i/>')
  if (run.strike) props.push('<w:strike/>')
  if (run.link) props.push('<w:color w:val="0563C1"/>')
  if (run.highlight) props.push('<w:highlight w:val="yellow"/>')
  if (run.underline || run.link) props.push('<w:u w:val="single"/>')
  if (run.sub) props.push('<w:vertAlign w:val="subscript"/>')
  if (run.sup) props.push('<w:vertAlign w:val="superscript"/>')
  return props.length ? `<w:rPr>${props.join('')}</w:rPr>` : ''
}

function runXml(run: WritingRun): string {
  const text = run.text ?? ''
  if (!text) return ''
  return `<w:r>${rPrOf(run)}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r>`
}

function runsXml(runs: WritingRun[]): string {
  return (runs ?? []).map(runXml).join('')
}

function alignOf(align: string | undefined): string {
  if (align === 'center') return '<w:jc w:val="center"/>'
  if (align === 'right') return '<w:jc w:val="right"/>'
  if (align === 'justify') return '<w:jc w:val="both"/>'
  return ''
}

function paragraphXml(
  runs: WritingRun[],
  opts: { style?: string; align?: string; extraPPr?: string } = {}
): string {
  const pPr: string[] = []
  if (opts.style) pPr.push(`<w:pStyle w:val="${opts.style}"/>`)
  if (opts.extraPPr) pPr.push(opts.extraPPr)
  const align = alignOf(opts.align)
  if (align) pPr.push(align)
  const inner = runsXml(runs)
  const props = pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''
  return `<w:p>${props}${inner}</w:p>`
}

function textRuns(text: string): WritingRun[] {
  return text ? [{ text }] : []
}

function dataUrlToBuffer(raw: string): { buffer: Buffer; ext: string; contentType: string } | null {
  const match = /^data:image\/(png|jpe?g|gif);base64,(.+)$/i.exec(String(raw || '').trim())
  if (!match) return null
  const kind = match[1].toLowerCase()
  let ext = 'png'
  let contentType = 'image/png'
  if (kind === 'jpeg' || kind === 'jpg') {
    ext = 'jpeg'
    contentType = 'image/jpeg'
  } else if (kind === 'gif') {
    ext = 'gif'
    contentType = 'image/gif'
  }
  try {
    return { buffer: Buffer.from(match[2].replace(/\s+/g, ''), 'base64'), ext, contentType }
  } catch {
    return null
  }
}

function imageXml(
  block: WritingBlock & { type: 'image' },
  ctx: DocxContext,
  contentWidthTwips: number = CONTENT_W_TWIPS
): string {
  const parsed = dataUrlToBuffer(block.src)
  if (!parsed) return ''
  const index = ctx.media.length + 1
  const target = `media/image${index}.${parsed.ext === 'jpeg' ? 'jpeg' : parsed.ext}`
  const relId = `rId${index}`
  ctx.media.push({ id: relId, target, data: parsed.buffer, contentType: parsed.contentType })
  const maxWidthEmu = Math.round((contentWidthTwips / 20) * 12700 * 0.92)
  let widthPx = Number(block.width) || 480
  let heightPx = Number(block.height) || 320
  if (!Number.isFinite(widthPx) || widthPx <= 0) widthPx = 480
  if (!Number.isFinite(heightPx) || heightPx <= 0) heightPx = Math.round((widthPx * 2) / 3)
  let cx = Math.round(widthPx * 9525)
  let cy = Math.round(heightPx * 9525)
  if (cx > maxWidthEmu) {
    const scale = maxWidthEmu / cx
    cx = maxWidthEmu
    cy = Math.round(cy * scale)
  }
  const drawingId = ++ctx.drawingId
  return `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${drawingId}" name="Picture ${drawingId}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${drawingId}" name="image${index}.${parsed.ext}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
}

function tableXml(
  block: WritingBlock & { type: 'table' },
  contentWidthTwips: number = CONTENT_W_TWIPS
): string {
  const rows = Array.isArray(block.rows) ? block.rows : []
  if (rows.length === 0) return ''
  const cols = Math.max(1, ...rows.map((row) => row.length))
  const cellWidth = Math.floor(contentWidthTwips / cols)
  const grid = Array.from({ length: cols }, () => `<w:gridCol w:w="${cellWidth}"/>`).join('')
  const borderTop = '<w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
  const borderBottom = '<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
  const borderInsideH = '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="808080"/>'
  const borderNone = (tag: string): string => `<w:${tag} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`
  const tblPr = `<w:tblPr><w:tblW w:w="${contentWidthTwips}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>${borderTop}${borderNone('left')}${borderBottom}${borderNone('right')}${borderInsideH}${borderNone('insideV')}</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr>`
  const bodyRows = rows
    .map((row, rowIndex) => {
      const isHeader = block.header && rowIndex === 0
      const cells: string[] = []
      for (let col = 0; col < cols; col += 1) {
        const runs = (row[col] ?? []) as WritingRun[]
        const cellRuns: WritingRun[] = isHeader
          ? runs.map((run) => ({ ...run, bold: true }))
          : runs
        const cellBorder = isHeader
          ? '<w:tcBorders><w:bottom w:val="single" w:sz="8" w:space="0" w:color="000000"/></w:tcBorders>'
          : ''
        cells.push(
          `<w:tc><w:tcPr><w:tcW w:w="${cellWidth}" w:type="dxa"/>${cellBorder}<w:vAlign w:val="center"/></w:tcPr>${paragraphXml(cellRuns, { align: 'center', extraPPr: '<w:spacing w:before="20" w:after="20" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0" w:firstLineChars="0" w:left="0" w:leftChars="0"/>' })}</w:tc>`
        )
      }
      return `<w:tr>${cells.join('')}</w:tr>`
    })
    .join('')
  return `<w:tbl>${tblPr}<w:tblGrid>${grid}</w:tblGrid>${bodyRows}</w:tbl><w:p/>`
}

type BlocksXmlOptions = {
  /** 当前节可用的文本宽度（双栏时为一栏宽度）。 */
  contentWidthTwips?: number
  /** 模板样式导出的正文样式已自带首行缩进，段落不再内联缩进。 */
  styled?: boolean
  bodyFirstLineIndentChars?: number
}

function blocksXml(blocks: WritingBlock[], ctx: DocxContext, options: BlocksXmlOptions = {}): string {
  const contentWidthTwips = options.contentWidthTwips ?? CONTENT_W_TWIPS
  const out: string[] = []
  for (const block of blocks || []) {
    switch (block.type) {
      case 'heading': {
        const style = `Heading${Math.min(4, Math.max(1, Number(block.level) || 1))}`
        out.push(paragraphXml(block.runs, { style, align: block.align }))
        break
      }
      case 'paragraph': {
        let extraPPr = ''
        if (!options.styled) {
          // 默认通用版式：中文论文正文首行缩进 2 字符（居中/右对齐的段落不缩进）。
          if (block.align !== 'center' && block.align !== 'right') extraPPr = '<w:ind w:firstLine="480"/>'
        } else if (
          (block.align === 'center' || block.align === 'right') &&
          (options.bodyFirstLineIndentChars ?? 0) > 0
        ) {
          // 模板正文样式带首行缩进时，显式居中/右对齐的段落需取消缩进。
          extraPPr = '<w:ind w:firstLine="0" w:firstLineChars="0"/>'
        }
        out.push(paragraphXml(block.runs, { align: block.align, extraPPr }))
        break
      }
      case 'quote':
        out.push(paragraphXml(block.runs, { style: 'Quote' }))
        break
      case 'code': {
        const lines = String(block.text || '').replace(/\r\n?/g, '\n').split('\n')
        for (const line of lines) out.push(paragraphXml(textRuns(line), { style: 'Code' }))
        break
      }
      case 'list': {
        const lines = Array.isArray(block.items) ? block.items : []
        lines.forEach((runs, index) => {
          const prefix = block.ordered ? `${index + 1}. ` : '• '
          out.push(
            paragraphXml([{ text: prefix }, ...(runs || [])], {
              extraPPr: '<w:ind w:left="480" w:hanging="240"/>'
            })
          )
        })
        break
      }
      case 'table':
        out.push(tableXml(block, contentWidthTwips))
        break
      case 'image':
        out.push(imageXml(block, ctx, contentWidthTwips))
        break
      case 'hr':
        out.push(
          '<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr></w:pPr></w:p>'
        )
        break
      default:
        break
    }
  }
  return out.join('')
}

/** CSL 模式下来自渲染层的参考文献已是带标签的完整条目；默认模式仍由主进程补 [n]。 */
function referenceDisplayText(paper: WritingExportPaper, reference: string, index: number): string {
  return paper.referenceNumbering === false ? reference : `[${index + 1}] ${reference}`
}

function buildDefaultDocx(paper: WritingExportPaper): Buffer {
  const ctx: DocxContext = { media: [], drawingId: 0 }
  const parts: string[] = []

  if (paper.title?.trim()) {
    parts.push(paragraphXml([{ text: paper.title.trim(), bold: true }], { style: 'Title' }))
  }
  const authorLine = [paper.authors?.trim(), paper.affiliation?.trim()].filter(Boolean).join(' · ')
  if (authorLine) {
    parts.push(paragraphXml([{ text: authorLine }], { style: 'Subtitle' }))
  }
  if (paper.abstract?.trim()) {
    const lines = paper.abstract.replace(/\r\n?/g, '\n').split('\n')
    lines.forEach((line, index) => {
      const runs: WritingRun[] = []
      if (index === 0) runs.push({ text: '摘要：', bold: true })
      runs.push({ text: line })
      parts.push(
        paragraphXml(runs, {
          align: 'justify',
          extraPPr: '<w:spacing w:line="340" w:lineRule="auto" w:after="60"/><w:ind w:left="240" w:right="240"/>'
        })
      )
    })
  }
  if (paper.keywords && paper.keywords.length > 0) {
    parts.push(
      paragraphXml(
        [{ text: '关键词：', bold: true }, { text: paper.keywords.join('；') }],
        { extraPPr: '<w:spacing w:after="120"/><w:ind w:left="240" w:right="240"/>' }
      )
    )
  }

  parts.push(blocksXml(paper.blocks || [], ctx))

  if (paper.references && paper.references.length > 0) {
    parts.push(paragraphXml([{ text: '参考文献', bold: true }], { style: 'Heading1' }))
    paper.references.forEach((reference, index) => {
      parts.push(
        paragraphXml([{ text: referenceDisplayText(paper, reference, index) }], { style: 'Reference' })
      )
    })
  }

  const body = parts.join('') || '<w:p/>'
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${body}<w:sectPr><w:pgSz w:w="${PAGE_W_TWIPS}" w:h="16838"/><w:pgMar w:top="${PAGE_MARGIN_TWIPS}" w:right="${PAGE_MARGIN_TWIPS}" w:bottom="${PAGE_MARGIN_TWIPS}" w:left="${PAGE_MARGIN_TWIPS}" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`

  const rels = ctx.media
    .map(
      (item) =>
        `<Relationship Id="${item.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${item.target}"/>`
    )
    .join('')
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels}</Relationships>`

  const files: Array<{ name: string; data: Buffer }> = [
    { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES_XML, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(ROOT_RELS_XML, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(STYLES_XML, 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(documentRels, 'utf8') },
    ...ctx.media.map((item) => ({ name: `word/${item.target}`, data: item.data }))
  ]
  return buildZip(files)
}

// ---------------------------------------------------------------- DOCX：期刊模板版式

const ROLE_STYLE_ID: Record<JournalRole, string> = {
  title: 'Title',
  authors: 'Author',
  affiliation: 'Affiliation',
  abstract: 'Abstract',
  keywords: 'Keywords',
  heading1: 'Heading1',
  heading2: 'Heading2',
  heading3: 'Heading3',
  heading4: 'Heading4',
  body: 'Normal',
  reference: 'Reference',
  referencesHeading: 'ReferencesHeading',
  quote: 'Quote',
  caption: 'Caption'
}

const ROLE_STYLE_NAME: Record<JournalRole, string> = {
  title: 'Title',
  authors: 'Author',
  affiliation: 'Affiliation',
  abstract: 'Abstract',
  keywords: 'Keywords',
  heading1: 'heading 1',
  heading2: 'heading 2',
  heading3: 'heading 3',
  heading4: 'heading 4',
  body: 'Normal',
  reference: 'Reference',
  referencesHeading: 'References Heading',
  quote: 'Quote',
  caption: 'Caption'
}

function ptToTwips(pt: number): number {
  return Math.round(pt * 20)
}

function indentXml(style: JournalTextStyle, sizePt: number): string {
  const attrs: string[] = []
  const left = style.leftIndentChars ?? 0
  const right = style.rightIndentChars ?? 0
  const hanging = style.hangingIndentChars ?? 0
  const first = style.firstLineIndentChars ?? 0
  const charTwips = sizePt * 20
  if (hanging > 0) {
    const leftChars = Math.max(left, hanging)
    if (leftChars > 0) {
      attrs.push(`w:leftChars="${Math.round(leftChars * 100)}"`, `w:left="${Math.round(leftChars * charTwips)}"`)
    }
    attrs.push(`w:hangingChars="${Math.round(hanging * 100)}"`, `w:hanging="${Math.round(hanging * charTwips)}"`)
  } else {
    if (left > 0) {
      attrs.push(`w:leftChars="${Math.round(left * 100)}"`, `w:left="${Math.round(left * charTwips)}"`)
    }
    if (first > 0) {
      attrs.push(`w:firstLineChars="${Math.round(first * 100)}"`, `w:firstLine="${Math.round(first * charTwips)}"`)
    }
  }
  if (right > 0) {
    attrs.push(`w:rightChars="${Math.round(right * 100)}"`, `w:right="${Math.round(right * charTwips)}"`)
  }
  return attrs.length ? `<w:ind ${attrs.join(' ')}/>` : ''
}

function stylePPrXml(style: JournalTextStyle, opts: { outlineLevel?: number } = {}): string {
  const parts: string[] = []
  if (style.keepNext) parts.push('<w:keepNext/>')
  const spacing: string[] = []
  if (style.spaceBeforePt !== undefined) spacing.push(`w:before="${ptToTwips(style.spaceBeforePt)}"`)
  if (style.spaceAfterPt !== undefined) spacing.push(`w:after="${ptToTwips(style.spaceAfterPt)}"`)
  if (style.lineSpacing !== undefined) {
    spacing.push(`w:line="${Math.round(style.lineSpacing * 240)}"`, 'w:lineRule="auto"')
  }
  if (spacing.length) parts.push(`<w:spacing ${spacing.join(' ')}/>`)
  const ind = indentXml(style, style.sizePt ?? 12)
  if (ind) parts.push(ind)
  if (style.align === 'center') parts.push('<w:jc w:val="center"/>')
  else if (style.align === 'right') parts.push('<w:jc w:val="right"/>')
  else if (style.align === 'justify') parts.push('<w:jc w:val="both"/>')
  else if (style.align === 'left') parts.push('<w:jc w:val="left"/>')
  if (opts.outlineLevel !== undefined) parts.push(`<w:outlineLvl w:val="${opts.outlineLevel}"/>`)
  return parts.join('')
}

function styleRPrXml(style: JournalTextStyle): string {
  const parts: string[] = []
  const fonts: string[] = []
  if (style.fontAscii) {
    const ascii = xmlEscape(style.fontAscii)
    fonts.push(`w:ascii="${ascii}"`, `w:hAnsi="${ascii}"`)
  }
  if (style.fontEastAsia) fonts.push(`w:eastAsia="${xmlEscape(style.fontEastAsia)}"`)
  if (fonts.length) parts.push(`<w:rFonts ${fonts.join(' ')}/>`)
  if (style.bold) parts.push('<w:b/>')
  if (style.italic) parts.push('<w:i/>')
  if (style.caps) parts.push('<w:caps/>')
  if (style.color) parts.push(`<w:color w:val="${style.color}"/>`)
  if (style.sizePt) {
    const half = Math.round(style.sizePt * 2)
    parts.push(`<w:sz w:val="${half}"/><w:szCs w:val="${half}"/>`)
  }
  if (style.underline) parts.push('<w:u w:val="single"/>')
  return parts.join('')
}

function styledStylesXml(layout: JournalLayoutSpec): string {
  const styles = layout.styles
  const body = styles.body || {}
  const bodyFontAscii = xmlEscape(body.fontAscii || 'Times New Roman')
  const bodyFontEastAsia = xmlEscape(body.fontEastAsia || '宋体')
  const baseSize = Math.round((body.sizePt ?? 12) * 2)
  const defaultsRPr = `<w:rPr><w:rFonts w:ascii="${bodyFontAscii}" w:hAnsi="${bodyFontAscii}" w:eastAsia="${bodyFontEastAsia}"/><w:sz w:val="${baseSize}"/><w:szCs w:val="${baseSize}"/><w:lang w:val="en-US" w:eastAsia="zh-CN"/></w:rPr>`
  const spacingDef: string[] = []
  if (body.lineSpacing !== undefined) {
    spacingDef.push(`w:line="${Math.round(body.lineSpacing * 240)}"`, 'w:lineRule="auto"')
  }
  if (body.spaceAfterPt !== undefined) spacingDef.push(`w:after="${ptToTwips(body.spaceAfterPt)}"`)
  const defaultsPPr = `<w:pPr>${spacingDef.length ? `<w:spacing ${spacingDef.join(' ')}/>` : ''}</w:pPr>`
  const blocks: string[] = []
  for (const role of JOURNAL_ROLE_ORDER) {
    const style = styles[role] || {}
    const styleId = ROLE_STYLE_ID[role]
    const name = ROLE_STYLE_NAME[role]
    const outlineLevel =
      role.startsWith('heading')
        ? Number(role.slice('heading'.length)) - 1
        : role === 'referencesHeading'
          ? 0
          : undefined
    const ppr = stylePPrXml(style, { outlineLevel })
    const rpr = styleRPrXml(style)
    const isDefault = role === 'body' ? ' w:default="1"' : ''
    blocks.push(
      `<w:style w:type="paragraph"${isDefault} w:styleId="${styleId}"><w:name w:val="${name}"/><w:qFormat/>${ppr ? `<w:pPr>${ppr}</w:pPr>` : ''}${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}</w:style>`
    )
  }
  blocks.push(
    '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:qFormat/><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="40" w:after="40"/><w:ind w:left="360"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>'
  )
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults>
<w:rPrDefault>${defaultsRPr}</w:rPrDefault>
<w:pPrDefault>${defaultsPPr}</w:pPrDefault>
</w:docDefaults>
${blocks.join('\n')}
</w:styles>`
}

function sectPrXml(page: JournalPageSpec, columns: number, lineNumbers: boolean): string {
  const cols =
    columns > 1
      ? `<w:cols w:num="${columns}" w:space="${page.columnSpaceTwips}"/>`
      : `<w:cols w:space="${page.columnSpaceTwips}"/>`
  const lineNumberXml = lineNumbers ? '<w:lnNumType w:countBy="1" w:restart="continuous"/>' : ''
  return `<w:pgSz w:w="${page.widthTwips}" w:h="${page.heightTwips}"/><w:pgMar w:top="${page.marginTopTwips}" w:right="${page.marginRightTwips}" w:bottom="${page.marginBottomTwips}" w:left="${page.marginLeftTwips}" w:header="${page.headerTwips}" w:footer="${page.footerTwips}" w:gutter="0"/>${lineNumberXml}${cols}`
}

function buildStyledDocx(paper: WritingExportPaper, layout: JournalLayoutSpec): Buffer {
  const ctx: DocxContext = { media: [], drawingId: 0 }
  const page = layout.page
  const styles = layout.styles
  const columns = Math.max(1, page.columns)
  const fullWidth = Math.max(2400, page.widthTwips - page.marginLeftTwips - page.marginRightTwips)
  const columnWidth =
    columns > 1
      ? Math.max(1200, Math.floor((fullWidth - page.columnSpaceTwips * (columns - 1)) / columns))
      : fullWidth

  const front: string[] = []
  if (paper.title?.trim()) {
    front.push(paragraphXml([{ text: paper.title.trim() }], { style: ROLE_STYLE_ID.title }))
  }
  if (paper.authors?.trim()) {
    front.push(paragraphXml([{ text: paper.authors.trim() }], { style: ROLE_STYLE_ID.authors }))
  }
  if (paper.affiliation?.trim()) {
    front.push(paragraphXml([{ text: paper.affiliation.trim() }], { style: ROLE_STYLE_ID.affiliation }))
  }
  if (paper.abstract?.trim()) {
    const lines = paper.abstract.replace(/\r\n?/g, '\n').split('\n')
    lines.forEach((line, index) => {
      const runs: WritingRun[] = []
      if (index === 0) runs.push({ text: '摘要：', bold: true })
      runs.push({ text: line })
      front.push(paragraphXml(runs, { style: ROLE_STYLE_ID.abstract }))
    })
  }
  if (paper.keywords && paper.keywords.length > 0) {
    front.push(
      paragraphXml([{ text: '关键词：', bold: true }, { text: paper.keywords.join('；') }], {
        style: ROLE_STYLE_ID.keywords
      })
    )
  }

  const rest: string[] = []
  rest.push(
    blocksXml(paper.blocks || [], ctx, {
      contentWidthTwips: columnWidth,
      styled: true,
      bodyFirstLineIndentChars: styles.body?.firstLineIndentChars ?? 0
    })
  )
  if (paper.references && paper.references.length > 0) {
    rest.push(paragraphXml([{ text: '参考文献' }], { style: ROLE_STYLE_ID.referencesHeading }))
    paper.references.forEach((reference, index) => {
      rest.push(
        paragraphXml([{ text: referenceDisplayText(paper, reference, index) }], {
          style: ROLE_STYLE_ID.reference
        })
      )
    })
  }

  let bodyXml = ''
  if (columns > 1 && front.length > 0) {
    // 标题 / 作者 / 摘要等前置部分通栏居中排，正文与参考文献在双栏节内。
    const frontSection = `<w:p><w:pPr><w:sectPr>${sectPrXml(page, 1, false)}</w:sectPr></w:pPr></w:p>`
    bodyXml = front.join('') + frontSection + rest.join('')
  } else {
    bodyXml = front.join('') + rest.join('')
  }
  const finalSect = `<w:sectPr>${sectPrXml(page, columns, page.lineNumbers)}</w:sectPr>`
  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${bodyXml || '<w:p/>'}${finalSect}</w:body></w:document>`

  const rels = ctx.media
    .map(
      (item) =>
        `<Relationship Id="${item.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${item.target}"/>`
    )
    .join('')
  const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${rels}</Relationships>`

  const files: Array<{ name: string; data: Buffer }> = [
    { name: '[Content_Types].xml', data: Buffer.from(CONTENT_TYPES_XML, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(ROOT_RELS_XML, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(styledStylesXml(layout), 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(documentRels, 'utf8') },
    ...ctx.media.map((item) => ({ name: `word/${item.target}`, data: item.data }))
  ]
  return buildZip(files)
}

export function buildDocx(paper: WritingExportPaper, layout?: JournalLayoutSpec | null): Buffer {
  if (!layout) return buildDefaultDocx(paper)
  return buildStyledDocx(paper, resolveJournalLayout(layout))
}

// ---------------------------------------------------------------- PDF

async function buildPdf(
  html: string,
  filePath: string,
  layout?: JournalLayoutSpec | null
): Promise<void> {
  const tempFile = join(
    tmpdir(),
    `cw-writing-export-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.html`
  )
  writeFileSync(tempFile, html, 'utf8')
  let win: BrowserWindow | null = null
  try {
    win = new BrowserWindow({
      show: false,
      width: 900,
      height: 1200,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        javascript: false
      }
    })
    await win.loadFile(tempFile)
    // 给内嵌图片与字体一点点排版时间
    await new Promise((resolve) => setTimeout(resolve, 180))
    const options: Electron.PrintToPDFOptions = {
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.63, bottom: 0.63, left: 0.63, right: 0.63 }
    }
    if (layout) {
      const page = resolveJournalLayout(layout).page
      options.margins = {
        top: page.marginTopTwips / 1440,
        bottom: page.marginBottomTwips / 1440,
        left: page.marginLeftTwips / 1440,
        right: page.marginRightTwips / 1440
      }
      const isA4 = Math.abs(page.widthTwips - DEFAULT_JOURNAL_PAGE.widthTwips) <= 120 &&
        Math.abs(page.heightTwips - DEFAULT_JOURNAL_PAGE.heightTwips) <= 120
      const isLetter = Math.abs(page.widthTwips - 12240) <= 120 && Math.abs(page.heightTwips - 15840) <= 120
      if (isA4) options.pageSize = 'A4'
      else if (isLetter) options.pageSize = 'Letter'
      else {
        options.pageSize = {
          width: Math.round((page.widthTwips / 1440) * 25400),
          height: Math.round((page.heightTwips / 1440) * 25400)
        }
      }
    }
    const pdf = await win.webContents.printToPDF(options)
    writeFileSync(filePath, pdf)
  } finally {
    if (win && !win.isDestroyed()) win.destroy()
    await unlink(tempFile).catch(() => undefined)
  }
}

// ---------------------------------------------------------------- IPC

function resolveParentWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  const win = BrowserWindow.fromWebContents(event.sender)
  return win && !win.isDestroyed() ? win : null
}

const FORMAT_META: Record<
  NonNullable<WritingExportRequest['format']>,
  { ext: string; filterName: string }
> = {
  docx: { ext: 'docx', filterName: 'Word 文档' },
  pdf: { ext: 'pdf', filterName: 'PDF 文档' },
  markdown: { ext: 'md', filterName: 'Markdown 文档' },
  html: { ext: 'html', filterName: 'HTML 网页' },
  tex: { ext: 'tex', filterName: 'LaTeX 文档' }
}

export async function runWritingExport(
  payload: Partial<WritingExportRequest> | null,
  win: BrowserWindow | null
): Promise<WritingExportResult> {
  const format = payload?.format && FORMAT_META[payload.format] ? payload.format : 'docx'
  const meta = FORMAT_META[format]
  const paper = (payload?.paper ?? { title: '' }) as WritingExportPaper
  const stem = safeStem(payload?.fileName || paper.title || '未命名论文', '未命名论文')
  const defaultPath = `${stem}.${meta.ext}`
  try {
    const saved = win
      ? await dialog.showSaveDialog(win, {
          title: '导出论文',
          defaultPath,
          buttonLabel: '导出',
          filters: [{ name: meta.filterName, extensions: [meta.ext] }]
        })
      : await dialog.showSaveDialog({
          title: '导出论文',
          defaultPath,
          buttonLabel: '导出',
          filters: [{ name: meta.filterName, extensions: [meta.ext] }]
        })
    if (saved.canceled || !saved.filePath) return { canceled: true }
    let filePath = saved.filePath
    if (!extname(filePath)) filePath = `${filePath}.${meta.ext}`

    if (format === 'docx') {
      writeFileSync(filePath, buildDocx(paper, payload?.layout ?? null))
    } else if (format === 'pdf') {
      if (typeof payload?.pdfBase64 === 'string' && payload.pdfBase64.trim()) {
        writeFileSync(filePath, Buffer.from(payload.pdfBase64, 'base64'))
      } else {
        const html = typeof payload?.text === 'string' ? payload.text : ''
        if (!html.trim()) return { error: '缺少可打印的论文内容' }
        await buildPdf(html, filePath, payload?.layout ?? null)
      }
    } else if (format === 'tex') {
      const text = typeof payload?.text === 'string' ? payload.text : ''
      if (!text.trim()) return { error: '缺少可导出的 LaTeX 内容' }
      const stem = basename(filePath, extname(filePath))
      const assets = Array.isArray(payload?.assets) ? payload.assets : []
      let assetDirName = ''
      if (assets.length) {
        assetDirName = `${stem}_assets`
        const assetDir = join(dirname(filePath), assetDirName)
        mkdirSync(assetDir, { recursive: true })
        for (const asset of assets) {
          if (!asset || typeof asset.dataUrl !== 'string') continue
          const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/is.exec(asset.dataUrl)
          if (!match) continue
          const safeName = basename(String(asset.name || '')).replace(/[^a-zA-Z0-9._-]/g, '_')
          if (!safeName) continue
          try {
            writeFileSync(join(assetDir, safeName), Buffer.from(match[1].replace(/\s+/g, ''), 'base64'))
          } catch {
            /* 单张图片写入失败不阻断 .tex 导出 */
          }
        }
      }
      const finalText = assetDirName ? text.replace(/cw-assets\//g, `${assetDirName}/`) : text
      writeFileSync(filePath, finalText, 'utf8')
    } else {
      const text = typeof payload?.text === 'string' ? payload.text : ''
      writeFileSync(filePath, format === 'html' ? text : `\uFEFF${text}`, 'utf8')
    }
    return { path: filePath }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export async function runImportLayoutTemplate(
  win: BrowserWindow | null
): Promise<JournalTemplateImportResult> {
  try {
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '选择期刊 / 会议 Word 模板',
      buttonLabel: '导入模板',
      properties: ['openFile'],
      filters: [{ name: 'Word 模板 (*.docx)', extensions: ['docx'] }]
    }
    const picked = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    const filePath = picked.filePaths?.[0]
    if (picked.canceled || !filePath) return { canceled: true }
    const parsed = parseJournalDocxFile(filePath)
    return {
      fileName: basename(filePath),
      spec: parsed.spec,
      mapped: parsed.mapped
    }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
}

export function registerWritingHandlers(): void {
  ipcMain.handle('writing:export', (event, payload: unknown) => {
    const input =
      payload && typeof payload === 'object' ? (payload as Partial<WritingExportRequest>) : null
    return runWritingExport(input, resolveParentWindow(event))
  })
  ipcMain.handle('writing:import-layout-template', (event) =>
    runImportLayoutTemplate(resolveParentWindow(event))
  )
}
