/**
 * 英文论文解析：保留英文标题/作者/单位的原有识别能力，
 * 与中文解析器共享版面分析、作者校验和字段验证。
 */

import { extractAffiliations, isAffiliationLine } from './affiliationDetector'
import { extractAuthors, looksLikeAuthorLine } from './authorExtractor'
import { analyzeLayout } from './layoutAnalyzer'
import {
  arbitrateTitle,
  cleanText,
  extractPublicationYear,
  isJournalHeaderLine
} from './metadataValidator'
import type { LayoutAnalysis, ParsedPaper, ParseContext } from './types'
import { extractKeywords, mergeKeywordLists } from './keywordExtractor'

function titleFallbackFromText(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => cleanText(line)).filter(Boolean).slice(0, 28)
  const candidates = lines
    .map((line, index) => {
      const words = line.split(/\s+/).filter(Boolean)
      let score = 0
      if (words.length >= 4 && words.length <= 30 && line.length <= 240) score += 3
      if (index < 10) score += 2
      if (/^[A-Z]/.test(line)) score += 1
      if (isJournalHeaderLine(line) || isAffiliationLine(line) || looksLikeAuthorLine(line)) score -= 10
      if (/^(?:abstract|keywords?|introduction|doi|arxiv|https?:|received|accepted)/i.test(line)) score -= 8
      return { line, score, index }
    })
    .filter((item) => item.score >= 3)
    .sort((a, b) => b.score - a.score || a.index - b.index)
  return candidates[0]?.line ?? ''
}

/** 摘要标签：不少期刊（Elsevier 等）把 A B S T R A C T 排成字母间距样式。 */
const ABSTRACT_LABEL_PATTERN = 'a\\s*b\\s*s\\s*t\\s*r\\s*a\\s*c\\s*t'
const ABSTRACT_BOUNDED_RE = new RegExp(
  `(?:^|\\n)\\s*${ABSTRACT_LABEL_PATTERN}\\s*[:：]?\\s*([\\s\\S]{40,2400}?)(?=\\n\\s*(?:[©ª]\\s*(?:19|20)\\d{2}|k\\s*e\\s*y\\s*w\\s*o\\s*r\\s*d\\s*s?|1\\.?\\s*introduction\\b|introduction\\b))`,
  'i'
)
const ABSTRACT_FALLBACK_RE = new RegExp(
  `(?:^|\\n)\\s*${ABSTRACT_LABEL_PATTERN}\\s*[:：]?\\s*([\\s\\S]{40,2400}?)(?=\\n\\s*(?:k\\s*e\\s*y\\s*w\\s*o\\s*r\\s*d\\s*s?|1\\.?\\s*introduction\\b|introduction\\b)|$)`,
  'i'
)

/** 清理摘要：合并换行并还原行尾连字符断词（ma-\\nterials → materials）。 */
function cleanAbstract(raw: string): string {
  // 只还原跨行断词，避免误改正文中合法的连字符复合词。
  return cleanText(raw.replace(/([A-Za-z])-\s*\n\s*([a-z])/g, '$1$2'))
}

function abstractFromText(text: string, analysis: LayoutAnalysis): string {
  const bounded = text.match(ABSTRACT_BOUNDED_RE)
  if (bounded) return cleanAbstract(bounded[1])
  const layoutAbstract = analysis.abstractLines
    .map((line) => line.text)
    .join(' ')
    .replace(new RegExp(`^${ABSTRACT_LABEL_PATTERN}\\s*[:：]?\\s*`, 'i'), '')
    .trim()
  if (layoutAbstract.length >= 40) return cleanAbstract(layoutAbstract)
  const match = text.match(ABSTRACT_FALLBACK_RE)
  if (match) return cleanAbstract(match[1])
  // An unlabelled wide summary between the byline and narrower column text.
  const first = analysis.blocks.filter(line => line.pageNumber === 1)
  const author = first.findLastIndex(line => line.zone === 'author' && line.blockIndex < 12)
  if (author < 0) return ''
  const summary: string[] = []
  for (const line of first.slice(author + 1, author + 20)) {
    if (line.width < (line.pageWidth ?? 612) * 0.43 && !/[.!?]$/.test(line.text)) break
    if (line.zone === 'affiliation' || /^(?:received|keywords?|introduction|doi|https?:)/i.test(line.text)) break
    summary.push(line.text)
    if (line.width < (line.pageWidth ?? 612) * 0.43) break
  }
  const candidate = summary.join(' ')
  return summary.length >= 3 && candidate.length >= 200 && /[.!?]$/.test(candidate) ? candidate : ''
}

