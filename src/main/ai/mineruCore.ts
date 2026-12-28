/**
 * MinerU PDF 解析（纯逻辑，不依赖 Electron，便于单测）：
 * - 本地模式：POST {baseURL}/file_parse（multipart），返回 ZIP 或 JSON；
 * - 云端模式：mineru.net /api/v4 批量上传 → 轮询提取结果 → 下载 ZIP；
 * - 解析结果统一转换为 { markdown, pages }：
 *   - markdown 取 full.md；
 *   - pages 优先按 content_list.json 的 page_idx 归并为逐页文本，供 AI 引用页码。
 */
import type { MineruConfig, MineruTestResult } from '../../shared/aiTypes'
import { isZipBuffer, readZipEntries } from '../plugins/zoteroXpi'

const DEFAULT_LOCAL_BASE = 'http://127.0.0.1:8000'
const DEFAULT_CLOUD_BASE = 'https://mineru.net/api/v4'

export type MineruParsed = { markdown: string; pages: string[] }

function joinUrl(base: string, path: string): string {
  return `${base.replace(/\/+$/, '')}${path.startsWith('/') ? path : `/${path}`}`
}

function findEntry(
  files: Map<string, Buffer>,
  predicate: (name: string) => boolean
): Buffer | null {
  for (const [name, data] of files) {
    if (predicate(name)) return data
  }
  return null
}

/** 从 content_list.json 抽取逐页文本；结构非法时返回空数组。 */
export function parseContentListPages(raw: string): string[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return []
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed &&
        typeof parsed === 'object' &&
        Array.isArray((parsed as { content_list?: unknown }).content_list)
      ? (parsed as { content_list: unknown[] }).content_list
      : []
  const pages = new Map<number, string[]>()
  const push = (page: number, text: string) => {
    const cleaned = text.replace(/\s+/g, ' ').trim()
    if (!cleaned) return
    const bucket = pages.get(page) || []
    bucket.push(cleaned)
    pages.set(page, bucket)
  }
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const index = Number(item.page_idx)
    const page = Number.isFinite(index) && index >= 0 ? Math.floor(index) : 0
    const texts: string[] = []
    const collect = (value: unknown) => {
      if (typeof value === 'string' && value.trim()) texts.push(value)
      else if (Array.isArray(value)) value.forEach(collect)
    }
    collect(item.text)
    collect(item.table_body)
    collect(item.table_caption)
    collect(item.img_caption)
    collect(item.equation)
    collect(item.code_body)
    for (const text of texts) push(page, text)
  }
  if (pages.size === 0) return []
  const maxIndex = Math.max(...pages.keys())
  const out: string[] = []
  for (let page = 0; page <= maxIndex; page += 1) {
    out.push((pages.get(page) || []).join('\n'))
  }
  return out
}

/** 从 MinerU 输出 ZIP 中读取 full.md 与 content_list.json。 */
export function extractMineruArchive(buffer: Buffer): MineruParsed {
  const files = readZipEntries(buffer)
  const markdownEntry =
    findEntry(files, (name) => /(^|\/)full\.md$/i.test(name)) ||
    findEntry(files, (name) => /\.md$/i.test(name))
  const markdown = markdownEntry ? markdownEntry.toString('utf8').replace(/\r\n/g, '\n').trim() : ''
  const contentEntry =
    findEntry(files, (name) => /(^|\/)content_list\.json$/i.test(name)) ||
    findEntry(files, (name) => /content_list.*\.json$/i.test(name))
  const pages = contentEntry ? parseContentListPages(contentEntry.toString('utf8')) : []
  if (!markdown && pages.every((page) => !page)) {
    throw new Error('MinerU 返回的压缩包中没有 full.md 或 content_list.json。')
  }
  return { markdown: markdown || pages.join('\n\n'), pages }
}

