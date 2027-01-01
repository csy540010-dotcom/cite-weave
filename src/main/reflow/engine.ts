/**
 * 桌面端本地重排引擎：把 PDF 的文字层还原成适合手机阅读的连续文字流。
 *
 * 纯规则/启发式实现，不依赖大模型、不联网、不产生费用：
 * 1. pdf.js 抽取每页文本项（坐标 / 字号）；
 * 2. 按基线聚成行，再按水平间距切成段（区分左右栏）；
 * 3. 页内识别双栏，按「通栏分隔 → 左栏 → 右栏」还原阅读顺序；
 * 4. 依据字号、编号、缩进、行尾长度等归并标题 / 段落 / 公式 / 列表 / 图表题注；
 * 5. 输出 ReflowResult（块级结构，带页码，供安卓重排与对照模式使用）。
 */
import type { ReflowBlock, ReflowBlockType, ReflowFigure, ReflowResult } from '../../shared/reflowTypes'
import { detectPageFigures } from './figures.ts'
import { formulaLinesToLatex, latexToHtml } from './latex.ts'

export const LOCAL_ENGINE_VERSION = 'local-layout-v3'

type PdfTextItem = {
  str?: string
  transform?: number[]
  width?: number
  height?: number
}

type RawItem = {
  x: number
  y: number
  w: number
  h: number
  size: number
  text: string
}

type Seg = {
  page: number
  pageW: number
  pageH: number
  x0: number
  x1: number
  y: number
  size: number
  text: string
  side: 0 | 1
  full: boolean
  /** 图表块（内嵌图片） */
  figure?: ReflowFigure
  /** 图表题注文本 */
  caption?: string
  /** 该文字行已匹配为某个图表的题注，不再单独成块 */
  captionOwner?: boolean
}

export type ReflowEngineOptions = {
  data: Uint8Array
  fileHash: string
  fileName?: string
  title?: string
  /** pdfjs-dist 所在目录（Electron 下传 app.getAppPath()/node_modules/pdfjs-dist） */
  assetsDir: string
  onProgress?: (done: number, total: number) => void
}

const CJK = /[\u3400-\u9fff\uf900-\ufaff]/
const MATH_CHARS = /[=+\-−×÷±∑∫∏√≤≥≈≠∞∂∇αβγδεζηθικλμνξπρστυφχψωΓΔΘΛΞΠΣΦΨΩ^_<>]/
const SENTENCE_END = /[.!?。！？:：]$/
const HEADING_NUM = /^(\d{1,2}(?:\.\d{1,2}){0,3})\.?\s+(\S.*)$/
const HEADING_CN = /^(摘\s*要|关\s*键\s*词|Abstract|Key\s*words?)\s*[：:]?$/i
const HEADING_CN_SECTION =
  /^(引\s*言|前\s*言|结\s*论|参\s*考\s*文\s*献|References|致\s*谢|附\s*录)(\s*[（(][^）)]{1,24}[）)])?\s*$/i
const HEADING_CN_NUM = /^[一二三四五六七八九十]+[、.．]\s*\S.{0,28}$/
/** 正文里常见的英文停用词：出现即说明这行是解释性文字，不是公式 */
const PROSE_WORDS =
  /\b(the|and|is|are|was|were|be|been|being|for|of|in|on|at|to|with|as|by|from|or|an|that|this|these|those|has|have|had|not|but|its|their|which|than|then|when|where|while|into|over|under|between|can|may|use|used|using|shown|figure|table|see|also|such|more|most|other|only|very|here|there|however|therefore|thus)\b/i
const CAPTION_RE = /^(fig(?:ure)?\.?\s*\d+|table\s*[ivxlcdm\d]+|图\s*\d+|表\s*\d+)/i
const LIST_RE = /^([•·▪◦●○\-–—*]\s+|\(?\d{1,2}[.)]\s+|\(?[a-z][.)]\s+|[①-⑩]\s*)/

function isCjkChar(ch: string): boolean {
  return CJK.test(ch)
}

function cleanText(text: string): string {
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[\u0000-\u0008\u000b-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/\s+([，。；：、！？）】》」』])/g, '$1')
    .replace(/([（【《「『])\s+/g, '$1')
    .trim()
}


