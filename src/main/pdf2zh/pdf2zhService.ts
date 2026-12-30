/**
 * 复用 PDFMathTranslate（pdf2zh-next / pdf2zh）的全文翻译能力：
 * - 主进程把 PDF 字节写到临时目录，调用已安装的 Python CLI；
 * - 采用它生成的双语 PDF（原文与译文同版式对照，公式 / 图表 / 表格保留）；
 * - 通过 IPC 事件把 CLI 进度回传给阅读器；
 * - 可显式指定 python 路径，未指定时自动查找 PATH 与用户数据目录中的 venv。
 */
import { app, ipcMain, type WebContents } from 'electron'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { translateText, type TranslationConfig } from '../translation/translationService'
import { buildGlossaryCsv } from '../terminology/terminologyService'
import { cliChildEnv, refreshCliProxy } from '../ai/cliEnv'

export type Pdf2zhTranslatePayload = {
  requestId: string
  bytes: Uint8Array
  langIn?: string
  langOut?: string
  /** pdf2zh 服务：google / bing / deepl / openai / ollama … */
  service?: string
  /** openai:<model> 或 ollama:<model> 时使用。 */
  model?: string
  api?: { baseURL: string; apiKey: string; model: string }
  /** 与阅读器划词翻译完全相同的引擎顺序与密钥：通过本地桥交给 CLI 适配器复用。 */
  translationConfig?: TranslationConfig
  threads?: number
}

export type Pdf2zhTranslateResult = {
  ok: boolean
  dual?: Uint8Array
  mono?: Uint8Array
  dualPath?: string
  monoPath?: string
  error?: string
  engine?: string
}

export type Pdf2zhProgress = {
  requestId: string
  done: number
  total: number
  message: string
}

type Cli = { command: string; args: string[]; label: string }
let resolvedPython = ''

/** 运行资源目录候选：打包后的 extraResources、asarUnpack 与开发目录。 */
function resourceDirs(): string[] {
  const dirs = [
    join(process.resourcesPath, 'pdf2zh-runtime'),
    join(app.getAppPath(), 'resources', 'pdf2zh-runtime'),
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'pdf2zh-runtime')
  ]
  return [...new Set(dirs)]
}

/** 普通资源文件的物理路径候选（打包后需走 app.asar.unpacked 才能被外部进程读取）。 */
function resourceFile(name: string): string {
  const candidates = [
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', name),
    join(process.resourcesPath, 'resources', name),
    join(app.getAppPath(), 'resources', name)
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]
}

function bundledRuntime(): { root: string; python: string; launcher: string } | null {
  const exeName = process.platform === 'win32' ? 'python.exe' : 'python'
  for (const root of resourceDirs()) {
    const python = join(root, 'python', exeName)
    const launcher = join(root, 'run_pdf2zh.py')
    if (existsSync(python) && existsSync(launcher)) return { root, python, launcher }
  }
  return null
}

/**
 * 优先：环境变量 > 随应用打包的便携 Python 运行时 > 用户数据目录中的 venv > PATH。
 * 内置运行时无需用户安装 Python / pdf2zh，安装应用即自带。
 */
function findCli(): Cli | null {
  const envBin = process.env.CITEWEAVE_PDF2ZH_BIN
  if (envBin && existsSync(envBin)) return { command: envBin, args: [], label: 'pdf2zh-next (bin)' }

  const bundled = bundledRuntime()
  if (bundled) {
    resolvedPython = bundled.python
    return {
      command: bundled.python,
      args: [bundled.launcher],
      label: '内置 pdf2zh-next（BabelDOC）'
    }
  }

  const exeName = process.platform === 'win32' ? 'pdf2zh_next.exe' : 'pdf2zh_next'
  const candidates = [
    join(app.getPath('userData'), 'pdf2zh-venv', 'Scripts', exeName),
    join(app.getPath('userData'), 'pdf2zh-venv', 'bin', 'pdf2zh_next'),
    resolve(app.getAppPath(), '.acceptance', 'pdf2zh-venv', 'Scripts', exeName),
    resolve(app.getAppPath(), '.acceptance', 'pdf2zh-venv', 'bin', 'pdf2zh_next')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      resolvedPython = join(dirname(candidate), process.platform === 'win32' ? 'python.exe' : 'python')
      return { command: candidate, args: [], label: 'pdf2zh-next' }
    }
  }
  return { command: 'pdf2zh_next', args: [], label: 'pdf2zh-next (PATH)' }
}

