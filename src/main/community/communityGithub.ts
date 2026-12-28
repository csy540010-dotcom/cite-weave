/**
 * GitHub 社区（Issues 驱动）主进程客户端。
 *
 * 设计：零自建服务器。
 * - 读（未登录可看）：公开仓库 Issues 与评论走 GitHub REST，带 ETag 本地缓存；
 *   304 不消耗匿名限流额度，断网/限流时回退缓存。
 * - 写（需登录）：GitHub OAuth Device Flow 获取用户令牌，只保存在主进程
 *   （Windows 下用 safeStorage 加密落盘，渲染层永远拿不到令牌）。
 * - 讨论/插件用 HTML 注释内嵌 base64 JSON 元数据，不依赖仓库预先创建标签；
 *   仓库缺失或有内容问题时返回可读错误而非抛出异常。
 */
import { app, BrowserWindow, ipcMain, net, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  COMMUNITY_GITHUB_CLIENT_ID,
  COMMUNITY_GITHUB_DEFAULT_REPO,
  COMMUNITY_GITHUB_OAUTH_SCOPE,
  type CommunityAuthor,
  type CommunityAuthStatus,
  type CommunityDeviceLoginStart,
  type CommunityDiscussion,
  type CommunityDiscussionCategory,
  type CommunityDiscussionInput,
  type CommunityListResult,
  type CommunityMutationResult,
  type CommunityPluginPublishInput,
  type CommunityPluginSubmission,
  type CommunityReactionContent,
  type CommunityReactionSnapshot,
  type CommunityReactionState,
  type CommunityReactionSummary,
  type CommunityReply
} from '../../shared/communityGithubTypes'
import type { PluginManifest } from '../../shared/pluginTypes'
import { isOfficialPluginId } from '../../shared/pluginTypes'
import { normalizeManifest } from '../plugins/pluginStore'

const ISSUES_PER_PAGE = 20
const MAX_TITLE = 150
const MAX_DISCUSSION_BODY = 20000
const MAX_REPLY_BODY = 10000
const MAX_CACHE_ENTRIES = 160
const REQUEST_TIMEOUT_MS = 15000
const MARKER_RE = /<!--\s*citeweave:(discussion|plugin):v1\s+([A-Za-z0-9+/=]+)\s*-->/g

type RawUser = {
  login?: string
  avatar_url?: string
  html_url?: string
}

type RawLabel = { name?: string; color?: string }

type RawReactionCounts = {
  total_count?: number
  '+1'?: number
  '-1'?: number
  laugh?: number
  hooray?: number
  confused?: number
  heart?: number
  rocket?: number
  eyes?: number
}

type RawReaction = {
  id?: number
  content?: string
  user?: RawUser | null
}

type RawIssue = {
  number?: number
  title?: string
  body?: string | null
  user?: RawUser | null
  labels?: RawLabel[]
  created_at?: string
  updated_at?: string
  comments?: number
  html_url?: string
  state?: string
  locked?: boolean
  pull_request?: unknown
  reactions?: RawReactionCounts
}

const REACTION_CONTENTS: readonly CommunityReactionContent[] = [
  '+1',
  '-1',
  'laugh',
  'hooray',
  'confused',
  'heart',
  'rocket',
  'eyes'
]

const REACTION_ACCEPT = 'application/vnd.github.squirrel-girl+json'

type RawComment = {
  id?: number
  user?: RawUser | null
  body?: string | null
  created_at?: string
  updated_at?: string
  html_url?: string
  author_association?: string
  reactions?: RawReactionCounts
}

type IssueMarker =
  | {
      kind: 'discussion'
      meta: { category?: string; tags?: unknown; pluginId?: string }
    }
  | {
      kind: 'plugin'
      meta: { manifest?: unknown; license?: string; sourceRepo?: string; changelog?: string }
    }

type CacheEntry = { etag?: string; data: unknown; fetchedAt: string }
type CacheStore = Record<string, CacheEntry>

type StoredSession = {
  token: string
  login: string
  name?: string
  avatarUrl?: string
  htmlUrl?: string
  scopes?: string[]
}

type RequestResult = {
  status: number
  data: unknown
  headers: Headers | null
  error?: string
}

let cacheStore: CacheStore | null = null
let session: StoredSession | null = null
let sessionLoaded = false
let deviceLoginGeneration = 0
let pollingDeviceLogin = false

function repoSlug(): string {
  const fromEnv = process.env.CITEWEAVE_COMMUNITY_REPO?.trim()
  const value = fromEnv || COMMUNITY_GITHUB_DEFAULT_REPO
  return /^[\w.-]+\/[\w.-]+$/.test(value) ? value : COMMUNITY_GITHUB_DEFAULT_REPO
}

function repoUrl(): string {
  return `https://github.com/${repoSlug()}`
}

function clientId(): string {
  return (process.env.CITEWEAVE_GITHUB_CLIENT_ID || COMMUNITY_GITHUB_CLIENT_ID || '').trim()
}

function userDataFile(name: string): string {
  return join(app.getPath('userData'), name)
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!existsSync(filePath)) return fallback
    return JSON.parse(readFileSync(filePath, 'utf8')) as T
  } catch {
    return fallback
  }
}

function writeJsonFile(filePath: string, value: unknown): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(value), 'utf8')
  } catch {
    /* 缓存写失败不影响功能 */
  }
}

function loadCache(): CacheStore {
  if (cacheStore) return cacheStore
  const raw = readJsonFile<CacheStore>(userDataFile('community-github-cache.json'), {})
  cacheStore = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  return cacheStore
}