function buildSegments(items: RawItem[], page: number, W: number, H: number): Seg[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x)
  const clusters: { y: number; size: number; items: RawItem[] }[] = []
  for (const it of sorted) {
    let target: (typeof clusters)[number] | undefined
    for (let i = clusters.length - 1; i >= Math.max(0, clusters.length - 8); i -= 1) {
      const ln = clusters[i]
      const tol = Math.max(2, Math.min(ln.size, it.size) * 0.4)
      if (Math.abs(ln.y - it.y) <= tol) {
        target = ln
        break
      }
    }
    if (target) {
      target.items.push(it)
      if (it.size > target.size) target.size = it.size
      target.y = (target.y * (target.items.length - 1) + it.y) / target.items.length
    } else {
      clusters.push({ y: it.y, size: it.size, items: [it] })
    }
  }

  const out: Seg[] = []
  for (const ln of clusters) {
    const its = [...ln.items].sort((a, b) => a.x - b.x)
    const groups: RawItem[][] = []
    let cur: RawItem[] = []
    let prevEnd = -Infinity
    for (const it of its) {
      if (cur.length) {
        const gap = it.x - prevEnd
        const ref = Math.max(ln.size, it.size)
        if (gap > Math.max(ref * 1.7, 11)) {
          groups.push(cur)
          cur = []
          prevEnd = -Infinity
        }
      }
      cur.push(it)
      prevEnd = prevEnd === -Infinity ? it.x + it.w : Math.max(prevEnd, it.x + it.w)
    }
    if (cur.length) groups.push(cur)

    for (const group of groups) {
      let text = ''
      let lastEnd = -Infinity
      let lastSize = 0
      let maxSize = 0
      let x0 = Infinity
      let x1 = -Infinity
      for (const it of group) {
        const raw = it.text
        if (text) {
          const gap = it.x - lastEnd
          const needSpace = gap > Math.max(it.size, lastSize) * 0.22
          const lastChar = text[text.length - 1]
          const nextChar = raw[0] ?? ''
          const cjkPair = isCjkChar(lastChar) && isCjkChar(nextChar)
          const beforePunct = /[，。；：、！？）】》」』,.;:!?)\]}]/.test(nextChar)
          if (needSpace && !cjkPair && !beforePunct) text += ' '
        }
        text += raw
        lastEnd = lastEnd === -Infinity ? it.x + it.w : Math.max(lastEnd, it.x + it.w)
        lastSize = it.size
        maxSize = Math.max(maxSize, it.size)
        x0 = Math.min(x0, it.x)
        x1 = Math.max(x1, it.x + it.w)
      }
      const cleaned = cleanText(text)
      if (!cleaned) continue
      out.push({
        page,
        pageW: W,
        pageH: H,
        x0,
        x1,
        y: ln.y,
        size: maxSize || ln.size,
        text: cleaned,
        side: 0,
        full: false
      })
    }
  }
  return out
}

function dropPageFurniture(pages: Seg[][], pageCount: number): Seg[][] {
  const repeated = new Map<string, number>()
  const keyOf = (text: string): string => text.replace(/\d+/g, '#').replace(/\s+/g, '')
  for (const segs of pages) {
    const seen = new Set<string>()
    for (const seg of segs) {
      if (seg.figure) continue
      const margin = seg.y < seg.pageH * 0.085 || seg.y > seg.pageH * 0.915
      if (!margin) continue
      const key = keyOf(seg.text)
      if (!seen.has(key)) {
        seen.add(key)
        repeated.set(key, (repeated.get(key) ?? 0) + 1)
      }
    }
  }
  return pages.map((segs) =>
    segs.filter((seg) => {
      if (seg.figure) return true
      const margin = seg.y < seg.pageH * 0.075 || seg.y > seg.pageH * 0.925
      if (!margin) return true
      const compact = seg.text.replace(/\s+/g, '')
      if (/^(?:[-–—]?\s*\d{1,4}\s*[-–—]?|[ivxlcdm]{1,6})$/i.test(compact)) return false
      const key = keyOf(seg.text)
      const count = repeated.get(key) ?? 0
      if (pageCount >= 2 && count >= Math.max(2, Math.ceil(pageCount * 0.35))) return false
      return true
    })
  )
}

