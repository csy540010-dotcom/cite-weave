import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import MenuSelect, { type MenuSelectOption } from '../components/MenuSelect'
import {
  HEAT_COLORS,
  buildHeatView,
  formatDurationShort,
  formatReadingDuration,
  type HeatColorName,
  type ReadingStats
} from '../reading/readingStats'
import {
  TITLE_LANGUAGE_OPTIONS,
  isDegradedTranslation,
  resolveDisplayTitle,
  translationCacheKey,
  type TitleLanguage
} from '../reading/translation'
import type { CitationMetric } from './libraryTypes'
import { clipSourceOf } from './clipSource'
import {
  LIBRARY_COLUMN_DEF_MAP,
  defaultLibraryColumnsPrefs,
  readLibraryColumnsPrefs,
  writeLibraryColumnsPrefs,
  type LibraryColumnKey,
  type LibraryColumnsPrefs
} from './libraryColumns'
import {
  STORE_UPDATED_EVENT,
  readLinkStore,
  readMetricsStore,
  resolveJif,
  type RecordJif
} from '../journal/journalMetricsStore'
import {
  READER_NOTES_CHANGED_EVENT,
  listReaderNoteEntries,
  type ReaderNote
} from '../reading/readerNotes'
import {
  READER_ANNOTATIONS_CHANGED_EVENT,
  listAllReaderAnnotations,
  type ReaderAnnotation
} from '../reading/readerAnnotations'
import './library.css'

/** 文献库列表接收的记录：与 App 的 ImportRecord 结构一致（此处按使用字段声明） */
export type LibraryChineseCandidate = {
  source: string
  sourceLabel: string
  title: string
  authors: string[]
  journal?: string
  year?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  abstract?: string
  keywords?: string[]
  publisher?: string
  url?: string
  itemType?: string
  score: number
  exactTitle: boolean
  authorMatch: number
  yearMatch: boolean
}

type MetadataLayerValues = Partial<Record<string, string | string[]>>
type MetadataFieldEvidence = {
  value: string | string[]
  source: string
  layer: 'pdf' | 'ocr' | 'database' | 'user' | 'fallback'
  confidence: number
  verified: boolean
  status: 'resolved' | 'empty'
}
type MetadataLayers = {
  pdfMetadata: MetadataLayerValues
  ocrMetadata: MetadataLayerValues
  databaseMetadata: MetadataLayerValues
  userOverrides: MetadataLayerValues
  resolvedMetadata: MetadataLayerValues
  fieldEvidence: Record<string, MetadataFieldEvidence>
}

export type LibraryRecord = {
  id: string
  /** 手动拖动排序位次；未设置时按所选排序规则。 */
  order?: number
  /** 手动拖动归入的父条目 id（成为子集）。 */
  parentId?: string
  name: string
  extension: string
  size: number
  source: string
  createdAt: number
  reading?: ReadingStats
  titleLanguage?: TitleLanguage
  titleTranslations?: Record<string, string>
  fileAttachments?: Array<{
    id: string
    fileName: string
    path: string
    sha256: string
    size: number
    addedAt: number
    duplicate: boolean
    /** 译文附件标记（由全文翻译写入），用于预览区与普通 PDF 区分。 */
    kind?: 'pdf' | 'translation' | 'screenshot'
  }>
  metadata?: {
    title: string
    authors: string[]
    year: string
    journal: string
    doi: string
    issn?: string
    eissn?: string
    queriedAt?: string
    publisher?: string
    volume?: string
    issue?: string
    pages?: string
    abstract?: string
    abstractZh?: string
    /** 文章 AI 总结的富文本 HTML（笔记同款编辑器产出）；abstract 保留对应的 Markdown 文本供导出与检索。 */
    abstractHtml?: string
    keywords: string[]
    /** 标签（Zotero 条目标签等）：与关键词分开保存。 */
    tags?: string[]
    originalKeywords?: string[]
    databaseKeywords?: string[]
    aiKeywords?: string[]
    keywordTranslations?: Record<string, string>
    keywordSource?: string
    keywordGeneratedAt?: string
    citationMetrics?: CitationMetric[]
    textLayerQuality?: {
      status: 'good' | 'garbled' | 'empty'
      meaningfulChars: number
      garbledChars: number
      validChars: number
      ratio: number
      confidence: number
    } | null
    ocrStatus?: {
      stage: 'not-needed' | 'done' | 'failed' | 'skipped'
      confidence: number
    }
    fieldConfidences?: Record<
      string,
      { source: string; ocrConfidence: number; databaseVerified: boolean; status: 'ok' | 'low-confidence' | 'unresolved' }
    >
    metadataLayers?: MetadataLayers
    localParseStatus?: 'success' | 'partial' | 'failed'
    completeness?: number
    recognitionStatus?: {
      pdfText: 'success' | 'empty' | 'garbled' | 'failed'
      ocr: 'not-needed' | 'done' | 'failed' | 'skipped'
      localParse: 'success' | 'partial' | 'failed'
      databaseMatch: 'success' | 'failed' | 'skipped'
      completeness: number
    }
    originalTitle?: string
    databaseTitle?: string
    fieldSources?: Record<string, string>
    source?: string
    matchStatus?: string
    matched?: boolean
    confidence?: number
    textExtractionStatus?: string
    aiRecognized?: boolean
    chineseCandidates?: LibraryChineseCandidate[]
    chineseDiagnostics?: Array<{ source: string; ok: boolean; count: number; error?: string }>
  }
  doi?: string
  isbn?: string
  issn?: string
  publicationTitle?: string
  keywords?: string[]
  /** 标签（Zotero 条目标签等）：与关键词分开保存，可在文件管理栏按标签筛选。 */
  tags?: string[]
  itemType?: 'journalArticle' | 'book' | 'bookChapter' | 'other'
  /** 文献抓取条目细分类型（学位论文/会议论文等）。 */
  literatureItemType?: 'journalArticle' | 'conferencePaper' | 'thesis' | 'book' | 'bookChapter' | 'other'
  identifierKind?: 'pdf' | 'bibtex' | 'ris' | 'endnote' | 'doi' | 'isbn' | 'clip' | 'imported' | 'literature' | 'zotero'
  /** 抓取内容（网页 / 小红书）保存到文献库时的附加字段。 */
  link?: string
  isClip?: boolean
  clipSite?: string
  clipAuthor?: string
  clipPublishedAt?: string
  clipText?: string
  clipInterpretation?: string
  clipInterpretationHtml?: string
  clipImages?: Array<{
    id: string
    fileName: string
    path: string
    sha256: string
    size: number
    addedAt: number
    duplicate?: boolean
  }>
  /** 抓取时保存的整页快照（整篇文章页面长截图，类似 Zotero 网页快照）。 */
  clipSnapshot?: {
    id: string
    fileName: string
    path: string
    sha256: string
    size: number
    addedAt: number
    width: number
    height: number
  }
  /** 视频笔记的视频信息（不保存视频文件，正文为字幕文稿，摘要为 AI 整理）。 */
  clipVideo?: { durationSec?: number; width?: number; height?: number }
  duplicateOf?: string
  /** 二级文件管理栏：所属分类（可多分类）。 */
  collections?: string[]
  /** 二级文件管理栏：回收站软删除时间；有值表示在回收站。 */
  trashedAt?: number
  abstract?: string
  manualFields?: string[]
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  parseError?: string
}

type SortKey = 'title' | 'authors' | 'year' | 'journal' | 'createdAt' | 'type' | 'manual'
type SortDir = 'asc' | 'desc'

/** 文献行拖到左侧分类项时携带的 id 列表（自定义 MIME，text/plain 仅作兜底）。 */
export const LIBRARY_ROWS_MIME = 'application/x-citeweave-library-rows'