function keywordsFromText(_text: string, analysis: LayoutAnalysis, lines: ParseContext['lines']): string[] {
  const extracted = extractKeywords(lines, analysis)
  return mergeKeywordLists(extracted.zh, extracted.en)
}

function journalFromText(text: string): string {
  const match = text.match(
    /(?:journal\s+of[^\n(]{1,80}|IEEE\s+Transactions[\s\S]{0,80}|ACM\s+[\s\S]{0,60}|proceedings\s+of[\s\S]{0,100})/i
  )
  return match ? cleanText(match[0]).slice(0, 120) : ''
}

function journalFromHeader(analysis: LayoutAnalysis): string {
  for (const block of analysis.journalLines ?? []) {
    const text = cleanText(block.text)
    if (!text) continue
    const stripped = text
      .replace(/第\s*\d+\s*[卷期]/g, ' ')
      .replace(/\bvol(?:ume)?\.?\s*\d+\b/gi, ' ')
      .replace(/\b(?:no\.?|issue)\s*\d+\b/gi, ' ')
      .replace(/\(\s*(?:19|20)\d{2}\s*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const match = stripped.match(
      /(?:journal\s+of[^\n(]{1,80}|IEEE\s+Transactions[\s\S]{0,80}|ACM\s+[\s\S]{0,60}|proceedings\s+of[\s\S]{0,100}|acta\s+[\s\S]{0,60}|bulletin\s+of[\s\S]{0,60})/i
    )
    if (match) return cleanText(match[0]).slice(0, 120)
  }
  return ''
}

export function parseEnglishPaper(context: ParseContext): ParsedPaper {
  const analysis = context.analysis ?? analyzeLayout(context.lines)
  const bodyTitle = analysis.titleCandidates[0]?.text || titleFallbackFromText(context.text)
  const title = arbitrateTitle(context.embeddedTitle, bodyTitle, context.fileName)
  const authors = extractAuthors({ lines: context.lines, text: context.text, title, analysis })
  const affiliations = extractAffiliations(context.lines, context.text)
  const evidence = extractPublicationYear(context.text)

  const volume = context.text.match(/\bvol(?:ume)?\.?\s*(\d{1,4})\b/i)?.[1] ?? ''
  const issue = context.text.match(/\b(?:no\.?|issue)\s*(\d{1,4})\b/i)?.[1] ?? ''
  const pages = context.text.match(/\bpp\.?\s*(\d{1,5}\s*[-–—]\s*\d{1,5})/i)?.[1] ?? ''

  const diagnostics = [
    '语言=英文',
    `版面标题候选=${analysis.titleCandidates.length}`,
    `年份来源=${evidence.source || '无'}`
  ]

  return {
    title,
    authors,
    affiliations,
    year: evidence.year,
    abstract: abstractFromText(context.text, analysis),
    keywords: keywordsFromText(context.text, analysis, context.lines),
    journal: journalFromText(context.text) || journalFromHeader(analysis),
    volume,
    issue,
    pages,
    language: 'en',
    raw: {
      embeddedTitle: context.embeddedTitle,
      fileName: context.fileName,
      rawTitle: bodyTitle,
      candidateTitles: analysis.titleCandidates.slice(0, 5).map((block) => block.text)
    },
    diagnostics
  }
}


