/**
 * 期刊排版模板库（渲染层）：
 * - 内置几个通用排版预设（中文期刊 / 英文单栏投稿 / 双栏会议）；
 * - 导入期刊或会议提供的 Word 模板（.docx），主进程解析页面设置与样式后存到本地；
 * - 记录当前选用的排版模板，供写作导出（Word / PDF / HTML）使用。
 */
import {
  JOURNAL_ROLE_LABELS,
  JOURNAL_ROLE_ORDER,
  normalizeLayoutSpec,
  type JournalLayoutSpec,
  type JournalRoleMapping
} from '../../../shared/journalLayout'

export type JournalLayoutEntry = {
  id: string
  name: string
  description: string
  source: 'builtin' | 'docx' | 'custom'
  spec: JournalLayoutSpec
  mapped?: JournalRoleMapping[]
  createdAt?: number
}

const IMPORTED_KEY = 'citeweave.writing.journalLayouts.v1'
const SELECTED_KEY = 'citeweave.writing.exportLayout.v1'

export const BUILTIN_JOURNAL_LAYOUTS: JournalLayoutEntry[] = [
  {
    id: 'builtin-cn-journal',
    name: '中文期刊通用',
    description: 'A4 单栏 · 宋体/黑体 · 正文五号 1.5 倍行距 · 首行缩进 2 字符',
    source: 'builtin',
    spec: {
      page: {
        widthTwips: 11906,
        heightTwips: 16838,
        marginTopTwips: 1440,
        marginBottomTwips: 1440,
        marginLeftTwips: 1701,
        marginRightTwips: 1701,
        headerTwips: 851,
        footerTwips: 992,
        columns: 1,
        columnSpaceTwips: 425,
        lineNumbers: false
      },
      styles: {
        title: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 22,
          bold: true,
          align: 'center',
          spaceBeforePt: 0,
          spaceAfterPt: 12,
          lineSpacing: 1.4
        },
        authors: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          align: 'center',
          spaceAfterPt: 4,
          lineSpacing: 1.3
        },
        affiliation: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          align: 'center',
          spaceAfterPt: 14,
          lineSpacing: 1.3
        },
        abstract: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10.5,
          align: 'justify',
          lineSpacing: 1.4,
          spaceAfterPt: 4
        },
        keywords: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10.5,
          lineSpacing: 1.4,
          spaceAfterPt: 14
        },
        heading1: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 14,
          bold: true,
          spaceBeforePt: 12,
          spaceAfterPt: 6,
          lineSpacing: 1.4,
          keepNext: true
        },
        heading2: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 12,
          bold: true,
          spaceBeforePt: 10,
          spaceAfterPt: 4,
          lineSpacing: 1.4,
          keepNext: true
        },
        heading3: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10.5,
          bold: true,
          spaceBeforePt: 8,
          spaceAfterPt: 3,
          lineSpacing: 1.4,
          keepNext: true
        },
        heading4: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10.5,
          bold: true,
          spaceBeforePt: 6,
          spaceAfterPt: 2,
          lineSpacing: 1.4,
          keepNext: true
        },
        body: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10.5,
          align: 'justify',
          lineSpacing: 1.5,
          firstLineIndentChars: 2
        },
        reference: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          lineSpacing: 1.3,
          leftIndentChars: 2,
          hangingIndentChars: 2,
          spaceAfterPt: 2
        },
        referencesHeading: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 12,
          bold: true,
          spaceBeforePt: 18,
          spaceAfterPt: 6,
          lineSpacing: 1.4,
          keepNext: true
        },
        quote: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '楷体',
          sizePt: 10.5,
          italic: false,
          color: '444444',
          leftIndentChars: 2,
          lineSpacing: 1.4
        },
        caption: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          align: 'center',
          lineSpacing: 1.3
        }
      }
    }
  },
  {
    id: 'builtin-en-manuscript',
    name: '英文单栏投稿（双倍行距 + 行号）',
    description: 'A4 单栏 · Times New Roman 12pt · 双倍行距 · 连续行号',
    source: 'builtin',
    spec: {
      page: {
        widthTwips: 11906,
        heightTwips: 16838,
        marginTopTwips: 1440,
        marginBottomTwips: 1440,
        marginLeftTwips: 1440,
        marginRightTwips: 1440,
        headerTwips: 720,
        footerTwips: 720,
        columns: 1,
        columnSpaceTwips: 720,
        lineNumbers: true
      },
      styles: {
        title: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 14,
          bold: true,
          align: 'center',
          spaceBeforePt: 0,
          spaceAfterPt: 12,
          lineSpacing: 2
        },
        authors: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          align: 'center',
          spaceAfterPt: 4,
          lineSpacing: 2
        },
        affiliation: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10,
          align: 'center',
          italic: true,
          spaceAfterPt: 12,
          lineSpacing: 2
        },
        abstract: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          align: 'justify',
          lineSpacing: 2,
          leftIndentChars: 0.5,
          rightIndentChars: 0.5,
          spaceAfterPt: 6
        },
        keywords: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          lineSpacing: 2,
          spaceAfterPt: 12
        },
        heading1: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 12,
          bold: true,
          spaceBeforePt: 18,
          spaceAfterPt: 6,
          lineSpacing: 2,
          keepNext: true
        },
        heading2: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 12,
          bold: true,
          italic: true,
          spaceBeforePt: 12,
          spaceAfterPt: 6,
          lineSpacing: 2,
          keepNext: true
        },
        heading3: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          italic: true,
          spaceBeforePt: 12,
          spaceAfterPt: 4,
          lineSpacing: 2,
          keepNext: true
        },
        heading4: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          italic: true,
          spaceBeforePt: 6,
          spaceAfterPt: 3,
          lineSpacing: 2,
          keepNext: true
        },
        body: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          align: 'left',
          lineSpacing: 2,
          firstLineIndentChars: 0.5,
          spaceAfterPt: 0
        },
        reference: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          lineSpacing: 2,
          leftIndentChars: 0.5,
          hangingIndentChars: 0.5,
          spaceAfterPt: 0
        },
        referencesHeading: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 12,
          bold: true,
          spaceBeforePt: 18,
          spaceAfterPt: 6,
          lineSpacing: 2,
          keepNext: true
        },
        quote: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 12,
          italic: true,
          leftIndentChars: 1.5,
          lineSpacing: 2
        },
        caption: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 11,
          align: 'center',
          lineSpacing: 2
        }
      }
    }
  },
  {
    id: 'builtin-two-column',
    name: '双栏会议（通用）',
    description: 'A4 双栏 · Times New Roman 10pt · 标题区通栏 · 正文两端对齐',
    source: 'builtin',
    spec: {
      page: {
        widthTwips: 11906,
        heightTwips: 16838,
        marginTopTwips: 1080,
        marginBottomTwips: 1080,
        marginLeftTwips: 900,
        marginRightTwips: 900,
        headerTwips: 540,
        footerTwips: 540,
        columns: 2,
        columnSpaceTwips: 360,
        lineNumbers: false
      },
      styles: {
        title: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '黑体',
          sizePt: 20,
          bold: true,
          align: 'center',
          spaceBeforePt: 0,
          spaceAfterPt: 8,
          lineSpacing: 1.15
        },
        authors: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 11,
          align: 'center',
          spaceAfterPt: 4,
          lineSpacing: 1.15
        },
        affiliation: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          align: 'center',
          spaceAfterPt: 10,
          lineSpacing: 1.15
        },
        abstract: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          bold: true,
          align: 'justify',
          lineSpacing: 1.1,
          leftIndentChars: 0.3,
          rightIndentChars: 0.3,
          spaceAfterPt: 4
        },
        keywords: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          bold: true,
          lineSpacing: 1.1,
          spaceAfterPt: 10
        },
        heading1: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10,
          bold: true,
          align: 'center',
          spaceBeforePt: 10,
          spaceAfterPt: 4,
          lineSpacing: 1.1,
          keepNext: true
        },
        heading2: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10,
          italic: true,
          spaceBeforePt: 8,
          spaceAfterPt: 3,
          lineSpacing: 1.1,
          keepNext: true
        },
        heading3: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10,
          bold: true,
          italic: true,
          spaceBeforePt: 6,
          spaceAfterPt: 2,
          lineSpacing: 1.1,
          keepNext: true
        },
        heading4: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10,
          italic: true,
          spaceBeforePt: 4,
          spaceAfterPt: 2,
          lineSpacing: 1.1,
          keepNext: true
        },
        body: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 10,
          align: 'justify',
          lineSpacing: 1.1,
          firstLineIndentChars: 0.2
        },
        reference: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 8,
          lineSpacing: 1.05,
          leftIndentChars: 1.5,
          hangingIndentChars: 1.5,
          spaceAfterPt: 1
        },
        referencesHeading: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          bold: true,
          spaceBeforePt: 10,
          spaceAfterPt: 4,
          lineSpacing: 1.1,
          keepNext: true
        },
        quote: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 9,
          italic: true,
          leftIndentChars: 1.5,
          lineSpacing: 1.1
        },
        caption: {
          fontAscii: 'Times New Roman',
          fontEastAsia: '宋体',
          sizePt: 8,
          align: 'center',
          lineSpacing: 1.05
        }
      }
    }
  }
]

