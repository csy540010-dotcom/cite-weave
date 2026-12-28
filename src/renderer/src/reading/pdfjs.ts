/**
 * 统一的 PDF.js 初始化模块。
 *
 * 阅读器与附件缩略图必须共用同一份 PDF.js 实例和同一个 Worker：
 * - 入口一律使用 pdfjs-dist/legacy/build/pdf.mjs（与已安装版本 6.5.438 匹配）；
 * - Worker 必须使用同一版本的 legacy worker，并由 Vite 通过 ?url 打包到本地；
 * - 不使用 CDN，不关闭 Worker，不在单个组件里临时设置 workerSrc。
 *
 * 任意模块需要加载 PDF 时，只从此处导入 getDocument / createPdfLoadingTask。
 */
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

// 必须在任何 getDocument 调用之前设置。默认相对路径 "./pdf.worker.mjs"
// 在打包后的 Electron renderer（file:// 协议）中不存在，会导致
// "No GlobalWorkerOptions.workerSrc specified" 及预览失败。
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl

export { pdfjsLib, pdfWorkerUrl }

export type PdfDocument = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>
export type PdfPage = Awaited<ReturnType<PdfDocument['getPage']>>

/** 与阅读器一致的加载参数：Electron 内不依赖网络字体。 */
export function createPdfLoadingTask(bytes: Uint8Array) {
  const assets = new URL(import.meta.env.DEV ? '/node_modules/pdfjs-dist/' : './pdfjs/', document.baseURI)
  // PDF.js 会把 data 的底层 ArrayBuffer 转移（transfer）给 Worker，原数组随即 detached。
  // 调用方常把同一份字节留在状态/缓存里反复使用（如译文内存字节在“原文 / 译文”间来回切换），
  // 必须传副本，否则第二次加载会报 DataCloneError: An ArrayBuffer is detached。
  return pdfjsLib.getDocument({ data: bytes.slice(), useSystemFonts: true, disableFontFace: true,
    cMapUrl: assets.href + 'cmaps/', cMapPacked: true,
    standardFontDataUrl: assets.href + 'standard_fonts/' })
}

export type PdfFailureStage = 'read' | 'worker' | 'parse' | 'render'

const USER_MESSAGE: Record<PdfFailureStage, string> = {
  read: '无法读取附件文件，请检查文件是否存在',
  worker: 'PDF 渲染组件加载失败，请点击「重试」重新加载',
  parse: 'PDF 文件解析失败，文件可能已损坏',
  render: '页面渲染失败'
}

/** 从异常文本中识别 Worker 类错误，便于区分解析失败与组件加载失败。 */
function detectStage(stage: PdfFailureStage, err: unknown): PdfFailureStage {
  if (stage !== 'parse') return stage
  const message = err instanceof Error ? err.message : String(err)
  // 已销毁 / 缓冲区转移等运行期异常并不是「组件没装好」，不要误报成 Worker 加载失败。
  if (/detached|DataCloneError|was destroyed|RenderingCancelled|AbortException/i.test(message)) return stage
  if (/setting\s+up\s+fake\s+worker|GlobalWorkerOptions|workerSrc|worker\s+(failed|was not found|could not be loaded)/i.test(message)) return 'worker'
  return stage
}

/**
 * 记录具体异常到开发日志，返回可展示给用户的简短提示。
 * 不把所有错误折叠成笼统的「预览失败」。
 */
export function reportPdfError(
  stage: PdfFailureStage,
  err: unknown,
  context?: string
): string {
  const actual = detectStage(stage, err)
  const detail = err instanceof Error
    ? `${err.message}${err.stack ? `\n${err.stack}` : ''}`
    : String(err)
  console.error(`[CiteWeave PDF · ${actual}]${context ? ` ${context}` : ''}`, detail)
  return USER_MESSAGE[actual]
}
