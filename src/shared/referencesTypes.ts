/** 论文引用文献（参考文献列表）相关类型：主进程 / preload / 渲染层共用。 */

export type PaperReferenceSource = 'OpenAlex' | 'Crossref' | 'Semantic Scholar' | 'PDF'

export type PaperReferenceItem = {
  id: string
  title: string
  authors: string[]
  year: string
  venue: string
  doi: string
  /** 原页 / DOI / OpenAlex 落地页，用于内置或外部浏览器直达。 */
  url: string
  /** 开放获取 PDF 地址（仅 https 公网地址，可能为空）。 */
  openAccessPdfUrl: string
  /** 主数据来源（用于展示来源标签）。 */
  source?: string
  /** 合并后的全部数据来源。 */
  sources?: string[]
  /** 若来自本地 PDF 参考文献表，对应 PDF 页码（1 基）。 */
  page?: number
  /** PDF 参考文献表原始条目文本（用于无结构化字段时展示）。 */
  raw?: string
}

export type PaperReferencesStatus =
  | 'success'
  | 'empty'
  | 'not-found'
  | 'no-identifier'
  | 'rate-limit'
  | 'http-error'
  | 'network'

export type PaperReferencesResult = {
  status: PaperReferencesStatus
  source?: string
  items: PaperReferenceItem[]
  total?: number
  message: string
}

export type PaperReferencesQuery = {
  doi?: string
  title?: string
  authors?: string[]
  year?: string
  limit?: number
}
