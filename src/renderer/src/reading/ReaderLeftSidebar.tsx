/**
 * 阅读器左侧栏（Zotero 风格）：
 * - 最左侧是与右侧边栏一致的竖排按钮条：目录 / 缩略图 / 批注 / 思维导图 / 术语集，再次点击当前项收起面板；
 * - 面板与中间的 PDF 阅读区之间可拖拽调整宽度；
 * - 「思维导图」面板包含大纲文本编辑与导图视图，按文献保存，与一级导航的「笔记库」互不混用。
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { PdfDocument } from './pdfjs'
import type { ReadingSegment } from './readingStats'
import { RailIcon } from '../browser/browserTools'
import ReaderNotesWorkspace from './ReaderNotesWorkspace'
import TerminologyPanel, { type TermDraft } from './TerminologyPanel'
import QuickNotesPanel from '../notes/QuickNotesPanel'
import type { QuickNoteContext } from '../../../shared/quickNoteTypes'
import type { TermEntry, TerminologyMode } from '../../../shared/terminologyTypes'
import type { ReaderAnnotation, ReaderAnnotationPatch } from './readerAnnotations'
import AnnotationsPanel, { SideHead } from './ReaderAnnotationsPanel'

export type ReaderLeftTool =
  | 'outline'
  | 'thumbnails'
  | 'notes'
  | 'annotations'
  | 'terms'
  | 'quicknotes'

type SidebarDim = { width: number; height: number }

const LEFT_TOOLS: Array<{ id: ReaderLeftTool; label: string; tip: string }> = [
  { id: 'outline', label: '目录', tip: '目录 · 按章节标题快速跳转' },
  { id: 'thumbnails', label: '缩略图', tip: '缩略图 · 看页图快速翻页' },
  { id: 'annotations', label: '批注', tip: '批注 · 高亮、下划线与评论' },
  { id: 'notes', label: '思维导图', tip: '思维导图 · 大纲编辑与导图视图' },
  { id: 'terms', label: '术语集', tip: '术语集 · 统一专业术语译名' },
  { id: 'quicknotes', label: '随记', tip: '随记 · 随手记下想法，可归到当前文献 / 文章或随记库' }
]

type ReaderLeftSidebarProps = {
  open: boolean
  tool: ReaderLeftTool
  width: number
  outline: ReadingSegment[]
  page: number
  pageCount: number
  pdf: PdfDocument | null
  dims: SidebarDim[]
  /** 文献唯一键（recordId:attachmentId），用于按文献保存大纲与思维导图笔记 */
  docKey: string
  selectedText: string
  /** 笔记导图根节点标题（通常为文献标题） */
  rootTitle?: string
  /** 打开统一「笔记」弹窗（携带当前页码，弹窗内批注定位与笔记页码保持同步） */
  onExpandNotes?: (page?: number) => void
  /** 打开思维导图专属框（宽屏导图画布） */
  onOpenMindMap?: () => void
  /** 当前文献的全部批注（高亮 / 下划线 / 文本 / 注释） */
  annotations?: ReaderAnnotation[]
  activeAnnotationId?: string | null
  onSelectAnnotation?: (id: string, page: number) => void
  onDeleteAnnotation?: (id: string) => void
  onTogglePinAnnotation?: (id: string) => void
  /** 修改侧栏批注内容（任意类型批注均可编辑引文/正文、评论、类型与颜色） */
  onUpdateAnnotation?: (id: string, patch: ReaderAnnotationPatch) => void
  /** 专业术语集（插件 builtin.terminology）：术语列表、使用方式与预填草稿。 */
  terms?: TermEntry[]
  terminologyPluginEnabled?: boolean
  terminologyMode?: TerminologyMode
  termDraft?: TermDraft | null
  onTermDraftConsumed?: () => void
  onAddTerm?: (input: { source: string; target: string }) => Promise<void> | void
  onRemoveTerm?: (id: string) => Promise<void> | void
  onSetTerminologyMode?: (mode: TerminologyMode) => Promise<void> | void
  /** 当前文献 / 文章上下文：左侧「随记」面板与随记浮窗据此把新随记归到当前文档。 */
  quickNoteTarget?: QuickNoteContext | null
  onSelectTool: (tool: ReaderLeftTool) => void
  onResizeStart: (event: ReactPointerEvent<HTMLDivElement>) => void
  /** 非分页文档（如连续单页的文章）下，缩略图面板的空态文案 */
  thumbnailsEmptyText?: { title: string; hint: string }
  onJumpToPage: (page: number) => void
}

