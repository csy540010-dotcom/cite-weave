/**
 * 跨端同步协议（桌面端 / 安卓端共用；android-app/src/sync/canonical.ts 是镜像文件，改动需两边同步）。
 *
 * 远端文件：WebDAV 远程目录下的 citeweave-sync.json（v2）：
 *   { app:'CiteWeave', version:2, rev, updatedAt, updatedBy:{id,name,platform}, doc }
 * doc 是两端统一的 Canonical 文档：
 *   papers / articles / notes（题录与随记）、collections（分类名）、extras（桌面端独有 localStorage 键）、
 *   settings.shared（AI Base URL / 模型，不含任何 Key）、settings.android（安卓端排版与开关），
 *   tombstones（彻底删除的墓碑，按 updatedAt 参与合并）。
 *
 * 冲突规则（两端同一套）：
 * - 条目级 last-write-wins：同一条数据比 updatedAt，大者胜；updatedAt 相同保留本地；
 * - 删除：进回收站用 trashedAt 字段传播；彻底删除写 tombstones，若之后又有人编辑（updatedAt 更新）则以编辑为准；
 * - 分类名取并集（不因单端删除而消失）；extras 逐键按 updatedAt 合并；settings 按 updatedAt 合并；
 * - 本地是否改动通过「与上次同步时的内容哈希对比」判断，不依赖各页面自己打时间戳；
 * - 启动时 remote.rev > meta.lastRev 就说明另一端推送过新版本 → 跳框；没有就不跳。
 *
 * 安全：AI Key / WebDAV 密码 / PubScholar 密钥绝不进入文档。
 */

export const SYNC_DOC_VERSION = 2
export const SYNC_REMOTE_FILE = 'citeweave-sync.json'
export const SYNC_FREE_GRANT = 10

export type SyncPlatform = 'desktop' | 'android'
export type SyncDevice = { id: string; name: string; platform: SyncPlatform }

export type SyncReadingNote = { id: string; page: number; text: string; createdAt: number }

export type SyncPaperPayload = {
  key: string
  /** 记录稳定 id（电脑端文献记录 id / 手机端 SavedPaper.id），跨端保留，改标题不变 */
  id?: string
  title: string
  authors: string[]
  year: string
  journal: string
  publisher?: string
  doi?: string
  issn?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords: string[]
  tags: string[]
  url?: string
  itemType?: string
  lang: 'zh' | 'en'
  favorite?: boolean
  collections?: string[]
  trashedAt?: number
  reading?: { lastReadAt?: number }
  notes?: SyncReadingNote[]
  importedAt?: number
}

export type SyncArticlePayload = {
  key: string
  id?: string
  title: string
  url: string
  host?: string
  siteName: string
  author: string
  publishedAt: string
  description: string
  text?: string
  tags: string[]
  favorite?: boolean
  collections?: string[]
  trashedAt?: number
  reading?: { lastReadAt?: number }
  lang: 'zh' | 'en'
  importedAt?: number
}

export type SyncTodoItem = {
  id: string
  text: string
  done: boolean
  createdAt: number
  doneAt?: number
}

export type SyncNoteTarget = {
  kind: 'standalone' | 'library' | 'article'
  recordId?: string
  docKey?: string
  title?: string
  page?: number
}

export type SyncNotePayload = {
  key: string
  kind: 'text' | 'todo'
  title: string
  content: string
  todoItems: SyncTodoItem[]
  tags: string[]
  collections: string[]
  target: SyncNoteTarget
  pinned?: boolean
  createdAt: number
  trashedAt?: number
  favorite?: boolean
}

export type SyncEntity<T> = T & { updatedAt: number }
export type SyncPaper = SyncEntity<SyncPaperPayload>
export type SyncArticle = SyncEntity<SyncArticlePayload>
export type SyncNote = SyncEntity<SyncNotePayload>

export type SyncCollections = { papers: string[]; articles: string[]; notes: string[] }
export type SyncExtra = { value: string; updatedAt: number }
export type SyncSharedSettings = { aiBaseURL?: string; aiModel?: string; updatedAt: number }
export type SyncAndroidSettings = {
  readerLayout?: unknown
  aiEnrichEnabled?: boolean
  cnkiVerifyEnabled?: boolean
  updatedAt: number
}

export type SyncTombstones = {
  papers: Record<string, number>
  articles: Record<string, number>
  notes: Record<string, number>
}

export type SyncDoc = {
  papers: Record<string, SyncPaper>
  articles: Record<string, SyncArticle>
  notes: Record<string, SyncNote>
  collections: SyncCollections
  extras: Record<string, SyncExtra>
  settings: { shared?: SyncSharedSettings; android?: SyncAndroidSettings }
  tombstones: SyncTombstones
}

export type SyncRemoteFile = {
  app: 'CiteWeave'
  version: 2
  rev: number
  updatedAt: string
  updatedBy: SyncDevice
  doc: SyncDoc
}

export type SyncMeta = {
  deviceId: string
  deviceName: string
  lastRev: number
  hashes: {
    papers: Record<string, string>
    articles: Record<string, string>
    notes: Record<string, string>
    extras: Record<string, string>
    settingsShared?: string
    settingsAndroid?: string
  }
  /** 上次同步完成时的条目时间（合并基线） */
  updatedAt: {
    papers: Record<string, number>
    articles: Record<string, number>
    notes: Record<string, number>
    extras: Record<string, number>
    settingsShared?: number
    settingsAndroid?: number
  }
  /** 本地已改动、还没同步出去的条目首次发现改动的时间（跨启动保持稳定） */
  pending: {
    papers: Record<string, number>
    articles: Record<string, number>
    notes: Record<string, number>
    extras: Record<string, number>
    settingsShared?: number
    settingsAndroid?: number
  }
  tombstones: SyncTombstones
  /** 上次成功同步的时间（ISO），仅用于界面展示 */
  lastSyncAt?: string
}

export type LocalSnapshot = {
  papers: Record<string, SyncPaperPayload>
  articles: Record<string, SyncArticlePayload>
  notes: Record<string, SyncNotePayload>
  collections: SyncCollections
  extras: Record<string, string>
  settings: {
    shared?: { aiBaseURL?: string; aiModel?: string }
    android?: { readerLayout?: unknown; aiEnrichEnabled?: boolean; cnkiVerifyEnabled?: boolean }
  }
}

