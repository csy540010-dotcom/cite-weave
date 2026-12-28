import type {
  MetadataFieldEvidence,
  MetadataInfo,
  MetadataLayerValues
} from './metadataTypes'

export type MergeRecordInput = {
  name: string
  manualFields?: string[]
  metadata?: MetadataInfo
}

/**
 * 字段级合并识别结果到已有记录（重新识别 / 再次识别）。
 * 规则：用户手动修改 > PDF 本地有效提取 > 高可信数据库 > OCR > 文件名回退；
 * 本次为空的字段保留上次有效值，原文/数据库/AI 关键词互不覆盖。
 */
export function mergeMetadataResult(record: MergeRecordInput, incoming: MetadataInfo): MetadataInfo {
  const manual = new Set(record.manualFields ?? [])
  const previous = record.metadata
  const previousLayers = previous?.metadataLayers
  const incomingLayers = incoming.metadataLayers

  const isBlank = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.every((item) => !String(item ?? '').trim())
    return typeof value !== 'string' || value.trim().length === 0
  }
  const pickKeep = <T,>(incomingValue: T | undefined, previousValue: T | undefined): { value: T | undefined; keptPrevious: boolean } => {
    if (!isBlank(incomingValue)) return { value: incomingValue, keptPrevious: false }
    if (!isBlank(previousValue)) return { value: previousValue, keptPrevious: true }
    return { value: incomingValue, keptPrevious: false }
  }

  const incomingTitle = (incoming.title ?? '').trim()
  const incomingOriginal = (incoming.originalTitle ?? '').trim()
  const previousTitle = (previous?.title ?? '').trim()
  const previousOriginal = (previous?.originalTitle ?? '').trim()
  const fallbackTitle = record.name.replace(/\.pdf$/i, '')

  const keptTitle = manual.has('metadata.title') && previousTitle
    ? previousTitle
    : incomingOriginal || previousOriginal || previousTitle || incomingTitle || fallbackTitle

  const databaseTitle = (incoming.databaseTitle ?? '').trim() ||
    (previous?.databaseTitle ?? '').trim() ||
    (incomingTitle && incomingTitle !== keptTitle ? incomingTitle : '')

  const fieldSources: Record<string, string> = {
    ...(previous?.fieldSources ?? {}),
    ...(incoming.fieldSources ?? {})
  }
  if (keptTitle === previousTitle && previousTitle !== incomingTitle) {
    fieldSources.title = previous?.fieldSources?.title ?? '本地 PDF'
  } else if (keptTitle === incomingOriginal) {
    fieldSources.title = incoming.fieldSources?.title ?? previous?.fieldSources?.title ?? '本地 PDF'
  }

  // ---- 关键词：三类来源分别保留 ----
  const incomingOriginalKw = incoming.originalKeywords ?? []
  const previousOriginalKw = previous?.originalKeywords ?? []
  const incomingDbKw = incoming.databaseKeywords ?? []
  const previousDbKw = previous?.databaseKeywords ?? []
  const originalKeywords = incomingOriginalKw.length ? incomingOriginalKw : previousOriginalKw
  const databaseKeywords = incomingDbKw.length ? incomingDbKw : previousDbKw
  const aiKeywords = (previous?.aiKeywords ?? []).slice()
  const hasOriginal = originalKeywords.length > 0
  const keywordSource = hasOriginal
    ? (databaseKeywords.length ? 'original_pdf+database' : (incoming.textExtractionStatus === 'ocr' ? 'ocr' : 'original_pdf'))
    : (databaseKeywords.length ? (incoming.keywordSource && incoming.keywordSource !== 'ai' ? incoming.keywordSource : previous?.keywordSource && previous.keywordSource !== 'ai' ? previous.keywordSource : 'database') : (aiKeywords.length ? 'ai' : ''))
  const keywordGeneratedAt = incoming.keywordGeneratedAt || previous?.keywordGeneratedAt

  // ---- 其余字段：非空优先本次，空值保留上次，避免重新识别把旧数据清空 ----
  const merged = { ...incoming } as MetadataInfo
  merged.title = keptTitle
  merged.originalTitle = incomingOriginal || previousOriginal || undefined
  merged.databaseTitle = databaseTitle || undefined

  const authorsPick = manual.has('metadata.authors') && (previous?.authors ?? []).length
    ? { value: previous!.authors, keptPrevious: true }
    : pickKeep(incoming.authors, previous?.authors)
  merged.authors = (authorsPick.value ?? []).filter((name) => typeof name === 'string' && name.trim())
  if (authorsPick.keptPrevious) fieldSources.authors = previous?.fieldSources?.authors ?? fieldSources.authors ?? '本地 PDF'

  const scalarFields = ['year', 'journal', 'doi', 'issn', 'eissn', 'publisher', 'volume', 'issue', 'pages', 'abstract'] as const
  for (const key of scalarFields) {
    if (manual.has(`metadata.${key}`) && !isBlank(previous?.[key])) {
      ;(merged as unknown as Record<string, unknown>)[key] = previous?.[key]
      fieldSources[key] = 'manual'
      continue
    }
    const picked = pickKeep(
      (incoming as unknown as Record<string, unknown>)[key] as string | undefined,
      (previous as unknown as Record<string, unknown> | undefined)?.[key] as string | undefined
    )
    if (picked.value !== undefined) (merged as unknown as Record<string, unknown>)[key] = picked.value
    if (picked.keptPrevious) {
      const prevSource = previous?.fieldSources?.[key]
      if (prevSource) fieldSources[key] = prevSource
    }
  }
  const affiliationsPick = pickKeep(incoming.affiliations, previous?.affiliations)
  merged.affiliations = affiliationsPick.value ?? []
  if (affiliationsPick.keptPrevious && previous?.fieldSources?.affiliations) {
    fieldSources.affiliations = previous.fieldSources.affiliations
  }

  merged.originalKeywords = originalKeywords
  merged.databaseKeywords = databaseKeywords
  merged.aiKeywords = aiKeywords
  merged.keywordSource = keywordSource
  merged.keywordGeneratedAt = keywordGeneratedAt
  merged.keywords = originalKeywords.length
    ? originalKeywords
    : (databaseKeywords.length ? databaseKeywords : (incoming.keywords?.length ? incoming.keywords : previous?.keywords ?? []))

  // 引用指标：重新识别时若本次没有新指标（例如未取到 S2 提示），保留历史成功缓存。
  const incomingMetrics = incoming.citationMetrics ?? []
  const previousMetrics = previous?.citationMetrics ?? []
  merged.citationMetrics = incomingMetrics.length
    ? incomingMetrics.map((metric) => ({ ...metric }))
    : previousMetrics.map((metric) => ({ ...metric }))

  // ---- 分层：逐层合并（本次非空优先，否则保留上次） ----
  const mergeLayerValues = (prevLayer?: MetadataLayerValues, nextLayer?: MetadataLayerValues): MetadataLayerValues => {
    const out: MetadataLayerValues = {}
    const keys = new Set([...Object.keys(prevLayer ?? {}), ...Object.keys(nextLayer ?? {})])
    for (const key of keys) {
      const nextValue = nextLayer?.[key]
      const prevValue = prevLayer?.[key]
      const chosen = !isBlank(nextValue) ? nextValue : prevValue
      if (!isBlank(chosen)) out[key] = chosen as string | string[]
    }
    return out
  }
  const pdfMetadata = mergeLayerValues(previousLayers?.pdfMetadata, incomingLayers?.pdfMetadata)
  const ocrMetadata = mergeLayerValues(previousLayers?.ocrMetadata, incomingLayers?.ocrMetadata)
  const databaseMetadata = mergeLayerValues(previousLayers?.databaseMetadata, incomingLayers?.databaseMetadata)
  const userOverrides: MetadataLayerValues = {
    ...(previousLayers?.userOverrides ?? {}),
    ...(incomingLayers?.userOverrides ?? {})
  }
  for (const manualKey of manual) {
    const field = manualKey.replace(/^metadata\./, '')
    const value = (merged as unknown as Record<string, unknown>)[field]
    if (!isBlank(value)) userOverrides[field] = value as string | string[]
  }
  // 关键词分层：原文/数据库分开记，AI 单独记。
  if (originalKeywords.length) pdfMetadata.keywords = originalKeywords
  if (databaseKeywords.length) databaseMetadata.keywords = databaseKeywords

  const resolvedMetadata: MetadataLayerValues = {}
  const fieldEvidence: Record<string, MetadataFieldEvidence> = {
    ...(previousLayers?.fieldEvidence ?? {}),
    ...(incomingLayers?.fieldEvidence ?? {})
  }
  const dbSources = new Set([
    'crossref', 'openalex', 'datacite', 'semantic_scholar', 'europe_pmc', 'journal_official',
    'pubscholar', 'ncpssd', 'cnki', 'yiigle'
  ])
  const layerFields = [
    'title', 'authors', 'year', 'journal', 'doi', 'issn', 'eissn', 'abstract',
    'keywords', 'affiliations', 'volume', 'issue', 'pages', 'publisher'
  ]
  for (const field of layerFields) {
    const value = (merged as unknown as Record<string, unknown>)[field]
    if (isBlank(value)) {
      const emptyValue = Array.isArray(value) ? [] : ''
      resolvedMetadata[field] = emptyValue
      fieldEvidence[field] = {
        value: emptyValue,
        source: '',
        layer: 'pdf',
        confidence: 0,
        verified: false,
        status: 'empty'
      }
      continue
    }
    resolvedMetadata[field] = value as string | string[]
    const source = fieldSources[field] || fieldEvidence[field]?.source || ''
    const existing = fieldEvidence[field]
    const isManual = manual.has(`metadata.${field}`) || source === 'manual' || source === '手动修改' ||
      (manual.size > 0 && previous?.fieldSources?.[field] === 'manual') ||
      userOverrides[field] !== undefined
    let layer: MetadataFieldEvidence['layer'] = 'pdf'
    let verified = existing?.verified ?? false
    let confidence = existing?.confidence ?? 0
    if (isManual) {
      layer = 'user'
      verified = true
      confidence = 100
    } else if (source === 'ai') {
      layer = 'user'
      verified = false
      confidence = 55
    } else if (dbSources.has(source)) {
      layer = 'database'
      verified = existing?.verified ?? (incoming.matchStatus === 'success' || previous?.matchStatus === 'success')
      if (confidence === 0) confidence = verified ? 88 : 68
    } else if (source === 'ocr') {
      layer = 'ocr'
      if (confidence === 0) confidence = 62
    } else {
      layer = 'pdf'
      if (confidence === 0) confidence = field === 'title' ? 88 : 84
    }
    fieldEvidence[field] = {
      value: value as string | string[],
      source: source || (layer === 'pdf' ? 'local_pdf' : ''),
      layer,
      confidence,
      verified,
      status: 'resolved'
    }
  }

  merged.fieldSources = fieldSources
  merged.metadataLayers = {
    pdfMetadata,
    ocrMetadata,
    databaseMetadata,
    userOverrides,
    resolvedMetadata,
    fieldEvidence
  }
  merged.recognitionStatus = incoming.recognitionStatus ?? previous?.recognitionStatus
  merged.localParseStatus = incoming.localParseStatus ?? previous?.localParseStatus
  merged.completeness = incoming.completeness ?? previous?.completeness
  return merged
}
