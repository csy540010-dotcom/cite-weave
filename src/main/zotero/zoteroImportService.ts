/**
 * 从本机 Zotero 数据库只读导入题录、分类、附件路径与子笔记。
 * - 不修改 zotero.sqlite：先复制到临时副本再打开，避免与正在运行的 Zotero 争用锁。
 * - 只读取本地文件，不联网、不绕过任何登录。
 */
import { app, dialog, ipcMain } from 'electron'
import {
  closeSync,
  copyFileSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  unlinkSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type {
  ZoteroFindResult,
  ZoteroImportResult,
  ZoteroImportedAnnotation,
  ZoteroImportedItem
} from '../../shared/zoteroTypes'

type ZoteroCandidate = {
  path: string
  source: string
  /** 0 = Zotero 偏好设置里的自定义 dataDir；1 = 默认数据目录；2 = 磁盘常见位置扫描。 */
  priority: number
  mtime: number
}

const SQLITE_HEADER = 'SQLite format 3\0'

function isZoteroDatabaseFile(path: string): boolean {
  let fd = -1
  try {
    if (!path || !existsSync(path)) return false
    const stat = statSync(path)
    if (!stat.isFile() || stat.size < 1024) return false
    const header = Buffer.alloc(16)
    fd = openSync(path, 'r')
    const read = readSync(fd, header, 0, 16, 0)
    return read === 16 && header.toString('latin1') === SQLITE_HEADER
  } catch {
    return false
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd)
      } catch {
        /* 忽略 */
      }
    }
  }
}

