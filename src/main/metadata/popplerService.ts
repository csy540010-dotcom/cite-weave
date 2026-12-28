/**
 * Poppler 文本提取服务（双引擎中的第二引擎）。
 *
 * 复用维护中的 Poppler Windows x64 工具（oschwartz10612/poppler-windows 26.09.0，GPL-2.0）：
 * - pdftotext：逐页文本提取（-layout 保留版面顺序），带 poppler-data（CMap/中文映射）；
 * - pdftoppm：扫描页转图像，供 zotero-ocr 风格的 Tesseract OCR 使用（见 nativeOcrService）。
 *
 * 设计：
 * - 工具随应用一起打包在 resources/poppler/bin，不在运行时要求用户安装；
 * - 所有调用异步子进程执行，不阻塞界面；
 * - 结果按 PDF 字节哈希缓存，同一文件不重复提取；
 * - 不修改原始 PDF，只读取。
 */
import { execFile, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile, readdir, stat, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'

const POPPLER_VERSION = 'poppler-26.09.0-win-x64'

export type PopplerPage = {
  pageNumber: number
  text: string
  /** 有效汉字/字母/数字数量。 */
  validChars: number
  /** 乱码字符（控制符/私用区/替换符）数量。 */
  garbledChars: number
  /** 非空白字符数。 */
  totalChars: number
}

export type PopplerResult = {
  pages: PopplerPage[]
  /** 整篇文本（按页拼接）。 */
  text: string
  pageCount: number
  cacheHit: boolean
  engine: 'poppler'
  version: string
}

export type PopplerOptions = {
  /** 提取前多少页（默认 3，与 PDF.js 侧一致）。 */
  pageLimit?: number
  /** 是否按页输出（-layout 会保留版面，可能把双栏拆成左右顺序；默认 true 保留布局）。 */
  layout?: boolean
}

const children = new Set<ChildProcess>()

/** 结束当前进行中的 Poppler 子进程（应用退出时调用）。 */
export function disposePopplerProcess(): void {
  for (const currentChild of children) {
    try { currentChild.kill() } catch { /* ignore */ }
    children.delete(currentChild)
  }
}

/** 解析 Poppler 工具所在目录：打包态在 asarUnpack，开发态在项目 resources。 */
export function getPopplerPaths(): { binDir: string; dataDir: string; pdftotext: string; pdftoppm: string } | null {
  const candidates = app.isPackaged
    ? [
        join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'poppler'),
        join(process.resourcesPath, 'resources', 'poppler')
      ]
    : [join(app.getAppPath(), 'resources', 'poppler')]
  for (const root of candidates) {
    const binDir = join(root, 'bin')
    const pdftotext = join(binDir, process.platform === 'win32' ? 'pdftotext.exe' : 'pdftotext')
    const pdftoppm = join(binDir, process.platform === 'win32' ? 'pdftoppm.exe' : 'pdftoppm')
    const dataDir = join(root, 'share', 'poppler')
    if (existsSync(pdftotext)) return { binDir, dataDir, pdftotext, pdftoppm }
  }
  return null
}

/** 提取结果缓存：放在 userData/poppler-cache/<sha256>.json。 */
function getCachePath(bytes: Uint8Array, pageLimit: number, layout: boolean): string {
  const hash = createHash('sha256')
    .update(bytes)
    .update(POPPLER_VERSION)
    .update(`pages=${pageLimit};layout=${layout}`)
    .digest('hex')
  return join(app.getPath('userData'), 'poppler-cache', `${hash}.json`)
}

async function readCache(path: string): Promise<PopplerResult | null> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'))
    if (data.version !== POPPLER_VERSION || !Array.isArray(data.pages)) return null
    return { ...data, cacheHit: true, engine: 'poppler' } as PopplerResult
  } catch {
    return null
  }
}

async function writeCache(path: string, result: PopplerResult): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify(result), 'utf8')
    await rename(tmp, path)
  } catch {
    // 缓存失败不影响本次结果
  }
}

