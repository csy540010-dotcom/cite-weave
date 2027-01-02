#!/usr/bin/env node
/**
 * 自建 Expo Updates 协议 v1 热更新服务（零第三方依赖，Node 18+ 内置模块）。
 *
 * 路由：
 *   GET /manifest   协议 v1 manifest（200），无可用更新 204，平台不支持 404，Accept 不支持 406
 *   GET /assets/<f> 静态资产（内容寻址文件名，强缓存；找不到 404；拒绝目录穿越）
 *   GET /health     { ok, runtimeVersion, updateId, createdAt, updates }
 *
 * 数据目录（默认 ./data，可用 OTA_DATA_DIR 覆盖）：
 *   <data>/<runtimeVersion>/manifest.json      publish.mjs 原子写入，这里每次请求重新读取（无需重启即生效）
 *   <data>/<runtimeVersion>/assets/<file>      内容寻址资产（不可变）
 *
 * 环境变量：PORT（默认 8787）、HOST（默认 0.0.0.0，便于同局域网手机访问）、OTA_DATA_DIR、OTA_PUBLIC_URL。
 */
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  ASSET_FILE_RE,
  JSON_CONTENT_TYPE,
  contentTypeForExtension,
  manifestHeaders,
  noUpdateHeaders,
  selectUpdate
} from './protocol.mjs'

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number.parseInt(process.env.PORT || '8787', 10) || 8787
const HOST = process.env.HOST || '0.0.0.0'
const DATA_DIR = path.resolve(process.env.OTA_DATA_DIR || path.join(SERVER_DIR, 'data'))
const PUBLIC_URL = (process.env.OTA_PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/+$/, '')

