import { useEffect, useRef, useState } from 'react'
import type { BuiltinCapability, PluginSettingValues } from '../../../shared/pluginTypes'

export type RightTool = 'detail' | 'browser' | 'download' | 'launcher' | 'linkImport' | 'linkReader' | 'ai'

export type BrowserCategory = '常用' | 'AI' | '学术' | '医学' | '化学' | '生物' | '中文' | '工具'
export type Entry = { url: string; title: string; visitedAt?: string; category?: string }
export type BrowserData = { favorites: Entry[]; history: Entry[]; recommended: Entry[]; seedVersion?: number }
const EMPTY_DATA: BrowserData = { favorites: [], history: [], recommended: [] }
const CATEGORY_ORDER: BrowserCategory[] = ['常用', 'AI', '学术', '医学', '化学', '生物', '中文', '工具']
const ALL_CATEGORY = '全部'
const OTHER_CATEGORY = '其他'

export function RailIcon({
  name
}: {
  name:
    | 'info'
    | 'browser'
    | 'menu'
    | 'plugin'
    | 'download'
    | 'linkImport'
    | 'linkReader'
    | 'launcher'
    | 'ai'
    | 'outline'
    | 'thumbnails'
    | 'notes'
    | 'annotations'
    | 'terms'
    | 'quicknotes'
}) {
  const common = {
    width: 20,
    height: 20,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }
  if (name === 'info') {
    return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></svg>
  }
  if (name === 'browser') {
    return <svg {...common}><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z" /></svg>
  }
  if (name === 'menu') {
    return <svg {...common} strokeWidth={2.2}><path d="M4 7h16" /><path d="M4 12h16" /><path d="M4 17h16" /></svg>
  }
  if (name === 'plugin') {
    return <svg {...common}><path d="M10 4h4v3h3a2 2 0 0 1 2 2v3h-3v4h3v3a2 2 0 0 1-2 2h-3v-3h-4v3H7a2 2 0 0 1-2-2v-3H3v-4h2V9a2 2 0 0 1 2-2h3z" /></svg>
  }
  if (name === 'linkImport') {
    // 标准链条图标，表达「处理网页链接」，与插件拼图块区分开。
    return (
      <svg {...common}>
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
    )
  }
  if (name === 'linkReader') {
    // 链接解读：一页带星芒的文档，表达「读取链接内容并由 AI 总结」。
    return (
      <svg {...common}>
        <path d="M4 3.5h9l4 4V20a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z" />
        <path d="M13 3.5V8h4" />
        <path d="M7 11.5h6" />
        <path d="M7 15h4" />
        <path d="M18.2 11.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (name === 'launcher') {
    return (
      <svg {...common}>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8" />
        <path d="M12 16v4" />
      </svg>
    )
  }
  if (name === 'ai') {
    return (
      <svg {...common}>
        <path d="M11 3.5l1.7 4.4 4.4 1.7-4.4 1.7L11 15.7 9.3 11.3 4.9 9.6l4.4-1.7z" />
        <path d="M18 14.5l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9z" />
      </svg>
    )
  }
  if (name === 'outline') {
    // 目录：带层级的章节目录（圆点 + 缩进子项），表示按章节跳转。
    return (
      <svg {...common}>
        <path d="M9 6h11" />
        <path d="M9 12h9" />
        <path d="M12.5 18h7.5" />
        <circle cx="5" cy="6" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="5" cy="12" r="1.2" fill="currentColor" stroke="none" />
        <circle cx="8.5" cy="18" r="1.2" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (name === 'thumbnails') {
    // 缩略图：竖版页面网格，区别于应用/九宫格。
    return (
      <svg {...common}>
        <rect x="4" y="2.6" width="6.2" height="8.4" rx="1.3" />
        <rect x="13.8" y="2.6" width="6.2" height="8.4" rx="1.3" />
        <rect x="4" y="12.8" width="6.2" height="8.4" rx="1.3" />
        <rect x="13.8" y="12.8" width="6.2" height="8.4" rx="1.3" />
      </svg>
    )
  }
  if (name === 'notes') {
    // 思维导图：左侧一个中心节点向右分出三个分支节点，一眼看出是导图。
    return (
      <svg {...common}>
        <circle cx="4.4" cy="12" r="2.3" />
        <circle cx="19.2" cy="5.2" r="2.1" />
        <circle cx="19.2" cy="12" r="2.1" />
        <circle cx="19.2" cy="18.8" r="2.1" />
        <path d="M6.7 11.2c2.6-.6 2.9-6 10.3-6" />
        <path d="M6.7 12h10.4" />
        <path d="M6.7 12.8c2.6.6 2.9 6 10.3 6" />
      </svg>
    )
  }
  if (name === 'quicknotes') {
    // 随记：便签纸 + 铅笔，表达随手记下想法。
    return (
      <svg {...common}>
        <path d="M5 4.5h9l4 4v11H5z" />
        <path d="M14 4.5V9h4" />
        <path d="M8 12.5h6" />
        <path d="M8 16h4" />
      </svg>
    )
  }
  if (name === 'terms') {
    // 术语集：摊开的双语词典（A / 文），表示原文术语与规范译名。
    return (
      <svg {...common}>
        <path d="M12 6.4C10.1 4.9 7 4.3 3.8 4.6v13.1c3.2-.3 6.3.3 8.2 1.8 1.9-1.5 5-2.1 8.2-1.8V4.6C17 4.3 13.9 4.9 12 6.4z" />
        <path d="M12 6.4v13.1" />
        <text
          x="5.9"
          y="14.3"
          fontSize="6.2"
          fontWeight="700"
          fill="currentColor"
          stroke="none"
          fontFamily="Arial, Helvetica, sans-serif"
        >
          A
        </text>
        <text
          x="14.1"
          y="14.3"
          fontSize="6.2"
          fontWeight="700"
          fill="currentColor"
          stroke="none"
          fontFamily="'Microsoft YaHei', 'PingFang SC', sans-serif"
        >
          文
        </text>
      </svg>
    )
  }
  if (name === 'annotations') {
    // 批注：带文字的批注气泡（评论/高亮说明），替代容易被看成编辑或橡皮的铅笔。
    return (
      <svg {...common}>
        <path d="M4.6 4.8h14.8A1.6 1.6 0 0 1 21 6.4v8.8a1.6 1.6 0 0 1-1.6 1.6H10.8L6.2 20v-3.2H4.6A1.6 1.6 0 0 1 3 15.2V6.4a1.6 1.6 0 0 1 1.6-1.6z" />
        <path d="M7.2 8.7h9.6" />
        <path d="M7.2 12.2h6" />
      </svg>
    )
  }
  return <svg {...common}><path d="M12 3v12" /><path d="M7 10l5 5 5-5" /><path d="M5 21h14" /></svg>
}

function EntryList({
  title,
  entries,
  onOpen,
  onRemove,
  onClear,
  showDate
}: {
  title: string
  entries: Entry[]
  onOpen: (url: string) => void
  onRemove?: (url: string) => void
  onClear?: () => void
  showDate?: boolean
}) {
  return (
    <section className="cw-rail-menu-section">
      <div className="cw-rail-menu-section-head">
        <strong>{title}</strong>
        {onClear && entries.length > 0 && <button type="button" onClick={onClear}>清空</button>}
      </div>
      {entries.length === 0 ? (
        <div className="cw-rail-menu-empty">暂无</div>
      ) : (
        entries.map((entry) => (
          <div className="cw-rail-menu-entry" key={entry.url}>
            <button type="button" className="cw-rail-menu-open" onClick={() => onOpen(entry.url)} title={entry.url}>
              <span>{entry.title || entry.url}</span>
              {showDate && entry.visitedAt && <small>{new Date(entry.visitedAt).toLocaleDateString()}</small>}
            </button>
            {onRemove && (
              <button type="button" className="cw-rail-menu-remove" title="移除" onClick={() => onRemove(entry.url)}>×</button>
            )}
          </div>
        ))
      )}
    </section>
  )
}

function RecommendedSection({
  entries,
  onOpen,
  onRemove
}: {
  entries: Entry[]
  onOpen: (url: string) => void
  onRemove?: (url: string) => void
}) {
  const [filterOpen, setFilterOpen] = useState(false)
  const [activeCategory, setActiveCategory] = useState<string>(ALL_CATEGORY)

  const presentCategories = CATEGORY_ORDER.filter((category) =>
    entries.some((entry) => entry.category === category)
  )
  const hasUncategorized = entries.some((entry) => !entry.category)
  const availableFilters: string[] = [
    ALL_CATEGORY,
    ...presentCategories,
    ...(hasUncategorized ? [OTHER_CATEGORY] : [])
  ]
  const effectiveCategory = availableFilters.includes(activeCategory) ? activeCategory : ALL_CATEGORY
  const filteredEntries = entries.filter((entry) => {
    if (effectiveCategory === ALL_CATEGORY) return true
    if (effectiveCategory === OTHER_CATEGORY) return !entry.category
    return entry.category === effectiveCategory
  })

  return (
    <section className="cw-rail-menu-section">
      <div className="cw-rail-menu-section-head cw-rail-recommend-head">
        <strong>
          推荐网页
          {effectiveCategory !== ALL_CATEGORY && (
            <span className="cw-rail-filter-current">{effectiveCategory}</span>
          )}
        </strong>
        <button
          type="button"
          className={`cw-rail-filter-btn ${filterOpen ? 'open' : ''} ${effectiveCategory !== ALL_CATEGORY ? 'filtered' : ''}`}
          title="筛选推荐分类"
          aria-label="筛选推荐分类"
          aria-expanded={filterOpen}
          aria-pressed={effectiveCategory !== ALL_CATEGORY}
          onClick={() => setFilterOpen((open) => !open)}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M3 5h18l-7 8v5l-4 2v-7L3 5z" />
          </svg>
        </button>
      </div>
      {filterOpen && (
        <div className="cw-rail-filter-chips" role="group" aria-label="推荐网页分类">
          {availableFilters.map((category) => (
            <button
              key={category}
              type="button"
              className={`cw-rail-filter-chip ${effectiveCategory === category ? 'active' : ''}`}
              aria-pressed={effectiveCategory === category}
              onClick={() => setActiveCategory(category)}
            >
              {category}
            </button>
          ))}
        </div>
      )}
      {filteredEntries.length === 0 ? (
        <div className="cw-rail-menu-empty">暂无</div>
      ) : (
        <div className="cw-rail-scroll-list">
          {filteredEntries.map((entry) => (
            <div className="cw-rail-menu-entry" key={entry.url}>
              <button type="button" className="cw-rail-menu-open" onClick={() => onOpen(entry.url)} title={entry.url}>
                <span>{entry.title || entry.url}</span>
                {entry.category && effectiveCategory === ALL_CATEGORY && (
                  <small className="cw-rail-entry-tag">{entry.category}</small>
                )}
              </button>
              {onRemove && (
                <button
                  type="button"
                  className="cw-rail-menu-remove"
                  title="移除"
                  onClick={() => onRemove(entry.url)}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

export type BrowserPluginId = 'builtin.literature-clipper' | 'builtin.article-clipper'

type BrowserPluginMenuProps = {
  plugins: BuiltinCapability[]
  localValues: Record<string, PluginSettingValues>
  onTogglePlugin: (capability: BuiltinCapability) => void | Promise<void>
  onLocalValueChange: (id: string, key: string, value: string | boolean | number) => void
  onCommitNumber: (capability: BuiltinCapability, key: string, value: number) => void | Promise<void>
  onSaveBoolean: (capability: BuiltinCapability, key: string, value: boolean) => void | Promise<void>
  onCapturePlugin: (id: BrowserPluginId) => void
  captureBusy: boolean
  canCapture: boolean
}

function BrowserPluginMenu({
  plugins,
  localValues,
  onTogglePlugin,
  onLocalValueChange,
  onCommitNumber,
  onSaveBoolean,
  onCapturePlugin,
  captureBusy,
  canCapture
}: BrowserPluginMenuProps) {
  if (plugins.length === 0) {
    return <div className="cw-rail-menu-empty">正在读取内置浏览器插件…</div>
  }
  return (
    <>
      {plugins.map((capability) => {
        const values = localValues[capability.id] ?? capability.values
        const isLiterature = capability.id === 'builtin.literature-clipper'
        const isArticle = capability.id === 'builtin.article-clipper'
        const captureLabel = isLiterature ? '抓取当前文献' : '抓取当前文章'
        const disabledReason = !capability.enabled
          ? '插件已禁用，请先启用'
          : !canCapture
            ? '请先打开要抓取的 http(s) 页面'
            : captureBusy
              ? '正在抓取当前页面…'
              : isLiterature
                ? '抓取当前文献题录（含可下载的 PDF 与元数据补全）'
                : '抓取当前文章/帖子正文、全部图片并调用 AI 总结（保存到笔记库）'
        return (
          <div className="cw-browser-plugin-card" key={capability.id} data-plugin-id={capability.id}>
            <div className="cw-browser-plugin-head">
              <strong>{capability.name}</strong>
              <button
                type="button"
                className={`cw-browser-plugin-toggle ${capability.enabled ? 'on' : ''}`}
                role="switch"
                aria-checked={capability.enabled}
                title={capability.enabled ? '点击禁用插件' : '点击启用插件'}
                onClick={() => { void onTogglePlugin(capability) }}
              >
                {capability.enabled ? '已启用' : '已禁用'}
              </button>
            </div>
            <p className="cw-browser-plugin-desc">{capability.description}</p>
            {capability.settings.map((setting) => {
              const value = values[setting.key]
              if (setting.type === 'boolean') {
                return (
                  <label className="cw-browser-plugin-setting" key={setting.key} title={setting.description || setting.label}>
                    <span>{setting.label}</span>
                    <input
                      type="checkbox"
                      checked={value !== false}
                      onChange={(event) => { void onSaveBoolean(capability, setting.key, event.target.checked) }}
                    />
                  </label>
                )
              }
              if (setting.type === 'number') {
                const numeric = typeof value === 'number' && Number.isFinite(value) ? value : Number(setting.default ?? 0)
                const min = setting.key === 'maxImages' ? 1 : 0
                const max = setting.key === 'maxImages' ? 60 : undefined
                return (
                  <label className="cw-browser-plugin-setting" key={setting.key} title={setting.description || setting.label}>
                    <span>{setting.label}</span>
                    <input
                      type="number"
                      min={min}
                      max={max}
                      value={numeric}
                      onChange={(event) => {
                        const parsed = Number(event.target.value)
                        onLocalValueChange(capability.id, setting.key, Number.isFinite(parsed) ? parsed : min)
                      }}
                      onBlur={(event) => {
                        let next = Math.round(Number(event.target.value))
                        if (!Number.isFinite(next)) next = min
                        next = Math.max(min, max !== undefined ? Math.min(max, next) : next)
                        onLocalValueChange(capability.id, setting.key, next)
                        void onCommitNumber(capability, setting.key, next)
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') (event.target as HTMLInputElement).blur()
                      }}
                    />
                  </label>
                )
              }
              return null
            })}
            {(isLiterature || isArticle) && (
              <button
                type="button"
                className="cw-browser-plugin-capture"
                disabled={!capability.enabled || captureBusy || !canCapture}
                title={disabledReason}
                onClick={() => { onCapturePlugin(capability.id as BrowserPluginId) }}
              >
                {captureBusy ? '正在抓取…' : captureLabel}
              </button>
            )}
            {!canCapture && capability.enabled && (
              <div className="cw-browser-plugin-hint">请先在内置浏览器打开要抓取的文献页或文章页。</div>
            )}
          </div>
        )
      })}
      <div className="cw-browser-plugin-foot">文献抓取与文章抓取属于内置浏览器插件；摘要由全局 AI助手生成，配置在「设置 → AI 识别」。</div>
    </>
  )
}

/**
 * 浏览器面板内部工具栏的附加功能：收藏·历史·推荐菜单 / 插件 / 下载。
 * 这三个入口原先在右侧竖排按钮条，按用户要求收进浏览器内部。
 */
export function BrowserTools({
  plugins,
  onTogglePlugin,
  onSavePluginValues,
  onCapturePlugin,
  captureBusy,
  canCapture,
  onOpenDownloads,
  onNavigate
}: {
  plugins: BuiltinCapability[]
  onTogglePlugin: (capability: BuiltinCapability) => void | Promise<void>
  onSavePluginValues: (id: string, values: PluginSettingValues) => void | Promise<void>
  onCapturePlugin: (id: BrowserPluginId) => void
  captureBusy: boolean
  canCapture: boolean
  onOpenDownloads?: () => void
  onNavigate: (input: string) => void
}) {
  const [openMenu, setOpenMenu] = useState<'browse' | 'plugins' | null>(null)
  const [data, setData] = useState<BrowserData>(EMPTY_DATA)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
  const [localValues, setLocalValues] = useState<Record<string, PluginSettingValues>>({})
  const anchorRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const off = window.api.onBrowserData(setData)
    void window.api.browserGetData().then((result) => {
      if (result.ok && result.data) setData(result.data)
    })
    return off
  }, [])

  useEffect(() => {
    setLocalValues((previous) => {
      const next: Record<string, PluginSettingValues> = { ...previous }
      for (const plugin of plugins) {
        const previousValues = previous[plugin.id] ?? {}
        next[plugin.id] = { ...plugin.values, ...previousValues }
        // 服务端下发的值优先用于布尔/选择项；数字输入仅在失焦时才保存，保持当前输入。
        for (const [key, value] of Object.entries(plugin.values)) {
          if (typeof value !== 'number') next[plugin.id][key] = value
        }
      }
      return next
    })
  }, [plugins])

  useEffect(() => {
    if (!openMenu) return
    const onPointerDown = (event: globalThis.MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpenMenu(null)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpenMenu(null)
    }
    const onResize = () => setOpenMenu(null)
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', onResize)
    }
  }, [openMenu])

  const toggleMenu = (target: 'browse' | 'plugins') => {
    if (openMenu === target) {
      setOpenMenu(null)
      return
    }
    const anchor = anchorRef.current
    if (!anchor) return
    const rect = anchor.getBoundingClientRect()
    // 弹出菜单改为浮在浏览器面板左侧的宿主区域上，避免被原生网页视图遮挡截断。
    const host = anchor.closest('.detail-slot, .cw-reader-detail-slot, .right-sidebar') as HTMLElement | null
    const panelLeft = host?.getBoundingClientRect().left ?? rect.left
    const margin = 10
    const width = Math.max(210, Math.min(272, panelLeft - margin * 2))
    const left = Math.max(margin, panelLeft - width - margin)
    const top = Math.max(margin, Math.min(rect.bottom + 6, window.innerHeight - 180))
    const maxHeight = Math.max(190, Math.min(target === 'plugins' ? 600 : 480, window.innerHeight - top - 12))
    setMenuPos({ left, top, width, maxHeight })
    setOpenMenu(target)
  }

  const openEntry = (url: string) => {
    setOpenMenu(null)
    onNavigate(url)
  }

  const localValueChange = (id: string, key: string, value: string | boolean | number) => {
    setLocalValues((previous) => ({
      ...previous,
      [id]: { ...(previous[id] ?? {}), [key]: value }
    }))
  }

  const buildMergedValues = (capability: BuiltinCapability, key: string, value: string | boolean | number): PluginSettingValues => ({
    ...capability.values,
    ...(localValues[capability.id] ?? {}),
    [key]: value
  })

  const saveBoolean = async (capability: BuiltinCapability, key: string, value: boolean) => {
    localValueChange(capability.id, key, value)
    const merged = buildMergedValues(capability, key, value)
    try {
      await onSavePluginValues(capability.id, merged)
    } catch {
      localValueChange(capability.id, key, !value)
    }
  }

  const commitNumber = async (capability: BuiltinCapability, key: string, value: number) => {
    const merged = buildMergedValues(capability, key, value)
    try {
      await onSavePluginValues(capability.id, merged)
    } catch {
      localValueChange(capability.id, key, Number((localValues[capability.id] ?? capability.values)[key] ?? value))
    }
  }

  return (
    <div className="cw-browser-tools" ref={anchorRef}>
      <button
        type="button"
        className={`cw-browser-tool ${openMenu === 'browse' ? 'active' : ''}`}
        title="收藏 · 历史 · 推荐网页"
        aria-label="收藏、历史与推荐网页"
        aria-expanded={openMenu === 'browse'}
        onClick={() => toggleMenu('browse')}
      >
        <RailIcon name="menu" />
      </button>
      <button
        type="button"
        className={`cw-browser-tool ${openMenu === 'plugins' ? 'active' : ''}`}
        title="插件"
        aria-label="插件"
        aria-expanded={openMenu === 'plugins'}
        onClick={() => toggleMenu('plugins')}
      >
        <RailIcon name="plugin" />
      </button>
      <button
        type="button"
        className="cw-browser-tool"
        title="下载"
        aria-label="下载"
        onClick={() => { setOpenMenu(null); onOpenDownloads?.() }}
      >
        <RailIcon name="download" />
      </button>
      {openMenu === 'browse' && menuPos && (
        <div
          className="cw-rail-menu cw-rail-menu-floating"
          role="menu"
          style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width, maxHeight: menuPos.maxHeight }}
        >
          <div className="cw-rail-menu-title">浏览</div>
          <EntryList title="收藏" entries={data.favorites} onOpen={openEntry} onRemove={(url) => { void window.api.browserToggleFavorite({ url, title: url }) }} />
          <EntryList title="历史记录" entries={data.history} onOpen={openEntry} onClear={() => { void window.api.browserClearHistory() }} showDate />
          <RecommendedSection entries={data.recommended} onOpen={openEntry} onRemove={(url) => { void window.api.browserRemoveRecommended(url) }} />
        </div>
      )}
      {openMenu === 'plugins' && menuPos && (
        <div
          className="cw-rail-menu cw-rail-menu-floating cw-browser-plugin-menu"
          role="menu"
          style={{ left: menuPos.left, top: menuPos.top, width: menuPos.width, maxHeight: menuPos.maxHeight }}
        >
          <div className="cw-rail-menu-title">浏览器插件</div>
          <BrowserPluginMenu
            plugins={plugins}
            localValues={localValues}
            onTogglePlugin={onTogglePlugin}
            onLocalValueChange={localValueChange}
            onCommitNumber={commitNumber}
            onSaveBoolean={saveBoolean}
            onCapturePlugin={(id) => {
              setOpenMenu(null)
              onCapturePlugin(id)
            }}
            captureBusy={captureBusy}
            canCapture={canCapture}
          />
        </div>
      )}
    </div>
  )
}
