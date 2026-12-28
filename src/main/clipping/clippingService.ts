/**
 * 内置浏览器抓取服务：
 * - 文章抓取（内置浏览器「插件」→「文章抓取」）：提取小红书式图文帖子/网页正文、标签与图片，
 *   视频笔记只读取字幕文稿（不下载视频文件），保存到文章库并可用全局 AI助手生成视频整理与关键词；
 * - 文献抓取（内置浏览器「插件」→「文献抓取」）：见 literatureService.ts（题录 + PDF + 原页链接）；
 * - 图片下载沿用浏览器会话（保留登录态与 Referer，失败逐张计数）。
 *
 * 只处理用户当前打开且可查看的页面，不提供批量爬取、登录绕过或反爬规避。
 */
import { ipcMain } from 'electron'
import { runCliCompletion } from '../ai/cliRuntime'
import { readAttachment, saveAttachment } from '../attachments/attachmentStore'
import { getGeneralBrowser } from '../community/generalBrowser'
import { getBuiltinSetting, isBuiltinEnabled } from '../plugins/builtinCapabilities'
import { LINK_IMPORT_CANCELLED } from '../../shared/clippingTypes'
import type {
  ClipCaptureDraft,
  ClipImageRef,
  ClipSaveInput,
  ClipSnapshotRef,
  ClipSummaryInput,
  ClipSummaryResult,
  ClipUpdatePatch,
  ClipVideoInfo
} from '../../shared/clippingTypes'
import {
  buildPageExtractorScript,
  type RawPageCapture,
  type RawPageSubtitle,
  type RawPageVideo
} from './pageExtractor'
import { deleteClip, discardClipImages, listClips, saveClip, updateClip } from './clippingStore'
import { captureCurrentLiterature } from './literatureService'
import { snapshotToPdf } from './snapshotPdf'

const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024
const SUMMARY_TIMEOUT_MS = 120_000
const SUMMARY_TEXT_LIMIT = 32_000

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.round(num)))
}

function extensionFor(contentType: string, url: string): string {
  const ct = contentType.toLowerCase()
  if (ct.includes('png')) return 'png'
  if (ct.includes('webp')) return 'webp'
  if (ct.includes('gif')) return 'gif'
  if (ct.includes('avif')) return 'avif'
  if (ct.includes('jpeg') || ct.includes('jpg')) return 'jpg'
  if (ct.includes('svg')) return 'svg'
  try {
    const match = new URL(url).pathname.match(/\.(png|jpe?g|webp|gif|avif)$/i)
    if (match) return match[1].toLowerCase().replace('jpeg', 'jpg')
  } catch {
    /* ignore */
  }
  return 'jpg'
}

function decodeDataUrl(url: string): { bytes: Uint8Array; contentType: string } | null {
  const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i.exec(url)
  if (!match) return null
  try {
    const bytes = new Uint8Array(Buffer.from(match[2], 'base64'))
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null
    return { bytes, contentType: match[1] }
  } catch {
    return null
  }
}

/** 下载图片字节：优先走内置浏览器会话（带 Cookie/Referer），失败时回退主进程直连。 */
async function fetchImageBytes(
  url: string,
  referer: string
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  if (/^https?:\/\//i.test(url)) {
    try {
      const fetched = await getGeneralBrowser().fetchResource(url, referer)
      if (fetched && fetched.bytes.length > 0 && fetched.bytes.length <= MAX_IMAGE_BYTES) {
        const ct = (fetched.contentType || '').toLowerCase()
        if (!ct || ct.startsWith('image/') || ct.includes('octet-stream')) {
          return { bytes: fetched.bytes, contentType: fetched.contentType || 'image/jpeg' }
        }
      }
    } catch {
      /* 继续尝试直连 */
    }
  }
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: referer || 'https://www.xiaohongshu.com/',
        Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8'
      },
      signal: AbortSignal.timeout(15_000)
    })
    if (!response.ok) return null
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null
    const contentType = (response.headers.get('content-type') || '').toLowerCase()
    if (contentType && !contentType.startsWith('image/') && !contentType.includes('octet-stream')) return null
    return { bytes, contentType: contentType || 'image/jpeg' }
  } catch {
    return null
  }
}

