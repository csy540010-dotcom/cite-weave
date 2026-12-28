/**
 * 文献解析引擎的公共类型。
 *
 * 这里只描述「从 PDF 版面到结构化字段」的中间状态，不依赖 Electron / IPC，
 * 便于在 Node 验收脚本中用真实 PDF 内容流直接测试。
 */

export type FieldSourceCode =
  | 'local_pdf'
  | 'ocr'
  | 'crossref'
  | 'openalex'
  | 'datacite'
  | 'semantic_scholar'
  | 'europe_pmc'
  | 'journal_official'
  | 'pubscholar'
  | 'ncpssd'
  | 'cnki'
  | 'yiigle'
  | 'ai'
  | 'manual'

export type PaperLanguage = 'zh' | 'en' | 'mixed'

/** PDF.js text item 聚合后的行；新增真实页面宽高与旋转信息供版面分析使用。 */
export type PdfTextLine = {
  text: string
  x: number
  y: number
  width: number
  fontSize: number
  fontName: string
  bold: boolean
  pageNumber: number
  index: number
  pageWidth?: number
  pageHeight?: number
  rotation?: number
  column?: number
}

export type LayoutZone =
  | 'title'
  | 'author'
  | 'affiliation'
  | 'journal'
  | 'abstract'
  | 'keywords'
  | 'header'
  | 'body'
  | 'unknown'

/** 版面分析后的文本块；blockIndex 与 PdfTextLine.index 对应。 */
export type LayoutBlock = PdfTextLine & {
  blockIndex: number
  column: number
  zone: LayoutZone
  centered: boolean
  score: number
}

export type LayoutAnalysis = {
  pageWidth: number
  pageHeight: number
  rotation: number
  medianFontSize: number
  bodyFontSize: number
  lineSpacing: number
  blocks: LayoutBlock[]
  titleCandidates: LayoutBlock[]
  /** 合并后的多行标题对应的原始行。 */
  titleLines: LayoutBlock[]
  authorLines: LayoutBlock[]
  affiliationLines: LayoutBlock[]
  abstractLines: LayoutBlock[]
  keywordLines: LayoutBlock[]
  journalLines: LayoutBlock[]
}

/** 验证前的原始提取记录；无效值只留在这里，不进入最终元数据。 */
export type RawExtractionRecord = {
  embeddedTitle?: string
  fileName?: string
  candidateTitles?: string[]
  rawTitle?: string
  rawAuthors?: string[]
  rawAffiliations?: string[]
  rawYear?: string
  rawAbstract?: string
  rawKeywords?: string[]
  rawJournal?: string
  rejected?: Record<string, string[]>
}

export type ParsedPaper = {
  title: string
  authors: string[]
  affiliations: string[]
  year: string
  abstract: string
  keywords: string[]
  journal: string
  volume: string
  issue: string
  pages: string
  language: PaperLanguage
  raw: RawExtractionRecord
  diagnostics: string[]
}

export type ParseContext = {
  lines: PdfTextLine[]
  text: string
  pageTexts: string[]
  fileName: string
  embeddedTitle?: string
  sourceHint?: FieldSourceCode
  analysis?: LayoutAnalysis
}

export type ValidatedPaper = Omit<ParsedPaper, 'raw' | 'diagnostics'>
