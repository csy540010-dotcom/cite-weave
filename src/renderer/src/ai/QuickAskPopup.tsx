/**
 * 划词 / 截图后的原地 AI 浮框：
 * - input 阶段：长条输入框（自动增高、Enter 发送、Shift+Enter 换行），可附带被选中的原文与截图；
 * - answer 阶段：原地展开答案（与翻译弹层相互独立），随右侧 AI 栏的流式输出实时刷新。
 * - 四边与四角都可拖动调整大小；右下角双击恢复默认尺寸，尺寸记忆在本地。
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import Markdown from './markdown'
import { RailIcon } from '../browser/browserTools'
import { UiIcon } from '../components/UiIcon'
import type { QuickAskImage, QuickAskUpdate } from './quickAsk'

export type QuickAskPopupProps = {
  mode: 'input' | 'answer'
  left: number
  top: number
  scale: number
  quote?: string
  page?: number
  initialImages?: QuickAskImage[]
  update?: QuickAskUpdate | null
  onSubmit: (text: string, images: QuickAskImage[]) => void
  onClose: () => void
  onStartDrag: (event: ReactPointerEvent<HTMLElement>) => void
  onMove?: (left: number, top: number) => void
  onAskAgain?: () => void
  onJumpToPage?: (page: number) => void
  /** 把这段原文高亮并写入 AI 标注（PDF 阅读器传入；文章页不传） */
  onHighlight?: () => void
}

const PHASE_LABEL: Record<string, string> = {
  sending: '准备中',
  streaming: '回答中',
  done: '已完成',
  error: '失败'
}

type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'
const RESIZE_DIRS: ResizeDir[] = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']

const QUICKASK_SIZE_KEY = 'citeweave.quickask.size.v1'
const DEFAULT_WIDTH = 340
const MIN_WIDTH = 260
const MAX_WIDTH = 760
const MIN_HEIGHT = 130
const MAX_HEIGHT = 760

type SavedQuickAskSize = {
  width: number
  inputHeight: number | null
  answerHeight: number | null
}

function readSavedQuickAskSize(): SavedQuickAskSize {
  const fallback: SavedQuickAskSize = {
    width: DEFAULT_WIDTH,
    inputHeight: null,
    answerHeight: null
  }
  try {
    const raw = localStorage.getItem(QUICKASK_SIZE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<SavedQuickAskSize> | null
    if (!parsed || typeof parsed !== 'object') return fallback
    const width =
      typeof parsed.width === 'number' && Number.isFinite(parsed.width)
        ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, parsed.width))
        : DEFAULT_WIDTH
    const normalizedHeight = (value: unknown): number | null =>
      typeof value === 'number' && Number.isFinite(value)
        ? Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, value))
        : null
    return {
      width,
      inputHeight: normalizedHeight(parsed.inputHeight),
      answerHeight: normalizedHeight(parsed.answerHeight)
    }
  } catch {
    return fallback
  }
}

function clampValue(value: number, min: number, max: number): number {
  if (max < min) return min
  return Math.max(min, Math.min(max, value))
}

