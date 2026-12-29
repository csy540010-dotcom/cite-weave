/**
 * 期刊 / 会议 Word 模板解析（主进程）：
 * 读取模板 .docx 的页面节属性（纸张、页边距、分栏、行号）与样式表，
 * 按样式名称 / 大纲级别识别「标题、作者、单位、摘要、关键词、各级标题、正文、参考文献…」
 * 对应的样式及其版式，产出 JournalLayoutSpec 供写作导出重排使用。
 */
import { readFileSync } from 'node:fs'
import { inflateRawSync } from 'node:zlib'
import {
  JOURNAL_ROLE_ORDER,
  normalizePageSpec,
  normalizeTextStyle,
  type JournalLayoutSpec,
  type JournalPageSpec,
  type JournalRole,
  type JournalRoleMapping,
  type JournalTextStyle
} from '../../shared/journalLayout'

type ZipEntries = Map<string, Buffer>

function readZipEntries(buffer: Buffer): ZipEntries {
  if (buffer.length < 22) throw new Error('不是有效的 .docx 文件')
  let eocd = -1
  const min = Math.max(0, buffer.length - 65557)
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('不是有效的 Word 文档（未找到 ZIP 目录）')
  const total = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries: ZipEntries = new Map()
  for (let i = 0; i < total; i += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLen = buffer.readUInt16LE(offset + 28)
    const extraLen = buffer.readUInt16LE(offset + 30)
    const commentLen = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8')
    if (localOffset + 30 <= buffer.length && buffer.readUInt32LE(localOffset) === 0x04034b50) {
      const localNameLen = buffer.readUInt16LE(localOffset + 26)
      const localExtraLen = buffer.readUInt16LE(localOffset + 28)
      const start = localOffset + 30 + localNameLen + localExtraLen
      const raw = buffer.subarray(start, start + compressedSize)
      try {
        if (method === 0) entries.set(name, Buffer.from(raw))
        else if (method === 8) entries.set(name, inflateRawSync(raw))
      } catch {
        // 损坏的条目跳过，避免整份模板解析失败
      }
    }
    offset += 46 + nameLen + extraLen + commentLen
  }
  return entries
}

function tagAttr(tag: string | undefined, name: string): string | undefined {
  if (!tag) return undefined
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`(?:^|\\s)${escaped}\\s*=\\s*"([^"]*)"`).exec(tag)
  return match ? match[1] : undefined
}

function firstTag(xml: string, tagName: string): string | undefined {
  const match = new RegExp(`<${tagName}\\b[^>]*/?>`).exec(xml)
  return match ? match[0] : undefined
}

