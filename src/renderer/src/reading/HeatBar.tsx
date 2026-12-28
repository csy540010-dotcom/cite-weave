import { useEffect, useMemo, useRef, useState } from 'react'
import {
  HEAT_COLORS,
  buildHeatView,
  formatDurationShort,
  type HeatColorName,
  type ReadingStats
} from './readingStats'

type HeatBarProps = {
  stats: ReadingStats | undefined
  onColorChange: (color: HeatColorName) => void
}

export default function HeatBar({ stats, onColorChange }: HeatBarProps) {
  const [pickerOpen, setPickerOpen] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const pageCount = stats?.pageCount ?? Math.max(1, ...(stats?.pagesVisited ?? [1]))
  const view = useMemo(() => buildHeatView(stats, pageCount), [stats, pageCount])

  useEffect(() => {
    if (!pickerOpen) return
    const close = (event: globalThis.MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) setPickerOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [pickerOpen])

  const current = stats?.heatColor ?? 'blue'

  return (
    <div className="heat-bar-wrapper" ref={wrapperRef}>
      <div
        className="heat-bar"
        role="button"
        tabIndex={0}
        aria-label="阅读热度图，点击更换颜色"
        title="阅读热度图：点击更换颜色"
        onClick={(event) => {
          event.stopPropagation()
          setPickerOpen((value) => !value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            event.stopPropagation()
            setPickerOpen((value) => !value)
          }
        }}
      >
        {view.map((segment, index) => (
          <span
            key={segment.key}
            className="heat-segment"
            style={{ flexGrow: segment.weight, background: segment.color }}
            onMouseEnter={(event) => {
              event.stopPropagation()
              setHovered(index)
            }}
            onMouseLeave={() => setHovered(null)}
          />
        ))}
      </div>

      {hovered !== null && view[hovered] && (
        <div className="heat-tooltip">
          <strong>{view[hovered].label}</strong>
          <span>累计停留：{formatDurationShort(view[hovered].seconds)}</span>
          <span>阅读次数：{view[hovered].visits}</span>
          {view[hovered].intensity <= 0 && <span>尚未访问</span>}
        </div>
      )}

      {pickerOpen && (
        <div className="heat-picker" onClick={(event) => event.stopPropagation()}>
          <div className="heat-picker-title">热度图颜色</div>
          <div className="heat-picker-colors">
            {HEAT_COLORS.map((color) => (
              <button
                key={color.name}
                type="button"
                className={`heat-picker-swatch ${current === color.name ? 'selected' : ''}`}
                title={color.label}
                style={{
                  background: color.sat === 0
                    ? 'hsl(0, 0%, 45%)'
                    : `hsl(${color.hue}, ${color.sat}%, 52%)`
                }}
                onClick={(event) => {
                  event.stopPropagation()
                  onColorChange(color.name)
                  setPickerOpen(false)
                }}
              >
                <span>{color.label}</span>
              </button>
            ))}
          </div>
          <div className="heat-picker-note">仅改变颜色，不改变阅读时间数据</div>
        </div>
      )}
    </div>
  )
}
