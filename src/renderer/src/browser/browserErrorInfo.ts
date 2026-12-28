/**
 * 内置浏览器加载失败说明：把 Chromium 错误码转换为用户能看懂的原因与解决办法。
 * 仅做纯文本映射，不伪造任何加载结果。
 */
export type BrowserErrorLike = { code: number; description: string; url: string }

export type BrowserErrorInfo = {
  title: string
  cause: string
  solutions: string[]
  technical: string
  /** 触发失败的具体网址（用于重试/外部打开/展示） */
  url: string
}

type Rule = {
  title: string
  cause: string
  solutions: string[]
}

const CERT_RULE: Rule = {
  title: '网站证书校验失败',
  cause: '浏览器无法验证该网站的安全证书（证书过期、被中间网络劫持，或系统时间不正确）。',
  solutions: [
    '检查电脑的日期和时间是否正确。',
    '确认当前网络没有强制跳转或劫持（公共 Wi-Fi、代理软件拦截 HTTPS 时较常见）。',
    '如果这是你信任的站点，可尝试更换网络或在系统浏览器中打开。'
  ]
}

const TIMEOUT_RULE: Rule = {
  title: '连接超时',
  cause: '在规定时间内没有收到网站响应。常见原因：网络较慢或不稳定、目标站点在当前网络无法访问、代理/VPN 未生效。',
  solutions: [
    '确认网络连接正常后，点击「重试」。',
    '如果访问的是境外站点，请确认代理/VPN 已开启并生效（系统代理或 TUN 模式），再重试。',
    '点击「用系统浏览器打开」，确认同一网址在系统浏览器里能否访问。'
  ]
}

const RESET_RULE: Rule = {
  title: '连接被中断',
  cause: '网站或当前网络环境中断了连接（连接被重置）。常见原因：目标站点在当前网络无法直连、代理/VPN 未生效、网络不稳定。',
  solutions: [
    '检查网络后点击「重试」。',
    '如果访问的是境外站点，请确认本机代理/VPN（如 FlClash）已开启「系统代理」或「TUN 模式」并正常运行。',
    '点击「用系统浏览器打开」，对比系统浏览器能否访问；若系统浏览器也不行，说明需要调整网络或代理后再试。'
  ]
}

