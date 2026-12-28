/**
 * 本地连接器服务（主进程）。
 *
 * Word / WPS 里的 CiteWeave VBA 模块通过 127.0.0.1 上的这个服务与应用通信：
 * - 端口与访问令牌写入 userData/citation/connector.json，VBA 模块启动时读取；
 * - 提供样式列表、引文渲染、文档读写、刷新、交叉引用等接口；
 * - 仅监听回环地址，且所有接口都要求令牌，避免被本机其它进程随意驱动。
 */
import { app } from 'electron'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { formatCitations, formatCslClusters } from './cslEngine'
import {
  convertCitationsToAutoRefs,
  ensureDefaultStyles,
  getCitationCatalog,
  getCitationSettings,
  insertBibliographyIntoDocument,
  insertCitationFields,
  insertCitationIntoDocument,
  insertCrossReference,
  refreshDocumentCitations,
  saveCitationSettings
} from './citationService'
import { listInstalledStyles, readStyleXml } from './cslStyleStore'
import { getPickerSession, openMacroPickerSession } from './citationPicker'
import { clearQueue, dequeueCitation, enqueueCitation, listQueuedCitations } from './insertQueue'
import type { QueuedCitation } from './insertQueue'
import { searchLibrarySnapshot } from './librarySnapshot'
import { handleAgentRoute } from '../agent/agentService'
import { buildCitationFieldCode, readDocument, runBridge, toDocumentState } from './wordBridge'

const PORT_RANGE = [47816, 47817, 47818, 47819, 47820]
const MAX_BODY_BYTES = 4 * 1024 * 1024

/** WPS JS 加载项通过本地连接器直接分发资源（publish.xml 里登记的就是这个地址）。 */
export const WPS_ADDON_PREFIX = '/wps-addon/'
const WPS_ADDON_FILES: Record<string, { file: string; mime: string }> = {
  'manifest.xml': { file: 'manifest.xml', mime: 'application/xml; charset=utf-8' },
  'ribbon.xml': { file: 'ribbon.xml', mime: 'application/xml; charset=utf-8' },
  'index.html': { file: 'index.html', mime: 'text/html; charset=utf-8' },
  'main.js': { file: 'main.js', mime: 'application/javascript; charset=utf-8' },
  'crossref.html': { file: 'crossref.html', mime: 'text/html; charset=utf-8' },
  'images/citeweave.svg': { file: 'images/citeweave.svg', mime: 'image/svg+xml' }
}

function resolveWpsAddonFile(rel: string): string | null {
  const candidates = [
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'wps-addin', rel),
    join(process.resourcesPath, 'resources', 'wps-addin', rel),
    join(app.getAppPath(), 'resources', 'wps-addin', rel)
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

/**
 * 分发 WPS 加载项静态资源。该路径不校验令牌（加载项页面以普通 GET 拉取，
 * 且令牌本就注入在 main.js 中）；只允许白名单内的文件名，避免目录穿越。
 */
function serveWpsAddonAsset(
  rel: string,
  response: ServerResponse,
  port: number,
  token: string
): void {
  const entry = WPS_ADDON_FILES[rel]
  const file = entry ? resolveWpsAddonFile(entry.file) : null
  if (!entry || !file) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    response.end('not found')
    return
  }
  let body: Buffer | string = readFileSync(file)
  if (rel === 'main.js') {
    body = body
      .toString('utf8')
      .replace(/__CW_PORT__/g, String(port))
      .replace(/__CW_TOKEN__/g, token.replace(/"/g, '\\"'))
  }
  response.writeHead(200, {
    'Content-Type': entry.mime,
    'Cache-Control': 'no-store'
  })
  response.end(body)
}

export type { QueuedCitation } from './insertQueue'

function connectorFile(): string {
  const dir = join(app.getPath('userData'), 'citation')
  mkdirSync(dir, { recursive: true })
  return join(dir, 'connector.json')
}

/** 读取当前连接器配置（供 VBA 模块参考）。 */
export function readConnectorConfig(): { port: number; token: string } | null {
  const file = connectorFile()
  if (!existsSync(file)) return null
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { port: number; token: string }
    if (typeof parsed?.port === 'number' && typeof parsed?.token === 'string') return parsed
  } catch {
    // 配置损坏时按未启动处理。
  }
  return null
}

function writeConnectorConfig(port: number, token: string): void {
  writeFileSync(
    connectorFile(),
    JSON.stringify(
      {
        app: 'CiteWeave',
        port,
        token,
        host: '127.0.0.1',
        startedAt: new Date().toISOString()
      },
      null,
      2
    ),
    'utf8'
  )
}

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
  response.end(body)
}

