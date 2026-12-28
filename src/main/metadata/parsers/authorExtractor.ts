/**
 * 统一作者解析。
 *
 * 严格姓名校验 + 单位/地址/邮箱/基金排除；支持中文上标序号、单作者、
 * 译名中点、英文 Given Family 与 Family, Given 两种写法。
 */

import { isAffiliationLine, looksLikeAffiliationFragment } from './affiliationDetector'
import type { LayoutAnalysis, PdfTextLine } from './types'

const SUPERSCRIPT_TO_DIGIT: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9'
}

const CN_NAME = /^[\p{Script=Han}]{2,4}$/u
const CN_TRANSLATED_NAME = /^[\p{Script=Han}]{2,4}[·•][\p{Script=Han}]{2,8}$/u
const LATIN_NAME = /^[A-Z][A-Za-z.'’-]{0,30}(?:\s+[A-Z][A-Za-z.'’-]{0,30}){1,2}$/
const LATIN_REVERSED = /^([A-Z][A-Za-z'’-]{1,30})\s*,\s*([A-Z][A-Za-z.'’-]{1,30})$/

const AUTHOR_NOISE =
  /摘要|abstract|关键词|keywords?|基金|project|supported\s+by|received|accepted|doi|arxiv|https?:|www\.|导师|supervisor|advisor|学号|学校代码|分类号|研究领域|研究方向|研究内容|专业|学科|院系|学院|年级|班级|课程|指导|作者单位|作者简介|通讯作者|通信作者|收稿日期/i

/**
 * 表单字段 / 元信息标签：姓名、学号、研究领域、研究方向、课程、专业、院系等。
 * 这些行里会出现「研究领域 酶催化」这类「标签 + 值」结构，绝不作为作者。
 */
const AUTHOR_FORM_LABEL =
  /(?:姓\s*名|学\s*号|班\s*级|专\s*业|院\s*系|学\s*院|学\s*校|课\s*程|指导教师|指导老师|研究方向|研究领域|研\s*究\s*领\s*域|作者单位|作者简介|通讯作者|通信作者|收稿日期|收\s*稿\s*日\s*期|基金项目|中图分类号|文献标识码|文章编号)/

/** 「研究领域 酶催化」这类「标签+值」行：两个片段都是普通词，不是人名。 */
const AUTHOR_LABEL_PAIR = /^(?:研究领域|研究方向|研究内容|专业|学科|课程|方向|领域|类别|分类)\s*[：:]?\s*\S+/

