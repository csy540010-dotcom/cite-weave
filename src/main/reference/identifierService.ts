// DOI / ISBN 在线检索：真实 HTTP 查询 + 多来源一致性校验 + 明确的错误分类。
// 纯函数/网络实现，不依赖 Electron，可直接用 Node 做真实 API 测试。
import {
  cleanText,
  isValidDoi,
  isValidIsbn,
  normalizeDoi,
  normalizeIsbn,
  type ParsedReference
} from './referenceParser.ts'

export type IdentifierKind = 'doi' | 'isbn'

export type IdentifierErrorKind =
  | 'invalid-format'
  | 'invalid-checksum'
  | 'http-404'
  | 'http-429'
  | 'http-error'
  | 'network'
  | 'not-found'
  | 'parse'

export type LookupDiagnostic = {
  source: string
  httpStatus?: number
  ok: boolean
  error?: string
}

export type IdentifierLookupResult = {
  kind: IdentifierKind
  normalized: string
  status: 'success' | 'partial' | 'failed'
  record: ParsedReference | null
  metadataSources: string[]
  diagnostics: LookupDiagnostic[]
  errorKind?: IdentifierErrorKind
  error?: string
}

type FetchResult = {
  status: number | null
  data: any | null
  error?: string
}

async function fetchWithStatus(url: string): Promise<FetchResult> {
  try {
    const response = await fetch(url, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'CiteWeave/1.0 (reference identifier import)'
      },
      signal: AbortSignal.timeout(10000)
    })
    if (!response.ok) {
      return { status: response.status, data: null, error: `HTTP ${response.status}` }
    }
    try {
      return { status: response.status, data: await response.json() }
    } catch {
      return { status: response.status, data: null, error: '响应不是合法 JSON' }
    }
  } catch (error) {
    return {
      status: null,
      data: null,
      error: error instanceof Error ? error.message : '网络请求失败'
    }
  }
}

function normalizeForCompare(value: string): string {
  return cleanText(value)
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .trim()
}

function titleWords(value: string): string[] {
  return normalizeForCompare(value).split(' ').filter((word) => word.length > 2)
}

function authorsMatch(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return true // 缺字段时不据此否定，但仍需标题一致
  const surnames = (names: string[]) => names
    .map((name) => normalizeForCompare(name).split(' ').filter(Boolean).slice(-1)[0] ?? '')
    .filter(Boolean)
  const left = surnames(a)
  const right = surnames(b)
  return left.some((name) => right.includes(name))
}

function isConsistent(primary: ParsedReference, candidate: ParsedReference): boolean {
  const left = normalizeForCompare(primary.title)
  const right = normalizeForCompare(candidate.title)
  if (!left || !right) return false
  const leftWords = titleWords(primary.title)
  const rightWords = titleWords(candidate.title)
  const overlap = leftWords.filter((word) => rightWords.includes(word)).length /
    Math.max(1, Math.min(leftWords.length, rightWords.length))
  const titleOk = left === right || left.includes(right) || right.includes(left) || overlap >= 0.7
  const yearOk = !primary.year || !candidate.year ||
    primary.year === candidate.year ||
    Math.abs(Number(primary.year) - Number(candidate.year)) <= 1
  return titleOk && yearOk && authorsMatch(primary.authors, candidate.authors)
}

function mergeConsistent(candidates: CandidateWithSource[]): { record: CandidateWithSource; sources: string[] } | null {
  if (!candidates.length) return null
  const primary = candidates[0]
  const merged: CandidateWithSource = { ...primary }
  const sources = [primary.sourceName ?? primary.itemType]
  for (const candidate of candidates.slice(1)) {
    if (!isConsistent(primary, candidate)) continue // 跨论文字段绝不合并
    const optionalKeys = [
      'publicationTitle', 'publisher', 'volume', 'issue', 'pages',
      'abstract', 'keywords', 'isbn', 'coverUrl', 'edition'
    ] as const
    for (const key of optionalKeys) {
      if (!merged[key] && candidate[key]) (merged as any)[key] = candidate[key]
    }
    if (!merged.authors.length && candidate.authors.length) merged.authors = candidate.authors
    if (!merged.year && candidate.year) merged.year = candidate.year
    sources.push(candidate.sourceName ?? candidate.itemType)
  }
  return { record: merged, sources: [...new Set(sources)] }
}

type CandidateWithSource = ParsedReference & { sourceName: string }

