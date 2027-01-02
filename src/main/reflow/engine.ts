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
import type {
  ReflowBlock,
  ReflowBlockType,
  ReflowFigure,
  ReflowResult,
  ReflowSourceMeta
} from '../../shared/reflowTypes'
import { detectPageFigures, renderPageRegion, type FigureRegion } from './figures.ts'
import { latexCompiles, latexToHtml, textToLatex } from './latex.ts'

export const LOCAL_ENGINE_VERSION = 'local-layout-v5'

/** 富文本片段：普通文字 / 上标 / 下标（PDF 文本层里上下标是字号更小、基线偏移的独立项） */
type RichPiece = { text: string; script?: 'sup' | 'sub'; sep?: string }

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
  /** 带上下标信息的富文本片段（用于公式还原 LaTeX） */
  rich?: RichPiece[]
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
const CAPTION_RE = /^(fig(?:ure)?\.?\s*\d+|scheme\s*\d+|chart\s*\d+|table\s*[ivxlcdm\d]+|图\s*\d+|表\s*\d+)/i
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
    // 常见 PDF 文本层断字：全角标点后多余空格、中文间的斜杠空格、50% 这类数字被拆开、文献[ 16]
    .replace(/([，。；：、！？])\s+(?=[\u3400-\u9fff])/g, '$1')
    .replace(/([\u3400-\u9fff])\s+(?=[，。；：、！？])/g, '$1')
    .replace(/([\u3400-\u9fff])\s*\/\s*(?=[\u3400-\u9fff])/g, '$1/')
    .replace(/\[\s+(?=\d)/g, '[')
    .replace(/(\d)\s+\]/g, '$1]')
    .replace(/(\d)\s+(?=\d)/g, '$1')
    .replace(/(\d)\.\s+(?=\d)/g, '$1.')
    .trim()
}


function buildSegments(items: RawItem[], page: number, W: number, H: number): Seg[] {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x)
  const clusters: { y: number; size: number; items: RawItem[] }[] = []
  for (const it of sorted) {
    let target: (typeof clusters)[number] | undefined
    for (let i = clusters.length - 1; i >= Math.max(0, clusters.length - 8); i -= 1) {
      const ln = clusters[i]
      // 用两行平均字号的 0.34 倍做容差：同一行的上/下标（字号更小、基线偏移约 0.2~0.5 字号）会并入主行
      const tol = Math.max(2, (ln.size + it.size) * 0.34)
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
      // 主字号与该行的主基线：比主字号小、基线明显偏高/偏低的项判为上标/下标
      let mainSize = 0
      for (const it of group) mainSize = Math.max(mainSize, it.size)
      let baseWeight = 0
      let baseY = 0
      for (const it of group) {
        if (it.size >= mainSize * 0.86) {
          baseWeight += it.size
          baseY += it.y * it.size
        }
      }
      baseY = baseWeight > 0 ? baseY / baseWeight : group[0].y

      let text = ''
      let lastEnd = -Infinity
      let lastSize = 0
      let maxSize = 0
      let x0 = Infinity
      let x1 = -Infinity
      const pieces: RichPiece[] = []
      for (const it of group) {
        const raw = it.text
        let sep = ''
        if (text) {
          const gap = it.x - lastEnd
          const needSpace = gap > Math.max(it.size, lastSize) * 0.22
          const lastChar = text[text.length - 1]
          const nextChar = raw[0] ?? ''
          const cjkPair = isCjkChar(lastChar) && isCjkChar(nextChar)
          const beforePunct = /[，。；：、！？）】》」』,.;:!?)\]}]/.test(nextChar)
          if (needSpace && !cjkPair && !beforePunct) sep = ' '
        }
        text += sep + raw
        let script: RichPiece['script']
        if (mainSize > 0 && it.size <= mainSize * 0.86) {
          const dy = it.y - baseY
          if (dy < -mainSize * 0.18) script = 'sup'
          else if (dy > mainSize * 0.14) script = 'sub'
        }
        const tail = pieces[pieces.length - 1]
        if (tail && tail.script === script) tail.text += sep + raw
        else pieces.push({ text: raw, script, ...(sep ? { sep } : {}) })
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
        full: false,
        rich: pieces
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

function isTwoColumnPage(segs: Seg[], W: number): boolean {
  const mid = W / 2
  const left = segs.filter((l) => l.x0 < mid - 4 && l.x1 <= mid + W * 0.04)
  const right = segs.filter((l) => l.x0 >= mid - W * 0.05)
  return (
    left.length >= 4 &&
    right.length >= 4 &&
    left.filter((l) => l.x1 > mid - W * 0.16).length >= 2 &&
    right.filter((l) => l.x1 > mid + W * 0.1).length >= 2
  )
}

