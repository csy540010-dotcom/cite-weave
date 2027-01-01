/**
 * 桌面端同步适配器：localStorage ↔ Canonical 文档。
 * - 读取：把文献库 / 文章库 / 随记 / 分类 / 收藏 / 阅读笔记 / AI 非密钥配置 / 桌面端扩展键
 *   转成统一快照（复用 canonical 里的 desktopEntriesToSnapshot）。
 * - 写回：只改同步覆盖到的字段，保留桌面端独有的富字段（附件路径、元数据层、译文等）；
 *   彻底删除按 tombstones 删除，新增记录按统一字段构造合法记录。
 */
import {
  DESKTOP_SHARED_KEYS,
  articleKeyOf,
  desktopEntriesToSnapshot,
  hashText,
  isSyncableDesktopExtraKey,
  paperKeyOf,
  scrubExtraValue,
  type LocalSnapshot,
  type SyncDoc
} from '../../../shared/sync/canonical'

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function asArr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function collectEntries(storage: StorageLike): Record<string, string> {
  const entries: Record<string, string> = {}
  for (let i = 0; i < storage.length; i += 1) {
    const key = storage.key(i)
    if (!key || !key.startsWith('citeweave')) continue
    const value = storage.getItem(key)
    if (value !== null) entries[key] = value
  }
  return entries
}

export function readLocalSnapshot(storage: StorageLike): LocalSnapshot {
  return desktopEntriesToSnapshot(collectEntries(storage))
}

function writeIfChanged(storage: StorageLike, key: string, next: string, state: { changed: boolean }): void {
  if (storage.getItem(key) === next) return
  storage.setItem(key, next)
  state.changed = true
}

function isArticleLike(record: Record<string, unknown>): boolean {
  return Boolean(
    record.isClip || record.identifierKind === 'clip' || record.identifierKind === 'imported' || record.isArticleMoved
  )
}

function desktopPaperKey(record: Record<string, unknown>): string {
  const meta = asObj(record.metadata)
  const title = str(meta.title) || str(record.name) || '未命名文献'
  const recordId = str(record.id)
  return paperKeyOf({
    doi: str(meta.doi) || str(record.doi),
    id: recordId,
    title,
    year: str(meta.year),
    fallback: recordId
  })
}

function desktopArticleKey(record: Record<string, unknown>): string {
  const meta = asObj(record.metadata)
  const title = str(meta.title) || str(record.name) || '未命名文章'
  const recordId = str(record.id)
  return articleKeyOf({ url: str(record.link), id: recordId, title, siteName: str(record.clipSite), fallback: recordId })
}

function patchDesktopPaper(
  record: Record<string, unknown>,
  entity: SyncDoc['papers'][string],
  now: number
): Record<string, unknown> {
  const meta = { ...asObj(record.metadata) }
  // 同步覆盖的字段以合并结果为准（远端更新后本地旧值要清掉，避免下次又当成本地改动推回去）
  meta.title = entity.title
  meta.authors = entity.authors
  meta.year = entity.year
  meta.journal = entity.journal
  meta.publisher = entity.publisher ?? ''
  meta.doi = entity.doi ?? ''
  meta.issn = entity.issn ?? ''
  meta.volume = entity.volume ?? ''
  meta.issue = entity.issue ?? ''
  meta.pages = entity.pages ?? ''
  meta.abstract = entity.abstract ?? ''
  meta.keywords = entity.keywords
  meta.tags = entity.tags
  meta.source = str(meta.source) || '同步'
  meta.confidence = typeof meta.confidence === 'number' ? meta.confidence : 1
  meta.matched = typeof meta.matched === 'boolean' ? meta.matched : true

  const next: Record<string, unknown> = {
    ...record,
    metadata: meta,
    doi: entity.doi ?? '',
    issn: entity.issn ?? '',
    publicationTitle: entity.journal,
    publisher: entity.publisher ?? '',
    volume: entity.volume ?? '',
    issue: entity.issue ?? '',
    pages: entity.pages ?? '',
    abstract: entity.abstract ?? '',
    keywords: entity.keywords,
    tags: entity.tags,
    itemType: entity.itemType,
    link: entity.url ?? '',
    collections: entity.collections ?? [],
    trashedAt: entity.trashedAt,
    reading: { ...asObj(record.reading), lastReadAt: entity.reading?.lastReadAt },
    createdAt: typeof record.createdAt === 'number' ? record.createdAt : entity.importedAt ?? now
  }
  if (!next.createdAt) next.createdAt = now
  return next
}

