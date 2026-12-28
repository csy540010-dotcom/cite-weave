/**
 * PDF 目录（书签）提取：
 * 1. 优先读取 PDF 内置书签大纲（/Outlines）：
 *    - 递归展开多级子书签（不再只看第一层）；
 *    - 兼容命名目标（字符串 / { name }）、显式目标（[页引用 / 页索引, ...]）与解析失败的目标；
 *    - 保留层级 level 供目录面板缩进展示。
 * 2. PDF 没有内置书签时，从正文自动识别章节标题生成目录：
 *    - 以正文字号（按字符数加权众数）为基准，识别更大字号或编号规范的标题行；
 *    - 支持「1 引言 / 1.2 方法 / 2.2.1 小节 / 1材料与方法 / I. INTRODUCTION / REFERENCES」等格式；
 *    - 过滤图题、表题、参考文献条目、公式与以数字开头的正文句子；
 *    - 按分栏阅读顺序（左栏→右栏）排序，并对同页编号标题按编号数值排序；
 *    - 标记 generated，界面注明「自动识别」，避免与真实书签混淆。
 * 注意：Zotero 等阅读器展示的目录同样来自 PDF 内置书签；没有书签的 PDF 原文并不携带目录，
 * 因此这里在无书签时改用正文标题推断，保证目录栏目对常见论文也能用。
 */
import type { PdfDocument } from './pdfjs'
import type { ReadingSegment } from './readingStats'

type OutlineNode = { title?: unknown; dest?: unknown; items?: OutlineNode[] }

type OutlineEntry = { label: string; page: number; level: number; order?: number[] }

type RawDoc = {
  numPages: number
  getOutline: () => Promise<OutlineNode[] | null>
  getDestination?: (id: string) => Promise<unknown[] | null>
  getPageIndex?: (ref: unknown) => Promise<number>
  getPage: (n: number) => Promise<{
    getViewport: (params: { scale: number }) => { width: number }
    getTextContent: () => Promise<{ items?: TextContentItemLike[] }>
  }>
}

type TextContentItemLike = {
  str?: unknown
  transform?: unknown
  height?: unknown
  width?: unknown
}

type TextLine = { text: string; x: number; end: number; y: number; size: number }

/** 解析书签跳转目标，返回 1 基页码；无法解析时返回 0。 */
async function resolveDestPage(doc: RawDoc, rawDest: unknown): Promise<number> {
  try {
    let dest = rawDest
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
      // 少数 PDF 的目标直接写 0 基页索引
      const index = Math.floor(first)
      return index >= 0 && index < doc.numPages ? index + 1 : 0
    }
    if (first && typeof first === 'object' && doc.getPageIndex) {
      const index = await doc.getPageIndex(first)
      return Number.isFinite(index) ? Math.max(1, Math.min(doc.numPages, index + 1)) : 0
    }
  } catch {
    /* 单个书签目标无法解析时忽略该条，不影响其余目录 */
  }
  return 0
}

/** 递归展开书签树，保留层级；父节点无有效目标时仍继续展开子节点。 */
async function collectOutlineNodes(
  doc: RawDoc,
  nodes: OutlineNode[],
  level: number,
  out: OutlineEntry[],
  seen: Set<string>
): Promise<void> {
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue
    const label = String(node.title ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    if (label) {
      const page = await resolveDestPage(doc, node.dest)
      if (page > 0) {
        const dedupe = `${level}@${page}@${label}`
        if (!seen.has(dedupe)) {
          seen.add(dedupe)
          out.push({ label, page, level: Math.min(4, level) })
        }
      }
    }
    if (Array.isArray(node.items) && node.items.length > 0) {
      await collectOutlineNodes(doc, node.items, level + 1, out, seen)
    }
  }
}

/** 读取 PDF 内置书签目录。 */
export async function extractEmbeddedOutline(pdf: PdfDocument): Promise<ReadingSegment[]> {
  const doc = pdf as unknown as RawDoc
  if (typeof doc.getOutline !== 'function') return []
  const outline = await doc.getOutline()
  if (!Array.isArray(outline) || outline.length === 0) return []
  const entries: OutlineEntry[] = []
  await collectOutlineNodes(doc, outline, 0, entries, new Set())
  return entriesToSegments(entries, doc.numPages, false)
}

