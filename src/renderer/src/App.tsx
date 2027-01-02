import {
  lazy,
  Suspense,
  useCallback,
  useState,
  useRef,
  useEffect,
  useMemo,
  type ReactNode,
  type DragEvent,
  type MouseEvent,
  type PointerEvent
} from 'react'
import './metadata.css'
import './reference.css'
// 插件页 / 同步页复用设置页的 settings-layout、settings-header、settings-ai-* 基础样式；
// 导入页的 Zotero 按钮样式也在懒加载的 zoteroImport.css 里，必须首屏就加载，否则整页退化成无样式布局。
import './settings/settings.css'
import './library/zoteroImport.css'
import brandIcon from './assets/app-icon.png'
import { installGlobalEditShortcuts } from './shortcuts'
import JournalMetricsPanel from './journal/journalMetricsPanel'
import LibraryView, { type LibraryRecord } from './library/LibraryView'
import FileManagerSidebar from './library/FileManagerSidebar'
import {
  filterRecordsForView,
  moveCollection,
  orderCollections,
  readCollectionTree,
  readCollections,
  readViewMode,
  writeCollectionTree,
  writeCollections,
  writeViewMode,
  type CollectionTree,
  type LibraryViewKey,
  type LibraryViewMode
} from './library/fileManager'
import LibraryDetail from './library/LibraryDetail'
import ClipEditorFullscreen from './library/ClipEditorFullscreen'
import { clipSourceOf } from './library/clipSource'
import type { ZoteroImportPayload } from './library/ZoteroImportPanel'
import { ReaderNotesFullscreen } from './reading/ReaderNotesWorkspace'
import {
  appendReaderNotes,
  moveReaderNotesForRecords,
  purgeJunkReaderNotes,
  READER_NOTES_CHANGED_EVENT,
  stripAiSourceForNotes
} from './reading/readerNotes'
import {
  buildZoteroReaderNotes,
  buildZoteroRecord,
  comparableFromRecord,
  comparableFromZoteroItem,
  existingRecordScore,
  groupZoteroItems,
  isSameZoteroWork,
  isZoteroPluginItem,
  mergeRecordIntoPatch,
  refreshZoteroRecordPatch,
  type ZoteroRecordLike
} from './library/zoteroImport'
import {
  buildZoteroReaderAnnotations,
  createZoteroRectNormalizer,
  loadPdfPageViewports
} from './library/zoteroAnnotations'
import { loadReaderAnnotations, saveReaderAnnotations } from './reading/readerAnnotations'
import type { ReaderTabInfo } from './reading/ReaderTabBar'
import { EMPTY_READING, mergeReadingDelta, type ReadingStats } from './reading/readingStats'
import type { ReadingDelta } from './reading/readingSession'
import type { TitleLanguage } from './reading/translation'
import {
  detectDuplicate,
  mergeIntoTarget,
  type DedupeDecision,
  type MergeableRecord
} from './library/dedupe'
import RightToolRail, { type RightTool } from './browser/RightToolRail'
import { readRuntimeAiConfig } from './ai/aiChatStore'
import { setLibrarySnapshot } from './ai/librarySnapshot'
import { toSnapshotRecord } from './citation/librarySnapshot'
import {
  buildAgentSnapshot,
  installAgentActionHandler,
  toAgentRecord
} from './agent/agentBridge'
import { OWN_NOTES_CHANGED_EVENT } from './notes/ownNotes'
import { useWritingWorkspace } from './writing/useWritingWorkspace'
import { useQuickNotesWorkspace } from './notes/useQuickNotesWorkspace'
import { OFFICIAL_PLUGIN_IDS, type InstalledPlugin } from '../../shared/pluginTypes'
import type { PaperReferenceItem } from '../../shared/referencesTypes'
import type { AiLiteratureCandidate } from '../../shared/aiTypes'
import type {
  ClipRecord,
  LiteratureItemType,
  LiteratureSavePayload
} from '../../shared/clippingTypes'
import './browser/browserPanel.css'

// 按需加载的重型页面 / 面板：主界面首屏不解析、不执行这些模块，降低启动内存与耗时；
// 打开对应页面时再加载，功能与交互不变。
const ZoteroImportPanel = lazy(() => import('./library/ZoteroImportPanel'))
const PdfReader = lazy(() => import('./reading/PdfReader'))
const CommunityPage = lazy(() => import('./community/CommunityPage'))
const SyncPage = lazy(() => import('./sync/SyncPage'))
const PluginManagerPage = lazy(() => import('./plugins/PluginManagerPage'))
const LinkImportPanel = lazy(() => import('./plugins/LinkImportPanel'))
const LinkReaderPanel = lazy(() => import('./plugins/LinkReaderPanel'))
const GeneralBrowserPanel = lazy(() => import('./browser/GeneralBrowserPanel'))
const DownloadPanel = lazy(() => import('./browser/DownloadPanel'))
const AiAssistantPanel = lazy(() => import('./ai/AiAssistantPanel'))
const LiteratureRelationsPage = lazy(() => import('./relations/LiteratureRelationsPage'))
const QuickNotesPage = lazy(() => import('./notes/QuickNotesPage'))
const WritingWorkspace = lazy(() => import('./writing/WritingWorkspace'))
const WritingEditor = lazy(() => import('./writing/WritingEditor'))
const WritingDetail = lazy(() => import('./writing/WritingDetail'))
const ExportPage = lazy(() => import('./export/ExportPage'))
const DesktopLauncherPanel = lazy(() => import('./launcher/DesktopLauncherPanel'))
const CitationWorkbench = lazy(() => import('./citation/CitationWorkbench'))
const SettingsPage = lazy(() => import('./settings/SettingsPage'))
import { loadTranslationSettings } from './settings/translationConfig'
import { runDesktopSync } from './sync/startupSync'
import type { CitationMetric, MetadataInfo } from './library/metadataTypes'
import { mergeMetadataResult } from './library/metadataMerge'
import {
  citationAttemptTime,
  citationCachedCount,
  citationSuccessTime,
  citationValidCount,
  hasCitationData
} from './library/citationVisibility'

type ImportStatus = 'processing' | 'success' | 'partial' | 'failed'
type MetadataStatus = 'pending' | 'processing' | 'success' | 'partial' | 'failed' | 'interrupted'
type MetadataStage =
  'reading' | 'extracting' | 'doi' | 'matching' | 'validating' | 'complete' | 'failed'

type PersistedAttachment = Awaited<ReturnType<Window['api']['saveAttachment']>> & {
  /** 译文附件标记：与用户手动添加的原 PDF 区分，随文献记录一起持久化。 */
  kind?: 'pdf' | 'translation' | 'screenshot'
  /** 译文目标语言：用于下次打开全文翻译时按语言复用已保存译文。 */
  target?: 'zh' | 'en'
  /** 译文变体：mono 仅译文 / dual 双语对照（缺省按 dual 处理）。 */
  variant?: 'mono' | 'dual'
  /** 译文对应的原附件 id / 文件名：同一文献有多个 PDF 时避免串用。 */
  sourceAttachmentId?: string
  sourceFileName?: string
  /** 译文排版引擎版本：参数升级后旧译文自动失效并重新生成。 */
  engineVersion?: number
  /** 生成译文时的术语表签名：术语集变化后旧译文自动失效，避免继续复用旧译名。 */
  glossarySignature?: string
}

type ImportRecord = {
  id: string
  name: string
  extension: string
  size: number
  source: string
  status: ImportStatus
  createdAt: number
  /** 阅读统计独立于 metadata，不与引用指标、最近导入机制耦合 */
  reading?: ReadingStats
  /** 每篇文献独立的标题语言偏好 */
  titleLanguage?: TitleLanguage
  /** 翻译结果单独缓存，绝不覆盖原始识别标题 */
  titleTranslations?: Record<string, string>
  metadataStatus?: MetadataStatus
  metadataStage?: MetadataStage
  metadataProgress?: number
  metadataMessage?: string
  metadata?: MetadataInfo
  metadataError?: string
  itemType?: 'journalArticle' | 'book' | 'bookChapter' | 'other'
  /** 文献抓取条目细分类型（学位论文/会议论文等），用于详情展示。 */
  literatureItemType?: LiteratureItemType
  identifierKind?: 'pdf' | 'bibtex' | 'ris' | 'endnote' | 'doi' | 'isbn' | 'clip' | 'imported' | 'literature' | 'zotero'
  doi?: string
  isbn?: string
  issn?: string
  publicationTitle?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  /** 标签（Zotero 条目标签等）：与关键词分开保存。 */
  tags?: string[]
  metadataSources?: string[]
  /** 抓取内容（网页 / 小红书）：原链接、来源站点与全部图片附件。 */
  link?: string
  isClip?: boolean
  /** 从文献库右键「移到文章库」移入文章库的条目：保留 PDF/元数据，归文章库管理。 */
  isArticleMoved?: boolean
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
  attachments?: Array<{ path: string; kind?: string }>
  /** 本地持久化的 PDF 附件；重启后仍可读，File 对象不再作为唯一来源。 */
  fileAttachments?: PersistedAttachment[]
  /** 用户手工修改过的字段：自动合并时绝不覆盖。 */
  manualFields?: string[]
  /** 标题/作者/年份高度相似但无法确证时的候选目标。 */
  duplicateOf?: string
  /** 二级文件管理栏：所属分类（可多分类）。 */
  collections?: string[]
  /** 二级文件管理栏：回收站软删除时间；有值表示在回收站。 */
  trashedAt?: number
  /** 手动拖动排序位次。 */
  order?: number
  /** 手动拖动归入的父条目。 */
  parentId?: string
  coverUrl?: string
  edition?: string
  parseError?: string
}

/**
 * 把 metadata 中的规范字段镜像到记录顶层字段。
 * 详情面板、列表检索与导出都可能读取顶层字段；识别完成后只写 metadata 会让
 * 顶层摘要/关键词/期刊/ISSN 保持旧值或空值，出现「信息区为什么还是空」的问题。
 * 顶层已有且 metadata 为空时保留顶层，绝不把已有值清空。
 */
function metadataTopLevelPatch(
  metadata: MetadataInfo | undefined,
  current?: ImportRecord
): Partial<ImportRecord> {  if (!metadata) return {}
  const patch: Partial<ImportRecord> = {}
  const assignText = (
    key:
      'doi' | 'issn' | 'publicationTitle' | 'publisher' | 'volume' | 'issue' | 'pages' | 'abstract',
    next?: string,
    previous?: string
  ): void => {
    const value = (next ?? '').trim() || (previous ?? '').trim()
    if (!value) return
    if (current && String(current[key] ?? '').trim() === value) return
    patch[key] = value
  }
  assignText('doi', metadata.doi, current?.doi)
  assignText('issn', metadata.issn, current?.issn)
  assignText('publicationTitle', metadata.journal, current?.publicationTitle)
  assignText('publisher', metadata.publisher, current?.publisher)
  assignText('volume', metadata.volume, current?.volume)
  assignText('issue', metadata.issue, current?.issue)
  assignText('pages', metadata.pages, current?.pages)
  assignText('abstract', metadata.abstract, current?.abstract)
  const keywords = (
    metadata.keywords?.length ? metadata.keywords : (metadata.originalKeywords ?? [])
  )
    .map((item) => String(item ?? '').trim())
    .filter(Boolean)
  if (keywords.length && JSON.stringify(current?.keywords ?? []) !== JSON.stringify(keywords)) {
    patch.keywords = keywords
  }
  return patch
}

/**
 * 文章库记录判定：抓取内容（网页 / 小红书 / 视频笔记）与本地导入文章。
 * 历史数据里文章与文献曾混存在同一列表；现在文章记录单独存放并单独管理。
 */
function isClipRecordOf(record: { isClip?: boolean; identifierKind?: string; isArticleMoved?: boolean }): boolean {
  return Boolean(record.isClip || record.identifierKind === 'clip' || record.identifierKind === 'imported')
}

/** 记录是否归文章库管理：剪藏/导入文章，以及从文献库右键「移到文章库」的条目。 */
function isArticleRecordOf(record: { isClip?: boolean; identifierKind?: string; isArticleMoved?: boolean }): boolean {
  return isClipRecordOf(record) || Boolean(record.isArticleMoved)
}

/** 文章库独立存储键：记录、收藏与文献库分开（分类 / 视图键见 fileManager）。 */
const ARTICLE_RECORDS_KEY = 'citeweave-article-records'
const ARTICLE_FAVORITES_KEY = 'citeweave-article-favorites'

/** 记录属于哪个库的收藏表。 */
function favoriteKeyForRecord(record: { isClip?: boolean; identifierKind?: string; isArticleMoved?: boolean }): string {
  return isArticleRecordOf(record) ? ARTICLE_FAVORITES_KEY : 'citeweave-favorites'
}

/** 读取收藏表（id -> true），供文件管理栏「收藏」视图计数与筛选。 */
function readFavoritesMap(key: string): Record<string, boolean> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(key) || '{}')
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

/** 把抓取记录（剪藏）转成文章库条目：保留正文、字幕、图片/视频附件、摘要、标签与链接。 */
function buildClipLibraryRecord(clip: ClipRecord): ImportRecord {
  const recordId = clip.libraryRecordId || `cliplib-${clip.draftId}`
  const siteLabel = clip.site === 'xiaohongshu' ? '小红书' : '网页'
  const yearMatch = (clip.publishedAt || '').match(/(19|20)\d{2}/)
  const summaryText = clip.summary || ''
  const totalSize = clip.images.reduce((sum, image) => sum + (image.size || 0), 0)
  // 来源标签识别：微信公众号文章自动带「公众号」标签，标签视图与筛选里可直接看到。
  const sourceTags =
    clipSourceOf({ link: clip.url, clipSite: clip.site, tags: clip.tags }).tone === 'wechat' &&
    !(clip.tags ?? []).some((tag) => tag === '公众号' || tag === '微信公众号')
      ? ['公众号']
      : []
  return {
    id: recordId,
    name: clip.title || clip.url,
    extension: 'clip',
    size: totalSize,
    source: clip.site === 'xiaohongshu' ? '小红书抓取' : '网页抓取',
    status: 'success',
    createdAt: Date.parse(clip.savedAt) || Date.now(),
    itemType: 'other',
    identifierKind: 'clip',
    // 摘要只放 AI 生成的摘要；没有生成摘要时留空，绝不把抓取正文截一段冒充摘要。
    abstract: summaryText,
    keywords: clip.tags,
    tags: [...(clip.tags ?? []), ...sourceTags],
    link: clip.url,
    isClip: true,
    clipSite: siteLabel,
    clipAuthor: clip.author,
    clipPublishedAt: clip.publishedAt,
    clipText: clip.text,
    clipImages: clip.images.map((image) => ({
      id: image.id,
      fileName: image.fileName,
      path: image.path,
      sha256: image.sha256,
      size: image.size,
      addedAt: image.addedAt,
      duplicate: false
    })),
    clipSnapshot: clip.snapshot
      ? {
          id: clip.snapshot.id,
          fileName: clip.snapshot.fileName,
          path: clip.snapshot.path,
          sha256: clip.snapshot.sha256,
          size: clip.snapshot.size,
          addedAt: clip.snapshot.addedAt,
          width: clip.snapshot.width,
          height: clip.snapshot.height
        }
      : undefined,
    clipVideo: clip.video
      ? { durationSec: clip.video.durationSec, width: clip.video.width, height: clip.video.height }
      : undefined,
    metadataStatus: 'success',
    metadataStage: 'complete',
    metadataProgress: 100,
    manualFields: [],
    collections: [],
    metadata: {
      title: clip.title || clip.url,
      authors: clip.author ? [clip.author] : [],
      year: yearMatch ? yearMatch[0] : '',
      journal: siteLabel,
      doi: '',
      abstract: summaryText,
      keywords: clip.tags,
      originalKeywords: clip.tags,
      publisher: '',
      volume: '',
      issue: '',
      pages: '',
      source: siteLabel,
      fieldSources: {
        title: 'clip',
        authors: 'clip',
        abstract: summaryText ? 'ai' : 'clip',
        keywords: 'clip'
      },
      queriedAt: clip.savedAt,
      textExtractionStatus: 'success',
      matchStatus: 'skipped',
      confidence: 1,
      matched: false,
      citationMetrics: []
    }
  }
}

type ReferenceInput = {
  itemType: 'journalArticle' | 'book' | 'bookChapter' | 'other'
  title: string
  authors: string[]
  year: string
  publicationTitle?: string
  doi?: string
  isbn?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  attachments?: Array<{ path: string; kind?: string }>
  coverUrl?: string
  edition?: string
  parseError?: string
}

type ReferenceFormatName = 'BibTeX' | 'RIS' | 'EndNote Tagged' | 'EndNote XML'

type ContextMenuState = {
  id: string
  source: 'current' | 'recent'
  x: number
  y: number
}

const supportedExtensions = new Set([
  'pdf',
  'epub',
  'doc',
  'docx',
  'txt',
  'md',
  'bib',
  'ris',
  'enw',
  'ciw',
  'xml'
])

const referenceExtensions = new Set(['bib', 'ris', 'enw', 'ciw', 'xml'])

const identifierErrorLabels: Record<string, string> = {
  'invalid-format': '格式校验失败',
  'invalid-checksum': 'ISBN 校验失败',
  'http-404': '数据源未收录（HTTP 404）',
  'http-429': '数据源限流（HTTP 429）',
  'http-error': '数据源暂时不可用',
  network: '网络查询失败',
  'not-found': '未找到匹配记录',
  parse: '元数据格式解析失败'
}

const navGroups = [
  {
    title: '文献管理',
    items: [
      { id: 'library', label: '文献库', icon: 'library' },
      { id: 'articles', label: '文章库', icon: 'articles' }
    ]
  },
  {
    title: '知识整理',
    items: [
      { id: 'relations', label: '关联', icon: 'relations' },
      { id: 'quicknotes', label: '随记', icon: 'notes' }
    ]
  },
  {
    title: '学术写作',
    items: [
      { id: 'writing', label: '写作', icon: 'writing' },
      { id: 'citation', label: '引用', icon: 'citation' }
    ]
  },
  {
    title: '社区与扩展',
    items: [
      { id: 'community', label: '社区', icon: 'community' },
      { id: 'sync', label: '同步', icon: 'sync' },
      { id: 'plugins', label: '插件', icon: 'plugins' }
    ]
  }
]

function SidebarIcon({ name }: { name: string }) {
  const paths: Record<string, ReactNode> = {
    import: (
      <>
        <path d="M12 3v12" />
        <path d="m7 10 5 5 5-5" />
        <path d="M4 17v3h16v-3" />
      </>
    ),
    export: (
      <>
        <path d="M12 15V3" />
        <path d="m7 8 5-5 5 5" />
        <path d="M4 17v3h16v-3" />
      </>
    ),
    library: (
      <>
        <path d="m12 3 9 5-9 5-9-5 9-5Z" />
        <path d="m3 12 9 5 9-5" />
        <path d="m3 16 9 5 9-5" />
      </>
    ),
    articles: (
      <>
        <path d="M5 4h11a2 2 0 0 1 2 2v13a2 2 0 0 0 2-2V8h-2" />
        <path d="M5 4a1 1 0 0 0-1 1v13a2 2 0 0 0 2 2h13" />
        <path d="M8 9h7M8 13h7M8 17h4" />
      </>
    ),
    notes: (
      <>
        <path d="M5 3h10l4 4v14H5z" />
        <path d="M15 3v5h4" />
        <path d="M8 12h8M8 16h8" />
      </>
    ),
    writing: (
      <>
        <path d="M4 20h4L19 9l-4-4L4 16z" />
        <path d="m13.5 6.5 4 4" />
        <path d="M4 20v-4" />
      </>
    ),
    relations: (
      <>
        <circle cx="12" cy="5" r="2.3" />
        <circle cx="5" cy="18" r="2.3" />
        <circle cx="19" cy="18" r="2.3" />
        <circle cx="12" cy="12.5" r="1.7" />
        <path d="M12 7.3v3.5M10.6 13.7 6.6 16.5M13.4 13.7l4 2.8M7.1 16.9l3.4-3.4M16.9 16.9l-3.4-3.4" />
      </>
    ),
    citation: (
      <>
        <path d="M4 7h6v6H4zM14 7h6v6h-6z" />
        <path d="M7 13v3a3 3 0 0 1-3 3M17 13v3a3 3 0 0 1-3 3" />
      </>
    ),
    community: (
      <>
        <circle cx="9" cy="8" r="3" />
        <circle cx="17" cy="9" r="2.5" />
        <path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6" />
        <path d="M16 14c2.8 0 5 2.2 5 5" />
      </>
    ),
    sync: (
      <>
        <path d="M4 11a8 8 0 0 1 14.9-4" />
        <path d="m14.5 6 4.4 1-1.4 4" />
        <path d="M20 13a8 8 0 0 1-14.9 4" />
        <path d="m9.5 18-4.4-1 1.4-4" />
      </>
    ),
    plugins: (
      <>
        <path d="M13 3H8v5H5a2 2 0 0 0-2 2v4h5v5h4v-3a2 2 0 1 1 4 0v3h3v-6h2V9h-5V6a3 3 0 0 0-3-3Z" />
      </>
    ),
    back: (
      <>
        <path d="m15 18-6-6 6-6M9 12h12" />
      </>
    ),
    collapse: (
      <>
        <path d="m15 18-6-6 6-6M20 4v16" />
      </>
    ),
    expand: (
      <>
        <path d="m9 18 6-6-6-6M20 4v16" />
      </>
    ),
    file: (
      <>
        <path d="M5 3h10l4 4v14H5z" />
        <path d="M15 3v5h4M8 13h8M8 17h6" />
      </>
    ),
    folder: (
      <>
        <path d="M3 6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      </>
    ),
    database: (
      <>
        <ellipse cx="12" cy="5" rx="8" ry="3" />
        <path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" />
      </>
    ),
    link: (
      <>
        <path d="M10 13a5 5 0 0 0 7.1 0l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7" />
        <path d="M14 11a5 5 0 0 0-7.1 0l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7" />
      </>
    ),
    upload: (
      <>
        <path d="M12 16V4M7 9l5-5 5 5M4 17v3h16v-3" />
      </>
    ),
    settings: (
      <>
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1-1.55V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.55 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.55 1Z" />
      </>
    )
  }

  return (
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function formatKind(item: ImportRecord): string {
  switch (item.identifierKind) {
    case 'bibtex':
      return 'BibTeX'
    case 'ris':
      return 'RIS'
    case 'endnote':
      return 'EndNote'
    case 'doi':
      return 'DOI'
    case 'isbn':
      return 'ISBN'
    case 'clip':
      return '剪藏'
    case 'literature':
      return '文献抓取'
    case 'pdf':
      return 'PDF'
    default:
      return item.extension.toUpperCase()
  }
}

// 结构化文献数据复用现有 MetadataInfo 展示层，不伪造 PDF 文本层识别信息。
function buildMetadataFromReference(entry: ReferenceInput, sourceLabel: string): MetadataInfo {
  return {
    title: entry.title,
    authors: entry.authors ?? [],
    year: entry.year ?? '',
    journal: entry.publicationTitle ?? '',
    doi: entry.doi ?? '',
    abstract: entry.abstract ?? '',
    keywords: entry.keywords ?? [],
    publisher: entry.publisher ?? '',
    volume: entry.volume ?? '',
    issue: entry.issue ?? '',
    pages: entry.pages ?? '',
    source: sourceLabel,
    fieldSources: { title: sourceLabel, authors: sourceLabel, year: sourceLabel },
    queriedAt: new Date().toISOString(),
    textExtractionStatus: 'failed',
    matchStatus: 'skipped',
    confidence: 100,
    matched: false,
    citationMetrics: []
  }
}

function referenceIdentifierKind(format: ReferenceFormatName): ImportRecord['identifierKind'] {
  if (format === 'BibTeX') return 'bibtex'
  if (format === 'RIS') return 'ris'
  return 'endnote'
}

function kindFromExtension(extension: string): ImportRecord['identifierKind'] {
  if (extension === 'bib') return 'bibtex'
  if (extension === 'ris') return 'ris'
  if (extension === 'enw' || extension === 'ciw' || extension === 'xml') return 'endnote'
  return undefined
}

function formatTime(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  })
}

function StatusIndicator({ status }: { status: ImportStatus }) {
  if (status === 'processing') {
    return (
      <div className="file-status processing">
        <svg className="sun-spinner" viewBox="0 0 32 32">
          {Array.from({ length: 12 }).map((_, index) => (
            <line
              key={index}
              x1="16"
              y1="3"
              x2="16"
              y2="7"
              transform={`rotate(${index * 30} 16 16)`}
            />
          ))}
          <circle cx="16" cy="16" r="3" />
        </svg>
        <span>正在检查</span>
      </div>
    )
  }

  if (status === 'partial') {
    return (
      <div className="file-status partial">
        <span className="status-dot" />
        <span>部分解析</span>
      </div>
    )
  }

  return (
    <div className={`file-status ${status}`}>
      <span className="status-dot" />
      <span>{status === 'success' ? '已接收' : '导入失败'}</span>
    </div>
  )
}

function MetadataStatusIndicator({ item }: { item: ImportRecord }) {
  const status = item.metadataStatus ?? 'pending'

  if (status === 'processing') {
    return (
      <div className="metadata-status processing">
        <svg className="sun-spinner" viewBox="0 0 32 32">
          {Array.from({ length: 12 }).map((_, index) => (
            <line
              key={index}
              x1="16"
              y1="3"
              x2="16"
              y2="7"
              transform={`rotate(${index * 30} 16 16)`}
            />
          ))}
          <circle cx="16" cy="16" r="3" />
        </svg>
        <span>识别中</span>
      </div>
    )
  }

  if (status === 'success') {
    return (
      <div className="metadata-status success">
        <span className="status-dot" />
        <span>已完成</span>
      </div>
    )
  }

  if (status === 'partial') {
    return (
      <div className="metadata-status partial">
        <span className="status-dot" />
        <span>部分识别</span>
      </div>
    )
  }

  if (status === 'failed' || status === 'interrupted') {
    return (
      <div className={`metadata-status failed ${status}`}>
        <span className="status-dot" />
        <span>{status === 'interrupted' ? '识别中断' : '识别失败'}</span>
      </div>
    )
  }

  return (
    <div className="metadata-status pending">
      <span className="status-dot" />
      <span>待识别</span>
    </div>
  )
}

