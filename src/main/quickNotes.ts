/**
 * 「随记」全局浮窗（主进程）：
 * - 全局快捷键（默认 Ctrl+Alt+N）在软件内外都能唤出；
 * - 独立置顶小窗加载渲染入口的 #quick-note 页面，与主界面共享 localStorage 中的随记数据；
 * - 阅读器侧栏「随记」新建时通过 IPC 打开并携带当前文献 / 文章上下文。
 */
import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron'
import { join } from 'node:path'
import type { QuickNoteContext } from '../shared/quickNoteTypes'

export const DEFAULT_QUICK_NOTE_HOTKEY = 'CommandOrControl+Alt+N'

let quickNoteWindow: BrowserWindow | null = null
let currentContext: QuickNoteContext | null = null
let hotkeyAccelerator = DEFAULT_QUICK_NOTE_HOTKEY
let hotkeyRegistered = false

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
  const win = new BrowserWindow({
    width: 460,
    height: 380,
    minWidth: 380,
    minHeight: 300,
    center: true,
    alwaysOnTop: true,
    backgroundColor: '#f7f6fb',
    title: 'CiteWeave · 随记',
    autoHideMenuBar: true,
    resizable: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  quickNoteWindow = win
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
  ipcMain.handle('quick-note:close', () => {
    if (quickNoteWindow && !quickNoteWindow.isDestroyed()) quickNoteWindow.close()
    return { ok: true }
  })
  ipcMain.handle('quick-note:hotkey-status', () => getQuickNoteHotkeyStatus())
}
