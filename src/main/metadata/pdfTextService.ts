import { join } from 'node:path'
import { app } from 'electron'
import { detectBoldFont, type PdfTextLine } from './parsers/index'
import { normalizeExtractedLineText } from './parsers/textNormalize'
import { extractWithPoppler } from './popplerService'
import { normalizePdfLine, normalizePdfText, searchKey } from '../../shared/pdfText'

type NativeLine = PdfTextLine & {
  height: number
  readingOrder: number
  extractionSource: 'pdfjs' | 'poppler' | 'poppler-layout'
  geometry: 'pdfjs' | 'unavailable'
}

/** 文本层质量：区分「文本层正常」「有文本但乱码/低质」「无文本层」。 */
export type TextLayerQuality = {
  status: 'good' | 'garbled' | 'empty'
  /** 非空白、非标点、非符号的有效字符数（含乱码控制字符）。 */
  meaningfulChars: number
  /** 控制字符 / 替换字符 / 私用区等乱码字符数。 */
  garbledChars: number
  /** 正常汉字/字母/数字字符数。 */
  validChars: number
  /** 有效字符 / 总字符 的比例（0–1）。 */
  ratio: number
  /** 置信度 0–1，供页面级 OCR 触发阈值判断。 */
  confidence: number
}

export type PdfExtract = {
  text: string
  /** 逐页文本，用于判断混合型 PDF 中哪些页面仍需要 OCR。 */
  pageTexts: string[]
  /**
   * 更多页的纯文本（仅文本，不含版面几何），最多 `EXTRA_TEXT_PAGES` 页。
   * 用途：判定「合成文字层」文档时需要跨页统计同一页眉的重复形态，
   * 只取文本以避免为统计而付出 Poppler 与版面分析的代价。
   */
  allPageTexts: string[]
  /** 带字号/字体/坐标的文本行，用于按版面层级识别标题。 */
  lines: NativeLine[]
  /** 来自 page.getViewport({ scale: 1 }) 的真实 MediaBox 宽高与旋转。 */
  pageSizes: Array<{ width: number; height: number; rotation: number }>
  publicationDoi?: string
  info: Record<string, unknown>
  /** 逐页文本层质量（与 pageTexts 一一对应）。 */
  pageQualities: TextLayerQuality[]
}

/** 为跨页统计收集的额外文本页数上限。 */
const EXTRA_TEXT_PAGES = 12

export type TextLayerQualityOptions = {
  /** 判定乱码时允许的最大乱码比例（默认 0.15）。 */
  maxGarbledRatio?: number
}

/**
 * 评估一段文本层的质量：
 * - good：提取到足够多的有效汉字/字母/数字；
 * - garbled：有文本，但乱码或控制字符比例过高，需要尝试其它解析方式；
 * - empty：几乎提取不到有效文本（可能是没有文本层的扫描件）。
 *
 * 注意：不要把「解析失败」等同于「没有文本层」——这里只做质量分类。
 */
export function assessTextLayerQuality(
  text: string,
  options: TextLayerQualityOptions = {}
): TextLayerQuality {
  const source = text ?? ''
  const maxGarbledRatio = options.maxGarbledRatio ?? 0.15
  const total = source.replace(/\s+/gu, '').length
  let valid = 0
  let garbled = 0
  for (const ch of source) {
    const code = ch.codePointAt(0) ?? 0
    if (ch === '\n' || ch === '\r' || ch === '\t' || ch === ' ') continue
    const isHan = /[\u3400-\u9fff\uf900-\ufaff]/u.test(ch)
    const isAsciiLetterOrDigit = /[A-Za-z0-9]/.test(ch)
    const isPunctOrSymbol = /[\p{P}\p{S}]/u.test(ch)
    if (isHan || isAsciiLetterOrDigit || /[\p{L}\p{N}]/u.test(ch)) {
      valid += 1
    } else if (isPunctOrSymbol) {
      // 标点与符号不计为有效字符，但也不计为乱码
      continue
    } else {
      // 控制字符（含 \u0000–\u001F 除常见空白）、私用区、替换字符等视为乱码
      const isControl = code < 0x20 || (code >= 0x7f && code <= 0x9f)
      const isPrivateUse = code >= 0xe000 && code <= 0xf8ff
      const isReplacement = code === 0xfffd
      if (isControl || isPrivateUse || isReplacement) garbled += 1
    }
  }
  const meaningful = valid + garbled
  const ratio = total > 0 ? valid / total : 0
  const garbledRatio = meaningful > 0 ? garbled / meaningful : 0

  let status: TextLayerQuality['status']
  if (valid > 0 && garbledRatio <= maxGarbledRatio) status = 'good'
  else if (garbledRatio > maxGarbledRatio) status = 'garbled'
  else status = 'empty'

  const confidence = meaningful > 0 ? Math.max(0, Math.min(1, ratio)) : 0
  return {
    status,
    meaningfulChars: meaningful,
    garbledChars: garbled,
    validChars: valid,
    ratio: Number(ratio.toFixed(4)),
    confidence: Number(confidence.toFixed(4))
  }
}