export function emptyDoc(): SyncDoc {
  return {
    papers: {},
    articles: {},
    notes: {},
    collections: { papers: [], articles: [], notes: [] },
    extras: {},
    settings: {},
    tombstones: { papers: {}, articles: {}, notes: {} }
  }
}

export function emptySnapshot(): LocalSnapshot {
  return {
    papers: {},
    articles: {},
    notes: {},
    collections: { papers: [], articles: [], notes: [] },
    extras: {},
    settings: {}
  }
}

export function ensureMeta(meta: Partial<SyncMeta> | null | undefined, device: SyncDevice): SyncMeta {
  const base: SyncMeta = {
    deviceId: device.id,
    deviceName: device.name,
    lastRev: 0,
    hashes: { papers: {}, articles: {}, notes: {}, extras: {} },
    updatedAt: { papers: {}, articles: {}, notes: {}, extras: {} },
    pending: { papers: {}, articles: {}, notes: {}, extras: {} },
    tombstones: { papers: {}, articles: {}, notes: {} }
  }
  if (!meta || typeof meta !== 'object') return base
  const m = meta as Partial<SyncMeta>
  return {
    deviceId: device.id,
    deviceName: device.name,
    lastRev: typeof m.lastRev === 'number' && m.lastRev > 0 ? m.lastRev : 0,
    hashes: {
      papers: { ...(m.hashes?.papers ?? {}) },
      articles: { ...(m.hashes?.articles ?? {}) },
      notes: { ...(m.hashes?.notes ?? {}) },
      extras: { ...(m.hashes?.extras ?? {}) },
      ...(typeof m.hashes?.settingsShared === 'string' ? { settingsShared: m.hashes.settingsShared } : {}),
      ...(typeof m.hashes?.settingsAndroid === 'string' ? { settingsAndroid: m.hashes.settingsAndroid } : {})
    },
    updatedAt: {
      papers: { ...(m.updatedAt?.papers ?? {}) },
      articles: { ...(m.updatedAt?.articles ?? {}) },
      notes: { ...(m.updatedAt?.notes ?? {}) },
      extras: { ...(m.updatedAt?.extras ?? {}) },
      ...(typeof m.updatedAt?.settingsShared === 'number' ? { settingsShared: m.updatedAt.settingsShared } : {}),
      ...(typeof m.updatedAt?.settingsAndroid === 'number' ? { settingsAndroid: m.updatedAt.settingsAndroid } : {})
    },
    pending: {
      papers: { ...(m.pending?.papers ?? {}) },
      articles: { ...(m.pending?.articles ?? {}) },
      notes: { ...(m.pending?.notes ?? {}) },
      extras: { ...(m.pending?.extras ?? {}) },
      ...(typeof m.pending?.settingsShared === 'number' ? { settingsShared: m.pending.settingsShared } : {}),
      ...(typeof m.pending?.settingsAndroid === 'number' ? { settingsAndroid: m.pending.settingsAndroid } : {})
    },
    tombstones: {
      papers: { ...(m.tombstones?.papers ?? {}) },
      articles: { ...(m.tombstones?.articles ?? {}) },
      notes: { ...(m.tombstones?.notes ?? {}) }
    },
    ...(typeof m.lastSyncAt === 'string' && m.lastSyncAt ? { lastSyncAt: m.lastSyncAt } : {})
  }
}

// ---------------- 基础工具 ----------------