/** 检查本机是否具备可用的 pdf2zh 命令。 */
export async function detectPdf2zh(): Promise<{ available: boolean; label: string }> {
  // 内置运行时直接看文件是否随包存在，避免每次打开面板都冷启动 Python 等版本输出。
  const bundled = bundledRuntime()
  if (bundled) return { available: true, label: '内置 pdf2zh-next（BabelDOC）' }
  const cli = findCli()
  if (!cli) return { available: false, label: '未安装' }
  if (cli.command.includes('/') || cli.command.includes('\\')) {
    if (!existsSync(cli.command)) return { available: false, label: '未安装' }
  }
  return await new Promise((resolvePromise) => {
    const probeEnv = { ...process.env }
    delete probeEnv.PYTHONPATH
    delete probeEnv.PYTHONHOME
    delete probeEnv.PYTHONSTARTUP
    delete probeEnv.PYTHONEXECUTABLE
    probeEnv.PYTHONNOUSERSITE = '1'
    const child = spawn(cli.command, [...cli.args, '--version'], { windowsHide: true, env: probeEnv })
    let output = ''
    let done = false
    const finish = (available: boolean) => {
      if (done) return
      done = true
      resolvePromise({ available, label: cli.label })
    }
    child.stdout?.on('data', (chunk) => (output += String(chunk)))
    child.stderr?.on('data', (chunk) => (output += String(chunk)))
    child.on('error', () => finish(false))
    child.on('close', (code) => finish(code === 0 || /pdf2zh/i.test(output)))
    setTimeout(() => {
      child.kill()
      finish(false)
    }, 8000)
  })
}

function serviceArgs(payload: Pdf2zhTranslatePayload, langIn: string, langOut: string): {
  args: string[]
  env: NodeJS.ProcessEnv
  engine: string
} {
  const env = cliChildEnv(process.env)
  const ai = payload.api
  if (ai?.baseURL && ai.apiKey && ai.model) {
    const model = payload.model || ai.model
    return {
      args: [
        '--openai',
        '--openai-model', model,
        '--openai-base-url', ai.baseURL.replace(/\/+$/, ''),
        '--openai-api-key', ai.apiKey,
        // 关闭富文本分段翻译：按整段翻译并统一排版，避免上下标/数字被拆成独立碎片导致错位与字号不一致。
        '--disable-rich-text-translate'
      ],
      env,
      engine: `pdf2zh-next · OpenAI 兼容 · ${model}`
    }
  }
  // 默认使用免费端点：复用仓库自带的 CLI 适配器，版式仍由 pdf2zh 负责。
  const translator = resourceFile('pdf2zh_google_translator.py')
  const python =
    process.env.CITEWEAVE_PDF2ZH_PYTHON ||
    resolvedPython ||
    bundledRuntime()?.python ||
    resolve(app.getAppPath(), '.acceptance', 'pdf2zh-venv', 'Scripts', 'python.exe')
  const command = `"${python.replace(/\\/g, '/')}" "${translator.replace(/\\/g, '/')}" ${langIn} ${langOut}`
  return {
    args: [
      '--clitranslator',
      '--clitranslator-command', command,
      '--clitranslator-timeout', '60',
      '--disable-rich-text-translate'
    ],
    env,
    engine: 'pdf2zh-next · 免费引擎（Google / Bing / MyMemory）'
  }
}

