/**
 * 合成文字层修复（OCR 纠错层）。
 *
 * ## 为什么需要
 * 扫描件转出的 PDF（典型如 CAJ→PDF 转换器产物）内嵌一层「第三方 OCR 文字层」：
 * 它能读出汉字，但常带错字，并且**完全丢失阿拉伯数字与拉丁字母**
 * （这些字符绘制在非嵌入的 Adobe-GB1 CID 字体里，PDF.js 无法映射而退化成空格）。
 * Zotero 同样直接使用这层文字，所以错字与缺失数字在 Zotero 里一样存在。
 *
 * ## 实测结论（决定了本模块的策略）
 * 同一份 1957 年扫描件上逐字比对：
 * - 出版商内嵌层：「不速碴面…翼剖面」「尾翼颤振拾了一个黄全新的研究」；
 * - 自有 Tesseract OCR：「不连续面…壳副面」「是村顿振答了一个完公新的研究」；
 * - 图像真值：「在不连续面分开的平行气流中振动的翼剖面」「本文对尾翼颤振拾了一个完全新的研究」。
 *
 * 即：两者**各有对错、互有优势**——内嵌层正文连贯、OCR 能读数字与拉丁字母。
 * 因此本模块**不做整层覆盖**，而是分三类证据逐处裁决：
 *
 * 1. 「文档内自投票」：同一页眉在多页重复出现时，错误形态各异，正确形态占多数。
 *    实测「罗时耸」(1 次) → 「罗时钧」(9 次)、「翼舌面/翼剖而/魏剖面」→「翼剖面」。
 * 2. 「拉丁/数字回填」：内嵌层完全没有而 OCR 高置信度读出的 ASCII 字符，按对齐位置补回。
 *    实测可补回「第1卷 第3期」「1957 年 8 月」——这是内嵌层根本无法提供的证据。
 * 3. 「孤立串归一」：全文只出现一次、却存在高频近形的片段，视为第三方 OCR 的误识。
 *    该规则**只在判定为合成层的文档上生效**——排版正常的论文里罕见术语同样只出现一次，
 *    无差别套用会破坏正确内容。
 *
 * 所有修复都会记入 FusionReport，可在界面与日志中审计。
 */
import type { NativeOcrPage, NativeOcrWord } from './nativeOcrService'

export type FusionRepairKind =
  /** 文档内自投票：重复出现的块按多数形态归一。 */
  | 'header-vote'
  /** 内嵌层缺失的拉丁字母/数字，由 OCR 回填。 */
  | 'latin-restore'
  /** 全文只出现一次的片段归一到高频近形。 */
  | 'rare-normalize'
  /** 行尾悬挂的孤立引号被清理。 */
  | 'dangling-mark'

export type FusionRepair = {
  pageNumber: number
  kind: FusionRepairKind
  before: string
  after: string
  reason: string
}

export type FusionReport = {
  /** 是否判定为「合成文字层」文档。 */
  synthetic: boolean
  /** 判定依据（可读文本）。 */
  signal: string
  repairs: FusionRepair[]
  stats: {
    /** 参与自投票的重复块数量。 */
    headerClusters: number
    /** 被改写的行数。 */
    linesRepaired: number
    /** 回填的拉丁/数字字符数。 */
    latinCharsRestored: number
  }
}

/** 修复参数。 */
export type FusionOptions = {
  /** 判定为合成层的生产工具/作者标识。 */
  syntheticPatterns?: RegExp
  /** 自投票所需的最少重复次数。 */
  minClusterSize?: number
  /** 孤立串归一允许的编辑距离。 */
  maxRareEditDistance?: number
  /** 常见形态至少出现的次数。 */
  minFrequentCount?: number
  /** 可信形态（投票胜出）所需的最低票数。 */
  minTrustedVotes?: number
  /** 可信形态与待修正词之间允许的编辑距离。 */
  maxTrustedDistance?: number
  /** 自投票时的行相似度门槛（编辑距离）。 */
  maxVoteDistance?: number
  /** OCR 采信所需的逐词置信度。 */
  ocrOverrideConfidence?: number
  /** OCR 回填所需的逐词置信度。 */
  latinRestoreConfidence?: number
  /** 参与拉丁回填的最大页数（首页与次页对元数据有意义）。 */
  maxPages?: number
}

