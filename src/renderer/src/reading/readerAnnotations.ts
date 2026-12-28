/**
 * 阅读器批注的数据层（参考 Zotero 标注模型）：
 * - 类型：高亮 highlight / 下划线 underline / 文本 text / 注释 note；
 * - 位置统一保存为页面归一化坐标（0..1），缩放或换设备后仍能对齐原文；
 * - 按文献（docKey = recordId:attachmentId）保存在 localStorage，与阅读笔记、AI 笔记互不混用。
 */

import { markdownToPlainText } from './outlineOrganizer'

export type AnnotationKind = 'highlight' | 'underline' | 'text' | 'note' | 'area'

/** 页面归一化矩形：x/y/w/h 均为相对页面宽高的比例（0..1）。 */
export type AnnotationRect = { x: number; y: number; w: number; h: number }

/** 文本批注的落点（归一化页面坐标）。 */
export type AnnotationAnchor = { x: number; y: number }

/** 引文译文：已翻译过的原文不再重复翻译，直接显示译文。 */
export type AnnotationTranslation = {
  /** 译文正文（已排版）。 */
  text: string
  /** 翻译引擎名称。 */
  source: string
  /** 译文目标语言。 */
  target: 'zh' | 'en'
}

export type ReaderAnnotation = {
  id: string
  page: number
  clipOccurrence?: number
  kind: AnnotationKind
  /**
   * 用户自定义标题：侧栏批注卡片默认显示批注类型（文本 / AI 批注 / 下划线…），
   * 双击类型文字可改成自定义标题，方便在批注较多时快速查找定位。
   */
  title?: string
  /** 十六进制颜色，如 #ffd400；用于高亮/下划线/注释底色与文本卡片边框。 */
  color: string
  /** 选区矩形（高亮 / 下划线 / 注释）；文本批注为空数组。 */
  rects: AnnotationRect[]
  /**
   * 译文页上的选区矩形：在全文对照译文页里划选译文创建批注时，
   * 记录选中译文在译文页上的位置，用于译文页同步高亮中文（原文页仍用 rects 高亮原文）。
   */
  translatedRects?: AnnotationRect[]
  /** 文本批注的页面落点；其他类型为 undefined。 */
  anchor?: AnnotationAnchor
  /** 高亮/下划线/注释：选中的原文；文本批注：文本内容。 */
  text: string
  /** 批注评论（Zotero 的 annotation comment）。 */
  comment: string
  /** 已翻译的引文译文；存在时批注弹层直接展示译文，不再重复翻译。 */
  translation?: AnnotationTranslation
  /** 文本批注的旋转角度（度，绕文字中心旋转）。 */
  rotation?: number
  /** 文本批注文本框宽度 / 高度（以 200% 缩放下的屏幕像素存储，渲染时随 PDF 缩放）。 */
  boxWidth?: number
  boxHeight?: number
  /** 文本批注字号倍率（相对随 PDF 缩放的基础字号，拖动文本框缩放时同步变化）。 */
  fontScale?: number
  /** 批注标签（例如「待读」「方法」）。 */
  tags?: string[]
  /** 来源标记：'ai' 表示由 AI 助手写入，仅在侧边栏批注区展示，不绘制在 PDF 页面上。 */
  source?: 'ai'
  /** 是否置顶在批注列表最前。 */
  pinned?: boolean
  createdAt: number
  updatedAt: number
}

export const ANNOTATION_COLORS: Array<{ id: string; value: string; label: string }> = [
  { id: 'yellow', value: '#ffd400', label: '黄色' },
  { id: 'orange', value: '#ff9f43', label: '橙色' },
  { id: 'red', value: '#ff6666', label: '红色' },
  { id: 'pink', value: '#ff7ab6', label: '粉色' },
  { id: 'purple', value: '#a28ae5', label: '紫色' },
  { id: 'blue', value: '#2ea8e5', label: '蓝色' },
  { id: 'teal', value: '#2bb8b0', label: '青色' },
  { id: 'green', value: '#5fb236', label: '绿色' },
  { id: 'gray', value: '#8e8e93', label: '灰色' }
]

export const DEFAULT_ANNOTATION_COLOR = ANNOTATION_COLORS[0].value

export const ANNOTATION_KIND_LABELS: Record<AnnotationKind, string> = {
  highlight: '高亮',
  underline: '下划线',
  text: '文本',
  note: '注释',
  area: '区域'
}

export function annotationKindLabel(kind: AnnotationKind): string {
  return ANNOTATION_KIND_LABELS[kind] ?? '批注'
}

