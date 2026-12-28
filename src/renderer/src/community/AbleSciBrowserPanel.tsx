import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { describeBrowserError } from '../browser/browserErrorInfo'

const ABLESCI_HOME_URL = 'https://www.ablesci.com/'

export type AblesciBounds = { x: number; y: number; width: number; height: number }

export type AblesciState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
}

type BrowserState = AblesciState

const INITIAL_STATE: BrowserState = {
  url: '',
  title: '',
  loading: false,
  canGoBack: false,
  canGoForward: false,
  zoom: 0,
  error: null
}

/**
 * 科研通内置浏览器面板。
 * 视图本体由主进程的 WebContentsView 渲染，这里只提供工具栏与挂载区域坐标，
 * 不读取页面内容、不注入脚本。
 */
export default function AbleSciBrowserPanel() {
  const frameRef = useRef<HTMLDivElement | null>(null)
  const [state, setState] = useState<BrowserState>(INITIAL_STATE)
  const [attached, setAttached] = useState(false)
  const [attachError, setAttachError] = useState('')
  const attachedRef = useRef(false)

  const measureBounds = useCallback((): AblesciBounds | null => {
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

  const attach = useCallback(async (force = false) => {
    if (attachedRef.current && !force) return
    const bounds = measureBounds()
    if (!bounds) return
    const result = await window.api.ablesciAttach(bounds)
    if (result.ok) {
      attachedRef.current = true
      setAttached(true)
      setAttachError('')
      if (result.state) setState(result.state)
      // 视图的显示/隐藏统一由下方 visible 副作用根据页面状态控制。
    } else {
      setAttachError(result.error ?? '内置浏览器初始化失败。')
    }
  }, [measureBounds])

  useEffect(() => {
    void attach()

    const unsubscribe = window.api.onAblesciState((nextState) => {
      setState(nextState)
    })

    let resizeTimer: number | undefined
    const syncBounds = () => {
      window.clearTimeout(resizeTimer)
      resizeTimer = window.setTimeout(() => {
        const bounds = measureBounds()
        if (bounds) void window.api.ablesciSetBounds(bounds)
      }, 60)
    }

    const observer = new ResizeObserver(syncBounds)
    if (frameRef.current) observer.observe(frameRef.current)
    window.addEventListener('resize', syncBounds)

    return () => {
      window.clearTimeout(resizeTimer)
      observer.disconnect()
      window.removeEventListener('resize', syncBounds)
      unsubscribe()
    }
  }, [attach, measureBounds])

  // 面板卸载（切换到插件页 / 其他一级页面）时隐藏视图，返回时再显示。
  useEffect(() => {
    return () => {
      void window.api.ablesciHide()
    }
  }, [])

  // 只有在页面已提交且无错误时才显示原生视图；加载占位与失败说明显示期间隐藏它，
  // 否则原生 WebContentsView 会盖住 DOM，只留下白屏。
  const hasError = Boolean(state.error)
  const viewShouldShow = attached && !attachError && !hasError && Boolean(state.url)
  useEffect(() => {
    if (!attached) return
    if (viewShouldShow) {
      void window.api.ablesciShow()
    } else {
      void window.api.ablesciHide()
    }
  }, [attached, attachError, hasError, viewShouldShow])

  const refresh = useCallback(() => {
    void window.api.ablesciReload().then((result) => {
      if (result.state) setState(result.state)
    })
  }, [])

  const goBack = useCallback(() => {
    void window.api.ablesciGoBack().then((result) => {
      if (result.state) setState(result.state)
    })
  }, [])

  const goForward = useCallback(() => {
    void window.api.ablesciGoForward().then((result) => {
      if (result.state) setState(result.state)
    })
  }, [])

  const zoomIn = useCallback(() => {
    void window.api.ablesciZoomIn().then((result) => {
      if (result.state) setState(result.state)
    })
  }, [])

  const zoomOut = useCallback(() => {
    void window.api.ablesciZoomOut().then((result) => {
      if (result.state) setState(result.state)
    })
  }, [])

  const zoomReset = useCallback(() => {
    void window.api.ablesciZoomReset().then((result) => {
      if (result.state) setState(result.state)
    })
  }, [])

  const zoomPercent = useMemo(() => {
    // Chromium 缩放级别每 1 级约 1.2 倍，这里只做显示换算。
    return `${Math.round(Math.pow(1.2, state.zoom) * 100)}%`
  }, [state.zoom])

  const failingUrl = state.error ? (state.error.url || state.url || ABLESCI_HOME_URL) : ''
  const errorInfo = state.error ? describeBrowserError({ ...state.error, url: failingUrl }) : null
  const canOpenErrorExternal = /^https?:\/\//i.test(failingUrl)

  return (
    <div className="cw-browser-shell">
      <div className="cw-browser-toolbar" role="toolbar" aria-label="科研通浏览器工具">
        <div className="cw-browser-nav">
          <button
            type="button"
            className="cw-browser-icon"
            title="后退"
            aria-label="后退"
            disabled={!state.canGoBack}
            onClick={goBack}
          >
            ←
          </button>
          <button
            type="button"
            className="cw-browser-icon"
            title="前进"
            aria-label="前进"
            disabled={!state.canGoForward}
            onClick={goForward}
          >
            →
          </button>
          <button
            type="button"
            className="cw-browser-icon"
            title="刷新"
            aria-label="刷新"
            onClick={refresh}
          >
            ⟳
          </button>
        </div>

        <div className="cw-browser-address" title={state.url || 'https://www.ablesci.com/'}>
          {state.loading ? <span className="cw-browser-spinner" aria-hidden="true" /> : null}
          <span className="cw-browser-url">{state.url || 'https://www.ablesci.com/'}</span>
        </div>

        <div className="cw-browser-zoom">
          <button
            type="button"
            className="cw-browser-icon"
            title="缩小"
            aria-label="缩小"
            onClick={zoomOut}
          >
            −
          </button>
          <button
            type="button"
            className="cw-browser-zoom-value"
            title="重置缩放"
            aria-label="重置缩放"
            onClick={zoomReset}
          >
            {zoomPercent}
          </button>
          <button
            type="button"
            className="cw-browser-icon"
            title="放大"
            aria-label="放大"
            onClick={zoomIn}
          >
            +
          </button>
        </div>
      </div>

      <div className="cw-browser-frame" ref={frameRef}>
        {attachError ? (
          <div className="cw-browser-failure" role="alert">
            <strong>{attachError}</strong>
            <div className="cw-browser-failure-actions">
              <button type="button" onClick={() => void attach()}>重试</button>
              <button type="button" onClick={() => void window.api.ablesciOpenExternal(ABLESCI_HOME_URL)}>
                外部浏览器打开
              </button>
            </div>
          </div>
        ) : null}

        {!attachError && errorInfo ? (
          <div className="cw-browser-error-panel" role="alert">
            <div className="cw-browser-error-card">
              <div className="cw-browser-error-icon" aria-hidden="true">!</div>
              <strong className="cw-browser-error-title">{errorInfo.title}</strong>
              {failingUrl ? (
                <div className="cw-browser-error-url" title={failingUrl}>{failingUrl}</div>
              ) : null}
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
                <button type="button" className="primary" onClick={refresh}>重试</button>
                <button
                  type="button"
                  disabled={!canOpenErrorExternal}
                  onClick={() => { if (canOpenErrorExternal) void window.api.ablesciOpenExternal(failingUrl) }}
                >
                  用系统浏览器打开
                </button>
              </div>
              <div className="cw-browser-error-technical">错误详情：{errorInfo.technical}</div>
            </div>
          </div>
        ) : null}

        {!attachError && !errorInfo && !state.url ? (
          <div className="cw-browser-placeholder" role="status">
            <span className="cw-browser-spinner" aria-hidden="true" />
            <strong>{attached ? '正在加载科研通网站…' : '正在启动内置浏览器…'}</strong>
            {attached ? (
              <>
                <span>首次打开或网络较慢时可能需要十几秒，请稍候；加载中重复点刷新会中断请求。</span>
                <button
                  type="button"
                  className="cw-browser-placeholder-external"
                  onClick={() => void window.api.ablesciOpenExternal(ABLESCI_HOME_URL)}
                >
                  先用外部浏览器打开
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