const DEFAULT_OPTIONS: Required<FusionOptions> = {
  syntheticPatterns: /caj2?pdf|caj|ocrpro|\bocr\b|abbyy|nuance|recogniz|tesseract|全能扫描|扫描件|itext/i,
  minClusterSize: 3,
  maxRareEditDistance: 1,
  minFrequentCount: 3,
  minTrustedVotes: 3,
  maxTrustedDistance: 1,
  maxVoteDistance: 3,
  ocrOverrideConfidence: 90,
  latinRestoreConfidence: 60,
  maxPages: 3
}

/** 参与修复的行。 */
export type FusionLine = {
  pageNumber: number
  text: string
  index: number
}

/** 行尾悬挂引号：第三方 OCR 常把装饰符号黏在正文末尾。 */
const DANGLING_QUOTE = /[‘“'「『]+$/u

/** 统计全文中每个字符的出现次数。 */
function charCounts(document: string): Map<string, number> {
  const counts = new Map<string, number>()
  for (const ch of document) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  return counts
}

/** 判定文档是否带「第三方 OCR 合成文字层」。 */
export function detectSyntheticTextLayer(
  info: Record<string, unknown> | undefined,
  options: FusionOptions = {}
): { synthetic: boolean; signal: string } {
  const patterns = options.syntheticPatterns ?? DEFAULT_OPTIONS.syntheticPatterns
  const fields = ['Creator', 'Producer', 'Author', 'Title', 'Subject']
  for (const field of fields) {
    const value = info?.[field]
    if (typeof value !== 'string' || !value.trim()) continue
    const match = patterns.exec(value)
    if (match) return { synthetic: true, signal: `${field}=${value.trim()}（命中 ${match[0]}）` }
  }
  return { synthetic: false, signal: '' }
}

/** 去掉空白后的比较键。 */
function key(value: string): string {
  return value.replace(/\s+/g, '')
}

/**
 * LCS 相似度：2 × 公共子序列长度 ÷ 两串总长。
 * 第三方 OCR 的同一页眉在不同页上的变体差异很大，编辑距离不适合做聚类判据，
 * 相似度更能反映「是不是同一段内容」。
 */
export function similarity(a: string, b: string): number {
  const n = a.length
  const m = b.length
  if (!n || !m) return 0
  if (n * m > 4_000_000) return 0
  let previous = new Array<number>(m + 1).fill(0)
  for (let i = 1; i <= n; i += 1) {
    const current = new Array<number>(m + 1).fill(0)
    for (let j = 1; j <= m; j += 1) {
      current[j] = a[i - 1] === b[j - 1]
        ? previous[j - 1] + 1
        : Math.max(previous[j], current[j - 1])
    }
    previous = current
  }
  return (2 * previous[m]) / (n + m)
}

/** 编辑距离（Levenshtein），超过 limit 提前返回 limit + 1。 */
export function editDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
      current.push(value)
      if (value < rowMin) rowMin = value
    }
    if (rowMin > limit) return limit + 1
    previous = current
  }
  return previous[b.length]
}

/**
 * 用 LCS 把成员对齐到模板，返回 [模板位置, 成员位置] 对。
 * 只用于位置投票，容忍长度差异；规模过大时放弃对齐（返回空）。
 */
export function alignToTemplate(member: string, template: string): Array<[number, number]> {
  const n = template.length
  const m = member.length
  if (n * m > 2_000_000) return []
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      table[i][j] = template[i - 1] === member[j - 1]
        ? table[i - 1][j - 1] + 1
        : Math.max(table[i - 1][j], table[i][j - 1])
    }
  }
  const pairs: Array<[number, number]> = []
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    if (template[i - 1] === member[j - 1] && table[i][j] === table[i - 1][j - 1] + 1) {
      pairs.push([i - 1, j - 1])
      i -= 1
      j -= 1
    } else if (table[i - 1][j] >= table[i][j - 1]) {
      i -= 1
    } else {
      j -= 1
    }
  }
  return pairs.reverse()
}

