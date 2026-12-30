/**
 * 通用线性小图标（与右侧栏 RailIcon 同一套描边风格）：
 * 用于把「复制 / 收藏 / 新建 / 布局 / 放大 / 编辑 / 删除 / 写入注释」等操作做成图形按钮。
 */
import type { ReactElement } from 'react'

export type UiIconName =
  | 'copy'
  | 'check'
  | 'highlight-plus'
  | 'bookmark'
  | 'plus'
  | 'x'
  | 'edit'
  | 'layout'
  | 'expand'
  | 'fit'
  | 'reset'
  | 'note-plus'
  | 'chat'
  | 'text'
  | 'area'
  | 'columns'
  | 'scissors'

export function UiIcon({
  name,
  size = 15
}: {
  name: UiIconName
  size?: number
}): ReactElement {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  if (name === 'copy') {
    return (
      <svg {...common}>
        <rect x="9" y="9" width="11" height="11" rx="2" />
        <path d="M5 15V6a2 2 0 0 1 2-2h9" />
      </svg>
    )
  }
  if (name === 'check') {
    return (
      <svg {...common}>
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    )
  }
  if (name === 'highlight-plus') {
    return (
      <svg {...common}>
        <path d="M4 20h5l9.5-9.5a2.1 2.1 0 0 0-3-3L6 17v3z" />
        <path d="M13.5 8.5l2 2" />
        <path d="M19 15v6" />
        <path d="M16 18h6" />
      </svg>
    )
  }
  if (name === 'bookmark') {
    return (
      <svg {...common}>
        <path d="M6 4.5h12a1 1 0 0 1 1 1V20l-7-4-7 4V5.5a1 1 0 0 1 1-1z" />
      </svg>
    )
  }
  if (name === 'plus') {
    return (
      <svg {...common}>
        <path d="M12 5v14" />
        <path d="M5 12h14" />
      </svg>
    )
  }
  if (name === 'x') {
    return (
      <svg {...common}>
        <path d="M6 6l12 12" />
        <path d="M18 6L6 18" />
      </svg>
    )
  }
  if (name === 'edit') {
    return (
      <svg {...common}>
        <path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17v3z" />
        <path d="M14.5 7.5l2 2" />
      </svg>
    )
  }
  if (name === 'layout') {
    return (
      <svg {...common}>
        <rect x="3.5" y="4.5" width="6" height="5" rx="1.2" />
        <rect x="14.5" y="4.5" width="6" height="5" rx="1.2" />
        <rect x="14.5" y="14.5" width="6" height="5" rx="1.2" />
        <path d="M9.5 7h5" />
        <path d="M17.5 9.5v5" />
      </svg>
    )
  }
  if (name === 'expand') {
    return (
      <svg {...common}>
        <path d="M9 4H4v5" />
        <path d="M4 4l6 6" />
        <path d="M15 20h5v-5" />
        <path d="M20 20l-6-6" />
      </svg>
    )
  }
  if (name === 'fit') {
    return (
      <svg {...common}>
        <path d="M4 9V5a1 1 0 0 1 1-1h4" />
        <path d="M15 4h4a1 1 0 0 1 1 1v4" />
        <path d="M20 15v4a1 1 0 0 1-1 1h-4" />
        <path d="M9 20H5a1 1 0 0 1-1-1v-4" />
      </svg>
    )
  }
  if (name === 'reset') {
    return (
      <svg {...common}>
        <path d="M4 12a8 8 0 1 0 2.6-5.9" />
        <path d="M4 5v5h5" />
      </svg>
    )
  }
  if (name === 'note-plus') {
    return (
      <svg {...common}>
        <path d="M5 4h9l4 4v12H5z" />
        <path d="M14 4v4h4" />
        <path d="M8.5 13h5" />
        <path d="M11 10.5v5" />
      </svg>
    )
  }
  if (name === 'text') {
    return (
      <svg {...common}>
        <path d="M5 6.5h14" />
        <path d="M12 6.5v12" />
        <path d="M9 18.5h6" />
      </svg>
    )
  }
  if (name === 'area') {
    return (
      <svg {...common}>
        <path d="M6 3.5v13a1 1 0 0 0 1 1h13" />
        <path d="M3.5 6h13a1 1 0 0 1 1 1v13" />
      </svg>
    )
  }
  if (name === 'columns') {
    return (
      <svg {...common}>
        <rect x="4" y="5" width="16" height="14" rx="2" />
        <path d="M12 5v14" />
      </svg>
    )
  }
  if (name === 'scissors') {
    return (
      <svg {...common}>
        <circle cx="6.5" cy="7" r="2.3" />
        <circle cx="6.5" cy="17" r="2.3" />
        <path d="M8.6 8.2L20 14" />
        <path d="M8.6 15.8L20 10" />
      </svg>
    )
  }
  if (name === 'chat') {
    return (
      <svg {...common}>
        <path d="M4 5.5h16v10H9l-5 4z" />
        <path d="M8 9.5h8" />
        <path d="M8 12.5h5" />
      </svg>
    )
  }
  return <svg {...common} />
}
