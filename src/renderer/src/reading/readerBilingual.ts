/**
 * 阅读器「全文对照翻译」：
 * - 用 PDF.js 文本项的真实坐标把每页切成段落块（归一化 bbox），保留原页版式；
 * - 译文页以原文页面画布为底图（图表 / 公式 / 表格位置与外观完全不动），译文按段落位置覆盖；
 * - 按页批量提交翻译（复用「设置 → 翻译」的引擎顺序），页内并行提取与翻译，优先当前页；
 * - 结果按 docKey + 目标语言缓存，供原文页旁同版式的译文页逐块对照渲染。
 */
import { useEffect, useState } from 'react'
import type { PdfDocument } from './pdfjs'
import { describeTranslationError, rememberReaderTranslation, translateReaderBatch, type ReaderTranslationTarget } from './readerTranslation'

export type BilingualBlock = {
  id: string
  page: number
  /** 归一化坐标（0..1，原点在页面左上角） */
  x: number
  y: number
  w: number
  h: number
  text: string
  translated: string
  error?: string
}

export type BilingualStatus = 'idle' | 'loading' | 'translating' | 'done' | 'stopped' | 'error'

export type BilingualDocState = {
  key: string
  docKey: string
  target: ReaderTranslationTarget
  status: BilingualStatus
  pageCount: number
  blocksByPage: Record<number, BilingualBlock[]>
  progress: { done: number; total: number }
  source: string
  error: string
}

type RawTextItem = {
  str?: string
  transform?: number[]
  width?: number
  height?: number
}

type BoxItem = {
  text: string
  left: number
  top: number
  right: number
  bottom: number
  height: number
}

type PageLine = BoxItem

type BlockDraft = {
  text: string
  left: number
  right: number
  top: number
  bottom: number
  fontHeight: number
}

type Column = 'left' | 'right' | 'full'

const EMPTY_BLOCKS: BilingualBlock[] = []
const states = new Map<string, BilingualDocState>()
const extractionCache = new Map<string, Promise<BilingualBlock[]>>()
const listeners = new Set<() => void>()
const activeRuns = new Map<string, { token: number; controller: AbortController }>()
let tokenSeq = 0

export function bilingualStateKey(docKey: string, target: ReaderTranslationTarget): string {
  return `${docKey}|${target}`
}

export function getBilingualState(key: string): BilingualDocState | undefined {
  return states.get(key)
}

export function subscribeBilingual(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function emit(): void {
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      /* 单个订阅者异常不影响其他订阅 */
    }
  }
}

function setState(key: string, state: BilingualDocState): void {
  states.set(key, state)
  emit()
}

/** 原文中的连字符断词、CJK 边界与英文空格整理。 */
function joinLineText(prev: string, next: string): string {
  if (!prev) return next
  const cjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/
  const last = prev[prev.length - 1]
  const first = next[0]
  if (/[-‐‑–—]$/.test(prev) && /^[a-z]/.test(next)) return prev.slice(0, -1) + next
  if (cjk.test(last) || cjk.test(first)) return prev + next
  return `${prev} ${next}`
}

/**
 * 把 PDF.js 文本项换算成页面（左上角原点，单位 = 视口 px）的精确 box，
 * 并聚成行：同一基线的文本项合并，按实际间距决定是否补空格。
 */
