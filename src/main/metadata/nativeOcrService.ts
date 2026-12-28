/**
 * 原生 OCR 服务（zotero-ocr 风格）：Poppler pdftoppm 渲染页面 + 原生 Tesseract CLI 识别。
 *
 * 为什么不用纯 WASM：
 * - 原生 Tesseract CLI 速度更快、对中文混合排版更稳定，并且可以直接输出带可搜索文本层的 PDF；
 * - 复用 UB-Mannheim/zotero-ocr 的调用思路：
 *   pdftoppm -png -r 300 in.pdf page → tesseract page-*.png out --psm 3 -l chi_sim+eng txt pdf hocr
 *
 * 部署：
 * - 工具随应用打包在 resources/tesseract（exe + DLL + tessdata）与 resources/poppler（pdftoppm）；
 * - 首次启动自动检查，无需用户安装；
 * - 原始 PDF 永不修改，OCR 副本单独保存为 .ocr.pdf 作为关联附件。
 */
import { execFile, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile, readdir, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app } from 'electron'
import { getPopplerPaths, renderPdfPagesWithPoppler } from './popplerService'

const NATIVE_OCR_VERSION = 'native-tesseract-5.4.0-chi_sim+eng-v1'

export type NativeOcrWord = {
  text: string
  /** 识别置信度 0–100。 */
  confidence: number
  /** 词框在 300 DPI 页面图像上的位置（像素）。 */
  left: number
  top: number
  width: number
  height: number
}

export type NativeOcrPage = {
  pageNumber: number
  /** OCR 纯文本（逐页）。 */
  text: string
  /** 识别置信度（0–100，取平均；无则为 0）。 */
  confidence: number
  /** 逐词结果（含置信度与词框），用于与内嵌文字层逐字互证。 */
  words: NativeOcrWord[]
}

export type NativeOcrResult = {
  pages: NativeOcrPage[]
  text: string
  failedPages: number[]
  cacheHit: boolean
  engine: 'native-tesseract'
  language: string
  dpi: number
  /** 生成的可搜索 PDF 副本（若请求），供关联附件使用。 */
  ocrPdfPath?: string
}

export type NativeOcrOptions = {
  pages: number[]
  language?: string
  dpi?: number
  /** 是否同时生成带文本层的可搜索 PDF 副本。 */
  buildSearchablePdf?: boolean
  /** 输出副本路径（不覆盖原始 PDF）。 */
  outputPdfPath?: string
  onProgress?: (progress: { percent: number; message: string; pageNumber?: number }) => void
}

let currentChild: ChildProcess | null = null

export function disposeNativeOcr(): void {
  if (currentChild) {
    try { currentChild.kill() } catch { /* ignore */ }
    currentChild = null
  }
}

/** 解析原生 Tesseract 路径：打包态在 asarUnpack，开发态在项目 resources。 */
export function getTesseractPaths(): { exe: string; tessdata: string } | null {
  const roots = app.isPackaged
    ? [
        join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'tesseract'),
        join(process.resourcesPath, 'resources', 'tesseract')
      ]
    : [join(app.getAppPath(), 'resources', 'tesseract')]
  for (const root of roots) {
    const exe = join(root, process.platform === 'win32' ? 'tesseract.exe' : 'tesseract')
    const tessdata = join(root, 'tessdata')
    if (existsSync(exe) && existsSync(tessdata)) return { exe, tessdata }
  }
  return null
}

export function isNativeOcrAvailable(): boolean {
  return Boolean(getTesseractPaths() && getPopplerPaths()?.pdftoppm)
}

function getCachePath(bytes: Uint8Array, pages: number[], language: string, dpi: number): string {
  const hash = createHash('sha256')
    .update(bytes)
    .update(NATIVE_OCR_VERSION)
    .update(JSON.stringify(pages))
    .update(language)
    .update(String(dpi))
    .digest('hex')
  return join(app.getPath('userData'), 'native-ocr-cache', `${hash}.json`)
}

async function readCache(path: string): Promise<NativeOcrResult | null> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'))
    if (data.version !== NATIVE_OCR_VERSION || !Array.isArray(data.pages)) return null
    // 旧缓存没有逐词数据，补空数组，避免调用方读到 undefined。
    const pages = data.pages.map((page: Partial<NativeOcrPage>) => ({
      pageNumber: Number(page.pageNumber) || 0,
      text: String(page.text ?? ''),
      confidence: Number(page.confidence) || 0,
      words: Array.isArray(page.words) ? page.words : []
    }))
    return { ...data, pages, cacheHit: true, engine: 'native-tesseract' } as NativeOcrResult
  } catch {
    return null
  }
}

