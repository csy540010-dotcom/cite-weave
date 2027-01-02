/**
 * 文献库二级文件管理栏的纯数据与筛选逻辑。
 * 不依赖 DOM / React，便于单独测试；分类与视图模式用 localStorage 持久化。
 */
import { clipSourceOf } from './clipSource'

export type LibraryViewKey =
  | { kind: 'all' }
  | { kind: 'recent' }
  | { kind: 'favorite' }
  | { kind: 'uncategorized' }
  | { kind: 'trash' }
  | { kind: 'collection'; name: string }
  /** 按标签筛选（文件管理栏切换标签视图后点击标签）。 */
  | { kind: 'tag'; name: string }

export type FileManagerRow = {
  id?: string
  collections?: string[]
  /** 条目标签（如 Zotero 标签）：与关键词分开保存。 */
  tags?: string[]
  /** 剪藏条目才有：原文链接与来源信息，用于来源标签识别（如公众号）。 */
  link?: string
  clipSite?: string
  source?: string
  isClip?: boolean
  identifierKind?: string
  keywords?: string[]
  trashedAt?: number
  reading?: { lastReadAt?: number }
}

/**
 * 条目的全部标签（含来源识别标签）：
 * 微信公众号文章即使没有手动标签，也自动识别出「公众号」标签，供标签视图展示与筛选。
 */
export function tagNamesOf(row: FileManagerRow): string[] {
  const out: string[] = []
  for (const raw of row.tags ?? []) {
    const name = String(raw ?? '').replace(/\s+/g, ' ').trim()
    if (!name) continue
    if (!out.some((item) => item.toLowerCase() === name.toLowerCase())) out.push(name)
  }
  if (row.isClip && clipSourceOf(row).tone === 'wechat') {
    if (!out.some((item) => item === '公众号' || item === '微信公众号')) out.push('公众号')
  }
  return out
}

/** 管理作用域：文献库、文章库与写作各用各的分类 / 视图配置，互不影响。 */
export type LibraryScope = 'library' | 'articles' | 'writing' | 'quicknotes'

const STORAGE_KEYS: Record<LibraryScope, { collections: string; tree: string; viewMode: string; favorites: string }> = {
  library: {
    collections: 'citeweave-collections',
    tree: 'citeweave-collection-tree',
    viewMode: 'citeweave-view-mode',
    favorites: 'citeweave-favorites'
  },
  articles: {
    collections: 'citeweave-article-collections',
    tree: 'citeweave-article-collection-tree',
    viewMode: 'citeweave-article-view-mode',
    favorites: 'citeweave-article-favorites'
  },
  writing: {
    collections: 'citeweave-writing-collections',
    tree: 'citeweave-writing-collection-tree',
    viewMode: 'citeweave-writing-view-mode',
    favorites: 'citeweave-writing-favorites'
  },
  quicknotes: {
    collections: 'citeweave-quicknotes-collections',
    tree: 'citeweave-quicknotes-collection-tree',
    viewMode: 'citeweave-quicknotes-view-mode',
    favorites: 'citeweave-quicknotes-favorites'
  }
}

/** 某个库的收藏表 / 分类等存储键（文章库独立，文献库保持原键）。 */
export function scopeStorageKey(scope: LibraryScope): (typeof STORAGE_KEYS)[LibraryScope] {
  return STORAGE_KEYS[scope]
}

export type CollectionNode = { parent?: string; order: number }
export type CollectionTree = Record<string, CollectionNode>

export function readCollectionTree(scope: LibraryScope = 'library'): CollectionTree {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEYS[scope].tree) || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: CollectionTree = {}
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!value || typeof value !== 'object') continue
      const node = value as Partial<CollectionNode>
      if (typeof node.order !== 'number') continue
      out[name] = {
        order: node.order,
        ...(typeof node.parent === 'string' && node.parent ? { parent: node.parent } : {})
      }
    }
    return out
  } catch {
    return {}
  }
}

export function writeCollectionTree(tree: CollectionTree, scope: LibraryScope = 'library'): void {
  localStorage.setItem(STORAGE_KEYS[scope].tree, JSON.stringify(tree))
  window.dispatchEvent(new CustomEvent('citeweave-collections-changed'))
}

/** 按 tree 的 parent/order 排列分类，未登记的分类排在后面（保持原顺序）。 */
export function orderCollections(names: string[], tree: CollectionTree): string[] {
  const known = names.filter((name) => tree[name])
  const unknown = names.filter((name) => !tree[name])
  const sorted = known.sort((a, b) => (tree[a].order ?? 0) - (tree[b].order ?? 0))
  return [...sorted, ...unknown]
}

