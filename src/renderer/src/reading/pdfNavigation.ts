/**
 * PDF 阅读器智能跳转索引：
 * 1. 原生 PDF 链接注解（/Link）：内部跳转（引用/图表/目录）与外部链接；
 * 2. 文本层启发式识别（PDF 未带链接注解时）：
 *    - 正文引用角标 [1] / [1,2] / 上标数字 → 跳转到参考文献条目所在页与位置；
 *    - 正文图/表引用「图 1 / Fig. 1 / 表 2 / Table 2」→ 跳转到图表标题所在页；
 *    - 参考文献条目 → 跳回正文首次引用该文献的页面；
 * 3. 只基于 PDF 真实文本与注解，不伪造目标；解析不到目标时不生成热区，保证不影响正常选择文本。
 *
 * 参考文献分栏阅读顺序与条目编号连续性校验参考并改写自 Zotero 生态开源插件：
 * - MuiseDestiny/zotero-reference（AGPL-3.0）src/modules/pdf.ts 的分栏阅读顺序与条目切分思路；
 * - ottersem/zotero-reference-linker（MIT, Copyright (c) 2026 Seungmin Park）
 *   src/core/PdfSectionExtractor.ts 的 plausibleLabeledStarts 编号连续性校验。
 * 详见 THIRD_PARTY_LICENSES.md。
 */
import type { PdfDocument } from './pdfjs'

export type PdfNavHotspotKind =
  | 'internal'
  | 'external'
  | 'citation'
  | 'figure'
  | 'table'
  | 'reference'

export type PdfNavHotspot = {
  id: string
  kind: PdfNavHotspotKind
  left: number
  top: number
  width: number
  height: number
  label: string
  targetPage?: number
  /** 目标页内的纵向位置比例（0~1，用于滚动到条目附近）。 */
  targetYRatio?: number
  url?: string
  /** 引用热区对应的参考文献编号与完整原文（用于悬停卡片与跳转后高亮） */
  referenceNumber?: string
  referenceText?: string
}

export type PdfNavigationIndex = {
  references: Array<{ number: string; page: number; yRatio: number; raw: string }>
  figures: Array<{ kind: 'figure' | 'table'; number: string; page: number; yRatio: number; label: string }>
  refByNumber: Map<string, { number: string; page: number; yRatio: number; raw: string }>
  figureByKey: Map<string, { kind: 'figure' | 'table'; number: string; page: number; yRatio: number; label: string }>
  /** 文献编号 → 正文引用到的页码（升序） */
  citedPages: Map<string, number[]>
  referencePages: Set<number>
  /** 参考文献区域内的行（按 lineKey 标记）：混合页（正文与 References 同页）上用于区分正文行与文献行 */
  referenceLineKeys: Set<string>
  referenceEntriesByPage: Map<
    number,
    Array<{
      number: string
      yRatio: number
      box: { left: number; top: number; width: number; height: number }
      /** 该条目每一行在 PDF 页面坐标系中的行框（多行文献会包含全部续行）。 */
      boxes?: Array<{ left: number; top: number; width: number; height: number }>
    }>
  >
}

type RawPdfDoc = {
  numPages: number
  getPage: (n: number) => Promise<any>
  getDestination?: (id: string) => Promise<unknown[] | null>
  getPageIndex?: (ref: unknown) => Promise<number>
}

type RawTextItem = {
  str?: unknown
  transform?: unknown
  width?: unknown
  height?: unknown
}

type PageItemBox = {
  text: string
  x: number
  y: number
  width: number
  height: number
  /** 视口坐标（scale=1，左上原点、y 向下），用于分栏判断与定位比例。 */
  vx: number
  vy: number
  vw: number
}

type PageLine = {
  text: string
  y: number
  height: number
  x: number
  end: number
  vx: number
  vy: number
}

type PageScan = {
  page: number
  width: number
  height: number
  items: PageItemBox[]
  lines: PageLine[]
  medianHeight: number
  minY: number
  maxY: number
}

const HEADING_RE =
  /^\s*(?:\d{1,2}\.?\s*)?(?:主\s*要\s*)?(?:参\s*考\s*文\s*献|引用\s*文\s*献|References|REFERENCES|Bibliography|BIBLIOGRAPHY|Reference\s+List|Literature\s+Cited|References\s+and\s+Notes|REFERENCES\s+AND\s+NOTES)\s*(?:[（(]\s*(?:References?|REFERENCES?|参考文献)\s*[）)])?\s*[:：]?\s*$/i
const STOP_RE =
  /^\s*(?:附\s*录|Appendix|致\s*谢|Acknowledg(?:e)?ments?|Supplementary|Supporting\s+Information|作者贡献|Author\s+Contributions)\b/i
const REF_ENTRY_RE =
  /^\s*(?:[\[［]\s*(\d{1,4})\s*[\]］]|[（(]\s*(\d{1,4})\s*[)）]|(\d{1,4})\s*[.)、]?\s+)/
// 图/表编号：支持数字（1、2.1、3A）与补充材料编号（S1、S2、S9A）。
const GRAPHIC_NUMBER = '[sS]?[0-9]{1,3}(?:\\.[0-9]{1,2})?[a-zA-Z]?'
const FIG_CAPTION_RE = new RegExp(
  `^\\s*(?:Fig(?:ure)?s?\\.?|FIG(?:URE)?S?\\.?|图)\\s*(${GRAPHIC_NUMBER})(\\s*[.:：、|\\-—]|\\s+|$)(.*)$`,
  'i'
)
const TABLE_CAPTION_RE = new RegExp(
  `^\\s*(?:Table|TABLE|Tab\\.?|表)\\s*(${GRAPHIC_NUMBER})(\\s*[.:：、|\\-—]|\\s+|$)(.*)$`,
  'i'
)
const CAPTION_BODY_VERB_RE =
  /^(?:所示|显示|中|为|是|列出|给出|展示|说明|总结了?|呈现|比较|描述|shows?|lists?|presents?|summari[sz]es?|gives?|compares?|illustrates?|describes?|reports?|contains?|is|are)(?![A-Za-z])/i