export default function QuickAskPopup({
  mode,
  left,
  top,
  scale,
  quote = '',
  page,
  initialImages,
  update,
  onSubmit,
  onClose,
  onStartDrag,
  onMove,
  onAskAgain,
  onJumpToPage,
  onHighlight
}: QuickAskPopupProps) {
  const savedSizeRef = useRef<SavedQuickAskSize | null>(null)
  if (!savedSizeRef.current) savedSizeRef.current = readSavedQuickAskSize()

  const [draft, setDraft] = useState('')
  const [images, setImages] = useState<QuickAskImage[]>(() => initialImages ?? [])
  const [copied, setCopied] = useState(false)
  const [highlighted, setHighlighted] = useState(false)
  const [boxWidth, setBoxWidth] = useState(() => savedSizeRef.current?.width ?? DEFAULT_WIDTH)
  const [inputHeight, setInputHeight] = useState<number | null>(
    () => savedSizeRef.current?.inputHeight ?? null
  )
  const [answerHeight, setAnswerHeight] = useState<number | null>(
    () => savedSizeRef.current?.answerHeight ?? null
  )
  const [, setViewportTick] = useState(0)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const answerRef = useRef<HTMLDivElement | null>(null)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const copiedTimerRef = useRef<number | null>(null)

  const phase = update?.phase ?? 'sending'
  const answer = update?.answer ?? ''
  const error = update?.error ?? ''
  const canSend = draft.trim().length > 0 || images.length > 0
  const boxHeight = mode === 'answer' ? answerHeight : inputHeight
  /** AI 浮框不跟着 PDF 缩放无限放大/缩小，只在 0.9–1.1 之间温和跟随。 */
  const effScale = Math.min(1.1, Math.max(0.9, Number.isFinite(scale) && scale > 0 ? scale : 1))

  const maxWidthByViewport = Math.max(
    MIN_WIDTH,
    (window.innerWidth - Math.max(0, left) - 8) / effScale
  )
  const renderedWidth = Math.min(boxWidth, maxWidthByViewport)
  const renderedHeight =
    boxHeight == null
      ? null
      : Math.min(
          boxHeight,
          Math.max(MIN_HEIGHT, (window.innerHeight - Math.max(0, top) - 8) / effScale)
        )

  useEffect(() => {
    const onResize = () => setViewportTick((tick) => tick + 1)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    try {
      localStorage.setItem(
        QUICKASK_SIZE_KEY,
        JSON.stringify({ width: boxWidth, inputHeight, answerHeight })
      )
    } catch {
      /* 忽略存储不可用 */
    }
  }, [boxWidth, inputHeight, answerHeight])

  useEffect(() => {
    if (mode !== 'input') return
    setCopied(false)
    const timer = window.setTimeout(() => inputRef.current?.focus(), 0)
    return () => window.clearTimeout(timer)
  }, [mode])

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current)
    }
  }, [])

  // 输入框随内容自动增高（单行起步，最高约 5 行后内部滚动）；手动调过高度后由浮框高度接管
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el || mode !== 'input') return
    if (boxHeight != null) {
      el.style.height = ''
      return
    }
    el.style.height = 'auto'
    const next = Math.min(132, Math.max(34, el.scrollHeight))
    el.style.height = `${next}px`
  }, [draft, mode, images.length, boxHeight])

  // 流式回答时跟随到底部
  useEffect(() => {
    if (mode !== 'answer') return
    const el = answerRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
  }, [mode, answer, phase])

  const removeImage = (index: number) => {
    setImages((list) => list.filter((_, itemIndex) => itemIndex !== index))
  }

  const submit = () => {
    if (!canSend) return
    onSubmit(draft.trim(), images)
  }

  const highlightAnswer = () => {
    if (!onHighlight || !answer.trim() || !quote.trim()) return
    onHighlight()
    setHighlighted(true)
  }

  const copyAnswer = () => {
    if (!answer.trim()) return
    try {
      void navigator.clipboard?.writeText(answer)
      setCopied(true)
      if (copiedTimerRef.current) window.clearTimeout(copiedTimerRef.current)
      copiedTimerRef.current = window.setTimeout(() => setCopied(false), 1600)
    } catch {
      /* 剪贴板不可用 */
    }
  }

  const resetSize = () => {
    setBoxWidth(DEFAULT_WIDTH)
    if (mode === 'answer') setAnswerHeight(null)
    else setInputHeight(null)
  }

  const startResize = (dir: ResizeDir) => (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const el = rootRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const startWidth = rect.width / effScale
    const startHeight = rect.height / effScale
    const startLeft = left
    const startTop = top
    const startX = event.clientX
    const startY = event.clientY
    const horizontal = dir.includes('e') || dir.includes('w')
    const vertical = dir.includes('n') || dir.includes('s')
    const setModeHeight = mode === 'answer' ? setAnswerHeight : setInputHeight

    const move = (ev: globalThis.PointerEvent) => {
      const dx = (ev.clientX - startX) / effScale
      const dy = (ev.clientY - startY) / effScale
      let nextLeft = startLeft
      let nextTop = startTop
      if (horizontal) {
        if (dir.includes('e')) {
          const maxWidth = Math.min(
            MAX_WIDTH,
            Math.max(MIN_WIDTH, (window.innerWidth - 8 - startLeft) / effScale)
          )
          setBoxWidth(clampValue(startWidth + dx, MIN_WIDTH, maxWidth))
        } else {
          const rightEdge = startLeft + startWidth * effScale
          const maxWidth = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, (rightEdge - 4) / effScale))
          const nextWidth = clampValue(startWidth - dx, MIN_WIDTH, maxWidth)
          setBoxWidth(nextWidth)
          nextLeft = rightEdge - nextWidth * effScale
        }
      }
      if (vertical) {
        if (dir.includes('s')) {
          const maxHeight = Math.min(
            MAX_HEIGHT,
            Math.max(MIN_HEIGHT, (window.innerHeight - 8 - startTop) / effScale)
          )
          setModeHeight(clampValue(startHeight + dy, MIN_HEIGHT, maxHeight))
        } else {
          const bottomEdge = startTop + startHeight * effScale
          const maxHeight = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, (bottomEdge - 4) / effScale))
          const nextHeight = clampValue(startHeight - dy, MIN_HEIGHT, maxHeight)
          setModeHeight(nextHeight)
          nextTop = bottomEdge - nextHeight * effScale
        }
      }
      if (onMove && (nextLeft !== startLeft || nextTop !== startTop)) {
        onMove(nextLeft, nextTop)
      }
    }

    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const rootStyle: CSSProperties = {
    left,
    top,
    width: renderedWidth,
    height: renderedHeight ?? undefined,
    transform: `scale(${effScale})`,
    transformOrigin: 'top left'
  }

  return (
    <div
      ref={rootRef}
      className={`cw-reader-quickask ${mode === 'input' ? 'is-input' : 'is-answer'}${boxHeight != null ? ' has-custom-height' : ''}`}
      role="dialog"
      aria-label="划词问 AI"
      data-quickask-mode={mode}
      style={rootStyle}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <div className="cw-quickask-card">
      <div
        className="cw-quickask-head cw-reader-popup-drag"
        title="按住拖动浮框"
        onPointerDown={onStartDrag}
      >
        <span className="cw-quickask-badge" aria-hidden="true">
          <RailIcon name="ai" />
        </span>
        <span className="cw-quickask-title">AI 助手</span>
        {mode === 'input' && quote.trim() && (
          <span className="cw-quickask-quote" title={quote}>
            “{quote.trim().replace(/\s+/g, ' ')}”
          </span>
        )}
        {mode === 'answer' && (
          <span className={`cw-quickask-phase is-${phase}`}>{PHASE_LABEL[phase] ?? ''}</span>
        )}
        <button
          type="button"
          className="cw-quickask-close"
          title="关闭"
          aria-label="关闭 AI 浮框"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      {mode === 'input' ? (
        <>
          {quote.trim() && page ? (
            <div className="cw-quickask-page">引用第 {page} 页原文</div>
          ) : null}
          {images.length > 0 && (
            <div className="cw-quickask-images">
              {images.map((image, index) => (
                <div key={`${image.name}-${index}`} className="cw-quickask-image-chip">
                  <img src={image.dataUrl} alt={image.name} />
                  {images.length > 1 && (
                    <span className="cw-quickask-image-name">{image.name}</span>
                  )}
                  <button
                    type="button"
                    title="移除这张截图"
                    aria-label="移除截图"
                    onClick={() => removeImage(index)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="cw-quickask-inputrow">
            <textarea
              ref={inputRef}
              className="cw-quickask-input"
              rows={1}
              value={draft}
              placeholder={
                images.length > 0
                  ? '就这张截图提问，留空直接发送「请解读这张图」…'
                  : quote.trim()
                    ? '就这段文字提问…'
                    : '输入问题…'
              }
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  submit()
                }
              }}
            />
            <button
              type="button"
              className="cw-quickask-send"
              disabled={!canSend}
              title="发送（Enter；Shift+Enter 换行）"
              onClick={submit}
            >
              发送
            </button>
          </div>
          <div className="cw-quickask-tip">Enter 发送 · Shift+Enter 换行 · Esc 关闭</div>
        </>
      ) : (
        <div ref={answerRef} className="cw-quickask-answer" aria-live="polite">
            {answer.trim() ? (
              <div className="cw-quickask-markdown">
                <Markdown
                  text={answer}
                  onCite={onJumpToPage}
                  onOpenLink={(url) => {
                    void window.api.openExternalUrl?.(url)
                  }}
                />
              </div>
            ) : phase === 'error' ? null : (
              <div className="cw-quickask-pending">
                <span className="cw-quickask-dots" aria-hidden="true">
                  <i />
                  <i />
                  <i />
                </span>
                {phase === 'streaming' ? '正在思考…' : '正在发送到 AI 助手…'}
              </div>
            )}
            {phase === 'streaming' && answer.trim() && (
              <span className="cw-quickask-caret" aria-hidden="true" />
            )}
            {phase === 'error' && (
              <div className="cw-quickask-error">{error || '生成失败，请稍后在右侧 AI 栏重试'}</div>
            )}
          </div>
      )}
        {mode === 'answer' && (
          <div
            className="cw-quickask-resize"
            data-dir="se"
            role="presentation"
            onPointerDown={startResize('se')}
            onDoubleClick={resetSize}
            title="拖动调整大小（双击恢复默认）"
          />
        )}
      </div>

      {mode === 'answer' && (
          <div className="cw-quickask-foot">
            {onHighlight ? (
              <button
                type="button"
                className={`cw-quickask-annotate ${highlighted ? 'is-done' : ''}`}
                disabled={phase !== 'done' || !answer.trim() || !quote.trim()}
                onClick={highlightAnswer}
                title={
                  highlighted
                    ? '已高亮原文并把这段解释写入批注，点选区旁的标记可查看 / 编辑'
                    : '把选中原文高亮，并把这段解释直接写成它旁边的批注'
                }
                aria-label={
                  highlighted
                    ? '已高亮原文并把这段解释写入批注'
                    : '高亮选中原文并注释'
                }
              >
                <UiIcon name={highlighted ? 'check' : 'highlight-plus'} size={14} />
                <span>{highlighted ? '已写入批注' : '高亮并注释'}</span>
              </button>
            ) : (
              <span className="cw-quickask-sync" title="同一条问答已写入右侧 AI 对话，可继续追问或使用工具">
                已同步到右侧 AI 栏
              </span>
            )}
            <span className="cw-quickask-actions">
              <button
                type="button"
                className="cw-icon-btn"
                disabled={!answer.trim()}
                onClick={copyAnswer}
                title={copied ? '已复制' : '复制回答'}
                aria-label={copied ? '已复制' : '复制回答'}
              >
                <UiIcon name={copied ? 'check' : 'copy'} size={14} />
              </button>
              {onAskAgain && (
                <button
                  type="button"
                  className="cw-icon-btn"
                  onClick={onAskAgain}
                  title="继续追问"
                  aria-label="继续追问"
                >
                  <UiIcon name="chat" size={14} />
                </button>
              )}
            </span>
          </div>
      )}

      {RESIZE_DIRS.filter((dir) => dir !== 'se').map((dir) => (
        <div
          key={dir}
          className="cw-quickask-resize"
          data-dir={dir}
          role="presentation"
          onPointerDown={startResize(dir)}
        />
      ))}
    </div>
  )
}
