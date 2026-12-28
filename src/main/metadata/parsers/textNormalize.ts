/**
 * 提取文本的排版噪声归一化。
 *
 * 中文期刊 PDF 常见两种「看起来有字、正则匹配不到」的情况：
 * 1. 页眉刊名为了两端对齐，字符之间被插入大量空格（「兵   工   学   报」）；
 * 2. DOI / 年份的数字与标点被逐字拉开（「10. 12382 / bgxb. 2025. 0235」「2 0 2 6 年 1 月」）。
 *
 * 这里只做局部、可逆性无关的轻量归一化：不改变英文正文的词间空格，不删除内容，
 * 仅合并「汉字与汉字之间」的空白、合并 DOI 片段内部的空白、合并「年」前的逐位数字。
 */

/** 合并两个汉字之间的空白：「兵 工 学 报」→「兵工学报」。英文/数字之间的空格保持不变。 */
export function stripCjkSpacing(value: string): string {
  if (!value) return ''
  let current = value
  for (let i = 0; i < 4; i += 1) {
    const next = current.replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/g, '$1')
    if (next === current) break
    current = next
  }
  return current
}

/** 合并「年」前的逐位数字：「2 0 2 6 年」→「2026 年」。 */
export function normalizeSpacedYearText(value: string): string {
  if (!value) return ''
  return value.replace(/(?<!\d)((?:\d\s+){3}\d)(?=\s*年)/g, (match) => match.replace(/\s+/g, ''))
}

/**
 * 合并不带 DOI 标签的常规 DOI 片段中、由排版产生的空白：
 * 「10. 12382 / bgxb. 2025. 0235」→「10.12382/bgxb.2025.0235」。
 *
 * 规则刻意保守：小数点/斜杠/连字符前后的空白只有在「后面不是新句子」时才并入 DOI；
 * 带空格的后缀段只接受纯数字段（年份/编号），避免把「10.1000/xyz. The study」里的 The 吞进 DOI。
 */
export function normalizeSpacedDoisInText(value: string): string {
  if (!value) return ''
  const pattern = /\b10\s*\.\s*(\d{4,9})\s*\/\s*([A-Za-z0-9_]+)/g
  const separatorPattern = /^(\s*)([.\-/])(\s*)([A-Za-z0-9_]+)/
  let output = ''
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(value)) !== null) {
    const prefix = match[1]
    let suffix = match[2]
    let cursor = match.index + match[0].length
    for (let guard = 0; guard < 24; guard += 1) {
      const rest = value.slice(cursor)
      const next = separatorPattern.exec(rest)
      if (!next) break
      const [full, before, separator, after, token] = next
      const hadSpace = Boolean(before || after)
      if (hadSpace) {
        // 空白包围的分隔符只在后面紧跟纯数字段时认为是 DOI 的一部分（如「. 2025. 0235」）。
        if (!/^\d+$/.test(token)) break
        if (separator !== '.' && separator !== '/') break
      }
      suffix += `${separator}${token}`
      cursor += full.length
    }
    output += value.slice(lastIndex, match.index) + `10.${prefix}/${suffix}`
    lastIndex = cursor
    pattern.lastIndex = cursor
  }
  output += value.slice(lastIndex)
  return output
}

/** 提取行文本时的统一归一化：汉字间空白、逐位年份、离散 DOI。 */
export function normalizeExtractedLineText(value: string): string {
  if (!value) return ''
  return normalizeSpacedDoisInText(normalizeSpacedYearText(stripCjkSpacing(value))).trim()
}

/**
 * 处理带 DOI 标签的行：`DOI: 10. 12382 / bgxb. 2025. 0235`。
 * 标签已经明确告诉我们是 DOI，行内空白可安全全部去掉（遇到汉字/行尾即停止）。
 */
export function normalizeLabeledDoiText(value: string): string {
  return normalizeSpacedDoisInText(value ?? '')
}