/** 区分真正的图表标题与正文里「表 2 列出了参数」这类引用句。 */
function looksLikeCaption(restRaw: string, separator: string): boolean {
  const rest = restRaw.trim()
  const strongSeparator = /[.:：、|\-—]/.test(separator)
  // 标题行只写 «Fig. 3.» / «Table 2.» 而标题正文在下一行（常见于双栏论文）：强分隔符视为标题。
  if (!rest) return strongSeparator
  if (!strongSeparator) {
    if (rest.length < 4) return false
    if (CAPTION_BODY_VERB_RE.test(rest)) return false
    if (/[。.;；]$/.test(rest)) return false
  }
  return rest.length >= 2
}
const BRACKET_CITE_RE =
  /[\[［]\s*(\d{1,3}(?:\s*[-–—~,，;；、]\s*\d{1,3})*)\s*[\]］]/g
const FIG_REF_RE = new RegExp(
  `(?:\\bFig(?:ure)?s?\\.?|\\bFIG(?:URE)?S?\\.?|图)\\s*([sS]?[0-9]{1,3}(?:\\.[0-9]{1,2})?[a-zA-Z]?)(?:\\s*[-–—~至到]\\s*([sS]?[0-9]{1,3}(?:\\.[0-9]{1,2})?))?`,
  'gi'
)
const TABLE_REF_RE = new RegExp(
  `(?:\\bTables?\\.?|\\bTABLES?\\.?|表)\\s*([sS]?[0-9]{1,3}(?:\\.[0-9]{1,2})?[a-zA-Z]?)(?:\\s*[-–—~至到]\\s*([sS]?[0-9]{1,3}(?:\\.[0-9]{1,2})?))?`,
  'gi'
)
/** 图/表编号归一化：Figs. 的 1A 与标题 Fig. 1 共用 figure:1。 */
function graphicLookupKeys(number: string): string[] {
  const lower = number.toLowerCase()
  const stripped = lower.replace(/[a-z]+$/, '')
  return stripped && stripped !== lower ? [lower, stripped] : [lower]
}

function parseNumbersExpression(expr: string): string[] {
  const out: string[] = []
  const parts = expr.split(/[,，;；、]/)
  for (const part of parts) {
    const range = part.match(/^\s*(\d{1,3})\s*[-–—~]\s*(\d{1,3})\s*$/)
    if (range) {
      const start = Number(range[1])
      const end = Number(range[2])
      if (Number.isFinite(start) && Number.isFinite(end) && end >= start && end - start <= 30) {
        for (let n = start; n <= end; n += 1) out.push(String(n))
      }
      continue
    }
    const single = part.match(/\d{1,3}/)
    if (single) out.push(single[0])
  }
  return out
}

function toPageItems(rawItems: RawTextItem[], viewport?: any): PageItemBox[] {
  const items: PageItemBox[] = []
  const scale = Number(viewport?.scale) > 0 ? Number(viewport.scale) : 1
  for (const raw of rawItems) {
    if (!raw || typeof raw.str !== 'string') continue
    const text = raw.str
    if (!text.trim()) continue
    const transform = Array.isArray(raw.transform) ? (raw.transform as number[]) : []
    const x = Number(transform[4]) || 0
    const y = Number(transform[5]) || 0
    const scaleY = Math.hypot(Number(transform[2]) || 0, Number(transform[3]) || 0)
    const height = Number(raw.height) > 0 ? Number(raw.height) : scaleY || 10
    const width =
      Number(raw.width) > 0 ? Number(raw.width) : Math.max(height * 0.4, text.length * height * 0.55)
    let vx = x
    let vy = y
    if (viewport && typeof viewport.convertToViewportPoint === 'function') {
      try {
        const point = viewport.convertToViewportPoint(x, y)
        if (Array.isArray(point) && Number.isFinite(point[0]) && Number.isFinite(point[1])) {
          vx = point[0]
          vy = point[1]
        }
      } catch {
        /* 保持原始坐标 */
      }
    } else if (viewport && Number(viewport.height) > 0) {
      // 无 viewport 转换函数时按 PDF 原点左下近似转换为顶部原点。
      vy = Number(viewport.height) - y
    }
    items.push({ text, x, y, width, height, vx, vy, vw: Math.max(1, width * scale) })
  }
  return items
}

/** 双栏页面检测：内容中线附近存在明显栏沟、两侧都有足够文本时返回分栏线。 */
function computeColumnSplit(items: PageItemBox[]): number | null {
  if (items.length < 8) return null
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  for (const item of items) {
    const left = item.vx
    const right = item.vx + Math.max(item.vw, 1)
    if (left < minX) minX = left
    if (right > maxX) maxX = right
  }
  const span = maxX - minX
  if (!Number.isFinite(span) || span < 80) return null
  const split = (minX + maxX) / 2
  let leftCount = 0
  let rightCount = 0
  let crossing = 0
  for (const item of items) {
    const left = item.vx
    const right = item.vx + Math.max(item.vw, 1)
    if (left < split - 2 && right > split + 2) crossing += 1
    else if ((left + right) / 2 < split) leftCount += 1
    else rightCount += 1
  }
  const total = items.length
  if (leftCount < Math.max(3, total * 0.12) || rightCount < Math.max(3, total * 0.12)) return null
  if (crossing > Math.max(2, total * 0.05)) return null
  return split
}

