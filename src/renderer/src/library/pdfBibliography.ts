/**
 * 本地 PDF 参考文献表解析（纯函数，输入为逐页文本）：
 * - 定位「参考文献 / References / Bibliography」起始页；
 * - 按编号（[1] / 1. / (1)）切分条目，兼容多行换行；
 * - 无编号时按常见 APA / 作者-年份格式做保守切分；
 * - 提取 DOI / URL / 年份 / 标题 / 作者 / 期刊等结构化字段，失败时保留原文；
 * - 与在线数据源（OpenAlex / Crossref / Semantic Scholar）结果合并：
 *   PDF 文本层提供真实印刷顺序与出处，在线数据补齐 DOI、开放获取 PDF 与规范字段。
 */
import type { PaperReferenceItem } from '../../../shared/referencesTypes'

export type PdfBibliographyEntry = {
  number: string
  title: string
  authors: string[]
  year: string
  venue: string
  doi: string
  url: string
  page: number
  raw: string
}

const HEADING_RE =
  /^\s*(?:\d{1,2}\.?\s*)?(?:主\s*要\s*)?(?:参\s*考\s*文\s*献|引用\s*文\s*献|References|REFERENCES|Bibliography|BIBLIOGRAPHY|Reference\s+List|Literature\s+Cited|References\s+and\s+Notes|REFERENCES\s+AND\s+NOTES)\s*(?:[（(]\s*(?:References?|REFERENCES?|参考文献)\s*[）)])?\s*[:：]?\s*$/i
const STOP_RE =
  /^\s*(?:附\s*录|Appendix|致\s*谢|Acknowledg(?:e)?ments?|Supplementary|Supporting\s+Information|作者贡献|Author\s+Contributions|Conflict\s+of\s+Interest|Competing\s+Interests?)\b/i
const NUMBERED_START_RE =
  /^\s*(?:[\[［]\s*(\d{1,4})\s*[\]］]|[（(]\s*(\d{1,4})\s*[)）]|(\d{1,4})\s*[.)、]?\s+)/

/** 运行页眉 / 页脚（如 `D. Qiu et al. International Journal of ... 306 (2025) 141764`）或纯页码行。 */
function isPageFurniture(line: string): boolean {
  if (!line) return true
  if (/^\d{1,4}$/.test(line)) return true
  if (/^\s*.{0,30}\bet\s+al\.\s/.test(line)) return true
  if (/^(?:Downloaded from|View Article Online|Published on|This journal is|©)/i.test(line)) return true
  return false
}

function cleanLine(value: string): string {
  return value
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim()
}

function normalizeDoiLike(value: string): string {
  return value
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[)\].,;]+$/g, '')
    .trim()
}

