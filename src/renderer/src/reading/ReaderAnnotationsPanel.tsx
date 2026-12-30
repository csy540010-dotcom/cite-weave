/**
 * 阅读器批注列表：阅读器左侧栏「批注」与统一「笔记」弹窗共用同一组件，
 * 保证两处的查看全文、定位、置顶、删除与批注编辑行为完全一致。
 */
import { useEffect, useRef, useState } from 'react'
import AnnotationColorWheel from './AnnotationColorWheel'
import {
  ANNOTATION_COLORS,
  annotationKindLabel,
  type AnnotationKind,
  type ReaderAnnotation,
  type ReaderAnnotationPatch
} from './readerAnnotations'

/** 归一化搜索文本：小写、去多余空白。 */
function searchableText(annotation: ReaderAnnotation): string {
  return [
    annotation.title ?? '',
    annotation.text,
    annotation.comment,
    annotation.translation?.text ?? '',
    annotation.tags?.join(' ') ?? '',
    annotationKindLabel(annotation.kind),
    annotation.source === 'ai' ? 'AI 批注' : '',
    `第 ${annotation.page} 页`
  ]
    .join(' ')
    .toLowerCase()
}

export function SideHead({ title, meta }: { title: string; meta?: string }) {
  return (
    <div className="cw-reader-side-head">
      <strong>{title}</strong>
      {meta && <span>{meta}</span>}
    </div>
  )
}

/** 侧栏批注卡片里文本超过这个字数（或含换行）时，视为长文本，可点开浮框滚动查看。 */
const LONG_ANNOTATION_TEXT_LENGTH = 60

function isLongAnnotationText(value: string): boolean {
  return value.trim().length > LONG_ANNOTATION_TEXT_LENGTH || value.includes('\n')
}

