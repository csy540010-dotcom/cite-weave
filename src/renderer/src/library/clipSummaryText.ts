/**
 * 文章摘要展示辅助：摘要统一是一段简单讲述的文字，不分点、不列要点。
 * 旧记录里由早期版本生成的分点摘要（- 列表 / 1. 列表）在展示时折叠成一段，
 * 不改动已保存的原文数据。
 */
export function flattenClipSummaryText(text: string): string {
  const raw = (text ?? '').replace(/\r\n?/g, '\n').trim()
  if (!raw) return ''
  const lines = raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const bulletRe = /^(?:[-*•·]|\d+[.、)])\s+/
  if (!lines.some((line) => bulletRe.test(line))) return raw
  const pieces = lines
    .map((line) => line.replace(bulletRe, '').trim())
    .filter(Boolean)
  if (pieces.length === 0) return ''
  let out = ''
  for (const piece of pieces) {
    if (!out) {
      out = piece
      continue
    }
    const needsStop = !/[。；;.!?！？：:]$/.test(out)
    out += `${needsStop ? '；' : ''}${piece}`
  }
  if (!/[。.!?！？]$/.test(out)) out += '。'
  return out
}