/**
 * 文档内自投票：把跨页重复出现的块（典型是页眉）按「同一位置的多数形态」归一。
 *
 * 做法：每页前若干行收集为候选块，按相似度聚类；对每个聚类选长度中位数的成员作为模板，
 * 用 LCS 把其它成员对齐到模板后逐位置投票取多数，得到规范形态。
 */
export function voteRepeatedBlocks(
  pageLines: string[][],
  options: FusionOptions = {}
): Map<string, { canonical: string; votes: number; members: number; tokenVotes: Map<string, number> }> {
  const minClusterSize = options.minClusterSize ?? DEFAULT_OPTIONS.minClusterSize
  const headerDepth = 4
  const clusters: Array<{ template: string; members: string[] }> = []

  for (const lines of pageLines) {
    for (const raw of lines.slice(0, headerDepth)) {
      const stripped = key(raw)
      if (stripped.length < 6) continue
      let placed = false
      for (const cluster of clusters) {
        if (Math.abs(cluster.template.length - stripped.length) > Math.max(4, stripped.length * 0.35)) continue
        // 页眉的 OCR 变体彼此差异可以很大（「不速敏面 / 不述掀面 / 不巫搜面」），
        // 因此用 LCS 相似度而不是编辑距离来判定是否属于同一个重复块。
        if (similarity(cluster.template, stripped) < 0.6) continue
        cluster.members.push(raw)
        placed = true
        break
      }
      if (!placed) clusters.push({ template: stripped, members: [raw] })
    }
  }

  const result = new Map<string, { canonical: string; votes: number; members: number; tokenVotes: Map<string, number> }>()
  for (const cluster of clusters) {
    if (cluster.members.length < minClusterSize) continue
    const voted = voteCluster(cluster.members)
    if (!voted) continue
    // 逐词计票：某个词在多少个成员里原样出现过，才是这个词的证据。
    // 整簇票数只能说明「这一段被重复识别过」，不能区分簇内的具体某个词。
    const tokenVotes = new Map<string, number>()
    for (const member of cluster.members) {
      for (const token of member.split(/\s+/)) {
        if (!token) continue
        tokenVotes.set(token, (tokenVotes.get(token) ?? 0) + 1)
      }
    }
    result.set(cluster.template, {
      canonical: voted.text,
      votes: voted.votes,
      members: cluster.members.length,
      tokenVotes
    })
  }
  return result
}

/**
 * 对一个聚类做逐位置多数投票。
 * 模板取长度中位数的成员（保留原始空格），成员用 LCS 对齐到模板后逐位置投票。
 */
function voteCluster(members: string[]): { text: string; votes: number } | null {
  const sorted = [...members].sort((a, b) => a.length - b.length)
  const template = sorted[Math.floor(sorted.length / 2)]
  const columns: Array<Map<string, number>> = Array.from({ length: template.length }, () => new Map())
  for (const member of members) {
    for (const [ti, mi] of alignToTemplate(member, template)) {
      const bucket = columns[ti]
      const char = member[mi]
      bucket.set(char, (bucket.get(char) ?? 0) + 1)
    }
  }
  let out = ''
  let votes = 0
  for (let i = 0; i < template.length; i += 1) {
    const bucket = columns[i]
    let best = template[i]
    let bestCount = 0
    for (const [char, count] of bucket) {
      if (count > bestCount || (count === bestCount && char === template[i])) {
        best = char
        bestCount = count
      }
    }
    out += best
    votes += bestCount
  }
  // 多数票必须覆盖模板的一半以上，否则视为噪声，不采用。
  if (votes < members.length * (template.length / 2)) return null
  return { text: out, votes }
}

/**
 * 可信形态修复：只允许用「投票产生的规范形态」里的词去纠正其它位置的同形近词。
 *
 * 为什么不用「频次」做判据：实测在第三方 OCR 文字层里，高频短串几乎都是常见词的子串
 * （「剖面」「的平行」「中振动」…），任何只出现一次的 3–6 字片段都能在编辑距离 1 内
 * 撞上某个高频串，把「第 卷 第 期」改成「剖 面 尾 翼」、把摘要改得更差。
 * 频次本身不构成证据，「同一段内容被多个页面独立识别后投票胜出」才是。
 *
 * 规则：front matter 中的独立词（2–4 个汉字），若与某个**票数达标的**规范词只差一个字符，
 * 则采用该规范词。实测「罗 时 耸」→「罗 时 钧」（页眉投票 9 票）。
 */