const RULES: Record<string, Rule> = {
  ERR_CONNECTION_RESET: RESET_RULE,
  ERR_CONNECTION_CLOSED: {
    title: '连接被关闭',
    cause: '网站在响应前关闭了连接，可能是网络不稳定、目标站点拒绝当前网络，或代理异常。',
    solutions: [
      '稍后点击「重试」。',
      '确认代理/VPN 工作正常，或切换网络后再试。',
      '点击「用系统浏览器打开」，确认该网址是否可访问。'
    ]
  },
  ERR_CONNECTION_FAILED: {
    title: '连接失败',
    cause: '无法与目标网站建立连接，可能是网络不可用、目标地址无法到达或代理设置异常。',
    solutions: [
      '检查网络连接是否正常。',
      '确认代理/VPN 已开启或关闭了无效的代理设置。',
      '点击「重试」或换用其他网址。'
    ]
  },
  ERR_CONNECTION_TIMED_OUT: TIMEOUT_RULE,
  ERR_TIMED_OUT: TIMEOUT_RULE,
  ERR_CONNECTION_REFUSED: {
    title: '连接被拒绝',
    cause: '目标服务器拒绝了连接请求。若你配置了本地代理，也可能是代理软件没有运行或端口不正确。',
    solutions: [
      '确认网址和端口是否正确。',
      '如果开启了系统代理/VPN，请确认代理软件已启动且端口正常（或暂时关闭代理后重试）。',
      '点击「重试」。'
    ]
  },
  ERR_NAME_NOT_RESOLVED: {
    title: '域名无法解析',
    cause: '无法把网址中的域名解析成服务器地址。常见原因：网址拼写错误、没有网络、DNS 异常，或该域名在当前网络被屏蔽。',
    solutions: [
      '检查网址拼写是否正确。',
      '确认网络连接正常；可尝试切换网络或修改 DNS 后重试。',
      '如果访问的是境外站点，请确认代理/VPN 已开启。'
    ]
  },
  ERR_NAME_RESOLUTION_FAILED: {
    title: '域名解析失败',
    cause: '当前网络无法解析该网站的域名。',
    solutions: ['检查网络连接与网址拼写。', '切换网络或开启可用的代理/VPN 后点击「重试」。']
  },
  ERR_INTERNET_DISCONNECTED: {
    title: '网络未连接',
    cause: '电脑当前没有连接到互联网，或网络刚断开。',
    solutions: ['请先连接 Wi-Fi 或网线，确认其他网页可以打开。', '网络恢复后点击「重试」。']
  },
  ERR_ADDRESS_UNREACHABLE: {
    title: '目标地址不可达',
    cause: '当前网络无法到达该服务器地址（可能是路由、防火墙或代理规则导致）。',
    solutions: ['检查网络和代理设置。', '确认该站点可在其他网络访问，然后点击「重试」。']
  },
  ERR_PROXY_CONNECTION_FAILED: {
    title: '代理服务器连接失败',
    cause: '系统或浏览器配置的代理地址无法连接（例如代理软件未启动，或端口已变更）。',
    solutions: [
      '打开你的代理/VPN 软件（如 FlClash），确认代理已启动且端口与系统代理设置一致。',
      '如果不需要代理，可在系统「设置 → 网络和 Internet → 代理」中关闭手动代理后重试。',
      '点击「重试」。'
    ]
  },
  ERR_TUNNEL_CONNECTION_FAILED: {
    title: '代理隧道建立失败',
    cause: '通过代理访问 HTTPS 网站时，代理未能建立安全隧道（常见于代理节点不可用或规则异常）。',
    solutions: [
      '在代理/VPN 软件中切换节点或模式（如系统代理/TUN），确认代理本身可用。',
      '稍后点击「重试」。'
    ]
  },
  ERR_EMPTY_RESPONSE: {
    title: '服务器没有返回内容',
    cause: '连接建立后网站没有返回任何数据，可能是站点暂时异常或网络中断。',
    solutions: ['稍后点击「重试」。', '确认该站点在系统浏览器中是否可访问。']
  },
  ERR_TOO_MANY_REDIRECTS: {
    title: '重定向次数过多',
    cause: '网站不断把页面跳转到其他地址，浏览器停止加载。常见原因：登录状态或 Cookie 异常、站点配置问题。',
    solutions: [
      '点击「用系统浏览器打开」，在外部浏览器中尝试打开或清理该站点的 Cookie。',
      '稍后点击「重试」。'
    ]
  },
  ERR_INVALID_URL: {
    title: '网址无效',
    cause: '输入的网址格式不正确，浏览器无法识别。',
    solutions: ['请输入完整的网址（以 http:// 或 https:// 开头，例如 https://chatgpt.com/）。']
  },
  ERR_ABORTED: {
    title: '加载已取消',
    cause: '页面加载被中止（可能是重复导航、下载或站点主动中断）。',
    solutions: ['点击「重试」重新加载。']
  }
}

const REGIONAL_AI_HOSTS: Array<{ host: string; name: string }> = [
  { host: 'chatgpt.com', name: 'ChatGPT' },
  { host: 'openai.com', name: 'OpenAI' },
  { host: 'claude.ai', name: 'Claude' },
  { host: 'gemini.google.com', name: 'Gemini' },
  { host: 'grok.com', name: 'Grok' },
  { host: 'perplexity.ai', name: 'Perplexity' }
]

const CONNECTION_LIKE = new Set([
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_CLOSED',
  'ERR_CONNECTION_FAILED',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_TIMED_OUT',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_NAME_RESOLUTION_FAILED',
  'ERR_ADDRESS_UNREACHABLE',
  'ERR_EMPTY_RESPONSE',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_CONNECTION_REFUSED'
])

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, '').toLowerCase()
  } catch {
    return ''
  }
}

function regionalAiName(url: string): string {
  const host = safeHost(url)
  if (!host) return ''
  for (const entry of REGIONAL_AI_HOSTS) {
    if (host === entry.host || host.endsWith(`.${entry.host}`)) return entry.name
  }
  return ''
}

function errorNameOf(description: string): string {
  const text = String(description || '').trim()
  const match = text.match(/ERR_[A-Z0-9_]+/i)
  if (match) return match[0].toUpperCase()
  if (/页面进程异常退出/.test(text)) return 'RENDERER_GONE'
  return ''
}

