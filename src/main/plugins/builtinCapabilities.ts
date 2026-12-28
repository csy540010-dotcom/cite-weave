/**
 * 内置原生能力（文献抓取 / 文章抓取）。
 *
 * 与声明式插件共用开关存储，但实现是主进程原生模块：
 * - 不加载、不执行任何外部脚本；
 * - 开关与设置保存在 userData/plugins/builtin-capabilities.json；
 * - 文献抓取与文章抓取属于内置浏览器插件（scope: 'browser'），
 *   只在浏览器工具栏「插件」浮层显示与开关，不在应用插件页列出；
 * - 其他主进程模块调用 isBuiltinEnabled 判断功能是否允许使用；
 * - 桌面启动器已拆为官方可选插件，不再属于内置能力。
 */
import { app, ipcMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  BuiltinCapability,
  BuiltinCapabilityDefinition,
  BuiltinCapabilityId,
  PluginSettingDefinition,
  PluginSettingValues
} from '../../shared/pluginTypes'

const STATE_FILE = 'builtin-capabilities.json'

export const BUILTIN_CAPABILITIES: BuiltinCapabilityDefinition[] = [
  {
    id: 'builtin.literature-clipper',
    name: '文献抓取',
    version: '1.0.0',
    description: 'Zotero 风格的文献抓取：只抓取文献题录（题目、作者、年份、期刊/会议/学位授予单位、DOI、ISSN、卷期页码、摘要、关键词），支持知网、万方、维普、百度学术等中文文献页与 PubMed、ScienceDirect、Springer、Wiley、IEEE、arXiv 等英文文献页；免费开放获取的页面自动抓取 PDF 附件，付费/无 PDF 页面仅保存当前页面截图作为替代附件，并在详情中提供原页跳转。只抓取当前已打开且可浏览的页面，不批量爬取、不绕过登录或付费限制。',
    author: 'Cite Weave',
    category: '文献管理',
    scope: 'browser',
    surface: '内置浏览器 · 插件',
    settings: [
      {
        key: 'includeAttachment',
        label: '保存附件（PDF 或截图）',
        type: 'boolean',
        default: true,
        description: '页面提供免费开放获取的 PDF 时保存 PDF；付费墙或没有 PDF 时改为保存当前页面截图（PNG）作为替代附件；无法保存时保留提示，不伪造附件'
      },
      {
        key: 'enrichMetadata',
        label: '缺失字段在线补全',
        type: 'boolean',
        default: true,
        description: '页面题录缺少作者、期刊、摘要等字段时，按 DOI / 标题查询 Crossref、OpenAlex 与中文数据源（PubScholar 等）补全；只补充缺失字段，不覆盖页面已识别的值'
      }
    ]
  },
  {
    id: 'builtin.article-clipper',
    name: '文章抓取',
    version: '1.0.0',
    description: '抓取小红书这类图文/视频帖子与文章：提取标题、作者、发布时间、正文、标签与全部图片；视频笔记不下载视频文件，只读取字幕文稿补进正文，再由全局 AI助手生成「视频总结」与关键词，保存到文章库（未配置 AI 时保留字幕原文并提示配置，不伪造总结）。只抓取当前已打开且可浏览的页面，不批量爬取、不绕过登录或反爬限制。',
    author: 'Cite Weave',
    category: '其他',
    scope: 'browser',
    surface: '内置浏览器 · 插件',
    settings: [
      {
        key: 'includeImages',
        label: '保存图片附件',
        type: 'boolean',
        default: true,
        description: '抓取时下载页面图片并保存到本地附件目录'
      },
      {
        key: 'maxImages',
        label: '最多抓取图片数',
        type: 'number',
        default: 30,
        description: '单次抓取最多保存的图片数量（1–60）；小红书图文建议保留 30 张以上以覆盖全部图片'
      },
      {
        key: 'includeVideos',
        label: '读取视频字幕（生成视频总结）',
        type: 'boolean',
        default: true,
        description: '小红书视频笔记会读取页面自带字幕并转为正文文稿，供 AI 生成「视频总结」；只记录视频时长/分辨率，不下载视频文件。关闭后只保存标题、文案与图片'
      }
    ]
  },
  {
    id: 'builtin.terminology',
    name: '术语集',
    version: '1.1.0',
    description:
      '专业术语收集与统一翻译：在阅读器左侧栏「术语集」中收藏「原文术语 → 规范译名」，并在「术语版 / 对照版 / 仅收藏」三种方式间切换；划词翻译弹层与全文翻译会按所选方式只显示术语译文、同时对照术语译文与普通译文，或只收藏而不改变原文翻译。修改术语或使用方式后旧译文会自动失效，重新翻译即可按新术语生成。',
    author: 'Cite Weave',
    category: '阅读增强',
    surface: '阅读器左侧栏 · 划词翻译 · 全文翻译',
    settings: [
      {
        key: 'mode',
        label: '术语集使用方式',
        type: 'select',
        default: 'compare',
        options: ['term-only', 'compare', 'collect-only'],
        optionLabels: {
          'term-only': '术语版（只显示套用术语后的译文）',
          compare: '对照版（术语译文与普通译文同时显示）',
          'collect-only': '仅收藏（只收藏术语，翻译照旧）'
        },
        description:
          '与阅读器左侧栏「术语集」里的三个按钮同步：术语版只显示套用术语表后的结果；对照版额外显示不使用术语的普通译文；仅收藏则只保存术语、不改变任何翻译'
      },
      // 兼容 1.0 版本保存的开关：mode 未设置时由它们推导使用方式，不再在设置表单中展示。
      {
        key: 'applyToTranslation',
        label: '全文翻译时应用术语表',
        type: 'boolean',
        default: true,
        hidden: true,
        description: '旧版设置：开启后全文翻译应用术语表；现由「术语集使用方式」替代'
      },
      {
        key: 'annotateSourceTerm',
        label: '译文术语后附原文术语',
        type: 'boolean',
        default: true,
        hidden: true,
        description: '旧版设置：开启后译文中术语附原文；现由「术语集使用方式」替代'
      }
    ]
  },
]
// 内容总结已并入全局 AI助手，不再作为独立插件或内置能力。