function orderPage(segs: Seg[], W: number): Seg[] {
  const mid = W / 2
  const left = segs.filter((l) => l.x0 < mid - 4 && l.x1 <= mid + W * 0.04)
  const right = segs.filter((l) => l.x0 >= mid - W * 0.05)
  const twoCol =
    left.length >= 4 &&
    right.length >= 4 &&
    left.filter((l) => l.x1 > mid - W * 0.16).length >= 2 &&
    right.filter((l) => l.x1 > mid + W * 0.1).length >= 2
  if (!twoCol) {
    return [...segs].sort((a, b) => a.y - b.y || a.x0 - b.x0)
  }
  const events = [...segs].sort((a, b) => a.y - b.y || a.x0 - b.x0)
  for (const seg of events) {
    seg.full = seg.x0 < mid - W * 0.1 && seg.x1 > mid + W * 0.1
  }
  const out: Seg[] = []
  let band: Seg[] = []
  const flushBand = (): void => {
    if (!band.length) return
    const l = band
      .filter((s) => (s.x0 + s.x1) / 2 < mid)
      .sort((a, b) => a.y - b.y || a.x0 - b.x0)
    const r = band
      .filter((s) => (s.x0 + s.x1) / 2 >= mid)
      .sort((a, b) => a.y - b.y || a.x0 - b.x0)
    for (const s of l) s.side = 0
    for (const s of r) s.side = 1
    out.push(...l, ...r)
    band = []
  }
  for (const seg of events) {
    if (seg.full) {
      flushBand()
      seg.side = 0
      out.push(seg)
    } else {
      band.push(seg)
    }
  }
  flushBand()
  return out
}

type LineKind = { type: ReflowBlockType; level?: number; isTitle?: boolean }

/** 独立成行的脚注上标 / 引用编号 / TOC 页码等装饰性碎片：不单独成块，也不打断段落合并。 */
function isDecorativeSeg(seg: Seg, bodySize: number): boolean {
  if (seg.figure || seg.captionOwner) return false
  const text = seg.text.trim()
  if (!text) return false
  if (/^\d{1,6}$/.test(text)) return true
  if (/^[\d\s,，*∗†‡§¶+]+$/.test(text) && text.length <= 12) return true
  if (/^\[[\d\s,，\-–—]+\]$/.test(text)) return true
  if (/^[(（]\d{1,3}[a-z]?[)）]$/.test(text)) return true
  if (
    seg.size < bodySize * 0.86 &&
    text.length <= 12 &&
    /^[\d\s\[\]()（）\-–—,.;:*∗†‡§¶+a-zA-Z]{1,12}$/.test(text)
  ) {
    return true
  }
  return false
}

/** 数学碎片（单字母变量、∑/max 片段等）不能当标题。 */
function looksLikeMathFragment(text: string): boolean {
  if (/[\u3400-\u9fff]/.test(text)) return false
  if (/[∑∫∏√∂∇≤≥≈≠∞=+\-−×÷±^_]/.test(text)) return true
  if (/^[)\]）】.,;:、]/.test(text)) return true
  const latinWords = text.match(/[A-Za-z]{3,}/g) ?? []
  if (/^[IVXLCDM]+(?:\s*\/\s*[IVXLCDM]+)*$/.test(text.trim())) return true
  const hasVowelWord = latinWords.some((word) => /[aeiouyAEIOUY]/.test(word))
  return !hasVowelWord
}

