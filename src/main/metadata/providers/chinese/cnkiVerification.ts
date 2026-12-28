/**
 * CNKI 人工验证（独立验证窗口 + 独立持久化会话，对应 Jasminum 的 CookieSandbox 弹窗）。
 *
 * 与 Jasminum 一致的机制：
 *   - CNKI 检索被 403 时，响应体 message 字段会给出**带 returnUrl 的验证页地址**；
 *   - 打开该地址（含 returnUrl）让用户自己完成滑块验证；
 *   - 验证成功后站点会把页面跳回 returnUrl，并在**同一 session** 里记录验证状态；
 *   - 之后用同一 session 的 fetch 重试检索即可拿到结果。
 *
 * 为什么验证窗口必须带 returnUrl：只打开 CNKI 首页的验证，过完之后没有「回到检索」的上下文，
 * 站点不会把验证状态绑定到随后的检索请求上——这正是「跳了验证也拿不到结果」的原因。
 *
 * 合规边界：
 * - 不读取、不复制、不导出、不打印任何 Cookie（本模块完全不接触 cookies API）；
 * - 不向 CNKI 页面注入脚本，不自动点击、不自动提交表单、不绕过验证码；
 * - 窗口就是 CNKI 页面本身，用户自行操作；用户名/密码我们看不到也不保存。
 */

import { session, BrowserWindow } from 'electron'
import type { Session } from 'electron'

const CNKI_PARTITION = 'persist:cnki-cn'
// 无 403 消息时的兜底验证入口（CNKI 首页检索页，会自行重定向到验证页）。
const CNKI_HOME_URL =
  'https://kns.cnki.net/kns8s/defaultresult/index?crossids=YSTT4HG0%2CLSTPFY1C%2CJUP3MUPD%2CMPMFIG1A%2CWQ0UVIAA%2CBLZOG7CK%2CPWFIRAGL%2CEMRPGLPA%2CNLBO1Z6R%2CNN3FJMUV&korder=SU&kw='

let verified = false
let verifyWindow: BrowserWindow | null = null
let verifyResolvers: Array<(ok: boolean) => void> = []

export function cnkiSession(): Session {
  return session.fromPartition(CNKI_PARTITION)
}

export function isCnkiVerified(): boolean {
  return verified
}

export function markCnkiVerified(): void {
  verified = true
  const resolvers = verifyResolvers
  verifyResolvers = []
  for (const resolve of resolvers) resolve(true)
}

export function invalidateCnkiVerification(): void {
  verified = false
}

/** 从 403 响应体里取出验证页地址（Jasminum: respJson.message）。 */
export function extractVerificationUrl(message: string): string | null {
  if (typeof message !== 'string') return null
  const trimmed = message.trim()
  if (!/^https?:\/\//i.test(trimmed)) return null
  try {
    return new URL(trimmed).toString()
  } catch {
    return null
  }
}

/**
 * 打开（或聚焦）CNKI 验证窗口。
 * verificationUrl 为 403 响应里的带 returnUrl 的验证地址；缺省则用首页兜底。
 */
export function openCnkiVerificationWindow(verificationUrl?: string): { opened: boolean; url: string } {
  const target = verificationUrl || CNKI_HOME_URL
  if (verifyWindow && !verifyWindow.isDestroyed()) {
    if (verificationUrl) verifyWindow.loadURL(verificationUrl).catch(() => undefined)
    verifyWindow.show()
    verifyWindow.focus()
    return { opened: true, url: target }
  }
  const win = new BrowserWindow({
    width: 1120,
    height: 800,
    show: true,
    title: 'CNKI 人工验证 — 完成滑块后自动回到检索',
    autoHideMenuBar: true,
    webPreferences: {
      session: cnkiSession(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true
    }
  })
  verifyWindow = win
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.on('closed', () => {
    if (verifyWindow === win) verifyWindow = null
    const resolvers = verifyResolvers
    verifyResolvers = []
    for (const resolve of resolvers) resolve(false)
  })

  // 验证完成后：页面离开 /verify/ 且回到 kns.cnki.net 正常页 → 记录验证通过。
  // 只观察 URL / 标题，不读取页面内容、不读 Cookie。
  const checkDone = (url: string, title: string): void => {
    if (verified) return
    const stillVerifyPage = url.includes('/verify/') || /安全验证|captcha/i.test(title)
    const isNormalCnki = url.startsWith('https://kns.cnki.net/') && !url.includes('/verify/')
    console.log('[CiteWeave CNKI] 验证窗口状态', JSON.stringify({
      url: url.slice(0, 120),
      title,
      stillVerifyPage,
      isNormalCnki
    }))
    if (!stillVerifyPage && isNormalCnki) {
      markCnkiVerified()
    }
  }
  win.webContents.on('did-navigate', (_e, url) => checkDone(url, win.webContents.getTitle()))
  win.webContents.on('did-navigate-in-page', (_e, url) => checkDone(url, win.webContents.getTitle()))
  win.webContents.on('page-title-updated', (_e, title, explicitSet) => {
    if (explicitSet) checkDone(win.webContents.getURL(), title)
  })
  win.webContents.on('did-finish-load', () => checkDone(win.webContents.getURL(), win.webContents.getTitle()))

  win.loadURL(target).catch((error) => {
    console.error('[CiteWeave CNKI] 打开验证窗口失败', error)
  })
  return { opened: true, url: target }
}

/**
 * 等待用户完成 CNKI 验证：打开带 returnUrl 的验证页并阻塞等待。
 * 返回 true 表示验证通过；false 表示用户关闭窗口放弃。
 */
export function waitForCnkiVerification(verificationUrl?: string): Promise<boolean> {
  if (verified) return Promise.resolve(true)
  openCnkiVerificationWindow(verificationUrl)
  return new Promise<boolean>((resolve) => {
    verifyResolvers.push(resolve)
  })
}

/** 用户点「我已完成验证」：标记验证通过。 */
export function confirmCnkiVerified(): void {
  markCnkiVerified()
}

export function closeCnkiVerificationWindow(): void {
  if (verifyWindow && !verifyWindow.isDestroyed()) verifyWindow.close()
}