/** 从 pdf2zh CLI 输出中提炼可用于界面提示的失败原因（去掉 ANSI 颜色码，优先保留报错行）。 */
function summarizeCliFailure(output: string): string {
  const clean = output.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '')
  const lines = clean
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  if (lines.length === 0) return ''
  const important = lines.filter((line) =>
    /error|exception|traceback|invalid|no such|not found|failed|usage:|denied|refused|timed out/i.test(line)
  )
  const picked = (important.length > 0 ? important.slice(-3) : lines.slice(-3)).join(' | ')
  return picked.slice(0, 400)
}

async function findOutputs(dir: string): Promise<{ dual?: string; mono?: string }> {
  const files = await readdir(dir)
  const pdfs = files.filter((name) => name.toLowerCase().endsWith('.pdf'))
  const baseName = (name: string) => name.replace(/\.pdf$/i, '')
  const dual = pdfs.find((name) => /(?:^|[._-])dual$/i.test(baseName(name)))
  const mono = pdfs.find(
    (name) => name !== dual && /(?:^|[._-])(zh|cn|en|translated|mono)$/i.test(baseName(name))
  )
  return { dual: dual ? join(dir, dual) : undefined, mono: mono ? join(dir, mono) : undefined }
}

/**
 * 本地翻译桥：pdf2zh 的 Python CLI 适配器通过它调用主进程 translateText，
 * 从而复用与划词翻译完全相同的引擎顺序、密钥与 Electron 网络栈（含系统代理）。
 * 仅监听 127.0.0.1 的随机端口，并带一次性 token，翻译结束后立即关闭。
 */
async function startTranslationBridge(config: TranslationConfig | undefined): Promise<{
  url: string
  token: string
  close: () => void
}> {
  const token = randomBytes(16).toString('hex')
  const server: Server = createServer((request, response) => {
    if (request.method !== 'POST' || request.url !== '/translate' || request.headers['x-cw-token'] !== token) {
      response.writeHead(404)
      response.end()
      return
    }
    let body = ''
    request.on('data', (chunk) => {
      body += String(chunk)
      if (body.length > 200000) request.destroy()
    })
    request.on('end', () => {
      void (async () => {
        try {
          const parsed = JSON.parse(body) as { text?: string; langpair?: string }
          if (typeof parsed.text !== 'string' || !parsed.text.trim()) throw new Error('翻译内容为空')
          if (typeof parsed.langpair !== 'string' || !parsed.langpair.trim()) throw new Error('语言对为空')
          const outcome = await translateText(parsed.text, parsed.langpair, config ?? {})
          response.writeHead(200, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ translatedText: outcome.translatedText, source: outcome.source }))
        } catch (error) {
          response.writeHead(500, { 'Content-Type': 'application/json' })
          response.end(JSON.stringify({ error: (error as Error).message || '翻译失败' }))
        }
      })()
    })
  })
  await new Promise<void>((resolvePromise, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolvePromise())
  })
  const address = server.address()
  const port = address && typeof address === 'object' ? address.port : 0
  return {
    url: `http://127.0.0.1:${port}/translate`,
    token,
    close: () => server.close()
  }
}

const CACHE_MARKER = '.citeweave-cache-v1'
const BABELDOC_LAYOUT_MODEL = 'doclayout_yolo_docstructbench_imgsz1024.onnx'
const ASSET_DOWNLOAD_HINT =
  '首次使用需要联网下载翻译组件（字体与版面模型约 340MB），当前下载未完成，请检查网络或代理后重试。'

/** userData 的 BabelDOC 缓存是否已具备字体与版面模型（首次按需下载完成后为真）。 */
function hasBabeldocAssets(cacheRoot: string): boolean {
  try {
    const fonts = readdirSync(join(cacheRoot, 'fonts'))
    if (!fonts.some((name) => name.toLowerCase().endsWith('.ttf'))) return false
    return existsSync(join(cacheRoot, 'models', BABELDOC_LAYOUT_MODEL))
  } catch {
    return false
  }
}

