/**
 * 文本批注（类 WPS 文本框）的整框字号档位：
 * - 字号用 8 ~ 36 的「档位」表示，默认 fontScale = 1 对应档位 10；
 * - 真实字号仍以 fontScale 存储（兼容旧批注），拖动文本框缩放时不再改 fontScale。
 */
export const TEXT_ANNOTATION_FONT_SIZES = [8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 36] as const

export function clampTextFontScale(value: number): number {
  return Math.round(Math.min(4, Math.max(0.3, value)) * 100) / 100
}

export function textFontSizeToScale(size: number): number {
  return clampTextFontScale(size / 10)
}

export function textFontScaleToSize(fontScale: number | undefined): number {
  const scale = fontScale && fontScale > 0 ? fontScale : 1
  return Math.round(clampTextFontScale(scale) * 10)
}