function OutlinePanel({
  outline,
  page,
  onJumpToPage
}: {
  outline: ReadingSegment[]
  page: number
  onJumpToPage: (page: number) => void
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  // 同一页可能有多个标题（如 2 / 2.1 / 2.2 / 2.2.1 都在第 4 页）：
  // 默认只高亮「当前页最后开始的标题」，用户点击某条时固定高亮该条直到页码变化。
  const [picked, setPicked] = useState<{ key: string; page: number } | null>(null)
  // 目录支持按子级折叠：记录已折叠节点的 key，默认全部展开。
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())

  const levels = outline.map((item) => Math.max(0, Math.min(4, item.level ?? 0)))
  // 按层级栈找出每个节点的父节点：最近一个层级更浅的前驱节点。
  const parentIndex = new Array<number>(outline.length).fill(-1)
  const hasChild = new Array<boolean>(outline.length).fill(false)
  {
    const stack: number[] = []
    outline.forEach((_, index) => {
      while (stack.length > 0 && levels[stack[stack.length - 1]] >= levels[index]) stack.pop()
      if (stack.length > 0) {
        parentIndex[index] = stack[stack.length - 1]
        hasChild[stack[stack.length - 1]] = true
      }
      stack.push(index)
    })
  }

  let derivedIndex = -1
  outline.forEach((item, index) => {
    if (item.startPage <= page) derivedIndex = index
  })
  const activeKey =
    picked && picked.page === page
      ? picked.key
      : derivedIndex >= 0
        ? outline[derivedIndex]?.key
        : undefined

  // 当前定位节点变化时自动展开其上级，保证高亮项始终可见。
  useEffect(() => {
    if (!activeKey) return
    const index = outline.findIndex((item) => item.key === activeKey)
    if (index < 0) return
    const ancestors: string[] = []
    let p = parentIndex[index]
    while (p >= 0) {
      ancestors.push(outline[p].key)
      p = parentIndex[p]
    }
    if (ancestors.length === 0) return
    setCollapsed((previous) => {
      if (ancestors.every((key) => !previous.has(key))) return previous
      const next = new Set(previous)
      ancestors.forEach((key) => next.delete(key))
      return next
    })
  }, [activeKey, outline])

  useEffect(() => {
    const active = bodyRef.current?.querySelector<HTMLElement>('.cw-reader-outline-row.active')
    active?.scrollIntoView({ block: 'nearest' })
  }, [page, outline, picked, collapsed])

  const generated = outline.some((item) => item.generated)
  const meta =
    outline.length > 0 ? `${generated ? '自动识别 · ' : ''}${outline.length} 节` : undefined
  const hidden = outline.map((_, index) => {
    let p = parentIndex[index]
    while (p >= 0) {
      if (collapsed.has(outline[p].key)) return true
      p = parentIndex[p]
    }
    return false
  })

  const toggleCollapse = (key: string) => {
    setCollapsed((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <>
      <SideHead title="目录" meta={meta} />
      <div className="cw-reader-side-body" ref={bodyRef}>
        {outline.length === 0 ? (
          <div className="cw-reader-side-empty">
            <strong>未能识别目录</strong>
            <span>
              文件没有内置书签，正文中也未找到章节标题。可以切换到「缩略图」或「笔记」浏览文献。
            </span>
          </div>
        ) : (
          outline.map((item, index) => {
            if (hidden[index]) return null
            const level = levels[index]
            const active = item.key === activeKey
            const expanded = hasChild[index] && !collapsed.has(item.key)
            return (
              <div
                key={item.key}
                className={`cw-reader-outline-row level-${level} ${active ? 'active' : ''}`}
                style={{ paddingLeft: level * 14 }}
              >
                {hasChild[index] ? (
                  <button
                    type="button"
                    className={`cw-reader-outline-caret ${expanded ? 'is-open' : ''}`}
                    aria-expanded={expanded}
                    aria-label={expanded ? `折叠「${item.label}」子目录` : `展开「${item.label}」子目录`}
                    title={expanded ? '折叠子目录' : '展开子目录'}
                    onClick={() => toggleCollapse(item.key)}
                  >
                    <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true">
                      <path d="M3 1.5 L7 5 L3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                ) : (
                  <span className="cw-reader-outline-caret is-leaf" aria-hidden="true" />
                )}
                <button
                  type="button"
                  className="cw-reader-outline-item"
                  aria-current={active ? 'location' : undefined}
                  title={`第 ${item.startPage} 页 · ${item.label}${generated ? '（自动识别）' : ''}`}
                  onClick={() => {
                    setPicked({ key: item.key, page: item.startPage })
                    onJumpToPage(item.startPage)
                  }}
                >
                  <span className="cw-reader-outline-label">{item.label}</span>
                  <span className="cw-reader-outline-page">{item.startPage}</span>
                </button>
              </div>
            )
          })
        )}
      </div>
    </>
  )
}

const THUMB_WIDTH = 132

function ReaderThumbnail({
  pdf,
  pageNumber,
  baseWidth,
  baseHeight,
  active,
  onSelect
}: {
  pdf: PdfDocument | null
  pageNumber: number
  baseWidth: number
  baseHeight: number
  active: boolean
  onSelect: () => void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(pageNumber <= 4)

  // 只渲染滚动到附近的缩略图，避免打开长篇文献时一次性渲染全部页面
  useEffect(() => {
    const element = buttonRef.current
    if (!element || near) return
    const root = element.closest('.cw-reader-side-body')
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true)
          observer.disconnect()
        }
      },
      { root, rootMargin: '480px 0px' }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [near])

  useEffect(() => {
    if (!near || !pdf) return
    let cancelled = false
    let task: { cancel: () => void } | null = null
    const render = async () => {
      try {
        const pdfPage = await pdf.getPage(pageNumber)
        if (cancelled) return
        const canvas = canvasRef.current
        if (!canvas) return
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        const viewport = pdfPage.getViewport({ scale: (THUMB_WIDTH / baseWidth) * dpr })
        canvas.width = Math.max(1, Math.floor(viewport.width))
        canvas.height = Math.max(1, Math.floor(viewport.height))
        const renderTask = pdfPage.render({ canvas, viewport })
        task = renderTask
        await renderTask.promise
      } catch {
        /* 页面销毁或渲染被取消：保持占位即可 */
      }
    }
    void render()
    return () => {
      cancelled = true
      try {
        task?.cancel()
      } catch {
        /* ignore */
      }
    }
  }, [near, pdf, pageNumber, baseWidth])

  const height = Math.round((THUMB_WIDTH * baseHeight) / Math.max(1, baseWidth))

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`cw-reader-thumb ${active ? 'active' : ''}`}
      title={`第 ${pageNumber} 页`}
      aria-label={`第 ${pageNumber} 页`}
      aria-current={active ? 'page' : undefined}
      onClick={onSelect}
    >
      <span className="cw-reader-thumb-frame" style={{ width: THUMB_WIDTH, height }}>
        <canvas ref={canvasRef} />
      </span>
      <span className="cw-reader-thumb-num">{pageNumber}</span>
    </button>
  )
}

