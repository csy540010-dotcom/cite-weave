/**
 * 截图问 AI 的两个轻量界面件：
 * - ScreenshotScissors：顶栏「截图」按钮点开后可拖动的小剪刀悬浮按钮；
 * - ScreenshotOverlay：冻结住当前窗口画面后全窗口框选，松手即裁剪为 dataURL（不落盘）。
 */
import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

export function ScissorsIcon({ size = 18 }: { size?: number }) {
  return (
    <svg
      className="cw-scissors-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="6" cy="6" r="3" />
      <circle cx="6" cy="18" r="3" />
      <line x1="20" y1="4" x2="8.12" y2="15.88" />
      <line x1="14.47" y1="14.48" x2="20" y2="20" />
      <line x1="8.12" y1="8.12" x2="12" y2="12" />
    </svg>
  )
}

export function ScreenshotScissors({
  x,
  y,
  onGrab
}: {
  x: number
  y: number
  onGrab: () => void
}) {
  const [position, setPosition] = useState({ x, y })
  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)

  useEffect(() => {
    setPosition({ x, y })
  }, [x, y])

  const onPointerDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    try {
      event.currentTarget.setPointerCapture(event.pointerId)
    } catch {
      /* 指针捕获不可用不影响拖动降级 */
    }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: position.x,
      originY: position.y,
      moved: false
    }
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    if (!drag.moved && Math.hypot(dx, dy) < 5) return
    drag.moved = true
    setPosition({
      x: Math.max(8, Math.min(window.innerWidth - 56, drag.originX + dx)),
      y: Math.max(8, Math.min(window.innerHeight - 56, drag.originY + dy))
    })
  }

  const finish = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 已释放 */
    }
    if (!drag.moved) onGrab()
  }

  return (
    <button
      type="button"
      className="cw-shot-scissors"
      data-action="screenshot-scissors"
      style={{ left: position.x, top: position.y }}
      title="点一下截取当前窗口并框选区域（按住可拖动位置）"
      aria-label="开始截图框选"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={() => {
        dragRef.current = null
      }}
    >
      <ScissorsIcon size={22} />
    </button>
  )
}

export type ShotCrop = { dataUrl: string; width: number; height: number }

type Rect = { left: number; top: number; width: number; height: number }

function normalizeRect(x0: number, y0: number, x1: number, y1: number): Rect {
  const left = Math.max(0, Math.min(window.innerWidth, Math.min(x0, x1)))
  const top = Math.max(0, Math.min(window.innerHeight, Math.min(y0, y1)))
  const right = Math.max(0, Math.min(window.innerWidth, Math.max(x0, x1)))
  const bottom = Math.max(0, Math.min(window.innerHeight, Math.max(y0, y1)))
  return { left, top, width: right - left, height: bottom - top }
}

export function ScreenshotOverlay({
  dataUrl,
  onCancel,
  onCropped
}: {
  dataUrl: string
  onCancel: () => void
  onCropped: (crop: ShotCrop) => void
}) {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement | null>(null)
  const dragRef = useRef<{ x0: number; y0: number; rect: Rect | null } | null>(null)
  const [rect, setRect] = useState<Rect | null>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [onCancel])

  const crop = (area: Rect) => {
    const img = imgRef.current
    if (!img || !img.naturalWidth || !img.naturalHeight) {
      onCancel()
      return
    }
    const bounds = img.getBoundingClientRect()
    const scaleX = img.naturalWidth / Math.max(1, bounds.width)
    const scaleY = img.naturalHeight / Math.max(1, bounds.height)
    const sx = Math.max(0, Math.min(img.naturalWidth - 1, (area.left - bounds.left) * scaleX))
    const sy = Math.max(0, Math.min(img.naturalHeight - 1, (area.top - bounds.top) * scaleY))
    const sw = Math.max(1, Math.min(img.naturalWidth - sx, area.width * scaleX))
    const sh = Math.max(1, Math.min(img.naturalHeight - sy, area.height * scaleY))
    const width = Math.max(1, Math.round(sw))
    const height = Math.max(1, Math.round(sh))
    try {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        onCancel()
        return
      }
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height)
      onCropped({ dataUrl: canvas.toDataURL('image/png'), width, height })
    } catch {
      onCancel()
    }
  }

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    try {
      rootRef.current?.setPointerCapture(event.pointerId)
    } catch {
      /* 指针捕获不可用不影响框选 */
    }
    dragRef.current = { x0: event.clientX, y0: event.clientY, rect: null }
    setRect(null)
  }

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    const next = normalizeRect(drag.x0, drag.y0, event.clientX, event.clientY)
    drag.rect = next
    setRect(next)
  }

  const finish = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    try {
      rootRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      /* 已释放 */
    }
    const area = drag.rect ?? normalizeRect(drag.x0, drag.y0, event.clientX, event.clientY)
    if (area.width < 8 || area.height < 8) {
      setRect(null)
      return
    }
    crop(area)
  }

  return (
    <div
      ref={rootRef}
      className="cw-shot-overlay"
      role="dialog"
      aria-label="截图框选"
      data-shot-overlay
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={finish}
      onPointerCancel={() => {
        dragRef.current = null
        setRect(null)
      }}
    >
      <img ref={imgRef} className="cw-shot-image" src={dataUrl} alt="当前窗口截图" draggable={false} />
      {!rect && <div className="cw-shot-dim-full" aria-hidden="true" />}
      {rect && (
        <div
          className="cw-shot-select"
          style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
        />
      )}
      {rect && (rect.width > 48 || rect.height > 48) && (
        <div
          className="cw-shot-size"
          style={{
            left: Math.max(8, Math.min(window.innerWidth - 96, rect.left)),
            top: Math.max(8, rect.top - 26)
          }}
        >
          {Math.round(rect.width)} × {Math.round(rect.height)}
        </div>
      )}
      <div className="cw-shot-hint">拖动框选要问 AI 的区域 · 松手即裁剪 · Esc 取消</div>
    </div>
  )
}
