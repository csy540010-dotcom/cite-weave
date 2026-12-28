/**
 * 官方可选插件「链接转资料」的服务端实现（实验版）。
 *
 * 安全边界：
 * - 未安装 / 禁用 official.link-to-markdown 时，所有 IPC 直接拒绝；
 * - 只处理用户显式粘贴的 http(s) 链接，不批量爬取、不绕过登录或验证码；
 * - 使用内置浏览器的隔离会话解析当前页面，不复用主浏览器 Profile；
 * - 正文默认只保存到本地笔记库，不发送给 AI 或云端转换服务。
 */
import { ipcMain } from 'electron'
import { LINK_IMPORT_CANCELLED } from '../../shared/clippingTypes'
import type { ClipCaptureDraft, LinkImportResult } from '../../shared/clippingTypes'
import { OFFICIAL_PLUGIN_IDS } from '../../shared/pluginTypes'
import { getOfficialPluginSetting, isOfficialPluginEnabled } from '../plugins/pluginManager'
import { getGeneralBrowser } from '../community/generalBrowser'
import { captureArticlePage } from './clippingService'
import { saveClip } from './clippingStore'

const SUPPORTED_SITES = [
  { id: 'wechat', label: '微信公众号', pattern: /(^|\.)mp\.weixin\.qq\.com$/i },
  { id: 'xiaohongshu', label: '小红书', pattern: /(^|\.)(xiaohongshu\.com|xhslink\.com)$/i },
  { id: 'bilibili', label: '哔哩哔哩', pattern: /(^|\.)(bilibili\.com|b23\.tv)$/i }
] as const

/** 用户点「取消」的请求 ID；转换结束时立即清理，避免长期占用内存。 */
const cancelledRequests = new Set<string>()

export function parseHttpUrl(raw: unknown): URL {
  if (typeof raw !== 'string' || !raw.trim()) throw new Error('请填写要转换的链接。')
  const input = raw.trim()
  // 小红书/公众号的分享文案常常是「标题 + 链接 + 去XX逛逛」，这里直接提取其中的 http(s) 链接。
  const match = input.match(/https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&()*+,;=%]+/i)
  let candidate = match ? match[0] : input
  candidate = candidate.replace(/[,.;:!?)\]]+$/, '')
  let url: URL
  try {
    url = new URL(candidate)
  } catch {
    throw new Error('链接格式无效，请填写完整的 http(s) 地址，或直接粘贴分享文案。')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http(s) 链接。')
  }
  return url
}

export function siteLabelFor(host: string): string {
  return SUPPORTED_SITES.find((site) => site.pattern.test(host))?.label ?? ''
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitForPage(url: URL, shouldAbort?: () => boolean): Promise<void> {
  const browser = getGeneralBrowser()
  // 没有先打开浏览器面板时 this.view 为空，navigate() 会静默跳过加载。
  // 这里创建一个 0×0 隐藏视图，确保链接转资料不依赖用户先打开浏览器。
  browser.ensureBackgroundView()
  browser.navigate(url.toString())
  const startedAt = Date.now()
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (shouldAbort?.()) throw new Error(LINK_IMPORT_CANCELLED)
    await delay(400)
    if (shouldAbort?.()) throw new Error(LINK_IMPORT_CANCELLED)
    const state = browser.getState()
    if (state.error) {
      throw new Error(
        `页面打开失败：${state.error.description || state.error.url}。请确认链接可访问，或该文章是否需要登录。`
      )
    }
    const current = browser.currentUrl()
    if (!current.startsWith('http')) continue
    if (!state.loading) return
    // 公众号等站点整页资源（大量图片/脚本）加载很久才会 loading=false；
    // 只要正文容器已经出现并且属于目标站点，就提前进入抓取，不必等所有图片加载完。
    if (Date.now() - startedAt > 2000) {
      let sameHost = false
      try {
        sameHost = new URL(current).hostname === url.hostname
      } catch {
        sameHost = false
      }
      if (sameHost) {
        try {
          const ready = await browser.runPageScript(
            `(function () {
              var root = document.querySelector('#js_content, .rich_media_content, article, main, [role="main"]');
              return Boolean(root && String(root.innerText || root.textContent || '').trim().length > 120);
            })()`
          )
          if (ready === true) return
        } catch {
          /* 页面仍在切换时忽略，下一轮再判断 */
        }
      }
    }
  }
  throw new Error('页面加载超时：链接可能需要登录、已失效或被站点拦截，请确认后重试。')
}