export function applyTrustedTokens(
  documents: string[],
  trusted: Array<{ token: string; votes: number }>,
  options: FusionOptions = {}
): { texts: string[]; repairs: Array<{ before: string; after: string; count: number }> } {
  const minVotes = options.minTrustedVotes ?? DEFAULT_OPTIONS.minTrustedVotes
  const maxDistance = options.maxTrustedDistance ?? DEFAULT_OPTIONS.maxTrustedDistance
  // 可信词同样按「去空格、去非汉字」归一：页眉写「罗时钧」，首页作者行写「罗 时 耸」，
  // 只有在同一投影下才能比较。
  const trustedMap = new Map<string, number>()
  for (const item of trusted) {
    const compact = item.token.replace(/[^\p{Script=Han}]/gu, '')
    if (!compact || compact.length < 2 || compact.length > 4) continue
    if (item.votes < minVotes) continue
    trustedMap.set(compact, Math.max(trustedMap.get(compact) ?? 0, item.votes))
  }
  if (!trustedMap.size) return { texts: documents, repairs: [] }

  const applied = new Map<string, { before: string; after: string; count: number }>()
  const texts = documents.map((document) =>
    document
      .split('\n')
      .map((line) => {
        // 投影：只保留汉字，并记录每个汉字在原行中的位置。
        const compactChars: string[] = []
        const map: number[] = []
        for (let i = 0; i < line.length; i += 1) {
          if (!/\p{Script=Han}/u.test(line[i])) continue
          compactChars.push(line[i])
          map.push(i)
        }
        const compact = compactChars.join('')
        if (compact.length < 2 || compact.length > 4) return line
        // 候选必须是「唯一一个」在编辑距离内的可信词：
        // 两个候选都接近时说明证据不足以判定，宁可不改。
        const candidates = [...trustedMap.keys()].filter((token) =>
          token !== compact && editDistance(compact, token, maxDistance) <= maxDistance)
        if (candidates.length !== 1) return line
        const winner = candidates[0]
        const chars = [...line]
        for (let i = 0; i < map.length && i < winner.length; i += 1) {
          chars[map[i]] = winner[i]
        }
        const record = applied.get(compact)
        if (record) record.count += 1
        else applied.set(compact, { before: compact, after: winner, count: 1 })
        return chars.join('')
      })
      .join('\n')
  )

  return { texts, repairs: [...applied.values()] }
}

/**
 * 带回空位的 LCS 对齐：返回按顺序排列的对齐步骤。
 * ti 为模板位置，mi 为成员位置；任一为 null 表示该侧在此处没有对应字符。
 *
 * 内嵌文字层里的数字与拉丁字母会被映射成空格（无法识别的 CID 字形），
 * 所以要恢复它们必须能看到「OCR 有、内嵌层空着」的片段，而不是只看成对命中。
 */
export function alignWithGaps(
  template: string,
  member: string
): Array<{ ti: number | null; mi: number | null }> {
  const n = template.length
  const m = member.length
  if (n * m > 4_000_000) return []
  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      table[i][j] = template[i - 1] === member[j - 1]
        ? table[i - 1][j - 1] + 1
        : Math.max(table[i - 1][j], table[i][j - 1])
    }
  }
  const steps: Array<{ ti: number | null; mi: number | null }> = []
  let i = n
  let j = m
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && template[i - 1] === member[j - 1] && table[i][j] === table[i - 1][j - 1] + 1) {
      steps.push({ ti: i - 1, mi: j - 1 })
      i -= 1
      j -= 1
    } else if (i > 0 && (j === 0 || table[i - 1][j] >= table[i][j - 1])) {
      steps.push({ ti: i - 1, mi: null })
      i -= 1
    } else {
      steps.push({ ti: null, mi: j - 1 })
      j -= 1
    }
  }
  return steps.reverse()
}

