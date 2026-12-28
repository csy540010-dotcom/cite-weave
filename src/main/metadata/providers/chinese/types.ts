/**
 * 中文文献数据源 Provider 公共类型。
 *
 * 移植自 Jasminum（AGPL-3.0-or-later，https://github.com/l0o0/jasminum）
 * 的 src/modules/services 数据源适配思路，剥离 Zotero 运行环境，适配 Cite Weave。
 * 所有 Provider 不依赖 Electron / IPC，可在 Node 验收脚本中直接测试。
 */

export type ChineseSourceId =
  | 'pubscholar'
  | 'cnki'
  | 'ncpssd'
  | 'yiigle'
  | 'ai'

export type ChineseProviderResult = {
  source: ChineseSourceId
  sourceLabel: string
  title: string
  authors: string[]
  affiliations?: string[]
  journal?: string
  year?: string
  volume?: string
  issue?: string
  pages?: string
  doi?: string
  abstract?: string
  keywords?: string[]
  publisher?: string
  url?: string
  articleId?: string
  /** 该来源原始标题（用于匹配与追溯）。 */
  rawTitle?: string
  /** 来源返回的条目类型。 */
  itemType?: 'journalArticle' | 'conferencePaper' | 'thesis' | 'book' | 'other'
  similarity?: number
}

export type ChineseSearchQuery = {
  title: string
  author?: string
  year?: string
}

export type ChineseProvider = {
  id: ChineseSourceId
  label: string
  /** 是否已配置可调用。 */
  configured: boolean
  search(query: ChineseSearchQuery, signal?: AbortSignal): Promise<ChineseProviderResult[]>
}

export type ChineseProviderDiagnostic = {
  source: ChineseSourceId
  ok: boolean
  count: number
  error?: string
  httpStatus?: number
  errorKind?: 'rate-limit' | 'forbidden' | 'not-found' | 'timeout' | 'network' | 'parse' | 'match' | 'unconfigured' | 'blocked'
}

export const CHINESE_SOURCE_LABELS: Record<ChineseSourceId, string> = {
  pubscholar: 'PubScholar',
  cnki: 'CNKI',
  ncpssd: 'NCPSSD',
  yiigle: '中华医学期刊',
  ai: 'AI 多模态'
}