function escapeMarkdown(value: string): string {
  return value.replace(/([\\`*_{}[\]()#+\-.!])/g, '\\$1')
}

function buildMarkdown(draft: ClipCaptureDraft, siteLabel: string): string {
  const lines: string[] = [
    `# ${draft.title || '未命名链接资料'}`,
    '',
    `- 来源：${siteLabel} · [原文](${draft.url})`,
    `- 插件：链接转资料（实验版，本地解析）`
  ]
  if (draft.author) lines.push(`- 作者：${draft.author}`)
  if (draft.publishedAt) lines.push(`- 发布时间：${draft.publishedAt}`)
  if (draft.tags.length > 0) lines.push(`- 标签：${draft.tags.map((tag) => escapeMarkdown(tag)).join('、')}`)
  lines.push('')
  if (draft.description) {
    lines.push('> ' + draft.description.replace(/\n+/g, ' ').trim(), '')
  }
  const isVideoTranscript = /【视频字幕\s*·/.test(draft.text)
  lines.push(isVideoTranscript ? '## 正文（笔记文案与视频字幕文稿）' : '## 正文', '')
  lines.push(draft.text.trim() || '（未能解析出正文文本，请检查页面是否需要登录。）')
  if (draft.images.length > 0) {
    lines.push('', '## 图片', '')
    for (const image of draft.images) {
      lines.push(`![${escapeMarkdown(image.fileName)}](${image.sourceUrl || image.path})`, '')
    }
  }
  const videoMeta = [
    draft.video?.durationSec ? `时长 ${Math.floor(draft.video.durationSec / 60)} 分 ${draft.video.durationSec % 60} 秒` : '',
    draft.video?.width && draft.video?.height ? `${draft.video.width}×${draft.video.height}` : ''
  ].filter(Boolean)
  if (videoMeta.length > 0) {
    lines.push('', '## 视频信息', '', `- ${videoMeta.join(' · ')}（不保存视频文件，正文为字幕文稿，可在文章库中生成视频总结）`)
  }
  return lines.join('\n').slice(0, 500_000)
}

export async function convertLinkToMarkdown(
  rawUrl: unknown,
  requestId?: string
): Promise<LinkImportResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.linkToMarkdown)) {
    throw new Error('「链接转资料」插件未安装或已禁用，请先在社区下载并安装官方插件。')
  }
  if (requestId) cancelledRequests.delete(requestId)
  const shouldAbort = (): boolean => Boolean(requestId && cancelledRequests.has(requestId))
  const url = parseHttpUrl(rawUrl)
  const siteLabel = siteLabelFor(url.hostname)
  if (!siteLabel) {
    throw new Error('实验版目前支持微信公众号、小红书与哔哩哔哩链接。')
  }
  try {
    await waitForPage(url, shouldAbort)
    if (shouldAbort()) throw new Error(LINK_IMPORT_CANCELLED)
    const maxImagesRaw = getOfficialPluginSetting<number>(OFFICIAL_PLUGIN_IDS.linkToMarkdown, 'maxImages')
    const includeImages =
      getOfficialPluginSetting<boolean>(OFFICIAL_PLUGIN_IDS.linkToMarkdown, 'includeImages') !== false
    const maxImages = Number.isFinite(maxImagesRaw) ? Math.min(60, Math.max(0, Number(maxImagesRaw))) : 30
    const includeVideos = getOfficialPluginSetting<boolean>(OFFICIAL_PLUGIN_IDS.linkToMarkdown, 'includeVideos') !== false
    const draft = await captureArticlePage({ maxImages, includeImages, includeVideos, shouldAbort })
    if (shouldAbort()) throw new Error(LINK_IMPORT_CANCELLED)
    const markdown = buildMarkdown(draft, siteLabel)
    const record = saveClip({
      draftId: draft.draftId,
      title: draft.title,
      url: draft.url,
      site: draft.site,
      author: draft.author,
      publishedAt: draft.publishedAt,
      description: draft.description,
      text: markdown,
      selection: draft.selection,
      tags: [...draft.tags, siteLabel, '链接转资料'],
      images: draft.images,
      failedImages: draft.failedImages,
      ...(draft.snapshot ? { snapshot: draft.snapshot } : {}),
      video: draft.video,
      summary: '',
      destination: 'notes'
    })
    return { ...record, siteLabel, markdownLength: markdown.length }
  } finally {
    if (requestId) cancelledRequests.delete(requestId)
  }
}

export function registerLinkImportHandlers(): void {
  ipcMain.handle('link-import:convert', (_event, payload: unknown) => {
    const url = typeof payload === 'string'
      ? payload
      : payload && typeof payload === 'object'
        ? (payload as Record<string, unknown>).url
        : ''
    const requestId = payload && typeof payload === 'object'
      ? (payload as Record<string, unknown>).requestId
      : undefined
    return convertLinkToMarkdown(url, typeof requestId === 'string' ? requestId : undefined)
  })

  // 取消只标记请求 ID；正在等待的页面加载 / 图片下载循环会在下一个检查点退出。
  ipcMain.handle('link-import:cancel', (_event, requestId: unknown) => {
    if (typeof requestId === 'string' && requestId) cancelledRequests.add(requestId)
    return { ok: true }
  })
}
