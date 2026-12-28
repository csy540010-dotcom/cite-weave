/**
 * 关键词提取与清洗（中英文统一逻辑）。
 *
 * 根因修复：
 * - PDF / Poppler 行文本里关键词常常跨行、跨栏，且英文会出现跨行连字符（archi- / tecture）；
 *   旧逻辑只取关键词标签所在「一行」并按分隔符切分，导致：
 *   正文句子被当关键词、参考文献片段混入、英文被截断成 "system archi-" + 单独一行。
 * - 这里按「标签行 + 允许的续行」收集关键词段落，遇到摘要/引言/正文/参考文献/单位/作者等立即停止；
 *   再做去前缀、拆分隔符、修断词、去编号/引用、排除整句、去重、限量。
 * - 不依赖 DOM / Electron，可在 Node 验收脚本中直接用真实 PDF 文本测试。
 */

import { isAffiliationLine } from './affiliationDetector'
import { looksLikeAuthorLine } from './authorExtractor'
import type { LayoutAnalysis, PdfTextLine } from './types'

export type KeywordExtraction = {
  zh: string[]
  en: string[]
  /** 真正来自原文标签的内容（用于区分「没有关键词」与「解析失败」）。 */
  foundLabels: string[]
}

const KEYWORD_LABEL =
  /^\s*(?:关\s*键\s*词|关键字|author\s+keywords?|index\s+terms|key\s*words?|keywords?)\s*[:：\-—]?\s*/i

const ZH_LABEL = /^\s*(?:关\s*键\s*词|关键字)\s*[:：]?\s*/

/** 关键词区域遇到这些内容立即停止。 */
const KEYWORD_STOP_LABEL =
  /^(?:摘\s*要|摘\s*要\s*[:：]|abstract\b|abstract\s*[:：]|中图分类号|文献标志码|文章编号|doi\b|doi\s*[:：]|收稿日期|收\s*稿|录用|基金项目|作者简介|通讯作者|通信作者|references?\b|参考文献|引\s*言|introduction\b|(?:[0-9]+|[ivx]+)\s*[.)、]?\s*(?:引\s*言|introduction|related\s+work|background|method|methods|conclusion|结\s*论|前言))/i

const CJK_CHAR = /[\u3400-\u9fff]/u
const HAN_RUN = /[\u3400-\u9fff]/gu

