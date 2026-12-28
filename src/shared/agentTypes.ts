/**
 * 本地文献库对外智能体（CLI / MCP）桥接类型（主进程 / 预加载 / 渲染层共用）。
 */

export type AgentAttachment = {
  id: string
  fileName: string
  path: string
  kind?: 'pdf' | 'translation' | 'screenshot'
  size?: number
}

export type AgentRecord = {
  id: string
  title: string
  authors: string[]
  year: string
  venue: string
  doi: string
  itemType: string
  abstract?: string
  keywords?: string[]
  tags?: string[]
  volume?: string
  issue?: string
  pages?: string
  publisher?: string
  isbn?: string
  issn?: string
  url?: string
  language?: string
  createdAt?: number
  attachments: AgentAttachment[]
}

export type AgentOwnNote = {
  id: string
  title: string
  content: string
  tags: string[]
  updatedAt: number
}

export type AgentReaderNote = {
  id: string
  docKey: string
  page: number
  text: string
  quote?: string
  parentId?: string | null
  source?: 'ai'
  updatedAt: number
}

export type AgentSnapshot = {
  records: AgentRecord[]
  ownNotes: AgentOwnNote[]
  readerNotes: AgentReaderNote[]
  updatedAt: number
}

export type AgentSettings = {
  /** 允许外部智能体（CLI / MCP）访问本地文献库。 */
  enabled: boolean
  /** 允许外部智能体写回笔记（关闭后仅可读取）。 */
  writesEnabled: boolean
}

export type AgentRecordSummary = {
  id: string
  title: string
  authors: string[]
  year: string
  venue: string
  doi: string
  itemType: string
  attachmentCount: number
  hasPdf: boolean
  matchedNotes?: Array<{ type: 'own' | 'reader'; id: string; title?: string; page?: number; excerpt: string }>
}

export type AgentSetupInfo = {
  settings: AgentSettings
  counts: { records: number; ownNotes: number; readerNotes: number }
  updatedAt: number
  connectorPort: number
  connectorFile: string
  cliPath: string
  mcpPath: string
  /** 可直接粘贴进 Claude Code / Codex 等客户端的 MCP 配置（JSON 字符串）。 */
  mcpConfigJson: string
  /** 一行命令示例（Claude Code CLI）。 */
  mcpAddCommand: string
}

export type AgentActionRequest = {
  id: string
  action: string
  payload: Record<string, unknown>
}

export type AgentActionResponse = {
  id: string
  ok: boolean
  result?: unknown
  error?: string
}

export type AgentWriteNoteInput = {
  type?: 'own' | 'reader'
  title?: string
  content: string
  tags?: string[] | string
  recordId?: string
  docKey?: string
  page?: number
  quote?: string
  parentId?: string
}
