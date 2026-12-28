/**
 * CiteWeave 外部智能体访问：本机连接器客户端（CLI 与 MCP 共用，零依赖）。
 *
 * 连接器由 CiteWeave 桌面端在主进程启动，监听 127.0.0.1 的 47816~47820 端口，
 * 端口与访问令牌写入用户数据目录的 citation/connector.json。
 */
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

/** 返回可能存放 connector.json 的路径（按优先级）。 */
export function candidateConnectorFiles(overrideFile) {
  const list = []
  if (overrideFile) list.push(overrideFile)
  const envFile = process.env.CITEWEAVE_CONNECTOR_FILE
  if (envFile) list.push(envFile)
  const home = os.homedir()
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming')
    list.push(path.join(appData, 'cite-weave', 'citation', 'connector.json'))
  } else if (process.platform === 'darwin') {
    list.push(
      path.join(home, 'Library', 'Application Support', 'cite-weave', 'citation', 'connector.json')
    )
  } else {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
    list.push(path.join(configHome, 'cite-weave', 'citation', 'connector.json'))
  }
  return [...new Set(list)]
}

/** 读取连接器端口与令牌；找不到或格式不对时抛出带说明的错误。 */
export function readConnector(overrideFile) {
  const files = candidateConnectorFiles(overrideFile)
  for (const file of files) {
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (raw && typeof raw.port === 'number' && typeof raw.token === 'string' && raw.token) {
        return { port: raw.port, token: raw.token, file }
      }
    } catch {
      /* 尝试下一个候选路径 */
    }
  }
  throw new Error(
    `找不到 CiteWeave 连接配置（connector.json）。请先启动 CiteWeave 桌面端；` +
      `也可以用 --connector-file 或环境变量 CITEWEAVE_CONNECTOR_FILE 指定路径。` +
      `已尝试：${files.join('；')}`
  )
}

/**
 * 请求本机连接器上的 /agent/* 接口。
 * 成功返回解析后的 JSON 对象；失败抛出 Error（message 为服务端说明）。
 */
export function callAgentApi(method, pathname, options = {}) {
  const { body, connectorFile, timeoutMs = 120000 } = options
  let connector
  try {
    connector = readConnector(connectorFile)
  } catch (error) {
    return Promise.reject(error)
  }
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    const headers = { 'x-citeweave-token': connector.token }
    if (payload) {
      headers['content-type'] = 'application/json'
      headers['content-length'] = String(payload.length)
    }
    const request = http.request(
      {
        host: '127.0.0.1',
        port: connector.port,
        path: pathname,
        method,
        headers,
        timeout: timeoutMs
      },
      (response) => {
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8')
          let parsed
          try {
            parsed = raw ? JSON.parse(raw) : {}
          } catch {
            parsed = { ok: false, error: raw || `HTTP ${response.statusCode}` }
          }
          const status = response.statusCode || 0
          if (status >= 400 || parsed.ok === false) {
            reject(new Error(parsed.error || parsed.message || `请求失败（HTTP ${status}）`))
            return
          }
          resolve(parsed)
        })
      }
    )
    request.on('timeout', () => {
      request.destroy(new Error('请求超时：请确认 CiteWeave 正在运行。'))
    })
    request.on('error', (error) => {
      reject(
        new Error(
          `无法连接 CiteWeave 本地服务（127.0.0.1:${connector.port}）：${error.message}。` +
            `请确认 CiteWeave 桌面端正在运行。`
        )
      )
    })
    if (payload) request.write(payload)
    request.end()
  })
}

/** 拼接查询字符串（忽略 undefined / 空字符串）。 */
export function toQuery(params) {
  const search = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    search.set(key, String(value))
  }
  const text = search.toString()
  return text ? `?${text}` : ''
}