function toLines(items: RawTextItem[], viewport: { width: number; height: number; transform?: number[] }): PageLine[] {
  const pageHeight = Math.max(1, viewport.height)
  const vp = Array.isArray(viewport.transform) && viewport.transform.length >= 6
    ? viewport.transform
    : [1, 0, 0, -1, 0, pageHeight]
  const scaleX = Math.hypot(vp[0], vp[1]) || 1
  const scaleY = Math.hypot(vp[2], vp[3]) || 1

  const boxes: BoxItem[] = []
  for (const raw of items) {
    if (!raw || typeof raw.str !== 'string') continue
    const text = raw.str.replace(/\u00a0/g, ' ')
    if (!text.trim()) continue
    const transform = Array.isArray(raw.transform) ? raw.transform : []
    const dx = Number(transform[4]) || 0
    const dy = Number(transform[5]) || 0
    // 文档坐标系原点在左下角；用 viewport 矩阵换算到左上角原点的视口坐标
    const left = vp[0] * dx + vp[2] * dy + vp[4]
    const baseline = vp[1] * dx + vp[3] * dy + vp[5]
    const rawHeight = Math.hypot(Number(transform[2]) || 0, Number(transform[3]) || 0) * scaleY
    const height = Math.max(4, rawHeight || (Number(raw.height) || 0) * scaleY || 10)
    const width =
      Number(raw.width) > 0
        ? Number(raw.width) * scaleX
        : Math.max(height * 0.35, text.length * height * 0.5)
    boxes.push({
      text,
      left,
      right: left + Math.max(1, width),
      top: baseline - height * 0.86,
      bottom: baseline + height * 0.26,
      height
    })
  }

  const sorted = boxes.slice().sort((a, b) => a.top - b.top || a.left - b.left)
  const buckets: Array<{ center: number; items: BoxItem[] }> = []
  for (const box of sorted) {
    const center = (box.top + box.bottom) / 2
    const bucket = buckets.find(
      (entry) => Math.abs(center - entry.center) <= Math.max(1.8, box.height * 0.45)
    )
    if (bucket) {
      bucket.items.push(box)
      bucket.center = (bucket.center * (bucket.items.length - 1) + center) / bucket.items.length
    } else {
      buckets.push({ center, items: [box] })
    }
  }

  const lines: PageLine[] = []
  for (const bucket of buckets) {
    const parts = bucket.items.slice().sort((a, b) => a.left - b.left)
    let text = ''
    let prevRight = 0
    let left = Infinity
    let right = 0
    let top = Infinity
    let bottom = 0
    let height = 0
    for (const item of parts) {
      if (!text) {
        text = item.text
      } else {
        const gap = item.left - prevRight
        const h = Math.max(item.height, height || item.height)
        const prevLast = text[text.length - 1] || ''
        const nextFirst = item.text[0] || ''
        const asciiEnds = /[A-Za-z0-9)\].,;:%]/.test(prevLast)
        const asciiStarts = /[A-Za-z0-9([]/.test(nextFirst)
        const needsSpace = gap > h * 0.22 && (gap > h * 0.5 || (asciiEnds && asciiStarts))
        text += `${needsSpace ? ' ' : ''}${item.text}`
      }
      prevRight = Math.max(prevRight, item.right)
      left = Math.min(left, item.left)
      right = Math.max(right, item.right)
      top = Math.min(top, item.top)
      bottom = Math.max(bottom, item.bottom)
      height = Math.max(height, item.height)
    }
    const normalized = text.replace(/\s+/g, ' ').trim()
    if (!normalized || !Number.isFinite(left)) continue
    lines.push({ text: normalized, left, top, right, bottom, height })
  }
  lines.sort((a, b) => a.top - b.top || a.left - b.left)
  return lines
}