async function downloadOneImage(
  url: string,
  referer: string,
  draftId: string,
  index: number
): Promise<ClipImageRef | null> {
  try {
    let bytes: Uint8Array
    let contentType: string
    if (url.startsWith('data:')) {
      const decoded = decodeDataUrl(url)
      if (!decoded) return null
      bytes = decoded.bytes
      contentType = decoded.contentType
    } else {
      if (!/^https?:\/\//i.test(url)) return null
      const fetched = await fetchImageBytes(url, referer)
      if (!fetched) return null
      bytes = fetched.bytes
      contentType = fetched.contentType
      if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null
      if (contentType && !contentType.toLowerCase().startsWith('image/') && !contentType.toLowerCase().includes('octet-stream')) {
        return null
      }
      if (!contentType) contentType = 'image/jpeg'
    }
    const extension = extensionFor(contentType, url)
    const fileName = `image-${String(index + 1).padStart(2, '0')}.${extension}`
    const saved = saveAttachment(draftId, fileName, bytes)
    return {
      id: saved.id,
      fileName: saved.fileName,
      path: saved.path,
      sha256: saved.sha256,
      size: saved.size,
      addedAt: saved.addedAt,
      sourceUrl: url.startsWith('data:') ? '' : url.slice(0, 2000)
    }
  } catch {
    return null
  }
}

async function downloadImages(
  urls: string[],
  referer: string,
  draftId: string,
  shouldAbort?: () => boolean,
  onProgress?: (text: string) => void
): Promise<{ images: ClipImageRef[]; failed: number }> {
  const results: Array<ClipImageRef | null> = new Array(urls.length).fill(null)
  let cursor = 0
  let finished = 0
  const workers = Array.from({ length: Math.min(6, urls.length) }, async () => {
    while (cursor < urls.length) {
      if (shouldAbort?.()) throw new Error(LINK_IMPORT_CANCELLED)
      const current = cursor
      cursor += 1
      results[current] = await downloadOneImage(urls[current], referer, draftId, current)
      finished += 1
      onProgress?.(`正在保存配图（${finished}/${urls.length}）…`)
    }
  })
  await Promise.all(workers)
  const images: ClipImageRef[] = []
  let failed = 0
  for (const item of results) {
    if (item) images.push(item)
    else failed += 1
  }
  return { images, failed }
}

function videoInfoFrom(video: RawPageVideo | undefined): ClipVideoInfo | undefined {
  if (!video) return undefined
  const durationSec =
    typeof video.durationSec === 'number' && Number.isFinite(video.durationSec) && video.durationSec > 0
      ? Math.round(video.durationSec)
      : undefined
  const width = typeof video.width === 'number' && video.width > 0 ? Math.round(video.width) : undefined
  const height = typeof video.height === 'number' && video.height > 0 ? Math.round(video.height) : undefined
  if (!durationSec && !width && !height) return undefined
  return { durationSec, width, height }
}

/** 把 SRT 字幕转成连续纯文本：去掉序号、时间轴与样式标签，合并相邻重复行。 */
export function parseSrtText(raw: string): string {
  const lines = raw.replace(/\r/g, '').split('\n')
  const out: string[] = []
  let last = ''
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^\d+$/.test(line)) continue
    if (/^\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/.test(line)) continue
    const cleaned = line
      .replace(/<[^>]+>/g, '')
      .replace(/\{\\[^}]+\}/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .trim()
    if (!cleaned || cleaned === last) continue
    out.push(cleaned)
    last = cleaned
  }
  return out.join('\n')
}

/** 读取字幕文件：优先走内置浏览器会话（带 Referer/Cookie），失败时回退到主进程直连。 */
async function fetchSubtitleBytes(url: string, referer: string): Promise<Uint8Array | null> {
  try {
    const fetched = await getGeneralBrowser().fetchResource(url, referer, {
      accept: 'text/plain,application/x-subrip,*/*;q=0.8',
      maxBytes: MAX_SUBTITLE_BYTES,
      timeoutMs: 15_000
    })
    if (fetched && fetched.bytes.length > 0 && fetched.bytes.length <= MAX_SUBTITLE_BYTES) {
      return fetched.bytes
    }
  } catch {
    /* 继续尝试直连 */
  }
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Referer: referer || 'https://www.xiaohongshu.com/',
        Accept: 'text/plain,application/x-subrip,*/*;q=0.8'
      },
      signal: AbortSignal.timeout(15_000)
    })
    if (!response.ok) return null
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length === 0 || bytes.length > MAX_SUBTITLE_BYTES) return null
    return bytes
  } catch {
    return null
  }
}

