/**
 * 整页快照 → 可批注 PDF：
 * - 把文章阅读页保存的整页长截图（JPEG）按 A4 纵向比例纵向切片，每片作为一页嵌入 PDF（DCTDecode）；
 * - 生成的 PDF 是普通 PDF 文件，交给现有 PDF 阅读器打开后即可使用批注、笔记、自由写等能力；
 * - 不依赖第三方 PDF 库：直接手写最小 PDF 结构（Catalog / Pages / Page / Image XObject / 内容流 / 交叉引用表）。
 */
const PAGE_WIDTH_PT = 595.28 // A4 宽（pt）
const PAGE_HEIGHT_PT = 841.89 // A4 高（pt）
const JPEG_QUALITY = 82

export type SnapshotPdfResult = {
  bytes: Uint8Array
  pages: number
  width: number
  height: number
  pageWidth: number
  pageHeight: number
}

function fmt(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function buildPdf(
  pageImages: Array<{ jpeg: Uint8Array; width: number; height: number; pageWidth: number; pageHeight: number }>
): Uint8Array {
  const objects: Array<{ num: number; body: Buffer }> = []
  const total = pageImages.length
  const pageNums = pageImages.map((_, index) => 3 + index * 3)

  objects.push({
    num: 1,
    body: Buffer.from('<< /Type /Catalog /Pages 2 0 R >>', 'latin1')
  })
  objects.push({
    num: 2,
    body: Buffer.from(
      `<< /Type /Pages /Kids [${pageNums.map((num) => `${num} 0 R`).join(' ')}] /Count ${total} >>`,
      'latin1'
    )
  })

  pageImages.forEach((page, index) => {
    const pageNum = 3 + index * 3
    const contentNum = pageNum + 1
    const imageNum = pageNum + 2
    const width = fmt(page.pageWidth)
    const height = fmt(page.pageHeight)

    objects.push({
      num: pageNum,
      body: Buffer.from(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
          `/Resources << /XObject << /Im0 ${imageNum} 0 R >> >> /Contents ${contentNum} 0 R >>`,
        'latin1'
      )
    })

    const content = `q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`
    objects.push({
      num: contentNum,
      body: Buffer.concat([
        Buffer.from(`<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n`, 'latin1'),
        Buffer.from(content, 'latin1'),
        Buffer.from('\nendstream', 'latin1')
      ])
    })

    objects.push({
      num: imageNum,
      body: Buffer.concat([
        Buffer.from(
          `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
            `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.byteLength} >>\nstream\n`,
          'latin1'
        ),
        Buffer.from(page.jpeg),
        Buffer.from('\nendstream', 'latin1')
      ])
    })
  })

  objects.sort((a, b) => a.num - b.num)

  const chunks: Buffer[] = []
  let offset = 0
  const push = (buffer: Buffer) => {
    chunks.push(buffer)
    offset += buffer.byteLength
  }

  push(Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1'))

  const offsets = new Map<number, number>()
  for (const object of objects) {
    offsets.set(object.num, offset)
    push(Buffer.from(`${object.num} 0 obj\n`, 'latin1'))
    push(object.body)
    push(Buffer.from('\nendobj\n', 'latin1'))
  }

  const maxNum = objects.reduce((max, object) => Math.max(max, object.num), 0)
  const xrefOffset = offset
  let xref = `xref\n0 ${maxNum + 1}\n0000000000 65535 f \n`
  for (let num = 1; num <= maxNum; num += 1) {
    const at = offsets.get(num) ?? 0
    xref += `${String(at).padStart(10, '0')} 00000 n \n`
  }
  push(Buffer.from(xref, 'latin1'))
  push(
    Buffer.from(
      `trailer\n<< /Size ${maxNum + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
      'latin1'
    )
  )

  return new Uint8Array(Buffer.concat(chunks))
}

export async function snapshotToPdf(imageBytes: Uint8Array): Promise<SnapshotPdfResult> {
  if (!imageBytes || imageBytes.byteLength === 0) throw new Error('整页快照文件为空。')
  const { createCanvas, loadImage } = await import('@napi-rs/canvas')
  let image: Awaited<ReturnType<typeof loadImage>>
  try {
    image = await loadImage(Buffer.from(imageBytes))
  } catch {
    throw new Error('整页快照读取失败，无法转换为 PDF。')
  }
  const width = Math.max(1, Math.round(image.width))
  const height = Math.max(1, Math.round(image.height))

  // 每页放满页宽，页高按比例：一整页能容纳的图片像素高度
  const sliceHeight = Math.max(1, Math.floor(width * (PAGE_HEIGHT_PT / PAGE_WIDTH_PT)))
  const pages: Array<{
    jpeg: Uint8Array
    width: number
    height: number
    pageWidth: number
    pageHeight: number
  }> = []

  for (let y = 0; y < height; y += sliceHeight) {
    const slice = Math.min(sliceHeight, height - y)
    const canvas = createCanvas(width, slice)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, slice)
    ctx.drawImage(image, 0, y, width, slice, 0, 0, width, slice)
    const jpeg = canvas.toBuffer('image/jpeg', JPEG_QUALITY)
    pages.push({
      jpeg,
      width,
      height: slice,
      pageWidth: PAGE_WIDTH_PT,
      pageHeight: (PAGE_WIDTH_PT * slice) / width
    })
  }

  const bytes = buildPdf(pages)
  return {
    bytes,
    pages: pages.length,
    width,
    height,
    pageWidth: PAGE_WIDTH_PT,
    pageHeight: PAGE_HEIGHT_PT
  }
}
