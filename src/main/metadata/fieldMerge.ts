/**
 * 字段级元数据分层与合并。
 *
 * 每篇文献分别保存：
 * - pdfMetadata：PDF 文本层原始提取结果；
 * - ocrMetadata：OCR 结果；
 * - databaseMetadata：数据库（Crossref / OpenAlex / Semantic Scholar / 中文源）结果；
 * - userOverrides：用户手动修改；
 * - resolvedMetadata：最终展示结果。
 *
 * 每个字段独立记录 value / source / confidence / verified。
 * 优先级：用户明确修改 > 高可信 PDF 原始提取 > 高可信数据库精确匹配 > OCR > 文件名回退。
 *
 * 合并规则（按需求约束）：
 * - 标题：PDF 本地识别到的真实标题永不被数据库空值/低可信候选覆盖；数据库标题只作为 databaseMetadata 保留。
 * - 其他字段：数据库仅补齐 PDF 缺失字段。
 * - 数据库查询失败 / 返回空值不会清空已有本地字段；文件名为最低优先级的回退。
 */

import type { FieldSourceCode } from './parsers/types'

export const METADATA_FIELDS = [
  'title',
  'authors',
  'year',
  'journal',
  'doi',
  'issn',
  'eissn',
  'abstract',
  'keywords',
  'affiliations',
  'volume',
  'issue',
  'pages',
  'publisher'
] as const

export type MetadataFieldKey = (typeof METADATA_FIELDS)[number]
export type MetadataFieldValue = string | string[]
export type MetadataLayerValues = Partial<Record<MetadataFieldKey, MetadataFieldValue>>
export type MetadataLayerName = 'pdf' | 'ocr' | 'database' | 'user' | 'fallback'

export type MetadataFieldEvidence = {
  value: MetadataFieldValue
  source: string
  layer: MetadataLayerName
  /** 0–100：该值来自哪个层级的可信度评估。 */
  confidence: number
  /** 是否经过数据库验证（用户手动修改视为已验证）。 */
  verified: boolean
  status: 'resolved' | 'empty'
}

export type MetadataLayers = {
  pdfMetadata: MetadataLayerValues
  ocrMetadata: MetadataLayerValues
  databaseMetadata: MetadataLayerValues
  userOverrides: MetadataLayerValues
  resolvedMetadata: MetadataLayerValues
  fieldEvidence: Record<string, MetadataFieldEvidence>
}

export type BuildMetadataLayersInput = {
  pdf: MetadataLayerValues
  ocr?: MetadataLayerValues
  database?: MetadataLayerValues
  userOverrides?: MetadataLayerValues
  databaseSources?: Record<string, FieldSourceCode | string>
  /** DOI 精确匹配（Crossref/DataCite 按 DOI 返回同一条记录）。 */
  exactDoi?: boolean
  /** 数据库候选通过交叉验证（分数/多源一致）。 */
  databaseVerified?: boolean
  ocrConfidence?: number
  fallbackTitle?: string
}

export function hasLayerValue(value: MetadataFieldValue | undefined | null): boolean {
  if (Array.isArray(value)) return value.some((item) => typeof item === 'string' && item.trim().length > 0)
  return typeof value === 'string' && value.trim().length > 0
}

function normalizeWorkerValue(value: MetadataFieldValue): MetadataFieldValue {
  if (Array.isArray(value)) return value.map((item) => item.trim()).filter(Boolean)
  return value.trim()
}

