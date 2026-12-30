// 翻译设置：引擎优先级 + 各引擎密钥，保存在本地存储，由识别/标题翻译读取。
// 注意：每次调用都直接读 localStorage（不缓存模块级快照），保证设置页保存后下一次翻译立即生效。
import { readRuntimeAiConfig } from '../ai/aiChatStore'

export type TranslationEngineId = 'google' | 'bing' | 'mymemory' | 'deepl' | 'baidu' | 'youdao' | 'ai'

/** 全文翻译（整篇 PDF）使用的引擎：free = 免费引擎（不消耗 AI 额度），ai = 复用已配置的 AI。 */
export type FullTranslateEngine = 'free' | 'ai'

export type TranslationSettings = {
  /** 引擎优先顺序（前面的先尝试）。 */
  order: TranslationEngineId[]
  deeplApiKey: string
  deeplPro: boolean
  baiduAppId: string
  baiduSecret: string
  youdaoAppId: string
  youdaoSecret: string
  /** 在阅读器中选中英文时自动弹出译文（默认开启，可在此关闭）。 */
  autoTranslateEnglish: boolean
  /** 全文翻译引擎偏好（默认 free：整篇翻译不占用 AI 额度；AI 仅用于划词/单段翻译）。 */
  fullTranslateEngine: FullTranslateEngine
  /** 引擎顺序配置版本：用于把新增引擎（如 Bing）迁移进旧版保存的顺序。 */
  engineOrderVersion: number
}

/** 当前引擎顺序配置版本；2 = 已包含 Bing。 */
const ENGINE_ORDER_VERSION = 2

export const TRANSLATION_ENGINES: Array<{
  id: TranslationEngineId
  label: string
  needsKey: boolean
  site: string
  note: string
}> = [
  { id: 'google', label: 'Google 翻译', needsKey: false, site: '', note: '免登录多端点（googleapis/google.com/google.cn），自动走系统代理' },
  { id: 'bing', label: 'Bing 翻译', needsKey: false, site: '', note: '免登录网页接口，国内可直连；偶有频率限制，自动退避' },
  { id: 'mymemory', label: 'MyMemory', needsKey: false, site: '', note: '免费接口，偶有频率限制，会自动退避；全部失败时保留原文' },
  { id: 'deepl', label: 'DeepL', needsKey: true, site: 'https://www.deepl.com/pro-api', note: '质量高，需要 DeepL API Key' },
  { id: 'baidu', label: '百度翻译', needsKey: true, site: 'https://fanyi-api.baidu.com', note: '需要 AppID + 密钥' },
  { id: 'youdao', label: '有道智云', needsKey: true, site: 'https://ai.youdao.com', note: '需要应用 ID + 应用密钥' },
  { id: 'ai', label: 'AI 翻译', needsKey: false, site: '', note: '复用上方 AI 配置调用大模型' }
]

export const TRANSLATION_CONFIG_KEY = 'citeweave.settings.translation'

const VALID_IDS: TranslationEngineId[] = ['google', 'bing', 'mymemory', 'deepl', 'baidu', 'youdao', 'ai']

const DEFAULT_SETTINGS: TranslationSettings = {
  order: ['google', 'bing', 'mymemory', 'baidu', 'youdao', 'deepl', 'ai'],
  deeplApiKey: '',
  deeplPro: false,
  baiduAppId: '',
  baiduSecret: '',
  youdaoAppId: '',
  youdaoSecret: '',
  autoTranslateEnglish: true,
  fullTranslateEngine: 'free',
  engineOrderVersion: ENGINE_ORDER_VERSION
}

/** 旧版配置没有 Bing：把 Bing 插到 Google 之后（没有 Google 时放到最前），保持「Google → Bing → 其它」的回退顺序。 */
function migrateEngineOrder(order: TranslationEngineId[]): TranslationEngineId[] {
  if (order.includes('bing')) return order
  const googleIndex = order.indexOf('google')
  const next = [...order]
  next.splice(googleIndex >= 0 ? googleIndex + 1 : 0, 0, 'bing')
  return next
}

/** 按是否允许使用 AI 计算引擎顺序：免费模式下剔除 ai，避免全篇翻译意外调用大模型消耗额度。 */
export function translationEngineOrder(
  order: TranslationEngineId[],
  allowAi: boolean
): TranslationEngineId[] {
  return allowAi ? order : order.filter((id) => id !== 'ai')
}

export function loadTranslationSettings(): TranslationSettings {
  try {
    const raw = window.localStorage.getItem(TRANSLATION_CONFIG_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS, order: [...DEFAULT_SETTINGS.order] }
    const parsed = JSON.parse(raw) as Partial<TranslationSettings>
    const rawOrder = Array.isArray(parsed.order) ? parsed.order : []
    const parsedOrder = rawOrder.filter(
      (id): id is TranslationEngineId => typeof id === 'string' && (VALID_IDS as string[]).includes(id)
    )
    const baseOrder = parsedOrder.length > 0 ? parsedOrder : [...DEFAULT_SETTINGS.order]
    const order =
      parsed.engineOrderVersion === ENGINE_ORDER_VERSION ? baseOrder : migrateEngineOrder(baseOrder)
    return {
      order,
      deeplApiKey: typeof parsed.deeplApiKey === 'string' ? parsed.deeplApiKey : '',
      deeplPro: parsed.deeplPro === true,
      baiduAppId: typeof parsed.baiduAppId === 'string' ? parsed.baiduAppId : '',
      baiduSecret: typeof parsed.baiduSecret === 'string' ? parsed.baiduSecret : '',
      youdaoAppId: typeof parsed.youdaoAppId === 'string' ? parsed.youdaoAppId : '',
      youdaoSecret: typeof parsed.youdaoSecret === 'string' ? parsed.youdaoSecret : '',
      autoTranslateEnglish: parsed.autoTranslateEnglish !== false,
      fullTranslateEngine: parsed.fullTranslateEngine === 'ai' ? 'ai' : 'free',
      engineOrderVersion: ENGINE_ORDER_VERSION
    }
  } catch {
    return { ...DEFAULT_SETTINGS, order: [...DEFAULT_SETTINGS.order] }
  }
}

export function saveTranslationSettings(settings: TranslationSettings): void {
  try {
    window.localStorage.setItem(TRANSLATION_CONFIG_KEY, JSON.stringify(settings))
  } catch {
    // 写入失败时静默
  }
}

/** 读取当前 AI 运行时（内置模型或本机 Codex / Claude CLI）对应的接口配置，供 AI 翻译与摘要等能力复用。 */
export function readAiConfigForTranslation(): {
  baseURL: string
  apiKey: string
  model: string
  runtime?: 'codex' | 'claude'
} | undefined {
  return readRuntimeAiConfig() ?? undefined
}
