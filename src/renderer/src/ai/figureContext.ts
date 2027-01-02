/**
 * AI 助手的「画图/图表理解」自动触发逻辑（纯函数，无渲染依赖）：
 * - 识别用户提问是否在问论文中的图/表/示意图（无需任何按钮）；
 * - 从提问里的「图 3 / Fig. 2 / 表 1」等引用定位所在页，或回退到当前阅读页；
 * - 提取图表标题/说明，供无法传图的运行时（外部 CLI）也能做文字解读。
 */

export type FigureRef = { kind: 'figure' | 'table'; label: string }

const ZH_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10
}

function zhToNumber(value: string): string {
  if (/^\d/.test(value)) return value
  if (value === '十') return '10'
  if (value.length === 1) return String(ZH_DIGITS[value] ?? value)
  if (value[0] === '十') return String(10 + (ZH_DIGITS[value[1]] || 0))
  if (value[1] === '十') return String((ZH_DIGITS[value[0]] || 0) * 10 + (ZH_DIGITS[value[2]] || 0))
  return value
}

/** 提取提问中的图表引用，如「图3」「表 2」「Fig. 1A」「Figure 4」。 */
export function extractFigureRefs(query: string): FigureRef[] {
  const text = query || ''
  const refs: FigureRef[] = []
  const pattern =
    /((?<!试|意|地|蓝|版|宏|构|拼)图|(?<!代|发|列|外|仪|报|手)表|Figure|Fig\.?|Table|Scheme)\s*([0-9]{1,3}[a-zA-Z]?|[一二三四五六七八九十]{1,3})/gi
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    const kind: FigureRef['kind'] = /表|table/i.test(match[1]) ? 'table' : 'figure'
    const label = zhToNumber(match[2]).toLowerCase()
    if (!refs.some((item) => item.kind === kind && item.label === label)) {
      refs.push({ kind, label })
    }
  }
  return refs
}