function readImported(): JournalLayoutEntry[] {
  try {
    const raw = localStorage.getItem(IMPORTED_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    const list: JournalLayoutEntry[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue
      const id = typeof item.id === 'string' ? item.id : ''
      const name = typeof item.name === 'string' ? item.name : ''
      if (!id || !name) continue
      list.push({
        id,
        name: name.slice(0, 80),
        description: typeof item.description === 'string' ? item.description.slice(0, 200) : '',
        source: item.source === 'custom' ? 'custom' : 'docx',
        spec: normalizeLayoutSpec(item.spec),
        mapped: Array.isArray(item.mapped)
          ? item.mapped.filter(
              (entry: unknown): entry is JournalRoleMapping =>
                Boolean(entry) &&
                typeof entry === 'object' &&
                typeof (entry as JournalRoleMapping).role === 'string' &&
                typeof (entry as JournalRoleMapping).styleId === 'string' &&
                typeof (entry as JournalRoleMapping).styleName === 'string'
            )
          : [],
        createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now()
      })
    }
    return list
  } catch {
    return []
  }
}

function writeImported(list: JournalLayoutEntry[]): void {
  try {
    localStorage.setItem(IMPORTED_KEY, JSON.stringify(list))
  } catch {
    /* 本地存储不可用时仅在本次会话可用 */
  }
}

export function listImportedJournalLayouts(): JournalLayoutEntry[] {
  return readImported()
}

export function listJournalLayouts(): JournalLayoutEntry[] {
  return [...BUILTIN_JOURNAL_LAYOUTS, ...readImported()]
}

export function getJournalLayoutById(id: string): JournalLayoutEntry | null {
  if (!id) return null
  return listJournalLayouts().find((item) => item.id === id) ?? null
}

export function getSelectedJournalLayoutId(): string {
  try {
    return localStorage.getItem(SELECTED_KEY) || ''
  } catch {
    return ''
  }
}

export function setSelectedJournalLayoutId(id: string): void {
  try {
    if (id) localStorage.setItem(SELECTED_KEY, id)
    else localStorage.removeItem(SELECTED_KEY)
  } catch {
    /* 忽略存储失败 */
  }
}

/** 当前选用的排版模板；未选或模板已被删除时返回 null（默认通用版式）。 */
export function getSelectedJournalLayout(): JournalLayoutEntry | null {
  return getJournalLayoutById(getSelectedJournalLayoutId())
}

export function pageSummary(spec: JournalLayoutSpec): string {
  const page = spec.page
  const a4 = Math.abs(page.widthTwips - 11906) <= 120 && Math.abs(page.heightTwips - 16838) <= 120
  const letter = Math.abs(page.widthTwips - 12240) <= 120 && Math.abs(page.heightTwips - 15840) <= 120
  const paper = a4 ? 'A4' : letter ? 'Letter' : `${Math.round((page.widthTwips / 1440) * 25.4)}×${Math.round((page.heightTwips / 1440) * 25.4)}mm`
  const parts = [paper, page.columns > 1 ? `${page.columns} 栏` : '单栏']
  if (page.lineNumbers) parts.push('带行号')
  return parts.join(' · ')
}

export function mappingSummary(mapped?: JournalRoleMapping[]): string[] {
  if (!mapped || mapped.length === 0) return []
  const ordered = [...mapped].sort(
    (a, b) => JOURNAL_ROLE_ORDER.indexOf(a.role) - JOURNAL_ROLE_ORDER.indexOf(b.role)
  )
  return ordered.map((item) => `${JOURNAL_ROLE_LABELS[item.role]} ← ${item.styleName || item.styleId}`)
}

export type ImportJournalTemplateOutcome = {
  canceled?: boolean
  entry?: JournalLayoutEntry
  error?: string
}

/** 弹出文件选择框导入期刊/会议 Word 模板，解析并保存到本地模板库。 */
export async function importJournalDocxTemplate(): Promise<ImportJournalTemplateOutcome> {
  if (!window.api?.writingImportLayoutTemplate) {
    return { error: '当前版本不支持导入模板' }
  }
  let result
  try {
    result = await window.api.writingImportLayoutTemplate()
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  }
  if (result?.canceled) return { canceled: true }
  if (result?.error || !result?.spec) return { error: result?.error || '模板解析失败' }
  const baseName = (result.fileName || '期刊模板').replace(/\.docx$/i, '').trim() || '期刊模板'
  const mapped = result.mapped || []
  const entry: JournalLayoutEntry = {
    id: `docx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: baseName.slice(0, 60),
    description: `${pageSummary(result.spec)} · 识别 ${mapped.length} 项结构样式`,
    source: 'docx',
    spec: result.spec,
    mapped,
    createdAt: Date.now()
  }
  const next = [entry, ...readImported().filter((item) => item.id !== entry.id)]
  writeImported(next)
  setSelectedJournalLayoutId(entry.id)
  return { entry }
}

/** 把当前排版调整保存为可复用的「我的模板」。 */
export function saveCustomJournalLayout(name: string, spec: JournalLayoutSpec): JournalLayoutEntry {
  const entry: JournalLayoutEntry = {
    id: `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: (name || '自定义排版').trim().slice(0, 60) || '自定义排版',
    description: pageSummary(spec),
    source: 'custom',
    spec: normalizeLayoutSpec(spec),
    mapped: [],
    createdAt: Date.now()
  }
  writeImported([entry, ...readImported().filter((item) => item.id !== entry.id)])
  setSelectedJournalLayoutId(entry.id)
  return entry
}

export function removeImportedJournalLayout(id: string): void {
  const next = readImported().filter((item) => item.id !== id)
  writeImported(next)
  if (getSelectedJournalLayoutId() === id) setSelectedJournalLayoutId('')
}
