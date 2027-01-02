/**
 * 官方可选插件「链接解读」（official.link-reader）的服务端实现。
 *
 * 与内置浏览器「文章抓取」做同一件事，但入口是粘贴链接而不是当前页面：
 * 用内置浏览器的隔离会话打开链接 → 抓取标题/作者/正文/图片与视频字幕文稿
 * → 调用全局 AI助手对文章做「理解性整理」（视频按字幕整理） → 保存到「文章库」。
 * 视频笔记只读取字幕文稿，不下载、不保存视频文件。
 *
 * 安全边界：
 * - 未安装 / 禁用 official.link-reader 时直接拒绝；
 * - 只处理用户显式粘贴的单个 http(s) 链接，不批量爬取、不绕过登录或验证码；
 * - 内容只保存在本地文章库，只有用户已在设置中配置 AI 接口时才会把文本发给 AI。
 */
import { ipcMain } from 'electron'
import { LINK_IMPORT_CANCELLED } from '../../shared/clippingTypes'
import type { LinkReaderRequest, LinkReaderResult } from '../../shared/clippingTypes'
import { OFFICIAL_PLUGIN_IDS } from '../../shared/pluginTypes'
import { getOfficialPluginSetting, isOfficialPluginEnabled } from '../plugins/pluginManager'
import { captureArticlePage, summarizeClip } from './clippingService'
import { discardClipImages, listClips, saveClip } from './clippingStore'
import { parseHttpUrl, siteLabelFor, waitForPage } from './linkImportService'

/** 用户点「取消」的请求 ID；转换结束时立即清理。 */
const cancelledRequests = new Set<string>()

/** 链接归一化：忽略跟踪参数（小红书 xsec_token、utm_* 等）与末尾斜杠，用于判断是否为同一篇文章。 */
const TRACKING_PARAMS = new Set([
  'xsec_token',
  'xsec_source',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'spm',
  'from',
  'share_token',
  'scene',
  'chksm',
  'sessionid',
  'isappinstalled'
])

function normalizedClipUrl(value: string): string {
  try {
    const parsed = new URL(value.trim())
    if (!/^https?:$/.test(parsed.protocol)) return ''
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '')
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    const params: string[] = []
    parsed.searchParams.forEach((paramValue, key) => {
      if (TRACKING_PARAMS.has(key.toLowerCase())) return
      params.push(`${key}=${paramValue}`)
    })
    params.sort()
    return `${host}${pathname}${params.length > 0 ? `?${params.join('&')}` : ''}`
  } catch {
    return ''
  }
}

function sameClipUrl(a: string, b: string): boolean {
  if (!a || !b) return false
  if (a.trim() === b.trim()) return true
  const left = normalizedClipUrl(a)
  const right = normalizedClipUrl(b)
  return Boolean(left && right && left === right)
}

function clampSummaryLength(value: unknown): '简短' | '适中' | '详细' {
  return value === '简短' || value === '详细' ? value : '适中'
}

