/**
 * 逐字段验证与标题仲裁。
 *
 * 原则：无效值只保留在 rawExtraction（parseDetails）中，不写入最终元数据。
 * 数据库年份、CreationDate、模板占位、文件名、单位/地址、摘要片段都不能冒充标题或作者。
 */

import { cleanAffiliationLine, isAffiliationLine, looksLikeAffiliationFragment } from './affiliationDetector'
import { isValidAuthorName, looksLikeAuthorLine, toCanonicalAuthor } from './authorExtractor'
import type { ParsedPaper, RawExtractionRecord, ValidatedPaper } from './types'
import { normalizeSpacedYearText, stripCjkSpacing } from './textNormalize'
import { cleanKeywordList } from './keywordExtractor'

const PLACEHOLDER_VALUES = new Set([
  '标题', '作者', '期刊', '出版商', '摘要', '关键词', '未识别', '未知', '无', '无标题',
  'unknown', 'untitled', 'author', 'authors', 'publisher', 'journal', 'abstract',
  'keywords', 'null', 'undefined', 'none', 'n/a', 'na', 'tbd', 'todo', '-', '--'
])

export function cleanText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim()
}

export function isPlaceholder(value: string): boolean {
  const normalized = cleanText(value).toLowerCase()
  return !normalized || PLACEHOLDER_VALUES.has(normalized)
}

export function isValidMetadataValue(value: unknown): boolean {
  return typeof value === 'string' && !isPlaceholder(value)
}

