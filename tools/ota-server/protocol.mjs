/**
 * Expo Updates 协议 v1 的纯函数实现（设计参考 https://docs.expo.dev/technical-specs/expo-updates-1/ ）。
 *
 * 不依赖任何第三方包，也不碰文件系统 / 网络，方便 server.mjs、publish.mjs 与 node:test 直接复用。
 * 关键约定（与 expo-updates 58.0.25 Android 源码核对过）：
 * - manifest 响应必需头：expo-protocol-version: 1、expo-sfv-version: 0、
 *   expo-manifest-filters、expo-server-defined-headers、cache-control: private, max-age=0，
 *   以及 content-type（application/expo+json 或 application/json）。
 * - expo-manifest-filters / expo-server-defined-headers 是 Expo SFV-0 字典；没有过滤条件 / 自定义头时
 *   按 RFC 8941 / Expo SFV-0 的空字典序列化写空字符串。客户端
 *   （expo-updates android 的 ResponseHeaderData.headerDictionaryToJSONObject）用
 *   expo.modules.structuredheaders.Parser 解析，空字符串解析结果为 {}（不抛异常）。
 * - 资产 hash = 文件内容的 SHA-256（base64url，无 `=` 填充），客户端下载后会校验。
 * - 无可用更新返回 204（客户端 parseRemoteUpdateResponse 在 204 + protocolVersion>0 时视为 no-op）。
 */
import { createHash } from 'node:crypto'

export const PROTOCOL_VERSION = 1
export const SFV_VERSION = 0
export const SUPPORTED_PLATFORMS = ['android']

export const MANIFEST_CONTENT_TYPE = 'application/expo+json'
export const JSON_CONTENT_TYPE = 'application/json'

/**
 * 客户端（expo-updates / expo-asset）会用 manifest 里的 key 拼本地文件名，必须是安全单段文件名。
 * 首字符允许 base64url 的 `-` / `_`（SHA-256 base64url 可能以它们开头），但不允许 `.` 开头、`..`、路径分隔符。
 */
export const ASSET_FILE_RE = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/

const CONTENT_TYPES = {
  hbc: 'application/javascript',
  js: 'application/javascript',
  mjs: 'application/javascript',
  json: 'application/json',
  map: 'application/json',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  ttf: 'font/ttf',
  otf: 'font/otf',
  woff: 'font/woff',
  woff2: 'font/woff2',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
  html: 'text/html; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  css: 'text/css; charset=utf-8',
  wasm: 'application/wasm',
  zip: 'application/zip'
}

/** 去掉扩展名前导的点并转小写（`".PNG"` → `"png"`） */
export function normalizeFileExtension(ext) {
  return String(ext ?? '')
    .trim()
    .replace(/^\.+/, '')
    .toLowerCase()
}

/** 按扩展名（带不带点都行）给出 MIME 类型，未知类型回退 application/octet-stream */
export function contentTypeForExtension(ext) {
  const clean = normalizeFileExtension(ext)
  return CONTENT_TYPES[clean] || 'application/octet-stream'
}

/** 资产文件内容的 SHA-256（base64url，无 `=` 填充） */
export function sha256Base64Url(data) {
  return createHash('sha256').update(data).digest('base64url')
}

/** 文件内容的 MD5（十六进制），与 Expo 官方示例服务端给 launchAsset / asset 生成 key 的方式一致 */
export function md5Hex(data) {
  return createHash('md5').update(data).digest('hex')
}

/** 拼 URL：去掉 base 结尾的 `/` 与相对路径开头的 `/`，避免出现双斜杠 */
export function joinUrl(base, ...segments) {
  const left = String(base ?? '').replace(/\/+$/, '')
  const right = segments
    .map((segment) => String(segment ?? '').replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/')
  return right ? `${left}/${right}` : left
}

/** 资产落盘文件名：`<sha256 base64url>.<ext>`（发布后可长期缓存，内容寻址） */
export function assetFileName(hash, ext) {
  const clean = normalizeFileExtension(ext) || 'bin'
  return `${hash}.${clean}`
}

function assertNonEmptyString(value, name) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new TypeError(`buildManifest: ${name} 必须是非空字符串`)
  }
  return value
}

