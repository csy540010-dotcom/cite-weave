/**
 * 桌面启动器面板（右侧边栏）：
 * 只展示用户自行添加/勾选的程序；点击「添加程序…」可从桌面、开始菜单候选中勾选，
 * 也可以从系统文件选择框中添加 .lnk / .url / .exe 等程序入口。每个程序显示其原生图标。
 * 开启开关在「插件」页内置能力中控制；这里只负责展示与调用主进程启动。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LauncherApp, LauncherEmbedRect, LauncherListResult } from '../../../shared/launcherTypes'
import './launcher.css'

const SOURCE_LABELS: Record<LauncherApp['source'], string> = {
  desktop: '桌面',
  'public-desktop': '公共桌面',
  'start-menu': '开始菜单',
  custom: '文件添加'
}

type PickerFilter = 'all' | 'desktop' | 'start-menu' | 'custom'

const iconPromises = new Map<string, Promise<string>>()

function requestLauncherIcon(path: string): Promise<string> {
  const cached = iconPromises.get(path)
  if (cached) return cached
  const pending = window.api
    .launcherIcon(path)
    .then((url) => (typeof url === 'string' ? url : ''))
    .catch(() => '')
  iconPromises.set(path, pending)
  return pending
}

function letterHue(name: string): number {
  let hash = 0
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 360
  return hash
}

function LauncherAppIcon({ app }: { app: LauncherApp }) {
  const [src, setSrc] = useState(app.iconDataUrl || '')
  useEffect(() => {
    let cancelled = false
    if (app.iconDataUrl) {
      setSrc(app.iconDataUrl)
      return
    }
    setSrc('')
    void requestLauncherIcon(app.path).then((url) => {
      if (!cancelled) setSrc(url)
    })
    return () => {
      cancelled = true
    }
  }, [app.path, app.iconDataUrl])
  if (src) return <img src={src} alt="" draggable={false} />
  return (
    <span
      className="cw-launcher-letter"
      style={{ background: `hsl(${letterHue(app.name)} 45% 92%)`, color: `hsl(${letterHue(app.name)} 45% 34%)` }}
    >
      {app.name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}

function LauncherPickerDialog({
  selectedPaths,
  onClose,
  onSaved
}: {
  selectedPaths: string[]
  onClose: () => void
  onSaved: (list: LauncherListResult) => void
}) {
  const [candidates, setCandidates] = useState<LauncherApp[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<PickerFilter>('all')
  const [selected, setSelected] = useState<string[]>(selectedPaths)
  const [adding, setAdding] = useState(false)
  const [saving, setSaving] = useState(false)
  const [localError, setLocalError] = useState('')

  useEffect(() => {
    let alive = true
    window.api
      .launcherCandidates(false)
      .then((data) => {
        if (!alive) return
        setCandidates(data.apps)
        setErrors(data.errors)
      })
      .catch((error) => {
        if (alive) setLocalError(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [])

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !saving) onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose, saving])

  const selectedSet = useMemo(() => new Set(selected), [selected])

  const counts = useMemo(
    () => ({
      all: candidates.length,
      desktop: candidates.filter((app) => app.source === 'desktop' || app.source === 'public-desktop').length,
      'start-menu': candidates.filter((app) => app.source === 'start-menu').length,
      custom: candidates.filter((app) => app.source === 'custom').length
    }),
    [candidates]
  )

  const desktopPaths = useMemo(
    () =>
      candidates
        .filter((app) => app.source === 'desktop' || app.source === 'public-desktop')
        .map((app) => app.path),
    [candidates]
  )
  const allDesktopSelected = desktopPaths.length > 0 && desktopPaths.every((path) => selectedSet.has(path))

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return candidates.filter((app) => {
      if (filter === 'desktop' && app.source !== 'desktop' && app.source !== 'public-desktop') return false
      if (filter === 'start-menu' && app.source !== 'start-menu') return false
      if (filter === 'custom' && app.source !== 'custom') return false
      if (needle && !`${app.name} ${app.path}`.toLowerCase().includes(needle)) return false
      return true
    })
  }, [candidates, filter, query])

  const toggle = (path: string) => {
    setSelected((previous) =>
      previous.includes(path) ? previous.filter((item) => item !== path) : [...previous, path])
  }

  const toggleDesktopAll = () => {
    setSelected((previous) => {
      if (allDesktopSelected) return previous.filter((item) => !desktopPaths.includes(item))
      const next = [...previous]
      for (const path of desktopPaths) {
        if (!next.includes(path)) next.push(path)
      }
      return next
    })
  }

  const addFiles = async () => {
    if (adding || saving) return
    setAdding(true)
    setLocalError('')
    try {
      const before = new Set(candidates.map((app) => app.path))
      const data = await window.api.launcherAdd()
      setCandidates(data.apps)
      setErrors(data.errors)
      const added = data.apps.filter((app) => !before.has(app.path)).map((app) => app.path)
      if (added.length > 0) {
        setSelected((previous) => {
          const next = [...previous]
          for (const path of added) {
            if (!next.includes(path)) next.push(path)
          }
          return next
        })
        setFilter('custom')
      }
      if (data.errors.length > 0) setLocalError(data.errors[0])
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error))
    } finally {
      setAdding(false)
    }
  }

  const save = async () => {
    if (saving) return
    setSaving(true)
    setLocalError('')
    try {
      const list = await window.api.launcherSetSelected(selected)
      onSaved(list)
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const filterChips: Array<{ key: PickerFilter; label: string; count: number }> = [
    { key: 'all', label: '全部', count: counts.all },
    { key: 'desktop', label: '桌面', count: counts.desktop },
    { key: 'start-menu', label: '开始菜单', count: counts['start-menu'] },
    { key: 'custom', label: '文件添加', count: counts.custom }
  ]

  return createPortal(
    <div className="cw-launcher-picker-backdrop">
      <div className="cw-launcher-picker" role="dialog" aria-modal="true" aria-label="添加程序">
        <header className="cw-launcher-picker-head">
          <div>
            <strong>添加程序</strong>
            <small>从桌面与开始菜单中勾选要映射到启动器的程序，也可以从文件选择；保存后显示在右侧边栏。</small>
          </div>
          <button
            type="button"
            className="cw-launcher-picker-close"
            title="关闭"
            aria-label="关闭添加程序"
            onClick={onClose}
            disabled={saving}
          >
            ×
          </button>
        </header>
        <div className="cw-launcher-picker-toolbar">
          <input
            className="cw-launcher-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索程序名称或路径"
            aria-label="搜索程序候选"
          />
          <button
            type="button"
            className="cw-launcher-btn"
            onClick={() => { void addFiles() }}
            disabled={adding || saving}
            title="从文件选择 .lnk / .url / .exe 等程序入口"
          >
            {adding ? '选择中…' : '从文件选择…'}
          </button>
        </div>
        <div className="cw-launcher-picker-chips" role="group" aria-label="候选来源筛选">
          {filterChips.map((chip) => (
            <button
              key={chip.key}
              type="button"
              className={`cw-launcher-chip ${filter === chip.key ? 'active' : ''}`}
              onClick={() => setFilter(chip.key)}
            >
              {chip.label}
              <span>{chip.count}</span>
            </button>
          ))}
        </div>
        {(localError || errors.length > 0) && (
          <div className="cw-launcher-warn">{localError || errors[0]}</div>
        )}
        <div className="cw-launcher-picker-list">
          {loading ? (
            <div className="cw-launcher-picker-empty">正在读取桌面与开始菜单…</div>
          ) : filtered.length === 0 ? (
            <div className="cw-launcher-picker-empty">
              {candidates.length === 0
                ? '没有找到可选程序。可以点击「从文件选择…」添加程序入口，或在插件页设置中开启桌面/开始菜单列出。'
                : '当前筛选下没有匹配的程序。'}
            </div>
          ) : (
            filtered.map((app) => (
              <label
                key={app.path}
                className={`cw-launcher-pick-row ${selectedSet.has(app.path) ? 'checked' : ''}`}
                title={app.path}
              >
                <input
                  type="checkbox"
                  checked={selectedSet.has(app.path)}
                  onChange={() => toggle(app.path)}
                />
                <span className="cw-launcher-pick-icon">
                  <LauncherAppIcon app={app} />
                </span>
                <span className="cw-launcher-pick-text">
                  <strong>{app.name}</strong>
                  <small>{app.path}</small>
                </span>
                <span className="cw-launcher-pick-source">{SOURCE_LABELS[app.source]}</span>
              </label>
            ))
          )}
        </div>
        <footer className="cw-launcher-picker-foot">
          <div className="cw-launcher-picker-quick">
            <button
              type="button"
              className="cw-launcher-btn"
              onClick={toggleDesktopAll}
              disabled={desktopPaths.length === 0 || saving}
            >
              {allDesktopSelected ? '取消桌面全部' : '映射桌面全部'}
            </button>
            <button
              type="button"
              className="cw-launcher-btn"
              onClick={() => setSelected([])}
              disabled={selected.length === 0 || saving}
            >
              清空选择
            </button>
          </div>
          <span className="cw-launcher-picker-count">已选择 {selected.length} 项</span>
          <div className="cw-launcher-picker-actions">
            <button type="button" className="cw-launcher-btn" onClick={onClose} disabled={saving}>
              取消
            </button>
            <button
              type="button"
              className="cw-launcher-btn primary"
              onClick={() => { void save() }}
              disabled={saving || loading}
            >
              {saving ? '保存中…' : '保存选择'}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body
  )
}

export default function DesktopLauncherPanel({ onOpenPlugins }: {
  onOpenPlugins?: () => void
}) {
  const [result, setResult] = useState<LauncherListResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [query, setQuery] = useState('')
  const [busyPath, setBusyPath] = useState('')
  const [pickerOpen, setPickerOpen] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const [embed, setEmbed] = useState<{ appPath: string; appName: string; title?: string } | null>(null)
  const [embedPending, setEmbedPending] = useState<LauncherApp | null>(null)
  const [embedError, setEmbedError] = useState('')
  const stageRef = useRef<HTMLDivElement | null>(null)
  const embedActiveRef = useRef(false)
  const lastSentRef = useRef('')

  const load = async (force: boolean) => {
    setLoading(true)
    setNotice(null)
    try {
      const data = await (force ? window.api.launcherRefresh() : window.api.launcherList())
      setResult(data)
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load(false)
  }, [])

  const apps = result?.apps ?? []
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return apps
    return apps.filter((app) => `${app.name} ${app.path}`.toLowerCase().includes(needle))
  }, [apps, query])

  const measureStage = useCallback((): LauncherEmbedRect | null => {
    const el = stageRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2) return null
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    }
  }, [])

  const syncEmbedBounds = useCallback((force = false) => {
    if (!embedActiveRef.current) return
    const rect = measureStage()
    if (!rect) return
    const key = `${rect.x},${rect.y},${rect.width},${rect.height}`
    if (!force && key === lastSentRef.current) return
    lastSentRef.current = key
    void window.api.launcherEmbedMove(rect).catch(() => undefined)
  }, [measureStage])

  // 主进程通知映射状态变化：窗口切换（如登录窗口 -> 主窗口）时跟随标题，窗口关闭/隐藏到托盘时退出。
  useEffect(() => {
    const off = window.api.onLauncherEmbedState((state) => {
      if (state.active) {
        if (!state.appPath || !state.appName) return
        embedActiveRef.current = true
        const nextTitle = state.title || ''
        setEmbed((prev) => {
          if (!prev || prev.appPath !== state.appPath || prev.appName !== state.appName) {
            return { appPath: state.appPath as string, appName: state.appName as string, title: state.title }
          }
          if ((prev.title || '') === nextTitle) return prev
          return { ...prev, title: state.title }
        })
        return
      }
      embedActiveRef.current = false
      lastSentRef.current = ''
      setEmbed(null)
      if (state.reason === 'window-closed') {
        setNotice({
          kind: 'error',
          text: `「${state.appName || '映射的程序'}」窗口已关闭或隐藏到托盘，已退出侧栏映射`
        })
      }
    })
    return off
  }, [])

  // 页面重载后恢复正在映射的状态。
  useEffect(() => {
    let alive = true
    window.api
      .launcherEmbedStatus()
      .then((state) => {
        if (!alive || !state.active || !state.appPath || !state.appName) return
        embedActiveRef.current = true
        setEmbed({ appPath: state.appPath, appName: state.appName, title: state.title })
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])

  // 嵌入窗口存在时：随占位区域尺寸变化同步位置，并监听窗口缩放。
  useEffect(() => {
    if (!embed) return
    embedActiveRef.current = true
    const el = stageRef.current
    if (!el) return
    syncEmbedBounds(true)
    const observer = new ResizeObserver(() => syncEmbedBounds())
    observer.observe(el)
    const onResize = () => syncEmbedBounds(true)
    window.addEventListener('resize', onResize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', onResize)
    }
  }, [embed, syncEmbedBounds])

  // 面板卸载（切换右栏工具/导航）时恢复独立窗口，避免外部窗口残留在界面上。
  useEffect(() => {
    return () => {
      if (embedActiveRef.current) {
        embedActiveRef.current = false
        void window.api.launcherEmbedDetach().catch(() => undefined)
      }
    }
  }, [])

  const openPicker = () => {
    setPickerOpen(true)
    if (embedActiveRef.current) void window.api.launcherEmbedSetVisible(false).catch(() => undefined)
  }

  const closePicker = () => {
    setPickerOpen(false)
    if (embedActiveRef.current) {
      void window.api
        .launcherEmbedSetVisible(true)
        .then(() => syncEmbedBounds(true))
        .catch(() => undefined)
    }
  }

  const openApp = async (app: LauncherApp) => {
    if (busyPath || embedPending) return
    setBusyPath(app.path)
    setNotice(null)
    setEmbedError('')
    lastSentRef.current = ''
    setEmbedPending(app)
    await new Promise<void>((resolveTick) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolveTick()))
    })
    const rect = measureStage()
    if (!rect) {
      setEmbedPending(null)
      setBusyPath('')
      setEmbedError('无法计算侧栏映射区域，请调整窗口大小后重试。')
      return
    }
    try {
      const response = await window.api.launcherEmbedOpen(app.path, rect)
      if (response.ok && response.appPath && response.appName) {
        embedActiveRef.current = true
        lastSentRef.current = `${rect.x},${rect.y},${rect.width},${rect.height}`
        setEmbed({ appPath: response.appPath, appName: response.appName, title: response.title })
        setEmbedPending(null)
        setNotice({ kind: 'info', text: `已在侧栏映射「${response.appName}」窗口` })
      } else {
        embedActiveRef.current = false
        setEmbedPending(null)
        setNotice({ kind: 'error', text: response.error || '未能映射窗口，已按普通方式打开。' })
      }
    } catch (error) {
      embedActiveRef.current = false
      setEmbedPending(null)
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusyPath('')
    }
  }

  const leaveEmbed = async () => {
    embedActiveRef.current = false
    lastSentRef.current = ''
    setEmbedError('')
    try {
      await window.api.launcherEmbedDetach()
    } catch {
      /* ignore */
    }
    setEmbed(null)
    setNotice({ kind: 'info', text: '已恢复为独立窗口' })
  }

  const removeApp = async (app: LauncherApp) => {
    if (busyPath) return
    if (!window.confirm(`从启动器移除「${app.name}」？不会删除桌面快捷方式或卸载软件。`)) return
    setBusyPath(app.path)
    setNotice(null)
    try {
      const data = await window.api.launcherRemove(app.path)
      setResult(data)
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusyPath('')
    }
  }

  if (loading && !result) {
    return (
      <div className="cw-launcher-panel">
        <div className="cw-launcher-empty">正在读取启动器…</div>
      </div>
    )
  }

  if (result && !result.enabled) {
    return (
      <div className="cw-launcher-panel">
        <div className="cw-launcher-empty">
          <strong>桌面启动器未启用</strong>
          <span>请在「插件」页的内置能力中开启「桌面启动器」，开启后会显示在右侧边栏。</span>
          {onOpenPlugins && (
            <button type="button" className="cw-launcher-btn primary" onClick={onOpenPlugins}>前往插件页</button>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="cw-launcher-panel">
      <header className="cw-launcher-head">
        <div className="cw-launcher-title">
          <h2>桌面启动器</h2>
          <small>{embed || embedPending ? '窗口映射到右侧边栏（试验）' : `${apps.length} 个已添加 · 点击图标映射窗口`}</small>
        </div>
        <div className="cw-launcher-head-actions">
          <button
            type="button"
            className="cw-launcher-btn"
            title="重新读取桌面与开始菜单候选"
            disabled={loading || busyPath !== ''}
            onClick={() => { void load(true) }}
          >
            {loading ? '读取中…' : '刷新'}
          </button>
          <button
            type="button"
            className="cw-launcher-btn primary"
            title="从桌面、开始菜单或文件中选择要显示的程序"
            disabled={busyPath !== ''}
            onClick={openPicker}
          >
            添加程序…
          </button>
        </div>
      </header>

      {!embed && !embedPending && (
        <div className="cw-launcher-search-row">
          <input
            className="cw-launcher-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索已添加的程序"
            aria-label="搜索桌面软件"
          />
        </div>
      )}

      {notice && (
        <div className={`cw-launcher-notice ${notice.kind}`} role="status">
          <span>{notice.text}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setNotice(null)}>×</button>
        </div>
      )}

      {result?.errors && result.errors.length > 0 && (
        <div className="cw-launcher-warn">{result.errors[0]}</div>
      )}

      {embed || embedPending ? (
        <div className="cw-launcher-embed-view">
          <div className="cw-launcher-embed-bar">
            <div className="cw-launcher-embed-info">
              <strong>{embed?.appName || embedPending?.name || ''}</strong>
              <small title={embed?.title || ''}>
                {embed ? (embed.title || '已映射到右侧边栏，可直接操作') : '正在启动并映射窗口，请稍候…'}
              </small>
            </div>
            <button
              type="button"
              className="cw-launcher-btn"
              disabled={!embed}
              onClick={() => { void leaveEmbed() }}
            >
              返回独立窗口
            </button>
          </div>
          <div
            className={`cw-launcher-embed-stage ${embed ? 'active' : ''}`}
            ref={stageRef}
            data-app={embed?.appName || embedPending?.name || ''}
          >
            {!embed && <span>正在启动并映射窗口…</span>}
          </div>
          {embedError && <div className="cw-launcher-warn">{embedError}</div>}
        </div>
      ) : (
        <div className="cw-launcher-scroll">
          {apps.length === 0 ? (
            <div className="cw-launcher-empty">
              <strong>还没有添加程序</strong>
              <span>点击「添加程序…」从桌面、开始菜单中勾选要映射过来的程序，也可以从文件选择 .lnk / .url / .exe 等程序入口。</span>
              <button type="button" className="cw-launcher-btn primary" onClick={openPicker}>
                添加程序…
              </button>
            </div>
          ) : filtered.length === 0 ? (
            <div className="cw-launcher-empty">
              <strong>没有匹配的程序</strong>
              <span>换个关键词试试。</span>
            </div>
          ) : (
            <div className="cw-launcher-grid">
              {filtered.map((app) => (
                <div className="cw-launcher-card" key={app.path}>
                  <button
                    type="button"
                    className="cw-launcher-open"
                    title={`${app.path}\n点击在右侧边栏映射并操控窗口`}
                    disabled={busyPath !== ''}
                    onClick={() => { void openApp(app) }}
                  >
                    <span className="cw-launcher-icon">
                      <LauncherAppIcon app={app} />
                    </span>
                    <span className="cw-launcher-name">{app.name}</span>
                    <span className="cw-launcher-source">
                      {busyPath === app.path ? '映射中…' : SOURCE_LABELS[app.source]}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="cw-launcher-remove"
                    title="从启动器移除（不删除快捷方式、不卸载软件）"
                    aria-label={`移除 ${app.name}`}
                    disabled={busyPath !== ''}
                    onClick={() => { void removeApp(app) }}
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <footer className="cw-launcher-foot">
        点击程序会启动并把其窗口映射到右侧边栏，可直接在侧栏内操作；点「返回独立窗口」可恢复系统窗口。仅支持 Windows 可执行程序（.exe 或指向 .exe 的快捷方式），映射失败时会以独立窗口继续使用。
      </footer>

      {pickerOpen && (
        <LauncherPickerDialog
          selectedPaths={apps.map((app) => app.path)}
          onClose={closePicker}
          onSaved={(list) => {
            setResult(list)
            closePicker()
          }}
        />
      )}
    </div>
  )
}