function pickLayer(
  field: MetadataFieldKey,
  input: BuildMetadataLayersInput
): { value?: MetadataFieldValue; layer: MetadataLayerName; source: string; confidence: number; verified: boolean } {
  const pdfValue = input.pdf[field]
  const ocrValue = input.ocr?.[field]
  const dbValue = input.database?.[field]
  const userValue = input.userOverrides?.[field]
  const dbSource = input.databaseSources?.[field] || 'database'
  const dbHighConfidence = Boolean(input.exactDoi || input.databaseVerified)

  // 1) 用户明确修改：最高优先级。
  if (hasLayerValue(userValue)) {
    return { value: normalizeWorkerValue(userValue!), layer: 'user', source: 'manual', confidence: 100, verified: true }
  }

  // 2) 标题：本地 PDF 有效标题永远优先；数据库标题只保存在 databaseMetadata 中，不顶掉本地标题。
  if (field === 'title') {
    if (hasLayerValue(pdfValue)) {
      return { value: normalizeWorkerValue(pdfValue!), layer: 'pdf', source: 'local_pdf', confidence: 88, verified: false }
    }
    if (hasLayerValue(ocrValue)) {
      return { value: normalizeWorkerValue(ocrValue!), layer: 'ocr', source: 'ocr', confidence: 62, verified: false }
    }
    if (hasLayerValue(dbValue)) {
      return {
        value: normalizeWorkerValue(dbValue!),
        layer: 'database',
        source: dbSource,
        confidence: dbHighConfidence ? 92 : 68,
        verified: dbHighConfidence
      }
    }
    if (input.fallbackTitle && input.fallbackTitle.trim()) {
      return { value: input.fallbackTitle.trim(), layer: 'fallback', source: 'filename', confidence: 25, verified: false }
    }
    return { layer: 'pdf', source: '', confidence: 0, verified: false }
  }

  // 已解析的原生字段优先，数据库补缺。
  if (hasLayerValue(pdfValue)) {
    return {
      value: normalizeWorkerValue(pdfValue!),
      layer: 'pdf',
      source: 'local_pdf',
      confidence: field === 'doi' ? 90 : 84,
      verified: false
    }
  }
  if (hasLayerValue(dbValue) && dbHighConfidence) {
    return {
      value: normalizeWorkerValue(dbValue!),
      layer: 'database',
      source: dbSource,
      confidence: input.exactDoi ? 98 : 88,
      verified: true
    }
  }
  if (hasLayerValue(ocrValue)) {
    return {
      value: normalizeWorkerValue(ocrValue!),
      layer: 'ocr',
      source: 'ocr',
      confidence: Math.max(40, Math.min(95, input.ocrConfidence ?? 60)),
      verified: false
    }
  }
  if (hasLayerValue(dbValue)) {
    return {
      value: normalizeWorkerValue(dbValue!),
      layer: 'database',
      source: dbSource,
      confidence: 68,
      verified: false
    }
  }
  return { layer: 'pdf', source: '', confidence: 0, verified: false }
}

export function buildMetadataLayers(input: BuildMetadataLayersInput): MetadataLayers {
  const pdf: MetadataLayerValues = {}
  const ocr: MetadataLayerValues = {}
  const database: MetadataLayerValues = {}
  const user: MetadataLayerValues = {}
  const resolved: MetadataLayerValues = {}
  const evidence: Record<string, MetadataFieldEvidence> = {}

  for (const field of METADATA_FIELDS) {
    if (hasLayerValue(input.pdf[field])) pdf[field] = normalizeWorkerValue(input.pdf[field]!)
    if (hasLayerValue(input.ocr?.[field])) ocr[field] = normalizeWorkerValue(input.ocr![field]!)
    if (hasLayerValue(input.database?.[field])) database[field] = normalizeWorkerValue(input.database![field]!)
    if (hasLayerValue(input.userOverrides?.[field])) user[field] = normalizeWorkerValue(input.userOverrides![field]!)

    const picked = pickLayer(field, input)
    if (hasLayerValue(picked.value)) {
      resolved[field] = normalizeWorkerValue(picked.value!)
      evidence[field] = {
        value: resolved[field]!,
        source: picked.source,
        layer: picked.layer,
        confidence: picked.confidence,
        verified: picked.verified,
        status: 'resolved'
      }
    } else {
      resolved[field] = Array.isArray(input.pdf[field]) || field === 'authors' || field === 'keywords' || field === 'affiliations' ? [] : ''
      evidence[field] = {
        value: resolved[field]!,
        source: '',
        layer: 'pdf',
        confidence: 0,
        verified: false,
        status: 'empty'
      }
    }
  }

  return {
    pdfMetadata: pdf,
    ocrMetadata: ocr,
    databaseMetadata: database,
    userOverrides: user,
    resolvedMetadata: resolved,
    fieldEvidence: evidence
  }
}

/** 元数据完整度 0–100：按核心字段权重计算，摘要/关键词缺失不会把完整标题作者判为失败。 */
export function computeCompleteness(fields: {
  title?: string
  authors?: string[]
  year?: string
  journal?: string
  doi?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
}): number {
  const checks: Array<[boolean, number]> = [
    [Boolean((fields.title ?? '').trim()), 25],
    [(fields.authors ?? []).some((item) => item.trim().length > 0), 15],
    [Boolean((fields.year ?? '').trim()), 10],
    [Boolean((fields.journal ?? '').trim()), 10],
    [Boolean((fields.doi ?? '').trim()), 10],
    [Boolean((fields.volume ?? '').trim() || (fields.issue ?? '').trim()), 5],
    [Boolean((fields.pages ?? '').trim()), 5],
    [Boolean((fields.abstract ?? '').trim()), 10],
    [(fields.keywords ?? []).some((item) => item.trim().length > 0), 10]
  ]
  return checks.reduce((total, [ok, weight]) => total + (ok ? weight : 0), 0)
}

