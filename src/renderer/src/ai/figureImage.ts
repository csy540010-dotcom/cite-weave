/**
 * 把 PDF 指定页渲染为 JPEG 图片（供「画图/图表理解」自动附给多模态模型）。
 * 复用阅读器的 PDF.js 实例与 Worker，传入字节前复制一份，避免影响已缓存的 PDF 字节。
 */
import { createPdfLoadingTask } from '../reading/pdfjs'

export type RenderedPdfPage = { page: number; dataUrl: string }

export async function renderPdfPagesToJpeg(
  bytes: Uint8Array,
  pageNumbers: number[],
  maxWidth = 1280
): Promise<RenderedPdfPage[]> {
  const out: RenderedPdfPage[] = []
  if (!bytes || bytes.length === 0 || pageNumbers.length === 0) return out
  const loadingTask = createPdfLoadingTask(bytes)
  try {
    const doc = await loadingTask.promise
    for (const rawPage of pageNumbers) {
      const pageNumber = Math.min(doc.numPages, Math.max(1, Math.floor(Number(rawPage) || 1)))
      if (out.some((item) => item.page === pageNumber)) continue
      try {
        const page = await (
          doc as unknown as { getPage: (n: number) => Promise<any> }
        ).getPage(pageNumber)
        const base = page.getViewport({ scale: 1 })
        const scale = Math.min(2.2, Math.max(1, maxWidth / Math.max(1, base.width)))
        const viewport = page.getViewport({ scale })
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.floor(viewport.width))
        canvas.height = Math.max(1, Math.floor(viewport.height))
        const context = canvas.getContext('2d')
        if (!context) continue
        context.fillStyle = '#ffffff'
        context.fillRect(0, 0, canvas.width, canvas.height)
        await page.render({ canvas, canvasContext: context, viewport }).promise
        out.push({ page: pageNumber, dataUrl: canvas.toDataURL('image/jpeg', 0.86) })
        canvas.width = 0
        canvas.height = 0
      } catch (error) {
        console.warn('[CiteWeave AI] 渲染图表页失败', pageNumber, error)
      }
    }
  } catch (error) {
    console.warn('[CiteWeave AI] 打开 PDF 以截取图表页失败', error)
  } finally {
    try {
      await loadingTask.destroy()
    } catch {
      /* 忽略销毁失败 */
    }
  }
  return out
}