function persistCache(): void {
  if (!cacheStore) return
  const entries = Object.entries(cacheStore)
  if (entries.length > MAX_CACHE_ENTRIES) {
    entries.sort((a, b) => String(b[1].fetchedAt).localeCompare(String(a[1].fetchedAt)))
    cacheStore = Object.fromEntries(entries.slice(0, MAX_CACHE_ENTRIES))
  }
  writeJsonFile(userDataFile('community-github-cache.json'), cacheStore)
}

function cacheKey(...parts: Array<string | number>): string {
  return parts.join(':')
}

function invalidateCache(prefix: string): void {
  const store = loadCache()
  for (const key of Object.keys(store)) {
    if (key.startsWith(prefix)) delete store[key]
  }
  persistCache()
}

function isEncryptionAvailable(): boolean {
  try {
    return safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

function sessionFilePath(): string {
  return userDataFile('community-github-session.bin')
}

function loadSession(): StoredSession | null {
  if (sessionLoaded) return session
  sessionLoaded = true
  const file = sessionFilePath()
  if (!existsSync(file) || !isEncryptionAvailable()) return null
  try {
    const decrypted = safeStorage.decryptString(readFileSync(file))
    const parsed = JSON.parse(decrypted) as StoredSession
    if (parsed && typeof parsed.token === 'string' && typeof parsed.login === 'string') {
      session = parsed
      return session
    }
  } catch {
    /* 密文损坏或系统密钥变化：清掉旧会话 */
    try {
      rmSync(file, { force: true })
    } catch {
      /* ignore */
    }
  }
  return null
}

function persistSession(next: StoredSession | null): void {
  sessionLoaded = true
  session = next
  const file = sessionFilePath()
  try {
    if (!next) {
      rmSync(file, { force: true })
      return
    }
    if (!isEncryptionAvailable()) return
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, safeStorage.encryptString(JSON.stringify(next)))
  } catch {
    /* 落盘失败时仅保留内存会话 */
  }
}

function currentToken(): string | undefined {
  return loadSession()?.token
}

function clearSession(): void {
  persistSession(null)
}

function broadcastAuth(error?: string): void {
  const payload = getAuthStatus(error)
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('community:auth-changed', payload)
  }
}

function getAuthStatus(error?: string): CommunityAuthStatus {
  const current = loadSession()
  return {
    loggedIn: Boolean(current?.token && current.login),
    login: current?.login,
    name: current?.name,
    avatarUrl: current?.avatarUrl,
    htmlUrl: current?.htmlUrl,
    clientConfigured: Boolean(clientId()),
    encryptionAvailable: isEncryptionAvailable(),
    scopes: current?.scopes,
    error
  }
}

function timeoutSignal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS)
}

async function rawRequest(
  url: string,
  options: {
    method?: string
    token?: string
    body?: string
    headers?: Record<string, string>
  } = {}
): Promise<RequestResult> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'CiteWeave-Community',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(options.headers ?? {})
  }
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json'
  try {
    const response = await net.fetch(url, {
      method: options.method ?? 'GET',
      headers,
      body: options.body,
      signal: timeoutSignal()
    })
    const text = await response.text()
    let data: unknown = undefined
    if (text) {
      try {
        data = JSON.parse(text)
      } catch {
        data = text
      }
    }
    return { status: response.status, data, headers: response.headers }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { status: 0, data: undefined, headers: null, error: message }
  }
}

function githubErrorMessage(res: RequestResult, context: string): string {
  if (res.status === 0) return `${context}失败：无法连接 GitHub（${res.error || '网络错误'}）`
  const body = res.data && typeof res.data === 'object' ? (res.data as { message?: string }) : null
  if (res.status === 404) {
    return `社区仓库尚未创建或不可访问（${repoSlug()}）。请在 GitHub 创建公开仓库并启用 Issues 后重试。`
  }
  if (res.status === 401) return 'GitHub 登录已失效，请重新登录。'
  if ((res.status === 403 || res.status === 429) && res.headers?.get('x-ratelimit-remaining') === '0') {
    const resetAt = Number(res.headers.get('x-ratelimit-reset') || '')
    const when = Number.isFinite(resetAt) && resetAt > 0 ? `，约 ${new Date(resetAt * 1000).toLocaleTimeString('zh-CN')} 恢复` : ''
    return `GitHub API 匿名访问额度已用完${when}，请稍后再试或登录 GitHub。`
  }
  const detail = body?.message ? `：${body.message}` : ''
  return `${context}失败（GitHub HTTP ${res.status}${detail}）`
}

function maybeHandleUnauthorized(res: RequestResult, token?: string): void {
  if (res.status === 401 && token) {
    clearSession()
    broadcastAuth('GitHub 登录已失效，请重新登录。')
  }
}

/**
 * 带 ETag 缓存的公开 GET。
 * 返回 ok=false 仅当无可用缓存且请求失败；有缓存时返回 ok=true、fromCache=true，并带 warning。
 */
