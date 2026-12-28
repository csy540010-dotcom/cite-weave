/**
 * 批注命中检测：
 * 复用 liangliu-nlp/reference-guard（MIT）的“按点命中最小标注矩形”做法，
 * 用于在 PDF 页面点击高亮/下划线/注释时打开对应批注弹层（Zotero 的点击高亮即弹批注）。
 * 原项目：https://github.com/liangliu-nlp/reference-guard （MIT, Copyright (c) 2026 Reference Guard contributors）
 */
import type { AnnotationRect, ReaderAnnotation } from './readerAnnotations'

export type AnnotationHit = {
  id: string
  rect: AnnotationRect
  /** 命中矩形的面积，用于在重叠时优先选更小的那个。 */
  area: number
}

/**
 * 找到包含该点的批注矩形；多点重叠时取面积最小的那个（与 reference-guard 一致）。
 * @param x 页面归一化横坐标（0~1）
 * @param y 页面归一化纵坐标（0~1）
 */
export function findAnnotationAtPoint(
  annotations: ReaderAnnotation[],
  x: number,
  y: number,
  padding = 0.004
): AnnotationHit | null {
  const hits: AnnotationHit[] = []
  for (const annotation of annotations) {
    if (annotation.kind === 'text') continue
    for (const rect of annotation.rects) {
      if (!rect || !(rect.w > 0) || !(rect.h > 0)) continue
      const left = rect.x - padding
      const right = rect.x + rect.w + padding
      const top = rect.y - padding
      const bottom = rect.y + rect.h + padding
      if (x >= left && x <= right && y >= top && y <= bottom) {
        hits.push({ id: annotation.id, rect, area: rect.w * rect.h })
      }
    }
  }
  if (hits.length === 0) return null
  return hits.reduce((best, hit) => (hit.area < best.area ? hit : best), hits[0])
}
