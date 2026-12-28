// 阅读统计与阅读热度的纯数据层：不依赖 DOM，便于单独做真实逻辑测试。
// 这些字段整体挂在 ImportRecord.reading 上，绝不混入 metadata。

export type HeatColorName = 'blue' | 'purple' | 'green' | 'orange' | 'red' | 'gray'

export type ReadingSegment = {
  key: string
  label: string
  startPage: number
  endPage: number
  /** 是否来自真实 PDF 目录/书签；false 表示按页码回退或由正文标题自动识别 */
  fromOutline: boolean
  /** 目录层级（0 为顶层），用于侧栏缩进展示 */
  level?: number
  /** 由正文标题自动识别生成（PDF 本身没有内置书签） */
  generated?: boolean
}

export type ReadingStats = {
  totalReadingSeconds: number
  lastReadAt: number
  pagesVisited: number[]
  pageReadingSeconds: Record<string, number>
  sectionReadingSeconds: Record<string, number>
  sectionVisits: Record<string, number>
  readingProgress: number
  lastReadPage: number
  /** 真实识别出的章节结构；为空表示只能按页码回退 */
  segments?: ReadingSegment[]
  pageCount?: number
  heatColor?: HeatColorName
  sessionCount?: number
}

export const EMPTY_READING: ReadingStats = {
  totalReadingSeconds: 0,
  lastReadAt: 0,
  pagesVisited: [],
  pageReadingSeconds: {},
  sectionReadingSeconds: {},
  sectionVisits: {},
  readingProgress: 0,
  lastReadPage: 0,
  heatColor: 'blue',
  sessionCount: 0
}

export const HEAT_COLORS: Array<{ name: HeatColorName; label: string; hue: number; sat: number }> =
  [
    { name: 'blue', label: '蓝色', hue: 212, sat: 72 },
    { name: 'purple', label: '紫色', hue: 265, sat: 62 },
    { name: 'green', label: '绿色', hue: 150, sat: 58 },
    { name: 'orange', label: '橙色', hue: 28, sat: 82 },
    { name: 'red', label: '红色', hue: 0, sat: 70 },
    { name: 'gray', label: '灰色', hue: 0, sat: 0 }
  ]

function heatPalette(name: HeatColorName | undefined) {
  return HEAT_COLORS.find((entry) => entry.name === name) ?? HEAT_COLORS[0]
}

/** 累计时长文案：未读 / 阅读 N 分钟 / 阅读 N 小时 M 分钟 */
export function formatReadingDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  if (total < 60) return '未读'
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `阅读 ${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `阅读 ${hours} 小时 ${rest} 分钟` : `阅读 ${hours} 小时`
}

export function formatDurationShort(seconds: number): string {
  const total = Math.max(0, Math.floor(Number(seconds) || 0))
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} 小时 ${rest} 分钟` : `${hours} 小时`
}

/** 由一个已结算的阅读片段累加到统计中，重复打开时只累加不重置。 */
export function mergeReadingDelta(
  stats: ReadingStats | undefined,
  delta: {
    seconds: number
    page: number
    sectionKey?: string
    at: number
    isNewPage?: boolean
    isNewSession?: boolean
  }
): ReadingStats {
  const base: ReadingStats = stats
    ? {
        ...EMPTY_READING,
        ...stats,
        pagesVisited: [...(stats.pagesVisited ?? [])],
        pageReadingSeconds: { ...(stats.pageReadingSeconds ?? {}) },
        sectionReadingSeconds: { ...(stats.sectionReadingSeconds ?? {}) },
        sectionVisits: { ...(stats.sectionVisits ?? {}) }
      }
    : {
        ...EMPTY_READING,
        pagesVisited: [],
        pageReadingSeconds: {},
        sectionReadingSeconds: {},
        sectionVisits: {}
      }

  const secs = Math.max(0, Number(delta.seconds) || 0)
  if (secs <= 0 && !delta.isNewPage && !delta.isNewSession) return base

  base.totalReadingSeconds += secs
  if (delta.at > 0) base.lastReadAt = delta.at
  if (delta.page > 0) base.lastReadPage = delta.page

  if (delta.page > 0) {
    const key = String(delta.page)
    base.pageReadingSeconds[key] = (base.pageReadingSeconds[key] ?? 0) + secs
    if (!base.pagesVisited.includes(delta.page)) base.pagesVisited.push(delta.page)
  }

  if (delta.sectionKey) {
    base.sectionReadingSeconds[delta.sectionKey] =
      (base.sectionReadingSeconds[delta.sectionKey] ?? 0) + secs
    if (delta.isNewPage || delta.isNewSession) {
      base.sectionVisits[delta.sectionKey] = (base.sectionVisits[delta.sectionKey] ?? 0) + 1
    }
  }

  if (delta.isNewSession) base.sessionCount = (base.sessionCount ?? 0) + 1
  base.readingProgress = computeReadingProgress(base)
  return base
}

/** 阅读覆盖比例：已访问页数 / 总页数。没有页数时退化为是否有阅读记录。 */
export function computeReadingProgress(stats: ReadingStats): number {
  const total = stats.pageCount ?? 0
  if (total > 0) {
    return Math.min(1, (stats.pagesVisited?.length ?? 0) / total)
  }
  return (stats.pagesVisited?.length ?? 0) > 0 ? 1 : 0
}