export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null'
  if (typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .filter((key) => obj[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`)
    .join(',')}}`
}

/** 32 位 FNV 风格文本哈希（不依赖 crypto，安卓/桌面结果一致） */
export function hashText(text: string): string {
  let h1 = 0xdeadbeef ^ text.length
  let h2 = 0x41c6ce57 ^ text.length
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function snapshotFromDoc(doc: SyncDoc): LocalSnapshot {
  const snap = emptySnapshot()
  for (const [key, e] of Object.entries(doc.papers)) snap.papers[key] = stripEntity(e)
  for (const [key, e] of Object.entries(doc.articles)) snap.articles[key] = stripEntity(e)
  for (const [key, e] of Object.entries(doc.notes)) snap.notes[key] = stripEntity(e)
  snap.collections = clone(doc.collections)
  for (const [key, e] of Object.entries(doc.extras)) snap.extras[key] = e.value
  if (doc.settings.shared) snap.settings.shared = stripShared(doc.settings.shared)
  if (doc.settings.android) snap.settings.android = stripAndroid(doc.settings.android)
  return snap
}

function stripEntity<T>(entity: SyncEntity<T>): T {
  const out = { ...(entity as T & { updatedAt?: number }) }
  delete out.updatedAt
  return out
}

function stripShared(s: SyncSharedSettings): { aiBaseURL?: string; aiModel?: string } {
  return { ...(s.aiBaseURL ? { aiBaseURL: s.aiBaseURL } : {}), ...(s.aiModel ? { aiModel: s.aiModel } : {}) }
}

function stripAndroid(s: SyncAndroidSettings): {
  readerLayout?: unknown
  aiEnrichEnabled?: boolean
  cnkiVerifyEnabled?: boolean
} {
  return {
    ...(s.readerLayout !== undefined ? { readerLayout: clone(s.readerLayout) } : {}),
    ...(typeof s.aiEnrichEnabled === 'boolean' ? { aiEnrichEnabled: s.aiEnrichEnabled } : {}),
    ...(typeof s.cnkiVerifyEnabled === 'boolean' ? { cnkiVerifyEnabled: s.cnkiVerifyEnabled } : {})
  }
}

export function docFromSnapshot(snapshot: LocalSnapshot, updatedAt: number): SyncDoc {
  const doc = emptyDoc()
  for (const [key, payload] of Object.entries(snapshot.papers)) doc.papers[key] = { ...clone(payload), updatedAt }
  for (const [key, payload] of Object.entries(snapshot.articles)) doc.articles[key] = { ...clone(payload), updatedAt }
  for (const [key, payload] of Object.entries(snapshot.notes)) doc.notes[key] = { ...clone(payload), updatedAt }
  doc.collections = clone(snapshot.collections)
  for (const [key, value] of Object.entries(snapshot.extras)) doc.extras[key] = { value, updatedAt }
  if (snapshot.settings.shared) doc.settings.shared = { ...snapshot.settings.shared, updatedAt }
  if (snapshot.settings.android) doc.settings.android = { ...snapshot.settings.android, updatedAt }
  return doc
}

export function docHasContent(doc: SyncDoc): boolean {
  return (
    Object.keys(doc.papers).length > 0 ||
    Object.keys(doc.articles).length > 0 ||
    Object.keys(doc.notes).length > 0 ||
    Object.keys(doc.extras).length > 0 ||
    Boolean(doc.settings.shared || doc.settings.android)
  )
}

export function fingerprintDoc(doc: SyncDoc): string {
  return hashText(stableStringify(doc))
}

// ---------------- 本地快照 → 带时间戳文档 ----------------

export function buildLocalDoc(
  local: LocalSnapshot,
  metaInput: SyncMeta,
  now: number
): { doc: SyncDoc; meta: SyncMeta; localChanged: boolean; localHasData: boolean } {
  const meta = clone(metaInput)
  let localChanged = false
  const doc = emptyDoc()
  doc.tombstones = clone(meta.tombstones)

  const stamp = <T extends { key?: string }>(
    domain: 'papers' | 'articles' | 'notes',
    localMap: Record<string, T>
  ): Record<string, T & { updatedAt: number }> => {
    const prev = meta.hashes[domain]
    const out: Record<string, T & { updatedAt: number }> = {}
    for (const [key, payload] of Object.entries(localMap)) {
      const hash = hashText(stableStringify(payload))
      if (prev[key] === hash) {
        const ts = meta.updatedAt[domain][key] ?? now
        delete meta.pending[domain][key]
        out[key] = { ...payload, updatedAt: ts }
      } else {
        const ts = meta.pending[domain][key] ?? now
        meta.pending[domain][key] = ts
        localChanged = true
        out[key] = { ...payload, updatedAt: ts }
      }
    }
    for (const key of Object.keys(prev)) {
      if (localMap[key]) continue
      localChanged = true
      delete meta.hashes[domain][key]
      delete meta.updatedAt[domain][key]
      delete meta.pending[domain][key]
      if (!doc.tombstones[domain][key]) doc.tombstones[domain][key] = now
    }
    return out
  }

  doc.papers = stamp('papers', local.papers) as Record<string, SyncPaper>
  doc.articles = stamp('articles', local.articles) as Record<string, SyncArticle>
  doc.notes = stamp('notes', local.notes) as Record<string, SyncNote>
  doc.collections = {
    papers: [...new Set(local.collections.papers)],
    articles: [...new Set(local.collections.articles)],
    notes: [...new Set(local.collections.notes)]
  }
  for (const [key, value] of Object.entries(local.extras)) {
    const hash = hashText(value)
    if (meta.hashes.extras[key] === hash) {
      delete meta.pending.extras[key]
      doc.extras[key] = { value, updatedAt: meta.updatedAt.extras[key] ?? now }
    } else {
      const ts = meta.pending.extras[key] ?? now
      meta.pending.extras[key] = ts
      localChanged = true
      doc.extras[key] = { value, updatedAt: ts }
    }
  }
  for (const key of Object.keys(meta.hashes.extras)) {
    if (local.extras[key] !== undefined) continue
    localChanged = true
    delete meta.hashes.extras[key]
    delete meta.updatedAt.extras[key]
    delete meta.pending.extras[key]
  }
  const shared = local.settings.shared
  if (shared) {
    const hash = hashText(stableStringify(shared))
    if (meta.hashes.settingsShared === hash) {
      doc.settings.shared = { ...shared, updatedAt: meta.updatedAt.settingsShared ?? now }
    } else {
      const ts = meta.pending.settingsShared ?? now
      meta.pending.settingsShared = ts
      localChanged = true
      doc.settings.shared = { ...shared, updatedAt: ts }
    }
  } else if (meta.hashes.settingsShared) {
    delete meta.hashes.settingsShared
    delete meta.updatedAt.settingsShared
    delete meta.pending.settingsShared
    localChanged = true
  }
  const android = local.settings.android
  if (android) {
    const hash = hashText(stableStringify(android))
    if (meta.hashes.settingsAndroid === hash) {
      doc.settings.android = { ...clone(android), updatedAt: meta.updatedAt.settingsAndroid ?? now }
    } else {
      const ts = meta.pending.settingsAndroid ?? now
      meta.pending.settingsAndroid = ts
      localChanged = true
      doc.settings.android = { ...clone(android), updatedAt: ts }
    }
  } else if (meta.hashes.settingsAndroid) {
    delete meta.hashes.settingsAndroid
    delete meta.updatedAt.settingsAndroid
    delete meta.pending.settingsAndroid
    localChanged = true
  }
  const localHasData =
    Object.keys(doc.papers).length > 0 ||
    Object.keys(doc.articles).length > 0 ||
    Object.keys(doc.notes).length > 0 ||
    Object.keys(local.extras).length > 0 ||
    Boolean(shared)
  return { doc, meta, localChanged, localHasData }
}

// ---------------- 三端合并（条目级 last-write-wins） ----------------

function mergeEntityMap<T extends { updatedAt: number }>(
  local: Record<string, T>,
  remote: Record<string, T>,
  localTomb: Record<string, number>,
  remoteTomb: Record<string, number>
): { entities: Record<string, T>; tombstones: Record<string, number> } {
  const entities: Record<string, T> = { ...clone(local) }
  for (const [key, entity] of Object.entries(remote)) {
    const mine = entities[key]
    if (!mine || entity.updatedAt > mine.updatedAt) entities[key] = clone(entity)
  }
  const tombstones: Record<string, number> = { ...localTomb }
  for (const [key, ts] of Object.entries(remoteTomb)) {
    if (!(tombstones[key] >= ts)) tombstones[key] = ts
  }
  for (const [key, ts] of Object.entries(tombstones)) {
    const entity = entities[key]
    if (!entity) {
      if (remoteTomb[key] === undefined && localTomb[key] === undefined) delete tombstones[key]
      continue
    }
    if (entity.updatedAt > ts) delete tombstones[key]
    else delete entities[key]
  }
  return { entities, tombstones }
}

export function mergeDocs(local: SyncDoc, remote: SyncDoc | null): SyncDoc {
  if (!remote) return clone(local)
  const out = emptyDoc()
  const papers = mergeEntityMap(local.papers, remote.papers, local.tombstones.papers, remote.tombstones.papers)
  const articles = mergeEntityMap(local.articles, remote.articles, local.tombstones.articles, remote.tombstones.articles)
  const notes = mergeEntityMap(local.notes, remote.notes, local.tombstones.notes, remote.tombstones.notes)
  out.papers = papers.entities as Record<string, SyncPaper>
  out.articles = articles.entities as Record<string, SyncArticle>
  out.notes = notes.entities as Record<string, SyncNote>
  out.tombstones = { papers: papers.tombstones, articles: articles.tombstones, notes: notes.tombstones }

  const union = (a: string[], b: string[]): string[] => [...new Set([...a, ...b])]
  out.collections = {
    papers: union(local.collections.papers, remote.collections.papers),
    articles: union(local.collections.articles, remote.collections.articles),
    notes: union(local.collections.notes, remote.collections.notes)
  }
  const extras: Record<string, SyncExtra> = clone(local.extras)
  for (const [key, value] of Object.entries(remote.extras)) {
    const mine = extras[key]
    if (!mine || value.updatedAt > mine.updatedAt) extras[key] = clone(value)
  }
  out.extras = extras
  out.settings.shared =
    !local.settings.shared
      ? (remote.settings.shared ? clone(remote.settings.shared) : undefined)
      : !remote.settings.shared
        ? clone(local.settings.shared)
        : remote.settings.shared.updatedAt > local.settings.shared.updatedAt
          ? clone(remote.settings.shared)
          : clone(local.settings.shared)
  out.settings.android =
    !local.settings.android
      ? (remote.settings.android ? clone(remote.settings.android) : undefined)
      : !remote.settings.android
        ? clone(local.settings.android)
        : remote.settings.android.updatedAt > local.settings.android.updatedAt
          ? clone(remote.settings.android)
          : clone(local.settings.android)
  return out
}

/** 合并完成后更新基线哈希/时间，清掉已同步条目的 pending。 */
export function finalizeMeta(metaInput: SyncMeta, merged: SyncDoc): SyncMeta {
  const meta = clone(metaInput)
  const hashMap = <T extends { updatedAt: number }>(entities: Record<string, T>): Record<string, string> => {
    const out: Record<string, string> = {}
    for (const [key, entity] of Object.entries(entities)) {
      out[key] = hashText(stableStringify(stripEntity(entity)))
    }
    return out
  }
  const timeMap = <T extends { updatedAt: number }>(entities: Record<string, T>): Record<string, number> => {
    const out: Record<string, number> = {}
    for (const [key, entity] of Object.entries(entities)) out[key] = entity.updatedAt
    return out
  }
  meta.hashes.papers = hashMap(merged.papers)
  meta.hashes.articles = hashMap(merged.articles)
  meta.hashes.notes = hashMap(merged.notes)
  meta.updatedAt.papers = timeMap(merged.papers)
  meta.updatedAt.articles = timeMap(merged.articles)
  meta.updatedAt.notes = timeMap(merged.notes)
  meta.pending.papers = {}
  meta.pending.articles = {}
  meta.pending.notes = {}

  const extraHashes: Record<string, string> = {}
  const extraTimes: Record<string, number> = {}
  for (const [key, extra] of Object.entries(merged.extras)) {
    extraHashes[key] = hashText(extra.value)
    extraTimes[key] = extra.updatedAt
  }
  meta.hashes.extras = extraHashes
  meta.updatedAt.extras = extraTimes
  meta.pending.extras = {}

  if (merged.settings.shared) {
    meta.hashes.settingsShared = hashText(stableStringify(stripShared(merged.settings.shared)))
    meta.updatedAt.settingsShared = merged.settings.shared.updatedAt
    delete meta.pending.settingsShared
  } else {
    delete meta.hashes.settingsShared
    delete meta.updatedAt.settingsShared
    delete meta.pending.settingsShared
  }
  if (merged.settings.android) {
    meta.hashes.settingsAndroid = hashText(stableStringify(stripAndroid(merged.settings.android)))
    meta.updatedAt.settingsAndroid = merged.settings.android.updatedAt
    delete meta.pending.settingsAndroid
  } else {
    delete meta.hashes.settingsAndroid
    delete meta.updatedAt.settingsAndroid
    delete meta.pending.settingsAndroid
  }
  meta.tombstones = clone(merged.tombstones)
  return meta
}

// ---------------- 远端文件解析 / 提示文案 ----------------

export function normalizeRemoteFile(raw: unknown): SyncRemoteFile | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  if (obj.version !== SYNC_DOC_VERSION || !obj.doc || typeof obj.doc !== 'object') return null
  const byRaw = (obj.updatedBy && typeof obj.updatedBy === 'object' ? obj.updatedBy : {}) as Record<string, unknown>
  const updatedBy: SyncDevice = {
    id: typeof byRaw.id === 'string' ? byRaw.id : 'unknown',
    name: typeof byRaw.name === 'string' && byRaw.name ? byRaw.name : '另一台设备',
    platform: byRaw.platform === 'android' ? 'android' : 'desktop'
  }
  return {
    app: 'CiteWeave',
    version: 2,
    rev: Number.isFinite(Number(obj.rev)) ? Math.max(0, Math.floor(Number(obj.rev))) : 0,
    updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
    updatedBy,
    doc: normalizeDoc(obj.doc)
  }
}

export function normalizeDoc(raw: unknown): SyncDoc {
  const doc = emptyDoc()
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const rawPapers = (obj.papers && typeof obj.papers === 'object' ? obj.papers : {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(rawPapers)) {
    const p = normalizePaper(value)
    if (p) doc.papers[key] = p
  }
  const rawArticles = (obj.articles && typeof obj.articles === 'object' ? obj.articles : {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(rawArticles)) {
    const a = normalizeArticle(value)
    if (a) doc.articles[key] = a
  }
  const rawNotes = (obj.notes && typeof obj.notes === 'object' ? obj.notes : {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(rawNotes)) {
    const n = normalizeNote(value)
    if (n) doc.notes[key] = n
  }
  const cols = (obj.collections && typeof obj.collections === 'object' ? obj.collections : {}) as Record<string, unknown>
  doc.collections = {
    papers: asStringArray(cols.papers),
    articles: asStringArray(cols.articles),
    notes: asStringArray(cols.notes)
  }
  const rawExtras = (obj.extras && typeof obj.extras === 'object' ? obj.extras : {}) as Record<string, unknown>
  for (const [key, value] of Object.entries(rawExtras)) {
    if (!value || typeof value !== 'object') continue
    const item = value as Record<string, unknown>
    if (typeof item.value !== 'string') continue
    doc.extras[key] = { value: item.value, updatedAt: asNumber(item.updatedAt) }
  }
  const rawSettings = (obj.settings && typeof obj.settings === 'object' ? obj.settings : {}) as Record<string, unknown>
  if (rawSettings.shared && typeof rawSettings.shared === 'object') {
    const s = rawSettings.shared as Record<string, unknown>
    doc.settings.shared = {
      ...(typeof s.aiBaseURL === 'string' ? { aiBaseURL: s.aiBaseURL } : {}),
      ...(typeof s.aiModel === 'string' ? { aiModel: s.aiModel } : {}),
      updatedAt: asNumber(s.updatedAt)
    }
  }
  if (rawSettings.android && typeof rawSettings.android === 'object') {
    const s = rawSettings.android as Record<string, unknown>
    doc.settings.android = {
      ...(s.readerLayout !== undefined ? { readerLayout: clone(s.readerLayout) } : {}),
      ...(typeof s.aiEnrichEnabled === 'boolean' ? { aiEnrichEnabled: s.aiEnrichEnabled } : {}),
      ...(typeof s.cnkiVerifyEnabled === 'boolean' ? { cnkiVerifyEnabled: s.cnkiVerifyEnabled } : {}),
      updatedAt: asNumber(s.updatedAt)
    }
  }
  const rawTomb = (obj.tombstones && typeof obj.tombstones === 'object' ? obj.tombstones : {}) as Record<string, unknown>
  for (const domain of ['papers', 'articles', 'notes'] as const) {
    const map = rawTomb[domain]
    if (!map || typeof map !== 'object') continue
    for (const [key, ts] of Object.entries(map as Record<string, unknown>)) {
      if (typeof ts === 'number' && Number.isFinite(ts)) doc.tombstones[domain][key] = ts
    }
  }
  return doc
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
function asOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}
function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}
function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) if (typeof item === 'string' && item && !out.includes(item)) out.push(item)
  return out
}
function asTodoArray(value: unknown): SyncTodoItem[] {
  if (!Array.isArray(value)) return []
  const out: SyncTodoItem[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const text = asString(item.text)
    if (!text) continue
    out.push({
      id: asString(item.id) || `t-${out.length}`,
      text,
      done: item.done === true,
      createdAt: asNumber(item.createdAt),
      ...(typeof item.doneAt === 'number' ? { doneAt: item.doneAt } : {})
    })
  }
  return out
}
function asReadingNotes(value: unknown): SyncReadingNote[] {
  if (!Array.isArray(value)) return []
  const out: SyncReadingNote[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const n = raw as Record<string, unknown>
    const text = asString(n.text)
    if (!text) continue
    out.push({
      id: asString(n.id) || `n-${out.length}`,
      page: Math.max(1, Math.floor(asNumber(n.page)) || 1),
      text,
      createdAt: asNumber(n.createdAt)
    })
  }
  return out
}
function asLang(value: unknown, text: string): 'zh' | 'en' {
  if (value === 'zh' || value === 'en') return value
  return detectLang(text)
}

export function detectLang(text: string): 'zh' | 'en' {
  const cjk = (text.match(/[\u4e00-\u9fff]/g) ?? []).length
  return cjk >= 4 ? 'zh' : 'en'
}

function normalizePaper(raw: unknown): SyncPaper | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const key = asString(r.key)
  if (!key) return null
  const title = asString(r.title) || '未命名文献'
  const readingRaw = r.reading && typeof r.reading === 'object' ? (r.reading as Record<string, unknown>) : null
  const lastReadAt = readingRaw && typeof readingRaw.lastReadAt === 'number' ? readingRaw.lastReadAt : undefined
  const payload: SyncPaperPayload = {
    key,
    ...(asOptionalString(r.id) ? { id: asString(r.id) } : {}),
    title,
    authors: asStringArray(r.authors),
    year: asString(r.year),
    journal: asString(r.journal),
    keywords: asStringArray(r.keywords),
    tags: asStringArray(r.tags),
    lang: asLang(r.lang, title + asString(r.abstract)),
    ...(asOptionalString(r.publisher) ? { publisher: asString(r.publisher) } : {}),
    ...(asOptionalString(r.doi) ? { doi: asString(r.doi) } : {}),
    ...(asOptionalString(r.issn) ? { issn: asString(r.issn) } : {}),
    ...(asOptionalString(r.volume) ? { volume: asString(r.volume) } : {}),
    ...(asOptionalString(r.issue) ? { issue: asString(r.issue) } : {}),
    ...(asOptionalString(r.pages) ? { pages: asString(r.pages) } : {}),
    ...(asOptionalString(r.abstract) ? { abstract: asString(r.abstract) } : {}),
    ...(asOptionalString(r.url) ? { url: asString(r.url) } : {}),
    ...(asOptionalString(r.itemType) ? { itemType: asString(r.itemType) } : {}),
    ...(r.favorite === true ? { favorite: true } : {}),
    ...(asStringArray(r.collections).length ? { collections: asStringArray(r.collections) } : {}),
    ...(typeof r.trashedAt === 'number' && r.trashedAt > 0 ? { trashedAt: r.trashedAt } : {}),
    ...(lastReadAt && lastReadAt > 0 ? { reading: { lastReadAt } } : {}),
    ...(Array.isArray(r.notes) && asReadingNotes(r.notes).length ? { notes: asReadingNotes(r.notes) } : {}),
    ...(typeof r.importedAt === 'number' ? { importedAt: r.importedAt } : {})
  }
  return { ...payload, updatedAt: asNumber(r.updatedAt) }
}

function normalizeArticle(raw: unknown): SyncArticle | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const key = asString(r.key)
  if (!key) return null
  const title = asString(r.title) || '未命名文章'
  const readingRaw = r.reading && typeof r.reading === 'object' ? (r.reading as Record<string, unknown>) : null
  const lastReadAt = readingRaw && typeof readingRaw.lastReadAt === 'number' ? readingRaw.lastReadAt : undefined
  const payload: SyncArticlePayload = {
    key,
    ...(asOptionalString(r.id) ? { id: asString(r.id) } : {}),
    title,
    url: asString(r.url),
    siteName: asString(r.siteName),
    author: asString(r.author),
    publishedAt: asString(r.publishedAt),
    description: asString(r.description),
    tags: asStringArray(r.tags),
    lang: asLang(r.lang, title + asString(r.description) + asString(r.text)),
    ...(asOptionalString(r.host) ? { host: asString(r.host) } : {}),
    ...(asOptionalString(r.text) ? { text: asString(r.text) } : {}),
    ...(r.favorite === true ? { favorite: true } : {}),
    ...(asStringArray(r.collections).length ? { collections: asStringArray(r.collections) } : {}),
    ...(typeof r.trashedAt === 'number' && r.trashedAt > 0 ? { trashedAt: r.trashedAt } : {}),
    ...(lastReadAt && lastReadAt > 0 ? { reading: { lastReadAt } } : {}),
    ...(typeof r.importedAt === 'number' ? { importedAt: r.importedAt } : {})
  }
  return { ...payload, updatedAt: asNumber(r.updatedAt) }
}