const ANNOTATIONS_STORAGE_KEY = 'citeweave.reader.annotations.v1'
/** 批注变化事件（同一文档的多个视图同步：阅读器左侧栏 ↔ 统一「笔记」弹窗）。 */
export const READER_ANNOTATIONS_CHANGED_EVENT = 'citeweave:reader-annotations-changed'
/** 请求阅读器定位到某条批注：统一「笔记」弹窗里点击批注时通知阅读器跳页并选中。 */
export const READER_ANNOTATION_LOCATE_EVENT = 'citeweave:reader-annotation-locate'

const VALID_KINDS: AnnotationKind[] = ['highlight', 'underline', 'text', 'note', 'area']
const HEX_COLOR = /^#[0-9a-f]{6}$/i

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function readStore(): Record<string, ReaderAnnotation[]> {
  try {
    const raw = localStorage.getItem(ANNOTATIONS_STORAGE_KEY)
    if (!raw) return {}
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return parsed as Record<string, ReaderAnnotation[]>
  } catch {
    return {}
  }
}

function sanitizeRect(value: unknown): AnnotationRect | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<AnnotationRect>
  const x = clamp01(Number(item.x))
  const y = clamp01(Number(item.y))
  const w = clamp01(Number(item.w))
  const h = clamp01(Number(item.h))
  if (!(w > 0) || !(h > 0)) return null
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) }
}

function sanitizeAnchor(value: unknown): AnnotationAnchor | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Partial<AnnotationAnchor>
  return { x: clamp01(Number(item.x)), y: clamp01(Number(item.y)) }
}

/** 批注自定义标题：去多余空白、限制长度；空字符串视为未设置。 */
function sanitizeTitle(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const title = value.replace(/\s+/g, ' ').trim().slice(0, 60)
  return title || undefined
}

function sanitizeTags(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const tag = item.trim().replace(/^#+\s*/, '').slice(0, 24)
    if (!tag || out.includes(tag)) continue
    out.push(tag)
    if (out.length >= 12) break
  }
  return out.length > 0 ? out : undefined
}

function sanitizeBoxSize(value: unknown, min: number, max: number): number | undefined {
  if (value === undefined || value === null) return undefined
  const n = Number(value)
  if (!Number.isFinite(n)) return undefined
  return Math.round(Math.min(max, Math.max(min, n)))
}

function sanitizeRotation(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined
  const n = Number(value)
  if (!Number.isFinite(n)) return undefined
  // 归一化到 [-180, 180)，接近 0 时不保存 rotation 字段。
  const normalized = ((((n + 180) % 360) + 360) % 360) - 180
  if (Math.abs(normalized) < 0.05) return undefined
  return Math.round(normalized * 10) / 10
}

function sanitizeTranslation(value: unknown): AnnotationTranslation | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Partial<AnnotationTranslation>
  const text = typeof item.text === 'string' ? item.text.trim() : ''
  if (!text) return undefined
  const target = item.target === 'en' ? 'en' : 'zh'
  return {
    text: text.slice(0, 4000),
    source: typeof item.source === 'string' && item.source ? item.source.slice(0, 60) : '翻译服务',
    target
  }
}