function buildLines(items: PageItemBox[]): PageLine[] {
  if (items.length === 0) return []
  const split = computeColumnSplit(items)
  const groups: PageItemBox[][] = split ? [[], [], []] : [items]
  if (split) {
    for (const item of items) {
      const left = item.vx
      const right = item.vx + Math.max(item.vw, 1)
      if (left < split - 2 && right > split + 2) groups[2].push(item)
      else if ((left + right) / 2 < split) groups[0].push(item)
      else groups[1].push(item)
    }
  }
  const lines: Array<PageLine & { column: number }> = []
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex += 1) {
    const group = groups[groupIndex]
    if (group.length === 0) continue
    const byY: Array<{ y: number; items: PageItemBox[] }> = []
    const sorted = group.slice().sort((a, b) => a.vy - b.vy || a.vx - b.vx)
    for (const item of sorted) {
      const tolerance = Math.max(2, item.height * 0.35)
      let bucket = byY.find((entry) => Math.abs(entry.y - item.vy) <= tolerance)
      if (!bucket) {
        bucket = { y: item.vy, items: [] }
        byY.push(bucket)
      }
      bucket.items.push(item)
    }
    for (const bucket of byY) {
      bucket.items.sort((a, b) => a.vx - b.vx)
      let text = ''
      let prevEnd = 0
      let height = 0
      let x = bucket.items[0]?.x ?? 0
      let end = x
      let vx = bucket.items[0]?.vx ?? 0
      let vySum = 0
      for (const item of bucket.items) {
        if (!text) {
          text = item.text
        } else {
          const gap = item.vx - prevEnd
          const asciiWord =
            /[A-Za-z0-9]/.test(text[text.length - 1]) && /[A-Za-z0-9]/.test(item.text[0])
          text += `${gap > item.height * 0.28 && (gap > item.height * 0.6 || asciiWord) ? ' ' : ''}${item.text}`
        }
        prevEnd = Math.max(prevEnd, item.vx + item.vw)
        height = Math.max(height, item.height)
        end = Math.max(end, item.x + item.width)
        x = Math.min(x, item.x)
        vx = Math.min(vx, item.vx)
        vySum += item.vy
      }
      const normalized = text.replace(/\s+/g, ' ').trim()
      if (normalized) {
        const lineVy = vySum / bucket.items.length
        // 跨栏行（如居中标题）按其左边缘归入左栏/右栏，避免被排到参考文献条目之后。
        // 参考 MuiseDestiny/zotero-reference 的按栏阅读顺序分组与 ottersem/zotero-reference-linker 的列排序。
        const column =
          groupIndex === 2 ? (vx < (split ?? 0) ? 0 : 1) : groupIndex === 0 ? 0 : split ? 1 : 0
        lines.push({
          text: normalized,
          y: bucket.items[0]?.y ?? 0,
          height,
          x,
          end,
          vx,
          vy: lineVy,
          column
        })
      }
    }
  }
  // 双栏页面按「左栏自上而下 → 右栏自上而下」排序，使位于左栏中部的参考文献标题
  // 之后能够继续读取右栏顶部的条目（与 zotero-reference 的分栏阅读顺序一致）。
  lines.sort((a, b) => a.column - b.column || a.vy - b.vy || a.vx - b.vx)
  return lines.map(({ column: _column, ...line }) => line)
}

/** 行标识：与 buildLines / buildLineRuns 的分组结果保持一致，用于标记参考文献区域内的行。 */
function lineKey(page: number, line: { vy: number; vx: number }): string {
  return `${page}:${Math.round(line.vy)}:${Math.round(line.vx)}`
}

type LineRun = {
  text: string
  spans: Array<{ start: number; end: number; item: PageItemBox }>
  vx: number
  vy: number
  height: number
}

/**
 * 与 buildLines 相同的分栏 / 分行分组，但保留「行文本字符区间 → 原始文本 item」的映射。
 * 出版社 PDF 常把同一个引用编号拆成多个 item（如 "["、"52"、"]" 或被标色分开），
 * 行级匹配后再用映射还原热区矩形，才能识别跨 item 的引用角标与图表引用。
 */
function buildLineRuns(items: PageItemBox[]): LineRun[] {
  if (items.length === 0) return []
  const split = computeColumnSplit(items)
  const groups: PageItemBox[][] = split ? [[], [], []] : [items]
  if (split) {
    for (const item of items) {
      const left = item.vx
      const right = item.vx + Math.max(item.vw, 1)
      if (left < split - 2 && right > split + 2) groups[2].push(item)
      else if ((left + right) / 2 < split) groups[0].push(item)
      else groups[1].push(item)
    }
  }
  const runs: LineRun[] = []
  for (const group of groups) {
    if (group.length === 0) continue
    const byY: Array<{ y: number; items: PageItemBox[] }> = []
    const sorted = group.slice().sort((a, b) => a.vy - b.vy || a.vx - b.vx)
    for (const item of sorted) {
      const tolerance = Math.max(2, item.height * 0.35)
      let bucket = byY.find((entry) => Math.abs(entry.y - item.vy) <= tolerance)
      if (!bucket) {
        bucket = { y: item.vy, items: [] }
        byY.push(bucket)
      }
      bucket.items.push(item)
    }
    for (const bucket of byY) {
      bucket.items.sort((a, b) => a.vx - b.vx)
      const spans: LineRun['spans'] = []
      let text = ''
      let prevEnd = 0
      let height = 0
      let vx = Number.POSITIVE_INFINITY
      let vySum = 0
      for (const item of bucket.items) {
        const piece = item.text.replace(/\s+/g, ' ').trim()
        vySum += item.vy
        vx = Math.min(vx, item.vx)
        height = Math.max(height, item.height)
        if (!piece) continue
        if (text) {
          const gap = item.vx - prevEnd
          const asciiWord =
            /[A-Za-z0-9]/.test(text[text.length - 1]) && /[A-Za-z0-9]/.test(piece[0])
          if (gap > item.height * 0.28 && (gap > item.height * 0.6 || asciiWord)) {
            // 补一个空格（空格无对应 item，不记入 spans）
            text += ' '
          }
        }
        const start = text.length
        text += piece
        spans.push({ start, end: text.length, item })
        prevEnd = Math.max(prevEnd, item.vx + item.vw)
      }
      if (!text) continue
      runs.push({
        text,
        spans,
        vx: Number.isFinite(vx) ? vx : 0,
        vy: vySum / Math.max(1, bucket.items.length),
        height
      })
    }
  }
  return runs
}

