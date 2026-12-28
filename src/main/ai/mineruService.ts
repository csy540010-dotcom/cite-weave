/**
 * MinerU 解析的主进程封装：
 * - 以 PDF 内容 SHA-256 作为缓存键，缓存到 {userData}/mineru-cache/<hash>.json；
 * - IPC：mineru:parse-pdf（解析或读缓存）、mineru:test（测试连接）、mineru:cache-clear（清空缓存）。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, ipcMain } from 'electron'
import type {
  MineruConfig,
  MineruParsePayload,
  MineruParseResult,
  MineruTestResult
} from '../../shared/aiTypes'
import { parseWithMineru, testMineruConnection } from './mineruCore'

type CacheEntry = {
  markdown: string
  pages: string[]
  fileName: string
  source: 'local' | 'cloud'
  cachedAt: number
}

function cacheDir(): string {
  return join(app.getPath('userData'), 'mineru-cache')
}

function cachePath(hash: string): string {
  return join(cacheDir(), `${hash}.json`)
}

function readCache(hash: string): CacheEntry | null {
  try {
    const file = cachePath(hash)
    if (!existsSync(file)) return null
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as CacheEntry
    if (!parsed || typeof parsed.markdown !== 'string' || !parsed.markdown.trim()) return null
    return {
      markdown: parsed.markdown,
      pages: Array.isArray(parsed.pages)
        ? parsed.pages.map((page) => (typeof page === 'string' ? page : ''))
        : [],
      fileName: typeof parsed.fileName === 'string' ? parsed.fileName : '',
      source: parsed.source === 'cloud' ? 'cloud' : 'local',
      cachedAt: Number.isFinite(parsed.cachedAt) ? Number(parsed.cachedAt) : Date.now()
    }
  } catch {
    return null
  }
}

function writeCache(hash: string, entry: CacheEntry): void {
  try {
    mkdirSync(cacheDir(), { recursive: true })
    writeFileSync(cachePath(hash), JSON.stringify(entry), 'utf8')
  } catch {
    // 缓存写入失败不影响本次解析结果
  }
}

/** 解析 PDF；失败时返回 { ok:false, error } 而不是抛错，渲染端可回退到普通文本提取。 */
export async function parseMineruPdf(payload: MineruParsePayload): Promise<MineruParseResult> {
  const bytes = payload?.bytes instanceof Uint8Array ? payload.bytes : new Uint8Array()
  const fileName = typeof payload?.fileName === 'string' ? payload.fileName : 'paper.pdf'
  const config = payload?.config as MineruConfig | undefined
  if (!config || typeof config !== 'object' || !config.enabled) {
    return { ok: false, error: 'MinerU 解析未启用。' }
  }
  if (bytes.length === 0) return { ok: false, error: 'PDF 内容为空。' }
  const hash = createHash('sha256').update(bytes).digest('hex')
  if (!payload.force) {
    const cached = readCache(hash)
    if (cached) {
      return {
        ok: true,
        markdown: cached.markdown,
        pages: cached.pages,
        source: 'cache',
        cachedAt: cached.cachedAt
      }
    }
  }
  try {
    const { parsed, source } = await parseWithMineru({ bytes, fileName, config })
    const cachedAt = Date.now()
    writeCache(hash, { ...parsed, fileName, source, cachedAt })
    return { ok: true, markdown: parsed.markdown, pages: parsed.pages, source, cachedAt }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function clearMineruCache(): void {
  try {
    const dir = cacheDir()
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir)) rmSync(join(dir, name), { force: true })
  } catch {
    // 清空缓存失败时忽略
  }
}

export function registerMineruHandlers(): void {
  ipcMain.handle('mineru:parse-pdf', (_event, payload: MineruParsePayload) =>
    parseMineruPdf(payload)
  )
  ipcMain.handle('mineru:test', (_event, config: MineruConfig): Promise<MineruTestResult> =>
    testMineruConnection(config)
  )
  ipcMain.handle('mineru:cache-clear', () => {
    clearMineruCache()
    return { ok: true }
  })
}
