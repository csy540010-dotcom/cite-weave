/**
 * 通用内置浏览器（WebContentsView）。
 *
 * 与科研通浏览器完全独立：独立 session、独立数据文件、独立 IPC 前缀，
 * 不修改、不复用现有科研通视图，避免影响并发使用中的其他任务。
 *
 * 只提供普通网页浏览能力：任意 http/https 导航、搜索、收藏、历史、推荐站点、
 * 下载记录。不注入脚本、不读取页面 DOM、不读取 Cookie。
 */

import { app, BrowserWindow, ipcMain, session, shell, WebContentsView } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const BROWSER_HOME_URL = 'https://www.bing.com/?setlang=zh-Hans&cc=CN'
const BROWSER_PARTITION = 'persist:citeweave-general-browser'
const DATA_DIR = join(app.getPath('userData'), 'browser')
const DATA_FILE = join(DATA_DIR, 'browser-data.json')
const DOWNLOAD_FILE = join(DATA_DIR, 'downloads.json')

const MIN_ZOOM = -3
const MAX_ZOOM = 5
const ZOOM_STEP = 0.5

export type BrowserCategory = '常用' | 'AI' | '学术' | '医学' | '化学' | '生物' | '中文' | '工具'

export type BrowserEntry = {
  url: string
  title: string
  visitedAt?: string
  category?: BrowserCategory
}

export type BrowserData = {
  favorites: BrowserEntry[]
  history: BrowserEntry[]
  recommended: BrowserEntry[]
  seedVersion?: number
}

export type BrowserDownload = {
  id: string
  filename: string
  url: string
  path: string
  totalBytes: number
  receivedBytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  startTime: number
  endTime?: number
}

export type BrowserTabState = {
  id: string
  title: string
  url: string
}

export type GeneralBrowserState = {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  zoom: number
  error: { code: number; description: string; url: string } | null
  /** 打开的标签页列表；activeTabId 指向当前可见标签。 */
  tabs: BrowserTabState[]
  activeTabId: string
}

// 部分网站（含微信登录相关页面）会拒绝 Electron 默认 UA；使用常规桌面 Chrome UA。
const CHROME_USER_AGENT = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '120.0.0.0'} Safari/537.36`
// 必应桌面首页/搜索结果页是约 768px 的固定桌面布局，放进窄侧栏会被右侧裁掉并弹扫码浮层。
// 窄侧栏改用移动版 UA，必应返回带 viewport 的响应式页面（首页与搜索结果都能在 400px 左右正常排版）。
const MOBILE_USER_AGENT = `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome || '120.0.0.0'} Mobile Safari/537.36`
const BROWSER_ACCEPT_LANG = 'zh-CN,zh;q=0.9,en;q=0.8'
/** 侧栏内容宽度小于该值时，必应页面使用移动版（响应式）渲染。 */
// 移动版必应首页在窄面板里会出现大号 Logo 错位，统一使用桌面 UA + 整页等比缩放。
const BING_MOBILE_WIDTH = 0

function isBingUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase()
    return host === 'bing.com' || host.endsWith('.bing.com')
  } catch {
    return false
  }
}
// 固定宽度桌面站点（如 Bing 桌面版最小布局约 768px）在窄侧栏会横向溢出。
// 检测到溢出时按「面板宽度 / 页面所需 CSS 宽度」等比缩小整页，文字与图标同步缩放。
// 但缩得太小会看不清：只自动缩到「可读下限」，再溢出就交给横向滚动，不再继续缩小。
const MIN_AUTO_FIT = 0.85
const FIT_SETTLE_MS = 80
const OLD_WECHAT_HOME = 'https://weixin.qq.com'
const WECHAT_HOME_URL = 'https://wx.qq.com/'
const BROWSER_CATEGORIES: BrowserCategory[] = ['常用', 'AI', '学术', '医学', '化学', '生物', '中文', '工具']
const BROWSER_CATEGORY_SET = new Set<string>(BROWSER_CATEGORIES)
// 推荐默认项有新增时递增；用于给旧 profile 一次性补入新站点，不复活用户删掉的旧默认项。
const SEED_VERSION = 4
// 各版本新增的推荐项（种子版本 1 为首次扩充的全部站点；版本 2 新增的列在这里）。
const SEED_ADDED_URLS: Record<number, string[]> = {
  2: ['https://www.ncbi.nlm.nih.gov/'],
  3: ['https://weixin.sogou.com/'],
  4: [
    'https://crm.vazyme.com/cetool/simple.html',
    'https://www.uniprot.org/',
    'https://swissmodel.expasy.org/',
    'https://alphafold.ebi.ac.uk/'
  ]
}

const DEFAULT_RECOMMENDED: BrowserEntry[] = [
  // 常用
  { url: 'https://www.xiaohongshu.com/', title: '小红书', category: '常用' },
  { url: 'https://wx.qq.com/', title: '微信', category: '常用' },
  { url: 'https://www.bing.com/?setlang=zh-Hans&cc=CN', title: 'Bing 搜索', category: '常用' },
  { url: 'https://www.baidu.com/', title: '百度', category: '常用' },
  { url: 'https://www.ablesci.com/', title: '科研通', category: '常用' },
  // AI（常规网页登录即可使用）
  { url: 'https://chat.deepseek.com/', title: 'DeepSeek', category: 'AI' },
  { url: 'https://www.kimi.com/', title: 'Kimi', category: 'AI' },
  { url: 'https://www.doubao.com/', title: '豆包', category: 'AI' },
  { url: 'https://tongyi.aliyun.com/', title: '通义千问', category: 'AI' },
  { url: 'https://yiyan.baidu.com/', title: '文心一言', category: 'AI' },
  { url: 'https://chatglm.cn/', title: '智谱清言', category: 'AI' },
  { url: 'https://yuanbao.tencent.com/', title: '腾讯元宝', category: 'AI' },
  { url: 'https://xinghuo.xfyun.cn/', title: '讯飞星火', category: 'AI' },
  { url: 'https://chatgpt.com/', title: 'ChatGPT', category: 'AI' },
  { url: 'https://claude.ai/', title: 'Claude', category: 'AI' },
  { url: 'https://gemini.google.com/', title: 'Gemini', category: 'AI' },
  { url: 'https://grok.com/', title: 'Grok', category: 'AI' },
  { url: 'https://www.perplexity.ai/', title: 'Perplexity', category: 'AI' },
  { url: 'https://copilot.microsoft.com/', title: 'Microsoft Copilot', category: 'AI' },
  // 学术
  { url: 'https://scholar.google.com/', title: 'Google 学术', category: '学术' },
  { url: 'https://www.webofscience.com/', title: 'Web of Science', category: '学术' },
  { url: 'https://www.scopus.com/', title: 'Scopus', category: '学术' },
  { url: 'https://www.engineeringvillage.com/', title: 'Engineering Village（EI）', category: '学术' },
  { url: 'https://www.sciencedirect.com/', title: 'ScienceDirect', category: '学术' },
  { url: 'https://link.springer.com/', title: 'SpringerLink', category: '学术' },
  { url: 'https://onlinelibrary.wiley.com/', title: 'Wiley Online Library', category: '学术' },
  { url: 'https://ieeexplore.ieee.org/', title: 'IEEE Xplore', category: '学术' },
  { url: 'https://arxiv.org/', title: 'arXiv', category: '学术' },
  { url: 'https://www.semanticscholar.org/', title: 'Semantic Scholar', category: '学术' },
  { url: 'https://openalex.org/', title: 'OpenAlex', category: '学术' },
  { url: 'https://www.researchgate.net/', title: 'ResearchGate', category: '学术' },
  // 医学 / 药学
  { url: 'https://pubmed.ncbi.nlm.nih.gov/', title: 'PubMed', category: '医学' },
  { url: 'https://www.ncbi.nlm.nih.gov/', title: 'NCBI', category: '医学' },
  { url: 'https://pmc.ncbi.nlm.nih.gov/', title: 'PubMed Central', category: '医学' },
  { url: 'https://www.fda.gov/', title: 'FDA（美国药监局）', category: '医学' },
  { url: 'https://www.nmpa.gov.cn/', title: '国家药监局（NMPA）', category: '医学' },
  { url: 'https://clinicaltrials.gov/', title: 'ClinicalTrials.gov', category: '医学' },
  // 化学
  { url: 'https://pubchem.ncbi.nlm.nih.gov/', title: 'PubChem（分子/结构查询）', category: '化学' },
  { url: 'https://pubs.acs.org/journal/jacsat', title: 'JACS', category: '化学' },
  { url: 'https://pubs.acs.org/', title: 'ACS Publications', category: '化学' },
  { url: 'https://pubs.rsc.org/', title: 'RSC Publishing', category: '化学' },
  { url: 'https://www.chemspider.com/', title: 'ChemSpider', category: '化学' },
  // 生物（蛋白/分子生物学工具）
  { url: 'https://crm.vazyme.com/cetool/simple.html', title: '诺唯赞 CETool（克隆引物设计）', category: '生物' },
  { url: 'https://www.uniprot.org/', title: 'UniProt（蛋白质序列与功能）', category: '生物' },
  { url: 'https://swissmodel.expasy.org/', title: 'SWISS-MODEL（同源建模）', category: '生物' },
  { url: 'https://alphafold.ebi.ac.uk/', title: 'AlphaFold DB（蛋白结构预测）', category: '生物' },
  // 中文
  { url: 'https://www.cnki.net/', title: '中国知网（CNKI）', category: '中文' },
  { url: 'https://www.wanfangdata.com.cn/', title: '万方数据', category: '中文' },
  { url: 'https://www.cqvip.com/', title: '维普网', category: '中文' },
  { url: 'https://xueshu.baidu.com/', title: '百度学术', category: '中文' },
  { url: 'https://www.nstl.gov.cn/', title: 'NSTL 国家科技图书文献中心', category: '中文' },
  { url: 'https://www.yiigle.com/', title: '中华医学期刊全文数据库', category: '中文' },
  { url: 'https://weixin.sogou.com/', title: '搜狗微信搜索（公众号文章）', category: '中文' },
  // 工具
  { url: 'https://search.crossref.org/', title: 'Crossref 检索', category: '工具' },
  { url: 'https://doi.org/', title: 'DOI 解析', category: '工具' },
  { url: 'https://orcid.org/', title: 'ORCID', category: '工具' },
  { url: 'https://www.letpub.com.cn/', title: 'LetPub 期刊查询', category: '工具' }
]

// 上一版内置的 5 个默认推荐；旧 profile 迁移时若用户删过它们，不应被重新加回来。
const LEGACY_DEFAULT_URLS = [
  'https://www.xiaohongshu.com/',
  'https://wx.qq.com/',
  'https://www.bing.com/?setlang=zh-Hans&cc=CN',
  'https://www.baidu.com/',
  'https://www.ablesci.com/'
]

function urlKey(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

function emptyData(): BrowserData {
  return {
    favorites: [],
    history: [],
    recommended: DEFAULT_RECOMMENDED.map((entry) => ({ ...entry })),
    seedVersion: SEED_VERSION
  }
}

function loadJson<T>(file: string, fallback: T): T {
  try {
    if (!existsSync(file)) return fallback
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return fallback
  }
}

function saveJson(file: string, value: unknown): void {
  try {
    mkdirSync(DATA_DIR, { recursive: true })
    writeFileSync(file, JSON.stringify(value, null, 2), 'utf8')
  } catch (error) {
    console.error('[CiteWeave Browser] 写入数据失败', error)
  }
}

function normalizeEntry(value: unknown): BrowserEntry | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Record<string, unknown>
  const url = typeof item.url === 'string' ? item.url.trim() : ''
  if (!/^https?:\/\//i.test(url)) return null
  const category =
    typeof item.category === 'string' && BROWSER_CATEGORY_SET.has(item.category)
      ? (item.category as BrowserCategory)
      : undefined
  return {
    url,
    title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : url,
    visitedAt: typeof item.visitedAt === 'string' ? item.visitedAt : undefined,
    category
  }
}

function dedupeEntries(entries: BrowserEntry[]): BrowserEntry[] {
  const seen = new Set<string>()
  return entries.filter((entry) => {
    const key = urlKey(entry.url)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 把用户输入转换为可导航地址：网址直接访问，其他内容作为搜索词。 */
export function resolveBrowserInput(input: string): string {
  const raw = input.trim()
  if (!raw) return BROWSER_HOME_URL
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  try {
    const parsed = new URL(withScheme)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol')
    // 点号或 localhost 才当作网址；否则当作搜索词。
    if (!parsed.hostname.includes('.') && parsed.hostname !== 'localhost') throw new Error('not a domain')
    return parsed.toString()
  } catch {
    return `https://www.bing.com/search?setlang=zh-Hans&cc=CN&q=${encodeURIComponent(raw)}`
  }
}