async function cachedGet<T>(
  cacheName: string,
  path: string,
  options: { authenticated?: boolean; context: string; headers?: Record<string, string> }
): Promise<{
  ok: boolean
  data?: T
  fromCache: boolean
  fetchedAt: string
  error?: string
  status?: number
}> {
  const repo = repoSlug()
  const key = cacheKey(repo, cacheName)
  const store = loadCache()
  const cached = store[key]
  const url = `https://api.github.com${path}`
  const token = options.authenticated === false ? undefined : currentToken()

  const perform = async (authToken?: string, useEtag = true): Promise<RequestResult> => {
    const headers: Record<string, string> = { ...(options.headers ?? {}) }
    if (useEtag && cached?.etag) headers['If-None-Match'] = cached.etag
    return rawRequest(url, { token: authToken, headers })
  }

  let res = await perform(token)
  // 过期令牌：清会话后按匿名再请求一次（匿名读取公开仓库无需登录）
  if (res.status === 401 && token) {
    maybeHandleUnauthorized(res, token)
    res = await perform(undefined)
  }
  if (res.status === 304 && cached) {
    return { ok: true, data: cached.data as T, fromCache: true, fetchedAt: cached.fetchedAt }
  }
  if (res.status === 304 && !cached) {
    res = await perform(token, false)
  }
  if (res.status >= 200 && res.status < 300) {
    const fetchedAt = new Date().toISOString()
    store[key] = {
      etag: res.headers?.get('etag') || undefined,
      data: res.data,
      fetchedAt
    }
    persistCache()
    return { ok: true, data: res.data as T, fromCache: false, fetchedAt, status: res.status }
  }
  const error = githubErrorMessage(res, options.context)
  if (cached) {
    return {
      ok: true,
      data: cached.data as T,
      fromCache: true,
      fetchedAt: cached.fetchedAt,
      error: `${error}（当前显示上次缓存）`,
      status: res.status
    }
  }
  return { ok: false, fromCache: false, fetchedAt: new Date().toISOString(), error, status: res.status }
}

function buildMarker(kind: 'discussion' | 'plugin', meta: unknown): string {
  const encoded = Buffer.from(JSON.stringify(meta), 'utf8').toString('base64')
  return `<!-- citeweave:${kind}:v1 ${encoded} -->`
}

function parseMarker(rawBody: string): { marker: IssueMarker | null; cleanBody: string } {
  let marker: IssueMarker | null = null
  for (const match of rawBody.matchAll(MARKER_RE)) {
    if (marker) continue
    try {
      const kind = match[1]
      const decoded = JSON.parse(Buffer.from(match[2], 'base64').toString('utf8')) as Record<
        string,
        unknown
      >
      if (kind === 'discussion') {
        marker = {
          kind,
          meta: {
            category: typeof decoded.category === 'string' ? decoded.category : undefined,
            tags: decoded.tags,
            pluginId: typeof decoded.pluginId === 'string' ? decoded.pluginId : undefined
          }
        }
      } else if (kind === 'plugin') {
        marker = {
          kind,
          meta: {
            manifest: decoded.manifest,
            license: typeof decoded.license === 'string' ? decoded.license : undefined,
            sourceRepo: typeof decoded.sourceRepo === 'string' ? decoded.sourceRepo : undefined,
            changelog: typeof decoded.changelog === 'string' ? decoded.changelog : undefined
          }
        }
      }
    } catch {
      /* 忽略损坏的标记，按普通 Issue 处理 */
    }
  }
  const cleanBody = rawBody.replace(MARKER_RE, '').replace(/\n{3,}/g, '\n\n').trim()
  return { marker, cleanBody }
}

function snapshotFromIssue(raw?: RawReactionCounts | null): CommunityReactionSnapshot {
  const counts: Partial<Record<CommunityReactionContent, number>> = {}
  let total = 0
  for (const content of REACTION_CONTENTS) {
    const value = Number(raw?.[content]) || 0
    if (value > 0) {
      counts[content] = value
      total += value
    }
  }
  const declared = Number(raw?.total_count) || 0
  return { total: declared > total ? declared : total, counts }
}

function summarizeReactions(
  rawList: RawReaction[],
  viewerLogin?: string
): CommunityReactionSummary[] {
  const counts = new Map<CommunityReactionContent, number>()
  const mine = new Set<CommunityReactionContent>()
  for (const raw of rawList) {
    const content = raw?.content
    if (!content || !REACTION_CONTENTS.includes(content as CommunityReactionContent)) continue
    const key = content as CommunityReactionContent
    counts.set(key, (counts.get(key) || 0) + 1)
    if (viewerLogin && raw.user?.login && raw.user.login === viewerLogin) mine.add(key)
  }
  return REACTION_CONTENTS.map((content) => ({
    content,
    count: counts.get(content) || 0,
    reacted: mine.has(content)
  }))
}

function toAuthor(user?: RawUser | null): CommunityAuthor | null {
  if (!user?.login) return null
  return {
    login: user.login,
    avatarUrl: user.avatar_url,
    htmlUrl: user.html_url
  }
}