function sanitizeAnnotation(value: unknown, docKey: string): ReaderAnnotation | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<ReaderAnnotation>
  const kind = VALID_KINDS.includes(item.kind as AnnotationKind)
    ? (item.kind as AnnotationKind)
    : null
  if (!kind) return null
  const page = Number.isFinite(Number(item.page)) ? Math.max(1, Math.floor(Number(item.page))) : 1
  const color =
    typeof item.color === 'string' && HEX_COLOR.test(item.color)
      ? item.color
      : DEFAULT_ANNOTATION_COLOR
  const rects = Array.isArray(item.rects)
    ? item.rects.map(sanitizeRect).filter((rect): rect is AnnotationRect => rect !== null)
    : []
  const rawTranslatedRects =
    kind !== 'text' && Array.isArray(item.translatedRects)
      ? item.translatedRects.map(sanitizeRect).filter((rect): rect is AnnotationRect => rect !== null)
      : []
  const translatedRects = rawTranslatedRects.length > 0 ? rawTranslatedRects : undefined
  const anchor = sanitizeAnchor(item.anchor)
  const translation = sanitizeTranslation(item.translation)
  const title = sanitizeTitle(item.title)
  const tags = sanitizeTags(item.tags)
  const rotation = kind === 'text' ? sanitizeRotation(item.rotation) : undefined
  const boxWidth = kind === 'text' ? sanitizeBoxSize(item.boxWidth, 60, 2400) : undefined
  const boxHeight = kind === 'text' ? sanitizeBoxSize(item.boxHeight, 24, 2400) : undefined
  const rawFontScale = Number(item.fontScale)
  const fontScale =
    kind === 'text' && Number.isFinite(rawFontScale)
      ? Math.round(Math.min(4, Math.max(0.3, rawFontScale)) * 100) / 100
      : undefined
  let text = typeof item.text === 'string' ? item.text : ''
  const comment = typeof item.comment === 'string' ? item.comment : ''
  // 旧版本由 AI「写入注释」生成的文本批注没有 source 标记，按其特征（蓝色、固定宽度、x=0.56 落点）迁移为 AI 批注
  const legacyAiText =
    kind === 'text' &&
    color.toLowerCase() === '#2ea8e5' &&
    boxWidth === 260 &&
    !!anchor &&
    Math.abs(anchor.x - 0.56) < 0.005
  const source: 'ai' | undefined = item.source === 'ai' || legacyAiText ? 'ai' : undefined
  const pinned = item.pinned === true ? true : undefined
  // AI 写入的批注统一转为纯文本：旧版本可能带着 ## / ** 等 Markdown 标记，加载时一并清理。
  if (source === 'ai') text = markdownToPlainText(text) || text
  if (kind === 'text') {
    // AI 批注只保存在侧栏，不落在 PDF 页面上，因此不要求有页面锚点
    if (!anchor && source !== 'ai') return null
   } else if (rects.length === 0 && !(docKey.startsWith('clip:') &&
    (kind === 'highlight' || kind === 'underline') && text.trim())) {
    return null
  }
  const createdAt = Number.isFinite(Number(item.createdAt)) ? Number(item.createdAt) : Date.now()
  if (!text.trim() && !comment.trim() && kind !== 'text' && kind !== 'area') return null
  return {
    id: typeof item.id === 'string' && item.id ? item.id : `anno-${createdAt.toString(36)}`,
    page,
    kind,
    ...(title ? { title } : {}),
    color,
    rects,
    ...(translatedRects ? { translatedRects } : {}),
    ...(anchor ? { anchor } : {}),
    ...(translation ? { translation } : {}),
    ...(rotation !== undefined ? { rotation } : {}),
    ...(boxWidth !== undefined ? { boxWidth } : {}),
    ...(boxHeight !== undefined ? { boxHeight } : {}),
    ...(fontScale !== undefined ? { fontScale } : {}),
    ...(tags ? { tags } : {}),
    ...(source ? { source } : {}),
    ...(pinned ? { pinned } : {}),
    ...(docKey.startsWith('clip:') && typeof item.clipOccurrence === 'number' &&
      Number.isSafeInteger(item.clipOccurrence) && item.clipOccurrence >= 0
      ? { clipOccurrence: item.clipOccurrence } : {}),
    text,
    comment,
    createdAt,
    updatedAt: Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : createdAt
  }
}

/** 读取某篇文献的批注，按创建时间正序（与阅读顺序一致）。 */
export function loadReaderAnnotations(docKey: string): ReaderAnnotation[] {
  const list = readStore()[docKey]
  if (!Array.isArray(list)) return []
  return list
    .map(raw => sanitizeAnnotation(raw, docKey))
    .filter((annotation): annotation is ReaderAnnotation => annotation !== null)
    .sort((a, b) => a.createdAt - b.createdAt)
}

/** 读取全部文献的批注（「笔记」栏目用于汇总展示）。 */
export function listAllReaderAnnotations(): Array<{ docKey: string; annotation: ReaderAnnotation }> {
  const store = readStore()
  const out: Array<{ docKey: string; annotation: ReaderAnnotation }> = []
  Object.keys(store).forEach((docKey) => {
    const list = store[docKey]
    if (!Array.isArray(list)) return
    list.forEach((raw) => {
      const annotation = sanitizeAnnotation(raw, docKey)
      if (annotation) out.push({ docKey, annotation })
    })
  })
  return out.sort((a, b) => b.annotation.updatedAt - a.annotation.updatedAt)
}

/** 保存某篇文献的批注；空列表时删除该文献的存储项。 */
export function saveReaderAnnotations(docKey: string, annotations: ReaderAnnotation[]): void {
  try {
    const store = readStore()
    if (annotations.length > 0) store[docKey] = annotations
    else delete store[docKey]
    localStorage.setItem(ANNOTATIONS_STORAGE_KEY, JSON.stringify(store))
  } catch {
    /* 存储不可用时仅保留内存态 */
  }
}