const CANONICAL_HEADINGS =
  /^(摘\s*要|关键词|关\s*键\s*词|Abstract|Key\s*words|引\s*言|前\s*言|绪\s*论|结\s*论|结\s*语|讨\s*论|参考文献|致\s*谢|附\s*录|References?|Bibliography|Acknowledg(e)?ments?|Introduction|Conclusions?|Discussion|Results|Methods|Materials and Methods|Background|Objectives?|Appendix)$/i

/** 同页多栏/多行的行拼接：同一基线、水平间距小的文本项合并为一行。 */
function buildTextLines(items: TextContentItemLike[]): TextLine[] {
  type Piece = { x: number; y: number; size: number; s: string; end: number }
  type Row = { y: number; size: number; end: number; parts: Piece[] }
  const buckets = new Map<number, Piece[]>()
  // 估算文本项右边界：优先用 PDF.js 给出的真实宽度，拿不到宽度时按字符数估算
  const estimateWidth = (text: string, size: number, rawWidth: unknown): number => {
    const width = Number(rawWidth)
    if (Number.isFinite(width) && width > 0) return width
    return text.length * size * 0.75
  }
  for (const item of items) {
    const str = typeof item?.str === 'string' ? item.str : ''
    if (!str.trim()) continue
    const transform = Array.isArray(item.transform) ? (item.transform as number[]) : []
    const x = Number(transform[4]) || 0
    const y = Number(transform[5]) || 0
    const height = Number(item.height)
    const size =
      Number.isFinite(height) && height > 0
        ? height
        : Math.hypot(Number(transform[2]) || 0, Number(transform[3]) || 0) || 10
    const key = Math.round(y * 2) / 2
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = []
      buckets.set(key, bucket)
    }
    bucket.push({ x, y, size, s: str, end: x + estimateWidth(str, size, item.width) })
  }
  const rows: Row[] = []
  for (const bucket of buckets.values()) {
    bucket.sort((a, b) => a.x - b.x)
    let current: Row | null = null
    for (const piece of bucket) {
      // 同一行内文本项间距很小；双栏之间的栏间距更大，据此把左右栏拆成不同行
      if (current && piece.x - current.end <= Math.max(4, current.size * 1.3)) {
        current.parts.push(piece)
        current.end = Math.max(current.end, piece.end)
        current.size = Math.max(current.size, piece.size)
      } else {
        if (current) rows.push(current)
        current = {
          y: piece.y,
          size: piece.size,
          parts: [piece],
          end: piece.end
        }
      }
    }
    if (current) rows.push(current)
  }
  // 同一 y 上可能有左右两栏，再按 y 降序排序；栏内阅读顺序在页面层处理
  rows.sort((a, b) => b.y - a.y)
  const lines: TextLine[] = []
  for (const row of rows) {
    row.parts.sort((a, b) => a.x - b.x)
    let text = ''
    for (const part of row.parts) {
      if (!text) {
        text = part.s
        continue
      }
      const prev = text[text.length - 1]
      const next = part.s[0]
      // 中文之间直接拼接；英文单词/数字之间保留一个空格
      const asciiWord = /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)
      text += (asciiWord ? ' ' : '') + part.s
    }
    const normalized = text.replace(/\s+/g, ' ').trim()
    if (!normalized) continue
    lines.push({
      text: normalized,
      x: row.parts[0].x,
      end: row.end,
      y: row.y,
      size: row.size
    })
  }
  return lines
}

/** 非大字号编号候选的标题特征过滤：必须以中文或大写字母开头，排除常见正文起句。 */
function looksLikeSectionTitle(rest: string): boolean {
  if (!rest || rest.length > 30) return false
  if (!/^[\u4e00-\u9fffA-Z]/.test(rest)) return false
  if (/^[的了是在和与及中为可能将把被从向于以而或但并等所示种株个些]/.test(rest)) return false
  if (/[[\]*=<>{}|\\]/.test(rest)) return false
  if (/[。；;，,：:]/.test(rest)) return false
  return true
}

