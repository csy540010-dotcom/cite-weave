/**
 * 附加文件文本抽取（纯逻辑）：
 * - docx：word/document.xml 中的 <w:t> 文本；
 * - pptx：ppt/slides/slideN.xml 中的 <a:t> 文本，按幻灯片顺序拼接；
 * - txt / md 等纯文本由渲染端直接读取；PDF 走 pdf:page-texts。
 */
import { readZipEntries } from '../plugins/zoteroXpi'

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(String(hex), 16)))
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&amp;/g, '&')
}

function collectXmlText(xml: string, tag: string): string {
  const pattern = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'g')
  const parts: string[] = []
  let match: RegExpExecArray | null
  while ((match = pattern.exec(xml))) {
    const text = decodeXmlEntities(match[1].replace(/<[^>]+>/g, ''))
    if (text) parts.push(text)
  }
  return parts.join('')
}

export function extractDocxText(buffer: Buffer): string {
  const files = readZipEntries(buffer)
  const entry =
    files.get('word/document.xml') ||
    [...files.entries()].find(([name]) => /^word\/document\d*\.xml$/i.test(name))?.[1]
  if (!entry) throw new Error('DOCX 文件中没有 word/document.xml。')
  const xml = entry.toString('utf8')
  // 以段落为单位换行，再抽取文本节点
  const paragraphs = xml.match(/<w:p(?:\s[^>]*)?>[\s\S]*?<\/w:p>/g) || [xml]
  const lines: string[] = []
  for (const paragraph of paragraphs) {
    const text = collectXmlText(paragraph, 'w:t')
    if (text.trim()) lines.push(text)
  }
  return lines.join('\n').trim()
}

export function extractPptxText(buffer: Buffer): string {
  const files = readZipEntries(buffer)
  const slides = [...files.entries()]
    .map(([name, data]) => ({ name, data }))
    .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name))
    .sort((a, b) => {
      const na = Number((a.name.match(/slide(\d+)\.xml$/i) || [])[1] || 0)
      const nb = Number((b.name.match(/slide(\d+)\.xml$/i) || [])[1] || 0)
      return na - nb
    })
  if (slides.length === 0) throw new Error('PPTX 文件中没有幻灯片。')
  const parts: string[] = []
  slides.forEach((slide, index) => {
    const xml = slide.data.toString('utf8')
    const lines = (xml.match(/<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g) || [xml])
      .map((paragraph) => collectXmlText(paragraph, 'a:t'))
      .filter((text) => text.trim())
    if (lines.length > 0) parts.push(`[幻灯片 ${index + 1}]\n${lines.join('\n')}`)
  })
  return parts.join('\n\n').trim()
}