function orderPage(segs: Seg[], W: number): Seg[] {
  const mid = W / 2
  const twoCol = isTwoColumnPage(segs, W)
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

/** 富文本片段 → 带上下标标记的文字（^{上标} / _{下标}）；没有上下标时返回 null */
function richToMarkup(pieces: RichPiece[]): string | null {
  if (!pieces.some((piece) => piece.script)) return null
  let out = ''
  for (const piece of pieces) {
    if (!piece.text) continue
    const sep = piece.sep ?? ''
    if (piece.script === 'sup') out += `${sep}^{${piece.text}}`
    else if (piece.script === 'sub') out += `${sep}_{${piece.text}}`
    else out += sep + piece.text
  }
  return cleanText(out) || null
}

/** 该行带上下标标记的文字；普通行返回原文 */
function segMarkup(seg: Seg): string {
  return (seg.rich && richToMarkup(seg.rich)) || seg.text.trim()
}

function hasScriptMarkup(text: string | undefined): boolean {
  return Boolean(text && /\^\{|_\{/.test(text))
}

function stripListMarker(text: string): string {
  return text.replace(LIST_RE, '').trim() || text
}

/** 富文本片段（带上下标）→ LaTeX；等号后的括号编号单独留空排版 */
function richToLatex(pieces: RichPiece[]): string {
  let out = ''
  for (const piece of pieces) {
    let raw = piece.text
      .replace(/，/g, ',')
      .replace(/（/g, '(')
      .replace(/）/g, ')')
      .replace(/[。；;]+\s*$/, '')
      .replace(/[\u0000-\u001f]/g, '')
      .trim()
    if (!raw) continue
    const inner = textToLatex(raw)
    if (!inner) continue
    if (piece.script === 'sup') out += `^{${inner}}`
    else if (piece.script === 'sub') out += `_{${inner}}`
    else out += inner
  }
  let latex = out
    .replace(/\s+/g, ' ')
    .replace(/\s*([_^])\s*\{/g, '$1{')
    .replace(/\(\s+/g, '(')
    .trim()
  // 公式末尾的「（1）」是编号，和公式主体之间留出空隙
  const eqNo = latex.match(/\((\d{1,3}[a-z]?)\)$/)
  if (eqNo && eqNo.index !== undefined && eqNo.index > 4) {
    latex = `${latex.slice(0, eqNo.index).trimEnd()}\\qquad (${eqNo[1]})`
  }
  return latex
}

/**
 * 公式 LaTeX 可信度：上下标已按字号与基线偏移还原后，还要排除
 * 多行/分式残片、乱码（PDF 私有区字形 ㊣）、括号或花括号不配对、缺等号/关系符等情况。
 * 不可信时退回原页截图（formulaImage），保证与原 PDF 一致。
 */
function formulaLatexReliable(latex: string, raw: string): boolean {
  if (!latex || latex.length > 200) return false
  if (/[\uE000-\uF8FF\uFFFD\u32A3]|㊣|⌀/.test(raw) || /[\uE000-\uF8FF\uFFFD\u32A3]/.test(latex)) return false
  if (!/[=≈≤≥≠≜∝]/.test(latex)) return false
  if (/^[=≈≤≥≠+\-−×÷*/^_]/.test(latex) || /[=≈≤≥≠+\-−×÷*/^_]$/.test(latex)) return false
  // 上下标前缺少主体（如「L =_{N}」这类文本层错位）
  if (/(?:^|[\s=≈≤≥≠+\-−×÷(,])[\^_]/.test(latex)) return false
  if (/\\mathrm\{\s*\}/.test(latex)) return false
  let brace = 0
  for (const ch of latex) {
    if (ch === '{') brace += 1
    else if (ch === '}') {
      brace -= 1
      if (brace < 0) return false
    }
  }
  if (brace !== 0) return false
  const open = (latex.match(/\(/g) ?? []).length
  const close = (latex.match(/\)/g) ?? []).length
  if (open !== close) return false
  if (!/[A-Za-z0-9\u0370-\u03FF]/.test(latex)) return false
  return latexCompiles(latex)
}

/** 从任意文字里找 DOI（容忍文本层在数字/斜杠后插空格，去掉尾部标点） */
function extractDoi(raw: string): string | undefined {
  const compact = raw.replace(/\s+/g, '')
  const m = compact.match(/10\.\d{4,9}\/[A-Za-z0-9][A-Za-z0-9._;()/:+-]*/)
  if (!m) return undefined
  const doi = m[0].replace(/[.,;:)\]]+$/g, '')
  if (!/^10\.\d{4,9}\/[A-Za-z0-9]/.test(doi)) return undefined
  return doi
}

type InkPage = { data: Uint8ClampedArray; width: number; height: number; scale: number }

async function renderInkPage(
  rawPage: unknown,
  createCanvas: (w: number, h: number) => unknown,
  scale = 2
): Promise<InkPage | null> {
  const page = rawPage as {
    getViewport: (opts: { scale: number }) => { width: number; height: number }
    render: (opts: Record<string, unknown>) => { promise: Promise<void> }
  }
  const vp = page.getViewport({ scale })
  const width = Math.max(1, Math.ceil(vp.width))
  const height = Math.max(1, Math.ceil(vp.height))
  const canvas = createCanvas(width, height) as {
    getContext: (type: '2d') => {
      fillStyle: string
      fillRect: (x: number, y: number, w: number, h: number) => void
      getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray }
    }
  }
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  await page.render({ canvas, canvasContext: ctx, viewport: vp }).promise
  return { data: ctx.getImageData(0, 0, width, height).data, width, height, scale }
}

/**
 * 用页面墨迹行带定位公式区域：公式（含分式、上下标）在版面上自成一个紧凑的墨迹带，
 * 与上下正文行之间有空白；比仅凭文字坐标扩框更贴合原版面，不会把上下正文或相邻栏切进来。
 */
function formulaRegionFromInk(ink: InkPage, segs: Seg[], twoCol: boolean): FigureRegion | null {
  if (!segs.length) return null
  const pageW = segs[0].pageW
  const pageH = segs[0].pageH
  let maxSize = 0
  let baseTop = Infinity
  let baseBottom = -Infinity
  for (const s of segs) {
    maxSize = Math.max(maxSize, s.size || 10)
    baseTop = Math.min(baseTop, s.y)
    baseBottom = Math.max(baseBottom, s.y)
  }
  if (maxSize <= 0) maxSize = 10
  const mid = pageW / 2
  let colX0 = 0
  let colX1 = pageW
  if (twoCol) {
    if (segs.every((s) => s.x0 >= mid - pageW * 0.06)) colX0 = mid - 1
    else if (segs.every((s) => s.x1 <= mid + pageW * 0.06)) colX1 = mid + 1
  }
  const scale = ink.scale
  const px0 = Math.max(0, Math.floor(colX0 * scale))
  const px1 = Math.min(ink.width, Math.ceil(colX1 * scale))
  const sy0 = Math.max(0, Math.floor((baseTop - maxSize * 2.4) * scale))
  const sy1 = Math.min(ink.height, Math.ceil((baseBottom + maxSize * 2.4) * scale))
  if (px1 - px0 < 4 || sy1 - sy0 < 4) return null
  const stride = ink.width * 4
  const rows: Array<{ minX: number; maxX: number } | null> = []
  for (let y = sy0; y < sy1; y += 1) {
    let minX = px1
    let maxX = -1
    let count = 0
    const off = y * stride
    for (let x = px0; x < px1; x += 1) {
      const i = off + x * 4
      const lum = ink.data[i] * 0.299 + ink.data[i + 1] * 0.587 + ink.data[i + 2] * 0.114
      if (lum < 190) {
        count += 1
        if (x < minX) minX = x
        if (x > maxX) maxX = x
      }
    }
    rows.push(count >= 2 ? { minX, maxX } : null)
  }
  type Band = { y0: number; y1: number; minX: number; maxX: number }
  const bands: Band[] = []
  let cur: Band | null = null
  let gap = 0
  const maxGap = Math.max(2, Math.round(maxSize * 0.2 * scale))
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]
    if (r) {
      if (!cur) cur = { y0: i, y1: i, minX: r.minX, maxX: r.maxX }
      else {
        cur.y1 = i
        cur.minX = Math.min(cur.minX, r.minX)
        cur.maxX = Math.max(cur.maxX, r.maxX)
      }
      gap = 0
    } else if (cur) {
      gap += 1
      if (gap > maxGap) {
        bands.push(cur)
        cur = null
      }
    }
  }
  if (cur) bands.push(cur)
  if (!bands.length) return null
  const coreTop = (baseTop - maxSize * 0.95) * scale - sy0
  const coreBottom = (baseBottom + maxSize * 0.15) * scale - sy0
  const selected = bands.filter((band) => band.y1 >= coreTop && band.y0 <= coreBottom)
  if (!selected.length) {
    const midY = ((baseTop + baseBottom) / 2) * scale - sy0
    let best = bands[0]
    for (const band of bands) {
      if (Math.abs((band.y0 + band.y1) / 2 - midY) < Math.abs((best.y0 + best.y1) / 2 - midY)) best = band
    }
    selected.push(best)
  }
  let x0 = Infinity
  let x1 = -Infinity
  let y0 = Infinity
  let y1 = -Infinity
  for (const band of selected) {
    x0 = Math.min(x0, band.minX)
    x1 = Math.max(x1, band.maxX)
    y0 = Math.min(y0, band.y0)
    y1 = Math.max(y1, band.y1)
  }
  const padX = Math.max(2.5, maxSize * 0.25)
  const padY = Math.max(1.5, maxSize * 0.14)
  const rx0 = Math.max(colX0, x0 / scale - padX)
  const rx1 = Math.min(colX1, (x1 + 1) / scale + padX)
  const ry0 = Math.max(0, (y0 + sy0) / scale - padY)
  const ry1 = Math.min(pageH, (y1 + 1 + sy0) / scale + padY)
  if (rx1 - rx0 < 4 || ry1 - ry0 < 4) return null
  return { x0: rx0, y0: ry0, x1: rx1, y1: ry1 }
}

/** 没有位图时的兜底：按公式行坐标 + 紧邻的小字号文字行合成裁剪区域 */
function formulaRegionFallback(segs: Seg[], textBoxes: Array<{ x0: number; x1: number; y: number; size: number }>): FigureRegion | null {
  if (!segs.length) return null
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  let maxSize = 0
  let topBaseline = Infinity
  let bottomBaseline = -Infinity
  for (const seg of segs) {
    const size = seg.size || 10
    maxSize = Math.max(maxSize, size)
    x0 = Math.min(x0, seg.x0)
    x1 = Math.max(x1, seg.x1)
    topBaseline = Math.min(topBaseline, seg.y)
    bottomBaseline = Math.max(bottomBaseline, seg.y)
    y0 = Math.min(y0, seg.y - size * 1.0)
    y1 = Math.max(y1, seg.y + size * 0.3)
  }
  const nearTop = topBaseline - maxSize * 1.15
  const nearBottom = bottomBaseline + maxSize * 1.0
  for (const box of textBoxes) {
    const overlap = Math.min(x1, box.x1) - Math.max(x0, box.x0)
    if (overlap < Math.max(2, (x1 - x0) * 0.5)) continue
    if (box.y < nearTop || box.y > nearBottom) continue
    y0 = Math.min(y0, box.y - box.size * 1.02)
    y1 = Math.max(y1, box.y + box.size * 0.36)
  }
  const ref = segs[0]
  const padX = Math.max(3, maxSize * 0.35)
  const padY = Math.max(1, maxSize * 0.08)
  const rx0 = Math.max(0, x0 - padX)
  const ry0 = Math.max(0, y0 - padY)
  const rx1 = Math.min(ref.pageW, x1 + padX)
  const ry1 = Math.min(ref.pageH, y1 + padY)
  if (rx1 - rx0 < 4 || ry1 - ry0 < 4) return null
  return { x0: rx0, y0: ry0, x1: rx1, y1: ry1 }
}

/** 致谢 / 作者信息 / 作者简介 / 缩略词等非阅读段落：整节跳过（只保留参考文献） */
const NOISE_SECTION_RE =
  /^(?:AUTHOR\s+INFORMATION|AUTHOR\s+CONTRIBUTIONS?|Biographies?|Biography|ACKNOWLEDGMENTS?|ACKNOWLEDGEMENTS?|ABBREVIATIONS|Supporting\s+Information|ORCID|Corresponding\s+Author\b|作者贡献|致\s*谢|利益冲突|作者简介)/i
const REFERENCES_RE = /^(?:(?:REFERENCES?|Bibliography|LITERATURE\s+CITED)(?![A-Za-z])|参\s*考\s*文\s*献)/i

/** 只适合放详情页的元信息行：刊名卷期、版权、DOI、收稿日期、基金、文章编号等 */
function isMetaLine(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 200) return false
  if (/^pubs\.[a-z]+\.org\//i.test(t)) return true
  if (/^第\s*\d+\s*卷(\s*第?\s*\d+\s*期)?$/.test(t)) return true
  if (/^Vol\.?\s*\d+\b.*\bNo\.?\s*\d+\b/i.test(t)) return true
  if (/^(?:ACTA|ISSN|ISBN)\b/.test(t)) return true
  if (/^(?:兵工|兵工学报|学报|Journal of)\b.*\d{4}/i.test(t) && t.length <= 60) return true
  if (/^\d{4}\s*年\s*\d{1,2}\s*月$/.test(t)) return true
  if (/^DOI\s*[:：]/i.test(t) && t.length <= 90) return true
  if (/^©\s*\d{4}/.test(t) || (/©\s*\d{4}/.test(t) && /(Society|Reserved|Rights|Wiley|Elsevier|Springer)/i.test(t) && t.length <= 80)) return true
  if (/^(?:文献标志码|文章编号|中图分类号|收稿日期|修回日期|基金项目|作者简介|通信作者|引用格式|开放科学|OSID)\s*[:：]?/i.test(t)) return true
  if (/^(?:(?:Received|Published|Accepted|Revised|Available online|Published online)\s*[:：]?\s*[A-Z][a-z]{2,8}\.?\s+\d{1,2},\s*\d{4}\s*)+$/i.test(t)) return true
  if (/^[\w.+-]+@[\w.-]+\.\w+$/.test(t)) return true
  return false
}

/** 作者单位 / 机构行 */
function isAffiliationLine(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 200) return false
  if (/^[（(]\s*\d+\s*[.、)）]/.test(t)) return true
  if (/[。！？!?]/.test(t)) return false
  if (
    /(?:大学|学院|研究所|研究院|实验室|公司|University|Institute|Laboratory|College|Academy|Department|School of|Center|Centre)/.test(t) &&
    t.length <= 150
  ) {
    return true
  }
  return false
}