function normalizeNote(raw: unknown): SyncNote | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const key = asString(r.key)
  if (!key) return null
  const targetRaw = r.target && typeof r.target === 'object' ? (r.target as Record<string, unknown>) : {}
  const kindTarget = targetRaw.kind === 'library' || targetRaw.kind === 'article' ? targetRaw.kind : 'standalone'
  const payload: SyncNotePayload = {
    key,
    kind: r.kind === 'todo' ? 'todo' : 'text',
    title: asString(r.title),
    content: asString(r.content),
    todoItems: asTodoArray(r.todoItems),
    tags: asStringArray(r.tags),
    collections: asStringArray(r.collections),
    target: {
      kind: kindTarget,
      ...(asOptionalString(targetRaw.recordId) ? { recordId: asString(targetRaw.recordId) } : {}),
      ...(asOptionalString(targetRaw.docKey) ? { docKey: asString(targetRaw.docKey) } : {}),
      ...(asOptionalString(targetRaw.title) ? { title: asString(targetRaw.title) } : {}),
      ...(typeof targetRaw.page === 'number' && targetRaw.page > 0 ? { page: targetRaw.page } : {})
    },
    createdAt: asNumber(r.createdAt),
    ...(r.pinned === true ? { pinned: true } : {}),
    ...(typeof r.trashedAt === 'number' && r.trashedAt > 0 ? { trashedAt: r.trashedAt } : {}),
    ...(r.favorite === true ? { favorite: true } : {})
  }
  return { ...payload, updatedAt: asNumber(r.updatedAt) }
}