/**
 * 拉丁/数字回填：内嵌层完全丢失 ASCII（数字与拉丁字母绘制在非嵌入 CID 字体里），
 * 用 OCR 的高置信度读数按对齐位置补回。
 *
 * 两条回填规则：
 * - 空格位回填：OCR 有、内嵌层对应位置是一个空格（被吞掉的字形）→ 用 OCR 内容替换该空格；
 * - 误识汉字回填：OCR 读到连续数字，而内嵌层对应位置是一个全文只出现一次的汉字
 *   （第三方 OCR 把「1957」认成「肠」这类情况）→ 用数字替换该汉字。
 */
export function restoreLatinFromOcr(
  embedded: string,
  ocrText: string,
  words: NativeOcrWord[],
  options: FusionOptions = {},
  rareChars: Set<string> = new Set()
): { text: string; restored: number } {
  const minConfidence = options.latinRestoreConfidence ?? DEFAULT_OPTIONS.latinRestoreConfidence
  if (!embedded || !ocrText) return { text: embedded, restored: 0 }
  if (embedded.length * ocrText.length > 4_000_000) return { text: embedded, restored: 0 }

  // 建立 OCR 文本中每个字符的置信度（按词归属）。
  const confByIndex = new Array<number>(ocrText.length).fill(0)
  {
    let cursor = 0
    for (const word of words) {
      if (!word.text) continue
      const at = ocrText.indexOf(word.text, cursor)
      if (at < 0) continue
      for (let i = 0; i < word.text.length; i += 1) confByIndex[at + i] = word.confidence
      cursor = at + word.text.length
    }
  }

  const steps = alignWithGaps(embedded, ocrText)
  if (!steps.length) return { text: embedded, restored: 0 }

  // 找出「OCR 有、内嵌层空着」的连续片段。
  const runs: Array<{ miStart: number; miEnd: number; templatePos: number; before: number | null }> = []
  let runStart = -1
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    const memberOnly = step.mi !== null && step.ti === null
    if (memberOnly) {
      if (runStart < 0) {
        runStart = index
        const prev = steps[index - 1]
        runs.push({
          miStart: step.mi!,
          miEnd: step.mi! + 1,
          templatePos: prev?.ti !== null && prev?.ti !== undefined ? prev.ti + 1 : 0,
          before: prev?.ti ?? null
        })
      } else {
        runs[runs.length - 1].miEnd = step.mi! + 1
      }
    } else if (runStart >= 0) {
      runStart = -1
    }
  }
  if (!runs.length) return { text: embedded, restored: 0 }

  const edits: Array<{ at: number; remove: number; insert: string }> = []
  let restored = 0
  for (const run of runs) {
    const content = ocrText.slice(run.miStart, run.miEnd)
    if (!content) continue
    if (!/[0-9A-Za-z]/.test(content)) continue
    const confidence = Math.min(
      ...Array.from({ length: content.length }, (_, k) => confByIndex[run.miStart + k] ?? 0)
    )
    if (confidence < minConfidence) continue

    // 规则一：内嵌层该位置是一个空格（被吞掉的字形）→ 用 OCR 内容替换。
    if (run.templatePos < embedded.length && embedded[run.templatePos] === ' ') {
      edits.push({ at: run.templatePos, remove: 1, insert: content })
      restored += content.length
      continue
    }
    // 规则二：内嵌层该位置是一个全文只出现一次的汉字，而 OCR 读到连续数字
    // → 第三方 OCR 把数字认成了那个汉字，用数字替换。
    const previous = run.before
    if (
      previous !== null && previous >= 0 && previous < embedded.length &&
      /\p{Script=Han}/u.test(embedded[previous]) && rareChars.has(embedded[previous]) &&
      /^\d{2,}$/.test(content)
    ) {
      edits.push({ at: previous, remove: 1, insert: content })
      restored += content.length
    }
  }
  if (!edits.length) return { text: embedded, restored: 0 }

  // 从后往前应用，避免位移。
  edits.sort((a, b) => b.at - a.at)
  let out = embedded
  for (const edit of edits) {
    out = out.slice(0, edit.at) + edit.insert + out.slice(edit.at + edit.remove)
  }
  return { text: out, restored }
}

