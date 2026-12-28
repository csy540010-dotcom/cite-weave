// 结构化文献数据解析器：BibTeX / RIS / EndNote Tagged / EndNote XML
// 纯函数实现，不依赖 Electron 或第三方库，可直接用 Node 做真实解析测试。

export type ReferenceItemType = 'journalArticle' | 'book' | 'bookChapter' | 'other'

export type ParsedReference = {
  itemType: ReferenceItemType
  title: string
  authors: string[]
  year: string
  publicationTitle?: string
  doi?: string
  isbn?: string
  publisher?: string
  volume?: string
  issue?: string
  pages?: string
  abstract?: string
  keywords?: string[]
  attachments?: Array<{ path: string; kind?: string }>
  coverUrl?: string
  edition?: string
  parseError?: string
}

export type ReferenceFormat = 'BibTeX' | 'RIS' | 'EndNote Tagged' | 'EndNote XML'

export type ReferenceParseResult = {
  format: ReferenceFormat
  records: ParsedReference[]
  error?: string
}

export function cleanText(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(Number(code)))
    .replace(/\s+/g, ' ')
    .trim()
}

export function normalizeDoi(value: string): string {
  return cleanText(value)
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[)\].,;]+$/g, '')
    .trim()
}

export function isValidDoi(value: string): boolean {
  return /^10\.\d{4,9}\/\S+$/i.test(normalizeDoi(value))
}

export function normalizeIsbn(value: string): string {
  return cleanText(value).replace(/[\s-]+/g, '').toUpperCase()
}

export function isValidIsbn(value: string): boolean {
  const digits = normalizeIsbn(value)
  if (/^\d{9}[\dX]$/.test(digits)) {
    let sum = 0
    for (let i = 0; i < 9; i += 1) sum += Number(digits[i]) * (10 - i)
    const check = digits[9] === 'X' ? 10 : Number(digits[9])
    return (sum + check) % 11 === 0
  }
  if (/^\d{13}$/.test(digits)) {
    let sum = 0
    for (let i = 0; i < 12; i += 1) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3)
    return (sum + Number(digits[12])) % 10 === 0
  }
  return false
}

