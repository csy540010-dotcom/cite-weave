/**
 * 写作工作区状态：论文列表、分类树、收藏、回收站视图与当前打开的编辑器。
 * 状态集中在 App 中（左侧文件管理栏与主区列表共用同一份数据）。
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
import {
  loadWritingPapers,
  makeWritingPaperId,
  readWritingFavorites,
  saveWritingPapers,
  writeWritingFavorites,
  type WritingPaper
} from './writingStore'
import type { WritingTemplate } from './writingTemplates'

export function useWritingWorkspace() {
  const [papers, setPapers] = useState<WritingPaper[]>(() => loadWritingPapers())
  const [view, setView] = useState<LibraryViewKey>({ kind: 'all' })
  const [collections, setCollections] = useState<string[]>(() => readCollections('writing'))
  const [collectionTree, setCollectionTree] = useState<CollectionTree>(() => readCollectionTree('writing'))
  const [favorites, setFavorites] = useState<Record<string, boolean>>(() => readWritingFavorites())
  /** 右侧浮层详情选中的论文。 */
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** 全屏写作编辑器打开的论文。 */
  const [editorId, setEditorId] = useState<string | null>(null)

  useEffect(() => {
    saveWritingPapers(papers)
  }, [papers])
  useEffect(() => {
    writeCollections(collections, 'writing')
  }, [collections])
  useEffect(() => {
    writeCollectionTree(collectionTree, 'writing')
  }, [collectionTree])
  useEffect(() => {
    writeWritingFavorites(favorites)
  }, [favorites])

  const visiblePapers = useMemo(
    () => filterRecordsForView(papers, view, favorites),
    [papers, view, favorites]
  )

  const selectedPaper = selectedId ? papers.find((paper) => paper.id === selectedId) ?? null : null
  const editorPaper = editorId ? papers.find((paper) => paper.id === editorId) ?? null : null

  const updatePaper = (id: string, patch: Partial<WritingPaper>): void => {
    const now = Date.now()
    setPapers((prev) =>
      prev.map((paper) =>
        paper.id === id ? { ...paper, ...patch, id: paper.id, updatedAt: now } : paper
      )
    )
  }

  const createPaper = (template?: WritingTemplate): WritingPaper => {
    const now = Date.now()
    const assigned = view.kind === 'collection' ? [view.name] : []
    const paper: WritingPaper = {
      id: makeWritingPaperId(),
      title: '',
      authors: '',
      affiliation: template?.affiliation || '',
      abstract: '',
      keywords: template ? [...template.keywords] : [],
      content: template?.content || '',
      outline: template?.outline ? JSON.parse(JSON.stringify(template.outline)) : [],
      ...(template
        ? {
            templateId: template.id,
            templateName: template.name,
            templateSections: JSON.parse(JSON.stringify(template.sections ?? []))
          }
        : {}),
      references: [],
      tags: [],
      collections: assigned,
      createdAt: now,
      updatedAt: now
    }
    setPapers((prev) => [paper, ...prev])
    if (view.kind === 'trash' || view.kind === 'favorite') setView({ kind: 'all' })
    setSelectedId(paper.id)
    setEditorId(paper.id)
    return paper
  }

  const openEditor = (paper: WritingPaper): void => {
    if (paper.trashedAt) return
    setSelectedId(paper.id)
    setEditorId(paper.id)
  }

  const closeEditor = (): void => setEditorId(null)

  const trashPapers = (ids: string[]): void => {
    const set = new Set(ids)
    const now = Date.now()
    setPapers((prev) =>
      prev.map((paper) => (set.has(paper.id) ? { ...paper, trashedAt: now } : paper))
    )
    if (view.kind === 'trash') setView({ kind: 'all' })
    setSelectedId((current) => (current && set.has(current) ? null : current))
  }

  const restorePapers = (ids: string[]): void => {
    const set = new Set(ids)
    setPapers((prev) =>
      prev.map((paper) => (set.has(paper.id) ? { ...paper, trashedAt: undefined } : paper))
    )
  }

  const purgePapers = (ids: string[]): void => {
    const set = new Set(ids)
    setPapers((prev) => prev.filter((paper) => !set.has(paper.id)))
    setFavorites((prev) => {
      if (!ids.some((id) => prev[id])) return prev
      const next = { ...prev }
      for (const id of ids) delete next[id]
      return next
    })
    setSelectedId((current) => (current && set.has(current) ? null : current))
  }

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
    setPapers((prev) =>
      prev.map((paper) => {
        if (!set.has(paper.id)) return paper
        const current = paper.collections ?? []
        const next = name === null ? [] : current.includes(name) ? current : [...current, name]
        return { ...paper, collections: next }
      })
    )
  }

  const createCollection = (name: string): void => {
    setCollections((prev) => (prev.includes(name) ? prev : [...prev, name]))
  }

  const renameCollection = (oldName: string, newName: string): void => {
    setCollections((prev) => prev.map((item) => (item === oldName ? newName : item)))
    setPapers((prev) =>
      prev.map((paper) =>
        (paper.collections ?? []).includes(oldName)
          ? {
              ...paper,
              collections: (paper.collections ?? []).map((item) => (item === oldName ? newName : item))
            }
          : paper
      )
    )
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
    setPapers((prev) =>
      prev.map((paper) =>
        (paper.collections ?? []).includes(name)
          ? { ...paper, collections: (paper.collections ?? []).filter((item) => item !== name) }
          : paper
      )
    )
    setView((prev) => (prev.kind === 'collection' && prev.name === name ? { kind: 'all' } : prev))
    setCollectionTree((prev) => {
      if (!prev[name]) return prev
      const next: CollectionTree = {}
      for (const [key, value] of Object.entries(prev)) {
        if (key === name) continue
        next[key] = { ...value, ...(value.parent === name ? { parent: undefined } : {}) } as CollectionTree[string]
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
    papers,
    visiblePapers,
    view,
    setView,
    collections,
    collectionTree,
    favorites,
    selectedId,
    setSelectedId,
    selectedPaper,
    editorId,
    editorPaper,
    updatePaper,
    createPaper,
    openEditor,
    closeEditor,
    trashPapers,
    restorePapers,
    purgePapers,
    toggleFavorite,
    assignCollection,
    createCollection,
    renameCollection,
    deleteCollection,
    reorderCollection
  }
}

export type WritingWorkspaceApi = ReturnType<typeof useWritingWorkspace>