type Source = NativeLine['extractionSource']
type Candidate = { text: string; source: Source }

function selectPage(candidates: Candidate[], interleaved: boolean): Candidate {
  const score = ({ text, source }: Candidate): number => {
    const q = assessTextLayerQuality(text)
    if (!q.meaningfulChars) return -Infinity
    const fragments = text.match(/^\s*[\p{L}]\s*$/gmu)?.length ?? 0
    const fields = text.match(/^(?:摘要|关键词|abstract|key words)\s*[:：]/gim)?.length ?? 0
    // A layout row can contain two unrelated columns. Prefer Poppler's flow
    // order there. Preserve PDF.js font hierarchy on continuous pages.
    const order = interleaved ? (source === 'poppler' ? 12 : source === 'pdfjs' ? 0 : -15)
      : source === 'pdfjs' ? 4 : source === 'poppler-layout' ? -10 : 0
    return q.confidence * 50 + Math.log1p(q.validChars) * 6 - q.garbledChars * 2 +
      fields * 4 - Math.min(10, fragments) + order
  }
  return candidates.reduce((best, item) => score(item) > score(best) ? item : best)
}

function lineText(raw: string): string {
  return normalizeExtractedLineText(normalizePdfLine(raw))
}

// Poppler provides no glyph boxes in plain-text modes. Only attach a PDF.js
// box to a matching line, never feed synthetic coordinates to the viewer.
function mapFlow(text: string, original: NativeLine[], source: Source,
  pageNumber: number, size: PdfExtract['pageSizes'][number]): NativeLine[] {
  const boxes = new Map<string, NativeLine[]>()
  for (const line of original) {
    const key = searchKey(line.text)
    if (!boxes.has(key)) boxes.set(key, [])
    boxes.get(key)!.push(line)
  }
  return text.split('\n').map(lineText).filter(Boolean).map((value, index) => {
    const match = boxes.get(searchKey(value))?.shift()
    return {
      ...(match ?? { pageNumber, x: 0, y: 0, width: 0, height: 0, fontSize: 0, fontName: '',
        bold: false, pageWidth: size.width, pageHeight: size.height, rotation: size.rotation,
        geometry: 'unavailable' as const }),
      text: value, extractionSource: source, index, readingOrder: index
    }
  })
}

/**
 * 轻量逐页文本提取：只走 pdf.js 文本层，不做 Poppler / 版面分析。
 * 供 AI 助手上下文与全文搜索使用，避免整篇论文因分析过重而超时导致「未提取到正文」。
 */
export async function extractPdfPageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const assets = join(app.getAppPath(), 'node_modules', 'pdfjs-dist')
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
    cMapUrl: join(assets, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(assets, 'standard_fonts') + '/'
  })
  try {
    const pdf = await task.promise
    const out: string[] = []
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const items = (await page.getTextContent().catch(() => ({ items: [] }))).items
      let text = ''
      for (const item of items) {
        if (!('str' in item)) continue
        text += item.str + (item.hasEOL ? '\n' : '')
      }
      out.push(normalizePdfText(text))
      page.cleanup()
    }
    return out
  } finally {
    await task.destroy()
  }
}