function createDesktopPaper(entity: SyncDoc['papers'][string], now: number): Record<string, unknown> {
  const id = str(entity.id) || `sync-p-${hashText(entity.key).slice(0, 12)}`
  return patchDesktopPaper(
    {
      id,
      name: entity.title,
      extension: '',
      size: 0,
      source: '同步（手机）',
      status: 'success',
      metadataStatus: 'success',
      metadataStage: 'complete',
      metadataProgress: 100,
      metadataMessage: '同步自其他设备',
      identifierKind: 'literature',
      metadata: {},
      fileAttachments: []
    },
    entity,
    now
  )
}

function patchDesktopArticle(
  record: Record<string, unknown>,
  entity: SyncDoc['articles'][string],
  now: number
): Record<string, unknown> {
  const meta = { ...asObj(record.metadata) }
  meta.title = entity.title
  meta.authors = entity.author ? entity.author.split(/[,，;；]/).map((s) => s.trim()).filter(Boolean) : []
  meta.year = entity.publishedAt.slice(0, 4)
  meta.journal = entity.siteName
  meta.doi = ''
  meta.abstract = entity.description
  meta.keywords = []
  meta.tags = entity.tags
  meta.publisher = ''
  meta.volume = ''
  meta.issue = ''
  meta.pages = ''
  meta.issn = ''
  meta.source = str(meta.source) || '同步'
  meta.confidence = typeof meta.confidence === 'number' ? meta.confidence : 1
  meta.matched = typeof meta.matched === 'boolean' ? meta.matched : true
  const next: Record<string, unknown> = {
    ...record,
    metadata: meta,
    tags: entity.tags,
    abstract: entity.description,
    link: entity.url,
    clipSite: entity.siteName,
    clipAuthor: entity.author,
    clipPublishedAt: entity.publishedAt,
    clipText: entity.text ?? '',
    collections: entity.collections ?? [],
    trashedAt: entity.trashedAt,
    reading: { ...asObj(record.reading), lastReadAt: entity.reading?.lastReadAt },
    createdAt: typeof record.createdAt === 'number' ? record.createdAt : entity.importedAt ?? now
  }
  return next
}

function createDesktopArticle(entity: SyncDoc['articles'][string], now: number): Record<string, unknown> {
  const id = str(entity.id) || `sync-a-${hashText(entity.key).slice(0, 12)}`
  return patchDesktopArticle(
    {
      id,
      name: entity.title,
      extension: '',
      size: 0,
      source: '同步（手机）',
      status: 'success',
      metadataStatus: 'success',
      metadataStage: 'complete',
      metadataProgress: 100,
      metadataMessage: '同步自其他设备',
      isClip: true,
      identifierKind: 'clip',
      metadata: {}
    },
    entity,
    now
  )
}

function readFavorites(storage: StorageLike, key: string): Record<string, boolean> {
  const raw = asObj(parseJson<unknown>(storage.getItem(key), {}))
  const out: Record<string, boolean> = {}
  for (const [id, value] of Object.entries(raw)) if (value === true) out[id] = true
  return out
}