/** 行文本 [start, end) 字符区间对应的页面矩形（视口坐标），支持跨多个 item 的匹配。 */
function rectForRunSpan(
  run: LineRun,
  start: number,
  end: number,
  viewport: any
): { left: number; top: number; width: number; height: number } | null {
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  let found = false
  for (const span of run.spans) {
    const s = Math.max(start, span.start)
    const e = Math.min(end, span.end)
    if (e <= s) continue
    const item = span.item
    const total = Math.max(1, span.end - span.start)
    const x1 = item.x + item.width * ((s - span.start) / total)
    const x2 = item.x + item.width * ((e - span.start) / total)
    const rect = boxToViewportRect(
      viewport,
      x1,
      item.y - item.height * 0.1,
      Math.max(2, x2 - x1),
      item.height * 1.15
    )
    if (!rect) continue
    found = true
    left = Math.min(left, rect.left)
    top = Math.min(top, rect.top)
    right = Math.max(right, rect.left + rect.width)
    bottom = Math.max(bottom, rect.top + rect.height)
  }
  if (!found) return null
  return { left, top, width: right - left, height: bottom - top }
}

function median(values: number[]): number {
  if (values.length === 0) return 10
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)] ?? 10
}

async function scanPage(doc: RawPdfDoc, pageNumber: number): Promise<PageScan | null> {
  try {
    const page = await doc.getPage(pageNumber)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const rawItems = Array.isArray(content?.items) ? (content.items as RawTextItem[]) : []
    const items = toPageItems(rawItems, viewport)
    const lines = buildLines(items)
    const minY = items.length ? Math.min(...items.map((item) => item.y)) : 0
    const maxY = items.length ? Math.max(...items.map((item) => item.y)) : viewport.height
    return {
      page: pageNumber,
      width: viewport.width,
      height: viewport.height,
      items,
      lines,
      medianHeight: median(items.map((item) => item.height)),
      minY,
      maxY
    }
  } catch {
    return null
  }
}

/** 解析 PDF 目标（书签/链接注解）到 1 基页码；无法解析返回 0。 */
export async function resolvePdfDestPage(pdf: PdfDocument | null, rawDest: unknown): Promise<number> {
  if (!pdf || rawDest === null || rawDest === undefined) return 0
  const doc = pdf as unknown as RawPdfDoc
  try {
    let dest: unknown = rawDest
    const resolveNamed = async (name: unknown): Promise<unknown> => {
      if (typeof name !== 'string' || !doc.getDestination) return null
      try {
        return await doc.getDestination(name)
      } catch {
        return null
      }
    }
    if (typeof dest === 'string') dest = await resolveNamed(dest)
    if (dest && typeof dest === 'object' && !Array.isArray(dest)) {
      const named = dest as { name?: unknown; dest?: unknown }
      if (named.name !== undefined) dest = await resolveNamed(named.name)
      else if (named.dest !== undefined) dest = named.dest
    }
    if (!Array.isArray(dest) || dest.length === 0) return 0
    let first: unknown = dest[0]
    if (typeof first === 'string') {
      const resolved = await resolveNamed(first)
      if (Array.isArray(resolved) && resolved.length > 0) first = resolved[0]
    }
    if (typeof first === 'number' && Number.isFinite(first)) {
      const index = Math.floor(first)
      return index >= 0 && index < doc.numPages ? index + 1 : 0
    }
    if (first && typeof first === 'object' && doc.getPageIndex) {
      const index = await doc.getPageIndex(first)
      return Number.isFinite(index) ? Math.max(1, Math.min(doc.numPages, index + 1)) : 0
    }
  } catch {
    /* 单个目标无法解析时忽略 */
  }
  return 0
}

function viewportYRatio(scan: PageScan, viewportY: number): number {
  if (!scan.height || scan.height <= 0) return 0
  return Math.max(0, Math.min(1, viewportY / scan.height))
}