function stripText(value: string): string {
  return value
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*`_~[\]()!-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function isPluginIssue(raw: RawIssue, marker: IssueMarker | null): boolean {
  if (marker?.kind === 'plugin') return true
  if (marker?.kind === 'discussion') return false
  return (raw.labels ?? []).some((label) => label.name === 'cw-plugin')
}

function toDiscussion(
  raw: RawIssue,
  marker: IssueMarker | null,
  cleanBody: string,
  viewerLogin?: string
): CommunityDiscussion {
  const number = Number(raw.number) || 0
  const author = toAuthor(raw.user)
  const meta = marker?.kind === 'discussion' ? marker.meta : null
  const category: CommunityDiscussionCategory = meta?.category === 'bug' ? 'bug' : 'knowledge'
  const metaTags = Array.isArray(meta?.tags)
    ? meta.tags
        .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
        .map((tag) => tag.trim().slice(0, 30))
        .slice(0, 6)
    : []
  const labelTags = (raw.labels ?? [])
    .map((label) => (typeof label.name === 'string' ? label.name.trim() : ''))
    .filter((name) => name && name !== 'cw-plugin' && name !== '知识讨论' && name !== '软件功能讨论')
    .slice(0, 4)
  const tags = metaTags.length > 0 ? metaTags : labelTags
  return {
    number,
    title: (raw.title ?? '').trim(),
    body: cleanBody,
    excerpt: stripText(cleanBody).slice(0, 140),
    author,
    createdAt: raw.created_at ?? new Date().toISOString(),
    updatedAt: raw.updated_at ?? raw.created_at ?? new Date().toISOString(),
    category,
    tags: tags.length > 0 ? tags : [category === 'bug' ? '软件功能讨论' : '知识讨论'],
    comments: Number(raw.comments) || 0,
    state: raw.state === 'closed' ? 'closed' : 'open',
    htmlUrl: raw.html_url ?? `${repoUrl()}/issues/${number}`,
    locked: Boolean(raw.locked),
    isOwn: Boolean(viewerLogin && author && author.login === viewerLogin),
    pluginId: meta?.pluginId?.trim() || undefined,
    reactions: snapshotFromIssue(raw.reactions)
  }
}

function toReply(
  raw: RawComment,
  discussionNumber: number,
  viewerLogin?: string
): CommunityReply {
  const author = toAuthor(raw.user)
  return {
    id: Number(raw.id) || 0,
    discussionNumber,
    author,
    body: (raw.body ?? '').trim(),
    createdAt: raw.created_at ?? new Date().toISOString(),
    updatedAt: raw.updated_at ?? raw.created_at ?? new Date().toISOString(),
    htmlUrl: raw.html_url ?? `${repoUrl()}/issues/${discussionNumber}`,
    isOwn: Boolean(viewerLogin && author && author.login === viewerLogin),
    authorAssociation: raw.author_association,
    reactions: snapshotFromIssue(raw.reactions)
  }
}

async function fetchIssuesPage(page: number): Promise<{
  ok: boolean
  raw: RawIssue[]
  hasMore: boolean
  fromCache: boolean
  fetchedAt: string
  error?: string
}> {
  const safePage = Number.isInteger(page) && page >= 1 ? page : 1
  const result = await cachedGet<RawIssue[]>(
    `issues:${safePage}`,
    `/repos/${repoSlug()}/issues?state=open&sort=updated&direction=desc&per_page=${ISSUES_PER_PAGE}&page=${safePage}`,
    { context: '读取社区内容' }
  )
  if (!result.ok || !Array.isArray(result.data)) {
    return {
      ok: false,
      raw: [],
      hasMore: false,
      fromCache: result.fromCache,
      fetchedAt: result.fetchedAt,
      error: result.error || 'GitHub 返回了无法识别的数据。'
    }
  }
  const all = result.data.filter((item) => item && !item.pull_request)
  return {
    ok: true,
    raw: all,
    hasMore: result.data.length >= ISSUES_PER_PAGE,
    fromCache: result.fromCache,
    fetchedAt: result.fetchedAt,
    error: result.error
  }
}

function emptyList<T>(page: number, error: string, fromCache = false): CommunityListResult<T> {
  return {
    ok: false,
    items: [],
    page,
    hasMore: false,
    fromCache,
    fetchedAt: new Date().toISOString(),
    repo: repoSlug(),
    repoUrl: repoUrl(),
    error
  }
}

export async function listCommunityDiscussions(
  page = 1
): Promise<CommunityListResult<CommunityDiscussion>> {
  const safePage = Number.isInteger(page) && page >= 1 ? page : 1
  const result = await fetchIssuesPage(safePage)
  if (!result.ok) return emptyList(safePage, result.error || '读取讨论失败。', result.fromCache)
  const viewer = loadSession()?.login
  const items: CommunityDiscussion[] = []
  for (const raw of result.raw) {
    const body = raw.body ?? ''
    const { marker, cleanBody } = parseMarker(body)
    if (isPluginIssue(raw, marker)) continue
    items.push(toDiscussion(raw, marker, cleanBody, viewer))
  }
  return {
    ok: true,
    items,
    page: safePage,
    hasMore: result.hasMore,
    fromCache: result.fromCache,
    fetchedAt: result.fetchedAt,
    repo: repoSlug(),
    repoUrl: repoUrl(),
    error: result.error
  }
}

export async function listCommunityDiscussionComments(
  discussionNumber: number
): Promise<CommunityListResult<CommunityReply>> {
  const number = Number(discussionNumber)
  if (!Number.isInteger(number) || number <= 0) {
    return { ...emptyList<CommunityReply>(1, '讨论编号无效。'), repo: repoSlug(), repoUrl: repoUrl() }
  }
  const result = await cachedGet<RawComment[]>(
    `comments:${number}`,
    `/repos/${repoSlug()}/issues/${number}/comments?per_page=100`,
    { context: '读取讨论回复' }
  )
  if (!result.ok || !Array.isArray(result.data)) {
    return emptyList(1, result.error || '读取回复失败。', result.fromCache)
  }
  const viewer = loadSession()?.login
  const items = result.data
    .map((raw) => toReply(raw, number, viewer))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return {
    ok: true,
    items,
    page: 1,
    hasMore: false,
    fromCache: result.fromCache,
    fetchedAt: result.fetchedAt,
    repo: repoSlug(),
    repoUrl: repoUrl(),
    error: result.error
  }
}

function mutationError(res: RequestResult, context: string): CommunityMutationResult<never> {
  if (res.status === 0) return { ok: false, error: githubErrorMessage(res, context) }
  const body = res.data && typeof res.data === 'object' ? (res.data as { message?: string }) : null
  if (res.status === 401) return { ok: false, authRequired: true, error: '请先登录 GitHub。' }
  return {
    ok: false,
    error: `${context}失败（GitHub HTTP ${res.status}${body?.message ? `：${body.message}` : ''}）`
  }
}

export async function createCommunityDiscussion(
  input: CommunityDiscussionInput
): Promise<CommunityMutationResult<CommunityDiscussion>> {
  const token = currentToken()
  if (!token) return { ok: false, authRequired: true, error: '发布讨论需要先登录 GitHub。' }
  const title = typeof input?.title === 'string' ? input.title.trim() : ''
  const body = typeof input?.body === 'string' ? input.body.trim() : ''
  if (title.length < 2 || title.length > MAX_TITLE) {
    return { ok: false, error: `标题长度需在 2–${MAX_TITLE} 个字符之间。` }
  }
  if (body.length > MAX_DISCUSSION_BODY) {
    return { ok: false, error: `正文最多 ${MAX_DISCUSSION_BODY} 个字符。` }
  }
  const category: CommunityDiscussionCategory = input?.category === 'bug' ? 'bug' : 'knowledge'
  const tags = Array.isArray(input?.tags)
    ? input.tags
        .filter((tag): tag is string => typeof tag === 'string' && tag.trim().length > 0)
        .map((tag) => tag.trim().slice(0, 30))
        .slice(0, 6)
    : []
  const marker = buildMarker('discussion', {
    category,
    tags,
    ...(typeof input?.pluginId === 'string' && input.pluginId.trim()
      ? { pluginId: input.pluginId.trim().slice(0, 80) }
      : {})
  })
  const issueBody = body ? `${body}\n\n${marker}` : marker
  const res = await rawRequest(`https://api.github.com/repos/${repoSlug()}/issues`, {
    method: 'POST',
    token,
    body: JSON.stringify({ title, body: issueBody })
  })
  maybeHandleUnauthorized(res, token)
  if (res.status !== 201) return mutationError(res, '发布讨论')
  const raw = res.data as RawIssue
  invalidateCache(`${repoSlug()}:issues:`)
  const { marker: parsedMarker, cleanBody } = parseMarker(issueBody)
  const item = toDiscussion(raw, parsedMarker, cleanBody, loadSession()?.login)
  return { ok: true, item }
}