export async function interpretLink(
  payload: Partial<LinkReaderRequest>,
  onProgress?: (text: string) => void
): Promise<LinkReaderResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.linkReader)) {
    throw new Error('「链接解读」插件未安装或已禁用，请先在插件社区下载并启用。')
  }
  const requestId = typeof payload?.requestId === 'string' && payload.requestId ? payload.requestId : undefined
  if (requestId) cancelledRequests.delete(requestId)
  const shouldAbort = (): boolean => Boolean(requestId && cancelledRequests.has(requestId))
  const url = parseHttpUrl(payload?.url)
  const progress = (text: string) => {
    try {
      onProgress?.(text)
    } catch {
      /* 进度通知失败不影响主流程 */
    }
  }
  try {
    progress('正在打开页面…')
    await waitForPage(url, shouldAbort)
    if (shouldAbort()) throw new Error(LINK_IMPORT_CANCELLED)
    progress('正在读取正文并拍摄整页快照…')

    const maxImagesRaw = getOfficialPluginSetting<number>(OFFICIAL_PLUGIN_IDS.linkReader, 'maxImages')
    const maxImages = Number.isFinite(maxImagesRaw) ? Math.min(60, Math.max(0, Number(maxImagesRaw))) : 30
    const includeVideos = getOfficialPluginSetting<boolean>(OFFICIAL_PLUGIN_IDS.linkReader, 'includeVideos') !== false
    const summaryLength = clampSummaryLength(
      payload?.summaryLength ??
        getOfficialPluginSetting<string>(OFFICIAL_PLUGIN_IDS.linkReader, 'summaryLength')
    )

    // 文章内容以「整页快照（长截图）」呈现（类似 Zotero 的网页快照），不再逐张下载网页配图。
    const draft = await captureArticlePage({
      maxImages: Math.max(1, maxImages),
      includeImages: false,
      includeVideos,
      includeSnapshot: true,
      shouldAbort,
      onProgress: (text) => progress(text)
    })
    if (shouldAbort()) throw new Error(LINK_IMPORT_CANCELLED)
    progress('正在整理内容…')

    const host = url.hostname.replace(/^www\./i, '')
    const siteLabel = siteLabelFor(url.hostname) || host
    const title = (draft.title || url.toString()).trim()
    const bodyText = (draft.text || draft.description || '').trim()
    const isVideo = Boolean(draft.video) || /【视频字幕\s*·/.test(draft.text || '')

    // AI 总结：配置了 AI 才调用；失败不阻塞保存，由面板提示原因，原文仍会进入文章库。
    const ai = payload?.ai
    const aiReady = Boolean(
      ai &&
        ((ai.runtime === 'codex' || ai.runtime === 'claude') ||
          (ai.baseURL && ai.apiKey && ai.model))
    )
    let summary = ''
    let summaryGeneratedAt: string | undefined
    let summaryError: string | undefined
    const tags = [...draft.tags]
    // 来源标签识别：公众号文章自动补上「公众号」标签（去重）。
    if (
      siteLabel === '微信公众号' &&
      !tags.some((tag) => tag === '公众号' || tag === '微信公众号')
    ) {
      tags.push('公众号')
    }
    if (aiReady && ai && (title || bodyText)) {
      try {
        progress('正在整理文章内容…')
        const result = await summarizeClip({
          title,
          text: bodyText,
          tags,
          video: isVideo,
          ai,
          summaryLength,
          summaryLanguage: payload?.summaryLanguage
        })
        summary = result.summary
        summaryGeneratedAt = new Date().toISOString()
        if (tags.length === 0 && result.keywords.length > 0) {
          tags.push(...result.keywords.slice(0, 12))
        }
      } catch (error) {
        summaryError = error instanceof Error ? error.message : String(error)
      }
    }
    if (shouldAbort()) throw new Error(LINK_IMPORT_CANCELLED)
    progress('正在保存到文章库…')

    // 同一篇文章再次解读：复用旧的剪藏 ID，原地更新正文与整页快照（不新建重复条目）；
    // 新抓取既没拿到快照也没拿到配图时保留旧的，避免把已有内容清空。
    const existingClip = listClips().find((item) => sameClipUrl(item.url, draft.url))
    const draftId = existingClip ? existingClip.draftId : draft.draftId
    const snapshot = draft.snapshot ?? existingClip?.snapshot
    const keepOldImages =
      Boolean(existingClip && existingClip.images.length > 0) &&
      draft.images.length === 0 &&
      !draft.snapshot
    const images = keepOldImages && existingClip ? existingClip.images : draft.images
    const record = saveClip({
      draftId,
      libraryRecordId: existingClip?.libraryRecordId,
      title,
      url: draft.url,
      site: draft.site,
      author: draft.author,
      publishedAt: draft.publishedAt,
      description: draft.description,
      text: draft.text,
      selection: draft.selection,
      tags,
      images,
      failedImages: draft.failedImages,
      ...(snapshot ? { snapshot } : {}),
      video: draft.video,
      summary,
      summaryGeneratedAt,
      summaryError,
      destination: 'notes'
    })
    // 被新内容替换掉的旧配图 / 旧快照从附件目录清理（仍被其它剪藏引用的文件不会被删）。
    if (existingClip) {
      const keptPaths = new Set<string>(record.images.map((image) => image.path))
      if (record.snapshot) keptPaths.add(record.snapshot.path)
      const stalePaths = [
        ...existingClip.images.map((image) => image.path),
        ...(existingClip.snapshot ? [existingClip.snapshot.path] : [])
      ].filter((path) => !keptPaths.has(path))
      if (stalePaths.length > 0) discardClipImages(stalePaths)
    }
    return {
      ...record,
      siteLabel,
      host,
      summaryGenerated: Boolean(summary)
    }
  } finally {
    if (requestId) cancelledRequests.delete(requestId)
  }
}

export function registerLinkReaderHandlers(): void {
  ipcMain.handle('link-reader:interpret', (event, payload: unknown) => {
    const input = payload && typeof payload === 'object' ? (payload as Partial<LinkReaderRequest>) : {}
    const requestId = typeof input.requestId === 'string' ? input.requestId : ''
    const sendProgress = (text: string): void => {
      try {
        if (!event.sender.isDestroyed()) {
          event.sender.send('link-reader:progress', { requestId, text })
        }
      } catch {
        /* 窗口已关闭时忽略 */
      }
    }
    return interpretLink(input, sendProgress)
  })
  ipcMain.handle('link-reader:cancel', (_event, requestId: unknown) => {
    if (typeof requestId === 'string' && requestId) cancelledRequests.add(requestId)
    return { ok: true }
  })
}
