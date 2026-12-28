/**
 * NCPSSD（国家哲学社会科学文献中心）Provider。
 *
 * 移植自 Jasminum（AGPL-3.0-or-later）src/modules/services/ncpssd.ts
 * 的检索表达式构建、表单编码、响应映射逻辑，移除 Zotero.Translate 依赖。
 */

import type { ChineseProvider, ChineseProviderResult, ChineseSearchQuery } from './types'

export const NCPSSD_BASE_URL = 'https://www.ncpssd.cn'
export const NCPSSD_SEARCH_URL = `${NCPSSD_BASE_URL}/searchHandler/search`

const CHINESE_JOURNAL_ARTICLE = '中文期刊文章'
const SEARCH_SORT = 'synUpdateType|DESC,date|DESC,ik_subject|DESC,id|DESC'

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function escapeSearchValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function stringValue(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? `${value}`.trim() : ''
}

function getPages(row: Record<string, unknown>): string {
  const begin = stringValue(row.beginpage)
  const end = stringValue(row.endpage)
  if (begin && end && begin !== end) return `${begin}-${end}`
  return begin || end
}

/** 表单编码（替代 Jasminum 的 jsonToFormUrlEncoded，后者内部依赖 Zotero 的 form 编码）。 */
function formUrlEncode(data: Record<string, string | number>): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(data)) params.append(key, String(value))
  return params.toString()
}

export function buildNCPSSDSearchExpression(title: string): string | null {
  const normalizedTitle = normalizeWhitespace(title)
  if (!normalizedTitle) return null
  const escapedTitle = escapeSearchValue(normalizedTitle)
  return `(IKTE="${escapedTitle}" OR IKPYTE="${escapedTitle}" OR IKET="${escapedTitle}") AND TYPE="${CHINESE_JOURNAL_ARTICLE}"`
}

export function buildNCPSSDArticleURL(articleID: string): string {
  return (
    `${NCPSSD_BASE_URL}/Literature/articleinfo` +
    `?id=${encodeURIComponent(articleID)}` +
    '&type=journalArticle' +
    `&typename=${encodeURIComponent(CHINESE_JOURNAL_ARTICLE)}` +
    '&nav=0&barcodenum='
  )
}

export function mapNCPSSDSearchResponse(response: unknown): ChineseProviderResult[] {
  const envelope = asRecord(response)
  if (!envelope || envelope.result !== true || Number(envelope.code) !== 200) return []

  const data = asRecord(envelope.data)
  if (!data || !Array.isArray(data.rows)) return []

  const seen = new Set<string>()
  const results: ChineseProviderResult[] = []

  for (const value of data.rows) {
    const row = asRecord(value)
    if (!row || stringValue(row.type) !== CHINESE_JOURNAL_ARTICLE) continue

    const articleID = stringValue(row.data_id) || stringValue(row.id)
    const articleTitle = stringValue(row.title)
    if (!articleID || !articleTitle || seen.has(articleID)) continue
    seen.add(articleID)

    const author = stringValue(row.creator)
    const journal = stringValue(row.cbw_name)
    const year = stringValue(row.years)

    results.push({
      source: 'ncpssd',
      sourceLabel: 'NCPSSD',
      title: articleTitle,
      rawTitle: articleTitle,
      authors: author ? author.split(/[，,;；]/).map((name) => name.trim()).filter(Boolean) : [],
      journal,
      year,
      volume: stringValue(row.volume),
      issue: stringValue(row.period),
      pages: getPages(row),
      doi: stringValue(row.doi),
      url: buildNCPSSDArticleURL(articleID),
      articleId: articleID,
      itemType: 'journalArticle'
    })
  }

  return results
}

export const ncpssdProvider: ChineseProvider = {
  id: 'ncpssd',
  label: 'NCPSSD',
  configured: true,
  async search(query: ChineseSearchQuery, signal?: AbortSignal): Promise<ChineseProviderResult[]> {
    const expression = buildNCPSSDSearchExpression(query.title)
    if (!expression) return []

    const body = formUrlEncode({
      search: expression,
      pageNum: 1,
      pageSize: 20,
      sort: SEARCH_SORT,
      sType: 0,
      ajaxKeys: query.title.trim(),
      customShowCondition: `题名="${query.title.trim()}"`
    })

    const response = await fetch(NCPSSD_SEARCH_URL, {
      method: 'POST',
      signal,
      headers: {
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
        Origin: NCPSSD_BASE_URL,
        Referer: `${NCPSSD_BASE_URL}/Literature/articlelist`,
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0',
        'X-Requested-With': 'XMLHttpRequest'
      },
      body
    })
    if (!response.ok) {
      const error = new Error(`NCPSSD HTTP ${response.status}`)
      ;(error as Error & { httpStatus?: number }).httpStatus = response.status
      throw error
    }
    let parsed: unknown
    try {
      parsed = await response.json()
    } catch {
      return []
    }
    return mapNCPSSDSearchResponse(parsed)
  }
}