/** prefs.js 里的字符串是 JS 字面量（Windows 路径会写成 D:\\Zotero），用 JSON.parse 还原转义。 */
function parsePrefsString(literal: string): string {
  try {
    const value = JSON.parse(literal) as unknown
    return typeof value === 'string' ? value.trim() : ''
  } catch {
    return literal.replace(/^["']|["']$/g, '').replace(/\\\\/g, '\\').replace(/\\"/g, '"').trim()
  }
}

/**
 * 读取 Zotero 自身偏好设置里的自定义数据目录（`extensions.zotero.dataDir`）。
 * 用户在 Zotero 设置里把数据目录改到 D 盘等非默认位置时，只有这里能精准定位。
 */
function readZoteroPrefsDataDirs(): string[] {
  const home = app.getPath('home')
  const appData = app.getPath('appData')
  const roots = [
    join(appData, 'Zotero', 'Zotero'),
    join(appData, 'Zotero'),
    join(home, 'Library', 'Application Support', 'Zotero'),
    join(home, '.zotero', 'zotero'),
    join(home, '.zotero')
  ]
  const prefsFiles = new Set<string>()
  const walk = (dir: string, depth: number) => {
    if (depth > 3) return
    let entries: import('node:fs').Dirent[]
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isFile() && entry.name === 'prefs.js') prefsFiles.add(full)
      else if (entry.isDirectory()) walk(full, depth + 1)
    }
  }
  for (const root of roots) walk(root, 0)

  const dirs: string[] = []
  for (const file of prefsFiles) {
    let text = ''
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (!/extensions\.zotero\.dataDir/.test(text)) continue
    const match = text.match(
      /user_pref\(\s*["']extensions\.zotero\.dataDir["']\s*,\s*("(?:\\.|[^"\\])*")\s*\)/
    )
    const raw = match ? parsePrefsString(match[1]) : ''
    if (raw) dirs.push(isAbsolute(raw) ? raw : resolve(home, raw))
  }
  return dirs
}

/** 收集所有常见 Zotero 数据目录，按来源优先级排序；读取失败的目录直接忽略。 */
function collectZoteroCandidates(): ZoteroCandidate[] {
  const home = app.getPath('home')
  const appData = app.getPath('appData')
  const oneDrive = process.env.OneDrive || process.env.OneDriveCommercial || process.env.OneDriveConsumer || ''
  const knownDirs = new Set<string>([
    join(home, 'Zotero'),
    join(home, 'Zotero Data'),
    join(home, 'Documents', 'Zotero'),
    join(appData, 'Zotero', 'Zotero'),
    ...(oneDrive
      ? [join(oneDrive, 'Zotero'), join(oneDrive, 'Documents', 'Zotero'), join(oneDrive, 'Zotero Data')]
      : [])
  ])
  const prefsDirs = readZoteroPrefsDataDirs()
  const candidates: ZoteroCandidate[] = []
  const seen = new Set<string>()

  const push = (sqlitePath: string, source: string, priority: number) => {
    const normalized = resolve(sqlitePath)
    const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized
    if (seen.has(key)) return
    if (!isZoteroDatabaseFile(normalized)) return
    seen.add(key)
    candidates.push({
      path: normalized,
      source,
      priority,
      mtime: statSync(normalized).mtimeMs
    })
  }

  for (const dir of prefsDirs) {
    push(join(dir, 'zotero.sqlite'), 'Zotero 偏好设置指定的数据目录', 0)
  }
  for (const dir of knownDirs) {
    push(join(dir, 'zotero.sqlite'), 'Zotero 默认数据目录', 1)
  }
  // 自定义目录不在偏好设置里（例如换机器拷贝过来的 Zotero 文件夹）：扫描各磁盘根目录的常见位置。
  if (process.platform === 'win32') {
    for (let code = 67; code <= 90; code += 1) {
      const drive = `${String.fromCharCode(code)}:`
      if (!existsSync(`${drive}\\`)) continue
      for (const relative of ['Zotero', join('Zotero Data'), join('Documents', 'Zotero'), join('Data', 'Zotero')]) {
        push(join(`${drive}\\`, relative, 'zotero.sqlite'), `磁盘扫描（${drive}）`, 2)
      }
    }
  }
  return candidates.sort((a, b) => a.priority - b.priority || b.mtime - a.mtime)
}

/** 精准定位本机 Zotero 数据库：优先偏好设置 dataDir，其次默认目录，最后扫描磁盘常见位置。 */
export function findZoteroDatabaseInfo(): ZoteroFindResult {
  const candidates = collectZoteroCandidates()
  if (candidates.length === 0) return { ok: false, path: '', candidates: [] }
  return {
    ok: true,
    path: candidates[0].path,
    candidates: candidates.map((item) => item.path),
    source: candidates[0].source
  }
}

/** 常见 Zotero 数据目录（按优先级探测）。 */
export function findZoteroDatabase(): string {
  return findZoteroDatabaseInfo().path
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#39;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCodePoint(Number(code)))
}

/** 把 Zotero 笔记 HTML 转成保留段落 / 列表层级的纯文本。 */
function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<li[^>]*>/gi, '• ')
      .replace(/<\/(p|div|li|h[1-6]|blockquote|tr)>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Zotero 题录字段里的内联富文本标记（如 <i>属名</i>）清成纯文本。 */
function stripInlineHtml(text: string): string {
  return decodeHtmlEntities(String(text || '').replace(/<\/?[a-z][^>]*>/gi, ''))
    .replace(/\s+/g, ' ')
    .trim()
}

/** Zotero 阅读时长类插件写入的 JSON 数据笔记，不是用户的阅读笔记，导入时跳过。 */
function isPluginJunkNote(text: string): boolean {
  if (!text) return true
  return /"readingTime"\s*:/.test(text) && text.length < 2000
}

function parseYear(date: string | undefined): string {
  const match = String(date || '').match(/(?:^|\D)(1[5-9]\d{2}|20\d{2})(?:\D|$)/)
  return match ? match[1] : ''
}

function readDatabase(dbPath: string): ZoteroImportResult {
  if (!dbPath || !existsSync(dbPath)) return { ok: false, items: [], databasePath: dbPath, error: '找不到 Zotero 数据库文件。' }
  const copyPath = join(tmpdir(), `citeweave-zotero-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.sqlite`)
  const sidecars: string[] = []
  try {
    copyFileSync(dbPath, copyPath)
    // Zotero 运行中时最近的修改可能还在 -wal 日志里，连同日志一起复制到临时副本，
    // 既不会锁住正在使用的数据库，也不会漏掉刚入库的条目。
    for (const suffix of ['-wal', '-shm']) {
      const source = `${dbPath}${suffix}`
      if (!existsSync(source)) continue
      const target = `${copyPath}${suffix}`
      try {
        copyFileSync(source, target)
        sidecars.push(target)
      } catch {
        /* 日志复制失败时仍可读取主库 */
      }
    }
    const db = new DatabaseSync(copyPath, { readOnly: true })

    const typeRows = db.prepare('SELECT itemTypeID, typeName FROM itemTypes').all() as Array<{ itemTypeID: number; typeName: string }>
    const typeName = new Map(typeRows.map((row) => [row.itemTypeID, row.typeName]))

    const dataRows = db.prepare(`
      SELECT d.itemID, f.fieldName, v.value
      FROM itemData d
      JOIN fields f ON f.fieldID = d.fieldID
      JOIN itemDataValues v ON v.valueID = d.valueID
    `).all() as Array<{ itemID: number; fieldName: string; value: string }>
    const fieldsByItem = new Map<number, Record<string, string>>()
    for (const row of dataRows) {
      const map = fieldsByItem.get(row.itemID) ?? {}
      map[row.fieldName.toLowerCase()] = row.value
      fieldsByItem.set(row.itemID, map)
    }

    const creatorRows = db.prepare(`
      SELECT ic.itemID, c.firstName, c.lastName, c.fieldMode, ic.orderIndex
      FROM itemCreators ic JOIN creators c ON c.creatorID = ic.creatorID
      ORDER BY ic.itemID, ic.orderIndex
    `).all() as Array<{ itemID: number; firstName: string; lastName: string; fieldMode: number; orderIndex: number }>
    const authorsByItem = new Map<number, string[]>()
    for (const row of creatorRows) {
      const name = row.fieldMode === 1
        ? row.lastName || row.firstName
        : [row.firstName, row.lastName].filter(Boolean).join(' ')
      if (!name) continue
      const list = authorsByItem.get(row.itemID) ?? []
      list.push(name)
      authorsByItem.set(row.itemID, list)
    }

    const collectionRows = db.prepare(`
      SELECT ci.itemID, c.collectionName
      FROM collectionItems ci JOIN collections c ON c.collectionID = ci.collectionID
      ORDER BY ci.itemID, ci.orderIndex
    `).all() as Array<{ itemID: number; collectionName: string }>
    const collectionsByItem = new Map<number, string[]>()
    for (const row of collectionRows) {
      const list = collectionsByItem.get(row.itemID) ?? []
      if (!list.includes(row.collectionName)) list.push(row.collectionName)
      collectionsByItem.set(row.itemID, list)
    }

    const noteRows = db.prepare(`
      SELECT n.itemID, n.parentItemID, n.title, n.note, i.key AS noteKey,
             i.dateAdded AS noteAdded, i.dateModified AS noteModified
      FROM itemNotes n
      JOIN items i ON i.itemID = n.itemID
      WHERE n.parentItemID IS NOT NULL
      ORDER BY n.itemID
    `).all() as Array<{
      itemID: number
      parentItemID: number
      title: string
      note: string
      noteKey: string
      noteAdded: string | null
      noteModified: string | null
    }>
    const notesByParent = new Map<
      number,
      Array<{
        key: string
        title: string
        html: string
        text: string
        dateAdded?: string
        dateModified?: string
      }>
    >()
    for (const row of noteRows) {
      const text = htmlToText(row.note)
      if (!text || isPluginJunkNote(text)) continue
      const list = notesByParent.get(row.parentItemID) ?? []
      list.push({
        key: row.noteKey,
        title: row.title || text.split('\n')[0]?.slice(0, 80) || 'Zotero 笔记',
        html: row.note,
        text,
        dateAdded: row.noteAdded || undefined,
        dateModified: row.noteModified || undefined
      })
      notesByParent.set(row.parentItemID, list)
    }

    const storageRoot = join(dirname(dbPath), 'storage')
    const dataRoot = dirname(dbPath)
    const attachmentRows = db.prepare(`
      SELECT a.itemID, a.parentItemID, a.linkMode, a.contentType, a.path,
             i.key AS attachmentKey, i.dateAdded AS attachmentAdded
      FROM itemAttachments a
      JOIN items i ON i.itemID = a.itemID
    `).all() as Array<{ itemID: number; parentItemID: number | null; linkMode: number; contentType: string; path: string | null; attachmentKey: string; attachmentAdded: string | null }>
    const attachmentsByParent = new Map<number, string[]>()
    /** 附件条目 itemID → 实际存在的本地文件路径（用于把 PDF 注释归属到对应附件）。 */
    const attachmentFileByItem = new Map<number, string>()
    /** 附件条目 itemID → 父条目 itemID（仅普通子附件）。 */
    const attachmentParentByItem = new Map<number, number>()
    /** 没有父条目的独立 PDF 附件（Zotero 里直接拖入的 PDF，本身就是一个顶层条目）。 */
    const standalonePdfAttachments: Array<{ itemID: number; key: string; dateAdded: string | null; file: string }> = []
    for (const row of attachmentRows) {
      const rawPath = String(row.path || '').trim()
      if (!rawPath) continue
      const isStored = /^storage:/i.test(rawPath) || row.linkMode === 0 || row.linkMode === 1
      let file = ''
      if (isStored) {
        // Zotero 本地附件真实位置是 storage/<附件条目 key>/<文件名>；旧位置仅作兼容兜底。
        const storedName = rawPath.replace(/^storage:/i, '').trim()
        if (!storedName) continue
        const keyedFile = resolve(storageRoot, row.attachmentKey, storedName)
        const flatFile = resolve(storageRoot, storedName)
        file = existsSync(keyedFile) ? keyedFile : existsSync(flatFile) ? flatFile : ''
      } else {
        // linkMode=2 链接文件：Zotero 保存的是绝对路径（或相对数据目录的路径）。
        const cleaned = rawPath.replace(/^attachments:/i, '')
        const direct = isAbsolute(cleaned) ? resolve(cleaned) : resolve(dataRoot, cleaned)
        file = existsSync(direct) ? direct : ''
      }
      if (!file || !existsSync(file)) continue
      const stat = statSync(file)
      if (!stat.isFile()) continue
      // 只导入 PDF 附件（忽略快照网页、网页链接等）；是否 PDF 同时看 contentType 与扩展名。
      const isPdf = /application\/pdf/i.test(row.contentType || '') || /\.pdf$/i.test(file)
      if (!isPdf) continue
      attachmentFileByItem.set(row.itemID, file)
      if (row.parentItemID == null) {
        standalonePdfAttachments.push({
          itemID: row.itemID,
          key: row.attachmentKey,
          dateAdded: row.attachmentAdded || null,
          file
        })
        continue
      }
      attachmentParentByItem.set(row.itemID, row.parentItemID)
      const list = attachmentsByParent.get(row.parentItemID) ?? []
      if (!list.includes(file)) list.push(file)
      attachmentsByParent.set(row.parentItemID, list)
    }

    const tagRows = db.prepare(`
      SELECT ti.itemID, t.name
      FROM itemTags ti JOIN tags t ON t.tagID = ti.tagID
      ORDER BY ti.itemID
    `).all() as Array<{ itemID: number; name: string }>
    const tagsByItem = new Map<number, string[]>()
    for (const row of tagRows) {
      const list = tagsByItem.get(row.itemID) ?? []
      list.push(row.name)
      tagsByItem.set(row.itemID, list)
    }

    // PDF 注释（Zotero 阅读器里的高亮 / 下划线 / 便签 / 文本 / 手写 / 图片区域）。
    // 它们挂在附件条目下（parentItemID = 附件 itemID），不是 itemNotes，需要单独读取。
    const annotationRows = db.prepare(`
      SELECT a.itemID, a.parentItemID, a.type, a.text, a.comment, a.color, a.pageLabel, a.position,
             i.key AS annotationKey, i.dateAdded AS annotationAdded, i.dateModified AS annotationModified
      FROM itemAnnotations a
      JOIN items i ON i.itemID = a.itemID
      ORDER BY a.parentItemID, a.sortIndex, a.itemID
    `).all() as Array<{
      itemID: number
      parentItemID: number
      type: number
      text: string | null
      comment: string | null
      color: string | null
      pageLabel: string | null
      position: string | null
      annotationKey: string
      annotationAdded: string | null
      annotationModified: string | null
    }>
    const annotationsByAttachment = new Map<number, ZoteroImportedAnnotation[]>()
    for (const row of annotationRows) {
      const file = attachmentFileByItem.get(row.parentItemID)
      if (!file) continue
      let position: { pageIndex?: unknown; rects?: unknown } = {}
      try {
        position = JSON.parse(String(row.position || '{}')) as { pageIndex?: unknown; rects?: unknown }
      } catch {
        position = {}
      }
      const rects: number[][] = Array.isArray(position.rects)
        ? (position.rects as unknown[])
            .map((item) =>
              Array.isArray(item) ? item.slice(0, 4).map((value) => Number(value)) : []
            )
            .filter(
              (item): item is number[] =>
                item.length === 4 && item.every((value) => Number.isFinite(value))
            )
        : []
      const rawPageIndex = Number(position.pageIndex)
      const labelPage = Number.parseInt(String(row.pageLabel || ''), 10)
      const pageIndex =
        Number.isFinite(rawPageIndex) && rawPageIndex >= 0
          ? Math.floor(rawPageIndex)
          : Number.isFinite(labelPage) && labelPage > 0
            ? labelPage - 1
            : 0
      const list = annotationsByAttachment.get(row.parentItemID) ?? []
      list.push({
        key: row.annotationKey,
        attachmentPath: file,
        type: Number(row.type) || 0,
        text: String(row.text || ''),
        comment: String(row.comment || ''),
        color: String(row.color || '').trim(),
        pageIndex,
        rects,
        tags: tagsByItem.get(row.itemID) ?? [],
        dateAdded: row.annotationAdded || undefined,
        dateModified: row.annotationModified || undefined
      })
      annotationsByAttachment.set(row.parentItemID, list)
    }
    // 把附件的注释汇总到顶层条目下（独立 PDF 附件在下面单独建条目）。
    const annotationsByParentItem = new Map<number, ZoteroImportedAnnotation[]>()
    for (const [attachmentItemID, list] of annotationsByAttachment) {
      const parentItemID = attachmentParentByItem.get(attachmentItemID)
      if (parentItemID == null) continue
      const existing = annotationsByParentItem.get(parentItemID) ?? []
      existing.push(...list)
      annotationsByParentItem.set(parentItemID, existing)
    }

    const itemRows = db.prepare(`
      SELECT i.itemID, i.key, i.itemTypeID, i.dateAdded
      FROM items i
      JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
      WHERE it.typeName NOT IN ('attachment', 'note', 'annotation')
      ORDER BY i.dateAdded DESC
    `).all() as Array<{ itemID: number; key: string; itemTypeID: number; dateAdded: string }>

    const items: ZoteroImportedItem[] = itemRows.map((row) => {
      const f = fieldsByItem.get(row.itemID) ?? {}
      const journal = stripInlineHtml(
        f.publicationtitle ||
          f.proceedingstitle ||
          f.journalabbreviation ||
          f.websitetitle ||
          f.booktitle ||
          f.publisher ||
          ''
      )
      const journalAbbreviation = stripInlineHtml(f.journalabbreviation || '')
      const publisher = stripInlineHtml(
        f.publisher || f.university || f.institution || f.school || f.company || ''
      )
      return {
        key: row.key,
        itemType: typeName.get(row.itemTypeID) ?? 'document',
        title: stripInlineHtml(f.title || f.casename || '') || '(无标题)',
        authors: authorsByItem.get(row.itemID) ?? [],
        year: parseYear(f.date) || (f.year ? String(f.year).slice(0, 4) : ''),
        journal,
        journalAbbreviation,
        doi: f.doi || '',
        isbn: f.isbn || '',
        issn: f.issn || '',
        abstract: f.abstractnote || '',
        volume: f.volume || '',
        issue: f.issue || '',
        pages: f.pages || '',
        publisher,
        url: f.url || '',
        language: f.language || '',
        tags: tagsByItem.get(row.itemID) ?? [],
        collections: collectionsByItem.get(row.itemID) ?? [],
        attachmentPaths: attachmentsByParent.get(row.itemID) ?? [],
        notes: notesByParent.get(row.itemID) ?? [],
        annotations: annotationsByParentItem.get(row.itemID) ?? [],
        dateAdded: row.dateAdded || undefined
      }
    })

    // 独立 PDF 附件（Zotero 里没有父条目的 PDF）：作为一条文献导入，并带上它的注释与子笔记。
    const standaloneItems: ZoteroImportedItem[] = standalonePdfAttachments.map((attachment) => {
      const fileName = attachment.file.split(/[\\/]/).pop() || 'PDF'
      return {
        key: attachment.key,
        itemType: 'attachment',
        title: fileName.replace(/\.pdf$/i, '') || '(无标题)',
        authors: [],
        year: '',
        journal: '',
        doi: '',
        isbn: '',
        issn: '',
        abstract: '',
        volume: '',
        issue: '',
        pages: '',
        publisher: '',
        url: '',
        language: '',
        tags: tagsByItem.get(attachment.itemID) ?? [],
        collections: collectionsByItem.get(attachment.itemID) ?? [],
        attachmentPaths: [attachment.file],
        notes: notesByParent.get(attachment.itemID) ?? [],
        annotations: annotationsByAttachment.get(attachment.itemID) ?? [],
        dateAdded: attachment.dateAdded || undefined
      }
    })

    db.close()
    return { ok: true, items: [...items, ...standaloneItems], databasePath: dbPath }
  } catch (error) {
    return {
      ok: false,
      items: [],
      databasePath: dbPath,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    for (const temp of [copyPath, ...sidecars]) {
      try {
        if (existsSync(temp)) unlinkSync(temp)
      } catch {
        /* 忽略临时文件清理失败 */
      }
    }
  }
}

export function registerZoteroImportHandlers(): void {
  ipcMain.handle('zotero:find', () => findZoteroDatabaseInfo())

  ipcMain.handle('zotero:choose', async () => {
    const result = await dialog.showOpenDialog({
      title: '选择 Zotero 数据库（zotero.sqlite）',
      buttonLabel: '读取',
      properties: ['openFile'],
      filters: [
        { name: 'Zotero 数据库', extensions: ['sqlite'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    })
    if (result.canceled || result.filePaths.length === 0) return { ok: false, path: '' }
    return { ok: true, path: result.filePaths[0] }
  })

  ipcMain.handle('zotero:read', (_event, dbPath: string) => readDatabase(dbPath))

  // 读取 Zotero 附件文件（本地存储或链接文件）：Zotero 附件原本在数据目录 / 用户链接目录，
  // 不在 Cite Weave 的 attachments 目录下，不能用 attachment:read（它只允许附件目录内路径）。
  ipcMain.handle('zotero:readAttachment', (_event, filePath: string) => {
    if (!filePath || typeof filePath !== 'string') throw new Error('Zotero 附件路径无效。')
    if (!existsSync(filePath)) throw new Error('Zotero 附件文件不存在。')
    const stat = statSync(filePath)
    if (!stat.isFile() || stat.size > 512 * 1024 * 1024) throw new Error('Zotero 附件文件无效或过大。')
    return new Uint8Array(readFileSync(filePath))
  })
}
