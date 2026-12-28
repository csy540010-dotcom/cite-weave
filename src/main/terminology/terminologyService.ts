/**
 * 专业术语集（内置插件 builtin.terminology 的原生实现）：
 * - 术语保存在 userData/terminology/terms.json，按文献无关的全局词库管理；
 * - 全文翻译（pdf2zh-next / BabelDOC）时导出为 CSV 传给 `--glossaries`；
 * - 可配置「译名后附原文术语」，如 `变换器（transformer）`，方便读者识别术语落点；
 * - 术语或设置变化时 signature 变化，阅读器据此不再复用旧译文附件。
 */
import { createHash } from 'node:crypto'
import { app, ipcMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type {
  TermEntry,
  TerminologyMode,
  TerminologySaveResult,
  TerminologyStatus
} from '../../shared/terminologyTypes'
import { isTerminologyMode } from '../../shared/terminologyTypes'
import {
  getSavedBuiltinSetting,
  isBuiltinEnabled
} from '../plugins/builtinCapabilities'

const MAX_SOURCE_LENGTH = 200
const MAX_TARGET_LENGTH = 200
const MAX_NOTE_LENGTH = 500
const MAX_TERMS = 20000

function storePath(): string {
  return join(app.getPath('userData'), 'terminology', 'terms.json')
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

/** 术语归一化：忽略大小写与多余空白，用于去重与签名。 */
export function normalizeTermText(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase()
}

function normalizeStored(input: unknown): TermEntry | null {
  if (!input || typeof input !== 'object') return null
  const raw = input as Partial<TermEntry>
  const source = cleanText(raw.source, MAX_SOURCE_LENGTH)
  const target = cleanText(raw.target, MAX_TARGET_LENGTH)
  if (!source || !target) return null
  const now = Date.now()
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : now
  const updatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : createdAt
  return {
    id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `term-${now}-${Math.random().toString(36).slice(2, 8)}`,
    source,
    target,
    ...(cleanText(raw.note, MAX_NOTE_LENGTH) ? { note: cleanText(raw.note, MAX_NOTE_LENGTH) } : {}),
    createdAt,
    updatedAt
  }
}

/** 去重（同原文术语保留较新的一条）并限制数量。 */
function dedupeTerms(entries: TermEntry[]): TermEntry[] {
  const bySource = new Map<string, TermEntry>()
  for (const entry of entries) {
    const key = normalizeTermText(entry.source)
    if (!key) continue
    const existing = bySource.get(key)
    if (!existing || (entry.updatedAt ?? 0) >= (existing.updatedAt ?? 0)) bySource.set(key, entry)
  }
  return [...bySource.values()].slice(0, MAX_TERMS)
}

export function readTerms(): TermEntry[] {
  const file = storePath()
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as { terms?: unknown })?.terms)
        ? (parsed as { terms: unknown[] }).terms
        : []
    return dedupeTerms(list.map(normalizeStored).filter((item): item is TermEntry => Boolean(item)))
  } catch {
    return []
  }
}

function writeTerms(terms: TermEntry[]): void {
  const file = storePath()
  mkdirSync(dirname(file), { recursive: true })
  const temporary = `${file}.tmp`
  writeFileSync(temporary, JSON.stringify({ version: 1, terms }, null, 2), 'utf8')
  renameSync(temporary, file)
}

/** 保存整份术语集：校验、去重后原子写入；返回落盘后的结果。 */
export function saveTerms(input: unknown): TerminologySaveResult {
  if (!Array.isArray(input)) return { ok: false, terms: readTerms(), error: '术语数据格式无效。' }
  try {
    const normalized = input.map(normalizeStored).filter((item): item is TermEntry => Boolean(item))
    const terms = dedupeTerms(normalized)
    writeTerms(terms)
    return { ok: true, terms }
  } catch (error) {
    return { ok: false, terms: readTerms(), error: error instanceof Error ? error.message : String(error) }
  }
}

type GlossaryConfig = {
  mode: TerminologyMode
  enabled: boolean
  annotate: boolean
  terms: TermEntry[]
  signature: string
}