/** 跳框文案：两端共用，保证提示与按钮一致 */
export function buildSyncPrompt(input: { deviceName?: string; updatedAt?: string; rev?: number; legacy?: boolean }): {
  title: string
  message: string
  detail: string
} {
  const when = formatSyncTime(input.updatedAt)
  if (input.legacy) {
    return {
      title: '发现云端数据',
      message: '检测到云端的旧版同步数据，是否合并到本机并同步？',
      detail: '确定后会按条目合并两边的数据；点取消本次不同步。'
    }
  }
  return {
    title: '发现更新',
    message: `检测到「${input.deviceName || '另一台设备'}」上的新数据，是否立即同步？`,
    detail: `更新时间：${when}${input.rev ? ` · 版本 ${input.rev}` : ''}。点「确定」开始同步，点「取消」保持现状。`
  }
}

export function formatSyncTime(value?: string): string {
  if (!value) return '未知时间'
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return value
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// ---------------- 键与桌面端旧快照解析（两边共用） ----------------

export const DESKTOP_SHARED_KEYS = [
  'citeweave-recent-imports',
  'citeweave-article-records',
  'citeweave-favorites',
  'citeweave-article-favorites',
  'citeweave-collections',
  'citeweave-article-collections',
  'citeweave-quicknotes-collections',
  'citeweave-quicknotes-favorites',
  'citeweave.quick.notes.v1',
  'citeweave.reader.notes.v1',
  'citeweave.settings.ai'
]
const EXTRA_EXCLUDE_RE = /(key|secret|token|password|passwd|credential)/i

export function isSyncableDesktopExtraKey(key: string): boolean {
  if (!key.startsWith('citeweave')) return false
  if (DESKTOP_SHARED_KEYS.includes(key)) return false
  return !EXTRA_EXCLUDE_RE.test(key)
}

const SECRET_FIELD_RE =
  /^(password|passwd|passcode|api[_-]?key|apikey|secret|secret[_-]?key|token|access[_-]?token|refresh[_-]?token|credential|credentials|authorization|private[_-]?key|app[_-]?password)$/i
const SECRET_VALUE_RE = /(^|[^A-Za-z0-9])(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})/