export async function replyCommunityDiscussion(
  discussionNumber: number,
  bodyInput: string
): Promise<CommunityMutationResult<CommunityReply>> {
  const token = currentToken()
  if (!token) return { ok: false, authRequired: true, error: '回复需要先登录 GitHub。' }
  const number = Number(discussionNumber)
  const body = typeof bodyInput === 'string' ? bodyInput.trim() : ''
  if (!Number.isInteger(number) || number <= 0) return { ok: false, error: '讨论编号无效。' }
  if (!body) return { ok: false, error: '回复内容不能为空。' }
  if (body.length > MAX_REPLY_BODY) {
    return { ok: false, error: `回复最多 ${MAX_REPLY_BODY} 个字符。` }
  }
  const res = await rawRequest(
    `https://api.github.com/repos/${repoSlug()}/issues/${number}/comments`,
    { method: 'POST', token, body: JSON.stringify({ body }) }
  )
  maybeHandleUnauthorized(res, token)
  if (res.status !== 201) return mutationError(res, '发布回复')
  const raw = res.data as RawComment
  invalidateCache(`${repoSlug()}:comments:${number}`)
  invalidateCache(`${repoSlug()}:issues:`)
  return { ok: true, item: toReply(raw, number, loadSession()?.login) }
}

export async function deleteCommunityReply(
  commentId: number
): Promise<{ ok: boolean; error?: string; authRequired?: boolean }> {
  const token = currentToken()
  if (!token) return { ok: false, authRequired: true, error: '删除回复需要先登录 GitHub。' }
  const id = Number(commentId)
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: '回复编号无效。' }
  const res = await rawRequest(`https://api.github.com/repos/${repoSlug()}/issues/comments/${id}`, {
    method: 'DELETE',
    token
  })
  maybeHandleUnauthorized(res, token)
  if (res.status !== 204 && res.status !== 200) return mutationError(res, '删除回复')
  invalidateCache(`${repoSlug()}:comments:`)
  invalidateCache(`${repoSlug()}:issues:`)
  return { ok: true }
}

async function listReactionsFor(
  resourcePath: string,
  cacheName: string
): Promise<CommunityReactionState> {
  const result = await cachedGet<RawReaction[]>(
    cacheName,
    `${resourcePath}/reactions?per_page=100`,
    { context: '读取评价', headers: { Accept: REACTION_ACCEPT } }
  )
  const viewer = loadSession()?.login
  if (!result.ok || !Array.isArray(result.data)) {
    return {
      ok: false,
      reactions: summarizeReactions([], viewer),
      error: result.error || '读取评价失败。'
    }
  }
  return {
    ok: true,
    reactions: summarizeReactions(result.data, viewer),
    ...(result.error ? { error: result.error } : {})
  }
}

