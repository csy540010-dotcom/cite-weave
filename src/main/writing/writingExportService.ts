/**
 * 「写作」导出（主进程）：
 * - Word (.docx)：零依赖手工生成 OOXML 包（ZIP 由 zlib deflate + 自写中央目录实现），支持标题层级、
 *   加粗/斜体/下划线/上下标、列表、引用、代码块、三线表与嵌入图片；
 * - PDF：隐藏 BrowserWindow 加载渲染层生成的 HTML 后用 printToPDF 输出 A4；
 * - Markdown / HTML：渲染层生成好文本，这里只负责选路径落盘。
 */
import { BrowserWindow, dialog, ipcMain } from 'electron'
import { writeFileSync } from 'node:fs'
import { unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { deflateRawSync } from 'node:zlib'
import type {
  WritingBlock,
  WritingExportPaper,
  WritingExportRequest,
  WritingExportResult,
  WritingRun
} from '../../shared/writingTypes'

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

function imageXml(block: WritingBlock & { type: 'image' }, ctx: DocxContext): string {
  const parsed = dataUrlToBuffer(block.src)
  if (!parsed) return ''
  const index = ctx.media.length + 1
  const target = `media/image${index}.${parsed.ext === 'jpeg' ? 'jpeg' : parsed.ext}`
  const relId = `rId${index}`
  ctx.media.push({ id: relId, target, data: parsed.buffer, contentType: parsed.contentType })
  const maxWidthEmu = Math.round((CONTENT_W_TWIPS / 20) * 12700 * 0.92)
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

function tableXml(block: WritingBlock & { type: 'table' }): string {
  const rows = Array.isArray(block.rows) ? block.rows : []
  if (rows.length === 0) return ''
  const cols = Math.max(1, ...rows.map((row) => row.length))
  const cellWidth = Math.floor(CONTENT_W_TWIPS / cols)
  const grid = Array.from({ length: cols }, () => `<w:gridCol w:w="${cellWidth}"/>`).join('')
  const borderTop = '<w:top w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
  const borderBottom = '<w:bottom w:val="single" w:sz="12" w:space="0" w:color="000000"/>'
  const borderInsideH = '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="808080"/>'
  const borderNone = (tag: string): string => `<w:${tag} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`
  const tblPr = `<w:tblPr><w:tblW w:w="${CONTENT_W_TWIPS}" w:type="dxa"/><w:jc w:val="center"/><w:tblBorders>${borderTop}${borderNone('left')}${borderBottom}${borderNone('right')}${borderInsideH}${borderNone('insideV')}</w:tblBorders><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="90" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="90" w:type="dxa"/></w:tblCellMar></w:tblPr>`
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
          `<w:tc><w:tcPr><w:tcW w:w="${cellWidth}" w:type="dxa"/>${cellBorder}<w:vAlign w:val="center"/></w:tcPr>${paragraphXml(cellRuns, { align: 'center', extraPPr: '<w:spacing w:before="20" w:after="20" w:line="240" w:lineRule="auto"/>' })}</w:tc>`
        )
      }
      return `<w:tr>${cells.join('')}</w:tr>`
    })
    .join('')
  return `<w:tbl>${tblPr}<w:tblGrid>${grid}</w:tblGrid>${bodyRows}</w:tbl><w:p/>`
}

function blocksXml(blocks: WritingBlock[], ctx: DocxContext): string {
  const out: string[] = []
  for (const block of blocks || []) {
    switch (block.type) {
      case 'heading': {
        const style = `Heading${Math.min(4, Math.max(1, Number(block.level) || 1))}`
        out.push(paragraphXml(block.runs, { style, align: block.align }))
        break
      }
      case 'paragraph': {
        // 中文论文正文首行缩进 2 字符（居中/右对齐的公式、署名等段落不缩进）。
        const indent =
          block.align === 'center' || block.align === 'right' ? '' : '<w:ind w:firstLine="480"/>'
        out.push(paragraphXml(block.runs, { align: block.align, extraPPr: indent }))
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
        out.push(tableXml(block))
        break
      case 'image':
        out.push(imageXml(block, ctx))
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

export function buildDocx(paper: WritingExportPaper): Buffer {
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
        paragraphXml([{ text: `[${index + 1}] ${reference}` }], { style: 'Reference' })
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

// ---------------------------------------------------------------- PDF

async function buildPdf(html: string, filePath: string): Promise<void> {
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
    const pdf = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.63, bottom: 0.63, left: 0.63, right: 0.63 }
    })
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
  html: { ext: 'html', filterName: 'HTML 网页' }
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
      writeFileSync(filePath, buildDocx(paper))
    } else if (format === 'pdf') {
      const html = typeof payload?.text === 'string' ? payload.text : ''
      if (!html.trim()) return { error: '缺少可打印的论文内容' }
      await buildPdf(html, filePath)
    } else {
      const text = typeof payload?.text === 'string' ? payload.text : ''
      writeFileSync(filePath, format === 'html' ? text : `\uFEFF${text}`, 'utf8')
    }
    return { path: filePath }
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
}
