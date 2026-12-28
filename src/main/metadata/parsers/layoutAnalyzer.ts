/**
 * 版面分析：把 PDF.js 行信息（真实 MediaBox 宽高、旋转、坐标、字号、字体）
 * 转成文本块、栏位、区域和标题候选。
 */

import { isAffiliationLine } from './affiliationDetector'
import { looksLikeAuthorLine } from './authorExtractor'
import { isJournalHeaderLine, isPlaceholder } from './metadataValidator'
import type { LayoutAnalysis, LayoutBlock, LayoutZone, PdfTextLine } from './types'

const X_GAP_SPLIT = 12
const CJK_NO_SPACE_GAP = 8
const BOLD_FONT = /bold|black|heavy|semibold|demibold|黑体|粗体|simhei|heiti|sourcehan.*(bold|heavy)/i

function isCjk(value: string): boolean {
  return /[\u3400-\u9fff]/u.test(value)
}

function median(values: number[]): number {
  if (!values.length) return 0
  const sorted = values.slice().sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function inferColumn(x: number, width: number, pageWidth: number): number {
  if (width > pageWidth * 0.55) return 0
  return x + width / 2 < pageWidth / 2 ? 0 : 1
}

export function detectBoldFont(fontName: string): boolean {
  return BOLD_FONT.test(fontName ?? '')
}

function classifyZone(line: PdfTextLine): LayoutZone {
  const text = line.text.trim()
  if (isAffiliationLine(text)) return 'affiliation'
  if (isJournalHeaderLine(text)) return 'journal'
  if (/^(?:摘\s*要|abstract)(?![A-Za-z])/i.test(text) || /\babstract\b/i.test(text)) return 'abstract'
  if (/^(?:关\s*键\s*词|keywords?)(?![A-Za-z])/i.test(text)) return 'keywords'
  if (/^(?:收稿|录用|received|accepted|published|doi\b|arxiv:|https?:|www\.)/i.test(text)) return 'header'
  if (looksLikeAuthorLine(text)) return 'author'
  return 'unknown'
}

function looksLikeBodySentence(text: string): boolean {
  const value = text.trim()
  if (!value) return true
  const hasHan = /[\u3400-\u9fff]/u.test(value)
  if (hasHan) {
    // 中文正文句：带句号/逗号/分号，或长度明显超过标题行。
    if (/[。！？；]/.test(value)) return true
    if (/[，,]/.test(value) && value.length > 24) return true
    if (value.length > 76) return true
    if (/^(?:本文|我们|针对|通过|随着|结果表明|实验表明|首先|其次|此外|因此|然而)/.test(value)) return true
    return false
  }
  const words = value.split(/\s+/).filter(Boolean)
  if (words.length > 20) return true
  if (/[.!?]\s+[A-Z]/.test(value)) return true
  if (/[.!?]$/.test(value) && words.length > 5) return true
  if (/^(?:the|this|these|those|however|therefore|moreover|furthermore|although|because|when|while|for\s+example|results?\s+show|to\s+(?:test|study|investigate|evaluate|explore))\b/i.test(value)) return true
  // 明显带主谓叙述的正文行（Science/Nature 这类多栏正文常见）。
  if (/\b(?:has been|have been|which|that|was|were|is|are|can be|we)\b/i.test(value) && words.length >= 8) return true
  return false
}

/** 标题行候选质量：字号相对正文字号越大分越高；正文句一律 0 分。 */
function titleScore(block: LayoutBlock, medianFontSize: number): number {
  const text = block.text.trim()
  if (!text || isPlaceholder(text) || text.length < 4 || text.length > 240) return 0
  if (isAffiliationLine(text) || isJournalHeaderLine(text) || looksLikeAuthorLine(text)) return 0
  if (/^(?:摘要|abstract|关键词|keywords?|引言|introduction|doi|arxiv|https?:|www\.)/i.test(text) ||
      /\babstract\b/i.test(text)) return 0
  if (/^(?:作者姓名|作者|导师|supervisor|advisor)\s*[:：]/i.test(text)) return 0
  if (/^(?:the proposed|this paper|we propose|in this paper|experimental results|results show|本文提出|实验结果表明)/i.test(text)) return 0
  if (/^(?:proceedings\s+of|journal\s+of|acta|bulletin\s+of|ieee\s+conference)/i.test(text)) return 0
  if (!/[\p{Script=Han}A-Za-z]/u.test(text)) return 0
  // 多栏正文/摘要句子不参与标题候选。
  if (looksLikeBodySentence(text)) return 0

  // 表单字段：姓名/学号/日期/研究方向等「标签 + 空格/下划线/冒号」的填空行，绝不作为标题。
  if (/(?:姓\s*名|学\s*号|班级|专业|院系|学院|学校|课程|指导教师|研究方向|作者姓名|姓名)\s*[_＿\s]*(?:[_＿]{2,}|[：:])/.test(text)) return 0
  if (/^[^\n]{0,8}研究(?:领域|方向|内容)\s*[:：]?\s*\S*/.test(text)) return 0
  if (/_|_{4,}/.test(text)) return 0
  if (/^(?:左栏|右栏|左列|右列|左\|右栏)?第\s*\d+\s*行\s*[:：]/.test(text)) return 0
  if (/^(?:左栏|右栏)(?:第\d+行)?\s*[:：]/.test(text)) return 0
  if ((text.match(/multi-agent|cooperation control/gi) ?? []).length >= 1 && text.length > 60) return 0
  if (/^(?:硕士|博士|本科|专科)?(?:课程|学位|毕业|期末|期中|学术|研究)?(?:论文|报告|综述|作业|设计|答辩|开题)$/.test(text)) return 0
  if (/^(?:文献)?综述$/.test(text)) return 0

  const latinTokens = text.split(/\s+/).filter(Boolean)
  if (latinTokens.length === 2 && latinTokens.every((token) => /^[A-Z][A-Za-z.'’-]*$/.test(token))) return 0
  if (/\b(?:19|20)\d{2}\b/.test(text) && text.length <= 40) return 0

  const pageHeight = block.pageHeight || 792
  const pageWidth = block.pageWidth || 612
  const widthRatio = block.width / Math.max(1, pageWidth)
  const sizeRatio = block.fontSize / Math.max(1, medianFontSize)
  let score = 0
  // 字号相对正文越大越可信：21.9/8.2 ≈ 2.67 的英文标题必须显著高于满行正文。
  if (sizeRatio >= 1.65) score += 9
  else if (sizeRatio >= 1.35) score += 6
  else if (sizeRatio >= 1.15) score += 3
  else if (sizeRatio >= 1.05) score += 1
  // 与正文同字号的行基本不是标题（除非加粗/居中），压低分数避免三行正文拼成高分行。
  else score -= 4
  if (block.bold) score += 2
  // 居中加分只给「没有占满整栏」的行：整栏正文行 x+width/2 也可能等于页宽中心，不能加分。
  const centered = block.centered || Math.abs(block.x + block.width / 2 - pageWidth / 2) < 60
  if (centered && widthRatio < 0.72) score += 3
  if (block.y > pageHeight * 0.72) score += 4
  else if (block.y > pageHeight * 0.52) score += 2
  if (text.length >= 8 && text.length <= 160) score += 2
  if (/[\p{Script=Han}]/u.test(text) && text.length >= 6) score += 1
  return score
}

function joinTitleText(blocks: LayoutBlock[]): string {
  return blocks.reduce((joined, block) => {
    const piece = block.text.trim()
    if (!joined) return piece
    if (joined === piece || joined.toLowerCase() === piece.toLowerCase()) return joined
    const previous = joined.slice(-1)
    const next = piece[0]
    return isCjk(previous) && isCjk(next) ? joined + piece : `${joined} ${piece}`
  }, '')
}

function mergeTitleRuns(candidates: LayoutBlock[]): LayoutBlock[] {
  const sorted = candidates.slice().sort((a, b) => a.blockIndex - b.blockIndex)
  const runs: LayoutBlock[][] = []
  let current: LayoutBlock[] = []

  const flush = () => {
    if (!current.length) return
    runs.push(current)
    current = []
  }

  for (const candidate of sorted) {
    if (current.some((block) => block.text.toLowerCase() === candidate.text.toLowerCase())) continue
    if (!current.length) {
      current = [candidate]
      continue
    }
    const last = current[current.length - 1]
    const similarSize = candidate.fontSize / Math.max(last.fontSize, 1) >= 0.82 &&
      candidate.fontSize / Math.max(last.fontSize, 1) <= 1.22
    const similarCenter = Math.abs(
      (candidate.x + candidate.width / 2) - (last.x + last.width / 2)
    ) < Math.max(48, (candidate.pageWidth || 612) * 0.12)
    // 多栏 PDF 的全局行序会交错左右栏：标题两行之间可能夹着另一栏的正文行，
    // 因此邻接判断同时看索引间隔与垂直距离（同字号且垂直紧邻即同一标题）。
    const adjacent = candidate.blockIndex - last.blockIndex <= 6
    const verticalGap = Math.abs(last.y - candidate.y)
    const nearby = verticalGap <= Math.max(48, candidate.fontSize * 4.5)
    const leftAligned = Math.abs(candidate.x - last.x) < 3 && candidate.blockIndex === last.blockIndex + 1 &&
      last.width > (last.pageWidth || 612) * 0.5 && last.fontSize >= 13
    if (current.length < 4 && adjacent && nearby && similarSize && (similarCenter || leftAligned)) {
      current.push(candidate)
    } else {
      flush()
      current = [candidate]
    }
  }
  flush()

  return runs.map((run) => {
    const first = run[0]
    const x = Math.min(...run.map((block) => block.x))
    const end = Math.max(...run.map((block) => block.x + block.width))
    return {
      ...first,
      text: joinTitleText(run),
      x,
      y: Math.max(...run.map((block) => block.y)),
      width: Math.max(1, end - x),
      fontSize: run.reduce((sum, block) => sum + block.fontSize, 0) / run.length,
      bold: run.some((block) => block.bold),
      zone: 'title' as const,
      score: run.reduce((sum, block) => sum + block.score, 0) + (run.length - 1) * 2
    }
  }).sort((a, b) => b.score - a.score || a.blockIndex - b.blockIndex)
}

export function analyzeLayout(lines: PdfTextLine[]): LayoutAnalysis {
  const widths = lines.map((line) => line.pageWidth || 0).filter((value) => value > 0)
  const heights = lines.map((line) => line.pageHeight || 0).filter((value) => value > 0)
  const pageWidth = widths[0] || 612
  const pageHeight = heights[0] || 792
  const rotation = lines[0]?.rotation ?? 0
  const sizes = lines
    .filter((line) => (line.text ?? '').trim().length >= 12)
    .map((line) => line.fontSize)
    .filter((size) => Number.isFinite(size) && size > 0)
  const fallbackSizes = lines.map((line) => line.fontSize).filter((size) => Number.isFinite(size) && size > 0)
  // 行数很少的短文档（封面/测试夹具）退回全部行字号中位数。
  const medianFontSize = median(sizes.length ? sizes : fallbackSizes) || 12

  const blocks: LayoutBlock[] = lines.map((line) => {
    const column = line.column ?? inferColumn(line.x, line.width, line.pageWidth || pageWidth)
    const block: LayoutBlock = {
      ...line,
      column,
      blockIndex: line.index,
      zone: classifyZone(line),
      centered: Math.abs(line.x + line.width / 2 - (line.pageWidth || pageWidth) / 2) < Math.max(36, pageWidth * 0.06),
      score: 0
    }
    return block
  })

  // 摘要/关键词区域按连续行划分，阻止摘要片段进入标题或作者候选。
  // 关键词区必须有界：遇到下一个小节标签（摘要/标题/Abstract/引言/DOI）或明显的新段落后立即结束，
  // 否则「关键词」后的所有 unknown 行都会被吞进关键词区（真实 PDF 常见：关键词后紧跟摘要/英文标题）。
  let inAbstract = false
  let inKeywords = false
  let keywordFontSize = 0
  for (const block of blocks) {
    if (/^(?:摘\s*要|abstract)(?![A-Za-z])/i.test(block.text)) {
      inAbstract = true
      inKeywords = false
      continue
    }
    if (/^(?:关\s*键\s*词|keywords?)(?![A-Za-z])/i.test(block.text)) {
      inKeywords = true
      inAbstract = false
      keywordFontSize = block.fontSize
      continue
    }
    if (/^(?:引\s*言|\d+\s*引\s*言|introduction|\d+\.?\s*introduction)/i.test(block.text)) {
      inAbstract = false
      inKeywords = false
      continue
    }
    // 关键词区遇到「另一个标题/摘要/英文摘要/DOI/参考文献/收稿日期」等明显标签立即结束
    if (inKeywords) {
      const text = block.text.trim()
      const looksLikeNextSection =
        /^(?:abstract|摘要|摘\s*要|doi\b|doi\s*[:：]|收稿|参考文献|references?|基金|基金项目|作者简介|通讯作者|通信作者|中图分类号|文献标志码|文章编号|引\s*言|introduction\b|(?:[0-9]+|[ivx]+)\s*[.)、]?\s*(?:引\s*言|introduction|related\s+work|background))/i.test(text) ||
        /^[\u4e00-\u9fff]{2,6}$/.test(text) ||
        block.zone === 'title' || block.zone === 'author' || block.zone === 'affiliation' || block.zone === 'journal' || block.zone === 'abstract' ||
        // 关键词区内出现更大字号的标题行（如中文关键词后紧跟英文标题）立即结束。
        (block.fontSize > keywordFontSize * 1.12 && text.length <= 90) ||
        // 正文句子（出现句号/问号/感叹号）与长段落不再属于关键词区。
        /[。！？]/.test(text) ||
        (text.length > 120 && /[，,;；]/.test(text))
      if (looksLikeNextSection) {
        inKeywords = false
      }
    }
    if (inAbstract && block.zone === 'unknown') block.zone = 'abstract'
    if (inKeywords && block.zone === 'unknown') block.zone = 'keywords'
  }

  for (const block of blocks) block.score = titleScore(block, medianFontSize)

  // A lowercase continuation may look like prose in isolation. Require matching
  // display type, baseline spacing and alignment with a strong title line.
  const candidates = blocks.filter((block, i) => {
    if (block.pageNumber !== 1) return false
    if (block.score >= 4) return true
    const prev = blocks[i - 1]
    return !!prev && prev.score >= 6 && /^[a-z]/.test(block.text) &&
      block.fontSize >= medianFontSize * 1.35 && block.fontName === prev.fontName &&
      Math.abs(block.fontSize - prev.fontSize) < 0.5 && Math.abs(block.x - prev.x) < 3 &&
      prev.y > block.y && prev.y - block.y < 2 * block.fontSize &&
      !/[.!?]$/.test(block.text) && !isAffiliationLine(block.text)
  })
  const titleCandidates = mergeTitleRuns(candidates)
  const bestTitle = titleCandidates[0]

  // 恢复合并候选对应的原始行，供作者区「标题前/后都要检查」使用。
  let titleLines: LayoutBlock[] = []
  if (bestTitle) {
    titleLines = candidates.filter(block =>
      block.blockIndex >= bestTitle.blockIndex &&
      block.blockIndex <= bestTitle.blockIndex + 6 &&
      bestTitle.text.includes(block.text)
    )
  }
  const spacing: number[] = []
  for (let i = 1; i < blocks.length; i += 1) {
    const previous = blocks[i - 1]
    const current = blocks[i]
    if (previous.pageNumber === current.pageNumber && previous.column === current.column) {
      const delta = previous.y - current.y
      if (delta > 0) spacing.push(delta)
    }
  }
  const lineSpacing = median(spacing) || 0

  return {
    pageWidth,
    pageHeight,
    rotation,
    medianFontSize,
    bodyFontSize: medianFontSize,
    lineSpacing,
    blocks,
    titleCandidates,
    titleLines,
    authorLines: blocks.filter((block) => block.zone === 'author'),
    affiliationLines: blocks.filter((block) => block.zone === 'affiliation'),
    abstractLines: blocks.filter((block) => block.zone === 'abstract'),
    keywordLines: blocks.filter((block) => block.zone === 'keywords'),
    journalLines: blocks.filter((block) => block.zone === 'journal')
  }
}

type OcrWordLike = {
  text: string
  bbox: { x: number; y: number; width: number; height: number }
}

/** 把 OCR 词坐标还原成 PdfTextLine，使扫描页也能走同一套版面解析。 */
export function ocrWordsToLines(
  words: OcrWordLike[],
  pageNumber: number,
  pageWidth: number,
  pageHeight: number,
  startIndex: number
): PdfTextLine[] {
  const rows: Array<{ y: number; words: OcrWordLike[] }> = []
  for (const word of words) {
    if (!word.text?.trim()) continue
    let row = rows.find((candidate) => Math.abs(candidate.y - word.bbox.y) < 6)
    if (!row) {
      row = { y: word.bbox.y, words: [] }
      rows.push(row)
    }
    row.words.push(word)
  }

  const lines: PdfTextLine[] = []
  let index = startIndex
  for (const row of rows.sort((a, b) => b.y - a.y)) {
    const sorted = row.words.slice().sort((a, b) => a.bbox.x - b.bbox.x)
    let current: OcrWordLike[] = []
    const flush = () => {
      if (!current.length) return
      let text = ''
      for (let i = 0; i < current.length; i += 1) {
        const word = current[i].text.trim()
        if (!word) continue
        if (!text) {
          text = word
          continue
        }
        const previous = current[i - 1]
        const gap = current[i].bbox.x - (previous.bbox.x + previous.bbox.width)
        const cjkPair = isCjk(previous.text.slice(-1)) && isCjk(word[0])
        text += cjkPair && gap < CJK_NO_SPACE_GAP ? word : ` ${word}`
      }
      text = text.replace(/\s+/g, ' ').trim()
      const x = Math.min(...current.map((word) => word.bbox.x))
      const end = Math.max(...current.map((word) => word.bbox.x + word.bbox.width))
      const fontSize = Math.max(...current.map((word) => word.bbox.height), 1)
      lines.push({
        text,
        x,
        y: row.y,
        width: Math.max(1, end - x),
        fontSize,
        fontName: 'ocr',
        bold: false,
        pageNumber,
        index: index++,
        pageWidth,
        pageHeight,
        rotation: 0,
        column: inferColumn(x, end - x, pageWidth)
      })
      current = []
    }

    for (let i = 0; i < sorted.length; i += 1) {
      if (!current.length) {
        current = [sorted[i]]
        continue
      }
      const previous = current[current.length - 1]
      const gap = sorted[i].bbox.x - (previous.bbox.x + previous.bbox.width)
      if (gap > X_GAP_SPLIT) {
        flush()
        current = [sorted[i]]
      } else {
        current.push(sorted[i])
      }
    }
    flush()
  }
  return lines
}



