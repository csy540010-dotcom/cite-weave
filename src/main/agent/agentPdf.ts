/**
 * 外部智能体逐页读取 PDF：复用 pdfjs-dist 提取指定页文本，按「文件 + mtime + size」缓存页文本。
 * 只允许读取附件目录中的文件（resolveAttachmentPath 校验），不暴露任意磁盘路径。
 */
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'
import { resolveAttachmentPath } from '../attachments/attachmentStore'

export type AgentPdfPage = { page: number; text: string; hasText: boolean }

export type AgentPdfReadResult = {
  numPages: number
  pages: AgentPdfPage[]
  /** 单次调用最多返回的页数（超出时只返回前 MAX_PAGES_PER_CALL 页）。 */
  maxPagesPerCall: number
  truncated: boolean
  /** 有页面请求超出 PDF 页数范围时的提示。 */
  outOfRange: number[]
}

const MAX_PAGES_PER_CALL = 8
const MAX_CHARS_PER_PAGE = 10000

type CacheEntry = {
  mtimeMs: number
  size: number
  numPages: number
  pages: Map<number, string>
}

const cache = new Map<string, CacheEntry>()

function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 解析页码参数：支持 "1-3,5"、"1,2,5"、[1,2] 或空（默认前 2 页）。 */
export function parsePageSpec(spec: unknown): number[] {
  const rawList: number[] = []
  const pushRange = (start: number, end: number, step = 1): void => {
    const from = Math.max(1, Math.floor(Math.min(start, end)))
    const to = Math.min(5000, Math.floor(Math.max(start, end)))
    if (to - from > 80) return
    for (let n = from; n <= to; n += step) rawList.push(n)
  }
  if (Array.isArray(spec)) {
    for (const item of spec) {
      const value = Number(item)
      if (Number.isFinite(value) && value >= 1) rawList.push(Math.floor(value))
    }
  } else if (typeof spec === 'string' && spec.trim()) {
    for (const part of spec.split(/[，,;；\s]+/)) {
      const range = part.match(/^(\d+)\s*[-~–—至]\s*(\d+)$/)
      if (range) {
        pushRange(Number(range[1]), Number(range[2]))
        continue
      }
      const single = part.match(/^(\d+)$/)
      if (single) rawList.push(Number(single[1]))
    }
  }
  const unique = [...new Set(rawList.filter((n) => n >= 1))].sort((a, b) => a - b)
  if (!unique.length) return [1, 2]
  return unique
}

async function getPdfjs(): Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> {
  return import('pdfjs-dist/legacy/build/pdf.mjs')
}

function pdfjsOptions(bytes: Uint8Array): Record<string, unknown> {
  const assets = join(app.getAppPath(), 'node_modules', 'pdfjs-dist')
  return {
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
    cMapUrl: join(assets, 'cmaps') + '/',
    cMapPacked: true,
    standardFontDataUrl: join(assets, 'standard_fonts') + '/'
  }
}

async function extractPageText(page: unknown): Promise<string> {
  const content = await (page as { getTextContent: () => Promise<{ items: unknown[] }> })
    .getTextContent()
    .catch(() => ({ items: [] }))
  let text = ''
  for (const item of content.items) {
    if (!item || typeof item !== 'object' || !('str' in item)) continue
    const piece = item as { str?: string; hasEOL?: boolean }
    if (piece.str) text += piece.str
    if (piece.hasEOL) text += '\n'
  }
  return cleanText(text)
}

/**
 * 读取 PDF 指定页文本。pages 省略时读取前 2 页；一次最多 8 页。
 */
export async function readPdfPages(
  filePath: string,
  spec?: unknown
): Promise<AgentPdfReadResult> {
  const safePath = resolveAttachmentPath(filePath)
  if (!safePath) throw new Error('PDF 附件不存在或路径不在 CiteWeave 附件目录中。')
  const stat = statSync(safePath)
  let entry = cache.get(safePath)
  if (!entry || entry.mtimeMs !== stat.mtimeMs || entry.size !== stat.size) {
    entry = { mtimeMs: stat.mtimeMs, size: stat.size, numPages: 0, pages: new Map() }
    cache.set(safePath, entry)
  }
  const requestedAll = parsePageSpec(spec)
  const truncated = requestedAll.length > MAX_PAGES_PER_CALL
  const requested = requestedAll.slice(0, MAX_PAGES_PER_CALL)

  const needsOpen =
    !entry.numPages || requested.some((page) => !entry.pages.has(page))
  if (needsOpen) {
    const pdfjs = await getPdfjs()
    const bytes = readFileSync(safePath)
    const task = pdfjs.getDocument(pdfjsOptions(bytes) as never)
    try {
      const pdf = await task.promise
      entry.numPages = pdf.numPages
      for (const pageNumber of requested) {
        if (pageNumber > pdf.numPages || entry.pages.has(pageNumber)) continue
        const page = await pdf.getPage(pageNumber)
        try {
          const text = await extractPageText(page)
          entry.pages.set(pageNumber, text.slice(0, MAX_CHARS_PER_PAGE))
        } finally {
          page.cleanup()
        }
      }
    } finally {
      await task.destroy().catch(() => undefined)
    }
  }

  const inRange = requested.filter((page) => page <= entry.numPages)
  const outOfRange = requested.filter((page) => page > entry.numPages)
  if (!entry.numPages) throw new Error('无法解析该 PDF（可能已损坏或不是有效的 PDF 文件）。')
  const pages: AgentPdfPage[] = inRange.map((page) => {
    const text = entry.pages.get(page) ?? ''
    return {
      page,
      text: text || '（本页未提取到文字，可能是扫描版 PDF，需要先做 OCR / 翻译。）',
      hasText: Boolean(text)
    }
  })
  return {
    numPages: entry.numPages,
    pages,
    maxPagesPerCall: MAX_PAGES_PER_CALL,
    truncated,
    outOfRange
  }
}
