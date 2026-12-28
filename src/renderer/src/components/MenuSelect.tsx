/**
 * 应用内统一下拉选择器：替代原生 <select>（原生弹层跟随系统主题，会出现系统蓝高亮、灰框和系统字体，和界面割裂）。
 * 触发器可放在任意容器里；弹层用 portal 挂到 body（position: fixed），不会被父级 overflow 裁剪，
 * 打开时按视口自动左右避让、下方放不开就向上翻。支持分组标题、右侧计数、键盘导航。
 */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './menuSelect.css'

export type MenuSelectOption = {
  value: string
  label: string
  /** 分组标题：连续相同 group 的选项归到一个小标题下。 */
  group?: string
  /** 右侧计数（可选）。 */
  count?: number
  disabled?: boolean
}

type MenuSelectProps = {
  value: string
  options: MenuSelectOption[]
  onChange: (value: string) => void
  ariaLabel: string
  title?: string
  className?: string
  disabled?: boolean
  /** 弹层最小宽度（默认不小于触发器宽度）。 */
  menuMinWidth?: number
  /** 触发器内左侧的小图标（可选）。 */
  leading?: ReactNode
}

export default function MenuSelect({
  value,
  options,
  onChange,
  ariaLabel,
  title,
  className = '',
  disabled = false,
  menuMinWidth,
  leading
}: MenuSelectProps) {
  const [open, setOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number } | null>(null)
  const rootRef = useRef<HTMLSpanElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const listId = useId()
  const selectedIndex = options.findIndex((opt) => opt.value === value)
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null

  const close = (restoreFocus = false) => {
    setOpen(false)
    setActiveIndex(-1)
    setPos(null)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const openMenu = () => {
    if (disabled) return
    setOpen(true)
    const start = options.findIndex((opt) => opt.value === value && !opt.disabled)
    setActiveIndex(start >= 0 ? start : options.findIndex((opt) => !opt.disabled))
  }

  // 点击外部关闭（弹层在 portal 里，需同时判断触发器与弹层）。
  useEffect(() => {
    if (!open) return
    const onDown = (event: globalThis.MouseEvent) => {
      const target = event.target as Node
      if (rootRef.current?.contains(target) || menuRef.current?.contains(target)) return
      close(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  // 定位：首帧先量弹层实际尺寸，再按视口避让；resize 重算，页面滚动直接收起避免悬空。
  useLayoutEffect(() => {
    if (!open) return
    const compute = () => {
      const trigger = triggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      const rect = trigger.getBoundingClientRect()
      const menuWidth = menu.offsetWidth
      const menuHeight = menu.offsetHeight
      let left = rect.left
      if (left + menuWidth > window.innerWidth - 8) left = Math.max(8, window.innerWidth - 8 - menuWidth)
      let top = rect.bottom + 5
      if (top + menuHeight > window.innerHeight - 8 && rect.top - 5 - menuHeight >= 8) {
        top = rect.top - 5 - menuHeight
      }
      setPos({ left: Math.round(left), top: Math.round(top), minWidth: Math.round(rect.width) })
    }
    compute()
    const onScroll = () => close(false)
    window.addEventListener('resize', compute)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', compute)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open])

  const moveActive = (step: 1 | -1) => {
    const selectable = options.map((opt, i) => (opt.disabled ? -1 : i)).filter((i) => i >= 0)
    if (selectable.length === 0) return
    const current = selectable.indexOf(activeIndex)
    const next = current < 0
      ? (step > 0 ? 0 : selectable.length - 1)
      : (current + step + selectable.length) % selectable.length
    setActiveIndex(selectable[next])
  }

  const commit = (index: number) => {
    const opt = options[index]
    if (!opt || opt.disabled) return
    if (opt.value !== value) onChange(opt.value)
    close(true)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    if (event.key === 'Escape') {
      if (open) {
        event.preventDefault()
        event.stopPropagation()
        close(true)
      }
      return
    }
    if (!open) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        openMenu()
      }
      return
    }
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault()
        moveActive(1)
        break
      case 'ArrowUp':
        event.preventDefault()
        moveActive(-1)
        break
      case 'Home':
        event.preventDefault()
        setActiveIndex(options.findIndex((opt) => !opt.disabled))
        break
      case 'End': {
        event.preventDefault()
        for (let i = options.length - 1; i >= 0; i -= 1) {
          if (!options[i].disabled) { setActiveIndex(i); break }
        }
        break
      }
      case 'Enter':
      case ' ':
        event.preventDefault()
        if (activeIndex >= 0) commit(activeIndex)
        else close(true)
        break
      case 'Tab':
        close(false)
        break
      default:
        break
    }
  }

  const menu = open ? createPortal(
    <div
      ref={menuRef}
      id={listId}
      className="msel-menu"
      role="listbox"
      aria-label={ariaLabel}
      style={{
        left: pos?.left ?? 0,
        top: pos?.top ?? 0,
        minWidth: Math.max(pos?.minWidth ?? 0, menuMinWidth ?? 0),
        visibility: pos ? 'visible' : 'hidden'
      }}
    >
      {options.map((opt, index) => {
        const showGroup = Boolean(opt.group) && opt.group !== options[index - 1]?.group
        const isSelected = opt.value === value
        return (
          <div key={opt.value} className="msel-item-wrap" role="presentation">
            {showGroup && <div className="msel-group" role="presentation">{opt.group}</div>}
            <button
              id={`${listId}-opt-${index}`}
              type="button"
              role="option"
              aria-selected={isSelected}
              disabled={opt.disabled}
              className={`msel-option ${index === activeIndex ? 'is-active' : ''}`}
              onMouseEnter={() => { if (!opt.disabled) setActiveIndex(index) }}
              onClick={() => commit(index)}
            >
              <span className="msel-option-label">{opt.label}</span>
              {typeof opt.count === 'number' && <span className="msel-count">{opt.count}</span>}
              <svg
                className={`msel-check ${isSelected ? '' : 'is-empty'}`}
                viewBox="0 0 12 10"
                aria-hidden="true"
              >
                <path d="M1.5 5.4 4.4 8.2 10.4 1.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        )
      })}
    </div>,
    document.body
  ) : null

  return (
    <span
      className={`msel ${open ? 'is-open' : ''} ${disabled ? 'is-disabled' : ''} ${className}`}
      ref={rootRef}
      onKeyDown={onKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        className="msel-trigger"
        disabled={disabled}
        title={title || ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={ariaLabel}
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined}
        onClick={() => (open ? close(false) : openMenu())}
      >
        {leading}
        <span className="msel-value">{selected?.label ?? ''}</span>
        <svg className="msel-caret" viewBox="0 0 10 6" aria-hidden="true"><path d="M0 0h10L5 6z" fill="currentColor" /></svg>
      </button>
      {menu}
    </span>
  )
}
