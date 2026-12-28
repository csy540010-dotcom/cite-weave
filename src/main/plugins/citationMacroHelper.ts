/**
 * 官方可选插件「引用宏助手」（主进程）。
 *
 * 职责：只读检测 Word / WPS 中是否已经安装 CiteWeave 宏，并在用户打开
 * 办公软件后自动刷新状态。
 *
 * 安全边界：
 * - 全程只读：不写注册表、不导入 VBA 模块、不修改用户的模板或 Office 配置；
 * - 不依赖「信任对 VBA 工程对象模型的访问」，靠扫描模板里的 VBA 工程判断，
 *   Word 与 WPS 通用；
 * - 未安装 / 未启用该插件时，所有 IPC 直接拒绝，不影响其它功能。
 */
import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, win32 } from 'node:path'
import type {
  CitationMacroStatus,
  OfficeSuiteKind,
  OfficeSuiteStatus
} from '../../shared/citationMacroTypes'
import { OFFICIAL_PLUGIN_IDS } from '../../shared/pluginTypes'
import { isPluginEnabled } from './pluginStore'
import { readZipEntries } from './zoteroXpi'

/** 宏模块名（在模板的 VBA 工程 PROJECT 流里以明文出现）。 */
const MACRO_MARKER = 'CiteWeave'
/** 判定为「可能包含宏」的模板扩展名。 */
const TEMPLATE_EXTENSIONS = ['.dotm', '.dot', '.docm', '.doc', '.dotx']
/** 轮询间隔：足够快地感知「刚打开 Word」，又不至于频繁扫盘。 */
const WATCH_INTERVAL_MS = 12_000
/** 单个模板文件大小上限（只读头部，避免超大文件拖慢检测）。 */
const MAX_TEMPLATE_BYTES = 64 * 1024 * 1024
/** 每个目录最多递归深度。 */
const MAX_SCAN_DEPTH = 4
/** 每个目录最多检查的模板数量。 */
const MAX_TEMPLATES_PER_DIR = 40
/** 安装路径缓存有效期。 */
const INSTALL_PATH_TTL_MS = 5 * 60 * 1000

function pluginRoot(): string {
  return join(app.getPath('userData'), 'plugins')
}

function isHelperEnabled(): boolean {
  return isPluginEnabled(pluginRoot(), OFFICIAL_PLUGIN_IDS.citationMacroHelper)
}

/** 用户目录（不同 Windows 语言下 APPDATA 位置一致）。 */
function appData(): string {
  return process.env['APPDATA'] || join(homedir(), 'AppData', 'Roaming')
}

// ===== 注册表读取 =====

/**
 * 注册表 OEM 代码页 → 可用编码名。
 *
 * reg.exe 按控制台 OEM 代码页输出，中文系统通常是 GBK(936)。
 */
const OEM_ENCODINGS: Record<number, string> = {
  936: 'gb18030',
  949: 'euc-kr',
  950: 'big5',
  932: 'shift_jis',
  1252: 'windows-1252',
  866: 'ibm866',
  65001: 'utf-8'
}

/** 系统 OEM 代码页所在键（用 win32 拼接，避免手写反斜杠转义）。 */
const OEM_CODEPAGE_KEY = win32.join(
  'HKLM',
  'SYSTEM',
  'CurrentControlSet',
  'Control',
  'Nls',
  'CodePage'
)

let oemEncoding: string | null = null

/** 取系统 OEM 代码页对应的编码名（读一次后缓存）。 */
function getOemEncoding(): string {
  if (oemEncoding) return oemEncoding
  oemEncoding = 'windows-1252'
  try {
    const buffer = execFileSync('reg.exe', ['query', OEM_CODEPAGE_KEY, '/v', 'OEMCP'], {
      encoding: 'buffer',
      timeout: 4000,
      windowsHide: true
    })
    const text = buffer.toString('latin1')
    // OEMCP 可能是 REG_DWORD（0x3a8）或 REG_SZ（936）两种写法。
    const match = text.match(/OEMCP\s+REG_[A-Z_]+\s+(?:0x([0-9a-f]+)|(\d+))/i)
    if (match) {
      const codePage = match[1]
        ? Number.parseInt(match[1], 16)
        : Number.parseInt(match[2], 10)
      oemEncoding = OEM_ENCODINGS[codePage] ?? 'windows-1252'
    }
  } catch {
    // 读不到就退回 windows-1252（纯 ASCII 路径不受影响）。
  }
  return oemEncoding
}

