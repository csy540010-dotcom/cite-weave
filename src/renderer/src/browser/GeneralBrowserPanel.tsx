import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BuiltinCapability, PluginSettingValues } from '../../../shared/pluginTypes'
import type {
  ClipCaptureDraft,
  LiteratureCaptureDraft,
  LiteratureSavePayload
} from '../../../shared/clippingTypes'
import ClipDialog from '../clipping/ClipDialog'
import LiteratureClipDialog from '../clipping/LiteratureClipDialog'
import { BrowserTools, type BrowserPluginId } from './browserTools'
import { describeBrowserError } from './browserErrorInfo'

type BrowserBounds = { x: number; y: number; width: number; height: number }
type BrowserTab = { id: string; title: string; url: string }
type BrowserState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
  tabs?: BrowserTab[]
  activeTabId?: string
}
type BrowserData = {
  favorites: Array<{ url: string; title: string; visitedAt?: string; category?: string }>
  history: Array<{ url: string; title: string; visitedAt?: string; category?: string }>
  recommended: Array<{ url: string; title: string; visitedAt?: string; category?: string }>
  seedVersion?: number
}

const INITIAL_STATE: BrowserState = {
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  zoom: 0,
  error: null,
  tabs: [],
  activeTabId: ''
}

function ToolButton({
  title,
  onClick,
  disabled,
  children
}: {
  title: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button type="button" className="cw-browser-tool" title={title} aria-label={title} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  )
}

type CaptureDialogState =
  | { mode: 'article'; draft: ClipCaptureDraft }
  | { mode: 'literature'; draft: LiteratureCaptureDraft }

