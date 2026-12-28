/**
 * DOI 对应的开放获取 PDF 获取（仅主进程）。
 *
 * 数据来源：OpenAlex work 的 best_oa_location / locations[].pdf_url。
 * 只对开放获取链接发起下载；不绕过订阅、登录或付费墙。
 * 只接受 HTTPS、Content-Type 或文件头确认为 PDF 的响应，且限制大小。
 */
import { isValidDoi, normalizeDoi } from './referenceParser.ts'

const OPENALEX_WORK_ENDPOINT = 'https://api.openalex.org/works/doi:'
const MAX_PDF_BYTES = 25 * 1024 * 1024
const USER_AGENT = 'CiteWeave/1.0 (open access pdf import)'

export type OpenPdfStatus =
  | 'found'
  | 'not-open-access'
  | 'not-found'
  | 'invalid-doi'
  | 'invalid-format'
  | 'too-large'
  | 'http-error'
  | 'network'

export type OpenPdfFetchResult = {
  status: OpenPdfStatus
  fileName?: string
  bytes?: number[]
  source?: string
  error?: string
}

function safeFileName(titleHint: string, doi: string): string {
  const base = (titleHint || doi)
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90)
  return `${base || 'document'}.pdf`
}

function safePdfUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) return ''
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'https:') return ''
    const host = url.hostname.toLowerCase()
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) return ''
    return url.toString()
  } catch {
    return ''
  }
}

function failure(status: OpenPdfStatus, error: string): OpenPdfFetchResult {
  return { status, error }
}

/**
 * 按 DOI 查找开放获取 PDF 并下载真实字节；任何非 PDF 响应都不落盘。
 * pdfUrlHint 为参考文献列表已知的开放获取 PDF 地址（仅接受 https 公网地址），
 * 即使条目没有 DOI 也可尝试直接下载；有 DOI 时仍会并入 OpenAlex 返回的全部候选地址。
 */
export async function fetchOpenAccessPdf(
  rawDoi: string,
  titleHint = '',
  pdfUrlHint = ''
): Promise<OpenPdfFetchResult> {
  const doi = normalizeDoi(rawDoi)
  const validDoi = isValidDoi(doi)
  const candidates: string[] = []
  const add = (value: unknown): void => {
    const url = safePdfUrl(value)
    if (url && !candidates.includes(url)) candidates.push(url)
  }
  add(pdfUrlHint)
  if (!validDoi && candidates.length === 0) {
    return failure('invalid-doi', 'DOI 格式不正确，且没有可用的开放获取 PDF 地址。')
  }

  if (validDoi) {
    let meta: any = null
    try {
      const response = await fetch(`${OPENALEX_WORK_ENDPOINT}${encodeURIComponent(doi)}`, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(12000)
      })
      if (response.status === 404) {
        if (candidates.length === 0) {
          return failure('not-found', 'OpenAlex 未收录该 DOI，无法定位开放 PDF。')
        }
      } else if (!response.ok) {
        if (candidates.length === 0) {
          return failure('http-error', `OpenAlex 查询失败（HTTP ${response.status}）。`)
        }
      } else {
        meta = await response.json()
      }
    } catch (error) {
      if (candidates.length === 0) {
        return failure('network', error instanceof Error ? error.message : '网络请求失败')
      }
    }

    if (meta) {
      add(meta?.best_oa_location?.pdf_url)
      add(meta?.primary_location?.pdf_url)
      if (Array.isArray(meta?.locations)) {
        for (const location of meta.locations) add(location?.pdf_url)
      }
      if (candidates.length === 0) {
        const isOa = meta?.open_access?.is_oa === true
        return failure(
          isOa ? 'not-found' : 'not-open-access',
          isOa
            ? '该文献标记为开放获取，但 OpenAlex 未提供可直接下载的 PDF 地址。'
            : '该文献未标记为开放获取；CiteWeave 不会绕过订阅限制下载 PDF。'
        )
      }
    }
  }

  if (candidates.length === 0) {
    return failure('not-found', '未找到可下载的开放获取 PDF 地址。')
  }

  let lastError = ''
  for (const url of candidates) {
    try {
      const response = await fetch(url, {
        headers: { Accept: 'application/pdf', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(30000)
      })
      if (!response.ok) {
        lastError = `PDF 来源返回 HTTP ${response.status}`
        continue
      }
      const declared = Number(response.headers.get('content-length') ?? 0)
      if (Number.isFinite(declared) && declared > MAX_PDF_BYTES) {
        return { status: 'too-large', error: `PDF 超过 ${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB 上限，未下载。` }
      }
      const buffer = Buffer.from(await response.arrayBuffer())
      if (buffer.length > MAX_PDF_BYTES) {
        return { status: 'too-large', error: `PDF 超过 ${Math.round(MAX_PDF_BYTES / 1024 / 1024)} MB 上限，未下载。` }
      }
      if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
        lastError = '来源返回的内容不是 PDF 文件'
        continue
      }
      return {
        status: 'found',
        fileName: safeFileName(titleHint, doi),
        bytes: Array.from(buffer),
        source: new URL(url).hostname
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'PDF 下载失败'
    }
  }

  return { status: 'network', error: lastError || '开放 PDF 下载失败' }
}
