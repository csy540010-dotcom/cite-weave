/**
 * 文献库列表栏目定义与本地偏好（列顺序 + 显示/隐藏）。
 *
 * 顺序与显示状态都持久化到 localStorage，字段设置面板拖拽排序、复选框显隐
 * 与表头/行渲染共用同一份配置，避免各写一份列表造成错位。
 */

export type LibraryColumnKey =
  | 'type'
  | 'title'
  | 'authors'
  | 'year'
  | 'journal'
  | 'if'
  | 'citations'
  | 'reading'
  | 'date'
  | 'favorite'

export type LibraryColumnDef = {
  key: LibraryColumnKey
  label: string
  /** 网格列宽：弹性列 minmax 最小值为 0，侧栏伸缩时列表不撑出横向滚动条。 */
  width: string
}

export const LIBRARY_COLUMN_DEFS: LibraryColumnDef[] = [
  { key: 'type', label: '类型图标', width: '46px' },
  { key: 'title', label: '标题', width: 'minmax(0, 1fr)' },
  { key: 'authors', label: '作者', width: 'minmax(0, 0.7fr)' },
  { key: 'year', label: '年份', width: '60px' },
  { key: 'journal', label: '期刊 / 出版物', width: 'minmax(0, 0.8fr)' },
  { key: 'if', label: 'IF（影响因子）', width: '66px' },
  { key: 'citations', label: '引用次数', width: '92px' },
  { key: 'reading', label: '阅读时间', width: '82px' },
  { key: 'date', label: '添加日期', width: '88px' },
  { key: 'favorite', label: '收藏', width: '34px' }
]

export const LIBRARY_COLUMN_KEYS: LibraryColumnKey[] = LIBRARY_COLUMN_DEFS.map((def) => def.key)

export const LIBRARY_COLUMN_DEF_MAP = Object.fromEntries(
  LIBRARY_COLUMN_DEFS.map((def) => [def.key, def])
) as Record<LibraryColumnKey, LibraryColumnDef>

export const COLUMNS_PREF_STORAGE_KEY = 'citeweave-library-columns'

export type LibraryColumnsPrefs = {
  order: LibraryColumnKey[]
  hidden: Partial<Record<LibraryColumnKey, boolean>>
}

export function defaultLibraryColumnsPrefs(): LibraryColumnsPrefs {
  return { order: [...LIBRARY_COLUMN_KEYS], hidden: {} }
}

function isColumnKey(value: unknown): value is LibraryColumnKey {
  return typeof value === 'string' && (LIBRARY_COLUMN_KEYS as string[]).includes(value)
}

/** 读取偏好并做容错：未知/重复列丢弃，缺失的新列按默认顺序补到末尾。 */
export function readLibraryColumnsPrefs(): LibraryColumnsPrefs {
  try {
    const raw = localStorage.getItem(COLUMNS_PREF_STORAGE_KEY)
    if (!raw) return defaultLibraryColumnsPrefs()
    const parsed = JSON.parse(raw) as { order?: unknown; hidden?: unknown } | null
    if (!parsed || typeof parsed !== 'object') return defaultLibraryColumnsPrefs()

    const order: LibraryColumnKey[] = []
    if (Array.isArray(parsed.order)) {
      for (const key of parsed.order) {
        if (isColumnKey(key) && !order.includes(key)) order.push(key)
      }
    }
    for (const key of LIBRARY_COLUMN_KEYS) {
      if (!order.includes(key)) order.push(key)
    }

    const hidden: Partial<Record<LibraryColumnKey, boolean>> = {}
    if (parsed.hidden && typeof parsed.hidden === 'object') {
      for (const key of LIBRARY_COLUMN_KEYS) {
        if ((parsed.hidden as Record<string, unknown>)[key] === true) hidden[key] = true
      }
    }
    return { order, hidden }
  } catch {
    return defaultLibraryColumnsPrefs()
  }
}

export function writeLibraryColumnsPrefs(prefs: LibraryColumnsPrefs): void {
  try {
    localStorage.setItem(COLUMNS_PREF_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // 本地存储不可用时仅影响持久化，不影响当前会话显示。
  }
}

/** 单元格/表头类名：引用次数与收藏沿用既有短类名。 */
export function columnCellClass(key: LibraryColumnKey): string {
  if (key === 'citations') return 'lib-col-cite'
  if (key === 'favorite') return 'lib-col-fav'
  return `lib-col-${key}`
}