type Props = {
  records: LibraryRecord[]
  onUpdate: (id: string, patch: Partial<LibraryRecord>) => void
  /** 拖动条目换位/归入子集：ids 为被拖条目，targetId 为目标条目，mode 决定插入方式，visibleIds 为当前显示顺序。 */
  onReorderRecords?: (
    ids: string[],
    targetId: string,
    mode: 'before' | 'after' | 'child',
    visibleIds: string[]
  ) => void
  onDelete: (ids: string[], removeFiles?: boolean) => void
  onRestore?: (ids: string[]) => void
  onPurge?: (ids: string[]) => void
  onAssignCollection?: (ids: string[], name: string | null) => void
  /** 文献库右键「移到文章库」：把选中条目移入文章库管理。 */
  onMoveToArticles?: (ids: string[]) => void
  collections?: string[]
  isTrashView?: boolean
  onOpenReader: (record: LibraryRecord) => void
  onShowDetail: (record: LibraryRecord) => void
  /** 双击打开文章 / 视频笔记：进入全屏编辑视图（侧栏详情仅作概览）。 */
  onOpenClipEditor?: (record: LibraryRecord) => void
  onExport: (records: LibraryRecord[]) => void
  onRefreshCitations: (record: LibraryRecord) => void
  onTranslate: (
    text: string,
    langpair: string
  ) => Promise<{ translatedText: string; source?: string; degraded?: boolean }>
  onConfirmDuplicate: (record: LibraryRecord) => void
  onActiveChange?: (record: LibraryRecord | null) => void
  onOpenAttachment?: (record: LibraryRecord, ref: NonNullable<LibraryRecord['fileAttachments']>[number], page?: number) => void
  /** 点击条目下的笔记子集，进入全屏笔记编辑。 */
  onOpenNotes?: (record: LibraryRecord, docKey: string, noteId?: string) => void
  viewMode?: 'list' | 'compact'
  onViewModeChange?: (mode: 'list' | 'compact') => void
  rightSidebarOpen?: boolean
  onToggleRightSidebar?: () => void
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
  fileManagerMode?: boolean
  onFileManagerModeChange?: (next: boolean) => void
  /** 当前管理的是文献库还是文章库：文案、收藏表、类型筛选各自独立。 */
  scope?: 'library' | 'articles'
  /** 顶栏快捷按钮：跳转到导入 / 导出页面。 */
  onOpenImport?: () => void
  onOpenExport?: () => void
}

const FAVORITES_KEY = 'citeweave-favorites'
const ARTICLE_FAVORITES_KEY = 'citeweave-article-favorites'

function readFavorites(key: string = FAVORITES_KEY): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(key) || '{}')
  } catch {
    return {}
  }
}

function TypeIcon({ record }: { record: LibraryRecord }) {
  const kind = record.identifierKind
  if (kind === 'clip') {
    // 剪藏按来源站点区分角标：小红书「红」、哔哩哔哩「B」、抖音「D」、公众号「公」，其它保留「剪」。
    const source = clipSourceOf(record)
    return (
      <span
        className={`lib-type-icon lib-type-clip lib-type-src-${source.tone}`}
        title={`${source.label}（剪藏）`}
      >
        {source.mark}
      </span>
    )
  }
  const label =
    kind === 'bibtex' ? 'B' :
    kind === 'ris' ? 'R' :
    kind === 'endnote' ? 'E' :
    kind === 'doi' ? 'D' :
    kind === 'isbn' ? 'I' :
    kind === 'imported' ? '导' :
    kind === 'literature' ? '文' :
    kind === 'zotero' ? 'Z' : 'P'
  return <span className={`lib-type-icon lib-type-${kind ?? 'pdf'}`} title={typeLabel(kind)}>{label}</span>
}

function typeLabel(kind: LibraryRecord['identifierKind']): string {
  switch (kind) {
    case 'bibtex': return 'BibTeX'
    case 'ris': return 'RIS'
    case 'endnote': return 'EndNote'
    case 'doi': return 'DOI'
    case 'isbn': return 'ISBN'
    case 'clip': return '剪藏'
    case 'imported': return '本地导入'
    case 'literature': return '文献抓取'
    case 'zotero': return 'Zotero'
    default: return 'PDF'
  }
}