function looksLikeAuthors(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 200) return false
  if (/^(?:摘\s*要|Abstract|关\s*键\s*词|Key\s*words?|DOI|Introduction|引\s*言)/i.test(t)) return false
  if (/[。！？!?]$/.test(t)) return false
  if (/(?:大学|学院|研究所|研究院|实验室|公司|University|Institute|College|Academy|Department|Laboratory)/.test(t)) return false
  return /[\u3400-\u9fffA-Za-z]/.test(t)
}

/** 混在正文里的元信息片段（收稿/发表日期、版权、中图分类号） */
const INLINE_META_RE = new RegExp(
  [
    '\\b(?:Received|Published|Accepted|Revised|Available online)\\s*[:：]\\s*[A-Z][a-z]{2,8}\\.?\\s+\\d{1,2},\\s*\\d{4}\\s*',
    '©\\s*\\d{4}[^.]{0,60}(?:Society|Reserved|Rights)\\.?\\s*',
    '中图分类号\\s*[:：]?\\s*[A-Z]?\\d*(?:\\.\\d+)?\\s*'
  ].join('|'),
  'g'
)

/** 剥掉正文里混进来的收稿日期 / 版权 / 中图分类号等行内元信息 */
function stripInlineMeta(text: string): string {
  return text.replace(INLINE_META_RE, ' ').replace(/\s{2,}/g, ' ').trim()
}