/**
 * 首次使用内置运行时：让 BabelDOC 固定读取的 ~/.cache/babeldoc 落在用户数据目录。
 * - 随包只保留极小的 tiktoken 缓存（约 3.6MB）；字体（约 250MB）、cmap 与版面模型（约 79MB）
 *   不再随安装包分发：pdf2zh_next 启动时 BabelDOC warmup() 会从 GitHub / ModelScope /
 *   HuggingFace 多源竞速下载（sha3 校验）到 userData，之后离线复用，不污染用户主目录。
 * - 仍兼容随包携带完整 cache 的布局（旧包 / 开发目录）：存在则首次复制并打标记。
 */
async function prepareBabeldocHome(
  sender: WebContents | undefined,
  requestId: string
): Promise<string | undefined> {
  const bundled = bundledRuntime()
  if (!bundled) return undefined
  const home = join(app.getPath('userData'), 'pdf2zh-home')
  const cacheRoot = join(home, '.cache', 'babeldoc')
  const source = join(bundled.root, 'cache', 'babeldoc')
  await mkdir(cacheRoot, { recursive: true }).catch(() => undefined)
  const hasBundled = existsSync(source)
  const copied = existsSync(join(cacheRoot, CACHE_MARKER))
  const needCopy = hasBundled && !copied
  const bundledHasAssets = hasBundled && hasBabeldocAssets(source)
  const needDownload = !hasBabeldocAssets(cacheRoot)
  if (sender && !sender.isDestroyed() && ((needCopy && bundledHasAssets) || needDownload)) {
    sender.send('pdf2zh:progress', {
      requestId,
      done: 0,
      total: 0,
      message:
        needCopy && bundledHasAssets
          ? '首次使用，正在准备内置翻译组件（复制模型与字体）…'
          : '首次使用：正在按需下载翻译组件（字体与版面模型约 340MB，仅首次，请保持联网）…'
    } satisfies Pdf2zhProgress)
  }
  if (needCopy) {
    try {
      await cp(source, cacheRoot, { recursive: true, force: true })
      await writeFile(join(cacheRoot, CACHE_MARKER), 'ok')
    } catch {
      // 复制失败时不阻塞翻译：BabelDOC 会按需下载模型，只是首次更慢
    }
  }
  return home
}