function classifyLine(seg: Seg, bodySize: number, pageNo: number): LineKind {
  const text = seg.text.trim()
  const len = text.length
  const ratio = seg.size / bodySize

  // 首页大字号标题
  if (pageNo === 1 && seg.y < seg.pageH * 0.45 && ratio >= 1.35 && len <= 180) {
    return { type: 'heading', level: 1, isTitle: true }
  }
  // 图表题注
  if (CAPTION_RE.test(text) && len <= 320) return { type: 'caption' }
  // 公式：数学符号密度高；带解释性中文、英文停用词或句子标点的行一律当正文
  const cjkCount = (text.match(/[\u3400-\u9fff\uf900-\ufaff]/g) ?? []).length
  const mathCount = (text.match(new RegExp(MATH_CHARS.source, 'g')) ?? []).length
  const alnum = (text.match(/[A-Za-z0-9\u3400-\u9fff]/g) ?? []).length
  const wordCount = (text.match(/[A-Za-z]{3,}/g) ?? []).length
  const mathRatio = mathCount / Math.max(1, alnum + mathCount)
  const hasEquation = /[=≈≤≥≠]/.test(text)
  if (
    len <= 100 &&
    cjkCount <= 2 &&
    wordCount <= 2 &&
    !PROSE_WORDS.test(text) &&
    ((hasEquation && mathCount >= 1 && mathRatio >= 0.18) ||
      (mathCount >= 3 && mathRatio >= 0.3 && wordCount <= 2) ||
      (mathCount >= 2 && mathRatio >= 0.24 && wordCount <= 1 && len <= 60))
  ) {
    return { type: 'formula' }
  }
  // 章节编号标题（正文里以数字开头的叙述句带逗号/句号，不算标题）
  const numMatch = text.match(HEADING_NUM)
  if (numMatch && len <= 90 && !/[。.!?]$/.test(text) && !/[，,；;]/.test(text)) {
    const dots = (numMatch[1].match(/\./g) ?? []).length
    const titleCase = /^[A-Z\u4e00-\u9fff]/.test(numMatch[2])
    if ((ratio >= 1.02 && !looksLikeMathFragment(text)) || (titleCase && dots <= 2 && len <= 48)) {
      return { type: 'heading', level: Math.min(3, dots + 1) }
    }
  }
  // 摘要 / 关键词 / 引言 / 参考文献 等短标题（「摘要：正文……」这类整段不算标题）
  if (
    (HEADING_CN.test(text) && len <= 16) ||
    (HEADING_CN_SECTION.test(text) && len <= 44) ||
    (HEADING_CN_NUM.test(text) && len <= 40 && !/[，,。；;]/.test(text))
  ) {
    return { type: 'heading', level: 1 }
  }
  // 字号明显大于正文的短行（以句号/逗号收尾的、居中的声明/版权块、公式碎片都不算标题）
  const center = (seg.x0 + seg.x1) / 2
  const centered = Math.abs(center - seg.pageW / 2) < seg.pageW * 0.045 && seg.x0 > seg.pageW * 0.1
  if (
    ratio >= 1.14 &&
    len <= 120 &&
    !/[.。;；,，]$/.test(text) &&
    !centered &&
    !looksLikeMathFragment(text)
  ) {
    return { type: 'heading', level: ratio >= 1.4 ? 1 : 2 }
  }
  // 全大写短行（至少含一个带元音的完整单词，避免把「A A I I」这类字母碎片当标题）
  if (
    /^[A-Z][A-Z\s\d\-:&/]{3,60}$/.test(text) &&
    len <= 60 &&
    looksLikeMathFragment(text) === false &&
    (text.match(/[A-Za-z]{3,}/g) ?? []).some((word) => /[AEIOUY]/.test(word))
  ) {
    return { type: 'heading', level: 2 }
  }
  // 列表项
  if (LIST_RE.test(text) && len >= 2) return { type: 'list' }
  return { type: 'paragraph' }
}

function joinText(prev: string, next: string): string {
  if (!prev) return next
  if (!next) return prev
  if (/[-‐‑–—]$/.test(prev)) {
    const head = prev.replace(/[-‐‑–—]+$/, '')
    return head + next
  }
  const lastChar = prev[prev.length - 1]
  const nextChar = next[0]
  if (isCjkChar(lastChar) || isCjkChar(nextChar)) return prev + next
  return prev + ' ' + next
}

function stripListMarker(text: string): string {
  return text.replace(LIST_RE, '').trim() || text
}