/** 下载视频笔记的字幕（中文优先，其次英文），转为纯文本供正文与 AI 整理使用。 */
async function downloadSubtitleText(subtitles: RawPageSubtitle[], referer: string): Promise<string> {
  if (!Array.isArray(subtitles) || subtitles.length === 0) return ''
  const rank = (lang: string): number => (/zh/i.test(lang) ? 0 : /en/i.test(lang) ? 1 : 2)
  const sorted = subtitles
    .filter((item): item is RawPageSubtitle => Boolean(item && typeof item.url === 'string' && /^https?:\/\//i.test(item.url)))
    .slice()
    .sort((a, b) => rank(a.language) - rank(b.language))
  const blocks: string[] = []
  const used = new Set<string>()
  for (const sub of sorted.slice(0, 3)) {
    const langKey = /zh/i.test(sub.language) ? 'zh' : /en/i.test(sub.language) ? 'en' : sub.language
    if (used.has(langKey)) continue
    used.add(langKey)
    try {
      const bytes = await fetchSubtitleBytes(sub.url, referer)
      if (!bytes || bytes.length === 0) continue
      const text = parseSrtText(new TextDecoder('utf-8').decode(bytes))
      if (!text) continue
      const label = langKey === 'zh' ? '中文' : langKey === 'en' ? 'English' : sub.language
      blocks.push(`【视频字幕 · ${label}】\n${text}`)
    } catch {
      /* 单条字幕失败不影响其余内容 */
    }
  }
  return blocks.join('\n\n')
}

export async function captureArticlePage(options?: {
  maxImages?: number
  includeImages?: boolean
  includeVideos?: boolean
  /** 是否保存整页快照（长截图，类似 Zotero 的网页快照）；默认保存。 */
  includeSnapshot?: boolean
  shouldAbort?: () => boolean
  /** 给「链接解读」等入口的进度提示（例如正在保存第几张配图）。 */
  onProgress?: (text: string) => void
}): Promise<ClipCaptureDraft> {
  if (options?.shouldAbort?.()) throw new Error(LINK_IMPORT_CANCELLED)
  const browser = getGeneralBrowser()
  const currentUrl = browser.currentUrl()
  if (!/^https?:\/\//i.test(currentUrl)) {
    throw new Error('请先在内置浏览器中打开要抓取的文章/帖子页面，再点击「抓取当前文章」。')
  }
  const maxImages = clampNumber(options?.maxImages, 1, 60, 30)
  const includeImages = options?.includeImages !== false
  const includeVideos = options?.includeVideos !== false
  const raw = (await browser.runPageScript(buildPageExtractorScript(maxImages))) as RawPageCapture | null
  if (!raw || typeof raw !== 'object') {
    throw new Error('未能读取当前页面内容，请等待页面加载完成后再试。')
  }
  const url = typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url) ? raw.url : currentUrl
  const imageUrls = Array.isArray(raw.images)
    ? raw.images.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, maxImages)
    : []
  const videoRefs = Array.isArray(raw.videos)
    ? raw.videos.filter((item): item is RawPageVideo => Boolean(item && typeof item.url === 'string' && item.url.trim()))
    : []
  const subtitleRefs = Array.isArray(raw.subtitles)
    ? raw.subtitles.filter((item): item is RawPageSubtitle => Boolean(item && typeof item.url === 'string'))
    : []
  const draftId = `clip-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  let images: ClipImageRef[] = []
  let failedImages = 0
  if (options?.shouldAbort?.()) throw new Error(LINK_IMPORT_CANCELLED)
  if (includeImages && imageUrls.length > 0) {
    options?.onProgress?.(`正在保存配图（0/${Math.min(imageUrls.length, maxImages)}）…`)
    const downloaded = await downloadImages(imageUrls, url, draftId, options?.shouldAbort, options?.onProgress)
    images = downloaded.images
    failedImages = downloaded.failed
  } else if (!includeImages) {
    failedImages = 0
  }
  // 整页快照：整篇文章页面截成一张长图（视频笔记不截，页面是播放器没有意义）。
  let snapshot: ClipSnapshotRef | undefined
  if (options?.includeSnapshot !== false && videoRefs.length === 0) {
    if (options?.shouldAbort?.()) throw new Error(LINK_IMPORT_CANCELLED)
    options?.onProgress?.('正在拍摄整页快照…')
    try {
      const shot = await browser.capturePageSnapshot()
      if (shot.ok && shot.bytes.length > 0 && shot.bytes.length <= 24 * 1024 * 1024) {
        const saved = saveAttachment(draftId, 'page-snapshot.jpg', shot.bytes)
        snapshot = {
          id: saved.id,
          fileName: saved.fileName,
          path: saved.path,
          sha256: saved.sha256,
          size: saved.size,
          addedAt: saved.addedAt,
          width: shot.width,
          height: shot.height
        }
      } else if (!shot.ok) {
        console.warn('[CiteWeave Clip] 整页快照失败', shot.error)
      }
    } catch (error) {
      console.warn('[CiteWeave Clip] 整页快照异常', error)
    }
  }
  // 视频笔记：不下载视频文件本身，只读取字幕作为正文（供 AI 生成视频整理）并记录时长/分辨率。
  let video: ClipVideoInfo | undefined
  let subtitleText = ''
  if (includeVideos && (videoRefs.length > 0 || subtitleRefs.length > 0)) {
    if (options?.shouldAbort?.()) throw new Error(LINK_IMPORT_CANCELLED)
    video = videoInfoFrom(videoRefs[0])
    subtitleText = await downloadSubtitleText(subtitleRefs, url)
  }
  let text = typeof raw.text === 'string' ? raw.text : ''
  if (subtitleText) {
    const base = text.trim()
    text = [base, subtitleText].filter(Boolean).join('\n\n').slice(0, 200_000)
  }
  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((item): item is string => typeof item === 'string').slice(0, 30)
    : []
  return {
    draftId,
    title: (typeof raw.title === 'string' ? raw.title.trim() : '') || url,
    url,
    site: raw.site === 'xiaohongshu' ? 'xiaohongshu' : 'web',
    author: typeof raw.author === 'string' && raw.author.trim() ? raw.author.trim() : undefined,
    publishedAt: typeof raw.publishedAt === 'string' && raw.publishedAt.trim() ? raw.publishedAt.trim() : undefined,
    description: typeof raw.description === 'string' && raw.description.trim() ? raw.description.trim() : undefined,
    text,
    selection: typeof raw.selection === 'string' && raw.selection.trim() ? raw.selection.trim() : undefined,
    tags,
    images,
    failedImages,
    ...(snapshot ? { snapshot } : {}),
    video,
    capturedAt: new Date().toISOString()
  }
}

export async function captureCurrentArticle(): Promise<ClipCaptureDraft> {
  if (!isBuiltinEnabled('builtin.article-clipper')) {
    throw new Error('文章抓取插件已在内置浏览器工具栏的「插件」中禁用，请先启用。')
  }
  const maxImages = clampNumber(
    getBuiltinSetting<number>('builtin.article-clipper', 'maxImages'),
    1,
    60,
    30
  )
  const includeImages = getBuiltinSetting<boolean>('builtin.article-clipper', 'includeImages') !== false
  const includeVideos = getBuiltinSetting<boolean>('builtin.article-clipper', 'includeVideos') !== false
  return captureArticlePage({ maxImages, includeImages, includeVideos })
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('AI 未返回 JSON')
  return JSON.parse(candidate.slice(start, end + 1))
}

function normalizeSummaryKeywords(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const cleaned = item.replace(/^[\s#"'“”‘’]+|[\s"'“”‘’]+$/g, '').trim()
    if (!cleaned || cleaned.length > 40) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= 8) break
  }
  return out
}

export async function summarizeClip(input: ClipSummaryInput): Promise<ClipSummaryResult> {
  const ai = input?.ai
  const cliRuntime = ai?.runtime === 'codex' || ai?.runtime === 'claude' ? ai.runtime : undefined
  if (!ai || (!cliRuntime && (!ai.baseURL || !ai.apiKey || !ai.model))) {
    throw new Error('尚未配置 AI 接口，请先在「设置 → AI 识别」中完成配置。')
  }
  const title = (input.title || '').trim().slice(0, 300)
  const text = (input.text || '').trim().slice(0, SUMMARY_TEXT_LIMIT)
  if (!title && !text) throw new Error('没有可整理的内容。')
  // 视频笔记按「视频」处理：字幕文稿写成一段简单讲述（正文含字幕标记时自动识别）。
  const isVideoSummary = input.video === true || /【视频字幕\s*·/.test(text)
  const lengthSetting = input.summaryLength ?? '适中'
  const languageSetting = input.summaryLanguage ?? '中文'
  // 文章的「理解性整理」是正文之外的完整梳理，长度远大于旧式摘要；视频文稿仍按简短讲述。
  const lengthRule = input.purpose !== 'interpretation'
    ? lengthSetting === '简短' ? '1–2 句话，约 40–80 字'
      : lengthSetting === '详细' ? '4–5 句话，约 180–250 字'
        : '2–3 句话，约 80–150 字'
    : lengthSetting === '简短' ? '约 900–1500 字'
      : lengthSetting === '详细' ? '约 3200–5000 字'
        : '约 1800–3000 字'
  const languageRule =
    languageSetting === 'English' ? '整理与关键词使用英文'
      : languageSetting === '跟随原文' ? '使用与正文主要语言一致的语言'
        : '整理与关键词使用中文'
  // 文章：不是摘要，而是对文章的「解读」——分节把来龙去脉讲透，帮读者真正读懂。
  const articleStyleRule = [
    '「summary」写成一篇文章解读（Markdown），绝不是摘要或一段话：要像认真读完文章后写下的深度解读笔记，把研究背景与要解决的问题、核心思路与实验/论证方法、关键结果与数据、作者的解释与机制、结论的意义与局限讲透，让读者不读原文也能真正理解这篇文章；',
    '用「## 小标题」分成 5–7 节（标题按文章实际内容自拟，不要生搬硬套），每节先给一两句结论性判断，再写 2–3 个连贯的短段落展开，必要时补 3–5 条「- 」要点收束；每一节都要有实质信息量，不能只写标题加一两句口号；',
    '开头先写 3–4 句导语，交代文章主题、解决了什么问题、用了什么办法、最关键的结论是什么；',
    '把因果链讲清楚：为什么这么做（问题/瓶颈）→ 具体怎么做（方法/流程/材料/对照）→ 得到了什么（数字、对比、实验条件）→ 意味着什么（机制解释、适用条件、局限或后续方向）；',
    '关键术语、方法名、数据、实验对象用 **加粗** 标出；遇到专业概念顺手用一句话解释；保留原始数字、单位、阈值、对照条件，不要用「显著提升」「效果很好」这类空话代替数据；',
    '「- 」要点用来归纳并列结论或步骤，每节要点不要超过正文的一半，主体仍以成段解读为主；',
    '只依据文章内容，不编造、不添加个人评价；不要用「本文/这篇文章」之类的套话开头；不要输出代码块。'
  ].join('')
  const systemPrompt = input.purpose !== 'interpretation'
    ? [
        '根据给出的内容（通常是这篇内容的详细解读长文，也可能是正文）写一段简明的概括性摘要：交代主题、核心问题、关键做法与最重要的结论，保留关键数据。这是摘要而不是解读，绝不逐节复述或扩写。不要编造。中文不超过 150 字，英文不超过 80 词。禁止 Markdown、分节和列表。',
        languageRule,
        lengthRule,
        '只输出 JSON 对象 {"summary":"一段纯文本摘要","keywords":["关键词"]}，给出 3–8 个关键词。'
      ].join('\n')
    : [
        '你是 CiteWeave 的 AI 助手，正在为文章写一篇「解读」并提炼标签。',
        '通读用户提供的文章标题、标签与正文：这不是摘要，而是对这篇文章的仔细解读，要让读者不读原文也能理解文章的来龙去脉、方法和结论。解读要足够充分、有层次、有细节，宁可多写也不要只写几句泛泛的总结。',
        articleStyleRule,
        '只输出 JSON 对象：{"summary": "文章解读（Markdown）", "keywords": ["标签1", "标签2"]}，不要任何解释或 Markdown 代码块（summary 字符串内可含 Markdown 换行）。',
        `解读长度：${lengthRule}。`,
        `语言：${languageRule}。`,
        'keywords 提供 3–8 个最能概括内容的标签；如果原文有明确标签，可优先整理原文标签。',
        '只依据提供的文本，不要编造文本中没有的信息；不要输出政治敏感或违法内容。'
      ].join('\n')
  const userPrompt = [
    `标题：${title || '（无标题）'}`,
    input.tags && input.tags.length ? `标签：${input.tags.join('、')}` : '',
    `${isVideoSummary ? '字幕与文案' : '正文'}：\n${text || '（无正文）'}`,
    '请按要求输出 JSON。'
  ].filter(Boolean).join('\n')
  let content = ''
  if (cliRuntime) {
    content = await runCliCompletion({
      runtime: cliRuntime,
      model: ai.model,
      system: systemPrompt,
      prompt: userPrompt,
      timeoutMs: SUMMARY_TIMEOUT_MS
    })
  } else {
    const baseURL = ai.baseURL.trim().replace(/\/+$/, '')
    const response = await fetch(`${baseURL}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${ai.apiKey.trim()}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: ai.model.trim(),
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ],
        temperature: 0.3
      })
    })
    if (!response.ok) {
      const message = response.status === 429 ? 'AI 接口请求过于频繁（HTTP 429）' : `AI 接口 HTTP ${response.status}`
      throw new Error(message)
    }
    const data = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const reply = data?.choices?.[0]?.message?.content
    if (!reply || typeof reply !== 'string') throw new Error('AI 未返回整理内容。')
    content = reply
  }
  if (!content) throw new Error('AI 未返回整理内容。')
  try {
    const parsed = extractJsonObject(content) as { summary?: unknown; keywords?: unknown }
    const summary = typeof parsed?.summary === 'string' ? parsed.summary.trim() : ''
    const keywords = normalizeSummaryKeywords(parsed?.keywords)
    if (summary) return { summary: summary.slice(0, 32_000), keywords }
  } catch {
    /* 非 JSON 回复时退化为纯文本整理 */
  }
  return { summary: content.trim().slice(0, 32_000), keywords: [] }
}