/** 清理行尾悬挂的孤立引号。 */
export function stripDanglingMarks(text: string): string {
  return text.replace(DANGLING_QUOTE, '').trimEnd()
}

/** 融合所需的输入。 */
export type FusionInput = {
  /** 前若干页的文字层行（带页码）。 */
  lines: FusionLine[]
  /** 每一页的文字层纯文本（按页）。 */
  pageTexts: string[]
  /** 更多页的纯文本（只用于自投票统计，不参与行级替换）。 */
  extraPageTexts?: string[]
  /** 自有 OCR 的逐页结果。 */
  ocrPages?: NativeOcrPage[]
  /** PDF 信息。 */
  info?: Record<string, unknown>
  options?: FusionOptions
}

/** 融合结果。 */
export type FusionResult = {
  /** 修复后的行（内容可能变化，顺序与几何不变）。 */
  lines: FusionLine[]
  /** 修复后的逐页文本。 */
  pageTexts: string[]
  /** 修复后的整篇文本。 */
  text: string
  report: FusionReport
}

/**
 * 合成文字层融合入口。
 *
 * 顺序：
 * 1. 判定是否合成层文档；不是则原样返回（不改变任何现有行为）。
 * 2. 自投票：把跨页重复块的多数形态按字符位写回对应行（保留原有空格）。
 * 3. 拉丁/数字回填：从 OCR 补回内嵌层完全没有的 ASCII 字符。
 * 4. 孤立串归一：修正只出现一次的第三方 OCR 误识片段。
 * 5. 清理行尾悬挂引号。
 */