function extractDoi(raw: string): string {
  const match = raw.match(/10\.\d{4,9}\/[^\s"<>]+/i)
  if (!match) return ''
  const doi = normalizeDoiLike(match[0])
  return /^10\.\d{4,9}\/\S+$/i.test(doi) ? doi : ''
}

function extractUrl(raw: string): string {
  const match = raw.match(/https?:\/\/[^\s"<>]+/)
  if (!match) return ''
  return match[0].replace(/[)\].,;]+$/g, '')
}

function extractYear(raw: string): string {
  const paren = raw.match(/[（(]\s*((?:19|20)\d{2})[a-z]?\s*[）)]/)
  if (paren) return paren[1]
  const plain = raw.match(/\b((?:19|20)\d{2})\b/)
  return plain ? plain[1] : ''
}

function extractNumberedText(raw: string): { number: string; text: string } {
  const match = NUMBERED_START_RE.exec(raw)
  if (!match) return { number: '', text: raw }
  const number = match[1] ?? match[2] ?? match[3] ?? ''
  return { number, text: raw.slice(match[0].length).trim() }
}

function extractTitleAndAuthors(text: string): { title: string; authors: string[] } {
  // GB/T 7714：作者. 标题[J]. 期刊, 年...
  const gbt = text.match(/\[([A-Z]{1,3})(?:\/OL)?\]/)
  if (gbt && gbt.index && gbt.index > 0) {
    const before = text.slice(0, gbt.index).trim()
    const parts = before.split(/\.\s+|．\s*/).filter((part) => part.trim())
    if (parts.length >= 2) {
      const title = parts[parts.length - 1].trim()
      const authorText = parts.slice(0, -1).join('. ')
      return { title, authors: splitAuthors(authorText) }
    }
    return { title: before, authors: [] }
  }
  // 英文 APA：Author, A. B. (2020). Title of paper. Journal...
  // 年份必须靠近条目开头，避免把「期刊 卷(期) (年份) 页码」格式里的年份误当 APA 年份。
  const apa = text.match(/[（(]((?:19|20)\d{2})[a-z]?[）)]\.?\s*(.+?)(?:(?:\.\s+)|$)/)
  if (
    apa &&
    apa.index !== undefined &&
    apa.index <= 220 &&
    apa[2] &&
    apa[2].trim().length >= 4
  ) {
    const title = apa[2].replace(/\.\s*$/, '').trim()
    const yearIndex = apa.index
    const authorText = yearIndex > 0 ? text.slice(0, yearIndex).trim().replace(/[.,;]+$/, '') : ''
    return { title, authors: splitAuthors(authorText) }
  }
  // 中文无 [J] 标识：作者. 标题. 期刊, 2020...
  const dotParts = text.split(/\.\s+|．\s*/).map((part) => part.trim()).filter(Boolean)
  if (dotParts.length >= 2) {
    const title = dotParts[1]
    if (title.length >= 4) {
      return { title, authors: splitAuthors(dotParts[0]) }
    }
  }
  return { title: text, authors: [] }
}

type StructuredTail = {
  prefix: string
  journal: string
  volume: string
  issue: string
  year: string
  pages: string
}

/** 清理 PDF 文本中常见的变音符号抽取异常（如 `Popadi´c` → `Popadic`、`D¨orr` → `Dorr`）。 */
function normalizeNameText(value: string): string {
  return value
    .replace(/[\u00b4\u02cb\u00a8\u02c6\u0060]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** PDF 换行连字符残留：`O- methyltransferases` → `O-methyltransferases`。 */
function tidyTitle(value: string): string {
  return value
    .replace(/([\p{L}\p{N}][′']?)- (?=\p{Ll})/gu, '$1-')
    .replace(/\s+/g, ' ')
    .replace(/^[.,;:\s]+|[,\s]+$/g, '')
    .trim()
}

const INITIALS_ONLY_RE = /^(?:\p{Lu}\p{Ll}?\.\s*(?:-\s*)?)+$/u
const SINGLE_INITIAL_RE = /^(?:\p{Lu}|[a-z])\.?$/u
const HYPHEN_INITIALS_RE = /^(?:\p{Lu}\.?\s*-\s*)+\p{Lu}\.?$/u
/** 纯首字母串：`S` / `S.` / `K. T.` / `Y.-M.` / `L.-T` / `a`。 */
function isInitialsOnly(token: string): boolean {
  const value = token.trim()
  if (!value) return false
  return INITIALS_ONLY_RE.test(value) || SINGLE_INITIAL_RE.test(value) || HYPHEN_INITIALS_RE.test(value)
}

const SURNAME_WORD = String.raw`\p{Lu}[\p{L}\p{M}'’\-]+`
const INITIALS_SURNAME_RE = new RegExp(
  String.raw`^(?:(?:\p{Lu}\p{Ll}?\.\s*(?:-\s*)?)+)${SURNAME_WORD}(?:\s+${SURNAME_WORD})*$`,
  'u'
)
const BARE_INITIAL_SURNAME_RE = new RegExp(String.raw`^\p{Lu}\s+${SURNAME_WORD}(?:\s+${SURNAME_WORD})*$`, 'u')
const SURNAME_ONLY_RE = new RegExp(String.raw`^${SURNAME_WORD}(?:\s+${SURNAME_WORD})?$`, 'u')

/**
 * 解析 Elsevier / ACS / Springer 常见的数字编号参考文献尾部：
 * - Elsevier：`作者, 标题, 期刊缩写 卷 (期) (年份) 页码.`（有的年份后带逗号，有的无期号）
 * - ACS：`作者, 标题, 期刊缩写 年份, 卷, 页码.`（如 `Chem. Eng. J. 2024, 485, 149815.`）
 */
function extractStructuredTail(body: string): StructuredTail | null {
  const elsevier = body.match(
    /^(.*?)[,.]?\s+([A-Z][A-Za-z0-9&()’”'.\-]*(?:\s+[A-Z][A-Za-z0-9&()’”'.\-]*)*?)\s+(\d{1,4})\s*(?:\(([^()]{1,12})\))?\s*\(((?:19|20)\d{2})[a-z]?\)\s*,?\s*([A-Za-z]?\d+\s*[–\-—]\s*\d+|[eE]?\d{4,}|\d+)\.?\s*$/
  )
  if (elsevier) {
    const [, prefix, journal, volume, issue, year, pages] = elsevier
    if (prefix && prefix.trim().length >= 12 && journal) {
      return {
        prefix: prefix.trim().replace(/[,.;]+$/, ''),
        journal: journal.trim(),
        volume: volume || '',
        issue: (issue || '').trim(),
        year: year || '',
        pages: pages || ''
      }
    }
  }
  const acs = body.match(
    /^(.*?)[,.]?\s+([A-Z][A-Za-z0-9&()’”'.\-]*(?:\s+[A-Z][A-Za-z0-9&()’”'.\-]*)*?)\s+((?:19|20)\d{2}),\s*(?:(\d{1,4})\s*,\s*)?([A-Za-z]?\d+\s*[–\-—]\s*\d+|[eE]?\d{4,}|\d+)\.?\s*$/
  )
  if (!acs) return null
  const [, prefix, journal, year, volume, pages] = acs
  if (!prefix || prefix.trim().length < 12 || !journal) return null
  return {
    prefix: prefix.trim().replace(/[,.;]+$/, ''),
    journal: journal.trim(),
    volume: volume || '',
    issue: '',
    year: year || '',
    pages: pages || ''
  }
}

/** 判断一个逗号分隔片段是否只是作者信息（首字母缩写 / 姓 / 姓, 名缩写）。 */
function looksLikeAuthorToken(input: string): boolean {
  const token = normalizeNameText(input.trim().replace(/[,;]+$/g, ''))
  if (!token) return true
  if (/\s*;\s*/.test(token)) {
    const parts = token.split(/\s*;\s*/).filter(Boolean)
    return parts.length > 0 && parts.every((part) => looksLikeAuthorToken(part))
  }
  if (isInitialsOnly(token)) return true
  if (INITIALS_SURNAME_RE.test(token)) return true
  if (BARE_INITIAL_SURNAME_RE.test(token)) return true
  if (SURNAME_ONLY_RE.test(token)) return true
  return false
}

function canonicalAuthorFromPair(surnameRaw: string, initialsRaw: string): string {
  const surname = normalizeNameText(surnameRaw)
    .replace(/[,;]+$/g, '')
    .replace(/^(\p{Lu})\s+(?=\p{Lu}[\p{L}\p{M}'’\-]+$)/u, '$1. ')
  let initials = normalizeNameText(initialsRaw).replace(/[,;]+$/g, '')
  if (/^[a-z]\.?$/.test(initials)) initials = `${initials[0].toUpperCase()}.`
  if (SINGLE_INITIAL_RE.test(initials) && !initials.endsWith('.')) initials = `${initials}.`
  if (HYPHEN_INITIALS_RE.test(initials) && !initials.endsWith('.')) initials = `${initials}.`
  return `${initials} ${surname}`.trim()
}

/** 把作者片段规范化为 `R. Babbar` / `Y.-M. Liu` / `M. Jin Son` 形式。 */
function parseAuthorList(value: string): string[] {
  const cleaned = normalizeNameText(value).replace(/^[,;.\s]+|[,;.\s]+$/g, '')
  if (!cleaned) return []
  const out: string[] = []
  const pushSegment = (segment: string): void => {
    const commaParts = segment.split(/\s*,\s*/).filter(Boolean)
    if (commaParts.length === 2 && isInitialsOnly(commaParts[1])) {
      out.push(canonicalAuthorFromPair(commaParts[0], commaParts[1]))
      return
    }
    for (const part of commaParts) out.push(part)
  }
  const segments = cleaned.split(/\s*;\s*/).filter(Boolean)
  if (segments.length > 1) {
    segments.forEach(pushSegment)
  } else {
    let pendingSurname = ''
    for (const rawToken of cleaned.split(/\s*,\s*/).filter(Boolean)) {
      const token = rawToken.trim()
      if (isInitialsOnly(token)) {
        if (pendingSurname) {
          out.push(canonicalAuthorFromPair(pendingSurname, token))
          pendingSurname = ''
        } else {
          const initial = /^[a-z]\.?$/.test(token) ? `${token[0].toUpperCase()}.` : token
          out.push(initial.endsWith('.') ? initial : `${initial}.`)
        }
        continue
      }
      if (pendingSurname) {
        out.push(pendingSurname)
        pendingSurname = ''
      }
      const normalized = normalizeNameText(token)
      if (new RegExp(String.raw`^${SURNAME_WORD}$`, 'u').test(normalized)) {
        pendingSurname = token
      } else {
        out.push(token)
      }
    }
    if (pendingSurname) out.push(pendingSurname)
  }
  const normalized: string[] = []
  for (const name of out) {
    if (isInitialsOnly(name) && normalized.length > 0) {
      const prev = normalized[normalized.length - 1]
      const match = prev.match(/^((?:\p{Lu}\p{Ll}?\.\s*(?:-\s*)?)+)\s+(.+)$/u)
      if (match) {
        const initial = /^[a-z]\.?$/.test(name) ? `${name[0].toUpperCase()}.` : name.endsWith('.') ? name : `${name}.`
        normalized[normalized.length - 1] = `${match[1].trim()} ${initial} ${match[2]}`
        continue
      }
    }
    normalized.push(name)
  }
  return normalized
    .map((name) => normalizeNameText(name).replace(/^[,;\s]+|[,;\s]+$/g, '').trim())
    .filter((name) => Boolean(name) && name.length <= 60)
    .slice(0, 12)
}

/** 从「作者, 标题」前缀里切出标题起始位置（作者片段全部满足作者特征，第一个不是作者的片段即标题）。 */
function splitStructuredPrefix(prefix: string): { title: string; authors: string[] } {
  const tokens = prefix
    .split(/,\s+/)
    .map((part) => part.trim())
    .filter(Boolean)
  let titleIndex = -1
  for (let i = 0; i < tokens.length; i += 1) {
    if (!looksLikeAuthorToken(tokens[i])) {
      titleIndex = i
      break
    }
  }
  if (titleIndex < 0) {
    // 退化处理：取最后一段作为标题，其余当作者
    titleIndex = Math.max(0, tokens.length - 1)
  }
  const title = tidyTitle(tokens.slice(titleIndex).join(', '))
  const authorText = tokens.slice(0, titleIndex).join(', ')
  return { title, authors: parseAuthorList(authorText) }
}

function splitAuthors(value: string): string[] {
  const cleaned = value.trim().replace(/[.,;]+$/, '')
  if (!cleaned) return []
  return cleaned
    .split(/\s*[;；]\s*|\s*,\s*(?=[A-Z\u4e00-\u9fff][a-z\u4e00-\u9fff]*\.?)|\s+and\s+/)
    .map((name) => name.trim())
    .filter((name) => Boolean(name) && name.length <= 60)
    .slice(0, 12)
}

function extractVenue(text: string, title: string): string {
  const gbt = text.match(/\]\.\s*([^,，]+)/)
  if (gbt && gbt[1]) return gbt[1].trim().slice(0, 120)
  const tail = title ? text.slice(text.indexOf(title) + title.length) : ''
  if (!tail) return ''
  const afterYear = tail.replace(/^[.\s]*[（(]?(?:19|20)\d{2}[a-z]?[）)]?[.,]?\s*/, '')
  const venue = afterYear.split(/[.。]\s/)[0]?.replace(/[,，]\s*\d+.*$/, '').trim() ?? ''
  return venue.slice(0, 120)
}

function parseEntry(rawInput: string, page: number): PdfBibliographyEntry | null {
  const raw = cleanLine(rawInput)
  if (!raw) return null
  const { number, text } = extractNumberedText(raw)
  const body = text || raw
  const doi = extractDoi(raw)
  const url = extractUrl(raw)
  const structured = extractStructuredTail(body)
  if (structured) {
    const { title, authors } = splitStructuredPrefix(structured.prefix)
    if (title && title.length >= 4) {
      return {
        number,
        title: title.slice(0, 300),
        authors,
        year: structured.year || extractYear(raw),
        venue: structured.journal.replace(/[.,]+$/, '').slice(0, 120),
        doi,
        url,
        page,
        raw: raw.slice(0, 2000)
      }
    }
  }
  const year = extractYear(raw)
  const parsed = extractTitleAndAuthors(body)
  const { authors } = parsed
  const title = tidyTitle(parsed.title) || parsed.title
  const venue = extractVenue(body, title)
  return {
    number,
    title: title.slice(0, 300),
    authors,
    year,
    venue,
    doi,
    url,
    page,
    raw: raw.slice(0, 2000)
  }
}

/** 从逐页 PDF 文本中解析参考文献表；没有识别到参考文献章节时返回空数组。 */
export function parsePdfBibliography(pageTexts: string[]): PdfBibliographyEntry[] {
  if (!Array.isArray(pageTexts) || pageTexts.length === 0) return []
  let inReferences = false
  let sawReferencesHeading = false
  const rawEntries: Array<{ text: string; page: number }> = []
  let current = ''
  let currentPage = 1
  let lastNumber = 0
  let unnumberedStart = ''
  let unnumberedPage = 1

  const flush = (): void => {
    if (current.trim()) rawEntries.push({ text: current, page: currentPage })
    current = ''
  }

  for (let pageIndex = 0; pageIndex < pageTexts.length; pageIndex += 1) {
    const pageNumber = pageIndex + 1
    const lines = String(pageTexts[pageIndex] ?? '')
      .split(/\r?\n/)
      .map(cleanLine)
    if (!inReferences) {
      const headingIndex = lines.findIndex((line) => HEADING_RE.test(line))
      if (headingIndex < 0) continue
      inReferences = true
      sawReferencesHeading = true
      // 同一行标题后可能直接跟第一条参考文献
      const afterHeading = lines[headingIndex].replace(HEADING_RE, '').trim()
      if (afterHeading) {
        current = afterHeading
        currentPage = pageNumber
      }
      for (let i = headingIndex + 1; i < lines.length; i += 1) {
        const line = lines[i]
        if (!line) continue
        if (HEADING_RE.test(line) || isPageFurniture(line)) continue
        const match = NUMBERED_START_RE.exec(line)
        const candidateNumber = match ? Number(match[1] ?? match[2] ?? match[3] ?? 0) : 0
        if (match && candidateNumber > lastNumber && candidateNumber <= lastNumber + 20) {
          flush()
          lastNumber = candidateNumber
          current = line
          currentPage = pageNumber
        } else if (current) {
          current = `${current} ${line}`
        }
      }
      continue
    }

    // 已经在参考文献章节：遇到下一节标题（附录/致谢等）结束
    if (STOP_RE.test(lines.find((line) => line) ?? '')) break
    for (const line of lines) {
      if (!line) continue
      if (HEADING_RE.test(line) || isPageFurniture(line)) continue
      if (STOP_RE.test(line) && current.trim().length > 40) {
        inReferences = false
        break
      }
      const match = NUMBERED_START_RE.exec(line)
      const candidateNumber = match ? Number(match[1] ?? match[2] ?? match[3] ?? 0) : 0
      if (match && candidateNumber > lastNumber && candidateNumber <= lastNumber + 20) {
        flush()
        lastNumber = candidateNumber
        current = line
        currentPage = pageNumber
      } else if (current) {
        current = `${current} ${line}`
      } else if (line.length > 20) {
        // 无编号文献表：首条从这里开始
        if (!unnumberedStart) {
          unnumberedStart = line
          unnumberedPage = pageNumber
        }
        current = line
        currentPage = pageNumber
      }
    }
    if (!inReferences) break
  }
  flush()
  if (!sawReferencesHeading) return []

  let entries = rawEntries
    .map((entry) => parseEntry(entry.text, entry.page))
    .filter((entry): entry is PdfBibliographyEntry => Boolean(entry))
  // 每个条目至少要有像样的文本（避免把标题行误当成参考文献条目）
  entries = entries.filter((entry) => entry.raw.length >= 20)

  if (entries.length <= 1 && current.trim().length > 80) {
    // 无编号长文本：按常见作者-年份起行做保守切分
    const blocks: Array<{ text: string; page: number }> = []
    let buffer = ''
    let bufferPage = 1
    const startRe = /^(?:[A-Z][A-Za-z'\-]+,\s*[A-Z]\.|[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s*[,(]?\s*(?:19|20)\d{2}|[\u4e00-\u9fff]{2,4}[，,.]\s*[^\s])/
    for (const entry of rawEntries) {
      const raw = cleanLine(entry.text)
      if (!raw) continue
      if (startRe.test(raw) && buffer.length > 60) {
        blocks.push({ text: buffer, page: bufferPage })
        buffer = raw
        bufferPage = entry.page
      } else {
        if (!buffer) bufferPage = entry.page
        buffer = buffer ? `${buffer} ${raw}` : raw
      }
    }
    if (buffer) blocks.push({ text: buffer, page: bufferPage })
    if (blocks.length > 1) {
      entries = blocks
        .map((block) => parseEntry(block.text, block.page))
        .filter((entry): entry is PdfBibliographyEntry => entry !== null && entry.raw.length >= 20)
    }
  }
  if (unnumberedStart && entries.length === 0) {
    const fallback = parseEntry(unnumberedStart, unnumberedPage)
    if (fallback) entries = [fallback]
  }
  return entries
}

function normalizeTitleKey(value: string): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, '')
}

function titleSimilarity(left: string, right: string): number {
  const a = normalizeTitleKey(left)
  const b = normalizeTitleKey(right)
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.length >= 12 && b.length >= 12 && (a.includes(b) || b.includes(a))) return 0.9
  if (a.length < 2 || b.length < 2) return 0
  const grams = (value: string): Map<string, number> => {
    const map = new Map<string, number>()
    for (let i = 0; i < value.length - 1; i += 1) {
      const gram = value.slice(i, i + 2)
      map.set(gram, (map.get(gram) ?? 0) + 1)
    }
    return map
  }
  const ga = grams(a)
  const gb = grams(b)
  let overlap = 0
  let totalA = 0
  let totalB = 0
  for (const count of ga.values()) totalA += count
  for (const count of gb.values()) totalB += count
  for (const [gram, countA] of ga.entries()) overlap += Math.min(countA, gb.get(gram) ?? 0)
  return (2 * overlap) / (totalA + totalB)
}

function pdfEntryToItem(entry: PdfBibliographyEntry, index: number): PaperReferenceItem {
  const title = entry.title || entry.raw.slice(0, 240)
  const doi = entry.doi
  const url = entry.url || (doi ? `https://doi.org/${encodeURI(doi)}` : '')
  return {
    id: `pdf-${entry.page}-${entry.number || index}`,
    title,
    authors: entry.authors,
    year: entry.year,
    venue: entry.venue,
    doi,
    url,
    openAccessPdfUrl: '',
    source: 'PDF',
    sources: ['PDF'],
    page: entry.page,
    raw: entry.raw
  }
}

/**
 * 合并本地 PDF 参考文献表与在线数据：
 * - PDF 条目 >= 3 条时以 PDF 的印刷顺序为骨架（更贴近论文实际参考文献编号）；
 * - 每条 PDF 条目按 DOI 或标题相似度匹配在线条目，补齐 DOI / 期刊 / 年份 / 开放获取 PDF；
 * - 在线条目中未出现在 PDF 的追加在后；
 * - 在线数据为空时直接返回 PDF 解析结果（适用于中文期刊等在线库未收录的论文）。
 */
/** 合并前判断 PDF 条目是否「像一条真实参考文献」，避免版面错乱的碎片进入列表。 */
function entryLooksCredible(entry: PdfBibliographyEntry): boolean {
  const title = (entry.title ?? '').trim()
  if (title.length < 8) return false
  if (!/[\p{L}]{3,}/u.test(title)) return false
  const words = title.split(/\s+/).filter((word) => /[\p{L}\p{N}]{2,}/u.test(word))
  if (words.length < 2) return false
  return Boolean(entry.authors.length > 0 || entry.year || entry.venue || entry.doi)
}

function matchPdfEntries(
  pdfEntries: PdfBibliographyEntry[],
  apiItems: PaperReferenceItem[]
): number[] {
  const consumed = new Set<number>()
  return pdfEntries.map((entry) => {
    let matchIndex = -1
    if (entry.doi) {
      matchIndex = apiItems.findIndex(
        (item, i) => !consumed.has(i) && item.doi && item.doi.toLowerCase() === entry.doi.toLowerCase()
      )
    }
    if (matchIndex < 0 && (entry.title || entry.raw).trim().length >= 8) {
      let bestScore = 0
      apiItems.forEach((item, i) => {
        if (consumed.has(i)) return
        const score = titleSimilarity(entry.title || entry.raw, item.title)
        if (score > bestScore) {
          bestScore = score
          matchIndex = i
        }
      })
      if (bestScore < 0.72) matchIndex = -1
    }
    if (matchIndex >= 0) consumed.add(matchIndex)
    return matchIndex
  })
}

export function mergePdfWithApiReferences(
  pdfEntries: PdfBibliographyEntry[],
  apiItems: PaperReferenceItem[]
): PaperReferenceItem[] {
  if (pdfEntries.length === 0) return apiItems
  if (apiItems.length === 0) return pdfEntries.filter(entryLooksCredible).map(pdfEntryToItem)

  const matches = matchPdfEntries(pdfEntries, apiItems)
  const matchedCount = matches.filter((index) => index >= 0).length
  const mediumOrBetter = pdfEntries.filter(entryLooksCredible).length
  const matchRatio = matchedCount / Math.max(1, pdfEntries.length)

  // PDF 解析结果与在线数据对不上（换一篇文献后版面格式不同、解析质量差）：
  // 以在线数据为准，只追加带 DOI 或高可信且未匹配的 PDF 条目，绝不把错乱片段混进列表。
  if (pdfEntries.length < 3 || matchRatio < 0.4 || mediumOrBetter < 3) {
    const extras: PaperReferenceItem[] = []
    pdfEntries.forEach((entry, i) => {
      if (matches[i] >= 0) return
      if (!entryLooksCredible(entry)) return
      if (!entry.doi) return
      const duplicate = apiItems.some(
        (item) =>
          (entry.doi && item.doi && item.doi.toLowerCase() === entry.doi.toLowerCase()) ||
          titleSimilarity(entry.title, item.title) >= 0.6
      )
      if (duplicate) return
      extras.push(pdfEntryToItem(entry, extras.length))
    })
    return [...apiItems, ...extras]
  }

  const usedApiIndexes = new Set<number>(matches.filter((index) => index >= 0))
  const items: PaperReferenceItem[] = []
  pdfEntries.forEach((entry, index) => {
    const base = pdfEntryToItem(entry, index)
    const matchIndex = matches[index]
    if (matchIndex < 0) {
      if (entryLooksCredible(entry)) items.push(base)
      return
    }
    const apiItem = apiItems[matchIndex]
    const sources = Array.from(
      new Set([...(apiItem.sources ?? (apiItem.source ? [apiItem.source] : [])), 'PDF'])
    )
    items.push({
      ...apiItem,
      id: base.id,
      // 在线元数据优先（标题/作者/期刊更规范），缺失时回退 PDF 文本层
      title: apiItem.title || base.title,
      doi: apiItem.doi || base.doi,
      url: apiItem.url || base.url,
      openAccessPdfUrl: apiItem.openAccessPdfUrl || base.openAccessPdfUrl,
      authors: apiItem.authors.length ? apiItem.authors : base.authors,
      year: apiItem.year || base.year,
      venue: apiItem.venue || base.venue,
      page: entry.page,
      raw: entry.raw,
      sources,
      source: sources[0] || 'PDF'
    })
  })
  apiItems.forEach((item, index) => {
    if (!usedApiIndexes.has(index)) items.push(item)
  })
  return items
}
