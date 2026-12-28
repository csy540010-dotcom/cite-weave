/**
 * 全文对照翻译页（ReaderBilingualPage）的选区映射：
 * - 译文页的段落块渲染成真实可选文字，用户可像读原文一样划选中文；
 * - 这里把选中的译文区间映射回对应的英文原文区间，供批注定位到原文页、写入侧栏并自带译文。
 */
import type { BilingualBlock } from './readerBilingual'

type TextSpan = { start: number; end: number }

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function trimRange(text: string, start: number, end: number): TextSpan {
  let s = clamp(start, 0, text.length)
  let e = clamp(end, s, text.length)
  while (s < e && /\s/.test(text[s])) s += 1
  while (e > s && /\s/.test(text[e - 1])) e -= 1
  return { start: s, end: e }
}

/** 按句末标点拆句，保留每句在原文中的起止位置（小数点不当作句末）。 */
function sentenceSpans(text: string, terminators: RegExp): TextSpan[] {
  const spans: TextSpan[] = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    if (!terminators.test(text[index])) continue
    if (
      text[index] === '.' &&
      /\d/.test(text[index - 1] ?? '') &&
      /\d/.test(text[index + 1] ?? '')
    ) {
      continue
    }
    let end = index + 1
    while (end < text.length && /["'”’）)\]。！？；]/.test(text[end])) end += 1
    spans.push({ start, end })
    start = end
    index = end - 1
  }
  if (start < text.length) spans.push({ start, end: text.length })
  return spans.filter((span) => text.slice(span.start, span.end).trim().length > 0)
}

/** 英文片段两端扩展到完整单词，避免把单词切成半个。 */
function snapEnglishRange(text: string, start: number, end: number): string {
  let s = clamp(start, 0, text.length)
  let e = clamp(end, s, text.length)
  while (s > 0 && /[A-Za-z0-9]/.test(text[s - 1]) && /[A-Za-z0-9]/.test(text[s] ?? '')) s -= 1
  while (e > s && e < text.length && /[A-Za-z0-9]/.test(text[e - 1]) && /[A-Za-z0-9]/.test(text[e])) {
    e += 1
  }
  return text.slice(s, e).trim()
}

/**
 * 把译文（中文）中的字符区间映射为原文（英文）片段：
 * - 整段选中：直接返回整段原文；
 * - 中英文句数一致时按句一一对应，句数不同时按句序比例对齐到完整英文句子；
 * - 只选中单句局部时，在该句对应的英文句子内按字符占比细化并吸附到完整单词；
 * - 无法拆句时按字符占比映射；任何情况都保底返回原文而不是空串。
 */
export function mapTranslatedTextRangeToSource(
  sourceText: string,
  translatedText: string,
  start: number,
  end: number
): string {
  const translated = translatedText ?? ''
  const rawSource = sourceText ?? ''
  const source = rawSource.trim()
  if (!source) return ''
  if (!translated) return source
  const total = translated.length
  if (start <= 0 && end >= total) return source

  const selected = trimRange(translated, start, end)
  if (selected.end <= selected.start) return source

  const zhSpans = sentenceSpans(translated, /[。！？；!?;]/)
  const enSpans = sentenceSpans(rawSource, /[.!?;]/)
  if (zhSpans.length > 0 && enSpans.length > 0) {
    const firstIndex = zhSpans.findIndex((span) => span.end > selected.start)
    let lastIndex = -1
    for (let index = zhSpans.length - 1; index >= 0; index -= 1) {
      if (zhSpans[index].start < selected.end) {
        lastIndex = index
        break
      }
    }
    if (firstIndex >= 0 && lastIndex >= firstIndex) {
      let enFirstIndex: number
      let enLastIndex: number
      if (zhSpans.length === enSpans.length) {
        enFirstIndex = firstIndex
        enLastIndex = lastIndex
      } else {
        // 句数不一致（例如英文段落末尾混入了上一段残留的一句，多出一句）：按每句在整段中的
        // 中点位置找最接近的英文句子，而不是按序号硬折算，避免整段映射整体错开一句。
        const enMidRatios = enSpans.map(
          (span) => (span.start + span.end) / 2 / Math.max(1, rawSource.length)
        )
        const enIndexForZh = (index: number): number => {
          const span = zhSpans[index]
          const midRatio = (span.start + span.end) / 2 / Math.max(1, total)
          let best = 0
          let bestDiff = Number.POSITIVE_INFINITY
          for (let cursor = 0; cursor < enMidRatios.length; cursor += 1) {
            const diff = Math.abs(enMidRatios[cursor] - midRatio)
            if (diff < bestDiff) {
              bestDiff = diff
              best = cursor
            }
          }
          return best
        }
        enFirstIndex = enIndexForZh(firstIndex)
        enLastIndex = Math.max(enFirstIndex, enIndexForZh(lastIndex))
      }
      // 只选中同一句的局部：在对应英文句子内按占比细化并吸附到完整单词
      if (firstIndex === lastIndex && enFirstIndex === enLastIndex) {
        const zhSpan = zhSpans[firstIndex]
        const enSpan = enSpans[enFirstIndex]
        const zhLength = Math.max(1, zhSpan.end - zhSpan.start)
        const ratioStart = clamp((selected.start - zhSpan.start) / zhLength, 0, 1)
        const ratioEnd = clamp((selected.end - zhSpan.start) / zhLength, 0, 1)
        if (ratioEnd - ratioStart < 0.92) {
          const enLength = Math.max(1, enSpan.end - enSpan.start)
          const refined = snapEnglishRange(
            rawSource,
            enSpan.start + Math.floor(ratioStart * enLength),
            enSpan.start + Math.ceil(ratioEnd * enLength)
          )
          if (refined) return refined
        }
      }
      const result = rawSource.slice(enSpans[enFirstIndex].start, enSpans[enLastIndex].end).trim()
      if (result) return result
    }
  }

  // 回退：按字符在整段中的占比映射，并扩展到完整英文单词
  const ratioStart = selected.start / Math.max(1, total)
  const ratioEnd = selected.end / Math.max(1, total)
  const mapped = snapEnglishRange(
    rawSource,
    Math.floor(ratioStart * rawSource.length),
    Math.ceil(ratioEnd * rawSource.length)
  )
  return mapped || source
}

/** 全文对照译文块版本的映射：直接用块的原文与译文调用通用映射。 */
export function mapTranslatedRangeToSource(block: BilingualBlock, start: number, end: number): string {
  return mapTranslatedTextRangeToSource(block.text ?? '', block.translated ?? '', start, end)
}

export type BilingualSelectionPart = {
  block: BilingualBlock
  /** 本块内选中的译文片段 */
  selectedText: string
  /** 映射到的原文片段 */
  sourceText: string
}

export type BilingualSelectionResult = {
  selectedText: string
  parts: BilingualSelectionPart[]
}

/**
 * 读取译文页内的选区：找出与选区相交的译文块，并逐块换算出选中的译文与对应的原文片段。
 * 选中的是译文页真实 DOM 文本，因此能直接配合浏览器原生复制等快捷键。
 */
export function readBilingualSelection(
  selection: Selection | null,
  bilingualPage: HTMLElement,
  blocksById: Map<string, BilingualBlock>
): BilingualSelectionResult | null {
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (range.collapsed) return null
  if (
    !bilingualPage.contains(range.startContainer) &&
    !bilingualPage.contains(range.endContainer)
  ) {
    return null
  }
  const parts: BilingualSelectionPart[] = []
  const blockElements = bilingualPage.querySelectorAll<HTMLElement>(
    '.cw-reader-bilingual-block[data-block-id]'
  )
  blockElements.forEach((blockEl) => {
    const block = blocksById.get(blockEl.dataset.blockId ?? '')
    if (!block) return
    const textEl = blockEl.querySelector<HTMLElement>('.cw-reader-bilingual-text')
    const node = textEl?.firstChild
    if (!node || node.nodeType !== Node.TEXT_NODE) return
    const textNode = node as Text
    if (!range.intersectsNode(textNode)) return
    const length = textNode.data.length
    const start = range.startContainer === textNode ? clamp(range.startOffset, 0, length) : 0
    const end = range.endContainer === textNode ? clamp(range.endOffset, 0, length) : length
    if (end <= start) return
    const selectedText = textNode.data.slice(start, end).replace(/\s+/g, ' ').trim()
    if (!selectedText) return
    parts.push({
      block,
      selectedText,
      sourceText: mapTranslatedRangeToSource(block, start, end)
    })
  })
  if (parts.length === 0) return null
  return {
    selectedText: parts.map((part) => part.selectedText).join(' ').replace(/\s+/g, ' ').trim(),
    parts
  }
}