export function describeBrowserError(error: BrowserErrorLike): BrowserErrorInfo {
  const url = (error.url || '').trim()
  const code = Number.isFinite(error.code) ? error.code : 0
  const rawDescription = String(error.description || '').trim()
  const name = errorNameOf(rawDescription)

  // 证书类错误
  let rule: Rule | null = null
  if (name) rule = RULES[name] ?? null
  if (!rule && code <= -200 && code >= -219) rule = CERT_RULE
  if (!rule && code === -3) rule = RULES.ERR_ABORTED
  if (!rule && /证书|cert|SSL/i.test(rawDescription)) rule = CERT_RULE
  if (!rule && /页面进程异常退出/.test(rawDescription)) {
    rule = {
      title: '页面进程异常退出',
      cause: '负责显示网页的进程意外退出，页面内容已丢失（常见于内存不足或页面崩溃）。',
      solutions: ['点击「重试」重新加载页面。', '如果反复出现，关闭一些占用内存的程序后再试。']
    }
  }
  if (!rule) {
    // 兜底：按数字错误码匹配常见 Chromium 错误
    const codeMap: Record<number, string> = {
      [-7]: 'ERR_TIMED_OUT',
      [-118]: 'ERR_CONNECTION_TIMED_OUT',
      [-101]: 'ERR_CONNECTION_RESET',
      [-100]: 'ERR_CONNECTION_CLOSED',
      [-104]: 'ERR_CONNECTION_FAILED',
      [-102]: 'ERR_CONNECTION_REFUSED',
      [-105]: 'ERR_NAME_NOT_RESOLVED',
      [-106]: 'ERR_INTERNET_DISCONNECTED',
      [-109]: 'ERR_ADDRESS_UNREACHABLE',
      [-130]: 'ERR_PROXY_CONNECTION_FAILED',
      [-111]: 'ERR_TUNNEL_CONNECTION_FAILED',
      [-324]: 'ERR_EMPTY_RESPONSE',
      [-310]: 'ERR_TOO_MANY_REDIRECTS',
      [-300]: 'ERR_INVALID_URL'
    }
    const mapped = codeMap[code]
    if (mapped) rule = RULES[mapped] ?? null
  }

  const aiName = regionalAiName(url)
  const connectionLike = name ? CONNECTION_LIKE.has(name) : code === -7 || code === -101 || code === -118 || code === -130 || code === -111
  if (aiName && connectionLike) {
    const detailed = rule ?? RESET_RULE
    return {
      title: `暂时无法访问 ${aiName}`,
      cause: `${aiName} 在当前网络环境下无法直连（${detailed.title}）。这不一定是软件故障，通常是网络环境或代理未生效。`,
      solutions: [
        `确认可用的代理/VPN 已开启并生效（例如 FlClash 的「系统代理」或「TUN 模式」），然后点击「重试」。`,
        `点击「用系统浏览器打开」，如果系统浏览器能打开，可先在外部浏览器中使用 ${aiName}。`,
        '也可以改用可直接访问的 AI 站点（DeepSeek、Kimi、豆包、通义千问等），入口在「推荐网页 → AI」。'
      ],
      technical: `${name || '加载失败'}${code ? ` (${code})` : ''}${rawDescription && !name ? ` · ${rawDescription}` : ''}`,
      url
    }
  }

  if (rule) {
    const detail = rawDescription.length <= 120 ? rawDescription : rawDescription.slice(0, 120)
    return {
      title: rule.title,
      cause: rule.cause,
      solutions: rule.solutions,
      technical: `${name || detail || '加载失败'}${code ? ` (${code})` : ''}`,
      url
    }
  }

  return {
    title: '页面加载失败',
    cause: rawDescription
      ? `浏览器返回错误：${rawDescription.slice(0, 160)}`
      : '页面无法加载，可能是网络不可用、目标站点无响应或网址无效。',
    solutions: [
      '检查网址是否正确，确认网络连接正常后点击「重试」。',
      '如果开启了代理/VPN，请确认它正在正常运行，或暂时关闭后再试。',
      '点击「用系统浏览器打开」，确认该网址在外部浏览器中是否可访问。'
    ],
    technical: `${name || rawDescription || '未知错误'}${code ? ` (${code})` : ''}`,
    url
  }
}
