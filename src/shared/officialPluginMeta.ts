import { OFFICIAL_PLUGIN_IDS } from './pluginTypes'

/**
 * 官方可选插件的一句话说明，插件社区、插件详情页和主进程都从这里取，避免多处文案不一致。
 * 只写「它做什么」，安全边界与实验性细节放到文档里，不在界面堆成长段文字。
 */
export const OFFICIAL_PLUGIN_DESCRIPTIONS: Record<string, string> = {
  [OFFICIAL_PLUGIN_IDS.linkToMarkdown]: '把公众号、小红书、B 站等文章链接保存为 Markdown 笔记。',
  [OFFICIAL_PLUGIN_IDS.linkReader]:
    '粘贴文章或视频链接，自动读取正文与视频字幕，由 AI 生成总结（视频笔记生成视频总结）并保存到文章库；与内置浏览器「文章抓取」相同的解读效果，但不需要打开浏览器。',
  [OFFICIAL_PLUGIN_IDS.desktopLauncher]: '把常用程序映射到右侧边栏，随时切换。',
  [OFFICIAL_PLUGIN_IDS.citationMacroHelper]: '检测 Word / WPS 宏，支持 Ctrl+Alt+Shift+C 在文档里选文献。'
}
