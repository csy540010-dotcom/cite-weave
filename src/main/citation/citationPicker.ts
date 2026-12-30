/**
 * 文档内选文献窗口（主进程）。
 *
 * 交互模型对齐 EndNote CWYW：Word 侧只放一个触发器，选择界面在独立进程里弹出，
 * 选中后写回 Word 光标处。两种触发方式：
 * - 全局快捷键（默认 Ctrl+Alt+I，被占用时自动尝试候选键）：Word 里零安装，按下即弹窗；
 * - 可选 VBA 宏：调用本地连接器的 /macro/pick，由宏自己写入文档（避免与 COM 抢占 Word 线程）。
 */
import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron'
import { join } from 'node:path'
import {
  DEFAULT_CITATION_HOTKEY,
  type CitationPickerOptions,
  type CitationPickerSubmit,
  type CitationRecordInput,
  type CitationSnapshotRecord
} from '../../shared/citationTypes'
import { getCitationSettings } from './citationService'
import { toCslItem } from './cslEngine'
import { getLibrarySnapshot } from './librarySnapshot'
import { buildCitationFieldCode } from './wordBridge'

export const DEFAULT_HOTKEY = DEFAULT_CITATION_HOTKEY

export type PickerResult = {
  records: CitationRecordInput[]
  text: string
  superscript: boolean
  styleId: string
  locale: string
}

/** 宏触发时的选文献会话：宏轮询状态，避免长时间阻塞 HTTP 请求。 */
export type PickerSession = {
  id: string
  status: 'pending' | 'done' | 'cancelled'
  /** 选中的文献（CSL-JSON），供宏直接写域。 */
  items: unknown[]
  /** 渲染好的引文文本。 */
  text: string
  superscript: boolean
  /** 写入文档的域代码。 */
  code: string
}

let pickerWindow: BrowserWindow | null = null
let pendingResolve: ((result: PickerResult | null) => void) | null = null
const optionsByWebContents = new Map<number, CitationPickerOptions>()
const sessions = new Map<string, PickerSession>()

/** 选文献窗口的初始参数。 */
function currentOptions(source: CitationPickerOptions['source']): CitationPickerOptions {
  const settings = getCitationSettings()
  return {
    source,
    styleId: settings.styleId,
    locale: settings.locale,
    superscript: settings.superscript,
    markerMode: settings.markerMode
  }
}

/** 按 ID 从文献库快照里取出记录（用于预填勾选）。 */
function resolvePreselected(ids?: string[]): CitationSnapshotRecord[] {
  if (!ids?.length) return []
  const snapshot = getLibrarySnapshot()
  const wanted = new Set(ids)
  return snapshot.filter((record) => wanted.has(record.id))
}

/**
 * 打开置顶的选文献窗口，等待用户确认或取消。
 * 返回用户选中的文献与已渲染的引文；取消或关闭窗口时返回 null。
 */
