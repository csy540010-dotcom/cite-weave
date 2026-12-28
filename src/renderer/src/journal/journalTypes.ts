/**
 * 渲染层期刊指标类型：直接派生自 preload/index.d.ts 中 window.journalApi 的声明，
 * 避免与主进程 / preload 的类型定义产生重复声明或不一致。
 */
type JournalApi = Window['journalApi']

export type JournalQueryResult = Awaited<ReturnType<JournalApi['queryMetrics']>>
export type JournalImportResult = Awaited<ReturnType<JournalApi['importMetrics']>>
export type JournalLookupInput = Parameters<JournalApi['queryMetrics']>[0]
export type JournalMetrics = JournalQueryResult['entries'][number]
export type JournalSourceConfig = JournalQueryResult['sourceConfigs'][number]
export type JournalDiagnostic = JournalQueryResult['diagnostics'][number]
export type JournalResolveResult = JournalQueryResult['resolve']
export type JournalMatchCandidate = JournalResolveResult['candidates'][number]
export type JournalMetricKey = NonNullable<JournalMetrics['metricKey']>
export type JournalSourceId = JournalMetrics['source']
export type JournalMetricStatus = JournalMetrics['status']

/** easyScholar 配置状态：只有掩码，没有完整密钥。 */
export type EasyScholarStatus = Awaited<ReturnType<JournalApi['easyScholarStatus']>>
export type EasyScholarTestResult = Awaited<ReturnType<JournalApi['easyScholarTest']>>

/**
 * 单一数据源：easyScholar。
 * 核心区只放 4 项；中科院各版本合并成「一块」展示，不占多行；更多指标默认折叠。
 */
export const CORE_METRIC_KEYS: JournalMetricKey[] = [
  'JIF',
  'JIF5Year',
  'JCRQuartile'
]

/** 中科院分区集中在一个区块内：主值取升级版大类（缺失时取基础版），其余作为副行。 */
export const CAS_METRIC_KEYS: JournalMetricKey[] = [
  'CASQuartileBasic',
  'CASQuartileUp',
  'CASQuartileUpTop',
  'CASQuartileUpSmall',
  'CASWarning'
]

export const MORE_METRIC_KEYS: JournalMetricKey[] = [
  'JCI',
  'EI',
  'CASQuartileUpSmall',
  'CASWarning'
]

/**
 * 全部指标键（含兼容历史缓存读取的 CASQuartile）；新界面不逐项展示历史字段。
 * 其他历史字段（CiteScore/SJR/SNIP/JIFPercentile）不再展示。
 */
export const METRIC_KEYS: JournalMetricKey[] = [
  ...CORE_METRIC_KEYS,
  ...CAS_METRIC_KEYS,
  ...MORE_METRIC_KEYS,
  'CASQuartile'
]

export const METRIC_LABELS: Record<JournalMetricKey, string> = {
  JIF: 'Journal Impact Factor（JIF）',
  JIF5Year: '五年影响因子',
  JCRQuartile: 'JCR 分区',
  CASQuartileBasic: '中科院基础版分区',
  CASQuartileUp: '中科院升级版分区',
  CASQuartileUpTop: '中科院升级版 Top',
  JCI: 'JCI',
  CASQuartileUpSmall: '中科院升级版小类分区',
  EI: 'EI 收录',
  CASWarning: '中科院期刊预警',
  // 兼容历史数据类型，仅用于读取存储，不在新界面展示
  CASQuartile: '中科院期刊分区',
  JIFPercentile: 'JIF Percentile',
  CiteScore: 'CiteScore',
  SJR: 'SJR',
  SNIP: 'SNIP'
}

/** 所有展示字段都来自 easyScholar。 */
export const METRIC_SOURCE_LABEL = 'easyScholar'

/** 论文 → 期刊 的关联（只存一个 journalId，指标本体不复制到论文里）。 */
export type JournalLink = {
  journalId: string
  journalTitle: string
  ISSN?: string
  eISSN?: string
  matchBasis?: string
  confirmedAt: string
}
