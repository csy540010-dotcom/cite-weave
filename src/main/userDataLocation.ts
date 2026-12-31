/**
 * 用户数据目录引导模块（必须在主进程入口最先导入）。
 *
 * - 正常情况：userData 使用 Electron 默认目录（%APPDATA%/cite-weave）。
 * - 用户在设置页更改数据目录后，先在固定位置（%APPDATA%/cite-weave-data-location.json）
 *   写入待迁移记录；重启时在 app ready 之前（Chromium 打开任何数据文件之前）把旧目录完整复制到
 *   新目录并校验文件数 / 字节数一致，再切换 app.setPath('userData', 新目录)，最后清理旧目录释放空间。
 * - 迁移失败（磁盘不足、目标非空、目录不可写等）时保留原目录与原配置继续启动，不抛错、不丢数据。
 * - 历史目录（默认目录与曾经的目录）记录在 knownDirs，供附件读取时把旧绝对路径映射到当前目录。
 */
import { app } from 'electron'
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'

export type UserDataNotice = { type: 'success' | 'error'; message: string }

type PendingMigration = {
  source: string
  target: string
  mode: 'move' | 'reset'
}

type DataLocationConfig = {
  /** 自定义用户数据目录；为空表示使用默认目录。 */
  userDataDir?: string
  /** 历史上使用过的用户数据目录（附件旧路径映射用）。 */
  knownDirs?: string[]
  /** 待下次启动时执行的迁移。 */
  pending?: PendingMigration
  /** 上次迁移结果提示（供设置页展示一次）。 */
  notice?: UserDataNotice
}

const CONFIG_PATH = join(app.getPath('appData'), 'cite-weave-data-location.json')
const MIGRATION_MARKER = '.cite-weave-migrating'
/** Windows / macOS 在文件夹里自动生成的系统文件，不算用户内容。 */
const SYSTEM_JUNK = new Set(['desktop.ini', 'thumbs.db', '.ds_store', 'icon\r'])

function isSystemJunk(name: string): boolean {
  return SYSTEM_JUNK.has(name.toLowerCase())
}

/** 统计目标目录里除系统文件与迁移标记外的条目；用于判断是否为空文件夹。 */
function countTargetEntries(target: string): { count: number; sample: string[] } {
  if (!existsSync(target)) return { count: 0, sample: [] }
  const entries = readdirSync(target).filter(
    (name) => name !== MIGRATION_MARKER && !isSystemJunk(name)
  )
  return { count: entries.length, sample: entries.slice(0, 3) }
}

/**
 * 历史默认用户数据目录：旧版产品名为小写 cite-weave，数据存放在 %APPDATA%/cite-weave。
 * 安装包显示名已改为 CiteWeave（可执行文件 CiteWeave.exe、安装目录也可能换成新名字），
 * 但覆盖安装 / 手动升级后必须继续读写同一数据目录，否则已有文献、PDF 附件、设置、
 * 随记、翻译缓存等会“看起来丢失”。因此安装版启动时强制把默认 userData 固定回历史目录；
 * 用户自定义的数据目录仍由下方配置（%APPDATA%/cite-weave-data-location.json）覆盖。
 * 仅对安装版生效：开发模式（未打包）保留 Electron 默认目录，避免与已安装版争抢数据目录。
 */
const LEGACY_DEFAULT_USER_DATA_DIR = normalize(join(app.getPath('appData'), 'cite-weave'))
if (
  app.isPackaged &&
  normalize(app.getPath('userData')).toLowerCase() !== LEGACY_DEFAULT_USER_DATA_DIR.toLowerCase()
) {
  app.setPath('userData', LEGACY_DEFAULT_USER_DATA_DIR)
}

/** 必须在任何 getPath('userData') 之前记下默认目录。 */
export const DEFAULT_USER_DATA_DIR = normalize(app.getPath('userData'))

let bootNotice: UserDataNotice | null = null
let knownRoots: string[] = [DEFAULT_USER_DATA_DIR]