export function makeReaderAnnotation(input: {
  page: number
  kind: AnnotationKind
  title?: string
  color?: string
  rects?: AnnotationRect[]
  translatedRects?: AnnotationRect[]
  anchor?: AnnotationAnchor
  text?: string
  comment?: string
  translation?: AnnotationTranslation
  rotation?: number
  boxWidth?: number
  boxHeight?: number
  fontScale?: number
  tags?: string[]
  source?: 'ai'
  pinned?: boolean
}): ReaderAnnotation {
  const now = Date.now()
  return {
    id: `anno-${now.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    page: Math.max(1, Math.floor(Number(input.page)) || 1),
    kind: input.kind,
    ...(sanitizeTitle(input.title) ? { title: sanitizeTitle(input.title) } : {}),
    color: input.color && HEX_COLOR.test(input.color) ? input.color : DEFAULT_ANNOTATION_COLOR,
    rects: (input.rects ?? []).map((rect) => ({
      x: clamp01(rect.x),
      y: clamp01(rect.y),
      w: clamp01(rect.w),
      h: clamp01(rect.h)
    })),
    ...((input.translatedRects ?? []).length > 0
      ? {
          translatedRects: (input.translatedRects ?? []).map((rect) => ({
            x: clamp01(rect.x),
            y: clamp01(rect.y),
            w: clamp01(rect.w),
            h: clamp01(rect.h)
          }))
        }
      : {}),
    ...(input.anchor
      ? { anchor: { x: clamp01(input.anchor.x), y: clamp01(input.anchor.y) } }
      : {}),
    ...(input.translation && input.translation.text.trim()
      ? {
          translation: {
            text: input.translation.text.trim(),
            source: input.translation.source || '翻译服务',
            target: input.translation.target === 'en' ? 'en' : 'zh'
          }
        }
      : {}),
    ...(input.rotation !== undefined && sanitizeRotation(input.rotation) !== undefined
      ? { rotation: sanitizeRotation(input.rotation) }
      : {}),
    ...(sanitizeBoxSize(input.boxWidth, 60, 2400) !== undefined
      ? { boxWidth: sanitizeBoxSize(input.boxWidth, 60, 2400) }
      : {}),
    ...(sanitizeBoxSize(input.boxHeight, 24, 2400) !== undefined
      ? { boxHeight: sanitizeBoxSize(input.boxHeight, 24, 2400) }
      : {}),
    ...(Number.isFinite(Number(input.fontScale))
      ? {
          fontScale:
            Math.round(Math.min(4, Math.max(0.3, Number(input.fontScale))) * 100) / 100
        }
      : {}),
    ...(input.tags && sanitizeTags(input.tags) ? { tags: sanitizeTags(input.tags) } : {}),
    ...(input.source === 'ai' ? { source: 'ai' as const } : {}),
    ...(input.pinned === true ? { pinned: true } : {}),
    text: input.text ?? '',
    comment: input.comment ?? '',
    createdAt: now,
    updatedAt: now
  }
}

export function addReaderAnnotation(docKey: string, annotation: ReaderAnnotation): ReaderAnnotation[] {
  const next = [...loadReaderAnnotations(docKey), annotation]
  saveReaderAnnotations(docKey, next)
  notifyAnnotationsChanged(docKey)
  return next
}

/** 批注局部更新：任意类型批注都可改类型、颜色、引文/正文与评论等。 */
export type ReaderAnnotationPatch = Partial<
  Pick<
    ReaderAnnotation,
    | 'kind'
    | 'title'
    | 'color'
    | 'text'
    | 'clipOccurrence'
    | 'comment'
    | 'translation'
    | 'rects'
    | 'translatedRects'
    | 'anchor'
    | 'rotation'
    | 'boxWidth'
    | 'boxHeight'
    | 'fontScale'
    | 'tags'
    | 'pinned'
  >
>

export function updateReaderAnnotation(
  docKey: string,
  id: string,
  patch: ReaderAnnotationPatch
): ReaderAnnotation[] {
  const next = loadReaderAnnotations(docKey).map((annotation) => {
    if (annotation.id !== id) return annotation
    const merged: ReaderAnnotation = { ...annotation, ...patch, updatedAt: Date.now() }
    // 自定义标题允许通过空字符串清除；清空后不再保留空的 title 字段
    if ('title' in patch) {
      const title = sanitizeTitle(patch.title)
      if (title) merged.title = title
      else delete merged.title
    }
    return merged
  })
  saveReaderAnnotations(docKey, next)
  notifyAnnotationsChanged(docKey)
  return next
}

export function deleteReaderAnnotation(docKey: string, id: string): ReaderAnnotation[] {
  const next = loadReaderAnnotations(docKey).filter((annotation) => annotation.id !== id)
  saveReaderAnnotations(docKey, next)
  notifyAnnotationsChanged(docKey)
  return next
}

export function notifyAnnotationsChanged(docKey: string): void {
  try {
    window.dispatchEvent(
      new CustomEvent(READER_ANNOTATIONS_CHANGED_EVENT, { detail: { docKey } })
    )
  } catch {
    // 忽略事件派发失败
  }
}

/** 通知阅读器跳转到指定批注所在页并选中（无阅读器监听时无副作用）。 */
export function requestLocateReaderAnnotation(detail: {
  docKey: string
  id: string
  page: number
}): void {
  try {
    window.dispatchEvent(new CustomEvent(READER_ANNOTATION_LOCATE_EVENT, { detail }))
  } catch {
    // 忽略事件派发失败
  }
}
