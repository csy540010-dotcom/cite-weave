/**
 * 「随记」全局浮窗（主进程）：
 * - 全局快捷键（默认 Ctrl+Alt+N）在软件内外都能唤出；
 * - 独立置顶小窗加载渲染入口的 #quick-note 页面，与主界面共享 localStorage 中的随记数据；
 * - 阅读器侧栏「随记」新建时通过 IPC 打开并携带当前文献 / 文章上下文。
 */
import { app, BrowserWindow, globalShortcut, ipcMain, screen } from 'electron'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { QuickNoteContext } from '../shared/quickNoteTypes'

export const DEFAULT_QUICK_NOTE_HOTKEY = 'CommandOrControl+Alt+N'

/** 浮窗默认尺寸与最小尺寸（可自由拖拽缩放，大小与位置会记住）。 */
const DEFAULT_BOUNDS = { width: 520, height: 470 }
const MIN_BOUNDS = { width: 400, height: 340 }

type WindowBounds = { x: number; y: number; width: number; height: number }

let quickNoteWindow: BrowserWindow | null = null
let currentContext: QuickNoteContext | null = null
let hotkeyAccelerator = DEFAULT_QUICK_NOTE_HOTKEY
let hotkeyRegistered = false
let boundsTimer: NodeJS.Timeout | null = null

function boundsFilePath(): string {
  return join(app.getPath('userData'), 'quick-note-window.json')
}

function loadSavedBounds(): WindowBounds | null {
  try {
    const file = boundsFilePath()
    if (!existsSync(file)) return null
    const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<WindowBounds>
    const width = Math.max(MIN_BOUNDS.width, Math.round(Number(raw.width) || DEFAULT_BOUNDS.width))
    const height = Math.max(MIN_BOUNDS.height, Math.round(Number(raw.height) || DEFAULT_BOUNDS.height))
    const x = Math.round(Number(raw.x))
    const y = Math.round(Number(raw.y))
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return { x: 0, y: 0, width, height }
    }
    return { x, y, width, height }
  } catch {
    return null
  }
}

/** 校验保存的位置仍在某个显示器内（外接屏拔掉后回到主屏，避免窗口跑到屏幕外）。 */
function ensureVisibleBounds(bounds: WindowBounds): { bounds: WindowBounds; centered: boolean } {
  try {
    const displays = screen.getAllDisplays()
    const visible = displays.some((display) => {
      const area = display.workArea
      const overlapX = Math.min(bounds.x + bounds.width, area.x + area.width) - Math.max(bounds.x, area.x)
      const overlapY = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y)
      return overlapX >= 120 && overlapY >= 80
    })
    if (visible) return { bounds, centered: false }
  } catch {
    /* ignore */
  }
  return { bounds: { x: 0, y: 0, width: bounds.width, height: bounds.height }, centered: true }
}

function persistBounds(win: BrowserWindow): void {
  try {
    if (win.isDestroyed() || win.isMinimized()) return
    // 最大化时记录还原后的普通窗口尺寸，避免下次打开直接撑满屏幕。
    writeFileSync(boundsFilePath(), JSON.stringify(win.getNormalBounds()))
  } catch {
    /* 写入失败时下次使用默认位置 */
  }
}

function scheduleBoundsPersist(win: BrowserWindow): void {
  if (boundsTimer) clearTimeout(boundsTimer)
  boundsTimer = setTimeout(() => {
    boundsTimer = null
    persistBounds(win)
  }, 300)
}

function sanitizeContext(value: unknown): QuickNoteContext {
  const raw = (value && typeof value === 'object' ? value : {}) as Partial<QuickNoteContext>
  const kind = raw.kind === 'library' || raw.kind === 'article' ? raw.kind : 'standalone'
  return {
    kind,
    ...(typeof raw.recordId === 'string' && raw.recordId ? { recordId: raw.recordId.slice(0, 160) } : {}),
    ...(typeof raw.docKey === 'string' && raw.docKey ? { docKey: raw.docKey.slice(0, 200) } : {}),
    ...(typeof raw.title === 'string' && raw.title ? { title: raw.title.slice(0, 300) } : {}),
    ...(Number.isFinite(Number(raw.page)) && Number(raw.page) > 0 ? { page: Number(raw.page) } : {}),
    ...(typeof raw.text === 'string' && raw.text ? { text: raw.text.slice(0, 20_000) } : {})
  }
}

