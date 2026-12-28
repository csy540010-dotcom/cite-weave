/**
 * Word / WPS 文档桥接（主进程）。
 *
 * 通过 PowerShell + COM 自动化操作 Word（Word.Application）与 WPS 文字（KWPS.Application）：
 * - 引用以域写入，域代码携带完整引用数据，文档因此可长期保持「可刷新」；
 * - 数字型样式可写成上标；参考文献表带书签，支持 REF 交叉引用；
 * - 文档中的引用可被读回，实现「文档 → CiteWeave」的反向联用。
 */
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  CitationDocumentState,
  CitationItem,
  DocumentCitation,
  DocumentCitationResult
} from '../../shared/citationTypes'

export type BridgeAction =
  | 'detect'
  | 'insert-citation'
  | 'insert-bibliography'
  | 'read'
  | 'refresh'
  | 'insert-crossref'
  | 'convert-citations'

type BridgeState = {
  app: 'word' | 'wps' | 'none'
  ready: boolean
  documentName?: string
  documentPath?: string
  saved?: boolean
  citationCount: number
  hasBibliography: boolean
  message?: string
}

type BridgeResult = {
  ok: boolean
  error?: string
  state?: BridgeState
  citations?: Array<{
    index: number
    items: CitationItem[]
    text: string
    superscript: boolean
  }>
  bibliography?: string[]
  updated?: number
  converted?: number
  skipped?: number
  total?: number
}

const BRIDGE_TIMEOUT_MS = 90_000

/** 定位随包分发的桥接脚本（开发态与打包态路径不同）。 */
export function resolveBridgeScript(): string | null {
  const candidates = [
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'word', 'citeweave-bridge.ps1'),
    join(process.resourcesPath, 'resources', 'word', 'citeweave-bridge.ps1'),
    join(app.getAppPath(), 'resources', 'word', 'citeweave-bridge.ps1')
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

function tempDir(): string {
  const dir = join(app.getPath('temp'), 'citeweave-bridge')
  mkdirSync(dir, { recursive: true })
  return dir
}

/** 运行桥接脚本并解析结果。 */
export async function runBridge(action: BridgeAction, payload: unknown): Promise<BridgeResult> {
  if (process.platform !== 'win32') {
    return { ok: false, error: '文档联用仅支持 Windows（Word / WPS 桌面版）。' }
  }
  const script = resolveBridgeScript()
  if (!script) {
    return { ok: false, error: '未找到文档桥接脚本，请重新安装 CiteWeave。' }
  }

  const id = randomUUID()
  const dir = tempDir()
  const payloadPath = join(dir, `${id}.payload.json`)
  const resultPath = join(dir, `${id}.result.json`)
  writeFileSync(payloadPath, JSON.stringify(payload ?? {}), 'utf8')

  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          script,
          '-Action',
          action,
          '-PayloadPath',
          payloadPath,
          '-ResultPath',
          resultPath
        ],
        { timeout: BRIDGE_TIMEOUT_MS, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
        (error, out, err) => {
          if (error) {
            reject(new Error(`${error.message}${err ? ` · ${err.trim()}` : ''}`))
            return
          }
          resolve(out)
        }
      )
      child.on('error', (error) => reject(error))
    })

    if (!existsSync(resultPath)) {
      return { ok: false, error: stdout.trim() || '文档桥接未返回结果。' }
    }
    const raw = readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, '')
    try {
      return JSON.parse(raw) as BridgeResult
    } catch {
      return { ok: false, error: '文档桥接返回内容无法解析。' }
    }
  } catch (error) {
    // 桥接脚本失败时会把原因写进结果文件，这里优先使用它，
    // 避免把整条命令行的原始输出抛给用户。
    let detail = ''
    try {
      if (existsSync(resultPath)) {
        const parsed = JSON.parse(
          readFileSync(resultPath, 'utf8').replace(/^\uFEFF/, '')
        ) as BridgeResult
        detail = parsed.error ?? ''
      }
    } catch {
      // 结果文件不可读时退回原始错误。
    }
    if (!detail && error instanceof Error) detail = error.message
    return { ok: false, error: describeBridgeFailure(detail) }
  } finally {
    rmSync(payloadPath, { force: true })
    rmSync(resultPath, { force: true })
  }
}

/** 把桥接脚本的失败原因翻译成用户能看懂的提示。 */
function describeBridgeFailure(raw: string): string {
  const text = (raw ?? '').trim()
  if (!text) return '文档桥接脚本执行失败。'
  if (text.includes('没有可写入的文档') || text.includes('未找到打开的文档')) {
    return '未找到打开的 Word / WPS 文档，请先打开文档再插入引用。'
  }
  if (text.includes('Command failed') || text.includes('powershell.exe')) {
    return '文档桥接脚本执行失败，请重新检测文档后重试。'
  }
  return text
}

/** 组装引用域代码：ADDIN COTEWEAVE_ITEM CSL_CITATION {json}。 */
export function buildCitationFieldCode(payload: unknown): string {
  const json = JSON.stringify(payload ?? {})
  // 域代码里不能出现换行；压缩 JSON 以减少域长度。
  const compact = json.replace(/\s+/g, ' ')
  return `ADDIN CITEWEAVE_ITEM CSL_CITATION ${compact}`
}

/** 把桥接返回的文档状态转成共享类型。 */
export function toDocumentState(state: BridgeState | undefined): CitationDocumentState {
  if (!state) {
    return {
      app: 'none',
      ready: false,
      citationCount: 0,
      hasBibliography: false,
      message: '未连接到 Word / WPS。'
    }
  }
  return {
    app: state.app,
    ready: Boolean(state.ready),
    documentName: state.documentName || undefined,
    documentPath: state.documentPath || undefined,
    saved: state.saved,
    citationCount: Number(state.citationCount ?? 0),
    hasBibliography: Boolean(state.hasBibliography),
    message: state.message || undefined
  }
}

/** PowerShell 会把单元素数组序列化成对象，这里统一还原成数组。 */
function toArray<T>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[]
  if (value === null || value === undefined) return []
  return [value as T]
}

/** 读取文档中的引用（反向联用）。 */
export async function readDocument(): Promise<DocumentCitationResult> {
  const result = await runBridge('read', {})
  if (!result.ok) {
    return {
      state: toDocumentState(result.state),
      citations: [],
      bibliography: [],
      ...(result.error ? { message: result.error } : {})
    } as DocumentCitationResult
  }
  const citations: DocumentCitation[] = toArray<{
    index: number
    items: CitationItem[]
    text: string
    superscript: boolean
  }>(result.citations).map((citation, index) => ({
    index,
    items: toArray<CitationItem>(citation.items),
    text: citation.text ?? '',
    superscript: Boolean(citation.superscript)
  }))
  return {
    state: toDocumentState(result.state),
    citations,
    bibliography: toArray<string>(result.bibliography)
  }
}