/**
 * 读取注册表原始字节。
 *
 * 必须直接调用 reg.exe：键路径里有空格（App Paths），经 cmd.exe /c 转发会被
 * 引号剥离，实测直接报「无效语法」。
 */
function queryRegBuffer(key: string, valueName?: string): Buffer | undefined {
  const args = ['query', key]
  if (valueName) args.push('/v', valueName)
  else args.push('/ve')
  try {
    return execFileSync('reg.exe', args, {
      encoding: 'buffer',
      timeout: 4000,
      windowsHide: true
    })
  } catch {
    return undefined
  }
}

/**
 * 解码注册表输出，给出候选文本。
 *
 * reg.exe 的输出编码跟随控制台代码页，会在 UTF-8 与系统 OEM 码页（中文系统为
 * GBK）之间漂移，固定按某一种解码都不可靠；这里把可能的编码都列出来，由调用方
 * 结合实际路径校验后再采信。
 */
function decodeRegBuffer(buffer: Buffer): string[] {
  const candidates: string[] = []
  try {
    candidates.push(new TextDecoder('utf-8', { fatal: true }).decode(buffer))
  } catch {
    // 不是合法 UTF-8（例如 GBK 输出），交给下面的 OEM 码页处理。
  }
  try {
    candidates.push(new TextDecoder(getOemEncoding()).decode(buffer))
  } catch {
    // 该编码在当前运行时不可用时忽略。
  }
  candidates.push(buffer.toString('latin1'))
  return candidates
}

/** 安装目录缓存：注册表查询有开销，而安装路径极少变化。 */
const installPathCache = new Map<string, { value?: string; at: number }>()

/**
 * 读取注册表里的 App Paths（用于定位 Word / WPS 安装目录）。
 *
 * 同一台机器上 reg.exe 的输出编码会在 UTF-8 与 GBK 之间漂移，所以这里按候选
 * 编码逐个尝试，并用「路径是否对应到真实文件」来判定哪个解码是对的。
 */
function readAppPath(exe: string): string | undefined {
  if (process.platform !== 'win32') return undefined
  const cached = installPathCache.get(exe)
  if (cached && Date.now() - cached.at < INSTALL_PATH_TTL_MS) return cached.value
  const key = win32.join('SOFTWARE', 'Microsoft', 'Windows', 'CurrentVersion', 'App Paths')
  let fallback: string | undefined
  for (const root of ['HKLM', 'HKCU']) {
    const buffer = queryRegBuffer(win32.join(root, key, exe))
    if (!buffer) continue
    for (const text of decodeRegBuffer(buffer)) {
      const match = text.match(/REG_(?:SZ|EXPAND_SZ)\s+(.+)/)
      if (!match) continue
      const found = match[1].trim()
      if (!found) continue
      // 路径能对应到真实文件才采信，避免编码猜错时返回乱码路径。
      if (existsSync(found)) {
        installPathCache.set(exe, { value: found, at: Date.now() })
        return found
      }
      if (!fallback) fallback = found
    }
  }
  installPathCache.set(exe, { value: fallback, at: Date.now() })
  return fallback
}

/** 进程是否在运行（用 tasklist，避免常驻 PowerShell）。 */
function isProcessRunning(names: string[]): boolean {
  if (process.platform !== 'win32') return false
  for (const name of names) {
    try {
      const output = execFileSync('tasklist.exe', ['/FI', `IMAGENAME eq ${name}`, '/NH'], {
        encoding: 'utf8',
        timeout: 4000,
        windowsHide: true
      })
      if (output.toLowerCase().includes(name.toLowerCase())) return true
    } catch {
      // 查询失败按未运行处理。
    }
  }
  return false
}

// ===== 模板扫描 =====

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.')
  return index >= 0 ? name.slice(index).toLowerCase() : ''
}