async function writeCache(path: string, result: NativeOcrResult): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true })
    const tmp = `${path}.tmp`
    await writeFile(tmp, JSON.stringify(result), 'utf8')
    await rename(tmp, path)
  } catch { /* 缓存失败不影响结果 */ }
}

function runExe(
  exe: string,
  args: string[],
  cwd: string,
  timeoutMs = 180_000
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = execFile(
      exe,
      args,
      { timeout: timeoutMs, windowsHide: true, cwd, maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (currentChild === child) currentChild = null
        const code = typeof (error as { code?: number } | null)?.code === 'number'
          ? (error as { code?: number }).code!
          : error ? 1 : 0
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code })
      }
    )
    currentChild = child
  })
}

/** 解析 tesseract 的 TSV 输出：逐词文本、置信度与词框。
 * 置信度（0–100）取所有有效词的 conf 平均值；同时保留逐词数据，
 * 供「内嵌文字层 ↔ 自有 OCR」逐字互证时判断某个读数是否可信。 */
async function readWords(itemsDir: string, baseName: string): Promise<{ confidence: number; words: NativeOcrWord[] }> {
  const words: NativeOcrWord[] = []
  try {
    const raw = await readFile(join(itemsDir, `${baseName}.tsv`), 'utf8')
    for (const line of raw.split('\n').slice(1)) {
      const cols = line.split('\t')
      if (cols.length < 12) continue
      // TSV 的 level 列：1 页 / 2 块 / 3 段 / 4 行 / 5 词。
      // 只收词级条目，否则整行文本会被当成一个「词」写进置信度表，
      // 置信度按行覆盖、逐词计票也会被污染。
      if (cols[0] !== '5') continue
      const conf = Number(cols[10])
      const text = cols[11]
      if (!text || !text.trim()) continue
      if (!Number.isFinite(conf)) continue
      words.push({
        text,
        confidence: conf,
        left: Number(cols[6]) || 0,
        top: Number(cols[7]) || 0,
        width: Number(cols[8]) || 0,
        height: Number(cols[9]) || 0
      })
    }
  } catch {
    return { confidence: 0, words }
  }
  const scored = words.filter((word) => word.confidence > 0)
  const confidence = scored.length
    ? Math.round(scored.reduce((sum, word) => sum + word.confidence, 0) / scored.length)
    : 0
  return { confidence, words }
}

/**
 * 执行原生 OCR：pdftoppm 渲染指定页 → tesseract CLI 识别（txt + 可选 pdf）。
 * 与 zotero-ocr 一致的默认参数：PSM 3、语言 chi_sim+eng、300 DPI。
 */
export async function runNativeOcr(bytes: Uint8Array, options: NativeOcrOptions): Promise<NativeOcrResult> {
  const tess = getTesseractPaths()
  if (!tess || !isNativeOcrAvailable()) {
    throw new Error('原生 OCR 工具不可用（缺少 Tesseract 或 pdftoppm）')
  }
  const pages = [...new Set(options.pages)].filter((page) => Number.isInteger(page) && page > 0).sort((a, b) => a - b)
  const language = options.language || 'chi_sim+eng'
  const dpi = Math.max(150, Math.min(600, options.dpi ?? 300))
  const outputPdfPath = options.outputPdfPath
  if (pages.length === 0) {
    return { pages: [], text: '', failedPages: [], cacheHit: false, engine: 'native-tesseract', language, dpi }
  }

  const cachePath = getCachePath(bytes, pages, language, dpi)
  const cached = await readCache(cachePath)
  if (cached && !options.buildSearchablePdf) return cached

  const render = await renderPdfPagesWithPoppler(bytes, pages, dpi)
  if (!render || render.images.length === 0) {
    throw new Error('pdftoppm 渲染页面失败')
  }

  const results: NativeOcrPage[] = []
  const failedPages: number[] = []
  let combinedTxt: string[] = []

  try {
    for (let index = 0; index < pages.length; index += 1) {
      const pageNumber = pages[index]
      // 按页号取图像，不能按数组下标推断：某页渲染失败时数组会错位，OCR 会认错页。
      const imagePath = render.byPage[pageNumber]
      if (!imagePath) { failedPages.push(pageNumber); continue }
      options.onProgress?.({
        percent: Math.round((index / pages.length) * 100),
        message: `正在处理第 ${pageNumber} 页`,
        pageNumber
      })
      // 输出到临时子目录：base-*.txt / base-*.pdf
      const workDir = join(render.dir, `page-${pageNumber}-out`)
      await mkdir(workDir, { recursive: true })
      const base = join(workDir, `p${pageNumber}`)
      const args = [
        '--tessdata-dir', tess.tessdata,
        '-l', language,
        '--psm', '3',
        '-c', 'preserve_interword_spaces=1',
        imagePath,
        base,
        'txt',
        'pdf',
        'tsv'
      ]
      const { code } = await runExe(tess.exe, args, render.dir)
      if (code !== 0) { failedPages.push(pageNumber); continue }
      let text = ''
      try {
        text = (await readFile(`${base}.txt`, 'utf8')).trim()
      } catch { /* 空页 */ }
      const confidence = (await readWords(workDir, `p${pageNumber}`))
      const words = confidence.words
      if (text) combinedTxt.push(text)
      results.push({ pageNumber, text, confidence: confidence.confidence, words })
    }

    let ocrPdfPath: string | undefined
    if (options.buildSearchablePdf) {
      // 合并各页 PDF（每页是「图像 + 隐藏文本层」的可搜索 PDF）
      ocrPdfPath = await mergePagePdfs(render.dir, pages, outputPdfPath ?? join(render.dir, 'ocr.pdf'))
    }

    const result: NativeOcrResult = {
      pages: results,
      text: combinedTxt.join('\n\n'),
      failedPages,
      cacheHit: false,
      engine: 'native-tesseract',
      language,
      dpi,
      ocrPdfPath
    }
    if (!options.buildSearchablePdf) await writeCache(cachePath, result)
    return result
  } finally {
    // 渲染目录由调用方按策略清理；这里只清理我们创建的子输出目录
    // （保留目录供 PDF 合并已完成；长时间运行由 cleanPopplerCache 清理）
  }
}