function readConfig(): DataLocationConfig {
  try {
    if (!existsSync(CONFIG_PATH)) return {}
    const parsed = JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as DataLocationConfig
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeConfig(config: DataLocationConfig): boolean {
  try {
    mkdirSync(dirname(CONFIG_PATH), { recursive: true })
    const tmp = `${CONFIG_PATH}.tmp`
    writeFileSync(tmp, JSON.stringify(config, null, 2), 'utf8')
    try {
      renameSync(tmp, CONFIG_PATH)
    } catch {
      rmSync(CONFIG_PATH, { force: true })
      renameSync(tmp, CONFIG_PATH)
    }
    return true
  } catch (error) {
    console.error('[user-data] 写入数据目录配置失败：', error)
    return false
  }
}

function normalizeDir(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || !isAbsolute(trimmed)) return null
  return normalize(resolve(trimmed))
}

function samePath(a: string, b: string): boolean {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase()
}

/** 判断 child 是否位于 parent 内部（不含相等）。 */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function uniqueDirs(dirs: Array<string | null | undefined>): string[] {
  const result: string[] = []
  for (const dir of dirs) {
    if (!dir) continue
    const normalized = normalize(resolve(dir))
    if (!result.some((item) => samePath(item, normalized))) result.push(normalized)
  }
  return result
}

type DirStats = { files: number; bytes: number }

function scanDir(root: string): DirStats {
  let files = 0
  let bytes = 0
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === MIGRATION_MARKER) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) {
        files += 1
        try {
          bytes += statSync(full).size
        } catch {
          /* 忽略瞬时文件 */
        }
      }
    }
  }
  walk(root)
  return { files, bytes }
}

function copyContents(source: string, target: string): void {
  mkdirSync(target, { recursive: true })
  writeFileSync(join(target, MIGRATION_MARKER), String(Date.now()), 'utf8')
  for (const name of readdirSync(source)) {
    if (name === MIGRATION_MARKER) continue
    cpSync(join(source, name), join(target, name), {
      recursive: true,
      force: true,
      preserveTimestamps: true
    })
  }
  rmSync(join(target, MIGRATION_MARKER), { force: true })
}

function withNotice(config: DataLocationConfig, notice: UserDataNotice): DataLocationConfig {
  const next: DataLocationConfig = { ...config, notice }
  return next
}

/** 执行上一轮安排的迁移；成功切换配置并返回新配置，失败保留原配置。 */
function runPendingMigration(config: DataLocationConfig): DataLocationConfig {
  const pending = config.pending
  if (!pending) return config
  const source = normalizeDir(pending.source)
  const target = normalizeDir(pending.target)
  const fail = (reason: string): DataLocationConfig => {
    console.error(`[user-data] 迁移失败：${reason}`)
    const next: DataLocationConfig = { ...config, pending: undefined }
    // 保留原 userDataDir；提示用户数据未动
    return withNotice(next, {
      type: 'error',
      message: `用户数据迁移失败：${reason}。已继续使用原目录，数据不受影响。`
    })
  }
  if (!source || !target) return fail('迁移路径无效')
  if (samePath(source, target)) {
    const next: DataLocationConfig = { ...config, pending: undefined }
    return next
  }
  if (dirname(target) === target) return fail('不能使用磁盘根目录作为用户数据目录')

  // 重置回默认目录：默认目录里可能是上次迁移前的旧数据，直接清掉后覆盖
  if (pending.mode === 'reset') {
    try {
      if (existsSync(target)) rmSync(target, { recursive: true, force: true, maxRetries: 2 })
    } catch (error) {
      return fail(`无法清理默认目录（${error instanceof Error ? error.message : String(error)}）`)
    }
  } else if (existsSync(target)) {
    const { count } = countTargetEntries(target)
    if (count > 0) {
      // 只清理我们上次中断时留下的半成品目录（带迁移标记）
      if (existsSync(join(target, MIGRATION_MARKER))) {
        try {
          rmSync(target, { recursive: true, force: true, maxRetries: 2 })
        } catch (error) {
          return fail(`无法清理上次中断的目录（${error instanceof Error ? error.message : String(error)}）`)
        }
      } else {
        return fail('目标目录不是空文件夹')
      }
    }
  }

  try {
    if (existsSync(source)) {
      copyContents(source, target)
      const sourceStats = scanDir(source)
      const targetStats = scanDir(target)
      if (sourceStats.files !== targetStats.files || sourceStats.bytes !== targetStats.bytes) {
        throw new Error(
          `复制校验不一致（原 ${sourceStats.files} 个文件 / ${sourceStats.bytes} 字节，新 ${targetStats.files} 个文件 / ${targetStats.bytes} 字节）`
        )
      }
    } else {
      mkdirSync(target, { recursive: true })
    }
  } catch (error) {
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 2 })
    } catch {
      /* 清理失败不影响原目录 */
    }
    return fail(error instanceof Error ? error.message : String(error))
  }

  const knownDirs = uniqueDirs([
    ...(config.knownDirs ?? []),
    DEFAULT_USER_DATA_DIR,
    config.userDataDir,
    source,
    target
  ])
  const isDefault = samePath(target, DEFAULT_USER_DATA_DIR)
  const next: DataLocationConfig = {
    ...(isDefault ? {} : { userDataDir: target }),
    knownDirs,
    notice: {
      type: 'success',
      message: isDefault
        ? `用户数据已迁回默认目录：${target}`
        : `用户数据已迁移到：${target}，原目录已清理`
    }
  }
  if (!writeConfig(next)) {
    // 无法写入配置时不能删除原目录，清理新目录并回退
    try {
      rmSync(target, { recursive: true, force: true, maxRetries: 2 })
    } catch {
      /* ignore */
    }
    return fail('无法写入迁移配置')
  }
  // 迁移成功并已切换配置：清理旧目录释放空间；被占用时保留并在提示里说明
  try {
    if (!samePath(source, target)) rmSync(source, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
  } catch (error) {
    console.warn('[user-data] 旧数据目录清理未完成：', error)
    const notice = {
      type: 'success' as const,
      message: `${next.notice?.message ?? '用户数据已迁移'}（旧目录有文件被占用，可稍后手动删除：${source}）`
    }
    const updated = withNotice(next, notice)
    writeConfig(updated)
    return updated
  }
  return next
}

