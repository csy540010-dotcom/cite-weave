/**
 * 外部 Agent 运行时桥接（Codex CLI / Claude Code CLI）：
 * - 仅在本机以子进程运行已安装并登录的 CLI，不把 API Key 写入配置；
 * - 提示词经 stdin 传入，stdout 增量作为 delta 事件回传；支持中止；
 * - IPC：ai:runtime-detect、ai:external-agent-start、ai:external-agent-abort，事件 ai:external-agent-event。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ipcMain, type WebContents } from 'electron'
import { cliChildEnv, refreshCliProxy } from './cliEnv'
import { codexConfigOverrideArgs } from './aiTuning'
import { locateBinary, shellCommand } from './cliLocate'
import type {
  ExternalAgentEvent,
  ExternalAgentRuntimeId,
  ExternalAgentRuntimeInfo,
  ExternalAgentStartPayload,
  ExternalAgentToolResult,
  ExternalAgentToolSpec,
  ExternalAgentUsage
} from '../../shared/aiTypes'
import {
  abortCodexAppServerTurn,
  prewarmCodexAppServer,
  resolveCodexToolCall,
  runCodexAppServerTurn,
  stopCodexAppServer
} from './codexAppServer'

const IS_WIN = process.platform === 'win32'

const RUNTIME_LABEL: Record<ExternalAgentRuntimeId, string> = {
  codex: 'Codex CLI',
  claude: 'Claude Code',
  gemini: 'Gemini CLI'
}

const RUNTIME_INSTALL_HINT: Record<ExternalAgentRuntimeId, string> = {
  codex: '请先安装并登录（codex login），再重启应用或重新检测。',
  claude: '请先安装并登录 Claude Code（claude），再重启应用或重新检测。',
  gemini: '请先安装并登录 Gemini CLI（npm install -g @google/gemini-cli 后运行 gemini），再重启应用或重新检测。'
}

type ActiveRun = { child: ChildProcess; aborted: boolean }
const activeRuns = new Map<string, ActiveRun>()

/** 去掉终端 ANSI 控制序列。 */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '')
}

/**
 * 判断版本探测是否「进程根本没跑起来」：
 * 被环境拦截时既没有 stdout 也没有 stderr（Windows 多为 CreateProcess 被拒，退出码 5 / 1920 / 740，
 * 或 spawn 报 EACCES / EPERM）；CLI 自己报错通常会打印内容，不会被误判为拦截。
 */
function isSpawnRejected(probe: ReturnType<typeof spawnSync> | null, output: string): boolean {
  if (output) return false
  if (!probe) return true
  if (probe.error) {
    const code = (probe.error as NodeJS.ErrnoException).code || ''
    // ETIMEDOUT 说明进程已经跑起来但卡住；ENOENT 说明文件刚被移除，按未安装处理
    return code !== 'ETIMEDOUT' && code !== 'ENOENT'
  }
  if (probe.status === 0) return false
  if (IS_WIN) {
    return probe.status === null || [5, 126, 127, 740, 1920].includes(probe.status as number)
  }
  return probe.status === null || probe.status === 126 || probe.status === 127
}

/** 探测单个 CLI：区分「未安装（PATH 里没有）」「已找到但无法启动（被环境拦截）」「可运行」。 */
function detectExternalRuntime(runtime: ExternalAgentRuntimeId): ExternalAgentRuntimeInfo {
  const label = RUNTIME_LABEL[runtime]
  const missing = (): ExternalAgentRuntimeInfo => ({
    runtime,
    label,
    available: false,
    state: 'missing',
    detail: `未检测到 ${label}。${RUNTIME_INSTALL_HINT[runtime]}`
  })
  const bin = locateBinary(runtime)
  if (!bin) return missing()

  let probe: ReturnType<typeof spawnSync> | null = null
  try {
    probe = spawnSync(shellCommand(bin), ['--version'], {
      encoding: 'utf8',
      timeout: 5000,
      windowsHide: true,
      shell: IS_WIN
    })
  } catch {
    probe = null
  }
  if (probe?.error && (probe.error as NodeJS.ErrnoException).code === 'ENOENT') return missing()

  const stdout = typeof probe?.stdout === 'string' ? probe.stdout : ''
  const stderr = typeof probe?.stderr === 'string' ? probe.stderr : ''
  const output = (stdout || stderr).trim()
  if (isSpawnRejected(probe, output)) {
    return {
      runtime,
      label,
      available: false,
      state: 'blocked',
      path: bin,
      detail: `已找到 ${label}（${bin}），但当前环境不允许启动它（可能被安全策略或权限限制拦截）。请从桌面或开始菜单正常打开 CiteWeave 后重新检测；若仍失败，请检查安全软件是否禁止应用启动子进程。`
    }
  }
  const version =
    probe && probe.status === 0 ? output.split(/\r?\n/)[0]?.trim().slice(0, 80) || '' : ''
  return {
    runtime,
    label,
    available: true,
    state: 'ready',
    path: bin,
    ...(version ? { version } : {}),
    detail: `已检测到 ${label}${version ? `（${version}）` : `：${bin}`}`
  }
}