/** 数据目录下所有 runtimeVersion 子目录（排序保证稳定） */
function runtimeDirs() {
  try {
    return fs
      .readdirSync(DATA_DIR, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return []
  }
}

/** 每次请求都重新读 manifest.json（文件很小），发布后无需重启 */
function loadPublishedUpdates() {
  const updates = []
  for (const runtime of runtimeDirs()) {
    const manifestPath = path.join(DATA_DIR, runtime, 'manifest.json')
    let raw
    try {
      raw = fs.readFileSync(manifestPath, 'utf8')
    } catch {
      continue
    }
    try {
      const manifest = JSON.parse(raw)
      if (manifest && typeof manifest === 'object' && typeof manifest.runtimeVersion === 'string') {
        updates.push(manifest)
      }
    } catch (error) {
      console.warn(`[ota-server] 忽略无法解析的 manifest：${manifestPath}（${error.message}）`)
    }
  }
  return updates
}

/** 在所有 runtimeVersion 的 assets 目录里找资产（文件名是内容哈希，跨 runtime 不冲突） */
function findAssetFile(fileName) {
  for (const runtime of runtimeDirs()) {
    const assetsDir = path.resolve(DATA_DIR, runtime, 'assets')
    const candidate = path.resolve(assetsDir, fileName)
    if (!candidate.startsWith(assetsDir + path.sep)) continue
    try {
      const stat = fs.statSync(candidate)
      if (stat.isFile()) return { file: candidate, stat }
    } catch {
      // 继续找下一个
    }
  }
  return null
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(`${JSON.stringify(payload)}\n`, 'utf8')
  res.writeHead(status, {
    'content-type': JSON_CONTENT_TYPE,
    'content-length': String(body.length),
    'cache-control': 'no-store',
    ...extraHeaders
  })
  if (res.req && res.req.method === 'HEAD') res.end()
  else res.end(body)
}

function handleHealth(req, res) {
  const updates = loadPublishedUpdates().sort(
    (a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0)
  )
  const latest = updates[0] || null
  sendJson(res, 200, {
    ok: true,
    runtimeVersion: latest ? latest.runtimeVersion : null,
    updateId: latest ? latest.id : null,
    createdAt: latest ? latest.createdAt : null,
    updates: updates.map((item) => ({
      runtimeVersion: item.runtimeVersion,
      updateId: item.id,
      createdAt: item.createdAt
    }))
  })
}

function handleManifest(req, res) {
  const result = selectUpdate({
    updates: loadPublishedUpdates(),
    platform: req.headers['expo-platform'],
    runtimeVersion: req.headers['expo-runtime-version'],
    accept: req.headers['accept'],
    currentUpdateId: req.headers['expo-current-update-id']
  })

  if (result.status === 200 && result.manifest) {
    const body = Buffer.from(JSON.stringify(result.manifest), 'utf8')
    res.writeHead(200, {
      ...manifestHeaders({ contentType: result.contentType }),
      'content-length': String(body.length)
    })
    if (req.method === 'HEAD') res.end()
    else res.end(body)
    return
  }

  if (result.status === 204) {
    res.writeHead(204, noUpdateHeaders())
    res.end()
    return
  }

  if (result.status === 404) {
    sendJson(res, 404, { error: 'unsupported_platform', message: result.reason })
    return
  }

  if (result.status === 406) {
    sendJson(res, 406, { error: 'not_acceptable', message: result.reason })
    return
  }

  sendJson(res, 500, { error: 'internal_error', message: 'unexpected manifest result' })
}

function handleAsset(req, res, rawName) {
  let fileName
  try {
    fileName = decodeURIComponent(rawName)
  } catch {
    sendJson(res, 400, { error: 'bad_request', message: 'invalid asset name encoding' })
    return
  }
  // 防目录穿越：只允许单段安全文件名（不允许 /、\、..、隐藏文件）
  if (!ASSET_FILE_RE.test(fileName) || fileName.includes('..')) {
    sendJson(res, 400, { error: 'bad_request', message: 'invalid asset name' })
    return
  }

  const found = findAssetFile(fileName)
  if (!found) {
    sendJson(res, 404, { error: 'asset_not_found', message: `asset not found: ${fileName}` })
    return
  }

  const ext = path.extname(fileName).slice(1)
  res.writeHead(200, {
    'content-type': contentTypeForExtension(ext),
    'content-length': String(found.stat.size),
    'cache-control': 'public, max-age=31536000, immutable'
  })
  if (req.method === 'HEAD') {
    res.end()
    return
  }
  const stream = fs.createReadStream(found.file)
  stream.on('error', (error) => {
    console.error(`[ota-server] 读取资产失败：${found.file}（${error.message}）`)
    res.destroy(error)
  })
  stream.pipe(res)
}

const server = http.createServer((req, res) => {
  const method = (req.method || 'GET').toUpperCase()
  let pathname = '/'
  try {
    pathname = new URL(req.url || '/', 'http://ota.local').pathname
  } catch {
    sendJson(res, 400, { error: 'bad_request', message: 'invalid request url' })
    return
  }

  if (method !== 'GET' && method !== 'HEAD') {
    sendJson(res, 405, { error: 'method_not_allowed', message: 'only GET/HEAD are supported' }, { allow: 'GET, HEAD' })
    return
  }

  try {
    if (pathname === '/manifest' || pathname === '/manifest/') {
      handleManifest(req, res)
      return
    }
    if (pathname === '/health' || pathname === '/health/') {
      handleHealth(req, res)
      return
    }
    if (pathname.startsWith('/assets/')) {
      handleAsset(req, res, pathname.slice('/assets/'.length))
      return
    }
    sendJson(res, 404, { error: 'not_found', message: `no route for ${pathname}` })
  } catch (error) {
    console.error(`[ota-server] 处理请求失败 ${method} ${pathname}：${error.stack || error.message}`)
    if (!res.headersSent) sendJson(res, 500, { error: 'internal_error', message: error.message })
    else res.end()
  }
})

function lanAddresses() {
  const result = []
  const interfaces = os.networkInterfaces()
  for (const list of Object.values(interfaces)) {
    for (const item of list || []) {
      if (item && item.family === 'IPv4' && !item.internal) result.push(item.address)
    }
  }
  return result
}

function logStartup() {
  console.log('[ota-server] Expo Updates v1 热更新服务已启动')
  console.log(`[ota-server] 监听地址：${HOST}:${PORT}`)
  console.log(`[ota-server] 数据目录：${DATA_DIR}`)
  console.log(`[ota-server] 本机 manifest 地址：${PUBLIC_URL}/manifest`)
  for (const ip of lanAddresses()) {
    console.log(`[ota-server] 局域网 manifest 地址：http://${ip}:${PORT}/manifest`)
  }
  const updates = loadPublishedUpdates().sort(
    (a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0)
  )
  if (updates.length === 0) {
    console.log('[ota-server] 当前尚未发布任何更新；在仓库根目录执行：')
    console.log(`[ota-server]   npm run ota:publish -- --url http://<本机或服务器地址>:${PORT}`)
    return
  }
  for (const item of updates) {
    console.log(
      `[ota-server] 已发布 runtimeVersion=${item.runtimeVersion} updateId=${item.id} createdAt=${item.createdAt}`
    )
  }
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`[ota-server] 端口 ${PORT} 已被占用，可用 PORT=其他端口 环境变量更换端口`)
  } else {
    console.error(`[ota-server] 服务启动失败：${error.stack || error.message}`)
  }
  process.exit(1)
})

server.listen(PORT, HOST, logStartup)

function shutdown(signal) {
  console.log(`\n[ota-server] 收到 ${signal}，正在关闭…`)
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1500).unref()
}
process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))
