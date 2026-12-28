import type { CitationMetric } from './metadataTypes'

// 兼容旧 localStorage：count / lastSuccessfulAt / lastAttemptAt 缺失时回退到旧字段。
export function citationCachedCount(metric: CitationMetric): number | undefined {
  return typeof metric.count === 'number'
    ? metric.count
    : typeof metric.citationCount === 'number' ? metric.citationCount : undefined
}

export function citationSuccessTime(metric: CitationMetric): string | undefined {
  return metric.lastSuccessfulAt ||
    (metric.status === 'success' && typeof citationCachedCount(metric) === 'number'
      ? metric.queriedAt || metric.lastAttemptAt
      : undefined)
}

export function citationAttemptTime(metric: CitationMetric): string {
  return metric.lastAttemptAt || metric.queriedAt || ''
}

/**
 * 有效引用数据判定：
 * - 必须是成功获取过的真实计数（含真实 0 次），或刷新失败时保留的历史成功缓存；
 * - failed / unsupported / pending / null / undefined 且无历史成功数据都不算有效数据。
 */
export function citationValidCount(metric: CitationMetric | undefined): number | undefined {
  if (!metric) return undefined
  const count = citationCachedCount(metric)
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return undefined
  if (metric.status === 'success' || metric.lastSuccessfulAt || metric.fromCache) return count
  return undefined
}

/** 只要任一来源有真实引用次数（或历史成功缓存），才展示整个引用指标区域。 */
export function hasCitationData(metrics: CitationMetric[] | undefined): boolean {
  return (metrics ?? []).some((metric) => citationValidCount(metric) !== undefined)
}