/** 上标数字归一为普通数字，通讯标记与邮箱等噪声剥离。 */
export function normalizeAuthorMarks(value: string): string {
  return value
    .replace(/[¹²³⁰⁴⁵⁶⁷⁸⁹]/g, (digit) => SUPERSCRIPT_TO_DIGIT[digit] ?? digit)
    .replace(/[†‡]/g, '')
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/gi, '')
    .replace(/[（(]?\s*(?:通信作者|通讯作者|corresponding\s+author)\s*[)）]?/gi, '')
    .replace(/^[*#\s、，,;；]+/, '')
    .replace(/[，,;；、\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 去掉姓名尾部序号，例如「张三1」「Smith2」「毕文豪¹」。 */
function canonicalName(value: string): string {
  let name = normalizeAuthorMarks(value)
  name = name.replace(/[（(][^)）]{0,80}[)）]/g, '')
  name = name.replace(/\d{1,3}$/, '')
  name = name.replace(/[*#†‡\s]+$/, '')
  // 英文姓名尾部句点（"Ikuo Taniguchi."）不是姓名的一部分。
  if (/^[A-Za-z]/.test(name)) name = name.replace(/[.]+$/, '')
  return name.trim()
}

export function isValidAuthorName(value: string): boolean {
  const name = canonicalName(value)
  if (!name || name.length > 40) return false
  if (/\d/.test(name)) return false
  if (AUTHOR_NOISE.test(name) || AUTHOR_FORM_LABEL.test(name) || AUTHOR_LABEL_PAIR.test(name)) return false
  if (looksLikeAffiliationFragment(name) || isAffiliationLine(name)) return false
  if (CN_NAME.test(name) || CN_TRANSLATED_NAME.test(name)) return true
  if (LATIN_REVERSED.test(name)) return true
  return LATIN_NAME.test(name)
}

export function toCanonicalAuthor(value: string): string {
  const name = canonicalName(value)
  const reversed = LATIN_REVERSED.exec(name)
  if (reversed) return `${reversed[2]} ${reversed[1]}`
  return name
}

type SplitOptions = { allowSingle?: boolean }

/** 的作者行拆分：先按中英文标点，再处理中文空格分隔与 Family, Given。 */
export function splitAuthorLine(line: string, options: SplitOptions = {}): string[] {
  if (!line || line.length > 240) return []
  if (isAffiliationLine(line) || AUTHOR_NOISE.test(line)) return []
  // 长句 / 正文片段：作者行通常很短（姓名 + 分隔符）。
  // 含句号/问号/感叹号的多句文本、或长度明显超出姓名列表的文本，不是作者行。
  if (/[。！？!?]/.test(line) && !/^(?:et\s+al|等)/i.test(line)) return []
  if (line.length > 120 && /[，。、；;]/.test(line) && !/^[\p{Script=Han}]{2,4}(?:[,，、;；]\s*[\p{Script=Han}]{2,4}){2,}/u.test(line)) return []
  if (/\b(?:the|and|of|with|for|that|which|based|using|analysis|results|method|paper|study|show|propose)\b/i.test(line) &&
      line.split(/\s+/).length >= 4) return []

  const normalized = line
    .replace(/^(?:作者姓名|作者|authors?)\s*[:：]\s*/i, '')
    .replace(/[†‡]/g, '')
    .replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/gi, '')
    .replace(/[（(]?\s*(?:通信作者|通讯作者|corresponding\s+author)\s*[)）]?/gi, '')

  const reversed = LATIN_REVERSED.exec(normalized.trim())
  if (reversed) {
    const joined = `${reversed[2]} ${reversed[1]}`
    return isValidAuthorName(joined) ? [joined] : []
  }

  const pieces = normalized
    .replace(/(?<=[a-z])\s+[a-z](?:,[a-z0-9])*[*]?(?=,|$)/g, '')
    // A comma before an affiliation number belongs to the preceding name.
    .replace(/(?<=[A-Za-z]),?\d+(?:,\d+)*[*#]*\s+(?=[A-Z][a-z])/g, ',')
    .split(/[,，;；、]+/)
    .map((piece) => piece.trim())
    .filter(Boolean)

  const names: string[] = []
  for (const piece of pieces) {
    const tokens = piece.split(/\s+/).filter(Boolean)
    if (tokens.length > 1 && tokens.every((token) => CN_NAME.test(canonicalName(token)))) {
      names.push(...tokens.map(canonicalName))
      continue
    }
    const name = toCanonicalAuthor(piece)
    if (isValidAuthorName(name)) names.push(name)
  }

  const unique = Array.from(new Set(names)).filter(Boolean)
  if (unique.length === 0 && options.allowSingle) {
    const compact = toCanonicalAuthor(normalized)
    if (isValidAuthorName(compact)) return [compact]
  }
  return unique
}

/** 用于版面分类时默认要求至少两位姓名，避免把短标题当作者。 */
export function looksLikeAuthorLine(line: string, options: SplitOptions = {}): boolean {
  if (isAffiliationLine(line)) return false
  const names = splitAuthorLine(line, options)
  return names.length >= (options.allowSingle ? 1 : 2)
}

type AuthorContext = {
  lines: Array<Pick<PdfTextLine, 'text' | 'index'>>
  text: string
  title: string
  analysis?: LayoutAnalysis
}

function normalizeForMatch(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()
}

export function extractAuthors(context: AuthorContext): string[] {
  const { lines, text, title, analysis } = context
  const titleNeedle = normalizeForMatch(title)
  let titleIndex = -1

  if (analysis?.titleLines.length) {
    titleIndex = Math.min(...analysis.titleLines.map((line) => line.blockIndex))
  } else if (titleNeedle) {
    titleIndex = lines.findIndex((line) => normalizeForMatch(line.text) === titleNeedle)
  }
  if (titleIndex < 0) titleIndex = 0

  const ordered = lines.slice().sort((a, b) => a.index - b.index)
  const collected: string[] = []
  const seen = new Set<string>()
  const pushNames = (names: string[]) => {
    for (const name of names) {
      const key = name.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      collected.push(name)
    }
  }

  const titleIndexSet = new Set<number>(
    analysis?.titleLines.length
      ? analysis.titleLines.map((line) => line.blockIndex)
      : titleIndex >= 0 ? [titleIndex] : []
  )
  const titleStartPos = ordered.findIndex((line) => line.index >= titleIndex)
  const titleEndPos = (() => {
    if (titleStartPos < 0) return 0
    let end = titleStartPos
    for (let pos = titleStartPos; pos < ordered.length; pos += 1) {
      if (!titleIndexSet.has(ordered[pos].index)) break
      end = pos
    }
    return end
  })()

  const isAuthorCandidateLine = (rawText: string): string[] => {
    const line = rawText.trim()
    if (!line) return []
    if (/^[\d\s,，;；*†‡¹²³⁴⁵⁶⁷⁸⁹⁰()（）.\-]+$/.test(line)) return []
    if (/abstract|摘要|提要|keywords|关键词|基金|supported\s+by|doi|arxiv|https?:|@/i.test(line)) return []
    if (isAffiliationLine(line) || looksLikeAffiliationFragment(line)) return []
    if (line.length > 240) return []
    return splitAuthorLine(line, { allowSingle: true })
  }

  // 部分版式作者排在标题上方（如会议论文：会议名 → 作者 → 标题），因此标题前后都要检查。
  const before: string[] = []
  for (let pos = titleStartPos - 1, checked = 0; pos >= 0 && checked < 6; pos -= 1, checked += 1) {
    const rawLine = ordered[pos]
    if (!rawLine || titleIndexSet.has(rawLine.index)) continue
    const names = isAuthorCandidateLine(rawLine.text ?? '')
    if (names.length > 1 || /^(?:作者|authors?)\s*[:：]/i.test(rawLine.text)) before.unshift(...names)
  }


  // 作者通常紧跟在标题之后，可能占多行（英文多作者常换行续排）。
  // 从标题区之后向后扫描：遇到摘要/单位/正文句才结束；空行或纯上标序号跳过。
  let scannedLines = 0
  for (let pos = titleEndPos + 1; pos < ordered.length && scannedLines < 14; pos += 1) {
    const rawLine = ordered[pos]
    if (titleIndexSet.has(rawLine.index)) continue
    const line = (rawLine.text ?? '').trim()
    if (!line) continue
    scannedLines += 1
    // 纯上标/序号/符号行（作者单位角标）跳过。
    if (/^[\d\s,，;；*†‡¹²³⁴⁵⁶⁷⁸⁹⁰()（）.\-]+$/.test(line)) continue
    if (/^(?:提要|摘要|abstract)/i.test(line)) break
    if (/abstract|摘要|提要|keywords|关键词|基金|supported\s+by|doi|arxiv|https?:|@/i.test(line)) {
      if (collected.length) break
      continue
    }
    if (isAffiliationLine(line) || looksLikeAffiliationFragment(line)) {
      if (collected.length) break
      continue
    }
    if (line.length > 240) {
      if (collected.length) break
      continue
    }
    const names = splitAuthorLine(line, { allowSingle: true })
    if (names.length > 0) {
      pushNames(names)
      continue
    }
    // 已经收集到作者后遇到普通正文行立即结束。
    if (collected.length) break
  }

  if (!collected.length) pushNames(before)
  if (collected.length === 0 && analysis) {
    for (const line of analysis.authorLines.filter(l => l.pageNumber === 1 && l.blockIndex > titleIndex && l.blockIndex <= titleIndex + 5)) {
      pushNames(splitAuthorLine(line.text, { allowSingle: true }))
    }
  }
  // 兜底：标题与作者之间没有按行分组时，从前 8 行里找作者行（仍要求整行能拆出合法姓名）。
  if (collected.length === 0 && titleIndex === 0) {
    for (const line of text.split(/\r?\n/).slice(0, 8)) {
      if (/abstract|摘要|提要|keywords|关键词|基金|supported\s+by|doi|arxiv|https?:|@/i.test(line)) continue
      pushNames(splitAuthorLine(line, { allowSingle: true }))
    }
  }
  return collected.slice(0, 20)
}