async function toggleReactionFor(
  resourcePath: string,
  content: CommunityReactionContent,
  invalidations: string[],
  reload: () => Promise<CommunityReactionState>
): Promise<CommunityReactionState> {
  if (!REACTION_CONTENTS.includes(content)) {
    return { ok: false, reactions: [], error: '不支持的评价类型。' }
  }
  const token = currentToken()
  if (!token) {
    return { ok: false, reactions: [], authRequired: true, error: '评价需要先登录 GitHub。' }
  }
  const viewer = loadSession()?.login
  const current = await rawRequest(`https://api.github.com${resourcePath}/reactions?per_page=100`, {
    token,
    headers: { Accept: REACTION_ACCEPT }
  })
  if (current.status === 401) {
    maybeHandleUnauthorized(current, token)
    return {
      ok: false,
      reactions: [],
      authRequired: true,
      error: 'GitHub 登录已失效，请重新登录。'
    }
  }
  if (current.status !== 200 || !Array.isArray(current.data)) {
    return {
      ok: false,
      reactions: [],
      error: githubErrorMessage(current, '读取评价')
    }
  }
  const existing = (current.data as RawReaction[]).find(
    (item) =>
      item?.content === content &&
      Boolean(viewer && item.user?.login && item.user.login === viewer)
  )
  if (existing?.id) {
    const res = await rawRequest(
      `https://api.github.com${resourcePath}/reactions/${existing.id}`,
      { method: 'DELETE', token, headers: { Accept: REACTION_ACCEPT } }
    )
    if (res.status === 401) {
      maybeHandleUnauthorized(res, token)
      return {
        ok: false,
        reactions: [],
        authRequired: true,
        error: 'GitHub 登录已失效，请重新登录。'
      }
    }
    if (res.status !== 204 && res.status !== 200) {
      return { ok: false, reactions: [], error: githubErrorMessage(res, '取消评价') }
    }
  } else {
    const res = await rawRequest(`https://api.github.com${resourcePath}/reactions`, {
      method: 'POST',
      token,
      headers: { Accept: REACTION_ACCEPT },
      body: JSON.stringify({ content })
    })
    if (res.status === 401) {
      maybeHandleUnauthorized(res, token)
      return {
        ok: false,
        reactions: [],
        authRequired: true,
        error: 'GitHub 登录已失效，请重新登录。'
      }
    }
    if (res.status !== 201 && res.status !== 200) {
      return { ok: false, reactions: [], error: githubErrorMessage(res, '提交评价') }
    }
  }
  for (const prefix of invalidations) invalidateCache(prefix)
  return reload()
}

/** 读取某条 Issue（讨论或插件）上的评价明细（匿名可读，登录后附 reacted 标记）。 */
export async function listIssueReactions(issueNumber: number): Promise<CommunityReactionState> {
  const number = Number(issueNumber)
  if (!Number.isInteger(number) || number <= 0) {
    return { ok: false, reactions: [], error: '编号无效。' }
  }
  return listReactionsFor(`/repos/${repoSlug()}/issues/${number}`, `reactions:${number}`)
}

/** 切换当前登录用户对 Issue 的评价（已选则取消，未选则添加）。 */
export async function toggleIssueReaction(
  issueNumber: number,
  contentInput: CommunityReactionContent
): Promise<CommunityReactionState> {
  const number = Number(issueNumber)
  if (!Number.isInteger(number) || number <= 0) {
    return { ok: false, reactions: [], error: '编号无效。' }
  }
  const repo = repoSlug()
  return toggleReactionFor(
    `/repos/${repo}/issues/${number}`,
    contentInput,
    [`${repo}:reactions:${number}`, `${repo}:issues:`],
    () => listIssueReactions(number)
  )
}

/** 读取某条回复（Issue 评论）上的评价明细（匿名可读，登录后附 reacted 标记）。 */
export async function listCommentReactions(commentId: number): Promise<CommunityReactionState> {
  const id = Number(commentId)
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, reactions: [], error: '回复编号无效。' }
  }
  return listReactionsFor(`/repos/${repoSlug()}/issues/comments/${id}`, `comment-reactions:${id}`)
}

/** 切换当前登录用户对某条回复的评价（例如「有用」），已选则取消。 */
export async function toggleCommentReaction(
  commentId: number,
  contentInput: CommunityReactionContent
): Promise<CommunityReactionState> {
  const id = Number(commentId)
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, reactions: [], error: '回复编号无效。' }
  }
  const repo = repoSlug()
  return toggleReactionFor(
    `/repos/${repo}/issues/comments/${id}`,
    contentInput,
    [`${repo}:comment-reactions:${id}`, `${repo}:comments:`],
    () => listCommentReactions(id)
  )
}

function mapPluginSubmission(
  raw: RawIssue,
  marker: Extract<IssueMarker, { kind: 'plugin' }>,
  viewerLogin?: string
): CommunityPluginSubmission | null {
  const meta = marker.meta
  if (!meta?.manifest || typeof meta.manifest !== 'object') return null
  let manifest: PluginManifest
  try {
    manifest = normalizeManifest(meta.manifest)
  } catch {
    return null
  }
  if (isOfficialPluginId(manifest.id) || manifest.id.startsWith('official.')) return null
  const issueAuthor = toAuthor(raw.user)
  const number = Number(raw.number) || 0
  return {
    number,
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    author: manifest.author || issueAuthor?.login || '匿名',
    category: manifest.category,
    summary: manifest.description || '',
    homepage: manifest.homepage,
    license: meta.license,
    sourceRepo: meta.sourceRepo,
    manifest,
    issueAuthor,
    createdAt: raw.created_at ?? new Date().toISOString(),
    updatedAt: raw.updated_at ?? raw.created_at ?? new Date().toISOString(),
    htmlUrl: raw.html_url ?? `${repoUrl()}/issues/${number}`,
    isOwn: Boolean(viewerLogin && issueAuthor && issueAuthor.login === viewerLogin),
    state: raw.state === 'closed' ? 'closed' : 'open',
    comments: Number(raw.comments) || 0,
    reactions: snapshotFromIssue(raw.reactions)
  }
}

