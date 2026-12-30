/**
 * 阅读器 / 文献库顶部的文献标签栏（Zotero 风格）：
 * - 左侧「文献库」标签：返回文献库（阅读器内点击时收起阅读视图，但保留已打开的文献标签）；
 * - 中间是已打开的文献标签：点击切换文献、× 关闭标签；
 * - 右侧下拉按钮列出全部已打开文献，便于标签较多时快速切换或一键关闭全部。
 */
import { useEffect, useRef, useState } from 'react'

export type ReaderTabInfo = {
  key: string
  recordId: string
  attachmentId: string | null
  title: string
  fileName?: string
}

type ReaderTabBarProps = {
  tabs: ReaderTabInfo[]
  /** 当前激活的文献标签 key；文献库视图为 null */
  activeKey: string | null
  /** 当前是否停留在「文献库」标签（文献库视图下为 true，阅读器内为 false） */
  homeActive?: boolean
  /** 左侧 home 标签的文案（默认「文献库」；文章库全屏阅读页传「文章库」） */
  homeLabel?: string
  /** 菜单文案里的名词（默认「文献」；文章库全屏阅读页传「文章」） */
  noun?: string
  /** 是否显示右侧「全部已打开」下拉菜单（文章库单文档场景可关闭） */
  showMenu?: boolean
  onHome: () => void
  onSelect: (key: string) => void
  onClose: (key: string) => void
  onCloseAll?: () => void
}

function LibraryIcon() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4 5v14" />
      <path d="M8 5v14" />
      <path d="M12 5v14" />
      <path d="M15.5 5.4l4 13.2" />
    </svg>
  )
}

function PdfFileIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M7 3h7l4 4v14H7z" />
      <path d="M14 3v4h4" />
    </svg>
  )
}

function ChevronDownIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  )
}

function CloseIcon() {
  return (
    <svg
      width="11"
      height="11"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M6 6l12 12" />
      <path d="M18 6L6 18" />
    </svg>
  )
}

export default function ReaderTabBar({
  tabs,
  activeKey,
  homeActive = false,
  homeLabel = '文献库',
  noun = '文献',
  showMenu = true,
  onHome,
  onSelect,
  onClose,
  onCloseAll
}: ReaderTabBarProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const anchorRef = useRef<HTMLDivElement>(null)
  const tabsRowRef = useRef<HTMLDivElement>(null)

  // 激活标签变化时滚动到可见区域，标签较多时不会找不到当前文献。
  useEffect(() => {
    if (!activeKey) return
    const element = tabsRowRef.current?.querySelector<HTMLElement>('.cw-reader-tab-item.active')
    element?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [activeKey, tabs.length])

  // 下拉菜单：点击外部或按 Esc 关闭（捕获阶段拦截，避免 Esc 同时关闭阅读器）。
  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [menuOpen])

  return (
    <div className="cw-reader-tabbar" role="tablist" aria-label="文献标签">
      <button
        type="button"
        role="tab"
        aria-selected={homeActive}
        className={`cw-reader-tab-home ${homeActive ? 'active' : ''}`}
        title={homeLabel}
        onClick={onHome}
      >
        <span className="cw-reader-tab-icon cw-reader-tab-icon-lib">
          <LibraryIcon />
        </span>
        <span className="cw-reader-tab-label">{homeLabel}</span>
      </button>

      <div className="cw-reader-tabs" ref={tabsRowRef}>
        {tabs.map((tab) => {
          const active = tab.key === activeKey
          return (
            <div key={tab.key} className={`cw-reader-tab-item ${active ? 'active' : ''}`}>
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className="cw-reader-tab-main"
                title={tab.title}
                onClick={() => onSelect(tab.key)}
              >
                <span className="cw-reader-tab-icon">
                  <PdfFileIcon />
                </span>
                <span className="cw-reader-tab-label">{tab.title}</span>
              </button>
              <button
                type="button"
                className="cw-reader-tab-close"
                title="关闭标签"
                aria-label={`关闭 ${tab.title}`}
                onClick={() => onClose(tab.key)}
              >
                <CloseIcon />
              </button>
            </div>
          )
        })}
      </div>

      <div className="cw-reader-tabmenu-anchor" ref={anchorRef} style={showMenu ? undefined : { display: 'none' }}>
        <button
          type="button"
          className={`cw-reader-tabmenu-btn ${menuOpen ? 'open' : ''}`}
          title={`全部已打开的${noun}`}
          aria-label={`全部已打开的${noun}`}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((open) => !open)}
        >
          <ChevronDownIcon />
        </button>
        {menuOpen && (
          <div className="cw-reader-tabmenu" role="menu" aria-label={`已打开的${noun}`}>
            <div className="cw-reader-tabmenu-head">
              <span>已打开的{noun}</span>
              <span>{tabs.length}</span>
            </div>
            <div className="cw-reader-tabmenu-list">
              {tabs.map((tab) => {
                const active = tab.key === activeKey
                const showFile = !!tab.fileName && tab.fileName !== tab.title
                return (
                  <div key={tab.key} className={`cw-reader-tabmenu-item ${active ? 'active' : ''}`}>
                    <button
                      type="button"
                      role="menuitem"
                      className="cw-reader-tabmenu-pick"
                      title={tab.title}
                      onClick={() => {
                        setMenuOpen(false)
                        onSelect(tab.key)
                      }}
                    >
                      <span className="cw-reader-tab-icon">
                        <PdfFileIcon />
                      </span>
                      <span className="cw-reader-tabmenu-text">
                        <strong>{tab.title}</strong>
                        {showFile && <small>{tab.fileName}</small>}
                      </span>
                      {active && <em className="cw-reader-tabmenu-current">当前</em>}
                    </button>
                    <button
                      type="button"
                      className="cw-reader-tabmenu-close"
                      title="关闭标签"
                      aria-label={`关闭 ${tab.title}`}
                      onClick={() => onClose(tab.key)}
                    >
                      <CloseIcon />
                    </button>
                  </div>
                )
              })}
            </div>
            {onCloseAll && tabs.length > 0 && (
              <div className="cw-reader-tabmenu-foot">
                <button
                  type="button"
                  className="cw-reader-tabmenu-closeall"
                  onClick={() => {
                    setMenuOpen(false)
                    onCloseAll()
                  }}
                >
                  关闭全部{noun}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
