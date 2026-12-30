/** 「随记」共享类型：主进程小窗、主界面与阅读器侧栏共用。 */
export type QuickNoteTargetKind = 'standalone' | 'library' | 'article'

export type QuickNoteTarget = {
  kind: QuickNoteTargetKind
  /** 文献库 / 文章库记录 id。 */
  recordId?: string
  /** 阅读器使用的文档键（recordId:attachmentId 或 clip:<id>）。 */
  docKey?: string
  /** 记录标题（冗余保存，记录被删后仍能看出这条随记原属哪篇）。 */
  title?: string
  /** 阅读器页码（可选）。 */
  page?: number
}

/** 打开随记浮框时携带的上下文（来自阅读器 / 快捷键）。 */
export type QuickNoteContext = QuickNoteTarget & {
  /** 划词预填文本（可选）。 */
  text?: string
}