type BuiltinStateEntry = { enabled: boolean; values: PluginSettingValues }
type BuiltinStateFile = { version: 1; capabilities: Record<string, BuiltinStateEntry> }

export function findBuiltinDefinition(id: string): BuiltinCapabilityDefinition | undefined {
  return BUILTIN_CAPABILITIES.find((item) => item.id === id)
}

function statePath(): string {
  return join(app.getPath('userData'), 'plugins', STATE_FILE)
}

function defaultValues(definition: BuiltinCapabilityDefinition): PluginSettingValues {
  const values: PluginSettingValues = {}
  for (const setting of definition.settings) values[setting.key] = setting.default ?? ''
  return values
}

function readState(): BuiltinStateFile {
  const file = statePath()
  if (!existsSync(file)) return { version: 1, capabilities: {} }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<BuiltinStateFile> | null
    if (!parsed || typeof parsed !== 'object' || !parsed.capabilities || typeof parsed.capabilities !== 'object') {
      return { version: 1, capabilities: {} }
    }
    return { version: 1, capabilities: parsed.capabilities as Record<string, BuiltinStateEntry> }
  } catch {
    return { version: 1, capabilities: {} }
  }
}

function writeState(state: BuiltinStateFile): void {
  const file = statePath()
  mkdirSync(join(app.getPath('userData'), 'plugins'), { recursive: true })
  const temporary = `${file}.tmp`
  writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8')
  renameSync(temporary, file)
}

function normalizeStoredValue(definition: PluginSettingDefinition, value: unknown): string | boolean | number {
  const fallback = definition.default ?? (definition.type === 'boolean' ? false : definition.type === 'number' ? 0 : '')
  if (definition.type === 'boolean') return typeof value === 'boolean' ? value : Boolean(fallback)
  if (definition.type === 'number') {
    return typeof value === 'number' && Number.isFinite(value) ? value : Number(fallback) || 0
  }
  if (definition.type === 'select') {
    const text = typeof value === 'string' && (definition.options ?? []).includes(value)
      ? value
      : String(fallback)
    return text
  }
  return typeof value === 'string' ? value : String(fallback)
}

/** 旧版内置能力 ID 迁移：原「网页抓取」拆分后由「文章抓取」承接其开关与图片设置。 */
const LEGACY_ALIASES: Partial<Record<BuiltinCapabilityId, string>> = {
  'builtin.article-clipper': 'builtin.web-clipper'
}

