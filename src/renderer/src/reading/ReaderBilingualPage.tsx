/**
 * 原文页旁的同版式译文页（pdf2zh 风格）：
 * - 先把 PDF 原页渲染到离屏画布（图表 / 公式 / 表格边框等非文本区域完全保留）；
 * - 每个已翻译段落用真实 DOM 文字覆盖在原文段落位置，按段落框自动适配字号；
 * - 译文是可选中的真实文字，支持划选、Ctrl+C 复制、Ctrl+V 粘贴等原生快捷操作，
 *   选区可映射回英文原文并用于在原文页上高亮 / 添加批注；
 * - 原文页上的批注（高亮 / 下划线 / 注释）也同步叠加到译文页，划选中文时原文与译文一起高亮；
 * - 仅渲染视口附近的页面，长文对照不卡顿。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { PdfDocument } from './pdfjs'
import type { ReaderAnnotation } from './readerAnnotations'
import { useBilingualBlocks, useBilingualStatus, type BilingualBlock } from './readerBilingual'

type Props = {
  stateKey: string
  pageNumber: number
  width: number
  height: number
  pdf: PdfDocument | null
  /** 当前页的批注：高亮 / 下划线 / 注释会同步叠加到译文页上。 */
  annotations?: ReaderAnnotation[]
}

type RenderablePage = {
  getViewport: (params: { scale: number }) => { width: number; height: number }
  render: (params: { canvas: HTMLCanvasElement; canvasContext: CanvasRenderingContext2D; viewport: unknown }) => {
    promise: Promise<void>
    cancel?: () => void
  }
}

const FONT_FAMILY = "'Source Han Sans SC', 'Microsoft YaHei', system-ui, sans-serif"
const FONT_LINE_HEIGHT = 1.34

/** 用离屏 canvas 量每个字符在 100px 字号下的宽度（按文本缓存，缩放时只需按字号比例缩放宽度）。 */
const charUnitCache = new Map<string, number[]>()
let measureCanvas: HTMLCanvasElement | null = null

function measureCharUnits(text: string): number[] {
  const cached = charUnitCache.get(text)
  if (cached) return cached
  if (typeof document === 'undefined') return []
  if (!measureCanvas) measureCanvas = document.createElement('canvas')
  const context = measureCanvas.getContext('2d')
  if (!context) return []
  context.font = `100px ${FONT_FAMILY}`
  const units = [...text].map((char) => context.measureText(char).width)
  if (charUnitCache.size > 4000) charUnitCache.clear()
  charUnitCache.set(text, units)
  return units
}

/** 按段落框宽高计算能完整放下译文的最大字号（14px → 6.5px，步长 0.5）。 */
function fitFontSize(text: string, width: number, height: number): number {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean || width < 8 || height < 8) return 12
  const units = measureCharUnits(clean)
  if (units.length === 0) return 12
  const maxWidth = width * 0.985
  for (let size = 14; size >= 6.5 - 0.001; size -= 0.5) {
    const ratio = size / 100
    let lines = 1
    let lineWidth = 0
    for (const unit of units) {
      const charWidth = unit * ratio
      if (lineWidth > 0 && lineWidth + charWidth > maxWidth) {
        lines += 1
        lineWidth = charWidth
      } else {
        lineWidth += charWidth
      }
    }
    if (lines * size * FONT_LINE_HEIGHT <= height) return size
  }
  return 6.5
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