function extractInlineMeta(text: string): string {
  return (text.match(INLINE_META_RE) ?? []).map((s) => s.trim()).filter(Boolean).join(' · ')
}

/**
 * 重排版面结构整理：
 * - 只保留标题 / 作者 / 摘要 / 关键词 / 正文 / 图表公式 / 参考文献；
 * - 期刊卷期、DOI、版权、收稿日期、基金、作者单位、致谢、作者信息、缩略词、首页目录侧栏等一律移除，
 *   收集进 sourceMeta 供详情页展示；
 * - 给关键块打上 role（title / authors / abstract / keywords / references），渲染端据此套用统一版式。
 */
function structureBlocks(
  blocks: ReflowBlock[],
  titleText: string,
  doi: string | undefined
): { blocks: ReflowBlock[]; title: string; sourceMeta: ReflowSourceMeta } {
  const out: ReflowBlock[] = []
  const metaLines: string[] = []
  const zhDoc = /[\u3400-\u9fff]/.test(titleText)
  let titleSeen = false
  let title = titleText.trim()
  let authorsSeen = false
  let authors = ''
  let keywordsSeen = false
  let dupEn = false
  let tocSkip = false
  let skipSection = false
  let inRefs = false
  const pushMeta = (value: string): void => {
    const t = value.trim()
    if (t && metaLines.length < 40 && !metaLines.includes(t)) metaLines.push(t)
  }
  for (const block of blocks) {
    let text = (block.text ?? '').trim()
    if (block.type === 'figure') {
      if (skipSection) continue
      if (tocSkip && block.page === 1 && !text) continue
      out.push(block)
      continue
    }
    if (!text) continue

    // 首页目录框（ACS 首页 CONTENTS 侧栏）要先于「作者信息 / 致谢」等节标题判断，
    // 否则目录里的「Author Information / Biographies」会误触发整节跳过
    if (/^(CONTENTS|目\s*录)$/i.test(text) && block.page === 1) {
      tocSkip = true
      continue
    }
    if (tocSkip) {
      if (block.page === 1 && text.length < 160) continue
      tocSkip = false
    }
    if (skipSection) {
      if (REFERENCES_RE.test(text) || (block.type === 'heading' && !NOISE_SECTION_RE.test(text))) {
        skipSection = false
      } else {
        continue
      }
    }
    if (NOISE_SECTION_RE.test(text) && text.length <= 120 && !REFERENCES_RE.test(text)) {
      skipSection = true
      pushMeta(text)
      continue
    }
    if (dupEn) {
      const backToBody =
        block.type === 'heading' &&
        /[\u3400-\u9fff]/.test(text) &&
        (/^(?:\d+|[一二三四五六七八九十]+)[\s.、．]/.test(text) || /^(引\s*言|前\s*言|绪\s*论|概\s*述)/.test(text))
      if (!backToBody) continue
      dupEn = false
    }
    if (isMetaLine(text)) {
      pushMeta(text)
      continue
    }
    if (block.type !== 'formula' && /[\uE000-\uF8FF\u32A3]/.test(text)) continue

    if (!titleSeen) {
      if (block.type === 'heading') {
        titleSeen = true
        block.role = 'title'
        title = text
        out.push(block)
        continue
      }
      pushMeta(text)
      continue
    }

    if (!authorsSeen && block.page === 1) {
      if (keywordsSeen || /^(?:摘\s*要|Abstract(?![A-Za-z]))/i.test(text)) {
        authorsSeen = true
      } else if (isAffiliationLine(text)) {
        pushMeta(text)
        continue
      } else if (looksLikeAuthors(text) && out.length >= 1) {
        authorsSeen = true
        authors = text
        block.role = 'authors'
        delete block.richText
        out.push(block)
        continue
      } else {
        authorsSeen = true
      }
    }
    if (isAffiliationLine(text) && block.page === 1 && out.length <= 4) {
      pushMeta(text)
      continue
    }

    if (/^(?:摘\s*要|Abstract(?![A-Za-z]))/i.test(text)) {
      if (zhDoc && /^Abstract(?![A-Za-z])/i.test(text) && keywordsSeen) {
        dupEn = true
        continue
      }
      block.role = 'abstract'
      block.text = text.replace(/^(?:摘\s*要|Abstract(?![A-Za-z]))\s*[:：]?\s*/i, '').replace(/\s+/g, ' ').trim()
      if (!block.text) continue
      out.push(block)
      continue
    }
    if (/^(?:关\s*键\s*词|Key\s*words?)\s*[:：]?/i.test(text)) {
      const cleaned = text.replace(/中图分类号[\s\S]*$/i, '').trim()
      if (!cleaned) continue
      block.role = 'keywords'
      block.text = cleaned
      keywordsSeen = true
      out.push(block)
      if (zhDoc) dupEn = true
      continue
    }
    // 摘要续段（中间夹了被过滤的元信息或被分页拆开）：并回摘要块
    const last = out[out.length - 1]
    if (
      last &&
      last.role === 'abstract' &&
      block.type === 'paragraph' &&
      !REFERENCES_RE.test(text) &&
      block.page <= (last.pageEnd ?? last.page) + 1
    ) {
      const lastText = last.text.trim()
      if (!/[.!?。！？]$/.test(lastText) || /^[a-z]/.test(text)) {
        last.text = lastText + (/[\u3400-\u9fff]$/.test(lastText) || /^[\u3400-\u9fff]/.test(text) ? '' : ' ') + text
        last.pageEnd = block.pageEnd ?? block.page
        continue
      }
    }

    if (REFERENCES_RE.test(text)) inRefs = true
    if (inRefs) block.role = 'references'

    const original = text
    const stripped = stripInlineMeta(text)
    if (stripped !== original) {
      pushMeta(extractInlineMeta(original))
      text = stripped
      if (!text) continue
    }
    block.text = text
    if (stripped !== original) {
      const prev = out[out.length - 1]
      if (
        prev &&
        prev.type === 'paragraph' &&
        prev.role !== 'references' &&
        block.type === 'paragraph' &&
        /^[a-z]/.test(text)
      ) {
        const prevText = prev.text.trim()
        if (!/[.!?。！？:：]$/.test(prevText)) {
          prev.text = `${prevText} ${text}`
          prev.pageEnd = block.pageEnd ?? block.page
          continue
        }
      }
    }
    out.push(block)
  }
  const sourceMeta: ReflowSourceMeta = {}
  if (doi) {
    sourceMeta.doi = doi
    sourceMeta.url = `https://doi.org/${doi}`
  }
  if (authors) sourceMeta.authors = authors
  if (metaLines.length) sourceMeta.lines = metaLines
  return { blocks: out, title: (title || titleText || '').trim(), sourceMeta }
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
    const pageTextBoxes = new Map<number, ReturnType<typeof buildTextBoxes>>()
    const twoColPages = new Map<number, boolean>()
    let doi: string | undefined
    const doiCandidates: string[] = []
    function buildTextBoxes(segs: Seg[]) {
      return segs.map((seg) => ({ x0: seg.x0, x1: seg.x1, y: seg.y, size: seg.size, text: seg.text }))
    }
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
        // 期刊页眉/页脚里的 DOI（后面会被当元信息过滤掉，这里先收集起来给详情页/原文链接用）
        if (pageNo <= 3 && /10\.\d{4,9}/.test(text)) {
          const found = extractDoi(text)
          if (found) doiCandidates.push(found)
        }
      }
      const segs = buildSegments(items, pageNo, W, H)
      pageTextBoxes.set(pageNo, buildTextBoxes(segs))
      twoColPages.set(pageNo, isTwoColumnPage(segs, W))
      for (const seg of segs) {
        if (!doi && /10\.\d{4,9}/.test(seg.text)) {
          const found = extractDoi(seg.text)
          if (found) doiCandidates.push(found)
        }
      }
      // 图表检测：遮掉文字行后找图形区域并裁剪渲染（失败不影响文字重排）
      try {
        const figures = await detectPageFigures({
          page,
          W,
          H,
          textBoxes: pageTextBoxes.get(pageNo) ?? [],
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
      richText?: string
      items: string[]
      richItems?: string[]
      ordered: boolean
      page: number
      pageEnd: number
      level?: number
      isTitle?: boolean
      lastSeg?: Seg
      segs?: Seg[]
      maxRight?: number
    }
    let cur: Draft | null = null
    let seq = 0
    /** 所有公式块的原始行位置，用来定位原页公式区域并检查文本层是否被拆散 */
    const formulaDrafts = new Map<string, { page: number; segs: Seg[] }>()
    /** 块在页面上的大致外框，用来清掉落在公式截图区域里的公式碎片 */
    const blockGeo = new Map<string, { page: number; x0: number; x1: number; y0: number; y1: number }>()
    const recordGeo = (id: string, page: number, segs: Seg[]): void => {
      if (!segs.length) return
      let x0 = Infinity
      let x1 = -Infinity
      let y0 = Infinity
      let y1 = -Infinity
      for (const s of segs) {
        x0 = Math.min(x0, s.x0)
        x1 = Math.max(x1, s.x1)
        y0 = Math.min(y0, s.y - s.size * 1.05)
        y1 = Math.max(y1, s.y + s.size * 0.4)
      }
      blockGeo.set(id, { page, x0, x1, y0, y1 })
    }
    /** 首页目录页（CONTENTS）：页码数字已被剔除，剩下的目录条目标题不再重复输出 */
    let tocPage: number | null = null

    const flush = (): void => {
      if (!cur) return
      const text = cur.text.trim()
      const richText = cur.richText?.trim()
      const attachRich = (block: ReflowBlock): void => {
        if (cur && cur.type !== 'formula' && richText && richText !== text) block.richText = richText
      }
      if (cur.type === 'list') {
        if (cur.items.length) {
          seq += 1
          const listId = `b${seq}`
          const listBlock: ReflowBlock = {
            id: listId,
            type: 'list',
            text: cur.items.join('\n'),
            items: cur.items,
            ordered: cur.ordered,
            page: cur.page,
            pageEnd: cur.pageEnd
          }
          attachRich(listBlock)
          blocks.push(listBlock)
          recordGeo(listId, cur.page, cur.lastSeg ? [cur.lastSeg] : [])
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
          const segs = cur.segs ?? (cur.lastSeg ? [cur.lastSeg] : [])
          // 只有单行、能按上下标还原出可信 LaTeX 的公式才用 KaTeX 排版；其余保留原页截图
          const single = segs.length === 1 && !text.includes('\n')
          if (single) {
            const pieces = segs[0].rich ?? [{ text }]
            const latex = richToLatex(pieces)
            if (formulaLatexReliable(latex, text)) {
              block.latex = latex
              const html = latexToHtml(latex)
              if (html) block.formulaHtml = html
            }
          }
          formulaDrafts.set(block.id, { page: cur.page, segs })
          recordGeo(block.id, cur.page, segs)
        } else {
          attachRich(block)
          recordGeo(block.id, cur.page, cur.lastSeg ? [cur.lastSeg] : [])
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
          const figId = `b${seq}`
          blocks.push({
            id: figId,
            type: 'figure',
            text: seg.caption ?? '',
            page: seg.page,
            pageEnd: seg.page,
            figure: seg.figure
          })
          recordGeo(figId, seg.page, [seg])
          continue
        }
        const text = seg.text.trim()
        if (!text) continue
        const markup = segMarkup(seg)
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
            if (cur.richText !== undefined || hasScriptMarkup(markup)) {
              cur.richText = joinText(cur.richText ?? '', markup)
            }
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            if (kind.isTitle) titleText = joinText(titleText, text)
            continue
          }
          flush()
          cur = {
            type: 'heading',
            text,
            ...(hasScriptMarkup(markup) ? { richText: markup } : {}),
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
            if (cur.richText !== undefined || hasScriptMarkup(markup)) {
              cur.richText = joinText(cur.richText ?? '', markup)
            }
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            continue
          }
          flush()
          cur = {
            type: 'caption',
            text,
            ...(hasScriptMarkup(markup) ? { richText: markup } : {}),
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
            ;(cur.segs ??= []).push(seg)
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
            lastSeg: seg,
            segs: [seg]
          }
          continue
        }

        if (kind.type === 'list') {
          const ordered = /^\(?\d{1,2}[.)]/.test(text)
          const plainItem = stripListMarker(text)
          const richItem = hasScriptMarkup(markup) ? stripListMarker(markup) : ''
          if (cur && cur.type === 'list' && cur.pageEnd === seg.page && cur.ordered === ordered) {
            cur.items.push(plainItem)
            cur.text = cur.items.join('\n')
            if (cur.richItems !== undefined || richItem) {
              const list = cur.richItems ?? cur.items.slice(0, -1)
              list.push(richItem || plainItem)
              cur.richItems = list
              cur.richText = list.join('\n')
            }
            cur.pageEnd = seg.page
            cur.lastSeg = seg
            continue
          }
          flush()
          cur = {
            type: 'list',
            text: plainItem,
            ...(richItem ? { richText: richItem, richItems: [richItem] } : {}),
            items: [plainItem],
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
            if (cur.richText !== undefined || hasScriptMarkup(markup)) {
              cur.richText = joinText(cur.richText ?? '', markup)
            }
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
          ...(hasScriptMarkup(markup) ? { richText: markup } : {}),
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

    // 公式原页区域：先用墨迹行带定位；若区域里还压着别的短块（分子/分母被拆成独立块），
    // 说明文本层不完整，即使拼出了 LaTeX 也降级为截图；真正可信的单行公式才保留 KaTeX
    const formulaRegions = new Map<string, { page: number; region: FigureRegion }>()
    if (formulaDrafts.size) {
      const pageCache = new Map<number, Awaited<ReturnType<typeof doc.getPage>>>()
      const inkCache = new Map<number, InkPage | null>()
      const draftRegions = new Map<string, { page: number; region: FigureRegion }>()
      for (const block of blocks) {
        if (block.type !== 'formula') continue
        const draft = formulaDrafts.get(block.id)
        if (!draft) continue
        try {
          let page = pageCache.get(draft.page)
          if (!page) {
            page = await doc.getPage(draft.page)
            pageCache.set(draft.page, page)
          }
          let ink = inkCache.get(draft.page)
          if (ink === undefined) {
            ink = await renderInkPage(page, (w, h) => createCanvas(w, h), 2).catch(() => null)
            inkCache.set(draft.page, ink)
          }
          const region =
            (ink && formulaRegionFromInk(ink, draft.segs, twoColPages.get(draft.page) ?? false)) ||
            formulaRegionFallback(draft.segs, pageTextBoxes.get(draft.page) ?? [])
          if (region) draftRegions.set(block.id, { page: draft.page, region })
        } catch (error) {
          if (process.env.REFLOW_DEBUG) console.log('[reflow] formula region failed', error)
        }
      }
      for (const block of blocks) {
        if (block.type !== 'formula') continue
        const draft = draftRegions.get(block.id)
        if (!draft) continue
        const r = draft.region
        const fGeo = blockGeo.get(block.id)
        const fSize = (formulaDrafts.get(block.id)?.segs ?? []).reduce((m, s) => Math.max(m, s.size), 10)
        // 公式上下紧邻（1.6 倍字号内）若有同栏短块，多半是分式的分子/分母被 PDF 文本层拆成了独立块
        const adj = fGeo
          ? { x0: fGeo.x0 - 6, x1: fGeo.x1 + fSize * 4, y0: fGeo.y0 - fSize * 1.6, y1: fGeo.y1 + fSize * 1.6 }
          : null
        const fragmented = blocks.some((other) => {
          if (other.id === block.id || other.page !== draft.page) return false
          if (other.type === 'figure' || other.type === 'heading' || other.role) return false
          const otherText = (other.text || '').trim()
          if (!otherText || otherText.length > 48) return false
          if (/^[（(]\d{1,3}[a-z]?[）)]$/.test(otherText)) return false
          const geo = blockGeo.get(other.id)
          if (!geo) return false
          const ix = Math.max(0, Math.min(geo.x1, r.x1) - Math.max(geo.x0, r.x0))
          const iy = Math.max(0, Math.min(geo.y1, r.y1) - Math.max(geo.y0, r.y0))
          const area = Math.max(1, (geo.x1 - geo.x0) * (geo.y1 - geo.y0))
          if (ix * iy >= area * 0.55) return true
          if (!adj) return false
          // 紧邻的中文短行（如「4）电子干扰能力」「式中」）是正文小标题，不算公式碎片
          if (/[\u3400-\u9fff]/.test(otherText)) return false
          const ox = Math.min(geo.x1, adj.x1) - Math.max(geo.x0, adj.x0)
          const oy = Math.min(geo.y1, adj.y1) - Math.max(geo.y0, adj.y0)
          return ox >= 2 && oy >= 2
        })
        if (!fragmented && block.latex) continue
        // 文本层被拆散 / 超出可信规则：清掉 LaTeX，改用原页截图
        delete block.latex
        delete block.formulaHtml
        try {
          const page = pageCache.get(draft.page)
          if (!page) continue
          const image = await renderPageRegion(page, (w, h) => createCanvas(w, h), r)
          if (image) {
            block.formulaImage = image
            formulaRegions.set(block.id, draft)
          }
        } catch (error) {
          if (process.env.REFLOW_DEBUG) console.log('[reflow] formula crop failed', error)
        }
      }
      for (const page of pageCache.values()) page.cleanup()
    }

    // 去掉落在公式截图区域里的公式碎片（分子/分母/上下标被拆成的短块），以及被误检成图的公式
    let cleanedBlocks = blocks
    if (formulaRegions.size) {
      const regions = [...formulaRegions.entries()]
      cleanedBlocks = blocks.filter((block) => {
        const geo = blockGeo.get(block.id)
        if (block.type === 'figure') {
          if (!geo || (block.text || '').trim()) return true
          for (const [, info] of regions) {
            if (info.page !== block.page) continue
            const r = info.region
            const ix = Math.max(0, Math.min(geo.x1, r.x1) - Math.max(geo.x0, r.x0))
            const iy = Math.max(0, Math.min(geo.y1, r.y1) - Math.max(geo.y0, r.y0))
            const area = Math.max(1, (geo.x1 - geo.x0) * (geo.y1 - geo.y0))
            if ((ix * iy) / area >= 0.45) return false
          }
          return true
        }
        if (block.type === 'formula' || block.type === 'heading' || block.role) return true
        if (!geo || (block.text || '').trim().length > 48) return true
        for (const [fid, info] of regions) {
          if (fid === block.id || info.page !== block.page) continue
          const r = info.region
          const ix = Math.max(0, Math.min(geo.x1, r.x1) - Math.max(geo.x0, r.x0))
          const iy = Math.max(0, Math.min(geo.y1, r.y1) - Math.max(geo.y0, r.y0))
          const area = Math.max(1, (geo.x1 - geo.x0) * (geo.y1 - geo.y0))
          if (ix * iy >= area * 0.6) return false
        }
        return true
      })
    }

    const fallbackTitle =
      (options.title && options.title.trim()) ||
      metadataTitle ||
      (options.fileName ? options.fileName.replace(/\.[^.]+$/, '') : '') ||
      '未命名文档'
    // 只保留阅读必需内容（标题/作者/摘要/关键词/正文/图表公式/参考文献），其余元信息进 sourceMeta
    const structured = structureBlocks(cleanedBlocks, titleText, doiCandidates[0])
    const finalBlocks = structured.blocks
    const title = structured.title || titleText.trim() || fallbackTitle
    const chars = finalBlocks.reduce((sum, b) => sum + b.text.length, 0)
    const headings = finalBlocks.filter((b) => b.type === 'heading').length
    const figures = finalBlocks.filter((b) => b.type === 'figure').length
    const formulas = finalBlocks.filter((b) => b.type === 'formula').length
    return {
      version: 1,
      engine: LOCAL_ENGINE_VERSION,
      fileHash: options.fileHash,
      title,
      pages: pageCount,
      createdAt: new Date().toISOString(),
      blocks: finalBlocks,
      sourceMeta: structured.sourceMeta,
      stats: { blocks: finalBlocks.length, chars, headings, figures, formulas }
    }
  } finally {
    await task.destroy()
  }
}
