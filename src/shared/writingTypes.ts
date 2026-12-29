/** 写作导出：渲染层把论文结构化为区块树，主进程负责选择保存位置并生成 Word / PDF / Markdown / HTML。 */
import type { JournalLayoutSpec } from './journalLayout'

export type WritingExportFormat = 'docx' | 'pdf' | 'html' | 'markdown' | 'tex'

export type WritingAlign = 'left' | 'center' | 'right' | 'justify'

export type WritingRun = {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  code?: boolean
  sup?: boolean
  sub?: boolean
  highlight?: boolean
  link?: string
  /** 文献引用角标的稳定 ID（对应 references 中的条目），导出时保留以支持后续按 CSL 样式重排。 */
  citeId?: string
}

export type WritingBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; runs: WritingRun[]; align?: WritingAlign }
  | { type: 'paragraph'; runs: WritingRun[]; align?: WritingAlign }
  | { type: 'quote'; runs: WritingRun[] }
  | { type: 'code'; text: string }
  | { type: 'list'; ordered: boolean; items: WritingRun[][] }
  | { type: 'table'; rows: WritingRun[][][]; header: boolean }
  | { type: 'image'; src: string; alt?: string; width?: number; height?: number }
  | { type: 'hr' }

export type WritingExportPaper = {
  title: string
  authors: string
  affiliation: string
  abstract: string
  keywords: string[]
  blocks: WritingBlock[]
  /** 已格式化的参考文献条目（与正文 [n] 角标一一对应；CSL 模式下含样式标签）。 */
  references: string[]
  /** 为 false 时参考文献已是 CSL 排版文本（含标签），Word 导出不再自动加 [n] 前缀。 */
  referenceNumbering?: boolean
}

export type WritingExportRequest = {
  format: WritingExportFormat
  /** 建议保存文件名（主进程会做安全化处理并补全扩展名）。 */
  fileName: string
  paper: WritingExportPaper
  /** html / pdf 用的完整 HTML 文档；markdown 用的 Markdown 文本。 */
  text?: string
  /** 期刊排版模板（不传则按默认通用版式导出）。 */
  layout?: JournalLayoutSpec | null
  /** LaTeX 导出伴随的图片资源（主进程写入 <文件名>_assets 目录）。 */
  assets?: Array<{ name: string; dataUrl: string }>
  /** 排版工作室真引擎编译出的 PDF base64；存在时直接保存，不再经 HTML 打印。 */
  pdfBase64?: string
}

export type WritingExportResult = {
  canceled?: boolean
  path?: string
  error?: string
}