/** Office 正在使用的临时文件（~$ 开头）不是模板。 */
function isTemplateFile(name: string): boolean {
  if (name.startsWith('~$')) return false
  return TEMPLATE_EXTENSIONS.includes(extensionOf(name))
}

/** 目录里是否存在模板文件（只取一层，够用且快）。 */
function hasTemplateIn(dir: string): boolean {
  try {
    return readdirSync(dir, { withFileTypes: true }).some(
      (entry) => entry.isFile() && isTemplateFile(entry.name)
    )
  } catch {
    return false
  }
}

/** 收集目录下的模板文件（含有限递归）。 */
function collectTemplates(dir: string, depth = 0): string[] {
  if (depth > MAX_SCAN_DEPTH) return []
  let entries: string[]
  try {
    entries = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && isTemplateFile(entry.name))
      .map((entry) => join(dir, entry.name))
  } catch {
    return []
  }
  if (entries.length >= MAX_TEMPLATES_PER_DIR) return entries.slice(0, MAX_TEMPLATES_PER_DIR)
  let subDirs: string[]
  try {
    subDirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name))
  } catch {
    return entries
  }
  for (const sub of subDirs) {
    entries = entries.concat(collectTemplates(sub, depth + 1))
    if (entries.length >= MAX_TEMPLATES_PER_DIR) break
  }
  return entries.slice(0, MAX_TEMPLATES_PER_DIR)
}

/** 二进制里是否出现宏标记（同时匹配 ASCII 与 UTF-16LE）。 */
function containsMacroMarker(buffer: Buffer): boolean {
  if (buffer.includes(MACRO_MARKER, 0, 'latin1')) return true
  const wide = Buffer.from(MACRO_MARKER, 'utf16le')
  return buffer.includes(wide, 0, 'latin1')
}

/**
 * 判断一个模板文件里是否带有 CiteWeave 宏模块。
 * .dotm / .docm 是 ZIP，需取出内部的 vbaProject.bin；
 * .dot / .doc 是 OLE 复合文档，模块名以明文出现在流里，整体扫描即可。
 */
function templateHasMacro(file: string): boolean {
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > MAX_TEMPLATE_BYTES) return false
    const buffer = readFileSync(file)
    if (containsMacroMarker(buffer)) return true
    if (
      extensionOf(file) === '.dotm' ||
      extensionOf(file) === '.docm' ||
      extensionOf(file) === '.dotx'
    ) {
      const archive = readZipEntries(buffer)
      const project = archive.get('word/vbaProject.bin')
      if (project && containsMacroMarker(project)) return true
    }
  } catch {
    // 读不到就当作没有宏，不影响其它模板的检测。
  }
  return false
}

/** Word 的模板目录。 */
function wordTemplateDirs(): string[] {
  const dirs = [
    join(appData(), 'Microsoft', 'Templates'),
    join(appData(), 'Microsoft', 'Word', 'STARTUP'),
    join(appData(), 'Microsoft', 'Word', 'STARTUP', 'Word')
  ]
  return dirs.filter((dir) => existsSync(dir))
}

/** WPS 的模板目录。 */
function wpsTemplateDirs(): string[] {
  const root = join(appData(), 'kingsoft', 'office6')
  const dirs = [
    join(root, 'templates'),
    join(root, 'startup'),
    join(root, 'ksolaunch')
  ]
  return dirs.filter((dir) => existsSync(dir))
}

function collectMacroFiles(dirs: string[]): string[] {
  const found: string[] = []
  for (const dir of dirs) {
    for (const file of collectTemplates(dir)) {
      if (templateHasMacro(file)) found.push(file)
    }
  }
  return found
}

/** 检测单个套件。 */
function detectSuite(kind: OfficeSuiteKind): OfficeSuiteStatus {
  if (kind === 'word') {
    const installPath = readAppPath('winword.exe')
    const dirs = wordTemplateDirs()
    const running = isProcessRunning(['WINWORD.EXE'])
    const installed = Boolean(installPath) || dirs.some((dir) => hasTemplateIn(dir))
    const macroFiles = collectMacroFiles(dirs)
    return {
      kind,
      label: 'Microsoft Word',
      installed,
      running,
      installPath,
      templateDirs: dirs,
      macroFiles
    }
  }
  const root = join(appData(), 'kingsoft', 'office6')
  const dirs = wpsTemplateDirs()
  const running = isProcessRunning(['wps.exe', 'kwps.exe', 'wpscloudsvr.exe'])
  const installed = existsSync(root)
  const macroFiles = collectMacroFiles(dirs)
  return {
    kind,
    label: 'WPS Office',
    installed,
    running,
    installPath: readAppPath('wps.exe') ?? readAppPath('kwps.exe'),
    templateDirs: dirs,
    macroFiles
  }
}