/**
 * 当前术语集使用方式：
 * - 优先读取「术语集」面板三个按钮写入的 mode；
 * - 未设置过 mode 时，按 1.0 版本的两个旧开关推导（关闭应用 → 仅收藏，关闭附原文 → 仅术语译文，否则术语对照）。
 */
export function resolveTerminologyMode(): TerminologyMode {
  const savedMode = getSavedBuiltinSetting('builtin.terminology', 'mode')
  if (isTerminologyMode(savedMode)) return savedMode
  const savedApply = getSavedBuiltinSetting('builtin.terminology', 'applyToTranslation')
  const savedAnnotate = getSavedBuiltinSetting('builtin.terminology', 'annotateSourceTerm')
  if (savedApply === false) return 'collect-only'
  if (savedAnnotate === false) return 'term-only'
  return 'compare'
}

/** 当前术语表是否参与翻译、如何展示，以及缓存签名。 */
export function activeTerminology(): GlossaryConfig {
  const pluginEnabled = isBuiltinEnabled('builtin.terminology')
  const mode = resolveTerminologyMode()
  // 仅收藏模式不参与任何翻译；插件关闭时同样不生效。
  const enabled = pluginEnabled && mode !== 'collect-only'
  // 仅「术语对照」在全文译文里给术语附上原文术语；仅术语译文只保留规范译名。
  const annotate = mode === 'compare'
  const terms = readTerms()
  // 没有术语时签名为空：升级前保存的旧译文（无 glossarySignature 字段）仍可照常复用。
  // 注意：签名字段结构保持不变，使默认「术语对照」与旧版开启应用 + 附原文生成的译文缓存兼容。
  const signature =
    terms.length === 0
      ? ''
      : createHash('sha1')
          .update(
            JSON.stringify({
              enabled,
              annotate,
              terms: terms.map((term) => [normalizeTermText(term.source), term.target])
            })
          )
          .digest('hex')
          .slice(0, 16)
  return { mode, enabled, annotate, terms, signature }
}

export function terminologyStatus(): TerminologyStatus {
  const config = activeTerminology()
  return {
    enabled: config.enabled,
    pluginEnabled: isBuiltinEnabled('builtin.terminology'),
    mode: config.mode,
    annotate: config.annotate,
    signature: config.signature,
    count: config.terms.length
  }
}

function csvCell(value: string): string {
  return `"${value.replace(/"/g, '""')}"`
}

/**
 * 生成 BabelDOC 可读的术语表 CSV：`source,target`。
 * - 目标语言为中文时：原文术语 → 规范译名；
 * - 目标语言为英文时反向使用：规范译名（中文）→ 原文术语；
 * - annotate 开启时把译文写成 `规范译名（原文术语）`，让译文正常显示术语并附上收藏的原词。
 */
export function buildGlossaryCsv(langOut: string): { csv: string; entries: number } | null {
  const config = activeTerminology()
  if (!config.enabled || config.terms.length === 0) return null
  const targetIsEnglish = /^en/i.test(langOut)
  const rows: string[] = []
  const seen = new Set<string>()
  for (const term of config.terms) {
    const rawSource = targetIsEnglish ? term.target : term.source
    const rawTarget = targetIsEnglish ? term.source : term.target
    const key = normalizeTermText(rawSource)
    if (!key || !rawTarget.trim() || seen.has(key)) continue
    seen.add(key)
    const target = config.annotate ? `${rawTarget}（${rawSource}）` : rawTarget
    rows.push(`${csvCell(rawSource)},${csvCell(target)}`)
  }
  if (rows.length === 0) return null
  return { csv: `source,target\n${rows.join('\n')}\n`, entries: rows.length }
}

export function registerTerminologyHandlers(): void {
  ipcMain.handle('terminology:list', () => readTerms())
  ipcMain.handle('terminology:save', (_event, terms: unknown) => saveTerms(terms))
  ipcMain.handle('terminology:status', () => terminologyStatus())
}
