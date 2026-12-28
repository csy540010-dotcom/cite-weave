/**
 * 导出中心（主进程）：
 * - 题录内容由渲染层按所选格式生成，这里负责弹保存/选择文件夹对话框并落盘；
 * - 「仅导出文件」：保存对话框选择一个题录文件（.bib/.ris/.enw/.json/.md/.csv）；
 * - 「导出文件和附件」：选择导出位置 → 新建「CiteWeave-导出-时间戳」文件夹，
 *   写入题录文件，并把 PDF/文章图片按「附件/<序号-标题>/<文件名>」复制进去；
 * - 附件只允许复制应用附件目录内的文件，路径越界或文件缺失会跳过并计数。
 */
import { BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import type {
  ExportAttachmentPayload,
  ExportRunRequest,
  ExportRunResult
} from '../../shared/exportTypes'
import { isAttachmentPath } from '../attachments/attachmentStore'

function safeSegment(raw: string, fallback: string, maxLength = 90): string {
  const cleaned = String(raw || '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim()
  if (!cleaned) return fallback
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned
}

function safeFileName(raw: string, fallback: string): string {
  const rawName = basename(String(raw || '').replace(/\\/g, '/'))
  const ext = extname(rawName)
  const stem = safeSegment(ext ? rawName.slice(0, -ext.length) : rawName, '', 100)
  const safeExt = ext.replace(/[^a-zA-Z0-9.]/g, '').slice(0, 12)
  if (!stem) return fallback
  return `${stem}${safeExt}`
}

function timestamp(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

function uniquePath(dir: string, fileName: string): string {
  const ext = extname(fileName)
  const stem = ext ? fileName.slice(0, -ext.length) : fileName
  let candidate = join(dir, fileName)
  let index = 2
  while (existsSync(candidate)) {
    candidate = join(dir, `${stem}-${index}${ext}`)
    index += 1
  }
  return candidate
}

function uniqueDir(parent: string, name: string): string {
  let candidate = join(parent, name)
  let index = 2
  while (existsSync(candidate)) {
    candidate = join(parent, `${name}-${index}`)
    index += 1
  }
  mkdirSync(candidate, { recursive: true })
  return candidate
}

function resolveParentWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  const win = BrowserWindow.fromWebContents(event.sender)
  return win && !win.isDestroyed() ? win : null
}

function payloadText(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

export async function runExport(
  payload: Partial<ExportRunRequest>,
  win: BrowserWindow | null
): Promise<ExportRunResult> {
  const safeName = safeFileName(String(payload?.fileName || ''), 'citeweave-export.bib')
  const filterExt = extname(safeName).replace(/^\./, '') || 'txt'
  const filterName = payloadText(payload?.filterName, 60) || '导出文件'
  const content = typeof payload?.content === 'string' ? payload.content : ''
  const recordCount = Number.isFinite(Number(payload?.recordCount))
    ? Math.max(0, Math.round(Number(payload?.recordCount)))
    : 0
  const bom = payload?.bom === true ? '\uFEFF' : ''

  if (payload?.mode === 'with-attachments') {
    const picked = win
      ? await dialog.showOpenDialog(win, {
          title: '选择导出位置',
          buttonLabel: '导出到这里',
          properties: ['openDirectory', 'createDirectory']
        })
      : await dialog.showOpenDialog({
          title: '选择导出位置',
          buttonLabel: '导出到这里',
          properties: ['openDirectory', 'createDirectory']
        })
    if (picked.canceled || !picked.filePaths[0]) return { canceled: true, path: '', kind: 'folder', recordCount, attachmentCount: 0, skippedAttachments: 0 }
    const folder = uniqueDir(picked.filePaths[0], `CiteWeave-导出-${timestamp()}`)
    const filePath = join(folder, safeName)
    writeFileSync(filePath, bom + content, 'utf8')

    const attachments = Array.isArray(payload?.attachments)
      ? (payload.attachments as ExportAttachmentPayload[])
      : []
    const groupDirs = new Map<string, string>()
    let copied = 0
    let skipped = 0
    for (const item of attachments) {
      const rawPath = typeof item?.path === 'string' ? item.path : ''
      if (!rawPath || !isAttachmentPath(rawPath) || !existsSync(rawPath)) {
        skipped += 1
        continue
      }
      try {
        if (!statSync(rawPath).isFile()) {
          skipped += 1
          continue
        }
        const groupKey = payloadText(item?.folder, 120) || '未分组'
        let groupDir = groupDirs.get(groupKey)
        if (!groupDir) {
          const groupName = safeSegment(groupKey, `record-${groupDirs.size + 1}`, 80)
          groupDir = uniqueDir(join(folder, '附件'), groupName)
          groupDirs.set(groupKey, groupDir)
        }
        const targetName = safeFileName(item?.fileName || basename(rawPath), 'attachment')
        const targetPath = uniquePath(groupDir, targetName)
        copyFileSync(rawPath, targetPath)
        copied += 1
      } catch {
        skipped += 1
      }
    }
    return {
      path: folder,
      kind: 'folder',
      recordCount,
      attachmentCount: copied,
      skippedAttachments: skipped
    }
  }

  const saved = win
    ? await dialog.showSaveDialog(win, {
        title: '导出题录文件',
        defaultPath: safeName,
        buttonLabel: '导出',
        filters: [{ name: filterName, extensions: [filterExt] }]
      })
    : await dialog.showSaveDialog({
        title: '导出题录文件',
        defaultPath: safeName,
        buttonLabel: '导出',
        filters: [{ name: filterName, extensions: [filterExt] }]
      })
  if (saved.canceled || !saved.filePath) return { canceled: true, path: '', kind: 'file', recordCount, attachmentCount: 0, skippedAttachments: 0 }
  let filePath = saved.filePath
  if (!extname(filePath)) filePath = `${filePath}.${filterExt}`
  writeFileSync(filePath, bom + content, 'utf8')
  return {
    path: filePath,
    kind: 'file',
    recordCount,
    attachmentCount: 0,
    skippedAttachments: 0
  }
}

export function registerExportHandlers(): void {
  ipcMain.handle('export:run', (event, payload: unknown) => {
    const input = payload && typeof payload === 'object' ? (payload as Partial<ExportRunRequest>) : {}
    return runExport(input, resolveParentWindow(event))
  })
  ipcMain.handle('export:reveal', async (_event, target: unknown) => {
    const value = typeof target === 'string' ? target.trim() : ''
    if (!value || !existsSync(value)) return { ok: false, error: '导出位置不存在' }
    try {
      if (statSync(value).isDirectory()) {
        const error = await shell.openPath(value)
        return error ? { ok: false, error } : { ok: true }
      }
      shell.showItemInFolder(value)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}
