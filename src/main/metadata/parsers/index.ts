/** 解析引擎统一导出。 */

export * from './types'
export * from './affiliationDetector'
export * from './authorExtractor'
export * from './layoutAnalyzer'
export * from './metadataValidator'
export * from './chinesePaperParser'
export * from './englishPaperParser'
export * from './keywordExtractor'

import { analyzeLayout } from './layoutAnalyzer'
import { parseChinesePaper } from './chinesePaperParser'
import { parseEnglishPaper } from './englishPaperParser'
import { validateParsedPaper, type ValidationResult } from './metadataValidator'
import type { PaperLanguage, ParseContext } from './types'

export function detectPaperLanguage(text: string, title = ''): PaperLanguage {
  const han = (text.match(/[\p{Script=Han}]/gu) ?? []).length
  const latinWords = (text.match(/\b[A-Za-z]{3,}\b/g) ?? []).length
  const titleHasHan = /[\p{Script=Han}]/u.test(title)
  if (han > 0 && latinWords > 0) return 'mixed'
  if (han > 0) return 'zh'
  if (titleHasHan) return 'zh'
  return 'en'
}

/** 完整解析入口：版面分析 → 中/英文解析 → 逐字段验证。 */
export function parsePaper(context: ParseContext): ValidationResult {
  const analysis = context.analysis ?? analyzeLayout(context.lines)
  const enriched = { ...context, analysis }
  const language = detectPaperLanguage(context.text, enriched.embeddedTitle ?? '')
  const preferChinese = language === 'zh' ||
    (language === 'mixed' && (/[\p{Script=Han}]/u.test(analysis.titleCandidates[0]?.text ?? '') ||
      /[\p{Script=Han}]/u.test(context.embeddedTitle ?? '')))
  const parsed = preferChinese ? parseChinesePaper(enriched) : parseEnglishPaper(enriched)
  return validateParsedPaper(parsed, { fileName: context.fileName })
}
