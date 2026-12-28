/**
 * 文档插入队列（主进程）。
 *
 * 应用侧把选中的引用放进队列，Word / WPS 内的宏（CiteWeave_InsertCitation）
 * 按顺序取出并写到光标处。单独成模块，避免连接器服务与应用服务互相引用。
 */

export type QueuedCitation = {
  id: string
  label: string
  text: string
  superscript: boolean
  /** 域代码里保存的 CSL-JSON 条目。 */
  items: unknown[]
}

const insertQueue: QueuedCitation[] = []

/** 加入队列，返回队列长度。 */
export function enqueueCitation(entry: QueuedCitation): number {
  insertQueue.push(entry)
  return insertQueue.length
}

/** 取出队首。 */
export function dequeueCitation(): QueuedCitation | undefined {
  return insertQueue.shift()
}

/** 队列长度。 */
export function queueLength(): number {
  return insertQueue.length
}

/** 当前队列快照。 */
export function listQueuedCitations(): QueuedCitation[] {
  return [...insertQueue]
}

/** 清空队列。 */
export function clearQueue(): void {
  insertQueue.length = 0
}
