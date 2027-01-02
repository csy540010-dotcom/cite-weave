/**
 * 文章 / 视频笔记的全屏阅读页（外壳与布局与文献库 PDF 阅读器一致）：
 * - 顶栏：标签栏（文章库 + 当前文章标签）与工具条（缩放、宽度/整页、原文解读切换、批注、阅读入口、搜索、阅读计时；与文献 PDF 阅读器同款），编辑态显示「退出编辑」；
 * - 左侧栏：直接复用 PDF 阅读器的左侧栏组件（目录 / 缩略图 / 批注 / 思维导图 / 术语集），默认收起只留图标条；
 * - 中间：AI 生成的内容（标题、元信息与理解性整理），像 PDF 纸页一样单栏阅读与缩放；
 * - 右侧栏：与 PDF 阅读器同款右侧栏——「信息」（来源、作者、链接与字数）、内置浏览器、AI 助手与官方插件入口；
 *   原文长截图对照与「快照转 PDF 批注」已移除（截图太糊、转换效果不佳）。
 * - 批注与笔记：阅读态选中纸页文字可高亮 / 下划线 / 写批注 / 收藏术语 / AI 浮框提问 / 拖动两端手柄调整范围，
 *   顶栏「文本」可在纸页任意位置放置文本批注（可拖动、缩放、旋转、改色、删除），与 PDF 阅读器共用批注存储（docKey 为 clip:<文章 id>），
 *   左侧「批注」面板可查看、编辑、置顶、删除并定位引文；左侧「思维导图」按同一 docKey 保存阅读笔记；
 * - 阅读态不放「编辑」按钮：双击标题进入编辑（标题输入框 + 复用「笔记」模块的 RichTextEditor 编辑 AI 详细解读，
 *   AI 详细解读区域本身不进入编辑，改由标题旁的回旋按钮重新生成）；
 * - 编辑态自动保存，点「退出编辑」或按 Esc 回阅读；
 * - 支持 Ctrl +/- 缩放、Ctrl+0 适合宽度、Ctrl+滚轮缩放、空格/中键拖拽平移、
 *   Enter 沉浸阅读、Esc 退出沉浸或关闭；
 * - 解读保存为独立的 clipInterpretationHtml 与 clipInterpretation，不改摘要。
 * - AI 详细解读只放 AI 生成或手动填写的「文章解读」（分节讲透文章，不是摘要或一段话），绝不用正文截取冒充。
 */
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'
import { UiIcon } from '../components/UiIcon'
import AnnotationColorWheel from '../reading/AnnotationColorWheel'
import ReaderFreeWrite from '../reading/ReaderFreeWrite'
import { ScreenshotOverlay, ScreenshotScissors, type ShotCrop } from '../reading/ScreenshotTools'
import {
  TEXT_ANNOTATION_FONT_SIZES,
  textFontScaleToSize,
  textFontSizeToScale
} from '../reading/textAnnotationFont'
import {
  FREE_WRITE_CHANGE_EVENT,
  FREE_WRITE_COLORS,
  findFreeWriteStrokeAt,
  loadFreeWrite,
  saveFreeWritePart,
  type FreeWritePoint,
  type FreeWriteStroke
} from '../reading/readerFreeWriteStore'
import { createPortal } from 'react-dom'
import { readAiConfigForTranslation } from '../settings/translationConfig'
import type { LibraryRecord } from './LibraryView'
import Markdown from '../ai/markdown'
import QuickAskPopup from '../ai/QuickAskPopup'
import {
  getQuickAskUpdate,
  requestQuickAsk,
  subscribeQuickAskUpdate,
  type QuickAskImage,
  type QuickAskUpdate
} from '../ai/quickAsk'
import RichTextEditor from '../notes/RichTextEditor'
import {
  htmlToMarkdown,
  htmlToPlainText,
  markdownOrTextToHtml,
  sanitizeRichHtml
} from '../notes/richText'
import ReaderTabBar, { type ReaderTabInfo } from '../reading/ReaderTabBar'
import ReaderLeftSidebar, { type ReaderLeftTool } from '../reading/ReaderLeftSidebar'
import { ReaderMindMapModal, ReaderNotesFullscreen } from '../reading/ReaderNotesWorkspace'
import type { TermDraft } from '../reading/TerminologyPanel'
import type {
  TermEntry,
  TerminologyMode,
  TerminologyStatus
} from '../../../shared/terminologyTypes'
import GeneralBrowserPanel from '../browser/GeneralBrowserPanel'
import RightToolRail from '../browser/RightToolRail'
import AiAssistantPanel from '../ai/AiAssistantPanel'
import DesktopLauncherPanel from '../launcher/DesktopLauncherPanel'
import LinkImportPanel from '../plugins/LinkImportPanel'
import LinkReaderPanel from '../plugins/LinkReaderPanel'
import type { ReadingSegment } from '../reading/readingStats'
import { clipSourceOf } from './clipSource'
import {
  ANNOTATION_COLORS,
  DEFAULT_ANNOTATION_COLOR,
  READER_ANNOTATIONS_CHANGED_EVENT,
  READER_ANNOTATION_LOCATE_EVENT,
  addReaderAnnotation,
  deleteReaderAnnotation,
  loadReaderAnnotations,
  makeReaderAnnotation,
  updateReaderAnnotation,
  type AnnotationRect,
  type ReaderAnnotation,
  type ReaderAnnotationPatch
} from '../reading/readerAnnotations'
import '../reading/reading.css'
import '../notes/notes.css'

type Props = {
  record: LibraryRecord
  onUpdate: (patch: Partial<LibraryRecord>) => void
  onClose: () => void
  /** 打开「设置 → AI 识别」（AI 助手面板里点击配置入口时调用）。 */
  onOpenSettings?: () => void
  /** 右侧栏官方插件入口（与 PDF 阅读器一致）：桌面启动器 / 链接转资料 / 链接解读。 */
  showLauncher?: boolean
  showLinkImport?: boolean
  showLinkReader?: boolean
  onOpenPlugins?: () => void
  /** 顶部文章标签栏：与 PDF 阅读器一样支持同时打开多篇文章并切换 */
  tabs?: ReaderTabInfo[]
  onSelectTab?: (key: string) => void
  onCloseTab?: (key: string) => void
  onCloseAllTabs?: () => void
}

type FitMode = '' | 'width' | 'page'
type RightTool =
  | 'info'
  | 'browser'
  | 'ai'
  | 'launcher'
  | 'linkImport'
  | 'linkReader'

/** 白色纸页基准宽度（缩放 100% 时的宽度，缩放通过 CSS zoom 作用在纸张上）。 */
const PAPER_WIDTH = 820
const MIN_ZOOM = 0.5
const MAX_ZOOM = 3

type ClipHighlightAnchor = {
  left: number
  top: number
  right: number
  bottom: number
}

type ClipMarkHandles = {
  start: { left: number; top: number; height: number }
  end: { left: number; top: number; height: number }
}

/** 选中高亮 / 下划线后浮在批注上方的工具条位置（纸页局部坐标，随纸页缩放与滚动）。 */
type ClipMarkFloat = { left: number; top: number }

/** 下划线的连续线段（纸页局部坐标）：同一行的文本片段合并为一条，跨空格与行内加粗不断开。 */
type ClipUnderlineSegment = {
  key: string
  left: number
  top: number
  width: number
  color: string
}

type ClipSplitMode = 'none' | 'lr' | 'tb'

