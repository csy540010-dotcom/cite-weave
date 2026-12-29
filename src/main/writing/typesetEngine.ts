/**
 * 双引擎排版编译服务（主进程）：
 * - Typst：调用随包分发的 typst.exe，适合打字时快速预览（约 1 秒，中文直接用系统字体）；
 * - Tectonic：调用随包分发的 tectonic.exe（自包含 XeTeX + 按需宏包），适合官方期刊模板投稿 PDF。
 * 两个引擎共用临时工作目录、图片资源写入与诊断提取，产物统一为 PDF base64。
 */
import { app, ipcMain } from 'electron'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type {
  TypesetCompileRequest,
  TypesetCompileResult,
  TypesetDiagnostic,
  TypesetEngine
} from '../../shared/typesetTypes'

let activeCancel: (() => void) | null = null

function resolveEngineBinary(engine: TypesetEngine): string {
  const exe = engine === 'typst' ? 'typst.exe' : 'tectonic.exe'
  const candidates = [
    join(process.resourcesPath, 'app.asar.unpacked', 'resources', 'engines', exe),
    join(app.getAppPath(), 'resources', 'engines', exe),
    join(process.resourcesPath, 'engines', exe)
  ]
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  throw new Error(`未找到排版引擎 ${exe}，请重新安装应用`)
}

function safeAssetName(raw: string): string {
  return basename(String(raw || ''))
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/^\.+/, '')
}

function extractDiagnostics(output: string, engine: TypesetEngine): TypesetDiagnostic[] {
  const result: TypesetDiagnostic[] = []
  const seen = new Set<string>()
  const lines = output.replace(/\r\n?/g, '\n').split('\n')
  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    let severity: TypesetDiagnostic['severity'] | null = null
    let message = ''
    let lineNo: number | undefined
    if (engine === 'typst') {
      const m = /^(error|warning):\s*(.+)$/i.exec(line)
      if (m) {
        severity = m[1].toLowerCase() === 'error' ? 'error' : 'warning'
        message = m[2].trim()
      } else {
        const lm = /^┌─\s*.*:(\d+):(\d+)/.exec(line)
        if (lm) lineNo = Number(lm[1])
      }
    } else {
      if (/^!/.test(line)) {
        severity = 'error'
        message = line.replace(/^!\s*/, '')
      } else if (/^(LaTeX|Package|Class)\s+Warning:/i.test(line)) {
        severity = 'warning'
        message = line
      }
      const lm = /^l\.(\d+)\s/.exec(line)
      if (lm) lineNo = Number(lm[1])
    }
    if (!severity || !message) continue
    const key = `${severity}:${lineNo ?? ''}:${message}`
    if (seen.has(key)) continue
    seen.add(key)
    const item: TypesetDiagnostic = { severity, message }
    if (lineNo !== undefined) item.line = lineNo
    result.push(item)
    if (result.length >= 40) break
  }
  return result
}

function writeAssets(workDir: string, assets: TypesetCompileRequest['assets']): void {
  for (const asset of assets || []) {
    if (!asset || typeof asset.dataUrl !== 'string') continue
    const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/is.exec(asset.dataUrl)
    if (!match) continue
    const name = safeAssetName(asset.name)
    if (!name) continue
    try {
      writeFileSync(join(workDir, name), Buffer.from(match[1].replace(/\s+/g, ''), 'base64'))
    } catch {
      /* 单张图片写入失败不阻断编译 */
    }
  }
}

export async function runTypesetCompile(
  payload: TypesetCompileRequest | null
): Promise<TypesetCompileResult> {
  const started = Date.now()
  if (!payload || (payload.engine !== 'typst' && payload.engine !== 'tectonic')) {
    return { diagnostics: [], elapsedMs: 0, error: '无效的排版引擎' }
  }
  if (activeCancel) activeCancel()
  const engine = payload.engine
  const source = String(payload.source || '')
  if (!source.trim()) {
    return { diagnostics: [], elapsedMs: Date.now() - started, error: '源码为空' }
  }
  let binary: string
  try {
    binary = resolveEngineBinary(engine)
  } catch (error) {
    return {
      diagnostics: [],
      elapsedMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error)
    }
  }
  const workDir = mkdtempSync(join(tmpdir(), 'cw-typeset-'))
  const mainFile = engine === 'typst' ? 'main.typ' : 'main.tex'
  const args =
    engine === 'typst'
      ? ['compile', '--format', 'pdf', mainFile, 'main.pdf']
      : ['--keep-logs', '-o', '.', mainFile]
  try {
    writeFileSync(join(workDir, mainFile), source, 'utf8')
    writeAssets(workDir, payload.assets)
    if (payload.bibliography) {
      writeFileSync(join(workDir, 'refs.bib'), payload.bibliography, 'utf8')
    }
    const output = await new Promise<{
      stdout: string
      stderr: string
      code: number | null
      cancelled: boolean
    }>((resolve, reject) => {
      const child = spawn(binary, args, { cwd: workDir, windowsHide: true })
      let cancelled = false
      const cancel = (): void => {
        cancelled = true
        try {
          child.kill()
        } catch {
          /* 忽略已退出进程 */
        }
      }
      activeCancel = cancel
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8')
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8')
      })
      child.on('error', (error) => {
        if (activeCancel === cancel) activeCancel = null
        reject(error)
      })
      child.on('close', (code) => {
        if (activeCancel === cancel) activeCancel = null
        resolve({ stdout, stderr, code, cancelled })
      })
    })
    const elapsedMs = Date.now() - started
    if (output.cancelled) return { diagnostics: [], elapsedMs, cancelled: true }
    const pdfPath = join(workDir, 'main.pdf')
    if (!existsSync(pdfPath)) {
      const diagnostics = extractDiagnostics(`${output.stdout}\n${output.stderr}`, engine)
      const detail =
        diagnostics.find((item) => item.severity === 'error')?.message ||
        output.stderr.slice(-600) ||
        output.stdout.slice(-600) ||
        `编译器退出码 ${output.code ?? '未知'}`
      return { diagnostics, elapsedMs, error: detail }
    }
    const pdf = readFileSync(pdfPath).toString('base64')
    return {
      pdf,
      diagnostics: extractDiagnostics(`${output.stdout}\n${output.stderr}`, engine),
      elapsedMs
    }
  } catch (error) {
    return {
      diagnostics: [],
      elapsedMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {
      /* 临时目录清理失败不影响结果 */
    }
  }
}

export function registerTypesetHandlers(): void {
  ipcMain.handle('writing:typeset-compile', (_event, payload: unknown) =>
    runTypesetCompile(payload && typeof payload === 'object' ? (payload as TypesetCompileRequest) : null)
  )
}