/** 扫描整篇 PDF，建立参考文献 / 图表标题 / 正文引用页码索引。 */
export async function buildPdfNavigationIndex(pdf: PdfDocument): Promise<PdfNavigationIndex> {
  const doc = pdf as unknown as RawPdfDoc
  const scans: PageScan[] = []
  const concurrency = 4
  let cursor = 1
  const workers = Array.from({ length: Math.min(concurrency, Math.max(1, doc.numPages)) }, async () => {
    while (cursor <= doc.numPages) {
      const pageNumber = cursor
      cursor += 1
      const scan = await scanPage(doc, pageNumber)
      if (scan) scans.push(scan)
    }
  })
  await Promise.all(workers)
  scans.sort((a, b) => a.page - b.page)

  const references: PdfNavigationIndex['references'] = []
  const figures: PdfNavigationIndex['figures'] = []
  const refByNumber = new Map<string, PdfNavigationIndex['references'][number]>()
  const figureByKey = new Map<string, PdfNavigationIndex['figures'][number]>()
  const referenceEntriesByPage: PdfNavigationIndex['referenceEntriesByPage'] = new Map()
  const referencePages = new Set<number>()
  const referenceLineKeys = new Set<string>()

  // 1. 定位参考文献章节起始页（记录其在按栏阅读顺序中的行号）
  let refStartPage = 0
  let refStartLineIndex = -1
  for (const scan of scans) {
    const headingIndex = scan.lines.findIndex((line) => HEADING_RE.test(line.text))
    if (headingIndex >= 0) {
      refStartPage = scan.page
      refStartLineIndex = headingIndex
      break
    }
  }

  if (refStartPage > 0) {
    let stopped = false
    let lastRefNumber = 0
    type RefAccumulator = {
      number: string
      page: number
      yRatio: number
      texts: string[]
      boxes: Array<{ left: number; top: number; width: number; height: number }>
    }
    let currentRef: RefAccumulator | null = null
    const lineBoxOf = (line: PageLine) => ({
      left: line.x,
      top: line.y,
      width: Math.max(1, line.end - line.x),
      height: Math.max(1, line.height)
    })
    const flushRef = () => {
      if (!currentRef) return
      const accumulator = currentRef
      currentRef = null
      if (refByNumber.has(accumulator.number)) return
      const raw = accumulator.texts.join(' ').replace(/\s+/g, ' ').trim().slice(0, 1200)
      if (raw.length < 4) return
      const entry = {
        number: accumulator.number,
        page: accumulator.page,
        yRatio: accumulator.yRatio,
        raw
      }
      references.push(entry)
      refByNumber.set(accumulator.number, entry)
      const boxes = accumulator.boxes
      const minLeft = Math.min(...boxes.map((box) => box.left))
      const maxRight = Math.max(...boxes.map((box) => box.left + box.width))
      const minTop = Math.min(...boxes.map((box) => box.top))
      const maxBottom = Math.max(...boxes.map((box) => box.top + box.height))
      const box = {
        left: minLeft,
        top: minTop,
        width: Math.max(1, maxRight - minLeft),
        height: Math.max(1, maxBottom - minTop)
      }
      const list = referenceEntriesByPage.get(accumulator.page) ?? []
      list.push({ number: entry.number, yRatio: entry.yRatio, box, boxes })
      referenceEntriesByPage.set(accumulator.page, list)
    }
    for (const scan of scans) {
      if (scan.page < refStartPage) continue
      if (stopped) break
      referencePages.add(scan.page)
      for (let lineIndex = 0; lineIndex < scan.lines.length; lineIndex += 1) {
        const line = scan.lines[lineIndex]
        // 起始页上位于标题之前的行跳过（按栏阅读顺序，而非整页 y 坐标，
        // 否则左栏中部的标题会误跳过右栏顶部编号更靠前的条目）。
        if (scan.page === refStartPage && lineIndex < refStartLineIndex) continue
        // 从标题行起（含标题、续行与「篇号单独一行」等）都属于参考文献区域，供混合页区分正文行。
        referenceLineKeys.add(lineKey(scan.page, line))
        if (HEADING_RE.test(line.text) || /^\d{1,4}$/.test(line.text)) continue
        if (scan.page > refStartPage && STOP_RE.test(line.text)) {
          flushRef()
          stopped = true
          break
        }
        const match = REF_ENTRY_RE.exec(line.text)
        if (!match) {
          // 续行（换行后的文献其余内容）并入当前参考文献条目，
          // 使整条多行引文都成为可点击 / 可高亮的范围，而不是只有第一行。
          if (currentRef) {
            currentRef.texts.push(line.text)
            currentRef.boxes.push(lineBoxOf(line))
          }
          continue
        }
        const number = match[1] ?? match[2] ?? match[3] ?? ''
        const candidate = Number(number)
        if (!Number.isFinite(candidate) || candidate < 1 || candidate > 500) {
          if (currentRef) {
            currentRef.texts.push(line.text)
            currentRef.boxes.push(lineBoxOf(line))
          }
          continue
        }
        // 顺序编号校验（参考 zotero-reference-linker 的 plausibleLabeledStarts）：
        // 只接受紧接上一条的编号，避免把「69. (in Chinese)」这类换行续行误作新条目。
        let plausible = true
        if (lastRefNumber === 0) {
          if (candidate > 3) plausible = false
        } else if (candidate <= lastRefNumber || candidate > lastRefNumber + 2) {
          plausible = false
        }
        if (plausible && refByNumber.has(number)) plausible = false
        const rest = line.text.slice(match[0].length).trim()
        if (plausible && rest.length < 4 && line.text.length < 10) plausible = false
        if (!plausible) {
          if (currentRef) {
            currentRef.texts.push(line.text)
            currentRef.boxes.push(lineBoxOf(line))
          }
          continue
        }
        flushRef()
        lastRefNumber = candidate
        currentRef = {
          number,
          page: scan.page,
          yRatio: viewportYRatio(scan, line.vy),
          texts: [line.text],
          boxes: [lineBoxOf(line)]
        }
      }
      // 换页时结算当前条目：条目行框使用的是各自页面坐标系，
      // 不能把下一页的续行并入上一页条目，否则热区会横跨页面并错位。
      flushRef()
      if (stopped) break
    }
    flushRef()
  }

  // 2. 图表标题（即使出现在参考文献之后的附图/附表页也识别）
  for (const scan of scans) {
    for (const line of scan.lines) {
      const fig = FIG_CAPTION_RE.exec(line.text)
      if (fig) {
        const number = fig[1].toLowerCase().replace(/[a-z]+$/, '')
        const rest = (fig[3] ?? '').trim()
        if (looksLikeCaption(rest, fig[2] ?? '')) {
          const key = `figure:${number}`
          if (!figureByKey.has(key)) {
            const entry = {
              kind: 'figure' as const,
              number,
              page: scan.page,
              yRatio: viewportYRatio(scan, line.vy),
              label: line.text.slice(0, 160)
            }
            figures.push(entry)
            figureByKey.set(key, entry)
          }
        }
      }
      const table = TABLE_CAPTION_RE.exec(line.text)
      if (table) {
        const number = table[1].toLowerCase().replace(/[a-z]+$/, '')
        const rest = (table[3] ?? '').trim()
        if (looksLikeCaption(rest, table[2] ?? '')) {
          const key = `table:${number}`
          if (!figureByKey.has(key)) {
            const entry = {
              kind: 'table' as const,
              number,
              page: scan.page,
              yRatio: viewportYRatio(scan, line.vy),
              label: line.text.slice(0, 160)
            }
            figures.push(entry)
            figureByKey.set(key, entry)
          }
        }
      }
    }
  }

  // 3. 正文引用到的页码（用于参考文献条目跳回正文）
  const citedPages = new Map<string, number[]>()
  if (refByNumber.size > 0) {
    const addCited = (number: string, page: number): void => {
      if (!refByNumber.has(number)) return
      const list = citedPages.get(number) ?? []
      if (!list.includes(page)) list.push(page)
      citedPages.set(number, list)
    }
    for (const scan of scans) {
      // 混合页（正文与 References 同页）只跳过参考文献区域内的行，正文部分的引用仍计入。
      for (const line of scan.lines) {
        if (referenceLineKeys.has(lineKey(scan.page, line))) continue
        BRACKET_CITE_RE.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = BRACKET_CITE_RE.exec(line.text)) !== null) {
          for (const number of parseNumbersExpression(match[1])) addCited(number, scan.page)
        }
      }
      // 首页作者单位上标（1,2* 等）不是文献引用，跳过首页上标，仅使用方括号引用。
      if (scan.page > 1 && !referencePages.has(scan.page)) {
        for (const item of scan.items) {
          if (item.height > scan.medianHeight * 0.78) continue
          const trimmed = item.text.trim()
          if (!/^[\d,，\-–—、\s]{1,24}$/.test(trimmed) || !/\d/.test(trimmed)) continue
          for (const number of parseNumbersExpression(trimmed)) addCited(number, scan.page)
        }
      }
    }
    for (const list of citedPages.values()) list.sort((a, b) => a - b)
  }

  return {
    references,
    figures,
    refByNumber,
    figureByKey,
    citedPages,
    referencePages,
    referenceLineKeys,
    referenceEntriesByPage
  }
}