function analyzeText(text: string): { validChars: number; garbledChars: number; totalChars: number } {
  let valid = 0
  let garbled = 0
  let total = 0
  for (const ch of text) {
    if (ch === '\n' || ch === '\r' || ch === '\t' || ch === ' ') continue
    total += 1
    if (/[\u3400-\u9fff\uf900-\ufaffA-Za-z0-9]/.test(ch)) valid += 1
    else if (/[\p{P}\p{S}]/u.test(ch)) continue
    else {
      const code = ch.codePointAt(0) ?? 0
      if (code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0xe000 && code <= 0xf8ff) || code === 0xfffd) {
        garbled += 1
      }
    }
  }
  return { validChars: valid, garbledChars: garbled, totalChars: total }
}

function runFile(
  exe: string,
  args: string[],
  options: { timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = execFile(
      exe,
      args,
      {
        timeout: options.timeoutMs ?? 60_000,
        windowsHide: true,
        cwd: options.cwd,
        env: options.env,
        maxBuffer: 32 * 1024 * 1024
      },
      (error, stdout, stderr) => {
        children.delete(child)
        const code = typeof (error as { code?: number } | null)?.code === 'number'
          ? (error as { code?: number }).code!
          : error ? 1 : 0
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code })
      }
    )
    children.add(child)
  })
}

/**
 * 用 Poppler pdftotext 提取 PDF 文本（逐页）。
 * 返回按页拆分的结果与统计，供双引擎质量比较。
 */
export async function extractWithPoppler(
  bytes: Uint8Array,
  options: PopplerOptions = {}
): Promise<PopplerResult | null> {
  const paths = getPopplerPaths()
  if (!paths) return null

  const pageLimit = Math.max(1, Math.floor(options.pageLimit ?? 3))
  const layout = options.layout ?? true
  const cachePath = getCachePath(bytes, pageLimit, layout)
  const cached = await readCache(cachePath)
  if (cached) return cached

  // 把字节写入临时文件供 pdftotext 读取
  const tmpDir = join(app.getPath('temp'), 'citeweave-poppler')
  await mkdir(tmpDir, { recursive: true })
  const hashShort = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const inputPath = join(tmpDir, `${hashShort}-${randomUUID()}.pdf`)
  try {
    await writeFile(inputPath, Buffer.from(bytes))
  } catch {
    return null
  }

  try {
    const args = ['-enc', 'UTF-8', '-eol', 'unix', '-f', '1', '-l', String(pageLimit)]
    if (layout) args.push('-layout')
    args.push(inputPath, '-')
    // Poppler 26.x 的 pdftotext 不再支持 -datadir；通过环境变量 POPPLER_DATADIR 指定 poppler-data（CMap/中文映射）。
    const env = existsSync(paths.dataDir)
      ? { ...process.env, POPPLER_DATADIR: paths.dataDir }
      : process.env

    const { stdout, code } = await runFile(paths.pdftotext, args, {
      timeoutMs: 90_000,
      cwd: paths.binDir,
      env
    })
    if (code !== 0) return null

    // pdftotext 用换页符 \f 分页
    const rawPages = stdout.split('\f')
    const pages: PopplerPage[] = []
    for (let i = 0; i < rawPages.length; i += 1) {
      const text = rawPages[i].replace(/^\n+|\n+$/g, '').replace(/\r\n/g, '\n')
      if (!text.trim() && i >= pageLimit) continue
      const stats = analyzeText(text)
      pages.push({ pageNumber: i + 1, text, ...stats })
    }
    // 末尾换页符可能产生空页，剔除尾部纯空页
    while (pages.length > 1 && !pages[pages.length - 1].text.trim()) pages.pop()

    const result: PopplerResult = {
      pages,
      text: pages.map((page) => page.text).join('\n\n'),
      pageCount: pages.length,
      cacheHit: false,
      engine: 'poppler',
      version: POPPLER_VERSION
    }
    await writeCache(cachePath, result)
    return result
  } finally {
    await rm(inputPath, { force: true }).catch(() => undefined)
  }
}