export async function listCommunityPlugins(
  page = 1
): Promise<CommunityListResult<CommunityPluginSubmission>> {
  const safePage = Number.isInteger(page) && page >= 1 ? page : 1
  const result = await fetchIssuesPage(safePage)
  if (!result.ok) return emptyList(safePage, result.error || '读取插件列表失败。', result.fromCache)
  const viewer = loadSession()?.login
  const byId = new Map<string, CommunityPluginSubmission>()
  for (const raw of result.raw) {
    const { marker } = parseMarker(raw.body ?? '')
    if (marker?.kind !== 'plugin') continue
    const submission = mapPluginSubmission(raw, marker, viewer)
    if (!submission) continue
    const existing = byId.get(submission.id)
    if (!existing || submission.updatedAt >= existing.updatedAt) byId.set(submission.id, submission)
  }
  return {
    ok: true,
    items: Array.from(byId.values()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    page: safePage,
    hasMore: result.hasMore,
    fromCache: result.fromCache,
    fetchedAt: result.fetchedAt,
    repo: repoSlug(),
    repoUrl: repoUrl(),
    error: result.error
  }
}

function sanitizeHttpUrl(value: unknown, max = 300): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().slice(0, max)
  if (!trimmed) return undefined
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:' ? trimmed : undefined
  } catch {
    return undefined
  }
}

export async function publishCommunityPlugin(
  input: CommunityPluginPublishInput
): Promise<CommunityMutationResult<CommunityPluginSubmission>> {
  const token = currentToken()
  if (!token) return { ok: false, authRequired: true, error: '上传插件需要先登录 GitHub。' }
  let manifest: PluginManifest
  try {
    manifest = normalizeManifest(input?.manifest)
  } catch (error) {
    return { ok: false, error: (error as Error).message || '插件清单无效。' }
  }
  if (isOfficialPluginId(manifest.id) || manifest.id.startsWith('official.')) {
    return { ok: false, error: 'official.* 为官方保留 ID，请修改插件 ID 后再上传。' }
  }
  const license = typeof input?.license === 'string' ? input.license.trim().slice(0, 80) : undefined
  const sourceRepo = sanitizeHttpUrl(input?.sourceRepo)
  const changelog = typeof input?.changelog === 'string' ? input.changelog.trim().slice(0, 2000) : undefined
  const marker = buildMarker('plugin', {
    manifest,
    ...(license ? { license } : {}),
    ...(sourceRepo ? { sourceRepo } : {}),
    ...(changelog ? { changelog } : {})
  })
  const summaryLines = [
    manifest.description ? manifest.description : '（无描述）',
    '',
    `- 作者：${manifest.author || loadSession()?.login || '匿名'}`,
    `- 分类：${manifest.category}`,
    license ? `- 许可证：${license}` : '',
    sourceRepo ? `- 源码仓库：${sourceRepo}` : '',
    changelog ? `\n更新说明：\n${changelog}` : '',
    '',
    marker
  ].filter((line) => line !== '')
  const title = `[插件] ${manifest.name} v${manifest.version}`.slice(0, MAX_TITLE)
  const res = await rawRequest(`https://api.github.com/repos/${repoSlug()}/issues`, {
    method: 'POST',
    token,
    body: JSON.stringify({ title, body: summaryLines.join('\n') })
  })
  maybeHandleUnauthorized(res, token)
  if (res.status !== 201) return mutationError(res, '上传插件')
  invalidateCache(`${repoSlug()}:issues:`)
  const raw = res.data as RawIssue
  const { marker: parsedMarker } = parseMarker(String(raw.body ?? ''))
  const item =
    parsedMarker?.kind === 'plugin'
      ? mapPluginSubmission(raw, parsedMarker, loadSession()?.login)
      : null
  if (!item) return { ok: false, error: '插件已提交，但 GitHub 返回内容无法解析，请刷新社区查看。' }
  return { ok: true, item }
}

async function pollDeviceFlow(
  generation: number,
  deviceCode: string,
  intervalSeconds: number,
  expiresInSeconds: number
): Promise<void> {
  const client = clientId()
  const deadline = Date.now() + expiresInSeconds * 1000
  let waitSeconds = Math.max(5, intervalSeconds || 5)
  while (generation === deviceLoginGeneration && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, waitSeconds * 1000))
    if (generation !== deviceLoginGeneration) return
    const res = await rawRequest('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'CiteWeave-Community'
      },
      body: new URLSearchParams({
        client_id: client,
        device_code: deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
      }).toString()
    })
    if (generation !== deviceLoginGeneration) return
    if (res.status === 0 || res.status >= 500) continue
    const data = (res.data ?? {}) as Record<string, unknown>
    const error = typeof data.error === 'string' ? data.error : ''
    if (error === 'authorization_pending') continue
    if (error === 'slow_down') {
      waitSeconds += 5
      continue
    }
    if (error === 'expired_token') {
      pollingDeviceLogin = false
      broadcastAuth('GitHub 授权码已过期，请重新发起登录。')
      return
    }
    if (error === 'access_denied') {
      pollingDeviceLogin = false
      broadcastAuth('已取消 GitHub 授权。')
      return
    }
    if (error) {
      pollingDeviceLogin = false
      broadcastAuth(`GitHub 登录失败：${error}`)
      return
    }
    const accessToken = typeof data.access_token === 'string' ? data.access_token : ''
    if (!accessToken) continue
    const scopeText = typeof data.scope === 'string' ? data.scope : ''
    const userRes = await rawRequest('https://api.github.com/user', { token: accessToken })
    if (userRes.status !== 200) {
      pollingDeviceLogin = false
      broadcastAuth('GitHub 登录成功但读取账号信息失败，请重试。')
      return
    }
    const user = (userRes.data ?? {}) as RawUser & { name?: string }
    if (!user.login) {
      pollingDeviceLogin = false
      broadcastAuth('GitHub 账号信息不完整，请重试。')
      return
    }
    persistSession({
      token: accessToken,
      login: user.login,
      name: typeof user.name === 'string' ? user.name : undefined,
      avatarUrl: user.avatar_url,
      htmlUrl: user.html_url,
      scopes: scopeText ? scopeText.split(/[,\s]+/).filter(Boolean) : undefined
    })
    pollingDeviceLogin = false
    // 缓存里有按匿名身份生成的 isOwn 字段，登录后清掉列表/评论缓存以便重新标记。
    invalidateCache(`${repoSlug()}:issues:`)
    invalidateCache(`${repoSlug()}:comments:`)
    broadcastAuth()
    return
  }
  pollingDeviceLogin = false
}