export function detectExternalRuntimes(): ExternalAgentRuntimeInfo[] {
  return (Object.keys(RUNTIME_LABEL) as ExternalAgentRuntimeId[]).map((runtime) =>
    detectExternalRuntime(runtime)
  )
}

/**
 * 生成 CLI 参数：Codex 走 `exec -`，Claude Code 走 `-p --output-format text`，提示词均从 stdin 传入。
 * Codex 对话只用于问答，不需要它读写文件，因此用只读沙箱 + 禁用审批 + 允许非 git 目录，
 * 避免在非仓库目录报「Not inside a trusted directory」或审批请求被非交互模式拒绝。
 */
export function buildExternalAgentArgs(
  runtime: ExternalAgentRuntimeId,
  model?: string
): string[] {
  const selectedModel = typeof model === 'string' ? model.trim() : ''
  if (runtime === 'codex') {
    return [
      'exec',
      '--skip-git-repo-check',
      '-s',
      'read-only',
      '-c',
      'approval_policy="never"',
      // 额度调节：默认关闭 Codex 全局的 Fast（priority）档位并可按需降低推理强度
      ...codexConfigOverrideArgs(),
      ...(selectedModel ? ['-m', selectedModel] : []),
      '-'
    ]
  }
  if (runtime === 'gemini') {
    // 提示词全部经 stdin 传入；非 TTY 管道输入即进入 headless 模式（不传 -p 避免 Windows 下参数丢失）
    return [
      '--output-format',
      'stream-json',
      '--approval-mode',
      'plan',
      '--skip-trust',
      ...(selectedModel ? ['--model', selectedModel] : [])
    ]
  }
  return ['-p', '--output-format', 'text', ...(selectedModel ? ['--model', selectedModel] : [])]
}

function resolveRuntime(value: unknown): ExternalAgentRuntimeId {
  return value === 'claude' || value === 'gemini' ? value : 'codex'
}

function emit(sender: WebContents, event: ExternalAgentEvent): void {
  if (!sender.isDestroyed()) sender.send('ai:external-agent-event', event)
}

export function runExternalAgent(sender: WebContents, payload: ExternalAgentStartPayload): void {
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId : ''
  const runtime = resolveRuntime(payload?.runtime)
  if (!requestId) return
  activeRuns.get(requestId)?.child.kill()
  const bin = locateBinary(runtime)
  if (!bin) {
    emit(sender, {
      requestId,
      type: 'error',
      message: `未检测到 ${RUNTIME_LABEL[runtime]}，请先安装并登录后重试。`
    })
    return
  }
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : ''
  if (!prompt.trim()) {
    emit(sender, { requestId, type: 'error', message: '发送给外部 Agent 的提示词为空。' })
    return
  }
  if (runtime === 'codex') {
    runCodexAppServerTurn({
      bin,
      sender,
      payload: { ...payload, requestId, prompt },
      fallback: () => runExternalAgentExec(sender, payload, bin)
    })
    return
  }
  if (runtime === 'gemini') {
    runGeminiCli(sender, { ...payload, runtime, requestId, prompt }, bin)
    return
  }
  runExternalAgentExec(sender, payload, bin)
}