function scrubJson(value: unknown, depth = 0): { value: unknown; changed: boolean } {
  if (depth > 8 || value === null || typeof value !== 'object') return { value, changed: false }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const res = scrubJson(item, depth + 1)
      if (res.changed) changed = true
      return res.value
    })
    return { value: changed ? next : value, changed }
  }
  let changed = false
  const out: Record<string, unknown> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_FIELD_RE.test(key) && typeof item === 'string' && item.trim()) {
      changed = true
      continue
    }
    const res = scrubJson(item, depth + 1)
    if (res.changed) changed = true
    out[key] = res.value
  }
  return { value: changed ? out : value, changed }
}

/**
 * 桌面端扩展键的值过滤：JSON 里形如 password / apiKey / token 的字段一律去掉（保留其他配置），
 * 纯文本密钥直接丢弃。返回 null 表示该键不同步。
 */
export function scrubExtraValue(raw: string): string | null {
  if (SECRET_VALUE_RE.test(raw)) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    const res = scrubJson(parsed)
    if (!res.changed) return raw
    if (res.value && typeof res.value === 'object' && Object.keys(res.value as object).length === 0) return null
    return JSON.stringify(res.value)
  } catch {
    return raw
  }
}

export function normalizeDoi(raw?: string): string {
  return (raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
    .replace(/^doi:\s*/i, '')
    .trim()
}

export function slugText(raw: string): string {
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '')
    .slice(0, 80)
}