function toNumber(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

// ---------------------------------------------------------------- 原始样式解析

type RawIndent = {
  firstLineTwips?: number
  firstLineChars?: number
  leftTwips?: number
  leftChars?: number
  hangingTwips?: number
  hangingChars?: number
  rightTwips?: number
  rightChars?: number
}

type RawStyle = {
  id: string
  type: string
  name: string
  basedOn?: string
  isDefault: boolean
  outlineLvl?: number
  indent: RawIndent
  style: JournalTextStyle
}

type RawProps = {
  style: JournalTextStyle
  indent: RawIndent
  outlineLvl?: number
  keepNext?: boolean
}

function parsePPr(xml: string | undefined): RawProps {
  const props: RawProps = { style: {}, indent: {} }
  if (!xml) return props
  const jcTag = firstTag(xml, 'w:jc')
  const jc = tagAttr(jcTag, 'w:val')
  if (jc === 'center' || jc === 'right' || jc === 'both' || jc === 'left') {
    props.style.align = jc === 'both' ? 'justify' : jc
  }
  const spacingTag = firstTag(xml, 'w:spacing')
  if (spacingTag) {
    const before = toNumber(tagAttr(spacingTag, 'w:before'))
    const after = toNumber(tagAttr(spacingTag, 'w:after'))
    const line = toNumber(tagAttr(spacingTag, 'w:line'))
    if (before !== undefined) props.style.spaceBeforePt = before / 20
    if (after !== undefined) props.style.spaceAfterPt = after / 20
    if (line !== undefined && line > 0) {
      const rule = tagAttr(spacingTag, 'w:lineRule')
      if (!rule || rule === 'auto') props.style.lineSpacing = line / 240
      else props.style.lineSpacing = line / 240
    }
  }
  const indTag = firstTag(xml, 'w:ind')
  if (indTag) {
    const put = (key: keyof RawIndent, attr: string): void => {
      const n = toNumber(tagAttr(indTag, attr))
      if (n !== undefined) props.indent[key] = n
    }
    put('firstLineTwips', 'w:firstLine')
    put('firstLineChars', 'w:firstLineChars')
    put('leftTwips', 'w:left')
    put('leftChars', 'w:leftChars')
    put('hangingTwips', 'w:hanging')
    put('hangingChars', 'w:hangingChars')
    put('rightTwips', 'w:right')
    put('rightChars', 'w:rightChars')
  }
  if (/<w:keepNext\b(?![^>]*w:val="(?:0|false)")/.test(xml)) props.keepNext = true
  const outlineTag = firstTag(xml, 'w:outlineLvl')
  if (outlineTag) {
    const lvl = toNumber(tagAttr(outlineTag, 'w:val'))
    if (lvl !== undefined) props.outlineLvl = lvl
  }
  if (/<w:pageBreakBefore\b(?![^>]*w:val="(?:0|false)")/.test(xml)) {
    // 不使用分页控制，避免导出时强制分页破坏版式
  }
  return props
}

function parseRPr(xml: string | undefined): JournalTextStyle {
  const style: JournalTextStyle = {}
  if (!xml) return style
  const fonts = firstTag(xml, 'w:rFonts')
  if (fonts) {
    const ascii = tagAttr(fonts, 'w:ascii') || tagAttr(fonts, 'w:hAnsi')
    const eastAsia = tagAttr(fonts, 'w:eastAsia')
    if (ascii) style.fontAscii = ascii
    if (eastAsia) style.fontEastAsia = eastAsia
  }
  if (/<w:b\b(?![^>]*w:val="(?:0|false)")/.test(xml)) style.bold = true
  if (/<w:i\b(?![^>]*w:val="(?:0|false)")/.test(xml)) style.italic = true
  const uTag = firstTag(xml, 'w:u')
  if (uTag && tagAttr(uTag, 'w:val') !== 'none') style.underline = true
  if (/<w:caps\b(?![^>]*w:val="(?:0|false)")/.test(xml)) style.caps = true
  const szTag = firstTag(xml, 'w:sz')
  const sz = toNumber(tagAttr(szTag, 'w:val'))
  if (sz !== undefined && sz > 0) style.sizePt = sz / 2
  const colorTag = firstTag(xml, 'w:color')
  const color = tagAttr(colorTag, 'w:val')
  if (color && /^[0-9a-fA-F]{6}$/.test(color) && color.toLowerCase() !== '000000') style.color = color
  return style
}

function extractBlock(xml: string, tagName: string): string | undefined {
  const match = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`).exec(xml)
  return match ? match[1] : undefined
}

function parseStylesXml(xml: string): { styles: RawStyle[]; defaults: { style: JournalTextStyle; indent: RawIndent } } {
  const defaults: { style: JournalTextStyle; indent: RawIndent } = { style: {}, indent: {} }
  const docDefaults = extractBlock(xml, 'w:docDefaults')
  if (docDefaults) {
    const rPrDefault = extractBlock(docDefaults, 'w:rPrDefault')
    if (rPrDefault) {
      Object.assign(defaults.style, parseRPr(extractBlock(rPrDefault, 'w:rPr')))
    }
    const pPrDefault = extractBlock(docDefaults, 'w:pPrDefault')
    if (pPrDefault) {
      const pPr = extractBlock(pPrDefault, 'w:pPr')
      const parsed = parsePPr(pPr)
      Object.assign(defaults.style, parsed.style)
      Object.assign(defaults.indent, parsed.indent)
    }
  }
  const styles: RawStyle[] = []
  const styleRe = /<w:style\b([^>]*)>([\s\S]*?)<\/w:style>/g
  let match: RegExpExecArray | null
  while ((match = styleRe.exec(xml))) {
    const attrs = match[1]
    const body = match[2]
    const type = tagAttr(attrs, 'w:type') || 'paragraph'
    if (type !== 'paragraph') continue
    const id = tagAttr(attrs, 'w:styleId')
    if (!id) continue
    const nameTag = firstTag(body, 'w:name')
    const name = tagAttr(nameTag, 'w:val') || id
    const basedOnTag = firstTag(body, 'w:basedOn')
    const pPrRaw = extractBlock(body, 'w:pPr')
    // 样式里的 rPr 是文字格式；pPr 内可能还有段落标记的 rPr，先剥离 pPr 再找 rPr。
    const bodyWithoutPPr = pPrRaw ? body.replace(/<w:pPr\b[^>]*>[\s\S]*?<\/w:pPr>/, '') : body
    const rPrRaw = extractBlock(bodyWithoutPPr, 'w:rPr')
    const parsedP = parsePPr(pPrRaw)
    const parsedR = parseRPr(rPrRaw)
    const style: JournalTextStyle = { ...parsedP.style, ...parsedR }
    if (parsedP.keepNext) style.keepNext = true
    styles.push({
      id,
      type,
      name,
      basedOn: tagAttr(basedOnTag, 'w:val'),
      isDefault: tagAttr(attrs, 'w:default') === '1' || tagAttr(attrs, 'w:default') === 'true',
      outlineLvl: parsedP.outlineLvl,
      indent: parsedP.indent,
      style
    })
  }
  return { styles, defaults }
}

type ResolvedStyle = {
  id: string
  name: string
  isDefault: boolean
  outlineLvl?: number
  style: JournalTextStyle
  indent: RawIndent
  legacyHanging: boolean
}

function resolveStyle(
  style: RawStyle,
  byId: Map<string, RawStyle>,
  defaults: { style: JournalTextStyle; indent: RawIndent },
  depth = 0
): ResolvedStyle {
  const parent =
    style.basedOn && depth < 10 && byId.has(style.basedOn)
      ? resolveStyle(byId.get(style.basedOn)!, byId, defaults, depth + 1)
      : null
  const indent: RawIndent = { ...(parent?.indent || defaults.indent) }
  for (const key of Object.keys(style.indent) as Array<keyof RawIndent>) {
    const value = style.indent[key]
    if (value !== undefined) indent[key] = value
  }
  const merged: JournalTextStyle = {
    ...(parent?.style || defaults.style),
    ...style.style
  }
  const result: ResolvedStyle = {
    id: style.id,
    name: style.name,
    isDefault: style.isDefault,
    outlineLvl: style.outlineLvl ?? parent?.outlineLvl,
    style: merged,
    indent,
    legacyHanging: false
  }
  // 把 twips 缩进换算成字符数（以解析出的字号为准，缺省 12pt）。
  const sizePt = result.style.sizePt || 12
  const charTwips = sizePt * 20
  const chars = (twips: number | undefined): number | undefined =>
    twips === undefined ? undefined : Math.round((twips / charTwips) * 100) / 100
  const firstLineChars =
    result.indent.firstLineChars !== undefined
      ? result.indent.firstLineChars / 100
      : result.indent.firstLineTwips !== undefined
        ? chars(result.indent.firstLineTwips)
        : undefined
  // Word 的 w:hanging 与 w:firstLine 互斥：悬挂缩进时首行由左缩进起算。
  const hangingChars =
    result.indent.hangingChars !== undefined
      ? result.indent.hangingChars / 100
      : result.indent.hangingTwips !== undefined
        ? chars(result.indent.hangingTwips)
        : undefined
  const leftChars =
    result.indent.leftChars !== undefined
      ? result.indent.leftChars / 100
      : result.indent.leftTwips !== undefined
        ? chars(result.indent.leftTwips)
        : undefined
  const rightChars =
    result.indent.rightChars !== undefined
      ? result.indent.rightChars / 100
      : result.indent.rightTwips !== undefined
        ? chars(result.indent.rightTwips)
        : undefined
  if (firstLineChars !== undefined && firstLineChars > 0) result.style.firstLineIndentChars = firstLineChars
  else if (hangingChars !== undefined && hangingChars > 0) {
    result.style.hangingIndentChars = hangingChars
    result.legacyHanging = true
  }
  if (leftChars !== undefined && leftChars > 0) result.style.leftIndentChars = leftChars
  if (rightChars !== undefined && rightChars > 0) result.style.rightIndentChars = rightChars
  if (result.legacyHanging && leftChars !== undefined && hangingChars !== undefined) {
    // 悬挂缩进在排版语义上等价于「左缩进 H + 悬挂 H」，保留解析出的原值即可。
    result.style.leftIndentChars = Math.max(leftChars, hangingChars)
  }
  return result
}

// ---------------------------------------------------------------- 语义角色识别

const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4 }

const HEADING_NAME_RE = /(?:heading|标题|title)\s*([1-4一二三四])(?![0-9])/i

function detectHeadingRole(resolved: ResolvedStyle): number | null {
  const id = resolved.id.trim().toLowerCase()
  const name = resolved.name.trim().toLowerCase()
  const candidates = [name, id]
  for (const value of candidates) {
    const m = HEADING_NAME_RE.exec(value)
    if (m) {
      const raw = m[1]
      if (CN_NUM[raw]) return CN_NUM[raw]
      const n = Number(raw)
      if (n >= 1 && n <= 4) return n
    }
    if (/^heading\s*([1-4])$/i.test(value)) {
      const n = Number(/([1-4])/.exec(value)![1])
      return n
    }
  }
  // 仅有 outlineLvl（0 起始）且样式名带有标题语义时，作为对应级标题。
  if (resolved.outlineLvl !== undefined && resolved.outlineLvl >= 0 && resolved.outlineLvl <= 3) {
    if (/heading|标题|章|节|section|title/.test(`${id} ${name}`)) return resolved.outlineLvl + 1
  }
  return null
}

function indentOf(resolved: ResolvedStyle): { hanging: number; left: number; first: number } {
  const st = resolved.style
  return {
    hanging: st.hangingIndentChars || 0,
    left: st.leftIndentChars || 0,
    first: st.firstLineIndentChars || 0
  }
}

function classifyRole(resolved: ResolvedStyle): JournalRole | null {
  const id = resolved.id.trim().toLowerCase()
  const name = resolved.name.trim().toLowerCase()
  const text = `${id} ${name}`
  if (/subtitle|副标题/.test(text)) return null
  if (/^toc\s*\d|目录/.test(text)) return null

  const headingLevel = detectHeadingRole(resolved)
  if (headingLevel) return (`heading${headingLevel}` as JournalRole)

  const ind = indentOf(resolved)

  // 参考文献：有悬挂 / 左缩进的条目样式，或名称明确为条目。
  if (/reference|bibliography|参考文献|参考资料/.test(text)) {
    if (ind.hanging > 0 || ind.left > 0 || /entry|条目|list|文献列表|references/.test(text)) {
      return 'reference'
    }
    if (/title|标题|heading/.test(text)) return 'referencesHeading'
    // "参考文献" 样式常见为条目本身（带悬挂缩进）；无缩进时作为章节标题。
    return 'reference'
  }
  if (/author|作者/.test(text) && !/affiliation|单位|机构/.test(text)) return 'authors'
  if (/affiliation|机构|单位|address/.test(text)) return 'affiliation'
  if (/abstract|摘要/.test(text)) return 'abstract'
  if (/keyword|关键词|关键字/.test(text)) return 'keywords'
  if (/caption|题注|图注|表注|图题|表题/.test(text)) return 'caption'
  if (/quote|引用|quotation/.test(text)) return 'quote'
  if (/^title$|^论文标题$|^文章标题$|^标题$/.test(id) || /^title$|^论文标题$|^文章标题$|^标题$/.test(name)) {
    return 'title'
  }
  if (
    resolved.isDefault ||
    /^normal$|^正文$|^body[\s_-]*text$|^body$/.test(id) ||
    /^normal$|^正文$|^body[\s_-]*text$|^body$/.test(name)
  ) {
    return 'body'
  }
  return null
}

// ---------------------------------------------------------------- 页面设置

function parseSectPr(documentXml: string): JournalPageSpec {
  const sections = [...documentXml.matchAll(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g)]
  const sect = sections.length > 0 ? sections[sections.length - 1][0] : ''
  const raw: Partial<JournalPageSpec> = {}
  const pgSz = firstTag(sect, 'w:pgSz')
  if (pgSz) {
    const w = toNumber(tagAttr(pgSz, 'w:w'))
    const h = toNumber(tagAttr(pgSz, 'w:h'))
    if (w) raw.widthTwips = w
    if (h) raw.heightTwips = h
  }
  const pgMar = firstTag(sect, 'w:pgMar')
  if (pgMar) {
    const top = toNumber(tagAttr(pgMar, 'w:top'))
    const right = toNumber(tagAttr(pgMar, 'w:right'))
    const bottom = toNumber(tagAttr(pgMar, 'w:bottom'))
    const left = toNumber(tagAttr(pgMar, 'w:left'))
    const header = toNumber(tagAttr(pgMar, 'w:header'))
    const footer = toNumber(tagAttr(pgMar, 'w:footer'))
    if (top !== undefined) raw.marginTopTwips = Math.abs(top)
    if (right !== undefined) raw.marginRightTwips = Math.abs(right)
    if (bottom !== undefined) raw.marginBottomTwips = Math.abs(bottom)
    if (left !== undefined) raw.marginLeftTwips = Math.abs(left)
    if (header !== undefined) raw.headerTwips = Math.abs(header)
    if (footer !== undefined) raw.footerTwips = Math.abs(footer)
  }
  const colsTag = firstTag(sect, 'w:cols')
  if (colsTag) {
    const num = toNumber(tagAttr(colsTag, 'w:num'))
    const space = toNumber(tagAttr(colsTag, 'w:space'))
    if (num) raw.columns = num
    if (space) raw.columnSpaceTwips = space
  }
  raw.lineNumbers = /<w:lnNumType\b/.test(sect)
  return normalizePageSpec(raw)
}

// ---------------------------------------------------------------- 对外入口

export type ParsedJournalTemplate = {
  spec: JournalLayoutSpec
  mapped: JournalRoleMapping[]
}

export function parseJournalDocxBuffer(buffer: Buffer): ParsedJournalTemplate {
  const entries = readZipEntries(buffer)
  const documentXml = entries.get('word/document.xml')?.toString('utf8') || ''
  const stylesXml = entries.get('word/styles.xml')?.toString('utf8') || ''
  if (!documentXml) throw new Error('模板缺少 word/document.xml，可能不是有效的 .docx 文件')

  const page = parseSectPr(documentXml)
  const styles: Partial<Record<JournalRole, JournalTextStyle>> = {}
  const mapped: JournalRoleMapping[] = []

  if (stylesXml) {
    const { styles: rawStyles, defaults } = parseStylesXml(stylesXml)
    const byId = new Map(rawStyles.map((item) => [item.id, item]))
    const resolvedList = rawStyles.map((item) => resolveStyle(item, byId, defaults))
    // 先给每个角色挑选匹配度最高的样式：精确同名的优先，名字短的优先。
    const best = new Map<JournalRole, { resolved: ResolvedStyle; score: number }>()
    for (const resolved of resolvedList) {
      const role = classifyRole(resolved)
      if (!role) continue
      const idLower = resolved.id.toLowerCase()
      const nameLower = resolved.name.toLowerCase()
      let score = 1
      if (role === 'body') {
        // 模板若专门定义了「正文 / Body Text」样式，优先于默认的 Normal 样式。
        if (/^body[\s_-]*text$|^正文$/.test(nameLower) || /^body[\s_-]*text$|^正文$/.test(idLower)) score += 8
        else if (resolved.isDefault) score += 5
      } else {
        if (role.startsWith('heading') && resolved.outlineLvl !== undefined) score += 2
        if (/^(title|author|authors|affiliation|abstract|keywords|reference|references|bibliography|caption|quote)$/.test(idLower)) score += 2
        if (/^(title|author|authors|affiliation|abstract|keywords|reference|references|bibliography|caption|quote)$/.test(nameLower)) score += 2
      }
      score -= Math.min(1, resolved.name.length / 200)
      const existing = best.get(role)
      if (!existing || score > existing.score) best.set(role, { resolved, score })
    }
    for (const role of JOURNAL_ROLE_ORDER) {
      const picked = best.get(role)
      if (!picked) continue
      const style = normalizeTextStyle(picked.resolved.style)
      // 移除继承自默认样式的 keepNext，避免标题之外的样式产生意外的分页约束
      styles[role] = style
      mapped.push({ role, styleId: picked.resolved.id, styleName: picked.resolved.name })
    }
  }

  return { spec: { page, styles }, mapped }
}

export function parseJournalDocxFile(filePath: string): ParsedJournalTemplate {
  const buffer = readFileSync(filePath)
  return parseJournalDocxBuffer(buffer)
}
