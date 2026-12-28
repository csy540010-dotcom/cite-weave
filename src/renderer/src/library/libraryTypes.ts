/** 文献库列表所需的引用指标结构（与 App.tsx 的 CitationMetric 保持一致） */
export type CitationMetric = {
  source: 'Google Scholar' | 'OpenAlex' | 'Semantic Scholar'
  count?: number
  citationCount?: number
  queriedAt: string
  lastSuccessfulAt?: string
  lastAttemptAt?: string
  fromCache?: boolean
  status: 'success' | 'failed' | 'unsupported'
  paperIdentifier: string
  sourceUrl?: string
  error?: string
  note?: string
  errorKind?: 'rate-limit' | 'forbidden' | 'not-found' | 'timeout' | 'network' | 'parse' | 'match'
  httpStatus?: number
}
