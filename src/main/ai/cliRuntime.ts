/**
 * 一次性 CLI 文本补全：把 AI 识别 / 摘要 / 翻译等「非对话」能力也接到本机
 * Codex CLI / Claude Code CLI，与 AI助手 复用同一套本机登录额度。
 * - Codex：`exec -o <file>` 读取最终回答，图片通过 `-i <file>` 原生附加；
 * - Claude Code：`-p --output-format text`，图片暂不支持。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliChildEnv, refreshCliProxy } from './cliEnv'
import { codexConfigOverrideArgs } from './aiTuning'
import { locateBinary, shellCommand } from './cliLocate'
import { stripAnsi } from './externalAgent'

const IS_WIN = process.platform === 'win32'

export type CliRuntimeId = 'codex' | 'claude'

export type CliCompletionOptions = {
  runtime: CliRuntimeId
  /** 可选模型覆盖；留空使用 CLI 自身默认模型。 */
  model?: string
  system?: string
  prompt: string
  /** 图片附件（仅 Codex 支持；其他运行时会抛出明确错误）。 */
  images?: Array<{ bytes: Uint8Array; mimeType: string }>
  timeoutMs?: number
  signal?: AbortSignal
}

export function cliRuntimeLabel(runtime: CliRuntimeId): string {
  return runtime === 'codex' ? 'Codex CLI' : 'Claude Code'
}

function imageExtension(mimeType: string): string {
  if (mimeType.includes('png')) return 'png'
  if (mimeType.includes('jpeg') || mimeType.includes('jpg')) return 'jpg'
  if (mimeType.includes('webp')) return 'webp'
  return 'png'
}

export async function runCliCompletion(options: CliCompletionOptions): Promise<string> {
  const runtime: CliRuntimeId = options.runtime === 'claude' ? 'claude' : 'codex'
  const label = cliRuntimeLabel(runtime)
  const bin = locateBinary(runtime)
  if (!bin) {
    throw new Error(`未检测到 ${label}，请先安装并登录后重试。`)
  }
  const images = Array.isArray(options.images) ? options.images : []
  if (images.length > 0 && runtime !== 'codex') {
    throw new Error(`${label} 暂不支持图片输入，请改用 Codex CLI 或内置模型完成图片识别。`)
  }
  // 确保系统代理解析完成，CLI 子进程才能通过系统代理联网
  await refreshCliProxy()

  let workDir = ''
  const cleanup = () => {
    if (!workDir) return
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响结果
    }
    workDir = ''
  }

  try {
    const args: string[] = []
    let outFile = ''
    const model = typeof options.model === 'string' ? options.model.trim() : ''
    if (runtime === 'codex') {
      args.push('exec', '--skip-git-repo-check', '-s', 'read-only', '-c', 'approval_policy="never"')
      // 额度调节：默认关闭 Codex 全局的 Fast（priority）档位并可按需降低推理强度
      args.push(...codexConfigOverrideArgs())
      if (model) args.push('-m', model)
      // 始终用 -o 落盘最终回答：stdout 里混有 codex 的日志与 token 统计，不能直接当正文
      workDir = mkdtempSync(join(tmpdir(), 'citeweave-cli-'))
      images.forEach((image, index) => {
        const file = join(workDir, `image-${index + 1}.${imageExtension(image.mimeType)}`)
        writeFileSync(file, Buffer.from(image.bytes))
        args.push('-i', file)
      })
      outFile = join(workDir, 'answer.txt')
      args.push('-o', outFile, '-')
    } else {
      args.push('-p', '--output-format', 'text')
      if (model) args.push('--model', model)
    }

    const fullPrompt = [options.system?.trim(), options.prompt.trim()].filter(Boolean).join('\n\n')
    const timeoutMs =
      typeof options.timeoutMs === 'number' && options.timeoutMs > 0 ? options.timeoutMs : 120000

    const answer = await new Promise<string>((resolve, reject) => {
      let settled = false
      let timer: NodeJS.Timeout | null = null
      const child = spawn(shellCommand(bin), args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: IS_WIN,
        env: cliChildEnv()
      })
      let stdout = ''
      let stderr = ''
      const onAbort = () => {
        finish(new Error('已取消'))
        try {
          child.kill()
        } catch {
          // 忽略
        }
      }
      const finish = (error: Error | null, text?: string) => {
        if (settled) return
        settled = true
        if (timer) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        if (error) reject(error)
        else resolve(text ?? '')
      }
      timer = setTimeout(() => {
        finish(new Error(`${label} 执行超时（${Math.round(timeoutMs / 1000)} 秒）`))
        try {
          child.kill()
        } catch {
          // 忽略
        }
      }, timeoutMs)
      if (options.signal) {
        if (options.signal.aborted) {
          onAbort()
          return
        }
        options.signal.addEventListener('abort', onAbort, { once: true })
      }
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout += stripAnsi(chunk.toString('utf8'))
      })
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + stripAnsi(chunk.toString('utf8'))).slice(-2000)
      })
      child.on('error', (error) => {
        finish(new Error(`运行 ${label} 失败：${error.message}`))
      })
      child.on('close', (code) => {
        if (code !== 0) {
          const detail = stderr.trim().slice(0, 400)
          finish(new Error(`${label} 退出码 ${code ?? '未知'}${detail ? `：${detail}` : ''}`))
          return
        }
        let text = stdout.trim()
        if (outFile && existsSync(outFile)) {
          try {
            const fromFile = readFileSync(outFile, 'utf8').trim()
            if (fromFile) text = fromFile
          } catch {
            // 读不到输出文件时回退到 stdout
          }
        }
        if (!text) {
          finish(new Error(`${label} 未返回内容`))
          return
        }
        finish(null, text)
      })
      try {
        child.stdin?.write(fullPrompt)
        child.stdin?.end()
      } catch {
        // 写入失败会由 error/close 事件体现
      }
    })
    cleanup()
    return answer
  } catch (error) {
    cleanup()
    throw error
  }
}