export type OcrRenderResult = {
  dir: string
  /** 按页排序的图像文件绝对路径。 */
  images: string[]
  /**
   * 页号 → 图像路径的映射。渲染失败的单页不出现在映射里，
   * 调用方据此判断哪一页没有图像，避免按数组下标推断页号而错位。
   */
  byPage: Record<number, string>
  pageCount: number
}

/**
 * 用 Poppler pdftoppm 把指定页渲染为 PNG 图像（供原生 Tesseract OCR 使用）。
 * zotero-ocr 的做法：pdftoppm -png -r <dpi> in.pdf prefix。
 */
export async function renderPdfPagesWithPoppler(
  bytes: Uint8Array,
  pages: number[],
  dpi = 300
): Promise<OcrRenderResult | null> {
  const paths = getPopplerPaths()
  if (!paths || !existsSync(paths.pdftoppm)) return null
  if (pages.length === 0) return { dir: '', images: [], byPage: {}, pageCount: 0 }

  const hashShort = createHash('sha256').update(bytes).digest('hex').slice(0, 16)
  const dir = join(app.getPath('temp'), 'citeweave-poppler', `ocr-${hashShort}-${Date.now()}`)
  await mkdir(dir, { recursive: true })
  const inputPath = join(dir, 'input.pdf')
  await writeFile(inputPath, Buffer.from(bytes))
  const prefix = join(dir, 'page')

  const sorted = [...new Set(pages)].sort((a, b) => a - b)
  const images: string[] = []
  const byPage: Record<number, string> = {}
  for (const pageNumber of sorted) {
    const args = ['-png', '-r', String(dpi), '-f', String(pageNumber), '-l', String(pageNumber), inputPath, prefix]
    const env = existsSync(paths.dataDir) ? { ...process.env, POPPLER_DATADIR: paths.dataDir } : process.env
    await runFile(paths.pdftoppm, args, { timeoutMs: 120_000, cwd: paths.binDir, env })
    const files = await readdir(dir)
    // pdftoppm 的文件名按「整本文档的总页数」决定零填充位数：
    // 26 页文档的第 1 页输出 page-01.png（不是 page-1.png）。
    // 按数字比较页码，避免因为填充位数不同而匹配失败——这一点曾经让多页文档的 OCR 全部落空。
    const match = files
      .map((name) => {
        const matched = /^page-(\d+)\.png$/i.exec(name)
        return matched ? { name, page: Number(matched[1]) } : null
      })
      .filter((entry): entry is { name: string; page: number } => entry !== null && entry.page === pageNumber)
      .map((entry) => entry.name)
      .sort()
    if (match.length) {
      const path = join(dir, match[match.length - 1])
      images.push(path)
      byPage[pageNumber] = path
    }
  }
  return { dir, images, byPage, pageCount: images.length }
}

/** 清理超过保留天数的 OCR 渲染临时目录与缓存。 */
export async function cleanPopplerCache(keepDays = 0): Promise<number> {
  let removed = 0
  const dirs = [
    join(app.getPath('userData'), 'poppler-cache'),
    join(app.getPath('temp'), 'citeweave-poppler')
  ]
  for (const dir of dirs) {
    try {
      const entries = await readdir(dir)
      for (const name of entries) {
        const full = join(dir, name)
        try {
          const info = await stat(full)
          if (keepDays <= 0 || Date.now() - info.mtimeMs > keepDays * 86_400_000) {
            await rm(full, { recursive: true, force: true })
            removed += 1
          }
        } catch { /* ignore */ }
      }
    } catch { /* 目录不存在 */ }
  }
  // 同时清理 OCR 缓存
  try {
    const ocrDir = join(app.getPath('userData'), 'ocr-cache')
    const entries = await readdir(ocrDir)
    for (const name of entries) {
      const full = join(ocrDir, name)
      try {
        const info = await stat(full)
        if (keepDays <= 0 || Date.now() - info.mtimeMs > keepDays * 86_400_000) {
          await rm(full, { force: true })
          removed += 1
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return removed
}

export function getPopplerVersion(): string | null {
  return getPopplerPaths() ? POPPLER_VERSION : null
}