/**
 * 生成热度区段：优先使用真实 PDF 目录/书签（不虚构章节名），
 * 无法可靠识别章节时按页码回退。
 */
export function buildSegments(
  outline: ReadingSegment[] | undefined,
  pageCount: number
): ReadingSegment[] {
  const valid = (outline ?? []).filter(
    (seg) => seg.label && seg.startPage > 0 && seg.endPage >= seg.startPage
  )
  if (valid.length > 0) {
    // 目录可能只覆盖部分页面，把尾部未覆盖页补成真实的页码区段，不编造章节名。
    const sorted = [...valid].sort((a, b) => a.startPage - b.startPage)
    const result: ReadingSegment[] = []
    let cursor = 1
    for (const seg of sorted) {
      if (seg.startPage > cursor) {
        result.push({
          key: `pages-${cursor}-${seg.startPage - 1}`,
          label: `第 ${cursor}–${seg.startPage - 1} 页`,
          startPage: cursor,
          endPage: seg.startPage - 1,
          fromOutline: false
        })
      }
      result.push(seg)
      cursor = Math.max(cursor, seg.endPage + 1)
    }
    if (pageCount > 0 && cursor <= pageCount) {
      result.push({
        key: `pages-${cursor}-${pageCount}`,
        label: `第 ${cursor}–${pageCount} 页`,
        startPage: cursor,
        endPage: pageCount,
        fromOutline: false
      })
    }
    return result
  }

  const pages = Math.max(1, pageCount || 1)
  return Array.from({ length: pages }, (_, index) => {
    const page = index + 1
    return {
      key: `page-${page}`,
      label: `第 ${page} 页`,
      startPage: page,
      endPage: page,
      fromOutline: false
    }
  })
}

/** 汇总某区段的累计停留秒数（章节优先，回退到该区段覆盖的页）。 */
export function segmentSeconds(stats: ReadingStats, segment: ReadingSegment): number {
  if (segment.fromOutline && typeof stats.sectionReadingSeconds?.[segment.key] === 'number') {
    return stats.sectionReadingSeconds[segment.key]
  }
  let total = 0
  for (let page = segment.startPage; page <= segment.endPage; page += 1) {
    total += stats.pageReadingSeconds?.[String(page)] ?? 0
  }
  return total
}

export function segmentVisits(stats: ReadingStats, segment: ReadingSegment): number {
  if (segment.fromOutline) return stats.sectionVisits?.[segment.key] ?? 0
  return segmentSeconds(stats, segment) > 0 ? 1 : 0
}

/**
 * 热度强度：对数缩放 + 高分位归一化，避免某个区段极端停留时间
 * 把其他所有区段压成几乎相同的浅色。
 * 返回 0 表示未访问，>0 表示已访问（最低给 0.28 保证与浅灰可区分）。
 */
export function computeHeatIntensity(seconds: number, peers: number[]): number {
  if (!seconds || seconds <= 0) return 0
  const positive = peers.filter((value) => value > 0).map((value) => Math.log1p(value))
  if (positive.length === 0) return 0.6
  positive.sort((a, b) => a - b)
  // 用 75 分位而非最大值作基准：单个超长区段不会压平其余区段。
  const index = Math.min(positive.length - 1, Math.floor((positive.length - 1) * 0.75))
  const reference = Math.max(positive[index], Math.log1p(1))
  const ratio = Math.log1p(seconds) / reference
  return Math.max(0.28, Math.min(1, ratio))
}

/** 由基础色系与强度生成实际 CSS 颜色；未访问固定浅灰。 */
export function heatSegmentColor(base: HeatColorName | undefined, intensity: number): string {
  if (intensity <= 0) return '#e9e9e9'
  const palette = heatPalette(base)
  if (palette.sat === 0) {
    const light = 78 - 52 * intensity
    return `hsl(0, 0%, ${light.toFixed(1)}%)`
  }
  const saturation = palette.sat * (0.55 + 0.45 * intensity)
  const light = 82 - 46 * intensity
  return `hsl(${palette.hue}, ${saturation.toFixed(1)}%, ${light.toFixed(1)}%)`
}

/** 生成热度条渲染所需的分段视图数据。 */
export function buildHeatView(
  stats: ReadingStats | undefined,
  pageCount: number
): Array<{
  key: string
  label: string
  seconds: number
  visits: number
  intensity: number
  color: string
  weight: number
}> {
  const s: ReadingStats = stats ?? EMPTY_READING
  const segments = buildSegments(s.segments, pageCount || s.pageCount || 1)
  const secondsList = segments.map((seg) => segmentSeconds(s, seg))
  return segments.map((seg, index) => {
    const seconds = secondsList[index]
    const intensity = computeHeatIntensity(seconds, secondsList)
    return {
      key: seg.key,
      label: seg.label,
      seconds,
      visits: segmentVisits(s, seg),
      intensity,
      color: heatSegmentColor(s.heatColor, intensity),
      weight: Math.max(1, seg.endPage - seg.startPage + 1)
    }
  })
}
