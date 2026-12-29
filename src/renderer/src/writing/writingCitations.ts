/**
 * 写作模块的 CSL 引用支持：
 * - 把写作参考文献（WritingReference）转成引用工作台使用的 CSL 记录；
 * - 从正文里按文档顺序提取引用位置，调用主进程的 CSL 引擎批量渲染引文与参考文献表；
 * - 把渲染结果（角标文本、是否上标）写回正文 HTML 的引用元素；
 * - 提供参考文献展示条目（CSL 标签 + 条目正文，未引用的条目用原有格式兜底）。
 */
import type {
  CitationFormatResult,
  CitationMarkerMode,
  CitationRecordInput,
  CitationStyleSummary
} from '../../../shared/citationTypes'
import { formatReference, type WritingReference } from './writingStore'

export type WritingCitationConfig = {
  styleId: string
  locale: string
  markerMode: CitationMarkerMode
}

export const DEFAULT_WRITING_STYLE_ID = 'china-national-standard-gb-t-7714-2015-numeric'
export const DEFAULT_WRITING_LOCALE = 'zh-CN'

export const WRITING_CITATION_LOCALES: Array<{ value: string; label: string }> = [
  { value: 'zh-CN', label: '中文（zh-CN）' },
  { value: 'en-US', label: '英文（en-US）' }
]

export const WRITING_MARKER_MODES: Array<{ value: CitationMarkerMode; label: string }> = [
  { value: 'style', label: '跟随期刊样式' },
  { value: 'sup', label: '上标 · 无括号' },
  { value: 'sup-bracket', label: '上标 · 方括号' },
  { value: 'sup-paren', label: '上标 · 圆括号' },
  { value: 'bracket', label: '方括号（基线）' },
  { value: 'paren', label: '圆括号（基线）' },
  { value: 'plain', label: '纯数字（基线）' }
]

export const CITATION_FORMAT_LABELS: Record<string, string> = {
  numeric: '数字顺序制',
  'author-date': '著者-年份制',
  note: '注释制',
  label: '标签制'
}

const MARKER_MODE_VALUES: CitationMarkerMode[] = [
  'style',
  'sup',
  'sup-bracket',
  'sup-paren',
  'bracket',
  'paren',
  'plain'
]

export function normalizeWritingMarkerMode(value: unknown): CitationMarkerMode {
  return MARKER_MODE_VALUES.includes(value as CitationMarkerMode)
    ? (value as CitationMarkerMode)
    : 'style'
}

/** 论文没有显式设置引用样式时的默认配置。 */
export function resolveWritingCitationConfig(input: {
  citationStyleId?: string
  citationLocale?: string
  citationMarkerMode?: CitationMarkerMode
}): WritingCitationConfig {
  return {
    styleId: (input.citationStyleId || '').trim() || DEFAULT_WRITING_STYLE_ID,
    locale: (input.citationLocale || '').trim() || DEFAULT_WRITING_LOCALE,
    markerMode: normalizeWritingMarkerMode(input.citationMarkerMode)
  }
}

/** 写作参考文献里的作者展示串 → CSL 作者名列表。 */
export function splitAuthorNames(value: string): string[] {
  return String(value || '')
    .split(/[,，;；]|\s+and\s+/i)
    .map((item) => item.trim())
    .filter(Boolean)
}

/** 写作参考文献 → 引用工作台的文献记录。 */
export function referenceToCitationRecord(ref: WritingReference): CitationRecordInput {
  return {
    id: ref.id,
    itemType: ref.itemType || 'journalArticle',
    title: ref.title,
    authors: splitAuthorNames(ref.authors),
    year: ref.year,
    publicationTitle: ref.source,
    doi: ref.doi,
    volume: ref.volume,
    issue: ref.issue,
    pages: ref.pages,
    url: ref.url
  }
}

const CITATION_ELEMENT_PATTERN = /<(?:sup|span)\b[^>]*\bdata-cite-id\s*=\s*"([^"]+)"[^>]*>/gi

/** 按文档顺序列出正文里的引用元素对应的参考文献 ID。 */
export function listCitationIds(html: string): string[] {
  const ids: string[] = []
  if (!html) return ids
  let match: RegExpExecArray | null
  CITATION_ELEMENT_PATTERN.lastIndex = 0
  while ((match = CITATION_ELEMENT_PATTERN.exec(html))) {
    const id = (match[1] || '').trim()
    if (id) ids.push(id)
  }
  return ids
}