function crossrefCandidate(item: any, doi: string): CandidateWithSource | null {
  const title = cleanText(item?.title?.[0])
  if (!title) return null
  const dateParts = item.published?.['date-parts']?.[0] ??
    item['published-print']?.['date-parts']?.[0] ??
    item.created?.['date-parts']?.[0] ?? []
  return {
    sourceName: 'Crossref',
    itemType: 'journalArticle',
    title,
    authors: Array.isArray(item.author)
      ? item.author
          .map((author: any) => [author.given, author.family].filter(Boolean).join(' ').trim())
          .filter(Boolean)
      : [],
    year: dateParts[0] ? String(dateParts[0]) : '',
    publicationTitle: cleanText(item['container-title']?.[0]) || undefined,
    doi,
    publisher: cleanText(item.publisher) || undefined,
    volume: cleanText(item.volume) || undefined,
    issue: cleanText(item.issue) || undefined,
    pages: cleanText(item.page) || undefined,
    abstract: cleanText(item.abstract) || undefined,
    keywords: Array.isArray(item.subject) ? item.subject.map(cleanText).filter(Boolean) : undefined
  }
}

function dataCiteCandidate(item: any, doi: string): CandidateWithSource | null {
  const attributes = item?.attributes ?? {}
  const title = cleanText(attributes.titles?.[0]?.title)
  if (!title) return null
  return {
    sourceName: 'DataCite',
    itemType: 'journalArticle',
    title,
    authors: Array.isArray(attributes.creators)
      ? attributes.creators.map((entry: any) => cleanText(entry?.name)).filter(Boolean)
      : [],
    year: attributes.publicationYear ? String(attributes.publicationYear) : '',
    publicationTitle: cleanText(attributes.container?.title ?? attributes.containerTitle) || undefined,
    doi,
    publisher: cleanText(attributes.publisher) || undefined
  }
}

function openAlexCandidate(item: any, doi: string): CandidateWithSource | null {
  const title = cleanText(item?.title)
  if (!title) return null
  const biblio = item.biblio ?? {}
  return {
    sourceName: 'OpenAlex',
    itemType: 'journalArticle',
    title,
    authors: Array.isArray(item.authorships)
      ? item.authorships.map((entry: any) => cleanText(entry.author?.display_name)).filter(Boolean)
      : [],
    year: item.publication_year ? String(item.publication_year) : '',
    publicationTitle: cleanText(item.primary_location?.source?.display_name) || undefined,
    doi,
    publisher: cleanText(item.primary_location?.source?.host_organization_name) || undefined,
    volume: cleanText(biblio.volume) || undefined,
    issue: cleanText(biblio.issue) || undefined,
    pages: [biblio.first_page, biblio.last_page].filter(Boolean).join('-') || undefined
  }
}

function failure(
  kind: IdentifierKind,
  normalized: string,
  errorKind: IdentifierErrorKind,
  error: string,
  diagnostics: LookupDiagnostic[]
): IdentifierLookupResult {
  return {
    kind,
    normalized,
    status: 'failed',
    record: null,
    metadataSources: [],
    diagnostics,
    errorKind,
    error
  }
}

function diagnoseFailure(diagnostics: LookupDiagnostic[]): { kind: IdentifierErrorKind; message: string } {
  if (diagnostics.some((item) => item.httpStatus === 429)) {
    return { kind: 'http-429', message: '数据源返回 HTTP 429（请求过于频繁），请稍后重试。' }
  }
  if (diagnostics.every((item) => item.httpStatus === 404)) {
    return { kind: 'http-404', message: '所有数据源均返回 HTTP 404，未收录该标识符。' }
  }
  if (diagnostics.some((item) => item.httpStatus === 404)) {
    return { kind: 'http-404', message: '主要数据源返回 HTTP 404，未收录该标识符。' }
  }
  if (diagnostics.every((item) => !item.httpStatus && Boolean(item.error))) {
    return { kind: 'network', message: `网络请求失败：${diagnostics[0]?.error ?? '无法连接数据源'}` }
  }
  if (diagnostics.some((item) => item.httpStatus && item.httpStatus >= 500)) {
    return { kind: 'http-error', message: '数据源服务暂时不可用（HTTP 5xx），请稍后重试。' }
  }
  if (diagnostics.some((item) => item.error === '响应不是合法 JSON')) {
    return { kind: 'parse', message: '数据源返回内容格式解析失败，未采用不完整元数据。' }
  }
  return { kind: 'not-found', message: '数据源中没有找到匹配的文献，未生成元数据。' }
}

