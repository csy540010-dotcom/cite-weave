/** 导出中心：渲染层生成题录文件内容，主进程负责选择位置与复制附件。 */

export type ExportFormat = 'bibtex' | 'ris' | 'enw' | 'csl-json' | 'markdown' | 'csv'

export type ExportMode = 'metadata' | 'with-attachments'

export type ExportAttachmentPayload = {
  /** 附件归属分组（通常是「序号-文献标题」），主进程会在导出目录「附件」下创建同名子文件夹。 */
  folder: string
  fileName: string
  /** 必须是应用附件目录内的文件路径。 */
  path: string
}

export type ExportRunRequest = {
  format: ExportFormat
  mode: ExportMode
  /** 已生成好的题录文件文本。 */
  content: string
  /** 建议的题录文件名（含扩展名），主进程会做安全化处理。 */
  fileName: string
  /** 保存对话框里的文件类型名称。 */
  filterName: string
  recordCount: number
  /** 仅「文件和附件」模式使用。 */
  attachments: ExportAttachmentPayload[]
  /** 写入 UTF-8 BOM（CSV 便于 Excel 正确识别中文）。 */
  bom?: boolean
}

export type ExportRunResult = {
  canceled?: boolean
  /** 题录文件或导出目录的完整路径。 */
  path: string
  /** 'file'：只导出了题录文件；'folder'：导出为文件夹（含附件）。 */
  kind: 'file' | 'folder'
  recordCount: number
  attachmentCount: number
  skippedAttachments: number
  error?: string
}
