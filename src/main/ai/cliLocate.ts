/**
 * 本机 CLI 可执行文件定位（Codex CLI / Claude Code / Gemini CLI）。
 *
 * 只做文件系统检查：直接扫描 PATH 与常见安装目录，不启动 `where` / `which` 子进程。
 * 这样即使应用运行在禁止创建子进程的受限环境里，也能定位到已安装的 CLI，
 * 由上层把「没装」与「装了但启动被拒」区分开。
 */
import { accessSync, constants as fsConstants, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import type { ExternalAgentRuntimeId } from '../../shared/aiTypes'

const IS_WIN = process.platform === 'win32'

/** 覆盖路径的环境变量：指向可执行文件本身（.exe / .cmd / 无后缀脚本）。 */
const ENV_OVERRIDE: Record<ExternalAgentRuntimeId, string> = {
  codex: 'CITEWEAVE_CODEX_BIN',
  claude: 'CITEWEAVE_CLAUDE_BIN',
  gemini: 'CITEWEAVE_GEMINI_BIN'
}

/** Windows 下 cmd 能直接执行的后缀，按优先级排列（同名时优先原生 exe，其次 npm 的 cmd 垫片）。 */
const WIN_EXEC_EXTENSIONS = ['.exe', '.cmd', '.bat', '.com']

/** 文件存在且可执行。Windows 只认带可执行后缀的普通文件；POSIX 额外检查执行位。 */
export function isExecutableFile(file: string): boolean {
  try {
    if (!existsSync(file)) return false
    if (!statSync(file).isFile()) return false
    if (!IS_WIN) accessSync(file, fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

function pushUniqueDir(target: string[], seen: Set<string>, raw: string): void {
  const dir = raw.trim().replace(/^"(.*)"$/, '$1')
  if (!dir) return
  const key = IS_WIN ? dir.toLowerCase() : dir
  if (seen.has(key)) return
  seen.add(key)
  target.push(dir)
}

/**
 * 读取 process.env 里所有拼写的 PATH。
 * Windows 的环境变量名大小写不敏感，可能是 `Path` 或 `PATH`，遍历时都兼容。
 */
function environmentPathDirs(): string[] {
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() !== 'path') continue
    const value = process.env[key] || ''
    for (const part of value.split(delimiter)) pushUniqueDir(dirs, seen, part)
  }
  return dirs
}

/** PATH 里没找到时的兜底目录：npm / pnpm / bun / volta 全局目录与各 CLI 的默认安装位置。 */
function fallbackInstallDirs(): string[] {
  const home = homedir()
  const raw: string[] = []
  if (IS_WIN) {
    const appData = process.env.APPDATA
    const localAppData = process.env.LOCALAPPDATA
    if (appData) {
      raw.push(join(appData, 'npm'), join(appData, 'pnpm'), join(appData, 'yarn', 'bin'))
    }
    if (localAppData) {
      raw.push(join(localAppData, 'pnpm'), join(localAppData, 'Programs'))
    }
    if (home) {
      raw.push(
        // Claude Code 原生安装器默认位置
        join(home, '.local', 'bin'),
        join(home, '.bun', 'bin'),
        join(home, '.volta', 'bin'),
        join(home, '.cargo', 'bin'),
        join(home, 'scoop', 'shims')
      )
    }
    if (process.env.NVM_SYMLINK) raw.push(process.env.NVM_SYMLINK)
  } else {
    raw.push(
      '/usr/local/bin',
      '/opt/homebrew/bin',
      '/usr/bin',
      join(home, '.local', 'bin'),
      join(home, '.npm-global', 'bin'),
      join(home, '.bun', 'bin'),
      join(home, '.volta', 'bin'),
      join(home, '.cargo', 'bin')
    )
  }
  const dirs: string[] = []
  const seen = new Set<string>()
  for (const dir of raw) pushUniqueDir(dirs, seen, dir)
  return dirs
}

function candidateNames(runtime: ExternalAgentRuntimeId): string[] {
  // Windows 上没有后缀的同名文件是 bash 脚本，cmd 无法直接执行，因此只找带后缀的可执行文件。
  if (IS_WIN) return WIN_EXEC_EXTENSIONS.map((ext) => `${runtime}${ext}`)
  return [runtime]
}

/**
 * 定位 CLI 的完整路径；找不到返回 null。
 * 顺序：环境变量覆盖 → PATH 目录 → 常见安装目录；目录在外层，同目录内按后缀优先级。
 */
export function locateBinary(runtime: ExternalAgentRuntimeId): string | null {
  const override = (process.env[ENV_OVERRIDE[runtime]] || '').trim()
  if (override && isExecutableFile(override)) return override

  const names = candidateNames(runtime)
  const dirs = [...environmentPathDirs(), ...fallbackInstallDirs()]
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = join(dir, name)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

/**
 * Windows 下经 shell 启动时，带空格的路径必须整体加引号，
 * 否则 cmd 会把 `C:\Users\A B\codex.cmd` 拆成两个参数。POSIX 原样返回。
 */
export function shellCommand(bin: string): string {
  if (!IS_WIN) return bin
  return /\s/.test(bin) ? `"${bin}"` : bin
}