/** 判断一行是否为章节标题，返回标签、层级与编号（用于同页排序）。 */
function parseHeadingLine(
  line: TextLine,
  bodySize: number
): { label: string; level: number; order?: number[] } | null {
  const text = line.text
  if (!text || text.length > 48) return null
  if (/^(图|表|Fig\.?\s*\d|Table\s*\d|DOI|https?:|www\.|©|\(|（|\[)/i.test(text)) return null
  if (/[。；;，,]/.test(text)) return null
  if (line.size < bodySize - 0.6) return null
  const big = line.size >= bodySize + 0.4

  // 数字编号：1 引言 / 1.2 方法 / 2.2.1 小节 / 1材料与方法
  const numbered = /^(\d+(?:\s*\.\s*\d+)*)\.?\s*([^\d\s）).,，。:：].*)$/.exec(text)
  if (numbered) {
    const rest = numbered[2].trim()
    if (!rest) return null
    const after = text.slice(numbered[1].length).trimStart()
    // 排除「1）」「1.」「1、」「(1)」「[1]」等列表/参考文献编号
    if (/^[）)、\]\[（(*-]/.test(after)) return null
    const parts = numbered[1]
      .split('.')
      .map((part) => part.trim())
      .filter(Boolean)
    if (parts.length === 0 || parts.length > 3) return null
    const level = parts.length - 1
    // 与正文同字号的编号行：只接受带点层级（1.1 起）且像标题的行，避免把以数字开头的正文句子当标题
    if (!big && !(level >= 1 && looksLikeSectionTitle(rest))) return null
    const order = parts.map((part) => Number(part))
    if (order.some((value) => !Number.isFinite(value))) return null
    return { label: `${parts.join('.')} ${rest}`, level, order }
  }

  // 罗马数字 / 全大写英文标题（IEEE 等：I. INTRODUCTION）
  if (/^([IVXLC]+)\.\s+([A-Z][A-Z\s\-/&,]{2,40})$/.test(text)) {
    return { label: text, level: 0 }
  }

  // 常见无编号章节标题（摘要 / 引言 / 结论 / 参考文献 等）
  if (CANONICAL_HEADINGS.test(text.replace(/[:：]$/, '').trim())) {
    return { label: text, level: 0 }
  }
  return null
}

function compareOrder(a: number[], b: number[]): number {
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}

/** 无内置书签时，从正文标题自动生成目录。 */
export async function extractTextOutline(pdf: PdfDocument): Promise<ReadingSegment[]> {
  const doc = pdf as unknown as RawDoc
  if (typeof doc.getPage !== 'function' || doc.numPages <= 0) return []
  type PageData = { lines: TextLine[]; width: number }
  const pages: PageData[] = []
  const sizeWeights = new Map<number, number>()

  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n)
    const viewport = page.getViewport({ scale: 1 })
    const content = await page.getTextContent()
    const lines = buildTextLines(Array.isArray(content?.items) ? content.items : [])
    pages.push({ lines, width: viewport.width || 600 })
    for (const line of lines) {
      const key = Math.round(line.size * 2) / 2
      sizeWeights.set(key, (sizeWeights.get(key) ?? 0) + line.text.length)
    }
  }

  // 正文字号：按字符数加权的众数
  let bodySize = 10
  let bestWeight = 0
  for (const [size, weight] of sizeWeights) {
    if (weight > bestWeight) {
      bestWeight = weight
      bodySize = size
    }
  }

  const entries: Array<OutlineEntry & { column: number; y: number }> = []
  const seen = new Set<string>()
  for (let n = 1; n <= pages.length; n += 1) {
    const { lines, width } = pages[n - 1]
    const mid = width / 2
    const found: Array<OutlineEntry & { column: number; y: number }> = []
    // 已被合并进上一行标题的续行，不再单独识别
    const merged = new Set<TextLine>()
    for (const line of lines) {
      if (merged.has(line)) continue
      const heading = parseHeadingLine(line, bodySize)
      if (!heading) continue
      const spanning = line.x < mid - 20 && line.end > mid + 20
      const column = spanning ? -1 : line.x >= mid ? 1 : 0
      let label = heading.label
      // 大字号标题因栏宽换行时，把紧邻的同字号短行（非新标题/非图表题）接回标题
      if (line.size >= bodySize + 0.4) {
        let last = line
        for (let step = 0; step < 2; step += 1) {
          const continuation = lines.find((cand) => {
            if (cand === last || merged.has(cand)) return false
            if (Math.abs(cand.size - line.size) > 0.35) return false
            const dy = last.y - cand.y
            if (dy < line.size * 0.6 || dy > line.size * 1.9) return false
            if (Math.abs(cand.x - line.x) > line.size * 2.2) return false
            if (/^(图|表|Fig\.?\s*\d|Table\s*\d|DOI|https?:|www\.|©|\(|（|\[)/i.test(cand.text)) {
              return false
            }
            if (/[。；;，,：:]$/.test(cand.text) || cand.text.length > 30) return false
            return parseHeadingLine(cand, bodySize) === null
          })
          if (!continuation) break
          merged.add(continuation)
          const prevChar = label[label.length - 1] ?? ''
          const nextChar = continuation.text[0] ?? ''
          const needSpace = /[A-Za-z0-9]/.test(prevChar) && /[A-Za-z0-9]/.test(nextChar)
          label += (needSpace ? ' ' : '') + continuation.text
          last = continuation
        }
      }
      const dedupe = `${n}@${label}`
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      found.push({ ...heading, label, page: n, column, y: line.y })
    }
    // 阅读顺序：通栏标题在前，其次左栏→右栏，各栏内自上而下
    found.sort((a, b) => a.column - b.column || b.y - a.y)
    // 同页编号标题按编号数值重排（修正分栏/文本流顺序导致的 1.2.4 在 1.2.5 之后）
    const numberedSlots: number[] = []
    const numberedItems: typeof found = []
    found.forEach((item, index) => {
      if (item.order) {
        numberedSlots.push(index)
        numberedItems.push(item)
      }
    })
    numberedItems.sort((a, b) => compareOrder(a.order ?? [], b.order ?? []))
    numberedSlots.forEach((slot, index) => {
      found[slot] = numberedItems[index]
    })
    for (const item of found) entries.push(item)
  }

  return entriesToSegments(entries.slice(0, 150), doc.numPages, true)
}

function entriesToSegments(
  entries: OutlineEntry[],
  pageCount: number,
  generated: boolean
): ReadingSegment[] {
  const total = Math.max(1, pageCount)
  return entries.map((entry, index) => {
    let endPage = total
    for (let next = index + 1; next < entries.length; next += 1) {
      if (entries[next].page > entry.page) {
        endPage = entries[next].page - 1
        break
      }
    }
    return {
      key: `${generated ? 'auto' : 'outline'}-${index}-${entry.page}-${entry.label}`,
      label: entry.label,
      startPage: Math.max(1, Math.min(total, entry.page)),
      endPage: Math.max(entry.page, Math.min(total, endPage)),
      fromOutline: !generated,
      level: entry.level,
      generated: generated || undefined
    }
  })
}

/** 统一入口：优先内置书签，没有书签时回退到正文标题自动识别。 */
export async function extractPdfOutline(pdf: PdfDocument): Promise<ReadingSegment[]> {
  try {
    const embedded = await extractEmbeddedOutline(pdf)
    if (embedded.length > 0) return embedded
  } catch (error) {
    console.warn('[CiteWeave Reader] 读取 PDF 书签失败，尝试从正文标题识别目录', error)
  }
  try {
    return await extractTextOutline(pdf)
  } catch (error) {
    console.warn('[CiteWeave Reader] 自动识别目录失败', error)
    return []
  }
}