export async function lookupDoi(raw: string): Promise<IdentifierLookupResult> {
  const doi = normalizeDoi(raw)
  const diagnostics: LookupDiagnostic[] = []
  if (!isValidDoi(doi)) {
    return failure('doi', doi, 'invalid-format', 'DOI 格式不正确，应形如 10.xxxx/文献标识（前缀为 4-9 位数字）。', diagnostics)
  }

  const sources = [
    {
      name: 'Crossref',
      url: `https://api.crossref.org/works/${encodeURIComponent(doi)}`,
      parse: (data: any) => crossrefCandidate(data?.message, doi)
    },
    {
      name: 'DataCite',
      url: `https://api.datacite.org/dois/${encodeURIComponent(doi)}`,
      parse: (data: any) => dataCiteCandidate(data?.data, doi)
    },
    {
      name: 'OpenAlex',
      url: `https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`,
      parse: (data: any) => openAlexCandidate(data, doi)
    }
  ]

  const candidates: CandidateWithSource[] = []
  for (const source of sources) {
    const response = await fetchWithStatus(source.url)
    diagnostics.push({
      source: source.name,
      httpStatus: response.status ?? undefined,
      ok: response.status === 200 && Boolean(response.data),
      error: response.error
    })
    if (response.status !== 200 || !response.data) continue
    const candidate = source.parse(response.data)
    if (candidate) candidates.push(candidate)
  }

  if (!candidates.length) {
    const reason = diagnoseFailure(diagnostics)
    return failure('doi', doi, reason.kind, reason.message, diagnostics)
  }

  const merged = mergeConsistent(candidates)
  if (!merged) {
    return failure('doi', doi, 'parse', '数据源返回的元数据互相冲突，已拒绝拼凑字段。', diagnostics)
  }
  const { sourceName: _sourceName, ...cleanRecord } = merged.record
  const record: ParsedReference = { ...cleanRecord, doi }
  const complete = Boolean(record.title && record.authors.length && record.year)
  return {
    kind: 'doi',
    normalized: doi,
    status: complete ? 'success' : 'partial',
    record,
    metadataSources: merged.sources,
    diagnostics
  }
}

function bookFromOpenLibrary(main: any, books: any, isbn: string): CandidateWithSource | null {
  const bookEntry = books?.[`ISBN:${isbn}`]
  const title = cleanText(bookEntry?.title ?? main?.title)
  if (!title) return null
  const coverId = Array.isArray(main?.covers) ? main.covers[0] : undefined
  const cover = cleanText(bookEntry?.cover?.large ?? bookEntry?.cover?.medium) ||
    (coverId ? `https://covers.openlibrary.org/b/id/${coverId}-L.jpg` : '')
  const published = cleanText(bookEntry?.publish_date ?? main?.publish_date ?? main?.publish_time ?? '')
  return {
    sourceName: 'Open Library',
    itemType: 'book',
    title,
    authors: Array.isArray(bookEntry?.authors)
      ? bookEntry.authors.map((author: any) => cleanText(author?.name)).filter(Boolean)
      : [],
    year: published.match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/)?.[0] ?? '',
    isbn,
    publicationTitle: cleanText(bookEntry?.subtitle ?? main?.subtitle) || undefined,
    publisher: cleanText(bookEntry?.publishers?.[0]?.name ?? main?.publishers?.[0]) || undefined,
    coverUrl: cover || undefined,
    edition: cleanText(bookEntry?.edition_name ?? main?.edition_name) || undefined
  }
}

function isbn10To13(isbn10: string): string {
  const core = `978${isbn10.slice(0, 9)}`
  let sum = 0
  for (let i = 0; i < 12; i += 1) sum += Number(core[i]) * (i % 2 === 0 ? 1 : 3)
  return `${core}${(10 - (sum % 10)) % 10}`
}

function isbn13To10(isbn13: string): string {
  if (!/^978\d{10}$/.test(isbn13)) return ''
  const core = isbn13.slice(3, 12)
  let sum = 0
  for (let i = 0; i < 9; i += 1) sum += Number(core[i]) * (10 - i)
  const check = (11 - (sum % 11)) % 11
  return `${core}${check === 10 ? 'X' : check}`
}