function formatDate(ts: number) {
  if (!ts) return '—'
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 列表内联引用次数：只显示真实成功获取过的数字（含失败后的缓存），无数据返回空 */
function citationInline(metrics: CitationMetric[] | undefined): Array<{ source: string; count: number }> {
  const result: Array<{ source: string; count: number }> = []
  if (!metrics) return result
  for (const m of metrics) {
    if (m.status === 'unsupported') continue
    const count = typeof m.count === 'number'
      ? m.count
      : typeof m.citationCount === 'number' ? m.citationCount : undefined
    // 没有引用（0 次）就不展示，避免列表里出现一堆 0 OA / 0 S2
    if (typeof count === 'number' && count > 0) result.push({ source: m.source, count })
  }
  return result
}

/** 标题文本：语言由表头「标题」列的下拉统一控制，译文独立缓存不覆盖原始识别标题。 */
function TitleCell({ text, translated }: { text: string; translated: boolean }) {
  return (
    <span className="lib-title-cell">
      <span className="lib-title-text" title={text}>{text}</span>
      {translated && <span className="lib-title-hint tag">译</span>}
    </span>
  )
}

/** 条目底边框热度条：绝对定位贴底，不增加行高；点击换色；悬停显示区段信息 */
function HeatStrip({
  stats,
  onColorChange
}: {
  stats: ReadingStats | undefined
  onColorChange: (color: HeatColorName) => void
}) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<{ left: number; top: number; below: boolean } | null>(null)
  const pageCount = stats?.pageCount ?? Math.max(1, ...(stats?.pagesVisited ?? [1]))
  const view = useMemo(() => buildHeatView(stats, pageCount), [stats, pageCount])
  const current = stats?.heatColor ?? 'blue'

  // 提示浮层挂到 body 上，避免被表格的横向滚动容器裁切。
  const placePopup = () => {
    const rect = rootRef.current?.getBoundingClientRect()
    if (!rect) return
    const below = rect.top < 110
    setAnchor({
      left: Math.max(4, Math.min(rect.left + 6, window.innerWidth - 200)),
      top: below ? rect.bottom + 8 : rect.top - 8,
      below
    })
  }

  useEffect(() => {
    if (!pickerOpen) return
    const close = (e: globalThis.MouseEvent) => {
      const target = e.target as Node
      if (!rootRef.current?.contains(target) && !popupRef.current?.contains(target)) setPickerOpen(false)
    }
    const reposition = () => placePopup()
    document.addEventListener('mousedown', close)
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', reposition)
    return () => {
      document.removeEventListener('mousedown', close)
      window.removeEventListener('scroll', reposition, true)
      window.removeEventListener('resize', reposition)
    }
  }, [pickerOpen])

  useEffect(() => {
    if (hoverIndex !== null) placePopup()
  }, [hoverIndex])

  const hovered = hoverIndex === null ? null : view[hoverIndex]
  const floatingStyle: React.CSSProperties = {
    left: anchor?.left ?? 0,
    top: anchor?.top ?? 0,
    transform: anchor?.below ? 'none' : 'translateY(-100%)'
  }

  return (
    <div className="lib-heat-root" ref={rootRef} onClick={(e) => e.stopPropagation()}>
      <div
        className={`lib-heat-strip ${pickerOpen ? 'picker-open' : ''}`}
        role="button"
        tabIndex={-1}
        title="阅读热度：点击更换配色"
        onClick={(e) => { e.stopPropagation(); placePopup(); setPickerOpen((v) => !v) }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            setPickerOpen((v) => !v)
          }
        }}
      >
        {view.map((seg, index) => (
          <span
            key={`${seg.key}-${index}`}
            className="lib-heat-seg"
            style={{ background: seg.color, flexGrow: seg.weight }}
            onMouseEnter={() => { placePopup(); setHoverIndex(index) }}
            onMouseLeave={() => setHoverIndex(null)}
          />
        ))}
      </div>
      {hovered && !pickerOpen && createPortal(
        <div className="lib-heat-tip" ref={popupRef} style={floatingStyle}>
          <strong>{hovered.label}</strong>
          <span>停留 {formatDurationShort(hovered.seconds)}</span>
          <span>阅读 {hovered.visits} 次</span>
        </div>,
        document.body
      )}
      {pickerOpen && createPortal(
        <div className="lib-heat-picker" ref={popupRef} style={floatingStyle}>
          <span className="lib-heat-picker-title">热度配色</span>
          <div className="lib-heat-swatches">
            {HEAT_COLORS.map((c) => (
              <button
                type="button"
                key={c.name}
                className={`lib-heat-swatch ${current === c.name ? 'active' : ''}`}
                title={c.label}
                style={{ background: `hsl(${c.hue} ${c.sat}% 55%)` }}
                onClick={(e) => {
                  e.stopPropagation()
                  onColorChange(c.name)
                  setPickerOpen(false)
                }}
              />
            ))}
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

function Star({ filled }: { filled: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15"
      fill={filled ? '#d99a2b' : 'none'} stroke={filled ? '#d99a2b' : '#b9b9b9'} strokeWidth="1.6">
      <path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z" />
    </svg>
  )
}

type MenuState = { id: string; x: number; y: number } | null

/** 将拖动列插入到其余列的第 slot 个位置（slot 以移除拖动列后的列表计）。 */
function moveColumn(order: LibraryColumnKey[], key: LibraryColumnKey, slot: number): LibraryColumnKey[] {
  const others = order.filter((item) => item !== key)
  const bounded = Math.max(0, Math.min(others.length, slot))
  const next = [...others]
  next.splice(bounded, 0, key)
  return next
}

export default function LibraryView({
  records,
  onUpdate,
  onReorderRecords,
  onDelete,
  onRestore,
  onPurge,
  onAssignCollection,
  onMoveToArticles,
  collections = [],
  isTrashView = false,
  onOpenReader,
  onShowDetail,
  onOpenClipEditor,
  onExport,
  onRefreshCitations,
  onTranslate,
  onConfirmDuplicate,
  onActiveChange,
  onOpenNotes,
  viewMode = 'list',
  onViewModeChange,
  rightSidebarOpen = true,
  onToggleRightSidebar,
  leftSidebarCollapsed = false,
  onToggleLeftSidebar,
  fileManagerMode = false,
  onFileManagerModeChange,
  scope = 'library',
  onOpenImport,
  onOpenExport
}: Props) {
  const isArticles = scope === 'articles'
  const favoritesKey = isArticles ? ARTICLE_FAVORITES_KEY : FAVORITES_KEY
  const favoriteKeyRef = useRef(favoritesKey)
  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('createdAt')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [typeFilter, setTypeFilter] = useState('all')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set())
  const [favorites, setFavorites] = useState<Record<string, boolean>>(() => readFavorites(favoritesKey))
  const [menu, setMenu] = useState<MenuState>(null)
  const [dropRow, setDropRow] = useState<{ id: string; mode: 'before' | 'after' | 'child' } | null>(null)
  // 键盘游标与连选锚点：行为对齐 Zotero（方向键移动、Shift 连选、Ctrl 点选）。
  const [focusIndex, setFocusIndex] = useState(-1)
  const [anchorIndex, setAnchorIndex] = useState(-1)
  const bodyRef = useRef<HTMLDivElement>(null)
  const rowRefs = useRef<Array<HTMLDivElement | null>>([])
  const [showColumns, setShowColumns] = useState(false)
  const [showViewMenu, setShowViewMenu] = useState(false)
  const [showLeftMenu, setShowLeftMenu] = useState(false)
  const [columnsPref, setColumnsPref] = useState<LibraryColumnsPrefs>(readLibraryColumnsPrefs)
  const columnsWrapRef = useRef<HTMLDivElement>(null)
  const columnItemRefs = useRef<Map<LibraryColumnKey, HTMLDivElement>>(new Map())
  const columnDragRef = useRef<{
    key: LibraryColumnKey
    pointerId: number
    startY: number
    rects: Map<LibraryColumnKey, DOMRect>
    step: number
    order: LibraryColumnKey[]
    slot: number
  } | null>(null)
  const [draggingColumn, setDraggingColumn] = useState<LibraryColumnKey | null>(null)
  const [metricsVersion, setMetricsVersion] = useState(0)
  const [notesVersion, setNotesVersion] = useState(0)
  const clickTimerRef = useRef<number | null>(null)

  // 阅读器 / 全屏笔记编辑修改笔记或批注后，刷新条目下的笔记附件
  useEffect(() => {
    const onNotesChanged = () => setNotesVersion((value) => value + 1)
    window.addEventListener(READER_NOTES_CHANGED_EVENT, onNotesChanged)
    window.addEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onNotesChanged)
    window.addEventListener('storage', onNotesChanged)
    return () => {
      window.removeEventListener(READER_NOTES_CHANGED_EVENT, onNotesChanged)
      window.removeEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onNotesChanged)
      window.removeEventListener('storage', onNotesChanged)
    }
  }, [])

  const notesByRecord = useMemo(() => {
    const map = new Map<
      string,
      { reader: Array<{ docKey: string; note: ReaderNote }>; annotations: Array<{ docKey: string; annotation: ReaderAnnotation }> }
    >()
    const allAnnotations = listAllReaderAnnotations()
    records.forEach((record) => {
      const attachmentIds = (record.fileAttachments ?? []).map((item) => item.id)
      const reader = listReaderNoteEntries(record.id, attachmentIds)
      const annotations = allAnnotations.filter(
        (entry) => entry.docKey === record.id || entry.docKey.startsWith(`${record.id}:`)
      )
      map.set(record.id, { reader, annotations })
    })
    return map
  }, [records, notesVersion])

  // 没有可读内容的条目（无 PDF / 无正文）置浅灰，与可阅读条目区分。
  const isReadableRecord = (record: LibraryRecord): boolean => {
    const attachments = record.fileAttachments ?? []
    if (attachments.some((item) => item.kind !== 'screenshot' && /\.pdf$/i.test(item.fileName))) return true
    if (attachments.some((item) => item.kind === 'screenshot')) return true
    if ((record.clipText ?? '').trim()) return true
    if ((record.clipImages?.length ?? 0) > 0) return true
    if ((record.abstract ?? '').trim() || (record.metadata?.abstract ?? '').trim()) return true
    return false
  }

  // 没有笔记的条目不再保留展开状态（条目下方不再显示笔记附件）
  useEffect(() => {
    setExpandedRows((prev) => {
      let changed = false
      const next = new Set(prev)
      for (const id of next) {
        const stats = notesByRecord.get(id)
        if (!stats || stats.reader.length + stats.annotations.length === 0) {
          next.delete(id)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [notesByRecord])

  const columnOrder = columnsPref.order.filter(key => !isArticles || !['year', 'if', 'citations'].includes(key))
  // 当前列表里没有任何一条有引用次数时，整个「引用次数」列不显示
  const hasCitationData = records.some((record) => citationInline(record.metadata?.citationMetrics).length > 0)
  const visibleColumns = columnOrder
    .filter((key) => !columnsPref.hidden[key])
    .filter((key) => key !== 'citations' || hasCitationData)

  const persistColumns = (updater: (prev: LibraryColumnsPrefs) => LibraryColumnsPrefs) => {
    setColumnsPref((prev) => {
      const next = updater(prev)
      writeLibraryColumnsPrefs(next)
      return next
    })
  }

  const toggleColumn = (key: LibraryColumnKey) => {
    persistColumns((prev) => ({
      ...prev,
      hidden: { ...prev.hidden, [key]: !prev.hidden[key] }
    }))
  }

  const resetColumnDragTransforms = () => {
    for (const el of columnItemRefs.current.values()) {
      el.style.transform = ''
      el.style.transition = ''
      el.classList.remove('is-grabbed')
    }
  }

  const cancelColumnDrag = () => {
    columnDragRef.current = null
    resetColumnDragTransforms()
    setDraggingColumn(null)
  }

  const finishColumnDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = columnDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const nextOrder = moveColumn(drag.order, drag.key, drag.slot)
    const el = columnItemRefs.current.get(drag.key)
    try { el?.releasePointerCapture(event.pointerId) } catch { /* 指针捕获已释放 */ }
    columnDragRef.current = null
    resetColumnDragTransforms()
    setDraggingColumn(null)
    if (nextOrder.join('|') !== drag.order.join('|')) {
      persistColumns((prev) => {
        let index = 0
        return { ...prev, order: prev.order.map(key => drag.order.includes(key) ? nextOrder[index++] : key) }
      })
    }
  }

  const handleColumnPointerDown = (event: React.PointerEvent<HTMLDivElement>, key: LibraryColumnKey) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('input, button')) return
    event.preventDefault()
    const rects = new Map<LibraryColumnKey, DOMRect>()
    for (const item of columnOrder) {
      const el = columnItemRefs.current.get(item)
      if (el) rects.set(item, el.getBoundingClientRect())
    }
    const first = rects.get(columnOrder[0])
    const second = rects.get(columnOrder[1])
    const step = first && second
      ? second.top - first.top
      : first ? first.height + 2 : 32
    columnDragRef.current = {
      key,
      pointerId: event.pointerId,
      startY: event.clientY,
      rects,
      step,
      order: [...columnOrder],
      slot: columnOrder.indexOf(key)
    }
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* 忽略 */ }
    event.currentTarget.classList.add('is-grabbed')
    event.currentTarget.style.transition = 'none'
    event.currentTarget.style.transform = 'translateY(0px)'
    setDraggingColumn(key)
  }

  const handleColumnPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = columnDragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const draggedEl = columnItemRefs.current.get(drag.key)
    if (draggedEl) draggedEl.style.transform = `translateY(${event.clientY - drag.startY}px)`

    const others = drag.order.filter((item) => item !== drag.key)
    let slot = others.length
    for (let i = 0; i < others.length; i += 1) {
      const rect = drag.rects.get(others[i])
      if (rect && event.clientY < rect.top + rect.height / 2) {
        slot = i
        break
      }
    }
    drag.slot = slot

    // 其余列平滑让位，实时露出目标插入位置；拖动列本身跟手移动。
    const nextOrder = moveColumn(drag.order, drag.key, slot)
    for (const item of others) {
      const el = columnItemRefs.current.get(item)
      if (!el) continue
      const delta = (nextOrder.indexOf(item) - drag.order.indexOf(item)) * drag.step
      el.style.transition = 'transform 0.14s cubic-bezier(0.2, 0.8, 0.2, 1)'
      el.style.transform = delta === 0 ? 'translateY(0px)' : `translateY(${delta}px)`
    }
  }

  const cancelPendingActive = () => {
    if (clickTimerRef.current !== null) {
      window.clearTimeout(clickTimerRef.current)
      clickTimerRef.current = null
    }
  }

  useEffect(() => {
    const bump = () => setMetricsVersion((value) => value + 1)
    window.addEventListener(STORE_UPDATED_EVENT, bump)
    window.addEventListener('storage', bump)
    return () => {
      window.removeEventListener(STORE_UPDATED_EVENT, bump)
      window.removeEventListener('storage', bump)
    }
  }, [])

  useEffect(() => {
    if (!showColumns) return
    const onDown = (event: globalThis.MouseEvent) => {
      if (columnDragRef.current) return
      if (!columnsWrapRef.current?.contains(event.target as Node)) setShowColumns(false)
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        cancelColumnDrag()
        setShowColumns(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showColumns])

  useEffect(() => () => {
    if (clickTimerRef.current !== null) window.clearTimeout(clickTimerRef.current)
    window.clearTimeout(langNoticeTimerRef.current)
  }, [])

  // 表头「标题」列的全局语言切换：一次操作作用于所有文献标题。
  const [columnLanguage, setColumnLanguage] = useState<TitleLanguage>('auto')
  const [langMenuOpen, setLangMenuOpen] = useState(false)
  const [langBusy, setLangBusy] = useState(false)
  const [langNotice, setLangNotice] = useState('')
  const langNoticeTimerRef = useRef(0)
  const langRootRef = useRef<HTMLSpanElement>(null)

  // 工具栏中间区域很窄时（侧边栏 + 详情同时打开）自动改为两行排布，避免控件被裁掉。
  const [toolbarMainEl, setToolbarMainEl] = useState<HTMLDivElement | null>(null)
  const [toolbarNarrow, setToolbarNarrow] = useState(false)
  useEffect(() => {
    if (!toolbarMainEl) return
    const update = () => setToolbarNarrow(toolbarMainEl.clientWidth < 380)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(toolbarMainEl)
    return () => observer.disconnect()
  }, [toolbarMainEl])

  useEffect(() => {
    if (!langMenuOpen) return
    const close = (e: globalThis.MouseEvent) => {
      if (!langRootRef.current?.contains(e.target as Node)) setLangMenuOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [langMenuOpen])

  const applyLanguage = async (next: TitleLanguage) => {
    setLangMenuOpen(false)
    setLangNotice('')
    if (next === columnLanguage) return
    setColumnLanguage(next)
    if (next === 'auto') return

    // 为每条尚未缓存该语种的标题翻译一次，写入各自 titleTranslations（不覆盖原标题）。
    const targets = records.filter((r) => {
      const original = r.metadata?.title || r.name.replace(/\.pdf$/i, '')
      return resolveDisplayTitle(original, next, r.titleTranslations).unavailable
    })
    if (targets.length === 0) return
    setLangBusy(true)
    const langpair = next === 'zh' ? 'en|zh-CN' : 'zh-CN|en'
    let failed = 0
    for (const r of targets) {
      const original = r.metadata?.title || r.name.replace(/\.pdf$/i, '')
      const key = translationCacheKey(original, next)
      try {
        const result = await onTranslate(original, langpair)
        // 降级时主进程返回原文而不是抛错，不能把原文当译文写入缓存。
        if (isDegradedTranslation(original, result)) {
          failed += 1
          continue
        }
        onUpdate(r.id, {
          titleTranslations: { ...(r.titleTranslations ?? {}), [key]: result.translatedText.trim() }
        })
      } catch {
        // 单条失败不影响其他；该条维持原始标题显示。
        failed += 1
      }
    }
    setLangBusy(false)
    if (failed > 0) {
      setLangNotice(`${failed} 篇标题翻译失败：翻译服务暂不可用`)
      window.clearTimeout(langNoticeTimerRef.current)
      langNoticeTimerRef.current = window.setTimeout(() => setLangNotice(''), 4500)
    }
  }

  useEffect(() => {
    // 切换文献库 / 文章库时先换成对应库的收藏表，不能把上一个库的收藏写进新库。
    if (favoriteKeyRef.current !== favoritesKey) {
      favoriteKeyRef.current = favoritesKey
      setFavorites(readFavorites(favoritesKey))
      return
    }
    localStorage.setItem(favoritesKey, JSON.stringify(favorites))
  }, [favorites, favoritesKey])

  useEffect(() => {
    const sync = () => {
      const next = readFavorites(favoriteKeyRef.current)
      setFavorites((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
    }
    window.addEventListener('citeweave-favorites-changed', sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('citeweave-favorites-changed', sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  /** 切换收藏：同步写本地存储并广播，侧栏「收藏」视图与外部详情面板据此即时刷新。 */
  const toggleFavorite = (id: string) => {
    const next = { ...favorites, [id]: !favorites[id] }
    setFavorites(next)
    try {
      localStorage.setItem(favoritesKey, JSON.stringify(next))
    } catch {
      /* 写入失败时仅影响持久化 */
    }
    window.dispatchEvent(new CustomEvent('citeweave-favorites-changed'))
  }

  useEffect(() => {
    const close = (e: globalThis.MouseEvent) => {
      if (!(e.target as HTMLElement)?.closest?.('.lib-context-menu')) setMenu(null)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [])

  const displayTitleView = (r: LibraryRecord) => {
    const original = r.metadata?.title || r.name.replace(/\.pdf$/i, '')
    return resolveDisplayTitle(original, columnLanguage, r.titleTranslations)
  }
  const displayTitle = (r: LibraryRecord) => displayTitleView(r).text

  // 工具栏下拉：按「来源」分组并带数量，替代原生 select 的系统弹层。
  const sortOptions = useMemo<MenuSelectOption[]>(() => [
    { value: 'createdAt:desc', label: '最新添加' },
    { value: 'createdAt:asc', label: '最早添加' },
    { value: 'title:asc', label: '标题 A→Z' },
    { value: 'title:desc', label: '标题 Z→A' },
    { value: 'year:desc', label: '年份 新→旧' },
    { value: 'year:asc', label: '年份 旧→新' },
    { value: 'journal:asc', label: isArticles ? '来源 A→Z' : '期刊 A→Z' },
    { value: 'type:asc', label: isArticles ? '文章类型' : '文献类型' },
    { value: 'manual:asc', label: '手动排序' }
  ].filter(item => !isArticles || !item.value.startsWith('year:')), [isArticles])

  const typeOptions = useMemo<MenuSelectOption[]>(() => {
    const countOf = (kind: string) => records.filter((r) => (r.identifierKind ?? 'pdf') === kind).length
    if (isArticles) {
      return [
        { value: 'all', label: '全部来源', count: records.length },
        { value: 'clip', label: '剪藏 / 抓取', group: '来源', count: countOf('clip') },
        { value: 'imported', label: '本地导入', count: countOf('imported') }
      ]
    }
    return [
      { value: 'all', label: '全部来源', count: records.length },
      { value: 'pdf', label: 'PDF 文件', group: '本地文件', count: countOf('pdf') },
      { value: 'doi', label: 'DOI', group: '标识符', count: countOf('doi') },
      { value: 'isbn', label: 'ISBN', count: countOf('isbn') },
      { value: 'bibtex', label: 'BibTeX', group: '导入格式', count: countOf('bibtex') },
      { value: 'ris', label: 'RIS', count: countOf('ris') },
      { value: 'endnote', label: 'EndNote', count: countOf('endnote') },
      { value: 'zotero', label: 'Zotero', count: countOf('zotero') },
      { value: 'clip', label: '剪藏', group: '网页与检索', count: countOf('clip') },
      { value: 'literature', label: '文献抓取', count: countOf('literature') }
    ]
  }, [records, isArticles])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    let list = records.filter((r) => {
      if (typeFilter !== 'all' && (r.identifierKind ?? 'pdf') !== typeFilter) return false
      if (!q) return true
      const meta = r.metadata
      const haystack = [
        displayTitle(r),
        r.name,
        (meta?.authors ?? []).join(' '),
        meta?.doi ?? r.doi ?? '',
        r.isClip ? [r.clipAuthor, r.clipSite, r.abstract, r.clipInterpretation].join(' ') : '',
        r.isbn ?? '',
        (meta?.keywords ?? r.keywords ?? []).join(' '),
        (meta?.tags ?? r.tags ?? []).join(' ')
      ].join(' ').toLowerCase()
      return haystack.includes(q)
    })

    if (sortKey === 'manual') {
      // 手动拖动顺序：按 order 排顶层，子条目紧跟父条目。
      const byParent = new Map<string, LibraryRecord[]>()
      for (const item of list) {
        const key = item.parentId ?? ''
        const bucket = byParent.get(key) ?? []
        bucket.push(item)
        byParent.set(key, bucket)
      }
      const orderOf = (r: LibraryRecord) => (typeof r.order === 'number' ? r.order : Number.MAX_SAFE_INTEGER)
      for (const bucket of byParent.values()) bucket.sort((a, b) => orderOf(a) - orderOf(b))
      const flat: LibraryRecord[] = []
      const visited = new Set<string>()
      const walk = (parent: string, depth: number) => {
        if (depth > 8) return
        for (const item of byParent.get(parent) ?? []) {
          if (visited.has(item.id)) continue
          visited.add(item.id)
          flat.push(item)
          walk(item.id, depth + 1)
        }
      }
      walk('', 0)
      for (const item of list) if (!visited.has(item.id)) flat.push(item)
      return flat
    }

    const val = (r: LibraryRecord): string | number => {
      switch (sortKey) {
        case 'title': return displayTitle(r).toLowerCase()
        case 'authors': return (r.metadata?.authors ?? []).join(', ').toLowerCase()
        case 'year': return r.metadata?.year || ''
        case 'journal': return (r.publicationTitle || r.metadata?.journal || '').toLowerCase()
        case 'type': return typeLabel(r.identifierKind)
        default: return r.createdAt
      }
    }
    list = [...list].sort((a, b) => {
      const av = val(a)
      const bv = val(b)
      let cmp = 0
      if (typeof av === 'number' && typeof bv === 'number') cmp = av - bv
      else cmp = String(av).localeCompare(String(bv), 'zh-CN')
      return sortDir === 'asc' ? cmp : -cmp
    })
    return list
  }, [records, query, typeFilter, sortKey, sortDir])

  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const focusRow = (index: number) => {
    if (filtered.length === 0) return
    const safe = Math.max(0, Math.min(filtered.length - 1, index))
    setFocusIndex(safe)
    rowRefs.current[safe]?.scrollIntoView({ block: 'nearest' })
  }

  /** Shift 连选：以锚点为起点，包含当前行。 */
  const selectRange = (from: number, to: number) => {
    const start = Math.max(0, Math.min(from, to))
    const end = Math.min(filtered.length - 1, Math.max(from, to))
    setSelected(new Set(filtered.slice(start, end + 1).map((r) => r.id)))
  }

  const deleteIds = (ids: string[], removeFiles = false) => {
    if (ids.length === 0) return
    onDelete(ids, removeFiles)
    setSelected(new Set())
    setFocusIndex(-1)
    setAnchorIndex(-1)
    setMenu(null)
  }

  // 表头只作为列标题，不显示排序箭头；排序统一在顶部工具栏完成。
  const header = (label: string, _key?: SortKey, className = '') => (
    <span className={`lib-th ${className}`}>{label}</span>
  )

  const jifByRecord = useMemo(() => {
    const links = readLinkStore()
    const store = readMetricsStore()
    const map = new Map<string, RecordJif>()
    for (const record of records) {
      const link = links[record.id]
      if (!link) continue
      const jif = resolveJif(link, store[link.journalId] ?? [])
      if (jif) map.set(record.id, jif)
    }
    return map
  }, [records, metricsVersion])

  const onRowClick = (e: React.MouseEvent, r: LibraryRecord, index: number) => {
    bodyRef.current?.focus({ preventScroll: true })
    focusRow(index)
    // 单击稍后打开详情侧栏；若紧接着发生双击，第二次按下会取消这次单击，
    // 双击只进阅读器（或详情），不会先闪出侧栏。
    cancelPendingActive()
    if (e.detail < 2) {
      clickTimerRef.current = window.setTimeout(() => {
        clickTimerRef.current = null
        onActiveChange?.(r)
      }, 260)
    }
    if (e.shiftKey && anchorIndex >= 0) {
      selectRange(anchorIndex, index)
    } else if (e.metaKey || e.ctrlKey) {
      toggleOne(r.id)
      setAnchorIndex(index)
    } else {
      setSelected(new Set([r.id]))
      setAnchorIndex(index)
    }
  }

  const onRowDoubleClick = (r: LibraryRecord, index: number) => {
    cancelPendingActive()
    setSelected(new Set([r.id]))
    setAnchorIndex(index)
    focusRow(index)
    // 双击始终是「打开」：PDF 进阅读器，文章 / 视频笔记进全屏编辑，其他类型进详情。
    if (r.extension === 'pdf') onOpenReader(r)
    else if (r.isClip || r.identifierKind === 'clip' || r.identifierKind === 'imported') {
      if (onOpenClipEditor) onOpenClipEditor(r)
      else onShowDetail(r)
    } else onShowDetail(r)
  }

  const onRowContext = (e: React.MouseEvent, r: LibraryRecord, index: number) => {
    e.preventDefault()
    bodyRef.current?.focus({ preventScroll: true })
    focusRow(index)
    if (!selected.has(r.id)) {
      setSelected(new Set([r.id]))
      setAnchorIndex(index)
    }
    const x = Math.max(4, Math.min(e.clientX, window.innerWidth - 150))
    const y = Math.max(4, Math.min(e.clientY, window.innerHeight - 180))
    setMenu({ id: r.id, x, y })
  }

  /** 列表统一键盘操作：方向键单选/连选、Ctrl+A 全选、空格切换、Enter 打开、Delete 删除。 */
  const onListKeyDown = (e: React.KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return
    if (filtered.length === 0) return
    const current = focusIndex >= 0 ? focusIndex : 0

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = current + (e.key === 'ArrowDown' ? 1 : -1)
      if (next < 0 || next >= filtered.length) return
      focusRow(next)
      if (e.shiftKey) {
        const from = anchorIndex >= 0 ? anchorIndex : current
        setAnchorIndex(from)
        selectRange(from, next)
      } else {
        setSelected(new Set([filtered[next].id]))
        setAnchorIndex(next)
        onActiveChange?.(filtered[next])
      }
      return
    }
    if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      const next = e.key === 'Home' ? 0 : filtered.length - 1
      focusRow(next)
      setSelected(new Set([filtered[next].id]))
      setAnchorIndex(next)
      onActiveChange?.(filtered[next])
      return
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
      e.preventDefault()
      setSelected(new Set(filtered.map((r) => r.id)))
      return
    }
    if (e.key === ' ' && focusIndex >= 0 && filtered[focusIndex]) {
      e.preventDefault()
      toggleOne(filtered[focusIndex].id)
      setAnchorIndex(focusIndex)
      return
    }
    if (e.key === 'Enter' && focusIndex >= 0 && filtered[focusIndex]) {
      e.preventDefault()
      onRowDoubleClick(filtered[focusIndex], focusIndex)
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      deleteIds(Array.from(selected))
      return
    }
    if (e.key === 'Escape') {
      setMenu(null)
      setSelected(new Set())
      setAnchorIndex(-1)
    }
  }

  const copyDoi = (r: LibraryRecord) => {
    const doi = r.metadata?.doi || r.doi
    if (doi && navigator.clipboard) void navigator.clipboard.writeText(doi)
    setMenu(null)
  }

  // 表格列宽随字段设置与拖拽顺序动态变化，避免隐藏列后 grid 错位。
  // 弹性列的最小值必须为 0：右侧边栏拖动时，条目要与中间区域同宽同步伸缩，不能撑出横向滚动条。
  const gridTemplate = visibleColumns.map((key) => LIBRARY_COLUMN_DEF_MAP[key].width).join(' ')
  const gridStyle = { gridTemplateColumns: gridTemplate }

  const renderHeaderCell = (key: LibraryColumnKey) => {
    switch (key) {
      case 'type':
        return header('', 'type', 'lib-col-type')
      case 'title':
        return (
          <span className="lib-th lib-col-title">
            标题
            <span className="lib-lang-root" ref={langRootRef}>
              <button
                type="button"
                className={`lib-lang-trigger ${langMenuOpen ? 'open' : ''} ${columnLanguage !== 'auto' ? 'active' : ''} ${langBusy ? 'busy' : ''}`}
                title="切换标题显示语言"
                aria-label="切换标题显示语言"
                onClick={(e) => { e.stopPropagation(); setLangMenuOpen((v) => !v) }}
              >
                <svg viewBox="0 0 10 6" aria-hidden="true"><path d="M0 0h10L5 6z" /></svg>
              </button>
              {langMenuOpen && (
                <span className="lib-lang-menu">
                  {TITLE_LANGUAGE_OPTIONS.map((opt) => (
                    <button
                      type="button"
                      key={opt.value}
                      className={columnLanguage === opt.value ? 'selected' : ''}
                      onClick={(event) => { event.stopPropagation(); void applyLanguage(opt.value) }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </span>
              )}
              {langNotice && <span className="lib-lang-notice" role="status">{langNotice}</span>}
            </span>
          </span>
        )
      case 'authors':
        return header('作者', 'authors', 'lib-col-authors')
      case 'year':
        return header('年份', 'year', 'lib-col-year')
      case 'journal':
        return header(isArticles ? '来源' : '期刊 / 出版物', 'journal', 'lib-col-journal')
      case 'if':
        return <span className="lib-th lib-col-if" title="期刊影响因子（easyScholar JIF，取最新年份）">IF</span>
      case 'citations':
        return <span className="lib-th lib-col-cite">引用次数</span>
      case 'reading':
        return <span className="lib-th lib-col-reading">阅读</span>
      case 'date':
        return header('添加日期', 'createdAt', 'lib-col-date')
      case 'favorite':
        return <span className="lib-th lib-col-fav">收藏</span>
    }
  }

  const renderRowCell = (key: LibraryColumnKey, r: LibraryRecord) => {
    switch (key) {
      case 'type': {
        const stats = notesByRecord.get(r.id)
        const noteCount = (stats?.reader.length ?? 0) + (stats?.annotations.length ?? 0)
        const expanded = expandedRows.has(r.id)
        return (
          <span className="lib-cell lib-col-type">
            {noteCount > 0 && (
              <button
                type="button"
                className={`lib-row-expand ${expanded ? 'open' : ''}`}
                title={expanded ? '收起笔记附件' : `展开笔记附件（${noteCount} 条）`}
                aria-label={expanded ? '收起笔记附件' : '展开笔记附件'}
                onClick={(e) => {
                  e.stopPropagation()
                  setExpandedRows((prev) => {
                    const next = new Set(prev)
                    if (next.has(r.id)) next.delete(r.id)
                    else next.add(r.id)
                    return next
                  })
                }}
              >▸</button>
            )}
            <TypeIcon record={r} />
          </span>
        )
      }
      case 'title':
        return (
          <span className="lib-cell lib-col-title">
            <TitleCell text={displayTitle(r)} translated={displayTitleView(r).isTranslation} />
            {r.duplicateOf && (
              <button
                type="button"
                className="lib-duplicate-confirm"
                title="该条目疑似与已有文献重复，点击确认合并"
                onClick={(event) => { event.stopPropagation(); onConfirmDuplicate(r) }}
              >疑似重复 · 合并</button>
            )}
          </span>
        )
      case 'authors':
        return (
          <span className="lib-cell lib-col-authors" title={(r.metadata?.authors ?? []).join(', ')}>
            {(r.metadata?.authors ?? []).join(', ') || '—'}
          </span>
        )
      case 'year':
        return <span className="lib-cell lib-col-year">{r.metadata?.year || '—'}</span>
      case 'journal':
        return (
          <span className="lib-cell lib-col-journal" title={r.publicationTitle || r.metadata?.journal}>
            {r.publicationTitle || r.metadata?.journal || '—'}
          </span>
        )
      case 'if': {
        const jif = jifByRecord.get(r.id)
        return (
          <span
            className={`lib-cell lib-col-if ${jif ? '' : 'is-empty'}`}
            title={jif
              ? `${jif.journalTitle || '期刊'} · JIF ${jif.value}${jif.year ? `（${jif.year} 年）` : ''} · easyScholar`
              : '尚未获取该期刊的 easyScholar JIF'}
          >
            {jif ? jif.value : <span className="lib-cell-empty">—</span>}
          </span>
        )
      }
      case 'citations': {
        const citations = citationInline(r.metadata?.citationMetrics)
        return (
          <span className="lib-cell lib-col-cite">
            {citations.length === 0 ? <span className="lib-cell-empty">—</span> : citations.map((c) => (
              <span
                className="lib-cite"
                key={c.source}
                title={`${c.source}：点击刷新`}
                onClick={(e) => { e.stopPropagation(); onRefreshCitations(r) }}
              >{c.count.toLocaleString('zh-CN')} <em>{c.source === 'OpenAlex' ? 'OA' : 'S2'}</em></span>
            ))}
          </span>
        )
      }
      case 'reading': {
        const readingSeconds = r.reading?.totalReadingSeconds ?? 0
        return (
          <span className="lib-cell lib-col-reading">
            {readingSeconds > 0
              ? formatReadingDuration(readingSeconds)
              : <span className="lib-cell-empty">—</span>}
          </span>
        )
      }
      case 'date':
        return <span className="lib-cell lib-col-date">{formatDate(r.createdAt)}</span>
      case 'favorite':
        return (
          <span className="lib-cell lib-col-fav" onClick={(e) => {
            e.stopPropagation()
            toggleFavorite(r.id)
          }}>
            <button type="button" className="lib-star" title={favorites[r.id] ? '取消收藏' : '收藏'}>
              <Star filled={!!favorites[r.id]} />
            </button>
          </span>
        )
    }
  }

  return (
    <div className={`library-view ${viewMode === 'compact' ? 'is-compact' : ''}`}>
      {/* 顶部工具栏 */}
      <div className="lib-toolbar">
        {/* 左侧边栏按钮：☰ + 下拉箭头，点击图标展开/收起左侧边栏，下拉可选文件管理 */}
        <div className="lib-sidebar-switch-wrap">
          <button
            type="button"
            className={`lib-sidebar-switch ${leftSidebarCollapsed ? '' : 'active'}`}
            title={leftSidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
            aria-label={leftSidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
            onClick={() => onToggleLeftSidebar?.()}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
          <button
            type="button"
            className={`lib-sidebar-caret-button ${showLeftMenu ? 'active' : ''}`}
            title="侧边栏选项"
            aria-label="侧边栏选项"
            aria-expanded={showLeftMenu}
            onClick={() => setShowLeftMenu((value) => !value)}
          >
            <svg className="lib-view-caret" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
              <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {showLeftMenu && (
            <div className="lib-view-menu" role="menu">
              <div className="lib-view-menu-title">侧边栏</div>
              <button
                type="button"
                className={fileManagerMode ? 'selected' : ''}
                onClick={() => { onFileManagerModeChange?.(true); setShowLeftMenu(false) }}
              >
                <span>文件管理</span>
                {fileManagerMode && <span className="lib-view-check">✓</span>}
              </button>
              <button
                type="button"
                className={!fileManagerMode ? 'selected' : ''}
                onClick={() => { onFileManagerModeChange?.(false); setShowLeftMenu(false) }}
              >
                <span>首页</span>
                {!fileManagerMode && <span className="lib-view-check">✓</span>}
              </button>
            </div>
          )}
        </div>
        {/* 中间控件：单独一层可换行容器，保证两侧边栏按钮始终固定在工具栏两端同一行 */}
        <div
          className={`lib-toolbar-main ${toolbarNarrow ? 'is-narrow' : ''}`}
          ref={setToolbarMainEl}
        >
        <div className="lib-search">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={isArticles ? '搜索标题、来源、作者、标签…' : '搜索标题、作者、DOI、关键词…'}
            aria-label={isArticles ? '文章搜索' : '文献搜索'}
          />
          {query && <button type="button" className="lib-search-clear" onClick={() => setQuery('')}>×</button>}
        </div>
        <span className="lib-toolbar-sep" />
        <MenuSelect
          ariaLabel="排序"
          title="排序"
          value={`${sortKey}:${sortDir}`}
          options={sortOptions}
          menuMinWidth={168}
          onChange={(next) => {
            const [k, d] = next.split(':') as [SortKey, SortDir]
            setSortKey(k); setSortDir(d)
          }}
        />
        <MenuSelect
          ariaLabel={isArticles ? '文章来源' : '文献类型'}
          title={isArticles ? '按文章来源筛选' : '按来源筛选：本地 PDF、标识符、导入格式或网页抓取'}
          value={typeFilter}
          options={typeOptions}
          menuMinWidth={176}
          onChange={setTypeFilter}
        />
        <div className="lib-columns-wrap" ref={columnsWrapRef}>
          <button
            type="button"
            className={`lib-tool-button ${showColumns ? 'active' : ''}`}
            title="列表字段与排序"
            aria-expanded={showColumns}
            onClick={() => setShowColumns((value) => !value)}
          >
            字段
          </button>
          {showColumns && (
            <div className={`lib-columns-menu ${draggingColumn ? 'is-dragging' : ''}`} role="dialog" aria-label="字段显示与顺序">
              <div className="lib-columns-head">
                <span>字段与顺序</span>
                <button
                  type="button"
                  className="lib-columns-reset"
                  onClick={() => persistColumns(() => defaultLibraryColumnsPrefs())}
                >
                  恢复默认
                </button>
              </div>
              <div className="lib-columns-hint">按住左键上下拖动调整栏目顺序</div>
              <div className="lib-columns-list">
                {columnOrder.map((key) => {
                  const def = isArticles && key === 'journal' ? { ...LIBRARY_COLUMN_DEF_MAP[key], label: '来源' } : LIBRARY_COLUMN_DEF_MAP[key]
                  const visible = !columnsPref.hidden[key]
                  return (
                    <div
                      key={key}
                      ref={(el) => {
                        if (el) columnItemRefs.current.set(key, el)
                        else columnItemRefs.current.delete(key)
                      }}
                      className={`lib-col-item ${visible ? '' : 'is-hidden'} ${draggingColumn === key ? 'is-dragging' : ''}`}
                      onPointerDown={(event) => handleColumnPointerDown(event, key)}
                      onPointerMove={handleColumnPointerMove}
                      onPointerUp={finishColumnDrag}
                      onPointerCancel={cancelColumnDrag}
                      onLostPointerCapture={(event) => {
                        if (columnDragRef.current?.pointerId === event.pointerId) finishColumnDrag(event)
                      }}
                    >
                      <span className="lib-col-grip" aria-hidden="true">
                        <svg viewBox="0 0 10 14" width="10" height="14">
                          <circle cx="2.5" cy="2" r="1.2" /><circle cx="7.5" cy="2" r="1.2" />
                          <circle cx="2.5" cy="7" r="1.2" /><circle cx="7.5" cy="7" r="1.2" />
                          <circle cx="2.5" cy="12" r="1.2" /><circle cx="7.5" cy="12" r="1.2" />
                        </svg>
                      </span>
                      <input
                        type="checkbox"
                        checked={visible}
                        aria-label={`显示 ${def.label}`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onChange={() => toggleColumn(key)}
                      />
                      <span className="lib-col-name">{def.label}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
        {!isArticles && (
          <>
            <button
              type="button"
              className="lib-tool-button lib-tool-action"
              data-action="toolbar-import"
              title="打开导入页：添加 PDF、DOI 或文献数据"
              onClick={() => onOpenImport?.()}
            >
              导入
            </button>
            <button
              type="button"
              className="lib-tool-button lib-tool-action"
              data-action="toolbar-export"
              title="打开导出中心"
              onClick={() => onOpenExport?.()}
            >
              导出
            </button>
          </>
        )}
        <div className="lib-toolbar-spacer" />
        <span className="lib-count">{selected.size > 0 ? `已选 ${selected.size} / ` : ''}{filtered.length} 条{isArticles ? '文章' : '文献'}</span>
        </div>
        {/* 右侧边栏按钮：放工具栏最右端，与左侧边栏按钮两端对称 */}
        <div className="lib-sidebar-switch-wrap lib-right-switch-wrap">
          <button
            type="button"
            className={`lib-sidebar-switch ${rightSidebarOpen ? 'active' : ''}`}
            title={rightSidebarOpen ? '收起信息侧栏' : '展开信息侧栏'}
            aria-label={rightSidebarOpen ? '收起信息侧栏' : '展开信息侧栏'}
            onClick={() => onToggleRightSidebar?.()}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M15 4v16" />
            </svg>
          </button>
          <button
            type="button"
            className={`lib-sidebar-caret-button ${showViewMenu ? 'active' : ''}`}
            title="视图选项"
            aria-label="视图选项"
            aria-expanded={showViewMenu}
            onClick={() => setShowViewMenu((value) => !value)}
          >
            <svg className="lib-view-caret" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
              <path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          {showViewMenu && (
            <div className="lib-view-menu lib-view-menu-right" role="menu">
              <div className="lib-view-menu-title">视图</div>
              <button
                type="button"
                className={viewMode === 'list' ? 'selected' : ''}
                onClick={() => { onViewModeChange?.('list'); setShowViewMenu(false) }}
              >
                <span>列表视图</span>
                {viewMode === 'list' && <span className="lib-view-check">✓</span>}
              </button>
              <button
                type="button"
                className={viewMode === 'compact' ? 'selected' : ''}
                onClick={() => { onViewModeChange?.('compact'); setShowViewMenu(false) }}
              >
                <span>紧凑视图</span>
                {viewMode === 'compact' && <span className="lib-view-check">✓</span>}
              </button>
              <div className="lib-view-menu-sep" />
              <button
                type="button"
                onClick={() => { onToggleRightSidebar?.(); setShowViewMenu(false) }}
              >
                <span>{rightSidebarOpen ? '隐藏信息侧栏' : '显示信息侧栏'}</span>
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 文献库为空时不显示表头、空状态插图和状态栏 */}
      {records.length > 0 && (
      <>
      {/* 表格：表头与行共同横向滚动，滚动条固定在表格下沿 */}
      <div className="lib-table" role="table">
        <div className="lib-table-scroll">
          <div className="lib-table-inner">
        <div className="lib-table-head" role="row" style={gridStyle}>
          {visibleColumns.map((key) => (
            <Fragment key={key}>{renderHeaderCell(key)}</Fragment>
          ))}
        </div>

            <div
              className="lib-table-body"
              ref={bodyRef}
              role="rowgroup"
              tabIndex={0}
              onKeyDown={onListKeyDown}
              onClick={(e) => {
                // 点击列表空白处：取消条目选择并收起右键菜单
                const target = e.target as HTMLElement | null
                if (target?.closest('.lib-row')) return
                cancelPendingActive()
                setSelected(new Set())
                setAnchorIndex(-1)
                setMenu(null)
              }}
            >
          {filtered.length === 0 ? (
            <div className="lib-empty">
              <svg viewBox="0 0 24 24" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="1.4">
                <path d="m12 3 9 5-9 5-9-5 9-5Z" />
                <path d="m3 12 9 5 9-5M3 16l9 5 9-5" />
              </svg>
              <strong>{isArticles ? '文章库还是空的' : '文献库还是空的'}</strong>
              <span>
                {isArticles
                  ? '在浏览器里抓取当前文章，或用右侧栏「链接解读」「链接转资料」保存文章。'
                  : '从「导入」添加 PDF、DOI 或文献数据后显示在这里。'}
              </span>
            </div>
          ) : (
            filtered.map((r, index) => {
              const attachments = r.fileAttachments ?? []
              const expanded = expandedRows.has(r.id)
              const noteStats = notesByRecord.get(r.id)
              const annotationCount = noteStats?.annotations.length ?? 0
              const readerNoteCount = noteStats?.reader.length ?? 0
              const showNotes = expanded && annotationCount + readerNoteCount > 0
              const notesDocKey =
                noteStats?.annotations[0]?.docKey ||
                noteStats?.reader[0]?.docKey ||
                (attachments[0] ? `${r.id}:${attachments[0].id}` : `${r.id}:`)
              const notesSummary = [
                annotationCount > 0 ? `批注 ${annotationCount}` : '',
                readerNoteCount > 0 ? `阅读笔记 ${readerNoteCount}` : ''
              ]
                .filter(Boolean)
                .join(' · ')
              const unreadable = !isReadableRecord(r)
              return (
                <Fragment key={r.id}>
                <div
                  ref={(el) => { rowRefs.current[index] = el }}
                  className={`lib-row ${selected.has(r.id) ? 'selected' : ''} ${focusIndex === index ? 'focused' : ''} ${
                    dropRow?.id === r.id ? `drop-${dropRow.mode}` : ''
                  } ${r.parentId ? 'is-child' : ''} ${unreadable ? 'is-unreadable' : ''}`}
                  style={{
                    ...gridStyle,
                    ...(r.parentId ? { marginLeft: 18 } : {})
                  }}
                  role="row"
                  tabIndex={-1}
                  draggable
                  onDragStart={(e) => {
                    // 拖多选中的任意一行 = 拖整组；未选中则只拖当前行。
                    const ids = selected.has(r.id) ? Array.from(selected) : [r.id]
                    e.dataTransfer.effectAllowed = 'copyMove'
                    e.dataTransfer.setData(LIBRARY_ROWS_MIME, JSON.stringify(ids))
                    e.dataTransfer.setData('text/plain', ids.join(','))
                  }}
                  onDragOver={(e) => {
                    if (!onReorderRecords) return
                    const rect = e.currentTarget.getBoundingClientRect()
                    const ratio = (e.clientY - rect.top) / Math.max(1, rect.height)
                    const mode = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'child'
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    setDropRow((prev) => (prev?.id === r.id && prev.mode === mode ? prev : { id: r.id, mode }))
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                      setDropRow((prev) => (prev?.id === r.id ? null : prev))
                    }
                  }}
                  onDrop={(e) => {
                    setDropRow(null)
                    if (!onReorderRecords) return
                    const rect = e.currentTarget.getBoundingClientRect()
                    const ratio = (e.clientY - rect.top) / Math.max(1, rect.height)
                    const mode = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'child'
                    const raw = e.dataTransfer.getData(LIBRARY_ROWS_MIME)
                    let ids: string[] = []
                    try {
                      const parsed: unknown = JSON.parse(raw)
                      if (Array.isArray(parsed)) ids = parsed.filter((id): id is string => typeof id === 'string')
                    } catch {
                      ids = e.dataTransfer.getData('text/plain').split(',').map((id) => id.trim()).filter(Boolean)
                    }
                    if (ids.length === 0 || ids.includes(r.id)) return
                    e.preventDefault()
                    e.stopPropagation()
                    setSortKey('manual')
                    onReorderRecords(ids, r.id, mode, filtered.map((item) => item.id))
                  }}
                  onClick={(e) => onRowClick(e, r, index)}
                  onDoubleClick={() => onRowDoubleClick(r, index)}
                  onContextMenu={(e) => onRowContext(e, r, index)}
                >
                  {visibleColumns.map((key) => (
                    <Fragment key={key}>{renderRowCell(key, r)}</Fragment>
                  ))}
                  <HeatStrip
                    stats={r.reading}
                    onColorChange={(color) => onUpdate(r.id, {
                      reading: { ...(r.reading ?? ({} as ReadingStats)), heatColor: color }
                    })}
                  />
                </div>
                {showNotes && (
                  <div
                    className="lib-row lib-child-row lib-note-child-row"
                    style={gridStyle}
                    role="row"
                    title={`笔记附件（${notesSummary}）：打开笔记浮框（批注与思维导图）`}
                    onClick={(e) => {
                      e.stopPropagation()
                      onOpenNotes?.(r, notesDocKey)
                    }}
                  >
                    {visibleColumns.includes('type') && (
                      <span className="lib-cell lib-col-type">
                        <span className="lib-type-icon lib-type-note">✎</span>
                      </span>
                    )}
                    {visibleColumns.includes('title') && (
                      <span
                        className="lib-cell lib-col-title lib-child-title lib-note-child-title"
                        style={visibleColumns.includes('type') ? { gridColumn: '2 / -1' } : { gridColumn: '1 / -1' }}
                      >
                        <span className="lib-child-title-text">笔记附件</span>
                        <span className="lib-note-child-page">{notesSummary}</span>
                      </span>
                    )}
                  </div>
                )}
                </Fragment>
              )
            })
          )}
            </div>
          </div>
        </div>
      </div>

      <div className="lib-statusbar">
        <span>共 {records.length} 条 · 显示 {filtered.length} 条</span>
      </div>
      </>
      )}

      {menu && (
        <div
          className="lib-context-menu"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          <button type="button" onClick={() => {
            const r = filtered.find((x) => x.id === menu.id)
            const index = filtered.findIndex((x) => x.id === menu.id)
            if (r && index >= 0) onRowDoubleClick(r, index)
            setMenu(null)
          }}>打开</button>
          <button type="button" onClick={() => {
            const r = records.find((x) => x.id === menu.id)
            if (r) {
              const firstAttachment = r.fileAttachments?.[0]
              const docKey = firstAttachment ? `${r.id}:${firstAttachment.id}` : `${r.id}:`
              onOpenNotes?.(r, docKey)
            }
            setMenu(null)
          }}>笔记</button>
          <button type="button" onClick={() => {
            toggleFavorite(menu.id)
            setMenu(null)
          }}>{favorites[menu.id] ? '取消收藏' : '收藏'}</button>
          {!isArticles && (
            <button type="button" onClick={() => {
              const r = records.find((x) => x.id === menu.id)
              if (r) copyDoi(r)
            }}>复制 DOI</button>
          )}
          {isTrashView ? (
            <>
              <button type="button" onClick={() => {
                const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                onRestore?.(ids)
                setMenu(null)
              }}>恢复{selected.has(menu.id) && selected.size > 1 ? `（${selected.size} 条）` : ''}</button>
              <button type="button" className="danger" onClick={() => {
                const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                onPurge?.(ids)
                setMenu(null)
              }}>彻底删除</button>
            </>
          ) : (
            <>
              <button type="button" onClick={() => {
                const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                onExport(filtered.filter((x) => ids.includes(x.id)))
                setMenu(null)
              }}>
                导出{selected.has(menu.id) && selected.size > 1 ? `（${selected.size} 条）` : ''}
              </button>
              {onAssignCollection && collections.length > 0 && (
                <div className="lib-assign-submenu">
                  <div className="lib-assign-title">归入分类</div>
                  {collections.map((name) => (
                    <button key={name} type="button" onClick={() => {
                      const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                      onAssignCollection(ids, name)
                      setMenu(null)
                    }}>{name}</button>
                  ))}
                  <button type="button" onClick={() => {
                    const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                    onAssignCollection(ids, null)
                    setMenu(null)
                  }}>移出全部分类</button>
                </div>
              )}
              {!isArticles && onMoveToArticles && (
                <button type="button" onClick={() => {
                  const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                  onMoveToArticles(ids)
                  setSelected(new Set())
                  setMenu(null)
                }} title="从文献库移到文章库管理（保留 PDF 附件与元数据）">
                  移到文章库{selected.has(menu.id) && selected.size > 1 ? `（${selected.size} 条）` : ''}
                </button>
              )}
              <button type="button" onClick={() => {
                const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                deleteIds(ids, false)
              }} className="danger" title="移入回收站，可在回收站恢复">
                删除{selected.has(menu.id) && selected.size > 1 ? `（${selected.size} 条）` : ''}
              </button>
              <button type="button" onClick={() => {
                const ids = selected.has(menu.id) ? Array.from(selected) : [menu.id]
                deleteIds(ids, true)
              }} className="danger">
                移入回收站并删除附件
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
