import { normalizePdfText, searchKey } from '../../../shared/pdfText'
/**
 * PDF 阅读器（真实阅读视图，而非单页放大预览）：
 * - 连续滚动渲染所有页面（惰性渲染 + 邻近预渲染）；
 * - 每页叠加 PDF.js TextLayer，支持中文/英文文字选择与复制；
 * - 缩放（按钮 / Ctrl+滚轮 / 快捷键）、适合宽度、页码跳转；
 * - 全文档搜索并高亮匹配词；
 * - 左侧栏目录：优先读取真实 PDF 书签，无书签时从正文标题自动识别；
 * - 保留原有阅读计时（ReadingSession）与失焦暂停逻辑。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react'
import './reading.css'
import { UiIcon } from '../components/UiIcon'
import { createPdfLoadingTask, pdfjsLib, reportPdfError, type PdfDocument } from './pdfjs'
import { ReadingSession, type ReadingDelta } from './readingSession'
import { findAnnotationAtPoint } from './readerAnnotationHit'
import {
  TEXT_ANNOTATION_FONT_SIZES,
  textFontScaleToSize,
  textFontSizeToScale
} from './textAnnotationFont'
import type { ReadingSegment, ReadingStats } from './readingStats'
import { extractPdfOutline } from './pdfOutline'
import {
  buildPdfNavigationIndex,
  computePageHotspots,
  resolvePdfDestPage,
  type PdfNavHotspot,
  type PdfNavigationIndex
} from './pdfNavigation'
import RightToolRail, { type RightTool } from '../browser/RightToolRail'
import GeneralBrowserPanel from '../browser/GeneralBrowserPanel'
import DownloadPanel from '../browser/DownloadPanel'
import LinkImportPanel from '../plugins/LinkImportPanel'
import LinkReaderPanel from '../plugins/LinkReaderPanel'
import DesktopLauncherPanel from '../launcher/DesktopLauncherPanel'
import AiAssistantPanel from '../ai/AiAssistantPanel'
import QuickAskPopup from '../ai/QuickAskPopup'
import {
  getQuickAskUpdate,
  requestQuickAsk,
  subscribeQuickAskUpdate,
  type QuickAskImage,
  type QuickAskUpdate
} from '../ai/quickAsk'
import type { AiPaperInfo } from '../ai/paperContext'
import { ScreenshotOverlay, ScreenshotScissors, type ShotCrop } from './ScreenshotTools'
import type { AiLiteratureCandidate } from '../../../shared/aiTypes'
import ReaderTabBar, { type ReaderTabInfo } from './ReaderTabBar'
import ReaderLeftSidebar, { type ReaderLeftTool } from './ReaderLeftSidebar'
import { ReaderMindMapModal } from './ReaderNotesWorkspace'
import type { TermDraft } from './TerminologyPanel'
import type {
  TermEntry,
  TerminologyMode,
  TerminologyStatus
} from '../../../shared/terminologyTypes'
import ReaderFreeWrite from './ReaderFreeWrite'
import {
  FREE_WRITE_CHANGE_EVENT,
  FREE_WRITE_COLORS,
  WHITEBOARD_INIT_H,
  WHITEBOARD_INIT_W,
  findFreeWriteStrokeAt,
  fullStrokesToWhiteboard,
  getFreeWriteClipboard,
  loadFreeWrite,
  saveFreeWritePart,
  setFreeWriteClipboard,
  whiteboardStrokesToFull,
  type FreeWritePoint,
  type FreeWriteStroke
} from './readerFreeWriteStore'
import {
  loadReaderNotes,
  makeReaderNote,
  notifyReaderNotesChanged,
  saveReaderNotes
} from './readerNotes'
import {
  ANNOTATION_COLORS,
  annotationKindLabel,
  DEFAULT_ANNOTATION_COLOR,
  loadReaderAnnotations,
  makeReaderAnnotation,
  notifyAnnotationsChanged,
  READER_ANNOTATIONS_CHANGED_EVENT,
  READER_ANNOTATION_LOCATE_EVENT,
  saveReaderAnnotations,
  type AnnotationAnchor,
  type AnnotationKind,
  type AnnotationRect,
  type AnnotationTranslation,
  type ReaderAnnotation
} from './readerAnnotations'
import AnnotationColorWheel from './AnnotationColorWheel'
import ReaderTranslatePanel from './ReaderTranslatePanel'
import ReaderBilingualPage from './ReaderBilingualPage'
import { bilingualStateKey, getBilingualState } from './readerBilingual'
import { mapTranslatedTextRangeToSource, readBilingualSelection } from './bilingualSelection'
import {
  describeTranslationError,
  looksMostlyChinese,
  peekReaderTranslation,
  rememberReaderTranslation,
  resolveSelectionTarget,
  translateReaderText,
  translateSelectionWithTerminology,
  type ReaderTranslationTarget,
  type SelectionTermPair
} from './readerTranslation'
import { loadTranslationSettings } from '../settings/translationConfig'
import { normalizeExternalUrl } from '../../../shared/externalUrl'

/** saveAttachment IPC 返回的持久化附件引用，交给 App 写入文献记录。 */
type SavedAttachmentRef = Awaited<ReturnType<Window['api']['saveAttachment']>>

/** 译文排版引擎版本：升级翻译参数后旧译文不再复用，避免继续显示旧的错位结果。 */
const SAVED_TRANSLATION_ENGINE_VERSION = 2

/** 文献记录中已保存的译文附件引用（用于全文翻译直接复用）。 */
type SavedTranslationRef = {
  id: string
  fileName: string
  path: string
  kind?: string
  target?: 'zh' | 'en'
  /** 译文变体：mono 仅译文 / dual 双语对照（缺省按 dual 处理）。 */
  variant?: 'mono' | 'dual'
  sourceAttachmentId?: string
  sourceFileName?: string
  engineVersion?: number
  /** 生成译文时的术语表签名：与当前术语集不一致时旧译文不复用。 */
  glossarySignature?: string
  addedAt?: number
}

type PdfReaderProps = {
  recordId: string
  fileName: string
  file: File
  initialPage?: number
  initialStats?: ReadingStats
  onDelta: (delta: ReadingDelta) => void
  /** 离开阅读视图返回文献库（保留已打开的文献标签）。 */
  onClose: () => void
  rightTool?: RightTool
  /** 右侧栏展开状态：false 时只保留竖排工具条，点击当前按钮可再次展开。 */
  rightSidebarOpen?: boolean
  /** 官方可选「链接转资料」插件是否安装并启用。 */
  showLinkImport?: boolean
  /** 官方可选「链接解读」插件是否安装并启用。 */
  showLinkReader?: boolean
  /** 官方可选「桌面启动器」插件是否安装并启用；与文献库右侧栏共用同一状态。 */
  showLauncher?: boolean
  onRightToolChange?: (tool: RightTool) => void
  onOpenPlugins?: () => void
  onNavigate?: (input: string) => void
  browserPendingUrl?: string
  browserNavToken?: number
  /** 右侧栏宽度与一级界面共用同一份状态，拖动时中间 PDF 阅读区同步伸缩。 */
  detailWidth?: number
  onDetailWidthChange?: (width: number) => void
  /** 文献信息面板：由 App 传入与外部界面完全一致的详情组件。 */
  detailPanel?: ReactNode
  /** 当前文献元信息：供 AI助手构建论文上下文。 */
  aiPaper?: Omit<AiPaperInfo, 'recordId'>
  /** 打开「设置 → AI 识别」配置接口。 */
  onOpenSettings?: () => void
  /** 在全屏窗口中编辑当前文献的大纲与思维导图。 */
  onOpenNotesFullscreen?: (page?: number) => void
  /** 文献唯一键（recordId:attachmentId），阅读笔记按此键保存。 */
  docKey?: string
  /** 顶部文献标签栏：已打开的文献与当前激活标签。 */
  tabs?: ReaderTabInfo[]
  activeTabKey?: string
  onSelectTab?: (key: string) => void
  onCloseTab?: (key: string) => void
  onCloseAllTabs?: () => void
  /** 点击「文献库」标签：回到文献库并保留已打开的文献标签。 */
  onGoLibrary?: () => void
  /** 读取其他已打开文献标签的逐页文本（供 AI助手多篇对比）。 */
  loadTabPages?: (tabKey: string) => Promise<string[] | null>
  /** 当前文献已保存的译文附件：再次打开全文翻译时直接复用，无需重复翻译。 */
  savedTranslations?: SavedTranslationRef[]
  /** 全文译文 PDF 已落盘，交由 App 写入当前文献的 fileAttachments。 */
  onTranslatedPdfSaved?: (
    ref: SavedAttachmentRef,
    meta: {
      target: ReaderTranslationTarget
      variant?: 'mono' | 'dual'
      sourceAttachmentId?: string
      sourceFileName: string
      glossarySignature?: string
    }
  ) => void
  /** AI 找文献卡片：把候选导入文献库（由 App 统一写入）。 */
  onImportLiterature?: (candidate: AiLiteratureCandidate) => Promise<{ ok: boolean; message: string }>
}

type PageDim = { width: number; height: number }

type SplitMode = 'none' | 'lr' | 'tb'

type SearchHit = { page: number; offset: number }

type FloatingAnchor = { left: number; top: number; right: number; bottom: number }

/** 当前选区的归一化矩形与文字：用于创建批注与定位翻译/批注弹层。 */
type SelectionInfo = {
  page: number
  text: string
  rects: AnnotationRect[]
  anchor: FloatingAnchor
  /**
   * 选中的是全文对照译文页（中文）时：映射回原文页的英文片段与矩形，
   * 创建批注时以原文为引文、选中译文直接写入批注译文，无需再次翻译。
   */
  bilingual?: {
    sourceText: string
    sourceRects: AnnotationRect[]
    /** 译文页上选中文字本身的归一化矩形：让高亮 / 下划线在译文页精确落在中文选区上。 */
    translatedRects: AnnotationRect[]
    translatedText: string
    target: ReaderTranslationTarget
  }
  /**
   * 选中的是划词翻译浮框里的中文译文时：映射回原文页对应的英文句子并定位矩形，
   * 创建批注时引文写英文原文、译文直接取这段中文，无需再次翻译。
   */
  fromTranslation?: {
    sourceText: string
    translatedText: string
    target: ReaderTranslationTarget
    source: string
  }
}

type SelectionTranslationState = {
  text: string
  target: ReaderTranslationTarget
  status: 'translating' | 'done' | 'error'
  translatedText: string
  source: string
  error: string
  /** 选中英文后自动触发的翻译（与手动点击「翻译」区分展示）。 */
  auto?: boolean
  /** 选区所在页与归一化矩形：滚动页面时据此重新定位弹层，让弹层跟着选区走。 */
  page: number
  rects: AnnotationRect[]
  /** 用户手动拖动过弹层后不再自动跟随滚动。 */
  detached?: boolean
  left: number
  top: number
  /** 术语集使用方式（决定弹层只显示术语译文、术语与普通译文对照，或普通译文）。 */
  termMode: TerminologyMode
  /** 术语译文（仅术语译文 / 术语对照命中术语时存在）。 */
  termText?: string
  /** 普通译文（不使用术语表；术语对照时与术语译文并排展示）。 */
  plainText?: string
  /** 选区命中的术语（source → target）。 */
  matchedTerms: SelectionTermPair[]
  /** 术语是否实际生效（占位符被引擎改写时会回退为普通译文）。 */
  termsApplied: boolean
  termsMissing: number
}

type AnnotationPopupState = {
  id: string
  page: number
  left: number
  top: number
  /** 打开时的锚点与页面位置：页面滚动时据此同步平移弹层，保持贴在批注旁。 */
  anchor?: FloatingAnchor
  pageLeft?: number
  pageTop?: number
  /** 用户手动拖动过弹层后不再自动跟随滚动。 */
  detached?: boolean
}

type PageContextMenuPayload = {
  x: number
  y: number
  page: number
  point: { x: number; y: number }
  annotationId?: string
  strokeId?: string
  strokeIds?: string[]
}

type ReaderContextMenuState =
  | {
      kind: 'annotation'
      annotationId: string
      x: number
      y: number
      page: number
      point: { x: number; y: number }
    }
  | {
      kind: 'stroke'
      strokeId: string
      strokeIds: string[]
      x: number
      y: number
      page: number
      point: { x: number; y: number }
    }
  | { kind: 'page'; x: number; y: number; page: number; point: { x: number; y: number } }

type AnnotationClipboardPayload =
  | { kind: 'annotation'; annotation: ReaderAnnotation; text: string }
  | { kind: 'stroke'; stroke: FreeWriteStroke; strokes: FreeWriteStroke[]; text: string }

/**
 * 译文排版：翻译引擎返回的文本常带硬换行，按空行分段渲染，
 * 让译文像正常段落一样排布，而不是挤成一长条。
 */
function FormattedText({ text, className }: { text: string; className?: string }) {
  const paragraphs = text
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean)
  if (paragraphs.length === 0) return null
  return (
    <div className={className}>
      {paragraphs.map((paragraph, index) => (
        <p key={`${index}-${paragraph.slice(0, 12)}`}>{paragraph}</p>
      ))}
    </div>
  )
}

const EMPTY_ANNOTATIONS: ReaderAnnotation[] = []
const EMPTY_FULL_STROKES: FreeWriteStroke[] = []

/** PDF 直写笔迹使用页面归一化坐标（0..1），渲染到 viewBox 0 0 1 1 的 SVG 上。 */
function normalizedStrokePath(points: FreeWritePoint[]): string {
  if (points.length === 0) return ''
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(4)} ${point.y.toFixed(4)}`)
    .join(' ')
}

/** 把浮动弹层放在锚点附近（优先上方，空间不足放下方），并限制在窗口内。 */
function placeFloating(
  anchor: FloatingAnchor,
  width: number,
  height: number
): { left: number; top: number } {
  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
  const maxLeft = Math.max(8, viewportWidth - width - 8)
  const left = Math.min(maxLeft, Math.max(8, anchor.left))
  const above = anchor.top - height - 10
  const below = anchor.bottom + 10
  const top =
    above >= 8
      ? above
      : Math.min(Math.max(8, viewportHeight - height - 8), Math.max(8, below))
  return { left: Math.round(left), top: Math.round(top) }
}

/**
 * 划词翻译弹层定位：优先放在选区工具条「上方」，避免被工具条（含颜色圆点）挡住；
 * 上方空间不足时再放到选区下方，并始终避开选区工具条所在带。
 */
function placeTranslationPopup(
  anchor: FloatingAnchor,
  width: number,
  height: number,
  popupScale: number
): { left: number; top: number } {
  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
  const maxLeft = Math.max(8, viewportWidth - width - 8)
  const left = Math.round(Math.min(maxLeft, Math.max(8, anchor.left)))
  const toolbarH = 44 * popupScale
  const gap = 10
  // 操作按钮固定贴在翻译弹层下方，上方定位时预留出按钮行高度，避免压住选区工具条。
  const actionRow = 40 * popupScale
  const above = anchor.top - toolbarH - gap - height - actionRow - gap
  const below = anchor.bottom + gap
  if (above >= 8) return { left, top: Math.round(above) }
  if (below + height + actionRow + 8 <= viewportHeight) return { left, top: Math.round(below) }
  // 空间都不够：优先放在工具条上方（即使被裁一部分），至少不被工具条覆盖
  const clampedAbove = Math.max(8, Math.min(viewportHeight - height - 8, above))
  if (clampedAbove + height <= anchor.top - toolbarH - gap + 2) {
    return { left, top: Math.round(clampedAbove) }
  }
  return { left, top: Math.round(Math.max(8, Math.min(viewportHeight - height - 8, below))) }
}

/** 划词翻译浮框尺寸（未缩放的 CSS 像素）；用户可拖右下角调节并记忆。 */
type TranslationPopupBox = { width: number; height: number }
const TRANSLATION_POPUP_BOX_KEY = 'citeweave.reader.translationBox.v1'
const TRANSLATION_POPUP_BOX_DEFAULT: TranslationPopupBox = { width: 306, height: 220 }

function clampTranslationPopupBox(box: TranslationPopupBox): TranslationPopupBox {
  const width = Number.isFinite(box.width) ? box.width : TRANSLATION_POPUP_BOX_DEFAULT.width
  const height = Number.isFinite(box.height) ? box.height : TRANSLATION_POPUP_BOX_DEFAULT.height
  return {
    width: Math.round(Math.min(960, Math.max(220, width))),
    height: Math.round(Math.min(860, Math.max(120, height)))
  }
}

function loadTranslationPopupBox(): TranslationPopupBox {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(TRANSLATION_POPUP_BOX_KEY) || 'null')
    if (parsed && typeof parsed === 'object') {
      return clampTranslationPopupBox({
        width: Number((parsed as { width?: unknown }).width),
        height: Number((parsed as { height?: unknown }).height)
      })
    }
  } catch {
    /* 配置损坏时用默认尺寸 */
  }
  return { ...TRANSLATION_POPUP_BOX_DEFAULT }
}

/**
 * 划词工具条 / 翻译 / 批注弹层随 PDF 缩放联动，但做阻尼并限制在可读范围：
 * - 缩小页面时跟着变小，放大时适度变大，避免在 150%~300% 缩放下弹层变成巨大的色块；
 * - 以 100% 页面缩放为基准约 1x。
 */
function readerPopupScale(pdfScale: number): number {
  if (!Number.isFinite(pdfScale) || pdfScale <= 0) return 1
  const damped = 0.62 + pdfScale * 0.3
  return Math.min(1.25, Math.max(0.78, damped))
}

/** 弹层按左上角为原点缩放，left/top 仍是视口坐标。 */
function popupScaleStyle(scale: number): CSSProperties {
  return { transform: `scale(${scale})`, transformOrigin: 'top left' }
}

/** 自由写笔迹在页面归一化坐标下的外接框（用于选中框与删除按钮）。 */
function freeStrokeBounds(
  points: FreeWritePoint[],
  pad = 0.006
): { x: number; y: number; w: number; h: number } | null {
  if (points.length === 0) return null
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
  }
  if (maxX < minX || maxY < minY) return null
  const x = Math.max(0, Math.min(1, minX - pad))
  const y = Math.max(0, Math.min(1, minY - pad))
  const w = Math.max(0.024, Math.min(1 - x, maxX - minX + pad * 2))
  const h = Math.max(0.024, Math.min(1 - y, maxY - minY + pad * 2))
  return { x, y, w, h }
}

/** 归一化矩形是否与手写笔迹外接框相交（PDF 框选笔迹用）。 */
function fullStrokeIntersectsRect(stroke: FreeWriteStroke, rect: AnnotationRect): boolean {
  const box = freeStrokeBounds(stroke.points, 0.002)
  if (!box) return false
  return !(
    box.x + box.w < rect.x ||
    box.x > rect.x + rect.w ||
    box.y + box.h < rect.y ||
    box.y > rect.y + rect.h
  )
}

/** 框选命中：整笔在选框内，或至少 60% 的采样点在选框内（避免大跨度笔迹被外接框误选）。 */
function fullStrokeInMarquee(stroke: FreeWriteStroke, rect: AnnotationRect): boolean {
  const points = stroke.points
  if (points.length === 0) return false
  let minX = 1
  let minY = 1
  let maxX = 0
  let maxY = 0
  for (const point of points) {
    minX = Math.min(minX, point.x)
    maxX = Math.max(maxX, point.x)
    minY = Math.min(minY, point.y)
    maxY = Math.max(maxY, point.y)
  }
  if (
    minX >= rect.x &&
    minY >= rect.y &&
    maxX <= rect.x + rect.w &&
    maxY <= rect.y + rect.h
  ) {
    return true
  }
  const padX = Math.max(0.004, rect.w * 0.02)
  const padY = Math.max(0.004, rect.h * 0.02)
  let inside = 0
  for (const point of points) {
    if (
      point.x >= rect.x - padX &&
      point.x <= rect.x + rect.w + padX &&
      point.y >= rect.y - padY &&
      point.y <= rect.y + rect.h + padY
    ) {
      inside += 1
    }
  }
  return inside / points.length >= 0.6
}

/** 把批注矩形整体平移（用于右键复制粘贴），并保证仍在页面范围内。 */
function offsetAnnotationRects(
  rects: AnnotationRect[],
  dx: number,
  dy: number
): AnnotationRect[] {
  return rects.map((rect) => {
    const w = Math.max(0.004, Math.min(1, rect.w))
    const h = Math.max(0.004, Math.min(1, rect.h))
    const x = Math.min(1 - w, Math.max(0, rect.x + dx))
    const y = Math.min(1 - h, Math.max(0, rect.y + dy))
    return { ...rect, x, y, w, h }
  })
}

/** 把一组 PDF 归一化笔迹整体平移到落点附近（多选复制粘贴用）。 */
function cloneFullStrokesCenteredAt(
  strokes: FreeWriteStroke[],
  point: { x: number; y: number },
  page: number
): FreeWriteStroke[] {
  if (strokes.length === 0) return []
  let minX = 1
  let maxX = 0
  let minY = 1
  let maxY = 0
  for (const stroke of strokes) {
    for (const item of stroke.points) {
      minX = Math.min(minX, item.x)
      maxX = Math.max(maxX, item.x)
      minY = Math.min(minY, item.y)
      maxY = Math.max(maxY, item.y)
    }
  }
  let dx = point.x - (minX + maxX) / 2
  let dy = point.y - (minY + maxY) / 2
  if (minX + dx < 0.01) dx = 0.01 - minX
  if (maxX + dx > 0.99) dx = 0.99 - maxX
  if (minY + dy < 0.01) dy = 0.01 - minY
  if (maxY + dy > 0.99) dy = 0.99 - maxY
  return strokes.map((stroke, index) => ({
    ...stroke,
    id: `fw-${Date.now().toString(36)}-${index}-${Math.random().toString(36).slice(2, 7)}`,
    page,
    points: stroke.points.map((item) => ({
      x: Math.min(0.995, Math.max(0.005, item.x + dx)),
      y: Math.min(0.995, Math.max(0.005, item.y + dy))
    }))
  }))
}

function isTypingElement(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element || typeof element.tagName !== 'string') return false
  return (
    element.tagName === 'INPUT' ||
    element.tagName === 'TEXTAREA' ||
    element.isContentEditable === true
  )
}

/**
 * 文本批注随 PDF 缩放（像粘在页面上）：
 * - boxWidth 以「200% 缩放时的屏幕像素」为存储基准（兼容旧数据，无需迁移），
 *   显示宽度 = 存储值 × 当前缩放 / 2；字号 = 基础字号 × 当前缩放 × 字号倍率；
 * - 类 WPS 文本框：框宽固定、文字在框内自动换行、框高随内容自动向下生长；
 * - 拖动控点只改框宽（换行重排），不再联动字号；整框字号由框上的字号选择器调整。
 */
const TEXT_ANNOTATION_REF_SCALE = 2
const TEXT_ANNOTATION_BASE_FONT = 8.5
const TEXT_ANNOTATION_DEFAULT_WIDTH = 280

function textAnnotationScaled(basePx: number, scale: number): number {
  return (basePx * scale) / TEXT_ANNOTATION_REF_SCALE
}

function textAnnotationDisplaySize(stored: number | undefined, scale: number): number | undefined {
  if (stored === undefined) return undefined
  return Math.max(1, textAnnotationScaled(stored, scale))
}

function textAnnotationStoredSize(displayPx: number, scale: number): number {
  return Math.round((displayPx * TEXT_ANNOTATION_REF_SCALE) / Math.max(0.05, scale))
}

function textAnnotationFontSize(annotation: ReaderAnnotation, scale: number): number {
  const fontScale = annotation.fontScale && annotation.fontScale > 0 ? annotation.fontScale : 1
  return Math.max(4, TEXT_ANNOTATION_BASE_FONT * scale * fontScale)
}

/** 文本批注原位编辑器（类 WPS 文本框）：直接叠在 PDF 上，输入即保存，尺寸与字号随 PDF 缩放。 */
function TextAnnotationEditor({
  annotation,
  scale,
  onInput,
  onEnd,
  onDelete,
  onOpenColor,
  onOpenFont,
  onResize,
  onRotate
}: {
  annotation: ReaderAnnotation
  scale: number
  onInput: (id: string, text: string) => void
  onEnd: (id: string) => void
  onDelete: (id: string) => void
  onOpenColor: (id: string, anchor: FloatingAnchor) => void
  onOpenFont: (id: string, anchor: FloatingAnchor) => void
  onResize: (
    event: ReactPointerEvent<HTMLSpanElement>,
    annotation: ReaderAnnotation,
    handle: string
  ) => void
  onRotate: (event: ReactPointerEvent<HTMLSpanElement>, annotation: ReaderAnnotation) => void
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fontSize = textAnnotationFontSize(annotation, scale)
  const boxW = textAnnotationDisplaySize(annotation.boxWidth, scale)
  const width = boxW ?? textAnnotationScaled(TEXT_ANNOTATION_DEFAULT_WIDTH, scale)

  // 类 WPS 文本框：宽度固定，高度随内容行数自动向下生长
  useLayoutEffect(() => {
    const element = inputRef.current
    if (!element) return
    element.style.height = 'auto'
    const minHeight = Math.max(10, textAnnotationScaled(26, scale))
    const nextHeight = Math.max(minHeight, element.scrollHeight)
    element.style.height = `${nextHeight}px`
    element.style.overflowY = 'hidden'
  }, [annotation.text, width, fontSize, scale])

  useEffect(() => {
    const element = inputRef.current
    if (!element) return
    element.focus({ preventScroll: true })
    const length = element.value.length
    try {
      element.setSelectionRange(length, length)
    } catch {
      /* 忽略选区设置失败 */
    }
  }, [])

  return (
    <div
      className="cw-reader-annotation-text-editor-wrap"
      data-text-editor={annotation.id}
      style={{
        fontSize: `${fontSize}px`,
        lineHeight: 1.42,
        width: `${width}px`,
        minWidth: 0,
        maxWidth: 'none',
        minHeight: `${textAnnotationScaled(26, scale)}px`
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <textarea
        ref={inputRef}
        className="cw-reader-annotation-text-editor"
        data-field="text"
        aria-label="文本批注"
        placeholder="输入文本…"
        rows={1}
        value={annotation.text}
        style={{
          color: annotation.color,
          fontSize: `${fontSize}px`,
          lineHeight: 1.42,
          width: '100%',
          minWidth: 0,
          maxWidth: 'none',
          minHeight: `${textAnnotationScaled(26, scale)}px`,
          overflowY: 'hidden'
        }}
        onChange={(event) => onInput(annotation.id, event.target.value)}
        onBlur={() => onEnd(annotation.id)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            event.currentTarget.blur()
          }
        }}
      />
      {(['e', 'w'] as const).map((handle) => (
        <span
          key={handle}
          className={`cw-reader-annotation-handle cw-reader-annotation-handle-${handle}`}
          data-text-handle={handle}
          onPointerDown={(event) => onResize(event, annotation, handle)}
        />
      ))}
      <span className="cw-reader-annotation-text-rotate-line" aria-hidden="true" />
      <span
        className="cw-reader-annotation-rotate-handle"
        data-text-rotate={annotation.id}
        title="拖动旋转文本批注"
        onPointerDown={(event) => onRotate(event, annotation)}
      />
      <div className="cw-reader-annotation-frame-controls">
        <button
          type="button"
          className="cw-reader-annotation-font-trigger"
          data-font-trigger={annotation.id}
          title="调整整框字号"
          aria-label="调整整框字号"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onOpenFont(annotation.id, event.currentTarget.getBoundingClientRect())
          }}
        >
          <span className="cw-reader-annotation-font-a">A</span>
          {textFontScaleToSize(annotation.fontScale)}
        </button>
        <button
          type="button"
          className="cw-reader-annotation-color-trigger"
          data-color-trigger={annotation.id}
          style={{ background: annotation.color }}
          title="更换文本颜色"
          aria-label="更换文本颜色"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onOpenColor(annotation.id, event.currentTarget.getBoundingClientRect())
          }}
        />
        <button
          type="button"
          className="cw-reader-annotation-delete"
          data-annotation-delete={annotation.id}
          title="删除文本批注"
          aria-label="删除文本批注"
          onMouseDown={(event) => event.preventDefault()}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
            onDelete(annotation.id)
          }}
        >
          ×
        </button>
      </div>
    </div>
  )
}

function hexToRgba(hex: string, alpha: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!match) return `rgba(255, 212, 0, ${alpha})`
  const value = parseInt(match[1], 16)
  const r = (value >> 16) & 255
  const g = (value >> 8) & 255
  const b = value & 255
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

const MIN_SCALE = 0.2
const MAX_SCALE = 8
const clampScale = (value: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, value))

const MIN_SPLIT_RATIO = 0.2
const MAX_SPLIT_RATIO = 0.8
const clampSplitRatio = (value: number): number =>
  Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, value))

const READER_DETAIL_MIN_WIDTH = 320
const READER_DETAIL_MAX_WIDTH = 900

const READER_LEFT_MIN_WIDTH = 180
const READER_LEFT_MAX_WIDTH = 420
const READER_LEFT_DEFAULT_WIDTH = 240
const READER_LEFT_WIDTH_KEY = 'citeweave.reader.left.width'
const READER_LEFT_TOOL_KEY = 'citeweave.reader.left.tool'
const READER_LEFT_OPEN_KEY = 'citeweave.reader.left.open'

function readLeftWidth(): number {
  const saved = Number(localStorage.getItem(READER_LEFT_WIDTH_KEY))
  return Number.isFinite(saved) && saved >= READER_LEFT_MIN_WIDTH
    ? Math.min(READER_LEFT_MAX_WIDTH, saved)
    : READER_LEFT_DEFAULT_WIDTH
}

function readLeftTool(): ReaderLeftTool {
  const saved = localStorage.getItem(READER_LEFT_TOOL_KEY)
  return saved === 'thumbnails' ||
    saved === 'notes' ||
    saved === 'annotations' ||
    saved === 'outline' ||
    saved === 'terms'
    ? saved
    : 'outline'
}

/** 中间阅读区至少保留 420px：右侧栏最大宽度同时扣除左侧栏（含竖排按钮条与拖拽条）。 */
function measureMaxReaderDetailWidth(minWidth: number): number {
  const readerWidth =
    document.querySelector('.cw-reader-window')?.getBoundingClientRect().width || window.innerWidth
  const railWidth =
    document.querySelector('.cw-reader-window .right-sidebar-rail')?.getBoundingClientRect()
      .width ?? 44
  const leftWidthNow =
    document.querySelector('.cw-reader-left-sidebar')?.getBoundingClientRect().width ?? 0
  const resizerWidth = 5
  return Math.max(minWidth, readerWidth - leftWidthNow - railWidth - resizerWidth - 420)
}

/** 左侧栏最大宽度：同样保证右侧栏与中间阅读区（至少 420px）不被挤压。 */
function measureMaxReaderLeftWidth(rightWidth: number): number {
  const readerWidth =
    document.querySelector('.cw-reader-window')?.getBoundingClientRect().width || window.innerWidth
  const rightUsed =
    rightWidth +
    44 +
    (document.querySelector('.cw-reader-window .right-sidebar-rail')?.getBoundingClientRect()
      .width ?? 44) +
    5
  return Math.max(
    READER_LEFT_MIN_WIDTH,
    Math.min(READER_LEFT_MAX_WIDTH, readerWidth - rightUsed - 44 - 5 - 420)
  )
}

// >>> 自证脚本抽取起点：搜索高亮
/** 搜索高亮在 DOM 上的标记：源 span 记录原文，切片 span 记录角色。 */
const HIT_SOURCE_ATTR = 'data-cw-hit-source'
const HIT_TEXT_ATTR = 'data-cw-hit-text'
const HIT_PART_ATTR = 'data-cw-hit-part'

/** 命中区间（UTF-16 下标，左闭右开）。 */
type HitRange = { start: number; end: number }

/** 切片计划：克隆节点已插入 DOM，等统一量宽后再定位。 */
type SlicePlan = { source: HTMLSpanElement; clones: HTMLSpanElement[] }

/** 归一化字符在原文中的位置：span 下标、字符起始偏移与字符长度。 */
type NormalizedOrigin = { span: number; offset: number; length: number }

/**
 * 单字符归一化，语义与 searchKey 一致（NFKC + 小写 + 去空白）。
 * 逐字符归一化后才能把「归一化命中区间」反推回原始字符区间。
 */
function normalizeChar(ch: string, mode = 0): string {
  const code = ch.codePointAt(0) ?? 0
  if (mode >= 1 && /[\-‐‑‒–—]/.test(ch)) return ''
  if (mode >= 2 && /[\p{P}\p{S}]/u.test(ch)) return ''
  if (code < 128) {
    // ASCII：searchKey 只会做小写化与空白删除，走快速路径即可。
    if (ch >= 'A' && ch <= 'Z') return ch.toLowerCase()
    return /\s/.test(ch) ? '' : ch
  }
  return searchKey(ch)
}

/**
 * 构造归一化字符流：
 * - key：所有 span 文本按 searchKey 语义归一化后的串（用于匹配）；
 * - origins：每个归一化字符对应的原始位置（span 下标、UTF-16 偏移、字符长度）。
 * mode：0 默认；1 忽略连字符/破折号；2 忽略全部标点与符号（更宽松的回退匹配）。
 */
function buildNormalizedStream(
  texts: string[],
  mode = 0
): { key: string; origins: NormalizedOrigin[] } {
  const parts: string[] = []
  const origins: NormalizedOrigin[] = []
  texts.forEach((text, spanIndex) => {
    let offset = 0
    for (const ch of text) {
      const normalized = normalizeChar(ch, mode)
      if (normalized) {
        parts.push(normalized)
        for (let i = 0; i < normalized.length; i += 1) {
          origins.push({ span: spanIndex, offset, length: ch.length })
        }
      }
      offset += ch.length
    }
  })
  return { key: parts.join(''), origins }
}

/** 在归一化流里查找 needle 的全部出现位置（最多 limit 处）。 */
function findStreamHits(
  key: string,
  needle: string,
  limit = 48
): Array<{ start: number; end: number }> {
  const hits: Array<{ start: number; end: number }> = []
  if (!needle) return hits
  let cursor = 0
  while (cursor <= key.length && hits.length < limit) {
    const found = key.indexOf(needle, cursor)
    if (found < 0) break
    hits.push({ start: found, end: found + needle.length })
    cursor = found + Math.max(1, needle.length)
  }
  return hits
}

/**
 * 把归一化命中区间反推回原始字符区间，并按 span 归并。
 * 命中跨多个 span 时：首 span 取尾部、末 span 取头部、中间 span 全部命中。
 */
function mapHighlightRanges(texts: string[], needle: string): Map<number, HitRange[]> {
  const perSpan = new Map<number, HitRange[]>()
  if (!needle) return perSpan
  const { key, origins } = buildNormalizedStream(texts)
  const hits: HitRange[] = []
  let position = 0
  while (position <= key.length) {
    const found = key.indexOf(needle, position)
    if (found < 0) break
    hits.push({ start: found, end: found + needle.length })
    position = found + Math.max(1, needle.length)
  }
  const add = (spanIndex: number, range: HitRange): void => {
    const list = perSpan.get(spanIndex)
    if (list) list.push(range)
    else perSpan.set(spanIndex, [range])
  }
  for (const hit of hits) {
    const first = origins[hit.start]
    const last = origins[hit.end - 1]
    if (!first || !last) continue
    if (first.span === last.span) {
      add(first.span, { start: first.offset, end: last.offset + last.length })
      continue
    }
    for (let spanIndex = first.span; spanIndex <= last.span; spanIndex += 1) {
      const spanText = texts[spanIndex] ?? ''
      const from = spanIndex === first.span ? first.offset : 0
      const to = spanIndex === last.span ? last.offset + last.length : spanText.length
      if (to > from) add(spanIndex, { start: from, end: to })
    }
  }
  return perSpan
}

/** 合并同一 span 内的命中区间（区间可能重叠或首尾相接）。 */
function mergeRanges(ranges: HitRange[]): HitRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start)
  const merged: HitRange[] = []
  for (const range of sorted) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

/** 还原上一次的高亮拆分：把原文放回源 span，并移除切片 span。 */
function revertSearchHighlight(container: HTMLElement): void {
  container.querySelectorAll(`span[${HIT_PART_ATTR}]`).forEach((node) => node.remove())
  container.querySelectorAll(`span[${HIT_SOURCE_ATTR}]`).forEach((node) => {
    const source = node as HTMLSpanElement
    source.textContent = source.getAttribute(HIT_TEXT_ATTR) ?? ''
    source.removeAttribute(HIT_SOURCE_ATTR)
    source.removeAttribute(HIT_TEXT_ATTR)
    source.classList.remove('cw-search-hit')
  })
}

/**
 * 第一步：为命中区间生成切片节点并插入 DOM。
 * 切片是源 span 的克隆，保留 inline style / --scale-x / --font-height / transform / dir / data-* 等属性，
 * 源 span 本身不移动、不删除。
 */
function prepareSpanSlices(source: HTMLSpanElement, ranges: HitRange[]): SlicePlan | null {
  const text = source.textContent ?? ''
  const parent = source.parentNode
  if (!parent || !text || !ranges.length) return null
  // 旋转文字 / RTL 无法用「左偏移」安全切分，退回整段高亮（宁可高亮略大，也不要错位）。
  if (source.style.getPropertyValue('--rotate') || source.dir === 'rtl') {
    source.classList.add('cw-search-hit')
    return null
  }
  const pieces: Array<{ text: string; hit: boolean }> = []
  let cursor = 0
  for (const range of ranges) {
    if (range.start > cursor) pieces.push({ text: text.slice(cursor, range.start), hit: false })
    pieces.push({ text: text.slice(range.start, range.end), hit: true })
    cursor = range.end
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), hit: false })
  const clones = pieces.map((piece) => {
    const clone = source.cloneNode(true) as HTMLSpanElement
    clone.textContent = piece.text
    clone.classList.remove('cw-search-hit')
    clone.removeAttribute(HIT_SOURCE_ATTR)
    clone.removeAttribute(HIT_TEXT_ATTR)
    clone.setAttribute(HIT_PART_ATTR, piece.hit ? 'hit' : 'rest')
    if (piece.hit) clone.classList.add('cw-search-hit')
    return clone
  })
  // 插到源 span 之后，保持阅读顺序（复制时 DOM 顺序即行内顺序）。
  // 注意锚点要推进到刚插入节点的后继，否则切片会被倒序插入。
  let anchor: Node | null = source.nextSibling
  for (const clone of clones) {
    parent.insertBefore(clone, anchor)
    anchor = clone.nextSibling
  }
  return { source, clones }
}

/**
 * 第二步：按量到的视觉宽度给切片定位，并把源 span 的文字转移到切片上。
 * 量不到宽度时（例如页面尚未布局）撤销切片，退回整段高亮。
 */
function applySlicePositions(plan: SlicePlan, widths: number[]): void {
  const { source, clones } = plan
  const layer = source.closest('.cw-reader-text-layer') as HTMLElement | null
  const layerWidth = layer?.getBoundingClientRect().width ?? 0
  if (layerWidth <= 0 || widths.some((width) => !Number.isFinite(width) || width <= 0)) {
    clones.forEach((clone) => clone.remove())
    source.classList.add('cw-search-hit')
    return
  }
  // 文本层的 left 是相对页宽的百分比，因此切片偏移也要换算成百分比。
  const baseLeft = Number.parseFloat(source.style.left) || 0
  let offset = 0
  clones.forEach((clone, index) => {
    if (offset > 0) clone.style.left = `${baseLeft + (offset / layerWidth) * 100}%`
    offset += widths[index]
  })
  // 源 span 原地保留（不移动、不删除），只把文字转移到切片节点上。
  source.setAttribute(HIT_SOURCE_ATTR, '1')
  source.setAttribute(HIT_TEXT_ATTR, source.textContent ?? '')
  source.textContent = ''
  source.classList.remove('cw-search-hit')
}

/**
 * 搜索高亮：把命中范围映射到具体 span 的字符区间，
 * 只给命中区间内的字符加 cw-search-hit（命中跨 span 时逐段切分），
 * 高亮范围严格等于搜索命中范围，而不是整个 span。
 */
function applySearchHighlight(container: HTMLElement | null, query: string): void {
  if (!container) return
  // 先还原上一次拆分，避免在克隆节点上二次切分。
  revertSearchHighlight(container)
  const needle = searchKey(query)
  const spans = Array.from(container.querySelectorAll<HTMLSpanElement>('span[role="presentation"]'))
  if (!needle || !spans.length) return
  // 把归一化命中区间反推回原始字符区间，并按 span 归并。
  const perSpan = mapHighlightRanges(
    spans.map((span) => span.textContent ?? ''),
    needle
  )
  if (!perSpan.size) return
  // 一次性插入全部切片，再统一量宽定位（只触发一次重排）。
  const plans: SlicePlan[] = []
  perSpan.forEach((ranges, spanIndex) => {
    const plan = prepareSpanSlices(spans[spanIndex], mergeRanges(ranges))
    if (plan) plans.push(plan)
  })
  const widths = plans.map((plan) =>
    plan.clones.map((clone) => clone.getBoundingClientRect().width)
  )
  plans.forEach((plan, index) => applySlicePositions(plan, widths[index]))
}
// <<< 自证脚本抽取终点：搜索高亮

// >>> 自证脚本抽取起点：断行判定
/**
 * 选区文本重建用的行模型：
 * - x / end：行在文本层坐标系中的左右边界；
 * - y：行上边缘（只有同一栏内按 y 排序后，y 之差才代表真实行距）；
 * - size：行高（用于行距、缩进与「排满」判定）。
 */
type CopyRow = { text: string; x: number; end: number; y: number; size: number }

/** 栏归属：left = 左栏，right = 右栏，span = 横跨中线（页眉、图表题注等）。 */
type CopyColumn = 'left' | 'right' | 'span'

/** 某一栏的正文边界统计，用于判断跨栏处是「段落延续」还是「新段落」。 */
type ColumnSummary = { left: number; right: number; size: number }

/** 中文排版段首缩进 2 字，取 0.5 字作为「已缩进」的判定下限。 */
const INDENT_RATIO = 0.5

/** 行末未排满的容差（字宽倍数），避免浮点误差把排满的行误判为未排满。 */
const JUSTIFY_TOLERANCE = 0.6

/** 「摘要 / 关键词」等标签前必须断开段落（沿用既有行为）。 */
const PARAGRAPH_LABEL = /^(?:摘要|关键词|Abstract|Keywords)/i

/** 按行与文本层中线的关系判定栏归属。 */
function classifyColumn(row: CopyRow, mid: number): CopyColumn {
  if (row.end <= mid + 1) return 'left'
  if (row.x >= mid - 1) return 'right'
  return 'span'
}

/** 取出现次数最多的取值（并列时按 prefer 取更大或更小的值）。 */
function modeValue(values: number[], prefer: 'min' | 'max', fallback: number): number {
  const counts = new Map<number, number>()
  for (const value of values) {
    const key = Math.round(value * 2) / 2
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  let best = fallback
  let bestCount = 0
  for (const [value, count] of counts) {
    const better =
      count > bestCount || (count === bestCount && (prefer === 'min' ? value < best : value > best))
    if (better) {
      best = value
      bestCount = count
    }
  }
  return bestCount > 0 ? best : fallback
}

/**
 * 统计某一栏的正文边界：
 * - 左边界取起点众数（段落首行有缩进，取最小值会被拉偏）；
 * - 右边界取终点众数（正文行多为两端对齐，个别窄行不应影响判断）。
 */
function summarizeColumn(rows: CopyRow[]): ColumnSummary {
  if (!rows.length) return { left: 0, right: 0, size: 0 }
  const ends = rows.map((row) => row.end)
  const starts = rows.map((row) => row.x)
  const sizes = rows.map((row) => row.size)
  return {
    left: modeValue(starts, 'min', rows[0].x),
    right: modeValue(ends, 'max', Math.max(...ends)),
    size: modeValue(sizes, 'max', rows[0].size)
  }
}

/**
 * 决定相邻两行之间的分隔符：
 * - 同一栏内：沿用行距启发式，区分段内换行（'\n'）与段落边界（'\n\n'）；
 * - 跨栏：此时 y 之差不再代表行距（栏底到栏顶是跳跃的），只能改用排版证据判断——
 *   下一栏首行有缩进 ⇒ 新段落；上一栏末行没有排满 ⇒ 段落在此结束；
 *   下一行也没有跳回下一栏顶部 ⇒ 并非「栏底接栏顶」的连续排版；
 *   三者都不成立 ⇒ 文字从上一栏底部连续排到下一栏顶部 ⇒ 段内换行。
 */
function decideSeparator(
  prev: CopyRow,
  next: CopyRow,
  prevColumn: CopyColumn,
  nextColumn: CopyColumn,
  prevSummary: ColumnSummary,
  nextSummary: ColumnSummary
): string {
  if (PARAGRAPH_LABEL.test(next.text)) return '\n\n'
  if (prevColumn === nextColumn) {
    const gap = next.y - prev.y
    const sameRun =
      gap > 0 && gap < 2.1 * prev.size && Math.abs(prev.size - next.size) < 0.18 * prev.size
    return sameRun ? '\n' : '\n\n'
  }
  if (!prevSummary.size || !nextSummary.size) return '\n\n'
  // 下一栏首行有缩进 ⇒ 新段落（中文排版段首缩进 2 字）
  const indented = next.x - nextSummary.left > INDENT_RATIO * next.size
  if (indented) return '\n\n'
  // 上一栏末行没有排满 ⇒ 段落在这一行就结束了
  const justified = prev.end >= prevSummary.right - JUSTIFY_TOLERANCE * prev.size
  if (!justified) return '\n\n'
  // 下一行没有跳回下一栏顶部 ⇒ 不是「栏底接栏顶」的连续排版
  if (next.y >= prev.y) return '\n\n'
  return '\n'
}

/**
 * 按阅读顺序重建一页的选区文本。
 * 双栏正文先分栏、栏内按 y 排序；跨栏处不再用 y 间距判断行距，
 * 避免重排后相邻行的 y 不连续把段内换行误判成段落边界。
 */
function buildCopyText(rows: CopyRow[], layerWidth: number): string {
  if (!rows.length) return ''
  const mid = layerWidth / 2
  const tagged = rows.map((row) => ({ row, column: classifyColumn(row, mid) }))
  const left = tagged.filter((item) => item.column === 'left')
  const right = tagged.filter((item) => item.column === 'right')
  // Only reorder a selection wholly inside a two-column body. Never move
  // the TextLayer spans or include anything outside the user's range.
  const twoColumnBody =
    left.length >= 3 && right.length >= 3 && left.length + right.length === rows.length
  const ordered = twoColumnBody
    ? [...left, ...right].sort((a, b) =>
        a.column === b.column ? a.row.y - b.row.y : a.column === 'left' ? -1 : 1
      )
    : tagged
  const summaries: Record<CopyColumn, ColumnSummary> = {
    left: summarizeColumn(left.map((item) => item.row)),
    right: summarizeColumn(right.map((item) => item.row)),
    span: { left: 0, right: 0, size: 0 }
  }
  let text = ''
  ordered.forEach((item, index) => {
    if (index > 0) {
      const prev = ordered[index - 1]
      text += decideSeparator(
        prev.row,
        item.row,
        prev.column,
        item.column,
        summaries[prev.column],
        summaries[item.column]
      )
    }
    text += item.row.text
  })
  return text
}

/** 是否汉字或全角标点：折行拼接时不加空格。 */
function isCjkText(ch: string): boolean {
  return /[\u3000-\u303f\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch)
}

/** 页面上、下边缘带（相对页高）：页眉、页脚与页码都落在这里。 */
const FURNITURE_BAND_TOP = 0.075
const FURNITURE_BAND_BOTTOM = 0.925

/**
 * 剔除选区里夹带的页眉 / 页脚 / 页码行。
 * PDF 文本层按内容流顺序排 DOM，页脚行在 DOM 里可能夹在正文两行之间；
 * 选区包含正文时，把落在页面上下边缘带里的行去掉。
 * 如果整段选区本来就在边缘带内（例如只选了一行页脚），则原样保留。
 */
function dropSelectionFurniture(
  rows: CopyRow[],
  pageTop: number,
  pageHeight: number
): CopyRow[] {
  if (rows.length <= 1 || !(pageHeight > 0)) return rows
  const kept = rows.filter((row) => {
    const center = (row.y - pageTop + row.size / 2) / pageHeight
    return center > FURNITURE_BAND_TOP && center < FURNITURE_BAND_BOTTOM
  })
  return kept.length > 0 ? kept : rows
}

/**
 * 把重建出来的选区文本（行间 \n、段落间 \n\n）理成连续正文：
 * - 行尾连字符断词（ac- / tivity、accu- / racy）合并成一个词；
 * - 行尾是 / - _ = & ? # 的链接或编号直接拼接，不留空格；
 * - 汉字之间折行不加空格，其余折行换成单个空格；段落之间保留空行。
 */
function flowSelectionText(text: string): string {
  const out: string[] = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/[ \t\u00a0]+/g, ' ').trim()
    if (!line) {
      if (out.length && out[out.length - 1] !== '') out.push('')
      continue
    }
    if (!out.length || out[out.length - 1] === '') {
      out.push(line)
      continue
    }
    const prev = out[out.length - 1]
    if (/[A-Za-z]{2,}[-‐‑\u00ad]$/.test(prev) && /^[a-z]/.test(line)) {
      out[out.length - 1] = prev.replace(/[-‐‑\u00ad]+$/, '') + line
      continue
    }
    if (/[\/\-_=&?#'’]$/.test(prev) && /^[A-Za-z0-9]/.test(line)) {
      out[out.length - 1] = prev + line
      continue
    }
    const last = prev[prev.length - 1]
    const first = line[0]
    if (isCjkText(last) && isCjkText(first)) out[out.length - 1] = prev + line
    else out[out.length - 1] = `${prev} ${line}`
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
// <<< 自证脚本抽取终点：断行判定

// >>> 自证脚本抽取起点：复制
/** 收集选区覆盖到的行（坐标 x / end 相对文本层左缘，y 为视口坐标），供复制与译文原文共用。 */
function collectSelectionRows(layer: HTMLElement, range: Range): CopyRow[] {
  const bounds = layer.getBoundingClientRect()
  const rows: CopyRow[] = []
  let row: CopyRow | undefined
  for (const node of layer.querySelectorAll<HTMLElement>('span[role="presentation"],br')) {
    if (!range.intersectsNode(node)) continue
    if (node.tagName === 'BR') {
      row = undefined
      continue
    }
    const content = node.firstChild
    if (!content) continue
    const part = (content.textContent ?? '').slice(
      content === range.startContainer ? range.startOffset : 0,
      content === range.endContainer ? range.endOffset : undefined
    )
    if (!part) continue
    const rect = node.getBoundingClientRect()
    if (!row) {
      row = { text: '', x: rect.left - bounds.left, end: 0, y: rect.top, size: rect.height }
      rows.push(row)
    }
    row.text += part
    row.size = Math.max(row.size, rect.height)
    row.end = Math.max(row.end, rect.right - bounds.left)
  }
  return rows
}

/** Read only the selected range. Chromium inserts breaks between absolutely
 * positioned spans, whereas the TextLayer's BRs mark actual PDF line ends. */
function copyPdfSelection(event: React.ClipboardEvent<HTMLDivElement>): void {
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed || !event.clipboardData) return
  const range = selection.getRangeAt(0)
  const inLayer = (node: Node): boolean =>
    event.currentTarget.contains(node) && !!node.parentElement?.closest('.cw-reader-text-layer')
  if (!inLayer(range.startContainer) || !inLayer(range.endContainer)) return
  const pages: string[] = []
  for (const layer of event.currentTarget.querySelectorAll<HTMLElement>('.cw-reader-text-layer')) {
    if (!range.intersectsNode(layer)) continue
    const bounds = layer.getBoundingClientRect()
    // 断行判定交给 buildCopyText：栏内按行距、跨栏按排版证据，
    // 避免双栏重排后相邻行 y 不连续，把段内换行误判成段落边界；
    // 页眉页脚 / 页码行按版面边缘带剔除，断词与折行由 flowSelectionText 合并。
    const rows = dropSelectionFurniture(
      collectSelectionRows(layer, range),
      bounds.top,
      bounds.height
    )
    const page = normalizePdfText(flowSelectionText(buildCopyText(rows, bounds.width))).replace(
      /\n{2,}/g,
      '\n'
    )
    if (page) pages.push(page)
  }
  const text = pages.join('\n\n')
  if (!text) return
  event.clipboardData.setData('text/plain', text)
  event.preventDefault()
}
// <<< 自证脚本抽取终点：复制

/**
 * 重建选区文本（划词翻译原文、AI 选区、批注引文共用）：
 * 按视觉行收集 → 剔除夹带的页眉页脚 / 页码 → 合并断词与折行。
 * 重建失败时回退到浏览器原生选区文本。
 */
function readSelectionText(range: Range, fallback: string): string {
  try {
    const ancestor = range.commonAncestorContainer
    const ancestorElement =
      ancestor.nodeType === Node.ELEMENT_NODE
        ? (ancestor as Element)
        : ancestor.parentElement
    const scope = ancestorElement?.closest('.cw-reader-backdrop') ?? document
    const pages: string[] = []
    for (const layer of scope.querySelectorAll<HTMLElement>('.cw-reader-text-layer')) {
      if (!range.intersectsNode(layer)) continue
      const bounds = layer.getBoundingClientRect()
      if (!(bounds.width > 0) || !(bounds.height > 0)) continue
      const rows = dropSelectionFurniture(
        collectSelectionRows(layer, range),
        bounds.top,
        bounds.height
      )
      if (!rows.length) continue
      const text = normalizePdfText(flowSelectionText(buildCopyText(rows, bounds.width)))
      if (text) pages.push(text)
    }
    return pages.join('\n\n').trim() || fallback
  } catch {
    return fallback
  }
}

type TextLayerItemLike = { str?: string; width?: number; transform?: number[] }

/**
 * 校正文本层每个 span 的水平缩放：
 * PDF.js TextLayer 只对多字符 item 计算 --scale-x，单字符（尤其是全角/半角标点、
 * 数字、斜杠）不会缩放，fallback 字体宽度与 PDF 实际宽度不一致时，相邻 span 的
 * 选区会相互重叠。这里按 PDF.js TextContent 的真实 item.width 统一重算，使文本层
 * 与页面字形、选区逐一对应。
 */
function alignTextLayerGeometry(
  textLayer: unknown,
  items: TextLayerItemLike[],
  scale: number
): void {
  const divs = (textLayer as { textDivs?: HTMLSpanElement[] } | null)?.textDivs ?? []
  const textItems = items.filter((item) => item && typeof item.str === 'string')
  const pairs: Array<{ span: HTMLDivElement | HTMLSpanElement; width: number }> = []
  for (let index = 0; index < divs.length && index < textItems.length; index += 1) {
    const span = divs[index] as unknown as HTMLDivElement | HTMLSpanElement | undefined
    const item = textItems[index]
    if (
      !span ||
      !span.isConnected ||
      span.textContent !== item.str ||
      span.style.getPropertyValue('--rotate') ||
      span.dir === 'rtl'
    )
      continue
    const transform = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0]
    const a = Number(transform[0])
    const b = Number(transform[1]) || 0
    // 旋转文字保持 PDF.js 原始 transform，不在这里覆盖 scaleX。
    if (!(a > 0) || Math.abs(b / a) > 0.02) continue
    if (!item.str?.trim()) span.dataset.pdfSpace = 'true'
    const width = Number(item.width)
    if (!(width > 0)) continue
    span.style.setProperty('--scale-x', '1')
    pairs.push({ span, width: width * scale })
  }
  if (!pairs.length) return
  // 一次性读取布局宽度，避免逐个 span 强制回流。
  const baseWidths = pairs.map(({ span }) => span.getBoundingClientRect().width)
  pairs.forEach(({ span, width }, index) => {
    const base = baseWidths[index]
    if (!(base > 0.05) || !(width > 0.05)) return
    const scaleX = width / base
    if (Math.abs(scaleX - 1) > 0.001) span.style.setProperty('--scale-x', scaleX.toFixed(4))
  })
}

// >>> 自证脚本抽取起点：选区高亮
type SelectionOverlayRect = { left: number; top: number; width: number; height: number }

/** 取选区与单个文本节点的交集子范围；不相交或只含空白时返回 null。 */
function intersectSelectionTextNode(range: Range, node: Text): Range | null {
  if (!range.intersectsNode(node)) return null
  const nodeRange = document.createRange()
  nodeRange.selectNodeContents(node)
  const sub = document.createRange()
  if (range.compareBoundaryPoints(Range.START_TO_START, nodeRange) <= 0) {
    sub.setStart(node, 0)
  } else if (node.contains(range.startContainer)) {
    sub.setStart(range.startContainer, range.startOffset)
  } else {
    return null
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, nodeRange) >= 0) {
    sub.setEnd(node, node.textContent?.length ?? 0)
  } else if (node.contains(range.endContainer)) {
    sub.setEnd(range.endContainer, range.endOffset)
  } else {
    return null
  }
  if (sub.collapsed || !sub.toString().trim()) return null
  return sub
}

function unionAnnotationRects(rects: AnnotationRect[]): AnnotationRect | null {
  if (!rects.length) return null
  let left = Number.POSITIVE_INFINITY
  let top = Number.POSITIVE_INFINITY
  let right = Number.NEGATIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  for (const rect of rects) {
    if (!rect || !(rect.w > 0) || !(rect.h > 0)) continue
    left = Math.min(left, rect.x)
    top = Math.min(top, rect.y)
    right = Math.max(right, rect.x + rect.w)
    bottom = Math.max(bottom, rect.y + rect.h)
  }
  if (!Number.isFinite(left) || !Number.isFinite(top)) return null
  return { x: left, y: top, w: Math.max(0.001, right - left), h: Math.max(0.001, bottom - top) }
}

/**
 * 高亮 / 注释批注的显示用矩形整理：
 * - 同一视觉行内被 PDF 文本片段切开的左右小段（词间空格宽度内）合并为一条；
 * - 相邻两行之间若残留窄缝（旧版本行高偏窄 / 行距较大写入的矩形），把上一行矩形向下延伸到下一行顶部；
 * 只影响渲染，不改动已存储的批注数据，保证新旧批注的高亮都是连续整块而非一条条。
 */
function normalizeContinuousRects(input: AnnotationRect[], pageAspect = 0.707): AnnotationRect[] {
  if (input.length <= 1) return input
  const aspect = pageAspect > 0.05 ? pageAspect : 0.707
  const sorted = [...input].sort((a, b) => a.y - b.y || a.x - b.x)
  type Row = { top: number; bottom: number; segments: Array<{ x: number; right: number }> }
  const rows: Row[] = []
  for (const rect of sorted) {
    const center = rect.y + rect.h / 2
    let row = rows.find((item) => {
      const height = Math.min(item.bottom - item.top, rect.h)
      return Math.abs((item.top + item.bottom) / 2 - center) <= Math.max(0.0025, height * 0.45)
    })
    if (!row) {
      row = { top: rect.y, bottom: rect.y + rect.h, segments: [] }
      rows.push(row)
    } else {
      row.top = Math.min(row.top, rect.y)
      row.bottom = Math.max(row.bottom, rect.y + rect.h)
    }
    // 同一行内按像素等效比较间距：x 归一化按页宽、y 归一化按页高，像素间距 = dx * W，
    // 像素行高 = dh * H，因此 dx 上限 = (dh * 0.9) / (W / H)。
    const gapLimit = Math.max(0.0025, ((row.bottom - row.top) * 0.9) / aspect)
    const left = rect.x
    const right = rect.x + rect.w
    let merged: { x: number; right: number } | null = null
    for (const segment of row.segments) {
      if (left <= segment.right + gapLimit && right >= segment.x - gapLimit) {
        segment.x = Math.min(segment.x, left)
        segment.right = Math.max(segment.right, right)
        merged = segment
        break
      }
    }
    if (!merged) row.segments.push({ x: left, right })
  }
  rows.sort((a, b) => a.top - b.top || a.segments[0].x - b.segments[0].x)
  // 同一视觉行可能包含左右不相连的多段（跨栏/表格）；拆成独立显示行，避免竖向补齐时互相干扰。
  const displayRows: Row[] = []
  for (const row of rows) {
    for (const segment of row.segments) {
      displayRows.push({
        top: row.top,
        bottom: row.bottom,
        segments: [segment]
      })
    }
  }
  displayRows.sort((a, b) => a.top - b.top || a.segments[0].x - b.segments[0].x)
  const out: AnnotationRect[] = []
  let lastRowHeight = 0
  for (let index = 0; index < displayRows.length; index += 1) {
    const row = displayRows[index]
    const rowHeight = row.bottom - row.top
    let height = rowHeight
    // 寻找同一水平区间（有横向重叠）的下一行：仅在行距缝隙较小时向下补齐，双倍行距保持留白。
    let nextTop: number | null = null
    for (let cursor = index + 1; cursor < displayRows.length; cursor += 1) {
      const candidate = displayRows[cursor]
      if (candidate.top <= row.top + 0.0005) continue
      const seg = row.segments[0]
      const other = candidate.segments[0]
      const overlapX = Math.min(seg.right, other.right) - Math.max(seg.x, other.x)
      if (overlapX > -0.01) {
        nextTop = candidate.top
        break
      }
    }
    if (nextTop !== null) {
      const gap = nextTop - row.bottom
      if (gap >= -0.0008 && gap <= rowHeight * 0.9) {
        height = Math.max(rowHeight, nextTop - row.top)
      }
      lastRowHeight = height
    } else if (lastRowHeight > height && lastRowHeight <= height * 1.6) {
      // 最后一行补齐到与上一行相同的高度（旧数据最后一行往往也偏窄），整段色带更整齐。
      height = lastRowHeight
    }
    for (const segment of row.segments) {
      out.push({ x: segment.x, y: row.top, w: segment.right - segment.x, h: height })
    }
  }
  return out
}

/** 比较两组批注矩形是否一致（用于拖动时避免无变化的重复状态更新）。 */
function sameAnnotationRects(a: AnnotationRect[], b: AnnotationRect[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (
      Math.abs(left.x - right.x) > 0.0002 ||
      Math.abs(left.y - right.y) > 0.0002 ||
      Math.abs(left.w - right.w) > 0.0002 ||
      Math.abs(left.h - right.h) > 0.0002
    )
      return false
  }
  return true
}

function sameSelectionRects(a: SelectionOverlayRect[], b: SelectionOverlayRect[]): boolean {
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    const left = a[index]
    const right = b[index]
    if (
      Math.abs(left.left - right.left) > 0.05 ||
      Math.abs(left.top - right.top) > 0.05 ||
      Math.abs(left.width - right.width) > 0.05 ||
      Math.abs(left.height - right.height) > 0.05
    )
      return false
  }
  return true
}

/**
 * 把原生选区换算成当前页内按行合并的高亮矩形：
 * - 原生 ::selection 按 span 绘制，PDF.js 每个文本片段的字号/基线不同，会出现碎片与高低错位；
 * - 这里遍历文本节点取真实选区矩形，按视觉行分组，同一行的片段水平合并成一个矩形，
 *   垂直方向取本行并集，保证每行只有一块、块高一致，且不改变原生复制/键盘选择。
 */
function collectRangesRects(
  textLayer: HTMLElement,
  page: HTMLElement,
  sourceRanges: Range[]
): SelectionOverlayRect[] {
  const pageRect = page.getBoundingClientRect()
  if (!(pageRect.width > 0) || !(pageRect.height > 0)) return []
  const ranges: Range[] = []
  let intersects = false
  for (const range of sourceRanges) {
    if (!range || range.collapsed) continue
    ranges.push(range)
    if (!intersects && range.intersectsNode(textLayer)) intersects = true
  }
  if (!intersects || ranges.length === 0) return []

  type Box = { left: number; top: number; right: number; bottom: number }
  const boxes: Box[] = []
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT)
  let currentNode = walker.nextNode()
  while (currentNode) {
    const node = currentNode as Text
    currentNode = walker.nextNode()
    const parent = node.parentElement
    if (!parent || !node.data.trim()) continue
    // 空白占位 span 与行尾扩展层不参与高亮，与原生选择保持同样的可见范围。
    if (parent.closest('[data-pdf-space], .endOfContent')) continue
    if (!parent.closest('span')) continue
    for (const range of ranges) {
      const sub = intersectSelectionTextNode(range, node)
      if (!sub) continue
      const rects = Array.from(sub.getClientRects())
      for (const rect of rects) {
        const left = Math.max(0, rect.left - pageRect.left)
        const top = Math.max(0, rect.top - pageRect.top)
        const right = Math.min(pageRect.width, rect.right - pageRect.left)
        const bottom = Math.min(pageRect.height, rect.bottom - pageRect.top)
        if (right - left < 0.5 || bottom - top < 0.5) continue
        boxes.push({ left, top, right, bottom })
      }
    }
  }
  if (boxes.length === 0) return []

  boxes.sort((a, b) => (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2 || a.left - b.left)
  const lines: Array<{ boxes: Box[]; top: number; bottom: number }> = []
  for (const box of boxes) {
    const height = box.bottom - box.top
    let target = lines.find((line) => {
      const overlap = Math.min(line.bottom, box.bottom) - Math.max(line.top, box.top)
      return overlap > Math.min(line.bottom - line.top, height) * 0.45
    })
    if (!target) {
      target = { boxes: [], top: box.top, bottom: box.bottom }
      lines.push(target)
    }
    target.boxes.push(box)
    target.top = Math.min(target.top, box.top)
    target.bottom = Math.max(target.bottom, box.bottom)
  }

  // 行高以选区文本的自然行框为准；多行选区时把色带放宽到相邻行的行距（最多为自然行框的
  // 1.6 倍），让上下两行的色带正好相接、连成整块，不再人为缩到 0.7 倍留出明显白缝；
  // 双倍行距这类大行距场景最多只放大到 1.6 倍，避免把色块撑得过高。
  const heights = boxes.map((box) => box.bottom - box.top).sort((a, b) => a - b)
  const baseHeight = heights[Math.floor(heights.length / 2)] ?? 0
  const sortedLines = lines.slice().sort((a, b) => a.top + a.bottom - b.top - b.bottom)
  let minSpacing = Number.POSITIVE_INFINITY
  for (let index = 1; index < sortedLines.length; index += 1) {
    const previousCenter = (sortedLines[index - 1].top + sortedLines[index - 1].bottom) / 2
    const currentCenter = (sortedLines[index].top + sortedLines[index].bottom) / 2
    const spacing = currentCenter - previousCenter
    if (spacing > 1) minSpacing = Math.min(minSpacing, spacing)
  }
  const naturalHeight = baseHeight > 0 ? baseHeight : 0
  const targetHeight = naturalHeight > 0 ? naturalHeight * 1.02 : 0
  const maxAllowed = Number.isFinite(minSpacing) ? minSpacing : Number.POSITIVE_INFINITY
  // 多行时至少把本行中心到上下相邻行中点的空间填满（上限 1.6 倍自然行高），使行间无缝。
  const fillHeight = Number.isFinite(minSpacing)
    ? Math.min(minSpacing, (naturalHeight || 0) * 1.6)
    : 0

  const out: SelectionOverlayRect[] = []
  for (const line of sortedLines) {
    const unionHeight = line.bottom - line.top
    // 以行中心为基准取高：多行时优先取行距高度让相邻行首尾相接；单行取自然行框（略加 2%）。
    const baseHeightForLine = Math.max(targetHeight || unionHeight, fillHeight)
    const height = Math.max(4, Math.min(baseHeightForLine, maxAllowed))
    const center = (line.top + line.bottom) / 2
    const top = Math.max(0, center - height / 2)
    const sorted = line.boxes.slice().sort((a, b) => a.left - b.left)
    const merged: Array<{ left: number; right: number }> = []
    // 同一行内 PDF 文本按词/片段切开，词间空格大约 0.5~0.75 倍行高；阈值放宽到 0.9 倍行高
    // 才能把整行合并成一条连续色带，同时不会跨过双栏的中缝或表格列间距。
    const gap = Math.max(2, Math.min(height, unionHeight) * 0.9)
    for (const box of sorted) {
      const last = merged[merged.length - 1]
      if (last && box.left <= last.right + gap) {
        last.right = Math.max(last.right, box.right)
      } else {
        merged.push({ left: box.left, right: box.right })
      }
    }
    for (const segment of merged) {
      out.push({
        left: Math.round(segment.left * 100) / 100,
        top: Math.round(top * 100) / 100,
        width: Math.round((segment.right - segment.left) * 100) / 100,
        height: Math.round(height * 100) / 100
      })
    }
  }
  return out
}

/** 把原生选区换算成当前页内按行合并的高亮矩形（与手柄拖动共用同一套行框算法）。 */
function collectSelectionRects(textLayer: HTMLElement, page: HTMLElement): SelectionOverlayRect[] {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return []
  const ranges: Range[] = []
  for (let index = 0; index < selection.rangeCount; index += 1) {
    const range = selection.getRangeAt(index)
    if (!range.collapsed) ranges.push(range)
  }
  return collectRangesRects(textLayer, page, ranges)
}

function firstTextNodeIn(span: HTMLSpanElement): Text | null {
  const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT)
  const node = walker.nextNode()
  return node && node.nodeType === Node.TEXT_NODE ? (node as Text) : null
}

/**
 * 计算选区边界（容器节点 + 偏移）在 root 的 textContent 拼接串中的字符偏移。
 * 与 textContent 语义一致：只累加文本节点长度，不受 <p> 等块级元素边界影响。
 */
function textOffsetWithin(root: HTMLElement, container: Node, offset: number): number {
  let total = 0
  let found = false
  const walk = (node: Node): void => {
    if (found) return
    if (node === container) {
      if (node.nodeType === Node.TEXT_NODE) {
        total += Math.min(Math.max(0, offset), (node as Text).data.length)
      } else {
        const children = Array.from(node.childNodes).slice(0, Math.max(0, offset))
        for (const child of children) total += child.textContent?.length ?? 0
      }
      found = true
      return
    }
    if (node.nodeType === Node.TEXT_NODE) {
      total += (node as Text).data.length
      return
    }
    for (const child of Array.from(node.childNodes)) {
      walk(child)
      if (found) return
    }
  }
  walk(root)
  return total
}

/**
 * 原文精确定位失败时的兜底：按映射出的原文片段在整段选区文本中的字符占比，
 * 从整段选区矩形里截取对应比例的行矩形，避免「只选了几句却把整段都高亮」。
 */
function approximateSourceRects(
  rects: AnnotationRect[],
  fullSourceText: string,
  sourceText: string
): AnnotationRect[] {
  if (rects.length <= 1) return rects
  const trimmed = sourceText.trim()
  const full = fullSourceText.trim()
  if (!trimmed || !full) return rects
  const start = full.indexOf(trimmed)
  if (start < 0) return rects
  const end = start + trimmed.length
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)
  const total = Math.max(1, full.length)
  const startIndex = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((start / total) * sorted.length - 0.0001))
  )
  const endIndex = Math.min(
    sorted.length,
    Math.max(startIndex + 1, Math.ceil((end / total) * sorted.length))
  )
  return sorted.slice(startIndex, endIndex)
}

/**
 * 在原文页的 PDF 文本层里定位一段原文（例如译文块对应的英文段落），返回其按行合并后的归一化矩形；
 * 同一段文字出现多次时，优先取最靠近 near（译文块在页面上的归一化位置）的那一处。
 * 供「选中译文 → 定位 / 高亮英文原文」使用。
 */
function locateSourceTextRects(
  pageElement: HTMLElement,
  sourceText: string,
  near?: { x: number; y: number; w: number; h: number }
): AnnotationRect[] {
  const layer = pageElement.querySelector('.cw-reader-text-layer') as HTMLElement | null
  if (!layer) return []
  const needle = searchKey(sourceText)
  if (needle.length < 2) return []
  const spans = Array.from(layer.querySelectorAll<HTMLSpanElement>('span[role="presentation"]'))
  if (spans.length === 0) return []
  const texts = spans.map((span) => span.textContent ?? '')
  // 逐级放宽：精确（去空白/小写）→ 忽略换行连字符 → 忽略全部标点，
  // 避免 PDF 文本层把换行处的连字符/标点与选区文本不一致时定位失败而退回整段矩形。
  let stream = buildNormalizedStream(texts, 0)
  let hits = findStreamHits(stream.key, needle)
  if (hits.length === 0) {
    const looseNeedle = needle.replace(/[\-‐‑‒–—]/g, '')
    if (looseNeedle.length >= 2) {
      stream = buildNormalizedStream(texts, 1)
      hits = findStreamHits(stream.key, looseNeedle)
    }
  }
  if (hits.length === 0) {
    const looseNeedle = needle.replace(/[\p{P}\p{S}\s]/gu, '')
    if (looseNeedle.length >= 2) {
      stream = buildNormalizedStream(texts, 2)
      hits = findStreamHits(stream.key, looseNeedle)
    }
  }
  if (hits.length === 0) return []
  const pageRect = pageElement.getBoundingClientRect()
  if (!(pageRect.width > 0) || !(pageRect.height > 0)) return []
  const rectsForHit = (hit: { start: number; end: number }): AnnotationRect[] => {
    const first = stream.origins[hit.start]
    const last = stream.origins[hit.end - 1]
    if (!first || !last) return []
    const startNode = firstTextNodeIn(spans[first.span])
    const endNode = firstTextNodeIn(spans[last.span])
    if (!startNode || !endNode) return []
    const range = document.createRange()
    try {
      range.setStart(startNode, Math.min(first.offset, startNode.data.length))
      range.setEnd(endNode, Math.min(last.offset + last.length, endNode.data.length))
    } catch {
      return []
    }
    return collectRangesRects(layer, pageElement, [range]).map((rect) => ({
      x: rect.left / pageRect.width,
      y: rect.top / pageRect.height,
      w: rect.width / pageRect.width,
      h: rect.height / pageRect.height
    }))
  }
  if (hits.length === 1) return rectsForHit(hits[0])
  let best: AnnotationRect[] = []
  let bestDistance = Number.POSITIVE_INFINITY
  for (const hit of hits) {
    const rects = rectsForHit(hit)
    if (rects.length === 0) continue
    if (!near) return rects
    const left = Math.min(...rects.map((rect) => rect.x))
    const right = Math.max(...rects.map((rect) => rect.x + rect.w))
    const top = Math.min(...rects.map((rect) => rect.y))
    const bottom = Math.max(...rects.map((rect) => rect.y + rect.h))
    const distance = Math.hypot(
      (left + right) / 2 - (near.x + near.w / 2),
      (top + bottom) / 2 - (near.y + near.h / 2)
    )
    if (distance < bestDistance) {
      bestDistance = distance
      best = rects
    }
  }
  return best
}
// <<< 自证脚本抽取终点：选区高亮

type TextCaretPoint = { node: Text; offset: number }
type PageTextFragment = {
  node: Text
  left: number
  top: number
  right: number
  bottom: number
  length: number
}
type PageTextLine = {
  top: number
  bottom: number
  center: number
  fragments: PageTextFragment[]
}

function isSelectableTextNode(
  node: Node | null,
  textLayer: HTMLElement
): node is Text {
  if (!node || node.nodeType !== Node.TEXT_NODE) return false
  const text = node as Text
  const parent = text.parentElement
  if (!parent || !text.data.trim()) return false
  if (!textLayer.contains(parent)) return false
  if (parent.closest('[data-pdf-space], .endOfContent')) return false
  return !!parent.closest('span')
}

/**
 * 收集当前页文本层的真实视觉行（复用选区行框的分组方式）：
 * 拖动高亮 / 下划线两端手柄时，用它把指针吸附到最近一行与最近的字符位置，
 * 从而支持向上跳行缩短、向下扩展新行以及行内字符级伸缩，而不依赖原始矩形范围。
 */
function collectPageTextLines(textLayer: HTMLElement, pageRect: DOMRect): PageTextLine[] {
  const fragments: PageTextFragment[] = []
  const walker = document.createTreeWalker(textLayer, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current) {
    const node = current as Text
    current = walker.nextNode()
    if (!isSelectableTextNode(node, textLayer)) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const rects = Array.from(range.getClientRects())
    for (const rect of rects) {
      const left = Math.max(pageRect.left, rect.left)
      const right = Math.min(pageRect.right, rect.right)
      const top = Math.max(pageRect.top, rect.top)
      const bottom = Math.min(pageRect.bottom, rect.bottom)
      if (right - left < 0.5 || bottom - top < 0.5) continue
      fragments.push({
        node,
        left,
        top,
        right,
        bottom,
        length: node.data.length
      })
    }
  }
  if (fragments.length === 0) return []
  fragments.sort(
    (a, b) =>
      (a.top + a.bottom) / 2 - (b.top + b.bottom) / 2 || a.left - b.left
  )
  const rawLines: Array<{
    fragments: PageTextFragment[]
    top: number
    bottom: number
  }> = []
  for (const fragment of fragments) {
    const height = fragment.bottom - fragment.top
    let target = rawLines.find((line) => {
      const overlap =
        Math.min(line.bottom, fragment.bottom) - Math.max(line.top, fragment.top)
      return overlap > Math.min(line.bottom - line.top, height) * 0.45
    })
    if (!target) {
      target = { fragments: [], top: fragment.top, bottom: fragment.bottom }
      rawLines.push(target)
    }
    target.fragments.push(fragment)
    target.top = Math.min(target.top, fragment.top)
    target.bottom = Math.max(target.bottom, fragment.bottom)
  }
  return rawLines
    .map((line) => {
      const sorted = line.fragments.slice().sort((a, b) => a.left - b.left)
      return {
        top: line.top,
        bottom: line.bottom,
        center: (line.top + line.bottom) / 2,
        fragments: sorted
      }
    })
    .sort((a, b) => a.center - b.center)
}

/** 解析指针处的文本光标位置：优先浏览器原生命中，偏移到页边/行间时回退到最近文本行。 */
function locateTextCaret(
  textLayer: HTMLElement,
  lines: PageTextLine[],
  pageRect: DOMRect,
  clientX: number,
  clientY: number
): TextCaretPoint | null {
  if (lines.length === 0) return null
  const x = Math.min(pageRect.right - 0.5, Math.max(pageRect.left + 0.5, clientX))
  const y = Math.min(pageRect.bottom - 1, Math.max(pageRect.top + 1, clientY))

  let nearest = lines[0]
  let bestDist = Number.POSITIVE_INFINITY
  for (const line of lines) {
    const dist = Math.abs(y - line.center)
    if (dist < bestDist) {
      bestDist = dist
      nearest = line
    }
  }

  // 命中点在最近行内时，用浏览器原生 caretRangeFromPoint 取得字符级精确偏移。
  // 注意用指针的真实 y（夹紧到最近行内）而不是行中心：页面滚动时行坐标可能变化，
  // 行中心会落到相邻行，导致向上拖拽跳过上一行。
  if (x >= nearest.fragments[0].left - 2 && x <= nearest.fragments[nearest.fragments.length - 1].right + 2) {
    const doc = document as Document & {
      caretRangeFromPoint?: (px: number, py: number) => Range | null
    }
    const caretY = Math.min(nearest.bottom - 0.5, Math.max(nearest.top + 0.5, y))
    const native = doc.caretRangeFromPoint?.(x, caretY)
    if (native && isSelectableTextNode(native.startContainer, textLayer)) {
      const node = native.startContainer as Text
      const nodeRange = document.createRange()
      nodeRange.selectNodeContents(node)
      const nodeRects = Array.from(nodeRange.getClientRects())
      const nodeCenter = nodeRects.length > 0
        ? nodeRects.reduce((sum, rect) => sum + (rect.top + rect.bottom) / 2, 0) / nodeRects.length
        : null
      if (
        nodeCenter !== null &&
        Math.abs(nodeCenter - nearest.center) < Math.max(8, (nearest.bottom - nearest.top) * 0.9)
      ) {
        return {
          node,
          offset: Math.min(node.data.length, Math.max(0, native.startOffset))
        }
      }
    }
  }

  // 回退：在最近一行里按横向位置找对应文本片段与近似字符偏移。
  const fragments = nearest.fragments
  if (x <= fragments[0].left) return { node: fragments[0].node, offset: 0 }
  const last = fragments[fragments.length - 1]
  if (x >= last.right) return { node: last.node, offset: last.length }
  let fragment = fragments[0]
  for (const item of fragments) {
    if (x >= item.left && x <= item.right) {
      fragment = item
      break
    }
    if (item.right < x) fragment = item
  }
  const width = Math.max(0.001, fragment.right - fragment.left)
  const ratio = Math.min(1, Math.max(0, (x - fragment.left) / width))
  return {
    node: fragment.node,
    offset: Math.round(ratio * fragment.length)
  }
}

/** 从批注现有行矩形还原文本层起止锚点（首行左端 / 末行右端）。 */
function findAnnotationTextAnchors(
  textLayer: HTMLElement,
  pageRect: DOMRect,
  rects: AnnotationRect[],
  lines: PageTextLine[]
): { start: TextCaretPoint; end: TextCaretPoint } | null {
  if (rects.length === 0 || lines.length === 0) return null
  const ordered = rects.slice().sort((a, b) => a.y - b.y || a.x - b.x)
  const first = ordered[0]
  const last = ordered[ordered.length - 1]
  const start = locateTextCaret(
    textLayer,
    lines,
    pageRect,
    pageRect.left + first.x * pageRect.width + 0.5,
    pageRect.top + (first.y + first.h / 2) * pageRect.height
  )
  const end = locateTextCaret(
    textLayer,
    lines,
    pageRect,
    pageRect.left + (last.x + last.w) * pageRect.width - 0.5,
    pageRect.top + (last.y + last.h / 2) * pageRect.height
  )
  if (!start || !end) return null
  return { start, end }
}

/** 按归一化矩形从 PDF 文本层还原对应的原文，供高亮拖动 / 缩放后更新引文与译文。 */
function extractTextForRects(pageElement: HTMLElement, rects: AnnotationRect[]): string {
  if (rects.length === 0) return ''
  const textLayer = pageElement.querySelector('.cw-reader-text-layer') as HTMLElement | null
  if (!textLayer || textLayer.childElementCount === 0) return ''
  const pageRect = pageElement.getBoundingClientRect()
  if (!(pageRect.width > 0) || !(pageRect.height > 0)) return ''
  const lines = collectPageTextLines(textLayer, pageRect)
  if (lines.length === 0) return ''
  const ordered = rects.slice().sort((a, b) => a.y - b.y || a.x - b.x)
  const first = ordered[0]
  const last = ordered[rects.length - 1]
  const start = locateTextCaret(
    textLayer,
    lines,
    pageRect,
    pageRect.left + first.x * pageRect.width + 0.5,
    pageRect.top + (first.y + first.h / 2) * pageRect.height
  )
  const end = locateTextCaret(
    textLayer,
    lines,
    pageRect,
    pageRect.left + (last.x + last.w) * pageRect.width - 0.5,
    pageRect.top + (last.y + last.h / 2) * pageRect.height
  )
  if (!start || !end) return ''
  const range = document.createRange()
  try {
    range.setStart(start.node, start.offset)
    range.setEnd(end.node, end.offset)
    const native = range.toString()
    // 与划词翻译同源：剔除夹带的页眉页脚 / 页码，合并断词与折行；引文保持单段空白归一。
    const cleaned = readSelectionText(range, native)
    return (cleaned || native).replace(/\s+/g, ' ').trim()
  } catch {
    return ''
  }
}

type ReaderPageProps = {
  pdf: PdfDocument
  pageNumber: number
  baseWidth: number
  baseHeight: number
  scale: number
  scrollRoot: React.RefObject<HTMLDivElement | null>
  rootMargin?: string
  registerRef: (page: number, el: HTMLDivElement | null) => void
  searchQuery: string
  navIndex: PdfNavigationIndex | null
  flash: boolean
  annotations: ReaderAnnotation[]
  activeAnnotationId: string | null
  textToolActive: boolean
  areaToolActive: boolean
  onCreateArea: (page: number, rect: AnnotationRect) => void
  onAnnotationTransform: (id: string, rects: AnnotationRect[], final: boolean) => void
  referenceHighlight: AnnotationRect[]
  sourcePreview: AnnotationRect[]
  fullWriteActive: boolean
  fullWriteColor: string
  fullWriteEraser: boolean
  fullWriteSelectMode: boolean
  fullStrokes: FreeWriteStroke[]
  locatedFullStrokeId: string | null
  editingTextId: string | null
  selectedFullStrokeIds: string[]
  onFullStrokeCreate: (stroke: FreeWriteStroke) => void
  onFullStrokeErase: (id: string) => void
  onFullStrokeSelect: (ids: string[]) => void
  onTextAnnotationTransform: (
    id: string,
    patch: {
      anchor?: AnnotationAnchor
      rotation?: number
      boxWidth?: number
      boxHeight?: number
      fontScale?: number
    },
    final: boolean
  ) => void
  onTextAnnotationEdit: (id: string) => void
  onTextAnnotationInput: (id: string, text: string) => void
  onTextAnnotationEditEnd: (id: string) => void
  onOpenAnnotationColor: (id: string, anchor: FloatingAnchor) => void
  onOpenAnnotationFont: (id: string, anchor: FloatingAnchor) => void
  onAnnotationDelete: (id: string) => void
  onPageContextMenu: (payload: PageContextMenuPayload) => void
  onPlaceText: (page: number, x: number, y: number, anchor: FloatingAnchor) => void
  onAnnotationActivate: (id: string, anchor: FloatingAnchor) => void
  onJumpToTarget: (page: number, yRatio?: number, referenceNumber?: string) => void
  /** 打开文内外部链接：优先走应用内置浏览器（右侧栏浏览器面板） */
  onOpenExternal: (url: string) => void
}

function ReaderPage({
  pdf,
  pageNumber,
  baseWidth,
  baseHeight,
  scale,
  scrollRoot,
  rootMargin = '2200px 0px',
  registerRef,
  searchQuery,
  navIndex,
  flash,
  annotations,
  activeAnnotationId,
  textToolActive,
  areaToolActive,
  onCreateArea,
  onAnnotationTransform,
  referenceHighlight,
  sourcePreview,
  fullWriteActive,
  fullWriteColor,
  fullWriteEraser,
  fullWriteSelectMode,
  fullStrokes,
  locatedFullStrokeId,
  editingTextId,
  selectedFullStrokeIds,
  onFullStrokeCreate,
  onFullStrokeErase,
  onFullStrokeSelect,
  onTextAnnotationTransform,
  onTextAnnotationEdit,
  onTextAnnotationInput,
  onTextAnnotationEditEnd,
  onOpenAnnotationColor,
  onOpenAnnotationFont,
  onAnnotationDelete,
  onPageContextMenu,
  onPlaceText,
  onAnnotationActivate,
  onJumpToTarget,
  onOpenExternal
}: ReaderPageProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const textRef = useRef<HTMLDivElement>(null)
  const taskRef = useRef<{ cancel: () => void } | null>(null)
  const textLayerRef = useRef<{ cancel?: () => void } | null>(null)
  // 已经渲染完成的（pdf / 页码 / 缩放）组合。上下滚动导致 near 反复切换时，
  // 不再清空画布与文本层重新渲染，避免页面闪白。
  const renderedStateRef = useRef<{ pdf: PdfDocument; pageNumber: number; scale: number } | null>(null)
  const [near, setNear] = useState(pageNumber <= 2)
  const [failed, setFailed] = useState('')
  const [selectionRects, setSelectionRects] = useState<SelectionOverlayRect[]>([])
  const [hotspots, setHotspots] = useState<PdfNavHotspot[]>([])
  const [hoverReference, setHoverReference] = useState<{ text: string; left: number; top: number } | null>(null)
  const [areaDraft, setAreaDraft] = useState<AnnotationRect | null>(null)
  const areaStartRef = useRef<{ x: number; y: number; rect: DOMRect } | null>(null)
  const [fullDraft, setFullDraft] = useState<FreeWriteStroke | null>(null)
  const fullDraftRef = useRef<FreeWriteStroke | null>(null)
  const [fullMarquee, setFullMarquee] = useState<AnnotationRect | null>(null)
  const fullStrokesRef = useRef<FreeWriteStroke[]>(fullStrokes)
  fullStrokesRef.current = fullStrokes
  const selectedFullStrokeIdsRef = useRef<string[]>(selectedFullStrokeIds)
  selectedFullStrokeIdsRef.current = selectedFullStrokeIds
  const navIndexRef = useRef<PdfNavigationIndex | null>(navIndex)
  navIndexRef.current = navIndex
  const renderInputsRef = useRef<{
    rawItems: unknown[]
    viewport: unknown
    annotations: unknown[]
  } | null>(null)

  const updateSelectionOverlay = useCallback(() => {
    const layer = textRef.current
    const page = wrapRef.current
    if (!layer || !page) return
    const next = collectSelectionRects(layer, page)
    setSelectionRects((previous) => (sameSelectionRects(previous, next) ? previous : next))
  }, [])

  // 选区变化、窗口缩放时重算自绘高亮；仅邻近已渲染页面监听，避免整本文档重复计算。
  useEffect(() => {
    if (!near) {
      setSelectionRects((previous) => (previous.length ? [] : previous))
      return
    }
    let frame = 0
    const schedule = () => {
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        updateSelectionOverlay()
      })
    }
    document.addEventListener('selectionchange', schedule)
    window.addEventListener('resize', schedule)
    schedule()
    return () => {
      document.removeEventListener('selectionchange', schedule)
      window.removeEventListener('resize', schedule)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [near, scale, updateSelectionOverlay])

  useEffect(() => {
    const root = scrollRoot.current
    const element = wrapRef.current
    if (!root || !element) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setNear(entry.isIntersecting)
      },
      { root, rootMargin }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [scrollRoot, rootMargin])

  useEffect(() => {
    if (!near) return
    const rendered = renderedStateRef.current
    if (rendered && rendered.pdf === pdf && rendered.pageNumber === pageNumber && rendered.scale === scale) {
      return
    }
    let cancelled = false
    const render = async () => {
      const page = await (pdf as unknown as { getPage: (n: number) => Promise<any> }).getPage(
        pageNumber
      )
      if (cancelled) return
      const canvas = canvasRef.current
      const textContainer = textRef.current
      if (!canvas || !textContainer) return
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const cssViewport = page.getViewport({ scale })
      const renderViewport = page.getViewport({ scale: scale * dpr })
      canvas.width = Math.max(1, Math.floor(renderViewport.width))
      canvas.height = Math.max(1, Math.floor(renderViewport.height))
      const context = canvas.getContext('2d')
      if (!context) return
      const renderTask = page.render({ canvas, canvasContext: context, viewport: renderViewport })
      taskRef.current = renderTask
      try {
        await renderTask.promise
      } catch (error) {
        if (!cancelled && (error as { name?: string })?.name !== 'RenderingCancelledException') {
          setFailed(reportPdfError('render', error, `第 ${pageNumber} 页`))
        }
        return
      }
      if (cancelled) return

      // 文本层：让页面文字可选中、可复制、可搜索（与 PDF.js 相同的 TextLayer 实现）。
      textContainer.replaceChildren()
      textContainer.classList.remove('selecting')
      setSelectionRects((previous) => (previous.length ? [] : previous))
      textContainer.style.setProperty('--total-scale-factor', String(scale))
      textContainer.style.setProperty('--scale-round-x', '1px')
      textContainer.style.setProperty('--scale-round-y', '1px')
      try {
        // 同一份 TextContent 同时用于渲染与 span 宽度校正，避免重复解析。
        const content = await page.getTextContent()
        if (cancelled) return
        const textLayer = new pdfjsLib.TextLayer({
          textContentSource: content,
          container: textContainer,
          viewport: cssViewport
        })
        textLayerRef.current = textLayer
        await textLayer.render()
        if (cancelled) {
          textLayer.cancel?.()
          return
        }
        alignTextLayerGeometry(
          textLayer,
          Array.isArray(content.items) ? (content.items as TextLayerItemLike[]) : [],
          scale
        )
        // 行尾/空白区域选择扩展（与 PDF.js viewer 的 endOfContent 行为一致）。
        const endCap = document.createElement('div')
        endCap.className = 'endOfContent'
        textContainer.append(endCap)
        applySearchHighlight(textContainer, searchQuery)
        updateSelectionOverlay()

        // 链接注解与文本层跳转热区：原生 /Link + 引用角标 / 图表引用 / 参考文献回跳
        let annotations: unknown[] = []
        try {
          if (typeof page.getAnnotations === 'function') {
            const list = await page.getAnnotations({ intent: 'display' })
            annotations = Array.isArray(list) ? list : []
          }
        } catch {
          annotations = []
        }
        if (cancelled) return
        const rawItems = Array.isArray(content.items) ? content.items : []
        renderInputsRef.current = { rawItems, viewport: cssViewport, annotations }
        try {
          const nextHotspots = await computePageHotspots({
            pageNumber,
            pageWidth: baseWidth,
            pageHeight: baseHeight,
            rawItems,
            annotations: annotations as Array<{ subtype?: string; rect?: number[]; url?: string; dest?: unknown }>,
            viewport: cssViewport,
            index: navIndexRef.current,
            resolveDest: (dest) => resolvePdfDestPage(pdf, dest)
          })
          if (!cancelled) setHotspots(nextHotspots)
        } catch {
          if (!cancelled) setHotspots([])
        }
      } catch (error) {
        if (!cancelled && (error as { name?: string })?.name !== 'AbortException') {
          console.warn('[CiteWeave Reader] 文本层渲染失败（不影响页面显示）', error)
        }
      }
      if (!cancelled) renderedStateRef.current = { pdf, pageNumber, scale }
      setFailed('')
    }
    void render()
    return () => {
      cancelled = true
      renderInputsRef.current = null
      try {
        taskRef.current?.cancel()
      } catch {
        /* ignore */
      }
      try {
        textLayerRef.current?.cancel?.()
      } catch {
        /* ignore */
      }
      textLayerRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, scale, pdf, pageNumber])

  // 导航索引在后台构建完成后，使用已缓存的页面文本与注解重新计算热区。
  useEffect(() => {
    if (!near) return
    const inputs = renderInputsRef.current
    if (!inputs) return
    let cancelled = false
    void computePageHotspots({
      pageNumber,
      pageWidth: baseWidth,
      pageHeight: baseHeight,
      rawItems: inputs.rawItems,
      annotations: inputs.annotations as Array<{ subtype?: string; rect?: number[]; url?: string; dest?: unknown }>,
      viewport: inputs.viewport,
      index: navIndex,
      resolveDest: (dest) => resolvePdfDestPage(pdf, dest)
    })
      .then((next) => {
        if (!cancelled) setHotspots(next)
      })
      .catch(() => {
        if (!cancelled) setHotspots([])
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navIndex, near, pageNumber, pdf])

  useEffect(() => {
    applySearchHighlight(textRef.current, searchQuery)
  }, [searchQuery])

  // 链接标蓝层已移除：PDF.js 文本层由 transparent 的文字节点组成，且阅读器以
  // disableFontFace 渲染画布，克隆文字层得到的只是替代字体的可见副本，会与画布上
  // 的真实字形错位叠加成「重影」。链接的视觉提示改由 .cw-reader-link-layer 的悬停高亮承担。

  useEffect(() => {
    const clearSelecting = () => textRef.current?.classList.remove('selecting')
    document.addEventListener('pointerup', clearSelecting)
    document.addEventListener('pointercancel', clearSelecting)
    return () => {
      document.removeEventListener('pointerup', clearSelecting)
      document.removeEventListener('pointercancel', clearSelecting)
    }
  }, [])

  const startAreaDraw = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const page = wrapRef.current
    if (!page) return
    const pageRect = page.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) return
    const clamp = (value: number) => Math.min(1, Math.max(0, value))
    const x0 = clamp((event.clientX - pageRect.left) / pageRect.width)
    const y0 = clamp((event.clientY - pageRect.top) / pageRect.height)
    areaStartRef.current = { x: x0, y: y0, rect: pageRect }
    setAreaDraft({ x: x0, y: y0, w: 0, h: 0 })
    const onMove = (ev: PointerEvent) => {
      const start = areaStartRef.current
      if (!start) return
      const nx = clamp((ev.clientX - start.rect.left) / start.rect.width)
      const ny = clamp((ev.clientY - start.rect.top) / start.rect.height)
      setAreaDraft({
        x: Math.min(start.x, nx),
        y: Math.min(start.y, ny),
        w: Math.abs(nx - start.x),
        h: Math.abs(ny - start.y)
      })
    }
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const start = areaStartRef.current
      areaStartRef.current = null
      setAreaDraft(null)
      if (!start) return
      const nx = clamp((ev.clientX - start.rect.left) / start.rect.width)
      const ny = clamp((ev.clientY - start.rect.top) / start.rect.height)
      const rect = {
        x: Math.min(start.x, nx),
        y: Math.min(start.y, ny),
        w: Math.abs(nx - start.x),
        h: Math.abs(ny - start.y)
      }
      if (rect.w > 0.008 && rect.h > 0.008) onCreateArea(pageNumber, rect)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startFullWrite = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!fullWriteActive) return
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const page = wrapRef.current
    if (!page) return
    const pageRect = page.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) return
    const clamp = (value: number) => Math.min(1, Math.max(0, value))
    const pointAt = (clientX: number, clientY: number): FreeWritePoint => ({
      x: clamp((clientX - pageRect.left) / pageRect.width),
      y: clamp((clientY - pageRect.top) / pageRect.height)
    })

    if (fullWriteEraser) {
      const eraseAt = (clientX: number, clientY: number) => {
        const point = pointAt(clientX, clientY)
        const hit = findFreeWriteStrokeAt(
          fullStrokesRef.current,
          point,
          pageRect.width,
          pageRect.height,
          10
        )
        if (hit) onFullStrokeErase(hit.id)
      }
      eraseAt(event.clientX, event.clientY)
      const onMove = (ev: PointerEvent) => eraseAt(ev.clientX, ev.clientY)
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      return
    }

    // 框选模式（或 Shift + 拖动）：拖出矩形选中与矩形相交的笔迹，右键操作。
    if (fullWriteSelectMode || event.shiftKey) {
      const startPoint = pointAt(event.clientX, event.clientY)
      const startX = event.clientX
      const startY = event.clientY
      const additive = event.shiftKey
      const base = additive ? selectedFullStrokeIdsRef.current.slice() : []
      let latest: AnnotationRect = { x: startPoint.x, y: startPoint.y, w: 0, h: 0 }
      setFullMarquee(latest)
      const onMove = (ev: PointerEvent) => {
        const next = pointAt(ev.clientX, ev.clientY)
        latest = {
          x: Math.min(startPoint.x, next.x),
          y: Math.min(startPoint.y, next.y),
          w: Math.abs(next.x - startPoint.x),
          h: Math.abs(next.y - startPoint.y)
        }
        setFullMarquee(latest)
      }
      const onUp = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        setFullMarquee(null)
        if (Math.abs(ev.clientX - startX) < 4 && Math.abs(ev.clientY - startY) < 4) {
          const hit = findFreeWriteStrokeAt(
            fullStrokesRef.current,
            pointAt(ev.clientX, ev.clientY),
            pageRect.width,
            pageRect.height,
            12
          )
          const next = hit
            ? additive
              ? Array.from(new Set([...base, hit.id]))
              : [hit.id]
            : base
          onFullStrokeSelect(next)
          return
        }
        const hits = fullStrokesRef.current
          .filter((stroke) => fullStrokeInMarquee(stroke, latest))
          .map((stroke) => stroke.id)
        onFullStrokeSelect(
          additive ? Array.from(new Set([...base, ...hits])) : hits
        )
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      return
    }

    // 画笔模式：直接书写，不再点选笔迹（避免误触与红 × 遮挡）。
    onFullStrokeSelect([])
    const stroke: FreeWriteStroke = {
      id: `fw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      page: pageNumber,
      color: fullWriteColor,
      width: 3.2,
      points: [pointAt(event.clientX, event.clientY)]
    }
    fullDraftRef.current = stroke
    setFullDraft(stroke)
    const onMove = (ev: PointerEvent) => {
      const draft = fullDraftRef.current
      if (!draft) return
      const next = pointAt(ev.clientX, ev.clientY)
      const last = draft.points[draft.points.length - 1]
      if (
        last &&
        Math.hypot((next.x - last.x) * pageRect.width, (next.y - last.y) * pageRect.height) < 1.2
      ) {
        return
      }
      draft.points.push(next)
      setFullDraft({ ...draft, points: draft.points.slice() })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const draft = fullDraftRef.current
      fullDraftRef.current = null
      setFullDraft(null)
      if (!draft) return
      const points = draft.points.slice()
      if (points.length === 1) {
        const p = points[0]
        points.push({ x: Math.min(1, p.x + 0.0006), y: Math.min(1, p.y + 0.0006) })
      }
      onFullStrokeCreate({ ...draft, points })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startTextMove = (event: ReactPointerEvent<HTMLDivElement>, annotation: ReaderAnnotation) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if (
      (event.target as HTMLElement | null)?.closest(
        '.cw-reader-annotation-rotate-handle, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger, .cw-reader-annotation-font-trigger, .cw-reader-annotation-handle'
      )
    ) {
      return
    }
    event.stopPropagation()
    const page = wrapRef.current
    if (!page) return
    const pageRect = page.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) return
    const startAnchor = annotation.anchor ?? { x: 0.08, y: 0.08 }
    const startX = event.clientX
    const startY = event.clientY
    let latest: AnnotationAnchor = startAnchor
    const onMove = (ev: PointerEvent) => {
      const x = Math.min(0.97, Math.max(0, startAnchor.x + (ev.clientX - startX) / pageRect.width))
      const y = Math.min(0.96, Math.max(0, startAnchor.y + (ev.clientY - startY) / pageRect.height))
      latest = { x, y }
      onTextAnnotationTransform(annotation.id, { anchor: latest }, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onTextAnnotationTransform(annotation.id, { anchor: latest }, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startTextRotate = (
    event: ReactPointerEvent<HTMLSpanElement>,
    annotation: ReaderAnnotation
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const item = (event.currentTarget as HTMLElement).closest(
      '.cw-reader-annotation-text-item'
    ) as HTMLElement | null
    if (!item) return
    const rect = item.getBoundingClientRect()
    const centerX = rect.left + rect.width / 2
    const centerY = rect.top + rect.height / 2
    const startAngle = Math.atan2(event.clientY - centerY, event.clientX - centerX)
    const startRotation = annotation.rotation ?? 0
    let latest = startRotation
    const onMove = (ev: PointerEvent) => {
      const angle = Math.atan2(ev.clientY - centerY, ev.clientX - centerX)
      const delta = ((angle - startAngle) * 180) / Math.PI
      latest = Math.round((startRotation + delta) * 10) / 10
      onTextAnnotationTransform(annotation.id, { rotation: latest }, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onTextAnnotationTransform(annotation.id, { rotation: latest }, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /** 文本批注缩放（类 WPS 文本框）：只拖动左右控点改变框宽（西侧拖动同时移动锚点），文字自动换行重排，字号不变。 */
  const startTextResize = (
    event: ReactPointerEvent<HTMLSpanElement>,
    annotation: ReaderAnnotation,
    mode: string
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const page = wrapRef.current
    if (!page) return
    const pageRect = page.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) return
    const item = (event.currentTarget as HTMLElement).closest(
      '.cw-reader-annotation-text-item'
    ) as HTMLElement | null
    const box =
      (item?.querySelector(
        '.cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-text-card'
      ) as HTMLElement | null)?.getBoundingClientRect() ?? item?.getBoundingClientRect()
    if (!box || !(box.width > 0)) return
    const startAnchor = annotation.anchor ?? { x: 0.08, y: 0.08 }
    // boxWidth 以 200% 缩放像素存储，转换成当前缩放下的屏幕像素再参与拖动计算
    const startW =
      annotation.boxWidth !== undefined
        ? textAnnotationScaled(annotation.boxWidth, scale)
        : Math.round(box.width)
    const startX = event.clientX
    const MIN_W = Math.max(20, textAnnotationScaled(90, scale))
    let latest: {
      anchor: AnnotationAnchor
      boxWidth: number
    } = {
      anchor: { ...startAnchor },
      boxWidth: textAnnotationStoredSize(startW, scale)
    }
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      let w = startW
      let ax = startAnchor.x
      if (mode.includes('e')) {
        const maxW = Math.max(MIN_W, pageRect.width * (1 - startAnchor.x) - 2)
        w = Math.max(MIN_W, Math.min(maxW, startW + dx))
      }
      if (mode.includes('w')) {
        const maxW = Math.max(MIN_W, startW + startAnchor.x * pageRect.width)
        w = Math.max(MIN_W, Math.min(maxW, startW - dx))
        ax = startAnchor.x + (startW - w) / pageRect.width
      }
      latest = {
        anchor: {
          x: Math.max(0, Math.min(0.98, ax)),
          y: startAnchor.y
        },
        boxWidth: textAnnotationStoredSize(w, scale)
      }
      onTextAnnotationTransform(annotation.id, latest, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onTextAnnotationTransform(annotation.id, latest, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startAnnotationTransform = (
    event: ReactPointerEvent,
    annotation: ReaderAnnotation,
    mode: string
  ) => {
    event.preventDefault()
    event.stopPropagation()
    const page = wrapRef.current
    if (!page || annotation.rects.length === 0) return
    const pageRect = page.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) return
    const startRects = annotation.rects.map((rect) => ({ ...rect }))
    const box = unionAnnotationRects(startRects)
    if (!box) return
    const startX = event.clientX
    const startY = event.clientY
    let latest = startRects
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / pageRect.width
      const dy = (ev.clientY - startY) / pageRect.height
      let next: AnnotationRect[]
      if (mode === 'move') {
        const clampedDx = Math.max(-box.x, Math.min(1 - (box.x + box.w), dx))
        // 高亮 / 下划线按文本行横向调整，不整体上移下移，避免脱离原文行
        const textAnnotation = annotation.kind === 'highlight' || annotation.kind === 'underline'
        const clampedDy = textAnnotation
          ? 0
          : Math.max(-box.y, Math.min(1 - (box.y + box.h), dy))
        next = startRects.map((rect) => ({ ...rect, x: rect.x + clampedDx, y: rect.y + clampedDy }))
      } else {
        let left = box.x
        let top = box.y
        let right = box.x + box.w
        let bottom = box.y + box.h
        if (mode.includes('w')) left = Math.max(0, Math.min(right - 0.01, left + dx))
        if (mode.includes('e')) right = Math.min(1, Math.max(left + 0.01, right + dx))
        if (mode.includes('n')) top = Math.max(0, Math.min(bottom - 0.01, top + dy))
        if (mode.includes('s')) bottom = Math.min(1, Math.max(top + 0.01, bottom + dy))
        const sx = (right - left) / Math.max(0.0001, box.w)
        const sy = (bottom - top) / Math.max(0.0001, box.h)
        next = startRects.map((rect) => ({
          ...rect,
          x: left + (rect.x - box.x) * sx,
          y: top + (rect.y - box.y) * sy,
          w: rect.w * sx,
          h: rect.h * sy
        }))
      }
      latest = next
      onAnnotationTransform(annotation.id, next, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      onAnnotationTransform(annotation.id, latest, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /**
   * 高亮 / 下划线两端加粗手柄：
   * 复用文本选区的行框算法，把起止点锚定在文本层字符上：
   * - 左右拖动：按字符调整当前行的起止位置；
   * - 上下拖动：像原生文本选区一样跨行缩短或向下扩展新行，拖回可恢复；
   * - 文本层不可用时（扫描件）回退到原矩形几何截断。
   */
  const startHighlightResize = (
    event: ReactPointerEvent<HTMLSpanElement>,
    annotation: ReaderAnnotation,
    side: 'start' | 'end'
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const page = wrapRef.current
    if (!page || annotation.rects.length === 0) return
    const pageRect = page.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) return
    const startRects = annotation.rects.map((rect) => ({ ...rect }))
    let latest = startRects
    const textLayer = textRef.current
    let textLines =
      textLayer && textLayer.childElementCount > 0
        ? collectPageTextLines(textLayer, pageRect)
        : []
    let lastPageTop = pageRect.top
    const anchors =
      textLayer && textLines.length > 0
        ? findAnnotationTextAnchors(textLayer, pageRect, startRects, textLines)
        : null

    // 扫描件没有可锚定的文本层时，保持按原矩形行截断的兜底逻辑。
    if (!anchors || !textLayer) {
      const orderedLines = startRects.slice().sort((a, b) => a.y - b.y || a.x - b.x)
      const lineCount = orderedLines.length
      const minWidth = 0.008
      const startX = event.clientX
      const clamp = (value: number, min: number, max: number) =>
        Math.min(max, Math.max(min, value))
      const onMove = (ev: PointerEvent) => {
        const dx = (ev.clientX - startX) / pageRect.width
        const py = clamp((ev.clientY - pageRect.top) / pageRect.height, 0, 1)
        let targetLine = side === 'end' ? lineCount - 1 : 0
        let bestDist = Number.POSITIVE_INFINITY
        for (let i = 0; i < lineCount; i += 1) {
          const line = orderedLines[i]
          const dist = Math.abs(py - (line.y + line.h / 2))
          if (dist < bestDist) {
            bestDist = dist
            targetLine = i
          }
        }
        const next: AnnotationRect[] = []
        if (side === 'end') {
          for (let i = 0; i <= targetLine; i += 1) next.push({ ...orderedLines[i] })
          const base = orderedLines[targetLine]
          const baseRight = base.x + base.w
          const maxRight = targetLine === lineCount - 1 ? 1 : baseRight
          const right = clamp(
            baseRight + dx,
            base.x + minWidth,
            Math.max(base.x + minWidth, maxRight)
          )
          next[targetLine] = { ...base, w: right - base.x }
        } else {
          for (let i = targetLine; i < lineCount; i += 1) next.push({ ...orderedLines[i] })
          const base = orderedLines[targetLine]
          const right = base.x + base.w
          const minLeft = targetLine === 0 ? 0 : base.x
          const x = clamp(
            base.x + dx,
            Math.min(minLeft, right - minWidth),
            right - minWidth
          )
          next[0] = { ...base, x, w: right - x }
        }
        if (!sameAnnotationRects(latest, next)) {
          latest = next
          onAnnotationTransform(annotation.id, next, false)
        }
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        onAnnotationTransform(annotation.id, latest, true)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      return
    }

    const fixedStart = anchors.start
    const fixedEnd = anchors.end
    page.classList.add('is-resizing-highlight')

    const applyPointer = (ev: PointerEvent) => {
      const currentPageRect = page.getBoundingClientRect()
      if (!(currentPageRect.width > 0) || !(currentPageRect.height > 0)) return
      // 向上 / 向下拖到视口边缘时页面可能自动滚动：行坐标会随页面移动，
      // 不及时重算就会「跳过上一行，直接选中上上一行」。
      if (Math.abs(currentPageRect.top - lastPageTop) > 1) {
        lastPageTop = currentPageRect.top
        textLines = textLayer && textLayer.childElementCount > 0
          ? collectPageTextLines(textLayer, currentPageRect)
          : []
      }
      const target = locateTextCaret(
        textLayer,
        textLines,
        currentPageRect,
        ev.clientX,
        ev.clientY
      )
      if (!target) return
      const range = document.createRange()
      try {
        if (side === 'end') {
          range.setStart(fixedStart.node, fixedStart.offset)
          range.setEnd(target.node, target.offset)
        } else {
          range.setStart(target.node, target.offset)
          range.setEnd(fixedEnd.node, fixedEnd.offset)
        }
      } catch {
        return
      }
      if (range.collapsed) return
      const overlay = collectRangesRects(textLayer, page, [range])
      if (overlay.length === 0) return
      const next: AnnotationRect[] = overlay.map((rect) => ({
        x: rect.left / currentPageRect.width,
        y: rect.top / currentPageRect.height,
        w: rect.width / currentPageRect.width,
        h: rect.height / currentPageRect.height
      }))
      if (sameAnnotationRects(latest, next)) return
      latest = next
      onAnnotationTransform(annotation.id, next, false)
    }

    let pendingEvent: PointerEvent | null = null
    let frame = 0
    const flush = () => {
      frame = 0
      if (!pendingEvent) return
      const ev = pendingEvent
      pendingEvent = null
      applyPointer(ev)
    }
    const onMove = (ev: PointerEvent) => {
      pendingEvent = ev
      if (!frame) frame = window.requestAnimationFrame(flush)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (frame) {
        window.cancelAnimationFrame(frame)
        frame = 0
      }
      if (pendingEvent) {
        const ev = pendingEvent
        pendingEvent = null
        applyPointer(ev)
      }
      page.classList.remove('is-resizing-highlight')
      onAnnotationTransform(annotation.id, latest, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const selectedFullStrokes = fullStrokes.filter((stroke) =>
    selectedFullStrokeIds.includes(stroke.id)
  )

  const scaledWidth = Math.max(1, Math.round(baseWidth * scale))
  const scaledHeight = Math.max(1, Math.round(baseHeight * scale))

  return (
    <div
      className={`cw-reader-page ${flash ? 'cw-reader-page-flash' : ''}`}
      ref={(el) => {
        wrapRef.current = el
        registerRef(pageNumber, el)
      }}
      style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
      data-page={pageNumber}
      onClick={(event) => {
        // 点击高亮 / 下划线 / 注释区域（而非文字拖动选择）时选中并打开对应批注弹层。
        if (textToolActive || areaToolActive || fullWriteActive) return
        const target = event.target as HTMLElement | null
        if (
          target?.closest(
            '.cw-reader-annotation-text-card, .cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-marker, .cw-reader-hotspot, .cw-reader-annotation-frame, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger, .cw-reader-fullstroke-frame, .cw-reader-fullstroke-delete'
          )
        ) {
          return
        }
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && selection.toString().trim()) return
        const page = wrapRef.current
        if (!page) return
        const rect = page.getBoundingClientRect()
        if (!(rect.width > 0) || !(rect.height > 0)) return
        const x = (event.clientX - rect.left) / rect.width
        const y = (event.clientY - rect.top) / rect.height
        if (x < 0 || x > 1 || y < 0 || y > 1) return
        const hit = findAnnotationAtPoint(annotations, x, y)
        if (!hit) return
        event.preventDefault()
        event.stopPropagation()
        const left = rect.left + hit.rect.x * rect.width
        const top = rect.top + hit.rect.y * rect.height
        onAnnotationActivate(hit.id, {
          left,
          top,
          right: left + hit.rect.w * rect.width,
          bottom: top + hit.rect.h * rect.height
        })
      }}
      onContextMenu={(event) => {
        const target = event.target as HTMLElement | null
        if (target?.closest('textarea, input, [contenteditable="true"]')) return
        event.preventDefault()
        event.stopPropagation()
        const pageElement = wrapRef.current
        if (!pageElement) return
        const rect = pageElement.getBoundingClientRect()
        if (!(rect.width > 0) || !(rect.height > 0)) return
        const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
        const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
        const point = { x, y }
        const textHost = target?.closest(
          '[data-annotation-kind="text"][data-annotation-id]'
        ) as HTMLElement | null
        if (textHost?.dataset.annotationId) {
          onPageContextMenu({
            x: event.clientX,
            y: event.clientY,
            page: pageNumber,
            point,
            annotationId: textHost.dataset.annotationId
          })
          return
        }
        const markerHost = target?.closest('[data-annotation-id]') as HTMLElement | null
        if (markerHost?.dataset.annotationId) {
          onPageContextMenu({
            x: event.clientX,
            y: event.clientY,
            page: pageNumber,
            point,
            annotationId: markerHost.dataset.annotationId
          })
          return
        }
        const hit = findAnnotationAtPoint(annotations, x, y)
        if (hit) {
          onPageContextMenu({
            x: event.clientX,
            y: event.clientY,
            page: pageNumber,
            point,
            annotationId: hit.id
          })
          return
        }
        if (fullWriteActive) {
          const strokeHit = findFreeWriteStrokeAt(
            fullStrokesRef.current,
            point,
            rect.width,
            rect.height,
            12
          )
          if (strokeHit) {
            const selected = selectedFullStrokeIdsRef.current
            const ids = selected.includes(strokeHit.id) ? selected : [strokeHit.id]
            onFullStrokeSelect(ids)
            onPageContextMenu({
              x: event.clientX,
              y: event.clientY,
              page: pageNumber,
              point,
              strokeId: strokeHit.id,
              strokeIds: ids
            })
            return
          }
          const selectedIds = selectedFullStrokeIdsRef.current
          if (selectedIds.length > 0) {
            const selected = fullStrokesRef.current.filter((stroke) =>
              selectedIds.includes(stroke.id)
            )
            const probe: AnnotationRect = { x, y, w: 0.001, h: 0.001 }
            const hitSelected = selected.some((stroke) =>
              fullStrokeIntersectsRect(stroke, probe)
            )
            if (hitSelected) {
              onPageContextMenu({
                x: event.clientX,
                y: event.clientY,
                page: pageNumber,
                point,
                strokeId: selectedIds[0],
                strokeIds: selectedIds
              })
              return
            }
            onFullStrokeSelect([])
          }
        }
        onPageContextMenu({
          x: event.clientX,
          y: event.clientY,
          page: pageNumber,
          point
        })
      }}
    >
      <canvas ref={canvasRef} className="cw-reader-page-canvas" />
      <div className="cw-reader-annotation-layer">
        {annotations.map((annotation) => {
          const active = annotation.id === activeAnnotationId
          if (annotation.kind === 'text') {
            const anchor = annotation.anchor ?? { x: 0.08, y: 0.08 }
            const body = annotation.text.trim()
            const rotation = annotation.rotation ?? 0
            const editing = editingTextId === annotation.id
            // 文本框宽度与字号都跟随 PDF 缩放（像粘在页面上一样随放大 / 缩小一起变），高度随内容自动生长
            const fontSize = textAnnotationFontSize(annotation, scale)
            const boxW = textAnnotationDisplaySize(annotation.boxWidth, scale)
            const width = boxW ?? textAnnotationScaled(TEXT_ANNOTATION_DEFAULT_WIDTH, scale)
            return (
              <div
                key={annotation.id}
                className={`cw-reader-annotation-text-item ${active ? 'active' : ''} ${
                  editing ? 'is-editing' : ''
                }`}
                data-annotation-id={annotation.id}
                data-annotation-kind="text"
                data-editing={editing ? 'true' : undefined}
                style={{
                  left: `${anchor.x * 100}%`,
                  top: `${anchor.y * 100}%`,
                  transform: rotation ? `rotate(${rotation}deg)` : undefined
                }}
              >
                {editing ? (
                  <TextAnnotationEditor
                    annotation={annotation}
                    scale={scale}
                    onInput={onTextAnnotationInput}
                    onEnd={onTextAnnotationEditEnd}
                    onDelete={onAnnotationDelete}
                    onOpenColor={onOpenAnnotationColor}
                    onOpenFont={onOpenAnnotationFont}
                    onResize={startTextResize}
                    onRotate={startTextRotate}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      className={`cw-reader-annotation-text-card ${active ? 'active' : ''}`}
                      data-annotation-id={annotation.id}
                      data-annotation-kind="text"
                      style={{
                        color: annotation.color,
                        fontSize: `${fontSize}px`,
                        lineHeight: 1.42,
                        width: `${width}px`,
                        maxWidth: 'none'
                      }}
                      title="单击选中，双击原位编辑文本批注"
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onAnnotationActivate(
                          annotation.id,
                          (event.currentTarget as HTMLElement).getBoundingClientRect()
                        )
                      }}
                      onDoubleClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onTextAnnotationEdit(annotation.id)
                      }}
                    >
                      <span
                        className={`cw-reader-annotation-text-body ${body ? '' : 'is-empty'}`}
                        style={{ maxHeight: 'none', height: 'auto', overflow: 'visible' }}
                      >
                        {body || '输入文本'}
                      </span>
                    </button>
                    {active && (
                      <div
                        className="cw-reader-annotation-text-frame"
                        data-text-frame={annotation.id}
                        title="拖动移动文本批注；双击原位编辑"
                        onPointerDown={(event) => startTextMove(event, annotation)}
                        onClick={(event) => event.stopPropagation()}
                        onDoubleClick={(event) => {
                          event.preventDefault()
                          event.stopPropagation()
                          onTextAnnotationEdit(annotation.id)
                        }}
                      >
                        {(['e', 'w'] as const).map((handle) => (
                          <span
                            key={handle}
                            className={`cw-reader-annotation-handle cw-reader-annotation-handle-${handle}`}
                            data-handle={handle}
                            title="拖动调整文本框宽度（文字自动换行）"
                            onPointerDown={(event) => startTextResize(event, annotation, handle)}
                          />
                        ))}
                        <span className="cw-reader-annotation-text-rotate-line" aria-hidden="true" />
                        <span
                          className="cw-reader-annotation-rotate-handle"
                          data-text-rotate={annotation.id}
                          title="拖动旋转文本批注"
                          onPointerDown={(event) => startTextRotate(event, annotation)}
                        />
                        <div className="cw-reader-annotation-frame-controls">
                          <button
                            type="button"
                            className="cw-reader-annotation-font-trigger"
                            data-font-trigger={annotation.id}
                            title="调整整框字号"
                            aria-label="调整整框字号"
                            onMouseDown={(event) => event.preventDefault()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.preventDefault()
                              event.stopPropagation()
                              onOpenAnnotationFont(
                                annotation.id,
                                event.currentTarget.getBoundingClientRect()
                              )
                            }}
                          >
                            <span className="cw-reader-annotation-font-a">A</span>
                            {textFontScaleToSize(annotation.fontScale)}
                          </button>
                          <button
                            type="button"
                            className="cw-reader-annotation-color-trigger"
                            data-color-trigger={annotation.id}
                            style={{ background: annotation.color }}
                            title="更换文本颜色"
                            aria-label="更换文本颜色"
                            onMouseDown={(event) => event.preventDefault()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.preventDefault()
                              event.stopPropagation()
                              onOpenAnnotationColor(
                                annotation.id,
                                event.currentTarget.getBoundingClientRect()
                              )
                            }}
                          />
                          <button
                            type="button"
                            className="cw-reader-annotation-delete"
                            data-annotation-delete={annotation.id}
                            title="删除文本批注"
                            aria-label="删除文本批注"
                            onMouseDown={(event) => event.preventDefault()}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => {
                              event.preventDefault()
                              event.stopPropagation()
                              onAnnotationDelete(annotation.id)
                            }}
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )
          }

          const rects =
            annotation.kind === 'highlight' || annotation.kind === 'note'
              ? normalizeContinuousRects(annotation.rects, baseWidth / Math.max(1, baseHeight))
              : annotation.rects
          const first = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)[0]
          const showMarker =
            !!first &&
            (annotation.kind === 'note' ||
              annotation.kind === 'area' ||
              annotation.comment.trim().length > 0)
          const tint = hexToRgba(
            annotation.color,
            annotation.kind === 'note'
              ? 0.14
              : annotation.kind === 'area'
                ? active
                  ? 0.18
                  : 0.11
                : active
                  ? 0.42
                  : 0.34
          )
          const frameBox = active ? unionAnnotationRects(rects) : null
          const orderedRects = [...rects].sort((a, b) => a.y - b.y || a.x - b.x)
          const endFirst = orderedRects[0]
          const endLast = orderedRects[orderedRects.length - 1]
          const useEndHandles = annotation.kind === 'highlight' || annotation.kind === 'underline'
          return (
            <div key={annotation.id} className="cw-reader-annotation-item">
              {rects.map((rect, index) =>
                annotation.kind === 'underline' ? (
                  <div
                    key={index}
                    className={`cw-reader-annotation-underline ${active ? 'active' : ''}`}
                    style={{
                      left: `${rect.x * 100}%`,
                      top: `${rect.y * 100}%`,
                      width: `${rect.w * 100}%`,
                      height: `${rect.h * 100}%`,
                      ['--cw-underline-color' as string]: annotation.color
                    }}
                  />
                ) : (
                  <div
                    key={index}
                    className={`cw-reader-annotation-shape cw-reader-annotation-shape-${annotation.kind} ${
                      active ? 'active' : ''
                    }`}
                    style={{
                      left: `${rect.x * 100}%`,
                      top:
                        annotation.kind === 'highlight' || annotation.kind === 'note'
                          ? `${rect.y * 100}%`
                          : `calc(${rect.y * 100}% + 0.8px)`,
                      width: `${rect.w * 100}%`,
                      height:
                        annotation.kind === 'highlight' || annotation.kind === 'note'
                          ? `${rect.h * 100}%`
                          : `max(2px, calc(${rect.h * 100}% - 1.6px))`,
                      ['--cw-anno-tint' as string]: tint,
                      ...(annotation.kind === 'area'
                        ? { borderColor: annotation.color }
                        : {})
                    }}
                  />
                )
              )}
              {showMarker && first && (
                <button
                  type="button"
                  className={`cw-reader-annotation-marker ${active ? 'active' : ''}`}
                  data-annotation-id={annotation.id}
                  data-annotation-kind={annotation.kind}
                  style={{
                    left: `${Math.min(0.975, first.x + first.w) * 100}%`,
                    top: `${first.y * 100}%`,
                    background: annotation.color
                  }}
                  title={`查看 / 编辑${annotationKindLabel(annotation.kind)}批注`}
                  aria-label={`查看 / 编辑${annotationKindLabel(annotation.kind)}批注`}
                  onPointerDown={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                  }}
                  onClick={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                    onAnnotationActivate(annotation.id, {
                      left: rect.left,
                      top: rect.top,
                      right: rect.right,
                      bottom: rect.bottom
                    })
                  }}
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true">
                    <path
                      d="M5.5 4.5h13a1.8 1.8 0 0 1 1.8 1.8v7.4a1.8 1.8 0 0 1-1.8 1.8h-6.3l-3.9 3a.5.5 0 0 1-.8-.4v-2.6H5.5a1.8 1.8 0 0 1-1.8-1.8V6.3a1.8 1.8 0 0 1 1.8-1.8z"
                      fill="rgba(255,255,255,0.95)"
                    />
                    <circle cx="9" cy="10" r="1.05" fill="currentColor" opacity="0.55" />
                    <circle cx="12" cy="10" r="1.05" fill="currentColor" opacity="0.55" />
                    <circle cx="15" cy="10" r="1.05" fill="currentColor" opacity="0.55" />
                  </svg>
                </button>
              )}
              {frameBox && (
                <div
                  className={`cw-reader-annotation-frame ${
                    useEndHandles ? 'is-highlight-frame' : ''
                  }`}
                  data-annotation-frame={annotation.id}
                  data-frame-kind={annotation.kind}
                  style={{
                    left: `${frameBox.x * 100}%`,
                    top: `${frameBox.y * 100}%`,
                    width: `${frameBox.w * 100}%`,
                    height: `${frameBox.h * 100}%`
                  }}
                  title="左右拖动调整高亮位置"
                  onPointerDown={(event) => {
                    if (
                      (event.target as HTMLElement | null)?.closest(
                        '.cw-reader-annotation-handle, .cw-reader-annotation-end, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger'
                      )
                    ) {
                      return
                    }
                    // 多个高亮 / 下划线重叠时，点击落在另一个批注上直接切换选中，便于自由切换。
                    const pageElement = wrapRef.current
                    if (pageElement) {
                      const pageBounds = pageElement.getBoundingClientRect()
                      if (pageBounds.width > 0 && pageBounds.height > 0) {
                        const px = (event.clientX - pageBounds.left) / pageBounds.width
                        const py = (event.clientY - pageBounds.top) / pageBounds.height
                        const other = findAnnotationAtPoint(
                          annotations.filter((item) => item.id !== annotation.id),
                          px,
                          py,
                          0.006
                        )
                        if (other) {
                          event.preventDefault()
                          event.stopPropagation()
                          const left = pageBounds.left + other.rect.x * pageBounds.width
                          const top = pageBounds.top + other.rect.y * pageBounds.height
                          onAnnotationActivate(other.id, {
                            left,
                            top,
                            right: left + other.rect.w * pageBounds.width,
                            bottom: top + other.rect.h * pageBounds.height
                          })
                          return
                        }
                      }
                    }
                    startAnnotationTransform(event, annotation, 'move')
                  }}
                  onClick={(event) => event.stopPropagation()}
                >
                  {useEndHandles && endFirst && endLast ? (
                    <>
                      <span
                        className="cw-reader-annotation-end cw-reader-annotation-end-start"
                        data-highlight-end="start"
                        title="拖动调整起点：左右改字符，上下跨行"
                        style={{
                          left: `${((endFirst.x - frameBox.x) / Math.max(0.0001, frameBox.w)) * 100}%`,
                          top: `${((endFirst.y - frameBox.y) / Math.max(0.0001, frameBox.h)) * 100}%`,
                          height: `${(endFirst.h / Math.max(0.0001, frameBox.h)) * 100}%`
                        }}
                        onPointerDown={(event) => startHighlightResize(event, annotation, 'start')}
                        onClick={(event) => event.stopPropagation()}
                      />
                      <span
                        className="cw-reader-annotation-end cw-reader-annotation-end-end"
                        data-highlight-end="end"
                        title="拖动调整终点：左右改字符，上下跨行"
                        style={{
                          left: `${
                            ((endLast.x + endLast.w - frameBox.x) /
                              Math.max(0.0001, frameBox.w)) *
                            100
                          }%`,
                          top: `${((endLast.y - frameBox.y) / Math.max(0.0001, frameBox.h)) * 100}%`,
                          height: `${(endLast.h / Math.max(0.0001, frameBox.h)) * 100}%`
                        }}
                        onPointerDown={(event) => startHighlightResize(event, annotation, 'end')}
                        onClick={(event) => event.stopPropagation()}
                      />
                    </>
                  ) : (
                    (['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const).map((handle) => (
                      <span
                        key={handle}
                        className={`cw-reader-annotation-handle cw-reader-annotation-handle-${handle}`}
                        data-handle={handle}
                        onPointerDown={(event) =>
                          startAnnotationTransform(event, annotation, handle)
                        }
                      />
                    ))
                  )}
                  <div className="cw-reader-annotation-frame-controls">
                    <button
                      type="button"
                      className="cw-reader-annotation-color-trigger"
                      data-color-trigger={annotation.id}
                      style={{ background: annotation.color }}
                      title={`更换${annotationKindLabel(annotation.kind)}颜色`}
                      aria-label={`更换${annotationKindLabel(annotation.kind)}颜色`}
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onOpenAnnotationColor(
                          annotation.id,
                          event.currentTarget.getBoundingClientRect()
                        )
                      }}
                    />
                    <button
                      type="button"
                      className="cw-reader-annotation-delete"
                      data-annotation-delete={annotation.id}
                      title={`删除${annotationKindLabel(annotation.kind)}批注`}
                      aria-label={`删除${annotationKindLabel(annotation.kind)}批注`}
                      onMouseDown={(event) => event.preventDefault()}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        onAnnotationDelete(annotation.id)
                      }}
                    >
                      ×
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })}
      </div>
      {referenceHighlight.length > 0 && (
        <div className="cw-reader-reference-highlight-layer" aria-hidden="true">
          {referenceHighlight.map((rect, index) => (
            <div
              key={index}
              className="cw-reader-reference-highlight"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`
              }}
            />
          ))}
        </div>
      )}
      {sourcePreview.length > 0 && (
        <div className="cw-reader-source-preview-layer" aria-hidden="true">
          {sourcePreview.map((rect, index) => (
            <div
              key={index}
              className="cw-reader-source-preview"
              style={{
                left: `${rect.x * 100}%`,
                top: `${rect.y * 100}%`,
                width: `${rect.w * 100}%`,
                height: `${rect.h * 100}%`
              }}
            />
          ))}
        </div>
      )}
      <div className="cw-reader-selection-layer" aria-hidden="true">
        {selectionRects.map((rect) => (
          <div
            key={`${rect.left}:${rect.top}:${rect.width}:${rect.height}`}
            className="cw-reader-selection-rect"
            style={{
              left: `${rect.left}px`,
              top: `${rect.top}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`
            }}
          />
        ))}
      </div>
      <div
        ref={textRef}
        className="textLayer cw-reader-text-layer"
        onPointerDown={() => textRef.current?.classList.add('selecting')}
      />
      <div className="cw-reader-link-layer" aria-label="PDF 内链与引用跳转">
        {hotspots.map((hotspot) => (
          <button
            key={hotspot.id}
            type="button"
            className={`cw-reader-hotspot cw-reader-hotspot-${hotspot.kind}`}
            style={{
              left: `${hotspot.left}px`,
              top: `${hotspot.top}px`,
              width: `${hotspot.width}px`,
              height: `${hotspot.height}px`
            }}
            title={hotspot.label}
            aria-label={hotspot.label}
            onMouseEnter={(event) => {
              if (!hotspot.referenceText) return
              const rect = event.currentTarget.getBoundingClientRect()
              setHoverReference({
                text: hotspot.referenceText,
                left: Math.max(8, Math.min(window.innerWidth - 372, rect.left)),
                top: Math.max(8, Math.min(window.innerHeight - 170, rect.bottom + 8))
              })
            }}
            onMouseLeave={() => setHoverReference(null)}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setHoverReference(null)
              const externalUrl = normalizeExternalUrl(hotspot.url)
              if (externalUrl) {
                // 优先在应用内置浏览器（右侧栏浏览器）打开；只有没有内置浏览器入口时才交给系统浏览器
                onOpenExternal(externalUrl)
                return
              }
              if (hotspot.targetPage) {
                onJumpToTarget(hotspot.targetPage, hotspot.targetYRatio, hotspot.referenceNumber)
              }
            }}
          />
        ))}
      </div>
      {fullWriteActive && (
        <svg
          className={`cw-reader-pdf-write-layer ${fullWriteEraser ? 'is-eraser' : ''}`}
          data-fullwrite-layer={pageNumber}
          viewBox="0 0 1 1"
          preserveAspectRatio="none"
          onPointerDown={startFullWrite}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          {fullStrokes.map((stroke) => {
            const d = normalizedStrokePath(stroke.points)
            const located = stroke.id === locatedFullStrokeId
            return (
              <g key={stroke.id} data-fullwrite-stroke={stroke.id}>
                {located && (
                  <path
                    className="cw-reader-pdf-write-locate"
                    d={d}
                    strokeWidth={stroke.width + 8}
                  />
                )}
                <path
                  className="cw-reader-pdf-write-stroke"
                  d={d}
                  stroke={stroke.color}
                  strokeWidth={stroke.width}
                />
              </g>
            )
          })}
          {selectedFullStrokes.map((stroke) => (
            <path
              key={`selected-${stroke.id}`}
              className="cw-reader-pdf-write-selected"
              d={normalizedStrokePath(stroke.points)}
              strokeWidth={stroke.width + 7}
            />
          ))}
          {fullDraft && (
            <path
              className="cw-reader-pdf-write-stroke"
              d={normalizedStrokePath(fullDraft.points)}
              stroke={fullDraft.color}
              strokeWidth={fullDraft.width}
            />
          )}
          {fullMarquee && (
            <rect
              className="cw-reader-fullstroke-marquee"
              x={fullMarquee.x}
              y={fullMarquee.y}
              width={fullMarquee.w}
              height={fullMarquee.h}
            />
          )}
        </svg>
      )}
      {fullWriteActive &&
        selectedFullStrokes.map((stroke) => {
          const box = freeStrokeBounds(stroke.points)
          if (!box) return null
          return (
            <div
              key={`frame-${stroke.id}`}
              className="cw-reader-fullstroke-frame"
              data-fullstroke-frame={stroke.id}
              style={{
                left: `${box.x * 100}%`,
                top: `${box.y * 100}%`,
                width: `${box.w * 100}%`,
                height: `${box.h * 100}%`
              }}
            />
          )
        })}
      {areaToolActive && (
        <div
          className="cw-reader-area-tool-layer"
          title="拖动框选区域并添加评论"
          onPointerDown={startAreaDraw}
          onClick={(event) => {
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          {areaDraft && areaDraft.w > 0 && areaDraft.h > 0 && (
            <div
              className="cw-reader-area-draft"
              style={{
                left: `${areaDraft.x * 100}%`,
                top: `${areaDraft.y * 100}%`,
                width: `${areaDraft.w * 100}%`,
                height: `${areaDraft.h * 100}%`
              }}
            />
          )}
        </div>
      )}
      {textToolActive && (
        <div
          className="cw-reader-text-tool-layer"
          title="点击页面任意位置放置文本批注"
          onPointerDown={(event) => {
            event.preventDefault()
            event.stopPropagation()
            const pageElement = wrapRef.current
            if (!pageElement) return
            const rect = pageElement.getBoundingClientRect()
            if (!(rect.width > 0) || !(rect.height > 0)) return
            const x = Math.min(0.94, Math.max(0.02, (event.clientX - rect.left) / rect.width))
            const y = Math.min(0.94, Math.max(0.02, (event.clientY - rect.top) / rect.height))
            onPlaceText(pageNumber, x, y, {
              left: event.clientX,
              top: event.clientY,
              right: event.clientX,
              bottom: event.clientY
            })
          }}
        />
      )}
      {failed && <div className="cw-reader-page-error">{failed}</div>}
      {hoverReference && (
        <div
          className="cw-reader-reference-hover-card"
          role="tooltip"
          style={{ left: hoverReference.left, top: hoverReference.top }}
        >
          {hoverReference.text}
        </div>
      )}
    </div>
  )
}

export default function PdfReader({
  recordId,
  fileName,
  file,
  initialPage: initialPageProp,
  initialStats,
  onDelta,
  onClose,
  rightTool = 'detail',
  rightSidebarOpen = true,
  showLinkImport = false,
  showLinkReader = false,
  showLauncher = false,
  onRightToolChange,
  onOpenPlugins,
  onNavigate,
  browserPendingUrl = '',
  browserNavToken = 0,
  detailWidth = 460,
  onDetailWidthChange,
  detailPanel,
  aiPaper,
  onOpenSettings,
  onOpenNotesFullscreen,
  docKey,
  tabs = [],
  activeTabKey = '',
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
  onGoLibrary,
  loadTabPages,
  savedTranslations = [],
  onTranslatedPdfSaved,
  onImportLiterature
}: PdfReaderProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrollRef2 = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const pageRefs = useRef(new Map<number, HTMLDivElement>())
  const pdfRef = useRef<PdfDocument | null>(null)
  const sessionRef = useRef<ReadingSession | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [dims, setDims] = useState<PageDim[]>([])
  const [scale, setScale] = useState(1.3)
  const [fitMode, setFitMode] = useState<'width' | 'page' | 'custom'>('width')
  const [scaleSecondary, setScaleSecondary] = useState(1.3)
  /** 浮动弹层缩放系数：跟随主栏 PDF 缩放。 */
  const popupScale = readerPopupScale(scale)
  const [fitModeSecondary, setFitModeSecondary] = useState<'width' | 'page' | 'custom'>('width')
  // 阅读统计（initialStats）会在 App 每次结算阅读时长时产生新对象引用；
  // 只在挂载 / 重载文档时读取初始页码，不能让它成为 loadDocument 的依赖，
  // 否则每次计时结算 / 翻页 flush 都会销毁并重建 PDF，导致页面反复闪烁。
  const initialStatsRef = useRef(initialStats)
  const [page, setPage] = useState(Math.max(1, initialPageProp || initialStatsRef.current?.lastReadPage || 1))
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [reloadToken, setReloadToken] = useState(0)
  const [paused, setPaused] = useState(false)
  const [timingStarted, setTimingStarted] = useState(false)
  const [outline, setOutline] = useState<ReadingSegment[]>([])
  const [navIndex, setNavIndex] = useState<PdfNavigationIndex | null>(null)
  const [flashPage, setFlashPage] = useState<number | null>(null)
  const flashTimerRef = useRef<number | null>(null)
  const [leftOpen, setLeftOpen] = useState(() => localStorage.getItem(READER_LEFT_OPEN_KEY) !== '0')
  const [leftTool, setLeftTool] = useState<ReaderLeftTool>(readLeftTool)
  /** 思维导图专属框（Ctrl/⌘+Shift+M 唤出） */
  const [mindMapModalOpen, setMindMapModalOpen] = useState(false)
  const [leftWidth, setLeftWidth] = useState(readLeftWidth)
  const leftResizeRef = useRef<{ x: number; width: number } | null>(null)
  // 沉浸阅读：隐藏标签栏、工具栏与两侧栏，Enter 进入，Esc / 悬浮按钮退出。
  const [immersive, setImmersive] = useState(false)
  // 双栏阅读：同一文献两个独立滚动视图，中间分隔条可拖动调节、点击切换方向。
  const [splitMode, setSplitMode] = useState<SplitMode>('none')
  const [splitRatio, setSplitRatio] = useState(0.5)
  const splitResizeRef = useRef<{ start: number; ratio: number; moved: boolean } | null>(null)
  const splitDragMovedRef = useRef(false)
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<SearchHit[]>([])
  const [searchIndex, setSearchIndex] = useState(-1)
  const [searching, setSearching] = useState(false)
  const pageRef = useRef(Math.max(1, initialPageProp || initialStatsRef.current?.lastReadPage || 1))
  const onDeltaRef = useRef(onDelta)
  onDeltaRef.current = onDelta
  const textCacheRef = useRef<Promise<string[]> | null>(null)
  // AI助手使用的逐页原文缓存（与搜索用的归一化缓存分开）
  const aiTextCacheRef = useRef<Promise<string[]> | null>(null)
  const [selectedText, setSelectedText] = useState('')
  const annotationKey = docKey || recordId
  const sourceAttachmentId = (docKey ?? '').includes(':')
    ? (docKey ?? '').split(':')[1] || undefined
    : undefined
  /** 专业术语集（内置插件 builtin.terminology）：术语列表、生效状态与划词预填草稿。 */
  const [terms, setTerms] = useState<TermEntry[]>([])
  const [termStatus, setTermStatus] = useState<TerminologyStatus>({
    enabled: true,
    pluginEnabled: true,
    mode: 'compare',
    annotate: true,
    signature: '',
    count: 0
  })
  const [termDraft, setTermDraft] = useState<TermDraft | null>(null)
  // 划词翻译（含自动翻译定时器）回调里需要拿到最新术语集与使用方式，用 ref 避免闭包读到旧值。
  const termsRef = useRef<TermEntry[]>(terms)
  termsRef.current = terms
  const termStatusRef = useRef<TerminologyStatus>(termStatus)
  termStatusRef.current = termStatus
  // 查找当前文献 + 目标语言已保存的译文附件；旧记录没有元信息时按文件名约定兜底。
  const loadCachedTranslation = useCallback(
    async (target: ReaderTranslationTarget) => {
      if (!savedTranslations.length) return null
      const base = fileName.replace(/\.pdf$/i, '').trim() || 'document'
      const legacyName = `${base}_双语对照.pdf`
      const monoName = `${base}_译文.pdf`
      const candidates = savedTranslations
        .filter((item) => {
          if (item.kind && item.kind !== 'translation') return false
          if ((item.engineVersion ?? 1) < SAVED_TRANSLATION_ENGINE_VERSION) return false
          // 术语集变化后旧译文自动失效（没有术语时签名为空，旧附件照常复用）。
          if ((item.glossarySignature ?? '') !== termStatus.signature) return false
          const itemTarget = item.target ?? 'zh'
          if (itemTarget !== target) return false
          if (item.sourceAttachmentId && sourceAttachmentId) {
            return item.sourceAttachmentId === sourceAttachmentId
          }
          if (item.sourceFileName) return item.sourceFileName === fileName
          return (
            item.fileName === legacyName ||
            item.fileName === monoName ||
            item.fileName.endsWith('_双语对照.pdf') ||
            item.fileName.endsWith('_译文.pdf')
          )
        })
        .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
      let monoBytes: Uint8Array | undefined
      let dualBytes: Uint8Array | undefined
      let pickedName = ''
      for (const item of candidates) {
        try {
          const raw = await window.api.readAttachment({ path: item.path })
          const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBufferLike)
          if (bytes.byteLength === 0) continue
          const isMono =
            item.variant === 'mono' ||
            (!item.variant && /_译文\.pdf$/i.test(item.fileName))
          if (isMono) {
            if (!monoBytes) monoBytes = bytes
          } else if (!dualBytes) {
            dualBytes = bytes
            pickedName = item.fileName
          }
          if (monoBytes && dualBytes) break
        } catch (error) {
          console.warn('[CiteWeave Reader] 读取已保存译文失败', error)
        }
      }
      if (!monoBytes && !dualBytes) return null
      return { bytes: dualBytes ?? monoBytes!, ...(monoBytes ? { mono: monoBytes } : {}), name: pickedName || `${base}_译文.pdf` }
    },
    [savedTranslations, sourceAttachmentId, fileName, termStatus.signature]
  )
  const [annotations, setAnnotations] = useState<ReaderAnnotation[]>(() =>
    loadReaderAnnotations(annotationKey)
  )
  const annotationsRef = useRef(annotations)
  annotationsRef.current = annotations
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null)
  // 当前选中的批注颜色；空串表示未显式选色（回环取消选中，创建时回落默认色）
  const [annotationColor, setAnnotationColor] = useState('')
  const [annotationPopup, setAnnotationPopup] = useState<AnnotationPopupState | null>(null)
  const [editingTextId, setEditingTextId] = useState<string | null>(null)
  const [annotationColorPop, setAnnotationColorPop] = useState<{
    id: string
    left: number
    top: number
  } | null>(null)
  const [textFontPop, setTextFontPop] = useState<{
    id: string
    left: number
    top: number
  } | null>(null)
  const [contextMenu, setContextMenu] = useState<ReaderContextMenuState | null>(null)
  const [annotationClipboard, setAnnotationClipboard] =
    useState<AnnotationClipboardPayload | null>(null)
  const annotationClipboardRef = useRef<AnnotationClipboardPayload | null>(null)
  annotationClipboardRef.current = annotationClipboard
  const [selectedFullStrokeIds, setSelectedFullStrokeIds] = useState<string[]>([])
  const selectedFullStrokeIdsRef = useRef<string[]>(selectedFullStrokeIds)
  selectedFullStrokeIdsRef.current = selectedFullStrokeIds
  const [panningPane, setPanningPane] = useState<'primary' | 'secondary' | null>(null)
  const [spacePanHeld, setSpacePanHeld] = useState(false)
  const spacePanHeldRef = useRef(false)
  const [modifierPanHeld, setModifierPanHeld] = useState(false)
  const suppressClickRef = useRef(false)
  const [selectionInfo, setSelectionInfo] = useState<SelectionInfo | null>(null)
  const selectionInfoRef = useRef<SelectionInfo | null>(null)
  const [selectionPopupOpen, setSelectionPopupOpen] = useState(false)
  const [selectionTranslation, setSelectionTranslation] = useState<SelectionTranslationState | null>(
    null
  )
  /** selectionchange 回调需要读取当前翻译浮层内容，这里用 ref 同步最新状态。 */
  const selectionTranslationRef = useRef<SelectionTranslationState | null>(null)
  selectionTranslationRef.current = selectionTranslation
  /** 划词翻译浮框尺寸：可拖动右下角自由调节宽高，并记住上次设置。 */
  const [translationBox, setTranslationBox] = useState<TranslationPopupBox>(() =>
    loadTranslationPopupBox()
  )
  /** 翻译弹层实际渲染高度：操作按钮紧贴弹层下沿 / 上沿，不再按 maxHeight 留出大片空白。 */
  const translationPopupRef = useRef<HTMLDivElement | null>(null)
  const [translationPopupHeight, setTranslationPopupHeight] = useState(0)
  useLayoutEffect(() => {
    if (!selectionTranslation) {
      setTranslationPopupHeight(0)
      return
    }
    const element = translationPopupRef.current
    if (!element) return
    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().height)
      setTranslationPopupHeight((previous) => (previous === next ? previous : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [
    selectionTranslation?.text,
    selectionTranslation?.status,
    selectionTranslation?.termMode,
    selectionTranslation?.left,
    selectionTranslation?.top,
    selectionTranslation?.translatedText,
    translationBox.width,
    translationBox.height,
    popupScale
  ])
  /** 顶栏「自由写」下拉：收纳 PDF 直写与悬浮白板。 */
  const [writeMenuOpen, setWriteMenuOpen] = useState(false)
  /** 划词 / 截图「问 AI」浮框：与翻译弹层互相独立，先输入、提交后原地展开答案。 */
  const [quickAsk, setQuickAsk] = useState<{
    token: number
    phase: 'input' | 'answer'
    left: number
    top: number
    quote: string
    page?: number
    rects?: AnnotationRect[]
    images: QuickAskImage[]
    requestId?: number
  } | null>(null)
  const [quickAskUpdate, setQuickAskUpdate] = useState<QuickAskUpdate | null>(null)
  const quickAskSeqRef = useRef(0)
  /** 截图问 AI：armed 显示剪刀悬浮按钮；overlay 为已抓到的窗口画面（仅内存，不落盘）。 */
  const [shotArmed, setShotArmed] = useState(false)
  const [shotAnchor, setShotAnchor] = useState({ x: 24, y: 120 })
  const [shotOverlay, setShotOverlay] = useState<string | null>(null)
  const [shotBusy, setShotBusy] = useState(false)
  const [shotNotice, setShotNotice] = useState('')
  const shotNoticeTimerRef = useRef<number | null>(null)
  const [textToolActive, setTextToolActive] = useState(false)
  const [areaToolActive, setAreaToolActive] = useState(false)
  const [fullWriteActive, setFullWriteActive] = useState(false)
  const [whiteboardOpen, setWhiteboardOpen] = useState(false)
  const [fullWriteColor, setFullWriteColor] = useState(FREE_WRITE_COLORS[0])
  const [fullWriteEraser, setFullWriteEraser] = useState(false)
  const [fullWriteSelectMode, setFullWriteSelectMode] = useState(false)
  const [pdfWriteBarPos, setPdfWriteBarPos] = useState<{ left: number; top: number } | null>(null)
  const [pdfWriteBarDragging, setPdfWriteBarDragging] = useState(false)
  const pdfWriteBarRef = useRef<HTMLDivElement | null>(null)
  const [fullStrokes, setFullStrokes] = useState<FreeWriteStroke[]>(
    () => loadFreeWrite(annotationKey).full
  )
  const [fullLocate, setFullLocate] = useState<{ page: number; id: string; index: number } | null>(
    null
  )
  const [fullWriteNotice, setFullWriteNotice] = useState('')
  const [timerClosed, setTimerClosed] = useState(false)
  const timerOffRef = useRef(false)
  const [highlightedReference, setHighlightedReference] = useState<{
    page: number
    number: string
  } | null>(null)
  const referenceFlashTimerRef = useRef<number | null>(null)
  const [translateOpen, setTranslateOpen] = useState(false)
  const [translatedMonoBytes, setTranslatedMonoBytes] = useState<Uint8Array | null>(null)
  const [translatedDualBytes, setTranslatedDualBytes] = useState<Uint8Array | null>(null)
  const [showTranslated, setShowTranslated] = useState(false)
  /** 译文视图：false 仅显示译文 PDF，true 显示原文 + 译文左右对照的 PDF。 */
  const [bilingualComparison, setBilingualComparison] = useState(false)
  const translatedPdfBytes = useMemo(
    () =>
      bilingualComparison
        ? translatedDualBytes ?? translatedMonoBytes
        : translatedMonoBytes ?? translatedDualBytes,
    [bilingualComparison, translatedMonoBytes, translatedDualBytes]
  )
  const [bilingualFallbackActive, setBilingualFallbackActive] = useState(false)
  /** 逐段对照（内置回退）模式下的视图：原文 / 仅译文 / 双语对照。 */
  const [fallbackView, setFallbackView] = useState<'original' | 'mono' | 'bilingual'>('bilingual')
  const [translateTarget, setTranslateTarget] = useState<ReaderTranslationTarget>('zh')
  /** 当前文献已保存的译文附件（取最新一份），用于顶栏「原文 / 译文」切换与免重复翻译。 */
  const savedTranslationCandidate = useMemo(() => {
    if (!savedTranslations.length) return null
    const base = fileName.replace(/\.pdf$/i, '').trim() || 'document'
    const legacyName = `${base}_双语对照.pdf`
    const matching = savedTranslations
      .filter((item) => {
        if (item.kind && item.kind !== 'translation') return false
        if ((item.engineVersion ?? 1) < SAVED_TRANSLATION_ENGINE_VERSION) return false
        if ((item.glossarySignature ?? '') !== termStatus.signature) return false
        if (item.sourceAttachmentId && sourceAttachmentId) {
          return item.sourceAttachmentId === sourceAttachmentId
        }
        if (item.sourceFileName) return item.sourceFileName === fileName
        return (
          item.fileName === legacyName ||
          item.fileName.endsWith('_双语对照.pdf') ||
          item.fileName.endsWith('_译文.pdf')
        )
      })
      .sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0))
    return matching[0] ?? null
  }, [savedTranslations, sourceAttachmentId, fileName, termStatus.signature])
  const switchToTranslatedView = useCallback(async (bilingual: boolean) => {
    textCacheRef.current = null
    aiTextCacheRef.current = null
    setBilingualComparison(bilingual)
    if (translatedMonoBytes || translatedDualBytes) {
      setShowTranslated(true)
      return
    }
    const candidate = savedTranslationCandidate
    if (!candidate) return
    const loaded = await loadCachedTranslation(candidate.target ?? 'zh')
    if (!loaded) return
    setTranslatedDualBytes(loaded.bytes)
    setTranslatedMonoBytes(loaded.mono ?? null)
    setShowTranslated(true)
  }, [translatedMonoBytes, translatedDualBytes, savedTranslationCandidate, loadCachedTranslation])

  const hasTranslatedPdf = Boolean(translatedPdfBytes || savedTranslationCandidate)
  const fallbackBilingualActive = translateOpen && bilingualFallbackActive
  /** 全文翻译完成后（不论 pdf2zh 成片还是内置逐段对照）顶栏都显示「原文 / 译文 / 双语对照」。 */
  const showTranslatedSwitch = hasTranslatedPdf || fallbackBilingualActive
  const activeReaderView: 'original' | 'mono' | 'bilingual' = fallbackBilingualActive
    ? fallbackView
    : !showTranslated
      ? 'original'
      : bilingualComparison
        ? 'bilingual'
        : 'mono'
  const selectReaderView = (view: 'original' | 'mono' | 'bilingual'): void => {
    if (fallbackBilingualActive) setFallbackView(view)
    if (view === 'original') {
      if (showTranslated) {
        setShowTranslated(false)
        textCacheRef.current = null
        aiTextCacheRef.current = null
      }
      return
    }
    if (hasTranslatedPdf) void switchToTranslatedView(view === 'bilingual')
  }

  // 读取术语集与生效状态；插件设置 / 术语变化后由 refreshTermStatus 刷新签名。
  useEffect(() => {
    let cancelled = false
    void Promise.all([window.api.terminologyList(), window.api.terminologyStatus()])
      .then(([list, status]) => {
        if (cancelled) return
        setTerms(list)
        setTermStatus(status)
      })
      .catch((error) => console.warn('[CiteWeave Reader] 读取术语集失败', error))
    return () => {
      cancelled = true
    }
  }, [])

  const saveTermList = useCallback(async (next: TermEntry[]) => {
    const result = await window.api.terminologySave(next)
    if (!result.ok) throw new Error(result.error || '保存术语集失败')
    setTerms(result.terms)
    try {
      setTermStatus(await window.api.terminologyStatus())
    } catch {
      /* 状态刷新失败不影响术语已保存 */
    }
  }, [])

  const addTerm = useCallback(
    async (input: { source: string; target: string }) => {
      const source = input.source.replace(/\s+/g, ' ').trim()
      const target = input.target.replace(/\s+/g, ' ').trim()
      if (!source || !target) return
      const now = Date.now()
      const existing = terms.find((term) => term.source.toLowerCase() === source.toLowerCase())
      const entry: TermEntry = existing
        ? { ...existing, source, target, updatedAt: now }
        : {
            id: `term-${now}-${Math.random().toString(36).slice(2, 7)}`,
            source,
            target,
            createdAt: now,
            updatedAt: now
          }
      await saveTermList(existing ? terms.map((term) => (term.id === existing.id ? entry : term)) : [...terms, entry])
    },
    [terms, saveTermList]
  )

  const removeTerm = useCallback(
    async (id: string) => {
      await saveTermList(terms.filter((term) => term.id !== id))
    },
    [terms, saveTermList]
  )

  /** 术语面板三个按钮：切换「仅术语译文 / 术语对照 / 仅收藏」，写入插件设置并刷新签名。 */
  const setTerminologyMode = useCallback(async (mode: TerminologyMode) => {
    await window.api.builtinSaveSettings('builtin.terminology', { mode })
    const nextStatus = await window.api.terminologyStatus()
    setTermStatus(nextStatus)
    setSelectionTranslation((previous) => (previous ? null : previous))
  }, [])

  /** 划词工具条「收藏术语」：中文预填到规范译名、英文预填到原文术语，并打开左侧术语栏。 */
  const collectTermFromSelection = () => {
    const text = (selectionInfo?.text || selectedText || '').replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!text) return
    const hasCjk = /[\u4e00-\u9fff]/.test(text)
    setTermDraft({
      source: hasCjk ? '' : text,
      target: hasCjk ? text : '',
      nonce: Date.now()
    })
    setLeftTool('terms')
    setLeftOpen(true)
    setSelectionPopupOpen(false)
  }

  /** 划词翻译弹层「收藏为术语」：把原文与译文成对预填进术语表单。 */
  const collectTermFromTranslation = (sourceText: string, translatedText: string) => {
    const src = sourceText.replace(/\s+/g, ' ').trim().slice(0, 200)
    const tgt = translatedText.replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!src && !tgt) return
    const sourceIsCjk = /[\u4e00-\u9fff]/.test(src)
    setTermDraft({
      source: sourceIsCjk ? tgt : src,
      target: sourceIsCjk ? src : tgt,
      nonce: Date.now()
    })
    setLeftTool('terms')
    setLeftOpen(true)
  }

  const autoTranslateTimerRef = useRef<number | null>(null)
  const searchGeneration = useRef(0)
  const fitModeRef = useRef(fitMode)
  fitModeRef.current = fitMode
  const dimsRef = useRef<PageDim[]>([])
  dimsRef.current = dims
  const bilingualOpenRef = useRef(false)
  bilingualOpenRef.current = translateOpen && bilingualFallbackActive

  const closeAnnotationPopup = useCallback(() => {
    setAnnotationPopup(null)
    setActiveAnnotationId(null)
  }, [])

  const fullStrokesRef = useRef(fullStrokes)
  fullStrokesRef.current = fullStrokes

  const updateFullStrokes = useCallback(
    (updater: (list: FreeWriteStroke[]) => FreeWriteStroke[]) => {
      const next = updater(fullStrokesRef.current)
      fullStrokesRef.current = next
      setFullStrokes(next)
      saveFreeWritePart(annotationKey, 'full', next)
    },
    [annotationKey]
  )

  const handleFullStrokeCreate = useCallback(
    (stroke: FreeWriteStroke) => {
      updateFullStrokes((list) => [...list, stroke])
      setFullLocate(null)
      setFullWriteNotice('')
    },
    [updateFullStrokes]
  )

  const handleFullStrokeErase = useCallback(
    (id: string) => {
      updateFullStrokes((list) => list.filter((item) => item.id !== id))
      setFullLocate(null)
      setSelectedFullStrokeIds((previous) => previous.filter((item) => item !== id))
      setContextMenu((previous) =>
        previous && previous.kind === 'stroke' && previous.strokeIds.includes(id)
          ? null
          : previous
      )
    },
    [updateFullStrokes]
  )

  const handleFullStrokeEraseIds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return
      const target = new Set(ids)
      updateFullStrokes((list) => list.filter((item) => !target.has(item.id)))
      setFullLocate(null)
      setSelectedFullStrokeIds((previous) => previous.filter((item) => !target.has(item)))
      setContextMenu((previous) =>
        previous &&
        previous.kind === 'stroke' &&
        previous.strokeIds.some((item) => target.has(item))
          ? null
          : previous
      )
    },
    [updateFullStrokes]
  )

  // 白板侧「写入 PDF」或跨区域同步后，PDF 阅读器即时刷新 full 笔迹。
  useEffect(() => {
    const onChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string; part?: string }>).detail
      if (!detail || detail.docKey !== annotationKey) return
      if (detail.part !== 'full' && detail.part !== 'all') return
      const loaded = loadFreeWrite(annotationKey).full ?? []
      if (JSON.stringify(loaded) === JSON.stringify(fullStrokesRef.current)) return
      fullStrokesRef.current = loaded
      setFullStrokes(loaded)
      setSelectedFullStrokeIds((previous) =>
        previous.filter((id) => loaded.some((stroke) => stroke.id === id))
      )
    }
    window.addEventListener(FREE_WRITE_CHANGE_EVENT, onChanged)
    return () => window.removeEventListener(FREE_WRITE_CHANGE_EVENT, onChanged)
  }, [annotationKey])

  const fullStrokesByPage = useMemo(() => {
    const map = new Map<number, FreeWriteStroke[]>()
    for (const stroke of fullStrokes) {
      const page = stroke.page ?? 1
      const list = map.get(page)
      if (list) list.push(stroke)
      else map.set(page, [stroke])
    }
    return map
  }, [fullStrokes])

  const exitFullWrite = useCallback(() => {
    setFullWriteActive(false)
    setFullWriteEraser(false)
    setFullWriteSelectMode(false)
    setFullLocate(null)
    setFullWriteNotice('')
    setSelectedFullStrokeIds([])
    setContextMenu((previous) => (previous?.kind === 'stroke' ? null : previous))
  }, [])

  const enterPdfWrite = useCallback(() => {
    setWhiteboardOpen(false)
    setFullWriteActive(true)
    setFullWriteEraser(false)
    setFullWriteSelectMode(false)
    setPdfWriteBarPos(null)
    setFullLocate(null)
    setFullWriteNotice('')
    setSelectedFullStrokeIds([])
    setAnnotationColorPop(null)
    setContextMenu(null)
    setTextToolActive(false)
    setAreaToolActive(false)
    setSelectionPopupOpen(false)
    setSelectionTranslation(null)
    closeAnnotationPopup()
  }, [closeAnnotationPopup])

  const openWhiteboard = useCallback(() => {
    setFullWriteActive(false)
    setFullWriteEraser(false)
    setFullWriteSelectMode(false)
    setFullLocate(null)
    setFullWriteNotice('')
    setSelectedFullStrokeIds([])
    setAnnotationColorPop(null)
    setContextMenu(null)
    setWhiteboardOpen(true)
    setTextToolActive(false)
    setAreaToolActive(false)
    setSelectionPopupOpen(false)
    setSelectionTranslation(null)
    closeAnnotationPopup()
  }, [closeAnnotationPopup])

  // 顶栏「自由写」下拉：点击菜单外区域收起。
  useEffect(() => {
    if (!writeMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.cw-reader-freewrite-wrap')) setWriteMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [writeMenuOpen])

  /** 拖动划词翻译浮框右下角：自由调节宽度与高度（按当前弹层缩放换算），松手后记住尺寸。 */
  const startTranslationResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const ps = popupScale || 1
    const startX = event.clientX
    const startY = event.clientY
    const startBox = translationBox
    let latest = startBox
    const onMove = (ev: PointerEvent) => {
      const vw = typeof window === 'undefined' ? 1280 : window.innerWidth
      const vh = typeof window === 'undefined' ? 800 : window.innerHeight
      const maxW = Math.max(220, (vw - 16) / ps)
      const maxH = Math.max(120, (vh - 24) / ps)
      latest = clampTranslationPopupBox({
        width: Math.min(maxW, startBox.width + (ev.clientX - startX) / ps),
        height: Math.min(maxH, startBox.height + (ev.clientY - startY) / ps)
      })
      setTranslationBox(latest)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      try {
        window.localStorage.setItem(TRANSLATION_POPUP_BOX_KEY, JSON.stringify(latest))
      } catch {
        /* 忽略存储失败 */
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // 颜色弹出层 / 字号菜单 / 右键菜单：点击外部或滚动时收起。
  useEffect(() => {
    if (!annotationColorPop && !contextMenu && !textFontPop) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (
        annotationColorPop &&
        !target.closest('.cw-reader-annotation-color-pop, .cw-reader-annotation-color-trigger')
      ) {
        setAnnotationColorPop(null)
      }
      if (
        textFontPop &&
        !target.closest('.cw-reader-annotation-font-pop, .cw-reader-annotation-font-trigger')
      ) {
        setTextFontPop(null)
      }
      if (contextMenu && !target.closest('.cw-reader-context-menu')) {
        setContextMenu(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [annotationColorPop, contextMenu, textFontPop])

  // 点击批注弹层以外的任意空白区域：收起批注弹层并取消选中高亮 / 下划线 / 区域。
  const quickAskInputOpen = quickAsk?.phase === 'input'
  useEffect(() => {
    if (!annotationPopup && !selectionTranslation && !selectionPopupOpen && !quickAskInputOpen)
      return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (annotationPopup) {
        if (
          !target.closest(
            '.cw-reader-annotation-popup, .cw-reader-annotation-frame, .cw-reader-annotation-text-frame, .cw-reader-annotation-text-item, .cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-handle, .cw-reader-annotation-end, .cw-reader-annotation-rotate-handle, .cw-reader-annotation-marker, .cw-reader-annotation-text-card, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger, .cw-reader-fullstroke-frame, .cw-reader-fullstroke-delete'
          )
        ) {
          closeAnnotationPopup()
        }
      }
      if (
        selectionTranslation &&
        !target.closest('.cw-reader-translation-popup, .cw-reader-selection-toolbar')
      ) {
        setSelectionTranslation(null)
      }
      if (
        selectionPopupOpen &&
        !target.closest('.cw-reader-selection-toolbar, .cw-reader-translation-popup')
      ) {
        setSelectionPopupOpen(false)
      }
      // 输入态点击别处即收起；答案浮框保持到用户手动关闭 / Esc
      if (quickAskInputOpen && !target.closest('.cw-reader-quickask')) {
        setQuickAsk(null)
        setQuickAskUpdate(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [annotationPopup, selectionTranslation, selectionPopupOpen, quickAskInputOpen, closeAnnotationPopup])

  // 跳转引用后目标参考文献条目的整条高亮（多行引文覆盖全部续行）。
  useEffect(() => {
    if (!highlightedReference) return
    const timer = window.setTimeout(() => setHighlightedReference(null), 2600)
    return () => window.clearTimeout(timer)
  }, [highlightedReference])

  const referenceHighlightRects = useMemo<AnnotationRect[]>(() => {
    if (!highlightedReference || !navIndex) return []
    const entry = (navIndex.referenceEntriesByPage.get(highlightedReference.page) ?? []).find(
      (item) => item.number === highlightedReference.number
    )
    const dim = dims[highlightedReference.page - 1]
    if (!entry || !dim || !(dim.width > 0) || !(dim.height > 0)) return []
    const boxes = entry.boxes && entry.boxes.length > 0 ? entry.boxes : [entry.box]
    // entry.boxes 使用 PDF 坐标系（原点在左下角），页面批注使用左上角原点，
    // 这里需要做一次纵向翻转，否则跳转高亮会出现在页面底部。
    return boxes.map((box) => ({
      x: box.left / dim.width,
      y: Math.max(0, Math.min(0.999, (dim.height - box.top - box.height) / dim.height)),
      w: box.width / dim.width,
      h: box.height / dim.height
    }))
  }, [highlightedReference, navIndex, dims])

  const computeFit = useCallback((
    mode: 'width' | 'page',
    dimensions: PageDim[],
    root: HTMLDivElement | null = scrollRef.current
  ): number => {
    const first = dimensions[0]
    if (!root || !first) return 1.3
    if (mode === 'width') {
      // 对照模式：原文页 + 译文页并排，按两页宽度计算「适合宽度」
      const pages = bilingualOpenRef.current ? 2 : 1
      const gap = bilingualOpenRef.current ? 14 : 0
      const available = Math.max(320, root.clientWidth - 56 - gap)
      return clampScale(available / (first.width * pages))
    }
    const availableHeight = Math.max(320, root.clientHeight - 40)
    const pages = bilingualOpenRef.current ? 2 : 1
    const gap = bilingualOpenRef.current ? 14 : 0
    const availableWidth = Math.max(320, root.clientWidth - 56 - gap)
    return clampScale(
      Math.min(availableHeight / first.height, availableWidth / (first.width * pages))
    )
  }, [])

  const clearAutoTranslateTimer = useCallback(() => {
    if (autoTranslateTimerRef.current !== null) {
      window.clearTimeout(autoTranslateTimerRef.current)
      autoTranslateTimerRef.current = null
    }
  }, [])

  const registerRef = useCallback((pageNumber: number, element: HTMLDivElement | null) => {
    if (element) pageRefs.current.set(pageNumber, element)
    else pageRefs.current.delete(pageNumber)
  }, [])

  // 第二栏只负责独立滚动与渲染，不参与页码/搜索定位，避免覆盖主栏的 pageRefs。
  const registerSecondaryRef = useCallback((_pageNumber: number, _element: HTMLDivElement | null) => {
    // no-op
  }, [])

  const cycleSplit = useCallback(() => {
    setSplitMode((current) => (current === 'none' ? 'lr' : current === 'lr' ? 'tb' : 'none'))
  }, [])

  const flipSplit = useCallback(() => {
    setSplitMode((current) => (current === 'lr' ? 'tb' : 'lr'))
  }, [])

  useEffect(() => {
    if (splitMode === 'none') return
    const primary = scrollRef.current
    const secondary = scrollRef2.current
    if (primary && secondary) secondary.scrollTo({ top: primary.scrollTop, behavior: 'auto' })
  }, [splitMode])

  // 切换文献时载入对应批注（正常情况 PdfReader 会按文献重新挂载，这里兜底）
  useEffect(() => {
    const loaded = loadReaderAnnotations(annotationKey)
    annotationsRef.current = loaded
    setAnnotations(loaded)
    setAnnotationPopup(null)
    setActiveAnnotationId(null)
    clearAutoTranslateTimer()
    selectionInfoRef.current = null
    setSelectionInfo(null)
    setSelectionPopupOpen(false)
    setSelectionTranslation(null)
  }, [annotationKey, clearAutoTranslateTimer])

  useEffect(() => () => clearAutoTranslateTimer(), [clearAutoTranslateTimer])

  // ---------- 选中文字翻译（手动 + 选中英文自动；结果按术语集使用方式展示） ----------
  const startSelectionTranslation = (info: SelectionInfo, auto: boolean) => {
    const target = resolveSelectionTarget(info.text)
    const ps = popupScale
    const position = placeTranslationPopup(info.anchor, 344 * ps, 220 * ps, ps)
    if (!auto) setSelectionPopupOpen(false)
    closeAnnotationPopup()
    const status = termStatusRef.current
    const mode = status.mode
    // 选中的是全文对照译文页的文字：直接展示映射到的原文，无需再请求翻译服务。
    if (info.bilingual) {
      setSelectionTranslation({
        text: info.text,
        target,
        status: 'done',
        translatedText: info.bilingual.sourceText || info.text,
        source: '原文对照',
        error: '',
        auto,
        page: info.page,
        rects: info.rects,
        ...position,
        termMode: mode,
        matchedTerms: [],
        termsApplied: false,
        termsMissing: 0
      })
      return
    }
    // 选中的是划词翻译浮框里的中文译文：工具条点「翻译」时直接展示对应的英文原文，不再请求翻译服务。
    if (info.fromTranslation) {
      setSelectionTranslation({
        text: info.text,
        target,
        status: 'done',
        translatedText: info.fromTranslation.sourceText || info.text,
        source: '原文对照',
        error: '',
        auto,
        page: info.page,
        rects: info.rects,
        ...position,
        termMode: mode,
        matchedTerms: [],
        termsApplied: false,
        termsMissing: 0
      })
      return
    }
    // 插件关闭或「仅收藏」模式不把术语交给翻译；仅术语译文 / 术语对照才套用术语表。
    const activeTerms = status.enabled && mode !== 'collect-only' ? termsRef.current : []
    setSelectionTranslation({
      text: info.text,
      target,
      status: 'translating',
      translatedText: '',
      source: '',
      error: '',
      auto,
      page: info.page,
      rects: info.rects,
      ...position,
      termMode: mode,
      matchedTerms: [],
      termsApplied: false,
      termsMissing: 0
    })
    void translateSelectionWithTerminology(info.text, target, { mode, terms: activeTerms })
      .then((outcome) => {
        setSelectionTranslation((previous) =>
          previous && previous.text === info.text
            ? {
                ...previous,
                status: 'done',
                translatedText: outcome.translatedText,
                source: outcome.source,
                error: '',
                termMode: outcome.mode,
                ...(outcome.termText !== undefined ? { termText: outcome.termText } : {}),
                ...(outcome.plainText !== undefined ? { plainText: outcome.plainText } : {}),
                matchedTerms: outcome.matchedTerms,
                termsApplied: outcome.termsApplied,
                termsMissing: outcome.termsMissing
              }
            : previous
        )
      })
      .catch((error) => {
        setSelectionTranslation((previous) =>
          previous && previous.text === info.text
            ? {
                ...previous,
                status: 'error',
                error: describeTranslationError(error)
              }
            : previous
        )
      })
  }

  // 跟踪 PDF 文本层内的选区：供 AI助手「解释/翻译选中文字」、选区批注工具条与选中翻译使用
  const updateSelectedText = useCallback(() => {
    const reset = () => {
      clearAutoTranslateTimer()
      setSelectedText((previous) => (previous ? '' : previous))
      if (selectionInfoRef.current) {
        selectionInfoRef.current = null
        setSelectionInfo(null)
      }
      setSelectionPopupOpen(false)
    }
    const selection = window.getSelection()
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      reset()
      return
    }
    const anchor = selection.anchorNode
    const element = anchor
      ? anchor.nodeType === Node.ELEMENT_NODE
        ? (anchor as Element)
        : anchor.parentElement
      : null
    const layer = element?.closest('.cw-reader-text-layer') as HTMLElement | null
    const pageElement = element?.closest('.cw-reader-page') as HTMLElement | null
    const bilingualPage = element?.closest('.cw-reader-bilingual-page') as HTMLElement | null
    const translationPopup = element?.closest('.cw-reader-translation-popup') as HTMLElement | null
    if (translationPopup && (!layer || !pageElement)) {
      // 在划词翻译浮框的译文正文里选中中文：映射回 PDF 页上对应的英文句子并定位，
      // 工具条提供高亮 / 下划线 / 注释 / 翻译 / AI 助手；创建批注时引文写英文、译文自带这段中文。
      const translation = selectionTranslationRef.current
      const resultEl = element?.closest('.cw-reader-translation-result') as HTMLElement | null
      if (!translation || translation.status !== 'done' || !resultEl) {
        reset()
        return
      }
      const range = selection.getRangeAt(0)
      if (
        range.collapsed ||
        !resultEl.contains(range.startContainer) ||
        !resultEl.contains(range.endContainer)
      ) {
        reset()
        return
      }
      const selectedChinese = selection.toString().replace(/\s+/g, ' ').trim()
      if (!selectedChinese) {
        reset()
        return
      }
      const rangeRect = range.getBoundingClientRect()
      if (!(rangeRect.width > 0) || !(rangeRect.height > 0)) {
        reset()
        return
      }
      const displayText = resultEl.textContent ?? translation.translatedText
      const startOffset = textOffsetWithin(resultEl, range.startContainer, range.startOffset)
      const endOffset = textOffsetWithin(resultEl, range.endContainer, range.endOffset)
      if (endOffset <= startOffset) {
        reset()
        return
      }
      const sourceText =
        mapTranslatedTextRangeToSource(
          translation.text,
          displayText,
          startOffset,
          endOffset
        ) || translation.text
      const sourcePage = pageRefs.current.get(translation.page) ?? null
      const located = sourcePage
        ? locateSourceTextRects(sourcePage, sourceText, translation.rects[0])
        : []
      const rects =
        located.length > 0
          ? located
          : approximateSourceRects(translation.rects, translation.text, sourceText)
      if (rects.length === 0) {
        reset()
        return
      }
      const popupInfo: SelectionInfo = {
        page: translation.page,
        text: selectedChinese.slice(0, 8000),
        rects,
        anchor: {
          left: rangeRect.left,
          top: rangeRect.top,
          right: rangeRect.right,
          bottom: rangeRect.bottom
        },
        fromTranslation: {
          sourceText,
          translatedText: selectedChinese.slice(0, 4000),
          target: translation.target,
          source: translation.source || '翻译服务'
        }
      }
      setSelectedText(popupInfo.text)
      selectionInfoRef.current = popupInfo
      setSelectionInfo(popupInfo)
      setSelectionPopupOpen(true)
      setAnnotationPopup((previous) => (previous ? null : previous))
      setActiveAnnotationId((previous) => (previous ? null : previous))
      clearAutoTranslateTimer()
      return
    }
    if (bilingualPage && (!layer || !pageElement)) {
      // 在全文对照译文页里选中译文：映射回原文页的英文片段与位置，同时支持高亮 / 下划线 / 注释。
      const rawBilingualText = selection.toString().replace(/\s+/g, ' ').trim()
      if (!rawBilingualText) {
        reset()
        return
      }
      const bilingualPageNumber =
        Number(bilingualPage.dataset.bilingualPage) || pageRef.current || 1
      const bilingualState = getBilingualState(bilingualStateKey(annotationKey, translateTarget))
      const blocksById = new Map(
        (bilingualState?.blocksByPage[bilingualPageNumber] ?? []).map((block) => [block.id, block])
      )
      const picked = readBilingualSelection(selection, bilingualPage, blocksById)
      if (!picked) {
        reset()
        return
      }
      const originalPage = pageRefs.current.get(bilingualPageNumber) ?? null
      const rects: AnnotationRect[] = []
      for (const part of picked.parts) {
        const mapped = originalPage
          ? locateSourceTextRects(originalPage, part.sourceText, {
              x: part.block.x,
              y: part.block.y,
              w: part.block.w,
              h: part.block.h
            })
          : []
        if (mapped.length > 0) rects.push(...mapped)
        else
          rects.push({
            x: part.block.x,
            y: part.block.y,
            w: part.block.w,
            h: part.block.h
          })
      }
      if (rects.length === 0) {
        reset()
        return
      }
      const bilingualRange = selection.getRangeAt(0)
      const bilingualRangeRect = bilingualRange.getBoundingClientRect()
      if (!(bilingualRangeRect.width > 0) || !(bilingualRangeRect.height > 0)) {
        reset()
        return
      }
      const bilingualText = rawBilingualText.slice(0, 8000)
      const sourceText =
        picked.parts
          .map((part) => part.sourceText)
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim() || bilingualText
      // 译文页选区自身的归一化矩形（相对译文页），用于在译文页精确叠加高亮 / 下划线。
      const bilingualPageRect = bilingualPage.getBoundingClientRect()
      const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
      const translatedRects: AnnotationRect[] = []
      if (bilingualPageRect.width > 0 && bilingualPageRect.height > 0) {
        const rawTranslated = collectSelectionRects(bilingualPage, bilingualPage)
        for (const box of rawTranslated) {
          translatedRects.push({
            x: clamp01(box.left / bilingualPageRect.width),
            y: clamp01(box.top / bilingualPageRect.height),
            w: clamp01(box.width / bilingualPageRect.width),
            h: clamp01(box.height / bilingualPageRect.height)
          })
        }
        if (translatedRects.length === 0) {
          translatedRects.push({
            x: clamp01((bilingualRangeRect.left - bilingualPageRect.left) / bilingualPageRect.width),
            y: clamp01((bilingualRangeRect.top - bilingualPageRect.top) / bilingualPageRect.height),
            w: clamp01(bilingualRangeRect.width / bilingualPageRect.width),
            h: clamp01(bilingualRangeRect.height / bilingualPageRect.height)
          })
        }
      }
      const bilingualInfo: SelectionInfo = {
        page: bilingualPageNumber,
        text: bilingualText,
        rects,
        anchor: {
          left: bilingualRangeRect.left,
          top: bilingualRangeRect.top,
          right: bilingualRangeRect.right,
          bottom: bilingualRangeRect.bottom
        },
        bilingual: {
          sourceText,
          sourceRects: rects,
          translatedRects,
          translatedText: bilingualText,
          target: translateTarget
        }
      }
      setSelectedText(bilingualText)
      selectionInfoRef.current = bilingualInfo
      setSelectionInfo(bilingualInfo)
      setSelectionPopupOpen(true)
      setAnnotationPopup((previous) => (previous ? null : previous))
      setActiveAnnotationId((previous) => (previous ? null : previous))
      setSelectionTranslation((previous) => (previous ? null : previous))
      clearAutoTranslateTimer()
      return
    }
    if (!layer || !pageElement) {
      reset()
      return
    }
    const rawText = selection
      .toString()
      .replace(/[ \t]+\n/g, '\n')
      .trim()
    if (!rawText) {
      reset()
      return
    }
    // 选区文本交给 readSelectionText 重建：页脚/页码不夹进正文，断词与折行合并；
    // 划词翻译的原文、AI 选区与批注引文都取这一份干净文本。
    const range = selection.getRangeAt(0)
    const text = readSelectionText(range, rawText).slice(0, 8000)
    setSelectedText((previous) => (previous === text ? previous : text))

    const pageRect = pageElement.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) {
      reset()
      return
    }
    const rawRects = collectSelectionRects(layer, pageElement)
    const rects: AnnotationRect[] = rawRects.map((rect) => ({
      x: rect.left / pageRect.width,
      y: rect.top / pageRect.height,
      w: rect.width / pageRect.width,
      h: rect.height / pageRect.height
    }))
    const rangeRect = range.getBoundingClientRect()
    if (rects.length === 0) {
      if (!(rangeRect.width > 0) || !(rangeRect.height > 0)) {
        reset()
        return
      }
      rects.push({
        x: (rangeRect.left - pageRect.left) / pageRect.width,
        y: (rangeRect.top - pageRect.top) / pageRect.height,
        w: rangeRect.width / pageRect.width,
        h: rangeRect.height / pageRect.height
      })
    }
    let anchorRect: FloatingAnchor = {
      left: rangeRect.left,
      top: rangeRect.top,
      right: rangeRect.right,
      bottom: rangeRect.bottom
    }
    if (!(rangeRect.width > 0) || !(rangeRect.height > 0)) {
      const left = pageRect.left + Math.min(...rawRects.map((rect) => rect.left))
      const top = pageRect.top + Math.min(...rawRects.map((rect) => rect.top))
      const right = pageRect.left + Math.max(...rawRects.map((rect) => rect.left + rect.width))
      const bottom = pageRect.top + Math.max(...rawRects.map((rect) => rect.top + rect.height))
      anchorRect = { left, top, right, bottom }
    }
    const info: SelectionInfo = {
      page: Number(pageElement.dataset.page) || pageRef.current || 1,
      text,
      rects,
      anchor: anchorRect
    }
    selectionInfoRef.current = info
    setSelectionInfo(info)
    setSelectionPopupOpen(true)
    // 重新选择文字时收起之前的批注编辑 / 翻译弹层，避免多个浮层叠在选区旁
    setAnnotationPopup((previous) => (previous ? null : previous))
    setActiveAnnotationId((previous) => (previous ? null : previous))
    setSelectionTranslation((previous) => (previous ? null : previous))

    // 选中英文（非中文为主）时自动翻译：停顿片刻确认选区完成后再请求，
    // 期间若用户点击批注工具条会取消计时，避免打断高亮 / 下划线等操作。
    clearAutoTranslateTimer()
    const settings = loadTranslationSettings()
    const latinLetters = (text.match(/[A-Za-z]/g) ?? []).length
    if (
      settings.autoTranslateEnglish &&
      latinLetters >= 3 &&
      !looksMostlyChinese(text) &&
      text.length <= 2000
    ) {
      const selected = text
      autoTranslateTimerRef.current = window.setTimeout(() => {
        autoTranslateTimerRef.current = null
        const current = selectionInfoRef.current
        const liveSelection = window.getSelection()
        if (!current || current.text !== selected || !liveSelection || liveSelection.isCollapsed) {
          return
        }
        if (looksMostlyChinese(current.text)) return
        startSelectionTranslation(current, true)
      }, 380)
    }
  }, [annotationKey, clearAutoTranslateTimer, translateTarget])

  useEffect(() => {
    document.addEventListener('selectionchange', updateSelectedText)
    return () => document.removeEventListener('selectionchange', updateSelectedText)
  }, [updateSelectedText])

  // 拖选防暴走：从文字拖到页边空白 / 栏间 / 浮层上时，浏览器会把选区终点落到整篇文档末尾，
  // 出现「只拖了一点却选中全文/整页」。这里记录按下时的文字锚点，指针不在文字片段上时
  // 把选区终点夹回同一页最近的文字位置，松手后再校正一次。
  useEffect(() => {
    type Caret = { node: Text; offset: number }
    let drag: { pointerId: number; page: HTMLElement; anchor: Caret } | null = null
    let frame = 0
    let lastX = 0
    let lastY = 0

    const caretInSpan = (span: HTMLElement, clientX: number): Caret | null => {
      const node = firstTextNodeIn(span as HTMLSpanElement)
      if (!node || !node.data.length) return null
      const rect = span.getBoundingClientRect()
      const ratio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0
      return {
        node,
        offset: Math.max(0, Math.min(node.data.length, Math.round(ratio * node.data.length)))
      }
    }

    // 指针不在文字片段上时的落点：先找纵向最近的一行，再把该行按横向大间隙拆成栏
    // （学术 PDF 常见的双栏排版：行内词距很小，栏间缝隙明显更宽），锁定指针所在或
    // 最近的栏，最后在栏内定位字符。这样拖到页边、栏间缝隙或浮层上时，终点仍落在
    // 「附近一栏的同一行」里，不会跨栏/跨页把选区拉成整页甚至全文。
    const nearestCaret = (
      page: HTMLElement,
      x: number,
      y: number,
      anchorEl: HTMLElement | null
    ): Caret | null => {
      const layer = page.querySelector('.cw-reader-text-layer')
      if (!layer) return null
      type Box = { node: Text; rect: DOMRect }
      const boxes: Box[] = []
      for (const span of Array.from(
        layer.querySelectorAll<HTMLElement>('span[role="presentation"]')
      )) {
        if (span.closest('[data-pdf-space], .endOfContent')) continue
        const node = firstTextNodeIn(span as HTMLSpanElement)
        if (!node || !node.data.trim()) continue
        const rect = span.getBoundingClientRect()
        if (!(rect.width > 0) || !(rect.height > 0)) continue
        boxes.push({ node, rect })
      }
      if (!boxes.length) return null
      let totalHeight = 0
      for (const box of boxes) totalHeight += box.rect.height
      const lineHeight = totalHeight / boxes.length
      const gapLimit = Math.max(lineHeight * 1.8, 5)

      // 1) 全页按纵向中心分行
      const rows: Box[][] = []
      const sortedBoxes = [...boxes].sort(
        (a, b) => a.rect.top + a.rect.bottom - (b.rect.top + b.rect.bottom)
      )
      for (const box of sortedBoxes) {
        const center = (box.rect.top + box.rect.bottom) / 2
        const row = rows[rows.length - 1]
        if (row) {
          const reference = row[0].rect
          const referenceCenter = (reference.top + reference.bottom) / 2
          if (Math.abs(center - referenceCenter) <= Math.max(lineHeight * 0.65, 2)) {
            row.push(box)
            continue
          }
        }
        rows.push([box])
      }
      let line = rows[0]
      let lineScore = Infinity
      for (const row of rows) {
        let top = Infinity
        let bottom = -Infinity
        let centerSum = 0
        for (const box of row) {
          top = Math.min(top, box.rect.top)
          bottom = Math.max(bottom, box.rect.bottom)
          centerSum += (box.rect.top + box.rect.bottom) / 2
        }
        const center = centerSum / row.length
        const verticalGap = y < top ? top - y : y > bottom ? y - bottom : 0
        const score = verticalGap * 2 + Math.abs(y - center) * 0.01
        if (score < lineScore) {
          lineScore = score
          line = row
        }
      }

      // 2) 行内按横向大间隙拆栏
      const ordered = [...line].sort((a, b) => a.rect.left - b.rect.left)
      type Cluster = { left: number; right: number; boxes: Box[] }
      const clusters: Cluster[] = []
      for (const box of ordered) {
        const previous = clusters[clusters.length - 1]
        if (previous && box.rect.left - previous.right <= gapLimit) {
          previous.right = Math.max(previous.right, box.rect.right)
          previous.boxes.push(box)
        } else {
          clusters.push({ left: box.rect.left, right: box.rect.right, boxes: [box] })
        }
      }
      const distanceToCluster = (cluster: Cluster) =>
        x < cluster.left ? cluster.left - x : x > cluster.right ? x - cluster.right : 0
      let chosen = clusters[0]
      let chosenDistance = distanceToCluster(chosen)
      for (const cluster of clusters) {
        const distance = distanceToCluster(cluster)
        if (distance < chosenDistance) {
          chosen = cluster
          chosenDistance = distance
        }
      }
      // 指针在栏间缝隙里、两侧距离接近时，优先留在文字锚点所在的栏
      if (anchorEl) {
        const anchorRect = anchorEl.getBoundingClientRect()
        const anchorX = anchorRect.left + anchorRect.width / 2
        const anchorCluster = clusters.find(
          (cluster) => anchorX >= cluster.left - 1 && anchorX <= cluster.right + 1
        )
        if (anchorCluster) {
          const distance = distanceToCluster(anchorCluster)
          if (distance <= chosenDistance + Math.max(lineHeight * 0.75, 3)) {
            chosen = anchorCluster
          }
        }
      }

      // 3) 在栏内定位字符
      const makeCaret = (box: Box, offset: number): Caret => ({
        node: box.node,
        offset: Math.max(0, Math.min(box.node.data.length, offset))
      })
      const clusterBoxes = chosen.boxes
      const first = clusterBoxes[0]
      if (x <= first.rect.left) return makeCaret(first, 0)
      const last = clusterBoxes[clusterBoxes.length - 1]
      if (x >= last.rect.right) return makeCaret(last, last.node.data.length)
      for (let index = 0; index < clusterBoxes.length; index++) {
        const box = clusterBoxes[index]
        if (x >= box.rect.left && x <= box.rect.right) {
          const ratio = (x - box.rect.left) / Math.max(1, box.rect.width)
          return makeCaret(box, Math.round(ratio * box.node.data.length))
        }
        const next = clusterBoxes[index + 1]
        if (next && x > box.rect.right && x < next.rect.left) {
          const middle = (box.rect.right + next.rect.left) / 2
          return x <= middle
            ? makeCaret(box, box.node.data.length)
            : makeCaret(next, 0)
        }
      }
      return makeCaret(last, last.node.data.length)
    }

    const applyClamp = (x: number, y: number) => {
      if (!drag) return
      const hover = document.elementFromPoint(x, y) as HTMLElement | null
      const hoverSpan = hover?.closest?.('.cw-reader-text-layer span[role="presentation"]')
      // 指针仍落在有效文字片段上：交给浏览器原生拖选（含跨页文字）
      if (hoverSpan) return
      const anchor = drag.anchor
      const anchorEl = anchor.node.parentElement as HTMLElement | null
      const target = nearestCaret(drag.page, x, y, anchorEl)
      if (!target) return
      const selection = window.getSelection()
      if (!selection) return
      if (target.node === anchor.node && target.offset === anchor.offset) {
        if (!selection.isCollapsed) selection.removeAllRanges()
        return
      }
      const range = document.createRange()
      range.setStart(anchor.node, anchor.offset)
      const targetRange = document.createRange()
      targetRange.setStart(target.node, target.offset)
      if (range.compareBoundaryPoints(Range.START_TO_START, targetRange) <= 0) {
        range.setEnd(target.node, target.offset)
      } else {
        range.setStart(target.node, target.offset)
        range.setEnd(anchor.node, anchor.offset)
      }
      if (range.collapsed) {
        selection.removeAllRanges()
        return
      }
      selection.removeAllRanges()
      selection.addRange(range)
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      const target = event.target as HTMLElement | null
      const span = target?.closest?.(
        '.cw-reader-text-layer span[role="presentation"]'
      ) as HTMLElement | null
      if (!span) return
      const page = span.closest('.cw-reader-page') as HTMLElement | null
      if (!page) return
      const anchor = caretInSpan(span, event.clientX)
      if (!anchor) return
      drag = { pointerId: event.pointerId, page, anchor }
      lastX = event.clientX
      lastY = event.clientY
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return
      lastX = event.clientX
      lastY = event.clientY
      if (frame) return
      frame = window.requestAnimationFrame(() => {
        frame = 0
        applyClamp(lastX, lastY)
      })
    }

    const finishDrag = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return
      if (frame) {
        window.cancelAnimationFrame(frame)
        frame = 0
      }
      lastX = event.clientX
      lastY = event.clientY
      applyClamp(lastX, lastY)
      drag = null
    }

    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('pointermove', onPointerMove, true)
    window.addEventListener('pointerup', finishDrag, true)
    window.addEventListener('pointercancel', finishDrag, true)
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('pointermove', onPointerMove, true)
      window.removeEventListener('pointerup', finishDrag, true)
      window.removeEventListener('pointercancel', finishDrag, true)
    }
  }, [])

  const clearPdfSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges()
    setSelectedText('')
    selectionInfoRef.current = null
    setSelectionInfo(null)
    setSelectionPopupOpen(false)
  }, [])

  // ---------- 批注（高亮 / 下划线 / 文本 / 注释） ----------
  const commitAnnotations = (next: ReaderAnnotation[]) => {
    annotationsRef.current = next
    setAnnotations(next)
    saveReaderAnnotations(annotationKey, next)
    // 通知统一「笔记」弹窗等其它视图刷新批注列表。
    notifyAnnotationsChanged(annotationKey)
  }

  /** AI 助手「写入注释」：把回答原样写入当前文献的一条文本批注，仅在左侧「批注」区展示，不绘制在 PDF 页面上。 */
  const saveAiAnswerAsAnnotation = (
    text: string,
    preferredPage?: number
  ): { ok: boolean; message: string } => {
    // 原样保留 AI 整理出的 TXT / Markdown：仅统一换行符并去掉首尾空行，
    // 不再做 Markdown 转纯文本重排，避免缩进、空行、列表编号被打乱。
    const content = text.replace(/\r\n?/g, '\n').trim()
    if (!content) return { ok: false, message: '回答内容为空，无法写入注释。' }
    const maxPage = Math.max(1, pageCount || pageRef.current || 1)
    const target = Math.floor(Number(preferredPage) || pageRef.current || 1)
    const page = Math.min(maxPage, Math.max(1, target))
    const annotation = makeReaderAnnotation({
      page,
      kind: 'text',
      color: '#2ea8e5',
      source: 'ai',
      text: content
    })
    commitAnnotations([...annotationsRef.current, annotation])
    setActiveAnnotationId(annotation.id)
    setAnnotationPopup(null)
    return { ok: true, message: `已写入第 ${page} 页批注，可在左侧「批注」区查看` }
  }

  /** 在左侧「批注」区置顶 / 取消置顶一条批注。 */
  const togglePinAnnotation = (id: string) => {
    commitAnnotations(
      annotationsRef.current.map((item) =>
        item.id === id ? { ...item, pinned: !item.pinned, updatedAt: Date.now() } : item
      )
    )
  }

  const openAnnotationPopup = (id: string, page: number, anchor: FloatingAnchor) => {
    // 之前已经翻译过同一段原文：直接复用缓存译文写入批注，不再发起新的翻译请求。
    const annotation = annotationsRef.current.find((item) => item.id === id)
    const ps = popupScale
    const position = placeFloating(
      anchor,
      322 * ps,
      (annotation?.kind === 'text' ? 312 : 236) * ps
    )
    setActiveAnnotationId(id)
    const pageElement = pageRefs.current.get(page)
    const pageRect = pageElement?.getBoundingClientRect()
    setAnnotationPopup({
      id,
      page,
      ...position,
      anchor,
      pageLeft: pageRect?.left,
      pageTop: pageRect?.top
    })
    if (annotation && !annotation.translation && annotation.kind !== 'text') {
      const source = annotation.text.trim()
      if (source) {
        const target = resolveSelectionTarget(source)
        const cached = peekReaderTranslation(source, target)
        if (cached) {
          commitAnnotations(
            annotationsRef.current.map((item) =>
              item.id === id
                ? {
                    ...item,
                    translation: {
                      text: cached.translatedText,
                      source: cached.source,
                      target
                    },
                    updatedAt: Date.now()
                  }
                : item
            )
          )
        }
      }
    }
  }

  const handleAnnotationActivate = (id: string, anchor: FloatingAnchor) => {
    const annotation = annotationsRef.current.find((item) => item.id === id)
    if (!annotation) return
    setSelectionPopupOpen(false)
    setContextMenu(null)
    setAnnotationColorPop(null)
    setSelectedFullStrokeIds([])
    if (annotation.kind === 'text') {
      // 文本批注：单击只选中（显示虚线框 + 颜色 + ×），双击进入原位编辑，不再弹面板。
      setAnnotationPopup(null)
      setActiveAnnotationId(id)
      return
    }
    openAnnotationPopup(id, annotation.page, anchor)
  }

  const handleCreateAnnotation = (kind: AnnotationKind, colorOverride?: string) => {
    const info = selectionInfoRef.current
    if (!info || info.rects.length === 0) return
    const color = colorOverride || annotationColor || DEFAULT_ANNOTATION_COLOR
    clearAutoTranslateTimer()
    const bilingual = info.bilingual
    const fromTranslation = info.fromTranslation
    // 选中译文（译文页或翻译浮框里的中文）：引文写原文，译文直接取已有译文（无需再翻译）。
    const annotationText = fromTranslation
      ? fromTranslation.sourceText || info.text
      : bilingual
        ? bilingual.sourceText || info.text
        : info.text
    let translation: AnnotationTranslation | undefined
    if (fromTranslation) {
      translation = {
        text: fromTranslation.translatedText || info.text,
        source: fromTranslation.source || '翻译服务',
        target: fromTranslation.target
      }
    } else if (bilingual) {
      translation = {
        text: bilingual.translatedText,
        source: '全文对照翻译',
        target: bilingual.target
      }
      const bilingualTarget = resolveSelectionTarget(annotationText)
      if (bilingualTarget === bilingual.target) {
        rememberReaderTranslation(annotationText, bilingualTarget, {
          translatedText: bilingual.translatedText,
          source: '全文对照翻译'
        })
      }
    } else {
      // 选区已经翻译过时直接复用译文，批注里不再重复翻译。
      const liveTranslation =
        selectionTranslation &&
        selectionTranslation.status === 'done' &&
        selectionTranslation.text.trim() === info.text.trim()
          ? {
              text: selectionTranslation.translatedText,
              source: selectionTranslation.source,
              target: selectionTranslation.target
            }
          : null
      const cachedTranslation = liveTranslation
        ? null
        : peekReaderTranslation(info.text, resolveSelectionTarget(info.text))
      translation = liveTranslation
        ? liveTranslation
        : cachedTranslation
          ? {
              text: cachedTranslation.translatedText,
              source: cachedTranslation.source,
              target: resolveSelectionTarget(info.text)
            }
          : undefined
    }
    setSelectionTranslation(null)
    // 同一段文字同类型批注不重复叠加：如果已存在位置一致的批注，直接打开它（避免高亮上下叠在一起）。
    const existing = annotationsRef.current.find((item) => {
      if (item.page !== info.page || item.kind !== kind || item.rects.length !== info.rects.length) {
        return false
      }
      return item.rects.every((rect, index) => {
        const other = info.rects[index]
        if (!other) return false
        return (
          Math.abs(rect.x - other.x) < 0.004 &&
          Math.abs(rect.y - other.y) < 0.004 &&
          Math.abs(rect.w - other.w) < 0.004 &&
          Math.abs(rect.h - other.h) < 0.004
        )
      })
    })
    if (existing) {
      setSelectionTranslation(null)
      setSelectionPopupOpen(false)
      window.getSelection()?.removeAllRanges()
      handleUpdateAnnotation(existing.id, { color })
      openAnnotationPopup(existing.id, existing.page, info.anchor)
      return
    }
    const annotation = makeReaderAnnotation({
      page: info.page,
      kind,
      color,
      rects: info.rects,
      ...(bilingual && bilingual.translatedRects.length > 0
        ? { translatedRects: bilingual.translatedRects }
        : {}),
      text: annotationText,
      translation
    })
    commitAnnotations([...annotationsRef.current, annotation])
    setSelectionPopupOpen(false)
    window.getSelection()?.removeAllRanges()
    openAnnotationPopup(annotation.id, annotation.page, info.anchor)
  }

  /** 区域批注：在页面拖拽框选一块区域并添加评论。 */
  const handleCreateArea = (pageNumber: number, rect: AnnotationRect) => {
    const annotation = makeReaderAnnotation({
      page: pageNumber,
      kind: 'area',
      color: annotationColor || DEFAULT_ANNOTATION_COLOR,
      rects: [rect],
      text: '',
      comment: ''
    })
    commitAnnotations([...annotationsRef.current, annotation])
    setAreaToolActive(false)
    const pageElement = pageRefs.current.get(pageNumber)
    const pageRect = pageElement?.getBoundingClientRect()
    const anchor: FloatingAnchor = pageRect
      ? {
          left: pageRect.left + rect.x * pageRect.width,
          top: pageRect.top + rect.y * pageRect.height,
          right: pageRect.left + (rect.x + rect.w) * pageRect.width,
          bottom: pageRect.top + (rect.y + rect.h) * pageRect.height
        }
      : { left: 80, top: 80, right: 80, bottom: 120 }
    openAnnotationPopup(annotation.id, pageNumber, anchor)
  }

  /** 拖动 / 缩放高亮、下划线、注释、区域批注：实时更新，松手后持久化。 */
  const translateAnnotationQuoteRef = useRef<(annotationId: string) => Promise<void>>(
    async () => {}
  )

  const handleAnnotationTransform = (
    id: string,
    rects: AnnotationRect[],
    final: boolean
  ) => {
    const target = annotationsRef.current.find((annotation) => annotation.id === id)
    if (!target) return
    const next = annotationsRef.current.map((annotation) =>
      annotation.id === id ? { ...annotation, rects, updatedAt: Date.now() } : annotation
    )
    annotationsRef.current = next
    setAnnotations(next)
    if (rects.length > 0) {
      const pageElement = pageRefs.current.get(target.page)
      const pageRect = pageElement?.getBoundingClientRect()
      const box = unionAnnotationRects(rects)
      if (pageRect && box && pageRect.width > 0 && pageRect.height > 0) {
        const anchor: FloatingAnchor = {
          left: pageRect.left + box.x * pageRect.width,
          top: pageRect.top + box.y * pageRect.height,
          right: pageRect.left + (box.x + box.w) * pageRect.width,
          bottom: pageRect.top + (box.y + box.h) * pageRect.height
        }
        setAnnotationPopup((previous) => {
          if (!previous || previous.id !== id || previous.detached) return previous
          const ps = popupScale
          const position = placeFloating(
            anchor,
            322 * ps,
            (target.kind === 'text' ? 312 : 236) * ps
          )
          return {
            ...previous,
            ...position,
            anchor,
            pageLeft: pageRect.left,
            pageTop: pageRect.top
          }
        })
        // 划词翻译弹层也跟着高亮移动（仅跟随与当前高亮原文一致的翻译弹层）。
        const previousText = target.text.trim()
        setSelectionTranslation((previous) => {
          if (!previous || previous.page !== target.page) return previous
          if (previous.text.trim() !== previousText) return previous
          if (previous.detached) return previous
          const ps = popupScale
          const position = placeTranslationPopup(anchor, 344 * ps, 220 * ps, ps)
          return {
            ...previous,
            rects,
            ...position
          }
        })
      }
    }
    if (final) {
      // 高亮 / 下划线范围变化后，重新从文本层取词，清掉旧译文并重新翻译。
      const isTextAnnotation = target.kind === 'highlight' || target.kind === 'underline'
      const pageElement = pageRefs.current.get(target.page)
      const extracted = isTextAnnotation && pageElement ? extractTextForRects(pageElement, rects) : ''
      const previousText = target.text.trim()
      const refreshed = extracted
        ? next.map((annotation) =>
            annotation.id === id
              ? { ...annotation, text: extracted, translation: undefined, updatedAt: Date.now() }
              : annotation
          )
        : next
      if (refreshed !== next) {
        annotationsRef.current = refreshed
        setAnnotations(refreshed)
      }
      saveReaderAnnotations(annotationKey, refreshed)
      if (extracted && extracted !== previousText) {
        // 批注弹层里的译文随新引文重新翻译。
        void translateAnnotationQuoteRef.current(id)
        // 划词翻译弹层如果正对应这条高亮，也按新范围更新原文并重新翻译。
        const status = termStatusRef.current
        const mode = status.mode
        const nextTarget = resolveSelectionTarget(extracted)
        const activeTerms = status.enabled && mode !== 'collect-only' ? termsRef.current : []
        setSelectionTranslation((previous) => {
          if (!previous || previous.page !== target.page) return previous
          if (previous.text.trim() !== previousText) return previous
          return {
            ...previous,
            text: extracted,
            target: nextTarget,
            status: 'translating',
            translatedText: '',
            source: '',
            error: '',
            rects,
            termMode: mode,
            termText: undefined,
            plainText: undefined,
            matchedTerms: [],
            termsApplied: false,
            termsMissing: 0
          }
        })
        void translateSelectionWithTerminology(extracted, nextTarget, { mode, terms: activeTerms })
          .then((outcome) => {
            setSelectionTranslation((previous) =>
              previous && previous.text === extracted
                ? {
                    ...previous,
                    status: 'done',
                    translatedText: outcome.translatedText,
                    source: outcome.source,
                    error: '',
                    termMode: outcome.mode,
                    ...(outcome.termText !== undefined ? { termText: outcome.termText } : {}),
                    ...(outcome.plainText !== undefined ? { plainText: outcome.plainText } : {}),
                    matchedTerms: outcome.matchedTerms,
                    termsApplied: outcome.termsApplied,
                    termsMissing: outcome.termsMissing
                  }
                : previous
            )
          })
          .catch((error) => {
            setSelectionTranslation((previous) =>
              previous && previous.text === extracted
                ? {
                    ...previous,
                    status: 'error',
                    error: describeTranslationError(error)
                  }
                : previous
            )
          })
      }
    }
  }

  /** 把批注摘录 / 评论加入左侧「思维导图」栏（走阅读笔记数据层，与笔记库剪藏互不混用）。 */
  const handleAnnotationToNote = (annotation: ReaderAnnotation) => {
    const quote = annotation.text.trim()
    const comment = annotation.comment.trim()
    const text = comment || (quote ? `${quote.slice(0, 240)}` : '批注笔记')
    const note = makeReaderNote({
      page: annotation.page,
      quote: quote || undefined,
      text,
      parentId: null
    })
    const notes = loadReaderNotes(annotationKey)
    saveReaderNotes(annotationKey, [note, ...notes])
    notifyReaderNotesChanged(annotationKey, 'annotation-popup')
    if (leftOpen && leftTool === 'notes') {
      // 已打开笔记栏：事件会让笔记栏即时刷新
    } else {
      setLeftTool('notes')
      setLeftOpen(true)
    }
    closeAnnotationPopup()
  }

  const handlePlaceText = (
    pageNumber: number,
    x: number,
    y: number,
    _anchor: FloatingAnchor
  ) => {
    const annotation = makeReaderAnnotation({
      page: pageNumber,
      kind: 'text',
      color: annotationColor || DEFAULT_ANNOTATION_COLOR,
      anchor: { x, y },
      text: ''
    })
    commitAnnotations([...annotationsRef.current, annotation])
    setTextToolActive(false)
    setAnnotationPopup(null)
    setAnnotationColorPop(null)
    setContextMenu(null)
    setSelectedFullStrokeIds([])
    setActiveAnnotationId(annotation.id)
    setEditingTextId(annotation.id)
  }

  const handleUpdateAnnotation = (
    id: string,
    patch: Partial<
      Pick<
        ReaderAnnotation,
        'kind' | 'title' | 'color' | 'text' | 'comment' | 'translation' | 'rotation' | 'tags'
      >
    >
  ) => {
    const next = annotationsRef.current.map((annotation) => {
      if (annotation.id !== id) return annotation
      const merged: ReaderAnnotation = { ...annotation, ...patch, updatedAt: Date.now() }
      // 自定义标题：空字符串表示清除，清空后不再保留空的 title 字段
      if ('title' in patch) {
        const title =
          typeof patch.title === 'string'
            ? patch.title.replace(/\s+/g, ' ').trim().slice(0, 60)
            : ''
        if (title) merged.title = title
        else delete merged.title
      }
      return merged
    })
    commitAnnotations(next)
  }

  /** 文本批注拖动 / 旋转 / 缩放：实时更新当前视图，松手后再持久化。 */
  const handleTextAnnotationTransform = (
    id: string,
    patch: {
      anchor?: AnnotationAnchor
      rotation?: number
      boxWidth?: number
      boxHeight?: number
      fontScale?: number
    },
    final: boolean
  ) => {
    const exists = annotationsRef.current.some((annotation) => annotation.id === id)
    if (!exists) return
    const next = annotationsRef.current.map((annotation) =>
      annotation.id === id ? { ...annotation, ...patch, updatedAt: Date.now() } : annotation
    )
    annotationsRef.current = next
    setAnnotations(next)
    if (final) saveReaderAnnotations(annotationKey, next)
  }

  /** 双击文本批注：进入原位编辑（WPS 文本框式），不弹面板。 */
  const handleTextAnnotationEdit = (id: string) => {
    const annotation = annotationsRef.current.find((item) => item.id === id)
    if (!annotation || annotation.kind !== 'text') return
    setAnnotationPopup(null)
    setAnnotationColorPop(null)
    setContextMenu(null)
    setSelectedFullStrokeIds([])
    setActiveAnnotationId(id)
    setEditingTextId(id)
  }

  /** 原位输入即写入批注数据并实时保存（左侧批注列表/刷新后都能看到）。 */
  const handleTextAnnotationInput = (id: string, text: string) => {
    handleUpdateAnnotation(id, { text })
  }

  /** 结束原位编辑：空文本草稿自动移除；非空保留为正式文本批注；同时清除选中态。 */
  const handleTextAnnotationEditEnd = (id: string) => {
    setEditingTextId((previous) => (previous === id ? null : previous))
    setActiveAnnotationId((previous) => (previous === id ? null : previous))
    const annotation = annotationsRef.current.find((item) => item.id === id)
    if (annotation && annotation.kind === 'text' && !annotation.text.trim()) {
      handleDeleteAnnotation(id)
    }
  }

  /** 打开文本框选中框上的字号菜单（整框统一调整字号）。 */
  const handleOpenAnnotationFont = (id: string, anchor: FloatingAnchor) => {
    const ps = popupScale
    const width = 58 * ps
    const height = 300 * ps
    const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
    const left = Math.min(viewportWidth - width - 8, Math.max(8, anchor.left - 8))
    const top =
      anchor.bottom + 10 + height <= viewportHeight
        ? anchor.bottom + 10
        : Math.max(8, anchor.top - height - 10)
    setContextMenu(null)
    setAnnotationColorPop(null)
    setTextFontPop({ id, left: Math.round(left), top: Math.round(top) })
  }

  const handleApplyTextFont = (id: string, size: number) => {
    handleTextAnnotationTransform(id, { fontScale: textFontSizeToScale(size) }, true)
    setTextFontPop(null)
  }

  /** 打开选中框上的颜色选择弹出层。 */
  const handleOpenAnnotationColor = (id: string, anchor: FloatingAnchor) => {
    const ps = popupScale
    const width = 206 * ps
    const height = 42 * ps
    const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
    const left = Math.min(viewportWidth - width - 8, Math.max(8, anchor.left - 6))
    const top =
      anchor.bottom + 10 + height <= viewportHeight
        ? anchor.bottom + 10
        : Math.max(8, anchor.top - height - 10)
    setContextMenu(null)
    setTextFontPop(null)
    setAnnotationColorPop({ id, left: Math.round(left), top: Math.round(top) })
  }

  // 原位编辑文本时，点击编辑框外的任何位置立即完成编辑（窗口失焦/点击页面/点其他批注都可靠生效）。
  useEffect(() => {
    if (!editingTextId) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (
        target.closest(
          '.cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-color-pop, .cw-reader-annotation-color-trigger, .cw-reader-annotation-font-pop, .cw-reader-annotation-font-trigger'
        )
      ) {
        return
      }
      handleTextAnnotationEditEnd(editingTextId)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [editingTextId, handleTextAnnotationEditEnd])

  // 文本批注选中态（非编辑）：点击空白 / 其他批注 / 正文文字时取消选中，控制框随之消失。
  useEffect(() => {
    if (!activeAnnotationId) return
    const active = annotationsRef.current.find((item) => item.id === activeAnnotationId)
    if (!active || active.kind !== 'text') return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (
        target.closest(
          '.cw-reader-annotation-text-item, .cw-reader-annotation-text-card, .cw-reader-annotation-text-frame, .cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger, .cw-reader-annotation-color-pop, .cw-reader-annotation-font-trigger, .cw-reader-annotation-font-pop, .cw-reader-annotation-handle, .cw-reader-annotation-rotate-handle, .cw-reader-context-menu'
        )
      ) {
        return
      }
      setActiveAnnotationId((previous) => (previous === activeAnnotationId ? null : previous))
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [activeAnnotationId])

  // 批注引文翻译：优先复用缓存译文（选区自动翻译已经翻过的原文不再重复请求），
  // 翻译结果写回批注，后续打开直接显示译文。
  const [annotationTranslationState, setAnnotationTranslationState] = useState<{
    id: string
    status: 'translating' | 'error'
    error: string
  } | null>(null)

  const translateAnnotationQuote = async (annotationId: string) => {
    const annotation = annotationsRef.current.find((item) => item.id === annotationId)
    if (!annotation) return
    const source = annotation.text.trim()
    if (!source) return
    const target = resolveSelectionTarget(source)
    const cached = peekReaderTranslation(source, target)
    if (cached) {
      handleUpdateAnnotation(annotationId, {
        translation: { text: cached.translatedText, source: cached.source, target }
      })
      return
    }
    setAnnotationTranslationState({ id: annotationId, status: 'translating', error: '' })
    try {
      const outcome = await translateReaderText(source, target)
      handleUpdateAnnotation(annotationId, {
        translation: { text: outcome.translatedText, source: outcome.source, target }
      })
      setAnnotationTranslationState(null)
    } catch (error) {
      setAnnotationTranslationState({
        id: annotationId,
        status: 'error',
        error: describeTranslationError(error)
      })
    }
  }
  translateAnnotationQuoteRef.current = translateAnnotationQuote

  // 打开批注弹层即自动翻译引文（已译过直接复用批注译文 / 持久化缓存），不再需要每次手点。
  useEffect(() => {
    if (!annotationPopup) return
    const annotation = annotationsRef.current.find((item) => item.id === annotationPopup.id)
    if (!annotation || annotation.kind === 'text') return
    if (annotation.translation) return
    if (!annotation.text.trim()) return
    // 正在翻译或上一次失败：等用户手动重试，避免失败后反复自动请求。
    if (annotationTranslationState?.id === annotation.id) return
    void translateAnnotationQuote(annotation.id)
  }, [annotationPopup, annotationTranslationState])

  const handleDeleteAnnotation = (id: string) => {
    commitAnnotations(annotationsRef.current.filter((annotation) => annotation.id !== id))
    setAnnotationPopup((previous) => (previous?.id === id ? null : previous))
    setActiveAnnotationId((previous) => (previous === id ? null : previous))
    setEditingTextId((previous) => (previous === id ? null : previous))
    setAnnotationColorPop((previous) => (previous?.id === id ? null : previous))
    setContextMenu((previous) =>
      previous && previous.kind === 'annotation' && previous.annotationId === id
        ? null
        : previous
    )
  }

  /** 把文本写入系统剪贴板（不可用时静默降级；应用内复制/粘贴走内存剪贴板）。 */
  const writeTextToClipboard = (text: string) => {
    if (!text) return
    try {
      const result = navigator.clipboard?.writeText(text)
      if (result && typeof result.catch === 'function') {
        result.catch(() => {
          /* 文档未聚焦或未授权时忽略系统剪贴板失败，应用内复制仍可用 */
        })
      }
    } catch {
      /* 忽略系统剪贴板失败 */
    }
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.left = '-9999px'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.focus()
      area.select()
      document.execCommand('copy')
      area.remove()
    } catch {
      /* 忽略回退复制失败 */
    }
  }

  const handlePageContextMenu = (payload: PageContextMenuPayload) => {
    const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
    const width = 188 * popupScale
    const height = 170 * popupScale
    const left = Math.min(viewportWidth - width - 8, Math.max(8, payload.x))
    const top = Math.min(viewportHeight - height - 8, Math.max(8, payload.y))
    setAnnotationColorPop(null)
    setContextMenu({
      kind: payload.annotationId ? 'annotation' : payload.strokeId ? 'stroke' : 'page',
      ...(payload.annotationId ? { annotationId: payload.annotationId } : {}),
      ...(payload.strokeId
        ? {
            strokeId: payload.strokeId,
            strokeIds: payload.strokeIds?.length ? payload.strokeIds : [payload.strokeId]
          }
        : {}),
      x: Math.round(left),
      y: Math.round(top),
      page: payload.page,
      point: payload.point
    } as ReaderContextMenuState)
    if (payload.annotationId) {
      setActiveAnnotationId(payload.annotationId)
      setSelectedFullStrokeIds([])
    } else if (payload.strokeId) {
      setSelectedFullStrokeIds(payload.strokeIds?.length ? payload.strokeIds : [payload.strokeId])
      setActiveAnnotationId(null)
      setAnnotationPopup(null)
      setEditingTextId(null)
    }
  }

  const handleContextCopy = () => {
    const menu = contextMenu
    if (!menu) return
    if (menu.kind === 'annotation') {
      const annotation = annotationsRef.current.find((item) => item.id === menu.annotationId)
      if (!annotation) {
        setContextMenu(null)
        return
      }
      const text =
        annotation.kind === 'text'
          ? annotation.text
          : [annotation.text, annotation.comment].filter((part) => part.trim()).join('\n')
      const payload: AnnotationClipboardPayload = {
        kind: 'annotation',
        annotation: { ...annotation, rects: annotation.rects.map((rect) => ({ ...rect })) },
        text
      }
      annotationClipboardRef.current = payload
      setAnnotationClipboard(payload)
      setFreeWriteClipboard(null)
      writeTextToClipboard(text)
      setContextMenu(null)
      return
    }
    if (menu.kind === 'stroke') {
      const targetIds = new Set(menu.strokeIds)
      const copies = fullStrokesRef.current
        .filter((item) => targetIds.has(item.id))
        .map((item) => ({
          ...item,
          points: item.points.map((point) => ({ ...point }))
        }))
      if (copies.length === 0) {
        setContextMenu(null)
        return
      }
      const payload: AnnotationClipboardPayload = {
        kind: 'stroke',
        stroke: copies[0],
        strokes: copies,
        text: ''
      }
      annotationClipboardRef.current = payload
      setAnnotationClipboard(payload)
      setFreeWriteClipboard({
        source: 'full',
        aspect: pageAspectAt(menu.page),
        strokes: copies.map((item) => ({ ...item, points: item.points.map((point) => ({ ...point })) }))
      })
      setFullWriteNotice(
        copies.length > 1 ? `已复制 ${copies.length} 笔 PDF 笔迹` : '已复制选中 PDF 笔迹'
      )
      setContextMenu(null)
      return
    }
    const selectedText = window.getSelection()?.toString() ?? ''
    if (selectedText.trim()) writeTextToClipboard(selectedText)
    setFreeWriteClipboard(null)
    setContextMenu(null)
  }

  const pageAspectAt = (pageNumber: number): number => {
    const dim = dimsRef.current[Math.max(0, pageNumber - 1)]
    return dim && dim.height > 0 ? dim.width / dim.height : 0.75
  }

  const pasteTextAnnotationAt = (page: number, point: { x: number; y: number }, text: string, color: string, rotation?: number) => {
    const annotation = makeReaderAnnotation({
      page,
      kind: 'text',
      color,
      anchor: {
        x: Math.min(0.94, Math.max(0.02, point.x)),
        y: Math.min(0.94, Math.max(0.02, point.y))
      },
      text,
      ...(rotation !== undefined ? { rotation } : {})
    })
    commitAnnotations([...annotationsRef.current, annotation])
    setActiveAnnotationId(annotation.id)
    setSelectedFullStrokeIds([])
    setAnnotationPopup(null)
  }

  const handleContextPaste = async () => {
    const menu = contextMenu
    if (!menu) return
    const clip = annotationClipboardRef.current
    const shared = getFreeWriteClipboard()
    setContextMenu(null)
    const aspect = pageAspectAt(menu.page)
    // 白板复制过来的笔迹：跨区域粘贴到 PDF 当前页。
    if (shared && shared.source === 'whiteboard') {
      setActiveAnnotationId(null)
      const converted = whiteboardStrokesToFull(shared.strokes, {
        page: menu.page,
        aspect,
        center: menu.point,
        maxSpan: 0.5
      })
      if (converted.length === 0) return
      updateFullStrokes((list) => [...list, ...converted])
      setFullLocate(null)
      setSelectedFullStrokeIds(converted.map((stroke) => stroke.id))
      setFullWriteNotice(`已从白板粘贴 ${converted.length} 笔笔迹`)
      return
    }
    // PDF 笔迹（含多选）：粘贴到当前落点。
    if (shared && shared.source === 'full') {
      const converted = cloneFullStrokesCenteredAt(shared.strokes, menu.point, menu.page)
      if (converted.length === 0) return
      updateFullStrokes((list) => [...list, ...converted])
      setFullLocate(null)
      setSelectedFullStrokeIds(converted.map((stroke) => stroke.id))
      setFullWriteNotice('')
      return
    }
    if (!clip) {
      try {
        const text = (await navigator.clipboard?.readText?.()) ?? ''
        if (text.trim()) {
          pasteTextAnnotationAt(menu.page, menu.point, text, annotationColor)
        }
      } catch {
        /* 剪贴板不可用或未授权 */
      }
      return
    }
    if (clip.kind === 'annotation') {
      const source = clip.annotation
      if (source.kind === 'text') {
        pasteTextAnnotationAt(menu.page, menu.point, source.text, source.color, source.rotation)
        return
      }
      const annotation = makeReaderAnnotation({
        page: menu.page,
        kind: source.kind,
        color: source.color,
        rects: offsetAnnotationRects(
          source.rects,
          menu.page === source.page ? 0.015 : 0,
          menu.page === source.page ? 0.015 : 0
        ),
        text: source.text,
        comment: source.comment,
        ...(source.translation ? { translation: source.translation } : {}),
        ...(source.tags ? { tags: source.tags } : {})
      })
      commitAnnotations([...annotationsRef.current, annotation])
      setActiveAnnotationId(annotation.id)
      setSelectedFullStrokeIds([])
      return
    }
    const strokes = clip.strokes?.length ? clip.strokes : [clip.stroke]
    const nextStrokes = cloneFullStrokesCenteredAt(strokes, menu.point, menu.page)
    if (nextStrokes.length === 0) return
    updateFullStrokes((list) => [...list, ...nextStrokes])
    setFullLocate(null)
    setSelectedFullStrokeIds(nextStrokes.map((stroke) => stroke.id))
    setFullWriteNotice('')
  }

  const handleContextToWhiteboard = () => {
    const menu = contextMenu
    setContextMenu(null)
    if (!menu || menu.kind !== 'stroke') return
    const targetIds = new Set(menu.strokeIds)
    const selected = fullStrokesRef.current.filter((stroke) => targetIds.has(stroke.id))
    if (selected.length === 0) return
    const converted = fullStrokesToWhiteboard(selected, {
      boardW: WHITEBOARD_INIT_W,
      boardH: WHITEBOARD_INIT_H,
      aspect: pageAspectAt(menu.page),
      center: { x: WHITEBOARD_INIT_W / 2, y: WHITEBOARD_INIT_H / 2 },
      maxSpan: 0.45
    })
    if (converted.length === 0) return
    const current = loadFreeWrite(annotationKey).whiteboard ?? []
    saveFreeWritePart(annotationKey, 'whiteboard', [...current, ...converted])
    setSelectedFullStrokeIds([])
    setFullWriteNotice(`已写入白板（共 ${converted.length} 笔）`)
  }

  const handleContextDelete = () => {
    const menu = contextMenu
    setContextMenu(null)
    if (!menu) return
    if (menu.kind === 'annotation') {
      handleDeleteAnnotation(menu.annotationId)
      return
    }
    if (menu.kind === 'stroke') {
      handleFullStrokeEraseIds(menu.strokeIds)
    }
  }

  // ---------- 选中文字翻译（手动按钮；自动触发见 startSelectionTranslation） ----------
  const handleTranslateSelection = () => {
    const info = selectionInfoRef.current
    if (!info) return
    clearAutoTranslateTimer()
    startSelectionTranslation(info, false)
  }

  // ---------- 划词 / 截图「问 AI」 ----------
  const showShotNotice = useCallback((text: string) => {
    setShotNotice(text)
    if (shotNoticeTimerRef.current) window.clearTimeout(shotNoticeTimerRef.current)
    if (!text) return
    shotNoticeTimerRef.current = window.setTimeout(() => setShotNotice(''), 2600)
  }, [])

  const openQuickAskFromSelection = () => {
    const info = selectionInfoRef.current
    if (!info) return
    const position = placeFloating(info.anchor, 360 * popupScale, 46 * popupScale)
    clearAutoTranslateTimer()
    setSelectionPopupOpen(false)
    setQuickAskUpdate(null)
    setQuickAsk({
      token: ++quickAskSeqRef.current,
      phase: 'input',
      left: position.left,
      top: position.top,
      quote: info.text,
      page: info.page,
      rects: info.rects,
      images: []
    })
  }

  const submitQuickAsk = (text: string, images: QuickAskImage[]) => {
    if (!quickAsk || quickAsk.phase !== 'input') return
    const question = text.trim()
    const hasImages = images.length > 0
    if (!question && !hasImages) return
    const askText = question || '请解读这张图'
    const quote = quickAsk.quote.trim()
    const promptLines: string[] = []
    if (quote) {
      promptLines.push(`【选中原文${quickAsk.page ? ` · 第 ${quickAsk.page} 页` : ''}】`)
      promptLines.push(quote.length > 1500 ? `${quote.slice(0, 1500)}…` : quote)
      promptLines.push('')
      promptLines.push('【我的问题】')
    }
    promptLines.push(askText)
    const prompt = promptLines.join('\n')
    // 浮框提问只在原地展开答案，不自动切换 / 展开右侧 AI 侧栏（侧栏仅在用户主动打开时显示历史）
    const requestId = requestQuickAsk({
      scope: recordId,
      text: prompt,
      ...(hasImages ? { images } : {})
    })
    setQuickAskUpdate(getQuickAskUpdate(requestId))
    setQuickAsk({ ...quickAsk, phase: 'answer', images: [], requestId })
  }

  /**
   * 问 AI 浮框「高亮并标注」：把提问对应的原文选区建成高亮批注，并把这段 AI 解释直接写入批注，
   * 选区右侧会出现批注标记，点一下即可查看 / 编辑这条解释。
   */
  const highlightQuickAsk = () => {
    if (!quickAsk) return
    const quote = quickAsk.quote.trim()
    const rects = quickAsk.rects ?? []
    if (!quote || !quickAsk.page || rects.length === 0) {
      showShotNotice('这段选区没有可用的页面位置，无法高亮；可改用批注面板手动添加')
      return
    }
    const answerText = (quickAskUpdate?.answer ?? '').trim()
    const existing = annotationsRef.current.find(
      (item) => item.page === quickAsk.page && item.kind === 'highlight' && item.text.trim() === quote
    )
    if (existing) {
      if (answerText) {
        commitAnnotations(
          annotationsRef.current.map((item) =>
            item.id === existing.id
              ? { ...item, comment: answerText, updatedAt: Date.now() }
              : item
          )
        )
        showShotNotice('已把这段 AI 解释更新到该高亮的批注里')
      } else {
        showShotNotice('这段原文已有高亮批注')
      }
      return
    }
    const annotation = makeReaderAnnotation({
      page: quickAsk.page,
      kind: 'highlight',
      color: annotationColor || DEFAULT_ANNOTATION_COLOR,
      rects,
      text: quote,
      comment: answerText
    })
    commitAnnotations([...annotationsRef.current, annotation])
    showShotNotice(
      answerText
        ? '已高亮这段原文并把 AI 解释写入批注，点选区旁的标记可查看 / 编辑'
        : '已高亮这段原文'
    )
  }

  const askAgainFromQuickAsk = () => {
    setQuickAsk((previous) =>
      previous
        ? {
            token: ++quickAskSeqRef.current,
            phase: 'input',
            left: previous.left,
            top: previous.top,
            quote: '',
            images: []
          }
        : previous
    )
    setQuickAskUpdate(null)
  }

  const closeQuickAsk = () => {
    setQuickAsk(null)
    setQuickAskUpdate(null)
  }

  const handleShotArmClick = (event?: ReactMouseEvent<HTMLButtonElement>) => {
    if (shotArmed) {
      setShotArmed(false)
      return
    }
    const rect = event?.currentTarget?.getBoundingClientRect?.()
    setShotAnchor({
      x: Math.max(8, Math.min(window.innerWidth - 56, rect ? Math.round(rect.left - 10) : window.innerWidth - 64)),
      y: Math.max(8, Math.min(window.innerHeight - 60, rect ? Math.round(rect.bottom + 10) : 56))
    })
    setShotArmed(true)
    showShotNotice('')
  }

  /** 点击剪刀：先隐藏剪刀自身，等一帧重绘后抓取当前窗口画面，再进入框选。 */
  const handleScissorsGrab = async () => {
    if (shotBusy) return
    setShotBusy(true)
    setShotArmed(false)
    try {
      await new Promise<void>((resolve) => {
        window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
      })
      const result = await window.api.captureWindow()
      if (!result?.ok || !result.dataUrl) {
        showShotNotice(result?.error || '窗口截图失败，请重试。')
        return
      }
      setShotOverlay(result.dataUrl)
    } catch (error) {
      showShotNotice(error instanceof Error ? error.message : '窗口截图失败，请重试。')
    } finally {
      setShotBusy(false)
    }
  }

  const handleShotCropped = (crop: ShotCrop) => {
    setShotOverlay(null)
    const width = 360
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, Math.round(window.innerWidth / 2 - width / 2)))
    const top = Math.max(64, Math.min(window.innerHeight - 160, 92))
    setQuickAskUpdate(null)
    setQuickAsk({
      token: ++quickAskSeqRef.current,
      phase: 'input',
      left,
      top,
      quote: '',
      images: [{ name: '截图.png', dataUrl: crop.dataUrl }]
    })
  }

  // AI助手 MinerU 解析需要原始 PDF 字节：读取一次后缓存
  const aiBytesCacheRef = useRef<Promise<Uint8Array> | null>(null)
  const loadAiPdfBytes = useCallback(() => {
    aiBytesCacheRef.current ??= file.arrayBuffer().then((buffer) => new Uint8Array(buffer))
    return aiBytesCacheRef.current
  }, [file])

  // AI助手读取整篇 PDF 文本：与搜索同源（主进程 pdf:page-texts），只读取一次
  const loadAiPageTexts = useCallback(() => {
    aiTextCacheRef.current ??= file
      .arrayBuffer()
      .then((bytes) => window.api.pdfPageTexts(new Uint8Array(bytes)))
      .catch((error) => {
        aiTextCacheRef.current = null
        throw error
      })
    return aiTextCacheRef.current
  }, [file])

  // 右侧栏拖动：与一级界面共用宽度状态，中间 PDF 阅读区同步伸缩。
  const readerDetailResizeRef = useRef<{ x: number; width: number } | null>(null)

  useEffect(() => {
    const move = (event: globalThis.PointerEvent) => {
      if (!readerDetailResizeRef.current) return
      const delta = readerDetailResizeRef.current.x - event.clientX
      const next = Math.max(
        READER_DETAIL_MIN_WIDTH,
        Math.min(READER_DETAIL_MAX_WIDTH, readerDetailResizeRef.current.width + delta)
      )
      onDetailWidthChange?.(Math.min(next, measureMaxReaderDetailWidth(READER_DETAIL_MIN_WIDTH)))
    }
    const up = () => {
      readerDetailResizeRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [onDetailWidthChange])

  // 浮动弹层（选区译文 / 批注编辑）拖动：按住标题栏自由移动，按钮点击不触发拖动。
  const popupDragRef = useRef<{
    kind: 'translation' | 'annotation' | 'quickask'
    startX: number
    startY: number
    originLeft: number
    originTop: number
  } | null>(null)

  useEffect(() => {
    const move = (event: globalThis.PointerEvent) => {
      const drag = popupDragRef.current
      if (!drag) return
      const maxLeft = Math.max(4, window.innerWidth - 80)
      const maxTop = Math.max(4, window.innerHeight - 48)
      const left = Math.min(maxLeft, Math.max(4, drag.originLeft + event.clientX - drag.startX))
      const top = Math.min(maxTop, Math.max(4, drag.originTop + event.clientY - drag.startY))
      if (drag.kind === 'translation') {
        setSelectionTranslation((previous) =>
          previous ? { ...previous, left, top, detached: true } : previous
        )
      } else if (drag.kind === 'annotation') {
        setAnnotationPopup((previous) =>
          previous ? { ...previous, left, top, detached: true } : previous
        )
      } else {
        setQuickAsk((previous) => (previous ? { ...previous, left, top } : previous))
      }
    }
    const up = () => {
      popupDragRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [])

  // 原地问 AI 浮框：订阅对应请求的答案流（面板把同一条助手消息的状态回传过来）
  const quickAskRequestId = quickAsk?.phase === 'answer' ? quickAsk.requestId ?? null : null
  useEffect(() => {
    if (quickAskRequestId === null) {
      setQuickAskUpdate(null)
      return
    }
    setQuickAskUpdate(getQuickAskUpdate(quickAskRequestId))
    return subscribeQuickAskUpdate(quickAskRequestId, (update) => setQuickAskUpdate(update))
  }, [quickAskRequestId])

  useEffect(() => {
    return () => {
      if (shotNoticeTimerRef.current) window.clearTimeout(shotNoticeTimerRef.current)
    }
  }, [])

  const startPopupDrag = (
    kind: 'translation' | 'annotation' | 'quickask',
    event: ReactPointerEvent<HTMLElement>,
    left: number,
    top: number
  ) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, textarea, input, select, a')) return
    event.preventDefault()
    event.stopPropagation()
    popupDragRef.current = {
      kind,
      startX: event.clientX,
      startY: event.clientY,
      originLeft: left,
      originTop: top
    }
  }

  // 左侧栏：宽度 / 上次使用的栏目 / 展开状态分别记忆，下次打开文献保持一致
  useEffect(() => {
    localStorage.setItem(READER_LEFT_WIDTH_KEY, String(leftWidth))
  }, [leftWidth])

  useEffect(() => {
    localStorage.setItem(READER_LEFT_TOOL_KEY, leftTool)
  }, [leftTool])

  useEffect(() => {
    localStorage.setItem(READER_LEFT_OPEN_KEY, leftOpen ? '1' : '0')
  }, [leftOpen])

  // 左侧栏拖动：面板在按钮条右侧，向右拖变宽
  useEffect(() => {
    const move = (event: globalThis.PointerEvent) => {
      const start = leftResizeRef.current
      if (!start) return
      const max = measureMaxReaderLeftWidth(detailWidth)
      const next = Math.max(
        READER_LEFT_MIN_WIDTH,
        Math.min(max, start.width + (event.clientX - start.x))
      )
      setLeftWidth(next)
    }
    const up = () => {
      leftResizeRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [detailWidth])

  // 窗口缩放时收敛宽度，保证中间阅读区始终留出空间。
  useEffect(() => {
    const onResize = () => {
      onDetailWidthChange?.(
        Math.min(detailWidth, measureMaxReaderDetailWidth(READER_DETAIL_MIN_WIDTH))
      )
      setLeftWidth((current) => Math.min(current, measureMaxReaderLeftWidth(detailWidth)))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [detailWidth, onDetailWidthChange])

  // 加载 PDF：读取页面尺寸、目录，并保持阅读会话。切换到译文 PDF 时按同一流程重载。
  const loadDocument = useCallback(() => {
    let cancelled = false
    let loadingTask: ReturnType<typeof createPdfLoadingTask> | null = null
    const load = async () => {
      // 每次重载（切换原文/译文、重试）都先清掉上一次的失败提示，避免旧错误把人困死。
      setLoading(true)
      setError('')
      let bytes: Uint8Array
      try {
        bytes =
          showTranslated && translatedPdfBytes
            ? translatedPdfBytes
            : new Uint8Array(await file.arrayBuffer())
      } catch (err) {
        if (!cancelled) {
          setLoading(false)
          setError(reportPdfError('read', err, fileName))
        }
        return
      }
      let pdf: PdfDocument
      try {
        loadingTask = createPdfLoadingTask(bytes)
        pdf = (await loadingTask.promise) as unknown as PdfDocument
      } catch (err) {
        if (loadingTask) void loadingTask.destroy().catch(() => undefined)
        if (!cancelled) {
          setLoading(false)
          setError(reportPdfError('parse', err, fileName))
        }
        return
      }
      if (cancelled) {
        await loadingTask.destroy()
        return
      }
      pdfRef.current = pdf
      const count = Number((pdf as unknown as { numPages: number }).numPages) || 0
      const allDims: PageDim[] = []
      try {
        for (let n = 1; n <= count; n += 1) {
          const pdfPage = await (
            pdf as unknown as { getPage: (n: number) => Promise<any> }
          ).getPage(n)
          const viewport = pdfPage.getViewport({ scale: 1 })
          allDims.push({ width: viewport.width, height: viewport.height })
        }
      } catch (err) {
        if (!cancelled) {
          setLoading(false)
          setError(reportPdfError('parse', err, fileName))
        }
        return
      }
      if (cancelled) return
      setPageCount(count)
      setDims(allDims)
      const initial = Math.min(
        count,
        Math.max(1, initialPageProp || initialStatsRef.current?.lastReadPage || 1)
      )
      pageRef.current = initial
      setPage(initial)

      const outlineSegments = await extractPdfOutline(pdf)
      if (cancelled) return
      setOutline(outlineSegments)

      // 后台构建 PDF 跳转索引（原生链接即时可用；引用/图表/参考文献索引稍后生效）
      void buildPdfNavigationIndex(pdf)
        .then((index) => {
          if (!cancelled) setNavIndex(index)
        })
        .catch((err) => {
          console.warn('[CiteWeave Reader] 构建 PDF 跳转索引失败', err)
        })

      // 默认适合宽度；在布局完成后计算。
      // 用 setTimeout(0) 而不是 requestAnimationFrame：窗口被遮挡或处于后台时，
      // Chromium 会节流甚至完全停掉 rAF，回调可能永远不触发，
      // 阅读器就会停在「正在加载 PDF…」而不渲染文本层与页面。
      // computeFit 读取 clientWidth 时会强制同步布局，因此无需再等一帧。
      window.setTimeout(() => {
        if (cancelled) return
        const fit = computeFit('width', allDims)
        setScale(fit)
        setScaleSecondary(fit)
        setFitMode('width')
        setFitModeSecondary('width')
        setLoading(false)
      }, 0)

      const session = new ReadingSession({
        pageCount: count,
        segments: outlineSegments,
        onDelta: (delta) => {
          if (!timerOffRef.current) onDeltaRef.current(delta)
        }
      })
      sessionRef.current = session
      if (timerOffRef.current) {
        session.pause()
      } else {
        session.start(initial)
      }
      setTimingStarted(true)
      if (!timerOffRef.current) {
        onDeltaRef.current({
          seconds: 0,
          page: initial,
          at: Date.now(),
          isNewPage: true,
          isNewSession: true,
          pageCount: count,
          outline: outlineSegments
        })
      }
    }
    void load()
    return () => {
      cancelled = true
      sessionRef.current?.finish()
      sessionRef.current = null
      const pdf = pdfRef.current
      pdfRef.current = null
      void (pdf as unknown as { destroy?: () => Promise<void> } | null)?.destroy?.()
      if (loadingTask) void loadingTask.destroy().catch(() => undefined)
      pageRefs.current.clear()
      textCacheRef.current = null
      aiTextCacheRef.current = null
      searchGeneration.current++
    }
  }, [file, fileName, initialPageProp, computeFit, showTranslated, translatedPdfBytes, reloadToken])

  useEffect(() => loadDocument(), [loadDocument])

  // 心跳结算 + 失焦暂停（沿用原有阅读计时规则）。
  useEffect(() => {
    const timer = window.setInterval(() => sessionRef.current?.tick(), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    const pause = () => {
      if (timerOffRef.current) return
      sessionRef.current?.pause()
      setPaused(true)
    }
    const resume = () => {
      if (timerOffRef.current) return
      sessionRef.current?.resume()
      setPaused(false)
    }
    const handleVisibility = () => (document.hidden ? pause() : resume())
    document.addEventListener('visibilitychange', handleVisibility)
    window.addEventListener('blur', pause)
    window.addEventListener('focus', resume)
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility)
      window.removeEventListener('blur', pause)
      window.removeEventListener('focus', resume)
    }
  }, [])

  // 容器尺寸变化时，如果处于「适合宽度/整页」则重新计算缩放。
  // 拖动分栏分隔条时暂停重算，避免每一帧都触发整本 PDF 重绘造成卡顿。
  useEffect(() => {
    if (dims.length === 0) return
    const roots = [scrollRef.current, scrollRef2.current].filter(
      (root): root is HTMLDivElement => Boolean(root)
    )
    if (roots.length === 0) return
    const observer = new ResizeObserver((entries) => {
      if (splitResizeRef.current) return
      for (const entry of entries) {
        if (entry.target === scrollRef.current) {
          const mode = fitModeRef.current
          if (mode === 'custom') continue
          const next = computeFit(mode, dimsRef.current, scrollRef.current)
          setScale((current) => (Math.abs(current - next) > 0.005 ? next : current))
        } else if (entry.target === scrollRef2.current) {
          if (fitModeSecondary === 'custom') continue
          const next = computeFit(fitModeSecondary, dimsRef.current, scrollRef2.current)
          setScaleSecondary((current) => (Math.abs(current - next) > 0.005 ? next : current))
        }
      }
    })
    roots.forEach((root) => observer.observe(root))
    return () => observer.disconnect()
  }, [dims, computeFit, splitMode, fitModeSecondary])

  const goToPage = useCallback(
    (next: number) => {
      const clamped = Math.min(pageCount || 1, Math.max(1, next))
      pageRef.current = clamped
      setPage(clamped)
      sessionRef.current?.setPage(clamped)
      const root = scrollRef.current
      const element = pageRefs.current.get(clamped)
      if (root && element) {
        const top =
          element.getBoundingClientRect().top -
          root.getBoundingClientRect().top +
          root.scrollTop -
          12
        root.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
      }
    },
    [pageCount]
  )

  // 打开阅读器时定位到指定页（从参考文献「PDF 第 N 页」、搜索或外部跳转进入）。
  // 页面容器需要等 dims/scale 应用后才具备尺寸，因此轮询等待布局完成再滚动。
  const initialPageScrolledRef = useRef(false)
  useEffect(() => {
    if (initialPageScrolledRef.current || loading || pageCount <= 0 || dims.length === 0) return
    const target = Math.min(
      pageCount,
      Math.max(1, initialPageProp || initialStatsRef.current?.lastReadPage || 1)
    )
    if (target <= 1) {
      initialPageScrolledRef.current = true
      return
    }
    let cancelled = false
    let attempts = 0
    let timer = 0
    const tryScroll = () => {
      if (cancelled) return
      const root = scrollRef.current
      const element = pageRefs.current.get(target)
      if (root && element && element.offsetHeight > 0) {
        const top =
          element.getBoundingClientRect().top -
          root.getBoundingClientRect().top +
          root.scrollTop -
          12
        root.scrollTo({ top: Math.max(0, top), behavior: 'auto' })
        initialPageScrolledRef.current = true
        return
      }
      if (attempts < 40) {
        attempts += 1
        timer = window.setTimeout(tryScroll, 50)
      }
    }
    timer = window.setTimeout(tryScroll, 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, pageCount, dims, scale, initialPageProp])

  // 从左侧「批注」列表定位批注：跳到所在页；文本批注只选中（不弹旧编辑框），其他批注打开编辑弹层。
  const handleSelectAnnotationFromSidebar = (id: string, targetPage: number) => {
    const changed = targetPage !== pageRef.current
    setActiveAnnotationId(id)
    setSelectionPopupOpen(false)
    setContextMenu(null)
    setAnnotationColorPop(null)
    setSelectedFullStrokeIds([])
    if (changed) goToPage(targetPage)
    const reveal = (attempt: number) => {
      const annotation = annotationsRef.current.find((item) => item.id === id)
      if (!annotation) return
      const pageElement = pageRefs.current.get(targetPage)
      if (pageElement) {
        if (annotation.kind === 'text') {
          setAnnotationPopup(null)
          const target = pageElement.querySelector(
            `[data-annotation-id="${CSS.escape(id)}"]`
          ) as HTMLElement | null
          target?.scrollIntoView({ block: 'center', inline: 'nearest' })
          return
        }
        const pageRect = pageElement.getBoundingClientRect()
        const first = [...annotation.rects].sort((a, b) => a.y - b.y || a.x - b.x)[0]
        const left = pageRect.left + (first?.x ?? 0) * pageRect.width
        const top = pageRect.top + (first?.y ?? 0) * pageRect.height
        const right = left + Math.max(24, (first?.w ?? 0.1) * pageRect.width)
        const bottom = top + Math.max(14, (first?.h ?? 0.03) * pageRect.height)
        openAnnotationPopup(id, targetPage, { left, top, right, bottom })
        return
      }
      if (attempt < 6) window.setTimeout(() => reveal(attempt + 1), 120)
    }
    window.setTimeout(() => reveal(0), changed ? 180 : 0)
  }

  // 与统一「笔记」弹窗联动：批注存储变化时刷新本视图（左侧栏随之更新），并响应弹窗的定位请求。
  const locateAnnotationRef = useRef(handleSelectAnnotationFromSidebar)
  locateAnnotationRef.current = handleSelectAnnotationFromSidebar
  useEffect(() => {
    const onAnnotationsChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string }>).detail
      if (detail?.docKey && detail.docKey !== annotationKey) return
      const loaded = loadReaderAnnotations(annotationKey)
      annotationsRef.current = loaded
      setAnnotations(loaded)
    }
    const onLocate = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string; id?: string; page?: number }>).detail
      if (!detail?.id || detail.docKey !== annotationKey) return
      locateAnnotationRef.current(detail.id, Math.max(1, Number(detail.page) || 1))
    }
    window.addEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onAnnotationsChanged)
    window.addEventListener(READER_ANNOTATION_LOCATE_EVENT, onLocate)
    return () => {
      window.removeEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onAnnotationsChanged)
      window.removeEventListener(READER_ANNOTATION_LOCATE_EVENT, onLocate)
    }
  }, [annotationKey])

  /** 按住空格，或按住 Ctrl（macOS 也支持 ⌘）后左键抓住 PDF 拖动平移；松开恢复选字。触屏/手写笔仍可直接拖。 */
  const startPanePan = (
    event: ReactPointerEvent<HTMLDivElement>,
    root: HTMLDivElement | null,
    pane: 'primary' | 'secondary'
  ) => {
    if (!root) return
    const modifierPan = event.ctrlKey || event.metaKey
    const panRequested = spacePanHeldRef.current || modifierPan
    if (event.pointerType === 'mouse') {
      if (event.button !== 0) return
      if (!panRequested) return
    }
    const target = event.target as HTMLElement | null
    if (!target) return
    if (
      target.closest(
        'input, textarea, select, button, a, [contenteditable="true"], .cw-reader-annotation-text-item, .cw-reader-annotation-text-frame, .cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-frame, .cw-reader-annotation-handle, .cw-reader-annotation-end, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger, .cw-reader-annotation-font-trigger, .cw-reader-annotation-marker, .cw-reader-hotspot, .cw-reader-pdf-write-layer, .cw-reader-area-tool-layer, .cw-reader-text-tool-layer, .cw-reader-context-menu, .cw-reader-annotation-color-pop, .cw-reader-annotation-font-pop, .cw-reader-fullstroke-frame, .cw-reader-fullstroke-delete'
      )
    ) {
      return
    }
    // 未按住平移修饰键时，正文文本层仍用于选字，不在这里接管拖动
    if (!panRequested && target.closest('.cw-reader-text-layer span')) return
    if (!panRequested && target.closest('.cw-reader-bilingual-text')) return
    // 按住 Ctrl/空格拖动时阻止浏览器开始选字或触发原生拖拽
    if (panRequested) event.preventDefault()
    const startX = event.clientX
    const startY = event.clientY
    const startLeft = root.scrollLeft
    const startTop = root.scrollTop
    let moved = false
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      if (!moved && Math.hypot(dx, dy) < 3) return
      if (!moved) {
        moved = true
        root.classList.add('is-panning')
        setPanningPane(pane)
      }
      ev.preventDefault()
      root.scrollLeft = startLeft - dx
      root.scrollTop = startTop - dy
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      if (moved) {
        suppressClickRef.current = true
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 80)
      }
      root.classList.remove('is-panning')
      setPanningPane((current) => (current === pane ? null : current))
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  // 跳转到指定页的垂直位置（引用条目 / 图表标题），并短暂高亮目标页。
  // 从正文引用跳到参考文献时，额外高亮整条参考文献（多行引文覆盖全部续行）。
  const jumpToTarget = useCallback(
    (target: number, yRatio?: number, referenceNumber?: string) => {
      const clamped = Math.min(pageCount || 1, Math.max(1, target))
      pageRef.current = clamped
      setPage(clamped)
      sessionRef.current?.setPage(clamped)
      if (referenceNumber) {
        setHighlightedReference({ page: clamped, number: referenceNumber })
        if (referenceFlashTimerRef.current) window.clearTimeout(referenceFlashTimerRef.current)
        referenceFlashTimerRef.current = window.setTimeout(() => {
          setHighlightedReference((current) =>
            current && current.page === clamped && current.number === referenceNumber ? null : current
          )
        }, 2600)
      }
      const root = scrollRef.current
      const element = pageRefs.current.get(clamped)
      if (root && element) {
        const pageTop =
          element.getBoundingClientRect().top -
          root.getBoundingClientRect().top +
          root.scrollTop
        const offset =
          typeof yRatio === 'number'
            ? Math.max(0, Math.min(1, yRatio)) * element.offsetHeight -
              Math.min(180, root.clientHeight * 0.25)
            : -12
        root.scrollTo({ top: Math.max(0, pageTop + offset), behavior: 'auto' })
      }
      setFlashPage(clamped)
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current)
      flashTimerRef.current = window.setTimeout(() => {
        setFlashPage((current) => (current === clamped ? null : current))
      }, 1500)
    },
    [pageCount]
  )

  useEffect(() => {
    return () => {
      if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current)
      if (referenceFlashTimerRef.current) window.clearTimeout(referenceFlashTimerRef.current)
    }
  }, [])

  const handleScroll = useCallback(() => {
    const root = scrollRef.current
    if (!root) return
    const rootRect = root.getBoundingClientRect()
    const anchor = rootRect.top + root.clientHeight * 0.35
    let current = pageRef.current
    for (let n = 1; n <= pageCount; n += 1) {
      const element = pageRefs.current.get(n)
      if (!element) continue
      const rect = element.getBoundingClientRect()
      if (rect.top <= anchor && rect.bottom >= anchor) {
        current = n
        break
      }
      if (rect.top <= anchor) current = n
    }
    if (current !== pageRef.current) {
      pageRef.current = current
      setPage(current)
      sessionRef.current?.setPage(current)
    }
  }, [pageCount])

  const applyZoomPane = useCallback((
    pane: 'primary' | 'secondary',
    value: number,
    mode: 'width' | 'page' | 'custom' = 'custom'
  ) => {
    if (pane === 'secondary') {
      setFitModeSecondary(mode)
      setScaleSecondary(clampScale(value))
      return
    }
    setFitMode(mode)
    setScale(clampScale(value))
  }, [])

  const applyZoom = useCallback((value: number, mode: 'width' | 'page' | 'custom' = 'custom') => {
    applyZoomPane('primary', value, mode)
  }, [applyZoomPane])

  const zoomByPane = useCallback((pane: 'primary' | 'secondary', delta: number) => {
    if (pane === 'secondary') {
      setFitModeSecondary('custom')
      setScaleSecondary((current) => clampScale(Number((current + delta).toFixed(2))))
      return
    }
    setFitMode('custom')
    setScale((current) => clampScale(Number((current + delta).toFixed(2))))
  }, [])

  const zoomBy = useCallback((delta: number) => {
    zoomByPane('primary', delta)
  }, [zoomByPane])

  const finishSplitDrag = useCallback(() => {
    splitResizeRef.current = null
    if (fitModeRef.current !== 'custom' && scrollRef.current) {
      const next = computeFit(fitModeRef.current, dimsRef.current, scrollRef.current)
      setScale((current) => (Math.abs(current - next) > 0.005 ? next : current))
    }
    if (fitModeSecondary !== 'custom' && scrollRef2.current) {
      const next = computeFit(fitModeSecondary, dimsRef.current, scrollRef2.current)
      setScaleSecondary((current) => (Math.abs(current - next) > 0.005 ? next : current))
    }
  }, [computeFit, fitModeSecondary])

  // 开启 / 关闭全文对照时重新适配（当前为「适合宽度 / 整页」时），保证原文页 + 译文页并排完整可见。
  useEffect(() => {
    const mode = fitModeRef.current
    if (mode !== 'custom') {
      const next = computeFit(mode, dimsRef.current)
      setScale((current) => (Math.abs(current - next) > 0.005 ? next : current))
    }
    if (fitModeSecondary !== 'custom' && scrollRef2.current) {
      const next = computeFit(fitModeSecondary, dimsRef.current, scrollRef2.current)
      setScaleSecondary((current) => (Math.abs(current - next) > 0.005 ? next : current))
    }
  }, [translateOpen, bilingualFallbackActive, splitMode, fitModeSecondary, computeFit])

  const runSearch = useCallback(
    async (rawQuery: string) => {
      const generation = ++searchGeneration.current
      const query = rawQuery.trim()
      const needle = searchKey(query)
      setSearchQuery(query)
      if (!needle) {
        setSearching(false)
        setSearchHits([])
        setSearchIndex(-1)
        return
      }
      const pdf = pdfRef.current
      if (!pdf) return
      setSearching(true)
      try {
        textCacheRef.current ??= file
          .arrayBuffer()
          .then((bytes) => window.api.pdfPageTexts(new Uint8Array(bytes)))
          .then((pages) => pages.map(searchKey))
        const pages = await textCacheRef.current
        if (generation !== searchGeneration.current || pdf !== pdfRef.current) return
        const hits: SearchHit[] = []
        for (let n = 1; n <= pages.length; n += 1) {
          const text = pages[n - 1]
          let offset = 0
          while (offset <= text.length) {
            const found = text.indexOf(needle, offset)
            if (found < 0) break
            hits.push({ page: n, offset: found })
            offset = found + Math.max(1, needle.length)
          }
        }
        setSearchHits(hits)
        if (hits.length === 0) {
          setSearchIndex(-1)
          return
        }
        let target = hits.findIndex((hit) => hit.page >= pageRef.current)
        if (target < 0) target = 0
        setSearchIndex(target)
        goToPage(hits[target].page)
      } catch (err) {
        if (generation !== searchGeneration.current) return
        textCacheRef.current = null
        console.warn('[CiteWeave Reader] 搜索失败', err)
      } finally {
        if (generation === searchGeneration.current) setSearching(false)
      }
    },
    [goToPage, file]
  )

  const stepSearch = useCallback(
    (direction: 1 | -1) => {
      if (searchHits.length === 0) return
      const base = searchIndex < 0 ? 0 : searchIndex
      const nextIndex = (base + direction + searchHits.length) % searchHits.length
      setSearchIndex(nextIndex)
      goToPage(searchHits[nextIndex].page)
    },
    [goToPage, searchHits, searchIndex]
  )

  const handleSearchSubmit = () => {
    const query = searchInput.trim()
    if (!query) {
      setSearchQuery('')
      setSearchHits([])
      setSearchIndex(-1)
      return
    }
    if (query === searchQuery && searchHits.length > 0) {
      stepSearch(1)
      return
    }
    void runSearch(query)
  }

  // 键盘：Enter 进入沉浸、Esc 退出沉浸/逐层关闭、方向键翻页、Ctrl+F 搜索、Ctrl +/- 缩放、Ctrl+0 适合宽度。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (fullWriteActive || whiteboardOpen) return
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault()
        setMindMapModalOpen((previous) => !previous)
        return
      }
      if (mindMapModalOpen) return
      if (event.key === 'Escape') {
        // 沉浸模式下 Esc 只退出沉浸，不关闭阅读器。
        if (immersive) {
          event.preventDefault()
          setImmersive(false)
          return
        }
        // Esc 逐层关闭：问 AI 浮框 → 右键菜单 → 颜色层 → 批注弹层 → 翻译弹层 → 选区工具条 → 文本工具 → 全文翻译 → 阅读器
        if (quickAsk) {
          setQuickAsk(null)
          setQuickAskUpdate(null)
          return
        }
        if (contextMenu) {
          setContextMenu(null)
          return
        }
        if (annotationColorPop) {
          setAnnotationColorPop(null)
          return
        }
        if (textFontPop) {
          setTextFontPop(null)
          return
        }
        if (annotationPopup) {
          closeAnnotationPopup()
          return
        }
        if (selectionTranslation) {
          setSelectionTranslation(null)
          return
        }
        if (selectionPopupOpen) {
          setSelectionPopupOpen(false)
          return
        }
        if (textToolActive) {
          setTextToolActive(false)
          return
        }
        if (areaToolActive) {
          setAreaToolActive(false)
          return
        }
        if (translateOpen) {
          setTranslateOpen(false)
          return
        }
        const target = event.target as HTMLElement | null
        if (
          target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
        ) {
          target.blur()
          return
        }
        onClose()
        return
      }
      if (
        event.key === 'Enter' &&
        !immersive &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !annotationPopup &&
        !selectionTranslation &&
        !translateOpen
      ) {
        const target = event.target as HTMLElement | null
        const typing = target?.isContentEditable ||
          target?.tagName === 'INPUT' ||
          target?.tagName === 'TEXTAREA'
        const actionable = target?.closest('button, [role="button"], a')
        if (!typing && !actionable) {
          event.preventDefault()
          setImmersive(true)
          return
        }
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        return
      }
      const target = event.target as HTMLElement | null
      if (isTypingElement(target)) return
      // 更多菜单快捷键：Alt+L 分栏 / Alt+A 截图问 AI / Alt+W 自由写 PDF / Alt+B 悬浮白板
      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        const code = event.code
        if (code === 'KeyL') {
          event.preventDefault()
          cycleSplit()
          return
        }
        if (code === 'KeyA') {
          event.preventDefault()
          if (!shotBusy && !shotOverlay) {
            if (shotArmed) setShotArmed(false)
            else {
              setShotAnchor({ x: window.innerWidth - 64, y: 56 })
              setShotArmed(true)
              showShotNotice('')
            }
          }
          return
        }
        if (code === 'KeyW') {
          event.preventDefault()
          enterPdfWrite()
          return
        }
        if (code === 'KeyB') {
          event.preventDefault()
          openWhiteboard()
          return
        }
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (activeAnnotationId) {
          const annotation = annotationsRef.current.find((item) => item.id === activeAnnotationId)
          if (annotation && editingTextId !== annotation.id) {
            event.preventDefault()
            handleDeleteAnnotation(annotation.id)
            return
          }
        }
        if (selectedFullStrokeIds.length > 0) {
          event.preventDefault()
          handleFullStrokeEraseIds(selectedFullStrokeIds)
          return
        }
      }
      if ((event.ctrlKey || event.metaKey) && (event.key === '=' || event.key === '+')) {
        event.preventDefault()
        zoomBy(0.15)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key === '-') {
        event.preventDefault()
        zoomBy(-0.15)
        return
      }
      if ((event.ctrlKey || event.metaKey) && event.key === '0') {
        event.preventDefault()
        applyZoom(computeFit('width', dimsRef.current), 'width')
        return
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault()
        goToPage(pageRef.current + 1)
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        goToPage(pageRef.current - 1)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [
    activeAnnotationId,
    annotationColorPop,
    annotationPopup,
    applyZoom,
    areaToolActive,
    closeAnnotationPopup,
    computeFit,
    contextMenu,
    cycleSplit,
    editingTextId,
    enterPdfWrite,
    fullWriteActive,
    goToPage,
    handleDeleteAnnotation,
    handleFullStrokeErase,
    handleFullStrokeEraseIds,
    immersive,
    mindMapModalOpen,
    onClose,
    openWhiteboard,
    quickAsk,
    selectedFullStrokeIds,
    selectionPopupOpen,
    selectionTranslation,
    textFontPop,
    shotArmed,
    shotBusy,
    shotOverlay,
    showShotNotice,
    textToolActive,
    translateOpen,
    whiteboardOpen,
    zoomBy
  ])

  // 按住空格临时进入抓手平移模式（松开恢复选字）；输入框、按钮、批注编辑器内不接管空格。
  useEffect(() => {
    const release = () => {
      if (!spacePanHeldRef.current) return
      spacePanHeldRef.current = false
      setSpacePanHeld(false)
    }
    const isSpaceKey = (event: KeyboardEvent) => event.code === 'Space' || event.key === ' '
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isSpaceKey(event)) return
      if (document.querySelector('.cw-mindmap-modal-backdrop')) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (isTypingElement(target)) return
      if (target?.closest('button, a, select, [role="button"], [contenteditable="true"]')) return
      if (!spacePanHeldRef.current) {
        spacePanHeldRef.current = true
        setSpacePanHeld(true)
      }
      event.preventDefault()
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (!isSpaceKey(event) || !spacePanHeldRef.current) return
      release()
      event.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', release)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', release)
      if (spacePanHeldRef.current) {
        spacePanHeldRef.current = false
        setSpacePanHeld(false)
      }
    }
  }, [])

  // 按住 Ctrl/⌘ 时同样提示抓手光标（甚至无需按空格即可左键拖动平移），松开或失焦立即恢复。
  useEffect(() => {
    const isModifierKey = (event: KeyboardEvent) => event.key === 'Control' || event.key === 'Meta'
    const onKeyDown = (event: KeyboardEvent) => {
      if (isModifierKey(event)) setModifierPanHeld(true)
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (isModifierKey(event)) setModifierPanHeld(false)
    }
    const onBlur = () => setModifierPanHeld(false)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  // PDF 直写模式：Esc 退出；Backspace/Delete 删除选中笔迹；Enter 定位上次书写位置，连续按依次回看更早位置。
  useEffect(() => {
    if (!fullWriteActive) return
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        exitFullWrite()
        return
      }
      const target = event.target as HTMLElement | null
      if (isTypingElement(target)) return
      if (event.key === 'Backspace' || event.key === 'Delete') {
        if (selectedFullStrokeIds.length > 0) {
          event.preventDefault()
          handleFullStrokeEraseIds(selectedFullStrokeIds)
          return
        }
        if (activeAnnotationId) {
          const annotation = annotationsRef.current.find((item) => item.id === activeAnnotationId)
          if (annotation) {
            event.preventDefault()
            handleDeleteAnnotation(annotation.id)
          }
        }
        return
      }
      if (event.key !== 'Enter') return
      const list = fullStrokesRef.current
      if (list.length === 0) {
        setFullWriteNotice('还没有书写内容')
        return
      }
      event.preventDefault()
      const currentIndex = fullLocate?.index ?? null
      const nextIndex =
        currentIndex === null ? list.length - 1 : (currentIndex - 1 + list.length) % list.length
      const stroke = list[nextIndex]
      const page = stroke.page ?? 1
      const lastPoint = stroke.points[stroke.points.length - 1]
      setFullLocate({ page, id: stroke.id, index: nextIndex })
      setFullWriteNotice(`定位到第 ${nextIndex + 1}/${list.length} 处书写（再按 Enter 看更早一处）`)
      const scroller = scrollRef.current
      const pageEl = scroller?.querySelector(
        `.cw-reader-page[data-page="${page}"]`
      ) as HTMLElement | null
      if (scroller && pageEl && lastPoint) {
        const scrollerRect = scroller.getBoundingClientRect()
        const pageRect = pageEl.getBoundingClientRect()
        const targetTop =
          scroller.scrollTop +
          (pageRect.top - scrollerRect.top) +
          lastPoint.y * pageRect.height -
          scroller.clientHeight / 2
        scroller.scrollTo({ top: Math.max(0, targetTop), behavior: 'smooth' })
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [
    activeAnnotationId,
    exitFullWrite,
    fullLocate,
    fullWriteActive,
    handleDeleteAnnotation,
    handleFullStrokeErase,
    handleFullStrokeEraseIds,
    selectedFullStrokeIds
  ])

  // 以 Ctrl+滚轮缩放（普通滚轮保持滚动）；分栏时两栏各自独立缩放。
  useEffect(() => {
    const attach = (root: HTMLDivElement | null, pane: 'primary' | 'secondary') => {
      if (!root) return () => undefined
      const onWheel = (event: WheelEvent) => {
        if (!(event.ctrlKey || event.metaKey)) {
          // 普通滚动不关闭浮层：选区工具条 / 翻译弹层 / 批注弹层都会跟着锚点移动，
          // 这里只收起与滚动无关的临时菜单与调色弹框。
          setAnnotationColorPop(null)
          setContextMenu(null)
          return
        }
        event.preventDefault()
        zoomByPane(pane, event.deltaY < 0 ? 0.12 : -0.12)
      }
      root.addEventListener('wheel', onWheel, { passive: false })
      return () => root.removeEventListener('wheel', onWheel)
    }
    const detachPrimary = attach(scrollRef.current, 'primary')
    const detachSecondary = attach(scrollRef2.current, 'secondary')
    return () => {
      detachPrimary()
      detachSecondary()
    }
  }, [zoomByPane, loading, splitMode, annotationPopup, selectionPopupOpen, selectionTranslation, closeAnnotationPopup])

  // 划词翻译弹层：页面滚动时跟着选区移动，不再一滚就消失（手动拖走后停在原处）。
  const translationOpen = Boolean(selectionTranslation)
  const translationPage = selectionTranslation?.page
  const translationDetached = Boolean(selectionTranslation?.detached)
  useEffect(() => {
    if (!translationOpen || translationDetached || !translationPage) return
    const root = scrollRef.current
    if (!root) return
    const follow = () => {
      setSelectionTranslation((previous) => {
        if (!previous || previous.detached || previous.rects.length === 0) return previous
        const pageElement = pageRefs.current.get(previous.page)
        if (!pageElement) return previous
        const pageRect = pageElement.getBoundingClientRect()
        const leftNorm = Math.min(...previous.rects.map((rect) => rect.x))
        const topNorm = Math.min(...previous.rects.map((rect) => rect.y))
        const rightNorm = Math.max(...previous.rects.map((rect) => rect.x + rect.w))
        const bottomNorm = Math.max(...previous.rects.map((rect) => rect.y + rect.h))
        const anchor: FloatingAnchor = {
          left: pageRect.left + leftNorm * pageRect.width,
          top: pageRect.top + topNorm * pageRect.height,
          right: pageRect.left + rightNorm * pageRect.width,
          bottom: pageRect.top + bottomNorm * pageRect.height
        }
        const ps = popupScale
        const position = placeTranslationPopup(anchor, 344 * ps, 220 * ps, ps)
        if (
          Math.abs(position.left - previous.left) < 1 &&
          Math.abs(position.top - previous.top) < 1
        ) {
          return previous
        }
        return { ...previous, ...position }
      })
    }
    follow()
    root.addEventListener('scroll', follow, { passive: true })
    return () => root.removeEventListener('scroll', follow)
  }, [translationOpen, translationPage, translationDetached, popupScale, splitMode])

  // 选区工具条跟随 PDF 滚动：按选区的归一化矩形重算当前视口锚点，工具条不再停在原处。
  const selectionFollowPdf = Boolean(
    selectionPopupOpen &&
      selectionInfo &&
      !selectionInfo.bilingual &&
      !selectionInfo.fromTranslation &&
      selectionInfo.rects.length > 0
  )
  useEffect(() => {
    if (!selectionFollowPdf) return
    const root = scrollRef.current
    if (!root) return
    const follow = () => {
      setSelectionInfo((previous) => {
        if (
          !previous ||
          previous.bilingual ||
          previous.fromTranslation ||
          previous.rects.length === 0
        ) {
          return previous
        }
        const pageElement = pageRefs.current.get(previous.page)
        if (!pageElement) return previous
        const pr = pageElement.getBoundingClientRect()
        if (!(pr.width > 0) || !(pr.height > 0)) return previous
        const left = pr.left + Math.min(...previous.rects.map((rect) => rect.x)) * pr.width
        const top = pr.top + Math.min(...previous.rects.map((rect) => rect.y)) * pr.height
        const right = pr.left + Math.max(...previous.rects.map((rect) => rect.x + rect.w)) * pr.width
        const bottom = pr.top + Math.max(...previous.rects.map((rect) => rect.y + rect.h)) * pr.height
        const old = previous.anchor
        if (
          Math.abs(left - old.left) < 0.5 &&
          Math.abs(top - old.top) < 0.5 &&
          Math.abs(right - old.right) < 0.5 &&
          Math.abs(bottom - old.bottom) < 0.5
        ) {
          return previous
        }
        return { ...previous, anchor: { left, top, right, bottom } }
      })
    }
    follow()
    root.addEventListener('scroll', follow, { passive: true })
    return () => root.removeEventListener('scroll', follow)
  }, [selectionFollowPdf])

  // 在翻译浮框里划选中文时：浮框跟着滚动移动、选区也在浮框里跟着移动，下一帧按真实选区位置重算工具条锚点。
  const selectionFollowTranslationPopup = Boolean(
    selectionPopupOpen && selectionInfo?.fromTranslation
  )
  useEffect(() => {
    if (!selectionFollowTranslationPopup) return
    const root = scrollRef.current
    if (!root) return
    let frame = 0
    const syncAnchor = () => {
      const selection = window.getSelection()
      if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return
      const rect = selection.getRangeAt(0).getBoundingClientRect()
      if (!(rect.width > 0) || !(rect.height > 0)) return
      setSelectionInfo((previous) => {
        if (!previous || !previous.fromTranslation) return previous
        const old = previous.anchor
        if (
          Math.abs(rect.left - old.left) < 0.5 &&
          Math.abs(rect.top - old.top) < 0.5 &&
          Math.abs(rect.right - old.right) < 0.5 &&
          Math.abs(rect.bottom - old.bottom) < 0.5
        ) {
          return previous
        }
        return {
          ...previous,
          anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
        }
      })
    }
    const follow = () => {
      if (frame) window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        frame = 0
        syncAnchor()
      })
    }
    root.addEventListener('scroll', follow, { passive: true })
    return () => {
      root.removeEventListener('scroll', follow)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [selectionFollowTranslationPopup])

  // 批注编辑弹层跟随 PDF 滚动：按页面位移同步平移，保持贴在批注旁（手动拖走后停住）。
  const annotationPopupFollowKey = annotationPopup
    ? `${annotationPopup.id}:${annotationPopup.page}:${annotationPopup.detached ? '1' : '0'}`
    : ''
  useEffect(() => {
    if (!annotationPopupFollowKey || annotationPopupFollowKey.endsWith(':1')) return
    const root = scrollRef.current
    if (!root) return
    const follow = () => {
      setAnnotationPopup((previous) => {
        if (!previous || previous.detached || !previous.anchor) return previous
        if (typeof previous.pageLeft !== 'number' || typeof previous.pageTop !== 'number') {
          return previous
        }
        const pageElement = pageRefs.current.get(previous.page)
        if (!pageElement) return previous
        const pr = pageElement.getBoundingClientRect()
        const dx = pr.left - previous.pageLeft
        const dy = pr.top - previous.pageTop
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return previous
        const anchor: FloatingAnchor = {
          left: previous.anchor.left + dx,
          top: previous.anchor.top + dy,
          right: previous.anchor.right + dx,
          bottom: previous.anchor.bottom + dy
        }
        const annotation = annotationsRef.current.find((item) => item.id === previous.id)
        const ps = popupScale
        const position = placeFloating(
          anchor,
          322 * ps,
          (annotation?.kind === 'text' ? 312 : 236) * ps
        )
        return { ...previous, ...position, anchor, pageLeft: pr.left, pageTop: pr.top }
      })
    }
    root.addEventListener('scroll', follow, { passive: true })
    return () => root.removeEventListener('scroll', follow)
  }, [annotationPopupFollowKey, popupScale, splitMode])

  const zoomPercent = Math.round(scale * 100)
  const searchStatus = searching
    ? '搜索中…'
    : searchQuery
      ? searchHits.length > 0
        ? `${searchIndex + 1} / ${searchHits.length}`
        : '无匹配'
      : ''

  const pages = useMemo(() => {
    if (dims.length === 0) return []
    return dims.map((_, index) => index + 1)
  }, [dims])

  const annotationsByPage = useMemo(() => {
    const map = new Map<number, ReaderAnnotation[]>()
    for (const annotation of annotations) {
      // AI 写入的批注只在左侧「批注」区展示，不叠加到 PDF 页面上
      if (annotation.source === 'ai') continue
      const list = map.get(annotation.page)
      if (list) list.push(annotation)
      else map.set(annotation.page, [annotation])
    }
    return map
  }, [annotations])

  const popupAnnotation = annotationPopup
    ? (annotations.find((annotation) => annotation.id === annotationPopup.id) ?? null)
    : null
  const colorPopAnnotation = annotationColorPop
    ? (annotations.find((annotation) => annotation.id === annotationColorPop.id) ?? null)
    : null
  // 在翻译浮框的译文里划选中文后，把浮框原文区里对应的英文片段滚动到可见位置
  useEffect(() => {
    if (!selectionInfo?.fromTranslation) return
    const scrollToMark = () => {
      const box = document.querySelector<HTMLElement>('.cw-reader-translation-source-text')
      const mark = box?.querySelector<HTMLElement>('.cw-reader-translation-source-hit')
      if (!box || !mark) return
      const boxRect = box.getBoundingClientRect()
      const markRect = mark.getBoundingClientRect()
      const offset = markRect.top - boxRect.top
      const visibleHeight = Math.min(markRect.height, box.clientHeight)
      if (offset < 0 || offset + visibleHeight > box.clientHeight) {
        box.scrollTop = Math.max(0, box.scrollTop + offset - 8)
      }
    }
    // 同步滚动一次（隐藏窗口 / rAF 暂停时也能生效），下一帧再校正一次
    scrollToMark()
    const frame = window.requestAnimationFrame(scrollToMark)
    return () => window.cancelAnimationFrame(frame)
  }, [selectionInfo])

  // 在翻译浮框的译文里划选中文后，如果映射到的英文句子不在 PDF 视野内，自动滚动到该句
  useEffect(() => {
    if (!selectionInfo?.fromTranslation) return
    const timer = window.setTimeout(() => {
      const page = pageRefs.current.get(selectionInfo.page)
      const scroller = scrollRef.current
      const first = selectionInfo.rects[0]
      if (!page || !scroller || !first) return
      const pageRect = page.getBoundingClientRect()
      const scrollerRect = scroller.getBoundingClientRect()
      if (!(pageRect.height > 0) || !(scrollerRect.height > 0)) return
      const top = pageRect.top + first.y * pageRect.height
      const bottom = pageRect.top + (first.y + first.h) * pageRect.height
      const margin = 36
      if (top >= scrollerRect.top + margin && bottom <= scrollerRect.bottom - margin) return
      const target = pageRect.top + (first.y + first.h / 2) * pageRect.height
      scroller.scrollTop += target - (scrollerRect.top + scrollerRect.height / 2)
    }, 220)
    return () => window.clearTimeout(timer)
  }, [selectionInfo])

  const selectionPopupPosition = selectionInfo
    ? placeFloating(selectionInfo.anchor, 470 * popupScale, 44 * popupScale)
    : null

  const renderReaderPane = (pane: 'primary' | 'secondary') => {
    const scrollRoot = pane === 'primary' ? scrollRef : scrollRef2
    const register = pane === 'primary' ? registerRef : registerSecondaryRef
    const paneScale = pane === 'primary' ? scale : scaleSecondary
    const paneMargin = splitMode === 'none' ? '2200px 0px' : '800px 0px'
    return (
      <>
        {splitMode !== 'none' && (
          <div
            className="cw-pane-zoom"
            data-pane={pane}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              title="缩小本栏（Ctrl 滚轮）"
              onClick={() => zoomByPane(pane, -0.15)}
            >
              −
            </button>
            <span>{Math.round(paneScale * 100)}%</span>
            <button
              type="button"
              title="放大本栏（Ctrl 滚轮）"
              onClick={() => zoomByPane(pane, 0.15)}
            >
              ＋
            </button>
            <button
              type="button"
              className="cw-pane-zoom-fit"
              title="本栏适合宽度"
              onClick={() => {
                const fit = computeFit('width', dimsRef.current, scrollRoot.current)
                applyZoomPane(pane, fit, 'width')
              }}
            >
              宽
            </button>
          </div>
        )}
        <div
          className={`cw-reader-scroll ${pane === 'secondary' ? 'is-secondary' : ''} ${
            panningPane === pane ? 'is-panning' : ''
          } ${spacePanHeld || modifierPanHeld ? 'is-space-pan' : ''}`}
          ref={scrollRoot}
          onScroll={pane === 'primary' ? handleScroll : undefined}
          onPointerDown={(event) => startPanePan(event, scrollRoot.current, pane)}
          onClickCapture={(event) => {
            if (!suppressClickRef.current) return
            suppressClickRef.current = false
            event.preventDefault()
            event.stopPropagation()
          }}
        >
          {loading && <div className="cw-reader-hint">正在加载 PDF…</div>}
          {error && (
            <div className="cw-reader-hint error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="cw-reader-retry"
                onClick={() => setReloadToken((value) => value + 1)}
              >
                重试
              </button>
            </div>
          )}
          {!loading && !error && (
            <div className="cw-reader-pages">
              {pages.map((pageNumber) => {
                const dim = dims[pageNumber - 1]
                if (!dim || !pdfRef.current) return null
                return (
                  <div
                    key={pageNumber}
                    className={`cw-reader-page-row ${
                      fallbackBilingualActive && fallbackView !== 'original'
                        ? fallbackView === 'mono'
                          ? 'is-bilingual is-mono'
                          : 'is-bilingual'
                        : ''
                    }`}
                  >
                    {!(fallbackBilingualActive && fallbackView === 'mono') && (
                    <ReaderPage
                      pdf={pdfRef.current}
                      pageNumber={pageNumber}
                      baseWidth={dim.width}
                      baseHeight={dim.height}
                      scale={paneScale}
                      scrollRoot={scrollRoot}
                      rootMargin={paneMargin}
                      registerRef={register}
                      searchQuery={searchQuery}
                      navIndex={navIndex}
                      flash={flashPage === pageNumber}
                      annotations={annotationsByPage.get(pageNumber) ?? EMPTY_ANNOTATIONS}
                      activeAnnotationId={annotationPopup?.id ?? editingTextId ?? activeAnnotationId}
                      textToolActive={textToolActive}
                      areaToolActive={areaToolActive}
                      onCreateArea={handleCreateArea}
                      onAnnotationTransform={handleAnnotationTransform}
                      referenceHighlight={
                        highlightedReference?.page === pageNumber ? referenceHighlightRects : []
                      }
                      sourcePreview={
                        selectionInfo?.fromTranslation && selectionInfo.page === pageNumber
                          ? selectionInfo.rects
                          : []
                      }
                      fullWriteActive={fullWriteActive}
                      fullWriteColor={fullWriteColor}
                      fullWriteEraser={fullWriteEraser}
                      fullWriteSelectMode={fullWriteSelectMode}
                      fullStrokes={fullStrokesByPage.get(pageNumber) ?? EMPTY_FULL_STROKES}
                      locatedFullStrokeId={
                        fullLocate?.page === pageNumber ? fullLocate.id : null
                      }
                      editingTextId={editingTextId}
                      selectedFullStrokeIds={selectedFullStrokeIds.filter((id) =>
                        fullStrokesByPage
                          .get(pageNumber)
                          ?.some((stroke) => stroke.id === id)
                      )}
                      onFullStrokeCreate={handleFullStrokeCreate}
                      onFullStrokeErase={handleFullStrokeErase}
                      onFullStrokeSelect={(ids) => {
                        setSelectedFullStrokeIds(ids)
                        if (ids.length > 0) {
                          setActiveAnnotationId(null)
                          setAnnotationPopup(null)
                          setEditingTextId(null)
                          setAnnotationColorPop(null)
                        }
                      }}
                      onTextAnnotationTransform={handleTextAnnotationTransform}
                      onTextAnnotationEdit={handleTextAnnotationEdit}
                      onTextAnnotationInput={handleTextAnnotationInput}
                      onTextAnnotationEditEnd={handleTextAnnotationEditEnd}
                      onOpenAnnotationColor={handleOpenAnnotationColor}
                      onOpenAnnotationFont={handleOpenAnnotationFont}
                      onAnnotationDelete={handleDeleteAnnotation}
                      onPageContextMenu={handlePageContextMenu}
                      onPlaceText={handlePlaceText}
                      onAnnotationActivate={handleAnnotationActivate}
                      onJumpToTarget={jumpToTarget}
                      onOpenExternal={(url) => {
                        if (onNavigate) onNavigate(url)
                        else void window.api.openExternalUrl(url)
                      }}
                    />
                    )}
                    {fallbackBilingualActive && fallbackView !== 'original' && (
                      <ReaderBilingualPage
                        stateKey={bilingualStateKey(annotationKey, translateTarget)}
                        pageNumber={pageNumber}
                        width={Math.max(1, Math.round(dim.width * paneScale))}
                        height={Math.max(1, Math.round(dim.height * paneScale))}
                        pdf={pdfRef.current}
                        annotations={annotationsByPage.get(pageNumber) ?? EMPTY_ANNOTATIONS}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </>
    )
  }

  const startPdfWriteBarDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if ((event.target as HTMLElement | null)?.closest('button, input, select, textarea')) return
    event.preventDefault()
    event.stopPropagation()
    const bar = pdfWriteBarRef.current
    if (!bar) return
    const rect = bar.getBoundingClientRect()
    const startX = event.clientX
    const startY = event.clientY
    const originLeft = rect.left
    const originTop = rect.top
    const barWidth = rect.width
    setPdfWriteBarDragging(true)
    const onMove = (ev: PointerEvent) => {
      const left = Math.min(
        Math.max(8, window.innerWidth - Math.min(120, barWidth)),
        Math.max(8, originLeft + (ev.clientX - startX))
      )
      const top = Math.min(
        Math.max(8, window.innerHeight - 44),
        Math.max(8, originTop + (ev.clientY - startY))
      )
      setPdfWriteBarPos({ left: Math.round(left), top: Math.round(top) })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setPdfWriteBarDragging(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div
      className={`cw-reader-backdrop ${immersive ? 'is-immersive' : ''}`}
      onCopy={copyPdfSelection}
      onMouseDown={() => sessionRef.current?.interact()}
    >
      <div
        className="cw-reader-window"
        onMouseDown={(event) => {
          event.stopPropagation()
          sessionRef.current?.interact()
        }}
      >
        {tabs.length > 0 && (
          <ReaderTabBar
            tabs={tabs}
            activeKey={activeTabKey}
            onHome={() => (onGoLibrary ?? onClose)()}
            onSelect={(key) => onSelectTab?.(key)}
            onClose={(key) => onCloseTab?.(key)}
            onCloseAll={onCloseAllTabs}
          />
        )}
        {/* 顶栏第二行：工具栏与标签栏一样横跨整个宽度，左右侧栏都从工具栏下方开始（与 Zotero 一致） */}
        {/* 标题只在标签栏显示一次，这里不再重复，避免占用工具按钮空间 */}
        <div className="cw-reader-toolbar is-pdf">
          {/* 顶栏分组：翻页｜缩放适配｜批注｜译文｜工具，组间用细分隔线 */}
          <div className="cw-reader-pill cw-reader-pager" role="group" aria-label="翻页">
            <button
              type="button"
              onClick={() => goToPage(pageRef.current - 1)}
              disabled={page <= 1}
              title="上一页（←）"
              aria-label="上一页"
            >
              ‹
            </button>
            <input
              type="text"
              inputMode="numeric"
              value={page}
              aria-label="当前页码"
              onChange={(event) => {
                const value = Number(event.target.value.replace(/[^\d]/g, ''))
                if (Number.isFinite(value) && value >= 1 && value <= pageCount) goToPage(value)
              }}
            />
            <span className="cw-reader-pager-total">/ {pageCount || '—'}</span>
            <button
              type="button"
              onClick={() => goToPage(pageRef.current + 1)}
              disabled={page >= pageCount}
              title="下一页（→）"
              aria-label="下一页"
            >
              ›
            </button>
          </div>

          <div className="cw-reader-pill cw-reader-zoom" role="group" aria-label="缩放">
            <button type="button" onClick={() => zoomBy(-0.15)} title="缩小（Ctrl -）" aria-label="缩小">
              −
            </button>
            <span className="cw-reader-zoom-value">{zoomPercent}%</span>
            <button type="button" onClick={() => zoomBy(0.15)} title="放大（Ctrl +）" aria-label="放大">
              ＋
            </button>
          </div>

          <div className="cw-reader-pill cw-reader-fit" role="group" aria-label="页面适配">
            <button
              type="button"
              className={fitMode === 'width' ? 'active' : ''}
              onClick={() => applyZoom(computeFit('width', dimsRef.current), 'width')}
              title="适合宽度（Ctrl 0）"
            >
              宽度
            </button>
            <button
              type="button"
              className={fitMode === 'page' ? 'active' : ''}
              onClick={() => applyZoom(computeFit('page', dimsRef.current), 'page')}
              title="整页显示"
            >
              整页
            </button>
          </div>

          <span className="cw-reader-toolbar-sep" aria-hidden="true" />

          {/* 批注工具：仅文本 / 区域（高亮 / 下划线 / 注释在选中文字后的浮动工具条里，顶栏不重复） */}
          <div className="cw-reader-pill cw-reader-annotools" aria-label="批注工具">
            <button
              type="button"
              data-annotation-action="text"
              className={`cw-tool-icon ${textToolActive ? 'active' : ''}`}
              aria-label="文本批注"
              aria-pressed={textToolActive}
              title="文本批注：点击页面任意位置放置文本"
              onClick={() => {
                setTextToolActive((value) => !value)
                setAreaToolActive(false)
                setSelectionPopupOpen(false)
              }}
            >
              <UiIcon name="text" size={16} />
            </button>
            <button
              type="button"
              data-annotation-action="area"
              className={`cw-tool-icon ${areaToolActive ? 'active' : ''}`}
              aria-label="区域批注"
              aria-pressed={areaToolActive}
              title="区域批注：在页面上拖拽框选一块区域并添加评论"
              onClick={() => {
                setAreaToolActive((value) => !value)
                setTextToolActive(false)
                closeAnnotationPopup()
              }}
            >
              <UiIcon name="area" size={16} />
            </button>
          </div>

          <span className="cw-reader-toolbar-sep" aria-hidden="true" />

          {/* 译文区：全文翻译完成后显示「原文 / 译文 / 双语对照」三态切换 */}
          <div className="cw-reader-toolbar-doc">
            {showTranslatedSwitch && (
              <div className="cw-reader-view-switch" role="group" aria-label="原文与译文切换">
                <button
                  type="button"
                  className={activeReaderView === 'original' ? 'active' : ''}
                  data-action="view-original"
                  aria-pressed={activeReaderView === 'original'}
                  onClick={() => selectReaderView('original')}
                  title="查看原文"
                >
                  原文
                </button>
                <button
                  type="button"
                  className={activeReaderView === 'mono' ? 'active' : ''}
                  data-action="view-translation"
                  aria-pressed={activeReaderView === 'mono'}
                  onClick={() => selectReaderView('mono')}
                  title="仅查看译文"
                >
                  译文
                </button>
                <button
                  type="button"
                  className={activeReaderView === 'bilingual' ? 'active' : ''}
                  data-action="view-bilingual"
                  aria-pressed={activeReaderView === 'bilingual'}
                  onClick={() => selectReaderView('bilingual')}
                  title="原文与译文对照"
                >
                  双语对照
                </button>
              </div>
            )}
            <button
              type="button"
              className={`cw-reader-btn cw-reader-translate-toggle ${translateOpen ? 'active' : ''}`}
              data-action="full-translate"
              aria-pressed={translateOpen}
              onClick={() => {
                if (translateOpen) {
                  setTranslateOpen(false)
                  return
                }
                // 打开对照翻译前收起选区浮层，避免工具条与顶部控制条重叠
                clearAutoTranslateTimer()
                setSelectionPopupOpen(false)
                setSelectionTranslation(null)
                closeAnnotationPopup()
                setAreaToolActive(false)
                window.getSelection()?.removeAllRanges()
                setFallbackView('bilingual')
                setTranslateOpen(true)
              }}
              title="全文翻译：保持原版式的左右对照翻译（原文页 + 同版式译文页）"
            >
              全文翻译
            </button>
          </div>

          <span className="cw-reader-toolbar-sep" aria-hidden="true" />

          {/* 阅读入口：沉浸 / 分栏 / 截图问 AI 为图形按钮，自由写为铅笔图标下拉；快捷键随悬停提示显示 */}
          <div className="cw-reader-quick" role="group" aria-label="阅读与自由写">
            <button
              type="button"
              data-action="immersive"
              className="cw-reader-icon-tool"
              aria-label="沉浸阅读"
              title="沉浸阅读（Enter）"
              onClick={() => setImmersive(true)}
            >
              <UiIcon name="expand" size={16} />
            </button>
            <button
              type="button"
              data-action="split"
              aria-pressed={splitMode !== 'none'}
              aria-label="分栏"
              className={`cw-reader-icon-tool ${splitMode !== 'none' ? 'active' : ''}`}
              title={`分栏：关闭 / 左右 / 上下（Alt+L）${splitMode === 'lr' ? ' · 当前：左右' : splitMode === 'tb' ? ' · 当前：上下' : ''}`}
              onClick={cycleSplit}
            >
              <UiIcon name="columns" size={16} />
            </button>
            <button
              type="button"
              data-action="screenshot-ai"
              aria-pressed={shotArmed}
              aria-label="截图问 AI"
              className={`cw-reader-icon-tool ${shotArmed ? 'active' : ''}`}
              disabled={shotBusy || Boolean(shotOverlay)}
              title="截图问 AI：浮出剪刀按钮，点一下即可框选当前窗口并直接发给 AI（Alt+A）"
              onClick={(event) => handleShotArmClick(event)}
            >
              <UiIcon name="scissors" size={16} />
            </button>
            <div className="cw-reader-freewrite-wrap">
              <button
                type="button"
                data-action="freewrite-menu"
                aria-haspopup="menu"
                aria-expanded={writeMenuOpen}
                aria-label="自由写"
                className={`cw-reader-icon-tool cw-reader-freewrite-toggle ${fullWriteActive || whiteboardOpen ? 'active' : ''}`}
                title="自由写：PDF 直写（Alt+W）/ 悬浮白板（Alt+B）"
                onClick={() => setWriteMenuOpen((value) => !value)}
              >
                <UiIcon name="edit" size={16} />
                <span className="cw-reader-freewrite-caret" aria-hidden="true" />
              </button>
              {writeMenuOpen && (
                <div className="cw-reader-freewrite-menu" role="menu" aria-label="自由写">
                  <button
                    type="button"
                    role="menuitem"
                    data-freewrite-mode="pdf"
                    className={fullWriteActive ? 'is-active' : ''}
                    title="在 PDF 页面上直接书写（Alt+W）"
                    onClick={() => {
                      setWriteMenuOpen(false)
                      enterPdfWrite()
                    }}
                  >
                    <strong>PDF 直写{fullWriteActive ? ' · 进行中' : ''}</strong>
                    <span>在页面上直接书写</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-freewrite-mode="whiteboard"
                    className={whiteboardOpen ? 'is-active' : ''}
                    title="悬浮无限纸，不遮挡 PDF（Alt+B）"
                    onClick={() => {
                      setWriteMenuOpen(false)
                      openWhiteboard()
                    }}
                  >
                    <strong>悬浮白板{whiteboardOpen ? ' · 已打开' : ''}</strong>
                    <span>悬浮无限纸，不遮挡 PDF</span>
                  </button>
                </div>
              )}
            </div>
          </div>

          <div className="cw-reader-search">
            <input
              ref={searchInputRef}
              type="search"
              placeholder="搜索全文…"
              value={searchInput}
              aria-label="搜索全文"
              onChange={(event) => {
                const value = event.target.value
                setSearchInput(value)
                if (!value.trim()) {
                  searchGeneration.current++
                  setSearching(false)
                  setSearchQuery('')
                  setSearchHits([])
                  setSearchIndex(-1)
                }
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  handleSearchSubmit()
                }
              }}
            />
            {searchStatus && <span className="cw-reader-search-status">{searchStatus}</span>}
          </div>

          {!timerClosed && (
            <div className={`cw-reader-timer ${paused ? 'paused' : ''}`}>
              <span>{!timingStarted ? '加载中' : paused ? '已暂停' : '阅读计时中'}</span>
              <button
                type="button"
                className="cw-reader-timer-close"
                title="关闭阅读计时并停止阅读统计刷新"
                aria-label="关闭阅读计时"
                onClick={() => {
                  timerOffRef.current = true
                  sessionRef.current?.pause()
                  setPaused(true)
                  setTimerClosed(true)
                }}
              >
                ×
              </button>
            </div>
          )}
        </div>

        <div className="cw-reader-shell">
          <ReaderLeftSidebar
            open={leftOpen}
            tool={leftTool}
            width={leftWidth}
            outline={outline}
            page={page}
            pageCount={pageCount}
            pdf={pdfRef.current}
            dims={dims}
            docKey={docKey ?? `${recordId}:`}
            selectedText={selectedText}
            rootTitle={aiPaper?.title || fileName || '本文笔记'}
            onExpandNotes={onOpenNotesFullscreen ? () => onOpenNotesFullscreen(page) : undefined}
            onOpenMindMap={() => setMindMapModalOpen(true)}
            annotations={annotations}
            activeAnnotationId={activeAnnotationId}
            onSelectAnnotation={handleSelectAnnotationFromSidebar}
            onDeleteAnnotation={handleDeleteAnnotation}
            onTogglePinAnnotation={togglePinAnnotation}
            onUpdateAnnotation={handleUpdateAnnotation}
            terms={terms}
            terminologyPluginEnabled={termStatus.pluginEnabled}
            terminologyMode={termStatus.mode}
            termDraft={termDraft}
            onTermDraftConsumed={() => setTermDraft(null)}
            onAddTerm={addTerm}
            onRemoveTerm={removeTerm}
            onSetTerminologyMode={setTerminologyMode}
            quickNoteTarget={{
              kind: 'library',
              recordId,
              docKey: docKey ?? `${recordId}:`,
              title: aiPaper?.title || fileName || '本文',
              page
            }}
            onSelectTool={(tool) => {
              // 与右侧边栏一致：再次点击当前栏目收起面板；点另一项切换并展开
              if (leftOpen && leftTool === tool) {
                setLeftOpen(false)
                return
              }
              setLeftTool(tool)
              setLeftOpen(true)
            }}
            onResizeStart={(event) => {
              event.preventDefault()
              leftResizeRef.current = { x: event.clientX, width: leftWidth }
            }}
            onJumpToPage={goToPage}
          />
          <div className="cw-reader-stage">
            <div className="cw-reader-main">
              <ReaderTranslatePanel
                open={translateOpen}
                docKey={annotationKey}
                pdf={pdfRef.current}
                currentPage={page}
                target={translateTarget}
                onTargetChange={setTranslateTarget}
                onClose={() => setTranslateOpen(false)}
                onFallbackChange={setBilingualFallbackActive}
                getPdfBytes={loadAiPdfBytes}
                glossarySignature={termStatus.signature}
                loadCachedTranslation={loadCachedTranslation}
                onTranslatedPdf={({ bytes, mono, target, cached }) => {
                  // 阅读器内默认展示纯译文；需要时可在顶栏切换「双语对照」。
                  setTranslatedDualBytes(bytes)
                  setTranslatedMonoBytes(mono ?? null)
                  setBilingualComparison(false)
                  setShowTranslated(true)
                  textCacheRef.current = null
                  aiTextCacheRef.current = null
                  // 复用保存过的译文时不再重复落盘。
                  if (cached) return
                  // 已是译文附件时不再生成「译文的译文」。
                  if (/(?:_双语对照|_译文)\.pdf$/i.test(fileName)) return
                  const base = fileName.replace(/\.pdf$/i, '').trim() || 'document'
                  const meta = {
                    target,
                    sourceAttachmentId,
                    sourceFileName: fileName,
                    glossarySignature: termStatus.signature
                  }
                  const saveVariant = (name: string, data: Uint8Array, variant: 'mono' | 'dual'): void => {
                    void window.api
                      .saveAttachment({ recordId, fileName: name, bytes: data })
                      .then((ref) => {
                        onTranslatedPdfSaved?.(ref, { ...meta, variant })
                      })
                      .catch((error) => {
                        console.error('[CiteWeave Reader] 保存译文附件失败', error)
                      })
                  }
                  saveVariant(`${base}_双语对照.pdf`, bytes, 'dual')
                  if (mono) saveVariant(`${base}_译文.pdf`, mono, 'mono')
                }}
              />
              <div
                className={`cw-reader-split ${splitMode !== 'none' ? 'is-split' : ''}`}
                data-orientation={splitMode}
                style={
                  { '--cw-split-ratio': `${Math.round(splitRatio * 100)}%` } as CSSProperties
                }
              >
                <div className="cw-reader-split-pane pane-a">{renderReaderPane('primary')}</div>
                {splitMode !== 'none' && (
                  <>
                    <div
                      className="cw-reader-split-divider"
                      role="separator"
                      aria-orientation={splitMode === 'lr' ? 'vertical' : 'horizontal'}
                      title="拖动调节两栏大小，点击切换左右 / 上下"
                      data-action="split-divider"
                      onPointerDown={(event) => {
                        event.preventDefault()
                        event.stopPropagation()
                        event.currentTarget.setPointerCapture(event.pointerId)
                        splitDragMovedRef.current = false
                        splitResizeRef.current = {
                          start: splitMode === 'lr' ? event.clientX : event.clientY,
                          ratio: splitRatio,
                          moved: false
                        }
                      }}
                      onPointerMove={(event) => {
                        const start = splitResizeRef.current
                        if (!start) return
                        const container = event.currentTarget.parentElement
                        if (!container) return
                        const rect = container.getBoundingClientRect()
                        const size = splitMode === 'lr' ? rect.width : rect.height
                        if (size <= 0) return
                        const pointer = splitMode === 'lr' ? event.clientX : event.clientY
                        const delta = (pointer - start.start) / size
                        if (Math.abs(delta) > 0.005) {
                          start.moved = true
                          splitDragMovedRef.current = true
                        }
                        setSplitRatio(clampSplitRatio(start.ratio + delta))
                      }}
                      onPointerUp={(event) => {
                        event.currentTarget.releasePointerCapture?.(event.pointerId)
                        finishSplitDrag()
                      }}
                      onPointerCancel={(event) => {
                        event.currentTarget.releasePointerCapture?.(event.pointerId)
                        finishSplitDrag()
                      }}
                      onClick={(event) => {
                        event.stopPropagation()
                        if (splitDragMovedRef.current) {
                          splitDragMovedRef.current = false
                          return
                        }
                        flipSplit()
                      }}
                    >
                      <span className="cw-reader-split-divider-grip" />
                    </div>
                    <div className="cw-reader-split-pane pane-b">
                      {renderReaderPane('secondary')}
                    </div>
                  </>
                )}
              </div>
            </div>

          </div>

          <aside
            className="cw-reader-tool-sidebar"
            onMouseDown={(event) => event.stopPropagation()}
          >
            {rightSidebarOpen && (
              <div
                className="detail-resizer"
                role="separator"
                aria-orientation="vertical"
                title="拖动调整侧栏宽度，工具栏与阅读区同步伸缩"
                onPointerDown={(event) => {
                  event.preventDefault()
                  readerDetailResizeRef.current = { x: event.clientX, width: detailWidth }
                }}
              />
            )}
            {rightSidebarOpen && rightTool !== 'ai' && (
              <div className="cw-reader-detail-slot" style={{ width: detailWidth }}>
              {rightTool === 'detail' && (
                <div className="cw-reader-info-panel">
                  {detailPanel ?? (
                    <div className="detail-empty-hint">
                      <div className="detail-empty-hint-icon">▤</div>
                      <strong>文献信息</strong>
                      <span>{fileName}</span>
                    </div>
                  )}
                </div>
              )}
              {rightTool === 'browser' && (
                <div className="cw-reader-tool-panel">
                  <GeneralBrowserPanel
                    initialUrl={browserPendingUrl}
                    navToken={browserNavToken}
                    onClose={() => onRightToolChange?.('detail')}
                    onOpenDownloads={() => onRightToolChange?.('download')}
                    onNavigateExternal={(input) => onNavigate?.(input)}
                  />
                </div>
              )}
              {rightTool === 'download' && (
                <div className="cw-reader-tool-panel">
                  <DownloadPanel onClose={() => onRightToolChange?.('detail')} />
                </div>
              )}
              {rightTool === 'linkImport' && showLinkImport && (
                <div className="cw-reader-tool-panel">
                  <LinkImportPanel onClose={() => onRightToolChange?.('detail')} />
                </div>
              )}
              {rightTool === 'linkReader' && showLinkReader && (
                <div className="cw-reader-tool-panel">
                  <LinkReaderPanel onClose={() => onRightToolChange?.('detail')} />
                </div>
              )}
              {rightTool === 'launcher' && showLauncher && (
                <div className="cw-reader-tool-panel">
                  <DesktopLauncherPanel onOpenPlugins={() => onOpenPlugins?.()} />
                </div>
              )}
              </div>
            )}
            {/* AI 助手常驻挂载：划词 / 截图「问 AI」浮框需要在线面板承接问答（同 scope 认领请求）。
                未展开 AI 侧栏时只隐藏不卸载，避免发送问答时打开侧栏、引起整页跳动。 */}
            <div
              className="cw-reader-detail-slot cw-reader-ai-slot"
              style={{
                width: detailWidth,
                display: rightSidebarOpen && rightTool === 'ai' ? undefined : 'none'
              }}
            >
              <div className="cw-reader-tool-panel">
                <AiAssistantPanel
                    paper={{
                      recordId,
                      title: aiPaper?.title || fileName,
                      authors: aiPaper?.authors,
                      year: aiPaper?.year,
                      venue: aiPaper?.venue,
                      abstract: aiPaper?.abstract,
                      doi: aiPaper?.doi
                    }}
                    docKey={docKey || recordId}
                    currentPage={page}
                    getPageTexts={loadAiPageTexts}
                    getPdfBytes={loadAiPdfBytes}
                    tabs={(tabs ?? []).map((tab) => ({ key: tab.key, title: tab.title }))}
                    activeTabKey={activeTabKey || docKey || ''}
                    loadPaperPages={loadTabPages}
                    selectionText={selectedText}
                    onClearSelection={clearPdfSelection}
                    onJumpToPage={goToPage}
                    onOpenSettings={onOpenSettings}
                    onOpenInBrowser={onNavigate}
                    onSaveAnnotation={saveAiAnswerAsAnnotation}
                    onImportLiterature={onImportLiterature}
                  />
              </div>
            </div>
            <RightToolRail
              mode={rightSidebarOpen ? rightTool : null}
              showDetail
              showAi
              showLauncher={showLauncher}
              showLinkImport={showLinkImport}
              showLinkReader={showLinkReader}
              onSelect={(tool) => onRightToolChange?.(tool)}
              onOpenPlugins={() => onOpenPlugins?.()}
              onNavigate={(input) => onNavigate?.(input)}
            />
          </aside>
        </div>

        {/* 选中文字后的浮动工具条（参考 Zotero）：选色 + 高亮 / 下划线 / 注释 / 翻译 */}
        {selectionPopupOpen && selectionInfo && selectionPopupPosition && !textToolActive && (
          <div
            className="cw-reader-selection-toolbar"
            role="toolbar"
            aria-label="选中文字操作"
            style={{
              left: selectionPopupPosition.left,
              top: selectionPopupPosition.top,
              ...popupScaleStyle(popupScale)
            }}
            onMouseDown={(event) => {
              event.preventDefault()
              event.stopPropagation()
              clearAutoTranslateTimer()
            }}
          >
            <span className="cw-reader-selection-colors" role="group" aria-label="批注颜色">
              {ANNOTATION_COLORS.map((color) => {
                const active = annotationColor === color.value
                return (
                  <button
                    key={color.id}
                    type="button"
                    className={`cw-reader-color-dot ${active ? 'active' : ''}`}
                    style={{ background: color.value }}
                    title={`用${color.label}高亮选中文字`}
                    aria-label={`用${color.label}高亮选中文字`}
                    aria-pressed={active}
                    data-color={color.id}
                    onClick={() => {
                      // 点色点即用该颜色高亮，不需要再点一次确认
                      setAnnotationColor(color.value)
                      handleCreateAnnotation('highlight', color.value)
                    }}
                  />
                )
              })}
              <AnnotationColorWheel
                color={annotationColor || DEFAULT_ANNOTATION_COLOR}
                placement="left"
                onPick={(hex) => {
                  setAnnotationColor(hex)
                  handleCreateAnnotation('highlight', hex)
                }}
              />
            </span>
            <span className="cw-reader-selection-sep" />
            <button
              type="button"
              data-annotation-action="highlight"
              onClick={() => handleCreateAnnotation('highlight')}
              title="高亮选中文字"
            >
              高亮
            </button>
            <button
              type="button"
              data-annotation-action="underline"
              onClick={() => handleCreateAnnotation('underline')}
              title="给选中文字加下划线"
            >
              下划线
            </button>
            <button
              type="button"
              data-annotation-action="note"
              onClick={() => handleCreateAnnotation('note')}
              title="为选中文字添加注释"
            >
              注释
            </button>
            <span className="cw-reader-selection-sep" />
            <button
              type="button"
              className="cw-reader-selection-translate"
              data-annotation-action="translate"
              onClick={handleTranslateSelection}
              title="翻译选中文字"
            >
              翻译
            </button>
            <button
              type="button"
              className={`cw-reader-selection-term ${termStatus.mode === 'collect-only' ? 'is-collect-only' : ''}`}
              data-annotation-action="collect-term"
              data-term-mode={termStatus.mode}
              onClick={collectTermFromSelection}
              title={
                !termStatus.pluginEnabled
                  ? '把选中的词收藏到术语集（插件当前已关闭，不影响翻译）'
                  : termStatus.mode === 'collect-only'
                    ? '把选中的词收藏到术语集（当前为「仅收藏」，不会改变翻译）'
                    : termStatus.mode === 'term-only'
                      ? '把选中的词收藏到术语集（当前为「术语版」，翻译时按规范译名输出）'
                      : '把选中的词收藏到术语集（当前为「对照版」，译文同时显示术语译文与普通译文）'
              }
            >
              收藏术语
            </button>
            <span className="cw-reader-selection-sep" />
            <button
              type="button"
              className="cw-reader-selection-askai"
              data-annotation-action="ask-ai"
              onClick={openQuickAskFromSelection}
              title="就选中的文字向 AI 助手提问（右侧 AI 栏同步显示）"
            >
              AI 助手
            </button>
          </div>
        )}

        {/* 划词 / 截图「问 AI」原地浮框：输入 → 原地展开答案（独立于翻译弹层） */}
        {quickAsk && (
          <QuickAskPopup
            key={quickAsk.token}
            mode={quickAsk.phase}
            left={quickAsk.left}
            top={quickAsk.top}
            scale={popupScale}
            quote={quickAsk.quote}
            page={quickAsk.page}
            initialImages={quickAsk.images}
            update={quickAsk.phase === 'answer' ? quickAskUpdate : null}
            onSubmit={submitQuickAsk}
            onClose={closeQuickAsk}
            onAskAgain={quickAsk.phase === 'answer' ? askAgainFromQuickAsk : undefined}
            onHighlight={highlightQuickAsk}
            onJumpToPage={(target) => goToPage(target)}
            onStartDrag={(event) =>
              startPopupDrag('quickask', event, quickAsk.left, quickAsk.top)
            }
            onMove={(left, top) =>
              setQuickAsk((previous) => (previous ? { ...previous, left, top } : previous))
            }
          />
        )}

        {mindMapModalOpen && (
          <ReaderMindMapModal
            docKey={docKey ?? `${recordId}:`}
            title={aiPaper?.title || fileName || '本文笔记'}
            page={page}
            onJumpToPage={(target) => goToPage(target)}
            onClose={() => setMindMapModalOpen(false)}
          />
        )}

        {/* 选中文字翻译结果弹层 */}
        {selectionTranslation && (
          <div
            ref={translationPopupRef}
            className="cw-reader-translation-popup"
            role="dialog"
            aria-label="选中文字翻译"
            data-term-mode={selectionTranslation.termMode}
            data-terms-applied={selectionTranslation.termsApplied ? 'true' : 'false'}
            style={{
              left: selectionTranslation.left,
              top: selectionTranslation.top,
              width: translationBox.width,
              maxHeight: translationBox.height,
              maxWidth: Math.max(
                220,
                Math.round(
                  ((typeof window === 'undefined' ? 1280 : window.innerWidth) - 16) /
                    (popupScale || 1)
                )
              ),
              ...popupScaleStyle(popupScale)
            }}
            onMouseDown={(event) => {
              const target = event.target as HTMLElement | null
              // 译文正文允许正常拖选（用于划词高亮/批注并定位原文），其余区域仍禁止选中
              if (target?.closest('.cw-reader-translation-result')) {
                event.stopPropagation()
                return
              }
              event.preventDefault()
              event.stopPropagation()
            }}
          >
            <div
              className="cw-reader-translation-head cw-reader-popup-drag"
              title="按住标题栏拖动弹层"
              onPointerDown={(event) =>
                startPopupDrag(
                  'translation',
                  event,
                  selectionTranslation.left,
                  selectionTranslation.top
                )
              }
            >
              <strong>翻译为{selectionTranslation.target === 'zh' ? '中文' : '英文'}</strong>
              {selectionTranslation.auto && (
                <span className="cw-reader-translation-auto" title="选中英文后自动翻译">
                  自动
                </span>
              )}
              {selectionTranslation.status === 'done' &&
                termStatus.pluginEnabled &&
                selectionTranslation.termMode === 'collect-only' && (
                  <span
                    className="cw-reader-translation-mode"
                    title="术语集为「仅收藏」：术语不参与翻译，显示原来的译文"
                  >
                    仅收藏
                  </span>
                )}
              {selectionTranslation.status === 'done' &&
                selectionTranslation.termsApplied &&
                selectionTranslation.termMode !== 'collect-only' && (
                  <span
                    className="cw-reader-translation-mode is-term"
                    title="术语集已参与本次翻译"
                  >
                    {selectionTranslation.termMode === 'compare' ? '对照版' : '术语版'}
                  </span>
                )}
              {selectionTranslation.status === 'done' && selectionTranslation.source && (
                <span className="cw-reader-translation-engine">{selectionTranslation.source}</span>
              )}
              <button
                type="button"
                className="cw-reader-popup-close"
                title="关闭翻译"
                aria-label="关闭翻译"
                onClick={() => setSelectionTranslation(null)}
              >
                ×
              </button>
            </div>
            <div className="cw-reader-translation-scroll">
            {(() => {
              const fullSource = selectionTranslation.text
              const mappedSource = selectionInfo?.fromTranslation?.sourceText?.trim() ?? ''
              let hitStart = -1
              let hitEnd = -1
              if (mappedSource) {
                const exact = fullSource.indexOf(mappedSource)
                if (exact >= 0) {
                  hitStart = exact
                  hitEnd = exact + mappedSource.length
                }
              }
              return (
                <div className="cw-reader-translation-source-text">
                  {hitStart >= 0 ? (
                    <>
                      {fullSource.slice(0, hitStart)}
                      <mark className="cw-reader-translation-source-hit">
                        {fullSource.slice(hitStart, hitEnd)}
                      </mark>
                      {fullSource.slice(hitEnd)}
                    </>
                  ) : (
                    fullSource
                  )}
                </div>
              )
            })()}
            {selectionTranslation.status === 'translating' && (
              <div className="cw-reader-translation-loading">翻译中…</div>
            )}
            {selectionTranslation.status === 'error' && (
              <div className="cw-reader-translation-error">{selectionTranslation.error}</div>
            )}
            {selectionTranslation.status === 'done' &&
              (() => {
                const translation = selectionTranslation
                const appliedTerms = translation.termsApplied
                const compareBoth =
                  translation.termMode === 'compare' &&
                  appliedTerms &&
                  typeof translation.termText === 'string' &&
                  typeof translation.plainText === 'string' &&
                  translation.termText !== translation.plainText
                const termList = translation.matchedTerms
                  .map((pair) => `${pair.source} → ${pair.target}`)
                  .join('；')
                return (
                  <>
                    {compareBoth ? (
                      <>
                        <div className="cw-reader-translation-block" data-term-block="term">
                          <div className="cw-reader-translation-block-head">
                            <span className="cw-reader-translation-block-label">术语译文</span>
                            {termList && (
                              <span className="cw-reader-translation-term-hits" title={`已套用术语：${termList}`}>
                                {termList}
                              </span>
                            )}
                          </div>
                          <FormattedText
                            className="cw-reader-translation-result"
                            text={translation.termText ?? ''}
                          />
                        </div>
                        <div className="cw-reader-translation-block" data-term-block="plain">
                          <div className="cw-reader-translation-block-head">
                            <span className="cw-reader-translation-block-label is-plain">普通译文</span>
                          </div>
                          <FormattedText
                            className="cw-reader-translation-result"
                            text={translation.plainText ?? ''}
                          />
                        </div>
                      </>
                    ) : (
                      <>
                        <FormattedText
                          className="cw-reader-translation-result"
                          text={translation.translatedText}
                        />
                        {appliedTerms && termList && (
                          <div className="cw-reader-translation-term-hits" title="已套用术语">
                            已套用术语：{termList}
                          </div>
                        )}
                      </>
                    )}
                    {!appliedTerms && translation.termsMissing > 0 && (
                      <div className="cw-reader-translation-term-note is-warn">
                        翻译引擎未保留术语位置，本次已回退为普通译文。
                      </div>
                    )}
                    {appliedTerms && translation.termsMissing > 0 && (
                      <div className="cw-reader-translation-term-note is-warn">
                        部分术语未能生效（翻译引擎未保留对应位置）。
                      </div>
                    )}
                  </>
                )
              })()}
            </div>
            <div
              className="cw-reader-translation-resize"
              role="separator"
              aria-label="拖动调整翻译框大小"
              title="拖动调节翻译框宽度和高度"
              onPointerDown={startTranslationResize}
              onMouseDown={(event) => {
                event.preventDefault()
                event.stopPropagation()
              }}
            />
          </div>
        )}

        {/* 翻译操作按钮放在弹层外，避免与译文内容挤在同一个框里 */}
        {selectionTranslation &&
          selectionTranslation.status === 'done' &&
          (() => {
            const translation = selectionTranslation
            const popupHeight = translationPopupHeight || translationBox.height
            // 按钮放在翻译框下方（不放在顶部）；只有下方确实放不下时才回退到上方。
            const belowTop = translation.top + popupHeight + 6
            const actionsTop =
              belowTop + 36 <= window.innerHeight - 4
                ? belowTop
                : Math.max(8, translation.top - 36)
            return (
              <div
                className="cw-reader-translation-actions"
                data-translation-actions="true"
                style={{ left: translation.left, top: actionsTop }}
                onMouseDown={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
              >
                <button
                  type="button"
                  className="cw-reader-translation-copy cw-icon-btn"
                  aria-label="复制译文"
                  onClick={() => {
                    try {
                      void navigator.clipboard?.writeText(translation.translatedText)
                    } catch {
                      /* 剪贴板不可用 */
                    }
                  }}
                  title="复制译文"
                >
                  <UiIcon name="copy" />
                </button>
                <button
                  type="button"
                  className={`cw-reader-translation-term cw-icon-btn ${translation.termMode === 'collect-only' ? 'is-primary' : ''}`}
                  aria-label="收藏术语"
                  onClick={() =>
                    collectTermFromTranslation(translation.text, translation.translatedText)
                  }
                  title={
                    translation.termMode === 'collect-only'
                      ? '仅收藏模式：把原文与译文收藏到术语集，不会改变本次翻译'
                      : '把原文与译文收藏到术语集，下次翻译按所选方式生效'
                  }
                >
                  <UiIcon name="bookmark" />
                </button>
              </div>
            )
          })()}

        {/* 批注编辑弹层（高亮 / 下划线 / 注释 / 区域；文本批注改为 PDF 上原位编辑） */}
        {annotationPopup && popupAnnotation && popupAnnotation.kind !== 'text' && (
          <div
            className="cw-reader-annotation-popup"
            role="dialog"
            aria-label="批注编辑"
            data-annotation-id={popupAnnotation.id}
            data-annotation-kind={popupAnnotation.kind}
            style={{
              left: annotationPopup.left,
              top: annotationPopup.top,
              ...popupScaleStyle(popupScale)
            }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div
              className="cw-reader-annotation-popup-head cw-reader-popup-drag"
              title="按住标题栏拖动弹层"
              onPointerDown={(event) =>
                startPopupDrag('annotation', event, annotationPopup.left, annotationPopup.top)
              }
            >
              <span className="cw-reader-annotation-popup-title">
                <span
                  className="cw-reader-anno-swatch"
                  style={{ background: popupAnnotation.color }}
                />
                {popupAnnotation.kind === 'highlight' || popupAnnotation.kind === 'underline' ? (
                  <button
                    type="button"
                    className="cw-reader-annotation-kind-toggle"
                    data-annotation-action="convert-kind"
                    title={
                      popupAnnotation.kind === 'highlight'
                        ? '当前为高亮，点击切换为下划线'
                        : '当前为下划线，点击切换为高亮'
                    }
                    onClick={() =>
                      handleUpdateAnnotation(popupAnnotation.id, {
                        kind: popupAnnotation.kind === 'highlight' ? 'underline' : 'highlight'
                      })
                    }
                  >
                    {annotationKindLabel(popupAnnotation.kind)}
                  </button>
                ) : (
                  annotationKindLabel(popupAnnotation.kind)
                )}
                <span> · 第 {popupAnnotation.page} 页</span>
              </span>
              <span className="cw-reader-annotation-popup-colors" role="group" aria-label="批注颜色">
                {ANNOTATION_COLORS.map((color) => (
                  <button
                    key={color.id}
                    type="button"
                    className={`cw-reader-color-dot ${popupAnnotation.color === color.value ? 'active' : ''}`}
                    style={{ background: color.value }}
                    title={`改为${color.label}`}
                    aria-label={`改为${color.label}`}
                    aria-pressed={popupAnnotation.color === color.value}
                    data-color={color.id}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() =>
                      handleUpdateAnnotation(popupAnnotation.id, { color: color.value })
                    }
                  />
                ))}
                <AnnotationColorWheel
                  color={popupAnnotation.color}
                  placement="right"
                  onPick={(hex) => handleUpdateAnnotation(popupAnnotation.id, { color: hex })}
                />
              </span>
              <button
                type="button"
                className="cw-reader-popup-close"
                title="关闭批注"
                aria-label="关闭批注"
                onClick={closeAnnotationPopup}
              >
                ×
              </button>
            </div>
            {popupAnnotation.text.trim() && (
              <>
                <blockquote className="cw-reader-annotation-popup-quote">
                  {popupAnnotation.text}
                </blockquote>
                {popupAnnotation.translation ? (
                  <div className="cw-reader-annotation-popup-translation">
                    <div className="cw-reader-annotation-popup-translation-head">
                      <span>
                        译文
                        {popupAnnotation.translation.target === 'en' ? '（英文）' : '（中文）'}
                      </span>
                      <span className="cw-reader-translation-engine">
                        {popupAnnotation.translation.source}
                      </span>
                    </div>
                    <FormattedText
                      className="cw-reader-annotation-popup-translation-body"
                      text={popupAnnotation.translation.text}
                    />
                  </div>
                ) : (
                  <div className="cw-reader-annotation-popup-translation-actions">
                    <button
                      type="button"
                      className="cw-reader-annotation-popup-translate"
                      disabled={
                        annotationTranslationState?.id === popupAnnotation.id &&
                        annotationTranslationState.status === 'translating'
                      }
                      onClick={() => void translateAnnotationQuote(popupAnnotation.id)}
                    >
                      {annotationTranslationState?.id === popupAnnotation.id &&
                      annotationTranslationState.status === 'translating'
                        ? '翻译中…'
                        : '翻译这段原文'}
                    </button>
                    {annotationTranslationState?.id === popupAnnotation.id &&
                      annotationTranslationState.status === 'error' && (
                        <span className="cw-reader-translation-error">
                          {annotationTranslationState.error}
                        </span>
                      )}
                  </div>
                )}
              </>
            )}
            <textarea
              className="cw-reader-annotation-popup-input"
              data-field="comment"
              aria-label={popupAnnotation.kind === 'area' ? '区域评论' : '批注注释'}
              placeholder={popupAnnotation.kind === 'area' ? '添加评论…' : '添加注释…（可选）'}
              rows={3}
              autoFocus={popupAnnotation.kind === 'note' || popupAnnotation.kind === 'area'}
              value={popupAnnotation.comment}
              onChange={(event) =>
                handleUpdateAnnotation(popupAnnotation.id, { comment: event.target.value })
              }
            />
            <div className="cw-reader-annotation-popup-foot">
              <button
                type="button"
                className="cw-reader-annotation-popup-delete"
                onClick={() => handleDeleteAnnotation(popupAnnotation.id)}
              >
                删除批注
              </button>
              <button
                type="button"
                className="cw-reader-annotation-popup-to-note"
                onClick={() => handleAnnotationToNote(popupAnnotation)}
                title="把摘录或评论加入左侧「思维导图」栏"
              >
                添加至笔记
              </button>
              <button
                type="button"
                className="cw-reader-annotation-popup-done"
                onClick={closeAnnotationPopup}
              >
                完成
              </button>
            </div>
          </div>
        )}

        {annotationColorPop && colorPopAnnotation && (
          <div
            className="cw-reader-annotation-color-pop"
            role="group"
            aria-label="选择批注颜色"
            style={{
              left: annotationColorPop.left,
              top: annotationColorPop.top,
              ...popupScaleStyle(popupScale)
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          >
            {ANNOTATION_COLORS.map((color) => (
              <button
                key={color.id}
                type="button"
                className={`cw-reader-color-dot ${
                  colorPopAnnotation.color === color.value ? 'active' : ''
                }`}
                style={{ background: color.value }}
                title={`改为${color.label}`}
                aria-label={`改为${color.label}`}
                aria-pressed={colorPopAnnotation.color === color.value}
                data-color={color.id}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  handleUpdateAnnotation(colorPopAnnotation.id, { color: color.value })
                  setAnnotationColorPop(null)
                }}
              />
            ))}
            <AnnotationColorWheel
              color={colorPopAnnotation.color}
              placement="right"
              onPick={(hex) => {
                handleUpdateAnnotation(colorPopAnnotation.id, { color: hex })
                setAnnotationColorPop(null)
              }}
            />
          </div>
        )}

        {textFontPop && (() => {
          const fontAnnotation = annotations.find((annotation) => annotation.id === textFontPop.id)
          if (!fontAnnotation) return null
          const currentSize = textFontScaleToSize(fontAnnotation.fontScale)
          return (
            <div
              className="cw-reader-annotation-font-pop"
              role="menu"
              aria-label="选择整框字号"
              style={{
                left: textFontPop.left,
                top: textFontPop.top,
                ...popupScaleStyle(popupScale)
              }}
              onMouseDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {TEXT_ANNOTATION_FONT_SIZES.map((size) => (
                <button
                  key={size}
                  type="button"
                  role="menuitem"
                  className={`cw-reader-annotation-font-option ${
                    currentSize === size ? 'active' : ''
                  }`}
                  data-font-size={size}
                  title={`整框字号 ${size}`}
                  aria-label={`整框字号 ${size}`}
                  aria-pressed={currentSize === size}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => handleApplyTextFont(fontAnnotation.id, size)}
                >
                  {size}
                </button>
              ))}
            </div>
          )
        })()}

        {contextMenu && (
          <div
            className="cw-reader-context-menu"
            role="menu"
            aria-label="批注快捷菜单"
            data-context-menu={contextMenu.kind}
            style={{
              left: contextMenu.x,
              top: contextMenu.y,
              ...popupScaleStyle(popupScale)
            }}
            onMouseDown={(event) => event.stopPropagation()}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
          >
            <button
              type="button"
              role="menuitem"
              className="cw-reader-context-item"
              data-action="copy"
              disabled={contextMenu.kind === 'page'}
              onClick={handleContextCopy}
            >
              复制
            </button>
            <button
              type="button"
              role="menuitem"
              className="cw-reader-context-item"
              data-action="paste"
              onClick={() => void handleContextPaste()}
            >
              粘贴
            </button>
            {contextMenu.kind === 'stroke' && (
              <button
                type="button"
                role="menuitem"
                className="cw-reader-context-item"
                data-action="to-whiteboard"
                title="把选中的 PDF 手写笔迹写入白板"
                onClick={handleContextToWhiteboard}
              >
                写入白板
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="cw-reader-context-item is-danger"
              data-action="delete"
              disabled={contextMenu.kind === 'page'}
              onClick={handleContextDelete}
            >
              删除
            </button>
          </div>
        )}

        {fullWriteActive && (
          <div
            className={`cw-reader-pdfwrite-bar ${pdfWriteBarDragging ? 'is-dragging' : ''}`}
            role="toolbar"
            aria-label="PDF 手写工具"
            ref={pdfWriteBarRef}
            style={
              pdfWriteBarPos
                ? {
                    left: pdfWriteBarPos.left,
                    top: pdfWriteBarPos.top,
                    bottom: 'auto',
                    transform: 'none'
                  }
                : undefined
            }
            onPointerDown={startPdfWriteBarDrag}
          >
            <span className="cw-reader-pdfwrite-grip" title="按住空白处拖动浮板" aria-hidden="true">
              ⠿
            </span>
            <span className="cw-reader-pdfwrite-label">在 PDF 上书写</span>
            <button
              type="button"
              className={`cw-reader-pdfwrite-pen ${!fullWriteEraser && !fullWriteSelectMode ? 'active' : ''}`}
              data-fullwrite-pen
              aria-pressed={!fullWriteEraser && !fullWriteSelectMode}
              title="画笔：左键拖动直接在 PDF 上书写"
              onClick={() => {
                setFullWriteEraser(false)
                setFullWriteSelectMode(false)
                setSelectedFullStrokeIds([])
              }}
            >
              画笔
            </button>
            <button
              type="button"
              className={`cw-reader-pdfwrite-select ${fullWriteSelectMode ? 'active' : ''}`}
              data-fullwrite-select
              aria-pressed={fullWriteSelectMode}
              title="框选：左键拖动框选 PDF 手写笔迹，右键操作"
              onClick={() => {
                setFullWriteSelectMode((value) => !value)
                setFullWriteEraser(false)
                setSelectedFullStrokeIds([])
              }}
            >
              框选
            </button>
            <span className="cw-reader-pdfwrite-colors" role="group" aria-label="笔颜色">
              {FREE_WRITE_COLORS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`cw-reader-pdfwrite-color ${fullWriteColor === item && !fullWriteEraser && !fullWriteSelectMode ? 'active' : ''}`}
                  style={{ background: item }}
                  title={`笔颜色 ${item}`}
                  aria-label={`笔颜色 ${item}`}
                  onClick={() => {
                    setFullWriteColor(item)
                    setFullWriteEraser(false)
                    setFullWriteSelectMode(false)
                  }}
                />
              ))}
            </span>
            <button
              type="button"
              className={`cw-reader-pdfwrite-eraser ${fullWriteEraser ? 'active' : ''}`}
              data-fullwrite-eraser
              aria-pressed={fullWriteEraser}
              title="橡皮擦：点击或划过 PDF 上的笔迹即可擦除"
              onClick={() => {
                setFullWriteEraser((value) => !value)
                setFullWriteSelectMode(false)
                setSelectedFullStrokeIds([])
              }}
            >
              橡皮擦
            </button>
            <button
              type="button"
              className="cw-reader-pdfwrite-clear"
              data-fullwrite-clear
              title="清空 PDF 上的全部手写"
              onClick={() => {
                updateFullStrokes(() => [])
                setFullLocate(null)
                setFullWriteNotice('已清空 PDF 上的手写')
              }}
            >
              清空
            </button>
            <button
              type="button"
              className="cw-reader-pdfwrite-switch"
              data-fullwrite-switch
              title="切换为悬浮无限白板"
              onClick={openWhiteboard}
            >
              白板
            </button>
            <button
              type="button"
              className="cw-reader-pdfwrite-done"
              data-fullwrite-done
              title="完成 PDF 手写（Esc）"
              onClick={exitFullWrite}
            >
              完成
            </button>
            <span className="cw-reader-pdfwrite-hint">
              {fullWriteNotice || '框选后右键复制 / 粘贴 / 写入白板 / 删除；Enter 定位上次书写位置'}
            </span>
          </div>
        )}

        {whiteboardOpen && (
          <ReaderFreeWrite
            docKey={annotationKey}
            title={aiPaper?.title || fileName}
            page={page}
            pageAspect={
              dims[Math.max(0, page - 1)] && dims[Math.max(0, page - 1)].height > 0
                ? dims[Math.max(0, page - 1)].width / dims[Math.max(0, page - 1)].height
                : undefined
            }
            onClose={() => setWhiteboardOpen(false)}
          />
        )}

        {immersive && (
          <div
            className="cw-reader-immersive-controls"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              data-action="immersive-split"
              onClick={cycleSplit}
              title="切换分栏：关闭 / 左右 / 上下"
            >
              {splitMode === 'none' ? '分栏' : splitMode === 'lr' ? '左右分栏' : '上下分栏'}
            </button>
            <button
              type="button"
              data-action="immersive-exit"
              onClick={() => setImmersive(false)}
              title="退出沉浸阅读（Esc）"
            >
              退出沉浸 Esc
            </button>
          </div>
        )}

        {/* 截图问 AI：剪刀悬浮按钮（可拖动）与全窗口框选层（画面仅在内存，不落盘） */}
        {shotArmed && (
          <ScreenshotScissors
            x={shotAnchor.x}
            y={shotAnchor.y}
            onGrab={() => {
              void handleScissorsGrab()
            }}
          />
        )}
        {shotOverlay && (
          <ScreenshotOverlay
            dataUrl={shotOverlay}
            onCancel={() => setShotOverlay(null)}
            onCropped={handleShotCropped}
          />
        )}
        {shotNotice && (
          <div className="cw-shot-notice" role="status">
            {shotNotice}
          </div>
        )}
      </div>
    </div>
  )
}