/** 判断用户提问是否在问论文中的图表/插图（自动触发画图理解，不依赖按钮或快捷词）。 */
export function detectFigureIntent(query: string): boolean {
  const text = (query || '').trim()
  if (!text) return false
  if (extractFigureRefs(text).length > 0) return true
  if (/画图理解|识图/.test(text)) return true
  const zhDirect =
    /(?:图表|图注|图例|图题|表题|插图|示意图|流程图|柱状图|折线图|条形图|散点图|热图|曲线图|坐标轴|横轴|纵轴|这张图|这幅图|这个图|这图|上图|下图|附图|图里|图中|图上|表里|表中|表上|图说明|图表示|图展示|图显示|图表明|图反映|画图理解|识图|看图)/.test(
      text
    )
  const zhLook =
    /(?:看|读|解读|解释|分析|说明|讲|理解|描述|总结)(?:一下|下)?(?:这|那|上|下)?(?:张|幅|个)?(?:图|表|曲线|表格)/.test(
      text
    )
  const enDirect =
    /\b(?:figure|fig\.?|table|chart|diagram|schematic|plot|graph|heatmap|histogram)\b|\b(?:axes|axis|legend|colorbar|color bar|scale bar|panel|inset|x-axis|y-axis)\b/i.test(
      text
    )
  const drawingOnly =
    /(?:帮我|请|给我|能不能|可以)?\s*(?:画|绘制|作图|生成|做)\s*(?:一|1)?\s*(?:张|幅|个)?\s*(?:图|流程图|示意图|思维导图|结构图)/.test(
      text
    )
  // 只是在让 AI「画一张图」而没有引用论文里的图（如图3、这张图、图中）：不当作图表理解
  const mentionsExistingFigure =
    /(?:这张图|这幅图|这个图|这图|上图|下图|图中|图里|图的|如图|见图|图示|Figure|Fig\.?)/i.test(text)
  if (drawingOnly && !mentionsExistingFigure) return false
  return zhDirect || zhLook || enDirect
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function refWords(kind: FigureRef['kind']): string {
  return kind === 'table' ? '(?:表|Table)' : '(?:图|Figure|Fig\\.?|Scheme)'
}

function labelCandidates(label: string): string[] {
  const base = label.replace(/[a-z]+$/i, '')
  return base && base !== label ? [label, base] : [label]
}

/** 页面中是否有以该引用开头的图表标题行（如行首「图3 ...」「Figure 2. ...」）。 */
function hasCaptionLine(pageText: string, ref: FigureRef): boolean {
  return labelCandidates(ref.label).some((label) => {
    const re = new RegExp(`^\\s*${refWords(ref.kind)}\\s*${escapeRegExp(label)}(?![0-9])`, 'im')
    return re.test(pageText)
  })
}

function hasRefMention(pageText: string, ref: FigureRef): boolean {
  return labelCandidates(ref.label).some((label) => {
    const re = new RegExp(
      `(?:^|[^\\w])${refWords(ref.kind)}\\s*${escapeRegExp(label)}(?![0-9])`,
      'i'
    )
    return re.test(pageText)
  })
}

/**
 * 根据提问里的图表引用找目标页；找不到引用时回退当前阅读页。
 * 最多返回 maxPages 页（默认 2 页），避免一次附带过多截图。
 */
export function pickFigurePages(
  query: string,
  pageTexts: string[],
  currentPage: number,
  maxPages = 2
): number[] {
  const total = Math.max(1, pageTexts.length)
  const picked: number[] = []
  const add = (pageNumber: number) => {
    const page = Math.min(total, Math.max(1, Math.floor(pageNumber || 1)))
    if (!picked.includes(page) && picked.length < maxPages) picked.push(page)
  }
  for (const ref of extractFigureRefs(query)) {
    let captionPage = 0
    let mentionPage = 0
    for (let index = 0; index < pageTexts.length; index += 1) {
      const text = pageTexts[index] || ''
      if (!captionPage && hasCaptionLine(text, ref)) captionPage = index + 1
      if (!mentionPage && hasRefMention(text, ref)) mentionPage = index + 1
    }
    if (captionPage) add(captionPage)
    else if (mentionPage) add(mentionPage)
  }
  if (picked.length === 0) add(currentPage || 1)
  return picked
}

/** 从目标页提取图表标题/说明片段，供模型（或无法传图时）作为文字依据。 */
export function extractFigureCaptions(
  pageTexts: string[],
  pages: number[]
): Array<{ page: number; text: string }> {
  const out: Array<{ page: number; text: string }> = []
  const captionStart = /^(?:图|表|Figure|Fig\.?|Table|Scheme)\s*(?:\d+[a-z]?|[一二三四五六七八九十]{1,3})(?:[\s.:：、\-—]|$)/i
  for (const page of pages) {
    const text = pageTexts[page - 1] || ''
    if (!text.trim()) continue
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
    let count = 0
    for (let index = 0; index < lines.length && count < 5; index += 1) {
      if (!captionStart.test(lines[index])) continue
      let snippet = lines[index]
      const next = lines[index + 1]
      if (snippet.length < 80 && next && !captionStart.test(next)) {
        snippet = `${snippet} ${next}`
      }
      out.push({ page, text: snippet.slice(0, 320) })
      count += 1
    }
    if (count === 0) {
      const inline = text.replace(/\s+/g, ' ').match(
        /(?:图|表|Figure|Fig\.?|Table)\s*\d+[a-z]?[\s.:：、].{12,260}/
      )
      if (inline) out.push({ page, text: inline[0].trim().slice(0, 320) })
    }
    if (out.length >= 8) break
  }
  return out.slice(0, 8)
}

/** 构造注入系统提示词的「画图/图表理解」说明块。 */
export function buildFigurePromptBlock(args: {
  pages: number[]
  capturedPages: number[]
  captions: Array<{ page: number; text: string }>
}): string {
  const { pages, capturedPages, captions } = args
  const lines: string[] = ['【画图/图表理解（自动触发）】']
  if (capturedPages.length > 0) {
    lines.push(
      `用户的问题与论文中的图表/插图有关。系统已自动截取 PDF 第 ${capturedPages.join('、')} 页的页面图像并随本条消息附上：请优先结合图像中的坐标轴、图例、曲线/柱状/散点、标注、表格数值与单位来回答；引用时标注页码 [p.页码]。看不清、被截断或图中没有的信息要如实说明，不要编造具体数值。`
    )
  } else {
    lines.push(
      `用户的问题与论文中的图表/插图有关，但系统没有自动截取页面图像（「额度调节 → 图表自动截页」默认关闭，或当前运行时不支持传图）。若本条消息附有图片，请结合图片回答；否则依据下方自动提取的图表标题/说明以及正文上下文来解读，并明确说明这是基于文字说明的解读，不要编造图中具体数值。`
    )
  }
  if (captions.length > 0) {
    lines.push('自动提取的图表标题/说明：')
    for (const caption of captions) {
      lines.push(`- [p.${caption.page}] ${caption.text}`)
    }
  } else if (pages.length > 0) {
    lines.push(
      `（未在第 ${pages.join('、')} 页文本中识别到标准图表标题，请结合页面正文${capturedPages.length > 0 ? '与截图' : ''}自行定位图表。）`
    )
  }
  return lines.join('\n')
}