function boxToViewportRect(
  viewport: any,
  left: number,
  top: number,
  width: number,
  height: number
): { left: number; top: number; width: number; height: number } | null {
  try {
    // PDF 用户坐标（原点左下）的盒子：top 为 PDF y 基线，高度向上
    const bottomPoint = viewport.convertToViewportPoint(left, top)
    const topPoint = viewport.convertToViewportPoint(left, top + height)
    const rightPoint = viewport.convertToViewportPoint(left + width, top)
    const x1 = Math.min(bottomPoint[0], topPoint[0])
    const x2 = Math.max(rightPoint[0], bottomPoint[0])
    const y1 = Math.min(bottomPoint[1], topPoint[1])
    const y2 = Math.max(bottomPoint[1], topPoint[1])
    const w = Math.max(4, x2 - x1)
    const h = Math.max(6, y2 - y1)
    return { left: x1, top: y1, width: w, height: h }
  } catch {
    return null
  }
}

function rectsOverlap(
  a: { left: number; top: number; width: number; height: number },
  b: { left: number; top: number; width: number; height: number }
): number {
  const x1 = Math.max(a.left, b.left)
  const y1 = Math.max(a.top, b.top)
  const x2 = Math.min(a.left + a.width, b.left + b.width)
  const y2 = Math.min(a.top + a.height, b.top + b.height)
  if (x2 <= x1 || y2 <= y1) return 0
  const inter = (x2 - x1) * (y2 - y1)
  const minArea = Math.min(a.width * a.height, b.width * b.height) || 1
  return inter / minArea
}

type AnnotationLike = {
  subtype?: string
  rect?: number[]
  url?: string
  unsafeUrl?: string
  dest?: unknown
  action?: string
}

export type PageHotspotInput = {
  pageNumber: number
  pageWidth: number
  pageHeight: number
  rawItems: unknown[]
  annotations: AnnotationLike[]
  viewport: any
  index: PdfNavigationIndex | null
  resolveDest?: (dest: unknown) => Promise<number>
}