function parseJsonBody(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {}
  const parsed = JSON.parse(raw)
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
}

/**
 * 行协议：给 VBA 宏用的简易格式，避免在 VBA 里写 JSON 解析器。
 * 约定：STATUS=OK|ERR，每行 KEY=VALUE，换行统一转义为 \n。
 */
function encodeLines(lines: string[]): string {
  return `${lines.join('\n')}\n`
}

function escapeLineValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\r/g, '').replace(/\n/g, '\\n')
}

/** 把域代码里的 CSL-JSON 载荷取出来（与文档桥接里的规则一致）。 */
function extractPayloadFromFieldCode(code: string): unknown {
  const start = code.indexOf('{')
  const end = code.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(code.slice(start, end + 1))
  } catch {
    return null
  }
}

/** 启动本地连接器服务。 */
export async function startConnectorServer(): Promise<{ port: number; token: string } | null> {
  // 令牌与端口尽量在重启间保持一致：WPS 加载项页面会把首次加载时的端口和令牌
  // 一直用到 WPS 关闭，保持一致后 CiteWeave 重启也不需要重开 WPS。
  const previous = readConnectorConfig()
  const token = previous?.token || randomBytes(16).toString('hex')
  let boundPort = 0

  const server = createServer((request, response) => {
    void handleRequest(request, response, token, () => boundPort)
  })

  for (const port of PORT_RANGE) {
    const ok = await new Promise<boolean>((resolve) => {
      const onError = (): void => resolve(false)
      server.once('error', onError)
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', onError)
        resolve(true)
      })
    })
    if (ok) {
      boundPort = port
      break
    }
  }

  if (!boundPort) return null
  writeConnectorConfig(boundPort, token)
  return { port: boundPort, token }
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  token: string,
  currentPort: () => number
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  const path = url.pathname
  const method = request.method ?? 'GET'

  // 允许 WPS JS 加载项（file:// 页面，Origin 为 null）与其它本机页面调用；
  // 接口仍有 X-CiteWeave-Token 令牌保护，且只监听回环地址。
  response.setHeader('Access-Control-Allow-Origin', '*')
  response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  response.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CiteWeave-Token')
  response.setHeader('Access-Control-Allow-Private-Network', 'true')

  if (method === 'OPTIONS') {
    response.writeHead(204)
    response.end()
    return
  }

  // WPS JS 加载项的资源（manifest.xml / ribbon.xml / index.html / main.js）。
  if (method === 'GET' && path.startsWith(WPS_ADDON_PREFIX)) {
    serveWpsAddonAsset(path.slice(WPS_ADDON_PREFIX.length), response, currentPort(), token)
    return
  }

  if (path === '/ping') {
    sendJson(response, 200, { ok: true, app: 'CiteWeave', version: app.getVersion() })
    return
  }

  const provided = request.headers['x-citeweave-token']
  if (provided !== token) {
    sendJson(response, 401, { ok: false, error: '令牌无效。' })
    return
  }

  try {
    const rawBody = method === 'POST' ? await readBody(request) : ''
    let body: Record<string, unknown> = {}
    if (rawBody.trim().startsWith('{') || rawBody.trim().startsWith('[')) {
      try {
        body = parseJsonBody(rawBody)
      } catch {
        body = {}
      }
    }
    const rawText = rawBody

    if (path === '/agent' || path.startsWith('/agent/')) {
      const result = await handleAgentRoute({ method, pathname: path, url, body })
      sendJson(response, result.status, result.body)
      return
    }

    switch (`${method} ${path}`) {
      case 'GET /styles': {
        sendJson(response, 200, { ok: true, styles: listInstalledStyles() })
        return
      }
      case 'GET /catalog': {
        const catalog = await getCitationCatalog(url.searchParams.get('q') ?? undefined)
        sendJson(response, 200, { ok: true, ...catalog })
        return
      }
      case 'GET /style-xml': {
        sendJson(response, 200, { ok: true, xml: readStyleXml(url.searchParams.get('id') ?? '') })
        return
      }
      case 'GET /settings': {
        sendJson(response, 200, { ok: true, settings: getCitationSettings() })
        return
      }
      case 'POST /settings': {
        sendJson(response, 200, { ok: true, settings: saveCitationSettings(body as never) })
        return
      }
      case 'POST /format': {
        const settings = getCitationSettings()
        const result = await formatCitations({
          styleId: String(body.styleId ?? settings.styleId),
          locale: body.locale ? String(body.locale) : undefined,
          superscript: Boolean(body.superscript),
          markerMode:
            body.markerMode === undefined
              ? body.superscript === undefined
                ? settings.markerMode
                : undefined
              : (body.markerMode as never),
          mergeSuperscript:
            body.mergeSuperscript === undefined
              ? settings.mergeSuperscript
              : Boolean(body.mergeSuperscript),
          mergeMode: body.mergeMode === undefined ? settings.mergeMode : (body.mergeMode as never),
          clusters: (body.clusters ?? []) as never
        })
        sendJson(response, 200, { ok: true, result })
        return
      }
      case 'POST /queue/add': {
        const entry: QueuedCitation = {
          id: String(body.id ?? `${Date.now()}`),
          label: String(body.label ?? ''),
          text: String(body.text ?? ''),
          superscript: Boolean(body.superscript),
          items: Array.isArray(body.items) ? (body.items as unknown[]) : []
        }
        const length = enqueueCitation(entry)
        sendJson(response, 200, { ok: true, queue: length })
        return
      }
      case 'GET /queue': {
        sendJson(response, 200, { ok: true, queue: listQueuedCitations() })
        return
      }
      case 'POST /queue/clear': {
        clearQueue()
        sendJson(response, 200, { ok: true })
        return
      }
      case 'POST /queue/next': {
        const entry = dequeueCitation()
        if (!entry) {
          sendJson(response, 200, { ok: true, inserted: false, message: '待插入队列为空。' })
          return
        }
        const state = await insertCitationFields({
          text: entry.text,
          superscript: entry.superscript,
          items: entry.items
        })
        let finalState = state
        if (state.ready) {
          // 插入后按文档内引用顺序重排编号（数字制序号依赖引用顺序）。
          const settings = getCitationSettings()
          const refreshed = await refreshDocumentCitations({
            styleId: settings.styleId,
            locale: settings.locale,
            superscript: settings.superscript
          })
          if (refreshed.state.ready) finalState = refreshed.state
        }
        sendJson(response, 200, { ok: true, inserted: true, entry, state: finalState })
        return
      }
      case 'POST /document/read': {
        const result = await readDocument()
        sendJson(response, 200, { ok: true, ...result })
        return
      }
      case 'POST /document/state': {
        const result = await runBridge('detect', {})
        sendJson(response, 200, { ok: true, state: toDocumentState(result.state) })
        return
      }
      case 'POST /document/insert-citation': {
        const settings = getCitationSettings()
        const state = await insertCitationIntoDocument({
          text: String(body.text ?? ''),
          superscript:
            body.superscript === undefined ? settings.superscript : Boolean(body.superscript),
          records: (body.records ?? []) as never,
          styleId: body.styleId ? String(body.styleId) : undefined,
          locale: body.locale ? String(body.locale) : undefined
        })
        sendJson(response, 200, { ok: true, state })
        return
      }
      case 'POST /document/insert-bibliography': {
        const state = await insertBibliographyIntoDocument({
          entries: (body.entries ?? []) as never,
          heading: body.heading ? String(body.heading) : undefined
        })
        sendJson(response, 200, { ok: true, state })
        return
      }
      case 'POST /document/refresh': {
        const settings = getCitationSettings()
        const result = await refreshDocumentCitations({
          styleId: String(body.styleId ?? settings.styleId),
          locale: body.locale ? String(body.locale) : undefined,
          superscript:
            body.superscript === undefined ? settings.superscript : Boolean(body.superscript)
        })
        sendJson(response, 200, { ok: true, ...result })
        return
      }
      case 'POST /document/crossref': {
        const state = await insertCrossReference({
          bookmark: String(body.bookmark ?? ''),
          text: body.text ? String(body.text) : undefined,
          superscript: body.superscript === true
        })
        sendJson(response, 200, { ok: true, state })
        return
      }
      case 'POST /document/convert-citations': {
        const result = await convertCitationsToAutoRefs()
        sendJson(response, 200, { ok: true, ...result })
        return
      }
      case 'GET /module': {
        const candidates = [
          join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'word', 'CiteWeave.bas'),
          join(process.resourcesPath, 'resources', 'word', 'CiteWeave.bas'),
          join(app.getAppPath(), 'resources', 'word', 'CiteWeave.bas')
        ]
        const source = candidates.find((candidate) => existsSync(candidate))
        if (!source) {
          sendJson(response, 404, { ok: false, error: '未找到 VBA 模块。' })
          return
        }
        sendJson(response, 200, { ok: true, source: readFileSync(source, 'utf8') })
        return
      }
      // ===== 宏接口：行协议，供 Word / WPS 的 VBA 模块调用 =====
      case 'GET /macro/queue/next': {
        const entry = dequeueCitation()
        if (!entry) {
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          response.end(encodeLines(['STATUS=EMPTY', 'MSG=待插入队列为空']))
          return
        }
        const code = buildCitationFieldCode({
          items: entry.items,
          properties: { noteIndex: 0 }
        })
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(
          encodeLines([
            'STATUS=OK',
            `CODE=${escapeLineValue(code)}`,
            `TEXT=${escapeLineValue(entry.text)}`,
            `SUPER=${entry.superscript ? 1 : 0}`,
            `LABEL=${escapeLineValue(entry.label)}`
          ])
        )
        return
      }
      case 'GET /macro/library':
      case 'POST /macro/library': {
        // 文献库快照检索：供 VBA 在文档内搜索 CiteWeave 文献库。
        const keyword =
          method === 'POST'
            ? rawText.trim()
            : (url.searchParams.get('q') ?? url.searchParams.get('keyword') ?? '')
        const records = searchLibrarySnapshot(keyword)
        const lines: string[] = ['STATUS=OK', `COUNT=${records.length}`]
        records.forEach((record, index) => {
          const prefix = `LIB_${index + 1}`
          lines.push(`${prefix}_ID=${escapeLineValue(record.id)}`)
          lines.push(`${prefix}_TITLE=${escapeLineValue(record.title)}`)
          lines.push(`${prefix}_AUTHORS=${escapeLineValue(record.authors.join('; '))}`)
          lines.push(`${prefix}_YEAR=${escapeLineValue(record.year)}`)
          lines.push(`${prefix}_VENUE=${escapeLineValue(record.venue)}`)
          lines.push(`${prefix}_DOI=${escapeLineValue(record.doi)}`)
        })
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(encodeLines(lines))
        return
      }
      case 'GET /macro/pick':
      case 'POST /macro/pick': {
        // 打开选文献窗并返回会话号；宏随后轮询 /macro/pick/status 取回结果。
        const keyword =
          method === 'POST'
            ? rawText.trim()
            : (url.searchParams.get('q') ?? url.searchParams.get('keyword') ?? '')
        const session = await openMacroPickerSession(keyword || undefined)
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(encodeLines(['STATUS=PENDING', `PICK_ID=${escapeLineValue(session.id)}`]))
        return
      }
      case 'GET /macro/pick/status': {
        const id = url.searchParams.get('id') ?? ''
        const session = getPickerSession(id)
        if (!session) {
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          response.end(encodeLines(['STATUS=UNKNOWN', 'MSG=选文献会话不存在或已过期']))
          return
        }
        if (session.status === 'pending') {
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          response.end(encodeLines(['STATUS=PENDING']))
          return
        }
        if (session.status === 'cancelled') {
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          response.end(encodeLines(['STATUS=CANCELLED', 'MSG=用户取消了选择']))
          return
        }
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(
          encodeLines([
            'STATUS=OK',
            `CODE=${escapeLineValue(session.code)}`,
            `TEXT=${escapeLineValue(session.text)}`,
            `SUPER=${session.superscript ? 1 : 0}`
          ])
        )
        return
      }
      case 'POST /macro/render': {
        // 请求体：每行一个域代码（VBA 从文档里读出来）。
        const codes = rawText
          .split('\n')
          .map((line) => line.trim())
          .filter(Boolean)
        const settings = getCitationSettings()
        const clusters = codes
          .map((code) => {
            const payload = extractPayloadFromFieldCode(code) as { items?: unknown[] } | null
            const items = Array.isArray(payload?.items) ? payload!.items : []
            return { items }
          })
          .filter((cluster) => cluster.items.length > 0)
        if (!clusters.length) {
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
          response.end(encodeLines(['STATUS=EMPTY', 'MSG=文档中没有 CiteWeave 引用域']))
          return
        }
        const formatted = await formatCslClusters({
          styleId: settings.styleId,
          locale: settings.locale,
          superscript: settings.superscript,
          markerMode: settings.markerMode,
          mergeSuperscript: settings.mergeSuperscript,
          mergeMode: settings.mergeMode,
          clusters: clusters as never
        })
        const lines: string[] = ['STATUS=OK', `CITATION_COUNT=${formatted.citations.length}`]
        formatted.citations.forEach((citation, index) => {
          const text = citation.markerText || citation.text
          const useSuper = Boolean(citation.markerSuperscript)
          lines.push(`CITE_${index + 1}_TEXT=${escapeLineValue(text)}`)
          lines.push(`CITE_${index + 1}_SUPER=${useSuper ? 1 : 0}`)
        })
        lines.push(`BIB_COUNT=${formatted.bibliography.length}`)
        lines.push('BIB_HEADING=参考文献')
        formatted.bibliography.forEach((entry, index) => {
          lines.push(`BIB_${index + 1}_LABEL=${escapeLineValue(entry.label)}`)
          lines.push(`BIB_${index + 1}_ITEM=${escapeLineValue(entry.itemId)}`)
          lines.push(`BIB_${index + 1}_TEXT=${escapeLineValue(entry.text)}`)
        })
        response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
        response.end(encodeLines(lines))
        return
      }
      default: {
        sendJson(response, 404, { ok: false, error: `未知接口：${method} ${path}` })
      }
    }
  } catch (error) {
    sendJson(response, 500, {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    })
  }
}

/** 预装常用样式（应用启动时调用，失败不影响主流程）。 */
export async function warmUpCitationStyles(): Promise<void> {
  try {
    await ensureDefaultStyles()
  } catch {
    // 离线环境忽略。
  }
}