export async function extractPdf(bytes: Uint8Array, limit = 3): Promise<PdfExtract> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const assets = join(app.getAppPath(), 'node_modules', 'pdfjs-dist')
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes), useSystemFonts: true, disableFontFace: true,
    cMapUrl: join(assets, 'cmaps') + '/', cMapPacked: true,
    standardFontDataUrl: join(assets, 'standard_fonts') + '/'
  })
  try {
    const pdf = await task.promise
    const count = Math.min(limit, pdf.numPages)
    // Short reports sometimes print the DOI only after the acceptance date.
    // Inspect the last page separately, without feeding it into front matter or OCR.
    let publicationDoi: string | undefined
    if (pdf.numPages > count && pdf.numPages <= 12) {
      const last = await pdf.getPage(pdf.numPages)
      const content = await last.getTextContent().catch(() => ({ items: [] }))
      const tail = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('')
      publicationDoi = tail.match(/accepted[^\n]{0,60}\n\s*(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\s*(?:\n|$)/i)?.[1]
    }
    const info = (await pdf.getMetadata().catch(() => null))?.info as Record<string, unknown> | undefined
    // 跨页纯文本：只取文本，不做 Poppler 与版面分析。
    const allPageTexts: string[] = []
    const extraPages = Math.min(EXTRA_TEXT_PAGES, pdf.numPages)
    for (let pageNumber = 1; pageNumber <= extraPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const items = (await page.getTextContent().catch(() => ({ items: [] }))).items
      let text = ''
      for (const item of items) {
        if (!('str' in item)) continue
        text += item.str + (item.hasEOL ? '\n' : '')
      }
      allPageTexts.push(text)
      page.cleanup()
    }
    const candidate = (layout: boolean) => extractWithPoppler(bytes, { pageLimit: count, layout })
      .then(result => result?.pages ?? []).catch(() => [])
    const [flow, layout] = await Promise.all([candidate(false), candidate(true)])
    const pageTexts: string[] = []
    const pageSizes: PdfExtract['pageSizes'] = []
    const lines: NativeLine[] = []
    for (let pageNumber = 1; pageNumber <= count; pageNumber++) {
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale: 1 })
      const { width, height } = viewport
      const size = { width, height, rotation: page.rotate }
      pageSizes.push(size)
      const items = (await page.getTextContent().catch(() => ({ items: [] }))).items
      const native: NativeLine[] = []
      // Keep content stream runs, including superscripts, until hasEOL.
      // Grouping every item at the same y across the page interleaves columns.
      let current: NativeLine | undefined
      const flush = (): void => {
        if (!current) return
        current.text = lineText(current.text)
        if (current.text) native.push(current)
        current = undefined
      }
      for (const item of items) {
        if (!('str' in item)) continue
        if (!item.str) {
          if (item.hasEOL) flush()
          continue
        }
        const [, , c, d, rawX, rawY] = item.transform
        const [x, top] = viewport.convertToViewportPoint(rawX, rawY)
        const y = height - top
        const fontSize = Math.hypot(c, d) || item.height
        if (item.str.trim() && !current) {
          current = { pageNumber, text: '', x, y, width: item.width, height: item.height,
            fontSize, fontName: item.fontName, bold: detectBoldFont(item.fontName),
            index: native.length, readingOrder: native.length, pageWidth: width, pageHeight: height,
            rotation: page.rotate, column: 0, extractionSource: 'pdfjs', geometry: 'pdfjs' }
        }
        if (current) {
          current.text += item.str
          current.width = Math.max(current.x + current.width, x + item.width) - Math.min(current.x, x)
          current.x = Math.min(current.x, x)
          current.height = Math.max(current.height, item.height)
          if (fontSize > current.fontSize && item.str.trim()) {
            Object.assign(current, { fontSize, fontName: item.fontName, bold: detectBoldFont(item.fontName), y })
          }
        }
        if (item.hasEOL) flush()
      }
      flush()
      const left = native.filter(l => l.x < width * .36 && l.x + l.width < width * .54 && l.width > width * .22)
      const right = native.filter(l => l.x >= width * .46 && l.width > width * .22)
      const columns = left.length >= 5 && right.length >= 5 &&
        !(pageNumber === 1 && native.some(l => l.width > width * .55 && l.fontSize >= 13))
      if (columns) for (const line of right) line.column = 1
      const options: Candidate[] = [{ text: native.map(l => l.text).join('\n'), source: 'pdfjs' }]
      for (const [pages, source] of [[flow, 'poppler'], [layout, 'poppler-layout']] as const) {
        const raw = pages[pageNumber - 1]?.text
        if (columns && source === 'poppler-layout' && flow[pageNumber - 1]?.text.trim()) continue
        if (raw?.trim()) options.push({ text: raw.split('\n').map(lineText).join('\n'), source })
      }
      // A figure can push the first left-column paragraph below the top
      // of the right column. Keep a coherent content stream in that case.
      const sides = new Map<NativeLine, number>()
      for (const line of left) sides.set(line, 0)
      for (const line of right) sides.set(line, 1)
      const sequence = native.filter(l => sides.has(l)).map(l => sides.get(l))
      const switches = sequence.filter((side, i) => i > 0 && side !== sequence[i - 1]).length
      const interleaved = columns && (switches >= 4 || (switches === 1 && sequence[0] === 1))
      const selected = selectPage(options, interleaved)
      const ordered = selected.source === 'pdfjs' ? native : mapFlow(selected.text, native, selected.source, pageNumber, size)
      for (const line of ordered) {
        line.index = lines.length
        lines.push(line)
      }
      pageTexts.push(normalizePdfText(selected.text))
      page.cleanup()
    }
    return { text: pageTexts.join('\n\n'), pageTexts, allPageTexts, pageSizes, lines, publicationDoi, info: info ?? {},
      pageQualities: pageTexts.map(text => assessTextLayerQuality(text)) }
  } finally {
    await task.destroy()
  }
}