const URL_RE = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)([^?#]*)(\?[^#]*)?/i

/** 不依赖全局 URL（安卓 Hermes 无完整 URL 实现），手动解析出协议 / 主机 / 路径 / 查询串。 */
export function normalizeUrl(raw?: string): string {
  const value = (raw ?? '').trim()
  if (!value) return ''
  const match = URL_RE.exec(value)
  if (!match) return value.toLowerCase().replace(/#.*$/, '')
  const protocol = match[1].toLowerCase()
  const host = match[2].toLowerCase()
  const path = (match[3] || '').replace(/\/+$/, '')
  const search = match[4] || ''
  return `${protocol}://${host}${path}${search}`
}

export function paperKeyOf(input: {
  doi?: string
  id?: string
  title?: string
  year?: string
  fallback?: string
}): string {
  const doi = normalizeDoi(input.doi)
  if (doi) return `doi:${doi}`
  const id = (input.id ?? '').trim()
  if (id) return `id:${id}`
  const slug = slugText(input.title ?? '') || slugText(input.fallback ?? '')
  return `title:${slug}|${(input.year ?? '').trim()}`
}

export function articleKeyOf(input: {
  url?: string
  id?: string
  title?: string
  siteName?: string
  fallback?: string
}): string {
  const url = normalizeUrl(input.url)
  if (url) return `url:${url}`
  const id = (input.id ?? '').trim()
  if (id) return `id:${id}`
  const slug = slugText(input.title ?? '') || slugText(input.fallback ?? '')
  return `title:${slug}|${slugText(input.siteName ?? '')}`
}

function parseJson<T>(raw: string | undefined, fallback: T): T {
  if (typeof raw !== 'string' || !raw) return fallback
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed === null || parsed === undefined ? fallback : (parsed as T)
  } catch {
    return fallback
  }
}

function obj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function strArr(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    const text = typeof item === 'string' ? item.trim() : ''
    if (text && !out.includes(text)) out.push(text)
  }
  return out
}

function isArticleLikeDesktopRecord(record: Record<string, unknown>): boolean {
  return Boolean(
    record.isClip || record.identifierKind === 'clip' || record.identifierKind === 'imported' || record.isArticleMoved
  )
}

/** 桌面端 localStorage 快照（旧版 WebDAV entries）→ 统一快照。两端都可用（安卓用于读取旧版云端文件）。 */
export function desktopEntriesToSnapshot(entriesInput: Record<string, unknown>): LocalSnapshot {
  const snap = emptySnapshot()
  const entries: Record<string, string> = {}
  for (const [key, value] of Object.entries(entriesInput)) {
    if (typeof value === 'string') entries[key] = value
  }
  const now = Date.now()
  const recent = parseJson<unknown>(entries['citeweave-recent-imports'], [])
  const articlesStored = parseJson<unknown>(entries['citeweave-article-records'], [])
  const favorites = obj(parseJson<unknown>(entries['citeweave-favorites'], {}))
  const articleFavorites = obj(parseJson<unknown>(entries['citeweave-article-favorites'], {}))
  const noteFavorites = obj(parseJson<unknown>(entries['citeweave-quicknotes-favorites'], {}))
  const readerNotesStore = obj(parseJson<unknown>(entries['citeweave.reader.notes.v1'], {}))

  const papers: Record<string, unknown>[] = []
  const legacyArticles: Record<string, unknown>[] = []
  for (const item of Array.isArray(recent) ? recent : []) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    if (isArticleLikeDesktopRecord(rec)) legacyArticles.push(rec)
    else papers.push(rec)
  }
  const articles: Record<string, unknown>[] = []
  for (const item of Array.isArray(articlesStored) ? articlesStored : []) {
    if (item && typeof item === 'object') articles.push(item as Record<string, unknown>)
  }
  for (const rec of legacyArticles) {
    if (!articles.some((a) => a.id === rec.id)) articles.push(rec)
  }

  for (const rec of papers) {
    const meta = obj(rec.metadata)
    const title = str(meta.title) || str(rec.name) || '未命名文献'
    const year = str(meta.year)
    const recordId = str(rec.id)
    // 稳定键：有 DOI 用 DOI（跨端同一篇合并）；否则用记录 id（改标题不换键）。
    const key = paperKeyOf({ doi: str(meta.doi) || str(rec.doi), id: recordId, title, year, fallback: recordId })
    if (snap.papers[key]) continue
    const originalNotes = flattenDesktopReaderNotes(readerNotesStore, recordId)
    const payload: SyncPaperPayload = {
      key,
      ...(recordId ? { id: recordId } : {}),
      title,
      authors: strArr(meta.authors),
      year,
      journal: str(meta.journal) || str(rec.publicationTitle),
      keywords: strArr(meta.keywords).length ? strArr(meta.keywords) : strArr(rec.keywords),
      tags: strArr(meta.tags).length ? strArr(meta.tags) : strArr(rec.tags),
      lang: detectLang(title + str(meta.abstract) + str(rec.abstract)),
      ...(str(meta.publisher) || str(rec.publisher) ? { publisher: str(meta.publisher) || str(rec.publisher) } : {}),
      ...(str(meta.doi) || str(rec.doi) ? { doi: normalizeDoi(str(meta.doi) || str(rec.doi)) } : {}),
      ...(str(meta.issn) || str(rec.issn) ? { issn: str(meta.issn) || str(rec.issn) } : {}),
      ...(str(meta.volume) || str(rec.volume) ? { volume: str(meta.volume) || str(rec.volume) } : {}),
      ...(str(meta.issue) || str(rec.issue) ? { issue: str(meta.issue) || str(rec.issue) } : {}),
      ...(str(meta.pages) || str(rec.pages) ? { pages: str(meta.pages) || str(rec.pages) } : {}),
      ...(str(meta.abstract) || str(rec.abstract) ? { abstract: str(meta.abstract) || str(rec.abstract) } : {}),
      ...(str(rec.link) ? { url: str(rec.link) } : {}),
      ...(str(rec.itemType) ? { itemType: str(rec.itemType) } : {}),
      ...(favorites[str(rec.id)] === true ? { favorite: true } : {}),
      ...(strArr(rec.collections).length ? { collections: strArr(rec.collections) } : {}),
      ...(typeof rec.trashedAt === 'number' && rec.trashedAt > 0 ? { trashedAt: rec.trashedAt } : {}),
      ...(readingOf(rec) ? { reading: readingOf(rec) } : {}),
      ...(originalNotes.length ? { notes: originalNotes } : {}),
      ...(typeof rec.createdAt === 'number' ? { importedAt: rec.createdAt } : {})
    }
    snap.papers[key] = payload
  }

  for (const rec of articles) {
    const meta = obj(rec.metadata)
    const title = str(meta.title) || str(rec.name) || '未命名文章'
    const url = str(rec.link)
    const siteName = str(rec.clipSite)
    const recordId = str(rec.id)
    const key = articleKeyOf({ url, id: recordId, title, siteName, fallback: recordId })
    if (snap.articles[key]) continue
    const payload: SyncArticlePayload = {
      key,
      ...(recordId ? { id: recordId } : {}),
      title,
      url,
      siteName,
      author: str(rec.clipAuthor) || strArr(meta.authors).join(', '),
      publishedAt: str(rec.clipPublishedAt),
      description: str(rec.abstract) || str(meta.abstract),
      tags: strArr(meta.tags).length ? strArr(meta.tags) : strArr(rec.tags),
      lang: detectLang(title + str(rec.abstract) + str(rec.clipText)),
      ...(url ? { host: hostOf(url) } : {}),
      ...(str(rec.clipText) ? { text: str(rec.clipText) } : {}),
      ...(articleFavorites[str(rec.id)] === true ? { favorite: true } : {}),
      ...(strArr(rec.collections).length ? { collections: strArr(rec.collections) } : {}),
      ...(typeof rec.trashedAt === 'number' && rec.trashedAt > 0 ? { trashedAt: rec.trashedAt } : {}),
      ...(readingOf(rec) ? { reading: readingOf(rec) } : {}),
      ...(typeof rec.createdAt === 'number' ? { importedAt: rec.createdAt } : {})
    }
    snap.articles[key] = payload
  }

  const notesRaw = parseJson<unknown>(entries['citeweave.quick.notes.v1'], [])
  for (const raw of Array.isArray(notesRaw) ? notesRaw : []) {
    if (!raw || typeof raw !== 'object') continue
    const note = raw as Record<string, unknown>
    const id = str(note.id)
    if (!id) continue
    const target = obj(note.target)
    const kindTarget = target.kind === 'library' || target.kind === 'article' ? target.kind : 'standalone'
    snap.notes[id] = {
      key: id,
      kind: note.kind === 'todo' ? 'todo' : 'text',
      title: str(note.title),
      content: str(note.content),
      todoItems: Array.isArray(note.todoItems)
        ? (note.todoItems as unknown[])
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
            .map((item, index) => ({
              id: str(item.id) || `t-${index}`,
              text: str(item.text),
              done: item.done === true,
              createdAt: typeof item.createdAt === 'number' ? item.createdAt : now,
              ...(typeof item.doneAt === 'number' ? { doneAt: item.doneAt } : {})
            }))
            .filter((item) => item.text)
        : [],
      tags: strArr(note.tags),
      collections: strArr(note.collections),
      target: {
        kind: kindTarget,
        ...(str(target.recordId) ? { recordId: str(target.recordId) } : {}),
        ...(str(target.docKey) ? { docKey: str(target.docKey) } : {}),
        ...(str(target.title) ? { title: str(target.title) } : {}),
        ...(typeof target.page === 'number' && target.page > 0 ? { page: target.page } : {})
      },
      ...(note.pinned === true ? { pinned: true } : {}),
      createdAt: typeof note.createdAt === 'number' ? note.createdAt : now,
      ...(typeof note.trashedAt === 'number' && note.trashedAt > 0 ? { trashedAt: note.trashedAt } : {}),
      ...(noteFavorites[id] === true ? { favorite: true } : {})
    }
  }

  snap.collections = {
    papers: strArr(parseJson<unknown>(entries['citeweave-collections'], [])),
    articles: strArr(parseJson<unknown>(entries['citeweave-article-collections'], [])),
    notes: strArr(parseJson<unknown>(entries['citeweave-quicknotes-collections'], []))
  }

  for (const [key, value] of Object.entries(entries)) {
    if (!isSyncableDesktopExtraKey(key)) continue
    const scrubbed = scrubExtraValue(value)
    if (scrubbed !== null) snap.extras[key] = scrubbed
  }

  const ai = obj(parseJson<unknown>(entries['citeweave.settings.ai'], {}))
  const aiBaseURL = str(ai.baseURL)
  const aiModel = str(ai.model)
  if (aiBaseURL || aiModel) {
    snap.settings.shared = {
      ...(aiBaseURL ? { aiBaseURL } : {}),
      ...(aiModel ? { aiModel } : {})
    }
  }
  return snap
}