function bookFromGoogleBooks(entry: any, isbn: string): CandidateWithSource | null {
  const info = entry?.volumeInfo
  const title = cleanText(info?.title)
  if (!title) return null

  // 校验 Google Books 返回的确实是同一 ISBN 对应的版本，避免跨版本拼字段。
  const identifiers: string[] = Array.isArray(info?.industryIdentifiers)
    ? info.industryIdentifiers.map((id: any) => normalizeIsbn(String(id?.identifier ?? '')))
    : []
  const equivalent = [isbn, isbn.length === 10 ? isbn10To13(isbn) : isbn13To10(isbn)].filter(Boolean)
  if (identifiers.length && !identifiers.some((id) => equivalent.includes(id))) return null

  return {
    sourceName: 'Google Books',
    itemType: 'book',
    title,
    authors: Array.isArray(info?.authors) ? info.authors.map(cleanText).filter(Boolean) : [],
    year: String(info?.publishedDate ?? '').match(/\b(1[5-9]\d{2}|20\d{2}|21\d{2})\b/)?.[0] ?? '',
    isbn,
    publisher: cleanText(info?.publisher) || undefined,
    coverUrl: cleanText(info?.imageLinks?.thumbnail ?? info?.imageLinks?.smallThumbnail)
      .replace(/^http:\/\//, 'https://') || undefined,
    edition: cleanText(info?.subtitle) || undefined
  }
}

export async function lookupIsbn(raw: string): Promise<IdentifierLookupResult> {
  const isbn = normalizeIsbn(raw)
  const diagnostics: LookupDiagnostic[] = []
  const looksLikeIsbn = /^(97[89]\d{10}|\d{9}[\dX])$/.test(isbn)
  if (!looksLikeIsbn) {
    return failure('isbn', isbn, 'invalid-format', 'ISBN 格式不正确，应为 10 位或 13 位数字（允许空格与连字符）。', diagnostics)
  }
  if (!isValidIsbn(isbn)) {
    return failure('isbn', isbn, 'invalid-checksum', 'ISBN 校验位验证失败，请核对输入。', diagnostics)
  }

  const requests = [
    { name: 'Open Library', url: `https://openlibrary.org/isbn/${isbn}.json` },
    {
      name: 'Open Library Books API',
      url: `https://openlibrary.org/api/books?bibkeys=ISBN:${isbn}&jscmd=data&format=json`
    },
    { name: 'Google Books', url: `https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}` }
  ]

  const data: Record<string, any> = {}
  for (const request of requests) {
    const response = await fetchWithStatus(request.url)
    diagnostics.push({
      source: request.name,
      httpStatus: response.status ?? undefined,
      ok: response.status === 200 && Boolean(response.data),
      error: response.error
    })
    if (response.status === 200 && response.data) data[request.name] = response.data
  }

  const candidates: CandidateWithSource[] = []
  const openLibrary = bookFromOpenLibrary(
    data['Open Library'],
    data['Open Library Books API'],
    isbn
  )
  if (openLibrary) candidates.push(openLibrary)

  const googleItems = data['Google Books']?.items
  if (Array.isArray(googleItems) && googleItems.length) {
    const google = bookFromGoogleBooks(googleItems[0], isbn)
    if (google) candidates.push(google)
  }

  if (!candidates.length) {
    const reason = diagnoseFailure(diagnostics)
    return failure('isbn', isbn, reason.kind, reason.message, diagnostics)
  }

  const merged = mergeConsistent(candidates)
  if (!merged) {
    return failure('isbn', isbn, 'parse', '不同数据源的书目信息冲突，已拒绝拼凑字段。', diagnostics)
  }
  const { sourceName: _sourceName, ...cleanRecord } = merged.record
  const record: ParsedReference = { ...cleanRecord, isbn, itemType: 'book' }
  const complete = Boolean(record.title && record.authors.length && record.publisher)
  return {
    kind: 'isbn',
    normalized: isbn,
    status: complete ? 'success' : 'partial',
    record,
    metadataSources: merged.sources,
    diagnostics
  }
}

export async function lookupIdentifier(raw: string): Promise<IdentifierLookupResult> {
  const value = cleanText(raw)
  const compact = value.replace(/[\s-]+/g, '')
  if (isValidIsbn(value)) return lookupIsbn(value)
  if (isValidDoi(value)) return lookupDoi(value)
  if (/^(97[89]\d{10}|\d{9}[\dX])$/i.test(compact)) return lookupIsbn(value)
  if (/^(https?:\/\/(dx\.)?doi\.org\/|doi:)?10\.\d{4,9}\//i.test(value)) return lookupDoi(value)
  return failure(
    'doi',
    value,
    'invalid-format',
    '无法识别为 DOI 或 ISBN。DOI 形如 10.xxxx/标识，ISBN 为 10 或 13 位数字。',
    []
  )
}
