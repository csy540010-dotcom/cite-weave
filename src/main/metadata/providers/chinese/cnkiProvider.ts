/**
 * CNKI（中国知网）Provider。
 *
 * 移植自 Jasminum（AGPL-3.0-or-later）src/modules/services/cnki.ts 的检索表达式、
 * 查询 JSON 与结果表格解析逻辑。
 *
 * 人工验证流程（对应 Jasminum 的 CookieSandbox 弹窗，采用合规实现）：
 * - 用户先在「CNKI 人工验证」窗口里自己完成登录 / 验证码（窗口加载 CNKI 页面，原样呈现）；
 * - 用户确认完成后，请求通过该 session 的 `session.fetch()` 发起，
 *   由站点自己下发的 Cookie 生效——我们从不读取、不复制、不导出 Cookie；
 * - 不注入脚本、不自动点击、不自动提交表单、不绕过验证码。
 * - 若当前会话尚未通过人工验证，Provider 抛出带 `needsVerification` 的错误，
 *   由上层提示用户打开验证窗口。
 */

import type { ChineseProvider, ChineseProviderResult, ChineseSearchQuery } from './types'
import {
  cnkiSession,
  invalidateCnkiVerification,
  waitForCnkiVerification,
  extractVerificationUrl
} from './cnkiVerification'

const CNKI_MAINLAND_URL = 'https://kns.cnki.net/kns8s/brief/grid'

function formEncode(data: Record<string, unknown>): string {
  const params = new URLSearchParams()
  const walk = (obj: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(obj)) {
      if (value === undefined || value === null) continue
      if (typeof value === 'object' && !Array.isArray(value)) {
        walk(value as Record<string, unknown>)
      } else {
        params.append(key, String(value))
      }
    }
  }
  walk(data)
  return params.toString()
}

/** 复用 Jasminum 的 CNKI 检索表达式：标题精确匹配，可附带作者。 */
export function buildCNKISearchExpression(title: string, author?: string): string {
  let expression = `TI %= '${title.replace(/'/g, "\\'")}'`
  if (author) expression += ` AND AU='${author.replace(/'/g, "\\'")}'`
  return expression
}

/** 大陆站点查询 JSON（来自 Jasminum，isMainlandChina=true 分支）。 */
export function buildCNKIQueryPayload(expression: string): Record<string, unknown> {
  const escaped = expression.replace(/'/g, '&#39;')
  return {
    boolSearch: 'true',
    QueryJson: {
      Platform: '',
      Resource: 'CROSSDB',
      Classid: 'WD0FTY92',
      Products: '',
      QNode: {
        QGroup: [
          {
            Key: 'Subject',
            Title: '',
            Logic: 0,
            Items: [
              {
                Key: 'Expert',
                Title: '',
                Logic: 0,
                Field: 'EXPERT',
                Operator: 0,
                Value: expression,
                Value2: ''
              }
            ],
            ChildItems: []
          },
          { Key: 'ControlGroup', Title: '', Logic: 0, Items: [], ChildItems: [] }
        ]
      },
      ExScope: '1',
      SearchType: 4,
      Rlang: 'CHINESE',
      KuaKuCode:
        'YSTT4HG0,LSTPFY1C,JUP3MUPD,MPMFIG1A,WQ0UVIAA,BLZOG7CK,PWFIRAGL,EMRPGLPA,NLBO1Z6R,NN3FJMUV',
      SearchFrom: 1
    },
    pageNum: '1',
    pageSize: '20',
    sortField: '',
    sortType: '',
    dstyle: 'listmode',
    productStr:
      'YSTT4HG0,LSTPFY1C,RMJLXHZ3,JQIRZIYA,JUP3MUPD,1UR4K4HZ,BPBAFJ5S,R79MZMCB,MPMFIG1A,WQ0UVIAA,NB3BWEHK,XVLO76FD,HR1YT1Z9,BLZOG7CK,PWFIRAGL,EMRPGLPA,J708GVCE,ML4DRIDX,NLBO1Z6R,NN3FJMUV,',
    aside: `(${escaped})`,
    searchFrom: '资源范围：总库;++中英文扩展;++时间范围：更新时间：不限;++',
    CurPage: '1'
  }
}

/** 解析 CNKI 结果表格 HTML 行（来自 Jasminum 的 table.result-table-list > tbody > tr）。 */
export function parseCNKIResultHtml(html: string): ChineseProviderResult[] {
  const results: ChineseProviderResult[] = []
  if (!html) return results
  if (/验证码|captcha|安全验证|知网节超时验证/i.test(html.slice(0, 2000)) && !/result-table-list/.test(html)) {
    return results
  }

  const rows = html.split(/<tr[^>]*>/i).slice(1)
  for (const row of rows) {
    if (!/class="[^"]*result-table-list|name/gi.test(row) && !/<td/i.test(row)) continue
    const titleCell = /<td[^>]*class="[^"]*name[^"]*"[^>]*>([\s\S]*?)<\/td>/i.exec(row)
    const titleMatch = titleCell
      ? /<a[^>]*>([\s\S]*?)<\/a>/i.exec(titleCell[1])
      : null
    const title = titleMatch ? stripTags(titleMatch[1]) : ''
    if (!title) continue

    const authorCell = /<td[^>]*class="[^"]*author[^"]*"[^>]*>([\s\S]*?)<\/td>/i.exec(row)
    const authorText = authorCell ? stripTags(authorCell[1]) : ''
    const authors = authorText
      .split(/[，,;；\s]+/)
      .map((name) => name.trim())
      .filter((name) => name.length >= 2)

    const sourceCell = /<td[^>]*class="[^"]*source[^"]*"[^>]*>([\s\S]*?)<\/td>/i.exec(row)
    const journal = sourceCell ? stripTags(sourceCell[1]) : ''

    const dateCell = /<td[^>]*class="[^"]*date[^"]*"[^>]*>([\s\S]*?)<\/td>/i.exec(row)
    const dateText = dateCell ? stripTags(dateCell[1]) : ''
    const year = /((?:19|20)\d{2})/.exec(dateText)?.[1] ?? ''

    const linkMatch = /<a[^>]*href="([^"]+)"[^>]*class="[^"]*fz14[^"]*"|<a[^>]*class="[^"]*fz14[^"]*"[^>]*href="([^"]+)"/i.exec(row)
    let url = linkMatch?.[1] || linkMatch?.[2] || ''
    if (url && !url.startsWith('http')) url = `https://kns.cnki.net${url}`

    const exportIdMatch = /<input[^>]*value="([^"]+)"[^>]*>/i.exec(row)
    results.push({
      source: 'cnki',
      sourceLabel: 'CNKI',
      title,
      rawTitle: title,
      authors,
      journal: journal || undefined,
      publisher: '中国知网',
      year: year || undefined,
      url,
      articleId: exportIdMatch?.[1] || undefined,
      itemType: 'journalArticle'
    })
  }
  return results
}