export async function startCommunityDeviceLogin(): Promise<CommunityDeviceLoginStart> {
  const client = clientId()
  if (!client) {
    return {
      ok: false,
      error: '尚未配置 GitHub OAuth Client ID（需在 GitHub OAuth App 勾选 Enable Device Flow）。'
    }
  }
  if (pollingDeviceLogin) {
    deviceLoginGeneration += 1
  }
  const res = await rawRequest('https://github.com/login/device/code', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'CiteWeave-Community'
    },
    body: new URLSearchParams({
      client_id: client,
      scope: COMMUNITY_GITHUB_OAUTH_SCOPE
    }).toString()
  })
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, error: githubErrorMessage(res, '发起 GitHub 登录') }
  }
  const data = (res.data ?? {}) as Record<string, unknown>
  const deviceCode = typeof data.device_code === 'string' ? data.device_code : ''
  const userCode = typeof data.user_code === 'string' ? data.user_code : ''
  const verificationUri =
    typeof data.verification_uri === 'string'
      ? data.verification_uri
      : 'https://github.com/login/device'
  if (!deviceCode || !userCode) {
    return { ok: false, error: 'GitHub 未返回有效的设备码，请稍后重试。' }
  }
  const generation = deviceLoginGeneration + 1
  deviceLoginGeneration = generation
  pollingDeviceLogin = true
  void pollDeviceFlow(
    generation,
    deviceCode,
    Number(data.interval) || 5,
    Number(data.expires_in) || 900
  )
  return {
    ok: true,
    userCode,
    verificationUri,
    verificationUriComplete:
      typeof data.verification_uri_complete === 'string' ? data.verification_uri_complete : undefined,
    expiresIn: Number(data.expires_in) || 900,
    interval: Number(data.interval) || 5
  }
}

export function cancelCommunityDeviceLogin(): { ok: boolean } {
  deviceLoginGeneration += 1
  pollingDeviceLogin = false
  return { ok: true }
}

export function logoutCommunityGithub(): CommunityAuthStatus {
  deviceLoginGeneration += 1
  pollingDeviceLogin = false
  clearSession()
  invalidateCache(`${repoSlug()}:issues:`)
  invalidateCache(`${repoSlug()}:comments:`)
  const status = getAuthStatus()
  broadcastAuth()
  return status
}

export function registerCommunityGithubHandlers(): void {
  ipcMain.handle('community:github-auth-status', () => getAuthStatus())
  ipcMain.handle('community:github-start-login', () => startCommunityDeviceLogin())
  ipcMain.handle('community:github-cancel-login', () => cancelCommunityDeviceLogin())
  ipcMain.handle('community:github-logout', () => logoutCommunityGithub())
  ipcMain.handle('community:github-list-discussions', (_event, page?: number) =>
    listCommunityDiscussions(Number(page) || 1)
  )
  ipcMain.handle('community:github-list-comments', (_event, discussionNumber: number) =>
    listCommunityDiscussionComments(Number(discussionNumber))
  )
  ipcMain.handle('community:github-create-discussion', (_event, input: CommunityDiscussionInput) =>
    createCommunityDiscussion(input)
  )
  ipcMain.handle(
    'community:github-reply-discussion',
    (_event, payload: { discussionNumber: number; body: string }) =>
      replyCommunityDiscussion(payload?.discussionNumber, payload?.body)
  )
  ipcMain.handle('community:github-delete-reply', (_event, commentId: number) =>
    deleteCommunityReply(Number(commentId))
  )
  ipcMain.handle('community:github-list-plugins', (_event, page?: number) =>
    listCommunityPlugins(Number(page) || 1)
  )
  ipcMain.handle('community:github-publish-plugin', (_event, input: CommunityPluginPublishInput) =>
    publishCommunityPlugin(input)
  )
  ipcMain.handle('community:github-list-reactions', (_event, issueNumber: number) =>
    listIssueReactions(Number(issueNumber))
  )
  ipcMain.handle(
    'community:github-toggle-reaction',
    (_event, payload: { issueNumber: number; content: CommunityReactionContent }) =>
      toggleIssueReaction(payload?.issueNumber, payload?.content)
  )
  ipcMain.handle('community:github-list-comment-reactions', (_event, commentId: number) =>
    listCommentReactions(Number(commentId))
  )
  ipcMain.handle(
    'community:github-toggle-comment-reaction',
    (_event, payload: { commentId: number; content: CommunityReactionContent }) =>
      toggleCommentReaction(payload?.commentId, payload?.content)
  )
}
