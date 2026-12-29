/**
 * 期刊 / 会议排版模板（Word 导出与 PDF/HTML 打印共用）。
 *
 * 一个模板由「页面版式（纸张、页边距、分栏、行号）」和「各语义结构的文字样式」组成。
 * 样式按论文语义角色（标题 / 作者 / 摘要 / 各级标题 / 正文 / 参考文献…）描述，
 * 导出时据此生成 Word 样式表或打印 CSS，而不是逐段套格式刷。
 */

export type JournalRole =
  | 'title'
  | 'authors'
  | 'affiliation'
  | 'abstract'
  | 'keywords'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'heading4'
  | 'body'
  | 'reference'
  | 'referencesHeading'
  | 'quote'
  | 'caption'

export type JournalTextStyle = {
  fontAscii?: string
  fontEastAsia?: string
  sizePt?: number
  bold?: boolean
  italic?: boolean
  underline?: boolean
  caps?: boolean
  color?: string
  align?: 'left' | 'center' | 'right' | 'justify'
  /** 行距倍数（1 = 单倍，1.5 = 1.5 倍，2 = 双倍）。 */
  lineSpacing?: number
  spaceBeforePt?: number
  spaceAfterPt?: number
  firstLineIndentChars?: number
  leftIndentChars?: number
  rightIndentChars?: number
  hangingIndentChars?: number
  keepNext?: boolean
}

export type JournalPageSpec = {
  widthTwips: number
  heightTwips: number
  marginTopTwips: number
  marginRightTwips: number
  marginBottomTwips: number
  marginLeftTwips: number
  headerTwips: number
  footerTwips: number
  columns: number
  columnSpaceTwips: number
  lineNumbers: boolean
}

export type JournalLayoutSpec = {
  page: JournalPageSpec
  styles: Partial<Record<JournalRole, JournalTextStyle>>
}

export type JournalRoleMapping = {
  role: JournalRole
  /** 模板里的样式 ID（如 Title / Heading1 / 自定义 id）。 */
  styleId: string
  /** 模板里的样式显示名（如 "Title" / "标题 1"）。 */
  styleName: string
}

export type JournalTemplateImportResult = {
  canceled?: boolean
  error?: string
  fileName?: string
  spec?: JournalLayoutSpec
  mapped?: JournalRoleMapping[]
}

export const JOURNAL_ROLE_LABELS: Record<JournalRole, string> = {
  title: '论文标题',
  authors: '作者',
  affiliation: '作者单位',
  abstract: '摘要',
  keywords: '关键词',
  heading1: '一级标题',
  heading2: '二级标题',
  heading3: '三级标题',
  heading4: '四级标题',
  body: '正文',
  reference: '参考文献条目',
  referencesHeading: '参考文献标题',
  quote: '引用块',
  caption: '图表题注'
}

export const JOURNAL_ROLE_ORDER: JournalRole[] = [
  'title',
  'authors',
  'affiliation',
  'abstract',
  'keywords',
  'heading1',
  'heading2',
  'heading3',
  'heading4',
  'body',
  'reference',
  'referencesHeading',
  'quote',
  'caption'
]

/** A4 纸张，1 英寸页边距（当前默认 Word 导出的页面设置）。 */
export const DEFAULT_JOURNAL_PAGE: JournalPageSpec = {
  widthTwips: 11906,
  heightTwips: 16838,
  marginTopTwips: 1440,
  marginRightTwips: 1440,
  marginBottomTwips: 1440,
  marginLeftTwips: 1440,
  headerTwips: 720,
  footerTwips: 720,
  columns: 1,
  columnSpaceTwips: 708,
  lineNumbers: false
}

/** 与当前默认 Word 导出一致的文字样式（未提供模板时使用）。 */
export const DEFAULT_JOURNAL_STYLES: Record<JournalRole, JournalTextStyle> = {
  title: { sizePt: 18, bold: true, align: 'center', spaceBeforePt: 6, spaceAfterPt: 12, lineSpacing: 1.5 },
  authors: { sizePt: 10.5, align: 'center', spaceAfterPt: 6, lineSpacing: 1.5 },
  affiliation: { sizePt: 10.5, align: 'center', spaceAfterPt: 6, lineSpacing: 1.5 },
  abstract: {
    sizePt: 12,
    align: 'justify',
    lineSpacing: 1.4167,
    leftIndentChars: 1,
    rightIndentChars: 1,
    spaceAfterPt: 3
  },
  keywords: {
    sizePt: 12,
    leftIndentChars: 1,
    rightIndentChars: 1,
    spaceAfterPt: 6,
    lineSpacing: 1.5
  },
  heading1: { sizePt: 15, bold: true, spaceBeforePt: 12, spaceAfterPt: 6, lineSpacing: 1.5, keepNext: true },
  heading2: { sizePt: 14, bold: true, spaceBeforePt: 10, spaceAfterPt: 5, lineSpacing: 1.5, keepNext: true },
  heading3: { sizePt: 13, bold: true, spaceBeforePt: 8, spaceAfterPt: 4, lineSpacing: 1.5, keepNext: true },
  heading4: { sizePt: 12, bold: true, spaceBeforePt: 6, spaceAfterPt: 3, lineSpacing: 1.5, keepNext: true },
  body: { sizePt: 12, lineSpacing: 1.5, firstLineIndentChars: 2 },
  reference: {
    sizePt: 10.5,
    lineSpacing: 1.25,
    leftIndentChars: 2,
    hangingIndentChars: 2,
    spaceAfterPt: 3
  },
  referencesHeading: {
    sizePt: 15,
    bold: true,
    spaceBeforePt: 12,
    spaceAfterPt: 6,
    lineSpacing: 1.5,
    keepNext: true
  },
  quote: { sizePt: 12, italic: true, color: '555555', leftIndentChars: 2, lineSpacing: 1.5 },
  caption: { sizePt: 10.5, align: 'center', lineSpacing: 1.5 }
}