const metadataSteps: { id: MetadataStage; label: string; threshold: number }[] = [
  { id: 'reading', label: '读取 PDF', threshold: 12 },
  { id: 'extracting', label: '提取文本', threshold: 32 },
  { id: 'doi', label: '检测 DOI', threshold: 48 },
  { id: 'matching', label: '匹配学术数据库', threshold: 78 },
  { id: 'validating', label: '交叉验证', threshold: 96 }
]

type CitationView = {
  text: string
  state: 'success' | 'failed' | 'unsupported' | 'pending' | 'never'
  error?: string
}

// 新鲜度分档只依赖最近成功时间，绝不因为数据较旧就判定引用次数错误或清空它。
// 与 main/metadata/metadataService.ts 的 citationFreshness 保持同一组边界。
function citationFreshnessLabel(lastSuccessfulAt?: string): string {
  if (!lastSuccessfulAt) return '无成功记录'
  const timestamp = Date.parse(lastSuccessfulAt)
  if (!Number.isFinite(timestamp)) return '无成功记录'
  const day = 24 * 60 * 60 * 1000
  const age = Math.max(0, Date.now() - timestamp)
  if (age < day) return '最新'
  if (age < 7 * day) return '正常'
  if (age < 30 * day) return '可能过期'
  return '数据较旧'
}

const citationStatusLabel: Record<CitationMetric['status'], string> = {
  success: '获取成功',
  failed: '获取失败',
  unsupported: '暂未接入'
}

// 引用指标展示：
// - 有历史成功数据时始终展示最后一次成功获取的引用次数（含真实 0 次）；
// - 同时展示最近成功获取时间、新鲜度与当前查询状态；
// - 最近一次刷新失败但仍有缓存时，明确提示「正在显示缓存数据」；
// - 无历史成功数据时按实际状态显示获取失败 / 正在获取 / 尚未查询；
// - Google Scholar 固定「暂未接入」，绝不显示成 failed。
function renderCitationMetric(metric: CitationMetric | undefined): CitationView {
  if (!metric) return { text: '尚未查询', state: 'never' }
  if (metric.status === 'unsupported') {
    return { text: '暂未接入', state: 'unsupported', error: metric.note ?? metric.error }
  }

  const count = citationCachedCount(metric)
  const successTime = citationSuccessTime(metric)
  const attemptTime = citationAttemptTime(metric)
  const statusText = citationStatusLabel[metric.status]

  if (typeof count === 'number') {
    const notes: string[] = []
    if (metric.status === 'failed' || metric.fromCache) notes.push('正在显示缓存数据')
    if (successTime) {
      notes.push(
        `最近成功获取：${new Date(successTime).toLocaleString('zh-CN')} · ${citationFreshnessLabel(successTime)}`
      )
    }
    notes.push(`当前查询状态：${statusText}${metric.error ? `（${metric.error}）` : ''}`)
    if (metric.note) notes.push(metric.note)
    return {
      text: `${count.toLocaleString('zh-CN')} 次`,
      state: 'success',
      error: notes.join('\n')
    }
  }

  if (metric.status === 'failed') {
    const notes = [
      metric.error,
      attemptTime ? `最近查询：${new Date(attemptTime).toLocaleString('zh-CN')}` : ''
    ].filter(Boolean)
    return { text: '获取失败', state: 'failed', error: notes.join('\n') }
  }
  if (attemptTime) return { text: '正在获取', state: 'pending' }
  return { text: '尚未查询', state: 'never' }
}

function latestCitationTime(metrics: CitationMetric[] | undefined): CitationView {
  if (!metrics || metrics.length === 0) return { text: '尚未查询', state: 'never' }
  const successTimes = metrics
    .map(citationSuccessTime)
    .filter((time): time is string => Boolean(time))
    .sort()
  const latest = successTimes[successTimes.length - 1]
  const attempted = metrics.map(citationAttemptTime).filter(Boolean).sort().pop()
  const statusNotes = metrics
    .filter((metric) => metric.status !== 'unsupported')
    .map((metric) => `${metric.source}：${citationStatusLabel[metric.status]}`)

  if (latest) {
    return {
      text: `${new Date(latest).toLocaleString('zh-CN')} · ${citationFreshnessLabel(latest)}`,
      state: 'success',
      error: [
        attempted ? `最近查询：${new Date(attempted).toLocaleString('zh-CN')}` : '',
        ...statusNotes
      ]
        .filter(Boolean)
        .join('\n')
    }
  }
  return attempted
    ? {
        text: new Date(attempted).toLocaleString('zh-CN'),
        state: 'failed',
        error: ['尚无成功获取记录', ...statusNotes].join('\n')
      }
    : { text: '尚未查询', state: 'never' }
}

