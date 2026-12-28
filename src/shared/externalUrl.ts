/**
 * 外部链接规范化：补齐协议头（https / doi），供内置浏览器、系统外部浏览器与热区跳转共用。
 * 无法识别为链接时返回空串，调用方自行决定是否回退到搜索或保持禁用。
 */
const SCHEME_RE = /^(https?:\/\/|mailto:)/i
const PROTOCOL_RELATIVE_RE = /^\/\//
const DOI_PREFIX_RE = /^doi:\s*/i
const BARE_DOI_RE = /^10\.\d{4,9}\/\S+$/
const HOST_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i

export function normalizeExternalUrl(input: string | null | undefined): string {
  const raw = (input ?? '').trim()
  if (!raw) return ''
  if (SCHEME_RE.test(raw)) return raw
  if (PROTOCOL_RELATIVE_RE.test(raw)) return `https:${raw}`
  if (DOI_PREFIX_RE.test(raw)) {
    const doi = raw.replace(DOI_PREFIX_RE, '').trim()
    return doi ? `https://doi.org/${encodeURI(doi)}` : ''
  }
  if (BARE_DOI_RE.test(raw)) return `https://doi.org/${encodeURI(raw)}`
  if (/^www\./i.test(raw) || HOST_RE.test(raw)) return `https://${raw}`
  return ''
}