/** 以一次性子进程运行 CLI（Codex 的兜底路径 / Claude Code 默认路径）。 */
function runExternalAgentExec(sender: WebContents, payload: ExternalAgentStartPayload, bin: string): void {
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId : ''
  const runtime = resolveRuntime(payload?.runtime)
  if (!requestId) return
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : ''
  if (!prompt.trim()) {
    emit(sender, { requestId, type: 'error', message: '发送给外部 Agent 的提示词为空。' })
    return
  }
  let child: ChildProcess
  try {
    child = spawn(shellCommand(bin), buildExternalAgentArgs(runtime, payload.model), {
      cwd: payload.cwd && existsSync(payload.cwd) ? payload.cwd : undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: IS_WIN,
      env: cliChildEnv()
    })
  } catch (error) {
    emit(sender, {
      requestId,
      type: 'error',
      message: `启动 ${RUNTIME_LABEL[runtime]} 失败：${error instanceof Error ? error.message : String(error)}`
    })
    return
  }
  const run: ActiveRun = { child, aborted: false }
  activeRuns.set(requestId, run)
  let content = ''
  let stderr = ''
  const onDestroyed = () => {
    run.aborted = true
    try {
      child.kill()
    } catch {
      // 忽略
    }
  }
  try {
    sender.once('destroyed', onDestroyed)
  } catch {
    // 忽略
  }

  const stdoutDecoder = new StringDecoder('utf8')
  const stderrDecoder = new StringDecoder('utf8')
  child.stdout?.on('data', (chunk: Buffer) => {
    const text = stripAnsi(stdoutDecoder.write(chunk))
    if (!text) return
    content += text
    emit(sender, { requestId, type: 'delta', delta: text })
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + stripAnsi(stderrDecoder.write(chunk))).slice(-2000)
  })
  child.on('error', (error) => {
    emit(sender, {
      requestId,
      type: 'error',
      message: `运行 ${RUNTIME_LABEL[runtime]} 失败：${error.message}`
    })
  })
  child.on('close', (code) => {
    try {
      sender.removeListener('destroyed', onDestroyed)
    } catch {
      // 忽略
    }
    if (activeRuns.get(requestId) === run) activeRuns.delete(requestId)
    if (run.aborted) {
      emit(sender, { requestId, type: 'done', content, aborted: true })
      return
    }
    if (code === 0) {
      emit(sender, { requestId, type: 'done', content })
      return
    }
    const detail = stderr.trim().slice(0, 500)
    emit(sender, {
      requestId,
      type: 'error',
      message: `${RUNTIME_LABEL[runtime]} 退出码 ${code ?? '未知'}${detail ? `：${detail}` : ''}`
    })
  })
  try {
    child.stdin?.write(prompt)
    child.stdin?.end()
  } catch {
    // stdin 写入失败会在 close/error 中体现
  }
}

/**
 * Gemini CLI 无头模式：`gemini --output-format stream-json ... -p " "`，提示词经 stdin 追加传入。
 * - stream-json 事件：init / message（assistant 增量 delta）/ tool_use / tool_result / error / result；
 * - 只把 assistant 文本增量转成 delta 事件，token 用量取 result.stats；
 * - 工具调用与 Claude 相同，走渲染端的 <tool_call> XML 循环，无需原生工具协议。
 */