function stripTags(text: string): string {
  return text
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 当前是否可用 session.fetch（仅 Electron 主进程环境存在）。 */
function canUseSessionFetch(): boolean {
  try {
    return typeof (cnkiSession() as unknown as { fetch?: unknown }).fetch === 'function'
  } catch {
    return false
  }
}

/**
 * 用已验证的 CNKI session 发起检索请求。
 * 若尚未完成人工验证，抛出 needsVerification 错误（不放行未验证请求）。
 */
async function fetchCNKIByVerifiedSession(
  expression: string,
  signal?: AbortSignal
): Promise<string | null> {
  // 非 Electron 环境（如验收脚本 Node）无法用 session.fetch → 明确需要验证。
  if (!canUseSessionFetch()) {
    const error = new Error('CNKI 需要人工验证后才能检索') as Error & {
      httpStatus?: number
      needsVerification?: boolean
    }
    error.httpStatus = 403
    error.needsVerification = true
    throw error
  }

  const body = formEncode(buildCNKIQueryPayload(expression))
  const baseHeaders: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:147.0) Gecko/20100101 Firefox/147.0',
    Accept: '*/*',
    'Accept-Language': 'zh-CN,en-US;q=0.9,en;q=0.8',
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
    'X-Requested-With': 'XMLHttpRequest',
    Origin: 'https://kns.cnki.net',
    Referer: 'https://kns.cnki.net/kns8s/defaultresult/index'
  }

  // 最多重试一次：首次被 403 → 打开验证页（带 returnUrl）→ 用户过滑块 → 同一会话重试。
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await cnkiSession().fetch(CNKI_MAINLAND_URL, {
        method: 'POST',
        signal,
        headers: baseHeaders,
        body
      })
      if (response.ok) return await response.text()

      if (response.status === 403 && attempt === 0) {
        // Jasminum：403 响应的 message 就是带 returnUrl 的验证页地址。
        let verificationUrl: string | undefined
        try {
          const payload = (await response.json()) as { message?: string }
          verificationUrl = extractVerificationUrl(payload?.message ?? '') ?? undefined
        } catch {
          /* 非 JSON 时用首页兜底 */
        }
        const ok = await waitForCnkiVerification(verificationUrl)
        if (!ok) return null
        continue // 用同一会话重试一次
      }
      if (response.status === 403) invalidateCnkiVerification()
      return null
    } catch {
      return null
    }
  }
  return null
}

export const cnkiProvider: ChineseProvider = {
  id: 'cnki',
  label: 'CNKI',
  configured: true,
  async search(query: ChineseSearchQuery, signal?: AbortSignal): Promise<ChineseProviderResult[]> {
    console.log('[CiteWeave CNKI] 开始检索', query.title.slice(0, 40))
    const expression = buildCNKISearchExpression(query.title, query.author)
    const html = await fetchCNKIByVerifiedSession(expression, signal)
    console.log('[CiteWeave CNKI] 检索结果', html === null ? 'null' : html.length + ' bytes')
    if (html === null) return []
    return parseCNKIResultHtml(html)
  }
}