/** 兼容旧命名：默认抓取对象为文章/帖子（保存到笔记库）。 */
export const captureCurrentPage = captureCurrentArticle

export function registerClippingHandlers(): void {
  ipcMain.handle('clip:capture', () => captureCurrentArticle())
  ipcMain.handle('clip:capture-article', () => captureCurrentArticle())
  ipcMain.handle('clip:capture-literature', () => captureCurrentLiterature())
  ipcMain.handle('clip:summarize', (_event, input: ClipSummaryInput) => summarizeClip(input))
  ipcMain.handle('clip:save', (_event, input: ClipSaveInput) => saveClip(input))
  ipcMain.handle('clip:list', () => listClips())
  ipcMain.handle('clip:update', (_event, payload: { id: string; patch: ClipUpdatePatch }) => {
    if (!payload || typeof payload.id !== 'string') throw new Error('剪藏 ID 无效。')
    return updateClip(payload.id, payload.patch)
  })
  ipcMain.handle('clip:delete', (_event, id: unknown) => deleteClip(typeof id === 'string' ? id : ''))
  ipcMain.handle('clip:discard-images', (_event, paths: unknown) => discardClipImages(paths))
  ipcMain.handle(
    'clip:snapshot-pdf',
    async (_event, payload: { recordId?: unknown; snapshotPath?: unknown; title?: unknown }) => {
      const recordId = typeof payload?.recordId === 'string' ? payload.recordId.trim() : ''
      const snapshotPath = typeof payload?.snapshotPath === 'string' ? payload.snapshotPath.trim() : ''
      if (!recordId || !/^(cliplib-|clip-)/.test(recordId)) throw new Error('文章记录无效。')
      if (!snapshotPath) throw new Error('没有可转换的整页快照。')
      const imageBytes = readAttachment(snapshotPath)
      const pdf = await snapshotToPdf(imageBytes)
      const rawTitle = typeof payload?.title === 'string' && payload.title.trim() ? payload.title.trim() : '文章'
      const safeTitle = rawTitle.slice(0, 28).replace(/[\\/:*?"<>|\r\n]/g, ' ').trim() || '文章'
      const ref = saveAttachment(recordId, `${safeTitle}-整页快照.pdf`, pdf.bytes)
      return { ...ref, kind: 'pdf', pages: pdf.pages }
    }
  )
}
