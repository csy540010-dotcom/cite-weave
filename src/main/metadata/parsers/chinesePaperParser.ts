/**
 * 中文论文解析：期刊、学位论文、会议论文共用的中文字段提取。
 *
 * 标题来自版面候选（支持多行合并），并与 PDF Info.Title 仲裁；
 * 单位独立输出，不写入标题或作者。
 */

import { extractAffiliations, isAffiliationLine } from './affiliationDetector'
import { extractAuthors, looksLikeAuthorLine } from './authorExtractor'
import { analyzeLayout } from './layoutAnalyzer'
import {
  arbitrateTitle,
  cleanText,
  extractPublicationYear,
  isJournalHeaderLine,
} from './metadataValidator'
import type { LayoutAnalysis, ParsedPaper, ParseContext } from './types'
import { stripCjkSpacing } from './textNormalize'
import { extractKeywords, mergeKeywordLists } from './keywordExtractor'

function titleFallbackFromText(text: string): string {
  const lines = text.split(/\r?\n/).map((line) => cleanText(line)).filter(Boolean).slice(0, 28)
  const candidates = lines
    .map((line, index) => {
      const han = (line.match(/[\p{Script=Han}]/gu) ?? []).length
      let score = 0
      if (han >= 6 && line.length >= 8 && line.length <= 120) score += 3
      if (index < 10) score += 2
      if (isJournalHeaderLine(line) || isAffiliationLine(line) || looksLikeAuthorLine(line)) score -= 10
      if (/^(?:摘要|关键词|引言|doi|https?:|收稿|录用)/i.test(line)) score -= 8
      return { line, score, index }
    })
    .filter((item) => item.score >= 3)
    .sort((a, b) => b.score - a.score || a.index - b.index)
  return candidates[0]?.line ?? ''
}

function abstractFromText(text: string, analysis: LayoutAnalysis): string {
  // 优先按「摘要：…（关键词/引言/中图分类号）」截取正文里的中文摘要：
  // 版面区域会同时吸收英文 Abstract 和下一页页眉，只有这个边界能保证摘要只含中文摘要本身。
  const match = text.match(
    /(?:^|\n)\s*(?:摘\s*要|提\s*要)\s*[:：]?\s*([\s\S]{40,2400}?)(?=\s*(?:\n\s*(?:关\s*键\s*词|关键词|中图分类号|文献标志码|文章编号|引\s*言|\d+\.?\s*引\s*言)(?![A-Za-z])|$))/
  )
  if (match) {
    const cleaned = cleanText(match[1])
    if (cleaned.length >= 40) return cleaned
  }
  const layoutAbstract = analysis.abstractLines
    .map((line) => line.text)
    .join('\n')
    .replace(/^(?:摘要|abstract)\s*[:：]?\s*/i, '')
    .trim()
  return layoutAbstract.length >= 40 ? cleanText(layoutAbstract) : ''
}

function keywordsFromText(_text: string, analysis: LayoutAnalysis, lines: ParseContext['lines']): string[] {
  // 统一关键词引擎：只认原文「关键词 / Keywords」标签区域，支持跨行续行、英文断词修复、
  // 排除正文句子 / 参考文献 / 单位，中文在前英文在后去重。
  const extracted = extractKeywords(lines, analysis)
  return mergeKeywordLists(extracted.zh, extracted.en)
}

function journalFromText(text: string): string {
  const masthead = text.split(/\r?\n/).slice(0, 15)
    .map(line => line.match(/^\d{0,5}\s*([\p{Script=Han}·（）]{2,24}(?:学报|杂志|期刊|院刊))$/u)?.[1])
    .find(Boolean)
  if (masthead) return masthead
  const source = stripCjkSpacing(text)
  const quoted = source.match(/《([^》]{2,80})》/)?.[1]
  if (quoted) return cleanText(quoted)
  const labeled = source.match(/(?:期刊|刊名|会议名称)\s*[:：]\s*([^\n]{2,80})/)?.[1]
  if (labeled) return cleanText(labeled)
  if (/(?:硕士|博士|学位论文|学号|导师)/.test(source)) return '学位论文'
  if (/(?:会议|论文集|conference|proceedings)/i.test(source)) return '会议论文'
  return ''
}

function journalFromHeader(analysis: LayoutAnalysis): string {
  for (const block of analysis.journalLines ?? []) {
    const text = stripCjkSpacing(cleanText(block.text))
    if (!text) continue
    const stripped = text
      .replace(/第\s*\d+\s*卷(?:\s*第\s*\d+\s*期)?/g, ' ')
      .replace(/第\s*\d+\s*期/g, ' ')
      .replace(/\bvol(?:ume)?\.?\s*\d+\b/gi, ' ')
      .replace(/\bno\.?\s*\d+\b/gi, ' ')
      .replace(/\b(?:19|20)\d{2}\s*年?/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    const normalizedStripped = stripCjkSpacing(stripped)
    if (!normalizedStripped) continue
    const quoted = normalizedStripped.match(/《([^》]{2,60})》/)
    if (quoted) return cleanText(quoted[1])
    // 中文期刊页眉：如「兵工学报」「计算机学报」等以「学报/杂志/期刊/通讯」结尾的刊名。
    const cnName = normalizedStripped.match(/[\u4e00-\u9fff][\u4e00-\u9fffA-Za-z0-9（）()·\-\s]{0,30}?(?:学报|杂志|期刊|通讯|院刊|科学)/)
    if (cnName) return cleanText(cnName[0])
    if (normalizedStripped.length >= 2 && normalizedStripped.length <= 60 && !/\d/.test(normalizedStripped)) return normalizedStripped
  }
  return ''
}

export function parseChinesePaper(context: ParseContext): ParsedPaper {
  const analysis = context.analysis ?? analyzeLayout(context.lines)
  const bodyTitle = analysis.titleCandidates[0]?.text || titleFallbackFromText(context.text)
  const title = arbitrateTitle(context.embeddedTitle, bodyTitle, context.fileName)
  const authors = extractAuthors({ lines: context.lines, text: context.text, title, analysis })
  const affiliations = extractAffiliations(context.lines, context.text)
  const evidence = extractPublicationYear(context.text)

  const volume = context.text.match(/第\s*(\d{1,4})\s*卷/)?.[1] ?? ''
  const issue = context.text.match(/第\s*(\d{1,4})\s*期/)?.[1] ?? ''
  const pages = context.text.match(/(?:页码|pp\.?|Pages?)\s*[:：]?\s*(\d{1,5}\s*[-–—]\s*\d{1,5})/i)?.[1] ?? ''

  const diagnostics = [
    `语言=中文`,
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
    language: 'zh',
    raw: {
      embeddedTitle: context.embeddedTitle,
      fileName: context.fileName,
      rawTitle: bodyTitle,
      candidateTitles: analysis.titleCandidates.slice(0, 5).map((block) => block.text)
    },
    diagnostics
  }
}
