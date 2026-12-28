/**
 * 外部智能体访问桥：允许主进程向渲染层发起数据修改请求（例如写笔记），
 * 并等待渲染层的处理结果。文献库与笔记本体都在渲染层 localStorage，
 * 因此写操作必须回到渲染层执行，界面才会实时刷新。
 */
import { BrowserWindow, ipcMain } from 'electron'
import type { AgentActionResponse } from '../../shared/agentTypes'

type Pending = {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

const pending = new Map<string, Pending>()
let sequence = 0

export function requestRendererAction(
  action: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 12000
): Promise<unknown> {
  const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed())
  if (!win) return Promise.reject(new Error('CiteWeave 窗口未打开，无法写入笔记。'))
  const id = `act-${Date.now().toString(36)}-${(sequence += 1)}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('CiteWeave 界面未响应写入请求（超时）。'))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    win.webContents.send('agent:action-request', { id, action, payload })
  })
}

export function registerAgentBridgeHandlers(): void {
  ipcMain.on('agent:action-response', (_event, raw: AgentActionResponse) => {
    const id = String(raw?.id ?? '')
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    clearTimeout(entry.timer)
    if (raw.ok) entry.resolve(raw.result)
    else entry.reject(new Error(raw.error || '操作失败'))
  })
}