export async function openCitationPicker(
  options?: Partial<CitationPickerOptions>
): Promise<PickerResult | null> {
  // 同一时间只允许一个选文献窗口：已有窗口时复用它，并把新的检索条件推给它。
  if (pickerWindow && !pickerWindow.isDestroyed()) {
    const existing = pickerWindow
    existing.focus()
    const resolved: CitationPickerOptions = { ...currentOptions('hotkey'), ...options }
    if (!existing.isDestroyed()) {
      existing.webContents.send('citation-picker:options-changed', {
        ...resolved,
        preselectedRecords: resolvePreselected(resolved.preselected)
      })
    }
    return new Promise<PickerResult | null>((resolve) => {
      const previous = pendingResolve
      pendingResolve = (result) => {
        previous?.(null)
        resolve(result)
      }
    })
  }

  const resolved: CitationPickerOptions = { ...currentOptions('hotkey'), ...options }

  const win = new BrowserWindow({
    width: 640,
    height: 720,
    minWidth: 520,
    minHeight: 540,
    center: true,
    alwaysOnTop: true,
    backgroundColor: '#f7f6fb',
    title: 'CiteWeave · 插入引用文献',
    autoHideMenuBar: true,
    resizable: true,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  pickerWindow = win
  // webContents 在窗口关闭后就被销毁了，closed 回调里不能再取 win.webContents，
  // 因此先取出 id 存起来。
  const webContentsId = win.webContents.id
  optionsByWebContents.set(webContentsId, resolved)

  const result = new Promise<PickerResult | null>((resolve) => {
    pendingResolve = resolve
  })

  win.on('closed', () => {
    optionsByWebContents.delete(webContentsId)
    if (pickerWindow === win) pickerWindow = null
    pendingResolve?.(null)
    pendingResolve = null
  })

  win.once('ready-to-show', () => {
    if (win.isDestroyed()) return
    win.show()
    win.focus()
  })

  const hash = `citation-picker?source=${encodeURIComponent(resolved.source)}&styleId=${encodeURIComponent(
    resolved.styleId
  )}&locale=${encodeURIComponent(resolved.locale)}&superscript=${resolved.superscript ? '1' : '0'}&markerMode=${encodeURIComponent(
    resolved.markerMode ?? 'style'
  )}${resolved.keyword ? `&keyword=${encodeURIComponent(resolved.keyword)}` : ''}`

  if (process.env['ELECTRON_RENDERER_URL']) {
    await win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}#${hash}`)
  } else {
    await win.loadFile(join(__dirname, '../renderer/index.html'), { hash })
  }

  return result
}

/** 选文献窗口提交：把结果交给等待方。 */
export function handlePickerSubmit(payload: CitationPickerSubmit): void {
  const resolve = pendingResolve
  pendingResolve = null
  if (!resolve) return
  resolve({
    records: Array.isArray(payload?.records) ? payload.records : [],
    text: String(payload?.text ?? ''),
    superscript: Boolean(payload?.superscript),
    styleId: String(payload?.styleId ?? ''),
    locale: String(payload?.locale ?? '')
  })
}

/** 读取某个渲染窗口的选文献参数。 */
export function getPickerOptions(webContentsId: number): CitationPickerOptions | null {
  return optionsByWebContents.get(webContentsId) ?? null
}

/**
 * 宏触发：开一个选文献会话。
 * 宏运行时 Word 线程被占，COM 回插会 RPC 忙，因此由宏自己写文档；
 * 应用侧只负责弹窗与渲染，会话结果通过轮询取回。
 */
export async function openMacroPickerSession(keyword?: string): Promise<PickerSession> {
  const id = `pick-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const session: PickerSession = {
    id,
    status: 'pending',
    items: [],
    text: '',
    superscript: false,
    code: ''
  }
  sessions.set(id, session)
  // 只保留最近的会话，避免长时间运行后无限增长。
  if (sessions.size > 20) {
    const oldest = sessions.keys().next().value
    if (oldest) sessions.delete(oldest)
  }
  void (async () => {
    const result = await openCitationPicker({ source: 'macro', keyword })
    if (!result || !result.records.length) {
      session.status = 'cancelled'
      return
    }
    const items = result.records.map((record) => toCslItem(record))
    session.items = items
    session.text = result.text
    session.superscript = result.superscript
    session.code = buildCitationFieldCode({ items, properties: { noteIndex: 0 } })
    session.status = 'done'
  })()
  return session
}

/** 读取选文献会话状态。 */
export function getPickerSession(id: string): PickerSession | null {
  return sessions.get(id) ?? null
}

/** 关闭选文献窗口（应用退出时调用）。 */
export function closeCitationPicker(): void {
  if (pickerWindow && !pickerWindow.isDestroyed()) pickerWindow.close()
  pickerWindow = null
  pendingResolve = null
}

let hotkeyAccelerator = DEFAULT_HOTKEY

/**
 * 注册文档内选文献的全局快捷键。
 * 快捷键在系统级生效，因此在 Word / WPS 获得焦点时也能唤起选文献窗口。
 */
export function registerCitationHotkey(accelerator?: string): {
  accelerator: string
  registered: boolean
  message?: string
} {
  const target = (accelerator ?? hotkeyAccelerator).trim() || DEFAULT_HOTKEY
  if (target === hotkeyAccelerator) {
    try {
      if (globalShortcut.isRegistered(target)) {
        return { accelerator: target, registered: true }
      }
    } catch {
      // 查询失败时按未注册处理，继续走注册流程。
    }
  }
  let registered = false
  let message = ''
  try {
    registered = globalShortcut.register(target, () => {
      void triggerHotkeyPick()
    })
    if (!registered) {
      message = `快捷键 ${target} 注册失败，可能被其它软件占用。`
    }
  } catch (error) {
    message = error instanceof Error ? error.message : '快捷键注册失败。'
  }
  if (registered) {
    // 注册成功后再注销旧键，失败时保留原快捷键继续可用。
    if (hotkeyAccelerator && hotkeyAccelerator !== target) {
      try {
        globalShortcut.unregister(hotkeyAccelerator)
      } catch {
        // 未注册过时忽略。
      }
    }
    hotkeyAccelerator = target
  }
  return { accelerator: target, registered, message: message || undefined }
}

/** 当前快捷键。 */
export function getCitationHotkey(): string {
  return hotkeyAccelerator
}

/**
 * 查询当前快捷键的注册状态（不重新注册）。
 * 供界面显示真实状态：快捷键可能被别的程序占用，此时注册会失败。
 */
export function getCitationHotkeyStatus(): {
  accelerator: string
  registered: boolean
  message?: string
} {
  let registered = false
  try {
    registered = globalShortcut.isRegistered(hotkeyAccelerator)
  } catch {
    // 查询失败按未注册处理。
  }
  return {
    accelerator: hotkeyAccelerator,
    registered,
    message: registered
      ? undefined
      : `快捷键 ${hotkeyAccelerator} 当前不可用，可能被其它软件占用。`
  }
}

/**
 * 快捷键触发：弹窗选文献 → 由应用侧写入文档。
 * 这里没有宏在运行，可以安全地用 COM 操作 Word / WPS。
 */
export async function triggerHotkeyPick(): Promise<void> {
  if (!app.isReady()) return
  const result = await openCitationPicker({ source: 'hotkey' })
  if (!result || !result.records.length) return
  const { insertCitationIntoDocument } = await import('./citationService')
  const state = await insertCitationIntoDocument({
    text: result.text,
    superscript: result.superscript,
    records: result.records,
    styleId: result.styleId,
    locale: result.locale
  })
  if (!state.ready) {
    console.warn('[citation] 选文献后未能写入文档：', state.message)
  }
}

/** 注册选文献窗口相关 IPC。 */
export function registerCitationPickerHandlers(): void {
  ipcMain.handle('citation-picker:submit', (_event, payload: CitationPickerSubmit) => {
    handlePickerSubmit(payload)
    return { ok: true }
  })
  ipcMain.handle('citation-picker:options', (event) => {
    const options = getPickerOptions(event.sender.id) ?? currentOptions('window')
    return {
      ...options,
      preselectedRecords: resolvePreselected(options.preselected)
    }
  })
}
