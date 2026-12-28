/**
 * Zotero PDF 注释 → Cite Weave 阅读器批注。
 *
 * Zotero 把阅读器里的高亮 / 下划线 / 便签 / 文本 / 手写 / 图片区域存在 `itemAnnotations` 表：
 * - `position.rects` 使用 PDF 坐标（points，原点左下）；
 * - 阅读器批注使用页面归一化坐标（0..1，原点左上）。
 * 这里用 PDF 页面的视口把前者换算成后者，再构造与阅读器一致的数据结构。
 */
import type { ZoteroImportedAnnotation } from '../../../shared/zoteroTypes'
import { createPdfLoadingTask } from '../reading/pdfjs'
import {
  makeReaderAnnotation,
  type AnnotationKind,
  type AnnotationRect,
  type ReaderAnnotation
} from '../reading/readerAnnotations'

const DEFAULT_ZOTERO_COLOR = '#ffd400'
const HEX_COLOR = /^#[0-9a-f]{6}$/i

export type ZoteroRectNormalizer = (
  pageIndex: number,
  rect: number[]
) => AnnotationRect | null

export type PdfPageViewportLike = {
  width: number
  height: number
  /** PDF 坐标（左下原点）→ 视口坐标（左上原点，含页面旋转）。 */
  convertToViewportPoint(x: number, y: number): number[]
}

/** Zotero 注释类型编号 → Cite Weave 批注类型；未知类型返回 null（忽略）。 */
export function zoteroAnnotationKind(type: number): AnnotationKind | null {
  switch (type) {
    case 1:
      return 'highlight'
    case 2:
      return 'note'
    case 3:
      return 'area'
    case 4:
      return 'area'
    case 5:
      return 'underline'
    case 6:
      return 'text'
    default:
      return null
  }
}

/** 把 Zotero 注释 / 笔记里的简单 HTML 片段还原成可读纯文本。 */
export function plainZoteroText(value: string): string {
  return String(value ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_match, digits: string) => {
      const code = Number(digits)
      return Number.isFinite(code) ? String.fromCodePoint(code) : ''
    })
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function unionRect(rects: AnnotationRect[]): AnnotationRect | null {
  if (rects.length === 0) return null
  let left = 1
  let top = 1
  let right = 0
  let bottom = 0
  for (const rect of rects) {
    left = Math.min(left, rect.x)
    top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.w)
    bottom = Math.max(bottom, rect.y + rect.h)
  }
  if (!(right > left) || !(bottom > top)) return null
  return { x: left, y: top, w: right - left, h: bottom - top }
}

/** 读取 PDF 指定页的视口（scale=1，带页面自身旋转），用来换算注释坐标。 */
export async function loadPdfPageViewports(
  bytes: Uint8Array,
  pageIndexes: number[]
): Promise<Map<number, PdfPageViewportLike>> {
  const result = new Map<number, PdfPageViewportLike>()
  const unique = [...new Set(pageIndexes.filter((index) => Number.isFinite(index) && index >= 0))]
  if (unique.length === 0) return result
  const task = createPdfLoadingTask(bytes)
  try {
    const doc = await task.promise
    for (const index of unique) {
      try {
        const page = await doc.getPage(index + 1)
        const viewport = page.getViewport({ scale: 1 })
        result.set(index, {
          width: viewport.width,
          height: viewport.height,
          convertToViewportPoint: (x: number, y: number) => viewport.convertToViewportPoint(x, y)
        })
      } catch {
        // 页码越界或页面损坏：忽略这一页的注释即可
      }
    }
  } finally {
    try {
      await task.destroy()
    } catch {
      /* 忽略销毁异常 */
    }
  }
  return result
}

