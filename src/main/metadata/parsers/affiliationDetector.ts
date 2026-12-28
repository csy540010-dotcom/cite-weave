/**
 * 单位/地址识别。
 *
 * 独立于标题与作者解析：命中单位特征的行只输出 affiliations，
 * 绝不参与 title / authors 填充。
 */

import type { PdfTextLine } from './types'

const ADDRESS =
  /地址|邮编|邮政编码|通信作者|通讯作者|电子邮箱|邮箱|@|街道|postcode|zip\s*code|address|e-?mail|road|street|avenue|no\.?\s*\d+|(?:[\p{Script=Han}]{2,8}(?:省|市)[\p{Script=Han}]{0,8}(?:区|县|市))|(?:[\p{Script=Han}]{2,10}(?:路|街|大道)\s*\d+\s*号)/iu

const STRONG_INSTITUTION =
  /大学|学院|研究院|研究所|科学院|重点实验室|工程中心|研究中心|设计院|事务所|医院|校区|园区|university|college|institute|laboratory|hospital|academy/i

const WEAK_DEPARTMENT =
  /[\p{Script=Han}]{2,10}(?:学部|工程部|技术部|研发部|财务部|人事部|市场部|分部|(?:系|部)(?=$|[\s，,、；;：:]|大学|学院))/u

const POSTCODE = /\b\d{6}\b/

const SUPERSCRIPT_TO_DIGIT: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4',
  '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9'
}

