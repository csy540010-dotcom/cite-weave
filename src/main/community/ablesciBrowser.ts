/**
 * 科研通内置浏览器服务（WebContentsView）。
 *
 * 边界：
 * - 只作为普通网页浏览器使用，不做自动化、不注入脚本、不抓取 DOM、不读取 Cookie。
 * - 使用独立持久化 Session，登录状态由站点自己维护。
 * - 科研通站内链接在视图内导航，外部网站交给系统默认浏览器。
 * - 不修改 webSecurity；渲染进程 sandbox:false 与主窗口保持一致（本机环境默认
 *   沙箱无法启动渲染进程，导致 ERR_FAILED (-2)）。
 */

import { BrowserWindow, WebContentsView, ipcMain, session, shell } from 'electron'

export const ABLESCI_HOME_URL = 'https://www.ablesci.com/'
const ABLESCI_PARTITION = 'persist:ablesci-community'
// 与通用浏览器一致使用常规 Chrome UA，避免站点按 Electron 标识返回较慢或异常页面。
const CHROME_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '120.0.0.0'} Safari/537.36`

type LoadUrlError = { code: number; description: string; url: string }

/** 解析 Electron loadURL 拒绝的错误：形如 `ERR_CONNECTION_RESET (-101) loading 'https://...'`。 */
function parseLoadUrlError(error: unknown, fallbackUrl: string): LoadUrlError {
  const message = String((error as { message?: string } | null)?.message ?? error ?? '')
  const codeMatch = message.match(/\((-\d+)\)/)
  const nameMatch = message.match(/ERR_[A-Z0-9_]+/i)
  const urlMatch = message.match(/loading '([^']+)'/)
  return {
    code: codeMatch ? Number(codeMatch[1]) : -1,
    description: nameMatch ? nameMatch[0].toUpperCase() : message || '加载失败',
    url: urlMatch ? urlMatch[1] : fallbackUrl
  }
}

/** 被新导航取代（-3）或被下载/重定向中止（-27）不是真正的加载失败。 */
function isAbortLoadError(info: { code: number; description: string }): boolean {
  return info.code === -3 || info.code === -27 || info.description === 'ERR_ABORTED'
}

const MIN_ZOOM = -3
const MAX_ZOOM = 5
const ZOOM_STEP = 0.5

export type AblesciBrowserState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
}

function isAbleSciUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
    const host = parsed.hostname.toLowerCase()
    return host === 'ablesci.com' || host.endsWith('.ablesci.com')
  } catch {
    return false
  }
}

function isInternalUrl(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol
    return protocol === 'about:' || protocol === 'data:' || protocol === 'blob:' || protocol === 'javascript:'
  } catch {
    return false
  }
}

/** 外部链接交给系统默认浏览器；只放行 http/https/mailto。 */
function openInSystemBrowser(rawUrl: string): void {
  try {
    const protocol = new URL(rawUrl).protocol
    if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'mailto:') return
  } catch {
    return
  }
  void shell.openExternal(rawUrl).catch((error) => {
    console.error('[CiteWeave AbleSci] 打开外部链接失败', error)
  })
}

type Logger = (message: string, ...args: unknown[]) => void

export class AblesciBrowser {
  private hostWindow: BrowserWindow | null = null
  private view: WebContentsView | null = null
  private partition: ReturnType<typeof session.fromPartition> | null = null
  private zoom = 0
  private lastError: AblesciBrowserState['error'] = null
  private attachToken = 0
  /** 视图是否被隐藏：加载占位/错误说明显示期间保持隐藏，避免原生视图盖住 DOM 或只露出空白。 */
  private hidden = false
  private lastVisibleBounds: { x: number; y: number; width: number; height: number } = { x: 0, y: 0, width: 0, height: 0 }

  constructor(private readonly log: Logger) {}

  private ensureSession(): ReturnType<typeof session.fromPartition> {
    if (!this.partition) {
      this.partition = session.fromPartition(ABLESCI_PARTITION)
    }
    return this.partition
  }

  private buildState(loading = false): AblesciBrowserState {
    const wc = this.view?.webContents
    return {
      url: wc?.getURL() ?? '',
      title: wc?.getTitle() ?? '',
      loading,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
      zoom: this.zoom,
      error: this.lastError
    }
  }

  private emitState(loading = false): void {
    const webContents = this.hostWindow?.webContents
    if (!webContents || webContents.isDestroyed()) return
    webContents.send('ablesci:state', this.buildState(loading))
  }

  private createView(): WebContentsView {
    const partition = this.ensureSession()
    const view = new WebContentsView({
      webPreferences: {
        session: partition,
        contextIsolation: true,
        nodeIntegration: false,
        // 与主窗口保持一致：本机环境默认沙箱无法启动渲染进程。
        sandbox: false,
        // 不注入任何预加载脚本，不修改 webSecurity 等安全设置。
        webSecurity: true
      }
    })

    const wc = view.webContents
    wc.setUserAgent(CHROME_USER_AGENT)

    // 外部网站交给系统默认浏览器，不在内置视图中打开。
    wc.setWindowOpenHandler((details) => {
      if (isInternalUrl(details.url)) return { action: 'deny' }
      openInSystemBrowser(details.url)
      return { action: 'deny' }
    })

    // 主框架导航拦截：科研通站内放行，其余交给系统浏览器。
    wc.on('will-navigate', (event, url) => {
      if (isInternalUrl(url) || isAbleSciUrl(url)) return
      event.preventDefault()
      openInSystemBrowser(url)
    })

    // 服务端重定向到外部站点同样交给系统浏览器。
    wc.on('will-redirect', (event, url) => {
      if (isInternalUrl(url) || isAbleSciUrl(url)) return
      event.preventDefault()
      openInSystemBrowser(url)
    })

    wc.on('did-start-loading', () => {
      this.lastError = null
      this.emitState(true)
    })

    wc.on('did-stop-loading', () => {
      this.emitState(false)
    })

    wc.on('did-navigate', () => this.emitState(wc.isLoading()))
    wc.on('did-navigate-in-page', () => this.emitState(wc.isLoading()))
    wc.on('page-title-updated', () => this.emitState(wc.isLoading()))

    wc.on('did-finish-load', () => {
      // 加载失败时 Chromium 也会加载内置错误页并触发 did-finish-load；
      // 此时必须保留 did-fail-load 记录的错误，旧错误在下次 did-start-loading 时清除。
      this.emitState(false)
    })

    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      // 子资源失败不影响主页面状态；取消/中断类错误码不算加载失败。
      if (!isMainFrame) return
      if (errorCode === -3 || errorCode === -27) return
      this.log('[CiteWeave AbleSci] 页面加载失败', errorCode, errorDescription, validatedURL)
      this.lastError = {
        code: errorCode,
        description: errorDescription || '加载失败',
        url: validatedURL || ''
      }
      this.emitState(false)
    })

    wc.on('render-process-gone', (_event, details) => {
      this.log('[CiteWeave AbleSci] 渲染进程退出', details.reason, details.exitCode)
      this.lastError = {
        code: -1,
        description: '页面进程异常退出',
        url: wc.getURL()
      }
      this.emitState(false)
    })

    return view
  }

  /**
   * 将内置浏览器视图附着到主窗口并显示在指定矩形区域。
   * bounds 使用窗口内容区坐标（DIP）。
   */
  attach(hostWindow: BrowserWindow, bounds: { x: number; y: number; width: number; height: number }): AblesciBrowserState {
    this.attachToken += 1
    const token = this.attachToken

    if (this.hostWindow && this.hostWindow !== hostWindow && this.view) {
      try {
        this.hostWindow.contentView.removeChildView(this.view)
      } catch {
        // 忽略已销毁窗口
      }
    }

    this.hostWindow = hostWindow
    if (!this.view) {
      this.view = this.createView()
      hostWindow.contentView.addChildView(this.view)
      this.zoom = 0
      this.lastError = null
      // 页面提交前保持隐藏，由渲染层先显示「正在加载」占位，避免露出大片空白。
      this.hidden = true
      this.view.webContents.setZoomLevel(0)
      this.view.webContents.loadURL(ABLESCI_HOME_URL).catch((error) => {
        const info = parseLoadUrlError(error, ABLESCI_HOME_URL)
        if (token !== this.attachToken) return
        this.log('[CiteWeave AbleSci] 首次加载失败', error)
        if (isAbortLoadError(info) || this.lastError) return
        this.lastError = info
        this.emitState(false)
      })
    } else {
      // 同一窗口重复 attach 时视图已附着，无需重复 addChildView。
      try {
        const children = hostWindow.contentView.children
        if (!children.includes(this.view)) hostWindow.contentView.addChildView(this.view)
      } catch {
        // 忽略
      }
    }

    this.setBounds(bounds)
    if (!this.hidden) this.view.webContents.focus()
    const state = this.buildState(this.view.webContents.isLoading())
    this.emitState(state.loading)
    return state
  }

  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    if (!this.view) return
    const clamped = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height))
    }
    if (clamped.width > 0 && clamped.height > 0) this.lastVisibleBounds = clamped
    // 隐藏状态下只记录目标区域，不把视图重新显示出来（尺寸变化也不能破坏占位/错误说明）。
    if (this.hidden) {
      this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
      return
    }
    this.view.setBounds(clamped)
  }

  show(): void {
    if (!this.view) return
    this.hidden = false
    this.setBounds(this.lastVisibleBounds)
    this.view.webContents.focus()
    this.emitState(this.view.webContents.isLoading())
  }

  hide(): void {
    if (!this.view) return
    // 隐藏视图：把 bounds 收为 0，避免遮挡渲染层其他界面或露出空白。
    this.hidden = true
    const current = this.view.getBounds()
    if (current.width > 0 && current.height > 0) this.lastVisibleBounds = current
    this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
  }

  destroy(): void {
    this.attachToken += 1
    if (this.view) {
      try {
        this.hostWindow?.contentView.removeChildView(this.view)
      } catch {
        // 忽略已销毁窗口
      }
      try {
        this.view.webContents.close()
      } catch {
        // 忽略
      }
    }
    this.view = null
    this.hostWindow = null
    this.lastVisibleBounds = { x: 0, y: 0, width: 0, height: 0 }
    this.zoom = 0
    this.lastError = null
    this.hidden = false
  }

  getState(): AblesciBrowserState {
    return this.buildState(this.view?.webContents.isLoading() ?? false)
  }

  goBack(): AblesciBrowserState {
    const wc = this.view?.webContents
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    this.emitState()
    return this.getState()
  }

  goForward(): AblesciBrowserState {
    const wc = this.view?.webContents
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    this.emitState()
    return this.getState()
  }

  reload(): AblesciBrowserState {
    const wc = this.view?.webContents
    if (wc) {
      // 正在加载时不要重新 loadURL：首次打开较慢，重复刷新会中止当前导航并让页面卡在空白。
      if (wc.isLoading()) {
        this.emitState(true)
        return this.getState()
      }
      const failingUrl = this.lastError?.url && isAbleSciUrl(this.lastError.url) ? this.lastError.url : ''
      this.lastError = null
      const currentUrl = wc.getURL()
      // 失败页网址不是科研通（或当前仍是错误页地址）时回到科研通首页，避免反复重试坏地址。
      const targetUrl = failingUrl || (isAbleSciUrl(currentUrl) ? currentUrl : ABLESCI_HOME_URL)
      if (currentUrl && targetUrl === currentUrl && isAbleSciUrl(currentUrl)) {
        wc.reload()
      } else {
        wc.loadURL(targetUrl).catch((error) => {
          const info = parseLoadUrlError(error, targetUrl)
          this.log('[CiteWeave AbleSci] 重新加载失败', error)
          if (isAbortLoadError(info) || this.lastError) return
          this.lastError = info
          this.emitState(false)
        })
      }
    }
    this.emitState(true)
    return this.getState()
  }

  stop(): AblesciBrowserState {
    this.view?.webContents.stop()
    this.emitState(false)
    return this.getState()
  }

  zoomIn(): AblesciBrowserState {
    return this.applyZoom(ZOOM_STEP)
  }

  zoomOut(): AblesciBrowserState {
    return this.applyZoom(-ZOOM_STEP)
  }

  resetZoom(): AblesciBrowserState {
    this.zoom = 0
    this.view?.webContents.setZoomLevel(0)
    this.emitState()
    return this.getState()
  }

  private applyZoom(delta: number): AblesciBrowserState {
    if (!this.view) return this.getState()
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((this.zoom + delta).toFixed(2))))
    this.view.webContents.setZoomLevel(this.zoom)
    this.emitState()
    return this.getState()
  }

  /** 主窗口回到前台时恢复视图焦点。 */
  focus(): void {
    this.view?.webContents.focus()
  }
}

let instance: AblesciBrowser | null = null

export function getAblesciBrowser(): AblesciBrowser {
  if (!instance) {
    instance = new AblesciBrowser((message, ...args) => console.log(message, ...args))
  }
  return instance
}

/** 从 IPC event.sender 反查所属主窗口。 */
function resolveHostWindow(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): BrowserWindow | null {
  const browserWindow = BrowserWindow.fromWebContents(event.sender)
  if (browserWindow && !browserWindow.isDestroyed()) return browserWindow
  return null
}

type BoundsPayload = { x: number; y: number; width: number; height: number }

function sanitizeBounds(payload: unknown): BoundsPayload | null {
  if (!payload || typeof payload !== 'object') return null
  const value = payload as Record<string, unknown>
  const nums = ['x', 'y', 'width', 'height'].map((key) => Number(value[key]))
  if (nums.some((n) => !Number.isFinite(n))) return null
  return { x: nums[0], y: nums[1], width: nums[2], height: nums[3] }
}

export function registerAblesciBrowserHandlers(): void {
  const browser = getAblesciBrowser()

  ipcMain.handle('ablesci:attach', (event, payload: unknown) => {
    const hostWindow = resolveHostWindow(event)
    const bounds = sanitizeBounds(payload)
    if (!hostWindow) {
      return { ok: false, error: '找不到宿主窗口。' }
    }
    if (!bounds) {
      return { ok: false, error: '浏览器区域参数无效。' }
    }
    const state = browser.attach(hostWindow, bounds)
    return { ok: true, state }
  })

  ipcMain.handle('ablesci:set-bounds', (event, payload: unknown) => {
    const bounds = sanitizeBounds(payload)
    if (!bounds) return { ok: false }
    if (!resolveHostWindow(event)) return { ok: false }
    browser.setBounds(bounds)
    return { ok: true }
  })

  ipcMain.handle('ablesci:show', () => {
    browser.show()
    return { ok: true, state: browser.getState() }
  })

  ipcMain.handle('ablesci:hide', () => {
    browser.hide()
    return { ok: true }
  })

  ipcMain.handle('ablesci:go-back', () => ({ ok: true, state: browser.goBack() }))
  ipcMain.handle('ablesci:go-forward', () => ({ ok: true, state: browser.goForward() }))
  ipcMain.handle('ablesci:reload', () => ({ ok: true, state: browser.reload() }))
  ipcMain.handle('ablesci:stop', () => ({ ok: true, state: browser.stop() }))
  ipcMain.handle('ablesci:zoom-in', () => ({ ok: true, state: browser.zoomIn() }))
  ipcMain.handle('ablesci:zoom-out', () => ({ ok: true, state: browser.zoomOut() }))
  ipcMain.handle('ablesci:zoom-reset', () => ({ ok: true, state: browser.resetZoom() }))
  ipcMain.handle('ablesci:get-state', () => ({ ok: true, state: browser.getState() }))
  ipcMain.handle('ablesci:destroy', () => {
    browser.destroy()
    return { ok: true }
  })

  // 页面加载失败时，动作仍由用户触发：重试或外部浏览器打开。
  ipcMain.handle('ablesci:open-external', (_event, rawUrl: unknown) => {
    if (typeof rawUrl !== 'string') return { opened: false }
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
        return { opened: false }
      }
    } catch {
      return { opened: false }
    }
    openInSystemBrowser(rawUrl)
    return { opened: true }
  })

  // 兼容旧入口：在系统浏览器中打开科研通首页。
  ipcMain.handle('community:open-ablesci', () => {
    openInSystemBrowser(ABLESCI_HOME_URL)
    return { opened: true }
  })

  ipcMain.handle('community:open-external-url', (_event, rawUrl: unknown) => {
    if (typeof rawUrl !== 'string') return { opened: false }
    try {
      const parsed = new URL(rawUrl)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
        return { opened: false }
      }
    } catch {
      return { opened: false }
    }
    openInSystemBrowser(rawUrl)
    return { opened: true }
  })
}