/** 调用 pdf2zh 翻译整篇 PDF，返回双语 PDF 字节。 */
export async function translatePdfWithPdf2zh(
  payload: Pdf2zhTranslatePayload,
  sender?: WebContents
): Promise<Pdf2zhTranslateResult> {
  const cli = findCli()
  if (!cli) return { ok: false, error: '未找到 pdf2zh-next，请先在设置中安装全文翻译组件。' }
  // 子进程与 AI CLI 一样走系统代理：宿主进程遗留的旧代理变量会让下载 / 翻译请求一直挂起
  await refreshCliProxy()
  const home = await prepareBabeldocHome(sender, payload.requestId)
  // warmup 每次启动都会打印，但只有缓存不完整时才真的下载；用它决定是否展示"首次使用"下载提示。
  const assetsReady = home ? hasBabeldocAssets(join(home, '.cache', 'babeldoc')) : false
  const workDir = await mkdtemp(join(tmpdir(), 'citeweave-pdf2zh-'))
  const input = join(workDir, 'input.pdf')
  const outputDir = join(workDir, 'out')
  await writeFile(input, Buffer.from(payload.bytes))
  const langIn = payload.langIn || 'en'
  const langOut = payload.langOut || 'zh'
  const { args: engineArgs, env, engine } = serviceArgs(payload, langIn, langOut === 'zh' ? 'zh-CN' : 'en')
  env.PYTHONUTF8 = '1'
  env.PYTHONIOENCODING = 'utf-8'
  // RichHandler 默认按 80 列折行，把路径与日志名截断后不利于进度识别与失败摘要；放宽列宽。
  if (!env.COLUMNS) env.COLUMNS = '400'
  // 隔离宿主环境里的 Python 配置：PYTHONPATH / PYTHONHOME 可能指向另一套 Python 的库
  // （装过 ChemDraw、Conda 或其它软件的用户经常有），会让随包内置的 python.exe 启动即静默退出。
  delete env.PYTHONPATH
  delete env.PYTHONHOME
  delete env.PYTHONSTARTUP
  delete env.PYTHONEXECUTABLE
  env.PYTHONNOUSERSITE = '1'
  if (home) {
    env.USERPROFILE = home
    env.HOME = home
    env.XDG_CACHE_HOME = join(home, '.cache')
  }
  let bridge: Awaited<ReturnType<typeof startTranslationBridge>> | null = null

  try {
    // 术语集（内置插件 builtin.terminology）：导出 CSV 交给 BabelDOC 术语表。
    // 注意：BabelDOC 只有大模型翻译适配器支持术语表，CLITranslator（Google 免密钥通道）
    // 检测到 --glossaries 会直接报错中止，因此仅在 AI 翻译引擎路径下传入。
    const glossaryArgs: string[] = []
    const useAiTranslator = Boolean(payload.api?.baseURL && payload.api.apiKey && payload.api.model)
    const glossary = useAiTranslator ? buildGlossaryCsv(langOut) : null
    if (glossary && glossary.entries > 0) {
      const glossaryPath = join(workDir, 'citeweave-glossary.csv')
      await writeFile(glossaryPath, glossary.csv, 'utf8')
      glossaryArgs.push('--glossaries', glossaryPath)
    }
    bridge = await startTranslationBridge(payload.translationConfig)
    env.CITEWEAVE_TRANSLATE_BRIDGE = bridge.url
    env.CITEWEAVE_TRANSLATE_TOKEN = bridge.token
    const args = [
      ...cli.args,
      input,
      '--lang-in', langIn,
      '--lang-out', langOut,
      '--output', outputDir,
      '--pool-max-workers', '4',
      ...glossaryArgs,
      ...engineArgs
    ]
    let cliOutput = ''
    const downloadedAssets = new Set<string>()
    let lastAssetNotice = ''
    const code = await new Promise<number>((resolvePromise, reject) => {
      const child = spawn(cli.command, args, { env, windowsHide: true })
      let buffer = ''
      // 按行重组 CLI 日志：RichHandler 每条记录末尾附带源码位置（assets.py:450），先去掉再压平空白匹配。
      let logLine = ''
      let logRecent = ''
      const reportProgress = (done: number, total: number, message: string): void => {
        if (!sender || sender.isDestroyed()) return
        sender.send('pdf2zh:progress', {
          requestId: payload.requestId,
          done,
          total,
          message
        } satisfies Pdf2zhProgress)
      }
      const report = (chunk: Buffer | string) => {
        const text = String(chunk)
        buffer += text
        cliOutput += text
        if (cliOutput.length > 40000) cliOutput = cliOutput.slice(-40000)
        // 首次使用的资产下载提示：BabelDOC warmup() 从 GitHub / ModelScope / HuggingFace 竞速下载
        // 字体、cmap 与版面模型；把日志翻译成用户能看懂的进度文案（仅按需下载首次出现）。
        logLine += text
        const rawLines = logLine.split(/\r?\n/)
        logLine = rawLines.pop() ?? ''
        if (rawLines.length > 0) {
          const cleaned = rawLines
            .join(' ')
            .replace(/\b[\w.-]+\.py:\d+\b/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
          if (cleaned) logRecent = `${logRecent} ${cleaned}`.slice(-3000)
          const notice = (message: string): void => {
            if (message === lastAssetNotice) return
            lastAssetNotice = message
            reportProgress(0, 0, message)
          }
          const upstream = assetsReady ? null : logRecent.match(/Fastest font upstream determined: ([\w-]+)/)
          if (upstream) {
            notice(`首次使用：下载源 ${upstream[1]}，正在下载翻译组件（字体/版面模型约 340MB，仅首次）…`)
          } else if (!assetsReady && /Warmup babeldoc assets/.test(logRecent)) {
            notice('首次使用：正在检查翻译组件，缺失的字体与版面模型将自动下载（约 340MB，仅首次）…')
          }
          for (const item of logRecent.matchAll(/download ([\w.-]+) from \S+/g)) {
            downloadedAssets.add(item[1])
          }
          const modelDone = assetsReady
            ? null
            : logRecent.match(/Download doclayout onnx model from ([\w-]+)/)
          if (modelDone) {
            notice(`首次使用：版面模型已下载（${modelDone[1]}），正在准备翻译…`)
          } else if (
            !assetsReady &&
            downloadedAssets.size > 0 &&
            /downloading\.\.\.|Downloading /.test(logRecent)
          ) {
            notice(`首次使用：正在下载翻译组件（已获取字体 ${downloadedAssets.size} 个，约 340MB，仅首次）…`)
          }
        }
        // 排除重试日志里的 "(Attempt 1/3)"，避免误当成翻译段数进度。
        const matches = [...buffer.matchAll(/(\d+)\s*\/\s*(\d+)(?!\s*[)）])/g)]
        const last = matches[matches.length - 1]
        if (last) {
          const doneCount = Number(last[1])
          const total = Number(last[2])
          if (total > 0) reportProgress(doneCount, total, `pdf2zh 正在翻译 ${doneCount} / ${total} 段`)
        }
        if (buffer.length > 20000) buffer = buffer.slice(-4000)
      }
      child.stdout?.on('data', report)
      child.stderr?.on('data', report)
      child.on('error', reject)
      child.on('close', (value) => resolvePromise(value ?? 1))
    })
    if (code !== 0) {
      const summary = summarizeCliFailure(cliOutput)
      const safeArgs = args.map((arg, index) => (args[index - 1] === '--openai-api-key' ? '***' : arg))
      const inputSize = (await stat(input).catch(() => null))?.size ?? -1
      // 保留最近一次失败现场（不含密钥），便于排查是网络、组件还是 PDF 本身的问题。
      await writeFile(
        join(tmpdir(), 'citeweave-pdf2zh-last.log'),
        `command: ${cli.command}\nargs: ${JSON.stringify(safeArgs)}\nexit: ${code}\ninputSize: ${inputSize}\ncwd: ${process.cwd()}\n\n${cliOutput}`
      ).catch(() => undefined)
      const assetIssue =
        /not found or corrupted|Failed to get fastest upstream|Download file failed|Downloading .* failed|is corrupted|httpx|ConnectError|ReadTimeout|NetworkError/i.test(
          cliOutput
        ) || downloadedAssets.size > 0
      return {
        ok: false,
        error: `pdf2zh 翻译失败（退出码 ${code}）${summary ? `：${summary}。` : '。'}${
          assetIssue ? ASSET_DOWNLOAD_HINT : '请检查翻译服务配置后重试。'
        }`
      }
    }
    const outputs = await findOutputs(outputDir)
    if (!outputs.dual) {
      return { ok: false, error: 'pdf2zh 未生成双语 PDF，请检查翻译服务是否可用。' }
    }
    const dualBytes = await readFile(outputs.dual)
    const monoBytes = outputs.mono ? await readFile(outputs.mono) : undefined
    return {
      ok: true,
      dual: new Uint8Array(dualBytes),
      mono: monoBytes ? new Uint8Array(monoBytes) : undefined,
      dualPath: outputs.dual,
      monoPath: outputs.mono,
      engine
    }
  } catch (error) {
    return { ok: false, error: (error as Error).message || 'pdf2zh 翻译失败' }
  } finally {
    bridge?.close()
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

export function registerPdf2zhHandlers(): void {
  ipcMain.handle('pdf2zh:detect', async () => detectPdf2zh())
  ipcMain.handle('pdf2zh:translate', async (event, payload: Pdf2zhTranslatePayload) =>
    translatePdfWithPdf2zh(payload, event.sender)
  )
}