function ThumbnailsPanel({
  pdf,
  dims,
  pageCount,
  page,
  onJumpToPage,
  emptyText
}: {
  pdf: PdfDocument | null
  dims: SidebarDim[]
  pageCount: number
  page: number
  onJumpToPage: (page: number) => void
  emptyText?: { title: string; hint: string }
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  const pageNumbers = Array.from({ length: pageCount }, (_, index) => index + 1)

  useEffect(() => {
    const active = bodyRef.current?.querySelector<HTMLElement>('.cw-reader-thumb.active')
    active?.scrollIntoView({ block: 'nearest' })
  }, [page])

  return (
    <>
      <SideHead title="缩略图" meta={pageCount > 0 ? `${pageCount} 页` : undefined} />
      <div className="cw-reader-side-body cw-reader-thumbs" ref={bodyRef}>
        {pageNumbers.length === 0 ? (
          <div className="cw-reader-side-empty">
            <strong>{emptyText?.title ?? '正在读取页面'}</strong>
            <span>{emptyText?.hint ?? 'PDF 加载完成后会在这里显示每页缩略图。'}</span>
          </div>
        ) : (
          pageNumbers.map((number) => {
            const dim = dims[number - 1]
            return (
              <ReaderThumbnail
                key={number}
                pdf={pdf}
                pageNumber={number}
                baseWidth={dim?.width ?? 595}
                baseHeight={dim?.height ?? 842}
                active={number === page}
                onSelect={() => onJumpToPage(number)}
              />
            )
          })
        )}
      </div>
    </>
  )
}

function NotesPanel({
  docKey,
  page,
  selectedText,
  rootTitle,
  onJumpToPage,
  onExpand,
  onOpenMindMap
}: {
  docKey: string
  page: number
  selectedText: string
  rootTitle?: string
  onJumpToPage: (page: number) => void
  onExpand?: () => void
  onOpenMindMap?: () => void
}) {
  return (
    <ReaderNotesWorkspace
      docKey={docKey}
      page={page}
      selectedText={selectedText}
      rootTitle={rootTitle}
      variant="sidebar"
      onJumpToPage={onJumpToPage}
      onExpand={onExpand}
      onOpenMindMap={onOpenMindMap}
    />
  )
}

export default function ReaderLeftSidebar({
  open,
  tool,
  width,
  outline,
  page,
  pageCount,
  pdf,
  dims,
  docKey,
  selectedText,
  rootTitle,
  onExpandNotes,
  onOpenMindMap,
  annotations = [],
  activeAnnotationId = null,
  onSelectAnnotation,
  onDeleteAnnotation,
  onTogglePinAnnotation,
  onUpdateAnnotation,
  terms = [],
  terminologyPluginEnabled = true,
  terminologyMode = 'compare',
  termDraft = null,
  onTermDraftConsumed,
  onAddTerm,
  onRemoveTerm,
  onSetTerminologyMode,
  quickNoteTarget,
  onSelectTool,
  onResizeStart,
  thumbnailsEmptyText,
  onJumpToPage
}: ReaderLeftSidebarProps) {
  return (
    <aside
      className={`cw-reader-left-sidebar ${open ? '' : 'is-collapsed'}`}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div
        className="cw-reader-left-rail"
        role="tablist"
        aria-orientation="vertical"
        aria-label="阅读侧栏"
      >
        {LEFT_TOOLS.map((entry) => {
          const active = open && tool === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={active}
              className={`right-sidebar-tab ${active ? 'active' : ''}`}
              title={entry.tip}
              aria-label={entry.label}
              onClick={() => onSelectTool(entry.id)}
            >
              <RailIcon name={entry.id} />
              <span className="cw-reader-left-rail-label">{entry.label}</span>
            </button>
          )
        })}
      </div>
      {/* 随记面板常驻：侧栏收起时只隐藏不卸载，再次打开不重新载入、不丢正在输入的草稿 */}
      {(open || tool === 'quicknotes') && (
        <>
          <div
            className="cw-reader-left-slot"
            style={{ width: open ? width : 0, display: open ? undefined : 'none' }}
          >
            {tool === 'outline' && (
              <OutlinePanel outline={outline} page={page} onJumpToPage={onJumpToPage} />
            )}
            {tool === 'thumbnails' && (
              <ThumbnailsPanel
                pdf={pdf}
                dims={dims}
                pageCount={pageCount}
                page={page}
                onJumpToPage={onJumpToPage}
                emptyText={thumbnailsEmptyText}
              />
            )}
            {tool === 'annotations' && (
              <AnnotationsPanel
                annotations={annotations}
                page={page}
                activeId={activeAnnotationId}
                onJumpToPage={onJumpToPage}
                onSelectAnnotation={onSelectAnnotation}
                onDeleteAnnotation={onDeleteAnnotation}
                onTogglePinAnnotation={onTogglePinAnnotation}
                onUpdateAnnotation={onUpdateAnnotation}
              />
            )}
            {tool === 'notes' && (
              <NotesPanel
                key={docKey}
                docKey={docKey}
                page={page}
                selectedText={selectedText}
                rootTitle={rootTitle}
                onJumpToPage={onJumpToPage}
                onExpand={onExpandNotes ? () => onExpandNotes(page) : undefined}
                onOpenMindMap={onOpenMindMap}
              />
            )}
            {tool === 'terms' && (
              <TerminologyPanel
                terms={terms}
                pluginEnabled={terminologyPluginEnabled}
                mode={terminologyMode}
                draft={termDraft}
                onDraftConsumed={onTermDraftConsumed}
                onAdd={onAddTerm ?? (() => undefined)}
                onRemove={onRemoveTerm ?? (() => undefined)}
                onModeChange={onSetTerminologyMode ?? (() => undefined)}
              />
            )}
            {tool === 'quicknotes' && (
              <QuickNotesPanel target={quickNoteTarget} page={page} selectedText={selectedText} />
            )}
          </div>
          {open && (
            <div
              className="detail-resizer"
              role="separator"
              aria-orientation="vertical"
              title="拖动调整左侧栏宽度"
              onPointerDown={onResizeStart}
            />
          )}
        </>
      )}
    </aside>
  )
}