export function fuseTextLayer(input: FusionInput): FusionResult {
  const options = { ...DEFAULT_OPTIONS, ...(input.options ?? {}) }
  const detection = detectSyntheticTextLayer(input.info, options)
  const lines = input.lines.map((line) => ({ ...line }))
  const repairs: FusionRepair[] = []
  const stats: FusionReport['stats'] = {
    headerClusters: 0,
    linesRepaired: 0,
    latinCharsRestored: 0
  }

  if (!detection.synthetic) {
    return {
      lines,
      pageTexts: input.pageTexts,
      text: input.pageTexts.join('\n\n'),
      report: { synthetic: false, signal: '', repairs, stats }
    }
  }

  // ---- 2. 自投票：跨页重复块按多数形态归一 ----
  const pageLines = input.pageTexts.map((text) => text.split('\n').filter(Boolean))
  const extraLines = (input.extraPageTexts ?? []).map((text) => text.split('\n').filter(Boolean))
  const voted = voteRepeatedBlocks([...pageLines, ...extraLines], options)
  stats.headerClusters = voted.size
  const trustedTokens: Array<{ token: string; votes: number }> = []
  if (voted.size) {
    const canonicalList = [...voted.values()]
    for (const entry of canonicalList) {
      // 逐词计票：某个词在多少个成员里原样出现过，才是这个词的证据。
      for (const [token, count] of entry.tokenVotes) {
        trustedTokens.push({ token, votes: count })
      }
    }
    for (const line of lines) {
      const flat = key(line.text)
      if (flat.length < 6) continue
      let best: { canonical: string; votes: number } | undefined
      for (const entry of canonicalList) {
        if (Math.abs(key(entry.canonical).length - flat.length) > 4) continue
        if (similarity(key(entry.canonical), flat) < 0.6) continue
        if (!best || entry.votes > best.votes) best = entry
      }
      if (!best || best.canonical === line.text) continue
      // 按字符位替换，保留该行原有的空格与整体结构。
      const patched = applyCharacterVote(line.text, best.canonical)
      if (patched === line.text) continue
      repairs.push({
        pageNumber: line.pageNumber,
        kind: 'header-vote',
        before: line.text,
        after: patched,
        reason: `跨页重复块按多数形态归一（${best.votes} 票）`
      })
      line.text = patched
      stats.linesRepaired += 1
    }
  }

  // ---- 3. 拉丁/数字回填（逐页） ----
  const ocrByPage = new Map<number, NativeOcrPage>()
  for (const page of input.ocrPages ?? []) ocrByPage.set(page.pageNumber, page)

  // 全文只出现一次的汉字：第三方 OCR 把数字误认成汉字时（如「1957」→「肠」），
  // 用它判定「这个位置本该是数字」。
  const counts = charCounts(input.pageTexts.join('\n\n'))
  const rareChars = new Set(
    [...counts.entries()].filter(([, count]) => count === 1).map(([ch]) => ch)
  )

  const restoredPages: string[] = []
  for (let pageIndex = 0; pageIndex < input.pageTexts.length; pageIndex += 1) {
    const pageNumber = pageIndex + 1
    let text = input.pageTexts[pageIndex]
    const ocr = ocrByPage.get(pageNumber)
    if (ocr && pageNumber <= options.maxPages) {
      const restored = restoreLatinFromOcr(text, ocr.text, ocr.words, options, rareChars)
      if (restored.restored > 0) {
        repairs.push({
          pageNumber,
          kind: 'latin-restore',
          before: '',
          after: '',
          reason: `回填内嵌层缺失的拉丁/数字字符 ${restored.restored} 个`
        })
        stats.latinCharsRestored += restored.restored
        text = restored.text
      }
    }
    restoredPages.push(text)
  }

  // ---- 4. 可信形态修复：用投票胜出的规范词纠正 front matter 里的同形近词 ----
  const trusted = applyTrustedTokens(restoredPages, trustedTokens, options)
  if (trusted.repairs.length) {
    for (const item of trusted.repairs) {
      repairs.push({
        pageNumber: 0,
        kind: 'rare-normalize',
        before: item.before,
        after: item.after,
        reason: `用投票胜出的规范形态纠正（${item.count} 处）`
      })
    }
    // 按页把修复结果写回对应的行（保持行序与几何不变）。
    for (let pageIndex = 0; pageIndex < trusted.texts.length; pageIndex += 1) {
      const pageNumber = pageIndex + 1
      const before = restoredPages[pageIndex].split('\n')
      const after = trusted.texts[pageIndex].split('\n')
      if (before.length !== after.length) continue
      const pageLines = lines.filter((line) => line.pageNumber === pageNumber)
      for (let i = 0; i < before.length && i < pageLines.length; i += 1) {
        if (before[i] === after[i]) continue
        pageLines[i].text = after[i]
        stats.linesRepaired += 1
      }
    }
  }

  // ---- 5. 清理行尾悬挂引号 ----
  for (const line of lines) {
    const cleaned = stripDanglingMarks(line.text)
    if (cleaned === line.text) continue
    repairs.push({
      pageNumber: line.pageNumber,
      kind: 'dangling-mark',
      before: line.text,
      after: cleaned,
      reason: '清理行尾悬挂的孤立引号'
    })
    line.text = cleaned
    stats.linesRepaired += 1
  }

  // 以修复后的行重建逐页文本。
  const finalPages: string[] = []
  for (let pageIndex = 0; pageIndex < input.pageTexts.length; pageIndex += 1) {
    const pageNumber = pageIndex + 1
    const pageLinesFinal = lines.filter((line) => line.pageNumber === pageNumber)
    finalPages.push(pageLinesFinal.map((line) => line.text).join('\n'))
  }

  return {
    lines,
    pageTexts: finalPages,
    text: finalPages.join('\n\n'),
    report: { synthetic: true, signal: detection.signal, repairs, stats }
  }
}

/**
 * 把投票得到的规范形态按字符位写回原行。
 * 只替换对齐位置上不一致的字符，保留原行的空格与长度结构。
 */
function applyCharacterVote(line: string, canonical: string): string {
  // alignToTemplate(member, template) 返回 [模板位置, 成员位置]，
  // 这里模板是原行、成员是规范形态，因此返回的是 [原行位置, 规范位置]。
  const pairs = alignToTemplate(canonical, line)
  if (!pairs.length) return line
  const chars = [...line]
  for (const [lineIndex, canonicalIndex] of pairs) {
    if (chars[lineIndex] !== canonical[canonicalIndex]) chars[lineIndex] = canonical[canonicalIndex]
  }
  return chars.join('')
}
