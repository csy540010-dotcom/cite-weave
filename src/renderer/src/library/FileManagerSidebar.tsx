import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import { LIBRARY_ROWS_MIME } from './LibraryView'
import {
  collectTagSummary,
  countForView,
  nextCollectionName,
  type CollectionTree,
  type FileManagerRow,
  type LibraryViewKey
} from './fileManager'
import './fileManager.css'

type Props = {
  collapsed?: boolean
  records: FileManagerRow[]
  view: LibraryViewKey
  collections: string[]
  collectionTree?: CollectionTree
  onSelectView: (view: LibraryViewKey) => void
  onCreateCollection: (name: string) => void
  onRenameCollection: (oldName: string, newName: string) => void
  onDeleteCollection: (name: string) => void
  /** 分类拖动换位/成为子集。 */
  onReorderCollection?: (dragged: string, target: string, mode: 'before' | 'after' | 'child') => void
  /** 文献行拖到分类项上：ids 为被拖的一条或多条文献。 */
  onDropRecords?: (ids: string[], name: string) => void
  /** 文献行拖到根节点（我的文库 / 我的随记）上：移出分类。 */
  onDropRecordsRoot?: (ids: string[]) => void
  /** 文献行拖到回收站上：传入自定义 MIME 拖拽的 ids。 */
  onDropTrash?: (ids: string[]) => void
  /** 该库的收藏表（id -> 是否收藏），收藏视图按它筛选与计数。 */
  favorites?: Record<string, boolean>
  /** 根节点名称（默认 我的文库；写作页为 我的论文）。 */
  rootLabel?: string
  /** 是否在快捷视图显示「最近阅读」（写作页为 false）。 */
  showRecent?: boolean
  /** 是否在快捷视图显示「收藏」（随记页为 false）。 */
  showFavorites?: boolean
  /** 标签置顶状态的存储区分（文献库 / 文章库 / 写作 / 随记各存各的）。 */
  tagStorageKey?: string
  onExit: () => void
}

function FmIcon({ name }: { name: 'folder' | 'folderPlus' | 'search' | 'clock' | 'layers' | 'trash' | 'exit' | 'chevron' | 'books' | 'tag' | 'star' }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  switch (name) {
    case 'folderPlus':
      return <svg {...common}><path d="M3 6h6l2 2h10v11H3z" /><path d="M12 11v5M9.5 13.5h5" /></svg>
    case 'search':
      return <svg {...common}><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
    case 'clock':
      return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
    case 'layers':
      return <svg {...common}><path d="m12 3 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /></svg>
    case 'trash':
      return <svg {...common}><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></svg>
    case 'exit':
      return <svg {...common}><path d="M14 4h5v16h-5" /><path d="M10 8l-4 4 4 4M6 12h9" /></svg>
    case 'chevron':
      return <svg {...common} width={12} height={12}><path d="m6 9 6 6 6-6" /></svg>
    case 'books':
      return <svg {...common}><path d="M4 5h5v14H4zM10 6h5v13h-5zM16 8h4v11h-4z" /><path d="M4 19h16" /></svg>
    case 'star':
      return (
        <svg {...common}>
          <path d="m12 3.6 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8z" />
        </svg>
      )
    case 'tag':
      return (
        <svg {...common}>
          <path d="M3.5 11.2V4a.5.5 0 0 1 .5-.5h7.2l9 9a1 1 0 0 1 0 1.4l-6.8 6.8a1 1 0 0 1-1.4 0z" />
          <circle cx="7.6" cy="7.6" r="1.3" fill="currentColor" stroke="none" />
        </svg>
      )
    case 'folder':
    default:
      return <svg {...common}><path d="M3 6h6l2 2h10v11H3z" /></svg>
  }
}