export function normalizeAffiliationText(value: string): string {
  return value
    .replace(/[¹²³⁰⁴⁵⁶⁷⁸⁹]/g, (digit) => SUPERSCRIPT_TO_DIGIT[digit] ?? digit)
    .replace(/^[*†‡#\s、，,;；]+/, '')
    .replace(/[，,]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** 单位特征：强机构名 / 明确院系 / 地址邮编邮箱 / 英文机构短语。 */
export function isAffiliationLine(value: string): boolean {
  const text = normalizeAffiliationText(value)
  if (!text || text.length > 420) return false
  if (/@/.test(text)) return true
  if (STRONG_INSTITUTION.test(text)) return true
  if (/邮编|邮政编码|电子邮箱|postcode|zip\s*code|e-?mail/i.test(text)) return true
  // 正文长句即使偶然包含「体系/系/部」等字也不当作单位。
  if (text.length > 120) {
    if (!STRONG_INSTITUTION.test(text)) return false
    return /[，,;；]/.test(text) ? false : true
  }
  if (WEAK_DEPARTMENT.test(text)) return true
  if (POSTCODE.test(text) && /地址|省|市|区|路|街|号/.test(text)) return true
  // 「省…市…区…路…号」这类地址，即使没有大学/学院关键词也不得进标题。
  if (/[\p{Script=Han}]{2,8}省[\p{Script=Han}]{2,8}市[\p{Script=Han}]{2,8}区/u.test(text)) return true
  if (/\b(?:road|street|avenue)\b/i.test(text) && /[A-Za-z]{3,}/.test(text)) return true
  return false
}

/** 只保留真正描述机构的行；作者名前缀会被去掉。 */
export function cleanAffiliationLine(value: string): string {
  let text = normalizeAffiliationText(value)
  // 中文作者行常写成「张三¹，西北工业大学…」；机构关键词在右侧时去掉作者前缀。
  const strongIndex = text.search(STRONG_INSTITUTION)
  if (strongIndex > 0) {
    const prefix = text.slice(0, strongIndex)
    if (/^[\p{Script=Han}]{2,4}[\s¹²³\d]*[，,、;；]+$/u.test(prefix)) {
      text = text.slice(strongIndex).trim()
    }
  }
  text = text.replace(/^[，,;；、\s]+/, '')
  return text.length >= 3 && text.length <= 300 ? text : ''
}

const STRONG_INSTITUTION_ITEM =
  /大学|学院|研究院|研究所|科学院|重点实验室|实验室|工程中心|研究中心|设计院|事务所|医院|校区|园区|university|college|institute|laboratory|hospital|academy/i

function stripInstitutionAddress(value: string): string {
  let text = value.trim()
  // 编号前缀：1. / 1、 / (1) / （1）
  text = text.replace(/^[（(]?\s*\d{1,2}\s*[.、)）]\s*/, '')
  // 中文机构名内部的排版空格（「西北工业大学 航空学院」→「西北工业大学航空学院」）。
  text = text.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
  // 去掉尾部城市邮编地址（「, 陕西西安 710072」「, 北京 100084」），保留机构本体。
  text = text.replace(/[，,]\s*[^，,;；()（）]*\d{6}\s*$/u, '')
  text = text.replace(/^[（(]+\s*|[）)]+\s*$/g, '')
  text = text.replace(/[，,;；\s]+$/g, '').trim()
  return text
}

function splitAffiliationBlock(raw: string): string[] {
  const line = normalizeAffiliationText(raw)
  if (!line) return []
  // 统一编号单位块：「（1. 甲单位, 地址; 2. 乙单位, 地址）」按分号拆分为独立单位。
  const looksNumbered = /^[（(]?\s*1\s*[.、)]/.test(line) && /(?:^|[;；])\s*2\s*[.、)]/.test(line)
  if (looksNumbered) {
    const inner = line.replace(/^[（(]+/, '').replace(/[）)]+$/, '')
    return inner
      .split(/\s*[;；]\s*(?=\d{1,2}\s*[.、)])/)
      .map((part) => stripInstitutionAddress(part))
      .filter(Boolean)
  }
  return [stripInstitutionAddress(line)]
}

function isUsefulAffiliation(value: string): boolean {
  if (!value || value.length < 3 || value.length > 140) return false
  if (/@/.test(value)) return false
  if (/通信作者|通讯作者|电子邮箱|邮箱|收稿日期|基金项目/i.test(value)) return false
  if (!STRONG_INSTITUTION_ITEM.test(value) && !/[\p{Script=Han}]{2,}(?:路|街|大道)\s*\d+\s*号/u.test(value)) return false
  // 正文长句：没有机构强特征或有多个逗号的长行都排除。
  if (value.length > 80 && /[，,。；;]/.test(value)) return false
  if (/[。！？]/.test(value)) return false
  return true
}

export function extractAffiliations(
  lines: Array<Pick<PdfTextLine, 'text'>>,
  text: string
): string[] {
  const candidates = [
    ...lines.map((line) => line.text),
    ...text.split(/\r?\n/)
  ]

  const results: string[] = []
  const pushItem = (item: string) => {
    const cleaned = item.trim().replace(/^\d{1,2}\s+(?=\p{Script=Han})/u, '')
    if (/资助项目|基金项目|研究计划\s*[（(]|supported by/i.test(cleaned)) return
    if (!isUsefulAffiliation(cleaned)) return
    if (!results.some((existing) => existing === cleaned || existing.includes(cleaned) || cleaned.includes(existing))) {
      results.push(cleaned)
    }
  }

  for (const [index, candidate] of candidates.entries()) {
    if (!candidate) continue
    let line = candidate.trim()
    const next = candidates[index + 1] ?? ''
    if (/^\d{1,2}\s+\p{Script=Han}/u.test(line) && /^\p{Script=Han}{1,10}[，,].*\d{6}$/u.test(next)) {
      line += next
    }
    if (!line) continue
    // 单位区块行：统一编号多单位行直接扫描（无需整行 isAffiliationLine 通过）。
    if (/^[（(]?\s*1\s*[.、)]/.test(line) && /[;；]\s*2\s*[.、)]/.test(line)) {
      for (const item of splitAffiliationBlock(line)) pushItem(item)
      continue
    }
    if (!isAffiliationLine(line)) continue
    for (const item of splitAffiliationBlock(line)) pushItem(item)
  }

  // 中文论文通常同时给出英文单位翻译：存在中文单位时只保留中文主单位，避免重复刷屏。
  const hasHan = results.some((item) => /[\p{Script=Han}]/u.test(item))
  const filtered = hasHan ? results.filter((item) => /[\p{Script=Han}]/u.test(item)) : results
  return filtered.slice(0, 8)
}

/** 标题/作者验证时复用：任何明显单位或地址片段都不得混入其他字段。 */
export function looksLikeAffiliationFragment(value: string): boolean {
  return isAffiliationLine(value) || ADDRESS.test(value) || POSTCODE.test(value)
}