/**
 * 解析 Electron loadURL 拒绝的错误：形如 `ERR_CONNECTION_RESET (-101) loading 'https://...'`。
 * 必须保留真实 Chromium 错误码与错误名，避免前端只能看到笼统的 -1。
 */
function parseLoadUrlError(error: unknown, fallbackUrl: string): { code: number; description: string; url: string } {
  const message = String((error as { message?: string } | null)?.message ?? error ?? '')
  const codeMatch = message.match(/\((-\d+)\)/)
  const nameMatch = message.match(/ERR_[A-Z0-9_]+/i)
  const urlMatch = message.match(/loading '([^']+)'/)
  return {
    code: codeMatch ? Number(codeMatch[1]) : -1,
    description: nameMatch ? nameMatch[0].toUpperCase() : message || '加载失败',
    url: urlMatch ? urlMatch[1] : fallbackUrl
  }
}

/** 被新导航取代（-3）或被下载/重定向中止（-27）不是真正的加载失败。 */
function isAbortLoadError(info: { code: number; description: string }): boolean {
  return info.code === -3 || info.code === -27 || info.description === 'ERR_ABORTED'
}

function isInternalUrl(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol
    return protocol === 'about:' || protocol === 'data:' || protocol === 'blob:'
  } catch {
    return false
  }
}