/** 打开 / 聚焦随记浮窗；携带上下文时同步给已打开的窗口。 */
export async function openQuickNoteWindow(context?: QuickNoteContext): Promise<void> {
  if (!app.isReady()) return
  const nextContext = sanitizeContext(context)
  currentContext = nextContext
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) {
    quickNoteWindow.webContents.send('quick-note:context-changed', nextContext)
    if (quickNoteWindow.isMinimized()) quickNoteWindow.restore()
    quickNoteWindow.show()
    quickNoteWindow.focus()
    return
  }
  const saved = loadSavedBounds()
  const placed = saved ? ensureVisibleBounds(saved) : null
  const win = new BrowserWindow({
    width: placed?.bounds.width ?? DEFAULT_BOUNDS.width,
    height: placed?.bounds.height ?? DEFAULT_BOUNDS.height,
    ...(placed ? { x: placed.bounds.x, y: placed.bounds.y } : {}),
    minWidth: MIN_BOUNDS.width,
    minHeight: MIN_BOUNDS.height,
    ...(placed && !placed.centered ? {} : { center: true }),
    frame: false,
    thickFrame: true,
    roundedCorners: true,
    hasShadow: true,
    alwaysOnTop: true,
    backgroundColor: '#f7f6fb',
    title: 'CiteWeave · 随记',
    autoHideMenuBar: true,
    resizable: true,
    maximizable: true,
    fullscreenable: false,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  quickNoteWindow = win
  // 页面标题默认是「Electron」，保持窗口标题为「CiteWeave · 随记」。
  win.on('page-title-updated', (event) => event.preventDefault())
  win.on('resize', () => scheduleBoundsPersist(win))
  win.on('move', () => scheduleBoundsPersist(win))
  win.on('close', () => {
    if (boundsTimer) {
      clearTimeout(boundsTimer)
      boundsTimer = null
    }
    persistBounds(win)
  })
  win.on('closed', () => {
    if (quickNoteWindow === win) quickNoteWindow = null
  })
  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    win.show()
    win.focus()
  })
  const hash = 'quick-note'
  if (process.env['ELECTRON_RENDERER_URL']) {
    await win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#${hash}`)
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'), { hash })
  }
}

export function closeQuickNoteWindow(): void {
  if (quickNoteWindow && !quickNoteWindow.isDestroyed()) quickNoteWindow.close()
  quickNoteWindow = null
}

/** 注册全局快捷键（软件内外均可唤出）。 */
export function registerQuickNoteHotkey(accelerator?: string): {
  accelerator: string
  registered: boolean
  message?: string
} {
  const target = (accelerator ?? hotkeyAccelerator).trim() || DEFAULT_QUICK_NOTE_HOTKEY
  if (hotkeyAccelerator && hotkeyAccelerator !== target && hotkeyRegistered) {
    try {
      globalShortcut.unregister(hotkeyAccelerator)
    } catch {
      /* ignore */
    }
  }
  let message = ''
  try {
    hotkeyRegistered = globalShortcut.register(target, () => {
      void openQuickNoteWindow({ kind: 'standalone' })
    })
    if (hotkeyRegistered) hotkeyAccelerator = target
    else message = `快捷键 ${target} 注册失败，可能被其它软件占用。`
  } catch (error) {
    hotkeyRegistered = false
    message = error instanceof Error ? error.message : '快捷键注册失败。'
  }
  return { accelerator: hotkeyAccelerator, registered: hotkeyRegistered, message: message || undefined }
}

export function getQuickNoteHotkeyStatus(): { accelerator: string; registered: boolean; message?: string } {
  let registered = hotkeyRegistered
  try {
    registered = registered || globalShortcut.isRegistered(hotkeyAccelerator)
  } catch {
    /* ignore */
  }
  return {
    accelerator: hotkeyAccelerator,
    registered,
    message: registered ? undefined : `快捷键 ${hotkeyAccelerator} 当前不可用，可能被其它软件占用。`
  }
}

export function registerQuickNoteHandlers(): void {
  ipcMain.handle('quick-note:open', (_event, context?: QuickNoteContext) => {
    void openQuickNoteWindow(context)
    return { ok: true }
  })
  ipcMain.handle('quick-note:context', () => currentContext ?? { kind: 'standalone' })
  ipcMain.handle('quick-note:minimize', () => {
    if (quickNoteWindow && !quickNoteWindow.isDestroyed()) quickNoteWindow.minimize()
    return { ok: true }
  })
  ipcMain.handle('quick-note:toggle-maximize', () => {
    if (!quickNoteWindow || quickNoteWindow.isDestroyed()) return { ok: true, maximized: false }
    if (quickNoteWindow.isMaximized()) quickNoteWindow.unmaximize()
    else quickNoteWindow.maximize()
    return { ok: true, maximized: quickNoteWindow.isMaximized() }
  })
  ipcMain.handle('quick-note:close', () => {
    if (quickNoteWindow && !quickNoteWindow.isDestroyed()) quickNoteWindow.close()
    return { ok: true }
  })
  ipcMain.handle('quick-note:hotkey-status', () => getQuickNoteHotkeyStatus())
  // 浮窗里点击文献库链接：转到主窗口定位对应文献 / 文章。
  ipcMain.handle('quick-note:open-link', (_event, rawHref: unknown) => {
    const href = String(rawHref || '').trim()
    if (!/^citeweave:\/\/(?:library|article)\/[A-Za-z0-9_.:-]{1,120}$/.test(href)) return { ok: false }
    const targets = BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed() && win !== quickNoteWindow)
    const target = targets.find((win) => win.isVisible()) ?? targets[0]
    if (!target) return { ok: false }
    target.webContents.send('app:open-link', href)
    if (target.isMinimized()) target.restore()
    target.show()
    target.focus()
    return { ok: true }
  })
}
