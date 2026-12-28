// 标题语言切换：翻译结果单独保存，绝不覆盖原始识别标题。
// 翻译服务使用 MyMemory 公开免费接口（无需 API Key），由主进程发起以避免 CORS。

export type TitleLanguage = 'auto' | 'zh' | 'en'

export const TITLE_LANGUAGE_OPTIONS: Array<{ value: TitleLanguage; label: string }> = [
  { value: 'auto', label: '自动（原始识别）' },
  { value: 'zh', label: '中文' },
  { value: 'en', label: 'English' }
]

/** 粗略判断标题主语言，用于"目标语言与原文一致时直接复用原文"。 */
export function detectTitleLanguage(title: string): 'zh' | 'en' {
  const cjk = (title.match(/[\u4e00-\u9fff]/g) ?? []).length
  const latin = (title.match(/[A-Za-z]/g) ?? []).length
  // 中文标题字数权重更高，避免少量中文字符就误判。
  return cjk * 2 >= latin ? 'zh' : 'en'
}

/**
 * 翻译服务降级判定：主进程在所有引擎失败时不会抛错，而是返回「原文 + 暂不可用来源」，
 * 这类结果绝不能当译文写入缓存，否则会把原文永久钉死成「译文」。
 */
export function isDegradedTranslation(
  original: string,
  result: { translatedText?: string; source?: string; degraded?: boolean } | null | undefined
): boolean {
  if (!result) return true
  if (result.degraded) return true
  const text = (result.translatedText ?? '').trim()
  if (!text) return true
  if (text === original.trim()) return true
  return (result.source ?? '').includes('暂不可用')
}

/** 缓存键：同一篇文献、同一目标语言、同一原文只翻译一次。 */
export function translationCacheKey(title: string, target: 'zh' | 'en'): string {
  return `${target}:${title}`
}

export type TranslationResult = {
  translatedText: string
  source: string
  error?: string
}

/** 真实调用主进程翻译接口；失败时抛出，由调用方降级为原始标题。 */
export async function translateTitle(
  title: string,
  target: 'zh' | 'en'
): Promise<TranslationResult> {
  const langpair = target === 'zh' ? 'en|zh-CN' : 'zh-CN|en'
  return window.api.translateTitle({ text: title, langpair })
}

/** 选择实际展示的标题：自动模式永远返回原始标题。 */
export function resolveDisplayTitle(
  original: string,
  language: TitleLanguage | undefined,
  translations: Record<string, string> | undefined
): { text: string; isTranslation: boolean; unavailable: boolean } {
  const lang = language ?? 'auto'
  if (lang === 'auto' || !original) {
    return { text: original, isTranslation: false, unavailable: false }
  }
  if (detectTitleLanguage(original) === lang) {
    return { text: original, isTranslation: false, unavailable: false }
  }
  const cached = translations?.[translationCacheKey(original, lang)]
  if (cached) return { text: cached, isTranslation: true, unavailable: false }
  return { text: original, isTranslation: false, unavailable: true }
}