export default function AnnotationsPanel({
  annotations,
  page,
  activeId,
  onJumpToPage,
  onSelectAnnotation,
  onDeleteAnnotation,
  onTogglePinAnnotation,
  onUpdateAnnotation
}: {
  annotations: ReaderAnnotation[]
  page: number
  activeId?: string | null
  onJumpToPage: (page: number) => void
  onSelectAnnotation?: (id: string, page: number) => void
  onDeleteAnnotation?: (id: string) => void
  onTogglePinAnnotation?: (id: string) => void
  /** 修改批注内容：任意类型批注都可改引文/正文、评论、类型（高亮↔下划线）与颜色 */
  onUpdateAnnotation?: (id: string, patch: ReaderAnnotationPatch) => void
}) {
  const bodyRef = useRef<HTMLDivElement>(null)
  /** 点击查看全文的浮框：AI 批注或较长的文本批注，内容过长时可在浮框内滚动查看。 */
  const [viewer, setViewer] = useState<ReaderAnnotation | null>(null)
  /** 关键词搜索：引文、评论、译文、标签、批注类型均可匹配，多个关键词按空格分隔需同时命中。 */
  const [query, setQuery] = useState('')
  /** 批注浮框内进入编辑态：任意类型批注都可直接改内容并保存回批注。 */
  const [viewerEditing, setViewerEditing] = useState(false)
  const [viewerDraft, setViewerDraft] = useState('')
  const [viewerDraftComment, setViewerDraftComment] = useState('')
  const [viewerDraftKind, setViewerDraftKind] = useState<AnnotationKind>('highlight')
  const [viewerDraftColor, setViewerDraftColor] = useState('#ffd400')
  const [viewerDraftTitle, setViewerDraftTitle] = useState('')
  /** 卡片上正在内联编辑自定义标题的批注 id（双击类型文字进入）。 */
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null)
  const [titleDraft, setTitleDraft] = useState('')
  /** Esc 取消标题编辑时置位，避免随后的 blur 又把草稿提交。 */
  const titleCancelRef = useRef(false)
  // 空文本批注只是正在原位编辑的草稿：写过内容后才自动进入批注列表。
  const visibleAnnotations = annotations.filter(
    (annotation) => annotation.kind !== 'text' || annotation.text.trim().length > 0
  )
  // 置顶的批注排在最前，其余按页码与创建时间排序。
  const sorted = [...visibleAnnotations].sort(
    (a, b) =>
      Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) ||
      a.page - b.page ||
      a.createdAt - b.createdAt
  )
  const keywords = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matched =
    keywords.length === 0
      ? sorted
      : sorted.filter((annotation) => {
          const haystack = searchableText(annotation)
          return keywords.every((keyword) => haystack.includes(keyword))
        })

  useEffect(() => {
    bodyRef.current
      ?.querySelector<HTMLElement>('.cw-reader-anno-card.active')
      ?.scrollIntoView({ block: 'nearest' })
  }, [activeId, page, annotations.length])

  /** 重置浮框编辑草稿为批注当前内容。 */
  const fillViewerDraft = (annotation: ReaderAnnotation) => {
    setViewerDraft(annotation.text)
    setViewerDraftComment(annotation.comment)
    setViewerDraftKind(annotation.kind)
    setViewerDraftColor(annotation.color)
    setViewerDraftTitle(annotation.title ?? '')
  }

  /** 双击卡片上的类型文字：进入自定义标题内联编辑。 */
  const startTitleEdit = (annotation: ReaderAnnotation) => {
    if (!onUpdateAnnotation) return
    titleCancelRef.current = false
    setEditingTitleId(annotation.id)
    setTitleDraft(annotation.title ?? '')
  }
  /** 提交标题编辑：留空表示清除自定义标题，恢复显示批注类型。 */
  const commitTitleEdit = (annotation: ReaderAnnotation) => {
    if (titleCancelRef.current) {
      titleCancelRef.current = false
      setEditingTitleId(null)
      return
    }
    const next = titleDraft.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (next !== (annotation.title ?? '')) {
      onUpdateAnnotation?.(annotation.id, { title: next })
    }
    setEditingTitleId(null)
  }
  const cancelTitleEdit = () => {
    titleCancelRef.current = true
    setEditingTitleId(null)
  }
  /** 打开浮框查看全文；任意类型批注都可带编辑态直接改内容。 */
  const openViewer = (annotation: ReaderAnnotation, edit = false) => {
    setViewer(annotation)
    fillViewerDraft(annotation)
    setViewerEditing(edit && Boolean(onUpdateAnnotation))
  }
  const beginViewerEdit = (annotation: ReaderAnnotation) => {
    if (!onUpdateAnnotation) return
    fillViewerDraft(annotation)
    setViewerEditing(true)
  }
  const cancelViewerEdit = (annotation: ReaderAnnotation) => {
    fillViewerDraft(annotation)
    setViewerEditing(false)
  }
  /** 保存按钮可用条件：正文/文本批注需正文非空；引文类批注引文或评论至少填一项。 */
  const canSaveViewerEdit = (annotation: ReaderAnnotation): boolean => {
    const isBodyText = annotation.kind === 'text' || annotation.source === 'ai'
    return Boolean(viewerDraft.trim() || (!isBodyText && viewerDraftComment.trim()))
  }
  /** 保存编辑：只提交发生变化的字段，AI 批注与文本批注编辑正文，其余批注可同时编辑引文与评论。 */
  const saveViewerEdit = (annotation: ReaderAnnotation) => {
    if (!onUpdateAnnotation) return
    const isBodyText = annotation.kind === 'text' || annotation.source === 'ai'
    const nextText = viewerDraft.trim()
    const nextComment = viewerDraftComment.trim()
    // 正文/文本批注必须保留正文；引文类批注允许只保留评论（如只写了一条注释评论）
    if (!canSaveViewerEdit(annotation)) return
    const patch: ReaderAnnotationPatch = {}
    const nextTitle = viewerDraftTitle.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (nextTitle !== (annotation.title ?? '')) patch.title = nextTitle
    if (nextText !== annotation.text.trim()) patch.text = nextText
    if (nextComment !== annotation.comment.trim()) patch.comment = nextComment
    if (
      !isBodyText &&
      (annotation.kind === 'highlight' || annotation.kind === 'underline') &&
      viewerDraftKind !== annotation.kind
    ) {
      patch.kind = viewerDraftKind
    }
    if (annotation.source !== 'ai' && viewerDraftColor.toLowerCase() !== annotation.color.toLowerCase()) {
      patch.color = viewerDraftColor
    }
    if (Object.keys(patch).length > 0) onUpdateAnnotation(annotation.id, patch)
    setViewerEditing(false)
  }
  const closeViewer = () => {
    setViewer(null)
    setViewerEditing(false)
  }

  useEffect(() => {
    if (!viewer) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // 先关浮框，并阻止事件继续传给阅读器的 Esc 处理（避免顺手关掉整个阅读器）
      event.preventDefault()
      event.stopImmediatePropagation()
      setViewer(null)
      setViewerEditing(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [viewer])

  const viewerAnnotation = viewer
    ? (visibleAnnotations.find((item) => item.id === viewer.id) ?? viewer)
    : null

  return (
    <>
      <SideHead
        title="批注"
        meta={
          sorted.length > 0
            ? keywords.length > 0
              ? `${matched.length} / ${sorted.length} 条`
              : `${sorted.length} 条`
            : undefined
        }
      />
      <div className="cw-reader-side-body cw-reader-annotations" ref={bodyRef}>
        {sorted.length > 0 && (
          <div className="cw-reader-anno-search">
            <input
              type="search"
              value={query}
              placeholder="搜索批注（引文、评论、译文…）"
              aria-label="按关键词搜索批注"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault()
                  event.stopPropagation()
                  setQuery('')
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="cw-reader-anno-search-clear"
                title="清空搜索"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
              >
                ×
              </button>
            )}
          </div>
        )}
        {sorted.length === 0 ? (
          <div className="cw-reader-side-empty">
            <strong>还没有批注</strong>
          </div>
        ) : matched.length === 0 ? (
          <div className="cw-reader-side-empty">
            <strong>没有匹配的批注</strong>
            <span>换个关键词试试，或清空搜索框查看全部</span>
          </div>
        ) : (
          <>
            <div className="cw-reader-anno-colors" aria-hidden="true">
              {ANNOTATION_COLORS.map((color) => (
                <span key={color.id} style={{ background: color.value }} />
              ))}
            </div>
            {matched.map((annotation) => {
              const active = annotation.id === activeId
              const quote = annotation.text.replace(/\r\n?/g, '\n').trim()
              const isAi = annotation.source === 'ai'
              const isText = annotation.kind === 'text'
              // AI 批注始终只展示在侧栏；文本批注内容较长、高亮/下划线批注的评论较长（超过 60 字或含换行）时，
              // 也可点开浮框滚动查看全文
              const canExpand =
                isAi ||
                (isText
                  ? isLongAnnotationText(annotation.text)
                  : isLongAnnotationText(annotation.comment))
              const kindLabel = isAi ? 'AI 批注' : annotationKindLabel(annotation.kind)
              const activateCard = () => {
                if (canExpand) {
                  openViewer(annotation)
                  return
                }
                onSelectAnnotation?.(annotation.id, annotation.page)
                onJumpToPage(annotation.page)
              }
              return (
                <article
                  key={annotation.id}
                  className={`cw-reader-anno-card ${active ? 'active' : ''} ${
                    annotation.page === page ? 'on-page' : ''
                  } ${annotation.pinned ? 'is-pinned' : ''} ${isAi ? 'is-ai' : ''}`}
                  data-annotation-id={annotation.id}
                  data-annotation-kind={annotation.kind}
                  data-annotation-source={annotation.source || 'user'}
                >
                  <div
                    className="cw-reader-anno-main"
                    role="button"
                    tabIndex={0}
                    title={
                      isAi
                        ? '点击查看 AI 批注全文（仅显示在侧栏，不覆盖 PDF）'
                        : canExpand
                          ? `点击查看全文（可滚动）；第 ${annotation.page} 页`
                          : annotation.pinned
                            ? `已置顶 · 定位到第 ${annotation.page} 页`
                            : `定位到第 ${annotation.page} 页`
                    }
                    onClick={activateCard}
                    onKeyDown={(event) => {
                      if (event.target !== event.currentTarget) return
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        activateCard()
                      }
                    }}
                  >
                    <span className="cw-reader-anno-line">
                      <span
                        className="cw-reader-anno-swatch"
                        style={{ background: annotation.color }}
                      />
                      {editingTitleId === annotation.id ? (
                        <input
                          className="cw-reader-anno-title-input"
                          aria-label="自定义批注标题"
                          placeholder={kindLabel}
                          value={titleDraft}
                          maxLength={60}
                          autoFocus
                          onFocus={(event) => event.currentTarget.select()}
                          onClick={(event) => event.stopPropagation()}
                          onDoubleClick={(event) => event.stopPropagation()}
                          onChange={(event) => setTitleDraft(event.target.value)}
                          onBlur={() => commitTitleEdit(annotation)}
                          onKeyDown={(event) => {
                            event.stopPropagation()
                            if (event.nativeEvent.isComposing) return
                            if (event.key === 'Enter') {
                              event.preventDefault()
                              commitTitleEdit(annotation)
                            } else if (event.key === 'Escape') {
                              event.preventDefault()
                              cancelTitleEdit()
                            }
                          }}
                        />
                      ) : (
                        <span
                          className={`cw-reader-anno-kind ${annotation.title ? 'has-title' : ''}`}
                          role={onUpdateAnnotation ? 'button' : undefined}
                          tabIndex={onUpdateAnnotation ? 0 : undefined}
                          title={`类型：${kindLabel} · 双击自定义标题`}
                          onClick={(event) => event.stopPropagation()}
                          onDoubleClick={(event) => {
                            event.stopPropagation()
                            event.preventDefault()
                            startTitleEdit(annotation)
                          }}
                          onKeyDown={(event) => {
                            if (event.key !== 'Enter' && event.key !== 'F2') return
                            event.preventDefault()
                            event.stopPropagation()
                            startTitleEdit(annotation)
                          }}
                        >
                          {annotation.title || kindLabel}
                        </span>
                      )}
                      {annotation.pinned && (
                        <span className="cw-reader-anno-pin-badge">已置顶</span>
                      )}
                      <span className="cw-reader-anno-page">第 {annotation.page} 页</span>
                    </span>
                    {isText ? (
                      <span className="cw-reader-anno-quote">
                        {quote || '（空文本，点击后在页面编辑）'}
                      </span>
                    ) : (
                      quote && <span className="cw-reader-anno-quote">“{quote}”</span>
                    )}
                    {annotation.translation?.text.trim() && (
                      <span className="cw-reader-anno-translation">
                        {annotation.translation.text.trim()}
                      </span>
                    )}
                    {annotation.comment.trim() && (
                      <span className="cw-reader-anno-comment">{annotation.comment.trim()}</span>
                    )}
                  </div>
                  <div className="cw-reader-anno-actions">
                    <button
                      type="button"
                      className="cw-reader-anno-action"
                      title="跳出浮框查看完整内容（可滚动）"
                      onClick={() => openViewer(annotation)}
                    >
                      查看全文
                    </button>
                    {onUpdateAnnotation && (
                      <button
                        type="button"
                        className="cw-reader-anno-action"
                        title="编辑这条批注的内容（引文 / 正文、评论、类型与颜色）"
                        onClick={() => openViewer(annotation, true)}
                      >
                        编辑
                      </button>
                    )}
                    {onTogglePinAnnotation && (
                      <button
                        type="button"
                        className={`cw-reader-anno-action cw-reader-anno-pin-toggle ${annotation.pinned ? 'is-active' : ''}`}
                        title={annotation.pinned ? '取消置顶' : '置顶到批注列表最前'}
                        aria-pressed={Boolean(annotation.pinned)}
                        onClick={() => onTogglePinAnnotation(annotation.id)}
                      >
                        {annotation.pinned ? '取消置顶' : '置顶'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="cw-reader-anno-delete"
                      title="删除这条批注"
                      onClick={() => onDeleteAnnotation?.(annotation.id)}
                    >
                      删除
                    </button>
                  </div>
                </article>
              )
            })}
          </>
        )}
      </div>
      {viewerAnnotation && (
        <div
          className="cw-reader-anno-viewer-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeViewer()
          }}
        >
          <div
            className="cw-reader-anno-viewer"
            role="dialog"
            aria-modal="true"
            aria-label="批注全文"
          >
            <div className="cw-reader-anno-viewer-head">
              {viewerAnnotation.title && (
                <span className="cw-reader-anno-kind has-title" title="自定义标题">
                  {viewerAnnotation.title}
                </span>
              )}
              <span
                className={`cw-reader-anno-kind ${
                  viewerAnnotation.title ? 'cw-reader-anno-kind-sub' : ''
                }`}
              >
                {viewerAnnotation.source === 'ai'
                  ? 'AI 批注'
                  : annotationKindLabel(viewerAnnotation.kind)}
              </span>
              <span className="cw-reader-anno-page">第 {viewerAnnotation.page} 页</span>
              <button
                type="button"
                className="cw-reader-anno-viewer-close"
                title="关闭"
                aria-label="关闭"
                onClick={closeViewer}
              >
                ×
              </button>
            </div>
            <div className="cw-reader-anno-viewer-body">
              {viewerEditing ? (
                <div className="cw-reader-anno-viewer-form">
                  <label className="cw-reader-anno-viewer-field">
                    <span className="cw-reader-anno-viewer-field-label">标题</span>
                    <input
                      className="cw-reader-anno-viewer-titleinput"
                      aria-label="自定义批注标题（可选）"
                      placeholder="可选：给这条批注起个标题，方便在列表中查找（留空则显示批注类型）"
                      value={viewerDraftTitle}
                      maxLength={60}
                      onChange={(event) => setViewerDraftTitle(event.target.value)}
                    />
                  </label>
                  {viewerAnnotation.kind === 'text' || viewerAnnotation.source === 'ai' ? (
                    <>
                      <label className="cw-reader-anno-viewer-field">
                        <span className="cw-reader-anno-viewer-field-label">正文</span>
                        <textarea
                          className="cw-reader-anno-viewer-editor"
                          aria-label="编辑批注正文"
                          value={viewerDraft}
                          autoFocus
                          onChange={(event) => setViewerDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                              event.preventDefault()
                              saveViewerEdit(viewerAnnotation)
                            }
                          }}
                        />
                      </label>
                      {viewerAnnotation.comment.trim().length > 0 && (
                        <label className="cw-reader-anno-viewer-field">
                          <span className="cw-reader-anno-viewer-field-label">评论</span>
                          <textarea
                            className="cw-reader-anno-viewer-editor is-comment"
                            aria-label="编辑批注评论"
                            value={viewerDraftComment}
                            placeholder="添加评论…"
                            onChange={(event) => setViewerDraftComment(event.target.value)}
                          />
                        </label>
                      )}
                    </>
                  ) : (
                    <>
                      <label className="cw-reader-anno-viewer-field">
                        <span className="cw-reader-anno-viewer-field-label">引文</span>
                        <textarea
                          className="cw-reader-anno-viewer-editor is-quote"
                          aria-label="编辑批注引文"
                          value={viewerDraft}
                          autoFocus
                          onChange={(event) => setViewerDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                              event.preventDefault()
                              saveViewerEdit(viewerAnnotation)
                            }
                          }}
                        />
                      </label>
                      <label className="cw-reader-anno-viewer-field">
                        <span className="cw-reader-anno-viewer-field-label">评论</span>
                        <textarea
                          className="cw-reader-anno-viewer-editor is-comment"
                          aria-label="编辑批注评论"
                          value={viewerDraftComment}
                          placeholder="添加评论…"
                          onChange={(event) => setViewerDraftComment(event.target.value)}
                          onKeyDown={(event) => {
                            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                              event.preventDefault()
                              saveViewerEdit(viewerAnnotation)
                            }
                          }}
                        />
                      </label>
                    </>
                  )}
                  {viewerAnnotation.source !== 'ai' && (
                    <>
                      {(viewerAnnotation.kind === 'highlight' ||
                        viewerAnnotation.kind === 'underline') && (
                        <div className="cw-reader-anno-viewer-editrow">
                          <span className="cw-reader-anno-viewer-field-label">类型</span>
                          <div
                            className="cw-reader-anno-viewer-kindtoggle"
                            role="group"
                            aria-label="切换批注类型"
                          >
                            <button
                              type="button"
                              className={viewerDraftKind === 'highlight' ? 'active' : ''}
                              aria-pressed={viewerDraftKind === 'highlight'}
                              onClick={() => setViewerDraftKind('highlight')}
                            >
                              高亮
                            </button>
                            <button
                              type="button"
                              className={viewerDraftKind === 'underline' ? 'active' : ''}
                              aria-pressed={viewerDraftKind === 'underline'}
                              onClick={() => setViewerDraftKind('underline')}
                            >
                              下划线
                            </button>
                          </div>
                        </div>
                      )}
                      <div className="cw-reader-anno-viewer-editrow">
                        <span className="cw-reader-anno-viewer-field-label">颜色</span>
                        <div
                          className="cw-reader-anno-viewer-editcolors"
                          role="group"
                          aria-label="选择批注颜色"
                        >
                          {ANNOTATION_COLORS.map((color) => (
                            <button
                              key={color.id}
                              type="button"
                              className={`cw-reader-color-dot ${
                                color.value.toLowerCase() === viewerDraftColor.toLowerCase()
                                  ? 'active'
                                  : ''
                              }`}
                              style={{ background: color.value }}
                              title={color.label}
                              aria-label={color.label}
                              onClick={() => setViewerDraftColor(color.value)}
                            />
                          ))}
                          <AnnotationColorWheel
                            color={viewerDraftColor}
                            placement="right"
                            onPick={(hex) => setViewerDraftColor(hex)}
                          />
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <>
                  {viewerAnnotation.text.trim() ? (
                    viewerAnnotation.kind === 'text' || viewerAnnotation.source === 'ai' ? (
                      viewerAnnotation.text.trim()
                    ) : (
                      <div className="cw-reader-anno-viewer-quote">
                        “{viewerAnnotation.text.trim()}”
                      </div>
                    )
                  ) : (
                    '（空）'
                  )}
                  {viewerAnnotation.comment.trim() && (
                    <div className="cw-reader-anno-viewer-comment">
                      {viewerAnnotation.kind !== 'text' && (
                        <span className="cw-reader-anno-viewer-comment-label">批注评论</span>
                      )}
                      {viewerAnnotation.comment.trim()}
                    </div>
                  )}
                </>
              )}
            </div>
            <div className="cw-reader-anno-viewer-foot">
              {viewerEditing ? (
                <>
                  <span className="cw-reader-anno-viewer-tip">Ctrl + Enter 保存</span>
                  <button
                    type="button"
                    onClick={() => cancelViewerEdit(viewerAnnotation)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="cw-reader-anno-viewer-primary"
                    disabled={!canSaveViewerEdit(viewerAnnotation)}
                    title={canSaveViewerEdit(viewerAnnotation) ? '保存修改' : '内容不能为空'}
                    onClick={() => saveViewerEdit(viewerAnnotation)}
                  >
                    保存
                  </button>
                </>
              ) : (
                <>
                  {viewerAnnotation.source !== 'ai' && (
                    <button
                      type="button"
                      title={`关闭浮框并定位到第 ${viewerAnnotation.page} 页`}
                      onClick={() => {
                        closeViewer()
                        onSelectAnnotation?.(viewerAnnotation.id, viewerAnnotation.page)
                        onJumpToPage(viewerAnnotation.page)
                      }}
                    >
                      定位到第 {viewerAnnotation.page} 页
                    </button>
                  )}
                  {onUpdateAnnotation && (
                    <button
                      type="button"
                      title="编辑这条批注的内容（引文 / 正文、评论、类型与颜色）"
                      onClick={() => beginViewerEdit(viewerAnnotation)}
                    >
                      编辑
                    </button>
                  )}
                  <button
                    type="button"
                    title="复制批注内容（引文与评论）"
                    onClick={() => {
                      const content = [
                        viewerAnnotation.text.trim(),
                        viewerAnnotation.comment.trim()
                      ]
                        .filter(Boolean)
                        .join('\n\n')
                      void navigator.clipboard?.writeText(content)
                    }}
                  >
                    复制内容
                  </button>
                  <button type="button" onClick={closeViewer}>
                    关闭
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