function assetUrl(publicBaseUrl, file) {
  const name = assertNonEmptyString(file, 'asset.file')
  if (!ASSET_FILE_RE.test(name)) {
    throw new TypeError(`buildManifest: 资产文件名不合法（只允许单段安全文件名）：${name}`)
  }
  return joinUrl(publicBaseUrl, 'assets', encodeURIComponent(name))
}

function assertHash(hash, label) {
  const value = assertNonEmptyString(hash, `${label}.hash`)
  if (!BASE64URL_RE.test(value)) {
    throw new TypeError(`buildManifest: ${label}.hash 必须是 base64url（无填充）字符串`)
  }
  return value
}

/**
 * 生成协议 v1 的 manifest 对象。
 *
 * @param {object} input
 * @param {string} input.id             UUID（crypto.randomUUID()）
 * @param {string} input.createdAt      ISO 8601 时间
 * @param {string} input.runtimeVersion 与 APK 的 runtimeVersion 一致
 * @param {string} input.publicBaseUrl  对外可访问的服务根地址（如 http://192.168.1.10:8787）
 * @param {{ key: string, hash: string, contentType: string, file: string }} input.bundle 入口 bundle（已落盘的资产文件名）
 * @param {Array<{ key: string, hash: string, contentType: string, fileExtension?: string, file: string }>} [input.assets]
 */
export function buildManifest({ id, createdAt, runtimeVersion, publicBaseUrl, bundle, assets = [] } = {}) {
  const manifestId = assertNonEmptyString(id, 'id')
  if (!UUID_RE.test(manifestId)) throw new TypeError(`buildManifest: id 必须是 UUID：${manifestId}`)
  const created = assertNonEmptyString(createdAt, 'createdAt')
  if (!Number.isFinite(Date.parse(created))) {
    throw new TypeError(`buildManifest: createdAt 必须是 ISO 8601 时间：${created}`)
  }
  const runtime = assertNonEmptyString(runtimeVersion, 'runtimeVersion')
  const base = assertNonEmptyString(publicBaseUrl, 'publicBaseUrl')
  if (!/^https?:\/\//i.test(base)) throw new TypeError(`buildManifest: publicBaseUrl 必须以 http(s):// 开头：${base}`)
  if (!bundle || typeof bundle !== 'object') throw new TypeError('buildManifest: 缺少 bundle')

  const launchAsset = {
    hash: assertHash(bundle.hash, 'bundle'),
    key: assertNonEmptyString(bundle.key, 'bundle.key'),
    contentType: assertNonEmptyString(bundle.contentType, 'bundle.contentType'),
    url: assetUrl(base, bundle.file)
  }

  if (!Array.isArray(assets)) throw new TypeError('buildManifest: assets 必须是数组')
  const manifestAssets = assets.map((asset, index) => {
    if (!asset || typeof asset !== 'object') throw new TypeError(`buildManifest: assets[${index}] 非法`)
    const label = `assets[${index}]`
    const result = {
      hash: assertHash(asset.hash, label),
      key: assertNonEmptyString(asset.key, `${label}.key`),
      contentType: assertNonEmptyString(asset.contentType, `${label}.contentType`)
    }
    const ext = normalizeFileExtension(asset.fileExtension)
    if (ext) result.fileExtension = `.${ext}`
    result.url = assetUrl(base, asset.file)
    return result
  })

  return {
    id: manifestId,
    createdAt: created,
    runtimeVersion: runtime,
    launchAsset,
    assets: manifestAssets,
    metadata: {},
    extra: {}
  }
}

/** manifest 200 响应的必需响应头（SFV 字典为空时写空字符串，表示空字典 `{}`） */
export function manifestHeaders({ contentType } = {}) {
  return {
    'expo-protocol-version': String(PROTOCOL_VERSION),
    'expo-sfv-version': String(SFV_VERSION),
    'expo-manifest-filters': '',
    'expo-server-defined-headers': '',
    'cache-control': 'private, max-age=0',
    'content-type': contentType || MANIFEST_CONTENT_TYPE
  }
}

/** 204（无可用更新）时仍然要带的协议头；204 不带 content-type */
export function noUpdateHeaders() {
  return {
    'expo-protocol-version': String(PROTOCOL_VERSION),
    'expo-sfv-version': String(SFV_VERSION),
    'expo-manifest-filters': '',
    'expo-server-defined-headers': '',
    'cache-control': 'private, max-age=0'
  }
}

/**
 * 按 RFC 7231 主动内容协商：本服务只提供 JSON 响应（application/expo+json 或 application/json），
 * 请求的 Accept 无法满足时返回 null（上层转 406）。
 */
export function negotiateManifestContentType(accept) {
  const raw = Array.isArray(accept) ? accept.join(',') : accept
  if (raw == null || String(raw).trim() === '') return MANIFEST_CONTENT_TYPE

  let best = null
  let bestScore = -1
  for (const part of String(raw).split(',')) {
    const pieces = part.split(';').map((piece) => piece.trim())
    const mediaType = (pieces.shift() || '').toLowerCase()
    if (!mediaType) continue
    let q = 1
    for (const piece of pieces) {
      const match = /^q\s*=\s*([0-9.]+)$/i.exec(piece)
      if (match) q = Number.parseFloat(match[1])
    }
    if (!Number.isFinite(q) || q <= 0) continue
    let candidate = null
    let specificity = 1
    if (mediaType === 'application/expo+json') candidate = 'application/expo+json'
    else if (mediaType === 'application/json') candidate = 'application/json'
    else if (mediaType === 'application/*') {
      candidate = 'application/expo+json'
      specificity = 0
    } else if (mediaType === '*/*') {
      candidate = 'application/expo+json'
      specificity = 0
    }
    if (!candidate) continue
    const score = q * 10 + specificity
    if (score > bestScore) {
      bestScore = score
      best = candidate
    }
  }
  return best
}

function compareCreatedAtDesc(a, b) {
  const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt)
  if (diff !== 0) return diff
  return String(b.id).localeCompare(String(a.id))
}