function toCapability(
  definition: BuiltinCapabilityDefinition,
  state: BuiltinStateFile
): BuiltinCapability {
  const legacyId = LEGACY_ALIASES[definition.id]
  const saved = state.capabilities[definition.id] ?? (legacyId ? state.capabilities[legacyId] : undefined)
  const values = defaultValues(definition)
  for (const setting of definition.settings) {
    if (saved?.values && setting.key in saved.values) {
      values[setting.key] = normalizeStoredValue(setting, saved.values[setting.key])
    }
  }
  return {
    ...definition,
    enabled: saved?.enabled ?? true,
    values
  }
}

export function listBuiltinCapabilities(): BuiltinCapability[] {
  const state = readState()
  return BUILTIN_CAPABILITIES.map((definition) => toCapability(definition, state))
}

export function getBuiltinCapability(id: string): BuiltinCapability | undefined {
  const definition = findBuiltinDefinition(id)
  if (!definition) return undefined
  return toCapability(definition, readState())
}

export function isBuiltinEnabled(id: BuiltinCapabilityId): boolean {
  const definition = findBuiltinDefinition(id)
  if (!definition) return false
  return toCapability(definition, readState()).enabled
}

export function getBuiltinSetting<T extends string | boolean | number>(
  id: BuiltinCapabilityId,
  key: string
): T | undefined {
  const capability = getBuiltinCapability(id)
  if (!capability) return undefined
  return capability.values[key] as T | undefined
}

/** 只读取用户实际保存过的设置值（不含默认值），用于旧版设置迁移与兼容判断。 */
export function getSavedBuiltinSetting(id: BuiltinCapabilityId, key: string): unknown {
  const state = readState()
  const entry = state.capabilities[id] ?? (LEGACY_ALIASES[id] ? state.capabilities[LEGACY_ALIASES[id] as string] : undefined)
  const values = entry?.values
  return values && key in values ? values[key] : undefined
}

export function setBuiltinEnabled(id: string, enabled: boolean): BuiltinCapability {
  const definition = findBuiltinDefinition(id)
  if (!definition) throw new Error('未找到该内置能力。')
  const state = readState()
  const previous = state.capabilities[id]
  state.capabilities[id] = {
    enabled: Boolean(enabled),
    values: previous?.values ?? defaultValues(definition)
  }
  writeState(state)
  return toCapability(definition, state)
}

export function saveBuiltinSettings(id: string, values: PluginSettingValues): BuiltinCapability {
  const definition = findBuiltinDefinition(id)
  if (!definition) throw new Error('未找到该内置能力。')
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error('设置格式无效。')
  const state = readState()
  const previous = state.capabilities[id]
  const merged: PluginSettingValues = {
    ...defaultValues(definition),
    ...(previous?.values ?? {})
  }
  for (const setting of definition.settings) {
    if (!(setting.key in values)) continue
    const value = values[setting.key]
    if (setting.type === 'boolean' && typeof value !== 'boolean') {
      throw new Error(`${setting.label} 需要布尔值。`)
    }
    if (setting.type === 'number') {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`${setting.label} 需要数字。`)
      }
      merged[setting.key] = value
      continue
    }
    if (setting.type === 'string' && typeof value !== 'string') {
      throw new Error(`${setting.label} 需要文本。`)
    }
    if (setting.type === 'select' && !(setting.options ?? []).includes(String(value))) {
      throw new Error(`${setting.label} 的选项无效。`)
    }
    merged[setting.key] = value
  }
  state.capabilities[id] = {
    enabled: previous?.enabled ?? true,
    values: merged
  }
  writeState(state)
  return toCapability(definition, state)
}

export function registerBuiltinCapabilityHandlers(): void {
  ipcMain.handle('builtin:list', () => listBuiltinCapabilities())

  ipcMain.handle('builtin:set-enabled', (_event, payload: { id: string; enabled: boolean }) => {
    if (!payload || typeof payload.id !== 'string') throw new Error('内置能力 ID 无效。')
    return setBuiltinEnabled(payload.id, Boolean(payload.enabled))
  })

  ipcMain.handle('builtin:save-settings', (_event, payload: { id: string; values: PluginSettingValues }) => {
    if (!payload || typeof payload.id !== 'string') throw new Error('内置能力 ID 无效。')
    return saveBuiltinSettings(payload.id, payload.values)
  })
}
