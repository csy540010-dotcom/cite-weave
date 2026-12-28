/**
 * 批注自定义颜色（色轮）：
 * - 圆形彩虹按钮，点击展开色相-饱和度色轮 + 明度滑杆 + 十六进制输入；
 * - 拖动色轮或滑杆松手 / 点击色轮即回调 onPick(hex)，面板保持在当前弹框内不遮挡正文。
 */
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent
} from 'react'

type AnnotationColorWheelProps = {
  color: string
  onPick: (hex: string) => void
  /** 弹窗相对按钮的对齐方式：right 表示右边缘对齐（向左展开），left 表示左边缘对齐（向右展开） */
  placement?: 'left' | 'right'
  title?: string
}

const HEX_RE = /^#[0-9a-f]{6}$/i

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizeHex(input: string): string {
  const raw = (input || '').trim()
  if (HEX_RE.test(raw)) return raw.toLowerCase()
  if (/^#[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toLowerCase()
  }
  return ''
}

function hslToHex(hue: number, saturation: number, lightness: number): string {
  const h = ((hue % 360) + 360) % 360
  const s = clamp(saturation, 0, 100) / 100
  const l = clamp(lightness, 0, 100) / 100
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  const toByte = (value: number) =>
    Math.round(clamp(value + m, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0')
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`
}

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  const raw = normalizeHex(hex) || '#ffd400'
  const value = parseInt(raw.slice(1), 16)
  const r = ((value >> 16) & 255) / 255
  const g = ((value >> 8) & 255) / 255
  const b = (value & 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  const delta = max - min
  if (delta === 0) return { h: 0, s: 0, l: Math.round(l * 100) }
  const s = delta / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === r) h = ((g - b) / delta) % 6
  else if (max === g) h = (b - r) / delta + 2
  else h = (r - g) / delta + 4
  h = (h * 60 + 360) % 360
  return { h, s: Math.round(s * 100), l: Math.round(l * 100) }
}

export default function AnnotationColorWheel({
  color,
  onPick,
  placement = 'right',
  title = '更多颜色（色轮）'
}: AnnotationColorWheelProps) {
  const [open, setOpen] = useState(false)
  const [hue, setHue] = useState(50)
  const [sat, setSat] = useState(100)
  const [light, setLight] = useState(50)
  const [hexInput, setHexInput] = useState(color)
  const [dragging, setDragging] = useState(false)
  /** 展开后下方空间不足、上方更宽裕时翻到按钮上方显示（靠近视口底部的划词浮条用）。 */
  const [flipUp, setFlipUp] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const discRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    if (!open) {
      setFlipUp(false)
      return
    }
    const root = rootRef.current
    const pop = popRef.current
    if (!root || !pop) return
    const rootRect = root.getBoundingClientRect()
    const popHeight = pop.offsetHeight
    const spaceBelow = window.innerHeight - rootRect.bottom - 8
    const spaceAbove = rootRect.top - 8
    setFlipUp(popHeight > spaceBelow && spaceAbove > spaceBelow)
  }, [open])

  useEffect(() => {
    if (!open) return
    const hsl = hexToHsl(color)
    setHue(hsl.h)
    setSat(hsl.s)
    setLight(hsl.l)
    setHexInput(normalizeHex(color) || color)
  }, [open, color])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const root = rootRef.current
      if (!root) return
      if (_targetInside(root, event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [open])

  const currentHex = hslToHex(hue, sat, light)
  const previewHex = normalizeHex(hexInput) || currentHex

  const applyHsl = (nextHue: number, nextSat: number, nextLight: number, emit: boolean) => {
    const hex = hslToHex(nextHue, nextSat, nextLight)
    setHexInput(hex)
    if (emit) onPick(hex)
    return hex
  }

  const readWheel = (event: ReactPointerEvent<HTMLDivElement>): { hue: number; sat: number } | null => {
    const disc = discRef.current
    if (!disc) return null
    const rect = disc.getBoundingClientRect()
    const radius = Math.min(rect.width, rect.height) / 2
    if (radius <= 0) return null
    const dx = event.clientX - (rect.left + rect.width / 2)
    const dy = event.clientY - (rect.top + rect.height / 2)
    const distance = Math.min(1, Math.hypot(dx, dy) / radius)
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI
    return { hue: (angle + 90 + 360) % 360, sat: distance * 100 }
  }

  const handleWheelDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const sample = readWheel(event)
    if (!sample) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
    setHue(sample.hue)
    setSat(sample.sat)
    setHexInput(hslToHex(sample.hue, sample.sat, light))
  }

  const handleWheelMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    const sample = readWheel(event)
    if (!sample) return
    setHue(sample.hue)
    setSat(sample.sat)
    setHexInput(hslToHex(sample.hue, sample.sat, light))
  }

  const handleWheelUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setDragging(false)
    try {
      event.currentTarget.releasePointerCapture(event.pointerId)
    } catch {
      /* 指针捕获可能已被系统释放 */
    }
    const sample = readWheel(event)
    if (!sample) return
    setHue(sample.hue)
    setSat(sample.sat)
    applyHsl(sample.hue, sample.sat, light, true)
  }

  const handleHexChange = (value: string) => {
    setHexInput(value)
    const normalized = normalizeHex(value)
    if (!normalized) return
    const hsl = hexToHsl(normalized)
    setHue(hsl.h)
    setSat(hsl.s)
    setLight(hsl.l)
    onPick(normalized)
  }

  const commitHex = () => {
    const normalized = normalizeHex(hexInput)
    if (!normalized) {
      setHexInput(currentHex)
      return
    }
    const hsl = hexToHsl(normalized)
    setHue(hsl.h)
    setSat(hsl.s)
    setLight(hsl.l)
    setHexInput(normalized)
    onPick(normalized)
  }

  const handleHexKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      commitHex()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
    }
  }

  const thumbLeft = 50 + Math.cos(((hue - 90) * Math.PI) / 180) * (sat / 100) * 50
  const thumbTop = 50 + Math.sin(((hue - 90) * Math.PI) / 180) * (sat / 100) * 50
  const hueColor = hslToHex(hue, 100, 50)

  return (
    <div className="cw-color-wheel" ref={rootRef}>
      <button
        type="button"
        className={`cw-color-wheel-btn ${open ? 'active' : ''}`}
        title={title}
        aria-label={title}
        aria-expanded={open}
        onMouseDown={(event) => event.preventDefault()}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOpen((previous) => !previous)
        }}
      />
      {open && (
        <div
          ref={popRef}
          className={`cw-color-wheel-pop ${placement === 'left' ? 'align-left' : 'align-right'} ${flipUp ? 'is-above' : ''}`}
          role="dialog"
          aria-label="自定义批注颜色"
          onMouseDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="cw-color-wheel-title">
            <span>自定义颜色</span>
            <span className="cw-color-wheel-preview" style={{ background: previewHex }} />
          </div>
          <div
            ref={discRef}
            className="cw-color-wheel-disc"
            onPointerDown={handleWheelDown}
            onPointerMove={handleWheelMove}
            onPointerUp={handleWheelUp}
            onPointerCancel={handleWheelUp}
          >
            <span
              className="cw-color-wheel-thumb"
              style={{ left: `${thumbLeft}%`, top: `${thumbTop}%`, background: previewHex }}
            />
          </div>
          <label className="cw-color-wheel-light">
            <span>明度</span>
            <input
              type="range"
              min={15}
              max={90}
              value={Math.round(clamp(light, 15, 90))}
              style={{
                background: `linear-gradient(90deg, #000, ${hueColor}, #fff)`
              }}
              onChange={(event) => {
                const nextLight = Number(event.target.value)
                setLight(nextLight)
                applyHsl(hue, sat, nextLight, true)
              }}
            />
          </label>
          <div className="cw-color-wheel-hexrow">
            <span>HEX</span>
            <input
              className="cw-color-wheel-hex"
              value={hexInput}
              spellCheck={false}
              maxLength={7}
              aria-label="十六进制颜色"
              onChange={(event) => handleHexChange(event.target.value)}
              onBlur={commitHex}
              onKeyDown={handleHexKeyDown}
            />
          </div>
        </div>
      )}
    </div>
  )
}

function _targetInside(root: HTMLElement, target: EventTarget | null): boolean {
  return target instanceof Node && root.contains(target)
}