/**
 * 从已发布的更新里挑选要返回给客户端的 manifest。
 *
 * 返回 `{ status, manifest, contentType, reason }`：
 * - 404：expo-platform 不是 android（或缺失）
 * - 406：Accept 无法用 JSON manifest 响应满足
 * - 204：该 runtimeVersion 没有发布过更新 / 客户端已是最新（manifest 为 null）
 * - 200：同 runtimeVersion 里 createdAt 最新的 manifest
 */
export function selectUpdate({ updates = [], platform, runtimeVersion, accept, currentUpdateId } = {}) {
  const plat = typeof platform === 'string' ? platform.trim().toLowerCase() : ''
  if (!SUPPORTED_PLATFORMS.includes(plat)) {
    return {
      status: 404,
      manifest: null,
      contentType: JSON_CONTENT_TYPE,
      reason: `unsupported platform: ${plat || '(missing)'}`
    }
  }

  const contentType = negotiateManifestContentType(accept)
  if (!contentType) {
    return {
      status: 406,
      manifest: null,
      contentType: JSON_CONTENT_TYPE,
      reason: 'unsupported accept header: only application/expo+json or application/json is served'
    }
  }

  const runtime = typeof runtimeVersion === 'string' ? runtimeVersion.trim() : ''
  const candidates = (Array.isArray(updates) ? updates : []).filter(
    (item) =>
      item &&
      typeof item === 'object' &&
      item.runtimeVersion === runtime &&
      typeof item.id === 'string' &&
      typeof item.createdAt === 'string' &&
      Number.isFinite(Date.parse(item.createdAt))
  )
  if (!runtime || candidates.length === 0) {
    return {
      status: 204,
      manifest: null,
      contentType: null,
      reason: `no update published for runtimeVersion ${runtime || '(missing)'}`
    }
  }

  candidates.sort(compareCreatedAtDesc)
  const latest = candidates[0]

  const current = typeof currentUpdateId === 'string' ? currentUpdateId.trim().toLowerCase() : ''
  if (current && current === latest.id.toLowerCase()) {
    return {
      status: 204,
      manifest: null,
      contentType: null,
      reason: 'client already runs the latest update'
    }
  }

  return { status: 200, manifest: latest, contentType, reason: null }
}