/** 自由写笔迹使用纸页归一化坐标（0..1），渲染到 viewBox 0 0 1 1 的 SVG 上。 */
function normalizedStrokePath(points: FreeWritePoint[]): string {
  if (points.length === 0) return ''
  return points
    .map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x.toFixed(4)} ${point.y.toFixed(4)}`)
    .join(' ')
}

/** 自由写笔迹在纸页归一化坐标下的外接框（用于选中框与删除按钮）。 */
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

function clipHexToRgba(hex: string, alpha: number): string {
  const match = /^#?([a-f0-9]{6})$/i.exec(hex.trim())
  if (!match) return `rgba(91, 141, 239, ${alpha})`
  const value = parseInt(match[1], 16)
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`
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
  if (minX >= rect.x && minY >= rect.y && maxX <= rect.x + rect.w && maxY <= rect.y + rect.h) {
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

/**
 * 文本批注（与 PDF 阅读器同款，类 WPS 文本框）：
 * - 纸页内一律按 1:1 像素计算（整页缩放交给外层 CSS zoom），所以传入固定基准 2 与 PDF 阅读器的「200% 缩放参照」对齐；
 * - 单击选中（虚线框 + 颜色 + 字号 + ×），双击原位编辑；可拖动移动、左右控点改框宽（文字换行重排，字号不变）、顶部圆点旋转；
 * - 框宽固定、文字自动换行、框高随内容自动生长；整框字号由框上的字号选择器调整。
 */
const CLIP_TEXT_REF_SCALE = 2
const CLIP_TEXT_BASE_FONT = 8.5
const CLIP_TEXT_DEFAULT_WIDTH = 280
const CLIP_TEXT_HANDLES = ['e', 'w'] as const

function clipTextScaled(basePx: number): number {
  return (basePx * CLIP_TEXT_REF_SCALE) / 2
}

function clipTextDisplaySize(stored: number | undefined): number | undefined {
  if (stored === undefined) return undefined
  return Math.max(1, (stored * CLIP_TEXT_REF_SCALE) / 2)
}

function clipTextStoredSize(displayPx: number): number {
  return Math.round((displayPx * 2) / CLIP_TEXT_REF_SCALE)
}

function clipTextFontSize(annotation: ReaderAnnotation): number {
  const fontScale = annotation.fontScale && annotation.fontScale > 0 ? annotation.fontScale : 1
  return Math.max(4, CLIP_TEXT_BASE_FONT * CLIP_TEXT_REF_SCALE * fontScale)
}

/** 文本批注原位编辑器（复制自 PDF 阅读器，尺寸不随外层 zoom 重复缩放）。 */
function ClipTextAnnotationEditor({
  annotation,
  onInput,
  onEnd,
  onDelete,
  onOpenColor,
  onOpenFont,
  onResize,
  onRotate
}: {
  annotation: ReaderAnnotation
  onInput: (id: string, text: string) => void
  onEnd: (id: string) => void
  onDelete: (id: string) => void
  onOpenColor: (id: string, anchor: DOMRect) => void
  onOpenFont: (id: string, anchor: DOMRect) => void
  onResize: (
    event: ReactPointerEvent<HTMLSpanElement>,
    annotation: ReaderAnnotation,
    handle: string
  ) => void
  onRotate: (event: ReactPointerEvent<HTMLSpanElement>, annotation: ReaderAnnotation) => void
}) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const fontSize = clipTextFontSize(annotation)
  const boxW = clipTextDisplaySize(annotation.boxWidth)
  const width = boxW ?? clipTextScaled(CLIP_TEXT_DEFAULT_WIDTH)

  // 类 WPS 文本框：宽度固定，高度随内容行数自动向下生长
  useLayoutEffect(() => {
    const element = inputRef.current
    if (!element) return
    element.style.height = 'auto'
    const minHeight = Math.max(10, clipTextScaled(26))
    const nextHeight = Math.max(minHeight, element.scrollHeight)
    element.style.height = `${nextHeight}px`
    element.style.overflowY = 'hidden'
  }, [annotation.text, width, fontSize])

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
        minHeight: `${clipTextScaled(26)}px`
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
          minHeight: `${clipTextScaled(26)}px`,
          overflowY: 'hidden'
        }}
        onChange={(event) => onInput(annotation.id, event.target.value)}
        onBlur={() => onEnd(annotation.id)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            // 直接结束编辑（不只依赖 blur：窗口未聚焦或 edit 框未拿到焦点时 blur 不会触发）
            onEnd(annotation.id)
          }
        }}
      />
      {CLIP_TEXT_HANDLES.map((handle) => (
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

/** 把 AI 浮框放在选区附近（优先上方，空间不足放下方），并限制在窗口内。 */
function placeQuickAskNear(
  anchor: ClipHighlightAnchor,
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

/** 拖动高亮手柄后，在新引文的所有出现位置中找出与拖动选区对应的那一个。 */
function occurrenceForRange(root: HTMLElement, text: string, range: Range): number {
  const candidates = findQuoteRanges(root, text)
  if (candidates.length === 0) return 0
  const exact = candidates.findIndex(
    (candidate) =>
      candidate.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
      candidate.compareBoundaryPoints(Range.END_TO_END, range) === 0
  )
  if (exact >= 0) return exact
  const overlap = candidates.findIndex(
    (candidate) =>
      candidate.compareBoundaryPoints(Range.END_TO_START, range) < 0 &&
      candidate.compareBoundaryPoints(Range.START_TO_END, range) > 0
  )
  return overlap >= 0 ? overlap : 0
}

function clampZoom(value: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(value * 100) / 100))
}

function titleOf(record: LibraryRecord): string {
  return (record.metadata?.title || record.name || '').trim()
}

function summaryOf(record: LibraryRecord): string {
  return record.clipInterpretation?.trim() ?? ''
}

/** 编辑器初始 HTML：优先已保存的富文本，否则把 Markdown/纯文本解读转成 HTML。 */
function summaryHtmlOf(record: LibraryRecord): string {
  const saved = (record.clipInterpretationHtml ?? (record.clipInterpretation === undefined ? record.metadata?.abstractHtml : '') ?? '').trim()
  if (saved) return sanitizeRichHtml(saved)
  const text = summaryOf(record)
  return text ? markdownOrTextToHtml(text) : ''
}

function keywordsOf(record: LibraryRecord): string[] {
  const raw = record.keywords?.length
    ? record.keywords
    : record.metadata?.keywords?.length
      ? record.metadata.keywords
      : record.tags ?? []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    const text = String(item ?? '').trim()
    if (!text) continue
    const key = text.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(text)
  }
  return out
}

function formatCreatedAt(ms?: number): string {
  if (!ms) return ''
  const date = new Date(ms)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function formatClock(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`
}

/** 从标题文字清掉 Markdown 行内标记，生成目录里的纯文本标题。 */
function cleanOutlineLabel(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 文章「大纲」：读取 AI 解读书写的标题（Markdown 的 # 或富文本里的 h1-h4），供左侧目录跳转。 */
function buildClipOutline(readHtml: string, markdown: string): ReadingSegment[] {
  const items: Array<{ label: string; level: number }> = []
  if (readHtml) {
    try {
      const doc = new DOMParser().parseFromString(readHtml, 'text/html')
      doc.querySelectorAll('h1, h2, h3, h4').forEach((el) => {
        const label = cleanOutlineLabel(el.textContent ?? '')
        if (!label) return
        const level = Math.max(0, Number(el.tagName.slice(1)) - 1)
        items.push({ label, level })
      })
    } catch {
      /* 解析失败时忽略大纲 */
    }
  } else if (markdown) {
    let inFence = false
    for (const line of markdown.split(/\r?\n/)) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const match = line.match(/^\s*(#{1,4})\s+(.+?)\s*#*\s*$/)
      if (!match) continue
      const label = cleanOutlineLabel(match[2])
      if (!label) continue
      items.push({ label, level: Math.max(0, match[1].length - 1) })
    }
  }
  return items.map((item, index) => ({
    key: `clip-outline-${index}`,
    label: item.label,
    startPage: index + 1,
    endPage: index + 1,
    fromOutline: false,
    level: item.level,
    generated: true
  }))
}

/** 纸页里与大纲一一对应的标题元素（Markdown 渲染为 h3-h5，富文本为 h1-h4）。 */
function clipHeadingElements(root: HTMLElement | null): HTMLElement[] {
  if (!root) return []
  const summary = root.querySelector('.cw-clip-summary')
  if (!summary) return []
  return Array.from(
    summary.querySelectorAll<HTMLElement>('.clip-rich h1, .clip-rich h2, .clip-rich h3, .clip-rich h4, .clip-md h3, .clip-md h4, .clip-md h5')
  )
}

/** 把自动保存时间显示为 HH:mm。 */
function formatSaveTime(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function annotationColorId(hex: string): string {
  const found = ANNOTATION_COLORS.find((color) => color.value.toLowerCase() === hex.toLowerCase())
  return found ? found.id : 'yellow'
}

/** 与 PDF 阅读器一致的各色下划线颜色（与旧 ::highlight 下划线颜色相同）。 */
const ANNOTATION_UNDERLINE_COLORS: Record<string, string> = {
  yellow: '#d4a600',
  orange: '#d9822b',
  red: '#e05252',
  pink: '#e05a9a',
  purple: '#7d62d1',
  blue: '#1e8fc7',
  teal: '#1c9c95',
  green: '#3f8f24',
  gray: '#6f6f74'
}

function annotationUnderlineColor(color: string): string {
  const hex = (color || '').toLowerCase()
  const matched = ANNOTATION_COLORS.find((item) => item.value.toLowerCase() === hex)
  if (matched) return ANNOTATION_UNDERLINE_COLORS[matched.id] ?? hex
  return /^#[a-f0-9]{6}$/i.test(color) ? color : ANNOTATION_UNDERLINE_COLORS.yellow
}

type TextNodeSpan = { node: Text; start: number; end: number }

/** 收集容器内所有文本节点及在全文中的偏移。 */
function collectTextSpans(root: HTMLElement): { raw: string; spans: TextNodeSpan[] } {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const spans: TextNodeSpan[] = []
  let raw = ''
  let node = walker.nextNode() as Text | null
  while (node) {
    const value = node.nodeValue ?? ''
    if (value.length > 0) {
      spans.push({ node, start: raw.length, end: raw.length + value.length })
      raw += value
    }
    node = walker.nextNode() as Text | null
  }
  return { raw, spans }
}

/** 折叠空白（含换行）并记录每个归一化字符在原文中的下标，便于把引文映射回 DOM 范围。 */
function normalizeTextWithMap(raw: string): { norm: string; map: number[] } {
  let norm = ''
  const map: number[] = []
  let lastSpace = true
  for (let index = 0; index < raw.length; index += 1) {
    const ch = raw[index]
    if (/\s/.test(ch)) {
      if (!lastSpace) {
        norm += ' '
        map.push(index)
        lastSpace = true
      }
    } else {
      norm += ch
      map.push(index)
      lastSpace = false
    }
  }
  if (norm.endsWith(' ')) {
    norm = norm.slice(0, -1)
    map.pop()
  }
  return { norm, map }
}

function rangeFromRawOffsets(spans: TextNodeSpan[], start: number, end: number): Range | null {
  if (end <= start) return null
  const range = document.createRange()
  let hasStart = false
  for (const span of spans) {
    if (!hasStart && start >= span.start && start < span.end) {
      range.setStart(span.node, start - span.start)
      hasStart = true
    }
    if (hasStart && end > span.start && end <= span.end) {
      range.setEnd(span.node, end - span.start)
      return range
    }
  }
  if (hasStart && spans.length > 0) {
    const last = spans[spans.length - 1]
    range.setEnd(last.node, (last.node.nodeValue ?? '').length)
    return range
  }
  return null
}

/** 在阅读纸页内查找引文对应的 DOM Range（用于高亮与批注定位）。 */
function findQuoteRanges(root: HTMLElement, quote: string, occurrence?: number): Range[] {
  const needleNorm = normalizeTextWithMap(quote).norm.trim()
  if (!needleNorm) return []
  const { raw, spans } = collectTextSpans(root)
  const { norm, map } = normalizeTextWithMap(raw)
  if (!norm) return []
  const ranges: Range[] = []
  let hay = norm
  let needle = needleNorm
  let from = 0
  let index = hay.indexOf(needle, from)
  if (index < 0) {
    hay = norm.toLowerCase()
    needle = needleNorm.toLowerCase()
    index = hay.indexOf(needle, from)
  }
  let ordinal = 0
  while (index >= 0) {
    const rawStart = map[index]
    const rawEnd = map[index + needle.length - 1] + 1
    if (occurrence === undefined || ordinal === occurrence) {
      const range = rangeFromRawOffsets(spans, rawStart, rawEnd)
      if (range) ranges.push(range)
      if (occurrence !== undefined) break
    }
    ordinal++
    from = index + Math.max(1, needle.length)
    index = hay.indexOf(needle, from)
  }
  return ranges
}

/** 阅读计时器：单独组件，每秒只重渲染自己，不再带动整页阅读区重绘。 */
function ClipReadingTimer({ onClose }: { onClose: () => void }) {
  const [elapsed, setElapsed] = useState(0)
  const [paused, setPaused] = useState(false)
  useEffect(() => {
    if (paused) return
    const timer = window.setInterval(() => setElapsed((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [paused])
  return (
    <div className={`cw-reader-timer ${paused ? 'paused' : ''}`}>
      <button
        type="button"
        className="cw-clip-timer-toggle"
        title={paused ? '继续阅读计时' : '暂停阅读计时'}
        onClick={() => setPaused((value) => !value)}
      >
        {paused ? '已暂停' : '阅读计时中'} · {formatClock(elapsed)}
      </button>
      <button
        type="button"
        className="cw-reader-timer-close"
        title="关闭阅读计时"
        aria-label="关闭阅读计时"
        onClick={onClose}
      >
        ×
      </button>
    </div>
  )
}

function RegenerateIcon({ size = 15 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <path d="M20 12a8 8 0 1 1-2.3-5.7"
        fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M20 4v4.5h-4.5"
        fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export default function ClipEditorFullscreen({
  record,
  onUpdate,
  onClose,
  onOpenSettings,
  tabs: tabsProp,
  onSelectTab,
  onCloseTab,
  onCloseAllTabs,
  showLauncher = false,
  showLinkImport = false,
  showLinkReader = false,
  onOpenPlugins
}: Props) {
  // 默认阅读态；双击中间纸页文字进入编辑。
  const [mode, setMode] = useState<'view' | 'edit'>('view')
  /** 文章阅读态内容切换：原文 / AI 详细解读（样式与 PDF 阅读器「原文 / 译文」切换一致）。 */
  const [articleView, setArticleView] = useState<'original' | 'summary'>('summary')
  const [title, setTitle] = useState(() => titleOf(record))
  const [summaryHtml, setSummaryHtml] = useState(() => summaryHtmlOf(record))
  const [aiKeywords, setAiKeywords] = useState<string[]>([])
  const [summaryBusy, setSummaryBusy] = useState(false)
  const [summaryError, setSummaryError] = useState('')

  // 阅读器外壳状态（与文献 PDF 阅读器同款）：缩放、沉浸、计时、拖拽平移。
  const [zoom, setZoom] = useState(1)
  const [fitMode, setFitMode] = useState<FitMode>('')
  const [immersive, setImmersive] = useState(false)
  const [spacePan, setSpacePan] = useState(false)
  const [panning, setPanning] = useState(false)
  const [timerClosed, setTimerClosed] = useState(false)
  /** 编辑态自动保存状态：idle 未改动 / pending 等待落盘 / saved 已保存。 */
  const [autoSaveState, setAutoSaveState] = useState<'idle' | 'pending' | 'saved'>('idle')
  const [autoSaveAt, setAutoSaveAt] = useState(0)
  /** 左侧「目录」大纲当前定位到的小节下标（0 起）。 */
  const [outlineIndex, setOutlineIndex] = useState(0)

  // 左侧栏：与 PDF 阅读器同一个组件（目录 / 缩略图 / 批注 / 思维导图 / 术语集），默认收起只留图标条。
  const [leftOpen, setLeftOpen] = useState(false)
  const [leftTool, setLeftTool] = useState<ReaderLeftTool>('notes')
  const [leftWidth, setLeftWidth] = useState(300)

  // 右侧栏：与 PDF 阅读器同款——「信息」、内置浏览器、AI 助手与官方插件入口，默认收起只留最右图标条。
  const [rightOpen, setRightOpen] = useState(false)
  const [rightTool, setRightTool] = useState<RightTool>('info')
  const [rightWidth, setRightWidth] = useState(420)
  // 阅读页内置浏览器（与 PDF 阅读器的右侧栏浏览器同一个组件）：点原文链接 / 浏览器图标时在右侧栏打开
  const [browserUrl, setBrowserUrl] = useState('')
  const [browserNavToken, setBrowserNavToken] = useState(0)

  // 文章批注：与 PDF 阅读器共用批注存储与面板（docKey 为 clip + 文章 id），
  // 阅读态选中纸页文字可高亮 / 下划线 / 写批注，左侧「批注」「思维导图」直接可用。
  const clipDocKey = 'clip:' + record.id
  const [annotations, setAnnotations] = useState<ReaderAnnotation[]>(() =>
    loadReaderAnnotations(clipDocKey)
  )
  const [activeAnnotationId, setActiveAnnotationId] = useState<string | null>(null)
  const [selectedText, setSelectedText] = useState('')
  const [selectionBar, setSelectionBar] = useState<{
    x: number
    y: number
    text: string
    occurrence: number
    below: boolean
    anchor: ClipHighlightAnchor
  } | null>(null)
  const marksRef = useRef(new Map<string, Range[]>())
  const activeMark = selectionBar ? undefined : annotations.find(a => a.id === activeAnnotationId &&
    (a.kind === 'highlight' || a.kind === 'underline'))
  /** 当前选中的文本批注（原位显示虚线框、缩放控点、颜色与删除按钮）。 */
  const activeText = annotations.find(a => a.id === activeAnnotationId && a.kind === 'text' && a.source !== 'ai')
  /** 纸页上要渲染的文本批注（AI 写入的只留在左侧批注区，不画在纸页上）。 */
  const textAnnotations = annotations.filter(a => a.kind === 'text' && a.source !== 'ai')
  /** 纸页上要渲染的区域批注（拖拽框选一块区域并写评论）。 */
  const areaAnnotations = annotations.filter(a => a.kind === 'area')
  /** 拖动高亮两端手柄时的实时预览（松手后才落盘）。 */
  const [markDragPreview, setMarkDragPreview] = useState<{
    id: string
    text: string
    occurrence: number
  } | null>(null)
  const markDragPreviewRef = useRef<{ id: string; text: string; occurrence: number } | null>(null)
  /** 当前选中高亮 / 下划线两端手柄在纸页局部坐标中的位置（与 PDF 阅读器一致，可拖动调整范围）。 */
  const [markHandles, setMarkHandles] = useState<ClipMarkHandles | null>(null)
  /** 选中高亮 / 下划线后浮在批注上方的改色 / 删除工具条位置（与 PDF 阅读器选中高亮一致）。 */
  const [markFloat, setMarkFloat] = useState<ClipMarkFloat | null>(null)
  /** 所有下划线批注的连续线段（叠加绘制，避免 ::highlight 的 text-decoration 在空格 / 行内标签处断开）。 */
  const [underlineSegments, setUnderlineSegments] = useState<ClipUnderlineSegment[]>([])
  /** 纸页布局变化计数（图片加载 / 字号宽度变化后重算下划线线段位置）。 */
  const [paperLayoutVersion, setPaperLayoutVersion] = useState(0)
  /** 划词「AI 助手」原地浮框：输入 → 原地展开答案（与 PDF 阅读器同款；不提供翻译）。 */
  const [quickAsk, setQuickAsk] = useState<{
    token: number
    phase: 'input' | 'answer'
    left: number
    top: number
    quote: string
    images: QuickAskImage[]
    requestId?: number
  } | null>(null)
  const [quickAskUpdate, setQuickAskUpdate] = useState<QuickAskUpdate | null>(null)
  const quickAskSeqRef = useRef(0)

  const [selColor, setSelColor] = useState(DEFAULT_ANNOTATION_COLOR)
  const [selCommentOpen, setSelCommentOpen] = useState(false)
  const [selComment, setSelComment] = useState('')
  /** 文本批注（与 PDF 阅读器同款）：工具激活后点击纸页任意位置放置；editingTextId 为正在原位编辑的文本框。 */
  /** 顶栏「自由写」下拉：收纳纸页直写与悬浮白板。 */
  const [freeWriteMenuOpen, setFreeWriteMenuOpen] = useState(false)
  const [textToolActive, setTextToolActive] = useState(false)
  const [editingTextId, setEditingTextId] = useState<string | null>(null)
  const [textColorPop, setTextColorPop] = useState<{
    id: string
    left: number
    top: number
  } | null>(null)
  const [textFontPop, setTextFontPop] = useState<{
    id: string
    left: number
    top: number
  } | null>(null)
  // ---------- 自由写（与 PDF 阅读器一致：纸页直接书写 + 悬浮白板） ----------
  const [freeWriteActive, setFreeWriteActive] = useState(false)
  const [whiteboardOpen, setWhiteboardOpen] = useState(false)
  const [freeWriteColor, setFreeWriteColor] = useState(FREE_WRITE_COLORS[0])
  const [freeWriteEraser, setFreeWriteEraser] = useState(false)
  const [freeWriteSelectMode, setFreeWriteSelectMode] = useState(false)
  const [freeStrokes, setFreeStrokes] = useState<FreeWriteStroke[]>(
    () => loadFreeWrite('clip:' + record.id).full
  )
  const [freeDraft, setFreeDraft] = useState<FreeWriteStroke | null>(null)
  const [freeMarquee, setFreeMarquee] = useState<AnnotationRect | null>(null)
  const [selectedFreeStrokeIds, setSelectedFreeStrokeIds] = useState<string[]>([])
  const [freeWriteNotice, setFreeWriteNotice] = useState('')
  // ---------- 区域批注（与 PDF 阅读器一致：在纸页上拖拽框选一块区域并添加评论） ----------
  const [areaToolActive, setAreaToolActive] = useState(false)
  const [areaDraft, setAreaDraft] = useState<AnnotationRect | null>(null)
  const [areaComment, setAreaComment] = useState<{
    id: string
    left: number
    top: number
    text: string
  } | null>(null)
  // ---------- 截图问 AI（与 PDF 阅读器一致：剪刀悬浮按钮 + 全窗口框选，画面只在内存） ----------
  const [shotArmed, setShotArmed] = useState(false)
  const [shotBusy, setShotBusy] = useState(false)
  const [shotOverlay, setShotOverlay] = useState<string | null>(null)
  const [shotNotice, setShotNotice] = useState('')
  const [shotAnchor, setShotAnchor] = useState({ x: 100, y: 100 })
  // ---------- 全文搜索 / 分栏对照（与 PDF 阅读器一致） ----------
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchTotal, setSearchTotal] = useState(0)
  const [searchIndex, setSearchIndex] = useState(-1)
  const [splitMode, setSplitMode] = useState<ClipSplitMode>('none')
  const freeStrokesRef = useRef(freeStrokes)
  freeStrokesRef.current = freeStrokes
  const freeDraftRef = useRef<FreeWriteStroke | null>(null)
  const freeWriteActiveRef = useRef(false)
  freeWriteActiveRef.current = freeWriteActive
  const whiteboardOpenRef = useRef(false)
  whiteboardOpenRef.current = whiteboardOpen
  const areaToolActiveRef = useRef(false)
  areaToolActiveRef.current = areaToolActive
  const areaCommentRef = useRef(false)
  areaCommentRef.current = !!areaComment
  const areaEscRef = useRef<() => void>(() => undefined)
  const exitFreeWriteRef = useRef<() => void>(() => undefined)
  const selectedFreeStrokeIdsRef = useRef<string[]>([])
  selectedFreeStrokeIdsRef.current = selectedFreeStrokeIds
  const eraseFreeSelectionRef = useRef<() => void>(() => undefined)
  const shotNoticeTimerRef = useRef<number | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchRangesRef = useRef<Range[]>([])
  /** 左侧「思维导图 / 笔记」的全屏编辑窗口。 */
  const [notesFullscreen, setNotesFullscreen] = useState(false)
  /** 思维导图专属框（Ctrl/⌘+Shift+M 唤出）。 */
  const [mindMapOpen, setMindMapOpen] = useState(false)
  /** 专业术语集（内置插件 builtin.terminology）：与 PDF 阅读器共用同一份术语与「术语版 / 对照版 / 仅收藏」设置。 */
  const [terms, setTerms] = useState<TermEntry[]>([])
  const [termStatus, setTermStatus] = useState<TerminologyStatus | null>(null)
  const [termDraft, setTermDraft] = useState<TermDraft | null>(null)


  const recordRef = useRef(record)
  recordRef.current = record
  /** 已尝试自动生成详细解读的文章 ID，避免同一篇重复调用 AI。 */
  const autoInterpretedRef = useRef<string>('')
  const draftsRef = useRef({ title, summaryHtml, aiKeywords })
  draftsRef.current = { title, summaryHtml, aiKeywords }
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const fitModeRef = useRef(fitMode)
  fitModeRef.current = fitMode
  /** 只有真正改过整理才写回整理字段，避免把未改动的格式差异当成编辑。 */
  const summaryTouchedRef = useRef(false)
  const pendingFocusRef = useRef<'title' | 'summary' | null>(null)
  const titleInputRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const paperRef = useRef<HTMLElement>(null)
  const paperInnerRef = useRef<HTMLDivElement>(null)
  const highlightNamesRef = useRef<Set<string>>(new Set())
  const editingTextIdRef = useRef<string | null>(null)
  editingTextIdRef.current = editingTextId
  const textToolActiveRef = useRef(false)
  textToolActiveRef.current = textToolActive
  const textColorPopRef = useRef(false)
  textColorPopRef.current = !!textColorPop
  const textFontPopRef = useRef(false)
  textFontPopRef.current = !!textFontPop
  const endTextEditRef = useRef<(id: string) => void>(() => undefined)
  const annotationsRef = useRef<ReaderAnnotation[]>(annotations)
  annotationsRef.current = annotations
  const spaceHeldRef = useRef(false)
  const shellRef = useRef<HTMLDivElement>(null)
  const detailSlotRef = useRef<HTMLDivElement>(null)
  /** 正在拖动分栏宽度时非空：拖动期间直接改 DOM 宽度，不触发整页重渲染。 */
  const resizingRef = useRef<'left' | 'right' | null>(null)
  const resizeDraftRef = useRef<{ left?: number; right?: number }>({})
  const autoSaveTimerRef = useRef<number | null>(null)
  const dirtyRef = useRef(false)
  const persistRef = useRef<() => void>(() => undefined)
  const panRef = useRef<{
    pointerId: number
    x: number
    y: number
    left: number
    top: number
  } | null>(null)
  const leftResizeRef = useRef<{ x: number; width: number } | null>(null)
  const rightResizeRef = useRef<{ x: number; width: number } | null>(null)

  const isVideoClip =
    Boolean(record.clipVideo) || /【视频字幕\s*·/.test((record.clipText ?? '').trim())
  const link = (record.link ?? '').trim()
  const hasLink = /^https?:\/\//i.test(link)
  /** 纸页里的原文链接只显示站点域名，避免与上方标题重复。 */
  const linkHost = (() => {
    try {
      return new URL(link).hostname.replace(/^www\./i, '')
    } catch {
      return link
    }
  })()
  const pageTitle = titleOf(record)
  const readHtml = (record.clipInterpretationHtml ?? (record.clipInterpretation === undefined ? record.metadata?.abstractHtml : '') ?? '').trim()
  const readSummary = summaryOf(record)
  /** 展示用解读：按 Markdown 渲染（支持小标题与要点列表，不再折叠成一段）。 */
  const displaySummary = readHtml ? '' : readSummary
  /** 文章大纲：来自 AI 解读里的标题（Markdown # 或富文本 h1–h4），显示在左侧「目录」。 */
  const clipOutline = useMemo(
    () => buildClipOutline(readHtml, displaySummary),
    [readHtml, displaySummary]
  )
  const createdAtText = formatCreatedAt(record.createdAt)
  const originalText = (record.clipText ?? '').trim()
  // 原文按空行分段、段内保留换行（列表逐行、缩进与空行都原样保留），避免把原排版拆散。
  const originalParagraphs = originalText
    ? originalText
        .replace(/\r\n/g, '\n')
        .split(/\n{2,}/)
        .map((block) => block.replace(/^\n+|\n+$/g, ''))
        .filter((block) => block.trim())
    : []
  const sourceBits = [record.clipAuthor, record.clipPublishedAt].filter(
    (item): item is string => Boolean(item && item.trim())
  )
  const sourceInfo = clipSourceOf(record)
  const sourceLabel =
    sourceInfo.tone !== 'clip'
      ? sourceInfo.label
      : (record.clipSite ?? '').trim() || (record.source ?? '').trim() || '网页'
  const summaryCharCount = (
    readHtml ? htmlToPlainText(readHtml) : displaySummary
  ).replace(/\s+/g, '').length

  const tabKey = `clip:${record.id}`
  const fallbackTabs: ReaderTabInfo[] = [
    {
      key: tabKey,
      recordId: record.id,
      attachmentId: null,
      title: pageTitle || '未命名文章'
    }
  ]
  const tabs = tabsProp && tabsProp.length > 0 ? tabsProp : fallbackTabs

  const openLink = (url: string) => {
    if (!/^https?:\/\//i.test(url)) return
    // 优先在阅读页右侧栏的内置浏览器打开（不再直接跳到系统浏览器）
    setBrowserUrl(url)
    setBrowserNavToken((value) => value + 1)
    setRightTool('browser')
    setRightOpen(true)
    setRightWidth((value) => Math.max(value, 520))
  }

  /** 从最新记录重建草稿（丢弃未保存修改）。 */
  const resetDraftsFromRecord = () => {
    const current = recordRef.current
    setTitle(titleOf(current))
    setSummaryHtml(summaryHtmlOf(current))
    setAiKeywords([])
    setSummaryError('')
    summaryTouchedRef.current = false
  }

  /** 进入编辑：双击标题/整理文字触发，focus 决定进入后聚焦标题还是整理编辑区。 */
  const startEdit = (focus: 'title' | 'summary' = 'title') => {
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    dirtyRef.current = false
    setAutoSaveState('idle')
    resetDraftsFromRecord()
    pendingFocusRef.current = focus
    spaceHeldRef.current = false
    setSpacePan(false)
    setImmersive(false)
    setSelectionBar(null)
    setSelectedText('')
    setQuickAsk(null)
    setQuickAskUpdate(null)
    setMarkDragPreview(null)
    markDragPreviewRef.current = null
    setTextToolActive(false)
    setEditingTextId(null)
    setTextColorPop(null)
    setFreeWriteActive(false)
    setFreeDraft(null)
    setFreeMarquee(null)
    setSelectedFreeStrokeIds([])
    setAreaToolActive(false)
    setAreaDraft(null)
    setAreaComment(null)
    setShotArmed(false)
    window.getSelection()?.removeAllRanges()
    setMode('edit')
  }

  /** 只按真正发生变化的字段组装 patch，避免覆盖其他字段。 */
  const buildPatch = (): Partial<LibraryRecord> | null => {
    const current = recordRef.current
    const { title: draftTitle, summaryHtml: draftHtml, aiKeywords: draftAiKeywords } =
      draftsRef.current
    const meta = current.metadata
    const metaPatch = meta ? { ...meta } : null
    let metaTouched = false
    const patch: Partial<LibraryRecord> = {}
    let manualFields: string[] | undefined = current.manualFields
    let manualTouched = false
    const addManual = (...fields: string[]) => {
      manualTouched = true
      manualFields = Array.from(new Set([...(manualFields ?? []), ...fields]))
    }

    const nextTitle = draftTitle.trim()
    if (nextTitle && nextTitle !== titleOf(current)) {
      patch.name = nextTitle
      if (metaPatch) {
        metaPatch.title = nextTitle
        metaPatch.fieldSources = { ...(metaPatch.fieldSources ?? {}), title: 'manual' }
        metaTouched = true
      }
      addManual('title', 'metadata.title')
    }

    if (summaryTouchedRef.current) {
      const cleanHtml = sanitizeRichHtml(draftHtml || '')
      const nextText = htmlToMarkdown(cleanHtml)
      patch.clipInterpretation = nextText
      patch.clipInterpretationHtml = cleanHtml
      if (metaPatch) {
        // 原记录没有关键词时，顺手保留 AI 详细解读时给出的推荐关键词（与侧栏生成逻辑一致）。
        if (keywordsOf(current).length === 0 && draftAiKeywords.length > 0) {
          metaPatch.aiKeywords = draftAiKeywords.slice()
          metaPatch.keywordSource = 'ai'
          metaPatch.keywordGeneratedAt = new Date().toISOString()
        }
        metaTouched = true
      }
    }

    if (metaTouched && metaPatch) patch.metadata = metaPatch
    if (manualTouched && manualFields) patch.manualFields = manualFields
    return Object.keys(patch).length > 0 ? patch : null
  }

  /** 把当前草稿写回记录（自动保存）；没有实际改动时什么都不做。 */
  const persistDrafts = () => {
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    const patch = buildPatch()
    if (!patch) {
      dirtyRef.current = false
      setAutoSaveState((value) => (value === 'pending' ? 'idle' : value))
      return
    }
    onUpdate(patch)
    summaryTouchedRef.current = false
    dirtyRef.current = false
    setAiKeywords([])
    setSummaryError('')
    setAutoSaveState('saved')
    setAutoSaveAt(Date.now())
  }
  persistRef.current = persistDrafts

  /** 自动保存：编辑后 700ms 落盘，连续输入只保存最后一次。 */
  const scheduleAutoSave = () => {
    dirtyRef.current = true
    setAutoSaveState('pending')
    if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current)
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null
      persistRef.current()
    }, 700)
  }

  /** 立即落盘还没保存的改动（Esc 回阅读、退出阅读页时调用）。 */
  const flushAutoSave = () => {
    if (!autoSaveTimerRef.current && !dirtyRef.current) return
    persistRef.current()
  }

  /** 退出编辑：自动保存后回到阅读视图。 */
  const finishEdit = () => {
    flushAutoSave()
    setMode('view')
  }

  /** 退出阅读页：编辑中的改动先自动保存。 */
  const handleExit = () => {
    if (mode === 'edit') flushAutoSave()
    onClose()
  }

  // 卸载时（如关闭阅读页 / 打开设置）保存未落盘的草稿。
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
      if (dirtyRef.current) persistRef.current()
    }
  }, []);

  const zoomBy = (delta: number) => {
    setFitMode('')
    setZoom((value) => clampZoom(value + delta))
  }

  /** 适合宽度 / 整页：按画布可视区计算纸页缩放。 */
  const applyFit = (kind: 'width' | 'page') => {
    const scroll = scrollRef.current
    const paper = paperRef.current
    if (!scroll || !paper) return
    const availWidth = scroll.clientWidth - 48
    const availHeight = scroll.clientHeight - 40
    if (availWidth <= 0) return
    const baseHeight = (paper.getBoundingClientRect().height || 0) / (zoomRef.current || 1)
    let next = availWidth / PAPER_WIDTH
    if (kind === 'page' && baseHeight > 0) next = Math.min(next, availHeight / baseHeight)
    setZoom(clampZoom(next))
    setFitMode(kind)
  }

  // 进入编辑后把焦点放到标题或整理编辑区。
  useEffect(() => {
    if (mode !== 'edit') return
    const target = pendingFocusRef.current
    pendingFocusRef.current = null
    const timer = window.setTimeout(() => {
      if (target === 'title') {
        const input = titleInputRef.current
        if (input) {
          input.focus()
          input.select()
        }
        return
      }
      const surface = paperRef.current?.querySelector<HTMLElement>('.cw-rt-surface')
      surface?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [mode])

  // 标题输入框随标题换行自动长高，长标题不会被裁掉。
  useEffect(() => {
    if (mode !== 'edit') return
    const el = titleInputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${el.scrollHeight}px`
  }, [mode, title])

  // 首次打开：纸页「适合宽度」，完整落在画布内（与 PDF 阅读器打开时的适配一致）。
  const initialFitDoneRef = useRef(false)
  useEffect(() => {
    if (initialFitDoneRef.current) return
    initialFitDoneRef.current = true
    let raf2 = 0
    const raf1 = window.requestAnimationFrame(() => {
      raf2 = window.requestAnimationFrame(() => applyFit('width'))
    })
    return () => {
      window.cancelAnimationFrame(raf1)
      window.cancelAnimationFrame(raf2)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 窗口尺寸或侧栏宽度变化时，处于「适合宽度/整页」的纸页重新适配；拖动分栏期间不重算，松手后统一适配。
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let timer = 0
    const observer = new ResizeObserver(() => {
      if (resizingRef.current) return
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (resizingRef.current) return
        if (fitModeRef.current) applyFit(fitModeRef.current)
      }, 80)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 左右侧栏拖动调宽：拖动时只改 DOM 宽度（rAF 节流），松手才提交状态并重新适配纸页。
  // 不触发整页重渲染，避免拖动时快照与纸页闪烁。
  useEffect(() => {
    let raf = 0
    const paint = () => {
      raf = 0
      const shell = shellRef.current
      if (!shell) return
      const { left, right } = resizeDraftRef.current
      if (typeof left === 'number') {
        const slot = shell.querySelector<HTMLElement>('.cw-reader-left-slot')
        if (slot) slot.style.width = left + 'px'
      }
      if (typeof right === 'number' && detailSlotRef.current) {
        detailSlotRef.current.style.width = right + 'px'
      }
    }
    const schedule = () => {
      if (!raf) raf = window.requestAnimationFrame(paint)
    }
    const onMove = (event: PointerEvent) => {
      const left = leftResizeRef.current
      if (left) {
        resizeDraftRef.current.left = Math.min(520, Math.max(220, left.width + (event.clientX - left.x)))
      }
      const right = rightResizeRef.current
      if (right) {
        resizeDraftRef.current.right = Math.min(760, Math.max(260, right.width - (event.clientX - right.x)))
      }
      if (left || right) schedule()
    }
    const finish = () => {
      const active = resizingRef.current
      if (!active) return
      const draft = resizeDraftRef.current
      leftResizeRef.current = null
      rightResizeRef.current = null
      resizingRef.current = null
      resizeDraftRef.current = {}
      if (raf) {
        window.cancelAnimationFrame(raf)
        raf = 0
      }
      shellRef.current?.classList.remove('is-resizing')
      if (active === 'left' && typeof draft.left === 'number') setLeftWidth(draft.left)
      if (active === 'right' && typeof draft.right === 'number') setRightWidth(draft.right)
      // 下一帧按松手后的宽度重新适配（若处于适合宽度/整页）
      window.requestAnimationFrame(() => {
        if (fitModeRef.current) applyFit(fitModeRef.current)
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      if (raf) window.cancelAnimationFrame(raf)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Ctrl/⌘ + 滚轮缩放（中间画布上滚动时拦截）。
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return () => {}
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return
      event.preventDefault()
      zoomBy(event.deltaY < 0 ? 0.1 : -0.1)
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 锁定页面滚动；键盘：Ctrl+S 保存、Esc 取消/退出沉浸/关闭、Enter 沉浸、Ctrl +/-/0 缩放、空格平移。
  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'm') {
        event.preventDefault()
        setMindMapOpen((previous) => !previous)
        return
      }
      // 附件图片灯箱 / 全屏笔记弹窗 / 思维导图专属框打开时，键盘交给浮层自己处理。
      if (document.querySelector('.cw-clip-lightbox, .cw-notes-fullscreen-backdrop, .cw-mindmap-modal-backdrop')) return
      const target = event.target instanceof HTMLElement ? event.target : null
      const typing = Boolean(
        target &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      )
      const ctrl = event.ctrlKey || event.metaKey
      if (ctrl && event.key.toLowerCase() === 's') {
        // 富文本编辑器内部已走 onSave 保存，避免同一次按键重复提交。
        if (target && typeof target.closest === 'function' && target.closest('.cw-rt-surface')) {
          if (event.defaultPrevented) return
        }
        event.preventDefault()
        if (mode === 'edit') persistDrafts()
        return
      }
      if (event.key === 'Escape') {
        // 搜索框里按 Esc 只取消输入焦点，不退出阅读页。
        if (typing && target?.closest('.cw-reader-search')) {
          event.preventDefault()
          target.blur()
          return
        }
        // 区域评论框打开时，Esc 收起评论框（没写评论的空区域批注自动移除）。
        if (areaCommentRef.current) {
          event.preventDefault()
          areaEscRef.current()
          return
        }
        // 自由写模式：Esc 退出书写模式回到正常阅读，不退出阅读页。
        if (freeWriteActiveRef.current) {
          event.preventDefault()
          exitFreeWriteRef.current()
          return
        }
        if (whiteboardOpenRef.current) {
          event.preventDefault()
          setWhiteboardOpen(false)
          return
        }
        if (areaToolActiveRef.current) {
          event.preventDefault()
          setAreaToolActive(false)
          return
        }
        // 文本批注：原位编辑 / 颜色弹层 / 文本放置工具打开时，Esc 只退出这一层，不退出阅读页。
        if (editingTextIdRef.current) {
          event.preventDefault()
          endTextEditRef.current(editingTextIdRef.current)
          return
        }
        if (textColorPopRef.current) {
          event.preventDefault()
          setTextColorPop(null)
          return
        }
        if (textFontPopRef.current) {
          event.preventDefault()
          setTextFontPop(null)
          return
        }
        if (textToolActiveRef.current) {
          event.preventDefault()
          setTextToolActive(false)
          return
        }
        // 选区工具条 / AI 浮框还开着时，Esc 只关闭浮层，不退出阅读页。
        if (document.querySelector('.cw-clip-sel-bar, .cw-reader-quickask')) {
          event.preventDefault()
          setSelectionBar(null)
          setQuickAsk(null)
          setQuickAskUpdate(null)
          window.getSelection()?.removeAllRanges()
          return
        }
        if (freeWriteMenuOpen) {
          event.preventDefault()
          setFreeWriteMenuOpen(false)
          return
        }
        event.preventDefault()
        if (mode === 'edit') finishEdit()
        else if (immersive) setImmersive(false)
        else onClose()
        return
      }
      if (mode === 'edit') return
      if (ctrl && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
        return
      }
      if (
        (event.key === 'Delete' || event.key === 'Backspace') &&
        !typing &&
        selectedFreeStrokeIdsRef.current.length > 0
      ) {
        event.preventDefault()
        eraseFreeSelectionRef.current()
        return
      }
      if (ctrl && (event.key === '=' || event.key === '+')) {
        event.preventDefault()
        zoomBy(0.15)
        return
      }
      if (ctrl && event.key === '-') {
        event.preventDefault()
        zoomBy(-0.15)
        return
      }
      if (ctrl && event.key === '0') {
        event.preventDefault()
        applyFit('width')
        return
      }
      if (event.key === 'Enter' && !immersive && !typing) {
        const actionable = target?.closest('button, [role="button"], a')
        if (!actionable) {
          event.preventDefault()
          setImmersive(true)
          return
        }
      }
      if (event.key === ' ' && !typing) {
        const actionable = target?.closest('button, [role="button"], a')
        if (actionable) return
        event.preventDefault()
        spaceHeldRef.current = true
        setSpacePan(true)
      }
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key !== ' ') return
      spaceHeldRef.current = false
      setSpacePan(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
    // saveEdit / cancelEdit / zoomBy / applyFit 内部读取 ref 与函数式 state，只需随 mode/immersive 重绑
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, immersive, onClose, freeWriteMenuOpen])

  // 空格/中键拖拽平移画布。
  const handleScrollPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const middleButton = event.button === 1
    if (!middleButton && !(event.button === 0 && spaceHeldRef.current)) return
    const element = scrollRef.current
    if (!element) return
    event.preventDefault()
    panRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: element.scrollLeft,
      top: element.scrollTop
    }
    element.setPointerCapture(event.pointerId)
    setPanning(true)
  }

  const handleScrollPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan || pan.pointerId !== event.pointerId) return
    const element = scrollRef.current
    if (!element) return
    element.scrollLeft = pan.left - (event.clientX - pan.x)
    element.scrollTop = pan.top - (event.clientY - pan.y)
  }

  const endScrollPan = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pan = panRef.current
    if (!pan) return
    panRef.current = null
    try {
      scrollRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针捕获已释放时忽略 */
    }
    setPanning(false)
  }

  // 读取术语集与生效状态；收藏 / 删除 / 切换使用方式后立即刷新。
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

  const refreshTermStatus = async () => {
    try {
      setTermStatus(await window.api.terminologyStatus())
    } catch {
      /* 状态刷新失败不影响术语已保存 */
    }
  }

  const saveTermList = async (next: TermEntry[]) => {
    const result = await window.api.terminologySave(next)
    if (!result.ok) throw new Error(result.error || '保存术语集失败')
    setTerms(result.terms)
    await refreshTermStatus()
  }

  const addTerm = async (input: { source: string; target: string }) => {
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
    await saveTermList(
      existing ? terms.map((term) => (term.id === existing.id ? entry : term)) : [...terms, entry]
    )
  }

  const removeTerm = async (id: string) => {
    await saveTermList(terms.filter((term) => term.id !== id))
  }

  /** 术语面板三个按钮：切换「术语版 / 对照版 / 仅收藏」，写入内置插件设置并刷新状态。 */
  const setTerminologyMode = async (mode: TerminologyMode) => {
    await window.api.builtinSaveSettings('builtin.terminology', { mode })
    await refreshTermStatus()
  }

  /** 滚动纸页时更新左侧「目录」当前小节高亮。 */
  useEffect(() => {
    const scrollEl = scrollRef.current
    if (!scrollEl || clipOutline.length === 0) {
      setOutlineIndex(0)
      return
    }
    let raf = 0
    const compute = () => {
      raf = 0
      const headings = clipHeadingElements(paperInnerRef.current)
      if (headings.length === 0) return
      const box = scrollEl.getBoundingClientRect()
      const probe = box.top + 96
      let next = 0
      headings.forEach((heading, index) => {
        if (heading.getBoundingClientRect().top <= probe) next = Math.min(index, clipOutline.length - 1)
      })
      setOutlineIndex((value) => (value === next ? value : next))
    }
    const onScroll = () => {
      if (!raf) raf = window.requestAnimationFrame(compute)
    }
    scrollEl.addEventListener('scroll', onScroll, { passive: true })
    const timer = window.setTimeout(compute, 120)
    return () => {
      window.clearTimeout(timer)
      scrollEl.removeEventListener('scroll', onScroll)
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [clipOutline, mode, displaySummary, readHtml])

  /** 左侧「目录」点击：滚动到纸页上对应的小节标题。 */
  const jumpToOutline = (page: number) => {
    const index = Math.max(0, page - 1)
    const scrollEl = scrollRef.current
    if (!scrollEl) return
    const headings = clipHeadingElements(paperInnerRef.current)
    const target = headings[index]
    setOutlineIndex(index)
    if (!target) return
    const box = scrollEl.getBoundingClientRect()
    const top = scrollEl.scrollTop + (target.getBoundingClientRect().top - box.top) - 26
    scrollEl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }

  // 读取 / 同步本文章的批注（与左侧「批注」面板、统一笔记弹窗共用同一份存储）。
  useEffect(() => {
    setAnnotations(loadReaderAnnotations(clipDocKey))
    setActiveAnnotationId(null)
    setSelectionBar(null)
    setSelectedText('')
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string }>).detail
      if (detail?.docKey && detail.docKey !== clipDocKey) return
      setAnnotations(loadReaderAnnotations(clipDocKey))
    }
    window.addEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onChange)
    return () => window.removeEventListener(READER_ANNOTATIONS_CHANGED_EVENT, onChange)
  }, [clipDocKey])

  // 在纸页上用 CSS Custom Highlight API 渲染高亮 / 下划线（不改动正文 DOM，退出阅读态自动清除）。
  // 拖动两端手柄期间用预览引文实时重算范围；同时算出选中高亮两端手柄的位置（与 PDF 阅读器一致）。
  useEffect(() => {
    const registry = (
      globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } }
    ).CSS?.highlights
    const HighlightCtor = (
      globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
    ).Highlight
    const clear = () => {
      marksRef.current.clear()
      if (registry) {
        highlightNamesRef.current.forEach((name) => registry.delete(name))
      }
      highlightNamesRef.current.clear()
    }
    clear()
    if (mode !== 'view' || !registry || !HighlightCtor) {
      setMarkHandles(null)
      setMarkFloat(null)
      setUnderlineSegments([])
      return
    }
    const root = paperInnerRef.current
    if (!root) {
      setUnderlineSegments([])
      return
    }
    const customStyles = document.createElement('style')
    document.head.appendChild(customStyles)
    const groups = new Map<string, Range[]>()
    const shown = annotations.map((annotation) =>
      markDragPreview && annotation.id === markDragPreview.id
        ? { ...annotation, text: markDragPreview.text, clipOccurrence: markDragPreview.occurrence }
        : annotation
    )
    for (const annotation of shown) {
      if (annotation.kind !== 'highlight' && annotation.kind !== 'underline') continue
      if (!annotation.text.trim()) continue
      const hits = findQuoteRanges(root, annotation.text, annotation.clipOccurrence)
      marksRef.current.set(annotation.id, hits)
      // 下划线改用纸页叠加的连续线段绘制（见下方 underlineSegments），不再走 ::highlight 的 text-decoration
      if (annotation.kind === 'underline') continue
      const custom = /^#[a-f0-9]{6}$/i.test(annotation.color) && !ANNOTATION_COLORS.some(c => c.value === annotation.color)
      const name = 'cw-anno-' + (custom ? annotation.color.slice(1) : annotationColorId(annotation.color)) + '-hl'
      if (custom && !groups.has(name)) {
        const style = 'background-color:' + annotation.color + '70'
        customStyles.sheet?.insertRule('::highlight(' + name + '){' + style + '}')
      }
      const ranges = groups.get(name) ?? []
      ranges.push(...hits)
      groups.set(name, ranges)
    }
    groups.forEach((ranges, name) => {
      if (ranges.length === 0) return
      try {
        registry.set(name, new HighlightCtor(...ranges))
        highlightNamesRef.current.add(name)
      } catch {
        /* 浏览器不支持时忽略（批注仍会显示在左侧批注列表） */
      }
    })
    const rootRect = root.getBoundingClientRect()
    const zoomRaw = Number(window.getComputedStyle(paperRef.current ?? root).zoom) || zoom || 1
    const effectiveZoom = zoomRaw > 0 ? zoomRaw : 1
    // 下划线：把每条批注的引文按视觉行分组，同一行所有文本片段合并成一条连续线段（跨空格与行内加粗不断开）。
    const nextUnderlines: ClipUnderlineSegment[] = []
    for (const annotation of shown) {
      if (annotation.kind !== 'underline' || !annotation.text.trim()) continue
      const color = annotationUnderlineColor(annotation.color)
      for (const range of marksRef.current.get(annotation.id) ?? []) {
        const rects = Array.from(range.getClientRects()).filter((box) => box.width > 0.5 && box.height > 0.5)
        const lines: Array<{ left: number; right: number; top: number; bottom: number; center: number }> = []
        for (const rect of rects) {
          const cy = (rect.top + rect.bottom) / 2
          const line = lines.find(
            (item) => Math.abs(item.center - cy) <= Math.max(6, (item.bottom - item.top) * 0.55)
          )
          if (line) {
            line.left = Math.min(line.left, rect.left)
            line.right = Math.max(line.right, rect.right)
            line.top = Math.min(line.top, rect.top)
            line.bottom = Math.max(line.bottom, rect.bottom)
            line.center = (line.top + line.bottom) / 2
          } else {
            lines.push({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, center: cy })
          }
        }
        for (const line of lines) {
          const width = (line.right - line.left) / effectiveZoom
          if (width < 1) continue
          nextUnderlines.push({
            key: `${annotation.id}:${line.top.toFixed(1)}:${line.left.toFixed(1)}`,
            left: (line.left - rootRect.left) / effectiveZoom,
            top: (line.bottom - rootRect.top) / effectiveZoom - 2,
            width,
            color
          })
        }
      }
    }
    setUnderlineSegments((previous) => {
      if (previous.length === 0 && nextUnderlines.length === 0) return previous
      if (
        previous.length === nextUnderlines.length &&
        previous.every((item, index) => {
          const next = nextUnderlines[index]
          return (
            item.key === next.key &&
            Math.abs(item.left - next.left) < 0.3 &&
            Math.abs(item.top - next.top) < 0.3 &&
            Math.abs(item.width - next.width) < 0.3 &&
            item.color === next.color
          )
        })
      ) {
        return previous
      }
      return nextUnderlines
    })
    // 选中高亮 / 下划线的两端手柄：按实际渲染的行框换算成纸页局部坐标（纸页带 CSS zoom）。
    const activeShown = activeAnnotationId
      ? shown.find(
          (item) =>
            item.id === activeAnnotationId &&
            (item.kind === 'highlight' || item.kind === 'underline')
        )
      : null
    let nextHandles: ClipMarkHandles | null = null
    let nextFloat: ClipMarkFloat | null = null
    if (activeShown) {
      const rects = (marksRef.current.get(activeShown.id) ?? []).flatMap((range) =>
        Array.from(range.getClientRects()).filter((box) => box.width > 0.5 && box.height > 0.5)
      )
      if (rects.length > 0) {
        const first = rects[0]
        const last = rects[rects.length - 1]
        nextHandles = {
          start: {
            left: (first.left - rootRect.left) / effectiveZoom,
            top: (first.top - rootRect.top) / effectiveZoom,
            height: first.height / effectiveZoom
          },
          end: {
            left: (last.right - rootRect.left) / effectiveZoom,
            top: (last.top - rootRect.top) / effectiveZoom,
            height: last.height / effectiveZoom
          }
        }
        // 选中高亮 / 下划线后浮在整段批注上方的改色 / 删除工具条（多行时取全部行的并集上缘居中）。
        const minLeft = Math.min(...rects.map((box) => box.left))
        const maxRight = Math.max(...rects.map((box) => box.right))
        const minTop = Math.min(...rects.map((box) => box.top))
        nextFloat = {
          left: ((minLeft + maxRight) / 2 - rootRect.left) / effectiveZoom,
          top: (minTop - rootRect.top) / effectiveZoom
        }
      }
    }
    setMarkHandles((previous) => {
      if (!previous && !nextHandles) return previous
      if (
        previous &&
        nextHandles &&
        previous.start.left === nextHandles.start.left &&
        previous.start.top === nextHandles.start.top &&
        previous.start.height === nextHandles.start.height &&
        previous.end.left === nextHandles.end.left &&
        previous.end.top === nextHandles.end.top &&
        previous.end.height === nextHandles.end.height
      ) {
        return previous
      }
      return nextHandles
    })
    setMarkFloat((previous) => {
      if (!previous && !nextFloat) return previous
      if (
        previous &&
        nextFloat &&
        Math.abs(previous.left - nextFloat.left) < 0.5 &&
        Math.abs(previous.top - nextFloat.top) < 0.5
      ) {
        return previous
      }
      return nextFloat
    })
    return () => { customStyles.remove(); clear() }
  }, [annotations, markDragPreview, activeAnnotationId, zoom, mode, displaySummary, readHtml, paperLayoutVersion])

  // 纸页尺寸 / 内容高度变化（图片加载、读取宽度变化、分栏切换等）时触发下划线线段重算。
  useEffect(() => {
    if (mode !== 'view') return
    const root = paperInnerRef.current
    if (!root) return
    let raf = 0
    const observer = new ResizeObserver(() => {
      window.cancelAnimationFrame(raf)
      raf = window.requestAnimationFrame(() => setPaperLayoutVersion((value) => value + 1))
    })
    observer.observe(root)
    return () => {
      window.cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [mode, readHtml, displaySummary, clipDocKey])

  /** 根据当前文本选区显示 / 隐藏浮动批注工具条。 */
  const updateSelectionBar = () => {
    if (mode !== 'view') {
      setSelectionBar(null)
      return
    }
    const root = paperInnerRef.current
    const selection = window.getSelection()
    if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) {
      setSelectedText('')
      return
    }
    const range = selection.getRangeAt(0)
    if (!root.contains(range.commonAncestorContainer)) return
    const text = normalizeTextWithMap(range.toString()).norm.trim()
    if (!text) {
      setSelectedText('')
      return
    }
    const rect = range.getBoundingClientRect()
    const below = rect.top <= 150
    const x = Math.min(window.innerWidth - 190, Math.max(190, rect.left + rect.width / 2))
    const y = below ? rect.bottom + 14 : rect.top - 10
    setActiveAnnotationId(null)
    setSelectedText(text)
    const occurrence = findQuoteRanges(root, text).findIndex(hit =>
      hit.compareBoundaryPoints(Range.END_TO_START, range) < 0 &&
      hit.compareBoundaryPoints(Range.START_TO_END, range) > 0)
    setSelectionBar({
      x,
      y,
      text,
      below,
      occurrence: Math.max(0, occurrence),
      anchor: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom }
    })
  }

  // 阅读态监听纸页选区：选中文字时弹出「高亮 / 下划线 / 写批注」工具条。
  useEffect(() => {
    if (mode !== 'view') {
      setSelectionBar(null)
      return
    }
    const root = paperInnerRef.current
    if (!root) return
    let raf = 0
    const schedule = () => {
      window.cancelAnimationFrame(raf)
      raf = window.requestAnimationFrame(() => updateSelectionBar())
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.cw-clip-sel-bar, .cw-clip-sel-trans')) return
      setSelectionBar(null)
    }
    const onScroll = () => setSelectionBar(null)
    root.addEventListener('mouseup', schedule)
    root.addEventListener('keyup', schedule)
    document.addEventListener('selectionchange', schedule)
    document.addEventListener('mousedown', onPointerDown, true)
    scrollRef.current?.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.cancelAnimationFrame(raf)
      root.removeEventListener('mouseup', schedule)
      root.removeEventListener('keyup', schedule)
      document.removeEventListener('selectionchange', schedule)
      document.removeEventListener('mousedown', onPointerDown, true)
      scrollRef.current?.removeEventListener('scroll', onScroll)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  // 选区批注工具条打开时，Esc 只关闭工具条。
  useEffect(() => {
    if (!selectionBar) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setSelectionBar(null)
      window.getSelection()?.removeAllRanges()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [selectionBar])

  // 原地问 AI 浮框：订阅对应请求的答案流（AI 面板把同一条助手消息的状态回传过来）。
  const quickAskRequestId = quickAsk?.phase === 'answer' ? quickAsk.requestId ?? null : null
  useEffect(() => {
    if (quickAskRequestId === null) {
      setQuickAskUpdate(null)
      return
    }
    setQuickAskUpdate(getQuickAskUpdate(quickAskRequestId))
    return subscribeQuickAskUpdate(quickAskRequestId, (update) => setQuickAskUpdate(update))
  }, [quickAskRequestId])

  // 输入态点击别处收起；答案浮框保持到用户手动关闭 / Esc（与 PDF 阅读器一致）。
  const quickAskInputOpen = quickAsk?.phase === 'input'
  useEffect(() => {
    if (!quickAskInputOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (!target.closest('.cw-reader-quickask, .cw-clip-sel-bar')) {
        setQuickAsk(null)
        setQuickAskUpdate(null)
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [quickAskInputOpen])

  /** 把当前选区保存为高亮 / 下划线批注（可同时写入批注评论）。 */
  const createClipAnnotation = (kind: 'highlight' | 'underline', comment = '', colorOverride?: string) => {
    const text = selectionBar?.text.trim()
    if (!text || !selectionBar) return
    const annotation = makeReaderAnnotation({
      page: 1,
      kind,
      color: colorOverride || selColor || DEFAULT_ANNOTATION_COLOR,
      text,
      comment: comment.trim(),
      rects: []
    })
    annotation.clipOccurrence = selectionBar.occurrence
    const next = addReaderAnnotation(clipDocKey, annotation)
    setAnnotations(next)
    setActiveAnnotationId(annotation.id)
    setSelectionBar(null)
    setSelCommentOpen(false)
    setSelComment('')
    window.getSelection()?.removeAllRanges()
    // 只写了高亮 / 下划线时留在原处阅读；写了批注内容才展开左侧「批注」面板方便继续编辑
    if (comment.trim()) {
      setLeftTool('annotations')
      setLeftOpen(true)
    }
  }

  /** 划词工具条「收藏术语」：中文预填到规范译名、英文预填到原文术语，并打开左侧术语集。 */
  const collectSelectionAsTerm = () => {
    const text = (selectionBar?.text || selectedText || '').replace(/\s+/g, ' ').trim().slice(0, 200)
    if (!text) return
    const hasCjk = /[\u4e00-\u9fff]/.test(text)
    setTermDraft({
      source: hasCjk ? '' : text,
      target: hasCjk ? text : '',
      nonce: Date.now()
    })
    setSelectionBar(null)
    setSelCommentOpen(false)
    window.getSelection()?.removeAllRanges()
    setLeftTool('terms')
    setLeftOpen(true)
  }

  /** 在纸页里定位到某条批注引文并滚动到可见位置。 */
  const locateClipAnnotation = (id: string) => {
    setActiveAnnotationId(id)
    const annotation = annotations.find((item) => item.id === id)
    const root = paperInnerRef.current
    const scrollEl = scrollRef.current
    if (!annotation || !root || !scrollEl) return
    if (annotation.kind === 'text' || annotation.kind === 'area') {
      const selector =
        annotation.kind === 'area'
          ? `[data-area-box="${id}"]`
          : `[data-annotation-id="${id}"]`
      const card = paperRef.current?.querySelector<HTMLElement>(selector)
      if (!card) return
      const rect = card.getBoundingClientRect()
      const box = scrollEl.getBoundingClientRect()
      if (rect.top < box.top + 32 || rect.bottom > box.bottom - 32) {
        scrollEl.scrollTo({
          top: scrollEl.scrollTop + rect.top - box.top - box.height / 3,
          behavior: 'smooth'
        })
      }
      return
    }
    const range = findQuoteRanges(root, annotation.text, annotation.clipOccurrence ?? 0)[0]
    if (!range) return
    const rect = range.getBoundingClientRect()
    const box = scrollEl.getBoundingClientRect()
    if (rect.top < box.top + 32 || rect.bottom > box.bottom - 32) {
      scrollEl.scrollTo({
        top: scrollEl.scrollTop + rect.top - box.top - box.height / 3,
        behavior: 'smooth'
      })
    }
  }

  // 与「全屏笔记」弹窗联动：弹窗里点某条批注 → 定位并滚到纸页上对应的引文。
  const locateClipRef = useRef(locateClipAnnotation)
  locateClipRef.current = locateClipAnnotation
  useEffect(() => {
    const onLocate = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string; id?: string }>).detail
      if (!detail?.id || detail.docKey !== clipDocKey) return
      locateClipRef.current(detail.id)
    }
    window.addEventListener(READER_ANNOTATION_LOCATE_EVENT, onLocate)
    return () => window.removeEventListener(READER_ANNOTATION_LOCATE_EVENT, onLocate)
  }, [clipDocKey])

  const deleteClipAnnotation = (id: string) => {
    const next = deleteReaderAnnotation(clipDocKey, id)
    setAnnotations(next)
    if (activeAnnotationId === id) setActiveAnnotationId(null)
    if (editingTextId === id) setEditingTextId(null)
    if (textColorPop?.id === id) setTextColorPop(null)
  }

  const toggleClipAnnotationPin = (id: string) => {
    const item = annotations.find((annotation) => annotation.id === id)
    if (!item) return
    setAnnotations(updateReaderAnnotation(clipDocKey, id, { pinned: !item.pinned }))
  }

  const updateClipAnnotation = (id: string, patch: ReaderAnnotationPatch) => {
    setAnnotations(updateReaderAnnotation(clipDocKey, id, patch))
  }

  // ---------- 文本批注（与 PDF 阅读器同款：放置 / 原位编辑 / 拖动 / 缩放 / 旋转 / 改色 / 删除） ----------
  /** 工具激活时点击纸页：在该位置放一个空文本框并直接进入原位编辑。 */
  const placeTextAnnotation = (x: number, y: number) => {
    const annotation = makeReaderAnnotation({
      page: 1,
      kind: 'text',
      color: selColor || DEFAULT_ANNOTATION_COLOR,
      anchor: { x, y },
      text: ''
    })
    setAnnotations(addReaderAnnotation(clipDocKey, annotation))
    setTextToolActive(false)
    setTextColorPop(null)
    setSelectionBar(null)
    setActiveAnnotationId(annotation.id)
    setEditingTextId(annotation.id)
  }

  /** 原位输入即写入批注数据（左侧批注列表 / 刷新后都能看到）。 */
  const handleTextAnnotationInput = (id: string, text: string) => {
    setAnnotations(updateReaderAnnotation(clipDocKey, id, { text }))
  }

  /** 双击文本批注：进入原位编辑（WPS 文本框式）。 */
  const startTextAnnotationEdit = (id: string) => {
    const annotation = annotationsRef.current.find((item) => item.id === id)
    if (!annotation || annotation.kind !== 'text') return
    setTextColorPop(null)
    setActiveAnnotationId(id)
    setEditingTextId(id)
  }

  /** 结束原位编辑：空文本草稿自动移除；非空保留为正式文本批注；同时清除选中态。 */
  const endTextAnnotationEdit = (id: string) => {
    setEditingTextId((previous) => (previous === id ? null : previous))
    setActiveAnnotationId((previous) => (previous === id ? null : previous))
    const annotation = annotationsRef.current.find((item) => item.id === id)
    if (annotation && annotation.kind === 'text' && !annotation.text.trim()) {
      setAnnotations(deleteReaderAnnotation(clipDocKey, id))
    }
  }
  endTextEditRef.current = endTextAnnotationEdit

  /** 文本批注拖动 / 旋转 / 缩放：实时更新当前视图，松手后再持久化。 */
  const applyTextTransform = (
    id: string,
    patch: Pick<ReaderAnnotationPatch, 'anchor' | 'boxWidth' | 'boxHeight' | 'fontScale' | 'rotation'>,
    final: boolean
  ) => {
    const next = annotationsRef.current.map((item) =>
      item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item
    )
    annotationsRef.current = next
    setAnnotations(next)
    if (final) setAnnotations(updateReaderAnnotation(clipDocKey, id, patch))
  }

  const startTextAnnotationMove = (
    event: ReactPointerEvent<HTMLElement>,
    annotation: ReaderAnnotation
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if (
      (event.target as HTMLElement | null)?.closest(
        '.cw-reader-annotation-rotate-handle, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger, .cw-reader-annotation-font-trigger, .cw-reader-annotation-handle'
      )
    ) {
      return
    }
    event.stopPropagation()
    const paper = paperRef.current
    if (!paper) return
    const paperRect = paper.getBoundingClientRect()
    if (!(paperRect.width > 0) || !(paperRect.height > 0)) return
    const startAnchor = annotation.anchor ?? { x: 0.08, y: 0.08 }
    const startX = event.clientX
    const startY = event.clientY
    let latest = startAnchor
    const onMove = (ev: PointerEvent) => {
      latest = {
        x: Math.min(0.97, Math.max(0, startAnchor.x + (ev.clientX - startX) / paperRect.width)),
        y: Math.min(0.96, Math.max(0, startAnchor.y + (ev.clientY - startY) / paperRect.height))
      }
      applyTextTransform(annotation.id, { anchor: latest }, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      applyTextTransform(annotation.id, { anchor: latest }, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const startTextAnnotationRotate = (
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
      applyTextTransform(annotation.id, { rotation: latest }, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      applyTextTransform(annotation.id, { rotation: latest }, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** 文本批注缩放（类 WPS 文本框）：只拖动左右控点改变框宽（西侧拖动同时移动锚点），文字自动换行重排，字号不变。 */
  const startTextAnnotationResize = (
    event: ReactPointerEvent<HTMLSpanElement>,
    annotation: ReaderAnnotation,
    mode: string
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const paper = paperRef.current
    if (!paper) return
    const paperRect = paper.getBoundingClientRect()
    if (!(paperRect.width > 0) || !(paperRect.height > 0)) return
    // 纸页带 CSS zoom：DOM 尺寸除以 zoom 才是纸页内局部像素。
    const zoomNow = zoomRef.current || 1
    const pageW = paperRect.width / zoomNow
    const item = (event.currentTarget as HTMLElement).closest(
      '.cw-reader-annotation-text-item'
    ) as HTMLElement | null
    const box =
      (item?.querySelector(
        '.cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-text-card'
      ) as HTMLElement | null)?.getBoundingClientRect() ?? item?.getBoundingClientRect()
    if (!box || !(box.width > 0)) return
    const startAnchor = annotation.anchor ?? { x: 0.08, y: 0.08 }
    const startW =
      annotation.boxWidth !== undefined ? annotation.boxWidth : Math.round(box.width / zoomNow)
    const startX = event.clientX
    const MIN_W = Math.max(20, clipTextScaled(90))
    let latest = {
      anchor: { ...startAnchor },
      boxWidth: clipTextStoredSize(startW)
    }
    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoomNow
      let w = startW
      let ax = startAnchor.x
      if (mode.includes('e')) {
        const maxW = Math.max(MIN_W, pageW * (1 - startAnchor.x) - 2)
        w = Math.max(MIN_W, Math.min(maxW, startW + dx))
      }
      if (mode.includes('w')) {
        const maxW = Math.max(MIN_W, startW + startAnchor.x * pageW)
        w = Math.max(MIN_W, Math.min(maxW, startW - dx))
        ax = startAnchor.x + (startW - w) / pageW
      }
      latest = {
        anchor: {
          x: Math.max(0, Math.min(0.98, ax)),
          y: startAnchor.y
        },
        boxWidth: clipTextStoredSize(w)
      }
      applyTextTransform(annotation.id, latest, false)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      applyTextTransform(annotation.id, latest, true)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** 打开文本框选中框上的字号菜单（整框统一调整字号）。 */
  const openTextAnnotationFont = (id: string, anchorRect: DOMRect) => {
    const width = 58
    const height = 300
    const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
    const left = Math.min(viewportWidth - width - 8, Math.max(8, anchorRect.left - 8))
    const top =
      anchorRect.bottom + 10 + height <= viewportHeight
        ? anchorRect.bottom + 10
        : Math.max(8, anchorRect.top - height - 10)
    setTextColorPop(null)
    setTextFontPop({ id, left: Math.round(left), top: Math.round(top) })
  }

  const applyTextAnnotationFont = (id: string, size: number) => {
    applyTextTransform(id, { fontScale: textFontSizeToScale(size) }, true)
    setTextFontPop(null)
  }

  /** 打开文本框选中框上的颜色弹出层（常用色点 + 色轮）。 */
  const openTextAnnotationColor = (id: string, anchorRect: DOMRect) => {
    // 9 个色点 + 色轮按钮 + 内边距的实际宽度约 234px，留余量避免贴右边缘被裁掉
    const width = 246
    const height = 42
    const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight
    const left = Math.min(viewportWidth - width - 8, Math.max(8, anchorRect.left - 6))
    const top =
      anchorRect.bottom + 10 + height <= viewportHeight
        ? anchorRect.bottom + 10
        : Math.max(8, anchorRect.top - height - 10)
    const position = { id, left: Math.round(left), top: Math.round(top) }
    setTextFontPop(null)
    setTextColorPop((previous) =>
      previous &&
      previous.id === position.id &&
      Math.abs(previous.left - position.left) < 2 &&
      Math.abs(previous.top - position.top) < 2
        ? null
        : position
    )
  }

  // 原位编辑文本时，点击编辑框外的任何位置立即完成编辑（点页面 / 点其他批注都可靠生效）。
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
      endTextEditRef.current(editingTextId)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [editingTextId])

  // 文本批注选中态（非编辑）：点击空白 / 其他批注 / 正文文字时取消选中，控制框随之消失。
  const activeTextId = activeText?.id ?? null
  useEffect(() => {
    if (!activeTextId) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (
        target.closest(
          '.cw-reader-annotation-text-item, .cw-reader-annotation-text-card, .cw-reader-annotation-text-frame, .cw-reader-annotation-text-editor-wrap, .cw-reader-annotation-delete, .cw-reader-annotation-color-trigger, .cw-reader-annotation-color-pop, .cw-reader-annotation-font-trigger, .cw-reader-annotation-font-pop, .cw-reader-annotation-handle, .cw-reader-annotation-rotate-handle'
        )
      ) {
        return
      }
      setActiveAnnotationId((previous) => (previous === activeTextId ? null : previous))
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [activeTextId])

  // 颜色弹层 / 字号菜单：点击别处收起。
  useEffect(() => {
    if (!textColorPop && !textFontPop) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (textColorPop) {
        if (!target?.closest('.cw-reader-annotation-color-pop, .cw-reader-annotation-color-trigger')) {
          setTextColorPop(null)
        }
      }
      if (textFontPop) {
        if (!target?.closest('.cw-reader-annotation-font-pop, .cw-reader-annotation-font-trigger')) {
          setTextFontPop(null)
        }
      }
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [textColorPop, textFontPop])

  // 顶栏「自由写」下拉：点击菜单外区域收起。
  useEffect(() => {
    if (!freeWriteMenuOpen) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target?.closest('.cw-reader-freewrite-wrap')) setFreeWriteMenuOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [freeWriteMenuOpen])

  /**
   * 拖动高亮 / 下划线两端手柄（与 PDF 阅读器一致）：
   * 按指针所在字符位置重算起止点，支持跨行、跨段扩展 / 收缩；拖动期间实时预览，松手后落盘。
   */
  const startClipHighlightDrag = (
    event: ReactPointerEvent<HTMLElement>,
    annotation: ReaderAnnotation,
    side: 'start' | 'end'
  ) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const root = paperInnerRef.current
    if (!root) return
    const ranges = marksRef.current.get(annotation.id) ?? []
    if (ranges.length === 0) return
    const firstRange = ranges[0]
    const lastRange = ranges[ranges.length - 1]
    const fixedStartNode = firstRange.startContainer
    const fixedStartOffset = firstRange.startOffset
    const fixedEndNode = lastRange.endContainer
    const fixedEndOffset = lastRange.endOffset

    setSelectionBar(null)
    setSelCommentOpen(false)
    window.getSelection()?.removeAllRanges()
    root.classList.add('is-dragging-highlight')

    const caretRangeAt = (x: number, y: number): Range | null => {
      const doc = document as Document & {
        caretRangeFromPoint?: (px: number, py: number) => Range | null
        caretPositionFromPoint?: (
          px: number,
          py: number
        ) => { offsetNode: Node; offset: number } | null
      }
      let caret: Range | null = null
      if (typeof doc.caretRangeFromPoint === 'function') {
        caret = doc.caretRangeFromPoint(x, y)
      } else if (typeof doc.caretPositionFromPoint === 'function') {
        const position = doc.caretPositionFromPoint(x, y)
        if (position) {
          caret = document.createRange()
          caret.setStart(position.offsetNode, position.offset)
          caret.collapse(true)
        }
      }
      if (!caret || !root.contains(caret.startContainer)) return null
      return caret
    }

    const onMove = (ev: PointerEvent) => {
      const caret = caretRangeAt(ev.clientX, ev.clientY)
      if (!caret) return
      const next = document.createRange()
      try {
        if (side === 'end') {
          next.setStart(fixedStartNode, fixedStartOffset)
          next.setEnd(caret.startContainer, caret.startOffset)
        } else {
          next.setStart(caret.startContainer, caret.startOffset)
          next.setEnd(fixedEndNode, fixedEndOffset)
        }
      } catch {
        return
      }
      if (next.collapsed) return
      const text = normalizeTextWithMap(next.toString()).norm.trim()
      if (!text) return
      const occurrence = occurrenceForRange(root, text, next)
      const current = markDragPreviewRef.current
      if (
        current &&
        current.id === annotation.id &&
        current.text === text &&
        current.occurrence === occurrence
      ) {
        return
      }
      const preview = { id: annotation.id, text, occurrence }
      markDragPreviewRef.current = preview
      setMarkDragPreview(preview)
    }

    const finish = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      root.classList.remove('is-dragging-highlight')
      const commit = markDragPreviewRef.current
      markDragPreviewRef.current = null
      setMarkDragPreview(null)
      if (commit && commit.id === annotation.id) {
        updateClipAnnotation(annotation.id, {
          text: commit.text,
          clipOccurrence: commit.occurrence
        })
      }
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  // ---------- 自由写（纸页直接书写 + 悬浮白板，与 PDF 阅读器一致） ----------
  const updateFreeStrokes = (updater: (list: FreeWriteStroke[]) => FreeWriteStroke[]) => {
    const next = updater(freeStrokesRef.current)
    freeStrokesRef.current = next
    setFreeStrokes(next)
    saveFreeWritePart(clipDocKey, 'full', next)
  }

  const handleFreeStrokeErase = (id: string) => {
    updateFreeStrokes((list) => list.filter((item) => item.id !== id))
    setSelectedFreeStrokeIds((previous) => previous.filter((item) => item !== id))
  }

  const eraseSelectedFreeStrokes = () => {
    if (selectedFreeStrokeIdsRef.current.length === 0) return
    const targets = new Set(selectedFreeStrokeIdsRef.current)
    updateFreeStrokes((list) => list.filter((item) => !targets.has(item.id)))
    setSelectedFreeStrokeIds([])
  }
  eraseFreeSelectionRef.current = eraseSelectedFreeStrokes

  const exitFreeWrite = () => {
    setFreeWriteActive(false)
    setFreeDraft(null)
    setFreeMarquee(null)
    setSelectedFreeStrokeIds([])
    setFreeWriteNotice('')
  }
  exitFreeWriteRef.current = exitFreeWrite

  const enterFreeWrite = () => {
    setTextToolActive(false)
    setAreaToolActive(false)
    setAreaComment(null)
    setSelectionBar(null)
    setSelCommentOpen(false)
    setActiveAnnotationId(null)
    setTextColorPop(null)
    setEditingTextId(null)
    setFreeWriteEraser(false)
    setFreeWriteSelectMode(false)
    setSelectedFreeStrokeIds([])
    setFreeWriteActive(true)
    setFreeWriteNotice('')
    window.getSelection()?.removeAllRanges()
  }

  const openWhiteboard = () => {
    setFreeWriteActive(false)
    setFreeDraft(null)
    setFreeMarquee(null)
    setSelectedFreeStrokeIds([])
    setWhiteboardOpen(true)
  }

  // 白板「写入文章」或跨区域同步后，纸页手写笔迹即时刷新（与 PDF 阅读器共用同一份存储）。
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ docKey?: string; part?: string }>).detail
      if (detail?.docKey !== clipDocKey) return
      const loaded = loadFreeWrite(clipDocKey).full
      if (JSON.stringify(loaded) === JSON.stringify(freeStrokesRef.current)) return
      freeStrokesRef.current = loaded
      setFreeStrokes(loaded)
      setSelectedFreeStrokeIds((previous) =>
        previous.filter((id) => loaded.some((stroke) => stroke.id === id))
      )
    }
    window.addEventListener(FREE_WRITE_CHANGE_EVENT, onChange)
    return () => window.removeEventListener(FREE_WRITE_CHANGE_EVENT, onChange)
  }, [clipDocKey])

  /** 在纸页手写层按下指针：画笔书写 / 橡皮擦 / 框选（与 PDF 阅读器一致）。 */
  const startFreeWrite = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (!freeWriteActive) return
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const root = paperInnerRef.current
    if (!root) return
    const pageRect = root.getBoundingClientRect()
    if (!(pageRect.width > 0) || !(pageRect.height > 0)) return
    const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
    const pointAt = (clientX: number, clientY: number): FreeWritePoint => ({
      x: clamp01((clientX - pageRect.left) / pageRect.width),
      y: clamp01((clientY - pageRect.top) / pageRect.height)
    })

    if (freeWriteEraser) {
      const eraseAt = (clientX: number, clientY: number) => {
        const point = pointAt(clientX, clientY)
        const hit = findFreeWriteStrokeAt(
          freeStrokesRef.current,
          point,
          pageRect.width,
          pageRect.height,
          10
        )
        if (hit) handleFreeStrokeErase(hit.id)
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

    // 框选模式（或 Shift + 拖动）：拖出矩形选中与矩形相交的笔迹，可删除。
    if (freeWriteSelectMode || event.shiftKey) {
      const startPoint = pointAt(event.clientX, event.clientY)
      const startX = event.clientX
      const startY = event.clientY
      const additive = event.shiftKey
      const base = additive ? selectedFreeStrokeIds.slice() : []
      let latest: AnnotationRect = { x: startPoint.x, y: startPoint.y, w: 0, h: 0 }
      setFreeMarquee(latest)
      const onMove = (ev: PointerEvent) => {
        const next = pointAt(ev.clientX, ev.clientY)
        latest = {
          x: Math.min(startPoint.x, next.x),
          y: Math.min(startPoint.y, next.y),
          w: Math.abs(next.x - startPoint.x),
          h: Math.abs(next.y - startPoint.y)
        }
        setFreeMarquee(latest)
      }
      const onUp = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        setFreeMarquee(null)
        if (Math.abs(ev.clientX - startX) < 4 && Math.abs(ev.clientY - startY) < 4) {
          const hit = findFreeWriteStrokeAt(
            freeStrokesRef.current,
            pointAt(ev.clientX, ev.clientY),
            pageRect.width,
            pageRect.height,
            12
          )
          const next = hit ? (additive ? Array.from(new Set([...base, hit.id])) : [hit.id]) : base
          setSelectedFreeStrokeIds(next)
          return
        }
        const hits = freeStrokesRef.current
          .filter((stroke) => fullStrokeInMarquee(stroke, latest))
          .map((stroke) => stroke.id)
        setSelectedFreeStrokeIds(additive ? Array.from(new Set([...base, ...hits])) : hits)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      return
    }

    // 画笔模式：直接书写，不再点选笔迹（避免误触）。
    setSelectedFreeStrokeIds([])
    const stroke: FreeWriteStroke = {
      id: `fw-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      page: 1,
      color: freeWriteColor,
      width: 3.2,
      points: [pointAt(event.clientX, event.clientY)]
    }
    freeDraftRef.current = stroke
    setFreeDraft(stroke)
    const onMove = (ev: PointerEvent) => {
      const draft = freeDraftRef.current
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
      setFreeDraft({ ...draft, points: draft.points.slice() })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const draft = freeDraftRef.current
      freeDraftRef.current = null
      setFreeDraft(null)
      if (!draft) return
      const points = draft.points.slice()
      if (points.length === 1) {
        const p = points[0]
        points.push({ x: Math.min(1, p.x + 0.0006), y: Math.min(1, p.y + 0.0006) })
      }
      updateFreeStrokes((list) => [...list, { ...draft, points }])
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  // ---------- 区域批注（与 PDF 阅读器一致：在纸页拖拽框选一块区域并写评论） ----------
  const openAreaComment = (id: string, rect: DOMRect) => {
    const annotation = annotationsRef.current.find((item) => item.id === id)
    if (!annotation) return
    const width = 280
    const left = Math.min(window.innerWidth - width - 10, Math.max(10, rect.left))
    const top = Math.min(window.innerHeight - 150, Math.max(10, rect.bottom + 10))
    setAreaComment({
      id,
      left: Math.round(left),
      top: Math.round(top),
      text: annotation.comment || ''
    })
  }

  const startAreaDraw = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!areaToolActive) return
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const paper = paperRef.current
    if (!paper) return
    const paperRect = paper.getBoundingClientRect()
    if (!(paperRect.width > 0) || !(paperRect.height > 0)) return
    const clamp01 = (value: number) => Math.min(1, Math.max(0, value))
    const start = {
      x: clamp01((event.clientX - paperRect.left) / paperRect.width),
      y: clamp01((event.clientY - paperRect.top) / paperRect.height)
    }
    let latest: AnnotationRect = { x: start.x, y: start.y, w: 0, h: 0 }
    setAreaDraft(latest)
    const onMove = (ev: PointerEvent) => {
      const nx = clamp01((ev.clientX - paperRect.left) / paperRect.width)
      const ny = clamp01((ev.clientY - paperRect.top) / paperRect.height)
      latest = {
        x: Math.min(start.x, nx),
        y: Math.min(start.y, ny),
        w: Math.abs(nx - start.x),
        h: Math.abs(ny - start.y)
      }
      setAreaDraft(latest)
    }
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setAreaDraft(null)
      const nx = clamp01((ev.clientX - paperRect.left) / paperRect.width)
      const ny = clamp01((ev.clientY - paperRect.top) / paperRect.height)
      const rect = {
        x: Math.min(start.x, nx),
        y: Math.min(start.y, ny),
        w: Math.abs(nx - start.x),
        h: Math.abs(ny - start.y)
      }
      if (rect.w <= 0.008 || rect.h <= 0.008) return
      const annotation = makeReaderAnnotation({
        page: 1,
        kind: 'area',
        color: selColor || DEFAULT_ANNOTATION_COLOR,
        rects: [rect],
        text: '',
        comment: ''
      })
      const next = addReaderAnnotation(clipDocKey, annotation)
      annotationsRef.current = next
      setAnnotations(next)
      setAreaToolActive(false)
      setActiveAnnotationId(annotation.id)
      const left = paperRect.left + rect.x * paperRect.width
      const top = paperRect.top + rect.y * paperRect.height
      openAreaComment(
        annotation.id,
        new DOMRect(left, top, rect.w * paperRect.width, rect.h * paperRect.height)
      )
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const saveAreaComment = () => {
    if (!areaComment) return
    const text = areaComment.text.trim()
    const annotation = annotationsRef.current.find((item) => item.id === areaComment.id)
    if (!annotation) {
      setAreaComment(null)
      return
    }
    if (!text) {
      // 没写评论的空区域批注不留
      const next = deleteReaderAnnotation(clipDocKey, areaComment.id)
      annotationsRef.current = next
      setAnnotations(next)
      if (activeAnnotationId === areaComment.id) setActiveAnnotationId(null)
    } else {
      const next = updateReaderAnnotation(clipDocKey, areaComment.id, { comment: text })
      annotationsRef.current = next
      setAnnotations(next)
    }
    setAreaComment(null)
  }
  areaEscRef.current = saveAreaComment

  // ---------- 截图问 AI（与 PDF 阅读器同款：剪刀悬浮按钮 → 抓当前窗口画面 → 框选裁剪 → 原地问 AI） ----------
  const showShotNotice = (text: string) => {
    setShotNotice(text)
    if (shotNoticeTimerRef.current) window.clearTimeout(shotNoticeTimerRef.current)
    if (!text) return
    shotNoticeTimerRef.current = window.setTimeout(() => setShotNotice(''), 2600)
  }

  const handleShotArmClick = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (shotArmed) {
      setShotArmed(false)
      return
    }
    const rect = event.currentTarget.getBoundingClientRect()
    setShotAnchor({
      x: Math.max(8, Math.min(window.innerWidth - 56, Math.round(rect.left - 10))),
      y: Math.max(8, Math.min(window.innerHeight - 60, Math.round(rect.bottom + 10)))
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
    const left = Math.max(
      12,
      Math.min(window.innerWidth - width - 12, Math.round(window.innerWidth / 2 - width / 2))
    )
    const top = Math.max(64, Math.min(window.innerHeight - 160, 92))
    setSelectionBar(null)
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

  // ---------- 全文搜索（按 Ctrl+F / 在顶栏输入关键词，命中项高亮并可上一个 / 下一个） ----------
  const collectSearchRanges = (rawQuery: string): Range[] => {
    const query = rawQuery.trim().toLowerCase()
    const root = paperInnerRef.current
    if (!query || !root) return []
    const ranges: Range[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    let node: Node | null = null
    while ((node = walker.nextNode())) {
      const value = (node.nodeValue || '').toLowerCase()
      if (!value) continue
      let from = 0
      while (true) {
        const hit = value.indexOf(query, from)
        if (hit < 0) break
        const range = document.createRange()
        range.setStart(node, hit)
        range.setEnd(node, hit + query.length)
        ranges.push(range)
        from = hit + Math.max(1, query.length)
      }
    }
    return ranges
  }

  const applySearchHighlight = (ranges: Range[], active: number) => {
    const registry = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } })
      .CSS?.highlights
    const HighlightCtor = (
      globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }
    ).Highlight
    if (!registry || !HighlightCtor) return
    try {
      registry.delete('cw-search-hit')
      registry.delete('cw-search-current')
      if (ranges.length > 0) {
        registry.set('cw-search-hit', new HighlightCtor(...ranges))
        if (ranges[active]) registry.set('cw-search-current', new HighlightCtor(ranges[active]))
      }
    } catch {
      /* 浏览器不支持时忽略（搜索仍可定位滚动） */
    }
  }

  const scrollSearchHitIntoView = (ranges: Range[], active: number) => {
    const range = ranges[active]
    const scrollEl = scrollRef.current
    if (!range || !scrollEl) return
    const rect = range.getBoundingClientRect()
    const box = scrollEl.getBoundingClientRect()
    if (rect.top < box.top + 40 || rect.bottom > box.bottom - 40) {
      scrollEl.scrollTo({
        top: scrollEl.scrollTop + rect.top - box.top - box.height / 3,
        behavior: 'smooth'
      })
    }
  }

  const stepSearch = (delta: number) => {
    const ranges = searchRangesRef.current
    if (ranges.length === 0) return
    const next = (searchIndex + delta + ranges.length) % ranges.length
    setSearchIndex(next)
    applySearchHighlight(ranges, next)
    scrollSearchHitIntoView(ranges, next)
  }

  const cycleSplit = () => {
    setSplitMode((previous) => (previous === 'none' ? 'lr' : previous === 'lr' ? 'tb' : 'none'))
  }

  // 搜索词变化时重新在纸页里查找并高亮第一处命中。
  useEffect(() => {
    if (mode !== 'view' || !searchQuery.trim()) {
      searchRangesRef.current = []
      setSearchTotal(0)
      setSearchIndex(-1)
      applySearchHighlight([], -1)
      return
    }
    const ranges = collectSearchRanges(searchQuery)
    searchRangesRef.current = ranges
    setSearchTotal(ranges.length)
    setSearchIndex(ranges.length > 0 ? 0 : -1)
    applySearchHighlight(ranges, 0)
    if (ranges.length > 0) scrollSearchHitIntoView(ranges, 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, mode, readHtml, displaySummary, splitMode])

  // 卸载 / 退出阅读页时清理搜索高亮与提示定时器。
  useEffect(() => {
    return () => {
      const registry = (globalThis as unknown as { CSS?: { highlights?: Map<string, unknown> } })
        .CSS?.highlights
      registry?.delete('cw-search-hit')
      registry?.delete('cw-search-current')
      if (shotNoticeTimerRef.current) window.clearTimeout(shotNoticeTimerRef.current)
    }
  }, [])

  // ---------- 划词「AI 助手」原地浮框（与 PDF 阅读器同款：输入 → 原地展开答案，不提供翻译） ----------
  const openQuickAskFromSelection = () => {
    const info = selectionBar
    if (!info) return
    const quote = info.text.trim()
    if (!quote) return
    const position = placeQuickAskNear(info.anchor, 360, 46)
    setSelectionBar(null)
    setSelCommentOpen(false)
    setQuickAskUpdate(null)
    setQuickAsk({
      token: ++quickAskSeqRef.current,
      phase: 'input',
      left: position.left,
      top: position.top,
      quote,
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
      promptLines.push('【选中原文】')
      promptLines.push(quote.length > 1500 ? `${quote.slice(0, 1500)}…` : quote)
      promptLines.push('')
      promptLines.push('【我的问题】')
    }
    promptLines.push(askText)
    const prompt = promptLines.join('\n')
    // 浮框提问只在原地展开答案，不自动切换 / 展开右侧 AI 侧栏；侧栏常驻隐藏的 AI 面板负责承接问答
    const requestId = requestQuickAsk({
      scope: record.id,
      text: prompt,
      ...(hasImages ? { images } : {})
    })
    setQuickAskUpdate(getQuickAskUpdate(requestId))
    setQuickAsk({ ...quickAsk, phase: 'answer', images: [], requestId })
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

  const startQuickAskDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, textarea, input, select, a')) return
    if (!quickAsk) return
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startY = event.clientY
    const originLeft = quickAsk.left
    const originTop = quickAsk.top
    const onMove = (ev: PointerEvent) => {
      const maxLeft = Math.max(4, window.innerWidth - 90)
      const maxTop = Math.max(4, window.innerHeight - 60)
      const left = Math.min(maxLeft, Math.max(4, originLeft + ev.clientX - startX))
      const top = Math.min(maxTop, Math.max(4, originTop + ev.clientY - startY))
      setQuickAsk((previous) => (previous ? { ...previous, left, top } : previous))
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  /** 阅读态只双击标题进入编辑；AI 详细解读不进入编辑模式，避免误触。 */
  const handlePaperDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (mode !== 'view') return
    const target = event.target as HTMLElement | null
    if (!target?.closest('.cw-clip-title')) return
    if (target.closest('button, a, .cw-clip-gallery-section')) return
    startEdit('title')
  }

  /** 右侧栏按钮：再次点击当前项收起面板，点另一项切换并展开（与 PDF 阅读器右侧栏一致）。 */
  const selectRightTool = (tool: RightTool) => {
    if (rightOpen && rightTool === tool) {
      setRightOpen(false)
      return
    }
    setRightTool(tool)
    setRightOpen(true)
  }

  const regenerateSummary = async () => {
    if (summaryBusy) return
    if (!recordRef.current.clipText?.trim()) return setSummaryError('缺少文章正文，无法生成详细解读。')
    const ai = readAiConfigForTranslation()
    if (!ai) {
      setSummaryError('尚未配置 AI 接口，请先在「设置 → AI 识别」中完成配置。')
      return
    }
    setSummaryBusy(true)
    setSummaryError('')
    try {
      const current = recordRef.current
      const result = await window.api.clipSummarize({
        title: title.trim() || current.name,
        text: (current.clipText ?? '').trim(),
        purpose: 'interpretation',
        tags: keywordsOf(current),
        video: isVideoClip,
        summaryLength: '详细',
        ai
      })
      if (result.summary.trim()) {
        setSummaryHtml(markdownOrTextToHtml(result.summary))
        summaryTouchedRef.current = true
        dirtyRef.current = true
        scheduleAutoSave()
      }
      if (keywordsOf(current).length === 0 && result.keywords.length > 0) {
        setAiKeywords(result.keywords.slice(0, 12))
      }
    } catch (error) {
      setSummaryError(error instanceof Error ? error.message : String(error))
    } finally {
      setSummaryBusy(false)
    }
  }

  /** 导入后的文章若还没有详细解读，打开阅读页即自动生成一次（无需手动点按钮）。 */
  useEffect(() => {
    const current = recordRef.current
    if (autoInterpretedRef.current === current.id) return
    if (summaryHtmlOf(current) || !current.clipText?.trim() || !readAiConfigForTranslation()) return
    autoInterpretedRef.current = current.id
    void regenerateSummary()
    // 只按文章切换触发一次；生成过程中记录更新不会重入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record.id])

  const infoRows: Array<{ label: string; value: string }> = [
    { label: '标题', value: pageTitle || '未命名文章' },
    { label: '来源', value: sourceLabel || '—' },
    { label: '作者', value: (record.clipAuthor ?? '').trim() || '—' },
    { label: '发布时间', value: (record.clipPublishedAt ?? '').trim() || '—' },
    { label: '收藏时间', value: createdAtText || '—' },
    { label: '整理字数', value: summaryCharCount > 0 ? `${summaryCharCount} 字` : '—' }
  ]

  const zoomPercent = Math.round(zoom * 100)

  return createPortal(
    <div
      className={`cw-reader-backdrop cw-clip-reader ${immersive ? 'is-immersive' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label="文章阅读页"
    >
      <div className="cw-reader-window">
        <ReaderTabBar
          tabs={tabs}
          activeKey={tabKey}
          homeLabel="文章库"
          noun="文章"
          showMenu={tabs.length > 1}
          onHome={handleExit}
          onSelect={(key) => {
            if (key === tabKey) return
            if (mode === 'edit') flushAutoSave()
            onSelectTab?.(key)
          }}
          onClose={(key) => {
            if (key === tabKey) {
              if (mode === 'edit') flushAutoSave()
              if (onCloseTab) onCloseTab(key)
              else handleExit()
              return
            }
            onCloseTab?.(key)
          }}
          onCloseAll={
            onCloseAllTabs
              ? () => {
                  if (mode === 'edit') flushAutoSave()
                  onCloseAllTabs()
                }
              : undefined
          }
        />

        <div className={`cw-reader-toolbar${mode === 'view' ? ' is-pdf' : ''}`}>
          {mode === 'edit' && (
            <span
              className={`cw-clip-autosave is-${autoSaveState}`}
              data-autosave-state={autoSaveState}
              role="status"
              title="编辑内容会自动保存，无需手动点保存；Esc 回到阅读"
            >
              {autoSaveState === 'pending'
                ? '自动保存中…'
                : autoSaveState === 'saved'
                  ? `已自动保存${autoSaveAt ? ' ' + formatSaveTime(autoSaveAt) : ''}`
                  : '修改后自动保存'}
            </span>
          )}

          <div className="cw-reader-pill cw-reader-zoom" role="group" aria-label="缩放">
            <button type="button" onClick={() => zoomBy(-0.15)} title="缩小（Ctrl -）" aria-label="缩小">−</button>
            <span className="cw-reader-zoom-value">{zoomPercent}%</span>
            <button type="button" onClick={() => zoomBy(0.15)} title="放大（Ctrl +）" aria-label="放大">＋</button>
          </div>

          <div className="cw-reader-pill cw-reader-fit" role="group" aria-label="页面适配">
            <button
              type="button"
              className={fitMode === 'width' ? 'active' : ''}
              onClick={() => applyFit('width')}
              title="适合宽度（Ctrl 0）"
            >
              宽度
            </button>
            <button
              type="button"
              className={fitMode === 'page' ? 'active' : ''}
              onClick={() => applyFit('page')}
              title="整页显示"
            >
              整页
            </button>
          </div>

          {mode === 'view' && <span className="cw-reader-toolbar-sep" aria-hidden="true" />}

          {mode === 'view' && (
            <div className="cw-reader-view-switch" role="group" aria-label="原文与 AI 解读切换">
              <button
                type="button"
                className={articleView === 'original' ? 'active' : ''}
                data-action="article-view-original"
                aria-pressed={articleView === 'original'}
                onClick={() => setArticleView('original')}
                title="查看文章原文"
              >
                原文
              </button>
              <button
                type="button"
                className={articleView === 'summary' ? 'active' : ''}
                data-action="article-view-summary"
                aria-pressed={articleView === 'summary'}
                onClick={() => setArticleView('summary')}
                title="查看 AI 详细解读"
              >
                AI解读
              </button>
            </div>
          )}

          {mode === 'view' && (
            <div className="cw-reader-pill cw-reader-annotools" aria-label="批注工具"
              onMouseDown={event => event.preventDefault()}>
              <button
                type="button"
                data-annotation-action="text"
                className={`cw-tool-icon ${textToolActive ? 'active' : ''}`}
                aria-label="文本批注"
                aria-pressed={textToolActive}
                title="文本批注：点击纸页任意位置放置文本"
                onClick={() => {
                  setTextToolActive((value) => !value)
                  setAreaToolActive(false)
                  setAreaComment(null)
                  setSelectionBar(null)
                  setTextColorPop(null)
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
                title="区域批注：在纸页上拖拽框选一块区域并添加评论"
                onClick={() => {
                  setAreaToolActive((value) => !value)
                  setAreaComment(null)
                  setTextToolActive(false)
                  setEditingTextId(null)
                  setTextColorPop(null)
                  setSelectionBar(null)
                }}
              >
                <UiIcon name="area" size={16} />
              </button>
            </div>
          )}

          {mode === 'view' && <span className="cw-reader-toolbar-sep" aria-hidden="true" />}

          {mode === 'view' && (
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
                  aria-expanded={freeWriteMenuOpen}
                  aria-label="自由写"
                  className={`cw-reader-icon-tool cw-reader-freewrite-toggle ${freeWriteActive || whiteboardOpen ? 'active' : ''}`}
                  title="自由写：纸页直写（Alt+W）/ 悬浮白板（Alt+B）"
                  onClick={() => setFreeWriteMenuOpen((value) => !value)}
                >
                  <UiIcon name="edit" size={16} />
                  <span className="cw-reader-freewrite-caret" aria-hidden="true" />
                </button>
                {freeWriteMenuOpen && (
                  <div className="cw-reader-freewrite-menu" role="menu" aria-label="自由写">
                    <button
                      type="button"
                      role="menuitem"
                      data-freewrite-mode="page"
                      className={freeWriteActive ? 'is-active' : ''}
                      title="在文章纸页上直接书写（Alt+W）"
                      onClick={() => {
                        setFreeWriteMenuOpen(false)
                        enterFreeWrite()
                      }}
                    >
                      <strong>纸页直写{freeWriteActive ? ' · 进行中' : ''}</strong>
                      <span>在文章纸页上直接书写</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      data-freewrite-mode="whiteboard"
                      className={whiteboardOpen ? 'is-active' : ''}
                      title="悬浮无限纸，不遮挡文章（Alt+B）"
                      onClick={() => {
                        setFreeWriteMenuOpen(false)
                        openWhiteboard()
                      }}
                    >
                      <strong>悬浮白板{whiteboardOpen ? ' · 已打开' : ''}</strong>
                      <span>悬浮无限纸，不遮挡文章</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {mode === 'view' && (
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
                  setSearchQuery(value)
                }}
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    stepSearch(event.shiftKey ? -1 : 1)
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    setSearchInput('')
                    setSearchQuery('')
                    event.currentTarget.blur()
                  }
                }}
              />
              {searchQuery.trim() && (
                <>
                  <span className="cw-reader-search-status">
                    {searchTotal > 0 ? `${searchIndex + 1}/${searchTotal}` : '无结果'}
                  </span>
                  <button
                    type="button"
                    data-action="search-prev"
                    disabled={searchTotal === 0}
                    title="上一处（Shift+Enter）"
                    onClick={() => stepSearch(-1)}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    data-action="search-next"
                    disabled={searchTotal === 0}
                    title="下一处（Enter）"
                    onClick={() => stepSearch(1)}
                  >
                    ↓
                  </button>
                </>
              )}
            </div>
          )}

          {!timerClosed && <ClipReadingTimer onClose={() => setTimerClosed(true)} />}

          {mode === 'edit' && (
            <button
              type="button"
              className="cw-reader-btn cw-reader-close"
              onClick={finishEdit}
              title="退出编辑模式，回到阅读视图（改动会自动保存）"
            >
              退出编辑
            </button>
          )}
        </div>

        <div className="cw-reader-shell" ref={shellRef}>
          {/* 左侧栏：与 PDF 阅读器同一个组件与样式（目录 / 缩略图 / 批注 / 思维导图 / 术语集） */}
          <ReaderLeftSidebar
            open={leftOpen}
            tool={leftTool}
            width={leftWidth}
            outline={clipOutline}
            page={clipOutline.length > 0 ? outlineIndex + 1 : 0}
            pageCount={0}
            pdf={null}
            dims={[]}
            docKey={clipDocKey}
            selectedText={selectedText}
            rootTitle={pageTitle || '文章'}
            onExpandNotes={() => setNotesFullscreen(true)}
            onOpenMindMap={() => setMindMapOpen(true)}
            annotations={annotations}
            activeAnnotationId={activeAnnotationId}
            onSelectAnnotation={(id) => locateClipAnnotation(id)}
            onDeleteAnnotation={(id) => deleteClipAnnotation(id)}
            onTogglePinAnnotation={(id) => toggleClipAnnotationPin(id)}
            onUpdateAnnotation={(id, patch) => updateClipAnnotation(id, patch)}
            terms={terms}
            terminologyPluginEnabled={termStatus?.pluginEnabled ?? true}
            terminologyMode={termStatus?.mode ?? 'compare'}
            termDraft={termDraft}
            onTermDraftConsumed={() => setTermDraft(null)}
            onAddTerm={addTerm}
            onRemoveTerm={removeTerm}
            onSetTerminologyMode={setTerminologyMode}
            quickNoteTarget={{
              kind: 'article',
              recordId: record.id,
              docKey: clipDocKey,
              title: pageTitle || '文章',
              ...(clipOutline.length > 0 ? { page: outlineIndex + 1 } : {})
            }}
            onSelectTool={(tool) => {
              if (leftOpen && leftTool === tool) {
                setLeftOpen(false)
                return
              }
              setLeftTool(tool)
              setLeftOpen(true)
            }}
            onResizeStart={(event) => {
              event.preventDefault()
              resizingRef.current = 'left'
              resizeDraftRef.current = { left: leftWidth }
              shellRef.current?.classList.add('is-resizing')
              leftResizeRef.current = { x: event.clientX, width: leftWidth }
            }}
            thumbnailsEmptyText={{
              title: '连续单页阅读',
              hint: '文章没有 PDF 分页，因此不显示缩略图。可在顶栏缩放或进入沉浸阅读。'
            }}
            onJumpToPage={jumpToOutline}
          />

          <div className="cw-reader-stage">
            <div className="cw-reader-main">
              <div className="cw-clip-compare">
                <div
                  className={`cw-reader-split ${splitMode !== 'none' ? 'is-split' : ''}`}
                  data-orientation={splitMode}
                >
                  <div className="cw-reader-split-pane pane-a">
                    <div
                      className="cw-pane-zoom"
                      data-pane="a"
                      onMouseDown={(event) => event.stopPropagation()}
                    >
                      <button
                        type="button"
                        title="缩小（Ctrl 滚轮）"
                        onClick={() => zoomBy(-0.15)}
                      >
                        −
                      </button>
                      <span>{zoomPercent}%</span>
                      <button type="button" title="放大（Ctrl 滚轮）" onClick={() => zoomBy(0.15)}>
                        ＋
                      </button>
                      <button
                        type="button"
                        className="cw-pane-zoom-fit"
                        title="适合宽度"
                        onClick={() => applyFit('width')}
                      >
                        宽
                      </button>
                    </div>
                    <div
                      ref={scrollRef}
                      className={`cw-reader-scroll ${panning ? 'is-panning' : ''} ${
                        spacePan ? 'is-space-pan' : ''
                      }`}
                      onPointerDown={handleScrollPointerDown}
                      onPointerMove={handleScrollPointerMove}
                      onPointerUp={endScrollPan}
                      onPointerCancel={endScrollPan}
                    >
                      <div className="cw-reader-pages">
                        <article
                          ref={paperRef}
                          className={`cw-reader-page cw-clip-paper ${mode === 'edit' ? 'is-editing' : ''}`}
                          style={{ width: PAPER_WIDTH, zoom } as CSSProperties}
                        >
                          <div
                            ref={paperInnerRef}
                            className="cw-clip-paper-inner"
                            onClick={event => {
                              if (mode !== 'view' || !window.getSelection()?.isCollapsed) return
                              const { clientX: x, clientY: y } = event
                              const hit = [...marksRef.current].reverse().find(([, ranges]) =>
                                ranges.some(range => Array.from(range.getClientRects()).some(box =>
                                  x >= box.left && x <= box.right && y >= box.top && y <= box.bottom)))
                              setActiveAnnotationId(hit?.[0] ?? null)
                            }}
                            onDoubleClick={handlePaperDoubleClick}
                          >
                            {mode === 'edit' ? (
                              <>
                                <textarea
                                  ref={titleInputRef}
                                  className="clip-editor-title-input"
                                  rows={1}
                                  value={title}
                                  placeholder="请输入标题"
                                  aria-label="标题"
                                  onChange={(event) => {
                                    setTitle(event.target.value)
                                    scheduleAutoSave()
                                  }}
                                  onInput={(event) => {
                                    const el = event.currentTarget
                                    el.style.height = 'auto'
                                    el.style.height = `${el.scrollHeight}px`
                                  }}
                                />
                                <div className="cw-clip-edit-head">
                                  <span className="cw-clip-section-label">AI 详细解读</span>
                                  <div className="clip-editor-tools">
                                    <button
                                      type="button"
                                      className={`clip-regen-btn${summaryBusy ? ' is-busy' : ''}`}
                                      disabled={summaryBusy}
                                      title="重新生成 AI 详细解读"
                                      aria-label="重新生成 AI 详细解读"
                                      onClick={() => void regenerateSummary()}
                                    >
                                      <RegenerateIcon />
                                    </button>
                                  </div>
                                </div>
                                <div className="clip-editor-richtext">
                                  <RichTextEditor
                                    value={summaryHtml}
                                    onChange={(html) => {
                                      summaryTouchedRef.current = true
                                      setSummaryHtml(html)
                                      scheduleAutoSave()
                                    }}
                                    onSave={persistDrafts}
                                    placeholder=""
                                    ariaLabel="AI 详细解读"
                                  />
                                </div>
                                {summaryError && (
                                  <div className="clip-editor-error" role="alert">
                                    {summaryError}
                                  </div>
                                )}
                              </>
                            ) : (
                              <>
                                <h1 className="cw-clip-title" title="双击编辑标题">
                                  {pageTitle || '未命名文章'}
                                </h1>
                                {(createdAtText || sourceBits.length > 0) && (
                                  <div className="cw-clip-meta">
                                    {createdAtText && <span>创建于：{createdAtText}</span>}
                                    {sourceBits.length > 0 && <span>{sourceBits.join(' · ')}</span>}
                                  </div>
                                )}
                                <div className="cw-clip-divider" />
                                {hasLink && (
                                  <button
                                    type="button"
                                    className="clip-editor-link"
                                    title={link}
                                    onClick={() => openLink(link)}
                                  >
                                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                                      <path
                                        d="M10 14a4.5 4.5 0 0 0 6.4 0l2.8-2.8a4.5 4.5 0 0 0-6.4-6.4L11.4 6"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.8"
                                        strokeLinecap="round"
                                      />
                                      <path
                                        d="M14 10a4.5 4.5 0 0 0-6.4 0l-2.8 2.8a4.5 4.5 0 0 0 6.4 6.4L12.6 18"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.8"
                                        strokeLinecap="round"
                                      />
                                    </svg>
                                    <span>原文链接 · {linkHost}</span>
                                  </button>
                                )}
                                {articleView === 'original' ? (
                                  <section className="cw-clip-summary cw-clip-original-view">
                                    <div className="cw-clip-summary-head">
                                      <div className="cw-clip-section-label">文章原文</div>
                                    </div>
                                    {originalText ? (
                                      <div className="cw-clip-original">
                                        {originalParagraphs.map((line, index) => <p key={index}>{line}</p>)}
                                      </div>
                                    ) : (
                                      <div className="cw-clip-empty">
                                        <p>这篇文章没有保存原文正文。</p>
                                      </div>
                                    )}
                                  </section>
                                ) : (
                                <section className="cw-clip-summary">
                                  <div className="cw-clip-summary-head">
                                    <div className="cw-clip-section-label">AI 详细解读</div>
                                    <button
                                      type="button"
                                      className={`clip-regen-btn${summaryBusy ? ' is-busy' : ''}`}
                                      disabled={summaryBusy}
                                      title="重新生成 AI 详细解读"
                                      aria-label="重新生成 AI 详细解读"
                                      onClick={() => void regenerateSummary()}
                                    >
                                      <RegenerateIcon />
                                    </button>
                                  </div>
                                  {readHtml ? (
                                    <div
                                      className="clip-rich"
                                      // 已通过 sanitizeRichHtml 白名单清理（只保留安全标签与协议）
                                      dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(readHtml) }}
                                    />
                                  ) : displaySummary ? (
                                    <div className="clip-editor-md clip-md">
                                      <Markdown text={displaySummary} onOpenLink={openLink} />
                                    </div>
                                  ) : (
                                    <div className="cw-clip-empty">
                                      {summaryBusy ? (
                                        <p>正在生成详细解读…</p>
                                      ) : (
                                        <p>还没有 AI 详细解读，可点击上方回旋按钮重新生成，或切换到「原文」查看正文。</p>
                                      )}
                                    </div>
                                  )}
                                </section>
                                )}
                              </>
                            )}
                            {mode === 'view' && underlineSegments.length > 0 && (
                              <div className="cw-clip-underline-layer" aria-hidden="true">
                                {underlineSegments.map((segment) => (
                                  <span
                                    key={segment.key}
                                    className="cw-clip-underline-seg"
                                    style={{
                                      left: segment.left,
                                      top: segment.top,
                                      width: segment.width,
                                      background: segment.color
                                    }}
                                  />
                                ))}
                              </div>
                            )}
                            {mode === 'view' && activeMark && markHandles && (
                              <div
                                className="cw-clip-anno-ends"
                                role="group"
                                aria-label="调整高亮范围"
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={(event) => event.stopPropagation()}
                              >
                                <span
                                  className="cw-clip-anno-end cw-clip-anno-end-start"
                                  data-highlight-end="start"
                                  title="拖动调整起点：左右改字符，上下跨行"
                                  style={{
                                    left: markHandles.start.left,
                                    top: markHandles.start.top,
                                    height: Math.max(12, markHandles.start.height)
                                  }}
                                  onPointerDown={(event) =>
                                    startClipHighlightDrag(event, activeMark, 'start')
                                  }
                                />
                                <span
                                  className="cw-clip-anno-end cw-clip-anno-end-end"
                                  data-highlight-end="end"
                                  title="拖动调整终点：左右改字符，上下跨行"
                                  style={{
                                    left: markHandles.end.left,
                                    top: markHandles.end.top,
                                    height: Math.max(12, markHandles.end.height)
                                  }}
                                  onPointerDown={(event) =>
                                    startClipHighlightDrag(event, activeMark, 'end')
                                  }
                                />
                              </div>
                            )}
                            {mode === 'view' && activeMark && markFloat && (
                              <div
                                className="cw-clip-mark-tools"
                                role="toolbar"
                                aria-label="选中的批注工具"
                                data-mark-tools={activeMark.id}
                                style={{ left: markFloat.left, top: markFloat.top, zoom: 1 / (zoom || 1) }}
                                onMouseDown={(event) => event.preventDefault()}
                                onPointerDown={(event) => event.stopPropagation()}
                                onClick={(event) => event.stopPropagation()}
                              >
                                {ANNOTATION_COLORS.map((color) => {
                                  const active =
                                    activeMark.color.toLowerCase() === color.value.toLowerCase()
                                  return (
                                    <button
                                      key={color.id}
                                      type="button"
                                      className={`cw-reader-color-dot cw-clip-mark-color ${active ? 'active' : ''}`}
                                      data-mark-color={color.id}
                                      style={{ background: color.value }}
                                      title={`改为${color.label}`}
                                      aria-label={`改为${color.label}`}
                                      aria-pressed={active}
                                      onClick={(event) => {
                                        event.preventDefault()
                                        event.stopPropagation()
                                        updateClipAnnotation(activeMark.id, { color: color.value })
                                      }}
                                    />
                                  )
                                })}
                                <AnnotationColorWheel
                                  color={activeMark.color}
                                  placement="left"
                                  onPick={(hex) => updateClipAnnotation(activeMark.id, { color: hex })}
                                />
                                <span className="cw-clip-mark-sep" aria-hidden="true" />
                                <button
                                  type="button"
                                  className="cw-clip-mark-delete"
                                  data-mark-delete={activeMark.id}
                                  title="删除批注"
                                  aria-label="删除批注"
                                  onClick={(event) => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    deleteClipAnnotation(activeMark.id)
                                  }}
                                >
                                  删除
                                </button>
                              </div>
                            )}
                            {mode === 'view' && (
                              <>
                                <svg
                                  className={`cw-reader-pdf-write-layer cw-clip-write-layer ${
                                    freeWriteEraser ? 'is-eraser' : ''
                                  }`}
                                  data-fullwrite-layer="1"
                                  viewBox="0 0 1 1"
                                  preserveAspectRatio="none"
                                  style={{
                                    pointerEvents: freeWriteActive ? 'all' : 'none',
                                    cursor: freeWriteActive ? undefined : 'inherit'
                                  }}
                                  onPointerDown={startFreeWrite}
                                  onClick={(event) => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                  }}
                                >
                                  {freeStrokes.map((stroke) => (
                                    <g key={stroke.id} data-fullwrite-stroke={stroke.id}>
                                      <path
                                        className="cw-reader-pdf-write-stroke"
                                        d={normalizedStrokePath(stroke.points)}
                                        stroke={stroke.color}
                                        strokeWidth={stroke.width}
                                      />
                                    </g>
                                  ))}
                                  {selectedFreeStrokeIds.length > 0 &&
                                    freeStrokes
                                      .filter((stroke) => selectedFreeStrokeIds.includes(stroke.id))
                                      .map((stroke) => (
                                        <path
                                          key={`selected-${stroke.id}`}
                                          className="cw-reader-pdf-write-selected"
                                          d={normalizedStrokePath(stroke.points)}
                                          strokeWidth={stroke.width + 7}
                                        />
                                      ))}
                                  {freeDraft && (
                                    <path
                                      className="cw-reader-pdf-write-stroke"
                                      d={normalizedStrokePath(freeDraft.points)}
                                      stroke={freeDraft.color}
                                      strokeWidth={freeDraft.width}
                                    />
                                  )}
                                  {freeMarquee && (
                                    <rect
                                      className="cw-reader-fullstroke-marquee"
                                      x={freeMarquee.x}
                                      y={freeMarquee.y}
                                      width={freeMarquee.w}
                                      height={freeMarquee.h}
                                    />
                                  )}
                                </svg>
                                {freeWriteActive &&
                                  selectedFreeStrokeIds.map((id) => {
                                    const stroke = freeStrokes.find((item) => item.id === id)
                                    const box = stroke ? freeStrokeBounds(stroke.points) : null
                                    if (!box) return null
                                    return (
                                      <div
                                        key={`frame-${id}`}
                                        className="cw-reader-fullstroke-frame"
                                        data-fullstroke-frame={id}
                                        style={{
                                          left: `${box.x * 100}%`,
                                          top: `${box.y * 100}%`,
                                          width: `${box.w * 100}%`,
                                          height: `${box.h * 100}%`
                                        }}
                                      >
                                        <button
                                          type="button"
                                          className="cw-reader-fullstroke-delete"
                                          data-fullstroke-delete={id}
                                          title="删除选中的手写笔迹"
                                          aria-label="删除选中的手写笔迹"
                                          onMouseDown={(event) => event.preventDefault()}
                                          onClick={(event) => {
                                            event.preventDefault()
                                            event.stopPropagation()
                                            handleFreeStrokeErase(id)
                                          }}
                                        >
                                          ×
                                        </button>
                                      </div>
                                    )
                                  })}
                              </>
                            )}
                          </div>
                          {mode === 'view' && (
                            <>
                              {textToolActive && (
                                <div
                                  className="cw-reader-text-tool-layer"
                                  data-text-tool-layer
                                  title="点击纸页任意位置放置文本批注"
                                  onPointerDown={(event) => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    const paper = paperRef.current
                                    if (!paper) return
                                    const rect = paper.getBoundingClientRect()
                                    if (!(rect.width > 0) || !(rect.height > 0)) return
                                    const x = Math.min(0.94, Math.max(0.02, (event.clientX - rect.left) / rect.width))
                                    const y = Math.min(0.94, Math.max(0.02, (event.clientY - rect.top) / rect.height))
                                    placeTextAnnotation(x, y)
                                  }}
                                />
                              )}
                              <div className="cw-reader-annotation-layer cw-clip-text-layer" data-text-annotations>
                                {textAnnotations.map((annotation) => {
                                  const active = annotation.id === activeAnnotationId
                                  const anchor = annotation.anchor ?? { x: 0.08, y: 0.08 }
                                  const body = annotation.text.trim()
                                  const rotation = annotation.rotation ?? 0
                                  const editing = editingTextId === annotation.id
                                  const fontSize = clipTextFontSize(annotation)
                                  const boxW = clipTextDisplaySize(annotation.boxWidth)
                                  const width = boxW ?? clipTextScaled(CLIP_TEXT_DEFAULT_WIDTH)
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
                                        <ClipTextAnnotationEditor
                                          annotation={annotation}
                                          onInput={handleTextAnnotationInput}
                                          onEnd={(id) => endTextAnnotationEdit(id)}
                                          onDelete={(id) => deleteClipAnnotation(id)}
                                          onOpenColor={openTextAnnotationColor}
                                          onOpenFont={openTextAnnotationFont}
                                          onResize={startTextAnnotationResize}
                                          onRotate={startTextAnnotationRotate}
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
                                              setSelectionBar(null)
                                              setActiveAnnotationId(annotation.id)
                                            }}
                                            onDoubleClick={(event) => {
                                              event.preventDefault()
                                              event.stopPropagation()
                                              startTextAnnotationEdit(annotation.id)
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
                                              onPointerDown={(event) => startTextAnnotationMove(event, annotation)}
                                              onClick={(event) => event.stopPropagation()}
                                              onDoubleClick={(event) => {
                                                event.preventDefault()
                                                event.stopPropagation()
                                                startTextAnnotationEdit(annotation.id)
                                              }}
                                            >
                                              {CLIP_TEXT_HANDLES.map((handle) => (
                                                <span
                                                  key={handle}
                                                  className={`cw-reader-annotation-handle cw-reader-annotation-handle-${handle}`}
                                                  data-handle={handle}
                                                  title="拖动调整文本框宽度（文字自动换行）"
                                                  onPointerDown={(event) =>
                                                    startTextAnnotationResize(event, annotation, handle)
                                                  }
                                                />
                                              ))}
                                              <span
                                                className="cw-reader-annotation-text-rotate-line"
                                                aria-hidden="true"
                                              />
                                              <span
                                                className="cw-reader-annotation-rotate-handle"
                                                data-text-rotate={annotation.id}
                                                title="拖动旋转文本批注"
                                                onPointerDown={(event) =>
                                                  startTextAnnotationRotate(event, annotation)
                                                }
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
                                                    openTextAnnotationFont(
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
                                                    openTextAnnotationColor(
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
                                                    deleteClipAnnotation(annotation.id)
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
                                })}
                              </div>
                              {areaToolActive && (
                                <div
                                  className="cw-reader-area-tool-layer"
                                  data-area-tool-layer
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
                              {areaAnnotations.length > 0 && (
                                <div className="cw-reader-annotation-layer cw-clip-area-annos">
                                  {areaAnnotations.map((annotation) => {
                                    const active = annotation.id === activeAnnotationId
                                    const rect = annotation.rects[0]
                                    if (!rect) return null
                                    return (
                                      <div key={annotation.id} className="cw-clip-area-item">
                                        <div
                                          className={`cw-reader-annotation-shape cw-reader-annotation-shape-area ${
                                            active ? 'active' : ''
                                          }`}
                                          data-area-box={annotation.id}
                                          style={{
                                            left: `${rect.x * 100}%`,
                                            top: `calc(${rect.y * 100}% + 0.8px)`,
                                            width: `${rect.w * 100}%`,
                                            height: `max(2px, calc(${rect.h * 100}% - 1.6px))`,
                                            background: clipHexToRgba(
                                              annotation.color,
                                              active ? 0.18 : 0.11
                                            ),
                                            borderColor: annotation.color
                                          }}
                                        />
                                        <button
                                          type="button"
                                          className={`cw-reader-annotation-marker ${active ? 'active' : ''}`}
                                          data-annotation-id={annotation.id}
                                          data-annotation-kind="area"
                                          style={{
                                            left: `${Math.min(0.975, rect.x + rect.w) * 100}%`,
                                            top: `${rect.y * 100}%`,
                                            background: annotation.color
                                          }}
                                          title="查看 / 编辑区域批注评论"
                                          aria-label="查看 / 编辑区域批注评论"
                                          onPointerDown={(event) => {
                                            event.preventDefault()
                                            event.stopPropagation()
                                          }}
                                          onClick={(event) => {
                                            event.preventDefault()
                                            event.stopPropagation()
                                            setActiveAnnotationId(annotation.id)
                                            openAreaComment(
                                              annotation.id,
                                              event.currentTarget.getBoundingClientRect()
                                            )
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
                                      </div>
                                    )
                                  })}
                                </div>
                              )}
                            </>
                          )}
                        </article>
                      </div>
                    </div>
                  </div>
                  {splitMode !== 'none' && (
                    <>
                      <div
                        className="cw-reader-split-divider"
                        role="separator"
                        aria-orientation={splitMode === 'lr' ? 'vertical' : 'horizontal'}
                        title="点击切换分栏方向（左右 / 上下 / 关闭）"
                        onClick={cycleSplit}
                      >
                        <span className="cw-reader-split-divider-grip" />
                      </div>
                      <div className="cw-reader-split-pane pane-b">
                        <div className="cw-reader-scroll">
                          <div className="cw-reader-pages">
                            <article
                              className="cw-reader-page cw-clip-paper cw-clip-mirror"
                              style={{ width: PAPER_WIDTH, zoom } as CSSProperties}
                            >
                              <div className="cw-clip-paper-inner">
                                <h1 className="cw-clip-title">{pageTitle || '未命名文章'}</h1>
                                {(createdAtText || sourceBits.length > 0) && (
                                  <div className="cw-clip-meta">
                                    {createdAtText && <span>创建于：{createdAtText}</span>}
                                    {sourceBits.length > 0 && <span>{sourceBits.join(' · ')}</span>}
                                  </div>
                                )}
                                <div className="cw-clip-divider" />
                                <section className="cw-clip-summary">
                                  <div className="cw-clip-summary-head">
                                    <div className="cw-clip-section-label">AI 详细解读</div>
                                    <button
                                      type="button"
                                      className={`clip-regen-btn${summaryBusy ? ' is-busy' : ''}`}
                                      disabled={summaryBusy}
                                      title="重新生成 AI 详细解读"
                                      aria-label="重新生成 AI 详细解读"
                                      onClick={() => void regenerateSummary()}
                                    >
                                      <RegenerateIcon />
                                    </button>
                                  </div>
                                  {readHtml ? (
                                    <div
                                      className="clip-rich"
                                      dangerouslySetInnerHTML={{ __html: sanitizeRichHtml(readHtml) }}
                                    />
                                  ) : displaySummary ? (
                                    <div className="clip-editor-md clip-md">
                                      <Markdown text={displaySummary} onOpenLink={openLink} />
                                    </div>
                                  ) : (
                                    <div className="cw-clip-empty">
                                      {summaryBusy && <p>正在生成详细解读…</p>}
                                    </div>
                                  )}
                                </section>
                              </div>
                            </article>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* 右侧栏：与 PDF 阅读器同款侧栏——「信息」与「原文」（整页长截图，可上下滑动） */}
          <aside
            className="cw-reader-tool-sidebar"
            onMouseDown={(event) => event.stopPropagation()}
          >
            {rightOpen && (
              <div
                className="detail-resizer"
                role="separator"
                aria-orientation="vertical"
                title="拖动调整侧栏宽度"
                onPointerDown={(event) => {
                  event.preventDefault()
                  resizingRef.current = 'right'
                  resizeDraftRef.current = { right: rightWidth }
                  shellRef.current?.classList.add('is-resizing')
                  rightResizeRef.current = { x: event.clientX, width: rightWidth }
                }}
              />
            )}
            {rightOpen && rightTool !== 'ai' && (
                <div className="cw-reader-detail-slot" ref={detailSlotRef} style={{ width: rightWidth }}>
                  {rightTool === 'info' && (
                    <div className="cw-reader-info-panel cw-clip-info-panel">
                      <div className="cw-reader-side-head">
                        <strong>文章信息</strong>
                        <button
                          type="button"
                          className="cw-clip-info-close"
                          title="收起"
                          aria-label="收起信息面板"
                          onClick={() => setRightOpen(false)}
                        >
                          ×
                        </button>
                      </div>
                      <div className="cw-clip-info-body">
                        <dl className="cw-clip-info-list">
                          {infoRows.map((row) => (
                            <div className="cw-clip-info-row" key={row.label}>
                              <dt>{row.label}</dt>
                              <dd>{row.value}</dd>
                            </div>
                          ))}
                          <div className="cw-clip-info-row">
                            <dt>原文链接</dt>
                            <dd>
                              {hasLink ? (
                                <button
                                  type="button"
                                  className="cw-clip-info-link"
                                  title={link}
                                  onClick={() => openLink(link)}
                                >
                                  {link}
                                </button>
                              ) : (
                                '—'
                              )}
                            </dd>
                          </div>
                        </dl>
                      </div>
                    </div>
                  )}
                  {rightTool === 'browser' && (
                    <div className="cw-reader-tool-panel cw-clip-browser-panel">
                      <GeneralBrowserPanel
                        initialUrl={browserUrl}
                        navToken={browserNavToken}
                        onClose={() => setRightTool('info')}
                        onNavigateExternal={(input) => {
                          setBrowserUrl(input)
                          setBrowserNavToken((value) => value + 1)
                        }}
                      />
                    </div>
                  )}
                  {rightTool === 'launcher' && showLauncher && (
                    <div className="cw-reader-tool-panel cw-clip-browser-panel">
                      <DesktopLauncherPanel onOpenPlugins={onOpenPlugins} />
                    </div>
                  )}
                  {rightTool === 'linkImport' && showLinkImport && (
                    <div className="cw-reader-tool-panel cw-clip-browser-panel">
                      <LinkImportPanel onClose={() => setRightTool('info')} />
                    </div>
                  )}
                  {rightTool === 'linkReader' && showLinkReader && (
                    <div className="cw-reader-tool-panel cw-clip-browser-panel">
                      <LinkReaderPanel onClose={() => setRightTool('info')} />
                    </div>
                  )}
                </div>
            )}
            {/* AI 面板常驻挂载：划词「问 AI」浮框由它承接；未展开 AI 侧栏时仅隐藏不卸载 */}
            <div
              className="cw-reader-detail-slot cw-clip-ai-slot"
              style={{
                width: rightWidth,
                display: rightOpen && rightTool === 'ai' ? undefined : 'none'
              }}
            >
                  <div className="cw-reader-tool-panel cw-clip-ai-panel">
                    <AiAssistantPanel
                      paper={{
                        recordId: record.id,
                        kind: 'article',
                        title: pageTitle || record.name,
                        authors: (record.clipAuthor ?? '').trim()
                          ? [(record.clipAuthor ?? '').trim()]
                          : undefined,
                        year: /^\s*(\d{4})/.exec(record.clipPublishedAt ?? '')?.[1],
                        venue: sourceLabel || record.clipSite || undefined
                      }}
                      docKey={clipDocKey}
                      currentPage={1}
                      getPageTexts={async () => [originalText || displaySummary]}
                      tabs={[{ key: tabKey, title: pageTitle || '文章' }]}
                      activeTabKey={tabKey}
                      selectionText={selectedText}
                      onClearSelection={() => {
                        setSelectedText('')
                        window.getSelection()?.removeAllRanges()
                      }}
                      onJumpToPage={() => undefined}
                      onOpenSettings={onOpenSettings}
                      onOpenInBrowser={openLink}
                      onSaveAnnotation={(text, preferredPage) => {
                        // 与 PDF 阅读器一致：AI 回答原样写入一条 AI 批注（kind=text + source=ai），
                        // 只在左侧「批注」区展示，不落到纸页上。
                        const content = text.replace(/\r\n?/g, '\n').trim()
                        if (!content) return { ok: false, message: '回答内容为空，无法写入注释。' }
                        const page = Math.max(1, Math.floor(Number(preferredPage) || 1))
                        const annotation = makeReaderAnnotation({
                          page,
                          kind: 'text',
                          color: '#2ea8e5',
                          source: 'ai',
                          text: content
                        })
                        setAnnotations(addReaderAnnotation(clipDocKey, annotation))
                        setActiveAnnotationId(annotation.id)
                        return {
                          ok: true,
                          message: `已写入第 ${page} 页批注，可在左侧「批注」区查看`
                        }
                      }}
                    />
                  </div>

            </div>
            <RightToolRail
              mode={
                rightOpen
                  ? rightTool === 'info'
                    ? 'detail'
                    : rightTool
                  : null
              }
              showDetail
              showAi
              showLauncher={showLauncher}
              showLinkImport={showLinkImport}
              showLinkReader={showLinkReader}
              onSelect={(tool) => {
                if (tool === 'detail') selectRightTool('info')
                else if (
                  tool === 'browser' ||
                  tool === 'ai' ||
                  tool === 'launcher' ||
                  tool === 'linkImport' ||
                  tool === 'linkReader'
                ) {
                  selectRightTool(tool)
                }
              }}
              onOpenPlugins={onOpenPlugins}
            />
          </aside>
        </div>

        {textFontPop && (() => {
          const fontAnnotation = annotations.find((item) => item.id === textFontPop.id)
          if (!fontAnnotation) return null
          const currentSize = textFontScaleToSize(fontAnnotation.fontScale)
          return createPortal(
            <div
              className="cw-reader-annotation-font-pop"
              role="menu"
              aria-label="选择整框字号"
              style={{ left: textFontPop.left, top: textFontPop.top }}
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
                  onClick={() => applyTextAnnotationFont(fontAnnotation.id, size)}
                >
                  {size}
                </button>
              ))}
            </div>,
            document.body
          )
        })()}
        {textColorPop && (() => {
          const popAnnotation = annotations.find((item) => item.id === textColorPop.id)
          if (!popAnnotation) return null
          return createPortal(
            <div
              className="cw-reader-annotation-color-pop"
              role="group"
              aria-label="选择文本批注颜色"
              style={{ left: textColorPop.left, top: textColorPop.top }}
              onMouseDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {ANNOTATION_COLORS.map((color) => (
                <button
                  key={color.id}
                  type="button"
                  className={`cw-reader-color-dot ${popAnnotation.color === color.value ? 'active' : ''}`}
                  style={{ background: color.value }}
                  title={`改为${color.label}`}
                  aria-label={`改为${color.label}`}
                  aria-pressed={popAnnotation.color === color.value}
                  data-color={color.id}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    updateClipAnnotation(popAnnotation.id, { color: color.value })
                    setTextColorPop(null)
                  }}
                />
              ))}
              <AnnotationColorWheel
                color={popAnnotation.color}
                placement="right"
                onPick={(hex) => {
                  updateClipAnnotation(popAnnotation.id, { color: hex })
                  setTextColorPop(null)
                }}
              />
            </div>,
            document.body
          )
        })()}
        {selectionBar &&
          mode === 'view' &&
          createPortal(
            <div
              className={`cw-clip-sel-bar ${selectionBar.below ? 'is-below' : ''}`}
              style={{ left: selectionBar.x, top: selectionBar.y }}
              role="toolbar"
              aria-label="选中文字批注"
              onMouseDown={(event) => {
                const target = event.target as HTMLElement | null
                if (!target?.closest('input')) event.preventDefault()
              }}
            >
              <div className="cw-clip-sel-colors" role="group" aria-label="批注颜色">
                {ANNOTATION_COLORS.map((color) => {
                  const active = selColor.toLowerCase() === color.value.toLowerCase()
                  return (
                    <button
                      key={color.id}
                      type="button"
                      className={`cw-reader-color-dot cw-clip-sel-color ${active ? 'active' : ''}`}
                      data-color={color.id}
                      style={{ background: color.value }}
                      title={`用${color.label}高亮选中文字`}
                      aria-label={`用${color.label}高亮选中文字`}
                      aria-pressed={active}
                      onClick={() => {
                        // 点色点即用该颜色高亮，不需要再点一次确认
                        setSelColor(color.value)
                        createClipAnnotation('highlight', '', color.value)
                      }}
                    />
                  )
                })}
                <AnnotationColorWheel
                  color={selColor || DEFAULT_ANNOTATION_COLOR}
                  placement="left"
                  onPick={(hex) => {
                    setSelColor(hex)
                    createClipAnnotation('highlight', '', hex)
                  }}
                />
              </div>
              <span className="cw-clip-sel-divider" aria-hidden="true" />
              <button
                type="button"
                data-action="anno-highlight"
                className="cw-clip-sel-action"
                title="高亮选中文字"
                onClick={() => createClipAnnotation('highlight')}
              >
                高亮
              </button>
              <button
                type="button"
                data-action="anno-underline"
                className="cw-clip-sel-action"
                title="给选中文字加下划线"
                onClick={() => createClipAnnotation('underline')}
              >
                下划线
              </button>
              <button
                type="button"
                data-action="anno-comment"
                className={`cw-clip-sel-action ${selCommentOpen ? 'active' : ''}`}
                title="为选中文字添加注释"
                onClick={() => setSelCommentOpen(true)}
              >
                注释
              </button>
              <span className="cw-clip-sel-divider" aria-hidden="true" />
              <button
                type="button"
                data-action="anno-collect-term"
                className="cw-clip-sel-action cw-clip-sel-term"
                title="把选中的文字收藏到术语集（左侧打开术语集并预填）"
                onClick={collectSelectionAsTerm}
              >
                收藏术语
              </button>
              <span className="cw-clip-sel-divider" aria-hidden="true" />
              <button
                type="button"
                data-action="anno-ask-ai"
                className="cw-clip-sel-action cw-clip-sel-askai"
                title="就选中的文字向 AI 助手提问（原地弹出 AI 浮框，右侧 AI 栏同步显示）"
                onClick={openQuickAskFromSelection}
              >
                AI 助手
              </button>
              {selCommentOpen && (
                <div className="cw-clip-sel-comment">
                  <input
                    autoFocus
                    value={selComment}
                    placeholder="输入批注内容…"
                    aria-label="批注内容"
                    onChange={(event) => setSelComment(event.target.value)}
                    onKeyDown={(event) => {
                      event.stopPropagation()
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        createClipAnnotation('highlight', selComment)
                      } else if (event.key === 'Escape') {
                        event.preventDefault()
                        setSelCommentOpen(false)
                      }
                    }}
                  />
                  <button
                    type="button"
                    data-action="anno-comment-save"
                    onClick={() => createClipAnnotation('highlight', selComment)}
                  >
                    保存
                  </button>
                </div>
              )}
            </div>,
            document.body
          )}
        {quickAsk && (
          <QuickAskPopup
            key={quickAsk.token}
            mode={quickAsk.phase}
            left={quickAsk.left}
            top={quickAsk.top}
            scale={1}
            quote={quickAsk.quote}
            initialImages={quickAsk.images}
            update={quickAsk.phase === 'answer' ? quickAskUpdate : null}
            onSubmit={submitQuickAsk}
            onClose={closeQuickAsk}
            onAskAgain={quickAsk.phase === 'answer' ? askAgainFromQuickAsk : undefined}
            onStartDrag={startQuickAskDrag}
            onMove={(left, top) =>
              setQuickAsk((previous) => (previous ? { ...previous, left, top } : previous))
            }
          />
        )}
        {areaComment &&
          createPortal(
            <div
              className="cw-clip-area-comment"
              data-area-comment
              style={{ left: areaComment.left, top: areaComment.top }}
              role="dialog"
              aria-label="区域评论"
              onMouseDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <textarea
                autoFocus
                value={areaComment.text}
                placeholder="添加评论…"
                aria-label="区域评论"
                onChange={(event) =>
                  setAreaComment((previous) =>
                    previous ? { ...previous, text: event.target.value } : previous
                  )
                }
                onKeyDown={(event) => {
                  event.stopPropagation()
                  if (event.key === 'Escape') {
                    event.preventDefault()
                    saveAreaComment()
                  } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                    event.preventDefault()
                    saveAreaComment()
                  }
                }}
              />
              <div className="cw-clip-area-comment-actions">
                <button
                  type="button"
                  data-action="area-comment-cancel"
                  onClick={() => {
                    const id = areaComment.id
                    setAreaComment(null)
                    const annotation = annotationsRef.current.find((item) => item.id === id)
                    if (annotation && !annotation.comment.trim()) {
                      const next = deleteReaderAnnotation(clipDocKey, id)
                      annotationsRef.current = next
                      setAnnotations(next)
                      if (activeAnnotationId === id) setActiveAnnotationId(null)
                    }
                  }}
                >
                  取消
                </button>
                <button type="button" data-action="area-comment-save" onClick={saveAreaComment}>
                  保存
                </button>
              </div>
            </div>,
            document.body
          )}
        {freeWriteActive && (
          <div
            className="cw-reader-pdfwrite-bar"
            role="toolbar"
            aria-label="文章手写工具"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <span className="cw-reader-pdfwrite-grip" title="文章纸页手写工具" aria-hidden="true">
              ⠿
            </span>
            <span className="cw-reader-pdfwrite-label">在文章上书写</span>
            <button
              type="button"
              className={`cw-reader-pdfwrite-pen ${
                !freeWriteEraser && !freeWriteSelectMode ? 'active' : ''
              }`}
              data-fullwrite-pen
              aria-pressed={!freeWriteEraser && !freeWriteSelectMode}
              title="画笔：左键拖动直接在文章纸页上书写"
              onClick={() => {
                setFreeWriteEraser(false)
                setFreeWriteSelectMode(false)
                setSelectedFreeStrokeIds([])
              }}
            >
              画笔
            </button>
            <button
              type="button"
              className={`cw-reader-pdfwrite-select ${freeWriteSelectMode ? 'active' : ''}`}
              data-fullwrite-select
              aria-pressed={freeWriteSelectMode}
              title="框选：左键拖动框选文章上的手写笔迹，可删除选中"
              onClick={() => {
                setFreeWriteSelectMode((value) => !value)
                setFreeWriteEraser(false)
                setSelectedFreeStrokeIds([])
              }}
            >
              框选
            </button>
            <span className="cw-reader-pdfwrite-colors" role="group" aria-label="笔颜色">
              {FREE_WRITE_COLORS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={`cw-reader-pdfwrite-color ${
                    freeWriteColor === item && !freeWriteEraser && !freeWriteSelectMode
                      ? 'active'
                      : ''
                  }`}
                  style={{ background: item }}
                  data-fullwrite-color={item}
                  title={`笔颜色 ${item}`}
                  aria-label={`笔颜色 ${item}`}
                  onClick={() => {
                    setFreeWriteColor(item)
                    setFreeWriteEraser(false)
                    setFreeWriteSelectMode(false)
                  }}
                />
              ))}
            </span>
            <button
              type="button"
              className={`cw-reader-pdfwrite-eraser ${freeWriteEraser ? 'active' : ''}`}
              data-fullwrite-eraser
              aria-pressed={freeWriteEraser}
              title="橡皮擦：点击或划过文章上的笔迹即可擦除"
              onClick={() => {
                setFreeWriteEraser((value) => !value)
                setFreeWriteSelectMode(false)
                setSelectedFreeStrokeIds([])
              }}
            >
              橡皮擦
            </button>
            {selectedFreeStrokeIds.length > 0 && (
              <button
                type="button"
                className="cw-reader-pdfwrite-clear"
                data-fullwrite-delete-selected
                title="删除选中的手写笔迹（Delete / Backspace）"
                onClick={eraseSelectedFreeStrokes}
              >
                删除选中（{selectedFreeStrokeIds.length}）
              </button>
            )}
            <button
              type="button"
              className="cw-reader-pdfwrite-clear"
              data-fullwrite-clear
              title="清空文章上的全部手写"
              onClick={() => {
                updateFreeStrokes(() => [])
                setSelectedFreeStrokeIds([])
                setFreeWriteNotice('已清空文章上的手写')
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
              title="完成文章手写（Esc）"
              onClick={exitFreeWrite}
            >
              完成
            </button>
            <span className="cw-reader-pdfwrite-hint">
              {freeWriteNotice || '画笔：左键拖动直接在纸页上书写；框选后可删除；Esc 完成'}
            </span>
          </div>
        )}
        {whiteboardOpen && (
          <ReaderFreeWrite
            docKey={clipDocKey}
            title={pageTitle || '文章'}
            page={1}
            onClose={() => {
              setWhiteboardOpen(false)
              const loaded = loadFreeWrite(clipDocKey).full
              freeStrokesRef.current = loaded
              setFreeStrokes(loaded)
            }}
          />
        )}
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
        {notesFullscreen && (
          <ReaderNotesFullscreen
            docKey={clipDocKey}
            title={pageTitle || '文章'}
            page={1}
            onClose={() => setNotesFullscreen(false)}
          />
        )}
        {mindMapOpen && (
          <ReaderMindMapModal
            docKey={clipDocKey}
            title={pageTitle || '文章'}
            page={1}
            onClose={() => setMindMapOpen(false)}
          />
        )}
        {immersive && (
          <div
            className="cw-reader-immersive-controls"
            onMouseDown={(event) => event.stopPropagation()}
          >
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
      </div>
    </div>,
    document.body
  )
}