function shouldBreakLine(
  prev: PageLine,
  next: PageLine,
  draft: BlockDraft,
  pageWidth: number
): boolean {
  const height = Math.max(prev.height, next.height, 6)
  const gap = next.top - prev.bottom
  if (gap > height * 0.85) return true
  if (gap < -height * 1.5) return true
  // 字号明显变化（标题 / 小字图注）单独成块
  if (Math.max(prev.height, next.height) / Math.max(1, Math.min(prev.height, next.height)) > 1.35) {
    return true
  }
  if (next.left - draft.left > Math.max(8, height * 1.3)) return true
  // 上一行是明显未排满的段落末行且以句末标点结束
  if (prev.right < pageWidth * 0.86 && /[.!?。！？;；:：)"'”’）\]]$/.test(prev.text)) return true
  return false
}

/** 按版面位置把行聚成段落块：支持双栏（左右栏分别成块）与通栏标题 / 图注。 */
function groupLinesIntoBlocks(lines: PageLine[], pageWidth: number): BlockDraft[] {
  const midpoint = pageWidth / 2
  const blocks: BlockDraft[] = []
  const open = new Map<Column, { draft: BlockDraft; last: PageLine }>()

  const flush = (col: Column) => {
    const current = open.get(col)
    if (!current) return
    blocks.push(current.draft)
    open.delete(col)
  }
  const begin = (col: Column, line: PageLine) => {
    open.set(col, {
      draft: {
        text: line.text,
        left: line.left,
        right: line.right,
        top: line.top,
        bottom: line.bottom,
        fontHeight: line.height
      },
      last: line
    })
  }
  const append = (current: { draft: BlockDraft; last: PageLine }, line: PageLine) => {
    current.draft.text = joinLineText(current.draft.text, line.text)
    current.draft.left = Math.min(current.draft.left, line.left)
    current.draft.right = Math.max(current.draft.right, line.right)
    current.draft.top = Math.min(current.draft.top, line.top)
    current.draft.bottom = Math.max(current.draft.bottom, line.bottom)
    current.draft.fontHeight = Math.max(current.draft.fontHeight, line.height)
    current.last = line
  }

  for (const line of lines) {
    const spansMiddle = line.left < midpoint - 6 && line.right > midpoint + 6
    const col: Column = spansMiddle
      ? 'full'
      : (line.left + line.right) / 2 < midpoint
        ? 'left'
        : 'right'

    if (col === 'full') {
      // 通栏内容会打断左右栏各自的段落
      flush('left')
      flush('right')
    } else {
      // 双栏正文开始，结束之前的通栏块
      flush('full')
    }
    const current = open.get(col)
    if (!current || shouldBreakLine(current.last, line, current.draft, pageWidth)) {
      flush(col)
      begin(col, line)
    } else {
      append(current, line)
    }
  }
  flush('left')
  flush('right')
  flush('full')
  blocks.sort((a, b) => a.top - b.top || a.left - b.left)
  return blocks
}

function isMeaningfulBlock(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length < 2) return false
  if (/^[\d\s.,:;!?()[\]\-–—/\\|%+*=<>]+$/.test(trimmed)) return false
  // 纯数值 / 公式片段（字母占比过低）不送翻译，避免把表格数字与公式改乱
  const compact = trimmed.replace(/\s+/g, '')
  const letters = (trimmed.match(/[A-Za-z\u00C0-\u024F\u4e00-\u9fff]/g) ?? []).length
  if (letters < 2) return false
  if (letters / Math.max(1, compact.length) < 0.35) return false
  return true
}

async function extractPageBlocks(pdf: PdfDocument, pageNumber: number): Promise<BilingualBlock[]> {
  const page = await pdf.getPage(pageNumber)
  const viewport = page.getViewport({ scale: 1 }) as {
    width: number
    height: number
    transform?: number[]
  }
  const content = (await page.getTextContent()) as { items?: unknown }
  const items = Array.isArray(content?.items) ? (content.items as RawTextItem[]) : []
  const pageWidth = Math.max(1, viewport.width)
  const pageHeight = Math.max(1, viewport.height)
  const lines = toLines(items, viewport)
  const drafts = groupLinesIntoBlocks(lines, pageWidth)
  const blocks: BilingualBlock[] = []
  drafts.forEach((draft, index) => {
    const text = draft.text.trim()
    if (!isMeaningfulBlock(text)) return
    const left = Math.min(Math.max(0, draft.left), pageWidth)
    const right = Math.min(Math.max(left, draft.right), pageWidth)
    const top = Math.min(Math.max(0, draft.top), pageHeight)
    const bottom = Math.min(Math.max(top, draft.bottom), pageHeight)
    if (right - left < 2 || bottom - top < 2) return
    blocks.push({
      id: `p${pageNumber}-b${index}`,
      page: pageNumber,
      x: left / pageWidth,
      y: top / pageHeight,
      w: (right - left) / pageWidth,
      h: Math.max(0.008, (bottom - top) / pageHeight),
      text,
      translated: ''
    })
  })
  return blocks
}

function ensurePageBlocks(
  pdf: PdfDocument,
  docKey: string,
  pageNumber: number
): Promise<BilingualBlock[]> {
  const cacheKey = `${docKey}\u0000${pageNumber}`
  const cached = extractionCache.get(cacheKey)
  if (cached) return cached
  const pending = extractPageBlocks(pdf, pageNumber).catch((error) => {
    extractionCache.delete(cacheKey)
    throw error
  })
  extractionCache.set(cacheKey, pending)
  return pending
}

const PAGE_CONCURRENCY = 2
const TRANSLATE_GROUP_SIZE = 4
const TRANSLATE_GROUP_CONCURRENCY = 3