/** 只依赖引用位置结构的签名，正文普通输入不会触发 CSL 重排。 */
export function citationSignature(html: string): string {
  return listCitationIds(html).join('|')
}

export type WritingCitationFormatOutcome = {
  result: CitationFormatResult | null
  error?: string
}

/**
 * 按当前正文的引用位置调用 CSL 引擎。每个引用位置作为一个独立引文簇，
 * 因而数字型样式按正文出现顺序编号，著者-年份制按样式输出行内引文。
 */
export async function formatWritingCitations(
  content: string,
  references: WritingReference[],
  config: WritingCitationConfig
): Promise<WritingCitationFormatOutcome> {
  if (!references.length) return { result: null }
  const byId = new Map(references.map((ref) => [ref.id, ref]))
  const clusters = listCitationIds(content)
    .map((id) => byId.get(id))
    .filter((ref): ref is WritingReference => Boolean(ref))
    .map((ref) => ({ items: [referenceToCitationRecord(ref)] }))
  if (!clusters.length) return { result: null }
  try {
    const result = await window.api.citationFormat({
      styleId: config.styleId,
      locale: config.locale,
      markerMode: config.markerMode,
      mergeSuperscript: true,
      mergeMode: 'style',
      clusters
    })
    return { result }
  } catch (error) {
    return {
      result: null,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

/**
 * 把 CSL 渲染结果写回正文：更新每个引用元素的文本与上标状态；
 * 参考文献里已不存在的引用元素会被移除。
 */
export function applyCitationMarkers(
  html: string,
  result: CitationFormatResult | null,
  references: WritingReference[]
): string {
  if (!result || !result.citations.length) return html
  try {
    const doc = new DOMParser().parseFromString(
      `<!doctype html><html><body>${html}</body></html>`,
      'text/html'
    )
    const elements = Array.from(
      doc.body.querySelectorAll('sup[data-cite-id], span[data-cite-id]')
    ) as HTMLElement[]
    const validIds = new Set(references.map((ref) => ref.id))
    let index = 0
    for (const element of elements) {
      const id = element.getAttribute('data-cite-id') || ''
      if (!validIds.has(id)) {
        element.remove()
        continue
      }
      const citation = result.citations[index]
      index += 1
      if (!citation) continue
      const text = citation.markerText ?? citation.text ?? ''
      element.textContent = text
      if (citation.markerSuperscript === false) {
        element.setAttribute('data-cite-sup', '0')
      } else {
        element.removeAttribute('data-cite-sup')
      }
    }
    return doc.body.innerHTML
  } catch {
    return html
  }
}

export type WritingReferenceDisplay = {
  id: string
  /** CSL 参考文献标签（如 [1] / 1.），著者-年份制可为空。 */
  label: string
  /** 条目正文（不含标签）。 */
  text: string
  /** 展示用整行（有标签时为「标签 正文」）。 */
  display: string
}

/**
 * 生成参考文献展示列表：已引用条目按 CSL 样式排序并带样式标签；
 * 未引用或 CSL 尚未返回时用原有格式兜底，保证条目不丢失。
 */
export function referenceDisplayEntries(
  references: WritingReference[],
  result: CitationFormatResult | null
): WritingReferenceDisplay[] {
  const byId = new Map(references.map((ref) => [ref.id, ref]))
  const used = new Set<string>()
  const entries: WritingReferenceDisplay[] = []
  if (result) {
    for (const entry of result.bibliography) {
      const ref = byId.get(entry.itemId)
      if (!ref || used.has(ref.id)) continue
      used.add(ref.id)
      const label = (entry.label || '').trim()
      const text = (entry.text || '').trim() || formatReference(ref)
      entries.push({
        id: ref.id,
        label,
        text,
        display: label ? `${label} ${text}` : text
      })
    }
  }
  const numeric = result ? result.format === 'numeric' : true
  let nextNumber = entries.length + 1
  references.forEach((ref, index) => {
    if (used.has(ref.id)) return
    const text = formatReference(ref)
    const label = numeric ? `[${result ? nextNumber++ : index + 1}]` : ''
    entries.push({
      id: ref.id,
      label,
      text,
      display: label ? `${label} ${text}` : text
    })
  })
  return entries
}

/** 样式选择器的展示名。 */
export function styleOptionLabel(style: CitationStyleSummary): string {
  const format = CITATION_FORMAT_LABELS[style.format]
  return format ? `${style.title}（${format}）` : style.title
}