const PAGE_NUMBER_KEYS: Array<keyof JournalPageSpec> = [
  'widthTwips',
  'heightTwips',
  'marginTopTwips',
  'marginRightTwips',
  'marginBottomTwips',
  'marginLeftTwips',
  'headerTwips',
  'footerTwips',
  'columns',
  'columnSpaceTwips'
]

const STYLE_NUMBER_KEYS: Array<keyof JournalTextStyle> = [
  'sizePt',
  'lineSpacing',
  'spaceBeforePt',
  'spaceAfterPt',
  'firstLineIndentChars',
  'leftIndentChars',
  'rightIndentChars',
  'hangingIndentChars'
]

function finiteNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : undefined
}

function clampRange(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 把外部/模板数据收敛成合法页面参数，避免离谱值写坏 OOXML。 */
export function normalizePageSpec(raw: Partial<JournalPageSpec> | undefined | null): JournalPageSpec {
  const page: JournalPageSpec = { ...DEFAULT_JOURNAL_PAGE }
  for (const key of PAGE_NUMBER_KEYS) {
    const n = finiteNumber(raw?.[key])
    if (n === undefined) continue
    if (key === 'widthTwips') page.widthTwips = clampRange(Math.round(n), 5000, 30000)
    else if (key === 'heightTwips') page.heightTwips = clampRange(Math.round(n), 5000, 50000)
    else if (key === 'columns') page.columns = clampRange(Math.round(n), 1, 4)
    else if (key === 'columnSpaceTwips') page.columnSpaceTwips = clampRange(Math.round(n), 100, 2000)
    else (page as unknown as Record<string, number>)[key] = clampRange(Math.round(n), 0, 5000)
  }
  page.lineNumbers = Boolean(raw?.lineNumbers)
  return page
}

export function normalizeTextStyle(raw: Partial<JournalTextStyle> | undefined | null): JournalTextStyle {
  const style: JournalTextStyle = {}
  if (!raw || typeof raw !== 'object') return style
  if (typeof raw.fontAscii === 'string' && raw.fontAscii.trim()) style.fontAscii = raw.fontAscii.trim().slice(0, 60)
  if (typeof raw.fontEastAsia === 'string' && raw.fontEastAsia.trim()) {
    style.fontEastAsia = raw.fontEastAsia.trim().slice(0, 60)
  }
  for (const key of STYLE_NUMBER_KEYS) {
    const n = finiteNumber(raw[key])
    if (n === undefined) continue
    if (key === 'sizePt') style.sizePt = clampRange(n, 5, 72)
    else if (key === 'lineSpacing') style.lineSpacing = clampRange(n, 0.8, 4)
    else if (key === 'spaceBeforePt' || key === 'spaceAfterPt') style[key] = clampRange(n, 0, 200)
    else (style as Record<string, number>)[key] = clampRange(n, 0, 20)
  }
  if (raw.bold === true) style.bold = true
  if (raw.italic === true) style.italic = true
  if (raw.underline === true) style.underline = true
  if (raw.caps === true) style.caps = true
  if (typeof raw.color === 'string' && /^[0-9a-fA-F]{6}$/.test(raw.color)) style.color = raw.color.toUpperCase()
  if (raw.align === 'left' || raw.align === 'center' || raw.align === 'right' || raw.align === 'justify') {
    style.align = raw.align
  }
  if (raw.keepNext === true) style.keepNext = true
  return style
}

export function normalizeLayoutSpec(raw: Partial<JournalLayoutSpec> | undefined | null): JournalLayoutSpec {
  const styles: Partial<Record<JournalRole, JournalTextStyle>> = {}
  for (const role of JOURNAL_ROLE_ORDER) {
    const style = normalizeTextStyle(raw?.styles?.[role])
    if (Object.keys(style).length > 0) styles[role] = style
  }
  return { page: normalizePageSpec(raw?.page), styles }
}

/** 模板未覆盖的角色回落到内置默认样式。 */
export function resolveJournalLayout(spec?: Partial<JournalLayoutSpec> | null): JournalLayoutSpec {
  const normalized = normalizeLayoutSpec(spec)
  const styles: Record<JournalRole, JournalTextStyle> = { ...DEFAULT_JOURNAL_STYLES }
  for (const role of JOURNAL_ROLE_ORDER) {
    const override = normalized.styles[role]
    if (override) styles[role] = { ...styles[role], ...override }
  }
  return { page: normalized.page, styles }
}
