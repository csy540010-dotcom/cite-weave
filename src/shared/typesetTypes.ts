/**
 * 双引擎排版（Typst 即时预览 / Tectonic 投稿编译）共享类型。
 */
export type TypesetEngine = 'typst' | 'tectonic'

export type TypesetTemplateId = 'default' | 'ieee' | 'acm' | 'cn-journal'

export type TypesetAsset = {
  name: string
  dataUrl: string
}

export type TypesetCompileRequest = {
  engine: TypesetEngine
  source: string
  /** 图片资源，编译时写入临时目录的 assets/ 下。 */
  assets?: TypesetAsset[]
  /** 参考文献 BibTeX 内容（可选）。 */
  bibliography?: string
}

export type TypesetDiagnostic = {
  severity: 'error' | 'warning'
  message: string
  line?: number
}

export type TypesetCompileResult = {
  /** PDF 文件 base64（供渲染进程预览或保存）。 */
  pdf?: string
  diagnostics: TypesetDiagnostic[]
  elapsedMs: number
  error?: string
  cancelled?: boolean
}