/**
 * 启动（或恢复 / 重译）一篇文献的全文对照翻译。
 * - 按页流水线：提取完一页立即批量翻译该页，不再等整篇提取完才开始；
 * - priorityPage（当前阅读页）优先处理，长文也可马上看到当前页译文；
 * - 已有 done 状态直接复用；stopped 状态沿用已译块只补未译段落；
 * - force=true 忽略块级已译结果与缓存，全部重新请求。
 */
export async function startBilingualTranslation(options: {
  docKey: string
  target: ReaderTranslationTarget
  pdf: PdfDocument
  pageCount: number
  force?: boolean
  priorityPage?: number
  /** 排除 AI 引擎（全文翻译选「免费引擎」时启用，避免整篇翻译消耗 AI 额度）。 */
  excludeAi?: boolean
}): Promise<void> {
  const { docKey, target, pdf, force = false, priorityPage, excludeAi = false } = options
  const pageCount = Math.max(0, options.pageCount)
  const key = bilingualStateKey(docKey, target)
  const existing = states.get(key)
  if (!force && existing && existing.status === 'done' && existing.pageCount === pageCount) {
    return
  }

  const token = ++tokenSeq
  const controller = new AbortController()
  activeRuns.get(key)?.controller.abort()
  activeRuns.set(key, { token, controller })
  const isActive = () => activeRuns.get(key)?.token === token && !controller.signal.aborted

  const prevByPage =
    !force && existing && existing.pageCount === pageCount ? existing.blocksByPage : undefined

  let state: BilingualDocState = {
    key,
    docKey,
    target,
    status: 'loading',
    pageCount,
    blocksByPage: {},
    progress: { done: 0, total: 0 },
    source: !force && existing ? existing.source : '',
    error: ''
  }
  setState(key, state)

  // 优先处理当前页，再按顺序处理其余页
  const pageOrder: number[] = []
  if (typeof priorityPage === 'number' && priorityPage >= 1 && priorityPage <= pageCount) {
    pageOrder.push(priorityPage)
  }
  for (let page = 1; page <= pageCount; page += 1) {
    if (!pageOrder.includes(page)) pageOrder.push(page)
  }

  let pageCursor = 0
  let blocksByPage: Record<number, BilingualBlock[]> = {}
  let totalBlocks = 0
  let doneBlocks = 0
  let translatingStarted = false
  const pageErrors: string[] = []

  const publish = (status: BilingualStatus) => {
    state = {
      ...state,
      status,
      blocksByPage,
      progress: { done: doneBlocks, total: totalBlocks }
    }
    setState(key, state)
  }

  const worker = async () => {
    while (isActive()) {
      const page = pageOrder[pageCursor]
      pageCursor += 1
      if (!page) return

      let raw: BilingualBlock[] = []
      try {
        raw = await ensurePageBlocks(pdf, docKey, page)
      } catch (error) {
        if (isActive()) pageErrors.push(describeTranslationError(error))
      }
      if (!isActive()) return

      const prevMap = new Map((prevByPage?.[page] ?? []).map((item) => [item.id, item]))
      const blocks = raw.map((block) => {
        const prev = prevMap.get(block.id)
        if (prev && prev.text === block.text && (prev.translated || prev.error)) {
          return { ...block, translated: prev.translated, error: prev.error }
        }
        return { ...block }
      })
      blocksByPage = { ...blocksByPage, [page]: blocks }
      totalBlocks += blocks.length
      const pending = blocks.filter((block) => block.text.trim() && !block.translated && !block.error)
      doneBlocks += blocks.length - pending.length
      publish(translatingStarted ? 'translating' : 'loading')

      if (pending.length === 0) continue

      translatingStarted = true
      // 一页拆成小组并行提交：先完成的组先显示，避免整页等最后一个请求。
      const groups: BilingualBlock[][] = []
      for (let start = 0; start < pending.length; start += TRANSLATE_GROUP_SIZE) {
        groups.push(pending.slice(start, start + TRANSLATE_GROUP_SIZE))
      }
      let groupCursor = 0
      const groupWorker = async () => {
        while (isActive()) {
          const group = groups[groupCursor]
          groupCursor += 1
          if (!group) return
          try {
            const results = await translateReaderBatch(
              group.map((block) => block.text),
              target,
              { signal: controller.signal, fresh: force, excludeAi }
            )
            if (!isActive()) return
            const pageBlocks = (blocksByPage[page] ?? []).slice()
            const indexById = new Map(pageBlocks.map((block, index) => [block.id, index]))
            group.forEach((block, index) => {
              const targetIndex = indexById.get(block.id)
              if (targetIndex === undefined) return
              const outcome = results[index]
              if (outcome?.translatedText) {
                pageBlocks[targetIndex] = { ...pageBlocks[targetIndex], translated: outcome.translatedText }
                if (outcome.source && !state.source) state = { ...state, source: outcome.source }
                // 段落译文顺手写进划词翻译缓存：之后同一段原文再写入批注时直接复用，不再重复翻译。
                rememberReaderTranslation(block.text, target, {
                  translatedText: outcome.translatedText,
                  source: outcome.source || state.source || '全文对照翻译'
                })
              } else {
                pageBlocks[targetIndex] = {
                  ...pageBlocks[targetIndex],
                  error: outcome?.error || '翻译失败'
                }
              }
            })
            blocksByPage = { ...blocksByPage, [page]: pageBlocks }
          } catch (error) {
            if (!isActive()) return
            const message = describeTranslationError(error)
            if (/已取消翻译/.test(message)) return
            const pageBlocks = (blocksByPage[page] ?? []).slice()
            const indexById = new Map(pageBlocks.map((block, index) => [block.id, index]))
            for (const block of group) {
              const targetIndex = indexById.get(block.id)
              if (targetIndex !== undefined) {
                pageBlocks[targetIndex] = { ...pageBlocks[targetIndex], error: message }
              }
            }
            blocksByPage = { ...blocksByPage, [page]: pageBlocks }
          }
          doneBlocks = Math.min(totalBlocks, doneBlocks + group.length)
          publish('translating')
        }
      }
      await Promise.all(
        Array.from(
          { length: Math.min(TRANSLATE_GROUP_CONCURRENCY, groups.length) },
          () => groupWorker()
        )
      )
    }
  }

  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(PAGE_CONCURRENCY, pageCount)) }, () => worker())
  )
  if (!isActive()) return

  activeRuns.delete(key)
  state = {
    ...state,
    status: pageErrors.length > 0 && totalBlocks === 0 ? 'error' : 'done',
    blocksByPage,
    progress: { done: totalBlocks, total: totalBlocks },
    error: pageErrors[0] ?? ''
  }
  setState(key, state)
}

