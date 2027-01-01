/**
 * 官方「重排」中继服务（可嵌入桌面端本机运行，也可独立部署为官方服务）。
 *
 * 职责边界（对应方案 A）：
 * - 账号、设备配对、发送次数账本（发送即扣，取消/失败/超时退回）、任务队列、结果缓存；
 * - 只做任务与文件的「中转」：PDF 与重排结果按任务暂存，完成后即删除 PDF 原文件，
 *   重排结果只留给账号自己的设备下载（不写入 WebDAV 同步目录，避免绕过计费）；
 * - 不包含任何大模型调用，重排计算由接单的桌面端本地完成。
 *
 * 仅使用 Node 内置模块，便于以后原样搬到云服务器。
 */
import http from 'node:http'
import { createHash, randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  statSync,
  createReadStream
} from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { networkInterfaces } from 'node:os'
import type {
  ReflowDevice,
  ReflowJob,
  ReflowLedgerEntry,
  ReflowQuota,
  ReflowResult
} from '../../shared/reflowTypes'

const SERVER_VERSION = 1
const DEFAULT_PORT = 47800
const MAX_PDF_BYTES = 220 * 1024 * 1024
const MAX_JSON_BYTES = 60 * 1024 * 1024
const PAIRING_TTL_MS = 10 * 60 * 1000
const RUNNING_STALE_MS = 5 * 60 * 1000
const ONLINE_WINDOW_MS = 25 * 1000
const DEFAULT_FREE_GRANT = 10
const PREVIEW_TTL_MS = 24 * 60 * 60 * 1000
/** 排队/待上传任务 24 小时没有进展视为放弃，退回发送次数。 */
const QUEUED_TTL_MS = 24 * 60 * 60 * 1000

type AccountRecord = {
  id: string
  account: string
  name: string
  salt: string
  passwordHash: string
  createdAt: string
}

type TokenRecord = {
  accountId: string
  deviceId?: string
  createdAt: string
}

type DeviceRecord = ReflowDevice & { accountId: string }

type StoredJob = ReflowJob & {
  acked?: boolean
  cached?: boolean
}

type CacheRecord = {
  engineVersion: string
  createdAt: string
  title: string
}

type Db = {
  version: number
  accounts: Record<string, AccountRecord>
  tokens: Record<string, TokenRecord>
  devices: Record<string, DeviceRecord>
  pairingCodes: Record<string, { code: string; accountId: string; expiresAt: string }>
  jobs: Record<string, StoredJob>
  ledger: ReflowLedgerEntry[]
  cache: Record<string, CacheRecord>
}

export type RelayServerOptions = {
  dataDir: string
  port?: number
  host?: string
  freeGrant?: number
  /** KaTeX dist 目录（提供 /api/katex/* 静态资源给安卓端渲染公式）；不传则不提供 */
  katexDir?: string
  log?: (message: string) => void
}

export type RelayServerHandle = {
  port: number
  urls: string[]
  close: () => Promise<void>
}

function nowIso(): string {
  return new Date().toISOString()
}

function randomId(prefix: string): string {
  return `${prefix}_${randomBytes(9).toString('hex')}`
}

function sha256(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex')
}

function hashPassword(password: string, salt: string): string {
  return scryptSync(password, salt, 32).toString('hex')
}

function normalizeAccount(value: string): string {
  return value.trim().toLowerCase()
}