function runGeminiCli(sender: WebContents, payload: ExternalAgentStartPayload, bin: string): void {
  const requestId = payload.requestId
  const prompt = typeof payload.prompt === 'string' ? payload.prompt : ''
  let child: ChildProcess
  try {
    const workDir = mkdtempSync(join(tmpdir(), 'citeweave-gemini-'))
    child = spawn(shellCommand(bin), buildExternalAgentArgs('gemini', payload.model), {
      cwd: workDir,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: IS_WIN,
      env: cliChildEnv()
    })
  } catch (error) {
    emit(sender, {
      requestId,
      type: 'error',
      message: `启动 ${RUNTIME_LABEL.gemini} 失败：${error instanceof Error ? error.message : String(error)}`
    })
    return
  }
  const run: ActiveRun = { child, aborted: false }
  activeRuns.set(requestId, run)
  let content = ''
  let sawDelta = false
  let buffer = ''
  let stderr = ''
  let plainOutput = ''
  let lastError = ''
  let resultFailed = false
  let usage: ExternalAgentUsage | undefined

  const onDestroyed = () => {
    run.aborted = true
    try {
      child.kill()
    } catch {
      // 忽略
    }
  }
  try {
    sender.once('destroyed', onDestroyed)
  } catch {
    // 忽略
  }

  const handleEvent = (rawLine: string) => {
    const line = rawLine.trim()
    if (!line) return
    let event: any
    try {
      event = JSON.parse(line)
    } catch {
      // 非 JSON 输出（例如版本提示、鉴权失败信息）留存作为错误详情
      plainOutput = `${plainOutput}${line}\n`.slice(-1500)
      return
    }
    if (!event || typeof event !== 'object') return
    const type = String(event.type || '')
    if (type === 'message' && event.role === 'assistant') {
      const text = typeof event.content === 'string' ? event.content : ''
      if (!text) return
      if (event.delta === true || !sawDelta) {
        if (event.delta === true) sawDelta = true
        content += text
        emit(sender, { requestId, type: 'delta', delta: text })
      }
      return
    }
    if (type === 'result') {
      const stats = event.stats && typeof event.stats === 'object' ? event.stats : {}
      const pickNum = (...keys: string[]): number | undefined => {
        for (const key of keys) {
          const value = Number(stats[key])
          if (Number.isFinite(value)) return value
        }
        return undefined
      }
      const input = pickNum('input_tokens', 'inputTokens', 'input')
      const output = pickNum('output_tokens', 'outputTokens')
      const total = pickNum('total_tokens', 'totalTokens')
      const cached = pickNum('cached', 'cached_tokens', 'cachedInputTokens')
      const next: ExternalAgentUsage = {}
      if (input !== undefined) next.inputTokens = input
      if (output !== undefined) next.outputTokens = output
      if (total !== undefined) next.totalTokens = total
      if (cached !== undefined) next.cachedInputTokens = cached
      if (Object.keys(next).length > 0) usage = next
      if (String(event.status || '').toLowerCase() === 'error') {
        resultFailed = true
        lastError =
          String(event?.error?.message || (typeof event.error === 'string' ? event.error : '')) ||
          'Gemini 返回错误'
      }
      if (typeof event.response === 'string' && event.response.trim() && !content) {
        content = event.response
      }
      return
    }
    if (type === 'error') {
      const message = String(event?.message || '').trim()
      if (message) lastError = message
      if (String(event.severity || '').toLowerCase() === 'error') resultFailed = true
    }
  }

  const jsonDecoder = new StringDecoder('utf8')
  const errDecoder = new StringDecoder('utf8')
  child.stdout?.on('data', (chunk: Buffer) => {
    buffer += stripAnsi(jsonDecoder.write(chunk))
    let index = buffer.indexOf('\n')
    while (index >= 0) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      index = buffer.indexOf('\n')
      handleEvent(line)
    }
  })
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + stripAnsi(errDecoder.write(chunk))).slice(-2000)
  })
  child.on('error', (error) => {
    emit(sender, {
      requestId,
      type: 'error',
      message: `运行 ${RUNTIME_LABEL.gemini} 失败：${error.message}`
    })
  })
  child.on('close', (code) => {
    try {
      sender.removeListener('destroyed', onDestroyed)
    } catch {
      // 忽略
    }
    if (buffer.trim()) handleEvent(buffer)
    if (activeRuns.get(requestId) === run) activeRuns.delete(requestId)
    if (run.aborted) {
      emit(sender, { requestId, type: 'done', content, aborted: true })
      return
    }
    if (resultFailed) {
      emit(sender, { requestId, type: 'error', message: lastError || 'Gemini 返回错误' })
      return
    }
    if (code === 0) {
      emit(sender, { requestId, type: 'done', content, ...(usage ? { usage } : {}) })
      return
    }
    const detail = (lastError || stderr.trim() || plainOutput.trim()).slice(0, 500)
    emit(sender, {
      requestId,
      type: 'error',
      message: `${RUNTIME_LABEL.gemini} 退出码 ${code ?? '未知'}${detail ? `：${detail}` : ''}`
    })
  })
  try {
    child.stdin?.write(prompt)
    child.stdin?.end()
  } catch {
    // stdin 写入失败会在 close/error 中体现
  }
}

export function registerExternalAgentHandlers(): void {
  // 提前解析系统代理，供 CLI 子进程环境使用（只开了系统代理时 CLI 也能联网）
  void refreshCliProxy(true)
  ipcMain.handle('ai:runtime-detect', () => {
    void refreshCliProxy()
    return detectExternalRuntimes()
  })
  ipcMain.handle('ai:external-agent-start', (event, payload: ExternalAgentStartPayload) => {
    const sender = event.sender
    const snapshot = payload
    // 先按当前系统代理刷新一次再启动，避免宿主进程遗留的旧代理变量把 CLI 带偏
    void refreshCliProxy(true).then(() => runExternalAgent(sender, snapshot))
    return { started: true }
  })
  ipcMain.handle('ai:external-agent-abort', (_event, requestId: string) => {
    if (typeof requestId !== 'string') return { ok: false }
    if (abortCodexAppServerTurn(requestId)) return { ok: true }
    const run = activeRuns.get(requestId)
    if (run) {
      run.aborted = true
      try {
        run.child.kill()
      } catch {
        // 忽略
      }
    }
    return { ok: true }
  })
  // 渲染端执行完 Codex 原生工具调用后回传结果
  ipcMain.handle('ai:external-agent-tool-result', (_event, payload: ExternalAgentToolResult) => {
    return { ok: resolveCodexToolCall(payload) }
  })
  // 预热 Codex app-server 与空闲线程，首次发送无需等待 CLI 冷启动
  ipcMain.handle(
    'ai:runtime-prewarm',
    (_event, runtime: ExternalAgentRuntimeId, toolSpecs?: ExternalAgentToolSpec[]) => {
      if (runtime === 'codex') {
        const bin = locateBinary('codex')
        if (bin) {
          const specs = Array.isArray(toolSpecs) ? toolSpecs : undefined
          void refreshCliProxy(true).then(() => prewarmCodexAppServer(bin, specs))
        }
      }
      return { ok: true }
    }
  )
}

export { stopCodexAppServer }