export function applyDocToLocal(doc: SyncDoc, storage: StorageLike, now: number = Date.now()): boolean {
  const state = { changed: false }

  // ---------- 文献库 ----------
  {
    const raw = parseJson<unknown>(storage.getItem('citeweave-recent-imports'), [])
    const list = asArr(raw).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    const papersOnly = list.filter((rec) => !isArticleLike(rec))
    const articleLike = list.filter((rec) => isArticleLike(rec))
    const tomb = doc.tombstones.papers
    const nextPapers: Record<string, unknown>[] = []
    const matched = new Set<string>()
    for (const rec of papersOnly) {
      const key = desktopPaperKey(rec)
      if (tomb[key]) continue
      const entity = doc.papers[key]
      if (!entity) {
        nextPapers.push(rec)
        continue
      }
      matched.add(key)
      nextPapers.push(patchDesktopPaper(rec, entity, now))
    }
    const created: Record<string, unknown>[] = []
    for (const [key, entity] of Object.entries(doc.papers)) {
      if (matched.has(key) || tomb[key]) continue
      // 本地可能已有同 key 但无法匹配到的旧记录（极少见），有则不重复创建
      if (nextPapers.some((rec) => desktopPaperKey(rec) === key)) continue
      created.push(createDesktopPaper(entity, now))
    }
    const finalPapers = [...created, ...nextPapers]
    const finalRecent = [...finalPapers, ...articleLike]
    writeIfChanged(storage, 'citeweave-recent-imports', JSON.stringify(finalRecent), state)

    const favKey = 'citeweave-favorites'
    const favorites = readFavorites(storage, favKey)
    for (const rec of finalPapers) {
      const key = desktopPaperKey(rec)
      const entity = doc.papers[key]
      if (!entity) continue
      if (entity.favorite) favorites[str(rec.id)] = true
      else delete favorites[str(rec.id)]
    }
    writeIfChanged(storage, favKey, JSON.stringify(favorites), state)

    // 阅读笔记：只有两端都进入同步、且实体自带 notes 字段时才更新，避免覆盖桌面端更丰富的笔记字段
    const notesStoreRaw = asObj(parseJson<unknown>(storage.getItem('citeweave.reader.notes.v1'), {}))
    const notesStore: Record<string, unknown> = { ...notesStoreRaw }
    let notesTouched = false
    for (const [key, entity] of Object.entries(doc.papers)) {
      if (entity.notes === undefined) continue
      const rec = finalPapers.find((r) => desktopPaperKey(r) === key)
      if (!rec) continue
      const recordId = str(rec.id)
      if (!recordId) continue
      let docKey = Object.keys(notesStore).find((k) => k === recordId || k.startsWith(`${recordId}:`))
      if (!docKey) {
        const attachments = asArr(rec.fileAttachments)
        const first = asObj(attachments[0])
        docKey = `${recordId}:${str(first.id)}`
      }
      const existing = asArr(notesStore[docKey]).filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object'
      )
      const existingById = new Map(existing.map((n) => [str(n.id), n]))
      const wanted = entity.notes
      const nextList: Record<string, unknown>[] = []
      const seen = new Set<string>()
      for (const canonicalNote of wanted) {
        seen.add(canonicalNote.id)
        const prev = existingById.get(canonicalNote.id)
        nextList.push({
          ...(prev ?? {}),
          id: canonicalNote.id,
          page: Math.max(1, Math.floor(canonicalNote.page) || 1),
          text: canonicalNote.text,
          createdAt: typeof prev?.createdAt === 'number' ? prev.createdAt : canonicalNote.createdAt,
          updatedAt: typeof prev?.updatedAt === 'number' ? prev.updatedAt : canonicalNote.createdAt
        })
      }
      // canonical 里没有的本地笔记 = 已被另一端删除，写回时不保留
      const before = JSON.stringify(existing)
      const after = JSON.stringify(nextList)
      if (before !== after) {
        notesStore[docKey] = nextList
        notesTouched = true
      }
    }
    if (notesTouched) {
      storage.setItem('citeweave.reader.notes.v1', JSON.stringify(notesStore))
      state.changed = true
    }
  }

  // ---------- 文章库 ----------
  {
    const raw = parseJson<unknown>(storage.getItem('citeweave-article-records'), [])
    const list = asArr(raw).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    const tomb = doc.tombstones.articles
    const nextArticles: Record<string, unknown>[] = []
    const matched = new Set<string>()
    for (const rec of list) {
      const key = desktopArticleKey(rec)
      if (tomb[key]) continue
      const entity = doc.articles[key]
      if (!entity) {
        nextArticles.push(rec)
        continue
      }
      matched.add(key)
      nextArticles.push(patchDesktopArticle(rec, entity, now))
    }
    const created: Record<string, unknown>[] = []
    for (const [key, entity] of Object.entries(doc.articles)) {
      if (matched.has(key) || tomb[key]) continue
      if (nextArticles.some((rec) => desktopArticleKey(rec) === key)) continue
      created.push(createDesktopArticle(entity, now))
    }
    const finalArticles = [...created, ...nextArticles]
    writeIfChanged(storage, 'citeweave-article-records', JSON.stringify(finalArticles), state)

    const favKey = 'citeweave-article-favorites'
    const favorites = readFavorites(storage, favKey)
    for (const rec of finalArticles) {
      const key = desktopArticleKey(rec)
      const entity = doc.articles[key]
      if (!entity) continue
      if (entity.favorite) favorites[str(rec.id)] = true
      else delete favorites[str(rec.id)]
    }
    writeIfChanged(storage, favKey, JSON.stringify(favorites), state)
  }

  // ---------- 随记 ----------
  {
    const raw = parseJson<unknown>(storage.getItem('citeweave.quick.notes.v1'), [])
    const list = asArr(raw).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    const existingById = new Map(list.map((note) => [str(note.id), note]))
    const tomb = doc.tombstones.notes
    const next: Record<string, unknown>[] = []
    const seen = new Set<string>()
    for (const note of list) {
      const id = str(note.id)
      if (tomb[id]) continue
      const entity = doc.notes[id]
      if (!entity) {
        next.push(note)
        continue
      }
      seen.add(id)
      next.push(buildDesktopNote(entity, note))
    }
    for (const [id, entity] of Object.entries(doc.notes)) {
      if (seen.has(id) || tomb[id]) continue
      if (existingById.has(id)) continue
      next.unshift(buildDesktopNote(entity, undefined))
    }
    writeIfChanged(storage, 'citeweave.quick.notes.v1', JSON.stringify(next), state)

    const favKey = 'citeweave-quicknotes-favorites'
    const favorites = readFavorites(storage, favKey)
    for (const [id, entity] of Object.entries(doc.notes)) {
      if (entity.favorite) favorites[id] = true
      else delete favorites[id]
    }
    writeIfChanged(storage, favKey, JSON.stringify(favorites), state)
  }

  // ---------- 分类 / 收藏表 / 设置 / 扩展键 ----------
  writeIfChanged(
    storage,
    'citeweave-collections',
    JSON.stringify(doc.collections.papers),
    state
  )
  writeIfChanged(
    storage,
    'citeweave-article-collections',
    JSON.stringify(doc.collections.articles),
    state
  )
  writeIfChanged(
    storage,
    'citeweave-quicknotes-collections',
    JSON.stringify(doc.collections.notes),
    state
  )

  if (doc.settings.shared) {
    const ai = { ...asObj(parseJson<unknown>(storage.getItem('citeweave.settings.ai'), {})) }
    let touched = false
    if (doc.settings.shared.aiBaseURL !== undefined && ai.baseURL !== doc.settings.shared.aiBaseURL) {
      ai.baseURL = doc.settings.shared.aiBaseURL
      touched = true
    }
    if (doc.settings.shared.aiModel !== undefined && ai.model !== doc.settings.shared.aiModel) {
      ai.model = doc.settings.shared.aiModel
      touched = true
    }
    if (touched) {
      storage.setItem('citeweave.settings.ai', JSON.stringify(ai))
      state.changed = true
    }
  }

  for (const [key, extra] of Object.entries(doc.extras)) {
    if (!isSyncableDesktopExtraKey(key) || DESKTOP_SHARED_KEYS.includes(key)) continue
    const safe = scrubExtraValue(extra.value)
    if (safe === null) continue
    writeIfChanged(storage, key, safe, state)
  }

  return state.changed
}

function buildDesktopNote(entity: SyncDoc['notes'][string], previous: Record<string, unknown> | undefined): Record<string, unknown> {
  return {
    ...(previous ?? {}),
    id: entity.key,
    kind: entity.kind,
    title: entity.title,
    content: entity.content,
    todoItems: entity.todoItems,
    tags: entity.tags,
    collections: entity.collections,
    target: entity.target,
    ...(entity.pinned ? { pinned: true } : { pinned: undefined }),
    createdAt: entity.createdAt,
    updatedAt: entity.updatedAt,
    ...(entity.trashedAt ? { trashedAt: entity.trashedAt } : { trashedAt: undefined })
  }
}