const initialConfig = readConfig()
let activeConfig = initialConfig.pending ? runPendingMigration(initialConfig) : initialConfig

let resolvedUserDataDir = DEFAULT_USER_DATA_DIR
const configuredDir = normalizeDir(activeConfig.userDataDir)
if (configuredDir) {
  if (samePath(configuredDir, DEFAULT_USER_DATA_DIR)) {
    resolvedUserDataDir = DEFAULT_USER_DATA_DIR
  } else {
    try {
      mkdirSync(configuredDir, { recursive: true })
      resolvedUserDataDir = configuredDir
    } catch (error) {
      console.error('[user-data] 自定义用户数据目录不可用，已回退默认目录：', error)
      resolvedUserDataDir = DEFAULT_USER_DATA_DIR
      bootNotice = {
        type: 'error',
        message: `自定义用户数据目录不可用（${configuredDir}），已暂时使用默认目录。请检查磁盘是否连接或目录权限。`
      }
    }
  }
} else {
  resolvedUserDataDir = DEFAULT_USER_DATA_DIR
}

if (!bootNotice) bootNotice = activeConfig.notice ?? null

knownRoots = uniqueDirs([
  resolvedUserDataDir,
  DEFAULT_USER_DATA_DIR,
  activeConfig.userDataDir,
  ...(activeConfig.knownDirs ?? [])
])

// 关键：在任何其他主进程模块读取 userData 之前切换目录
if (!samePath(resolvedUserDataDir, DEFAULT_USER_DATA_DIR)) {
  app.setPath('userData', resolvedUserDataDir)
}

export function getConfiguredUserDataDir(): string {
  return resolvedUserDataDir
}

export function getDefaultUserDataDir(): string {
  return DEFAULT_USER_DATA_DIR
}

/** 当前目录 + 全部历史目录（用于旧绝对路径映射）。 */
export function getKnownUserDataRoots(): string[] {
  return knownRoots
}

export function getBootNotice(): UserDataNotice | null {
  return bootNotice
}

export function clearBootNotice(): void {
  if (!bootNotice) return
  bootNotice = null
  if (activeConfig.notice) {
    activeConfig = { ...activeConfig, notice: undefined }
    writeConfig(activeConfig)
  }
}

export function isUserDataCustom(): boolean {
  return !samePath(resolvedUserDataDir, DEFAULT_USER_DATA_DIR)
}

/** 安排下次启动迁移用户数据目录（校验目标是否安全可用）。 */
export function scheduleUserDataMigration(targetInput: string, mode: 'move' | 'reset'): void {
  const current = normalize(app.getPath('userData'))
  const target = mode === 'reset' ? DEFAULT_USER_DATA_DIR : normalizeDir(targetInput)
  if (!target) throw new Error('请选择有效的本地目录。')
  if (dirname(target) === target) {
    throw new Error('不能直接使用磁盘根目录，请在目标磁盘中新建一个文件夹。')
  }
  if (samePath(target, current)) {
    throw new Error(mode === 'reset' ? '当前已在默认目录。' : '新目录与当前用户数据目录相同。')
  }
  if (isInside(current, target) || isInside(target, current)) {
    throw new Error('新目录不能位于当前用户数据目录内部，也不能包含当前用户数据目录。')
  }
  if (mode !== 'reset' && existsSync(target)) {
    const { count, sample } = countTargetEntries(target)
    if (count > 0) {
      const preview = sample.length > 0 ? `，例如「${sample.join('」「')}」` : ''
      throw new Error(
        `所选文件夹不是空的（已有 ${count} 项${preview}）：${target}。请在该目录下新建一个空文件夹后再选择，以免覆盖已有文件。`
      )
    }
  }
  const config = readConfig()
  const next: DataLocationConfig = {
    ...config,
    pending: { source: current, target, mode }
  }
  // 旧提示不要带到下一轮
  delete next.notice
  if (!writeConfig(next)) throw new Error('写入迁移配置失败，请检查磁盘权限后重试。')
}
