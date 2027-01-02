/**
 * 文献库快照（供 AI 面板在阅读器 / 文章编辑页等非工作区场景读取全部文献）：
 * 由 App 在文献库记录变化时写入；AI 面板优先使用传入的 libraryItems，没有时读这份快照。
 */
import type { AgentLibraryItem } from './agentTools'

let snapshot: AgentLibraryItem[] = []

export function setLibrarySnapshot(items: AgentLibraryItem[]): void {
  snapshot = Array.isArray(items) ? items : []
}

export function getLibrarySnapshot(): AgentLibraryItem[] {
  return snapshot
}