function pickMarkdownFromJson(value: unknown, depth = 0): string {
  if (depth > 6 || value === null || value === undefined) return ''
  if (typeof value === 'string') return ''
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = pickMarkdownFromJson(item, depth + 1)
      if (found) return found
    }
    return ''
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    for (const key of ['full_md', 'full_markdown', 'markdown', 'md', 'content']) {
      if (typeof record[key] === 'string' && String(record[key]).trim()) return String(record[key])
    }
    for (const item of Object.values(record)) {
      const found = pickMarkdownFromJson(item, depth + 1)
      if (found) return found
    }
  }
  return ''
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function parseLocal(
  bytes: Uint8Array,
  fileName: string,
  config: MineruConfig,
  signal?: AbortSignal
): Promise<MineruParsed> {
  const base = (config.baseURL || DEFAULT_LOCAL_BASE).trim().replace(/\/+$/, '')
  const form = new FormData()
  form.append(
    'files',
    new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }),
    fileName || 'paper.pdf'
  )
  form.append('backend', config.backend || 'pipeline')
  form.append('lang_list', 'ch')
  form.append('parse_method', 'auto')
  form.append('return_md', 'true')
  form.append('return_mid_markdown', 'true')
  form.append('return_images', 'false')
  const response = await fetch(joinUrl(base, '/file_parse'), {
    method: 'POST',
    body: form,
    signal
  }).catch((error) => {
    throw new Error(
      `无法连接本地 MinerU 服务（${base}）：${error instanceof Error ? error.message : String(error)}`
    )
  })
  if (!response.ok) {
    const detail = (await response.text().catch(() => '')).slice(0, 300)
    throw new Error(`本地 MinerU 解析失败（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
  }
  const contentType = response.headers.get('content-type') || ''
  const buffer = Buffer.from(await response.arrayBuffer())
  if (isZipBuffer(buffer)) return extractMineruArchive(buffer)
  if (contentType.includes('json') || buffer[0] === 0x7b) {
    let parsed: unknown
    try {
      parsed = JSON.parse(buffer.toString('utf8'))
    } catch {
      throw new Error('本地 MinerU 返回的不是有效的 JSON 或 ZIP。')
    }
    const markdown = pickMarkdownFromJson(parsed)
    if (!markdown) throw new Error('本地 MinerU 返回结果中没有 Markdown 内容。')
    return { markdown: markdown.trim(), pages: [] }
  }
  throw new Error('本地 MinerU 返回了无法识别的格式（既不是 ZIP 也不是 JSON）。')
}

async function parseCloud(
  bytes: Uint8Array,
  fileName: string,
  config: MineruConfig,
  signal?: AbortSignal
): Promise<MineruParsed> {
  const base = (config.baseURL || DEFAULT_CLOUD_BASE).trim().replace(/\/+$/, '')
  const apiKey = (config.apiKey || '').trim()
  if (!apiKey) throw new Error('云端 MinerU 解析需要先在「设置 → AI 识别」填写 MinerU API Key。')
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
  const pollMs =
    Number(process.env.CITEWEAVE_MINERU_POLL_MS) > 0
      ? Number(process.env.CITEWEAVE_MINERU_POLL_MS)
      : 2000
  const maxPolls =
    Number(process.env.CITEWEAVE_MINERU_MAX_POLLS) > 0
      ? Number(process.env.CITEWEAVE_MINERU_MAX_POLLS)
      : 90

  const pre = await fetch(joinUrl(base, '/file-urls/batch'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      enable_formula: true,
      language: 'ch',
      files: [{ name: fileName || 'paper.pdf', is_ocr: true }]
    }),
    signal
  })
  const preJson = (await pre.json().catch(() => null)) as {
    code?: number
    msg?: string
    message?: string
    data?: { batch_id?: string; file_urls?: string[] }
  } | null
  if (!pre.ok || !preJson || (typeof preJson.code === 'number' && preJson.code !== 0)) {
    const reason = preJson?.msg || preJson?.message || `HTTP ${pre.status}`
    throw new Error(`MinerU 云端申请上传地址失败：${reason}`)
  }
  const batchId = preJson.data?.batch_id
  const uploadUrl = preJson.data?.file_urls?.[0]
  if (!batchId || !uploadUrl) throw new Error('MinerU 云端未返回 batch_id 或上传地址。')

  const uploaded = await fetch(uploadUrl, {
    method: 'PUT',
    body: new Uint8Array(bytes),
    signal
  })
  if (!uploaded.ok) throw new Error(`MinerU 云端文件上传失败（HTTP ${uploaded.status}）`)

  let zipUrl = ''
  for (let attempt = 0; attempt < maxPolls; attempt += 1) {
    if (signal?.aborted) throw new Error('MinerU 解析已取消。')
    if (attempt > 0) await sleep(pollMs)
    const poll = await fetch(
      joinUrl(base, `/extract-results/batch/${encodeURIComponent(batchId)}`),
      {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal
      }
    )
    const pollJson = (await poll.json().catch(() => null)) as {
      data?: { extract_result?: Array<{ state?: string; full_zip_url?: string; err_msg?: string }> }
    } | null
    if (!poll.ok) {
      if (poll.status === 401 || poll.status === 403)
        throw new Error('MinerU 云端鉴权失败，请检查 API Key。')
      continue
    }
    const result = pollJson?.data?.extract_result?.[0]
    if (!result) continue
    if (result.state === 'done' && result.full_zip_url) {
      zipUrl = result.full_zip_url
      break
    }
    if (result.state === 'failed') {
      throw new Error(`MinerU 云端解析失败：${result.err_msg || '未知原因'}`)
    }
  }
  if (!zipUrl) throw new Error('MinerU 云端解析超时，请稍后重试。')
  const zipResponse = await fetch(zipUrl, { signal })
  if (!zipResponse.ok) throw new Error(`MinerU 云端结果下载失败（HTTP ${zipResponse.status}）`)
  const buffer = Buffer.from(await zipResponse.arrayBuffer())
  return extractMineruArchive(buffer)
}

/** 调用 MinerU（本地 / 云端）解析 PDF。 */
export async function parseWithMineru(args: {
  bytes: Uint8Array
  fileName: string
  config: MineruConfig
  signal?: AbortSignal
}): Promise<{ parsed: MineruParsed; source: 'local' | 'cloud' }> {
  const { bytes, fileName, config, signal } = args
  if (!bytes || bytes.length === 0) throw new Error('PDF 内容为空。')
  if (!config || !config.enabled) throw new Error('MinerU 解析未启用。')
  if (config.mode === 'local') {
    return { parsed: await parseLocal(bytes, fileName, config, signal), source: 'local' }
  }
  return { parsed: await parseCloud(bytes, fileName, config, signal), source: 'cloud' }
}

/** 测试 MinerU 连接：本地检查 /health；云端检查地址与 API Key 是否可用。 */
export async function testMineruConnection(config: MineruConfig): Promise<MineruTestResult> {
  try {
    if (config.mode === 'local') {
      const base = (config.baseURL || DEFAULT_LOCAL_BASE).trim().replace(/\/+$/, '')
      const response = await fetch(joinUrl(base, '/health'), {
        signal: AbortSignal.timeout(6000)
      }).catch((error) => {
        throw new Error(
          `无法连接 ${base}：${error instanceof Error ? error.message : String(error)}`
        )
      })
      if (!response.ok) return { ok: false, message: `本地服务响应异常（HTTP ${response.status}）` }
      const body = await response.text().catch(() => '')
      return { ok: true, message: `本地 MinerU 服务可用${body ? `：${body.slice(0, 80)}` : ''}` }
    }
    const apiKey = (config.apiKey || '').trim()
    if (!apiKey) return { ok: false, message: '请先填写 MinerU API Key' }
    const base = (config.baseURL || DEFAULT_CLOUD_BASE).trim().replace(/\/+$/, '')
    const response = await fetch(joinUrl(base, '/extract-results/batch/connection-test'), {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(8000)
    }).catch((error) => {
      throw new Error(`无法连接 ${base}：${error instanceof Error ? error.message : String(error)}`)
    })
    if (response.status === 401 || response.status === 403)
      return { ok: false, message: 'API Key 无效或已过期' }
    return { ok: true, message: 'MinerU 云端接口可访问' }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}