export default function ReaderBilingualPage({
  stateKey,
  pageNumber,
  width,
  height,
  pdf,
  annotations
}: Props) {
  const blocks = useBilingualBlocks(stateKey, pageNumber)
  const status = useBilingualStatus(stateKey)
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const [near, setNear] = useState(false)

  useEffect(() => {
    const element = wrapRef.current
    if (!element) return
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) setNear(entry.isIntersecting)
      },
      { rootMargin: '1200px 0px' }
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  /** 把原文底图画到可见画布上；译文由 DOM 文字渲染（可选中 / 复制）。 */
  const compose = useCallback(() => {
    const canvas = canvasRef.current
    const base = baseCanvasRef.current
    if (!canvas || !base) return
    const context = canvas.getContext('2d')
    if (!context) return
    if (canvas.width !== base.width || canvas.height !== base.height) {
      canvas.width = base.width
      canvas.height = base.height
    }
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.drawImage(base, 0, 0)
  }, [])

  useEffect(() => {
    if (!near || !pdf) return
    let cancelled = false
    let task: { cancel?: () => void } | null = null
    const render = async () => {
      try {
        const page = (await (pdf as unknown as { getPage: (n: number) => Promise<RenderablePage> }).getPage(
          pageNumber
        )) as RenderablePage
        if (cancelled) return
        const canvas = canvasRef.current
        if (!canvas) return
        const base = page.getViewport({ scale: 1 })
        const scale = width / Math.max(1, base.width)
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        const renderViewport = page.getViewport({ scale: scale * dpr })
        const offscreen = document.createElement('canvas')
        offscreen.width = Math.max(1, Math.round(renderViewport.width))
        offscreen.height = Math.max(1, Math.round(renderViewport.height))
        const offscreenContext = offscreen.getContext('2d')
        if (!offscreenContext) return
        const renderTask = page.render({
          canvas: offscreen,
          canvasContext: offscreenContext,
          viewport: renderViewport
        })
        task = renderTask
        await renderTask.promise
        if (cancelled) return
        baseCanvasRef.current = offscreen
        compose()
      } catch (error) {
        // 底图渲染失败时保持白底，不影响译文显示
        if ((error as { name?: string })?.name !== 'RenderingCancelledException') {
          /* ignore */
        }
      }
    }
    void render()
    return () => {
      cancelled = true
      try {
        task?.cancel?.()
      } catch {
        /* ignore */
      }
    }
  }, [near, pdf, pageNumber, width, height, compose])

  useEffect(() => {
    compose()
  }, [compose])

  return (
    <div
      ref={wrapRef}
      className="cw-reader-bilingual-page"
      data-bilingual-page={pageNumber}
      aria-label={`第 ${pageNumber} 页译文对照`}
      style={{ width: `${width}px`, height: `${height}px` }}
    >
      <canvas ref={canvasRef} className="cw-reader-bilingual-canvas" aria-hidden="true" />
      <span className="cw-reader-bilingual-tag">译文</span>
      {blocks.length === 0 ? (
        <div className="cw-reader-bilingual-empty">
          {status === 'loading' || status === 'idle' || status === undefined
            ? '正在提取段落…'
            : status === 'translating'
              ? '正在翻译…'
              : status === 'stopped'
                ? '已停止翻译'
                : '本页没有可对照的文本'}
        </div>
      ) : (
        blocks.map((block: BilingualBlock) => {
          const ready = Boolean(block.translated.trim())
          const boxWidth = Math.max(4, block.w * width)
          const boxHeight = Math.max(4, block.h * height)
          const fontSize = ready
            ? fitFontSize(block.translated, Math.max(4, boxWidth - 4), Math.max(4, boxHeight - 2))
            : 0
          return (
            <div
              key={block.id}
              className={`cw-reader-bilingual-block ${ready ? 'is-ready' : ''} ${block.error ? 'has-error' : ''}`}
              data-block-id={block.id}
              data-block-page={pageNumber}
              title={!ready && block.error ? `翻译失败：${block.error}` : undefined}
              style={{
                left: `${block.x * 100}%`,
                top: `${block.y * 100}%`,
                width: `${block.w * 100}%`,
                height: `${Math.max(block.h * 100, 0.8)}%`,
                ...(ready ? {} : { height: 'auto', minHeight: `${Math.max(block.h * 100, 0.8)}%` })
              }}
            >
              {ready ? (
                <span
                  className="cw-reader-bilingual-text"
                  style={{ fontSize: `${fontSize}px`, lineHeight: FONT_LINE_HEIGHT }}
                >
                  {block.translated}
                </span>
              ) : block.error ? (
                <span className="cw-reader-bilingual-error">翻译失败</span>
              ) : (
                <span className="cw-reader-bilingual-pending" aria-label="翻译中" />
              )}
            </div>
          )
        })
      )}
      {annotations && annotations.length > 0 && (
        <div className="cw-reader-bilingual-anno-layer" aria-hidden="true">
          {annotations.flatMap((annotation) => {
            if (annotation.kind !== 'highlight' && annotation.kind !== 'underline' && annotation.kind !== 'note') {
              return []
            }
            const overlayRects = annotation.translatedRects ?? annotation.rects
            return overlayRects.map((rect, index) => (
              <div
                key={`${annotation.id}-${index}`}
                className={`cw-reader-bilingual-anno is-${annotation.kind}`}
                style={{
                  left: `${rect.x * 100}%`,
                  top: `${rect.y * 100}%`,
                  width: `${rect.w * 100}%`,
                  height: `${rect.h * 100}%`,
                  ...(annotation.kind === 'underline'
                    ? { borderBottom: `2px solid ${annotation.color}` }
                    : {
                        background: hexToRgba(
                          annotation.color,
                          annotation.kind === 'note' ? 0.16 : 0.32
                        )
                      })
                }}
              />
            ))
          })}
        </div>
      )}
    </div>
  )
}