/** 合并多页「可搜索 PDF」为一份 PDF（用 pdfunite if available；否则按顺序字节拼接页码）。 */
async function mergePagePdfs(renderDir: string, pages: number[], outputPath: string): Promise<string> {
  const pagePdfs: string[] = []
  for (const pageNumber of pages) {
    const candidate = join(renderDir, `page-${pageNumber}-out`, `p${pageNumber}.pdf`)
    if (existsSync(candidate)) pagePdfs.push(candidate)
  }
  if (pagePdfs.length === 0) return ''
  const paths = getPopplerPaths()
  const pdfunite = paths ? join(paths.binDir, process.platform === 'win32' ? 'pdfunite.exe' : 'pdfunite') : ''
  if (pdfunite && existsSync(pdfunite) && pagePdfs.length > 1) {
    const { code } = await runExe(pdfunite, [...pagePdfs, outputPath], dirname(pdfunite), 60_000)
    if (code === 0 && existsSync(outputPath)) return outputPath
  }
  if (pagePdfs.length === 1) {
    const buf = await readFile(pagePdfs[0])
    await writeFile(outputPath, buf)
    return outputPath
  }
  // 多页但没有 pdfunite：返回 NULL（调用方知道未生成副本）
  return ''
}

/** 清理原生 OCR 缓存与渲染临时目录。 */
export async function cleanNativeOcrCache(): Promise<number> {
  let removed = 0
  for (const dir of [join(app.getPath('userData'), 'native-ocr-cache')]) {
    try {
      const entries = await readdir(dir)
      for (const name of entries) {
        try { await rm(join(dir, name), { recursive: true, force: true }); removed += 1 } catch { /* ignore */ }
      }
    } catch { /* 不存在 */ }
  }
  return removed
}

export type NativeOcrEnv = {
  tesseract: { available: boolean; version?: string }
  pdftoppm: { available: boolean }
  languages: string[]
  engine: 'native-tesseract' | 'unavailable'
}

/** 首次启动环境检查：Tesseract CLI 是否可用、语言包、pdftoppm。 */
export function checkNativeOcrEnvironment(): NativeOcrEnv {
  const tess = getTesseractPaths()
  const poppler = getPopplerPaths()
  const tesseractAvailable = Boolean(tess)
  const pdftoppmAvailable = Boolean(poppler?.pdftoppm)
  let languages: string[] = []
  if (tess) {
    for (const name of ['chi_sim.traineddata', 'eng.traineddata', 'chi_tra.traineddata', 'osd.traineddata']) {
      if (existsSync(join(tess.tessdata, name))) languages.push(name.replace('.traineddata', ''))
    }
  }
  return {
    tesseract: { available: tesseractAvailable, version: tess ? '5.4.0' : undefined },
    pdftoppm: { available: pdftoppmAvailable },
    languages,
    engine: tesseractAvailable && pdftoppmAvailable ? 'native-tesseract' : 'unavailable'
  }
}
