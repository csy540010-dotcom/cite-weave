/**
 * 「随记」工作区状态（与文献库 / 文章库 / 写作共用同一套文件管理模型）：
 * - 左侧文件管理栏：我的随记根节点、分类（文件夹）、标签、收藏、回收站、搜索、退出；
 * - 主区列表按当前视图筛选，分类 / 收藏 / 视图配置独立持久化在 localStorage；
 * - 随记数据本身仍由 quickNotes.ts 管理，浮窗与阅读器侧栏写入后实时同步。
 */
import { useEffect, useMemo, useState } from 'react'
import {
  filterRecordsForView,
  moveCollection,
  readCollectionTree,
  readCollections,
  writeCollectionTree,
  writeCollections,
  type CollectionTree,
  type LibraryViewKey
} from '../library/fileManager'
import { loadQuickNotes, subscribeQuickNotes, updateQuickNote, type QuickNote } from './quickNotes'

const FAVORITES_KEY = 'citeweave-quicknotes-favorites'

function readFavorites(): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, boolean> = {}
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (value) out[id] = true
    }
    return out
  } catch {
    return {}
  }
}

function writeFavorites(next: Record<string, boolean>): void {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(next))
  } catch {
    /* ignore */
  }
}

export function useQuickNotesWorkspace() {
  const [notes, setNotes] = useState<QuickNote[]>(() => loadQuickNotes())
  const [view, setView] = useState<LibraryViewKey>({ kind: 'all' })
  const [collections, setCollections] = useState<string[]>(() => readCollections('quicknotes'))
  const [collectionTree, setCollectionTree] = useState<CollectionTree>(() => readCollectionTree('quicknotes'))
  const [favorites, setFavorites] = useState<Record<string, boolean>>(() => readFavorites())

  useEffect(() => subscribeQuickNotes(() => setNotes(loadQuickNotes())), [])
  useEffect(() => {
    writeCollections(collections, 'quicknotes')
  }, [collections])
  useEffect(() => {
    writeCollectionTree(collectionTree, 'quicknotes')
  }, [collectionTree])
  useEffect(() => {
    writeFavorites(favorites)
  }, [favorites])

  const visibleNotes = useMemo(
    () => filterRecordsForView(notes, view, favorites),
    [notes, view, favorites]
  )

  const toggleFavorite = (id: string): void => {
    setFavorites((prev) => {
      const next = { ...prev }
      if (next[id]) delete next[id]
      else next[id] = true
      return next
    })
  }

  const assignCollection = (ids: string[], name: string | null): void => {
    const set = new Set(ids)
    for (const note of notes) {
      if (!set.has(note.id)) continue
      const current = note.collections ?? []
      const next = name === null ? [] : current.includes(name) ? current : [...current, name]
      updateQuickNote(note.id, { collections: next })
    }
  }

  /** 拖到左侧回收站：批量移入回收站。 */
  const trashNotes = (ids: string[]): void => {
    if (ids.length === 0) return
    const now = Date.now()
    for (const id of ids) updateQuickNote(id, { trashedAt: now })
  }

  const createCollection = (name: string): void => {
    setCollections((prev) => (prev.includes(name) ? prev : [...prev, name]))
  }

  const renameCollection = (oldName: string, newName: string): void => {
    setCollections((prev) => prev.map((item) => (item === oldName ? newName : item)))
    for (const note of notes) {
      const current = note.collections ?? []
      if (!current.includes(oldName)) continue
      updateQuickNote(note.id, {
        collections: current.map((item) => (item === oldName ? newName : item))
      })
    }
    setView((prev) =>
      prev.kind === 'collection' && prev.name === oldName ? { kind: 'collection', name: newName } : prev
    )
    setCollectionTree((prev) => {
      if (!prev[oldName]) return prev
      const next: CollectionTree = {}
      for (const [key, value] of Object.entries(prev)) {
        const nextKey = key === oldName ? newName : key
        next[nextKey] = {
          ...value,
          ...(value.parent === oldName ? { parent: newName } : {})
        }
      }
      return next
    })
  }

  const deleteCollection = (name: string): void => {
    setCollections((prev) => prev.filter((item) => item !== name))
    for (const note of notes) {
      const current = note.collections ?? []
      if (!current.includes(name)) continue
      updateQuickNote(note.id, { collections: current.filter((item) => item !== name) })
    }
    setView((prev) => (prev.kind === 'collection' && prev.name === name ? { kind: 'all' } : prev))
    setCollectionTree((prev) => {
      if (!prev[name]) return prev
      const next: CollectionTree = {}
      for (const [key, value] of Object.entries(prev)) {
        if (key === name) continue
        next[key] = {
          ...value,
          ...(value.parent === name ? { parent: undefined } : {})
        } as CollectionTree[string]
      }
      return next
    })
  }

  const reorderCollection = (dragged: string, target: string, mode: 'before' | 'after' | 'child'): void => {
    const result = moveCollection(collections, collectionTree, dragged, target, mode)
    if (result.collections === collections) return
    setCollections(result.collections)
    setCollectionTree(result.tree)
  }

  return {
    notes,
    visibleNotes,
    view,
    setView,
    collections,
    collectionTree,
    favorites,
    toggleFavorite,
    assignCollection,
    trashNotes,
    createCollection,
    renameCollection,
    deleteCollection,
    reorderCollection
  }
}

export type QuickNotesWorkspaceApi = ReturnType<typeof useQuickNotesWorkspace>
