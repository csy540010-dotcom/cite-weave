/** 从 Zotero 本地库读取的条目（只读，不修改 Zotero 数据）。 */
export type ZoteroImportedNote = {
  /** Zotero 笔记条目 key（用于去重与稳定识别）。 */
  key?: string
  title: string
  /** 原始 HTML（保留段落、列表等结构）。 */
  html: string
  /** 清洗后的纯文本，直接迁移到 Cite Weave 阅读器笔记。 */
  text: string
  dateAdded?: string
  dateModified?: string
}

/** 从 Zotero 本地库读取的 PDF 注释（高亮 / 便签 / 图片 / 手写 / 下划线 / 文本）。 */
export type ZoteroImportedAnnotation = {
  /** 注释条目 key（用于生成稳定的批注 id 与重复导入去重）。 */
  key: string
  /** 所属 PDF 附件的真实本地路径（对应 attachmentPaths 中的一项）。 */
  attachmentPath: string
  /** Zotero 注释类型：1 高亮 / 2 便签 / 3 图片 / 4 手写 / 5 下划线 / 6 文本。 */
  type: number
  text: string
  comment: string
  color: string
  /** 0 起始页码。 */
  pageIndex: number
  /** PDF 坐标（points，原点左下）矩形列表 [x1, y1, x2, y2]。 */
  rects: number[][]
  tags: string[]
  dateAdded?: string
  dateModified?: string
}

export type ZoteroImportedItem = {
  key: string
  itemType: string
  title: string
  authors: string[]
  year: string
  /** 完整期刊名（优先 publicationTitle，缺失时才回退缩写）。 */
  journal: string
  journalAbbreviation?: string
  doi: string
  isbn: string
  issn: string
  abstract: string
  volume: string
  issue: string
  pages: string
  publisher: string
  url?: string
  language?: string
  tags: string[]
  collections: string[]
  /** Zotero 中可读到的 PDF 附件绝对路径（本地存储文件与链接文件都包含）。 */
  attachmentPaths: string[]
  /** 子笔记，HTML 原文与纯文本都保留。 */
  notes: ZoteroImportedNote[]
  /** 该条目 PDF 附件上的注释（Zotero 阅读器中的高亮、下划线、便签、文本等）。 */
  annotations?: ZoteroImportedAnnotation[]
  dateAdded?: string
}

export type ZoteroImportResult = {
  ok: boolean
  items: ZoteroImportedItem[]
  databasePath: string
  error?: string
}

/** 自动定位结果：path 为最佳候选，candidates 为全部识别到的 Zotero 库。 */
export type ZoteroFindResult = {
  ok: boolean
  path: string
  candidates?: string[]
  /** 定位依据：偏好设置 / 默认目录 / 磁盘扫描等。 */
  source?: string
}
