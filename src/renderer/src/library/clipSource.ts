/**
 * 文章条目的来源角标（文章库「类型」列的小方块）：
 * 按来源站点区分，不再统一写「剪」——
 * 小红书「红」、哔哩哔哩「B」、抖音「D」、微信公众号「公」，其它网页剪藏保留「剪」。
 */
export type ClipSourceTone = 'xhs' | 'bili' | 'douyin' | 'wechat' | 'clip'

export type ClipSourceInfo = {
  /** 角标里的单字/字母 */
  mark: string
  /** 悬浮提示用的来源名称 */
  label: string
  tone: ClipSourceTone
}

type ClipSourceRecord = {
  link?: string
  clipSite?: string
  source?: string
  tags?: string[]
  keywords?: string[]
  metadata?: { tags?: string[]; keywords?: string[] }
}

const SOURCE_RULES: Array<{
  tone: ClipSourceTone
  mark: string
  label: string
  host: RegExp
  text: RegExp
}> = [
  {
    tone: 'xhs',
    mark: '红',
    label: '小红书',
    host: /(^|\.)(xiaohongshu\.com|xhslink\.com)$/i,
    text: /小红书|xiaohongshu|xhslink|\bxhs\b/i
  },
  {
    tone: 'bili',
    mark: 'B',
    label: '哔哩哔哩',
    host: /(^|\.)(bilibili\.com|b23\.tv)$/i,
    text: /哔哩哔哩|bilibili|b23\.tv|b站/i
  },
  {
    tone: 'douyin',
    mark: 'D',
    label: '抖音',
    host: /(^|\.)(douyin\.com|iesdouyin\.com)$/i,
    text: /抖音|douyin/i
  },
  {
    tone: 'wechat',
    mark: '公',
    label: '微信公众号',
    host: /(^|\.)(mp\.weixin\.qq\.com|weixin\.qq\.com)$/i,
    text: /公众号|微信文章|mp\.weixin|weixin\.qq/i
  }
]

function hostOf(raw?: string): string {
  if (!raw) return ''
  try {
    const url = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`)
    return url.hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** 优先按原文链接的域名判断来源；没有链接时再用站点/来源/标签文字兜底。 */
export function clipSourceOf(record: ClipSourceRecord): ClipSourceInfo {
  const host = hostOf(record.link)
  if (host) {
    const byHost = SOURCE_RULES.find((rule) => rule.host.test(host))
    if (byHost) return { mark: byHost.mark, label: byHost.label, tone: byHost.tone }
  }
  const text = [
    record.clipSite,
    record.source,
    ...(record.tags ?? []),
    ...(record.keywords ?? []),
    ...(record.metadata?.tags ?? []),
    ...(record.metadata?.keywords ?? [])
  ]
    .filter((item): item is string => Boolean(item && item.trim()))
    .join(' ')
  if (text) {
    const byText = SOURCE_RULES.find((rule) => rule.text.test(text))
    if (byText) return { mark: byText.mark, label: byText.label, tone: byText.tone }
  }
  return { mark: '剪', label: '网页剪藏', tone: 'clip' }
}