function MetadataDetails({
  item,
  onRetry,
  retrying,
  onRefreshCitations,
  refreshingCitations
}: {
  item: ImportRecord
  onRetry: (item: ImportRecord) => void
  retrying: boolean
  onRefreshCitations: (item: ImportRecord) => void
  refreshingCitations: boolean
}) {
  const status = item.metadataStatus ?? 'pending'
  const isProcessing = status === 'processing'
  const metadata = item.metadata
  const progress = item.metadataProgress ?? 0
  const citationMetrics = metadata?.citationMetrics ?? []
  const showCitationData = hasCitationData(citationMetrics)
  const citationOf = (source: CitationMetric['source']) =>
    citationMetrics.find((metric) => metric.source === source)

  const fieldLabels: Record<string, string> = {
    title: '标题',
    authors: '作者',
    year: '年份',
    journal: '期刊 / 会议',
    doi: 'DOI',
    publisher: '出版商',
    volume: '卷',
    issue: '期',
    pages: '页码',
    abstract: '摘要',
    keywords: '关键词',
    source: '元数据来源'
  }

  const sourceTooltip = metadata
    ? [
        ...Object.entries(metadata.fieldSources ?? {}).map(
          ([key, value]) => `${fieldLabels[key] ?? key}：${value}`
        ),
        ...(metadata.originalTitle?.trim()
          ? [`文档原始标题：${metadata.originalTitle.trim()}`]
          : []),
        ...(metadata.databaseTitle?.trim()
          ? [`数据库标准标题：${metadata.databaseTitle.trim()}`]
          : []),
        `文本层：${metadata.textExtractionStatus === 'success' ? '提取成功' : metadata.textExtractionStatus === 'ocr' ? '本地 OCR 识别（扫描版）' : '未提取到文本（可能需要 OCR）'}`,
        `数据库匹配：${metadata.matchStatus === 'success' ? '成功' : metadata.matchStatus === 'failed' ? '未匹配' : '未查询'}`,
        `查询时间：${metadata.queriedAt ? new Date(metadata.queriedAt).toLocaleString('zh-CN') : '未查询'}`,
        ...(typeof metadata.citationCount === 'number' ||
        typeof metadata.referenceCount === 'number'
          ? [
              `学术指标（不参与识别判定）：引用 ${metadata.citationCount ?? '未识别'} · 参考文献 ${metadata.referenceCount ?? '未识别'}`
            ]
          : [])
      ].join('\n')
    : ''

  if (isProcessing) {
    return (
      <div className="metadata-detail" onClick={(event) => event.stopPropagation()}>
        <div className="metadata-progress-heading">
          <span>{item.metadataMessage || '正在识别文献元数据…'}</span>
          <strong>{progress}%</strong>
        </div>
        <div className="metadata-progress-track">
          <div className="metadata-progress-fill" style={{ width: `${progress}%` }} />
        </div>
        <div className="metadata-steps">
          {metadataSteps.map((step) => {
            const done = progress >= step.threshold
            const active =
              !done &&
              progress < step.threshold &&
              metadataSteps.findIndex((candidate) => candidate.id === step.id) ===
                metadataSteps.findIndex((candidate) => candidate.threshold > progress)

            return (
              <div
                className={`metadata-step ${done ? 'done' : ''} ${active ? 'active' : ''}`}
                key={step.id}
              >
                <span className="metadata-step-mark">{done ? '✓' : active ? '◉' : '○'}</span>
                <span>{step.label}</span>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const metaTitle = metadata?.title?.trim() ?? ''
  const metaAuthors = (metadata?.authors ?? []).filter((name) => name.trim())
  const metaYear = metadata?.year?.trim() ?? ''
  const metaJournal = metadata?.journal?.trim() ?? ''
  const metaDoi = metadata?.doi?.trim() ?? ''
  const metaPublisher = metadata?.publisher?.trim() ?? ''
  const metaSource = metadata?.source?.trim() ?? ''
  const metaVolIssuePages = [metadata?.volume, metadata?.issue, metadata?.pages]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(' / ')
  const hasConfidence = Boolean(
    metadata && (metadata.matched || typeof metadata.completeness === 'number')
  )
  const hasMetadataRows = Boolean(
    metaTitle ||
    metaAuthors.length ||
    metaYear ||
    metaJournal ||
    metaDoi ||
    metaPublisher ||
    metaVolIssuePages ||
    metaSource ||
    hasConfidence
  )
  const citationRows: Array<{ label: string; view: CitationView }> = [
    { label: 'Google Scholar 被引次数', metric: citationOf('Google Scholar') },
    { label: 'OpenAlex 被引次数', metric: citationOf('OpenAlex') },
    { label: 'Semantic Scholar 被引次数', metric: citationOf('Semantic Scholar') }
  ]
    .filter(({ metric }) => citationValidCount(metric) !== undefined)
    .map(({ label, metric }) => ({ label, view: renderCitationMetric(metric) }))
  if (showCitationData) {
    citationRows.push({ label: '引用数据更新时间', view: latestCitationTime(citationMetrics) })
  }

  return (
    <div className="metadata-detail" onClick={(event) => event.stopPropagation()}>
      {metadata ? (
        hasMetadataRows ? (
          <div className="metadata-fields">
            {metaTitle && (
              <div className="metadata-field">
                <span>标题</span>
                <strong>{metaTitle}</strong>
              </div>
            )}
            {metaAuthors.length > 0 && (
              <div className="metadata-field">
                <span>作者</span>
                <strong>{metaAuthors.join('; ')}</strong>
              </div>
            )}
            {metaYear && (
              <div className="metadata-field">
                <span>年份</span>
                <strong>{metaYear}</strong>
              </div>
            )}
            {metaJournal && (
              <div className="metadata-field">
                <span>期刊 / 会议</span>
                <strong>{metaJournal}</strong>
              </div>
            )}
            {metaDoi && (
              <div className="metadata-field metadata-field-doi">
                <span>DOI</span>
                <strong>{metaDoi}</strong>
              </div>
            )}
            {metaPublisher && (
              <div className="metadata-field">
                <span>出版商</span>
                <strong>{metaPublisher}</strong>
              </div>
            )}
            {metaVolIssuePages && (
              <div className="metadata-field">
                <span>卷 / 期 / 页码</span>
                <strong>{metaVolIssuePages}</strong>
              </div>
            )}
            {metaSource && (
              <div className="metadata-field metadata-field-source">
                <span>元数据来源</span>
                <details className="metadata-source-details">
                  <summary title={sourceTooltip || '暂无来源明细'}>{metaSource}</summary>
                  <div className="metadata-source-detail-list">
                    {sourceTooltip ? (
                      sourceTooltip.split('\n').map((line) => <span key={line}>{line}</span>)
                    ) : (
                      <span>暂无来源明细</span>
                    )}
                  </div>
                </details>
              </div>
            )}
            {hasConfidence && metadata && (
              <div className="metadata-field">
                <span>匹配可信度</span>
                <strong>
                  {metadata.matched
                    ? `${metadata.confidence}% · 数据库已匹配`
                    : typeof metadata.completeness === 'number'
                      ? `数据库未匹配 · 本地识别完整度 ${metadata.completeness}%`
                      : '数据库未匹配'}
                </strong>
              </div>
            )}
          </div>
        ) : (
          <div className="metadata-error-message">未提取到可展示的元数据字段。</div>
        )
      ) : (
        <div className="metadata-error-message">
          {item.metadataError || '尚未获得可用的元数据。'}
        </div>
      )}

      {metadata && showCitationData && citationRows.length > 0 && (
        <>
          <div className="citation-divider" />
          <div className="citation-heading">
            <h4>引用指标</h4>
            <button
              className={`citation-refresh-button ${refreshingCitations ? 'is-refreshing' : ''}`}
              type="button"
              disabled={refreshingCitations}
              title={refreshingCitations ? '正在刷新引用数据' : '从数据源重新获取引用次数'}
              onClick={(event) => {
                event.stopPropagation()
                onRefreshCitations(item)
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                <path d="M20 4v7h-7" />
              </svg>
              <span>{refreshingCitations ? '正在刷新' : '刷新引用数据'}</span>
            </button>
          </div>
          <div className="metadata-fields citation-fields">
            {citationRows.map(({ label, view }) => (
              <div className="metadata-field" key={label}>
                <span>{label}</span>
                <strong className="citation-value">
                  <span className={`citation-dot ${view.state}`} />
                  {view.text}
                </strong>
                {view.error
                  ?.split('\n')
                  .filter(Boolean)
                  .map((line, index) => (
                    <small
                      key={line}
                      className={
                        line.startsWith('正在显示缓存数据')
                          ? 'citation-cache-note'
                          : view.state === 'failed' && index === 0
                            ? 'citation-error'
                            : 'citation-note'
                      }
                    >
                      {line}
                    </small>
                  ))}
              </div>
            ))}
          </div>
        </>
      )}
      <JournalMetricsPanel item={item} />
      {metadata && status === 'failed' && (
        <div className="metadata-error-message failed">
          识别失败：未能从 PDF 中提取到有效元数据，本地 OCR 也未识别出可用文本。
        </div>
      )}
      {status === 'interrupted' && (
        <div className="metadata-error-message interrupted">
          识别中断：上次识别未完成时软件已关闭。已保留已提取的字段，不会自动标记为成功。
        </div>
      )}
      {/* 旧记录不会自动重算；所有 PDF 都允许重新选择原文件走同一条识别链路。 */}
      {(status === 'interrupted' || item.extension === 'pdf') && (
        <button
          className="metadata-retry-button"
          type="button"
          disabled={retrying}
          onClick={(event) => {
            event.stopPropagation()
            onRetry(item)
          }}
        >
          {retrying ? '正在重新识别…' : '重新识别'}
        </button>
      )}
    </div>
  )
}

/** 读取当前运行时（内置模型或本机 Codex / Claude CLI）对应的 AI 接口配置。 */
function readAiConfig(): {
  baseURL: string
  apiKey: string
  model: string
  runtime?: 'codex' | 'claude'
} | null {
  return readRuntimeAiConfig()
}

// 右侧面板可占用的最大宽度：按当前真实布局测量，保证中间文献列表至少保留 420px，
// 这样右侧边栏拖动时中间区域能同步伸缩而不会被覆盖。
function measureMaxDetailWidth(minWidth: number): number {
  const appWidth =
    document.querySelector('.app-shell')?.getBoundingClientRect().width || window.innerWidth
  const sidebarWidthNow =
    document.querySelector('aside.sidebar')?.getBoundingClientRect().width ?? 0
  const dockWidth =
    document.querySelector('.sidebar-collapse-dock')?.getBoundingClientRect().width ?? 0
  const railWidth =
    document.querySelector('.right-sidebar-rail')?.getBoundingClientRect().width ?? 0
  // 5px 拖动条 + 1px 右边栏左边框
  const resizerWidth = 6
  return Math.max(minWidth, appWidth - sidebarWidthNow - dockWidth - railWidth - resizerWidth - 420)
}

function App() {
  const [activeItem, setActiveItem] = useState('library')
  // 启动同步检测：与安卓端同一套逻辑 —— 仅在云端有另一端推送的新版本时跳框，点「确定」才合并并推送。
  useEffect(() => {
    let cancelled = false
    const timer = window.setTimeout(() => {
      if (cancelled) return
      void runDesktopSync('startup').catch(() => undefined)
    }, 1500)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [])
  // 随记快捷键兜底（全局快捷键由主进程注册，软件内外均生效；这里保证注册失败时软件内也能唤出）。
  useEffect(() => {
    const onQuickNoteKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        void window.api.quickNoteOpen({ kind: 'standalone' })
      }
    }
    window.addEventListener('keydown', onQuickNoteKey)
    return () => window.removeEventListener('keydown', onQuickNoteKey)
  }, [])
  // 把「设置 → AI」的对话运行时同步给主进程重排服务（Codex/Claude CLI 或云端模型），
  // 供手机端派活时选择「AI 增强」使用。
  useEffect(() => {
    const sync = (): void => {
      const cfg = readRuntimeAiConfig()
      void window.api
        .reflowSetAiConfig?.(
          cfg
            ? {
                runtime: cfg.runtime === 'codex' ? 'codex' : cfg.runtime === 'claude' ? 'claude' : 'builtin',
                model: cfg.model || undefined,
                baseURL: cfg.baseURL || undefined,
                apiKey: cfg.apiKey || undefined
              }
            : null
        )
        .catch(() => undefined)
    }
    sync()
    window.addEventListener('focus', sync)
    return () => window.removeEventListener('focus', sync)
  }, [])
  // 设置页面在右侧主工作区打开；点击其它侧边栏项或齿轮即可切换。
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<
    'translation' | 'ai' | 'ocr' | 'paths' | 'about'
  >('about')

  // 右侧边栏可调节宽度：最小 320、最大 900，自适应窗口宽度避免中间出现断层。
  const DETAIL_MIN_WIDTH = 320
  const DETAIL_MAX_WIDTH = 900
  const SIDEBAR_MIN_WIDTH = 220
  const SIDEBAR_MAX_WIDTH = 420

  const [detailWidth, setDetailWidth] = useState(() => {
    const saved = Number(localStorage.getItem('citeweave-detail-width'))
    return Number.isFinite(saved) && saved >= DETAIL_MIN_WIDTH
      ? Math.min(saved, DETAIL_MAX_WIDTH)
      : 460
  })
  const detailResizeRef = useRef<{ x: number; width: number } | null>(null)

  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = Number(localStorage.getItem('citeweave-sidebar-width'))
    return saved >= SIDEBAR_MIN_WIDTH && saved <= SIDEBAR_MAX_WIDTH ? saved : 280
  })

  const [isCollapsed, setIsCollapsed] = useState(false)
  const [isResizing, setIsResizing] = useState(false)

  // 二级文件管理栏：点击「文献库」进入，左侧切换为文件管理栏。
  const [fileManagerMode, setFileManagerMode] = useState(false)
  const [fileManagerView, setFileManagerView] = useState<LibraryViewKey>({ kind: 'all' })
  const [collections, setCollections] = useState<string[]>(() => readCollections('library'))
  const [collectionTree, setCollectionTree] = useState<CollectionTree>(() => readCollectionTree('library'))
  const [viewMode, setViewMode] = useState<LibraryViewMode>(() => readViewMode('library'))
  // 文章库独立的管理状态：分类、分类树、列表视图、文件管理栏视图与文献库分开。
  const [articleFileManagerView, setArticleFileManagerView] = useState<LibraryViewKey>({ kind: 'all' })
  const [articleCollections, setArticleCollections] = useState<string[]>(() => readCollections('articles'))
  const [articleCollectionTree, setArticleCollectionTree] = useState<CollectionTree>(() => readCollectionTree('articles'))
  const [articleViewMode, setArticleViewMode] = useState<LibraryViewMode>(() => readViewMode('articles'))

  // 文献库 / 文章库的收藏表：文件管理栏「收藏」视图计数与列表筛选共用，收藏变化时刷新。
  const [favoritesTick, setFavoritesTick] = useState(0)
  useEffect(() => {
    const bump = (): void => setFavoritesTick((value) => value + 1)
    window.addEventListener('citeweave-favorites-changed', bump)
    window.addEventListener('storage', bump)
    return () => {
      window.removeEventListener('citeweave-favorites-changed', bump)
      window.removeEventListener('storage', bump)
    }
  }, [])
  const libraryFavorites = useMemo(() => readFavoritesMap('citeweave-favorites'), [favoritesTick])
  const articleFavorites = useMemo(() => readFavoritesMap(ARTICLE_FAVORITES_KEY), [favoritesTick])
  // 写作工作区：论文列表 / 分类 / 收藏 / 回收站 / 全屏编辑器状态。
  const writing = useWritingWorkspace()
  // 随记工作区：与文献库一致的文件管理（我的随记 / 分类 / 标签 / 收藏 / 回收站）。
  const quickNotes = useQuickNotesWorkspace()

  // 右侧边栏（Zotero 风格）：竖排按钮条在最右侧外侧，信息 / 浏览器 / 菜单 / 插件 / 下载。
  const [rightSidebarOpen, setRightSidebarOpen] = useState(true)
  const [rightTool, setRightTool] = useState<RightTool>('detail')
  const [browserPendingUrl, setBrowserPendingUrl] = useState('')
  const [browserNavToken, setBrowserNavToken] = useState(0)

  // 官方可选插件状态与内置能力分开管理：入口只由插件安装/启用状态决定。
  const [installedPlugins, setInstalledPlugins] = useState<InstalledPlugin[]>([])
  const refreshInstalledPlugins = useCallback(() => {
    void window.api
      .pluginList()
      .then((list) => setInstalledPlugins(list))
      .catch(() => setInstalledPlugins([]))
  }, [])
  useEffect(() => {
    refreshInstalledPlugins()
    const off = window.api.onPluginsChanged(refreshInstalledPlugins)
    const onFocus = () => refreshInstalledPlugins()
    window.addEventListener('focus', onFocus)
    return () => {
      off()
      window.removeEventListener('focus', onFocus)
    }
  }, [refreshInstalledPlugins])
  // 桌面启动器已拆为官方可选插件：未安装、禁用或卸载时入口必须消失。
  const launcherEnabled = installedPlugins.some(
    (plugin) => plugin.manifest.id === OFFICIAL_PLUGIN_IDS.desktopLauncher && plugin.enabled && !plugin.error
  )
  const linkImportEnabled = installedPlugins.some(
    (plugin) => plugin.manifest.id === OFFICIAL_PLUGIN_IDS.linkToMarkdown && plugin.enabled && !plugin.error
  )
  const linkReaderEnabled = installedPlugins.some(
    (plugin) => plugin.manifest.id === OFFICIAL_PLUGIN_IDS.linkReader && plugin.enabled && !plugin.error
  )
  useEffect(() => {
    if (!launcherEnabled && rightTool === 'launcher') setRightTool('detail')
    if (!linkImportEnabled && rightTool === 'linkImport') setRightTool('detail')
    if (!linkReaderEnabled && rightTool === 'linkReader') setRightTool('detail')
  }, [launcherEnabled, linkImportEnabled, linkReaderEnabled, rightTool])

  const resizeStart = useRef({ x: 0, width: 280 })

  const documentInput = useRef<HTMLInputElement>(null)
  const referenceInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  /** 文章库专属：本地 Markdown / TXT / HTML 文章导入。 */
  const articleInput = useRef<HTMLInputElement>(null)

  const [currentBatch, setCurrentBatch] = useState<ImportRecord[]>([])
  const [expandedFileId, setExpandedFileId] = useState<string | null>(null)

  // 文献库记录（文献 / PDF / 题录）：只存文献，不再混放文章。
  const [recentImports, setRecentImports] = useState<ImportRecord[]>(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem('citeweave-recent-imports') || '[]')
      return Array.isArray(parsed) ? (parsed as ImportRecord[]).filter((item) => !isArticleRecordOf(item)) : []
    } catch {
      return []
    }
  })
  // 文章库记录（抓取内容 / 本地导入文章）：独立存储键与管理状态，与文献库互不影响。
  const [articleRecords, setArticleRecords] = useState<ImportRecord[]>(() => {
    const merged: ImportRecord[] = []
    const seen = new Set<string>()
    const push = (items: unknown[], onlyClip: boolean) => {
      for (const raw of items) {
        const item = raw as ImportRecord
        if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue
        if (onlyClip && !isClipRecordOf(item)) continue
        seen.add(item.id)
        merged.push(item)
      }
    }
    try {
      const stored = JSON.parse(localStorage.getItem(ARTICLE_RECORDS_KEY) || '[]')
      if (Array.isArray(stored)) push(stored, false)
    } catch { /* 损坏时按空库处理 */ }
    try {
      // 旧版本把文章与文献混存在 citeweave-recent-imports 里：启动时把文章部分迁到文章库。
      const legacy = JSON.parse(localStorage.getItem('citeweave-recent-imports') || '[]')
      if (Array.isArray(legacy)) push(legacy, true)
    } catch { /* 忽略旧数据解析失败 */ }
    return merged
  })

  const [doi, setDoi] = useState('')
  const [importNotice, setImportNotice] = useState('')
  const [isDragOver, setIsDragOver] = useState(false)
  // 疑似重复确认队列：检测到相似条目时弹窗让用户决定是否合并，绝不自动合并。
  const [duplicateQueue, setDuplicateQueue] = useState<
    Array<{ sourceId: string; targetId: string }>
  >([])

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const retryInput = useRef<HTMLInputElement>(null)
  const retryTargetId = useRef<string | null>(null)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [refreshingCitationId, setRefreshingCitationId] = useState<string | null>(null)

  // 文章 / 视频笔记全屏编辑：双击条目或点「全屏编辑」进入，右侧详情栏只做概览。
  const [clipEditorId, setClipEditorId] = useState<string | null>(null)
  /** 已打开的文章阅读标签（与 PDF 阅读器的文献标签一样可同时打开多篇并切换） */
  const [clipTabs, setClipTabs] = useState<ReaderTabInfo[]>([])

  // --- 文献库阅读器：双击 PDF 才打开，计时与缓存独立于导入记录展示 ---
  const [readerRecordId, setReaderRecordId] = useState<string | null>(null)
  const [readerAttachmentId, setReaderAttachmentId] = useState<string | null>(null)
  const [notesFullscreen, setNotesFullscreen] = useState<{
    recordId: string
    docKey: string
    title: string
    page: number
    noteId: string | null
  } | null>(null)

  const openNotesFullscreen = (
    record: LibraryRecord,
    docKey: string,
    noteId?: string,
    page?: number
  ) => {
    setNotesFullscreen({
      recordId: record.id,
      docKey,
      title: record.metadata?.title?.trim() || record.name || '未命名文献',
      page: page && page > 0 ? page : record.reading?.lastReadPage || 1,
      noteId: noteId ?? null
    })
  }
  const [readerInitialPage, setReaderInitialPage] = useState<number | undefined>(undefined)
  /** 已打开的文献标签（Zotero 风格）：返回文献库后保留，可随时切回。 */
  const [readerTabs, setReaderTabs] = useState<ReaderTabInfo[]>([])

  const fileObjectsRef = useRef<Map<string, File>>(new Map())
  const pendingAttachmentsRef = useRef<Map<string, PersistedAttachment[]>>(new Map())
  const readingBufferRef = useRef<Map<string, ReadingStats>>(new Map())
  const findRecord = (id: string): ImportRecord | undefined =>
    recentImports.find((item) => item.id === id) ??
    currentBatch.find((item) => item.id === id) ??
    articleRecords.find((item) => item.id === id)

  const flushReading = (onlyId?: string) => {
    for (const [id, stats] of Array.from(readingBufferRef.current.entries())) {
      if (onlyId && id !== onlyId) continue
      updateRecord(id, { reading: stats })
      readingBufferRef.current.delete(id)
    }
  }

  useEffect(() => {
    const timer = window.setInterval(() => flushReading(), 10_000)
    const onHide = () => {
      if (document.hidden) flushReading()
    }
    document.addEventListener('visibilitychange', onHide)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onHide)
      flushReading()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleReadingDelta = (id: string, delta: ReadingDelta) => {
    const base = readingBufferRef.current.get(id) ?? findRecord(id)?.reading ?? { ...EMPTY_READING }
    let next = mergeReadingDelta(base, delta)
    if (delta.outline) {
      next = { ...next, segments: delta.outline, pageCount: delta.pageCount ?? next.pageCount }
    }
    readingBufferRef.current.set(id, next)
    if (delta.isNewPage && delta.seconds > 0) flushReading(id)
  }

  // 文件夹选择器设置

  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '')
    folderInput.current?.setAttribute('directory', '')
  }, [])

  // 保存侧边栏宽度

  useEffect(() => {
    localStorage.setItem('citeweave-sidebar-width', String(sidebarWidth))
  }, [sidebarWidth])

  useEffect(() => {
    localStorage.setItem('citeweave-detail-width', String(detailWidth))
  }, [detailWidth])

  useEffect(() => {
    const move = (event: globalThis.PointerEvent) => {
      if (!detailResizeRef.current) return
      const delta = detailResizeRef.current.x - event.clientX
      const next = Math.max(
        DETAIL_MIN_WIDTH,
        Math.min(DETAIL_MAX_WIDTH, detailResizeRef.current.width + delta)
      )
      // 中间文献列表至少保留 420px：右栏拖动时中间区域同步伸缩，不覆盖、不留断层。
      setDetailWidth(Math.min(next, measureMaxDetailWidth(DETAIL_MIN_WIDTH)))
    }
    const up = () => {
      detailResizeRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [])

  // 窗口缩放时把右侧面板收敛到允许范围，保证中间区域始终留出空间、不留断层。
  useEffect(() => {
    const onResize = () => {
      setDetailWidth((prev) => Math.min(prev, measureMaxDetailWidth(DETAIL_MIN_WIDTH)))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // 保存最近导入

  useEffect(() => {
    localStorage.setItem('citeweave-recent-imports', JSON.stringify(recentImports))
  }, [recentImports])
  useEffect(() => {
    localStorage.setItem(ARTICLE_RECORDS_KEY, JSON.stringify(articleRecords))
  }, [articleRecords])

  // 二级文件管理栏：文献库与文章库的分类与视图模式各自持久化
  useEffect(() => {
    writeCollections(collections, 'library')
  }, [collections])
  useEffect(() => {
    writeCollectionTree(collectionTree, 'library')
  }, [collectionTree])
  useEffect(() => {
    writeViewMode(viewMode, 'library')
  }, [viewMode])
  useEffect(() => {
    writeCollections(articleCollections, 'articles')
  }, [articleCollections])
  useEffect(() => {
    writeCollectionTree(articleCollectionTree, 'articles')
  }, [articleCollectionTree])
  useEffect(() => {
    writeViewMode(articleViewMode, 'articles')
  }, [articleViewMode])

  // 历史记录修复：旧版本重新识别只更新 metadata，顶层摘要/关键词/期刊/ISSN 仍是空值。
  // 启动时把 metadata 中的规范值补写到顶层（非空才补、已有且 metadata 为空时保留）。
  useEffect(() => {
    setRecentImports((previous) => {
      let changed = false
      const next = previous.map((item) => {
        const patch = metadataTopLevelPatch(item.metadata, item)
        if (Object.keys(patch).length === 0) return item
        changed = true
        return { ...item, ...patch }
      })
      return changed ? next : previous
    })
  }, [])

  // 文章库首次拆分：把既有文章条目已用过的分类补进文章库自己的分类列表，避免条目挂在看不见的分类里。
  useEffect(() => {
    const used = Array.from(new Set(articleRecords.flatMap((record) => record.collections ?? [])))
    if (used.length === 0) return
    setArticleCollections((previous) => {
      const missing = used.filter((name) => !previous.includes(name))
      return missing.length > 0 ? [...previous, ...missing] : previous
    })
    // 只在启动时补一次
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 启动恢复：上次未完成的识别不能留在 processing，也不能自动变成成功。
  // 只切换状态文案，metadata 字段原样保留，等待用户从详情中重新识别。
  useEffect(() => {
    setRecentImports((previous) => {
      let recovered = false
      const next = previous.map((item) => {
        if (item.metadataStatus !== 'processing') return item
        recovered = true
        return {
          ...item,
          metadataStatus: 'interrupted' as const,
          metadataStage: 'failed' as const,
          metadataMessage: '识别已中断，可重新识别',
          metadataError: '上次识别未完成时软件已关闭；已保留已提取的字段。'
        }
      })
      return recovered ? next : previous
    })
  }, [])

  // 当前批次、最近导入（文献）与文章库各自更新；按 id 命中的那条会被改写，其余不受影响。
  const updateRecord = (id: string, patch: Partial<ImportRecord>) => {
    const apply = (previous: ImportRecord[]) =>
      previous.map((item) => (item.id === id ? { ...item, ...patch } : item))
    setCurrentBatch(apply)
    setRecentImports(apply)
    setArticleRecords(apply)
  }

  const removeRecord = (id: string) => {
    const drop = (previous: ImportRecord[]) => previous.filter((item) => item.id !== id)
    setCurrentBatch(drop)
    setRecentImports(drop)
    setArticleRecords(drop)
  }

  /**
   * 批量按条件更新记录（当前批次 + 文献库 + 文章库）。
   * updater 返回 null 表示该条不变；返回 patch 时合并写入。
   */
  const updateRecordsBatch = (updater: (item: ImportRecord) => Partial<ImportRecord> | null) => {
    const apply = (previous: ImportRecord[]) =>
      previous.map((item) => {
        const patch = updater(item)
        return patch ? { ...item, ...patch } : item
      })
    setCurrentBatch(apply)
    setRecentImports(apply)
    setArticleRecords(apply)
  }

  /**
   * 字段级合并识别结果到已有记录：
   * - 用户手动修改 > PDF 本地有效提取 > 数据库精确匹配 > OCR > 文件名回退；
   * - PDF 本地真实标题/已有有效字段不会被数据库空值、低可信候选或重新识别清空；
   * - 分层保存 pdfMetadata / ocrMetadata / databaseMetadata / userOverrides / resolvedMetadata 与逐字段证据；
   * - 原文 / 数据库 / AI 三类关键词分别保留，互不覆盖。
   */

  type DedupeOutcome = {
    keep: boolean
    decision: DedupeDecision
    skippedAttachments: number
    mergedInto?: string
  }

  /** 疑似重复入队，交由弹窗让用户决定，绝不自动合并。 */
  const enqueueDuplicate = (sourceId: string, targetId?: string) => {
    if (!targetId) return
    setDuplicateQueue((prev) =>
      prev.some((entry) => entry.sourceId === sourceId) ? prev : [...prev, { sourceId, targetId }]
    )
  }

  /** 处理确认队列队首：合并到原文献，或保留为独立文献。 */
  const resolveDuplicate = (action: 'merge' | 'keep') => {
    const head = duplicateQueue[0]
    if (!head) return
    setDuplicateQueue((prev) => prev.slice(1))

    if (action === 'keep') {
      updateRecord(head.sourceId, {
        duplicateOf: undefined,
        metadataMessage: '已保留为独立文献'
      })
      setImportNotice('已保留为独立文献，未与原文献合并。')
      return
    }

    const source = findRecord(head.sourceId)
    const target = findRecord(head.targetId)
    if (!source || !target) {
      setImportNotice('未找到对应记录，已跳过该重复项。')
      return
    }
    const merged = mergeIntoTarget(target as MergeableRecord, source as MergeableRecord)
    updateRecord(target.id, {
      ...(merged.patch as Partial<ImportRecord>),
      metadataMessage: '已确认合并疑似重复文献'
    })
    removeRecord(source.id)
    setImportNotice(`已确认合并到「${target.metadata?.title || target.name}」。`)
  }

  /** 统一入口：DOI 与文件哈希自动合并，标题相似只入队确认，不自动合并。 */
  const applyDedupe = (record: ImportRecord): DedupeOutcome => {
    const existing = [...currentBatch, ...recentImports].filter(
      (item) => item.id !== record.id
    ) as MergeableRecord[]
    const decision = detectDuplicate(record as MergeableRecord, existing)
    if (decision.action === 'merged' && decision.targetId) {
      const target = existing.find((item) => item.id === decision.targetId)
      if (target) {
        const merged = mergeIntoTarget(target as MergeableRecord, record as MergeableRecord)
        const conflicts = merged.conflicts.length
          ? `；冲突字段保留原值：${merged.conflicts.join('、')}`
          : ''
        updateRecord(target.id, {
          ...(merged.patch as Partial<ImportRecord>),
          metadataMessage: `已自动合并「${record.name}」${conflicts}`
        })
        return {
          keep: false,
          decision,
          skippedAttachments: merged.skippedAttachments,
          mergedInto: target.id
        }
      }
    }
    return { keep: true, decision, skippedAttachments: 0 }
  }

  // 真实识别流程的唯一调用点：新导入与中断后重新识别都走这里。
  // 终态直接采用 metadataService 返回的 status，不再在渲染层重新判断。
  const runIdentification = async (recordId: string, file: File) => {
    // 已存在的记录再次识别（重新识别）只更新自身字段，不参与去重合并，避免把自己合并/删除。
    const isReidentify = Boolean(findRecord(recordId))
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await file.arrayBuffer())
      updateRecord(recordId, { status: 'success' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '无法读取文件。'
      updateRecord(recordId, {
        status: 'failed',
        metadataStatus: 'failed',
        metadataStage: 'failed',
        metadataProgress: 100,
        metadataMessage: '文件读取失败',
        metadataError: `无法读取文件内容：${message}`
      })
      return
    }

    try {
      const aiConfig = readAiConfig()
      const result = await window.api.identifyPdf({
        id: recordId,
        fileName: file.name,
        bytes,
        ...(aiConfig ? { ai: aiConfig } : {})
      })

      const message =
        result.status === 'success'
          ? '元数据识别完成'
          : result.status === 'partial'
            ? '已提取部分字段，关键字段不完整或可信度不足'
            : '识别失败'

      // 合并结果与写入状态、去重判断共用同一份对象，避免去重阶段拿到未保护的数据库标题。
      const currentRecord = findRecord(recordId)
      const mergedMetadata = currentRecord
        ? mergeMetadataResult(currentRecord, result.metadata)
        : result.metadata

      updateRecord(recordId, {
        metadataStatus: result.status,
        metadataStage: result.status === 'success' ? 'complete' : 'failed',
        metadataProgress: 100,
        metadataMessage: message,
        metadata: mergedMetadata,
        ...metadataTopLevelPatch(mergedMetadata, currentRecord ?? undefined),
        metadataError: result.error
      })

      // 引用指标不阻塞基础识别：识别完成后异步刷新（已有成功缓存时保留旧值）。
      if (mergedMetadata.title || mergedMetadata.doi) {
        void window.api
          .refreshCitations({
            doi: mergedMetadata.doi,
            title: mergedMetadata.title,
            authors: mergedMetadata.authors,
            year: mergedMetadata.year,
            previousMetrics: mergedMetadata.citationMetrics ?? []
          })
          .then((metrics) => {
            const latest = findRecord(recordId)
            if (!latest?.metadata) return
            updateRecord(recordId, { metadata: { ...latest.metadata, citationMetrics: metrics } })
          })
          .catch(() => {
            // 引用刷新失败不影响元数据识别结果。
          })
      }

      // 识别拿到 DOI 后再做一次去重：先 PDF 后 DOI/BibTeX 的顺序也能收敛到一条记录。
      // 重新识别已有记录时跳过：本次只是更新自己的元数据，不应被误判为重复而合并/移除。
      if (!isReidentify) {
        const candidate: ImportRecord = {
          ...(currentRecord ?? {
            id: recordId,
            name: file.name,
            extension: 'pdf',
            size: file.size,
            source: 'PDF',
            status: 'success' as const,
            createdAt: Date.now()
          }),
          metadata: mergedMetadata,
          fileAttachments: pendingAttachmentsRef.current.get(recordId)
        }
        const dedupe = applyDedupe(candidate)
        if (!dedupe.keep && dedupe.mergedInto) {
          removeRecord(recordId)
          setImportNotice(`「${file.name}」${dedupe.decision.reason}`)
        } else if (dedupe.decision.action === 'likely-duplicate') {
          updateRecord(recordId, {
            duplicateOf: dedupe.decision.targetId,
            metadataMessage: '疑似重复，请在弹出的窗口中确认是否合并'
          })
          enqueueDuplicate(recordId, dedupe.decision.targetId)
        }
      }
    } catch (error) {
      updateRecord(recordId, {
        metadataStatus: 'failed',
        metadataStage: 'failed',
        metadataProgress: 100,
        metadataMessage: '识别失败',
        metadataError: error instanceof Error ? error.message : '元数据识别服务发生未知错误。'
      })
    }
  }

  // 单篇手动刷新引用指标：只更新 metadata.citationMetrics，不触碰识别状态与基础字段。
  // 「成功覆盖 / 失败保留缓存」的合并规则统一在服务层 mergeCitationMetrics 实现一处，
  // 这里把上一次持久化的指标原样交给服务层，结果直接写回 citeweave-recent-imports。
  const handleRefreshCitations = async (item: ImportRecord) => {
    if (!item.metadata || refreshingCitationId) return
    const metadata = item.metadata
    const previous = metadata.citationMetrics ?? []
    setRefreshingCitationId(item.id)
    try {
      const metrics = await window.api.refreshCitations({
        doi: metadata.doi,
        title: metadata.title,
        authors: metadata.authors,
        year: metadata.year,
        previousMetrics: previous
      })
      updateRecord(item.id, {
        metadata: { ...metadata, citationMetrics: metrics }
      })
    } catch (error) {
      // IPC 整体失败：不新建第二套存储，只在现有指标上标注失败时间，
      // count / lastSuccessfulAt 保持不动，Google Scholar 仍为 unsupported。
      const message = error instanceof Error ? error.message : '引用数据刷新失败'
      const at = new Date().toISOString()
      const annotated: CitationMetric[] = previous.length
        ? previous.map((entry) =>
            entry.status === 'unsupported'
              ? { ...entry, lastAttemptAt: at, queriedAt: at }
              : {
                  ...entry,
                  lastAttemptAt: at,
                  queriedAt: at,
                  status: 'failed' as const,
                  fromCache: typeof citationCachedCount(entry) === 'number',
                  error: `本次刷新失败：${message}`
                }
          )
        : (['Google Scholar', 'OpenAlex', 'Semantic Scholar'] as const).map((source) => ({
            source,
            queriedAt: at,
            lastAttemptAt: at,
            status: source === 'Google Scholar' ? ('unsupported' as const) : ('failed' as const),
            paperIdentifier: metadata.doi || metadata.title,
            error:
              source === 'Google Scholar'
                ? 'Google Scholar 无官方公开引用次数 API；未抓取、不伪造数据。'
                : message
          }))
      updateRecord(item.id, {
        metadata: { ...metadata, citationMetrics: annotated }
      })
    } finally {
      setRefreshingCitationId(null)
    }
  }

  // 进度事件只刷新阶段展示，绝不改写最终识别状态。
  // 已完成/部分识别/失败是终态，迟到的进度事件也不能把它拉回 processing。
  // 即使记录已归档，最近导入中的同一条记录也同步更新。
  useEffect(() => {
    const unsubscribe = window.api.onMetadataProgress((progress) => {
      const patch = {
        metadataStage: progress.stage,
        metadataProgress: progress.percent,
        metadataMessage: progress.message
      }

      const applyProgress = (previous: ImportRecord[]) =>
        previous.map((item) =>
          item.id === progress.id && item.metadataStatus === 'processing'
            ? { ...item, ...patch }
            : item
        )

      setCurrentBatch(applyProgress)
      setRecentImports(applyProgress)
    })

    return unsubscribe
  }, [])

  // 只有点击文件列表卡片以外的位置才收起；列表内的空白与表头不收起
  useEffect(() => {
    const handleOutsideClick = (event: globalThis.MouseEvent) => {
      const target = event.target
      if (target instanceof Element && target.closest('.file-list-card')) return
      setExpandedFileId(null)
    }

    document.addEventListener('click', handleOutsideClick)
    return () => document.removeEventListener('click', handleOutsideClick)
  }, [])

  // 侧边栏拖动

  useEffect(() => {
    if (!isResizing) return

    const move = (event: globalThis.PointerEvent) => {
      const delta = event.clientX - resizeStart.current.x
      // 左侧边栏宽度限制：最小 220、最大 420；同时为中间列表 + 右侧面板（含拖动条与按钮竖条）保留空间。
      const rightWidth =
        document.querySelector('aside.right-sidebar')?.getBoundingClientRect().width ?? 0
      const dockWidth =
        document.querySelector('.sidebar-collapse-dock')?.getBoundingClientRect().width ?? 0
      const windowLimit = window.innerWidth - rightWidth - dockWidth - 420
      const maxSidebar = Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, windowLimit))
      setSidebarWidth(
        Math.min(maxSidebar, Math.max(SIDEBAR_MIN_WIDTH, resizeStart.current.width + delta))
      )
    }

    const stop = () => setIsResizing(false)

    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)

    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
  }, [isResizing])

  // 关闭右键菜单

  useEffect(() => {
    const close = () => setContextMenu(null)
    window.addEventListener('click', close)
    window.addEventListener('blur', close)

    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('blur', close)
    }
  }, [])

  const handleResizeStart = (event: PointerEvent<HTMLDivElement>) => {
    if (isCollapsed) return

    event.preventDefault()

    resizeStart.current = {
      x: event.clientX,
      width: sidebarWidth
    }

    setIsResizing(true)
  }

  // 一份文献数据文件可解析出多条记录；用占位记录展示"正在解析"，完成后整体替换。
  const replaceRecords = (id: string, replacements: ImportRecord[]) => {
    const splice = (previous: ImportRecord[]) => {
      const index = previous.findIndex((item) => item.id === id)
      if (index === -1) return previous
      return [...previous.slice(0, index), ...replacements, ...previous.slice(index + 1)]
    }
    setCurrentBatch(splice)
    setRecentImports(splice)
  }

  const handleReferenceFile = async (file: File, placeholder: ImportRecord) => {
    try {
      const content = await file.text()
      const parsed = await window.api.parseReferenceFile({ fileName: file.name, content })
      if (parsed.error || parsed.records.length === 0) {
        const reason = parsed.error ?? '未从文件中解析出任何文献条目。'
        replaceRecords(placeholder.id, [
          {
            ...placeholder,
            status: 'failed',
            metadataStatus: 'failed',
            metadataStage: 'failed',
            metadataProgress: 100,
            metadataMessage: '解析失败',
            metadataError: reason,
            parseError: reason
          }
        ])
        setImportNotice(`文献数据解析失败：${reason}`)
        return
      }

      const kind = referenceIdentifierKind(parsed.format)
      const now = Date.now()
      const records: ImportRecord[] = parsed.records.map((entry, index) => {
        const failed = Boolean(entry.parseError)
        const sourceLabel = `${parsed.format} · ${file.name}`
        return {
          id: `${now}-${index}-${Math.random().toString(36).slice(2, 8)}`,
          name: entry.title || `第 ${index + 1} 条记录`,
          extension: placeholder.extension,
          size: 0,
          source: file.name,
          status: failed ? 'failed' : 'success',
          createdAt: now,
          metadataStatus: failed ? 'failed' : 'success',
          metadataStage: failed ? 'failed' : 'complete',
          metadataProgress: 100,
          metadataMessage: failed ? '解析失败' : `已从 ${parsed.format} 解析`,
          metadataError: entry.parseError,
          metadata: buildMetadataFromReference(entry, sourceLabel),
          itemType: entry.itemType,
          identifierKind: kind,
          doi: entry.doi,
          isbn: entry.isbn,
          publicationTitle: entry.publicationTitle,
          publisher: entry.publisher,
          volume: entry.volume,
          issue: entry.issue,
          pages: entry.pages,
          abstract: entry.abstract,
          keywords: entry.keywords,
          metadataSources: [parsed.format],
          attachments: entry.attachments,
          coverUrl: entry.coverUrl,
          edition: entry.edition,
          parseError: entry.parseError
        }
      })
      // 批次内也要去重：已有的走 applyDedupe，同批次新条目之间用 kept 逐条比对。
      const kept: ImportRecord[] = []
      let mergedCount = 0
      let likelyCount = 0
      for (const record of records) {
        const pool = [...currentBatch, ...recentImports, ...kept].filter(
          (item) => item.id !== record.id
        ) as MergeableRecord[]
        const decision = detectDuplicate(record as MergeableRecord, pool)
        if (decision.action === 'merged' && decision.targetId) {
          const target = pool.find((item) => item.id === decision.targetId)
          if (target) {
            const merged = mergeIntoTarget(target as MergeableRecord, record as MergeableRecord)
            updateRecord(target.id, {
              ...(merged.patch as Partial<ImportRecord>),
              metadataMessage: `已自动合并「${record.name}」`
            })
          }
          mergedCount += 1
          continue
        }
        if (decision.action === 'likely-duplicate') {
          likelyCount += 1
          kept.push({
            ...record,
            duplicateOf: decision.targetId,
            metadataMessage: '疑似重复，请人工确认后再决定是否合并'
          })
          continue
        }
        kept.push(record)
      }

      replaceRecords(placeholder.id, kept)
      for (const item of kept) {
        if (item.duplicateOf) enqueueDuplicate(item.id, item.duplicateOf)
      }
      const failedCount = kept.filter((item) => item.status === 'failed').length
      setImportNotice(
        `${parsed.format}：新增 ${kept.length - failedCount} 条，已合并 ${mergedCount} 条，疑似重复 ${likelyCount} 条，失败 ${failedCount} 条。`
      )
    } catch (error) {
      const reason = error instanceof Error ? error.message : '文献数据解析服务发生未知错误。'
      replaceRecords(placeholder.id, [
        {
          ...placeholder,
          status: 'failed',
          metadataStatus: 'failed',
          metadataStage: 'failed',
          metadataProgress: 100,
          metadataMessage: '解析失败',
          metadataError: reason,
          parseError: reason
        }
      ])
      setImportNotice(`文献数据解析失败：${reason}`)
    }
  }

  // DOI / ISBN 在线检索：不要求 PDF，结果直接进入当前导入批次。
  const handleIdentifierImport = async () => {
    const raw = doi.trim()
    if (!raw) return
    setDoi('')
    setImportNotice('正在查询标识符…')
    try {
      const result = await window.api.lookupIdentifier({ raw })
      if (result.status === 'failed' || !result.record) {
        const label = identifierErrorLabels[result.errorKind ?? ''] ?? '查询失败'
        const reason = result.error ?? '未获得可用的元数据。'
        setImportNotice(`${label}：${reason}`)
        const now = Date.now()
        setCurrentBatch((previous) => [
          ...previous,
          {
            id: `${now}-id-${Math.random().toString(36).slice(2, 8)}`,
            name: raw,
            extension: result.kind,
            size: 0,
            source: result.kind === 'doi' ? 'DOI 检索' : 'ISBN 检索',
            status: 'failed',
            createdAt: now,
            metadataStatus: 'failed',
            metadataStage: 'failed',
            metadataProgress: 100,
            metadataMessage: label,
            metadataError: reason,
            identifierKind: result.kind,
            parseError: reason
          }
        ])
        return
      }

      const entry = result.record
      const now = Date.now()
      const sourceLabel = result.metadataSources.length
        ? result.metadataSources.join(' / ')
        : '在线检索'

      // DOI 只取开放获取 PDF：找不到就保留纯元数据记录，绝不伪造附件或绕过付费墙。
      let openPdf: Awaited<ReturnType<typeof window.api.fetchOpenAccessPdf>> | null = null
      if (result.kind === 'doi' && (entry.doi || result.normalized)) {
        setImportNotice('正在查找该 DOI 的开放获取 PDF…')
        try {
          openPdf = await window.api.fetchOpenAccessPdf({
            doi: entry.doi || result.normalized,
            title: entry.title
          })
        } catch {
          openPdf = { status: 'network', error: '开放 PDF 查询失败' }
        }
      }

      const id = `${now}-id-${Math.random().toString(36).slice(2, 8)}`
      const hasPdf = openPdf?.status === 'found' && Boolean(openPdf.bytes?.length)
      let persistedPdf: PersistedAttachment[] = []
      if (hasPdf && openPdf?.bytes && openPdf.fileName) {
        const bytes = new Uint8Array(openPdf.bytes)
        const file = new File([bytes], openPdf.fileName, { type: 'application/pdf' })
        fileObjectsRef.current.set(id, file)
        try {
          const ref = await window.api.saveAttachment({
            recordId: id,
            fileName: openPdf.fileName,
            bytes: Array.from(bytes)
          })
          persistedPdf = [{ ...ref, duplicate: false }]
        } catch {
          // 下载成功但落盘失败仍保留本次会话可读，不伪造附件路径。
        }
      }

      const identifierRecord: ImportRecord = {
        id,
        name: hasPdf ? `${entry.title}.pdf` : entry.title,
        extension: hasPdf ? 'pdf' : result.kind,
        size: hasPdf ? (openPdf?.bytes?.length ?? 0) : 0,
        source: hasPdf
          ? `DOI 检索 · 开放 PDF（${openPdf?.source || '开放仓储'}）`
          : result.kind === 'doi'
            ? 'DOI 检索'
            : 'ISBN 检索',
        status: result.status === 'partial' ? 'partial' : 'success',
        createdAt: now,
        metadataStatus: result.status,
        metadataStage: result.status === 'success' ? 'complete' : 'failed',
        metadataProgress: 100,
        metadataMessage:
          result.status === 'partial' ? '部分字段匹配成功，请人工核对' : '在线检索完成',
        metadata: buildMetadataFromReference(entry, sourceLabel),
        itemType: entry.itemType,
        identifierKind: result.kind,
        doi: entry.doi,
        isbn: entry.isbn,
        publicationTitle: entry.publicationTitle,
        publisher: entry.publisher,
        volume: entry.volume,
        issue: entry.issue,
        pages: entry.pages,
        abstract: entry.abstract,
        keywords: entry.keywords,
        metadataSources: result.metadataSources,
        attachments: entry.attachments,
        fileAttachments: persistedPdf,
        coverUrl: entry.coverUrl,
        edition: entry.edition
      }

      const dedupe = applyDedupe(identifierRecord)
      if (!dedupe.keep) {
        setImportNotice(
          `「${entry.title}」${dedupe.decision.reason}已定位到原文献，可在文献库中查看。`
        )
        return
      }
      setCurrentBatch((previous) => [
        ...previous,
        dedupe.decision.action === 'likely-duplicate'
          ? {
              ...identifierRecord,
              duplicateOf: dedupe.decision.targetId,
              metadataMessage: '疑似重复，请在弹出的窗口中确认是否合并'
            }
          : identifierRecord
      ])
      if (dedupe.decision.action === 'likely-duplicate') {
        enqueueDuplicate(identifierRecord.id, dedupe.decision.targetId)
      }

      const pdfNote = hasPdf
        ? `，已导入开放 PDF（${openPdf?.source || '开放仓储'}）`
        : result.kind === 'doi'
          ? `；${
              openPdf?.status === 'not-open-access'
                ? '该 DOI 非开放获取'
                : openPdf?.status === 'not-found'
                  ? '未找到可直接下载的开放 PDF'
                  : '开放 PDF 暂不可用'
            }，仅导入元数据`
          : ''
      setImportNotice(
        `已导入 ${result.kind.toUpperCase()}「${entry.title}」${result.status === 'partial' ? '（部分字段）' : ''}${dedupe.decision.action === 'likely-duplicate' ? '；已标记为疑似重复，等待确认' : ''}${pdfNote}。`
      )
    } catch (error) {
      const reason = error instanceof Error ? error.message : '标识符检索服务发生未知错误。'
      setImportNotice(`网络查询失败：${reason}`)
    }
  }

  // 统一文件处理入口：导入状态与元数据识别状态分开管理
  const handleFiles = async (files: FileList | null, source: string) => {
    if (!files || files.length === 0) return

    const selected = Array.from(files).filter((file) => {
      const extension = file.name.split('.').pop()?.toLowerCase() || ''
      return supportedExtensions.has(extension) && file.size > 0
    })

    if (selected.length === 0) {
      setImportNotice('没有找到支持的文献文件，请检查文件格式。')
      return
    }

    const extensionOf = (file: File) => file.name.split('.').pop()?.toLowerCase() || ''
    const referenceFiles = selected.filter((file) => referenceExtensions.has(extensionOf(file)))
    const documentFiles = selected.filter((file) => !referenceExtensions.has(extensionOf(file)))

    // PDF 与其他文档继续走原有识别链路，逻辑不变。
    const records: ImportRecord[] = documentFiles.map((file, index) => {
      const extension = extensionOf(file)
      const isPdf = extension === 'pdf'

      return {
        id: `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        extension,
        size: file.size,
        source,
        status: 'processing',
        createdAt: Date.now(),
        metadataStatus: isPdf ? 'pending' : 'failed',
        metadataStage: isPdf ? undefined : 'failed',
        metadataProgress: 0,
        metadataMessage: isPdf ? '等待识别' : '当前版本的自动元数据识别仅支持 PDF',
        metadataError: isPdf ? undefined : '当前版本的自动元数据识别仅支持 PDF 文件。',
        identifierKind: isPdf ? 'pdf' : undefined
      }
    })

    const placeholders: ImportRecord[] = referenceFiles.map((file, index) => ({
      id: `${Date.now()}-ref-${index}-${Math.random().toString(36).slice(2, 8)}`,
      name: file.name,
      extension: extensionOf(file),
      size: file.size,
      source,
      status: 'processing',
      createdAt: Date.now(),
      metadataStatus: 'processing',
      metadataStage: 'reading',
      metadataProgress: 0,
      metadataMessage: '正在解析文献数据',
      identifierKind: kindFromExtension(extensionOf(file))
    }))

    // PDF 同时落盘到附件目录，记录里只存路径与哈希；内存 File 仅用于当前会话的阅读器。
    for (let index = 0; index < documentFiles.length; index += 1) {
      const file = documentFiles[index]
      if (!file.name.toLowerCase().endsWith('.pdf')) continue
      fileObjectsRef.current.set(records[index].id, file)
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const ref = await window.api.saveAttachment({
          recordId: records[index].id,
          fileName: file.name,
          bytes
        })
        const refs = [{ ...ref, duplicate: false }]
        records[index].fileAttachments = refs
        pendingAttachmentsRef.current.set(records[index].id, refs)
      } catch {
        // 落盘失败时保留内存 File 和记录，提示在下方统一给出。
        setImportNotice('PDF 已导入，但本地附件保存失败；重启后可能无法打开该附件。')
      }
    }

    setCurrentBatch((previous) => [...previous, ...records, ...placeholders])
    setImportNotice('')

    const processOne = async (file: File, index: number) => {
      const record = records[index]

      if (record.extension !== 'pdf') {
        updateRecord(record.id, {
          status: 'success',
          metadataStatus: 'failed',
          metadataStage: 'failed',
          metadataProgress: 100,
          metadataMessage: '暂不支持此格式的自动识别',
          metadataError:
            '当前版本先实现 PDF 元数据识别；EPUB、Word 和文献交换格式将在后续版本接入。'
        })
        return
      }

      // 排队中的任务保持 pending；轮到它时才进入 processing。
      updateRecord(record.id, {
        metadataStatus: 'processing',
        metadataStage: 'reading',
        metadataProgress: 0,
        metadataMessage: '正在准备识别',
        metadataError: undefined
      })

      await runIdentification(record.id, file)
    }

    // 限制并发数，避免一次导入大量 PDF 时压垮本机或触发学术 API 限流
    let nextIndex = 0
    const worker = async () => {
      while (nextIndex < documentFiles.length) {
        const index = nextIndex
        nextIndex += 1
        await processOne(documentFiles[index], index)
      }
    }

    await Promise.all(Array.from({ length: Math.min(3, documentFiles.length) }, () => worker()))

    for (let index = 0; index < referenceFiles.length; index += 1) {
      await handleReferenceFile(referenceFiles[index], placeholders[index])
    }
  }

  // 左键选择文件

  const openFilePicker = () => {
    documentInput.current?.click()
  }

  // 右键选择文件夹

  const openFolderPicker = () => {
    folderInput.current?.click()
  }

  // 中断任务的重新识别入口：让用户重新选择原 PDF，走同一条真实识别链路。
  const handleRetryIdentify = (item: ImportRecord) => {
    if (item.extension !== 'pdf' || retryingId) return
    retryTargetId.current = item.id
    retryInput.current?.click()
  }

  // 拖拽文件

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()

    setIsDragOver(false)

    handleFiles(event.dataTransfer.files, '拖拽导入')
  }

  /** 文献库与文章库共用同一套浏览/详情/右侧栏交互，只是过滤出的记录不同。 */
  const isLibraryWorkspace = activeItem === 'library' || activeItem === 'articles'

  /** 当前有真实内容的导航页：导入、导出、文献库、文章库、写作、关联、社区、同步、插件、引用。 */
  const navItemHasContent = (id: string): boolean =>    id === 'library' ||
    id === 'articles' ||
    id === 'writing' ||
    id === 'export' ||
    id === 'relations' ||
    id === 'quicknotes' ||
    id === 'community' ||
    id === 'sync' ||
    id === 'import' ||
    id === 'plugins' ||
    id === 'citation'

  /**
   * 把 Word / WPS 文档里读回的引用导入文献库。
   * - CSL-JSON 条目转成文献库记录，字段来源标记为「文档引用」；
   * - DOI 相同的条目直接跳过，绝不重复入库。
   */
  const importCitationItemsToLibrary = (items: Array<Record<string, unknown>>) => {
    const now = Date.now()
    const existingDois = new Set(
      [...currentBatch, ...recentImports]
        .map((item) => (item.doi ?? item.metadata?.doi ?? '').trim().toLowerCase())
        .filter(Boolean)
    )
    const created: ImportRecord[] = []
    items.forEach((item, index) => {
      const title = String(item.title ?? '').trim()
      const doi = String(item.DOI ?? '').trim()
      if (!title) return
      if (doi && existingDois.has(doi.toLowerCase())) return
      if (doi) existingDois.add(doi.toLowerCase())
      const issued = item.issued as { 'date-parts'?: number[][] } | undefined
      const year = issued?.['date-parts']?.[0]?.[0]
      const authors = Array.isArray(item.author)
        ? (item.author as Array<Record<string, unknown>>)
            .map((author) => {
              const family = String(author?.family ?? '').trim()
              const given = String(author?.given ?? '').trim()
              return given ? `${family}, ${given}` : family
            })
            .filter(Boolean)
        : []
      const entry: ReferenceInput = {
        itemType: 'journalArticle',
        title,
        authors,
        year: year ? String(year) : '',
        publicationTitle: String(item['container-title'] ?? ''),
        doi,
        isbn: String(item.ISBN ?? ''),
        publisher: String(item.publisher ?? ''),
        volume: String(item.volume ?? ''),
        issue: String(item.issue ?? ''),
        pages: String(item.page ?? ''),
        abstract: String(item.abstract ?? ''),
        keywords: Array.isArray(item.keyword)
          ? (item.keyword as string[]).map((keyword) => String(keyword))
          : []
      }
      created.push({
        id: `${now}-doc-${index}-${Math.random().toString(36).slice(2, 8)}`,
        name: title,
        extension: 'docx',
        size: 0,
        source: '文档引用',
        status: 'success',
        createdAt: now,
        metadataStatus: 'success',
        metadataStage: 'complete',
        metadataProgress: 100,
        metadataMessage: '已从 Word / WPS 文档读回',
        metadata: buildMetadataFromReference(entry, '文档引用'),
        itemType: 'journalArticle',
        identifierKind: 'doi',
        doi: entry.doi,
        isbn: entry.isbn,
        publicationTitle: entry.publicationTitle,
        publisher: entry.publisher,
        volume: entry.volume,
        issue: entry.issue,
        pages: entry.pages,
        abstract: entry.abstract,
        keywords: entry.keywords,
        metadataSources: ['文档引用']
      })
    })
    if (!created.length) return
    setRecentImports((prev) => [...created, ...prev])
  }

  // 完成本次导入

  // ===== 文献库列表回调 =====
  // libraryRecords 仅用于阅读器 / 笔记 / 关联文献等跨库场景；两个库的数据本体已分开存放。
  const libraryRecords: LibraryRecord[] = [...currentBatch, ...recentImports, ...articleRecords]
  // 供异步/连续导入（如 AI 候选批量导入）读取最新文献库，避免闭包里拿到旧的列表而重复建记录
  const libraryRecordsRef = useRef<LibraryRecord[]>(libraryRecords)
  libraryRecordsRef.current = libraryRecords

  // 文献库快照同步：主进程与本地连接器读不到渲染层的文献库，
  // 这里在文献库内容变化后把快照推给主进程，
  // 文档内的选文献窗口（快捷键 / 宏触发）才有数据可检索。
  const librarySnapshot = useMemo(
    () => [...currentBatch, ...recentImports].map(toSnapshotRecord),
    [currentBatch, recentImports]
  )
  const librarySnapshotSignature = useMemo(
    () => JSON.stringify(librarySnapshot),
    [librarySnapshot]
  )
  useEffect(() => {
    if (!librarySnapshotSignature) return
    const timer = window.setTimeout(() => {
      void window.api.citationSyncLibrary(librarySnapshot)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [librarySnapshotSignature, librarySnapshot])

  // 外部智能体访问（本地 CLI / MCP）：主进程读不到渲染层的 localStorage，
  // 这里把文献库记录 + 自写笔记 + 阅读笔记整理成快照推给主进程；
  // 文献库或笔记有变化时（防抖 200ms）重推，供外部智能体检索、逐页读 PDF、写回笔记。
  const agentRecords = useMemo(
    () => [...currentBatch, ...recentImports, ...articleRecords].map(toAgentRecord),
    [currentBatch, recentImports, articleRecords]
  )
  const agentRecordsSignature = useMemo(() => JSON.stringify(agentRecords), [agentRecords])
  const agentRecordsRef = useRef(agentRecords)
  agentRecordsRef.current = agentRecords
  useEffect(() => {
    let timer = 0
    const push = (): void => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (typeof window.api?.agentSyncSnapshot !== 'function') return
        void window.api.agentSyncSnapshot(buildAgentSnapshot(agentRecordsRef.current))
      }, 200)
    }
    push()
    window.addEventListener(OWN_NOTES_CHANGED_EVENT, push)
    window.addEventListener(READER_NOTES_CHANGED_EVENT, push)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener(OWN_NOTES_CHANGED_EVENT, push)
      window.removeEventListener(READER_NOTES_CHANGED_EVENT, push)
    }
  }, [agentRecordsSignature])
  // 响应主进程转来的写笔记请求（新建自写笔记 / 追加阅读笔记），写入后界面与快照同步刷新。
  useEffect(() => installAgentActionHandler(), [])
  // 全应用输入框 / 文本域 / 可编辑区的 Ctrl+A 等常规编辑快捷键兜底。
  useEffect(() => installGlobalEditShortcuts(), [])

  // 二级文件管理栏：按当前视图筛选列表（回收站单列，其余排除回收站条目）。
  // 文献库记录只来自 recentImports / currentBatch；文章库记录只来自独立的 articleRecords 状态，
  // 两边的分类、回收站、附件与列表视图互不混用。
  const literatureRecords = useMemo(
    () => libraryRecords.filter((record) => !isArticleRecordOf(record)),
    [libraryRecords]
  )
  const visibleLibraryRecords = useMemo(
    () => filterRecordsForView(literatureRecords, fileManagerView, libraryFavorites),
    [literatureRecords, fileManagerView, libraryFavorites]
  )
  const visibleArticleRecords = useMemo(
    () => filterRecordsForView(articleRecords, articleFileManagerView, articleFavorites),
    [articleRecords, articleFileManagerView, articleFavorites]
  )

  /** 当前工作区是文章库还是文献库：分类 / 视图 / 回收站等管理状态按库切换。 */
  const isArticlesWorkspace = activeItem === 'articles'
  const activeCollections = isArticlesWorkspace ? articleCollections : collections
  const activeCollectionTree = isArticlesWorkspace ? articleCollectionTree : collectionTree
  const activeViewMode = isArticlesWorkspace ? articleViewMode : viewMode
  const activeFileManagerView = isArticlesWorkspace ? articleFileManagerView : fileManagerView
  const updateActiveCollections = (updater: (prev: string[]) => string[]) =>
    (isArticlesWorkspace ? setArticleCollections : setCollections)(updater)
  const updateActiveCollectionTree = (updater: (prev: CollectionTree) => CollectionTree) =>
    (isArticlesWorkspace ? setArticleCollectionTree : setCollectionTree)(updater)
  const updateActiveFileManagerView = (updater: (prev: LibraryViewKey) => LibraryViewKey) =>
    (isArticlesWorkspace ? setArticleFileManagerView : setFileManagerView)(updater)

  const libraryUpdate = (id: string, patch: Partial<LibraryRecord>) =>
    updateRecord(id, patch as Partial<ImportRecord>)

  // 删除 = 移入回收站（软删除）；removeFiles 时同时删除附件文件。
  const libraryDelete = (ids: string[], removeFiles = false) => {
    const set = new Set(ids)
    if (removeFiles) {
      const paths = ids.flatMap(
        (id) => findRecord(id)?.fileAttachments?.map((ref) => ref.path) ?? []
      )
      if (paths.length) void window.api.deleteAttachments({ paths })
    }
    const trashedAt = Date.now()
    updateRecordsBatch((item) => (set.has(item.id) ? { trashedAt } : null))
    if (activeFileManagerView.kind === 'trash') updateActiveFileManagerView(() => ({ kind: 'all' }))
    setLibraryDetail(null)
  }

  // 从回收站恢复
  const libraryRestore = (ids: string[]) => {
    const set = new Set(ids)
    updateRecordsBatch((item) => (set.has(item.id) ? { trashedAt: undefined } : null))
  }

  // 回收站彻底删除
  const libraryPurge = (ids: string[]) => {
    const set = new Set(ids)
    const paths = ids.flatMap((id) => findRecord(id)?.fileAttachments?.map((ref) => ref.path) ?? [])
    if (paths.length) void window.api.deleteAttachments({ paths })
    setCurrentBatch((prev) => prev.filter((item) => !set.has(item.id)))
    setRecentImports((prev) => prev.filter((item) => !set.has(item.id)))
    setArticleRecords((prev) => prev.filter((item) => !set.has(item.id)))
    setLibraryDetail(null)
  }

  /** 文献库右键「移到文章库」：把选中的文献从文献库移出，放进文章库管理（保留附件与元数据）。 */
  const moveRecordsToArticles = (ids: string[]) => {
    const idSet = new Set(ids)
    const moving = [...recentImports, ...currentBatch].filter((item) => idSet.has(item.id))
    if (moving.length === 0) return
    const moved = moving.map((item) => ({
      ...item,
      isArticleMoved: true,
      // 文章库有自己独立的分类与回收站视图：清掉文献库的分类归属与排序位次，避免挂在看不见的分类里。
      collections: [] as string[],
      parentId: undefined,
      order: undefined
    }))
    setCurrentBatch((prev) => prev.filter((item) => !idSet.has(item.id)))
    setRecentImports((prev) => prev.filter((item) => !idSet.has(item.id)))
    setArticleRecords((prev) => [
      ...moved,
      ...prev.filter((item) => !idSet.has(item.id))
    ])
    setLibraryDetail(null)
  }

  // 归入 / 移出分类
  const libraryAssignCollection = (ids: string[], name: string | null) => {
    const set = new Set(ids)
    updateRecordsBatch((item) => {
      if (!set.has(item.id)) return null
      const current = item.collections ?? []
      const next = name === null ? [] : current.includes(name) ? current : [...current, name]
      return { collections: next }
    })
  }

  /** 文献条目拖动换位/归入子集：写入 order 与 parentId，随记录一起持久化。 */
  const reorderLibraryRecords = (
    ids: string[],
    targetId: string,
    mode: 'before' | 'after' | 'child',
    visibleIds: string[] = []
  ) => {
    const target = libraryRecords.find((item) => item.id === targetId)
    if (!target) return
    // 第一次拖动时 order 可能还是旧值，必须优先用界面当前显示顺序定位插入点。
    const rank = new Map(visibleIds.map((id, index) => [id, index]))
    const sortByVisible = <T extends { id: string; order?: number }>(list: T[]): T[] =>
      [...list].sort((a, b) => {
        const ra = rank.get(a.id)
        const rb = rank.get(b.id)
        if (ra !== undefined && rb !== undefined && ra !== rb) return ra - rb
        return (a.order ?? 0) - (b.order ?? 0)
      })
    // 防止把父条目拖进自己的子树形成环。
    const isDescendant = (id: string, ancestorId: string): boolean => {
      let current: string | undefined = id
      const seen = new Set<string>()
      while (current && !seen.has(current)) {
        if (current === ancestorId) return true
        seen.add(current)
        current = libraryRecords.find((item) => item.id === current)?.parentId
      }
      return false
    }
    const moving = ids.filter(
      (id, index) => ids.indexOf(id) === index && id !== targetId && !isDescendant(targetId, id)
    )
    if (moving.length === 0) return
    const movingSet = new Set(moving)
    const orderedMoving = sortByVisible(libraryRecords.filter((item) => movingSet.has(item.id)))
    if (orderedMoving.length === 0) return
    const parentId = mode === 'child' ? targetId : target.parentId ?? ''
    // child：目标是父级，新条目接在它现有子条目最前；
    // before/after：与目标同级，按当前可见顺序把被拖条目插入目标前/后。
    const siblings = sortByVisible(
      libraryRecords.filter(
        (item) => !movingSet.has(item.id) && (item.parentId ?? '') === parentId
      )
    )
    const insertAt = mode === 'child' ? 0 : siblings.findIndex((item) => item.id === targetId)
    const baseOrder = insertAt < 0 ? siblings.length : mode === 'after' ? insertAt + 1 : insertAt
    const orders = new Map<string, number>()
    siblings.forEach((item, index) => {
      orders.set(item.id, index >= baseOrder ? index + orderedMoving.length : index)
    })
    const movingOrder = new Map(orderedMoving.map((item, index) => [item.id, baseOrder + index]))
    updateRecordsBatch((item) => {
      const nextMovingOrder = movingOrder.get(item.id)
      if (nextMovingOrder !== undefined) {
        return { parentId: parentId || undefined, order: nextMovingOrder }
      }
      const nextOrder = orders.get(item.id)
      if (nextOrder === undefined || item.order === nextOrder) return null
      return { order: nextOrder }
    })
  }

  /**
   * 从 Zotero 只读导入：
   * - 题录规范化为 Cite Weave 自己的文献记录（完整期刊名、卷期页码、ISSN、正确的条目类型）；
   * - 重复条目自动合并（Zotero 内同一篇的网页副本 / 预印本副本、文献库里已有的同一篇、
   *   旧版导入留下的重复记录），并保留用户手动改过的字段；
   * - 子笔记迁移到阅读器笔记（新记录按首选附件 docKey，旧版 `${id}:` 下的笔记一并搬过去）；
   * - 本地存储与链接 PDF 附件都复制到 Cite Weave 附件目录，双击即可在阅读器打开。
   */
  const [zoteroImportOpen, setZoteroImportOpen] = useState(false)
  const [zoteroImporting, setZoteroImporting] = useState(false)
  const handleZoteroImport = async (payload: ZoteroImportPayload) => {
    setZoteroImporting(true)
    try {
      const now = Date.now()
      const existingById = new Map<string, ImportRecord>()
      for (const item of [...recentImports, ...currentBatch] as unknown as ImportRecord[]) {
        if (!existingById.has(item.id)) existingById.set(item.id, item)
      }
      const groups = groupZoteroItems(payload.items)
      const newRecords: ImportRecord[] = []
      const claimedExisting = new Set<string>()
      const removedIds = new Set<string>()
      const existingZoteroIds = [...existingById.keys()].filter((id) => id.startsWith('zotero-'))
      const junkNotesPurged = purgeJunkReaderNotes(existingZoteroIds)
      let updated = 0
      let mergedDuplicates = 0
      let notesMigrated = 0
      let attachmentsAdded = 0
      let annotationsImported = 0

      const mergePatch = (
        base: ZoteroRecordLike,
        patch: Record<string, any>
      ): ZoteroRecordLike => {
        const next: ZoteroRecordLike = { ...base, ...patch }
        if (patch.metadata && typeof patch.metadata === 'object') {
          next.metadata = { ...(base.metadata ?? {}), ...patch.metadata }
        }
        return next
      }

      for (const group of groups) {
        // Zotero 插件占位条目（Addon item）不是文献：跳过，并清理旧版导入留下的占位记录。
        if (isZoteroPluginItem(group.item)) {
          for (const id of group.memberKeys.map((key) => `zotero-${key}`)) {
            if (existingById.has(id)) removedIds.add(id)
          }
          continue
        }
        const draft = buildZoteroRecord(group.item, now)
        const groupIds = group.memberKeys.map((key) => `zotero-${key}`)
        const comparable = comparableFromZoteroItem(group.item)
        const candidates = [...existingById.values()].filter((record) => {
          if (claimedExisting.has(record.id) || removedIds.has(record.id)) return false
          if (groupIds.includes(record.id)) return true
          return isSameZoteroWork(
            comparableFromRecord(record as unknown as ZoteroRecordLike),
            comparable
          )
        })
        let target: ImportRecord | undefined
        if (candidates.length > 0) {
          const exact = candidates.find((record) => record.id === draft.id)
          target =
            exact ??
            [...candidates].sort(
              (a, b) =>
                existingRecordScore(b as unknown as ZoteroRecordLike) -
                existingRecordScore(a as unknown as ZoteroRecordLike)
            )[0]
        }
        const duplicateTargets = target
          ? candidates.filter((record) => record.id !== target!.id)
          : []
        if (target) claimedExisting.add(target.id)
        const recordId = target ? target.id : draft.id

        let working: ZoteroRecordLike = target
          ? ({ ...(target as unknown as ZoteroRecordLike) } as ZoteroRecordLike)
          : ({ ...(draft as unknown as ZoteroRecordLike) } as ZoteroRecordLike)
        const combined: Record<string, any> = {}
        const applyPatch = (patch: Record<string, any>) => {
          for (const [key, value] of Object.entries(patch)) {
            if (key === 'metadata' && value && typeof value === 'object') {
              combined.metadata = {
                ...(combined.metadata ?? {}),
                ...(value as Record<string, unknown>)
              }
            } else {
              combined[key] = value
            }
          }
          working = mergePatch(working, patch)
        }

        if (target) {
          applyPatch(
            refreshZoteroRecordPatch(working, group.item, {
              hasPdf: (working.fileAttachments?.length ?? 0) > 0
            })
          )
          for (const duplicate of duplicateTargets) {
            applyPatch(
              mergeRecordIntoPatch(working, duplicate as unknown as ZoteroRecordLike)
            )
            claimedExisting.add(duplicate.id)
            removedIds.add(duplicate.id)
          }
        }

        // PDF 附件：Zotero 里可能是「链接文件」（D:\...）或本地存储文件，统一复制进 Cite Weave 的附件目录。
        const refs: PersistedAttachment[] = Array.isArray(working.fileAttachments)
          ? [...(working.fileAttachments as unknown as PersistedAttachment[])]
          : []
        // Zotero 原始附件路径 → 落库后的附件引用 / 字节，供 PDF 注释归一化坐标时复用。
        const pathRefs = new Map<string, PersistedAttachment>()
        const pathBytes = new Map<string, Uint8Array>()
        if (payload.importAttachments && group.item.attachmentPaths.length > 0) {
          for (const sourcePath of group.item.attachmentPaths) {
            try {
              const rawBytes = await window.api.zoteroReadAttachment(sourcePath)
              const bytes = rawBytes instanceof Uint8Array ? new Uint8Array(rawBytes) : new Uint8Array(rawBytes)
              if (bytes.byteLength === 0) continue
              const fileName = sourcePath.split(/[\\/]/).pop() || `${recordId}.pdf`
              const ref = await window.api.saveAttachment({ recordId, fileName, bytes })
              pathRefs.set(sourcePath, ref)
              pathBytes.set(sourcePath, bytes)
              if (!refs.some((item) => item.sha256 === ref.sha256)) {
                refs.push({ ...ref, duplicate: false })
                attachmentsAdded += 1
              }
            } catch {
              // 单个附件读取/保存失败不影响题录与笔记导入
            }
          }
        }
        const hasPdf = refs.length > 0
        if (hasPdf) {
          combined.fileAttachments = refs
          combined.extension = 'pdf'
          combined.size = refs.reduce((sum, item) => sum + (item.size || 0), 0)
        }

        if (target) {
          updateRecord(recordId, combined as Partial<ImportRecord>)
          updated += 1
        } else {
          const created = { ...(draft as unknown as ImportRecord), ...combined } as ImportRecord
          newRecords.push(created)
        }

        // 笔记迁移：旧 `${recordId}:` / 被合并旧记录的笔记都搬到阅读器实际使用的 docKey。
        const docKey = hasPdf ? `${recordId}:${refs[0].id}` : `${recordId}:`
        const moveFrom = [
          ...(target ? [recordId] : []),
          ...duplicateTargets.map((record) => record.id),
          ...groupIds.filter((id) => id !== recordId)
        ]
        const incomingNotes = buildZoteroReaderNotes(group.item.notes)
        // 旧版导入把 Zotero 笔记标成了 AI 写入；正文对得上 Zotero 笔记的旧笔记去掉该标记。
        stripAiSourceForNotes(docKey, incomingNotes)
        if (moveFrom.length > 0) {
          notesMigrated += moveReaderNotesForRecords(moveFrom, docKey, { clearAiSource: true })
        }
        if (incomingNotes.length > 0) {
          notesMigrated += appendReaderNotes(docKey, incomingNotes)
        }

        // PDF 注释（Zotero 阅读器里的高亮 / 下划线 / 便签 / 文本等）→ 对应附件的阅读器批注。
        // 注释坐标是 PDF 坐标（原点左下），需按页面视口换算成归一化页面坐标再保存。
        const incomingAnnotations = group.item.annotations ?? []
        if (incomingAnnotations.length > 0) {
          const byAttachment = new Map<string, typeof incomingAnnotations>()
          for (const annotation of incomingAnnotations) {
            if (!annotation.attachmentPath) continue
            const list = byAttachment.get(annotation.attachmentPath)
            if (list) list.push(annotation)
            else byAttachment.set(annotation.attachmentPath, [annotation])
          }
          for (const [sourcePath, list] of byAttachment) {
            const baseName = sourcePath.split(/[\\/]/).pop() || ''
            const targetRef =
              pathRefs.get(sourcePath) ??
              refs.find((item) => item.fileName === baseName) ??
              (refs.length === 1 ? refs[0] : undefined)
            if (!targetRef) continue
            let bytes = pathBytes.get(sourcePath)
            if (!bytes) {
              try {
                const raw = await window.api.readAttachment({ path: targetRef.path })
                bytes = raw instanceof Uint8Array ? new Uint8Array(raw) : new Uint8Array(raw)
              } catch {
                continue
              }
            }
            const annotationDocKey = `${recordId}:${targetRef.id}`
            const existing = loadReaderAnnotations(annotationDocKey)
            const existingIds = new Set(existing.map((item) => item.id))
            const viewports = await loadPdfPageViewports(
              bytes,
              list.map((item) => item.pageIndex)
            )
            const built = buildZoteroReaderAnnotations(
              list,
              createZoteroRectNormalizer(viewports),
              existingIds
            )
            if (built.length > 0) {
              saveReaderAnnotations(annotationDocKey, [...existing, ...built])
              annotationsImported += built.length
            }
          }
        }
        mergedDuplicates += group.mergedCount + duplicateTargets.length
      }

      for (const id of removedIds) removeRecord(id)
      if (newRecords.length > 0) {
        setRecentImports((previous) => [
          ...newRecords,
          ...previous.filter((item) => !newRecords.some((created) => created.id === item.id))
        ])
      }
      setZoteroImportOpen(false)
      setActiveItem('library')
      setImportNotice(
        `Zotero 导入完成：新增 ${newRecords.length} 条，更新 ${updated} 条` +
          `${mergedDuplicates > 0 ? `，自动合并 ${mergedDuplicates} 条重复项` : ''}` +
          `${notesMigrated > 0 ? `，迁移 ${notesMigrated} 条笔记` : ''}` +
          `${annotationsImported > 0 ? `，导入 ${annotationsImported} 条批注` : ''}` +
          `${junkNotesPurged > 0 ? `，清理 ${junkNotesPurged} 条插件垃圾笔记` : ''}` +
          `${attachmentsAdded > 0 ? `，导入 ${attachmentsAdded} 个 PDF 附件` : ''}。`
      )
      window.dispatchEvent(new CustomEvent('citeweave-library-changed'))
    } finally {
      setZoteroImporting(false)
    }
  }

  // 分类管理：新建 / 重命名 / 删除（删除分类不删除条目）。
  // 文献库与文章库各管各的分类与记录：操作只作用于当前所在的库。
  const updateActiveScopeRecords = (
    updater: (item: ImportRecord) => Partial<ImportRecord> | null
  ) => {
    const apply = (previous: ImportRecord[]) =>
      previous.map((item) => {
        const patch = updater(item)
        return patch ? { ...item, ...patch } : item
      })
    if (isArticlesWorkspace) {
      setArticleRecords(apply)
      return
    }
    setCurrentBatch(apply)
    setRecentImports(apply)
  }
  const createCollection = (name: string) => {
    updateActiveCollections((prev) => (prev.includes(name) ? prev : [...prev, name]))
  }
  const renameCollection = (oldName: string, newName: string) => {
    updateActiveCollections((prev) => prev.map((item) => (item === oldName ? newName : item)))
    updateActiveScopeRecords((item) => {
      if (!(item.collections ?? []).includes(oldName)) return null
      return {
        collections: (item.collections ?? []).map((c) => (c === oldName ? newName : c))
      }
    })
    updateActiveFileManagerView((prev) =>
      prev.kind === 'collection' && prev.name === oldName
        ? { kind: 'collection', name: newName }
        : prev
    )
  }
  /** 分类拖动换位/成为子集。 */
  const reorderCollection = (dragged: string, target: string, mode: 'before' | 'after' | 'child') => {
    const result = moveCollection(activeCollections, activeCollectionTree, dragged, target, mode)
    if (result.collections === activeCollections) return
    updateActiveCollections(() => result.collections)
    updateActiveCollectionTree(() => result.tree)
  }

  const deleteCollection = (name: string) => {
    updateActiveCollections((prev) => prev.filter((item) => item !== name))
    updateActiveScopeRecords((item) => {
      if (!(item.collections ?? []).includes(name)) return null
      return { collections: (item.collections ?? []).filter((c) => c !== name) }
    })
    updateActiveFileManagerView((prev) =>
      prev.kind === 'collection' && prev.name === name ? { kind: 'all' } : prev
    )
  }

  const confirmDuplicate = (record: LibraryRecord) => {
    const target = findRecord(record.duplicateOf ?? '')
    if (!target) {
      setImportNotice('未找到对应的原文献，该条目已保留。')
      return
    }
    const merged = mergeIntoTarget(target as MergeableRecord, record as MergeableRecord)
    updateRecord(target.id, {
      ...(merged.patch as Partial<ImportRecord>),
      metadataMessage: '已确认合并疑似重复文献'
    })
    removeRecord(record.id)
    setImportNotice(`已确认合并到「${target.metadata?.title || target.name}」。`)
  }

  /** 文章库导出：Markdown（标题、来源、作者、发布时间、链接、标签、摘要与正文）。 */
  const exportArticleRecords = (items: LibraryRecord[]): void => {
    const sections = items.map((r) => {
      const title = r.metadata?.title || r.name.replace(/\.[^.]+$/, '')
      // 正文开头若与标题重复（如 Markdown 的一级标题），导出时去掉，避免标题出现两遍。
      let body = (r.clipText || '').trim()
      const headingMatch = body.match(/^#\s+([^\n]+)\n?/)
      if (headingMatch && headingMatch[1].trim() === title.trim()) {
        body = body.slice(headingMatch[0].length).replace(/^\s+/, '')
      }
      const tags = Array.from(new Set([...(r.tags ?? []), ...(r.keywords ?? [])].map((t) => String(t).trim()).filter(Boolean)))
      const meta = [
        title ? `# ${title}` : '',
        '',
        r.clipSite ? `- 来源：${r.clipSite}${r.source ? `（${r.source}）` : ''}` : r.source ? `- 来源：${r.source}` : '',
        r.clipAuthor ? `- 作者：${r.clipAuthor}` : '',
        r.clipPublishedAt ? `- 发布时间：${r.clipPublishedAt}` : '',
        r.link ? `- 链接：${r.link}` : '',
        r.clipVideo ? `- 视频：时长 ${r.clipVideo.durationSec ?? '—'} 秒，${r.clipVideo.width ?? '—'}×${r.clipVideo.height ?? '—'}` : '',
        (r.clipImages?.length ?? 0) > 0 ? `- 图片：${r.clipImages!.length} 张` : '',
        tags.length > 0 ? `- 标签：${tags.join('、')}` : '',
        r.abstract ? `\n> ${r.abstract.replace(/\s+/g, ' ').trim()}` : '',
        r.clipInterpretation ? '\n## 详细解读\n\n' + r.clipInterpretation + '\n\n## 原文\n' : '',
        body
      ].filter((line) => line !== '')
      return meta.join('\n')
    })
    const blob = new Blob([sections.join('\n\n---\n\n')], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'citeweave-articles.md'
    a.click()
    URL.revokeObjectURL(url)
  }

  const libraryExport = (items: LibraryRecord[]) => {
    if (items.length === 0) return
    if (items.every((item) => isClipRecordOf(item))) {
      exportArticleRecords(items)
      return
    }
    const lines = items.map((r) => {
      const title = r.metadata?.title || r.name
      const authors = (r.metadata?.authors ?? []).join(' and ')
      const year = r.metadata?.year || ''
      const journal = r.publicationTitle || r.metadata?.journal || ''
      const doi = r.metadata?.doi || r.doi || ''
      return `@article{citeweave_${r.id.replace(/[^a-zA-Z0-9]/g, '')},\n  title={${title}},\n  author={${authors}},\n  year={${year}},\n  journal={${journal}},\n  doi={${doi}}\n}`
    })
    const blob = new Blob([lines.join('\n\n')], { type: 'application/x-bibtex;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'citeweave-export.bib'
    a.click()
    URL.revokeObjectURL(url)
  }

  const libraryTranslate = async (text: string, langpair: string) => {
    const translationSettings = loadTranslationSettings()
    return window.api.translateTitle({
      text,
      langpair,
      engineOrder: translationSettings.order,
      azureKey: translationSettings.azureKey,
      azureRegion: translationSettings.azureRegion,
      deeplApiKey: translationSettings.deeplApiKey,
      deeplPro: translationSettings.deeplPro,
      baiduAppId: translationSettings.baiduAppId,
      baiduSecret: translationSettings.baiduSecret,
      youdaoAppId: translationSettings.youdaoAppId,
      youdaoSecret: translationSettings.youdaoSecret,
      ai: readAiConfig() ?? undefined
    })
  }

  const addDetailAttachments = async (files: FileList) => {
    if (!libraryDetail) return
    const refs = [...(libraryDetail.fileAttachments ?? [])]
    for (const file of Array.from(files)) {
      if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) continue
      try {
        const bytes = new Uint8Array(await file.arrayBuffer())
        const ref = await window.api.saveAttachment({
          recordId: libraryDetail.id,
          fileName: file.name,
          bytes
        })
        if (refs.some((item) => item.sha256 === ref.sha256)) continue
        refs.push({ ...ref, duplicate: false })
      } catch {
        setImportNotice(`附件「${file.name}」保存失败。`)
      }
    }
    libraryUpdate(libraryDetail.id, { fileAttachments: refs })
  }

  const toggleDetailFavorite = () => {
    if (!libraryDetail) return
    const next = !detailFavorite
    setDetailFavorite(next)
    try {
      // 文献库与文章库各用各的收藏表，收藏状态互不串库。
      const key = favoriteKeyForRecord(libraryDetail)
      const favorites = JSON.parse(localStorage.getItem(key) || '{}')
      favorites[libraryDetail.id] = next
      localStorage.setItem(key, JSON.stringify(favorites))
      window.dispatchEvent(new CustomEvent('citeweave-favorites-changed'))
    } catch {
      // 收藏状态写入失败时仅影响本次会话显示。
    }
  }

  const [detailFavorite, setDetailFavorite] = useState(false)
  const showDetail = (record: LibraryRecord) => {
    try {
      const favorites = JSON.parse(localStorage.getItem(favoriteKeyForRecord(record)) || '{}')
      setDetailFavorite(Boolean(favorites[record.id]))
    } catch {
      setDetailFavorite(false)
    }
    setLibraryDetail(record)
  }

  /** 打开随记正文里的文献 / 文章链接（含浮窗转发过来的）：定位到对应记录详情。 */
  const openAppLinkRef = useRef<(href: string) => void>(() => undefined)
  openAppLinkRef.current = (href: string) => {
    const value = String(href || '').trim()
    const match = /^citeweave:\/\/(library|article)\/([A-Za-z0-9_.:-]{1,120})$/.exec(value)
    if (!match) {
      if (/^(https?:\/\/|mailto:)/i.test(value)) void window.api.openExternalUrl(value)
      return
    }
    const record = findRecord(match[2])
    if (!record) return
    const isArticle = match[1] === 'article' || isArticleRecordOf(record)
    setActiveItem(isArticle ? 'articles' : 'library')
    setFileManagerMode(isArticle)
    showDetail(record)
    setRightTool('detail')
    setRightSidebarOpen(true)
  }
  useEffect(() => {
    const off = window.api.onAppOpenLink?.((href) => openAppLinkRef.current(href))
    return () => off?.()
  }, [])
  const openNoteLink = (href: string): void => openAppLinkRef.current(href)

  /** 打开详情并确保右侧信息栏可见：文章没有 PDF 阅读器，详情就是它的「打开」。 */
  const revealDetail = (record: LibraryRecord) => {
    showDetail(record)
    setRightTool('detail')
    setRightSidebarOpen(true)
  }

  /** 文章 / 视频笔记：进入全屏编辑视图（标题、AI 总结、正文/字幕、关键词与标签），并登记到顶部标签栏。 */
  const openClipEditor = (record: LibraryRecord) => {
    const tabKey = `clip:${record.id}`
    const tabTitle = (record.metadata?.title || record.name || '未命名文章').trim()
    setClipTabs((tabs) => {
      if (tabs.some((tab) => tab.key === tabKey)) {
        return tabs.map((tab) => (tab.key === tabKey ? { ...tab, title: tabTitle } : tab))
      }
      return [
        ...tabs,
        { key: tabKey, recordId: record.id, attachmentId: null, title: tabTitle }
      ]
    })
    setClipEditorId(record.id)
  }

  /** 切换顶部文章标签：保留其余标签，只切换当前文章。 */
  const switchClipTab = (key: string) => {
    const tab = clipTabs.find((item) => item.key === key)
    if (!tab) return
    setClipEditorId(tab.recordId)
  }

  /** 关闭单个文章标签：关掉当前标签时切到相邻标签，没有剩余则回到文章库。 */
  const closeClipTab = (key: string) => {
    const index = clipTabs.findIndex((item) => item.key === key)
    if (index < 0) return
    const remaining = clipTabs.filter((item) => item.key !== key)
    setClipTabs(remaining)
    if (key !== `clip:${clipEditorId ?? ''}`) return
    const neighbor = remaining[Math.min(index, remaining.length - 1)]
    if (!neighbor) {
      setClipEditorId(null)
      return
    }
    setClipEditorId(neighbor.recordId)
  }

  /** 关闭全部文章标签并回到文章库。 */
  const closeAllClipTabs = () => {
    setClipTabs([])
    setClipEditorId(null)
  }

  const clipTabInfos: ReaderTabInfo[] = clipTabs.map((tab) => {
    const record = findRecord(tab.recordId)
    const title = (record?.metadata?.title || record?.name || tab.title || '未命名文章').trim()
    return { ...tab, title }
  })

  /** 同一篇文章再次解读：只刷新抓取正文/配图等抓取结果，保留用户改过的标题、摘要、标签与分类。 */
  const mergeReclippedRecord = (
    existing: ImportRecord,
    fresh: ImportRecord,
    clip: ClipRecord
  ): ImportRecord => {
    const manual = new Set(existing.manualFields ?? [])
    const userEditedAbstract =
      manual.has('abstract') ||
      Boolean((existing.metadata as { abstractHtml?: string } | undefined)?.abstractHtml?.trim())
    const freshImages = fresh.clipImages ?? []
    const existingImages = existing.clipImages ?? []
    const freshText = fresh.clipText ?? ''
    const existingText = existing.clipText ?? ''
    const next: ImportRecord = {
      ...existing,
      clipSite: existing.clipSite || fresh.clipSite,
      clipAuthor: existing.clipAuthor || fresh.clipAuthor,
      clipPublishedAt: existing.clipPublishedAt || fresh.clipPublishedAt,
      clipText: freshText.length >= existingText.length ? freshText : existingText,
      clipImages: freshImages.length > 0 ? freshImages : existingImages,
      clipSnapshot: fresh.clipSnapshot ?? existing.clipSnapshot,
      clipVideo: fresh.clipVideo ?? existing.clipVideo,
      size: Math.max(existing.size || 0, fresh.size || 0),
      link: fresh.link || existing.link
    }
    // 本次解读拿到了新的 AI 摘要，且用户没手动改过摘要 → 用新摘要替换旧的。
    if (clip.summary && !userEditedAbstract) {
      const nextAbstract = fresh.abstract ?? ''
      next.abstract = nextAbstract
      if (existing.metadata) {
        next.metadata = {
          ...existing.metadata,
          abstract: nextAbstract,
          abstractZh: '',
          fieldSources: { ...(existing.metadata.fieldSources ?? {}), abstract: 'ai' }
        }
      }
    } else if (!(existing.abstract ?? '').trim() && fresh.abstract) {
      next.abstract = fresh.abstract
    }
    return next
  }

  /** 把抓取记录（网页 / 小红书 / 视频笔记）写入文章库，保留正文、图片/视频附件、摘要、标签与链接。 */
  const addClipToLibrary = (clip: ClipRecord, focusDetail: boolean) => {
    const record = buildClipLibraryRecord(clip)
    const recordId = record.id
    const existing = articleRecords.find((item) => item.id === recordId)
    const nextRecord = existing ? mergeReclippedRecord(existing, record, clip) : record
    setArticleRecords((previous) => {
      const index = previous.findIndex((item) => item.id === recordId)
      if (index < 0) return [nextRecord, ...previous]
      const next = previous.slice()
      next[index] = nextRecord
      return next
    })
    if (focusDetail && !readerRecordId) {
      showDetail(nextRecord)
      setRightTool('detail')
      setRightSidebarOpen(true)
    }
  }

  /** 文章库专属导入：把本地 Markdown / TXT / HTML 文件作为文章写入文章库（不进文献库、不做文献识别）。 */
  const importArticleFiles = async (files: FileList | File[] | null): Promise<void> => {
    const all = Array.from(files ?? [])
    const accepted = all.filter((file) => /\.(md|markdown|txt|html|htm)$/i.test(file.name))
    if (accepted.length === 0) return
    const created: ImportRecord[] = []
    let seq = 0
    for (const file of accepted) {
      let raw = ''
      try {
        raw = await file.text()
      } catch {
        continue
      }
      const ext = (file.name.split('.').pop() || 'txt').toLowerCase()
      const isHtml = ext === 'html' || ext === 'htm'
      const plain = isHtml
        ? raw
            .replace(/<script[\s\S]*?<\/script>/gi, ' ')
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        : raw.trim()
      const heading = (raw.match(/^\s*#\s+(.+)$/m)?.[1] || '').trim()
      const title = heading || file.name.replace(/\.[^.]+$/, '').trim() || file.name
      const now = Date.now() + seq
      seq += 1
      // Markdown 摘要：去掉开头标题行与常见标记符号，避免摘要里重复出现「# 标题」「**」「>` 等原文符号。
      const summarySource =
        ext === 'md' || ext === 'markdown'
          ? plain
              .replace(/^\s*#{1,6}\s+.*(?:\r?\n|$)/, '')
              .replace(/^\s*>\s?/gm, '')
              .replace(/[*_`~]+/g, '')
              .replace(/\s+/g, ' ')
              .trim()
          : plain
      const summary = summarySource.slice(0, 300)
      const siteLabel = isHtml ? 'HTML 文件' : ext === 'txt' ? 'TXT 文件' : 'Markdown 文件'
      created.push({
        id: `cliplib-import-${now}-${Math.random().toString(36).slice(2, 8)}`,
        name: file.name,
        extension: ext,
        size: file.size,
        source: '本地导入',
        status: 'success',
        createdAt: now,
        itemType: 'other',
        identifierKind: 'imported',
        abstract: summary,
        keywords: [],
        tags: [],
        isClip: true,
        clipSite: siteLabel,
        clipText: raw,
        metadataStatus: 'success',
        metadataStage: 'complete',
        metadataProgress: 100,
        manualFields: [],
        collections: [],
        metadata: {
          title,
          authors: [],
          year: '',
          journal: siteLabel,
          doi: '',
          abstract: summary,
          keywords: [],
          originalKeywords: [],
          publisher: '',
          volume: '',
          issue: '',
          pages: '',
          source: '本地导入',
          fieldSources: { title: 'clip', authors: 'clip', abstract: 'clip', keywords: 'clip' },
          queriedAt: new Date(now).toISOString(),
          textExtractionStatus: 'success',
          matchStatus: 'skipped',
          confidence: 1,
          matched: false,
          citationMetrics: []
        }
      })
    }
    if (created.length === 0) return
    setArticleRecords((previous) => [...created, ...previous.filter((item) => !created.some((next) => next.id === item.id))])
    setActiveItem('articles')
    setFileManagerMode(true)
    setIsCollapsed(false)
    showDetail(created[0])
    setRightTool('detail')
    setRightSidebarOpen(true)
  }

  // 启动时把已有剪藏（旧「笔记库」）迁移进文章库：已存在的条目跳过，不重复创建。
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const clips = await window.api.clipList()
        if (cancelled || !Array.isArray(clips) || clips.length === 0) return
        setArticleRecords((previous) => {
          let changed = false
          const next = previous.slice()
          for (const clip of clips) {
            const record = buildClipLibraryRecord(clip)
            const index = next.findIndex((item) => item.id === record.id)
            if (index < 0) {
              next.unshift(record)
              changed = true
              continue
            }
            // 已有条目：只补全抓取正文与图片/视频附件（不覆盖用户改过的摘要、标签等字段）。
            const existing = next[index]
            const nextText =
              (record.clipText?.length ?? 0) > (existing.clipText?.length ?? 0)
                ? record.clipText
                : existing.clipText
            const nextImages =
              (record.clipImages?.length ?? 0) > (existing.clipImages?.length ?? 0)
                ? record.clipImages
                : existing.clipImages
            const nextSize = Math.max(existing.size || 0, record.size || 0)
            const nextVideo = existing.clipVideo ?? record.clipVideo
            const nextSnapshot = record.clipSnapshot ?? existing.clipSnapshot
            if (
              nextText !== existing.clipText ||
              nextImages !== existing.clipImages ||
              nextVideo !== existing.clipVideo ||
              nextSnapshot !== existing.clipSnapshot ||
              nextSize !== existing.size
            ) {
              next[index] = {
                ...existing,
                clipText: nextText,
                clipImages: nextImages,
                clipSnapshot: nextSnapshot,
                clipVideo: nextVideo,
                size: nextSize,
                clipAuthor: existing.clipAuthor || record.clipAuthor,
                clipPublishedAt: existing.clipPublishedAt || record.clipPublishedAt
              }
              changed = true
            }
          }
          return changed ? next : previous
        })
      } catch {
        /* 读取剪藏失败不影响文献库启动 */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // 阅读器等其它位置（无 App 回调）抓取到文献库时通过事件写入文献库。
  useEffect(() => {
    const handler = (event: Event) => {
      const clip = (event as CustomEvent<ClipRecord>).detail
      if (clip) addClipToLibrary(clip, false)
    }
    window.addEventListener('citeweave-clip-to-library', handler)
    return () => window.removeEventListener('citeweave-clip-to-library', handler)
  })

  /** 把「文献抓取」结果写入文献库：题录 + PDF 附件 + 原页链接（原页跳转）。 */
  const addLiteratureToLibrary = (entry: LiteratureSavePayload, focusDetail: boolean) => {
    const recordId = entry.libraryRecordId || `litlib-${entry.draftId}`
    const attachment = entry.attachment
    const screenshot = entry.screenshot
    const persistedAttachments: PersistedAttachment[] = []
    if (attachment) {
      persistedAttachments.push({
        id: attachment.id,
        fileName: attachment.fileName,
        path: attachment.path,
        sha256: attachment.sha256,
        size: attachment.size,
        addedAt: attachment.addedAt,
        duplicate: false,
        kind: 'pdf'
      })
    }
    if (screenshot) {
      persistedAttachments.push({
        id: screenshot.id,
        fileName: screenshot.fileName,
        path: screenshot.path,
        sha256: screenshot.sha256,
        size: screenshot.size,
        addedAt: screenshot.addedAt,
        duplicate: false,
        kind: 'screenshot'
      })
    }
    const capturedAtMs = Date.parse(entry.savedAt) || Date.now()
    const importedItemType: ImportRecord['itemType'] =
      entry.itemType === 'journalArticle'
        ? 'journalArticle'
        : entry.itemType === 'book'
          ? 'book'
          : entry.itemType === 'bookChapter'
            ? 'bookChapter'
            : 'other'
    const enrichmentSource = entry.enrichment?.sources?.[0] || ''
    const filledFields = new Set(entry.enrichment?.filledFields ?? [])
    const fieldSourceFor = (field: string): string => {
      if (filledFields.has(field) && enrichmentSource) return enrichmentSource
      return 'web-clip'
    }
    const keywords = entry.keywords ?? []
    const record: ImportRecord = {
      id: recordId,
      name: entry.title || entry.url,
      extension: attachment ? 'pdf' : screenshot ? 'png' : 'html',
      size: (attachment?.size ?? 0) + (screenshot?.size ?? 0),
      source: '文献抓取',
      status: 'success',
      createdAt: capturedAtMs,
      itemType: importedItemType,
      literatureItemType: entry.itemType,
      identifierKind: 'literature',
      doi: entry.doi,
      issn: entry.issn,
      publicationTitle: entry.journal,
      publisher: entry.publisher,
      volume: entry.volume,
      issue: entry.issue,
      pages: entry.pages,
      abstract: entry.abstract,
      keywords,
      link: entry.url,
      fileAttachments: persistedAttachments,
      metadataStatus: 'success',
      metadataStage: 'complete',
      metadataProgress: 100,
      manualFields: [],
      collections: [],
      metadata: {
        title: entry.title || entry.url,
        originalTitle: entry.title || entry.url,
        authors: entry.authors ?? [],
        year: entry.year,
        journal: entry.journal,
        doi: entry.doi,
        issn: entry.issn,
        abstract: entry.abstract,
        keywords,
        originalKeywords: keywords,
        databaseKeywords: [],
        aiKeywords: [],
        publisher: entry.publisher,
        volume: entry.volume,
        issue: entry.issue,
        pages: entry.pages,
        source: enrichmentSource ? `文献抓取 / ${enrichmentSource}` : '文献抓取',
        fieldSources: {
          title: fieldSourceFor('title'),
          authors: fieldSourceFor('authors'),
          year: fieldSourceFor('year'),
          journal: fieldSourceFor('journal'),
          publisher: fieldSourceFor('publisher'),
          doi: fieldSourceFor('doi'),
          issn: fieldSourceFor('issn'),
          volume: fieldSourceFor('volume'),
          issue: fieldSourceFor('issue'),
          pages: fieldSourceFor('pages'),
          abstract: fieldSourceFor('abstract'),
          keywords: fieldSourceFor('keywords')
        },
        queriedAt: entry.capturedAt,
        textExtractionStatus: 'success',
        matchStatus: 'skipped',
        confidence: 1,
        matched: false,
        citationMetrics: []
      }
    }
    setRecentImports((previous) => [record, ...previous.filter((item) => item.id !== recordId)])
    if (focusDetail && !readerRecordId) {
      showDetail(record)
      setRightTool('detail')
      setRightSidebarOpen(true)
    }
  }

  // 阅读器（无 App 回调）中完成文献抓取时，通过事件写入文献库。
  useEffect(() => {
    const handler = (event: Event) => {
      const payload = (event as CustomEvent<LiteratureSavePayload>).detail
      if (payload) addLiteratureToLibrary(payload, false)
    }
    window.addEventListener('citeweave-literature-to-library', handler)
    return () => window.removeEventListener('citeweave-literature-to-library', handler)
  })

  /** 信息侧栏开关：展开时若尚未选中文献，自动选中当前库（文献库 / 文章库）列表第一条，保证按钮点击必有内容反馈。 */
  const toggleRightSidebar = () => {
    const alive = (list: LibraryRecord[]) => list.filter((item) => !item.trashedAt)
    const fallback =
      activeItem === 'articles'
        ? alive(articleRecords)[0]
        : activeItem === 'library'
          ? alive(literatureRecords)[0]
          : alive(libraryRecords)[0]
    if (!rightSidebarOpen && !libraryDetail && fallback) {
      showDetail(fallback)
    }
    setRightSidebarOpen((value) => !value)
  }

  // 切换文献库 / 文章库时，右侧详情跟随当前库：保留同库的未删除选中项，否则落到该库第一条未删除记录。
  // 回收站里的条目不能自动显示在详情栏，否则列表空着时右侧还会出现已删除的文章。
  useEffect(() => {
    if (activeItem !== 'library' && activeItem !== 'articles') return
    const wantClip = activeItem === 'articles'
    const list = libraryRecordsRef.current.filter(
      (item) => isClipRecordOf(item) === wantClip && !item.trashedAt
    )
    setLibraryDetail((previous) => {
      if (previous && isClipRecordOf(previous) === wantClip && !previous.trashedAt) return previous
      return list[0] ?? null
    })
    // 只在切换导航时重置，库内新增/更新记录不打断当前详情。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItem])

  // 视图（回收站 / 分类 / 最近阅读 / 全部）或记录状态变化时：详情栏当前条目若已不在可见列表内，
  // 就清空详情，避免列表为空时右侧仍显示已删除（回收站）或不属于当前视图的条目。
  const activeVisibleRecords =
    activeItem === 'articles' ? visibleArticleRecords : activeItem === 'library' ? visibleLibraryRecords : null
  useEffect(() => {
    if (!activeVisibleRecords) return
    setLibraryDetail((previous) => {
      if (!previous) return previous
      return activeVisibleRecords.some((item) => item.id === previous.id) ? previous : null
    })
  }, [activeVisibleRecords])

  /** 右栏按钮：浏览器 / 下载 / 插件；阅读器与文献库共用同一套。 */
  const openBrowserTool = (input = '') => {
    setBrowserPendingUrl(input)
    setBrowserNavToken((value) => value + 1)
    setRightTool('browser')
    setRightSidebarOpen(true)
  }

  const openPluginsTool = () => {
    if (readerRecordId) flushReading(readerRecordId)
    setReaderRecordId(null)
    setReaderAttachmentId(null)
    setReaderInitialPage(undefined)
    setActiveItem('plugins')
    setSettingsOpen(false)
    setRightTool('detail')
  }

  /**
   * 社区下载并自动安装插件成功后：切回文献库，打开该插件在右侧栏的入口。
   * Zotero 式「下载即生效」——用户不用自己找入口。没有右侧栏面板的插件（引用宏助手）
   * 只切回文献库，不强行打开某个面板。
   */
  const handlePluginInstalled = (plugin: { id: string }) => {
    void window.api.pluginList().then((list) => {
      setInstalledPlugins(list)
      const enabled = (id: string) =>
        list.some((p) => p.manifest.id === id && p.enabled && !p.error)
      let tool: RightTool = 'detail'
      if (plugin.id === OFFICIAL_PLUGIN_IDS.linkToMarkdown && enabled(plugin.id)) tool = 'linkImport'
      else if (plugin.id === OFFICIAL_PLUGIN_IDS.linkReader && enabled(plugin.id)) tool = 'linkReader'
      else if (plugin.id === OFFICIAL_PLUGIN_IDS.desktopLauncher && enabled(plugin.id)) tool = 'launcher'
      setReaderRecordId(null)
      setActiveItem('library')
      setSettingsOpen(false)
      setRightTool(tool)
      setRightSidebarOpen(true)
    })
  }

  /** 按持久化路径恢复 File；同一附件只读取一次，供阅读器与缩略图共用。 */
  const loadAttachmentFile = async (recordId: string, ref: PersistedAttachment): Promise<File> => {
    const key = `${recordId}:${ref.id}`
    const cached = fileObjectsRef.current.get(key)
    if (cached) return cached
    const rawBytes = await window.api.readAttachment({ path: ref.path })
    // 兼容旧格式（number[]）与新格式（Uint8Array）：统一转成 Uint8Array 再构造 File。
    const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes)
    const file = new File([new Uint8Array(bytes)], ref.fileName, { type: 'application/pdf' })
    fileObjectsRef.current.set(key, file)
    return file
  }

  const openAttachment = async (
    record: LibraryRecord,
    ref?: PersistedAttachment,
    page?: number
  ) => {
    const target = ref ?? record.fileAttachments?.[0]
    if (!target) {
      revealDetail(record)
      return
    }
    // 网页截图等非 PDF 附件：交给系统默认程序查看，不进入 PDF 阅读器。
    if (target.kind === 'screenshot' || /\.(png|jpe?g|webp|gif)$/i.test(target.fileName)) {
      const result = await window.api.openAttachmentFile({ path: target.path })
      if (!result.opened) console.error('[CiteWeave] 打开附件失败', result.error)
      revealDetail(record)
      return
    }
    try {
      await loadAttachmentFile(record.id, target)
      // 记录到顶部文献标签栏：同一篇文献重复打开只聚焦原标签，不新建
      const tabKey = `${record.id}:${target.id}`
      const tabTitle = record.metadata?.title?.trim() || record.name
      setReaderTabs((tabs) => {
        if (tabs.some((tab) => tab.key === tabKey)) {
          return tabs.map((tab) =>
            tab.key === tabKey ? { ...tab, title: tabTitle, fileName: target.fileName } : tab
          )
        }
        return [
          ...tabs,
          {
            key: tabKey,
            recordId: record.id,
            attachmentId: target.id,
            title: tabTitle,
            fileName: target.fileName
          }
        ]
      })
      // 同步详情记录：阅读器内的信息面板复用外部详情组件，需指向当前阅读的文献
      showDetail(record)
      setReaderAttachmentId(target.id)
      setReaderInitialPage(page)
      setReaderRecordId(record.id)
      setRightTool('detail')
    } catch (error) {
      console.error('[CiteWeave] 打开 PDF 附件失败，回退到详情预览', error)
      revealDetail(record)
    }
  }

  /**
   * 全文翻译完成后写入译文附件：文件已由 PdfReader 通过既有 attachment:save 落到
   * userData/attachments，这里只把引用（含译文标记）合并进文献记录并去重，
   * 因此重启后附件仍在，详情的「附件预览」可直接看到并点击打开。
   */
  const attachTranslatedPdf = (
    recordId: string,
    ref: PersistedAttachment,
    meta?: {
      target: 'zh' | 'en'
      variant?: 'mono' | 'dual'
      sourceAttachmentId?: string
      sourceFileName: string
      glossarySignature?: string
    }
  ) => {
    const marked: PersistedAttachment = {
      ...ref,
      kind: 'translation',
      target: meta?.target,
      variant: meta?.variant ?? 'dual',
      sourceAttachmentId: meta?.sourceAttachmentId,
      sourceFileName: meta?.sourceFileName,
      engineVersion: 2,
      glossarySignature: meta?.glossarySignature
    }
    const stalePaths: string[] = []
    const apply = (previous: ImportRecord[]) =>
      previous.map((item) => {
        if (item.id !== recordId) return item
        const existing = item.fileAttachments ?? []
        const same = existing.find((attachment) => attachment.id === marked.id)
        if (same) {
          return {
            ...item,
            fileAttachments: existing.map((attachment) =>
              attachment.id === marked.id ? { ...attachment, ...marked } : attachment
            )
          }
        }
        // 重新翻译后替换同一来源、同一目标语言的旧译文附件，避免列表里堆多份。
        const kept = existing.filter((attachment) => {
          if (attachment.kind !== 'translation') return true
          const sameTarget = (attachment.target ?? 'zh') === (marked.target ?? 'zh')
          const sameVariant = (attachment.variant ?? 'dual') === (marked.variant ?? 'dual')
          const sameSource =
            attachment.sourceAttachmentId && marked.sourceAttachmentId
              ? attachment.sourceAttachmentId === marked.sourceAttachmentId
              : attachment.sourceFileName && marked.sourceFileName
                ? attachment.sourceFileName === marked.sourceFileName
                : attachment.fileName === marked.fileName
          const replace = sameTarget && sameVariant && sameSource
          if (replace && attachment.path !== marked.path) stalePaths.push(attachment.path)
          return !replace
        })
        return { ...item, fileAttachments: [...kept, marked] }
      })
    setCurrentBatch(apply)
    setRecentImports(apply)
    if (stalePaths.length > 0) void window.api.deleteAttachments({ paths: stalePaths })
  }

  const libraryOpenReader = (record: LibraryRecord) => {
    if (isClipRecordOf(record)) {
      // 文章 / 视频没有 PDF 阅读器：点进去进入全屏编辑，侧栏详情只做概览。
      revealDetail(record)
      openClipEditor(record)
      return
    }
    void openAttachment(record)
  }

  /** 当前激活标签 key；没有打开的文献时为 null。 */
  const activeReaderTabKey = readerRecordId ? `${readerRecordId}:${readerAttachmentId ?? ''}` : null

  /** 标签展示标题跟随最新元数据；文献被删除时保留原标签标题。 */
  const readerTabInfos: ReaderTabInfo[] = readerTabs.map((tab) => {
    const record = findRecord(tab.recordId)
    return {
      ...tab,
      title:
        record?.metadata?.title?.trim() || record?.name || tab.title || tab.fileName || '未命名文献'
    }
  })

  /** 离开阅读视图但保留已打开的文献标签，回到文献库（点击「文献库」标签 / 返回 / Esc）。 */
  const loadReaderTabPages = useCallback(async (tabKey: string): Promise<string[] | null> => {
    const file = fileObjectsRef.current.get(tabKey)
    if (!file) return null
    try {
      const bytes = await file.arrayBuffer()
      const pages = await window.api.pdfPageTexts(new Uint8Array(bytes))
      return Array.isArray(pages) ? pages : null
    } catch {
      return null
    }
  }, [])

  const leaveReaderView = () => {
    if (readerRecordId) flushReading(readerRecordId)
    setReaderRecordId(null)
    setReaderAttachmentId(null)
    setReaderInitialPage(undefined)
    setRightTool((tool) => (tool === 'ai' ? 'detail' : tool))
  }

  /** 切换到某个已打开的文献标签（阅读器内或文献库顶部标签栏均可触发）。 */
  const switchReaderTab = (key: string) => {
    if (key === activeReaderTabKey) return
    const tab = readerTabs.find((item) => item.key === key)
    if (!tab) return
    if (readerRecordId) flushReading(readerRecordId)
    const record = findRecord(tab.recordId)
    if (record) showDetail(record)
    setReaderAttachmentId(tab.attachmentId)
    // 切换文献后从该文献上次读到的页码继续（reading.lastReadPage）
    setReaderInitialPage(undefined)
    setReaderRecordId(tab.recordId)
  }

  /** 关闭单个文献标签；关掉当前标签时切到相邻标签，没有剩余标签则回到文献库。 */
  const closeReaderTab = (key: string) => {
    const index = readerTabs.findIndex((item) => item.key === key)
    const closing = readerTabs[index]
    if (!closing) return
    flushReading(closing.recordId)
    const remaining = readerTabs.filter((item) => item.key !== key)
    setReaderTabs(remaining)
    if (key !== activeReaderTabKey) return
    const neighbor = remaining[Math.min(index, remaining.length - 1)]
    if (!neighbor) {
      setReaderRecordId(null)
      setReaderAttachmentId(null)
      setReaderInitialPage(undefined)
      setRightTool((tool) => (tool === 'ai' ? 'detail' : tool))
      return
    }
    const record = findRecord(neighbor.recordId)
    if (record) showDetail(record)
    setReaderAttachmentId(neighbor.attachmentId)
    setReaderInitialPage(undefined)
    setReaderRecordId(neighbor.recordId)
  }

  /** 关闭全部文献标签并回到文献库。 */
  const closeAllReaderTabs = () => {
    if (readerRecordId) flushReading(readerRecordId)
    for (const tab of readerTabs) flushReading(tab.recordId)
    setReaderTabs([])
    setReaderRecordId(null)
    setReaderAttachmentId(null)
    setReaderInitialPage(undefined)
    setRightTool((tool) => (tool === 'ai' ? 'detail' : tool))
  }

  /** 完整重新识别：读取已存 PDF → 提取 / OCR / 元数据解析 / 期刊匹配 → 更新持久化记录并刷新界面。 */
  const reidentifyRecord = async (record: LibraryRecord) => {
    const ref = record.fileAttachments?.[0]
    if (!ref || reidentifyingId) return
    setReidentifyingId(record.id)
    updateRecord(record.id, {
      metadataStatus: 'processing',
      metadataStage: 'reading',
      metadataProgress: 0,
      metadataMessage: '正在重新识别',
      metadataError: undefined
    })
    try {
      const file = await loadAttachmentFile(record.id, ref)
      await runIdentification(record.id, file)
    } catch (error) {
      updateRecord(record.id, {
        metadataStatus: 'failed',
        metadataStage: 'failed',
        metadataProgress: 100,
        metadataMessage: '重新识别失败',
        metadataError: error instanceof Error ? error.message : '无法读取 PDF 附件'
      })
    } finally {
      setReidentifyingId(null)
    }
  }

  const libraryRefreshCitations = (record: LibraryRecord) => {
    const full = findRecord(record.id)
    if (full?.metadata) void handleRefreshCitations(full)
  }

  /** 把 AI「找文献」候选导入文献库：先写入元数据记录，再尝试下载开放获取 PDF 作为附件。 */
  const importLiteratureCandidate = async (
    candidate: AiLiteratureCandidate
  ): Promise<{ ok: boolean; message: string }> => {
    const title = (candidate.title || '').trim()
    if (!title) return { ok: false, message: '候选文献缺少标题，无法导入。' }
    const normalizeDoi = (value?: string) =>
      (value || '').trim().toLowerCase().replace(/^https?:\/\/(dx\.)?doi\.org\//, '')
    const normalizeTitle = (value?: string) =>
      (value || '').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase()
    const doi = normalizeDoi(candidate.doi)
    const titleKey = normalizeTitle(title)
    const existing = libraryRecordsRef.current.find((item) => {
      if (item.trashedAt) return false
      const itemDoi = normalizeDoi(item.doi || item.metadata?.doi)
      if (doi && itemDoi) return doi === itemDoi
      if (doi) return false
      const itemTitle = normalizeTitle(
        (item.metadata?.title || item.name || '').replace(/\.pdf$/i, '')
      )
      return titleKey.length >= 8 && itemTitle === titleKey
    })
    const canTryPdf = Boolean(candidate.doi || candidate.pdfUrl)
    const fetchPdf = async (): Promise<{
      ok: boolean
      fileName: string
      bytes?: Uint8Array
      source?: string
      reason?: string
    }> => {
      if (!canTryPdf) return { ok: false, fileName: '', reason: '该文献没有 DOI 或开放 PDF 地址' }
      try {
        const result = await window.api.fetchOpenAccessPdf({
          doi: candidate.doi || '',
          title,
          pdfUrl: candidate.pdfUrl || undefined
        })
        if (result.status === 'found' && Array.isArray(result.bytes) && result.bytes.length > 0) {
          const fileName =
            result.fileName ||
            `${title.replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').trim().slice(0, 80) || 'document'}.pdf`
          return {
            ok: true,
            fileName,
            bytes: new Uint8Array(result.bytes),
            source: result.source
          }
        }
        return {
          ok: false,
          fileName: '',
          reason:
            result.status === 'not-open-access'
              ? '该文献未标记为开放获取'
              : result.error || '未找到可直接下载的开放 PDF'
        }
      } catch (error) {
        return {
          ok: false,
          fileName: '',
          reason: error instanceof Error ? error.message : 'PDF 下载失败'
        }
      }
    }

    if (existing) {
      const existingTitle = existing.metadata?.title || existing.name
      const hasPdf = (existing.fileAttachments ?? []).some(
        (item) => item.kind !== 'translation' && /\.pdf$/i.test(item.fileName)
      )
      if (hasPdf) return { ok: true, message: `该文献已在文献库中：${existingTitle}` }
      const pdf = await fetchPdf()
      if (!pdf.ok || !pdf.bytes) {
        return {
          ok: true,
          message: `该文献已在文献库中（未附加 PDF：${pdf.reason || '未找到开放 PDF'}）：${existingTitle}`
        }
      }
      try {
        const attachment = await window.api.saveAttachment({
          recordId: existing.id,
          fileName: pdf.fileName,
          bytes: Array.from(pdf.bytes)
        })
        const current = findRecord(existing.id) ?? existing
        updateRecord(current.id, {
          fileAttachments: [
            ...(current.fileAttachments ?? []),
            {
              id: attachment.id,
              fileName: attachment.fileName,
              path: attachment.path,
              sha256: attachment.sha256,
              size: attachment.size,
              addedAt: attachment.addedAt,
              duplicate: false
            }
          ],
          metadataMessage: '已补充开放获取 PDF'
        })
        return { ok: true, message: `已为文献库中的「${existingTitle}」补充开放获取 PDF。` }
      } catch (error) {
        return {
          ok: true,
          message: `文献已在文献库中，但 PDF 保存失败：${error instanceof Error ? error.message : '未知错误'}`
        }
      }
    }

    const recordId = `lit-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const now = Date.now()
    const link =
      candidate.url ||
      (candidate.doi ? `https://doi.org/${candidate.doi}` : candidate.pdfUrl) ||
      ''
    const record: ImportRecord = {
      id: recordId,
      name: title,
      extension: 'literature',
      size: 0,
      source: `AI 找文献${candidate.source ? ` · ${candidate.source}` : ''}`,
      status: 'success',
      createdAt: now,
      itemType: 'journalArticle',
      literatureItemType: 'journalArticle',
      identifierKind: 'literature',
      doi: candidate.doi,
      publicationTitle: candidate.venue,
      link: link || undefined,
      abstract: candidate.abstract,
      fileAttachments: [],
      metadataStatus: 'success',
      metadataStage: 'complete',
      metadataProgress: 100,
      manualFields: [],
      collections: [],
      metadata: {
        title,
        originalTitle: title,
        authors: candidate.authors || [],
        year: candidate.year || '',
        journal: candidate.venue || '',
        doi: candidate.doi || '',
        abstract: candidate.abstract || '',
        keywords: [],
        originalKeywords: [],
        databaseKeywords: [],
        aiKeywords: [],
        publisher: '',
        volume: '',
        issue: '',
        pages: '',
        source: `AI 找文献${candidate.source ? ` / ${candidate.source}` : ''}`,
        fieldSources: {
          title: 'openalex',
          authors: 'openalex',
          year: 'openalex',
          journal: 'openalex',
          doi: 'openalex'
        },
        queriedAt: new Date(now).toISOString(),
        textExtractionStatus: 'success',
        matchStatus: 'skipped',
        confidence: 1,
        matched: false,
        citationMetrics: []
      }
    }
    // 元数据立即进入文献库，再异步补齐开放获取 PDF，避免下载失败导致整条记录丢失
    setRecentImports((previous) => [record, ...previous.filter((item) => item.id !== recordId)])
    libraryRecordsRef.current = [record, ...libraryRecordsRef.current.filter((item) => item.id !== recordId)]
    const pdf = await fetchPdf()
    if (pdf.ok && pdf.bytes) {
      try {
        const attachment = await window.api.saveAttachment({
          recordId,
          fileName: pdf.fileName,
          bytes: Array.from(pdf.bytes)
        })
        updateRecord(recordId, {
          name: `${title}.pdf`,
          extension: 'pdf',
          size: attachment.size,
          source: `AI 找文献 · 开放 PDF（${pdf.source || '开放仓储'}）`,
          fileAttachments: [
            {
              id: attachment.id,
              fileName: attachment.fileName,
              path: attachment.path,
              sha256: attachment.sha256,
              size: attachment.size,
              addedAt: attachment.addedAt,
              duplicate: false
            }
          ]
        })
        return { ok: true, message: `已导入文献库并保存开放获取 PDF：${attachment.fileName}` }
      } catch (error) {
        return {
          ok: true,
          message: `已导入文献库元数据，但 PDF 保存失败：${error instanceof Error ? error.message : '未知错误'}`
        }
      }
    }
    return {
      ok: true,
      message: `已导入文献库（${pdf.reason || '未找到开放 PDF'}，仅保存元数据）。${
        !candidate.isOpenAccess && !candidate.pdfUrl
          ? '如需全文，可点击卡片上的「复制到科研通求助」。'
          : ''
      }`
    }
  }

  /** 引用文献直接抓取 PDF：查找开放获取 PDF → 保存附件 → 写入文献库，不打开阅读器/浏览器界面。 */
  const grabReferencePdf = async (
    ref: PaperReferenceItem
  ): Promise<{ ok: boolean; message: string }> => {
    if (!ref.doi && !ref.openAccessPdfUrl) {
      return { ok: false, message: '该文献没有 DOI 或开放获取 PDF 地址，无法直接抓取。' }
    }
    try {
      const result = await window.api.fetchOpenAccessPdf({
        doi: ref.doi || '',
        title: ref.title,
        pdfUrl: ref.openAccessPdfUrl || undefined
      })
      if (result.status !== 'found' || !Array.isArray(result.bytes) || result.bytes.length === 0) {
        return { ok: false, message: result.error || '未找到可用的开放获取 PDF。' }
      }
      const bytes = new Uint8Array(result.bytes)
      const fileName =
        result.fileName ||
        `${(ref.title || 'reference').replace(/[\\/:*?"<>|\r\n\t]+/g, ' ').trim().slice(0, 80) || 'reference'}.pdf`
      const normalizedDoi = (ref.doi || '').trim().toLowerCase()
      const normalizedTitle = (ref.title || '').trim().toLowerCase()
      const existing = libraryRecords.find((item) => {
        if (item.trashedAt) return false
        const itemDoi = (item.doi || item.metadata?.doi || '').trim().toLowerCase()
        if (normalizedDoi && itemDoi === normalizedDoi) return true
        if (normalizedDoi) return false
        const itemTitle = (item.metadata?.title || item.name || '')
          .replace(/\.pdf$/i, '')
          .trim()
          .toLowerCase()
        return Boolean(normalizedTitle) && itemTitle === normalizedTitle
      })

      if (existing) {
        const attachment = await window.api.saveAttachment({
          recordId: existing.id,
          fileName,
          bytes
        })
        const current = findRecord(existing.id) ?? existing
        const already = (current.fileAttachments ?? []).some(
          (item) => item.sha256 === attachment.sha256
        )
        if (already) {
          return {
            ok: true,
            message: `该 PDF 已存在于「${current.metadata?.title || current.name}」的附件中，未重复保存。`
          }
        }
        updateRecord(current.id, {
          fileAttachments: [
            ...(current.fileAttachments ?? []),
            {
              id: attachment.id,
              fileName: attachment.fileName,
              path: attachment.path,
              sha256: attachment.sha256,
              size: attachment.size,
              addedAt: attachment.addedAt,
              duplicate: false
            }
          ]
        })
        return {
          ok: true,
          message: `已保存到文献库已有条目「${current.metadata?.title || current.name}」的 PDF 附件中。`
        }
      }

      const recordId = `refpdf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const attachment = await window.api.saveAttachment({ recordId, fileName, bytes })
      const now = Date.now()
      const title = ref.title || result.fileName || '引用文献'
      const record: ImportRecord = {
        id: recordId,
        name: title,
        extension: 'pdf',
        size: attachment.size,
        source: '引用文献抓取',
        status: 'success',
        createdAt: now,
        itemType: 'journalArticle',
        literatureItemType: 'journalArticle',
        identifierKind: 'literature',
        doi: ref.doi,
        publicationTitle: ref.venue,
        link: ref.url,
        fileAttachments: [
          {
            id: attachment.id,
            fileName: attachment.fileName,
            path: attachment.path,
            sha256: attachment.sha256,
            size: attachment.size,
            addedAt: attachment.addedAt,
            duplicate: false
          }
        ],
        metadataStatus: 'success',
        metadataStage: 'complete',
        metadataProgress: 100,
        manualFields: [],
        collections: [],
        metadata: {
          title,
          originalTitle: title,
          authors: ref.authors,
          year: ref.year,
          journal: ref.venue,
          doi: ref.doi,
          abstract: '',
          keywords: [],
          originalKeywords: [],
          databaseKeywords: [],
          aiKeywords: [],
          publisher: '',
          volume: '',
          issue: '',
          pages: '',
          source: '引用文献抓取 / OpenAlex',
          fieldSources: {
            title: 'openalex',
            authors: 'openalex',
            year: 'openalex',
            journal: 'openalex',
            doi: 'openalex'
          },
          queriedAt: new Date(now).toISOString(),
          textExtractionStatus: 'success',
          matchStatus: 'skipped',
          confidence: 1,
          matched: false,
          citationMetrics: []
        }
      }
      setRecentImports((previous) => [record, ...previous.filter((item) => item.id !== recordId)])
      return { ok: true, message: `已抓取 PDF 并保存到文献库：${attachment.fileName}` }
    } catch (error) {
      return {
        ok: false,
        message: `抓取失败：${error instanceof Error ? error.message : '未知错误'}`
      }
    }
  }

  /**
   * 引用文献「仅引用」加入文献库：不要求条目有 PDF / 开放获取全文，
   * 只保存题录（标题、作者、年份、期刊、DOI、链接），随后即可在引用中直接选用。
   */
  const addReferenceCitationToLibrary = async (
    ref: PaperReferenceItem
  ): Promise<{ ok: boolean; message: string }> => {
    const normalizedDoi = (ref.doi || '').trim().toLowerCase()
    const normalizedTitle = (ref.title || '').trim().toLowerCase()
    const existing = libraryRecords.find((item) => {
      if (item.trashedAt) return false
      const itemDoi = (item.doi || item.metadata?.doi || '').trim().toLowerCase()
      if (normalizedDoi && itemDoi === normalizedDoi) return true
      if (normalizedDoi) return false
      const itemTitle = (item.metadata?.title || item.name || '')
        .replace(/\.pdf$/i, '')
        .trim()
        .toLowerCase()
      return Boolean(normalizedTitle) && itemTitle === normalizedTitle
    })
    if (existing) {
      return {
        ok: true,
        message: `已在文献库中（可直接引用）：${existing.metadata?.title || existing.name}`
      }
    }
    const now = Date.now()
    const recordId = `refcite-${now}-${Math.random().toString(36).slice(2, 8)}`
    const title = ref.title || '未命名文献'
    const record: ImportRecord = {
      id: recordId,
      name: title,
      extension: ref.doi ? 'doi' : 'ris',
      size: 0,
      source: '引用文献导入',
      status: 'success',
      createdAt: now,
      itemType: 'journalArticle',
      literatureItemType: 'journalArticle',
      identifierKind: 'literature',
      doi: ref.doi,
      publicationTitle: ref.venue,
      link: ref.url,
      metadataStatus: 'success',
      metadataStage: 'complete',
      metadataProgress: 100,
      manualFields: [],
      collections: [],
      metadata: {
        title,
        originalTitle: title,
        authors: ref.authors,
        year: ref.year,
        journal: ref.venue,
        doi: ref.doi,
        abstract: '',
        keywords: [],
        originalKeywords: [],
        databaseKeywords: [],
        aiKeywords: [],
        publisher: '',
        volume: '',
        issue: '',
        pages: '',
        source: '引用文献导入（仅题录）',
        fieldSources: {
          title: 'openalex',
          authors: 'openalex',
          year: 'openalex',
          journal: 'openalex',
          doi: 'openalex'
        },
        queriedAt: new Date(now).toISOString(),
        textExtractionStatus: 'success',
        matchStatus: 'skipped',
        confidence: 1,
        matched: false,
        citationMetrics: []
      }
    }
    setRecentImports((previous) => [record, ...previous.filter((item) => item.id !== recordId)])
    return {
      ok: true,
      message: '已加入文献库（仅题录，无需 PDF）：可在「引用 → 在文档中插入」中直接选用该文献。'
    }
  }

  const [libraryDetail, setLibraryDetail] = useState<LibraryRecord | null>(null)
  // 详情侧栏必须读取实时记录：重新识别更新的是 currentBatch / recentImports，
  // 旧快照会让右侧元数据与期刊指标面板继续拿空 journal / 旧 queriedAt。
  const activeLibraryDetail = libraryDetail ? (findRecord(libraryDetail.id) ?? libraryDetail) : null
  const [reidentifyingId, setReidentifyingId] = useState<string | null>(null)

  // 工作区 AI 面板：读取当前选中文献的 PDF 字节与逐页文本（与阅读器同源，缓存一次）
  const workspacePdfAttachment = activeLibraryDetail
    ? (activeLibraryDetail.fileAttachments || []).find(
        (item) => item.kind !== 'translation' && /\.pdf$/i.test(item.fileName)
      ) || (activeLibraryDetail.fileAttachments || []).find((item) => item.kind !== 'translation')
    : undefined
  const workspaceRecordId = activeLibraryDetail?.id
  const workspaceAttachmentId = workspacePdfAttachment?.id
  const workspacePdfCacheRef = useRef<Map<string, Promise<Uint8Array>>>(new Map())
  const workspacePagesCacheRef = useRef<Map<string, Promise<string[]>>>(new Map())
  const loadWorkspacePdfBytes = useCallback(async (): Promise<Uint8Array> => {
    if (!workspaceRecordId || !workspaceAttachmentId) {
      throw new Error('当前选中的文献没有可读取的 PDF 附件')
    }
    const key = `${workspaceRecordId}:${workspaceAttachmentId}`
    let pending = workspacePdfCacheRef.current.get(key)
    if (!pending) {
      const record = findRecord(workspaceRecordId)
      const attachment = record?.fileAttachments?.find((item) => item.id === workspaceAttachmentId)
      if (!record || !attachment) throw new Error('未找到该文献附件')
      pending = loadAttachmentFile(record.id, attachment).then(
        async (file) => new Uint8Array(await file.arrayBuffer())
      )
      workspacePdfCacheRef.current.set(key, pending)
      pending.catch(() => workspacePdfCacheRef.current.delete(key))
    }
    return pending
  }, [workspaceRecordId, workspaceAttachmentId])
  const loadWorkspacePageTexts = useCallback(async (): Promise<string[]> => {
    const record = workspaceRecordId ? findRecord(workspaceRecordId) : undefined
    // 文章库条目（网页/公众号/视频笔记剪藏）没有 PDF：把抓取到的原文正文交给 AI 助手。
    if (record && isClipRecordOf(record)) {
      const articleText = (record.clipText ?? '').trim()
      return articleText ? [articleText] : []
    }
    if (!workspaceRecordId || !workspaceAttachmentId) return []
    const key = `${workspaceRecordId}:${workspaceAttachmentId}`
    let pending = workspacePagesCacheRef.current.get(key)
    if (!pending) {
      pending = loadWorkspacePdfBytes()
        .then((bytes) => window.api.pdfPageTexts(bytes))
        .then((pages) => (Array.isArray(pages) ? pages : []))
      workspacePagesCacheRef.current.set(key, pending)
      pending.catch(() => workspacePagesCacheRef.current.delete(key))
    }
    return pending
  }, [workspaceRecordId, workspaceAttachmentId, loadWorkspacePdfBytes])
  const workspacePaper = useMemo(() => {
    const record = activeLibraryDetail
    if (!record) return { recordId: 'workspace', title: 'CiteWeave 工作区' }
    const meta = record.metadata
    const abstract = meta?.abstractZh?.trim() || meta?.abstract?.trim()
    const venue = meta?.journal?.trim() || meta?.publisher?.trim()
    const isArticle = isClipRecordOf(record)
    const articleSite = isArticle ? clipSourceOf(record).label : ''
    return {
      recordId: record.id,
      kind: isArticle ? ('article' as const) : ('paper' as const),
      title: meta?.title?.trim() || record.name,
      ...(meta?.authors?.length
        ? { authors: meta.authors }
        : record.clipAuthor
          ? { authors: [record.clipAuthor] }
          : {}),
      ...(meta?.year ? { year: meta.year } : {}),
      ...(isArticle ? (articleSite ? { venue: articleSite } : {}) : venue ? { venue } : {}),
      ...(meta?.doi ? { doi: meta.doi } : {}),
      ...(abstract ? { abstract } : {})
    }
  }, [activeLibraryDetail])
  const workspaceLibraryRef = useRef<Array<{
    id: string
    title: string
    authors: string[]
    year: string
    venue: string
    doi: string
    abstract: string
  }>>([])
  workspaceLibraryRef.current = libraryRecords.map((record) => {
    const meta = record.metadata
    return {
      id: record.id,
      title: meta?.title?.trim() || record.name,
      authors: meta?.authors || [],
      year: meta?.year || '',
      venue: meta?.journal || '',
      doi: meta?.doi || '',
      abstract: meta?.abstractZh || meta?.abstract || ''
    }
  })

  // 把文献库快照同步给 AI 面板（阅读器 / 文章页没有直接传入 libraryItems 时也能读取全部文献）
  useEffect(() => {
    setLibrarySnapshot(
      [...currentBatch, ...recentImports, ...articleRecords].map((record) => {
        const meta = record.metadata
        return {
          id: record.id,
          title: meta?.title?.trim() || record.name,
          authors: meta?.authors || [],
          year: meta?.year || '',
          venue: meta?.journal || '',
          doi: meta?.doi || '',
          abstract: meta?.abstractZh || meta?.abstract || ''
        }
      })
    )
  }, [currentBatch, recentImports, articleRecords])

  /** 文献信息面板：文献库外部侧栏与阅读器内共用同一个详情组件与全部回调。 */
  const renderLibraryDetailPanel = (recordArg?: LibraryRecord) => {
    const detailRecord = recordArg ?? activeLibraryDetail
    if (!detailRecord) {
      return (
        <div className="detail-empty-hint">
          <div className="detail-empty-hint-icon">▤</div>
          <strong>尚未选择文献</strong>
          <span>在中间的文献列表中单击任意一条，即可在这里查看和编辑它的详细信息。</span>
        </div>
      )
    }
    return (
      <LibraryDetail
        record={detailRecord}
        favorite={detailFavorite}
        onClose={() => {
          // 点 × 是关闭整条信息栏：清空选中并收起侧栏，不能只清空选中后留下「尚未选择文献」空态。
          setLibraryDetail(null)
          setRightSidebarOpen(false)
        }}
        onUpdate={(patch) => libraryUpdate(detailRecord.id, patch)}
        onToggleFavorite={toggleDetailFavorite}
        onOpenAttachment={(ref, page) => {
          void openAttachment(detailRecord, ref, page)
        }}
        onLoadAttachment={(ref) => loadAttachmentFile(detailRecord.id, ref)}
        onAddAttachments={(files) => {
          void addDetailAttachments(files)
        }}
        onDeleteAttachment={(ref) => {
          libraryUpdate(detailRecord.id, {
            fileAttachments: (detailRecord.fileAttachments ?? []).filter(
              (item) => item.id !== ref.id
            )
          })
        }}
        onTranslate={libraryTranslate}
        onOpenInBrowser={(url) => openBrowserTool(url)}
        onGrabReferencePdf={grabReferencePdf}
        onCiteReference={addReferenceCitationToLibrary}
        onOpenClipEditor={isClipRecordOf(detailRecord) ? () => openClipEditor(detailRecord) : undefined}
        scope={isArticlesWorkspace ? 'articles' : 'library'}
        onReidentify={() => {
          void reidentifyRecord(detailRecord)
        }}
        reidentifying={reidentifyingId === detailRecord.id}
      />
    )
  }

  const archiveCurrentBatch = () => {
    if (currentBatch.length === 0 || currentBatch.some((item) => item.status === 'processing')) {
      return
    }

    setRecentImports((previous) => [...currentBatch, ...previous])

    setCurrentBatch([])
    setImportNotice('')
  }

  // 文件右键菜单

  const handleContextMenu = (event: MouseEvent, id: string, source: 'current' | 'recent') => {
    event.preventDefault()
    event.stopPropagation()

    setContextMenu({
      id,
      source,
      x: Math.min(event.clientX, window.innerWidth - 180),
      y: Math.min(event.clientY, window.innerHeight - 70)
    })
  }

  // 删除文件

  const deleteRecord = () => {
    if (!contextMenu) return

    if (contextMenu.source === 'current') {
      setCurrentBatch((previous) => previous.filter((item) => item.id !== contextMenu.id))
    } else {
      setRecentImports((previous) => previous.filter((item) => item.id !== contextMenu.id))
    }

    if (expandedFileId === contextMenu.id) setExpandedFileId(null)
    setContextMenu(null)
  }

  // 文件列表：一行并排显示导入状态与元数据识别状态
  const renderFileRow = (item: ImportRecord, source: 'current' | 'recent') => {
    const isExpanded = expandedFileId === item.id

    return (
      <div className={`file-entry ${isExpanded ? 'expanded' : ''}`} key={item.id}>
        <div
          className="file-row"
          role="button"
          tabIndex={0}
          aria-expanded={isExpanded}
          onClick={(event) => {
            event.stopPropagation()
            setExpandedFileId((previous) => (previous === item.id ? null : item.id))
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              setExpandedFileId((previous) => (previous === item.id ? null : item.id))
            }
          }}
          onContextMenu={(event) => handleContextMenu(event, item.id, source)}
        >
          <div className="file-name-cell">
            <div className="file-type-icon">
              <SidebarIcon name="file" />
            </div>

            <div
              className="file-name-info"
              onWheel={(event) => {
                const element = event.currentTarget
                element.scrollLeft +=
                  Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX
                event.preventDefault()
              }}
            >
              <strong>{item.metadata?.title || item.name}</strong>
              <small>{item.source}</small>
            </div>
          </div>

          <div
            className={`file-meta ${item.identifierKind && item.identifierKind !== 'pdf' ? 'reference-kind' : ''}`}
          >
            {formatKind(item)}
          </div>
          <div className="file-meta">
            {item.identifierKind && item.identifierKind !== 'pdf' ? '—' : formatSize(item.size)}
          </div>
          <div>
            <StatusIndicator status={item.status} />
          </div>
          <div>
            <MetadataStatusIndicator item={item} />
          </div>
          <div className="file-time">{formatTime(item.createdAt)}</div>
        </div>

        {isExpanded && (
          <MetadataDetails
            item={item}
            onRetry={handleRetryIdentify}
            retrying={retryingId === item.id}
            onRefreshCitations={handleRefreshCitations}
            refreshingCitations={refreshingCitationId === item.id}
          />
        )}
      </div>
    )
  }

  return (
    <div className={`app-shell ${settingsOpen ? 'settings-fullscreen' : ''}`}>
      {/* 左侧侧边栏 */}

      <aside
        className={`sidebar ${isCollapsed ? 'is-collapsed' : ''} ${isResizing ? 'is-resizing' : ''}`}
        style={{ width: isCollapsed ? 72 : sidebarWidth }}
      >
        {fileManagerMode && isLibraryWorkspace ? (
          <FileManagerSidebar
            collapsed={isCollapsed}
            records={activeItem === 'articles' ? articleRecords : literatureRecords}
            view={activeFileManagerView}
            collections={orderCollections(activeCollections, activeCollectionTree)}
            collectionTree={activeCollectionTree}
            favorites={activeItem === 'articles' ? articleFavorites : libraryFavorites}
            rootLabel={activeItem === 'articles' ? '我的文章' : '我的文献'}
            tagStorageKey={activeItem}
            onSelectView={(next) => updateActiveFileManagerView(() => next)}
            onCreateCollection={createCollection}
            onRenameCollection={renameCollection}
            onDeleteCollection={deleteCollection}
            onReorderCollection={reorderCollection}
            onDropRecords={(ids, name) => libraryAssignCollection(ids, name)}
            onExit={() => setFileManagerMode(false)}
          />
        ) : fileManagerMode && activeItem === 'writing' ? (
          <FileManagerSidebar
            collapsed={isCollapsed}
            records={writing.papers}
            view={writing.view}
            collections={orderCollections(writing.collections, writing.collectionTree)}
            collectionTree={writing.collectionTree}
            favorites={writing.favorites}
            rootLabel="我的论文"
            showRecent={false}
            tagStorageKey="writing"
            onSelectView={(next) => writing.setView(next)}
            onCreateCollection={writing.createCollection}
            onRenameCollection={writing.renameCollection}
            onDeleteCollection={writing.deleteCollection}
            onReorderCollection={writing.reorderCollection}
            onDropRecords={(ids, name) => writing.assignCollection(ids, name)}
            onExit={() => setFileManagerMode(false)}
          />
        ) : fileManagerMode && activeItem === 'quicknotes' ? (
          <FileManagerSidebar
            collapsed={isCollapsed}
            records={quickNotes.notes}
            view={quickNotes.view}
            collections={orderCollections(quickNotes.collections, quickNotes.collectionTree)}
            collectionTree={quickNotes.collectionTree}
            favorites={quickNotes.favorites}
            rootLabel="我的随记"
            showRecent={false}
            showFavorites={false}
            tagStorageKey="quicknotes"
            onSelectView={(next) => quickNotes.setView(next)}
            onCreateCollection={quickNotes.createCollection}
            onRenameCollection={quickNotes.renameCollection}
            onDeleteCollection={quickNotes.deleteCollection}
            onReorderCollection={quickNotes.reorderCollection}
            onDropRecords={(ids, name) => quickNotes.assignCollection(ids, name)}
            onDropRecordsRoot={(ids) => quickNotes.assignCollection(ids, null)}
            onDropTrash={(ids) => quickNotes.trashNotes(ids)}
            onExit={() => setFileManagerMode(false)}
          />
        ) : (
          <>
            <div className="brand">
              <img className="brand-logo" src={brandIcon} alt="CiteWeave" draggable={false} />
              {/* 非文献库页的侧栏收起按钮内嵌在品牌行，替代原先额外的竖白条 dock。
                  文献库页由工具栏两端按钮承担，这里不重复显示。 */}
              {!isLibraryWorkspace && (
                <button
                  className="sidebar-collapse inline"
                  type="button"
                  title={isCollapsed ? '展开侧边栏' : '收缩侧边栏'}
                  aria-label={isCollapsed ? '展开侧边栏' : '收缩侧边栏'}
                  onClick={() => setIsCollapsed((previous) => !previous)}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                    <rect x="3" y="4" width="18" height="16" rx="2" />
                    <path d="M9 4v16" />
                  </svg>
                </button>
              )}
            </div>

            {/* 一级导航 */}

            <nav className="sidebar-nav">
              {navGroups.map((group) => (
                <div className="nav-group" key={group.title}>
                  {!isCollapsed && <div className="nav-group-title">{group.title}</div>}

                  {group.items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      title={`进入${item.label}`}
                      className={`nav-item ${activeItem === item.id ? 'active' : ''}`}
                      aria-label={`进入${item.label}`}
                      onClick={() => {
                        setSettingsOpen(false)
                        setActiveItem(item.id)
                        if (
                          item.id === 'library' ||
                          item.id === 'articles' ||
                          item.id === 'writing' ||
                          item.id === 'quicknotes'
                        ) {
                          setFileManagerMode(true)
                          setIsCollapsed(false)
                        } else setFileManagerMode(false)
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          setSettingsOpen(false)
                          setActiveItem(item.id)
                          if (item.id === 'library' || item.id === 'articles' || item.id === 'writing') {
                            setFileManagerMode(true)
                            setIsCollapsed(false)
                          } else setFileManagerMode(false)
                        }
                      }}
                    >
                      <span className="nav-icon">
                        <SidebarIcon name={item.icon} />
                      </span>

                      {!isCollapsed && <span className="nav-label">{item.label}</span>}
                    </button>
                  ))}
                </div>
              ))}
            </nav>

            {/* 底部 */}

            <div className="sidebar-footer">
              <span className="footer-dot" />

              <span className="version-group">
                <button
                  type="button"
                  className={`settings-entry ${settingsOpen ? 'active' : ''}`}
                  title="设置"
                  aria-label="设置"
                  onClick={() => {
                    setSettingsSection('about')
                    setSettingsOpen(true)
                  }}
                >
                  <SidebarIcon name="settings" />
                </button>
                {!isCollapsed && <span className="version">v1.0.0</span>}
              </span>
            </div>
          </>
        )}

        {/* 侧边栏宽度调整 */}

        {!isCollapsed && (
          <div
            className="sidebar-resize-handle"
            onPointerDown={handleResizeStart}
            onDoubleClick={() => setSidebarWidth(280)}
            title="拖动调整宽度，双击恢复默认"
          />
        )}
      </aside>

      {/* 侧栏收起按钮已内嵌到品牌行；文献库页仍由工具栏两端按钮承担，不再额外显示竖白条。 */}

      {/* 右侧工作区 */}

      <main className="main-workspace">
        {/* 文章库专属文件选择器：本地 Markdown / TXT / HTML → 文章库 */}
        <input
          ref={articleInput}
          type="file"
          accept=".md,.markdown,.txt,.html,.htm"
          multiple
          hidden
          onChange={(event) => {
            void importArticleFiles(event.currentTarget.files)
            event.currentTarget.value = ''
          }}
        />
        {settingsOpen ? (
          <Suspense fallback={null}>
            <SettingsPage
              title="设置"
              initialSection={settingsSection}
              onClose={() => setSettingsOpen(false)}
            />
          </Suspense>
        ) : (
          <>
            {activeItem === 'import' && (
              <div className="import-workspace">
                <div className="import-page-heading">
                  <h1>导入</h1>
                  <button
                    type="button"
                    className="import-zotero-button"
                    onClick={() => setZoteroImportOpen(true)}
                    disabled={zoteroImporting}
                  >
                    {zoteroImporting ? '正在导入…' : '从 Zotero 导入'}
                  </button>
                </div>

                <div className="import-controls">
                  <div
                    className={`import-dropzone ${isDragOver ? 'drag-over' : ''}`}
                    role="button"
                    tabIndex={0}
                    title="左键选择文件，右键选择文件夹，也可以直接拖拽文件"
                    onClick={openFilePicker}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        openFilePicker()
                      }
                    }}
                    onContextMenu={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      openFolderPicker()
                    }}
                    onDragEnter={(event) => {
                      event.preventDefault()
                      setIsDragOver(true)
                    }}
                    onDragOver={(event) => {
                      event.preventDefault()
                      setIsDragOver(true)
                    }}
                    onDragLeave={(event) => {
                      const target = event.relatedTarget

                      if (target instanceof Node && event.currentTarget.contains(target)) {
                        return
                      }

                      setIsDragOver(false)
                    }}
                    onDrop={handleDrop}
                  >
                    <div className="dropzone-icon">
                      <SidebarIcon name="upload" />
                    </div>

                    <strong>选择或拖拽文件</strong>

                    <span>支持 PDF、EPUB、Word、</span>
                    <span>BibTeX、RIS</span>
                  </div>

                  <button
                    className="import-option"
                    type="button"
                    onClick={() => referenceInput.current?.click()}
                  >
                    <span className="import-option-icon">
                      <SidebarIcon name="database" />
                    </span>

                    <span className="import-option-content">
                      <strong>文献数据</strong>
                      <small>BibTeX、RIS、EndNote</small>
                    </span>
                  </button>

                  <div className="doi-import">
                    <div className="doi-title">
                      <SidebarIcon name="link" />
                      <strong>DOI / ISBN</strong>
                    </div>

                    <input
                      type="text"
                      placeholder="输入 DOI 或 ISBN"
                      value={doi}
                      onChange={(event) => setDoi(event.target.value)}
                    />

                    <button
                      className="doi-button"
                      type="button"
                      disabled={!doi.trim()}
                      onClick={() => {
                        void handleIdentifierImport()
                      }}
                    >
                      添加标识符
                    </button>
                  </div>

                  {importNotice && <div className="import-notice">{importNotice}</div>}

                  {/* 隐藏文件选择器 */}
                  <input
                    ref={documentInput}
                    type="file"
                    accept=".pdf,.epub,.doc,.docx,.txt,.md,.bib,.ris,.enw,.ciw"
                    multiple
                    hidden
                    onChange={(event) => {
                      handleFiles(event.currentTarget.files, '本地文件')
                      event.currentTarget.value = ''
                    }}
                  />

                  <input
                    ref={referenceInput}
                    type="file"
                    accept=".bib,.ris,.enw,.ciw,.xml"
                    multiple
                    hidden
                    onChange={(event) => {
                      handleFiles(event.currentTarget.files, '文献数据')
                      event.currentTarget.value = ''
                    }}
                  />

                  <input
                    ref={folderInput}
                    type="file"
                    multiple
                    hidden
                    onChange={(event) => {
                      handleFiles(event.currentTarget.files, '文件夹')
                      event.currentTarget.value = ''
                    }}
                  />

                  {/* 识别中断后重新选择原 PDF */}
                  <input
                    ref={retryInput}
                    type="file"
                    accept=".pdf"
                    hidden
                    onChange={async (event) => {
                      const file = event.currentTarget.files?.[0]
                      const id = retryTargetId.current
                      event.currentTarget.value = ''
                      retryTargetId.current = null
                      if (!file || !id) return

                      updateRecord(id, {
                        metadataStatus: 'processing',
                        metadataStage: 'reading',
                        metadataProgress: 0,
                        metadataMessage: '正在重新识别',
                        metadataError: undefined
                      })

                      setRetryingId(id)
                      try {
                        await runIdentification(id, file)
                      } finally {
                        setRetryingId(null)
                      }
                    }}
                  />
                </div>

                {/* 本次导入：没有内容时不显示空占位 */}

                {currentBatch.length > 0 && (
                  <section className="import-section">
                    <div className="section-heading">
                      <div>
                        <h2>本次导入</h2>
                        <p>当前批次 · {currentBatch.length} 个文件</p>
                      </div>

                      <button
                        className="archive-button"
                        type="button"
                        disabled={currentBatch.some((item) => item.status === 'processing')}
                        onClick={archiveCurrentBatch}
                      >
                        完成本次
                      </button>
                    </div>

                    <div className="file-list-card">
                      <div className="file-table-header">
                        <span>文件名称</span>
                        <span>格式</span>
                        <span>大小</span>
                        <span>导入</span>
                        <span>元数据识别</span>
                        <span>添加时间</span>
                      </div>

                      <div className="file-list">
                        {currentBatch.map((item) => renderFileRow(item, 'current'))}
                      </div>
                    </div>
                  </section>
                )}

                {/* 最近导入：没有记录时不显示空占位 */}

                {recentImports.length > 0 && (
                  <section className="import-section recent-section">
                    <div className="section-heading">
                      <div>
                        <h2>最近导入</h2>
                      </div>
                    </div>

                    <div className="file-list-card">
                      <div className="file-table-header">
                        <span>文件名称</span>
                        <span>格式</span>
                        <span>大小</span>
                        <span>导入</span>
                        <span>元数据识别</span>
                        <span>导入时间</span>
                      </div>

                      <div className="file-list">
                        {recentImports.map((item) => renderFileRow(item, 'recent'))}
                      </div>
                    </div>
                  </section>
                )}
              </div>
            )}

            <div className={`library-workbench ${isLibraryWorkspace || activeItem === 'writing' ? 'has-floating-rail' : ''}`}>
              <div className="library-main-area">
                {isLibraryWorkspace && (
                  <LibraryView
                    records={activeItem === 'articles' ? visibleArticleRecords : visibleLibraryRecords}
                    onUpdate={libraryUpdate}
                    onReorderRecords={reorderLibraryRecords}
                    onDelete={libraryDelete}
                    onRestore={libraryRestore}
                    onPurge={libraryPurge}
                    onAssignCollection={libraryAssignCollection}
                    onMoveToArticles={moveRecordsToArticles}
                    collections={activeCollections}
                    isTrashView={activeFileManagerView.kind === 'trash'}
                    scope={isArticlesWorkspace ? 'articles' : 'library'}
                    onOpenReader={libraryOpenReader}
                    onShowDetail={revealDetail}
                    onOpenClipEditor={openClipEditor}
                    onExport={libraryExport}
                    onRefreshCitations={libraryRefreshCitations}
                    onTranslate={libraryTranslate}
                    onConfirmDuplicate={confirmDuplicate}
                    onActiveChange={(record) => {
                      if (!record) return
                      // 文章库条目没有阅读器：单击/方向键切换选中即打开右侧详情，否则「点了没反应」。
                      if (isClipRecordOf(record)) revealDetail(record)
                      else showDetail(record)
                    }}
                    onOpenAttachment={(record, ref) => {
                      void openAttachment(record, ref)
                    }}
                    onOpenNotes={(record, docKey, noteId) => {
                      openNotesFullscreen(record, docKey, noteId)
                    }}
                    viewMode={activeViewMode}
                    onViewModeChange={isArticlesWorkspace ? setArticleViewMode : setViewMode}
                    rightSidebarOpen={rightSidebarOpen}
                    onToggleRightSidebar={toggleRightSidebar}
                    leftSidebarCollapsed={isCollapsed}
                    onToggleLeftSidebar={() => setIsCollapsed((value) => !value)}
                    fileManagerMode={fileManagerMode && isLibraryWorkspace}
                    onFileManagerModeChange={(next) => {
                      setFileManagerMode(next)
                      if (next) setIsCollapsed(false)
                    }}
                    onOpenImport={() => {
                      setSettingsOpen(false)
                      setActiveItem('import')
                    }}
                    onOpenExport={() => {
                      setSettingsOpen(false)
                      setActiveItem('export')
                    }}
                  />
                )}
                <Suspense fallback={null}>
                {activeItem === 'export' && (
                  <ExportPage
                    literatureRecords={literatureRecords}
                    articleRecords={articleRecords}
                  />
                )}
                {activeItem === 'writing' && (
                  <WritingWorkspace
                    workspace={writing}
                    libraryRecords={literatureRecords}
                    leftSidebarCollapsed={isCollapsed}
                    onToggleLeftSidebar={() => setIsCollapsed((value) => !value)}
                  />
                )}
                {activeItem === 'citation' && (
                  <CitationWorkbench
                    records={libraryRecords}
                    onImportToLibrary={importCitationItemsToLibrary}
                  />
                )}
                {activeItem === 'relations' && (
                  <LiteratureRelationsPage
                    records={libraryRecords}
                    onOpenReader={(record) => {
                      // 从「关联文献」双击打开：同时切回文献库上下文，
                      // 阅读器关闭后可回到文献库继续阅读，而不是停留在关系图。
                      setActiveItem('library')
                      setFileManagerMode(false)
                      libraryOpenReader(record)
                    }}
                    onOpenArticle={(record) => {
                      // 从「关联」打开文章：切到文章库并打开文章全屏编辑。
                      setActiveItem('articles')
                      setFileManagerMode(true)
                      showDetail(record)
                      setRightTool('detail')
                      setRightSidebarOpen(true)
                      openClipEditor(record)
                    }}
                    onOpenInLibrary={(record) => {
                      const isArticle = isArticleRecordOf(record)
                      setActiveItem(isArticle ? 'articles' : 'library')
                      setFileManagerMode(isArticle)
                      showDetail(record)
                      setRightTool('detail')
                      setRightSidebarOpen(true)
                    }}
                  />
                )}
                {activeItem === 'quicknotes' && (
                  <QuickNotesPage
                    workspace={quickNotes}
                    leftSidebarCollapsed={isCollapsed}
                    onToggleLeftSidebar={() => setIsCollapsed((value) => !value)}
                    onOpenLink={openNoteLink}
                  />
                )}
                {activeItem === 'community' && (
                  <CommunityPage
                    onOpenAbleSci={() => window.api.openAbleSci()}
                    onPluginInstalled={handlePluginInstalled}
                  />
                )}
                {activeItem === 'sync' && <SyncPage />}
                {activeItem === 'plugins' && (
                  <PluginManagerPage />
                )}
                </Suspense>
                {!navItemHasContent(activeItem) && (
                  <div className="lib-empty-page">
                    <strong>
                      {navGroups.flatMap((g) => g.items).find((item) => item.id === activeItem)
                        ?.label ?? '该模块'}
                    </strong>
                    <span>此模块尚未开放，返回文献库可继续管理已导入的文献。</span>
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </main>

      {/* 右侧边栏（与左侧边栏同级，直接挂在 app-shell 上）：信息 / 浏览器 / 菜单 / 插件 / 下载。 */}
      {/* 文献库 / 文章库两页改为浮层（固定贴右、压在列表上方），不再挤压列表宽度。 */}
      {!settingsOpen && !readerRecordId && (isLibraryWorkspace || activeItem === 'writing') && (
        <aside className={`right-sidebar is-floating ${rightSidebarOpen ? 'is-open' : ''}`}>
          {/* 信息 / 浏览器 / 下载共用同一条宽度拖拽条，宽度状态也共用 */}
          {rightSidebarOpen &&
            (rightTool === 'detail' ||
              rightTool === 'browser' ||
              rightTool === 'download' ||
              rightTool === 'launcher' ||
              rightTool === 'linkImport' ||
              rightTool === 'linkReader' ||
              rightTool === 'ai') && (
              <div
                className="detail-resizer"
                role="separator"
                aria-orientation="vertical"
                title="拖动调整侧栏宽度"
                onPointerDown={(event) => {
                  event.preventDefault()
                  try {
                    event.currentTarget.setPointerCapture(event.pointerId)
                  } catch {
                    /* 忽略不支持的指针 */
                  }
                  detailResizeRef.current = { x: event.clientX, width: detailWidth }
                }}
              />
            )}

          {rightTool === 'detail' && rightSidebarOpen && (
            <div className="detail-slot" style={{ width: detailWidth }}>
              {activeItem === 'writing' ? (
                <Suspense fallback={null}>
                  <WritingDetail
                    workspace={writing}
                    onClose={() => {
                      writing.setSelectedId(null)
                      setRightSidebarOpen(false)
                    }}
                  />
                </Suspense>
              ) : (
                renderLibraryDetailPanel(activeLibraryDetail ?? undefined)
              )}
            </div>
          )}

          {rightTool === 'browser' && rightSidebarOpen && (
            <div className="detail-slot" style={{ width: detailWidth }}>
              <Suspense fallback={null}>
              <GeneralBrowserPanel
                initialUrl={browserPendingUrl}
                navToken={browserNavToken}
                onClose={() => setRightTool('detail')}
                onOpenDownloads={() => setRightTool('download')}
                onNavigateExternal={openBrowserTool}
                onLiteratureSaved={(payload) => addLiteratureToLibrary(payload, true)}
              />
              </Suspense>
            </div>
          )}

          {rightTool === 'download' && rightSidebarOpen && (
            <div className="detail-slot" style={{ width: detailWidth }}>
              <Suspense fallback={null}>
                <DownloadPanel onClose={() => setRightTool('detail')} />
              </Suspense>
            </div>
          )}

          {rightTool === 'launcher' && rightSidebarOpen && launcherEnabled && (
            <div className="detail-slot" style={{ width: detailWidth }}>
              <Suspense fallback={null}>
                <DesktopLauncherPanel onOpenPlugins={openPluginsTool} />
              </Suspense>
            </div>
          )}

          {rightTool === 'linkImport' && rightSidebarOpen && linkImportEnabled && (
            <div className="detail-slot" style={{ width: detailWidth }}>
              <Suspense fallback={null}>
                <LinkImportPanel onClose={() => setRightTool('detail')} />
              </Suspense>
            </div>
          )}

          {rightTool === 'linkReader' && rightSidebarOpen && linkReaderEnabled && (
            <div className="detail-slot" style={{ width: detailWidth }}>
              <Suspense fallback={null}>
                <LinkReaderPanel onClose={() => setRightTool('detail')} />
              </Suspense>
            </div>
          )}

          {/* AI 面板常驻：收起侧栏只隐藏，不卸载，避免再次打开时重新载入对话 / 丢失正在输入的内容 */}
          {rightTool === 'ai' && (
            <div
              className="detail-slot"
              style={{ width: detailWidth, display: rightSidebarOpen ? undefined : 'none' }}
            >
              <Suspense fallback={null}>
              <AiAssistantPanel
                paper={workspacePaper}
                docKey={activeLibraryDetail?.id ?? 'workspace'}
                currentPage={activeLibraryDetail?.reading?.lastReadPage || 1}
                getPageTexts={loadWorkspacePageTexts}
                getPdfBytes={loadWorkspacePdfBytes}
                libraryItems={workspaceLibraryRef.current}
                onOpenInBrowser={openBrowserTool}
                onImportLiterature={importLiteratureCandidate}
                onJumpToPage={(page) => {
                  if (activeLibraryDetail && workspacePdfAttachment) {
                    void openAttachment(activeLibraryDetail, workspacePdfAttachment, page)
                  }
                }}
                onOpenSettings={() => {
                  setSettingsSection('ai')
                  setSettingsOpen(true)
                }}
                workspaceMode
              />
              </Suspense>
            </div>
          )}

          <RightToolRail
            mode={rightSidebarOpen ? rightTool : null}
            showDetail
            showAi
            showLauncher={launcherEnabled}
            showLinkImport={linkImportEnabled}
            showLinkReader={linkReaderEnabled}
            onSelect={(tool) => {
              // 两个按钮共用一套逻辑：再次点击当前按钮 → 收起/展开侧栏；点另一个按钮 → 切换并展开
              if (rightTool === tool) {
                setRightSidebarOpen((value) => !value)
                return
              }
              if (tool === 'detail' && activeItem === 'writing') {
                if (!writing.selectedPaper) {
                  const first = writing.papers.find((item) => !item.trashedAt)
                  if (first) writing.setSelectedId(first.id)
                }
              } else if (tool === 'detail' && !libraryDetail) {
                const alive = (list: LibraryRecord[]) => list.filter((item) => !item.trashedAt)
                const fallback =
                  activeItem === 'articles'
                    ? alive(articleRecords)[0]
                    : activeItem === 'library'
                      ? alive(literatureRecords)[0]
                      : alive(libraryRecords)[0]
                if (fallback) showDetail(fallback)
              }
              setRightTool(tool)
              setRightSidebarOpen(true)
            }}
            onOpenPlugins={openPluginsTool}
            onNavigate={openBrowserTool}
          />
        </aside>
      )}

      {/* PDF 阅读器：文献库双击 PDF 才打开 */}
      {readerRecordId && !settingsOpen &&
        (() => {
          const record = findRecord(readerRecordId)
          const attachment = record?.fileAttachments?.find((item) => item.id === readerAttachmentId)
          const file = readerAttachmentId
            ? fileObjectsRef.current.get(`${readerRecordId}:${readerAttachmentId}`)
            : fileObjectsRef.current.get(readerRecordId)
          if (!record || !file) return null
          return (
            <Suspense fallback={null}>
            <PdfReader
              key={`${readerRecordId}:${readerAttachmentId ?? ''}`}
              docKey={`${readerRecordId}:${readerAttachmentId ?? ''}`}
              recordId={readerRecordId}
              fileName={attachment?.fileName ?? record.name}
              file={file}
              initialPage={readerInitialPage}
              initialStats={readingBufferRef.current.get(readerRecordId) ?? record.reading}
              onDelta={(delta) => handleReadingDelta(readerRecordId, delta)}
              onClose={leaveReaderView}
              tabs={readerTabInfos}
              activeTabKey={activeReaderTabKey ?? ''}
              onSelectTab={switchReaderTab}
              onCloseTab={closeReaderTab}
              onCloseAllTabs={closeAllReaderTabs}
              onGoLibrary={leaveReaderView}
              loadTabPages={loadReaderTabPages}
              savedTranslations={record.fileAttachments ?? []}
              onTranslatedPdfSaved={(ref, meta) => attachTranslatedPdf(readerRecordId, ref, meta)}
              rightTool={rightTool}
              rightSidebarOpen={rightSidebarOpen}
              showLinkImport={linkImportEnabled}
              showLinkReader={linkReaderEnabled}
              showLauncher={launcherEnabled}
              onRightToolChange={(tool) => {
                // 与文献库界面一致：再次点击当前按钮收起 / 展开侧栏；点其他按钮切换并展开。
                if (tool === rightTool) {
                  setRightSidebarOpen((value) => !value)
                  return
                }
                setRightTool(tool)
                setRightSidebarOpen(true)
              }}
              onOpenPlugins={openPluginsTool}
              onNavigate={openBrowserTool}
              browserPendingUrl={browserPendingUrl}
              browserNavToken={browserNavToken}
              detailWidth={detailWidth}
              onDetailWidthChange={setDetailWidth}
              // 阅读器内详情面板的「是否显示」跟随 libraryDetail：点 × 会 setLibraryDetail(null)，
              // 这里必须一起变成 undefined 让 PdfReader 显示自己的空态，否则传固定 record 会让 × 点了没反应。
              // 显示哪条仍用当前阅读的 record，避免和文献库里选中的其它条目串台。
              detailPanel={activeLibraryDetail ? renderLibraryDetailPanel(record) : undefined}
              aiPaper={{
                title: record.metadata?.title || record.name,
                authors: record.metadata?.authors,
                year: record.metadata?.year,
                venue: record.publicationTitle || record.metadata?.journal,
                abstract: record.metadata?.abstract || record.abstract,
                doi: record.metadata?.doi || record.doi
              }}
              onOpenSettings={() => {
                flushReading(readerRecordId)
                setReaderRecordId(null)
                setReaderAttachmentId(null)
                setReaderInitialPage(undefined)
                setRightTool('detail')
                setSettingsSection('ai')
                setSettingsOpen(true)
              }}
              onOpenNotesFullscreen={(page) => {
                const targetRecord = findRecord(readerRecordId)
                if (targetRecord) {
                  openNotesFullscreen(
                    targetRecord,
                    `${readerRecordId}:${readerAttachmentId ?? ''}`,
                    undefined,
                    page
                  )
                }
              }}
              onImportLiterature={importLiteratureCandidate}
            />
            </Suspense>
          )
        })()}

      {/* 文献库条目下的笔记子集：点击后进入全屏编辑 */}
      {notesFullscreen && !settingsOpen && (
        <ReaderNotesFullscreen
          docKey={notesFullscreen.docKey}
          title={notesFullscreen.title}
          page={notesFullscreen.page}
          focusNoteId={notesFullscreen.noteId}
          onClose={() => setNotesFullscreen(null)}
        />
      )}

      {/* 写作：论文全屏编辑（自动保存，导出 Word / PDF / Markdown / HTML，AI 润色与建议） */}
      {activeItem === 'writing' && writing.editorPaper && !settingsOpen && (() => {
        const paper = writing.editorPaper
        return (
          <Suspense fallback={null}>
            <WritingEditor
              key={paper.id}
              paper={paper}
              libraryRecords={literatureRecords}
              onChange={(patch) => writing.updatePaper(paper.id, patch)}
              onClose={() => writing.closeEditor()}
            />
          </Suspense>
        )
      })()}

      {/* 文章 / 视频笔记全屏编辑（点进条目后在此编辑，侧栏仅是概览） */}
      {clipEditorId && !settingsOpen && (() => {
        const record = findRecord(clipEditorId)
        return record ? (
          <ClipEditorFullscreen
            key={record.id}
            record={record}
            onUpdate={(patch) => libraryUpdate(record.id, patch)}
            showLauncher={launcherEnabled}
            showLinkImport={linkImportEnabled}
            showLinkReader={linkReaderEnabled}
            onOpenPlugins={openPluginsTool}
            onOpenSettings={() => {
              setSettingsSection('ai')
              setSettingsOpen(true)
            }}
            tabs={clipTabInfos}
            onSelectTab={switchClipTab}
            onCloseTab={closeClipTab}
            onCloseAllTabs={closeAllClipTabs}
            onClose={() => setClipEditorId(null)}
          />
        ) : null
      })()}

      {/* 文件右键菜单 */}

      {contextMenu && (
        <div
          className="file-context-menu"
          style={{
            left: contextMenu.x,
            top: contextMenu.y
          }}
          onClick={(event) => event.stopPropagation()}
        >
          <button type="button" onClick={deleteRecord}>
            删除记录
          </button>
        </div>
      )}

      {/* 疑似重复确认弹窗：逐条让用户决定合并或保留，绝不自动合并 */}
      {duplicateQueue.length > 0 &&
        (() => {
          const head = duplicateQueue[0]
          const source = findRecord(head.sourceId)
          const target = findRecord(head.targetId)
          const nameOf = (item?: ImportRecord) =>
            item?.metadata?.title || item?.name || '（记录已不存在）'
          return (
            <div className="dup-modal-backdrop">
              <div className="dup-modal" role="dialog" aria-modal="true" aria-label="疑似重复确认">
                <div className="dup-modal-head">
                  <h3>发现疑似重复文献</h3>
                  <span className="dup-modal-progress">第 1 / {duplicateQueue.length} 条</span>
                </div>
                <p className="dup-modal-tip">
                  这两条可能是同一篇文献。请确认处理方式，系统不会自动合并。
                </p>
                <div className="dup-modal-pair">
                  <div className="dup-modal-card">
                    <span className="dup-modal-label">新导入</span>
                    <strong title={nameOf(source)}>{nameOf(source)}</strong>
                    <span className="dup-modal-meta">
                      {(source?.metadata?.authors ?? []).join(', ') || '—'} ·{' '}
                      {source?.metadata?.year || '—'}
                    </span>
                  </div>
                  <div className="dup-modal-card existing">
                    <span className="dup-modal-label">文献库中已有</span>
                    <strong title={nameOf(target)}>{nameOf(target)}</strong>
                    <span className="dup-modal-meta">
                      {(target?.metadata?.authors ?? []).join(', ') || '—'} ·{' '}
                      {target?.metadata?.year || '—'}
                    </span>
                  </div>
                </div>
                <div className="dup-modal-actions">
                  <button
                    type="button"
                    className="dup-btn keep"
                    onClick={() => resolveDuplicate('keep')}
                  >
                    保留为两条独立文献
                  </button>
                  <button
                    type="button"
                    className="dup-btn merge"
                    disabled={!source || !target}
                    onClick={() => resolveDuplicate('merge')}
                  >
                    合并到已有文献
                  </button>
                </div>
              </div>
            </div>
          )
        })()}

      {zoteroImportOpen && (
        <Suspense fallback={null}>
          <ZoteroImportPanel
            existingIds={[...currentBatch, ...recentImports].map((item) => item.id)}
            onClose={() => setZoteroImportOpen(false)}
            onImport={(payload) => void handleZoteroImport(payload)}
          />
        </Suspense>
      )}
    </div>
  )
}

export default App