function hostOf(url: string): string {
  const match = URL_RE.exec((url ?? '').trim())
  return match ? match[2].toLowerCase() : ''
}

function readingOf(record: Record<string, unknown>): { lastReadAt: number } | undefined {
  const reading = obj(record.reading)
  return typeof reading.lastReadAt === 'number' && reading.lastReadAt > 0
    ? { lastReadAt: reading.lastReadAt }
    : undefined
}

function flattenDesktopReaderNotes(store: Record<string, unknown>, recordId: string): SyncReadingNote[] {
  if (!recordId) return []
  const out: SyncReadingNote[] = []
  const seen = new Set<string>()
  for (const [docKey, value] of Object.entries(store)) {
    if (docKey !== recordId && !docKey.startsWith(`${recordId}:`)) continue
    if (!Array.isArray(value)) continue
    for (const raw of value) {
      if (!raw || typeof raw !== 'object') continue
      const note = raw as Record<string, unknown>
      const id = str(note.id)
      const text = str(note.text)
      if (!id || !text || seen.has(id)) continue
      seen.add(id)
      out.push({
        id,
        page: Math.max(1, Math.floor(Number(note.page)) || 1),
        text,
        createdAt: typeof note.createdAt === 'number' ? note.createdAt : Date.now()
      })
    }
  }
  return out
}