/** 拖动分类：mode=child 成为 target 的子集，否则在 target 前/后换位。 */
export function moveCollection(
  names: string[],
  tree: CollectionTree,
  dragged: string,
  target: string,
  mode: 'before' | 'after' | 'child'
): { collections: string[]; tree: CollectionTree } {
  if (dragged === target || !names.includes(dragged) || !names.includes(target)) {
    return { collections: names, tree }
  }
  // 防止把父分类拖进自己的子树。
  let cursor: string | undefined = target
  const seen = new Set<string>()
  while (cursor && !seen.has(cursor)) {
    if (cursor === dragged) return { collections: names, tree }
    seen.add(cursor)
    cursor = tree[cursor]?.parent
  }
  const nextTree: CollectionTree = { ...tree }
  const siblings = names.filter(
    (name) => name !== dragged && (nextTree[name]?.parent ?? '') === (mode === 'child' ? target : nextTree[target]?.parent ?? '')
  )
  const index = siblings.indexOf(target)
  const order = mode === 'child' ? 0 : index < 0 ? siblings.length : mode === 'before' ? index : index + 1
  const orders = new Map<string, number>()
  siblings.forEach((name, i) => orders.set(name, i >= order ? i + 1 : i))
  nextTree[dragged] = {
    ...(mode === 'child' ? { parent: target } : nextTree[dragged]?.parent ? { parent: nextTree[dragged].parent } : {}),
    order
  }
  for (const [name, nextOrder] of orders) {
    nextTree[name] = { ...(nextTree[name] ?? {}), order: nextOrder }
  }
  return { collections: orderCollections(names, nextTree), tree: nextTree }
}
export type LibraryViewMode = 'list' | 'compact'

export function readCollections(scope: LibraryScope = 'library'): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS[scope].collections) || '[]')
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0)
      : []
  } catch {
    return []
  }
}

export function writeCollections(names: string[], scope: LibraryScope = 'library'): void {
  localStorage.setItem(STORAGE_KEYS[scope].collections, JSON.stringify(names))
  window.dispatchEvent(new CustomEvent('citeweave-collections-changed'))
}

export function readViewMode(scope: LibraryScope = 'library'): LibraryViewMode {
  return localStorage.getItem(STORAGE_KEYS[scope].viewMode) === 'compact' ? 'compact' : 'list'
}

export function writeViewMode(mode: LibraryViewMode, scope: LibraryScope = 'library'): void {
  localStorage.setItem(STORAGE_KEYS[scope].viewMode, mode)
}

/** 是否在回收站。 */
export const isTrashed = (row: FileManagerRow): boolean => typeof row.trashedAt === 'number'

/** 是否有真实阅读记录。 */
export const hasRead = (row: FileManagerRow): boolean =>
  !isTrashed(row) && (row.reading?.lastReadAt ?? 0) > 0

/** 是否未分类（没有任何分类，且不在回收站）。 */
export const isUncategorized = (row: FileManagerRow): boolean =>
  !isTrashed(row) && (row.collections?.length ?? 0) === 0

/** 按文件管理栏视图筛选记录。回收站单列，其余视图都排除回收站条目；收藏视图按收藏表筛选。 */
export function filterRecordsForView<T extends FileManagerRow>(
  rows: T[],
  view: LibraryViewKey,
  favorites: Record<string, boolean> = {}
): T[] {
  if (view.kind === 'trash') return rows.filter(isTrashed)
  const alive = rows.filter((row) => !isTrashed(row))
  switch (view.kind) {
    case 'recent':
      return alive.filter(hasRead)
    case 'favorite':
      return alive.filter((row) => Boolean(row.id && favorites[row.id]))
    case 'uncategorized':
      return alive.filter(isUncategorized)
    case 'collection':
      return alive.filter((row) => (row.collections ?? []).includes(view.name))
    case 'tag': {
      const needle = view.name.trim().toLowerCase()
      return alive.filter((row) => tagNamesOf(row).some((tag) => tag.toLowerCase() === needle))
    }
    case 'all':
    default:
      return alive
  }
}

/** 统计各视图条目数，供文件管理栏显示。 */
export function countForView<T extends FileManagerRow>(
  rows: T[],
  collections: string[],
  favorites: Record<string, boolean> = {}
): Record<string, number> {
  const counts: Record<string, number> = {
    all: 0,
    recent: 0,
    favorite: 0,
    uncategorized: 0,
    trash: 0
  }
  for (const row of rows) {
    if (isTrashed(row)) {
      counts.trash += 1
      continue
    }
    counts.all += 1
    if (hasRead(row)) counts.recent += 1
    if (row.id && favorites[row.id]) counts.favorite += 1
    if (isUncategorized(row)) counts.uncategorized += 1
  }
  for (const name of collections) {
    counts[`collection:${name}`] = rows.filter(
      (row) => !isTrashed(row) && (row.collections ?? []).includes(name)
    ).length
  }
  return counts
}

export type TagSummary = { name: string; count: number }

/**
 * 汇总未进回收站文献的标签及出现次数（同名标签不分大小写去重）。
 * 供文件管理栏「标签视图」按 Zotero 风格列出标签：常用标签在前，同次数按名称排序。
 */
export function collectTagSummary<T extends FileManagerRow>(rows: T[]): TagSummary[] {
  const byKey = new Map<string, TagSummary>()
  for (const row of rows) {
    if (isTrashed(row)) continue
    const seen = new Set<string>()
    for (const name of tagNamesOf(row)) {
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const existing = byKey.get(key)
      if (existing) existing.count += 1
      else byKey.set(key, { name, count: 1 })
    }
  }
  return [...byKey.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-CN')
  )
}

/** 生成一个不与现有分类冲突的新分类名。 */
export function nextCollectionName(existing: string[]): string {
  const base = '新建分类'
  if (!existing.includes(base)) return base
  let index = 2
  while (existing.includes(`${base} ${index}`)) index += 1
  return `${base} ${index}`
}