/** 根据页面视口构造「Zotero PDF 矩形 → 归一化页面矩形」的转换函数。 */
export function createZoteroRectNormalizer(
  viewports: Map<number, PdfPageViewportLike>
): ZoteroRectNormalizer {
  return (pageIndex, rect) => {
    const viewport = viewports.get(pageIndex)
    if (!viewport || viewport.width <= 0 || viewport.height <= 0) return null
    try {
      // 用矩形对角两个角点换算（含页面旋转时仍是最小 / 最大边界）。
      const first = viewport.convertToViewportPoint(rect[0], rect[1])
      const second = viewport.convertToViewportPoint(rect[2], rect[3])
      if (!Array.isArray(first) || !Array.isArray(second)) return null
      const x1 = Math.min(first[0], second[0]) / viewport.width
      const y1 = Math.min(first[1], second[1]) / viewport.height
      const x2 = Math.max(first[0], second[0]) / viewport.width
      const y2 = Math.max(first[1], second[1]) / viewport.height
      const x = Math.min(1, Math.max(0, x1))
      const y = Math.min(1, Math.max(0, y1))
      const w = Math.min(1, Math.max(0, x2)) - x
      const h = Math.min(1, Math.max(0, y2)) - y
      if (!(w > 0) || !(h > 0)) return null
      return { x, y, w, h }
    } catch {
      return null
    }
  }
}

/**
 * 把一组 Zotero 注释转换成阅读器批注。
 * - id 固定为 `zotero-ann-<key>`，重复导入时靠它跳过已存在的批注；
 * - 文本 / 便签 / 图片 / 手写按阅读器语义映射；无法换算坐标的注释跳过。
 */
export function buildZoteroReaderAnnotations(
  annotations: ZoteroImportedAnnotation[],
  normalizeRect: ZoteroRectNormalizer,
  existingIds?: Set<string>
): ReaderAnnotation[] {
  const out: ReaderAnnotation[] = []
  const seen = new Set<string>(existingIds ?? [])
  const fallbackNow = Date.now()
  for (const annotation of annotations) {
    const kind = zoteroAnnotationKind(annotation.type)
    if (!kind) continue
    const id = `zotero-ann-${annotation.key}`
    if (seen.has(id)) continue
    const pageIndex =
      Number.isFinite(annotation.pageIndex) && annotation.pageIndex >= 0
        ? Math.floor(annotation.pageIndex)
        : 0
    const rects: AnnotationRect[] = []
    for (const raw of annotation.rects ?? []) {
      if (!Array.isArray(raw) || raw.length < 4) continue
      const rect = normalizeRect(pageIndex, [
        Number(raw[0]),
        Number(raw[1]),
        Number(raw[2]),
        Number(raw[3])
      ])
      if (!rect || !(rect.w > 0) || !(rect.h > 0)) continue
      rects.push(rect)
    }
    const text = String(annotation.text ?? '').replace(/\s+/g, ' ').trim()
    const comment = plainZoteroText(annotation.comment ?? '')
    const color = HEX_COLOR.test(annotation.color || '')
      ? annotation.color
      : DEFAULT_ZOTERO_COLOR
    const parsedCreated = Date.parse(annotation.dateAdded || '')
    const parsedUpdated = Date.parse(annotation.dateModified || '')
    const createdAt = Number.isFinite(parsedCreated) ? parsedCreated : fallbackNow
    const updatedAt = Number.isFinite(parsedUpdated) ? parsedUpdated : createdAt
    const tags = (annotation.tags ?? [])
      .map((tag) => String(tag ?? '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)

    let draft: ReaderAnnotation
    if (kind === 'text') {
      if (rects.length === 0) continue
      const content = comment || text
      if (!content) continue
      const x = Math.min(...rects.map((rect) => rect.x))
      const y = Math.min(...rects.map((rect) => rect.y))
      draft = makeReaderAnnotation({
        page: pageIndex + 1,
        kind: 'text',
        color,
        anchor: { x, y },
        text: content,
        tags
      })
    } else if (kind === 'area') {
      if (rects.length === 0) continue
      // 手写注释由多笔组成：用外接矩形呈现为一个区域批注；图片区域保留原矩形。
      const areaRects = annotation.type === 4 ? [unionRect(rects)].filter(Boolean) as AnnotationRect[] : rects
      if (areaRects.length === 0) continue
      draft = makeReaderAnnotation({
        page: pageIndex + 1,
        kind: 'area',
        color,
        rects: areaRects,
        text: '',
        comment,
        tags
      })
    } else {
      if (rects.length === 0) continue
      if (!text && !comment) continue
      draft = makeReaderAnnotation({
        page: pageIndex + 1,
        kind,
        color,
        rects,
        text,
        comment,
        tags
      })
    }
    out.push({ ...draft, id, createdAt, updatedAt })
    seen.add(id)
  }
  return out
}