function isWebUrl(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 框架里试图跳到非网页协议（如 weixin://、mailto:、自定义 App 协议）时返回 true。
 * Electron 会把这些协议交给系统处理，从而拉起外部客户端；内置浏览器只允许网页与内建协议。
 */
function isUnsupportedFrameNavigation(rawUrl: string): boolean {
  try {
    const protocol = new URL(rawUrl).protocol.toLowerCase()
    return !(
      protocol === 'http:' ||
      protocol === 'https:' ||
      protocol === 'about:' ||
      protocol === 'data:' ||
      protocol === 'blob:' ||
      protocol === 'javascript:'
    )
  } catch {
    return false
  }
}

type Logger = (message: string, ...args: unknown[]) => void

export class GeneralBrowser {
  private hostWindow: BrowserWindow | null = null
  private view: WebContentsView | null = null
  private tabs: Array<{ id: string; view: WebContentsView; title: string; url: string }> = []
  private activeTabId = ''
  private partition: ReturnType<typeof session.fromPartition> | null = null
  private zoom = 0
  private lastError: GeneralBrowserState['error'] = null
  private lastVisibleBounds = { x: 0, y: 0, width: 0, height: 0 }
  private data: BrowserData = emptyData()
  private downloads: BrowserDownload[] = []
  private downloadHandlerRegistered = false
  /** 页面溢出时按宽度等比缩放整页的系数（1 表示不缩放）。 */
  private autoFitFactor = 1
  /** 检测到的页面所需 CSS 宽度；0 表示当前页面没有固定最小宽度。 */
  private fitContentWidth = 0
  /** 垂直滚动条占用的物理像素宽（用于拖动时计算可用内容宽度）。 */
  private fitGutter = 0
  private fitTimer: ReturnType<typeof setTimeout> | null = null
  private fitSeq = 0
  /** 每个标签页（按 webContents id）当前是否正以移动版 UA 访问必应。 */
  private bingMobile = new Map<number, boolean>()

  constructor(private readonly log: Logger) {
    this.downloads = loadJson<BrowserDownload[]>(DOWNLOAD_FILE, [])
    if (!Array.isArray(this.downloads)) this.downloads = []

    const saved = loadJson<Partial<BrowserData> | null>(DATA_FILE, null)
    if (!saved || typeof saved !== 'object') {
      // 全新 profile：使用完整默认推荐。
      this.data = emptyData()
      saveJson(DATA_FILE, this.data)
      return
    }

    const toEntries = (value: unknown): BrowserEntry[] =>
      Array.isArray(value)
        ? value.map((item) => normalizeEntry(item)).filter((item): item is BrowserEntry => item !== null)
        : []

    let recommended = toEntries(saved.recommended)
    // 旧版默认推荐「微信」指向官网首页（没有登录入口），迁移为网页版登录页。
    recommended = recommended.map((entry) =>
      urlKey(entry.url) === urlKey(OLD_WECHAT_HOME)
        ? { ...entry, url: WECHAT_HOME_URL, title: '微信', category: '常用' }
        : entry
    )
    recommended = dedupeEntries(recommended)

    const savedSeedVersion = typeof saved.seedVersion === 'number' ? saved.seedVersion : 0
    if (savedSeedVersion < SEED_VERSION) {
      const legacyKeys = new Set(LEGACY_DEFAULT_URLS.map(urlKey))
      const fromLegacyProfile = savedSeedVersion === 0
      for (const preset of DEFAULT_RECOMMENDED) {
        const key = urlKey(preset.url)
        const existingIndex = recommended.findIndex((entry) => urlKey(entry.url) === key)
        if (existingIndex >= 0) {
          if (!recommended[existingIndex].category) {
            recommended[existingIndex] = { ...recommended[existingIndex], category: preset.category }
          }
          continue
        }
        // 旧 profile 只补新增站点；用户此前删掉的旧默认项不复活。
        if (fromLegacyProfile && legacyKeys.has(key)) continue
        if (!fromLegacyProfile) {
          const addedVersion = Object.entries(SEED_ADDED_URLS).find(([, urls]) =>
            urls.some((url) => urlKey(url) === key)
          )
          // 升级时只补本次种子版本新增的项，不复活上一版已被用户删除的推荐。
          if (!addedVersion || Number(addedVersion[0]) <= savedSeedVersion) continue
        }
        recommended.push({ ...preset })
      }
      recommended = dedupeEntries(recommended)
    }

    this.data = {
      favorites: toEntries(saved.favorites),
      history: toEntries(saved.history),
      recommended,
      seedVersion: SEED_VERSION
    }
    saveJson(DATA_FILE, this.data)
  }

  private ensureSession(): ReturnType<typeof session.fromPartition> {
    if (!this.partition) {
      this.partition = session.fromPartition(BROWSER_PARTITION)
      try {
        // 微信公众号文章里嵌入了「微信 PC Open SDK」隐藏框架（open.weixin.qq.com/pcopensdk/frame），
        // 它检测到本机微信后会执行 location.href = 'weixin://launchopensdk/...' 拉起微信客户端，
        // 一拉就是「微信主窗口 + 文章/公众号窗口」两个框。这里直接拦掉该 SDK 框架的加载，
        // 网页本身仍在内置浏览器里正常阅读。
        this.partition.webRequest.onBeforeRequest(
          { urls: ['*://open.weixin.qq.com/pcopensdk/*'] },
          (_details, callback) => callback({ cancel: true })
        )
      } catch (error) {
        this.log('[CiteWeave Browser] 注册微信 SDK 拦截失败', error)
      }
    }
    return this.partition
  }

  private minFit(): number {
    const url = this.view?.webContents.getURL() ?? ''
    return /^https:\/\/(?:www\.|cn\.)?bing\.com\//i.test(url) ? 0.5 : MIN_AUTO_FIT
  }

  /** 该地址在当前侧栏宽度下是否应使用必应移动版。 */
  private wantsMobileBing(url: string, width = this.lastVisibleBounds.width): boolean {
    return width > 0 && width < BING_MOBILE_WIDTH && isBingUrl(url)
  }

  /** 记录并切换某个标签页的 UA；只有状态真的变化时才调用 setUserAgent。 */
  private setViewMobileBing(wc: Electron.WebContents, mobile: boolean): void {
    if ((this.bingMobile.get(wc.id) === true) === mobile) return
    this.bingMobile.set(wc.id, mobile)
    try {
      wc.setUserAgent(mobile ? MOBILE_USER_AGENT : CHROME_USER_AGENT)
    } catch {
      /* 保持原 UA */
    }
  }

  /** 导航前按目标地址与侧栏宽度决定 UA，避免必应桌面页先加载再重载。 */
  private prepareUserAgent(wc: Electron.WebContents, url: string, width?: number): void {
    this.setViewMobileBing(wc, this.wantsMobileBing(url, width))
  }

  /** 侧栏宽度变化或重定向后校正 UA；若与已加载页面不一致则重载成对应版本。 */
  private syncBingUserAgent(wc: Electron.WebContents, url?: string): boolean {
    if (!wc || wc.isDestroyed()) return false
    const target = url || wc.getURL() || ''
    if (!target) return false
    const want = this.wantsMobileBing(target)
    const current = this.bingMobile.get(wc.id) === true
    if (want === current) return false
    this.setViewMobileBing(wc, want)
    try {
      wc.reload()
    } catch {
      /* 忽略重载失败 */
    }
    return true
  }

  private effectiveZoomLevel(): number {
    if (this.autoFitFactor >= 0.999) return this.zoom
    return this.zoom + Math.log(this.autoFitFactor) / Math.log(1.2)
  }

  private applyZoomLevel(): void {
    const wc = this.view?.webContents
    if (!wc || wc.isDestroyed()) return
    try {
      wc.setZoomLevel(this.effectiveZoomLevel())
    } catch {
      /* 忽略缩放设置失败 */
    }
  }

  private resetAutoFit(apply = true): void {
    this.clearFitTimer()
    this.autoFitFactor = 1
    this.fitContentWidth = 0
    this.fitGutter = 0
    if (apply) this.applyZoomLevel()
  }

  private clearFitTimer(): void {
    if (this.fitTimer) {
      clearTimeout(this.fitTimer)
      this.fitTimer = null
    }
    this.fitSeq += 1
  }

  private scheduleAutoFit(delay = FIT_SETTLE_MS): void {
    this.clearFitTimer()
    if (this.zoom !== 0) return
    const seq = this.fitSeq
    this.fitTimer = setTimeout(() => {
      this.fitTimer = null
      void this.evaluateAutoFit(seq)
    }, delay)
  }

  /** 读取页面布局宽度（只取尺寸，不读取内容），对横向溢出的页面计算整页等比缩放。 */
  private async evaluateAutoFit(seq: number): Promise<void> {
    const wc = this.view?.webContents
    if (seq !== this.fitSeq || !wc || wc.isDestroyed() || this.zoom !== 0) return
    if (!isWebUrl(wc.getURL())) return
    // 必应移动版是响应式布局，不再做整页等比缩放（否则字会越缩越小）。
    if (this.bingMobile.get(wc.id) === true && isBingUrl(wc.getURL())) {
      this.resetAutoFit(true)
      this.emitState(wc.isLoading())
      return
    }
    let changed = false
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (seq !== this.fitSeq || wc.isDestroyed() || this.zoom !== 0) return
        const metrics = (await wc.executeJavaScript(
          `(() => {
            const doc = document.documentElement;
            const body = document.body;
            return {
              innerWidth: window.innerWidth,
              scrollWidth: Math.max(doc ? doc.scrollWidth : 0, body ? body.scrollWidth : 0)
            };
          })()`,
          true
        )) as { innerWidth?: unknown; scrollWidth?: unknown } | null
        if (seq !== this.fitSeq || wc.isDestroyed() || this.zoom !== 0) return
        const innerWidth = Number(metrics?.innerWidth)
        const scrollWidth = Number(metrics?.scrollWidth)
        if (!Number.isFinite(innerWidth) || !Number.isFinite(scrollWidth) || innerWidth <= 0 || scrollWidth <= 0) {
          return
        }
        const overflow = scrollWidth - innerWidth
        const physicalWidth = this.lastVisibleBounds.width
        if (overflow > 4) {
          const nextFactor = Math.max(this.minFit(), this.autoFitFactor * (innerWidth / scrollWidth))
          this.fitContentWidth = scrollWidth
          this.fitGutter = Math.max(0, physicalWidth - innerWidth * this.autoFitFactor)
          if (Math.abs(nextFactor - this.autoFitFactor) < 0.002) break
          this.autoFitFactor = nextFactor
          this.applyZoomLevel()
          changed = true
          await new Promise((resolve) => setTimeout(resolve, 70))
          continue
        }
        // 无溢出：如果已经完全恢复 1:1，则不再保留固定宽度假设。
        if (this.autoFitFactor >= 0.999) {
          this.fitContentWidth = 0
          this.fitGutter = 0
        }
        break
      }
      this.emitState(wc.isLoading())
      if (changed) {
        // 在页面缩放生效后再校准一次所需宽度，避免滚动条/重排导致的几像素误差。
        this.scheduleAutoFit(160)
      }
    } catch {
      /* 页面脚本不可用（如加载中/已跳转）时忽略本次测量 */
    }
  }

  private syncAutoFitToWidth(width: number): void {
    if (this.zoom !== 0 || this.fitContentWidth <= 0) return
    const available = Math.max(0, width - this.fitGutter)
    const nextFactor = Math.min(1, Math.max(this.minFit(), available / this.fitContentWidth))
    if (Math.abs(nextFactor - this.autoFitFactor) < 0.001) return
    this.autoFitFactor = nextFactor
    this.applyZoomLevel()
  }

  private buildState(loading = false): GeneralBrowserState {
    const wc = this.view?.webContents
    const currentUrl = wc?.getURL() ?? ''
    const currentTitle = wc?.getTitle() ?? ''
    // 活动标签的标题/地址以当前 view 为准，避免导航中标签栏显示旧值。
    const tabs = this.tabs.map((tab) =>
      tab.id === this.activeTabId
        ? { id: tab.id, title: currentTitle || tab.title, url: currentUrl || tab.url }
        : { id: tab.id, title: tab.title, url: tab.url }
    )
    return {
      url: currentUrl,
      title: currentTitle,
      loading,
      canGoBack: wc?.navigationHistory.canGoBack() ?? false,
      canGoForward: wc?.navigationHistory.canGoForward() ?? false,
      zoom: this.effectiveZoomLevel(),
      error: this.lastError,
      tabs,
      activeTabId: this.activeTabId
    }
  }

  private emitState(loading = false): void {
    const webContents = this.hostWindow?.webContents
    if (!webContents || webContents.isDestroyed()) return
    webContents.send('browser:state', this.buildState(loading))
  }

  private emitData(): void {
    const webContents = this.hostWindow?.webContents
    if (!webContents || webContents.isDestroyed()) return
    webContents.send('browser:data', this.getData())
  }

  private emitDownloads(): void {
    const webContents = this.hostWindow?.webContents
    if (!webContents || webContents.isDestroyed()) return
    webContents.send('browser:downloads', this.downloads)
  }

  private registerDownloadHandler(): void {
    if (this.downloadHandlerRegistered) return
    this.downloadHandlerRegistered = true
    const targetSession = this.ensureSession()
    targetSession.on('will-download', (_event, item) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
      const filename = item.getFilename() || 'download'
      const dir = app.getPath('downloads')
      let target = join(dir, filename)
      let suffix = 1
      while (existsSync(target)) {
        const dot = filename.lastIndexOf('.')
        const base = dot > 0 ? filename.slice(0, dot) : filename
        const ext = dot > 0 ? filename.slice(dot) : ''
        target = join(dir, `${base} (${suffix})${ext}`)
        suffix += 1
      }
      try {
        mkdirSync(dir, { recursive: true })
        item.setSavePath(target)
      } catch (error) {
        this.log('[CiteWeave Browser] 设置下载路径失败', error)
      }
      const record: BrowserDownload = {
        id,
        filename,
        url: item.getURL(),
        path: target,
        totalBytes: item.getTotalBytes(),
        receivedBytes: 0,
        state: 'progressing',
        startTime: Date.now()
      }
      this.downloads.unshift(record)
      this.downloads = this.downloads.slice(0, 100)
      saveJson(DOWNLOAD_FILE, this.downloads)
      this.emitDownloads()

      item.on('updated', () => {
        record.receivedBytes = item.getReceivedBytes()
        record.totalBytes = item.getTotalBytes()
        this.emitDownloads()
      })

      item.on('done', (_event, state) => {
        record.receivedBytes = item.getReceivedBytes()
        record.totalBytes = item.getTotalBytes()
        record.state = state === 'completed' ? 'completed' : state === 'cancelled' ? 'cancelled' : 'interrupted'
        record.endTime = Date.now()
        saveJson(DOWNLOAD_FILE, this.downloads)
        this.emitDownloads()
      })
    })
  }

  private createView(): WebContentsView {
    this.registerDownloadHandler()
    const targetSession = this.ensureSession()
    try {
      targetSession.setUserAgent(CHROME_USER_AGENT, BROWSER_ACCEPT_LANG)
    } catch {
      /* 保持默认 UA */
    }
    const view = new WebContentsView({
      webPreferences: {
        session: targetSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        webSecurity: true
      }
    })
    const wc = view.webContents

    // 任意框架（包括跨域 iframe）想跳转到 weixin:// 等非网页协议时直接拦下，避免系统拉起外部客户端。
    wc.on('will-frame-navigate', (details) => {
      if (isUnsupportedFrameNavigation(details.url)) {
        details.preventDefault()
      }
    })

    // 普通新窗口链接（target=_blank / window.open 无尺寸参数）直接在侧栏面板内打开，
    // 替换当前页面并保留历史记录（后退即可回到旧页面），这样页面始终留在浏览器面板里，
    // 抓取/添加到笔记等工具栏能力可以继续使用。
    // 微信 / QQ 等第三方登录依赖带尺寸参数的 window.open 弹窗并保留 window.opener 回调；
    // 这类弹窗继续用同 session 的真实子窗口承接，让扫码登录流程能完整走完。
    wc.setWindowOpenHandler((details) => {
      const target = details.url || 'about:blank'
      const features = details.features || ''
      const wantsPopup = /(?:^|,)\s*(?:width|height|popup)\s*=/i.test(features)
      const hasPostBody = Boolean(details.postBody && details.postBody.data && details.postBody.data.length > 0)
      if (isWebUrl(target) && !wantsPopup && !hasPostBody) {
        setImmediate(() => {
          if (wc.isDestroyed()) return
          this.prepareUserAgent(wc, target)
          wc.loadURL(target).catch((error) => {
            const info = parseLoadUrlError(error, target)
            if (isAbortLoadError(info) || this.lastError) return
            this.lastError = info
            this.emitState(false)
          })
        })
        return { action: 'deny' }
      }
      if (isWebUrl(target) || target === 'about:blank') {
        const options: Electron.BrowserWindowConstructorOptions = {
          width: 520,
          height: 720,
          minWidth: 360,
          minHeight: 420,
          autoHideMenuBar: true,
          backgroundColor: '#ffffff',
          webPreferences: {
            session: targetSession,
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: false
          }
        }
        if (this.hostWindow) options.parent = this.hostWindow
        return { action: 'allow', overrideBrowserWindowOptions: options }
      }
      return { action: 'deny' }
    })
    wc.on('did-create-window', (childWindow) => {
      try {
        childWindow.setMenuBarVisibility(false)
        childWindow.webContents.setUserAgent(CHROME_USER_AGENT)
      } catch {
        /* 忽略子窗口设置失败 */
      }
      // 子窗口同样只允许网页协议：防止弹窗页再通过 weixin:// 等协议拉起外部客户端。
      const childWc = childWindow.webContents
      childWc.on('will-frame-navigate', (details) => {
        if (isUnsupportedFrameNavigation(details.url)) {
          details.preventDefault()
        }
      })
      childWc.setWindowOpenHandler((details) => {
        const target = details.url || 'about:blank'
        if (target === 'about:blank' || isWebUrl(target)) {
          const options: Electron.BrowserWindowConstructorOptions = {
            width: 520,
            height: 720,
            minWidth: 360,
            minHeight: 420,
            autoHideMenuBar: true,
            backgroundColor: '#ffffff',
            parent: childWindow,
            webPreferences: {
              session: targetSession,
              contextIsolation: true,
              nodeIntegration: false,
              sandbox: false
            }
          }
          return { action: 'allow', overrideBrowserWindowOptions: options }
        }
        return { action: 'deny' }
      })
    })

    wc.on('will-navigate', (details, url) => {
      const target = url || details.url
      if (isInternalUrl(target) || isWebUrl(target)) {
        // 仅主框架导航才切换 UA：必应页里的静默登录 iframe / 服务端跳转也会触发子框架导航事件，
        // 若跟着切回桌面 UA，会在「桌面 UA → 回必应 → 再切移动 UA」之间形成无限重载。
        if (isWebUrl(target) && details.isMainFrame) this.prepareUserAgent(wc, target)
        return
      }
      details.preventDefault()
    })

    wc.on('did-start-loading', () => {
      this.lastError = null
      this.emitState(true)
    })
    wc.on('did-stop-loading', () => this.emitState(false))
    wc.on('did-navigate', (_event, url) => {
      // 重定向/首屏加载后如与当前 UA 不匹配（例如从桌面版必应跳到移动版），自动重载为正确版本。
      this.syncBingUserAgent(wc, url)
      this.recordVisit(url, wc.getTitle())
      this.syncActiveTabMeta()
      // 新页面按当前侧栏宽度重新测量；避免沿用上一页的缩放。
      this.resetAutoFit(true)
      this.emitState()
    })
    wc.on('did-navigate-in-page', () => this.emitState())
    wc.on('page-title-updated', () => {
      this.syncActiveTabMeta()
      this.emitState()
    })
    wc.on('did-finish-load', () => {
      // 加载失败时 Chromium 的错误页同样会触发 did-finish-load，不能在这里清除 did-fail-load 的错误；
      // 旧错误会在下一次 did-start-loading 时清除。
      this.emitState(false)
      if (!this.lastError) this.recordVisit(wc.getURL(), wc.getTitle())
      this.scheduleAutoFit(120)
    })
    wc.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 || errorCode === -27) return
      this.lastError = { code: errorCode, description: errorDescription || '加载失败', url: validatedURL || '' }
      this.emitState(false)
    })
    wc.on('render-process-gone', (_event, details) => {
      this.log('[CiteWeave Browser] 页面进程退出', details.reason, details.exitCode)
      this.lastError = { code: -1, description: '页面进程异常退出', url: wc.getURL() }
      this.emitState(false)
    })

    return view
  }

  private makeTabId(): string {
    return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  }

  /** 把当前 view 注册为首个标签（兼容旧的单视图初始化路径）。 */
  private ensureFirstTab(): void {
    if (!this.view || this.tabs.length > 0) return
    this.activeTabId = this.makeTabId()
    this.tabs.push({
      id: this.activeTabId,
      view: this.view,
      title: this.view.webContents.getTitle() || '新标签页',
      url: this.view.webContents.getURL() || BROWSER_HOME_URL
    })
  }

  /** 新开标签页：保留当前正在读的页面，在新视图里加载目标地址。 */
  openNewTab(rawInput: string): GeneralBrowserState {
    const url = resolveBrowserInput(rawInput)
    if (!this.hostWindow || this.hostWindow.isDestroyed()) {
      return this.navigate(rawInput)
    }
    this.ensureFirstTab()
    // 隐藏当前标签（不销毁，保留阅读位置与历史）。
    this.hide()
    const view = this.createView()
    this.hostWindow.contentView.addChildView(view)
    // 新标签必须立刻落到可见区域；只靠 ResizeObserver 在宽度不变时不会触发，页面会是一片空白。
    view.setBounds(this.lastVisibleBounds)
    view.webContents.focus()
    view.webContents.setZoomLevel(this.zoom)
    this.prepareUserAgent(view.webContents, url)
    const id = this.makeTabId()
    this.tabs.push({ id, view, title: url, url })
    this.view = view
    this.activeTabId = id
    this.lastError = null
    view.webContents.loadURL(url).catch((error) => {
      const info = parseLoadUrlError(error, url)
      if (isAbortLoadError(info) || this.lastError) return
      this.lastError = info
      this.emitState(false)
    })
    this.emitState(true)
    return this.getState()
  }

  selectTab(id: string): GeneralBrowserState {
    const tab = this.tabs.find((item) => item.id === id)
    if (!tab || !this.hostWindow || this.hostWindow.isDestroyed()) return this.getState()
    if (this.view && this.view !== tab.view) {
      try {
        if (this.hostWindow.contentView.children.includes(this.view)) {
          this.hostWindow.contentView.removeChildView(this.view)
        }
      } catch {
        /* 忽略 */
      }
    }
    this.view = tab.view
    this.activeTabId = id
    this.lastError = null
    try {
      if (!this.hostWindow.contentView.children.includes(tab.view)) {
        this.hostWindow.contentView.addChildView(tab.view)
      }
    } catch {
      /* 忽略 */
    }
    this.setBounds(this.lastVisibleBounds)
    this.syncBingUserAgent(this.view.webContents)
    this.view.webContents.focus()
    this.resetAutoFit(true)
    this.emitState(this.view.webContents.isLoading())
    return this.getState()
  }

  closeTab(id: string): GeneralBrowserState {
    const index = this.tabs.findIndex((item) => item.id === id)
    if (index < 0) return this.getState()
    const [tab] = this.tabs.splice(index, 1)
    try {
      this.hostWindow?.contentView.removeChildView(tab.view)
      tab.view.webContents.close()
    } catch {
      /* 忽略 */
    }
    if (this.tabs.length === 0) {
      this.view = null
      this.activeTabId = ''
      this.lastError = null
      this.emitState(false)
      return this.getState()
    }
    const next = this.tabs[Math.min(index, this.tabs.length - 1)]
    this.view = next.view
    this.activeTabId = next.id
    this.lastError = null
    if (this.hostWindow && !this.hostWindow.contentView.children.includes(next.view)) {
      try {
        this.hostWindow.contentView.addChildView(next.view)
      } catch {
        /* 忽略 */
      }
    }
    this.setBounds(this.lastVisibleBounds)
    this.view.webContents.focus()
    this.emitState(this.view.webContents.isLoading())
    return this.getState()
  }

  private syncActiveTabMeta(): void {
    const wc = this.view?.webContents
    if (!wc || !this.activeTabId) return
    const tab = this.tabs.find((item) => item.id === this.activeTabId)
    if (!tab) return
    tab.url = wc.getURL() || tab.url
    const title = wc.getTitle()
    if (title) tab.title = title
  }

  private recordVisit(url: string, title: string): void {
    if (!isWebUrl(url)) return
    const entry = normalizeEntry({ url, title })
    if (!entry) return
    this.data.history = dedupeEntries([entry, ...this.data.history]).slice(0, 100)
    saveJson(DATA_FILE, this.data)
    this.emitData()
  }

  /**
   * 保证有一个可用于后台任务的 WebContentsView。
   * 链接转资料插件不依赖用户先打开浏览器面板：这里在应用窗口里创建一个 0×0 的隐藏视图，
   * 复用同一套隔离 session，但不会抢占可见区域。
   */
  ensureBackgroundView(): WebContentsView {
    if (this.view) return this.view
    const host = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0]
    if (!host || host.isDestroyed()) throw new Error('没有可用的应用窗口，请先打开 Cite Weave。')
    this.hostWindow = host
    this.view = this.createView()
    host.contentView.addChildView(this.view)
    this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    this.view.webContents.setZoomLevel(0)
    this.autoFitFactor = 1
    this.fitContentWidth = 0
    this.fitGutter = 0
    this.lastError = null
    return this.view
  }

  attach(hostWindow: BrowserWindow, bounds: { x: number; y: number; width: number; height: number }): GeneralBrowserState {
    if (this.hostWindow && this.hostWindow !== hostWindow && this.view) {
      try {
        this.hostWindow.contentView.removeChildView(this.view)
      } catch {
        /* 忽略已销毁窗口 */
      }
    }
    this.hostWindow = hostWindow
    if (!this.view) {
      this.view = this.createView()
      hostWindow.contentView.addChildView(this.view)
      this.zoom = 0
      this.autoFitFactor = 1
      this.fitContentWidth = 0
      this.fitGutter = 0
      this.lastError = null
      this.view.webContents.setZoomLevel(0)
      this.prepareUserAgent(this.view.webContents, BROWSER_HOME_URL, bounds.width)
      this.view.webContents.loadURL(BROWSER_HOME_URL).catch((error) => {
        const info = parseLoadUrlError(error, BROWSER_HOME_URL)
        this.log('[CiteWeave Browser] 首次加载失败', error)
        // 首次加载常被用户的下一次导航中止；真正错误已由 did-fail-load 记录，不能覆盖。
        if (isAbortLoadError(info) || this.lastError) return
        this.lastError = info
        this.emitState(false)
      })
    } else {
      try {
        if (!hostWindow.contentView.children.includes(this.view)) hostWindow.contentView.addChildView(this.view)
      } catch {
        /* 忽略 */
      }
    }
    this.ensureFirstTab()
    this.setBounds(bounds)
    this.view.webContents.focus()
    const state = this.buildState(this.view.webContents.isLoading())
    this.emitState(state.loading)
    this.emitData()
    this.emitDownloads()
    return state
  }

  setBounds(bounds: { x: number; y: number; width: number; height: number }): void {
    if (!this.view) return
    const clamped = {
      x: Math.max(0, Math.round(bounds.x)),
      y: Math.max(0, Math.round(bounds.y)),
      width: Math.max(0, Math.round(bounds.width)),
      height: Math.max(0, Math.round(bounds.height))
    }
    const widthChanged = clamped.width > 0 && clamped.width !== this.lastVisibleBounds.width
    if (clamped.width > 0 && clamped.height > 0) this.lastVisibleBounds = clamped
    this.view.setBounds(clamped)
    if (widthChanged) {
      // 侧栏宽度跨过阈值时，把必有页面切换为移动版/桌面版并重载一次。
      this.syncBingUserAgent(this.view.webContents)
      // 已确认需要等比缩放的页面：拖动时按宽度连续重算缩放，文字/图标与面板同帧缩放。
      this.syncAutoFitToWidth(clamped.width)
      this.scheduleAutoFit()
    }
  }

  show(): GeneralBrowserState {
    if (!this.view) return this.getState()
    this.setBounds(this.lastVisibleBounds)
    this.scheduleAutoFit()
    this.view.webContents.focus()
    this.emitState(this.view.webContents.isLoading())
    return this.getState()
  }

  hide(): void {
    if (!this.view) return
    this.clearFitTimer()
    const current = this.view.getBounds()
    if (current.width > 0 && current.height > 0) this.lastVisibleBounds = current
    this.view.setBounds({ x: 0, y: 0, width: 0, height: 0 })
  }

  destroy(): void {
    this.clearFitTimer()
    this.autoFitFactor = 1
    this.fitContentWidth = 0
    this.fitGutter = 0
    for (const tab of this.tabs) {
      try {
        this.hostWindow?.contentView.removeChildView(tab.view)
      } catch {
        /* 忽略 */
      }
      try {
        tab.view.webContents.close()
      } catch {
        /* 忽略 */
      }
    }
    this.tabs = []
    this.view = null
    this.activeTabId = ''
    this.hostWindow = null
    this.lastVisibleBounds = { x: 0, y: 0, width: 0, height: 0 }
    this.zoom = 0
    this.lastError = null
  }

  getState(): GeneralBrowserState {
    return this.buildState(this.view?.webContents.isLoading() ?? false)
  }

  navigate(rawInput: string): GeneralBrowserState {
    const url = resolveBrowserInput(rawInput)
    const wc = this.view?.webContents
    if (wc) {
      this.lastError = null
      this.prepareUserAgent(wc, url)
      wc.loadURL(url).catch((error) => {
        const info = parseLoadUrlError(error, url)
        this.log('[CiteWeave Browser] 导航失败', error)
        // did-fail-load 已写入准确错误码时不再覆盖；被新导航中止（ERR_ABORTED）忽略。
        if (isAbortLoadError(info) || this.lastError) return
        this.lastError = info
        this.emitState(false)
      })
    }
    this.emitState(true)
    return this.getState()
  }

  goBack(): GeneralBrowserState {
    const wc = this.view?.webContents
    if (wc?.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
    this.emitState()
    return this.getState()
  }

  goForward(): GeneralBrowserState {
    const wc = this.view?.webContents
    if (wc?.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
    this.emitState()
    return this.getState()
  }

  reload(): GeneralBrowserState {
    const wc = this.view?.webContents
    if (wc) {
      this.lastError = null
      if (wc.getURL()) wc.reload()
      else wc.loadURL(BROWSER_HOME_URL).catch(() => undefined)
    }
    this.emitState(true)
    return this.getState()
  }

  stop(): GeneralBrowserState {
    this.view?.webContents.stop()
    this.emitState(false)
    return this.getState()
  }

  private applyZoom(delta: number): GeneralBrowserState {
    if (!this.view) return this.getState()
    this.clearFitTimer()
    this.zoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((this.zoom + delta).toFixed(2))))
    // 手动缩放时退出自动适配，由用户自行控制大小。
    this.autoFitFactor = 1
    this.fitContentWidth = 0
    this.fitGutter = 0
    this.applyZoomLevel()
    this.emitState()
    return this.getState()
  }

  zoomIn(): GeneralBrowserState {
    return this.applyZoom(ZOOM_STEP)
  }

  zoomOut(): GeneralBrowserState {
    return this.applyZoom(-ZOOM_STEP)
  }

  resetZoom(): GeneralBrowserState {
    this.zoom = 0
    this.autoFitFactor = 1
    this.fitContentWidth = 0
    this.fitGutter = 0
    this.applyZoomLevel()
    this.emitState()
    this.scheduleAutoFit(60)
    return this.getState()
  }

  getData(): BrowserData {
    return {
      favorites: [...this.data.favorites],
      history: [...this.data.history],
      recommended: [...this.data.recommended],
      seedVersion: this.data.seedVersion
    }
  }

  toggleFavorite(value: unknown): BrowserData {
    const entry = normalizeEntry(value)
    if (!entry) return this.getData()
    const key = urlKey(entry.url)
    const exists = this.data.favorites.some((item) => urlKey(item.url) === key)
    this.data.favorites = exists
      ? this.data.favorites.filter((item) => urlKey(item.url) !== key)
      : [entry, ...this.data.favorites]
    saveJson(DATA_FILE, this.data)
    this.emitData()
    return this.getData()
  }

  clearHistory(): BrowserData {
    this.data.history = []
    saveJson(DATA_FILE, this.data)
    this.emitData()
    return this.getData()
  }

  addRecommended(value: unknown): BrowserData {
    const entry = normalizeEntry(value)
    if (!entry) return this.getData()
    this.data.recommended = dedupeEntries([entry, ...this.data.recommended])
    saveJson(DATA_FILE, this.data)
    this.emitData()
    return this.getData()
  }

  removeRecommended(url: unknown): BrowserData {
    if (typeof url !== 'string') return this.getData()
    const key = urlKey(url)
    this.data.recommended = this.data.recommended.filter((item) => urlKey(item.url) !== key)
    saveJson(DATA_FILE, this.data)
    this.emitData()
    return this.getData()
  }

  getDownloads(): BrowserDownload[] {
    return this.downloads.map((item) => ({ ...item }))
  }

  openDownload(id: unknown): { ok: boolean; error?: string } {
    const record = this.downloads.find((item) => item.id === id)
    if (!record || !existsSync(record.path)) return { ok: false, error: '文件不存在或已被移动。' }
    void shell.openPath(record.path)
    return { ok: true }
  }

  showDownloadInFolder(id: unknown): { ok: boolean; error?: string } {
    const record = this.downloads.find((item) => item.id === id)
    if (!record || !existsSync(record.path)) return { ok: false, error: '文件不存在或已被移动。' }
    shell.showItemInFolder(record.path)
    return { ok: true }
  }

  removeDownload(id: unknown): BrowserDownload[] {
    this.downloads = this.downloads.filter((item) => item.id !== id)
    saveJson(DOWNLOAD_FILE, this.downloads)
    this.emitDownloads()
    return this.getDownloads()
  }

  clearDownloads(): BrowserDownload[] {
    this.downloads = []
    saveJson(DOWNLOAD_FILE, this.downloads)
    this.emitDownloads()
    return this.getDownloads()
  }

  focus(): void {
    this.view?.webContents.focus()
  }

  /** 当前页面地址与标题（供抓取服务使用）。 */
  currentUrl(): string {
    return this.view?.webContents.getURL() ?? ''
  }

  currentTitle(): string {
    return this.view?.webContents.getTitle() ?? ''
  }

  /**
   * 在当前页面主框架执行只读脚本并返回结果。
   * 仅在 http/https 页面可用；脚本由主进程抓取服务构造，不来自渲染层。
   */
  async runPageScript(script: string): Promise<unknown> {
    const wc = this.view?.webContents
    if (!wc || wc.isDestroyed() || !isWebUrl(wc.getURL())) return null
    return wc.executeJavaScript(script, true)
  }

  /**
   * 整页快照（类似 Zotero 的网页快照）：把当前页面从顶部到底部截成「一张」完整长图。
   * - 统一按 1100px 宽度排版出图（与窗口/侧栏宽度无关），先触发懒加载图片与滚动加载；
   * - 截图前隐藏悬浮名片 / 二维码弹层 / 固定吸顶条等遮挡物（用 visibility 隐藏吸顶元素避免重排），
   *   截完恢复，不改变用户页面的原有状态；
   * - 页面特别长时按段截取，再用画布拼成一张完整长图，不再中途截断。
   */
  async capturePageSnapshot(): Promise<
    | { ok: true; bytes: Uint8Array; width: number; height: number }
    | { ok: false; error: string }
  > {
    const view = this.view
    const wc = view?.webContents
    if (!view || !wc || wc.isDestroyed() || !isWebUrl(wc.getURL())) {
      return { ok: false, error: '没有可截图的网页' }
    }
    const SNAP_WIDTH = 1100
    const SNAP_VIEWPORT_HEIGHT = 900
    const MAX_HEIGHT = 60000
    const SEGMENT_HEIGHT = 4000
    const STYLE_ID = 'cw-snapshot-style'
    const HIDE_CLASS = 'cw-snapshot-hide'
    const debug = wc.debugger
    let attachedHere = false
    const prevBounds = view.getBounds()
    const needResize = prevBounds.width < 480 || prevBounds.height < 240
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
    const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
      Promise.race([
        promise,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`snapshot timeout ${ms}ms`)), ms))
      ])
    /** 截完恢复页面：移除临时样式与隐藏标记。 */
    const restorePage = async () => {
      if (wc.isDestroyed()) return
      await withTimeout(
        wc.executeJavaScript(
          `(() => {
            const style = document.getElementById('${STYLE_ID}');
            if (style) style.remove();
            document.querySelectorAll('.${HIDE_CLASS}').forEach((el) => el.classList.remove('${HIDE_CLASS}'));
          })()`,
          true
        ),
        4_000
      ).catch(() => undefined)
    }
    try {
      // 先把后台 0×0 的视图放大到正常视口：否则页面按 0 宽度排版，高度会变成几十万像素。
      if (needResize) {
        view.setBounds({ x: 0, y: 0, width: SNAP_WIDTH, height: SNAP_VIEWPORT_HEIGHT })
        await sleep(260)
      }
      if (!debug.isAttached()) {
        debug.attach('1.3')
        attachedHere = true
      }
      await withTimeout(debug.sendCommand('Page.enable'), 5_000).catch(() => undefined)
      // 统一按固定宽度排版：页面再窄也不会把文章拉成几万像素，长图宽度与清晰度保持稳定。
      await withTimeout(
        debug.sendCommand('Emulation.setDeviceMetricsOverride', {
          width: SNAP_WIDTH,
          height: SNAP_VIEWPORT_HEIGHT,
          deviceScaleFactor: 1,
          mobile: false
        }),
        5_000
      ).catch(() => undefined)
      await sleep(220)
      // 触发懒加载图片与滚动加载，避免长截图下半段仍是占位图（限制滚动步数与总时长）。
      await withTimeout(
        wc.executeJavaScript(
          `(async () => {
            const imgs = Array.from(document.querySelectorAll('img'));
            for (const img of imgs) {
              const real = img.getAttribute('data-src') || img.getAttribute('data-original') || img.getAttribute('data-lazy-src') || img.getAttribute('data-actualsrc');
              const cur = img.currentSrc || img.getAttribute('src') || '';
              if (real && (!cur || cur.startsWith('data:'))) { try { img.src = real; } catch (e) {} }
              img.loading = 'eager';
            }
            const total = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
            const limit = Math.min(total, 60000);
            for (let y = 0, step = 0; y < limit && step < 80; y += 900, step += 1) {
              window.scrollTo(0, y);
              await new Promise((r) => setTimeout(r, 35));
            }
            window.scrollTo(0, 0);
            await Promise.all(imgs.slice(0, 100).map((img) => img.complete ? null : new Promise((r) => { img.onload = img.onerror = r; setTimeout(r, 1200); })));
            return total;
          })()`,
          true
        ),
        15_000
      ).catch(() => null)
      // 隐藏遮挡物：公众号悬浮名片 / 二维码弹层 / 其它固定定位（吸顶）浮层。
      await withTimeout(
        wc.executeJavaScript(
          `(() => {
            let style = document.getElementById('${STYLE_ID}');
            if (!style) {
              style = document.createElement('style');
              style.id = '${STYLE_ID}';
              style.textContent = '#js_profile_card, #js_profile_card_modal, #js_pc_qr_code, .qr_code_pc_outer, .qr_code_pc_inner, .qr_code_pc, #js_emotion_panel_pc, #js_alert_panel, .weui-dialog__wrp, .wx_network_msg_wrp { display: none !important; } .${HIDE_CLASS} { visibility: hidden !important; opacity: 0 !important; }';
              (document.head || document.documentElement).appendChild(style);
            }
            const nodes = document.body ? document.body.querySelectorAll('*') : [];
            for (const el of nodes) {
              const tag = el.tagName;
              if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'LINK' || tag === 'META' || tag === 'NOSCRIPT') continue;
              let cs;
              try { cs = getComputedStyle(el); } catch (e) { continue; }
              if (cs.display === 'none' || cs.visibility === 'hidden') continue;
              // 只隐藏 fixed / sticky 的悬浮层；保留布局空间（visibility）避免页面重排。
              if (cs.position === 'fixed' || cs.position === 'sticky') el.classList.add('${HIDE_CLASS}');
            }
            return true;
          })()`,
          true
        ),
        8_000
      ).catch(() => null)
      await sleep(160)
      const metrics = (await withTimeout(debug.sendCommand('Page.getLayoutMetrics'), 8_000)) as {
        cssContentSize?: { width: number; height: number }
        contentSize?: { width: number; height: number }
      }
      const size = metrics.cssContentSize ?? metrics.contentSize ?? { width: SNAP_WIDTH, height: SNAP_VIEWPORT_HEIGHT }
      const width = Math.max(320, Math.min(2600, Math.ceil(size.width || SNAP_WIDTH)))
      const fullHeight = Math.max(240, Math.ceil(size.height || SNAP_VIEWPORT_HEIGHT))
      const height = Math.min(fullHeight, MAX_HEIGHT)
      const capture = async (y: number, h: number): Promise<Buffer | null> => {
        const shot = (await withTimeout(
          debug.sendCommand('Page.captureScreenshot', {
            format: 'jpeg',
            quality: 84,
            fromSurface: true,
            captureBeyondViewport: true,
            clip: { x: 0, y, width, height: h, scale: 1 }
          }),
          30_000
        )) as { data?: string }
        if (!shot?.data) return null
        return Buffer.from(shot.data, 'base64')
      }
      let bytes: Buffer | null = null
      if (height <= 12000) {
        // 常规长度一次截全。
        bytes = await capture(0, height)
      } else {
        // 超长页面分段截取，再拼成一张完整长图（单张过大时底层纹理可能截断或空白）。
        const { createCanvas, loadImage } = await import('@napi-rs/canvas')
        const canvas = createCanvas(width, height)
        const ctx = canvas.getContext('2d')
        for (let y = 0; y < height; y += SEGMENT_HEIGHT) {
          const segHeight = Math.min(SEGMENT_HEIGHT, height - y)
          const part = await capture(y, segHeight)
          if (!part) return { ok: false, error: `第 ${Math.floor(y / SEGMENT_HEIGHT) + 1} 段截图失败` }
          const image = await loadImage(part)
          ctx.drawImage(image, 0, y, width, segHeight)
        }
        bytes = canvas.toBuffer('image/jpeg', 84)
      }
      if (!bytes || bytes.length === 0) return { ok: false, error: '截图为空' }
      return { ok: true, bytes: new Uint8Array(bytes), width, height }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    } finally {
      await restorePage()
      try {
        await withTimeout(debug.sendCommand('Emulation.clearDeviceMetricsOverride'), 3_000)
      } catch {
        /* 忽略 */
      }
      if (attachedHere) {
        try {
          debug.detach()
        } catch {
          /* 忽略 */
        }
      }
      if (needResize) {
        try {
          view.setBounds(prevBounds)
        } catch {
          /* 忽略 */
        }
      }
    }
  }

  /**
   * 使用内置浏览器会话请求文档资源（文献抓取下载 PDF 等），沿用该站点的登录 Cookie。
   * 仅允许 http/https，限制大小与超时，并返回明确的失败原因。
   */
  async fetchDocument(
    url: string,
    referer: string,
    options: { accept?: string; maxBytes?: number; timeoutMs?: number } = {}
  ): Promise<{ ok: true; bytes: Uint8Array; contentType: string } | { ok: false; error: string; status?: number }> {
    if (!isWebUrl(url)) return { ok: false, error: '下载地址无效' }
    const maxBytes = Math.max(1024, options.maxBytes ?? 60 * 1024 * 1024)
    const timeoutMs = Math.max(1000, options.timeoutMs ?? 30_000)
    const targetSession = this.ensureSession()
    try {
      const response = await targetSession.fetch(url, {
        method: 'GET',
        headers: {
          'User-Agent': CHROME_USER_AGENT,
          Referer: referer || BROWSER_HOME_URL,
          Accept: options.accept ?? 'application/pdf,application/octet-stream,*/*;q=0.8'
        },
        credentials: 'include',
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (!response.ok) return { ok: false, error: `HTTP ${response.status}`, status: response.status }
      const contentType = response.headers.get('content-type') || ''
      const declaredLength = Number(response.headers.get('content-length') || 0)
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        return { ok: false, error: `文件超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限` }
      }
      const buffer = await response.arrayBuffer()
      if (buffer.byteLength === 0) return { ok: false, error: '下载内容为空' }
      if (buffer.byteLength > maxBytes) {
        return { ok: false, error: `文件超过 ${Math.round(maxBytes / 1024 / 1024)} MB 上限` }
      }
      return { ok: true, bytes: new Uint8Array(buffer), contentType }
    } catch (error) {
      const name = (error as { name?: string } | null)?.name || ''
      return { ok: false, error: name === 'TimeoutError' || name === 'AbortError' ? '下载超时' : '网络请求失败' }
    }
  }

  /**
   * 截取当前内置浏览器页面（PNG 字节）。用于文献抓取时页面没有可下载 PDF（如付费墙/订阅页）
   * 的替代附件：只保存当前可见页面，不绕过登录或付费限制。
   */
  async capturePagePng(): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; error: string }> {
    const wc = this.view?.webContents
    if (!wc || wc.isDestroyed()) return { ok: false, error: '内置浏览器尚未就绪' }
    try {
      const image = await wc.capturePage()
      if (!image || image.isEmpty()) return { ok: false, error: '当前页面截图为空' }
      const png = image.toPNG()
      if (!png || png.length === 0) return { ok: false, error: '当前页面截图为空' }
      return { ok: true, bytes: new Uint8Array(png) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : '页面截图失败' }
    }
  }

  /**
   * 使用内置浏览器会话请求资源（图片抓取用），沿用该站点的登录 Cookie。
   * 仅允许 http/https，限制大小与超时，失败返回 null。
   */
  async fetchResource(
    url: string,
    referer: string,
    options?: { accept?: string; maxBytes?: number; timeoutMs?: number }
  ): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const result = await this.fetchDocument(url, referer, {
      accept: options?.accept ?? 'image/avif,image/webp,image/png,image/jpeg,image/*,*/*;q=0.8',
      maxBytes: options?.maxBytes ?? 16 * 1024 * 1024,
      timeoutMs: options?.timeoutMs ?? 15_000
    })
    return result.ok ? { bytes: result.bytes, contentType: result.contentType } : null
  }
}