function lanUrls(port: number): string[] {
  const urls = new Set<string>()
  const nets = networkInterfaces()
  for (const list of Object.values(nets)) {
    for (const net of list ?? []) {
      if (net.family !== 'IPv4' || net.internal) continue
      if (net.address.startsWith('169.254.')) continue
      urls.add(`http://${net.address}:${port}`)
    }
  }
  urls.add(`http://127.0.0.1:${port}`)
  return [...urls]
}

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > limit) {
        reject(new Error('BODY_TOO_LARGE'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

async function readJson(req: http.IncomingMessage, limit = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  const raw = await readBody(req, limit)
  if (!raw.length) return {}
  try {
    const parsed = JSON.parse(raw.toString('utf8')) as unknown
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

export async function startRelayServer(options: RelayServerOptions): Promise<RelayServerHandle> {
  const dataDir = options.dataDir
  const blobsDir = join(dataDir, 'blobs')
  const resultsDir = join(dataDir, 'results')
  mkdirSync(blobsDir, { recursive: true })
  mkdirSync(resultsDir, { recursive: true })
  const dbPath = join(dataDir, 'db.json')
  const log = options.log ?? (() => {})
  const freeGrant = Number.isFinite(options.freeGrant) ? Math.max(0, options.freeGrant as number) : DEFAULT_FREE_GRANT

  const loadDb = (): Db => {
    const empty: Db = {
      version: SERVER_VERSION,
      accounts: {},
      tokens: {},
      devices: {},
      pairingCodes: {},
      jobs: {},
      ledger: [],
      cache: {}
    }
    try {
      if (!existsSync(dbPath)) return empty
      const parsed = JSON.parse(readFileSync(dbPath, 'utf8')) as Partial<Db>
      return { ...empty, ...parsed, accounts: parsed.accounts ?? {}, tokens: parsed.tokens ?? {}, devices: parsed.devices ?? {}, pairingCodes: parsed.pairingCodes ?? {}, jobs: parsed.jobs ?? {}, ledger: parsed.ledger ?? [], cache: parsed.cache ?? {} }
    } catch {
      return empty
    }
  }
  const db: Db = loadDb()
  const saveDb = (): void => {
    const tmp = `${dbPath}.tmp`
    writeFileSync(tmp, JSON.stringify(db, null, 2), 'utf8')
    renameSync(tmp, dbPath)
  }

  const quotaOf = (accountId: string): ReflowQuota => {
    let granted = 0
    let used = 0
    for (const entry of db.ledger) {
      if (entry.accountId !== accountId) continue
      if (entry.kind === 'grant') granted += entry.amount
      else if (entry.kind === 'consume') used += Math.abs(entry.amount)
      else if (entry.kind === 'refund') used -= Math.abs(entry.amount)
    }
    if (used < 0) used = 0
    // 计费口径是「发送次数」：任务一发送（创建）就先扣 1 次并计入 used；
    // 预览不满意取消、重排失败、或超时未确认都会原路退回（记 refund，used 减少）。
    // held 仅为兼容旧客户端保留，恒为 0。
    return { balance: granted - used, totalGranted: granted, totalUsed: used, held: 0 }
  }

  /** 清理超时未确认的预览（退回发送次数、删除结果）与超时未执行的排队任务（退回发送次数）。 */
  const expirePreviews = (accountId?: string): boolean => {
    let changed = false
    const now = Date.now()
    for (const job of Object.values(db.jobs)) {
      if (accountId && job.accountId !== accountId) continue
      if (job.status === 'preview_ready') {
        const at = job.finishedAt ? Date.parse(job.finishedAt) : 0
        if (!at || now - at < PREVIEW_TTL_MS) continue
        job.status = 'canceled'
        job.error = '预览超时已自动取消，已退回 1 次发送次数。'
        job.updatedAt = nowIso()
        if (job.charged) {
          addLedger(job.accountId, 'refund', 1, job.id, `预览超时退回：${job.title}`)
          job.charged = false
        }
        if (!db.cache[cacheKey(job.accountId, job.fileHash)]) {
          try {
            rmSync(resultPath(job.accountId, job.fileHash), { force: true })
          } catch {
            // ignore
          }
        }
        changed = true
        continue
      }
      if (job.status === 'queued' || job.status === 'source_ready') {
        const at = Date.parse(job.createdAt)
        if (!at || now - at < QUEUED_TTL_MS) continue
        job.status = 'canceled'
        job.error = '任务超时未执行，已退回 1 次发送次数。'
        job.updatedAt = nowIso()
        if (job.charged) {
          addLedger(job.accountId, 'refund', 1, job.id, `任务超时退回：${job.title}`)
          job.charged = false
        }
        try {
          rmSync(blobPath(job.id), { force: true })
        } catch {
          // ignore
        }
        changed = true
      }
    }
    return changed
  }

  const addLedger = (accountId: string, kind: ReflowLedgerEntry['kind'], amount: number, jobId?: string, note?: string): void => {
    db.ledger.push({
      id: randomId('lg'),
      accountId,
      jobId,
      kind,
      amount,
      note,
      createdAt: nowIso()
    })
  }

  const publicAccount = (account: AccountRecord): Record<string, unknown> => ({
    id: account.id,
    account: account.account,
    name: account.name,
    createdAt: account.createdAt
  })

  const publicDevices = (accountId: string): ReflowDevice[] =>
    Object.values(db.devices)
      .filter((d) => d.accountId === accountId)
      .map((d) => ({
        id: d.id,
        name: d.name,
        platform: d.platform,
        accountId: d.accountId,
        createdAt: d.createdAt,
        lastSeenAt: d.lastSeenAt,
        online: Boolean(d.lastSeenAt && Date.now() - Date.parse(d.lastSeenAt) < ONLINE_WINDOW_MS)
      }))

  const issueToken = (accountId: string, deviceId?: string): string => {
    const token = randomBytes(24).toString('hex')
    db.tokens[sha256(token)] = { accountId, deviceId, createdAt: nowIso() }
    return token
  }

  const authOf = (req: http.IncomingMessage): { accountId: string; deviceId?: string; tokenHash: string } | null => {
    const header = req.headers.authorization ?? ''
    const match = /^Bearer\s+(.+)$/i.exec(header)
    if (!match) return null
    const tokenHash = sha256(match[1].trim())
    const record = db.tokens[tokenHash]
    if (!record) return null
    if (record.deviceId && db.devices[record.deviceId]) {
      db.devices[record.deviceId].lastSeenAt = nowIso()
    }
    return { accountId: record.accountId, deviceId: record.deviceId, tokenHash }
  }

  const resultPath = (accountId: string, fileHash: string): string =>
    join(resultsDir, sha256(accountId).slice(0, 16), `${sha256(fileHash).slice(0, 32)}.json`)

  const cacheKey = (accountId: string, fileHash: string): string => `${accountId}:${fileHash}`

  const saveResultFile = (accountId: string, result: ReflowResult): string => {
    const file = resultPath(accountId, result.fileHash)
    mkdirSync(join(file, '..'), { recursive: true })
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(result), 'utf8')
    renameSync(tmp, file)
    return file
  }

  const readResultFile = (accountId: string, fileHash: string): ReflowResult | null => {
    const file = resultPath(accountId, fileHash)
    try {
      if (!existsSync(file)) return null
      return JSON.parse(readFileSync(file, 'utf8')) as ReflowResult
    } catch {
      return null
    }
  }

  const blobPath = (jobId: string): string => join(blobsDir, `${jobId}.pdf`)

  const publicJob = (job: StoredJob): ReflowJob => ({
    id: job.id,
    accountId: job.accountId,
    workerDeviceId: job.workerDeviceId,
    fileHash: job.fileHash,
    title: job.title,
    fileName: job.fileName,
    size: job.size,
    pages: job.pages,
    status: job.status,
    error: job.error,
    engine: job.engine ?? 'local',
    charged: job.charged,
    engineVersion: job.engineVersion,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt
  })

  const server = http.createServer((req, res) => {
    void (async () => {
      try {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const path = url.pathname
        const method = req.method ?? 'GET'

        if (method === 'OPTIONS') {
          res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type,Authorization,X-Device-Id',
            'Access-Control-Max-Age': '86400'
          })
          res.end()
          return
        }

        if (path === '/api/health' && method === 'GET') {
          sendJson(res, 200, { ok: true, name: 'CiteWeave Reflow Relay', version: SERVER_VERSION })
          return
        }

        // KaTeX 静态资源（安卓端公式渲染用；无需鉴权）
        if (path.startsWith('/api/katex/') && method === 'GET') {
          const rel = decodeURIComponent(path.slice('/api/katex/'.length))
          const root = options.katexDir ? resolve(options.katexDir) : ''
          const target = root ? resolve(root, rel) : ''
          if (!root || !target.startsWith(root + sep) || !existsSync(target)) {
            sendJson(res, 404, { error: 'NOT_FOUND', message: '资源不存在。' })
            return
          }
          const ext = target.slice(target.lastIndexOf('.') + 1).toLowerCase()
          const mime =
            ext === 'css'
              ? 'text/css; charset=utf-8'
              : ext === 'js'
                ? 'application/javascript; charset=utf-8'
                : ext === 'woff2'
                  ? 'font/woff2'
                  : ext === 'woff'
                    ? 'font/woff'
                    : ext === 'ttf'
                      ? 'font/ttf'
                      : ext === 'svg'
                        ? 'image/svg+xml'
                        : 'application/octet-stream'
          const body = readFileSync(target)
          res.writeHead(200, {
            'Content-Type': mime,
            'Content-Length': body.length,
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'public, max-age=86400'
          })
          res.end(body)
          return
        }

        // ---------- 账号 ----------
        if (path === '/api/auth/register' && method === 'POST') {
          const body = await readJson(req)
          const account = normalizeAccount(String(body.account ?? ''))
          const password = String(body.password ?? '')
          const name = String(body.name ?? '').trim() || account
          if (account.length < 3 || account.length > 64) {
            sendJson(res, 400, { error: 'BAD_ACCOUNT', message: '账号长度需在 3–64 个字符之间。' })
            return
          }
          if (password.length < 6) {
            sendJson(res, 400, { error: 'BAD_PASSWORD', message: '密码至少 6 位。' })
            return
          }
          if (Object.values(db.accounts).some((a) => a.account === account)) {
            sendJson(res, 409, { error: 'ACCOUNT_EXISTS', message: '该账号已注册，请直接登录。' })
            return
          }
          const salt = randomBytes(16).toString('hex')
          const record: AccountRecord = {
            id: randomId('acc'),
            account,
            name,
            salt,
            passwordHash: hashPassword(password, salt),
            createdAt: nowIso()
          }
          db.accounts[record.id] = record
          if (freeGrant > 0) addLedger(record.id, 'grant', freeGrant, undefined, '新用户免费发送次数')
          const token = issueToken(record.id)
          saveDb()
          sendJson(res, 200, { token, account: publicAccount(record), quota: quotaOf(record.id) })
          return
        }

        if (path === '/api/auth/login' && method === 'POST') {
          const body = await readJson(req)
          const account = normalizeAccount(String(body.account ?? ''))
          const password = String(body.password ?? '')
          const record = Object.values(db.accounts).find((a) => a.account === account)
          if (!record) {
            sendJson(res, 401, { error: 'BAD_CREDENTIALS', message: '账号或密码不正确。' })
            return
          }
          const candidate = Buffer.from(hashPassword(password, record.salt), 'hex')
          const expected = Buffer.from(record.passwordHash, 'hex')
          if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) {
            sendJson(res, 401, { error: 'BAD_CREDENTIALS', message: '账号或密码不正确。' })
            return
          }
          const deviceName = String(body.deviceName ?? '').trim()
          let deviceId: string | undefined
          if (deviceName) {
            const existing = Object.values(db.devices).find(
              (d) => d.accountId === record.id && d.name === deviceName && d.platform === 'desktop'
            )
            if (existing) {
              deviceId = existing.id
              existing.lastSeenAt = nowIso()
            } else {
              const device: DeviceRecord = {
                id: randomId('dev'),
                accountId: record.id,
                name: deviceName,
                platform: 'desktop',
                createdAt: nowIso(),
                lastSeenAt: nowIso()
              }
              db.devices[device.id] = device
              deviceId = device.id
            }
          }
          const token = issueToken(record.id, deviceId)
          saveDb()
          sendJson(res, 200, { token, deviceId, account: publicAccount(record), quota: quotaOf(record.id) })
          return
        }

        if (path === '/api/pair' && method === 'POST') {
          // 配对不要求安卓端已登录：凭桌面端生成的配对码加入同一账号
          const body = await readJson(req)
          const code = String(body.code ?? '').trim()
          const pending = db.pairingCodes[code]
          if (!pending || Date.parse(pending.expiresAt) < Date.now()) {
            sendJson(res, 400, { error: 'BAD_CODE', message: '配对码不存在或已过期，请在电脑上重新生成。' })
            return
          }
          const owner = db.accounts[pending.accountId]
          if (!owner) {
            sendJson(res, 400, { error: 'BAD_CODE', message: '配对码对应的账号不存在。' })
            return
          }
          const name = String(body.name ?? '安卓设备').trim().slice(0, 40) || '安卓设备'
          const platform = String(body.platform ?? 'android').trim().slice(0, 16) || 'android'
          const device: DeviceRecord = {
            id: randomId('dev'),
            accountId: owner.id,
            name,
            platform,
            createdAt: nowIso(),
            lastSeenAt: nowIso()
          }
          db.devices[device.id] = device
          const token = issueToken(owner.id, device.id)
          saveDb()
          sendJson(res, 200, {
            token,
            deviceId: device.id,
            account: publicAccount(owner),
            quota: quotaOf(owner.id),
            desktop: publicDevices(owner.id).find((d) => d.platform === 'desktop') ?? null
          })
          return
        }

        const auth = authOf(req)
        if (!auth) {
          sendJson(res, 401, { error: 'UNAUTHORIZED', message: '请先登录。' })
          return
        }
        const account = db.accounts[auth.accountId]
        if (!account) {
          sendJson(res, 401, { error: 'UNAUTHORIZED', message: '账号不存在。' })
          return
        }

        if (path === '/api/me' && method === 'GET') {
          sendJson(res, 200, {
            account: publicAccount(account),
            quota: quotaOf(account.id),
            devices: publicDevices(account.id),
            freeGrant
          })
          return
        }

        if (path === '/api/ledger' && method === 'GET') {
          sendJson(res, 200, { entries: db.ledger.filter((e) => e.accountId === account.id).slice(-100).reverse() })
          return
        }

        // ---------- 设备配对 ----------
        if (path === '/api/desktop/pairing-code' && method === 'POST') {
          const body = await readJson(req)
          const deviceName = String(body.deviceName ?? '桌面端').trim().slice(0, 40) || '桌面端'
          let deviceId = typeof body.deviceId === 'string' && db.devices[body.deviceId] ? body.deviceId : undefined
          if (deviceId && db.devices[deviceId].accountId !== account.id) deviceId = undefined
          if (!deviceId) {
            const device: DeviceRecord = {
              id: randomId('dev'),
              accountId: account.id,
              name: deviceName,
              platform: 'desktop',
              createdAt: nowIso(),
              lastSeenAt: nowIso()
            }
            db.devices[device.id] = device
            deviceId = device.id
          } else {
            db.devices[deviceId].lastSeenAt = nowIso()
            db.devices[deviceId].name = deviceName
          }
          // 清理过期配对码
          for (const [key, item] of Object.entries(db.pairingCodes)) {
            if (Date.parse(item.expiresAt) < Date.now()) delete db.pairingCodes[key]
          }
          let code = ''
          for (let i = 0; i < 20; i += 1) {
            const candidate = String(randomInt(0, 1000000)).padStart(6, '0')
            if (!db.pairingCodes[candidate]) {
              code = candidate
              break
            }
          }
          const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString()
          db.pairingCodes[code] = { code, accountId: account.id, expiresAt }
          saveDb()
          sendJson(res, 200, { code, expiresAt, deviceId })
          return
        }

        if (path === '/api/devices' && method === 'GET') {
          sendJson(res, 200, { devices: publicDevices(account.id) })
          return
        }

        if (path.startsWith('/api/devices/') && method === 'DELETE') {
          const id = decodeURIComponent(path.slice('/api/devices/'.length))
          const device = db.devices[id]
          if (!device || device.accountId !== account.id) {
            sendJson(res, 404, { error: 'NOT_FOUND', message: '设备不存在。' })
            return
          }
          delete db.devices[id]
          for (const [key, token] of Object.entries(db.tokens)) {
            if (token.deviceId === id) delete db.tokens[key]
          }
          saveDb()
          sendJson(res, 200, { ok: true })
          return
        }

        // ---------- 重排任务 ----------
        if (path === '/api/reflow/jobs' && method === 'POST') {
          const body = await readJson(req)
          const fileHash = String(body.fileHash ?? '').trim()
          const title = String(body.title ?? '').trim() || '未命名文档'
          const fileName = String(body.fileName ?? '').trim() || undefined
          const size = Number(body.size ?? 0) || 0
          const pages = Number(body.pages ?? 0) || undefined
          const engine = body.engine === 'ai' ? 'ai' : 'local'
          if (!fileHash || fileHash.length > 128) {
            sendJson(res, 400, { error: 'BAD_REQUEST', message: '缺少文件指纹。' })
            return
          }
          expirePreviews(account.id)
          // 缓存命中：同一账号、同一文件指纹的历史结果直接复用，不再发送、不扣次数
          const cached = db.cache[cacheKey(account.id, fileHash)]
          if (cached) {
            const result = readResultFile(account.id, fileHash)
            if (result) {
              const cachedJob: ReflowJob = {
                id: randomId('job'),
                accountId: account.id,
                fileHash,
                title: result.title || title,
                fileName,
                size,
                pages: result.pages,
                status: 'done',
                engine: engine,
                charged: false,
                engineVersion: result.engine,
                createdAt: nowIso(),
                updatedAt: nowIso(),
                finishedAt: cached.createdAt
              }
              sendJson(res, 200, { job: cachedJob, quota: quotaOf(account.id), cached: result })
              return
            }
          }
          const quota = quotaOf(account.id)
          if (quota.balance <= 0) {
            sendJson(res, 402, {
              error: 'QUOTA_EXHAUSTED',
              message:
                '发送次数已用完。每次发送重排先扣 1 次发送次数，预览结果不满意取消时会退回。目前处于免费体验期，新账号赠送发送次数。',
              quota
            })
            return
          }
          const now = nowIso()
          const job: StoredJob = {
            id: randomId('job'),
            accountId: account.id,
            fileHash,
            title,
            fileName,
            size,
            pages,
            engine,
            status: 'queued',
            // 发送即扣 1 次「发送次数」；预览不满意取消 / 失败 / 超时会退回
            charged: true,
            createdAt: now,
            updatedAt: now
          }
          db.jobs[job.id] = job
          addLedger(account.id, 'consume', -1, job.id, `发送重排：${title}`)
          saveDb()
          sendJson(res, 200, { job: publicJob(job), quota: quotaOf(account.id) })
          return
        }

        if (path === '/api/reflow/jobs' && method === 'GET') {
          const jobs = Object.values(db.jobs)
            .filter((j) => j.accountId === account.id)
            .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
            .slice(0, 50)
            .map(publicJob)
          sendJson(res, 200, { jobs, quota: quotaOf(account.id) })
          return
        }

        const jobMatch = /^\/api\/reflow\/jobs\/([^/]+)(?:\/(source|result|cancel|confirm|ack|fail))?$/.exec(path)
        if (jobMatch) {
          const jobId = decodeURIComponent(jobMatch[1])
          const action = jobMatch[2] ?? ''
          const job = db.jobs[jobId]
          if (!job || job.accountId !== account.id) {
            sendJson(res, 404, { error: 'NOT_FOUND', message: '任务不存在。' })
            return
          }

          if (!action && method === 'GET') {
            sendJson(res, 200, { job: publicJob(job), quota: quotaOf(account.id) })
            return
          }

          if (action === 'source' && method === 'PUT') {
            if (job.status !== 'queued' && job.status !== 'source_ready') {
              sendJson(res, 409, { error: 'BAD_STATE', message: '当前任务状态不能上传文件。' })
              return
            }
            const raw = await readBody(req, MAX_PDF_BYTES)
            if (!raw.length) {
              sendJson(res, 400, { error: 'EMPTY_BODY', message: '文件为空。' })
              return
            }
            writeFileSync(blobPath(job.id), raw)
            job.size = raw.length
            job.status = 'source_ready'
            job.updatedAt = nowIso()
            saveDb()
            sendJson(res, 200, { ok: true, job: publicJob(job) })
            return
          }

          if (action === 'source' && method === 'GET') {
            const file = blobPath(job.id)
            if (!existsSync(file)) {
              sendJson(res, 404, { error: 'NO_SOURCE', message: '任务文件不存在或已被清理。' })
              return
            }
            const size = statSync(file).size
            res.writeHead(200, {
              'Content-Type': 'application/pdf',
              'Content-Length': size,
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store'
            })
            createReadStream(file).pipe(res)
            return
          }

          if (action === 'result' && method === 'PUT') {
            if (job.status !== 'running' && job.status !== 'source_ready') {
              sendJson(res, 409, { error: 'BAD_STATE', message: '当前任务状态不能提交结果。' })
              return
            }
            const body = await readJson(req, MAX_JSON_BYTES)
            const rawResult = (body.result ?? body) as Partial<ReflowResult>
            if (!rawResult || rawResult.version !== 1 || !Array.isArray(rawResult.blocks)) {
              sendJson(res, 400, { error: 'BAD_RESULT', message: '重排结果格式不正确。' })
              return
            }
            const result: ReflowResult = {
              version: 1,
              engine: String(rawResult.engine ?? 'local-layout-v2'),
              ...(typeof (rawResult as { engineLabel?: unknown }).engineLabel === 'string'
                ? { engineLabel: String((rawResult as { engineLabel?: unknown }).engineLabel) }
                : {}),
              fileHash: job.fileHash,
              title: String(rawResult.title ?? job.title),
              pages: Number(rawResult.pages ?? job.pages ?? 0) || 0,
              createdAt: new Date().toISOString(),
              blocks: rawResult.blocks,
              stats: rawResult.stats ?? {
                blocks: rawResult.blocks.length,
                chars: rawResult.blocks.reduce((sum, b) => sum + String(b.text ?? '').length, 0),
                headings: rawResult.blocks.filter((b) => b.type === 'heading').length
              }
            }
            saveResultFile(account.id, result)
            // 发送时已扣 1 次发送次数；结果回传进入预览，确认后保留并写入缓存，取消 / 不满意会退回
            job.status = 'preview_ready'
            job.engineVersion = result.engine
            job.finishedAt = nowIso()
            job.updatedAt = job.finishedAt
            job.error = undefined
            try {
              rmSync(blobPath(job.id), { force: true })
            } catch {
              // 清理失败不影响结果
            }
            saveDb()
            sendJson(res, 200, { ok: true, job: publicJob(job), quota: quotaOf(account.id) })
            return
          }

          if (action === 'result' && method === 'GET') {
            if (job.status !== 'done' && job.status !== 'preview_ready') {
              sendJson(res, 409, { error: 'NOT_READY', message: '重排尚未完成。', job: publicJob(job) })
              return
            }
            const result = readResultFile(account.id, job.fileHash)
            if (!result) {
              sendJson(res, 404, { error: 'NO_RESULT', message: '重排结果不存在。' })
              return
            }
            sendJson(res, 200, { result, job: publicJob(job), preview: job.status === 'preview_ready' })
            return
          }

          // 手机预览后点「确认」：保留发送时已扣的 1 次发送次数，并写入缓存（以后再看不再扣）
          if (action === 'confirm' && method === 'POST') {
            if (job.status === 'done' && job.charged) {
              sendJson(res, 200, { ok: true, job: publicJob(job), quota: quotaOf(account.id), alreadyConfirmed: true })
              return
            }
            if (job.status !== 'preview_ready') {
              sendJson(res, 409, {
                error: 'BAD_STATE',
                message:
                  job.status === 'canceled'
                    ? '任务已取消（发送次数已退回），无法确认。'
                    : '重排尚未完成，无法确认。',
                job: publicJob(job)
              })
              return
            }
            const result = readResultFile(account.id, job.fileHash)
            if (!result) {
              sendJson(res, 404, { error: 'NO_RESULT', message: '重排结果已失效，请重新发送重排。' })
              return
            }
            job.status = 'done'
            if (!job.charged) {
              // 兼容升级前创建、发送时未扣费的任务：确认时补记一次发送
              job.charged = true
              addLedger(account.id, 'consume', -1, job.id, `发送重排：${job.title}`)
            }
            job.finishedAt = job.finishedAt ?? nowIso()
            job.updatedAt = nowIso()
            db.cache[cacheKey(account.id, job.fileHash)] = {
              engineVersion: result.engine,
              createdAt: job.updatedAt,
              title: result.title
            }
            saveDb()
            sendJson(res, 200, { ok: true, job: publicJob(job), quota: quotaOf(account.id) })
            return
          }

          if (action === 'fail' && method === 'POST') {
            if (job.status === 'done' || job.status === 'failed' || job.status === 'canceled') {
              sendJson(res, 200, { ok: true, job: publicJob(job) })
              return
            }
            const body = await readJson(req)
            job.status = 'failed'
            job.error = String(body.error ?? '重排失败').slice(0, 300)
            job.finishedAt = nowIso()
            job.updatedAt = job.finishedAt
            if (job.charged) {
              addLedger(account.id, 'refund', 1, job.id, `重排失败退回：${job.title}`)
              job.charged = false
            }
            try {
              rmSync(blobPath(job.id), { force: true })
            } catch {
              // ignore
            }
            saveDb()
            sendJson(res, 200, { ok: true, job: publicJob(job), quota: quotaOf(account.id) })
            return
          }

          if (action === 'cancel' && method === 'POST') {
            if (job.status === 'done' || job.status === 'failed' || job.status === 'canceled') {
              sendJson(res, 200, { ok: true, job: publicJob(job), quota: quotaOf(account.id) })
              return
            }
            if (job.status === 'running') {
              sendJson(res, 409, { error: 'ALREADY_RUNNING', message: '电脑正在重排这篇文献，请稍候。' })
              return
            }
            const wasPreview = job.status === 'preview_ready'
            job.status = 'canceled'
            job.finishedAt = nowIso()
            job.updatedAt = job.finishedAt
            if (job.charged) {
              addLedger(account.id, 'refund', 1, job.id, `取消重排退回：${job.title}`)
              job.charged = false
              job.error = '已取消，1 次发送次数已退回。'
            }
            try {
              rmSync(blobPath(job.id), { force: true })
            } catch {
              // ignore
            }
            // 预览阶段取消：退回发送次数并删除未确认的结果文件
            if (wasPreview && !db.cache[cacheKey(job.accountId, job.fileHash)]) {
              try {
                rmSync(resultPath(job.accountId, job.fileHash), { force: true })
              } catch {
                // ignore
              }
            }
            saveDb()
            sendJson(res, 200, { ok: true, job: publicJob(job), quota: quotaOf(account.id) })
            return
          }

          if (action === 'ack' && method === 'POST') {
            job.acked = true
            job.updatedAt = nowIso()
            saveDb()
            sendJson(res, 200, { ok: true })
            return
          }
        }

        // ---------- 桌面端接单 ----------
        if (path === '/api/desktop/claim' && method === 'POST') {
          const body = await readJson(req)
          const deviceId = typeof body.deviceId === 'string' ? body.deviceId : auth.deviceId
          expirePreviews(account.id)
          // 回收超时未完成的 running 任务（桌面端崩溃/断网）
          const now = Date.now()
          for (const job of Object.values(db.jobs)) {
            if (job.accountId !== account.id) continue
            if (job.status === 'running' && job.startedAt && now - Date.parse(job.startedAt) > RUNNING_STALE_MS) {
              job.status = existsSync(blobPath(job.id)) ? 'source_ready' : 'failed'
              job.updatedAt = nowIso()
              job.workerDeviceId = undefined
              if (job.status === 'failed' && job.charged) {
                addLedger(account.id, 'refund', 1, job.id, `重排超时退回：${job.title}`)
                job.charged = false
                job.error = '重排超时，已退回 1 次发送次数。'
              }
            }
          }
          const pending = Object.values(db.jobs)
            .filter((j) => j.accountId === account.id && j.status === 'source_ready' && existsSync(blobPath(j.id)))
            .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
          const job = pending[0]
          if (!job) {
            saveDb()
            sendJson(res, 200, { job: null, quota: quotaOf(account.id) })
            return
          }
          job.status = 'running'
          job.workerDeviceId = deviceId
          job.startedAt = nowIso()
          job.updatedAt = job.startedAt
          saveDb()
          sendJson(res, 200, { job: publicJob(job), quota: quotaOf(account.id) })
          return
        }

        sendJson(res, 404, { error: 'NOT_FOUND', message: '接口不存在。' })
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message === 'BODY_TOO_LARGE') {
          sendJson(res, 413, { error: 'TOO_LARGE', message: '文件过大。' })
        } else {
          log(`[relay] ${message}`)
          sendJson(res, 500, { error: 'SERVER_ERROR', message })
        }
      }
    })()
  })

  const desiredPort = options.port ?? DEFAULT_PORT
  const host = options.host ?? '0.0.0.0'
  let port = 0
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const candidate = desiredPort + attempt
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.removeListener('listening', onListening)
          reject(error)
        }
        const onListening = (): void => {
          server.removeListener('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(candidate, host)
      })
      port = candidate
      break
    } catch {
      // 端口占用则试下一个
    }
  }
  if (!port) throw new Error('无法启动重排中继服务：端口被占用。')

  log(`[relay] listening on http://${host}:${port}`)
  return {
    port,
    urls: lanUrls(port),
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve())
        // 强制断开 keep-alive 连接，避免关闭窗口时残留
        server.closeAllConnections?.()
      })
  }
}