function cleanSpace(value: string): string {
  return (value ?? '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 中文关键词里 PDF 常把词与词之间拆出空格（"复杂适应系统 理论"），仅去除汉字之间的空格。 */
function joinHanSpacing(value: string): string {
  let text = value
  let previous = ''
  while (previous !== text) {
    previous = text
    text = text.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
  }
  // 全角标点两侧空格也去掉（"空战 ；" → "空战；"）。
  return text.replace(/\s+([，；：、。])/g, '$1').replace(/([，；：、。])\s+/g, '$1').trim()
}

export function detectKeywordLanguage(value: string): 'zh' | 'en' {
  return CJK_CHAR.test(value) ? 'zh' : 'en'
}

function looksLikeSentence(text: string, lang: 'zh' | 'en'): boolean {
  if (lang === 'zh') {
    if (/[。！？!?]/.test(text)) return true
    if (text.length > 30) return true
    if (/(?:本文|我们|作者|结果表明|实验表明|提出了一种|进行了|分析了|旨在|首先|其次)/.test(text)) return true
    // 「…的体系架构设计方法」这类正文片段：带明显叙述结构且偏长。
    if (text.length > 18 && /(?:的|了|是|和|与|及)/.test(text)) return true
    return false
  }
  const words = text.split(/\s+/).filter(Boolean)
  if (words.length > 9) return true
  if (/[.!?]$/.test(text) && words.length > 3) return true
  if (/[!?]/.test(text)) return true
  if (/^(?:this\s+paper|we\s+|in\s+this\s+paper|the\s+proposed|results?\s+show|recently|here\s+we|however|therefore|moreover|furthermore)\b/i.test(text)) {
    return true
  }
  if (text.length > 72) return true
  return false
}

function looksLikeReferenceOrNoise(text: string): boolean {
  if (!text) return true
  if (/^\[\d+(?:\s*[-,–]\s*\d+)*\]/.test(text)) return true
  if (/参考文献|references?\s*$/i.test(text)) return true
  if (/@[A-Za-z0-9.-]+\./.test(text)) return true
  if (/https?:\/\/|www\./i.test(text)) return true
  if (/^10\.\d{4,9}\//.test(text)) return true
  if (/^doi\s*[:：]/i.test(text)) return true
  // 典型参考文献条目：作者, 期刊, 年, 卷(期), 页码
  if (/\b(?:19|20)\d{2}\b\s*[,;]\s*\d+/.test(text) && text.split(/\s+/).length > 6) return true
  if (/(?:^|\s)(?:vol\.?|no\.?|pp\.?)\s*\d+/i.test(text)) return true
  return false
}

/** 清洗单个候选关键词；不合格返回空字符串。 */
export function cleanKeywordItem(raw: string): string {
  let text = cleanSpace(raw)
  if (!text) return ''
  text = text.replace(KEYWORD_LABEL, '').trim()
  // 去掉项目符号、序号前缀。
  text = text.replace(/^(?:[-–—•·*◆◇▪▫●○■□]|\(?\d{1,2}\)|\d{1,2}[.)、]|\[\d{1,2}\])\s*/, '').trim()
  // 去掉引用角标（[1]、[2,3]、[4-6]、(1,2)）。
  text = text.replace(/\[\s*\d+(?:\s*[-,，–]\s*\d+)*\s*\]/g, ' ')
  text = text.replace(/\(\s*\d+(?:\s*[,，]\s*\d+)*\s*\)/g, ' ')
  text = joinHanSpacing(text)
  // 去掉首尾引号与标点。
  text = text
    .replace(/^[\s"“”'‘’《》〈〉「」【】()（）]+/, '')
    .replace(/[\s"“”'‘’《》〈〉「」【】()（）,，.。;；:：、\-–—_]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return ''

  const lang = detectKeywordLanguage(text)
  if (lang === 'zh') {
    const hanCount = (text.match(HAN_RUN) ?? []).length
    if (hanCount < 2) return ''
    if (text.length < 2 || text.length > 34) return ''
  } else {
    if (text.length < 2 || text.length > 72) return ''
    if (!/[A-Za-z]{2,}/.test(text)) return ''
  }
  if (looksLikeReferenceOrNoise(text)) return ''
  if (looksLikeSentence(text, lang)) return ''
  if (/^[\d\s.,;:%()\-–—]+$/.test(text)) return ''
  if (isAffiliationLine(text)) return ''
  if (looksLikeAuthorLine(text)) return ''
  // 只剩一个词或过短的英文虚词没有意义。
  if (lang === 'en' && /^(?:the|a|an|of|and|or|in|on|for|with|to|by|is|are)$/i.test(text)) return ''
  return text
}

function splitZhCandidates(raw: string): string[] {
  const parts = raw.split(/[;；,，、]/).map((item) => item.trim()).filter(Boolean)
  if (parts.length > 1) return parts
  // 少数中文刊用空格分隔关键词：仅当全部片段都是短中文词且原文没有 / 时才拆。
  if (raw && !raw.includes('/')) {
    const tokens = raw.split(/\s+/).filter(Boolean)
    if (tokens.length >= 2 && tokens.every((token) => CJK_CHAR.test(token) && token.length >= 2 && token.length <= 12)) {
      return tokens
    }
  }
  return parts
}

function splitEnCandidates(raw: string): string[] {
  const normalized = raw
    .replace(/\bindex\s+terms?\s*[:：\-—]?\s*/i, '')
    .replace(/\bauthor\s+keywords?\s*[:：\-—]?\s*/i, '')
  const parts = normalized.split(/[;；,，、•|｜]/).map((item) => item.trim()).filter(Boolean)
  return parts
}

function splitRegionByLanguage(text: string): { zh: string[]; en: string[] } {
  const zh: string[] = []
  const en: string[] = []
  // 一个关键词区域里偶尔混排中英文（"关键词：A；B；English term"），逐项按语言归类。
  const rawItems = /[\u3400-\u9fff]/u.test(text)
    ? [
        ...splitZhCandidates(text),
        // 中文分隔符拆分后仍可能包含英文项；再按英文分隔符拆一次。
        ...text.split(/[;；]/).map((item) => item.trim()).filter(Boolean)
      ]
    : [...splitEnCandidates(text), ...splitZhCandidates(text)]
  const seen = new Set<string>()
  for (const raw of rawItems) {
    const cleaned = cleanKeywordItem(raw)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    if (CJK_CHAR.test(cleaned)) zh.push(cleaned)
    else en.push(cleaned)
  }
  return { zh: zh.slice(0, 12), en: en.slice(0, 12) }
}

/** 续行是否仍属于关键词区域（不是正文/摘要/另一个标题/单位）。 */
function isKeywordContinuation(
  line: PdfTextLine,
  labelLine: PdfTextLine,
  previousText: string,
  lang: 'zh' | 'en',
  stepsFromLabel: number
): boolean {
  const text = cleanSpace(line.text)
  if (!text) return false
  if (stepsFromLabel > 3) return false
  if (line.pageNumber !== labelLine.pageNumber) return false
  if (KEYWORD_LABEL.test(text)) return false
  if (KEYWORD_STOP_LABEL.test(text)) return false
  if (isAffiliationLine(text)) return false
  if (looksLikeAuthorLine(text)) return false
  if (text.length > 140) return false
  if (/^[\u4e00-\u9fff]{2,8}$/.test(text) && /^[\u4e00-\u9fff]{2,8}$/.test(previousText)) return false
  // 新栏/新块：x 起点明显位移则不合并。
  const xGap = Math.abs((line.x ?? 0) - (labelLine.x ?? 0))
  if (xGap > 48 && previousText.trim().length > 12) return false
  // 已结束的句子后紧跟新句（正文）不并入。
  if (/[。]$/.test(previousText)) return false
  if (lang === 'en') {
    // 正文行：包含多个句子或典型叙述词时不并入关键词行。
    if (/[。]/.test(text)) return false
    if (/\b(?:the|this|these|those|we|our|is|are|was|were|has|have|which|that)\b/i.test(text) && text.split(/\s+/).length >= 10) {
      return false
    }
    if (/^(?:[A-Z][a-z]+\s+){0,3}[A-Z][a-z]+,/.test(text) && text.split(/\s+/).length >= 6) return false
  } else {
    if (/[。！？]/.test(text)) return false
    if (text.length > 64) return false
  }
  return true
}

/**
 * 从版面行中提取关键词。仅识别带「关键词 / 关键字 / Keywords / Key words / Author Keywords / Index Terms」
 * 标签的区域；没有标签就是没有原文关键词，绝不以正文充数。
 */
export function extractKeywords(lines: PdfTextLine[], analysis?: LayoutAnalysis): KeywordExtraction {
  const sourceLines = lines.slice().sort((a, b) => a.pageNumber - b.pageNumber || a.index - b.index)
  const zh: string[] = []
  const en: string[] = []
  const foundLabels: string[] = []
  const seen = new Set<string>()
  const pushItems = (items: string[]) => {
    for (const item of items) {
      const key = item.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      if (CJK_CHAR.test(item)) zh.push(item)
      else en.push(item)
    }
  }

  // 优先使用明确的关键词行（若版面分析已有），否则扫描前两页行。
  const candidateIndexes: number[] = []
  sourceLines.forEach((line, idx) => {
    if (line.pageNumber > 2) return
    if (!KEYWORD_LABEL.test(cleanSpace(line.text))) return
    if (KEYWORD_STOP_LABEL.test(cleanSpace(line.text))) return
    candidateIndexes.push(idx)
  })

  for (const idx of candidateIndexes) {
    const line = sourceLines[idx]
    const labelText = cleanSpace(line.text)
    const langHint: 'zh' | 'en' = ZH_LABEL.test(labelText) ? 'zh' : 'en'
    // 有些标签行只有「关键词：」/「Keywords:」而没有内容，内容从下一行继续。
    const inline = labelText.replace(KEYWORD_LABEL, '').trim()
    let region = inline
    let previous = labelText
    let steps = 0
    for (let next = idx + 1; next < sourceLines.length && steps < 3; next += 1) {
      const cont = sourceLines[next]
      if (!isKeywordContinuation(cont, line, previous, langHint, steps + 1)) break
      const piece = cleanSpace(cont.text)
      if (!piece) break
      if (langHint === 'en') {
        region = region ? `${region} ${piece}` : piece
        region = region.replace(/([A-Za-z])[-‐‑]\s+([a-z])/g, '$1$2')
      } else {
        region = `${region}${piece}`
      }
      previous = piece
      steps += 1
    }
    region = region.replace(/\s+(?:中图分类号|文献标志码|文章编号|doi\s*[:：]|收稿日期|abstract\b|摘\s*要\s*[:：]|introduction\b|references?\b).*$/i, '')
    region = cleanSpace(region)
    if (!region) continue
    foundLabels.push(labelText.slice(0, 40))
    const split = splitRegionByLanguage(region)
    pushItems(split.zh)
    pushItems(split.en)
  }

  // 兜底：关键词标签与内容不在同一行、且续行被错误截断时，从 analysis.keywordLines 中找带标签之外的内容。
  // 但绝不把无标签的正文/摘要行当作关键词。
  if (foundLabels.length === 0 && analysis?.keywordLines?.length) {
    for (const block of analysis.keywordLines) {
      const text = cleanSpace(block.text)
      if (!KEYWORD_LABEL.test(text)) continue
      foundLabels.push(text.slice(0, 40))
      const split = splitRegionByLanguage(text.replace(KEYWORD_LABEL, ''))
      pushItems(split.zh)
      pushItems(split.en)
    }
  }

  return {
    zh: Array.from(new Set(zh)).slice(0, 12),
    en: Array.from(new Set(en)).slice(0, 12),
    foundLabels
  }
}

/** 统一关键词列表清洗（用于数据库关键词、验证阶段等）。 */
export function cleanKeywordList(list: string[] | undefined, options: { max?: number } = {}): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of list ?? []) {
    if (typeof raw !== 'string') continue
    for (const piece of raw.split(/[;；,，、•|｜]+/)) {
      const cleaned = cleanKeywordItem(piece)
      if (!cleaned) continue
      const key = cleaned.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(cleaned)
      if (out.length >= (options.max ?? 15)) return out
    }
  }
  return out
}

/** 合并中英文关键词：中文在前，英文在后去重。 */
export function mergeKeywordLists(...lists: Array<string[] | undefined>): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const list of lists) {
    for (const item of list ?? []) {
      const text = (item ?? '').trim()
      if (!text) continue
      const key = text.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(text)
    }
  }
  return out
}