/** 右栏通用浏览器：主进程 WebContentsView 负责网页，本组件负责工具栏与挂载区域。 */
export default function GeneralBrowserPanel({
  initialUrl,
  navToken,
  onClose,
  onOpenDownloads,
  onNavigateExternal,
  onLiteratureSaved
}: {
  initialUrl?: string
  navToken?: number
  onClose?: () => void
  onOpenDownloads?: () => void
  onNavigateExternal?: (input: string) => void
  /** 文献抓取保存到文献库时通知文献库写入条目（不传时通过事件通知）。 */
  onLiteratureSaved?: (payload: LiteratureSavePayload) => void
}) {
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [state, setState] = useState<BrowserState>(INITIAL_STATE)
  const [address, setAddress] = useState('')
  const [data, setData] = useState<BrowserData>({ favorites: [], history: [], recommended: [] })
  const [attachError, setAttachError] = useState('')
  const [builtins, setBuiltins] = useState<BuiltinCapability[]>([])
  const [captureBusy, setCaptureBusy] = useState(false)
  const [captureDialog, setCaptureDialog] = useState<CaptureDialogState | null>(null)
  const [clipNotice, setClipNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const clipNoticeTimer = useRef<number | null>(null)
  const attachedRef = useRef(false)
  const pendingNavRef = useRef<{ url: string; token: number } | null>(null)
  const stateRef = useRef(state)

  const notifyClip = useCallback((notice: { kind: 'info' | 'error'; text: string }) => {
    setClipNotice(notice)
    if (clipNoticeTimer.current) window.clearTimeout(clipNoticeTimer.current)
    clipNoticeTimer.current = window.setTimeout(() => {
      setClipNotice(null)
      clipNoticeTimer.current = null
    }, notice.kind === 'error' ? 6000 : 3500)
  }, [])

  useEffect(() => {
    let alive = true
    void window.api
      .builtinList()
      .then((list) => {
        if (alive) setBuiltins(list)
      })
      .catch(() => undefined)
    return () => {
      alive = false
      if (clipNoticeTimer.current) window.clearTimeout(clipNoticeTimer.current)
    }
  }, [])

  const browserPlugins = useMemo(() => builtins.filter((item) => item.scope === 'browser'), [builtins])
  const canCapture = Boolean(state.url && /^https?:\/\//i.test(state.url))

  const refreshBuiltins = useCallback(async () => {
    try {
      const list = await window.api.builtinList()
      setBuiltins(list)
    } catch {
      /* 保留已有列表 */
    }
  }, [])

  const handleTogglePlugin = useCallback(async (capability: BuiltinCapability) => {
    try {
      const next = await window.api.builtinSetEnabled(capability.id, !capability.enabled)
      setBuiltins((previous) => previous.map((item) => (item.id === next.id ? next : item)))
      notifyClip({ kind: 'info', text: next.enabled ? `已启用「${next.name}」` : `已禁用「${next.name}」` })
    } catch (error) {
      notifyClip({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    }
  }, [notifyClip])

  const handleSavePluginValues = useCallback(async (id: string, values: PluginSettingValues) => {
    try {
      const next = await window.api.builtinSaveSettings(id, values)
      setBuiltins((previous) => previous.map((item) => (item.id === next.id ? next : item)))
    } catch (error) {
      notifyClip({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
      await refreshBuiltins()
      throw error
    }
  }, [notifyClip, refreshBuiltins])

  const handleCapturePlugin = useCallback(async (pluginId: BrowserPluginId) => {
    if (captureBusy) return
    setCaptureBusy(true)
    setClipNotice(null)
    try {
      if (pluginId === 'builtin.literature-clipper') {
        const draft = await window.api.clipCaptureLiterature()
        setCaptureDialog({ mode: 'literature', draft })
      } else {
        const draft = await window.api.clipCaptureArticle()
        setCaptureDialog({ mode: 'article', draft })
      }
      // 原生 WebContentsView 始终盖在 DOM 之上，打开弹窗前先隐藏视图。
      void window.api.browserHide()
    } catch (error) {
      notifyClip({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setCaptureBusy(false)
    }
  }, [captureBusy, notifyClip])

  const restoreBrowserView = useCallback(() => {
    // 页面加载失败时原生视图应保持隐藏，避免盖住错误说明面板。
    if (stateRef.current.error) {
      void window.api.browserHide()
      return
    }
    void window.api.browserShow().then((result) => {
      if (result.ok && result.state) setState(result.state)
    })
  }, [])

  const closeCaptureDialog = useCallback(() => {
    setCaptureDialog(null)
    restoreBrowserView()
  }, [restoreBrowserView])

  const handleClipSaved = useCallback(() => {
    setCaptureDialog(null)
    restoreBrowserView()
    notifyClip({ kind: 'info', text: '已保存到笔记库' })
  }, [notifyClip, restoreBrowserView])

  const handleLiteratureSaved = useCallback((payload: LiteratureSavePayload) => {
    setCaptureDialog(null)
    if (onLiteratureSaved) {
      // 文献库会切到详情并卸载本面板，由清理逻辑隐藏原生视图，避免再次显示造成遮挡。
      onLiteratureSaved(payload)
      return
    }
    restoreBrowserView()
    window.dispatchEvent(new CustomEvent<LiteratureSavePayload>('citeweave-literature-to-library', { detail: payload }))
    notifyClip({ kind: 'info', text: '已保存到文献库' })
  }, [notifyClip, onLiteratureSaved, restoreBrowserView])

  const measure = useCallback((): BrowserBounds | null => {
    const el = frameRef.current
    if (!el) return null
    const rect = el.getBoundingClientRect()
    if (rect.width < 1 || rect.height < 1) return null
    return {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    }
  }, [])

  const applyState = useCallback((result: { ok: boolean; state?: BrowserState }) => {
    if (result.ok && result.state) setState(result.state)
  }, [])

  const navigate = useCallback((input: string) => {
    if (!input.trim()) return
    setAddress(input)
    // 开始新导航时立即关闭错误提示并恢复原生视图，主进程随后会推送加载状态。
    setState((previous) => (previous.error ? { ...previous, error: null } : previous))
    void window.api.browserNavigate(input).then(applyState)
  }, [applyState])

  const openNewTab = useCallback((input: string) => {
    if (!input.trim()) return
    setAddress(input)
    setState((previous) => (previous.error ? { ...previous, error: null } : previous))
    void window.api.browserNewTab(input).then(applyState)
  }, [applyState])

  useEffect(() => {
    stateRef.current = state
  }, [state])

  // 加载失败时隐藏原生 WebContentsView（它会盖住 DOM 且只显示空白页），错误解除后再恢复显示。
  useEffect(() => {
    if (!attachedRef.current) return
    if (state.error) {
      void window.api.browserHide()
      return
    }
    if (!captureDialog) void window.api.browserShow()
  }, [state.error, captureDialog])

  useEffect(() => {
    const offState = window.api.onBrowserState(setState)
    const offData = window.api.onBrowserData(setData)
    void window.api.browserGetData().then((result) => {
      if (result.ok && result.data) setData(result.data)
    })

    const bounds = measure()
    if (bounds) {
      void window.api.browserAttach(bounds).then((result) => {
        if (result.ok) {
          attachedRef.current = true
          setAttachError('')
          if (result.state) setState(result.state)
          void window.api.browserShow().then((shown) => {
            applyState(shown)
            const pending = pendingNavRef.current
            if (pending) {
              pendingNavRef.current = null
              openNewTab(pending.url)
            }
          })
        } else {
          setAttachError(result.error ?? '浏览器初始化失败。')
        }
      })
    }

    // ResizeObserver 在布局完成后、绘制前触发；这里直接用同步通道更新原生视图边界，
    // 不再额外等一帧 rAF，拖动分隔条时页面视口与 DOM 侧栏同帧收缩。
    let lastSentKey = bounds ? `${bounds.x},${bounds.y},${bounds.width},${bounds.height}` : ''
    const syncBounds = () => {
      const next = measure()
      if (!next) return
      const key = `${next.x},${next.y},${next.width},${next.height}`
      if (key === lastSentKey) return
      lastSentKey = key
      window.api.browserSetBoundsSync(next)
    }
    const observer = new ResizeObserver(syncBounds)
    if (frameRef.current) observer.observe(frameRef.current)
    window.addEventListener('resize', syncBounds)

    return () => {
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
      offState()
      offData()
      attachedRef.current = false
      void window.api.browserHide()
    }
  }, [applyState, measure, navigate])

  useEffect(() => {
    if (!initialUrl) return
    pendingNavRef.current = { url: initialUrl, token: navToken ?? 0 }
    if (attachedRef.current) {
      pendingNavRef.current = null
      // 从笔记/详情/链接打开原文时开新标签，不覆盖当前正在读的页面。
      openNewTab(initialUrl)
    }
  }, [initialUrl, navToken, openNewTab])

  useEffect(() => {
    if (state.url && document.activeElement !== document.querySelector<HTMLInputElement>('.cw-browser-address')) {
      setAddress(state.url)
    }
  }, [state.url])

  const isFavorite = data.favorites.some((item) => item.url.replace(/\/$/, '') === state.url.replace(/\/$/, ''))
  const failingUrl = state.error ? (state.error.url || state.url || address) : ''
  const errorInfo = state.error ? describeBrowserError({ ...state.error, url: failingUrl }) : null
  const canOpenErrorExternal = /^https?:\/\//i.test(failingUrl)
  const reloadFromError = () => {
    if (failingUrl) navigate(failingUrl)
    else void window.api.browserReload().then(applyState)
  }

  return (
    <div className="cw-browser-panel">
      <div className="cw-browser-toolbar">
        <ToolButton title="新建标签页" onClick={() => { void window.api.browserNewTab('').then(applyState) }}>＋</ToolButton>
        <ToolButton title="后退" onClick={() => { void window.api.browserGoBack().then(applyState) }} disabled={!state.canGoBack}>‹</ToolButton>
        <ToolButton title="前进" onClick={() => { void window.api.browserGoForward().then(applyState) }} disabled={!state.canGoForward}>›</ToolButton>
        <ToolButton title={state.loading ? '停止' : '刷新'} onClick={() => { void (state.loading ? window.api.browserStop() : window.api.browserReload()).then(applyState) }}>
          {state.loading ? '×' : '↻'}
        </ToolButton>
        <form
          className="cw-browser-address-form"
          onSubmit={(event) => {
            event.preventDefault()
            navigate(address)
          }}
        >
          <input
            className="cw-browser-address"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="搜索或输入网址，如 xiaohongshu.com"
            aria-label="搜索或输入网址"
          />
          <button type="submit" className="cw-browser-go" title="搜索 / 前往">前往</button>
        </form>
        <ToolButton
          title={isFavorite ? '取消收藏' : '收藏当前页面'}
          onClick={() => {
            if (!state.url) return
            void window.api.browserToggleFavorite({ url: state.url, title: state.title || state.url })
          }}
        >
          {isFavorite ? '★' : '☆'}
        </ToolButton>
        <ToolButton title="缩小" onClick={() => { void window.api.browserZoomOut().then(applyState) }}>−</ToolButton>
        <ToolButton title="放大" onClick={() => { void window.api.browserZoomIn().then(applyState) }}>＋</ToolButton>
        <BrowserTools
          plugins={browserPlugins}
          onTogglePlugin={handleTogglePlugin}
          onSavePluginValues={handleSavePluginValues}
          onCapturePlugin={(id) => { void handleCapturePlugin(id) }}
          captureBusy={captureBusy}
          canCapture={canCapture && captureDialog === null}
          onOpenDownloads={() => onOpenDownloads?.()}
          onNavigate={(input) => {
            if (onNavigateExternal) onNavigateExternal(input)
            else navigate(input)
          }}
        />
        {onClose && <ToolButton title="关闭浏览器" onClick={onClose}>×</ToolButton>}
      </div>
      {(state.tabs?.length ?? 0) > 1 && (
        <div className="cw-browser-tabs" role="tablist" aria-label="浏览器标签页">
          {state.tabs?.map((tab) => (
            <div
              key={tab.id}
              role="tab"
              aria-selected={tab.id === state.activeTabId}
              className={`cw-browser-tab ${tab.id === state.activeTabId ? 'active' : ''}`}
              title={tab.url || tab.title}
            >
              <button
                type="button"
                className="cw-browser-tab-select"
                onClick={() => { void window.api.browserSelectTab(tab.id).then(applyState) }}
              >
                {tab.title || '新标签页'}
              </button>
              <button
                type="button"
                className="cw-browser-tab-close"
                aria-label={`关闭标签 ${tab.title || '新标签页'}`}
                onClick={() => { void window.api.browserCloseTab(tab.id).then(applyState) }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="cw-browser-frame" ref={frameRef}>
        {attachError && <div className="cw-browser-error">{attachError}</div>}
        {errorInfo && (
          <div className="cw-browser-error-panel" role="alert">
            <div className="cw-browser-error-card">
              <div className="cw-browser-error-icon" aria-hidden="true">!</div>
              <strong className="cw-browser-error-title">{errorInfo.title}</strong>
              {failingUrl && (
                <div className="cw-browser-error-url" title={failingUrl}>{failingUrl}</div>
              )}
              <p className="cw-browser-error-cause">{errorInfo.cause}</p>
              <div className="cw-browser-error-solutions">
                <div className="cw-browser-error-subtitle">解决办法</div>
                <ol>
                  {errorInfo.solutions.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ol>
              </div>
              <div className="cw-browser-error-actions">
                <button type="button" className="primary" onClick={reloadFromError}>重试</button>
                <button
                  type="button"
                  disabled={!canOpenErrorExternal}
                  onClick={() => { if (canOpenErrorExternal) void window.api.openExternalUrl(failingUrl) }}
                >用系统浏览器打开</button>
                <button
                  type="button"
                  onClick={() => navigate('https://www.bing.com/?setlang=zh-Hans&cc=CN')}
                >打开首页</button>
              </div>
              <div className="cw-browser-error-technical">错误详情：{errorInfo.technical}</div>
            </div>
          </div>
        )}
      </div>
      <div className="cw-browser-status">
        <span
          className={
            state.error
              ? 'cw-browser-status-text error'
              : clipNotice
                ? `cw-browser-status-text notice-${clipNotice.kind}`
                : 'cw-browser-status-text'
          }
          title={state.error ? failingUrl : clipNotice ? clipNotice.text : state.url}
        >
          {state.error
            ? `加载失败${failingUrl ? `：${failingUrl}` : ''}`
            : clipNotice
              ? clipNotice.text
              : state.title || state.url || '准备就绪'}
        </span>
        <span>{Math.round(Math.pow(1.2, state.zoom) * 100)}%</span>
      </div>
      {captureDialog?.mode === 'article' && (
        <ClipDialog
          draft={captureDialog.draft}
          onCancel={closeCaptureDialog}
          onSaved={handleClipSaved}
        />
      )}
      {captureDialog?.mode === 'literature' && (
        <LiteratureClipDialog
          draft={captureDialog.draft}
          onCancel={closeCaptureDialog}
          onSaved={handleLiteratureSaved}
        />
      )}
    </div>
  )
}