/** 计算单页可点击热区：原生链接注解 + 文本层启发式引用/图表/参考文献跳转。 */
export async function computePageHotspots(input: PageHotspotInput): Promise<PdfNavHotspot[]> {
  const {
    pageNumber,
    rawItems,
    annotations,
    viewport,
    index,
    resolveDest
  } = input
  const hotspots: PdfNavHotspot[] = []

  // 参考文献条目优先承载「跳回正文首次引用处」：先算出条目矩形，
  // 与之重叠的原生链接注解（Elsevier refhub 等外部链接）不再生成外部热区，点击条目应跳回正文。
  const referencePlans: Array<{
    number: string
    targetPage: number
    rect: { left: number; top: number; width: number; height: number }
  }> = []
  if (index && index.referencePages.has(pageNumber)) {
    const entries = index.referenceEntriesByPage.get(pageNumber) ?? []
    for (const entry of entries) {
      const cited = index.citedPages.get(entry.number)
      const targetPage = cited?.[0]
      if (!targetPage) continue
      const boxes = entry.boxes && entry.boxes.length > 0 ? entry.boxes : [entry.box]
      const lineHeight = entry.box.height
      const left = Math.min(...boxes.map((box) => box.left))
      const right = Math.max(...boxes.map((box) => box.left + box.width))
      let rect
      if (boxes.length > 1) {
        const bottom = Math.min(...boxes.map((box) => box.top)) - lineHeight * 0.15
        const top = Math.max(...boxes.map((box) => box.top + box.height)) + lineHeight * 0.05
        rect = boxToViewportRect(viewport, left, bottom, Math.max(1, right - left), Math.max(1, top - bottom))
      } else {
        rect = boxToViewportRect(
          viewport,
          entry.box.left,
          entry.box.top - entry.box.height * 0.15,
          entry.box.width,
          entry.box.height * 1.2
        )
      }
      if (!rect) continue
      referencePlans.push({ number: entry.number, targetPage, rect })
    }
  }

  // 1. 收集原生链接注解候选，等我方热区算完再决定谁让位。
  // 出版社常把正文里的 [n]、Fig. 1 也做成指向页首的内部链接（只跳页、不落到条目/图表处），
  // 与我方热区（能定位到具体条目/图表标题并显示原文）重叠时让位给我方；不重叠的仍保留。
  const nativePlans: Array<{
    kind: 'external' | 'internal'
    rect: { left: number; top: number; width: number; height: number }
    label: string
    url?: string
    targetPage?: number
  }> = []
  for (const ann of Array.isArray(annotations) ? annotations : []) {
    if (!ann || ann.subtype !== 'Link' || !Array.isArray(ann.rect) || ann.rect.length < 4) continue
    const rect = boxToViewportRect(
      viewport,
      Math.min(ann.rect[0], ann.rect[2]),
      Math.min(ann.rect[1], ann.rect[3]),
      Math.abs(ann.rect[2] - ann.rect[0]),
      Math.abs(ann.rect[3] - ann.rect[1])
    )
    if (!rect) continue
    // 落在参考文献条目上的原生链接（多为出版社的外部引用链接）让位给「跳回正文」热区。
    if (referencePlans.some((plan) => rectsOverlap(rect, plan.rect) > 0.5)) continue
    const url = typeof ann.url === 'string' && /^https?:\/\//i.test(ann.url) ? ann.url : ''
    if (url) {
      nativePlans.push({ kind: 'external', rect, label: `打开链接：${url}`, url })
      continue
    }
    if (ann.dest !== undefined && ann.dest !== null && resolveDest) {
      const targetPage = await resolveDest(ann.dest)
      if (targetPage > 0 && targetPage !== pageNumber) {
        nativePlans.push({ kind: 'internal', rect, label: `跳转到第 ${targetPage} 页`, targetPage })
      }
    }
  }

  // 传入 viewport 与 scanPage 保持一致（vx/vy 为视口坐标），分栏/分行结果才能与索引里的行键对齐。
  const items = toPageItems(rawItems as RawTextItem[], viewport)
  const scan: PageScan = {
    page: pageNumber,
    width: input.pageWidth,
    height: input.pageHeight,
    items,
    lines: [],
    medianHeight: median(items.map((item) => item.height)),
    minY: 0,
    maxY: input.pageHeight
  }
  const out: PdfNavHotspot[] = []
  const seenRects = new Set<string>()
  const pushHotspot = (hotspot: PdfNavHotspot | null): void => {
    if (!hotspot || out.length > 260) return
    if (!Number.isFinite(hotspot.left) || !Number.isFinite(hotspot.top)) return
    const key = `${hotspot.kind}:${Math.round(hotspot.left)}:${Math.round(hotspot.top)}:${Math.round(hotspot.width)}`
    if (seenRects.has(key)) return
    seenRects.add(key)
    out.push(hotspot)
  }
  // 原生链接注解兜底：与我方热区重叠的让位，其余保留（如没有对应识别规则的链接）。
  const appendNativeHotspots = (): void => {
    for (const plan of nativePlans) {
      if (out.length >= 260) break
      if (out.some((h) => rectsOverlap(plan.rect, h) > 0.35)) continue
      if (plan.kind === 'external') {
        out.push({
          id: `native-ext-${pageNumber}-${out.length}`,
          kind: 'external',
          ...plan.rect,
          label: plan.label,
          url: plan.url || ''
        })
      } else {
        out.push({
          id: `native-int-${pageNumber}-${out.length}`,
          kind: 'internal',
          ...plan.rect,
          label: plan.label,
          targetPage: plan.targetPage || 1
        })
      }
    }
  }

  // 2. 参考文献条目：跳回正文首次引用页（多行文献覆盖整条引文的全部行）
  if (index) {
    for (const plan of referencePlans) {
      const reference = index.refByNumber.get(plan.number)
      pushHotspot({
        id: `ref-back-${pageNumber}-${plan.number}`,
        kind: 'reference',
        ...plan.rect,
        label: `参考文献 [${plan.number}]：跳转到正文第 ${plan.targetPage} 页首次引用处`,
        targetPage: plan.targetPage,
        referenceNumber: plan.number,
        referenceText: reference?.raw
      })
    }
  }

  if (!index) {
    appendNativeHotspots()
    return [...hotspots, ...out]
  }

  const isReferenceLine = (run: LineRun): boolean =>
    Boolean(index.referenceLineKeys?.has(lineKey(pageNumber, run)))

  // 3. 正文引用角标 / 图表引用（按行文本匹配，能识别被拆成多个文本 item 的引用，如 "["+"52"+"]"）
  const lineRuns = buildLineRuns(items)
  for (let runIndex = 0; runIndex < lineRuns.length; runIndex += 1) {
    const run = lineRuns[runIndex]
    if (isReferenceLine(run)) continue
    const text = run.text
    // 图表标题行本身（«Fig. 3. ...» / «Table 2 ...»）不生成指向自己的引用热区。
    const captionLine = FIG_CAPTION_RE.test(text) || TABLE_CAPTION_RE.test(text)
    const atLineStart = (index: number): boolean => text.slice(0, index).trim() === ''
    let match: RegExpExecArray | null

    // 3a. 方括号编号引用 [1] / [1-3] / [1,2]
    BRACKET_CITE_RE.lastIndex = 0
    while ((match = BRACKET_CITE_RE.exec(text)) !== null) {
      const numbers = parseNumbersExpression(match[1]).filter((num) => index.refByNumber.has(num))
      if (numbers.length === 0) continue
      const first = numbers[0]
      const entry = index.refByNumber.get(first)
      if (!entry) continue
      const rect = rectForRunSpan(run, match.index, match.index + match[0].length, viewport)
      if (!rect) continue
      pushHotspot({
        id: `cite-${pageNumber}-${runIndex}-${match.index}`,
        kind: 'citation',
        ...rect,
        label:
          numbers.length > 1
            ? `引用文献 [${numbers.join(', ')}]：跳转到第 ${entry.page} 页参考文献条目`
            : `引用文献 [${first}]：跳转到第 ${entry.page} 页参考文献条目`,
        targetPage: entry.page,
        targetYRatio: entry.yRatio,
        referenceNumber: first,
        referenceText: entry.raw
      })
    }

    // 3c. 图引用（含补充材料编号 Fig. S1 / Fig.S9 / 图 S1）
    FIG_REF_RE.lastIndex = 0
    while ((match = FIG_REF_RE.exec(text)) !== null) {
      const start = match.index
      const end = match.index + match[0].length
      // 原标题行（«Fig. 3. ...»）匹配到自己时跳过
      if (captionLine && atLineStart(start)) continue
      const firstNum = String(match[1].toLowerCase())
      const targets: string[] = [firstNum]
      if (match[2]) {
        const a = Number(match[1].replace(/^[sS]/, '').replace(/[a-zA-Z]+$/, ''))
        const b = Number(match[2].replace(/^[sS]/, '').replace(/[a-zA-Z]+$/, ''))
        if (b > a && b - a <= 12) {
          const prefix = /^[sS]/.test(match[1]) ? 's' : ''
          for (let n = a + 1; n <= b; n += 1) targets.push(`${prefix}${n}`)
        }
      }
      const found = targets
        .flatMap((n) => graphicLookupKeys(n).map((k) => index.figureByKey.get(`figure:${k}`)))
        .find(Boolean)
      if (!found) continue
      const rect = rectForRunSpan(run, start, end, viewport)
      if (!rect) continue
      pushHotspot({
        id: `fig-${pageNumber}-${runIndex}-${start}`,
        kind: 'figure',
        ...rect,
        label: `图 ${found.number.toUpperCase()}：跳转到第 ${found.page} 页图表标题`,
        targetPage: found.page,
        targetYRatio: found.yRatio
      })
    }

    // 3d. 表引用（含补充材料编号 Table S1 / 表 S1）
    TABLE_REF_RE.lastIndex = 0
    while ((match = TABLE_REF_RE.exec(text)) !== null) {
      const start = match.index
      const end = match.index + match[0].length
      if (captionLine && atLineStart(start)) continue
      const firstNum = String(match[1].toLowerCase())
      const targets: string[] = [firstNum]
      if (match[2]) {
        const a = Number(match[1].replace(/^[sS]/, '').replace(/[a-zA-Z]+$/, ''))
        const b = Number(match[2].replace(/^[sS]/, '').replace(/[a-zA-Z]+$/, ''))
        if (b > a && b - a <= 12) {
          const prefix = /^[sS]/.test(match[1]) ? 's' : ''
          for (let n = a + 1; n <= b; n += 1) targets.push(`${prefix}${n}`)
        }
      }
      const found = targets
        .flatMap((n) => graphicLookupKeys(n).map((k) => index.figureByKey.get(`table:${k}`)))
        .find(Boolean)
      if (!found) continue
      const rect = rectForRunSpan(run, start, end, viewport)
      if (!rect) continue
      pushHotspot({
        id: `table-${pageNumber}-${runIndex}-${start}`,
        kind: 'table',
        ...rect,
        label: `表 ${found.number.toUpperCase()}：跳转到第 ${found.page} 页表格标题`,
        targetPage: found.page,
        targetYRatio: found.yRatio
      })
    }
  }

  // 3b. 上标数字引用（字号明显小于正文、仅由数字/分隔符组成）
  // 首页顶部/作者行常有单位上标数字，误判为引用会生成错误热区，首页仅用方括号引用。
  // 参考文献页整体跳过，避免把卷期/页码等小号数字当成引用。
  if (pageNumber > 1 && !index.referencePages?.has(pageNumber)) {
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const item = items[itemIndex]
      if (item.height > scan.medianHeight * 0.78) continue
      const trimmed = item.text.trim()
      if (!/^[\d,，\-–—、\s]{1,24}$/.test(trimmed) || !/\d/.test(trimmed)) continue
      const numbers = parseNumbersExpression(trimmed).filter((num) => index.refByNumber.has(num))
      if (numbers.length === 0) continue
      const entry = index.refByNumber.get(numbers[0])
      if (!entry) continue
      const rect = boxToViewportRect(
        viewport,
        item.x,
        item.y - item.height * 0.15,
        item.width,
        item.height * 1.2
      )
      if (!rect) continue
      pushHotspot({
        id: `sup-${pageNumber}-${itemIndex}`,
        kind: 'citation',
        ...rect,
        label: `引用文献 ${numbers.join(',')}：跳转到第 ${entry.page} 页参考文献条目`,
        targetPage: entry.page,
        targetYRatio: entry.yRatio,
        referenceNumber: numbers[0],
        referenceText: entry.raw
      })
    }
  }

  appendNativeHotspots()

  // 限制热区数量，避免极端页面产生大量 DOM 节点
  const result = [...hotspots, ...out].slice(0, 300).map((hotspot) => ({
    ...hotspot,
    left: Math.round(hotspot.left * 100) / 100,
    top: Math.round(hotspot.top * 100) / 100,
    width: Math.round(hotspot.width * 100) / 100,
    height: Math.round(hotspot.height * 100) / 100
  }))
  return result
}