export function detectIdentifierKind(raw: string): 'doi' | 'isbn' | null {
  const value = cleanText(raw)
  if (isValidIsbn(value)) return 'isbn'
  if (isValidDoi(value)) return 'doi'
  // 校验失败但形态仍是 ISBN / DOI 时，交给对应服务给出具体错误原因
  const compact = value.replace(/[\s-]+/g, '')
  if (/^(97[89]\d{10}|\d{9}[\dX])$/i.test(compact)) return 'isbn'
  if (/^(https?:\/\/(dx\.)?doi\.org\/|doi:)?10\.\d{4,9}\//i.test(value)) return 'doi'
  return null
}

function cleanLatex(value: string): string {
  return value
    .replace(/\\[a-zA-Z]+\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\["'^~=.uHvc]?\s*\{([^}]*)\}/g, '$1')
    .replace(/\\(["'`^~=.uHvc])\s*([A-Za-z])/g, '$2')
    .replace(/\{([^{}]*)\}/g, '$1')
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/--/g, '-')
    .replace(/\\[a-zA-Z]+\s*/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function firstValue(map: Map<string, string>, keys: string[]): string {
  for (const key of keys) {
    const value = map.get(key)
    if (value) return value
  }
  return ''
}

function splitNames(value: string): string[] {
  return value
    .split(/\s+and\s+|\s*;\s*/i)
    .map((name) => cleanLatex(name))
    .filter(Boolean)
}

function parseYear(value: string): string {
  const match = cleanText(value).match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/)
  return match ? match[1] : ''
}

function parseKeywords(value: string): string[] {
  return value
    .split(/[,;]\s*/)
    .map((keyword) => cleanLatex(keyword))
    .filter(Boolean)
}

function toAttachments(values: string[], kindPrefix: string): Array<{ path: string; kind?: string }> {
  const result: Array<{ path: string; kind?: string }> = []
  for (const value of values) {
    for (const piece of cleanText(value).split(/[;\n]/)) {
      const [rawPath, rawKind] = piece.split(':')
      const path = rawPath?.trim()
      if (!path) continue
      result.push({ path, kind: rawKind?.trim() || kindPrefix })
    }
  }
  return result
}

function applyCommon(record: ParsedReference, map: Map<string, string>): void {
  const yearValue = firstValue(map, ['year', 'py', 'y1', 'da', 'd', 'publicationyear'])
  record.year = parseYear(yearValue)
  record.publicationTitle = firstValue(map, ['journal', 'booktitle', 'proceedings', 'secondary-title', 'full-title', 'jo', 'jf', 'ja', 'bt', 't2', 'j', 'b']) || undefined
  const doiValue = firstValue(map, ['doi', 'do', 'r', 'electronic-resource-num'])
  if (doiValue) record.doi = normalizeDoi(doiValue) || undefined
  const isbnValue = firstValue(map, ['isbn', 'sn', '6'])
  if (isbnValue && isValidIsbn(isbnValue)) record.isbn = normalizeIsbn(isbnValue)
  record.publisher = firstValue(map, ['publisher', 'pb', 'i', 'institution']) || undefined
  record.volume = firstValue(map, ['volume', 'vl', 'v']) || undefined
  record.issue = firstValue(map, ['number', 'issue', 'is', 'n']) || undefined
  const startPage = firstValue(map, ['sp', 'firstpage'])
  const endPage = firstValue(map, ['ep', 'lastpage'])
  record.pages = firstValue(map, ['pages', 'p']) || (startPage || endPage ? [startPage, endPage].filter(Boolean).join('-') : undefined)
  record.abstract = firstValue(map, ['abstract', 'ab', 'n2', 'x']) || undefined
  const keywordsValue = firstValue(map, ['keywords', 'kw'])
  if (keywordsValue) record.keywords = parseKeywords(keywordsValue)
  const editionValue = firstValue(map, ['edition', 'editionnumber'])
  if (editionValue) record.edition = editionValue
}

function finalize(record: ParsedReference): ParsedReference {
  if (!record.title) {
    return { ...record, parseError: '缺少标题字段，无法生成有效文献记录。' }
  }
  return record
}

// ---------------- BibTeX ----------------

function splitBibtexEntries(content: string): Array<{ type: string; body: string }> {
  const entries: Array<{ type: string; body: string }> = []
  let cursor = 0
  while (cursor < content.length) {
    const at = content.indexOf('@', cursor)
    if (at === -1) break
    const typeMatch = /^@([A-Za-z]+)\s*[({]/.exec(content.slice(at))
    if (!typeMatch) {
      cursor = at + 1
      continue
    }
    const type = typeMatch[1].toLowerCase()
    const opening = content.charAt(at + typeMatch[0].length - 1)
    const closing = opening === '(' ? ')' : '}'
    let depth = 0
    let end = -1
    for (let i = at + typeMatch[0].length - 1; i < content.length; i += 1) {
      const char = content[i]
      if (char === opening) depth += 1
      else if (char === closing) {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    if (end === -1) break
    entries.push({ type, body: content.slice(at + typeMatch[0].length, end) })
    cursor = end + 1
  }
  return entries
}

function splitBibtexFields(body: string): string[] {
  const parts: string[] = []
  let depth = 0
  let quoted = false
  let start = 0
  for (let i = 0; i < body.length; i += 1) {
    const char = body[i]
    if (char === '"' && body[i - 1] !== '\\') quoted = !quoted
    if (!quoted) {
      if (char === '{') depth += 1
      else if (char === '}') depth -= 1
      else if (char === ',' && depth === 0) {
        parts.push(body.slice(start, i))
        start = i + 1
      }
    }
  }
  parts.push(body.slice(start))
  return parts
}

function parseBibtexValue(raw: string): string {
  const pieces: string[] = []
  let rest = raw.trim()
  while (rest) {
    if (rest.startsWith('{')) {
      let depth = 0
      let end = -1
      for (let i = 0; i < rest.length; i += 1) {
        if (rest[i] === '{') depth += 1
        else if (rest[i] === '}') {
          depth -= 1
          if (depth === 0) {
            end = i
            break
          }
        }
      }
      if (end === -1) {
        pieces.push(rest.replace(/^\{/, ''))
        break
      }
      pieces.push(rest.slice(1, end))
      rest = rest.slice(end + 1).trim()
    } else if (rest.startsWith('"')) {
      let end = -1
      for (let i = 1; i < rest.length; i += 1) {
        if (rest[i] === '"' && rest[i - 1] !== '\\') {
          end = i
          break
        }
      }
      if (end === -1) {
        pieces.push(rest.slice(1))
        break
      }
      pieces.push(rest.slice(1, end))
      rest = rest.slice(end + 1).trim()
    } else {
      const hash = rest.indexOf('#')
      pieces.push(hash === -1 ? rest : rest.slice(0, hash).trim())
      if (hash === -1) break
      rest = rest.slice(hash + 1).trim()
    }
  }
  return cleanLatex(pieces.join(' '))
}

function parseBibtex(content: string): ParsedReference[] {
  return splitBibtexEntries(content).map(({ type, body }) => {
    const parts = splitBibtexFields(body)
    const map = new Map<string, string>()
    for (const part of parts.slice(1)) {
      const equal = part.indexOf('=')
      if (equal === -1) continue
      const key = part.slice(0, equal).trim().toLowerCase()
      if (key) map.set(key, parseBibtexValue(part.slice(equal + 1)))
    }

    const itemType: ReferenceItemType = type === 'book' || type === 'inbook'
      ? 'book'
      : type === 'incollection' || type === 'inproceedings' || type === 'conference'
        ? 'bookChapter'
        : 'journalArticle'

    const record: ParsedReference = {
      itemType,
      title: firstValue(map, ['title']),
      authors: splitNames(firstValue(map, ['author'])),
      year: ''
    }
    applyCommon(record, map)
    const fileValue = firstValue(map, ['file', 'pdf', 'attachment'])
    if (fileValue) record.attachments = toAttachments([fileValue], 'BibTeX 附件')
    return finalize(record)
  })
}

// ---------------- RIS ----------------

function splitTagBlocks(content: string, endPattern?: RegExp): string[][] {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[][] = []
  let current: string[] = []
  const flush = () => {
    if (current.some((line) => line.trim())) blocks.push(current)
    current = []
  }
  for (const line of lines) {
    if (endPattern && endPattern.test(line.trim())) {
      flush()
      continue
    }
    current.push(line)
  }
  flush()
  return blocks
}

function parseTagBlock(block: string[], pattern: RegExp): Map<string, string> {
  const map = new Map<string, string>()
  let lastKey = ''
  for (const line of block) {
    const match = pattern.exec(line)
    if (match) {
      lastKey = match[1].toLowerCase()
      map.set(lastKey, match[2].trim())
    } else if (lastKey && line.trim()) {
      map.set(lastKey, `${map.get(lastKey) ?? ''} ${line.trim()}`)
    }
  }
  return map
}

function hasEndMarker(content: string): boolean {
  return /^ER\s*-\s*$/im.test(content)
}

function splitOnStartTag(blocks: string[][], startPattern: RegExp): string[][] {
  return blocks.flatMap((block) => {
    const chunks: string[][] = []
    let chunk: string[] = []
    for (const line of block) {
      if (startPattern.test(line) && chunk.some((item) => item.trim())) {
        chunks.push(chunk)
        chunk = []
      }
      chunk.push(line)
    }
    if (chunk.some((item) => item.trim())) chunks.push(chunk)
    return chunks
  })
}

function allTagValues(block: string[], tag: string): string[] {
  return block
    .filter((line) => new RegExp(`^${tag}\\s*-\\s*`, 'i').test(line))
    .map((line) => cleanLatex(line.replace(new RegExp(`^${tag}\\s*-\\s*`, 'i'), '')))
    .filter(Boolean)
}

function parseRis(content: string): ParsedReference[] {
  const rawBlocks = splitTagBlocks(content, /^ER\s*-\s*$/i)
  const blocks = hasEndMarker(content) ? rawBlocks : splitOnStartTag(rawBlocks, /^TY\s*-\s*/i)

  return blocks.map((block) => {
    const map = parseTagBlock(block, /^([A-Z0-9]{2})\s*-\s*(.*)$/)
    const typeValue = firstValue(map, ['ty']).toLowerCase()
    const itemType: ReferenceItemType = typeValue === 'book'
      ? 'book'
      : typeValue === 'chap'
        ? 'bookChapter'
        : typeValue && typeValue !== 'jour' && typeValue !== 'conf'
          ? 'other'
          : 'journalArticle'

    const record: ParsedReference = {
      itemType,
      title: firstValue(map, ['ti', 't1', 'ct']),
      authors: allTagValues(block, 'AU'),
      year: ''
    }
    if (!record.authors.length) {
      record.authors = ['a1', 'a2', 'a3', 'a4'].flatMap((tag) => allTagValues(block, tag))
    }

    applyCommon(record, map)
    const allKeywords = ['KW', 'N1'].flatMap((tag) => allTagValues(block, tag))
    if (allKeywords.length) record.keywords = allKeywords.flatMap(parseKeywords)
    const attachments = firstValue(map, ['l1', 'l2', 'l3', 'l4', 'l7'])
      ? ['l1', 'l2', 'l3', 'l4', 'l7'].flatMap((key) => {
          const value = map.get(key)
          return value ? toAttachments([value], `RIS ${key.toUpperCase()}`) : []
        })
      : []
    if (attachments.length) record.attachments = attachments
    return finalize(record)
  })
}

// ---------------- EndNote Tagged ----------------

function parseEndNoteTagged(content: string): ParsedReference[] {
  const rawBlocks = splitTagBlocks(content, /^ER\s*-\s*$/i)
  const blocks = hasEndMarker(content) ? rawBlocks : splitOnStartTag(rawBlocks, /^%0\s+/i)
  return blocks.map((block) => {
    const map = parseTagBlock(block, /^%([A-Za-z0-9]{1,2})\s+(.*)$/)
    const typeValue = firstValue(map, ['0']).toLowerCase()
    const itemType: ReferenceItemType = typeValue.includes('book section') || typeValue.includes('chapter')
      ? 'bookChapter'
      : typeValue === 'book' || typeValue.includes('book')
        ? 'book'
        : typeValue.includes('journal') || !typeValue
          ? 'journalArticle'
          : 'other'

    const record: ParsedReference = {
      itemType,
      title: firstValue(map, ['t', 'title']),
      authors: block
        .filter((line) => /^%A\s+/i.test(line))
        .map((line) => cleanLatex(line.replace(/^%A\s+/i, '')))
        .filter(Boolean),
      year: ''
    }
    applyCommon(record, map)
    const taggedKeywords = block
      .filter((line) => /^%K\s+/i.test(line))
      .map((line) => cleanLatex(line.replace(/^%K\s+/i, '')))
      .flatMap(parseKeywords)
    if (taggedKeywords.length) record.keywords = taggedKeywords
    const attachments = ['l', 'la', 'f'].flatMap((key) => {
      const value = map.get(key)
      return value ? toAttachments([value], `EndNote ${key.toUpperCase()}`) : []
    })
    if (attachments.length) record.attachments = attachments
    return finalize(record)
  })
}

// ---------------- EndNote XML ----------------

function decodeXml(value: string): string {
  return cleanText(
    value
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
  )
}

function xmlRawTag(block: string, name: string): string {
  const match = new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i').exec(block)
  return match ? match[1] : ''
}

function xmlTag(block: string, name: string): string {
  return decodeXml(xmlRawTag(block, name).replace(/<[^>]*>/g, ' '))
}

function parseEndNoteXml(content: string): ParsedReference[] {
  const records = Array.from(
    content.matchAll(/<record\b[^>]*>([\s\S]*?)<\/record>/gi),
    (match) => match[1]
  )
  return records.map((block) => {
    const typeValue = xmlTag(block, 'reference-type')
    const itemType: ReferenceItemType = /book section|chapter/i.test(typeValue)
      ? 'bookChapter'
      : /book/i.test(typeValue)
        ? 'book'
        : /journal|conference/i.test(typeValue) || !typeValue
          ? 'journalArticle'
          : 'other'

    const authorsBlock = xmlRawTag(block, 'authors')
    const authors = Array.from(
      authorsBlock.matchAll(/<author\b[^>]*>([\s\S]*?)<\/author>/gi),
      (match) => {
        const author = match[1]
        return [xmlTag(author, 'first-name'), xmlTag(author, 'last-name')]
          .filter(Boolean)
          .join(' ') || xmlTag(author, 'name')
      }
    ).filter(Boolean)

    const keywordsBlock = xmlRawTag(block, 'keywords')
    const keywords = Array.from(
      keywordsBlock.matchAll(/<keyword\b[^>]*>([\s\S]*?)<\/keyword>/gi),
      (match) => decodeXml(match[1])
    ).filter(Boolean)

    const map = new Map<string, string>()
    const collect = (key: string, ...names: string[]) => {
      const value = names.map((name) => xmlTag(block, name)).find(Boolean) ?? ''
      if (value) map.set(key, value)
    }
    collect('title', 'title')
    collect('year', 'year', 'date')
    collect('journal', 'full-title', 'secondary-title', 'book-title')
    collect('doi', 'electronic-resource-num', 'doi')
    collect('isbn', 'isbn')
    collect('publisher', 'publisher')
    collect('volume', 'volume')
    collect('issue', 'number', 'issue')
    collect('pages', 'pages')
    collect('abstract', 'abstract')
    collect('edition', 'edition')

    const record: ParsedReference = {
      itemType,
      title: map.get('title') ?? '',
      authors,
      year: ''
    }
    applyCommon(record, map)
    if (keywords.length) record.keywords = keywords

    const attachmentPaths = Array.from(
      block.matchAll(/<(pdf-url|path|la|full-text-file-attachments)\b[^>]*>([\s\S]*?)<\/\1>/gi),
      (match) => decodeXml(match[2].replace(/<[^>]*>/g, ' '))
    ).filter(Boolean)
    if (attachmentPaths.length) record.attachments = toAttachments(attachmentPaths, 'EndNote XML 附件')
    return finalize(record)
  })
}

// ---------------- 统一入口 ----------------

export function parseReferenceFile(fileName: string, content: string): ReferenceParseResult {
  const extension = fileName.split('.').pop()?.toLowerCase() ?? ''
  const hasXml = /<record\b/i.test(content)
  const hasBibtex = /@[A-Za-z]+\s*[({]/.test(content)
  const hasTagged = /^%[A-Za-z0-9]{1,2}\s+/mi.test(content)
  const hasRis = /^[A-Z0-9]{2}\s*-\s+/m.test(content)

  let format: ReferenceFormat
  if (extension === 'xml' || hasXml) format = 'EndNote XML'
  else if (extension === 'bib' || hasBibtex) format = 'BibTeX'
  else if (extension === 'ris' || (hasRis && !hasTagged)) format = 'RIS'
  else if (extension === 'enw' || extension === 'ciw' || hasTagged) format = 'EndNote Tagged'
  else if (hasBibtex) format = 'BibTeX'
  else format = 'EndNote Tagged'

  let records: ParsedReference[] = []
  if (format === 'EndNote XML') records = parseEndNoteXml(content)
  else if (format === 'BibTeX') records = parseBibtex(content)
  else if (format === 'RIS') records = parseRis(content)
  else records = parseEndNoteTagged(content)

  if (records.length === 0) {
    return { format, records: [], error: '未从文件中解析出任何文献条目，请检查文件格式。' }
  }
  return { format, records }
}
