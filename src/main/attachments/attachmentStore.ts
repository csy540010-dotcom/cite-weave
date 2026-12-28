/**
 * 附件本地持久化（仅主进程）。
 *
 * - 文献库附件落到 userData/attachments/<recordId>/<sha256前8位>-<安全文件名>
 * - 文章库附件（记录 ID 以 clip-/cliplib- 开头：剪藏草稿、网页/小红书/视频笔记、导入文章等）
 *   落到独立的 userData/article-attachments/<recordId>/，与文献库附件目录彻底分开；
 *   旧版本存在共享目录里的文章附件仍可通过路径映射读取 / 删除 / 打开。
 * - 渲染层只保存相对路径与哈希，不保存 File 对象
 * - 删除记录与删除实际文件是两个独立操作，由调用方显式决定
 */
import { app } from 'electron'
import { createHash } from 'crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync
} from 'fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'path'
import { getKnownUserDataRoots } from '../userDataLocation'

export type AttachmentRef = {
  id: string
  fileName: string
  path: string
  sha256: string
  size: number
  addedAt: number
}

export type SaveAttachmentResult = AttachmentRef & { duplicate: boolean }

function attachmentRoot(): string {
  return join(app.getPath('userData'), 'attachments')
}

/** 文章库附件独立目录：与文献库的 attachments 平级、互不混放。 */
function articleAttachmentRoot(): string {
  return join(app.getPath('userData'), 'article-attachments')
}

/** 记录 ID 是否属于文章库：剪藏草稿 clip-*、文章库条目 cliplib-*。 */
export function isArticleRecordId(recordId: string): boolean {
  return /^(cliplib-|clip-)/.test(recordId)
}

function isArticleDirName(name: string): boolean {
  return isArticleRecordId(name)
}

/**
 * 校验附件路径位于附件目录内，并返回当前用户数据目录下的实际路径。
 * 用户数据目录迁移后，文献库 / 收件箱里存的旧绝对路径（历史目录）会被映射到新目录，
 * 保证迁移后仍能识别附件而不报错。
 */
function resolveInsideRoot(value: string): string | null {
  const currentRefRoot = resolve(attachmentRoot())
  const currentArticleRoot = resolve(articleAttachmentRoot())
  const candidate = resolve(value)
  const roots: Array<{ root: string; article: boolean }> = [
    { root: currentRefRoot, article: false },
    { root: currentArticleRoot, article: true }
  ]
  for (const base of getKnownUserDataRoots()) {
    roots.push({ root: resolve(join(base, 'attachments')), article: false })
    roots.push({ root: resolve(join(base, 'article-attachments')), article: true })
  }
  for (const { root, article } of roots) {
    if (resolve(candidate).toLowerCase() === root.toLowerCase()) continue
    const rel = relative(root, candidate)
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue
    if (resolve(root, rel).toLowerCase() !== candidate.toLowerCase()) continue
    const top = rel.split(/[\\/]/)[0] ?? ''
    if (isArticleDirName(top)) {
      // 文章库附件统一映射到独立的 article-attachments；旧版共享目录或历史数据目录里的
      // 旧文章附件若还没在新目录里，就继续沿用原文件，保证旧剪藏图片仍能显示。
      const mapped = resolve(currentArticleRoot, rel)
      if (existsSync(mapped)) return mapped
      if (article) return mapped
      return resolve(root, rel)
    }
    return resolve(currentRefRoot, rel)
  }
  return null
}

function safeFileName(name: string): string {
  const cleaned = basename(name || 'document.pdf')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
  if (cleaned.length > 120 && /\.pdf$/i.test(cleaned)) return cleaned.slice(0, 116) + '.pdf'
  if (cleaned.length > 120) return cleaned.slice(0, 120)
  return cleaned || 'document.pdf'
}

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex')
}

/** 保存附件字节；同记录内哈希相同则复用已有文件，不重复落盘。 */
export function saveAttachment(
  recordId: string,
  fileName: string,
  bytes: Uint8Array
): SaveAttachmentResult {
  const sha256 = sha256Bytes(bytes)
  const root = isArticleRecordId(recordId) ? articleAttachmentRoot() : attachmentRoot()
  const dir = join(root, recordId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80))
  mkdirSync(dir, { recursive: true })
  const path = join(dir, `${sha256.slice(0, 8)}-${safeFileName(fileName)}`)
  const duplicate = existsSync(path)
  if (!duplicate) writeFileSync(path, Buffer.from(bytes))
  return {
    id: `${recordId}-${sha256.slice(0, 12)}`,
    fileName: safeFileName(fileName),
    path,
    sha256,
    size: bytes.length,
    addedAt: Date.now(),
    duplicate
  }
}

/** 读取附件字节，只允许读取附件目录内的文件。 */
export function readAttachment(path: string): Uint8Array {
  const safe = resolveInsideRoot(path)
  if (!safe || !existsSync(safe)) throw new Error('附件文件不存在或路径不在附件目录中。')
  return new Uint8Array(readFileSync(safe))
}

/** 删除实际附件文件（不修改任何文献记录）。 */
export function deleteAttachments(paths: string[]): number {
  let removed = 0
  for (const path of paths) {
    const safe = resolveInsideRoot(path)
    if (!safe || !existsSync(safe)) continue
    try {
      unlinkSync(safe)
      removed += 1
      const dir = dirname(safe)
      try { rmdirIfEmpty(dir) } catch { /* 目录非空时保留 */ }
    } catch {
      // 删除失败不影响其他附件，也不影响记录删除。
    }
  }
  return removed
}

function rmdirIfEmpty(dir: string): void {
  if (readdirSync(dir).length === 0) rmdirSync(dir)
}

/** 供 IPC 层判断路径是否可被读取/删除。 */
export function isAttachmentPath(path: string): boolean {
  return resolveInsideRoot(path) !== null
}

/** 解析附件在当前用户数据目录下的实际路径（用于系统默认程序打开非 PDF 附件，如网页截图）。 */
export function resolveAttachmentPath(path: string): string | null {
  const resolved = resolveInsideRoot(path)
  if (!resolved || !existsSync(resolved)) return null
  return resolved
}