let instance: GeneralBrowser | null = null

export function getGeneralBrowser(): GeneralBrowser {
  if (!instance) {
    instance = new GeneralBrowser((message, ...args) => console.log(message, ...args))
  }
  return instance
}

function resolveHostWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  const browserWindow = BrowserWindow.fromWebContents(event.sender)
  if (browserWindow && !browserWindow.isDestroyed()) return browserWindow
  return null
}

function sanitizeBounds(payload: unknown): { x: number; y: number; width: number; height: number } | null {
  if (!payload || typeof payload !== 'object') return null
  const value = payload as Record<string, unknown>
  const nums = ['x', 'y', 'width', 'height'].map((key) => Number(value[key]))
  if (nums.some((n) => !Number.isFinite(n))) return null
  return { x: nums[0], y: nums[1], width: nums[2], height: nums[3] }
}

export function registerGeneralBrowserHandlers(): void {
  const browser = getGeneralBrowser()

  ipcMain.handle('browser:attach', (event, payload: unknown) => {
    const hostWindow = resolveHostWindow(event)
    const bounds = sanitizeBounds(payload)
    if (!hostWindow || !bounds) return { ok: false, error: '浏览器区域参数无效。' }
    return { ok: true, state: browser.attach(hostWindow, bounds) }
  })
  ipcMain.handle('browser:set-bounds', (event, payload: unknown) => {
    const bounds = sanitizeBounds(payload)
    if (!bounds || !resolveHostWindow(event)) return { ok: false }
    browser.setBounds(bounds)
    return { ok: true }
  })
  // 同步边界通道：右侧栏拖动时在 ResizeObserver 同一帧内直接更新原生视图，
  // 避免异步 invoke + rAF 导致原生页面比 DOM 慢一帧、拖动发飘。
  ipcMain.on('browser:set-bounds-sync', (event, payload: unknown) => {
    const bounds = sanitizeBounds(payload)
    if (!bounds || !resolveHostWindow(event)) {
      event.returnValue = false
      return
    }
    browser.setBounds(bounds)
    event.returnValue = true
  })
  ipcMain.handle('browser:show', () => ({ ok: true, state: browser.show() }))
  ipcMain.handle('browser:hide', () => {
    browser.hide()
    return { ok: true }
  })
  ipcMain.handle('browser:destroy', () => {
    browser.destroy()
    return { ok: true }
  })
  ipcMain.handle('browser:get-state', () => ({ ok: true, state: browser.getState() }))
  ipcMain.handle('browser:navigate', (_event, input: unknown) => ({
    ok: true,
    state: browser.navigate(typeof input === 'string' ? input : '')
  }))
  ipcMain.handle('browser:new-tab', (_event, input: unknown) => ({
    ok: true,
    state: browser.openNewTab(typeof input === 'string' ? input : '')
  }))
  ipcMain.handle('browser:select-tab', (_event, id: unknown) => ({
    ok: true,
    state: browser.selectTab(typeof id === 'string' ? id : '')
  }))
  ipcMain.handle('browser:close-tab', (_event, id: unknown) => ({
    ok: true,
    state: browser.closeTab(typeof id === 'string' ? id : '')
  }))
  ipcMain.handle('browser:go-back', () => ({ ok: true, state: browser.goBack() }))
  ipcMain.handle('browser:go-forward', () => ({ ok: true, state: browser.goForward() }))
  ipcMain.handle('browser:reload', () => ({ ok: true, state: browser.reload() }))
  ipcMain.handle('browser:stop', () => ({ ok: true, state: browser.stop() }))
  ipcMain.handle('browser:zoom-in', () => ({ ok: true, state: browser.zoomIn() }))
  ipcMain.handle('browser:zoom-out', () => ({ ok: true, state: browser.zoomOut() }))
  ipcMain.handle('browser:zoom-reset', () => ({ ok: true, state: browser.resetZoom() }))
  ipcMain.handle('browser:get-data', () => ({ ok: true, data: browser.getData() }))
  ipcMain.handle('browser:toggle-favorite', (_event, entry: unknown) => ({
    ok: true,
    data: browser.toggleFavorite(entry)
  }))
  ipcMain.handle('browser:clear-history', () => ({ ok: true, data: browser.clearHistory() }))
  ipcMain.handle('browser:add-recommended', (_event, entry: unknown) => ({
    ok: true,
    data: browser.addRecommended(entry)
  }))
  ipcMain.handle('browser:remove-recommended', (_event, url: unknown) => ({
    ok: true,
    data: browser.removeRecommended(url)
  }))
  ipcMain.handle('browser:get-downloads', () => ({ ok: true, downloads: browser.getDownloads() }))
  ipcMain.handle('browser:download-open', (_event, id: unknown) => browser.openDownload(id))
  ipcMain.handle('browser:download-show', (_event, id: unknown) => browser.showDownloadInFolder(id))
  ipcMain.handle('browser:download-remove', (_event, id: unknown) => ({
    ok: true,
    downloads: browser.removeDownload(id)
  }))
  ipcMain.handle('browser:download-clear', () => ({ ok: true, downloads: browser.clearDownloads() }))
}