/** 停止某篇文献（指定目标语言）正在进行中的对照翻译；已完成的块保留。 */
export function stopBilingualTranslation(key: string): void {
  const run = activeRuns.get(key)
  if (run) {
    run.controller.abort()
    activeRuns.delete(key)
  }
  const state = states.get(key)
  if (state && (state.status === 'loading' || state.status === 'translating')) {
    setState(key, { ...state, status: 'stopped' })
  }
}

/** 订阅某页的译文块：只有该页块引用变化时才触发重渲染。 */
export function useBilingualBlocks(key: string, page: number): BilingualBlock[] {
  const [blocks, setBlocks] = useState<BilingualBlock[]>(
    () => states.get(key)?.blocksByPage[page] ?? EMPTY_BLOCKS
  )
  useEffect(() => {
    const sync = () => {
      const next = states.get(key)?.blocksByPage[page] ?? EMPTY_BLOCKS
      setBlocks((previous) => (previous === next ? previous : next))
    }
    sync()
    return subscribeBilingual(sync)
  }, [key, page])
  return blocks
}

/** 订阅某篇文献的翻译状态（loading / translating / done…）。 */
export function useBilingualStatus(key: string): BilingualStatus | undefined {
  const [status, setStatus] = useState<BilingualStatus | undefined>(() => states.get(key)?.status)
  useEffect(() => {
    const sync = () => {
      const next = states.get(key)?.status
      setStatus((previous) => (previous === next ? previous : next))
    }
    sync()
    return subscribeBilingual(sync)
  }, [key])
  return status
}

/** 面板订阅整篇状态（进度、引擎、错误）。 */
export function useBilingualDocState(key: string): BilingualDocState | undefined {
  const [state, setState] = useState<BilingualDocState | undefined>(() => states.get(key))
  useEffect(() => {
    const sync = () => setState(states.get(key))
    sync()
    return subscribeBilingual(sync)
  }, [key])
  return state
}
