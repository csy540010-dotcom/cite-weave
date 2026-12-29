/**
 * 排版工作室真 PDF 预览组件：
 * 复用阅读器统一的 pdfjs 实例与本地 Worker，把引擎编译出的 PDF 逐页渲染为 canvas。
 */
import { useEffect, useRef, useState, type JSX } from 'react'
import { createPdfLoadingTask } from '../reading/pdfjs'
import type { TypesetDiagnostic } from '../../../shared/typesetTypes'

type Props = {
  pdfBase64?: string
  diagnostics?: TypesetDiagnostic[]
  error?: string
  elapsedMs?: number
  rendering?: boolean
  onStats?: (pages: number) => void
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export default function PaperPdfPreview({
  pdfBase64,
  diagnostics = [],
  error,
  elapsedMs,
  rendering,
  onStats
}: Props): JSX.Element {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(720)
  const [pageCount, setPageCount] = useState(0)
  const [renderError, setRenderError] = useState('')
  const onStatsRef = useRef(onStats)
  onStatsRef.current = onStats

  useEffect(() => {
    const el = stageRef.current
    if (!el) return
    const update = (): void => {
      // 预留滚动条宽度并设阈值，避免画布出现/消失滚动条时宽度来回抖动导致反复重渲染。
      const next = Math.max(320, el.clientWidth - 36 - 18)
      setWidth((prev) => (Math.abs(next - prev) > 24 ? next : prev))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const host = stageRef.current
    if (!host) return
    host.querySelectorAll('canvas').forEach((canvas) => canvas.remove())
    setPageCount(0)
    setRenderError('')
    if (!pdfBase64) return
    let alive = true
    let task: ReturnType<typeof createPdfLoadingTask> | null = null
    const renderings: Array<{ cancel: () => void }> = []
    void (async () => {
      try {
        const bytes = base64ToBytes(pdfBase64)
        task = createPdfLoadingTask(bytes)
        const doc = await task.promise
        if (!alive) return
        setPageCount(doc.numPages)
        onStatsRef.current?.(doc.numPages)
        for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
          if (!alive) return
          const page = await doc.getPage(pageNo)
          if (!alive) return
          const base = page.getViewport({ scale: 1 })
          const scale = Math.min(1.45, width / base.width)
          const viewport = page.getViewport({ scale })
          const canvas = document.createElement('canvas')
          canvas.className = 'cw-typeset-page'
          canvas.width = Math.floor(viewport.width)
          canvas.height = Math.floor(viewport.height)
          const context = canvas.getContext('2d')
          if (!context) continue
          host.appendChild(canvas)
          const renderTask = page.render({ canvas, viewport })
          renderings.push(renderTask)
          await renderTask.promise
        }
      } catch (err) {
        if (alive) setRenderError(err instanceof Error ? err.message : String(err))
      } finally {
        if (!alive) task?.destroy()
      }
    })()
    return () => {
      alive = false
      for (const item of renderings) {
        try {
          item.cancel()
        } catch {
          /* 忽略已结束渲染 */
        }
      }
      task?.destroy()
    }
  }, [pdfBase64, width])

  const errors = diagnostics.filter((item) => item.severity === 'error')
  const warnings = diagnostics.filter((item) => item.severity === 'warning')

  return (
    <div className="cw-typeset-pdf-wrap" data-typeset-preview>
      {(error || errors.length > 0 || warnings.length > 0) && (
        <div className="cw-typeset-diagnostics" data-typeset-diagnostics>
          {error && <div className="cw-typeset-diag is-error">{error}</div>}
          {errors.slice(0, 6).map((item, index) => (
            <div className="cw-typeset-diag is-error" key={`e${index}`}>
              {item.line ? `第 ${item.line} 行：` : ''}
              {item.message}
            </div>
          ))}
          {warnings.slice(0, 3).map((item, index) => (
            <div className="cw-typeset-diag is-warning" key={`w${index}`}>
              {item.line ? `第 ${item.line} 行：` : ''}
              {item.message}
            </div>
          ))}
        </div>
      )}
      <div className="cw-typeset-preview-stage" ref={stageRef}>
        {renderError && <div className="cw-typeset-diag is-error">预览渲染失败：{renderError}</div>}
        {!pdfBase64 && !error && (
          <div className="cw-typeset-empty">
            {rendering ? '正在编译 PDF…' : '暂无预览'}
          </div>
        )}
        {pdfBase64 && !renderError && pageCount === 0 && (
          <div className="cw-typeset-empty">正在渲染页面…</div>
        )}
      </div>
      <div className="cw-typeset-pdf-status">
        {pdfBase64 && `${pageCount} 页`}
        {elapsedMs !== undefined && ` · ${(elapsedMs / 1000).toFixed(2)} 秒`}
        {rendering && ' · 正在编译…'}
      </div>
    </div>
  )
}
