/**
 * 期刊指标独立类型定义（主进程侧）。
 *
 * 设计要点：
 * 1. 指标本体集中存放在渲染层 `citeweave-journal-metrics` 这一期刊级共享存储中，
 *    结构为 Record<journalId, JournalMetrics[]>；论文记录只通过 journalId 关联。
 * 2. 数组中的每个元素是「一个来源 + 一个数据年份 + 一个学科分类」的快照，
 *    因此同一期刊的多学科分类与多年度数据共存，新增数据只追加、不覆盖历史。
 * 3. 只有真实 HTTP 响应或用户主动导入授权数据中出现的数值才会被写入；
 *    未配置数据源时只有 status='unconfigured-source' 且不含任何数值的状态条目。
 * 4. easyScholar 开放接口只返回它实际拥有的字段；新增指标键全部来自其真实返回，
 *    CiteScore / SJR / SNIP 接口不提供，不补造。既有指标键保持不变。
 */

export type JournalMetricKey =
  | 'JIF'
  | 'JCRQuartile'
  | 'JIFPercentile'
  | 'CASQuartile'
  | 'CiteScore'
  | 'SJR'
  | 'SNIP'
  // ==== easyScholar 开放接口实际返回的字段（追加，不改既有键） ====
  | 'JIF5Year'
  | 'CASQuartileBasic'
  | 'CASQuartileUp'
  | 'CASQuartileUpTop'
  | 'CASQuartileUpSmall'
  | 'EI'
  | 'JCI'
  | 'CASWarning'

export type JournalSourceId =
  // 前四项仅为旧缓存读取兼容，当前代码不再生成这些来源的新条目（单一数据源 easyScholar）。
  | 'clarivate-jcr'
  | 'elsevier-scopus'
  | 'scimago'
  | 'cas-import'
  | 'crossref'           // 公开：仅用于 ISSN / 期刊名校验
  | 'openalex'           // 公开：仅用于 ISSN / 期刊名校验
  | 'user-import'        // 用户自行导入的授权数据
  | 'easyscholar'        // easyScholar 开放接口（用户自有 Secret Key）

export type JournalMetricStatus =
  | 'success'                // 真实获取到数值
  | 'failed'                 // 已配置但请求失败 / 响应无可用字段
  | 'unconfigured-source'    // 尚未配置数据源（绝不含数值）
  | 'pending-confirmation'   // 期刊匹配待用户确认
  | 'unsupported'            // 该来源不提供此指标

export type JournalMatchBasis = 'ISSN' | 'eISSN' | 'normalized-title' | 'user-confirmed'

export type JournalMetrics = {
  journalId: string
  journalTitle: string
  ISSN?: string
  eISSN?: string

  /** 七个原有指标的可选数值，未获取到时必须为空（不写 0、不写占位值）。 */
  JIF?: number
  JIFYear?: number
  JCRQuartile?: string
  JCRCategory?: string
  JIFPercentile?: number
  CASQuartile?: string
  CASYear?: number
  CiteScore?: number
  CiteScoreYear?: number
  SJR?: number
  SNIP?: number

  /** easyScholar 开放接口实际返回的指标（追加，未返回时保持 undefined）。 */
  JIF5Year?: number
  CASQuartileBasic?: string
  CASQuartileUp?: string
  CASQuartileUpTop?: string
  CASQuartileUpSmall?: string
  EI?: string
  JCI?: number
  CASWarning?: string

  source: JournalSourceId
  sourceLabel: string
  lastSuccessfulAt?: string
  lastAttemptAt: string
  status: JournalMetricStatus

  /** 分组维度：同一 (source, metricYear, category) 视为同一快照。 */
  metricYear?: number
  category?: string
  SJRYear?: number
  SNIPYear?: number
  /** 精确到单个指标的状态条目时使用。 */
  metricKey?: JournalMetricKey
  matchBasis?: JournalMatchBasis
  httpStatus?: number
  /** 数据来源地址；含密钥的请求 URL 绝不写入此字段。 */
  sourceUrl?: string
  note?: string
  error?: string
}

export type JournalSourceConfig = {
  id: JournalSourceId
  label: string
  provides: JournalMetricKey[]
  requiresAuthorization: boolean
  /** 没有 API Key / 没有授权导入文件时恒为 false。 */
  configured: boolean
  keyEnvVar?: string
  endpoint?: string
  /** 面向用户的合规说明。 */
  note: string
  httpStatus?: number
}

export type JournalDiagnostic = {
  source: string
  url: string
  httpStatus?: number
  ok: boolean
  error?: string
}

export type JournalMatchCandidate = {
  journalId: string
  journalTitle: string
  ISSN?: string
  eISSN?: string
  publisher?: string
  matchBasis: JournalMatchBasis
  /** 仅用于排序，不是数值指标，也不会被写入指标条目。 */
  confidence: number
  requiresConfirmation: boolean
}

export type JournalResolveResult = {
  status: 'matched' | 'ambiguous' | 'not-found'
  candidate?: JournalMatchCandidate
  candidates: JournalMatchCandidate[]
  requiresConfirmation: boolean
  diagnostics: JournalDiagnostic[]
  message: string
}

export type JournalLookupInput = {
  doi?: string
  journalTitle?: string
  publicationTitle?: string
  issn?: string
  eissn?: string
  /** 第四优先级回查：已识别的论文标题 / 作者 / 年份，用于补全 DOI 与期刊信息。 */
  paperTitle?: string
  authors?: string[]
  year?: string
  /** 当前文献 ID（仅用于开发诊断日志，不参与匹配）。 */
  documentId?: string
  /** 用户在候选列表中点选确认后的期刊 ID。 */
  userConfirmedJournalId?: string
}

export type JournalQueryInput = JournalLookupInput

/** 面向用户区分的六种最终状态（不得全部显示为「未获取」）。 */
export type JournalQueryState =
  | 'journal-not-matched'        // 期刊未匹配
  | 'easyscholar-unconfigured'   // EasyScholar 未配置
  | 'easyscholar-failed'         // API 请求失败（密钥无效/网络/HTTP 错误）
  | 'easyscholar-rate-limited'   // API 限流
  | 'matched-no-data'            // 期刊已匹配但没有指标数据
  | 'success'                    // 指标获取成功

export type JournalQueryResult = {
  journalId?: string
  entries: JournalMetrics[]
  sourceConfigs: JournalSourceConfig[]
  diagnostics: JournalDiagnostic[]
  resolve: JournalResolveResult
  /** 六态之一，前端据此显示具体状态而不是一律「尚未获取」。 */
  state: JournalQueryState
  /** easyScholar 最近一次请求的真实 HTTP 状态码（0=网络失败，无请求时为空）。 */
  easyScholarHttpStatus?: number
  message: string
}

export type JournalImportInput = {
  journalId: string
  journalTitle: string
  text: string
  format: 'csv' | 'json'
}

export type JournalImportResult = {
  entries: JournalMetrics[]
  imported: number
  rejected: number
  diagnostics: JournalDiagnostic[]
  message: string
}