export function normalizeTitle(value: string): string {
  return cleanText(value)
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function titleSimilarity(a: string, b: string): number {
  const left = normalizeTitle(a)
  const right = normalizeTitle(b)
  if (!left || !right) return 0
  if (left === right) return 1
  const leftTokens = new Set(left.split(' ').filter((token) => token.length > 1))
  const rightTokens = new Set(right.split(' ').filter((token) => token.length > 1))
  if (!leftTokens.size || !rightTokens.size) return 0
  let intersection = 0
  for (const token of leftTokens) if (rightTokens.has(token)) intersection += 1
  const dice = (2 * intersection) / (leftTokens.size + rightTokens.size)
  const prefix = left.startsWith(right) || right.startsWith(left) ? 0.12 : 0
  return Math.min(1, dice + prefix)
}

/**
 * 期刊卷期头只在伴随卷期/年份数字时命中；
 * 单独的「学报」「Journal of …」可能是真实题名的一部分，不再一刀切排除。
 */
export function isJournalHeaderLine(value: string): boolean {
  const text = cleanText(stripCjkSpacing(value))
  if (!text || text.length > 160) return false
  const issueNumber =
    /第\s*\d+\s*[卷期]|\bvol(?:ume)?\.?\s*\d+\b|\bno\.?\s*\d+\b|\bissue\s*\d+\b/i.test(text)
  const journalName =
    /(?:^|[\s,，·—:：])(?:学报|journal\s+of|acta|proceedings\s+of|bulletin\s+of)|(?:学报|journal\s+of|acta|proceedings\s+of|bulletin\s+of)(?=$|[\s,，·—:：])/i.test(text)
  const year = /(?:19|20)\d{2}\s*年?/.test(text)
  return (issueNumber && (journalName || year)) || /^[\p{Script=Han}·（）]{2,24}(?:学报|杂志|期刊|院刊)$/u.test(text)
}

export function validateTitle(value: string, context: { fileName?: string } = {}): string {
  const title = cleanText(value).replace(/^(?:题名|论文题目|题目|title)\s*[:：]\s*/i, '')
  if (!title || isPlaceholder(title)) return ''
  if (isAffiliationLine(title) || looksLikeAffiliationFragment(title)) return ''
  if (looksLikeAuthorLine(title)) return ''
  if (isJournalHeaderLine(title)) return ''
  if (/^(?:摘要|abstract|关键词|keywords?|引言|introduction|doi|arxiv|https?:|www\.|received|accepted|published)\b/i.test(title)) return ''
  if (/^[\d\s.,;:()\-–—]+$/.test(title)) return ''
  if (/@|10\.\d{4,9}\//.test(title)) return ''
  if (/^(?:the proposed|this paper|we propose|in this paper|experimental results|results show|本文提出|实验结果表明)/i.test(title)) return ''
  if (/结果表明|实验结果表明|results\s+show|we\s+propose\s+that/i.test(title) && title.length > 80) return ''
  const hasHan = /[\p{Script=Han}]/u.test(title)
  // 明显正文句（跨句、句末句号、小写片段开头、超长）不能作为标题；保留大写标题与中文标题。
  if (/[。！？]/.test(title)) return ''
  if (!hasHan) {
    const words = title.split(/\s+/).filter(Boolean)
    if (words.length > 22) return ''
    if (/[.!?]\s+[A-Z]/.test(title)) return ''
    if (/[.]$/.test(title) && words.length > 5) return ''
    if (/^[a-z]/.test(title)) return ''
  }

  const fileNameTitle = cleanText(context.fileName ?? '').replace(/\.pdf$/i, '')
  if (fileNameTitle && normalizeTitle(title) === normalizeTitle(fileNameTitle)) return ''

  if (!hasHan && title.length < 8) return ''
  if (title.length < 4) return ''
  return title.slice(0, 240)
}

/** 正文版面标题优先；仅当正文无有效标题时才退回 PDF Info.Title。 */
export function arbitrateTitle(
  embeddedTitle: string | undefined,
  bodyTitle: string | undefined,
  fileName: string
): string {
  return validateTitle(bodyTitle ?? '', { fileName }) || validateTitle(embeddedTitle ?? '', { fileName })
}

export function validateAuthor(value: string): string {
  const name = toCanonicalAuthor(value)
  return isValidAuthorName(name) ? name : ''
}

export function validateAffiliation(value: string): string {
  const text = cleanAffiliationLine(value)
  if (!text || isPlaceholder(text) || !isAffiliationLine(text)) return ''
  return text
}

export function validateYear(value: string, source?: string): string {
  if (!source) return ''
  const year = cleanText(value).match(/\b((?:19|20)\d{2})\b/)?.[1] ?? ''
  if (!year) return ''
  const number = Number(year)
  const upper = new Date().getFullYear() + 2
  return number >= 1900 && number <= upper ? year : ''
}

export type YearEvidence = { year: string; source: string }

/** 只从正文发表信息取年份；CreationDate / ModDate 永不在本函数中读取。 */
export function extractPublicationYear(text: string): YearEvidence {
  const normalizedText = normalizeSpacedYearText(text)
  const explicit: Array<{ pattern: RegExp; source: string }> = [
    {
      pattern: /(?:published|publication|published\s+online|published\s+print|发表|出版|发行|刊于|版权|copyright|©)\s*(?:date|year|on|in|于|:|：|\s)*((?:19|20)\d{2})/i,
      source: '正文发表信息'
    },
    {
      pattern: /((?:19|20)\d{2})\s*年?\s*[,，;；]?\s*(?:第\s*\d+\s*卷|vol\.?\s*\d+)/i,
      source: '正文卷期年份'
    },
    {
      pattern: /(?:第\s*\d+\s*卷\s*第\s*\d+\s*期|vol\.?\s*\d+\s*(?:no\.?|issue)\s*\d+)\s*[,，:：]?\s*((?:19|20)\d{2})/i,
      source: '正文卷期年份'
    }
  ]

  for (const entry of explicit) {
    const year = entry.pattern.exec(normalizedText)?.[1]
    if (year) return { year, source: entry.source }
  }

  const noisy = /received|accepted|submitted|manuscript|available\s+online|引用|录用|收稿|预印本|accessed|doi|arxiv/i
  for (const line of normalizedText.split(/\r?\n/).slice(0, 12)) {
    if (noisy.test(line)) continue
    const year = line.match(/\b((?:19|20)\d{2})\b/)?.[1]
    if (year) return { year, source: '正文前部弱证据' }
  }
  return { year: '', source: '' }
}

export function validateAbstract(value: string, title = ''): string {
  const abstract = cleanText(value).replace(/^(?:摘要|abstract)\s*[:：]?\s*/i, '')
  if (abstract.length < 40 || abstract.length > 2000) return ''
  if (isPlaceholder(abstract)) return ''
  // 单位/作者行检测只适用于短行；长摘要是正常段落，不应因含地名/机构词被误判。
  if (abstract.length < 160 && (isAffiliationLine(abstract) || looksLikeAuthorLine(abstract))) return ''
  if (title && normalizeTitle(abstract) === normalizeTitle(title)) return ''
  return abstract.slice(0, 1800)
}

export function validateKeywords(value: string[], title = ''): string[] {
  const titleKey = title ? normalizeTitle(title) : ''
  const keywords = cleanKeywordList(value, { max: 20 })
    .filter((item) => !titleKey || normalizeTitle(item) !== titleKey)
    .filter((item) => !isPlaceholder(item))
  return Array.from(new Set(keywords)).slice(0, 20)
}

export type ValidationResult = {
  metadata: ValidatedPaper
  raw: RawExtractionRecord
  diagnostics: string[]
}

export function validateParsedPaper(parsed: ParsedPaper, context: { fileName: string }): ValidationResult {
  const raw: RawExtractionRecord = {
    ...parsed.raw,
    fileName: context.fileName,
    rawTitle: parsed.title || parsed.raw.rawTitle,
    rawAuthors: parsed.authors,
    rawAffiliations: parsed.affiliations,
    rawYear: parsed.year,
    rawAbstract: parsed.abstract,
    rawKeywords: parsed.keywords
  }
  const rejected: Record<string, string[]> = {}
  const reject = (key: string, value: unknown) => {
    if (value === undefined || value === null || value === '') return
    rejected[key] = rejected[key] ?? []
    rejected[key].push(Array.isArray(value) ? value.join(' / ') : String(value))
  }

  const title = validateTitle(parsed.title, context)
  if (!title) reject('title', raw.rawTitle || parsed.raw.candidateTitles?.[0] || context.fileName)

  const authors = parsed.authors.map(validateAuthor).filter(Boolean)
  if (authors.length !== parsed.authors.length) reject('authors', parsed.authors.filter((name) => !authors.includes(name)))

  const affiliations = parsed.affiliations.map(validateAffiliation).filter(Boolean)
  if (affiliations.length !== parsed.affiliations.length) reject('affiliations', parsed.affiliations.filter((item) => !affiliations.includes(item)))

  const year = validateYear(parsed.year, parsed.year ? '正文或数据库发表信息' : '')
  if (!year) reject('year', parsed.year)

  const abstract = validateAbstract(parsed.abstract, title)
  if (!abstract && parsed.abstract) reject('abstract', parsed.abstract)

  const keywords = validateKeywords(parsed.keywords, title)
  if (!keywords.length && parsed.keywords.length) reject('keywords', parsed.keywords)

  const journal = cleanText(parsed.journal)
  const validJournal = journal && !isPlaceholder(journal) && journal.length <= 120 && !isAffiliationLine(journal)
    ? journal
    : ''
  if (!validJournal && journal) reject('journal', journal)

  const volume = cleanText(parsed.volume).match(/\d{1,4}/)?.[0] ?? ''
  const issue = cleanText(parsed.issue).match(/\d{1,4}/)?.[0] ?? ''
  const pages = cleanText(parsed.pages).match(/\d{1,5}\s*[-–—]\s*\d{1,5}|\d{1,5}/)?.[0] ?? ''

  raw.rejected = rejected
  return {
    metadata: {
      title,
      authors,
      affiliations,
      year,
      abstract,
      keywords,
      journal: validJournal,
      volume,
      issue,
      pages,
      language: parsed.language
    },
    raw,
    diagnostics: [...parsed.diagnostics, ...Object.keys(rejected).map((key) => `字段 ${key} 的原始值未通过验证，仅保留在 parseDetails`)]
  }
}