export async function reflowPdf(options: ReflowEngineOptions): Promise<ReflowResult> {
  const pdfjs = (await import('pdfjs-dist/legacy/build/pdf.mjs')) as typeof import('pdfjs-dist/legacy/build/pdf.mjs')
  const { createCanvas } = await import('@napi-rs/canvas')
  const assets = options.assetsDir
  const task = pdfjs.getDocument({
    data: new Uint8Array(options.data),
    useSystemFonts: true,
    disableFontFace: true,
    cMapUrl: assets.replace(/[\\/]+$/, '') + '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assets.replace(/[\\/]+$/, '') + '/standard_fonts/'
  })
  const doc = await task.promise
  try {
    const pageCount = doc.numPages
    let metadataTitle = ''
    try {
      const meta = await doc.getMetadata()
      const info = meta.info as Record<string, unknown> | undefined
      const rawTitle = typeof info?.Title === 'string' ? info.Title : ''
      if (rawTitle && rawTitle.length <= 300 && !/^(untitled|microsoft word|document\d*)$/i.test(rawTitle.trim())) {
        metadataTitle = rawTitle.trim()
      }
    } catch {
      // 元数据缺失不影响重排
    }

    const pages: Seg[][] = []
    for (let pageNo = 1; pageNo <= pageCount; pageNo += 1) {
      const page = await doc.getPage(pageNo)
      const viewport = page.getViewport({ scale: 1 })
      const W = viewport.width
      const H = viewport.height
      const content = await page.getTextContent().catch(() => ({ items: [] as unknown[] }))
      const items: RawItem[] = []
      for (const raw of content.items as PdfTextItem[]) {
        if (typeof raw.str !== 'string' || !raw.str.trim()) continue
        const tr = raw.transform ?? [10, 0, 0, 10, 0, 0]
        // 跳过旋转文字（arXiv 侧边印章、水印等竖排/斜排文字）
        if (Math.abs(tr[1] ?? 0) > 0.6 || Math.abs(tr[2] ?? 0) > 0.6) continue
        const size = Math.hypot(tr[2] ?? 0, tr[3] ?? 0) || raw.height || 10
        const [vx, vy] = viewport.convertToViewportPoint(tr[4] ?? 0, tr[5] ?? 0)
        const text = raw.str.replace(/\u00a0/g, ' ')
        const w = raw.width && raw.width > 0 ? raw.width : Math.max(size * 0.5, text.length * size * 0.5)
        items.push({ x: vx, y: vy, w, h: raw.height || size, size, text })
      }
      const segs = buildSegments(items, pageNo, W, H)
      // 图表检测：遮掉文字行后找图形区域并裁剪渲染（失败不影响文字重排）
      try {
        const figures = await detectPageFigures({
          page,
          W,
          H,
          textBoxes: segs.map((seg) => ({ x0: seg.x0, x1: seg.x1, y: seg.y, size: seg.size })),
          createCanvas: (w, h) => createCanvas(w, h),
          log: process.env.REFLOW_DEBUG ? (message) => console.log(message) : undefined
        })
        for (const fig of figures) {
          // 首页顶部的期刊 logo / 横幅不算图表
          if (pageNo === 1 && fig.region.y1 < H * 0.2 && fig.region.y1 - fig.region.y0 < H * 0.14) continue
          let best: Seg | undefined
          let bestDist = Infinity
          for (const seg of segs) {
            if (seg.captionOwner || !CAPTION_RE.test(seg.text) || seg.text.length > 320) continue
            const overlap = Math.min(seg.x1, fig.region.x1) - Math.max(seg.x0, fig.region.x0)
            if (overlap < 8) continue
            const below = seg.y - fig.region.y1
            const above = fig.region.y0 - seg.y
            let dist = Infinity
            if (below >= -4 && below <= 64) dist = Math.max(0, below)
            else if (above >= 0 && above <= 56) dist = above + 20
            if (dist < bestDist) {
              best = seg
              bestDist = dist
            }
          }
          const caption = best ? best.text.trim() : ''
          if (best) best.captionOwner = true
          segs.push({
            page: pageNo,
            pageW: W,
            pageH: H,
            x0: fig.region.x0,
            x1: fig.region.x1,
            y: fig.region.y0 + 1,
            size: best?.size ?? 10,
            text: caption || '\u2063',
            side: 0,
            full: false,
            figure: fig.image,
            caption
          })
        }
      } catch (error) {
        if (process.env.REFLOW_DEBUG) console.log('[reflow] figure detect failed', error)
      }
      pages.push(segs)
      page.cleanup()
      options.onProgress?.(pageNo, pageCount)
    }

    const cleaned = dropPageFurniture(pages, pageCount)

    // 正文字号：按字符数加权的众数
    const sizeHist = new Map<number, number>()
    for (const segs of cleaned) {
      for (const seg of segs) {
        const key = Math.round(seg.size * 2) / 2
        sizeHist.set(key, (sizeHist.get(key) ?? 0) + seg.text.length)
      }
    }
    let bodySize = 10
    let bestWeight = -1
    for (const [size, weight] of sizeHist) {
      if (weight > bestWeight) {
        bestWeight = weight
        bodySize = size
      }
    }
    if (!bestWeight || bodySize <= 0) bodySize = 10
    if (process.env.REFLOW_DEBUG) console.log('[reflow] bodySize', bodySize, 'hist', [...sizeHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5))

    // 去掉独立成行的脚注上标 / 引用编号 / TOC 页码，避免打断段落
    const visiblePages = cleaned.map((segs) => segs.filter((seg) => !isDecorativeSeg(seg, bodySize)))

    const blocks: ReflowBlock[] = []
    let titleText = ''
    type Draft = {
      type: ReflowBlockType
      text: string
      items: string[]
      ordered: boolean
      page: number
      pageEnd: number
      level?: number
      isTitle?: boolean
      lastSeg?: Seg
      maxRight?: number
    }
    let cur: Draft | null = null
    let seq = 0
    /** 首页目录页（CONTENTS）：页码数字已被剔除，剩下的目录条目标题不再重复输出 */
    let tocPage: number | null = null

    const flush = (): void => {
      if (!cur) return
      const text = cur.text.trim()
      if (cur.type === 'list') {
        if (cur.items.length) {
          seq += 1
          blocks.push({
            id: `b${seq}`,
            type: 'list',
            text: cur.items.join('\n'),
            items: cur.items,
            ordered: cur.ordered,
            page: cur.page,
            pageEnd: cur.pageEnd
          })
        }
      } else if (text) {
        seq += 1
        const block: ReflowBlock = {
          id: `b${seq}`,
          type: cur.type,
          text,
          page: cur.page,
          pageEnd: cur.pageEnd
        }
        if (cur.type === 'heading') block.level = cur.level ?? 1
        if (cur.type === 'formula') {
          const latex = formulaLinesToLatex(text)
          if (latex) {
            block.latex = latex
            const html = latexToHtml(latex)
            if (html) block.formulaHtml = html
          }
        }
        blocks.push(block)
      }
      cur = null
    }

    for (const segs of visiblePages) {
      const ordered = orderPage(segs, segs[0]?.pageW ?? 595)
      for (const seg of ordered) {
        if (seg.captionOwner) continue
        if (seg.figure) {
          flush()
          seq += 1
          blocks.push({
            id: `b${seq}`,
            type: 'figure',
            text: seg.caption ?? '',
            page: seg.page,
            pageEnd: seg.page,
            figure: seg.figure
          })
          continue
        }
        const text = seg.text.trim()
        if (!text) continue
        // 丢掉单独的脚注符号 / 标点碎片
        if (text.length <= 2 && /^[\s*∗†‡§¶,.;:!?'"“”‘’()\[\]{}<>|\\/–—-]+$/.test(text)) continue
        const kind = classifyLine(seg, bodySize, seg.page)

        if (kind.type === 'heading') {
          if (/^(contents|目\s*录)$/i.test(text) && seg.page === 1) {
            tocPage = seg.page
          } else if (tocPage === seg.page) {
            // 目录条目跳过；遇到正文段落后由段落分支解除
            continue
          }
          // 连续的同级标题行合并（多行标题）
          if (
            cur &&
            cur.type === 'heading' &&
            cur.level === kind.level &&
            cur.pageEnd === seg.page &&
            seg.y - (cur.lastSeg?.y ?? 0) <= seg.size * 2.4 &&
            seg.size >= bodySize * 1.14
          ) {
            cur.text = joinText(cur.text, text)
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            continue
          }
          flush()
          cur = {
            type: 'heading',
            text,
            items: [],
            ordered: false,
            page: seg.page,
            pageEnd: seg.page,
            level: kind.level,
            isTitle: kind.isTitle,
            lastSeg: seg,
            maxRight: seg.x1
          }
          if (kind.isTitle) titleText = joinText(titleText, text)
          continue
        }

        if (kind.type === 'caption') {
          if (cur && cur.type === 'caption' && seg.page - cur.pageEnd <= 1) {
            cur.text = joinText(cur.text, text)
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            continue
          }
          flush()
          cur = {
            type: 'caption',
            text,
            items: [],
            ordered: false,
            page: seg.page,
            pageEnd: seg.page,
            lastSeg: seg
          }
          continue
        }

        if (kind.type === 'formula') {
          if (cur && cur.type === 'formula' && cur.pageEnd === seg.page && seg.y - (cur.lastSeg?.y ?? 0) < seg.size * 2.2) {
            cur.text += '\n' + text
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            continue
          }
          flush()
          cur = {
            type: 'formula',
            text,
            items: [],
            ordered: false,
            page: seg.page,
            pageEnd: seg.page,
            lastSeg: seg
          }
          continue
        }

        if (kind.type === 'list') {
          const ordered = /^\(?\d{1,2}[.)]/.test(text)
          if (cur && cur.type === 'list' && cur.pageEnd === seg.page && cur.ordered === ordered) {
            cur.items.push(stripListMarker(text))
            cur.text = cur.items.join('\n')
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            continue
          }
          flush()
          cur = {
            type: 'list',
            text: stripListMarker(text),
            items: [stripListMarker(text)],
            ordered,
            page: seg.page,
            pageEnd: seg.page,
            lastSeg: seg
          }
          continue
        }

        // 正文段落
        if (cur && cur.type === 'paragraph' && cur.lastSeg) {
          const prev = cur.lastSeg
          const samePage = prev.page === seg.page
          const adjacentPage = seg.page === prev.page + 1
          // 首行缩进：相对上一行行首右移（而不是相对整栏左边界，避免把窄栏摘要误判成每行都缩进）
          const isCentered = (l: Seg): boolean =>
            Math.abs((l.x0 + l.x1) / 2 - l.pageW / 2) < l.pageW * 0.05 && l.x0 > l.pageW * 0.08
          const indented =
            !isCentered(seg) &&
            !isCentered(prev) &&
            seg.x0 - prev.x0 > Math.max(seg.size * 0.9, 8) &&
            seg.x0 > prev.x0 + 4
          const blockRight = Math.max(cur.maxRight ?? prev.x1, prev.x1)
          const prevShort = prev.x1 < blockRight - prev.size * 2.2
          const prevEndsSentence = SENTENCE_END.test(prev.text)
          const gap = seg.y - prev.y
          const sizeDiff = Math.abs(seg.size - prev.size) > 1.5
          let canJoin = (samePage || adjacentPage) && !sizeDiff && !indented
          if (canJoin && samePage && gap > Math.max(prev.size, seg.size) * 1.75) canJoin = false
          if (canJoin && prevShort) {
            // 短行 + 句末标点 = 段落结束；短行无标点但以逗号/连字符结尾则视为续行
            if (prevEndsSentence) canJoin = false
            else if (!/[,\-‐‑–—]$/.test(prev.text)) canJoin = false
          }
          if (canJoin && adjacentPage && prevEndsSentence && !/[,\-‐‑–—]$/.test(prev.text)) {
            // 跨页：上一页末行以句号结束，视为新段落
            canJoin = false
          }
          if (canJoin) {
            cur.text = joinText(cur.text, text)
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            cur.maxRight = Math.max(cur.maxRight ?? 0, seg.x1)
            continue
          }
        }
        flush()
        if (tocPage === seg.page && text.length > 60) tocPage = null
        cur = {
          type: 'paragraph',
          text,
          items: [],
          ordered: false,
          page: seg.page,
          pageEnd: seg.page,
          lastSeg: seg,
          maxRight: seg.x1
        }
      }
    }
    flush()

    const fallbackTitle =
      (options.title && options.title.trim()) ||
      metadataTitle ||
      (options.fileName ? options.fileName.replace(/\.[^.]+$/, '') : '') ||
      '未命名文档'
    const title = titleText.trim() || fallbackTitle
    const chars = blocks.reduce((sum, b) => sum + b.text.length, 0)
    const headings = blocks.filter((b) => b.type === 'heading').length
    const figures = blocks.filter((b) => b.type === 'figure').length
    const formulas = blocks.filter((b) => b.type === 'formula').length
    return {
      version: 1,
      engine: LOCAL_ENGINE_VERSION,
      fileHash: options.fileHash,
      title,
      pages: pageCount,
      createdAt: new Date().toISOString(),
      blocks,
      stats: { blocks: blocks.length, chars, headings, figures, formulas }
    }
  } finally {
    await task.destroy()
  }
}