export default function FileManagerSidebar({
  collapsed = false,
  records,
  view,
  collections,
  collectionTree,
  onSelectView,
  onCreateCollection,
  onRenameCollection,
  onDeleteCollection,
  onReorderCollection,
  onDropRecords,
  onDropRecordsRoot,
  onDropTrash,
  favorites = {},
  rootLabel = '我的文献',
  showRecent = true,
  showFavorites = true,
  tagStorageKey = 'library',
  onExit
}: Props) {
  const [query, setQuery] = useState('')
  /** 侧栏栏目：默认文件夹（分类树），可切换到 Zotero 风格的标签视图（标签分类 + 标签搜索）。 */
  const [sideMode, setSideMode] = useState<'folders' | 'tags'>('folders')
  /** 置顶标签（按小写名保存，置顶顺序在前）；点击标签图标切换。 */
  const tagPinKey = `citeweave-pinned-tags-${tagStorageKey}`
  const [pinnedTags, setPinnedTags] = useState<string[]>(() => {
    try {
      const parsed: unknown = JSON.parse(localStorage.getItem(tagPinKey) || '[]')
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    } catch {
      return []
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(tagPinKey, JSON.stringify(pinnedTags))
    } catch {
      /* 本地存储不可用时仅本次会话生效 */
    }
  }, [pinnedTags, tagPinKey])
  const toggleTagPin = (name: string): void => {
    const key = name.toLowerCase()
    setPinnedTags((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [key, ...prev]))
  }
  const [libraryOpen, setLibraryOpen] = useState(true)
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState('')
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const createInputRef = useRef<HTMLInputElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [dropMode, setDropMode] = useState<'before' | 'after' | 'child'>('child')
  const [trashOver, setTrashOver] = useState(false)
  const [rootOver, setRootOver] = useState(false)
  const [draggingCollection, setDraggingCollection] = useState<string | null>(null)
  const tree = collectionTree ?? {}

  /** 读取文献行拖拽携带的 id 列表：自定义 MIME 优先，text/plain 兜底。 */
  const readDragIds = (event: ReactDragEvent): string[] => {
    const raw = event.dataTransfer.getData(LIBRARY_ROWS_MIME)
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw)
        if (Array.isArray(parsed) && parsed.every((id) => typeof id === 'string')) {
          return parsed as string[]
        }
      } catch {
        // 不是本应用写入的数据，继续走 text/plain 兜底。
      }
    }
    return event.dataTransfer
      .getData('text/plain')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean)
  }

  const counts = useMemo(
    () => countForView(records, collections, favorites),
    [records, collections, favorites]
  )

  useEffect(() => {
    if (creating) createInputRef.current?.focus()
  }, [creating])
  useEffect(() => {
    if (renaming) renameInputRef.current?.select()
  }, [renaming])

  const commitCreate = () => {
    const name = draft.trim()
    if (name) {
      onCreateCollection(collections.includes(name) ? nextCollectionName(collections) : name)
    }
    setDraft('')
    setCreating(false)
  }

  const commitRename = () => {
    if (!renaming) return
    const name = renameDraft.trim()
    if (name && name !== renaming) {
      onRenameCollection(renaming, collections.includes(name) ? renaming : name)
    }
    setRenaming(null)
    setRenameDraft('')
  }

  // 标签视图只列出未进回收站文献的标签；数量为包含该标签的文献数。
  const tagSummary = useMemo(() => collectTagSummary(records), [records])
  const filteredTags = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    const pinIndex = new Map(pinnedTags.map((name, index) => [name, index]))
    return tagSummary
      .filter((tag) => tag.name.toLowerCase().includes(keyword))
      .sort((a, b) => {
        const pa = pinIndex.get(a.name.toLowerCase())
        const pb = pinIndex.get(b.name.toLowerCase())
        if (pa !== undefined && pb !== undefined) return pa - pb
        if (pa !== undefined) return -1
        if (pb !== undefined) return 1
        return 0
      })
  }, [tagSummary, query, pinnedTags])
  const filteredCollections = collections.filter((name) =>
    name.toLowerCase().includes(query.trim().toLowerCase())
  )

  const toggleSideMode = () => {
    const next = sideMode === 'folders' ? 'tags' : 'folders'
    setSideMode(next)
    setQuery('')
    // 从标签视图切回文件夹时，若列表仍按某个标签筛选，回到全部文献避免「看不见当前筛选」。
    if (next === 'folders' && view.kind === 'tag') onSelectView({ kind: 'all' })
  }

  return (
    <div className={`file-manager ${collapsed ? 'is-collapsed' : ''}`}>
      {/* 顶部工具条：新建分类（或标签视图徽标）+ 搜索 + 文件夹/标签视图切换 */}
      <div className="fm-toolbar">
        {sideMode === 'folders' ? (
          <button
            type="button"
            className="fm-tool-button"
            title="新建分类"
            aria-label="新建分类"
            onClick={() => { setLibraryOpen(true); setCreating(true); setDraft(nextCollectionName(collections)) }}
          >
            <FmIcon name="folderPlus" />
          </button>
        ) : (
          <span className="fm-tool-badge" title="标签视图：按标签筛选文献" aria-hidden="true">
            <FmIcon name="tag" />
          </span>
        )}
        <label className="fm-search">
          <FmIcon name="search" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={sideMode === 'tags' ? '搜索标签' : '搜索分类'}
            aria-label={sideMode === 'tags' ? '搜索标签' : '搜索分类'}
          />
        </label>
        <button
          type="button"
          className={`fm-tool-button fm-side-toggle ${sideMode === 'tags' ? 'is-active' : ''}`}
          title={sideMode === 'tags' ? '切回文件夹视图' : '切换到标签视图'}
          aria-label={sideMode === 'tags' ? '切回文件夹视图' : '切换到标签视图'}
          aria-pressed={sideMode === 'tags'}
          onClick={toggleSideMode}
        >
          <FmIcon name={sideMode === 'tags' ? 'folder' : 'tag'} />
        </button>
      </div>

      <div className="fm-tree">
        {sideMode === 'folders' ? (
        <>
        <div className="fm-root">
          <div
            className={`fm-root-row ${view.kind === 'all' ? 'active' : ''} ${rootOver ? 'is-drop' : ''}`}
            data-fm-drop-root=""
            onDragOver={
              onDropRecordsRoot
                ? (event) => {
                    event.preventDefault()
                    event.dataTransfer.dropEffect = 'move'
                    if (!rootOver) setRootOver(true)
                  }
                : undefined
            }
            onDragLeave={
              onDropRecordsRoot
                ? (event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setRootOver(false)
                  }
                : undefined
            }
            onDrop={
              onDropRecordsRoot
                ? (event) => {
                    event.preventDefault()
                    setRootOver(false)
                    const ids = readDragIds(event)
                    if (ids.length > 0) onDropRecordsRoot(ids)
                  }
                : undefined
            }
          >
            <button
              type="button"
              className="fm-caret-button"
              title={libraryOpen ? '收起分类' : '展开分类'}
              aria-label={libraryOpen ? '收起分类' : '展开分类'}
              aria-expanded={libraryOpen}
              onClick={() => setLibraryOpen((value) => !value)}
            >
              <span className={`fm-caret ${libraryOpen ? 'open' : ''}`}><FmIcon name="chevron" /></span>
            </button>
            <button
              type="button"
              className="fm-root-main"
              title={`${rootLabel}（全部条目）`}
              onClick={() => onSelectView({ kind: 'all' })}
            >
              <span className="fm-root-icon"><FmIcon name="books" /></span>
              <span className="fm-root-label">{rootLabel}</span>
              <span className="fm-count">{counts.all}</span>
            </button>
          </div>
        </div>

        {libraryOpen && (
          <div className="fm-children">
            {filteredCollections.map((name) => {
              const active = view.kind === 'collection' && view.name === name
              const depth = Math.min(4, (() => {
                let d = 0
                let parent = tree[name]?.parent
                const seen = new Set<string>()
                while (parent && !seen.has(parent) && d < 4) {
                  seen.add(parent)
                  d += 1
                  parent = tree[parent]?.parent
                }
                return d
              })())
              return (
                <div
                  key={name}
                  className={`fm-item fm-collection ${active ? 'active' : ''} ${
                    dropTarget === name ? `drop-target drop-${dropMode}` : ''
                  } ${draggingCollection === name ? 'dragging' : ''}`}
                  style={{ paddingLeft: 10 + depth * 12 }}
                  data-fm-drop-collection={name}
                  draggable={renaming !== name}
                  onDragStart={(event) => {
                    if (renaming === name) return
                    event.stopPropagation()
                    setDraggingCollection(name)
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData('application/x-citeweave-collection', name)
                    event.dataTransfer.setData('text/plain', name)
                  }}
                  onDragEnd={() => setDraggingCollection(null)}
                  onDoubleClick={() => { setRenaming(name); setRenameDraft(name) }}
                  onDragOver={(event) => {
                    const isCollection = event.dataTransfer.types.includes('application/x-citeweave-collection')
                    if (isCollection && onReorderCollection && draggingCollection && draggingCollection !== name) {
                      const rect = event.currentTarget.getBoundingClientRect()
                      const ratio = (event.clientY - rect.top) / Math.max(1, rect.height)
                      const mode = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'child'
                      event.preventDefault()
                      event.stopPropagation()
                      event.dataTransfer.dropEffect = 'move'
                      setDropTarget(name)
                      setDropMode(mode)
                      return
                    }
                    event.preventDefault()
                    // 与被拖行声明的 effectAllowed（move / copyMove）保持一致，否则 drop 会被浏览器拒绝。
                    event.dataTransfer.dropEffect = 'move'
                    if (dropTarget !== name) setDropTarget(name)
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      setDropTarget((current) => (current === name ? null : current))
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    const dragged = event.dataTransfer.getData('application/x-citeweave-collection')
                    if (dragged && onReorderCollection && dragged !== name) {
                      const rect = event.currentTarget.getBoundingClientRect()
                      const ratio = (event.clientY - rect.top) / Math.max(1, rect.height)
                      const mode = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'child'
                      setDropTarget(null)
                      setDraggingCollection(null)
                      onReorderCollection(dragged, name, mode)
                      return
                    }
                    setDropTarget(null)
                    const ids = readDragIds(event)
                    if (ids.length) onDropRecords?.(ids, name)
                  }}
                >
                  {renaming === name ? (
                    <input
                      ref={renameInputRef}
                      className="fm-rename-input"
                      value={renameDraft}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') commitRename()
                        if (event.key === 'Escape') setRenaming(null)
                      }}
                      onPointerDown={(event) => event.stopPropagation()}
                    />
                  ) : (
                    <button
                      type="button"
                      className="fm-item-main"
                      onClick={() => onSelectView({ kind: 'collection', name })}
                      title={`${name}（双击重命名）`}
                    >
                      <span className="fm-item-icon"><FmIcon name="folder" /></span>
                      <span className="fm-item-label">{name}</span>
                      <span className="fm-count">{counts[`collection:${name}`] ?? 0}</span>
                    </button>
                  )}
                  {renaming !== name && (
                    <button
                      type="button"
                      className="fm-collection-remove"
                      title="删除分类（不会删除条目）"
                      aria-label={`删除分类 ${name}`}
                      onClick={() => onDeleteCollection(name)}
                    >×</button>
                  )}
                </div>
              )
            })}
            {creating && (
              <div className="fm-item fm-collection">
                <input
                  ref={createInputRef}
                  className="fm-rename-input"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={commitCreate}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') commitCreate()
                    if (event.key === 'Escape') { setDraft(''); setCreating(false) }
                  }}
                />
              </div>
            )}
            {!creating && filteredCollections.length === 0 && (
              <div className="fm-empty">{query.trim() ? '没有匹配的分类' : '暂无分类'}</div>
            )}
          </div>
        )}
        </>
        ) : (
          <div className="fm-tag-panel">
            <div className="fm-tag-head">
              <span className="fm-tag-head-title">
                <FmIcon name="tag" />
                <span>标签</span>
              </span>
              <span className="fm-tag-head-count">{tagSummary.length}</span>
            </div>
            {filteredTags.length === 0 ? (
              <div className="fm-empty">
                {query.trim() ? '没有匹配的标签' : '暂无标签（从 Zotero 导入后，条目标签会显示在这里）'}
              </div>
            ) : (
              <div className="fm-tag-list">
                {filteredTags.map((tag) => {
                  const active =
                    view.kind === 'tag' && view.name.trim().toLowerCase() === tag.name.toLowerCase()
                  const pinned = pinnedTags.includes(tag.name.toLowerCase())
                  return (
                    <div
                      key={tag.name}
                      className={`fm-item fm-tag-item ${active ? 'active' : ''}${
                        pinned ? ' is-pinned' : ''
                      }`}
                      data-fm-tag={tag.name}
                    >
                      <button
                        type="button"
                        className={`fm-tag-pin${pinned ? ' is-pinned' : ''}`}
                        data-fm-tag-pin={tag.name}
                        title={pinned ? `取消置顶标签「${tag.name}」` : `置顶标签「${tag.name}」`}
                        aria-label={pinned ? `取消置顶标签 ${tag.name}` : `置顶标签 ${tag.name}`}
                        aria-pressed={pinned}
                        onClick={(event) => {
                          event.stopPropagation()
                          toggleTagPin(tag.name)
                        }}
                      >
                        <FmIcon name="tag" />
                      </button>
                      <button
                        type="button"
                        className="fm-tag-main"
                        title={
                          active
                            ? `取消按标签「${tag.name}」筛选`
                            : `只看带标签「${tag.name}」的条目（${tag.count} 条）`
                        }
                        aria-pressed={active}
                        onClick={() => onSelectView(active ? { kind: 'all' } : { kind: 'tag', name: tag.name })}
                      >
                        <span className="fm-item-label">{tag.name}</span>
                        <span className="fm-count">{tag.count}</span>
                      </button>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 非文件夹视图：与分类树分开，固定在侧栏底部 */}
      <div className="fm-utility" aria-label="快捷视图">
        {showFavorites && (
          <button
            type="button"
            className={`fm-item ${view.kind === 'favorite' ? 'active' : ''}`}
            title="收藏"
            onClick={() => onSelectView({ kind: 'favorite' })}
          >
            <span className="fm-item-icon"><FmIcon name="star" /></span>
            <span className="fm-item-label">收藏</span>
            <span className="fm-count">{counts.favorite ?? 0}</span>
          </button>
        )}
        {showRecent && (
          <button
            type="button"
            className={`fm-item ${view.kind === 'recent' ? 'active' : ''}`}
            title="最近阅读"
            onClick={() => onSelectView({ kind: 'recent' })}
          >
            <span className="fm-item-icon"><FmIcon name="clock" /></span>
            <span className="fm-item-label">最近阅读</span>
            <span className="fm-count">{counts.recent}</span>
          </button>
        )}
        <button
          type="button"
          className={`fm-item ${view.kind === 'trash' ? 'active' : ''} ${trashOver ? 'is-drop' : ''}`}
          data-fm-drop-trash=""
          title="回收站"
          onClick={() => onSelectView({ kind: 'trash' })}
          onDragOver={(event) => {
            if (!onDropTrash) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            if (!trashOver) setTrashOver(true)
          }}
          onDragLeave={() => setTrashOver(false)}
          onDrop={(event) => {
            if (!onDropTrash) return
            event.preventDefault()
            setTrashOver(false)
            const ids = readDragIds(event)
            if (ids.length > 0) onDropTrash(ids)
          }}
        >
          <span className="fm-item-icon"><FmIcon name="trash" /></span>
          <span className="fm-item-label">回收站</span>
          <span className="fm-count">{counts.trash}</span>
        </button>
      </div>

      <div className="fm-footer">
        <button type="button" className="fm-exit" title="退出文件管理" onClick={onExit}>
          <FmIcon name="exit" />
          <span>退出文件管理</span>
        </button>
      </div>
    </div>
  )
}
