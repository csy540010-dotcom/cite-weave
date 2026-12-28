/**
 * 中华医学期刊（Yiigle）Provider。
 *
 * 移植自 Jasminum（AGPL-3.0-or-later）src/modules/services/yiigle.ts
 * 的检索 URL 与结果解析思路。Jasminum 依赖 Zotero 的 HiddenBrowser 渲染页面，
 * Electron 主进程改为直接 HTTP 请求 + 结果 HTML 解析（正则提取，不依赖 DOM 库）。
 * 若站点返回验证码/403，按失败记录，不绕过。
 */

import type { ChineseProvider, ChineseProviderResult, ChineseSearchQuery } from './types'

const YIIGLE_SEARCH_BASE = 'https://www.yiigle.com/Paper/Search'

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
}

function stripTags(text: string): string {
  return decodeHtmlEntities(text.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()
}

/**
 * 解析 Yiigle 搜索结果页。
 * 页面结构（参考 Jasminum 选择器）：
 *   div.s_searchResult_li.el-row
 *     a[title].el-link--default            → 标题 / 链接
 *     a[href*="rs.yiigle.com/cmaid/"]      → 文章 URL（末尾 cmaid）
 *     span > samp                          → 引用量
 *     div.s_searchResult_li_author.el-row  → 作者信息
 */
export function parseYiigleSearchHtml(html: string): ChineseProviderResult[] {
  const results: ChineseProviderResult[] = []
  if (!html) return results

  // 逐块提取：以 cmaid 链接作为结果锚点
  const linkRegex = /<a[^>]*href="([^"]*rs\.yiigle\.com\/cmaid\/(\d+)[^"]*)"[^>]*>/gi
  const seen = new Set<string>()
  let match: RegExpExecArray | null
  while ((match = linkRegex.exec(html)) !== null) {
    const url = decodeHtmlEntities(match[1])
    const cmaid = match[2]
    if (seen.has(cmaid)) continue
    seen.add(cmaid)

    // 在链接附近（前后 1500 字符）寻找标题与作者
    const windowStart = Math.max(0, match.index - 1500)
    const windowEnd = Math.min(html.length, match.index + 1500)
    const context = html.slice(windowStart, windowEnd)

    const titleMatch = /title="([^"]{3,200})"/.exec(context)
    const title = titleMatch ? stripTags(titleMatch[1]) : ''
    if (!title) continue

    const authorMatch = /s_searchResult_li_author[^>]*>(.*?)<\/div>/is.exec(context)
    const authorText = authorMatch ? stripTags(authorMatch[1]) : ''
    const authors = authorText
      .split(/[，,;；、]/)
      .map((name) => name.replace(/\s+/g, ' ').trim())
      .filter((name) => name.length >= 2 && name.length <= 40)
      .slice(0, 20)

    const jtypeMatch = /w_span[^>]*>(.*?)<\/span>/is.exec(context)
    const journal = jtypeMatch ? stripTags(jtypeMatch[1]) : ''

    results.push({
      source: 'yiigle',
      sourceLabel: '中华医学期刊',
      title,
      rawTitle: title,
      authors,
      journal: journal || undefined,
      url,
      articleId: cmaid,
      itemType: 'journalArticle'
    })
  }
  return results
}

export const yiigleProvider: ChineseProvider = {
  id: 'yiigle',
  label: '中华医学期刊',
  configured: true,
  async search(query: ChineseSearchQuery, signal?: AbortSignal): Promise<ChineseProviderResult[]> {
    const url = `${YIIGLE_SEARCH_BASE}?type=&q=${encodeURIComponent(query.title)}&searchType=pt`
    const response = await fetch(url, {
      signal,
      headers: {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0'
      }
    })
    if (!response.ok) {
      const error = new Error(`Yiigle HTTP ${response.status}`)
      ;(error as Error & { httpStatus?: number }).httpStatus = response.status
      throw error
    }
    const html = await response.text()
    if (/请登录|验证码|captcha|安全验证/i.test(html.slice(0, 3000)) && !/s_searchResult_li/.test(html)) {
      const error = new Error('Yiigle 返回验证/登录页')
      ;(error as Error & { httpStatus?: number }).httpStatus = 403
      throw error
    }
    return parseYiigleSearchHtml(html)
  }
}
