/** 专业术语集：用户在阅读 / 翻译时收藏的「原文术语 → 规范译名」。 */
export type TermEntry = {
  id: string
  /** 原文术语（如 transformer / attention mechanism）。 */
  source: string
  /** 规范译名（如 变换器 / 注意力机制）。 */
  target: string
  /** 可选备注（所属学科、出处等）。 */
  note?: string
  createdAt: number
  updatedAt: number
}

/**
 * 术语集使用方式（术语面板里的三个按钮）：
 * - term-only：术语版 —— 只显示套用术语表后的翻译；
 * - compare：对照版 —— 同时显示术语译文与非术语的普通译文；
 * - collect-only：仅收藏 —— 只收藏术语，翻译仍使用原来的译文。
 */
export type TerminologyMode = 'term-only' | 'compare' | 'collect-only'

export type TerminologyModeOption = {
  id: TerminologyMode
  /** 面板按钮名称。 */
  label: string
  /** 按钮悬停 / 辅助说明。 */
  hint: string
  /** 面板顶部状态说明。 */
  summary: string
}

export const TERMINOLOGY_MODE_OPTIONS: TerminologyModeOption[] = [
  {
    id: 'term-only',
    label: '术语版',
    hint: '只显示套用术语表后的译文',
    summary: '术语版：划词与全文翻译只显示套用术语表后的结果，术语统一用规范译名。'
  },
  {
    id: 'compare',
    label: '对照版',
    hint: '术语译文和普通译文同时显示',
    summary: '对照版：划词翻译同时显示术语译文和普通译文；全文译文的术语后附原文术语。'
  },
  {
    id: 'collect-only',
    label: '仅收藏',
    hint: '只收藏术语，翻译照旧',
    summary: '仅收藏：术语只保存在本地，划词与全文翻译仍使用原来的译文。'
  }
]

export function isTerminologyMode(value: unknown): value is TerminologyMode {
  return value === 'term-only' || value === 'compare' || value === 'collect-only'
}

export function terminologyModeOption(mode: TerminologyMode): TerminologyModeOption {
  return TERMINOLOGY_MODE_OPTIONS.find((option) => option.id === mode) ?? TERMINOLOGY_MODE_OPTIONS[1]
}

/** 术语集在翻译链路中的生效状态与缓存签名。 */
export type TerminologyStatus = {
  /** 插件与「术语集使用方式」共同决定：当前术语表是否会参与翻译。 */
  enabled: boolean
  /** 内置插件 builtin.terminology 是否开启（关闭时仅收藏状态也不可用）。 */
  pluginEnabled: boolean
  /** 术语集使用方式（三个按钮之一）。 */
  mode: TerminologyMode
  /** 译文里的术语后是否附原文术语，例如「变换器（transformer）」；仅术语对照模式为 true。 */
  annotate: boolean
  /** 术语表内容 + 生效设置的摘要；变化后旧译文缓存会自动失效。 */
  signature: string
  count: number
}

export type TerminologySaveResult = {
  ok: boolean
  terms: TermEntry[]
  error?: string
}