/** 执行一次完整检测。 */
export function detectCitationMacroStatus(): CitationMacroStatus {
  const suites = [detectSuite('word'), detectSuite('wps')]
  const installedIn = suites.flatMap((suite) => suite.macroFiles)
  const notes: string[] = []
  if (!suites.some((suite) => suite.installed)) {
    notes.push('未检测到 Microsoft Word 或 WPS Office。')
  }
  if (!installedIn.length) {
    notes.push('未在模板目录中检测到 CiteWeave 宏模块。')
  }
  return {
    checkedAt: new Date().toISOString(),
    suites,
    macroInstalled: installedIn.length > 0,
    installedIn,
    notes
  }
}

// ===== 状态推送（打开 Word / WPS 后自动刷新） =====

let watcher: NodeJS.Timeout | null = null
let lastSignature = ''

/** 轻量签名：进程状态 + 宏文件数量，用于判断是否需要重新深读。 */
function statusSignature(): string {
  const parts: string[] = []
  for (const kind of ['word', 'wps'] as OfficeSuiteKind[]) {
    const suite = detectSuite(kind)
    parts.push(`${kind}:${suite.running ? 1 : 0}:${suite.macroFiles.length}`)
  }
  return parts.join('|')
}

function broadcast(status: CitationMacroStatus): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue
    win.webContents.send('citation-macro:changed', status)
  }
}

/** 启动轮询：插件启用后自动感知 Word / WPS 的开关与宏安装变化。 */
export function startCitationMacroWatcher(): void {
  if (watcher) return
  try {
    lastSignature = statusSignature()
  } catch {
    lastSignature = ''
  }
  watcher = setInterval(() => {
    if (!isHelperEnabled()) {
      stopCitationMacroWatcher()
      return
    }
    let signature: string
    try {
      signature = statusSignature()
    } catch {
      return
    }
    if (signature === lastSignature) return
    lastSignature = signature
    try {
      broadcast(detectCitationMacroStatus())
    } catch {
      // 检测失败保持上一份状态。
    }
  }, WATCH_INTERVAL_MS)
  watcher.unref?.()
}

/** 停止轮询。 */
export function stopCitationMacroWatcher(): void {
  if (!watcher) return
  clearInterval(watcher)
  watcher = null
}

/** 插件启用状态变化后同步轮询状态。 */
export function syncCitationMacroWatcher(): void {
  if (isHelperEnabled()) startCitationMacroWatcher()
  else stopCitationMacroWatcher()
}

// ===== IPC =====

/** 注册插件 IPC（全部受插件启用状态门禁）。 */
export function registerCitationMacroHandlers(): void {
  ipcMain.handle('citation-macro:status', async () => {
    if (!isHelperEnabled()) {
      throw new Error('「引用宏助手」插件未安装或已禁用，请先在「插件」页启用。')
    }
    return detectCitationMacroStatus()
  })

  ipcMain.handle('citation-macro:export', async () => {
    if (!isHelperEnabled()) {
      throw new Error('「引用宏助手」插件未安装或已禁用，请先在「插件」页启用。')
    }
    const { exportWordModule } = await import('../citation/citationService')
    return exportWordModule()
  })

  ipcMain.handle('citation-macro:open-folder', async (_event, path: string) => {
    if (!isHelperEnabled()) {
      throw new Error('「引用宏助手」插件未安装或已禁用，请先在「插件」页启用。')
    }
    if (typeof path !== 'string' || !path.trim()) return { opened: false }
    const target = path.trim()
    if (!existsSync(target)) return { opened: false }
    const error = await shell.openPath(target)
    return { opened: !error }
  })
}
