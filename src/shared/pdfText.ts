/** Keep structural line breaks until the parser has separated fields. */
export function normalizePdfLine(value: string): string {
  return value.normalize('NFC').replace(/\u00ad/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/(?<=\p{Script=Han}) +(?=\p{Script=Han})/gu, '')
    .replace(/(?<=\p{Script=Han}) *[／/] *(?=\p{Script=Han})/gu, '/')
    .replace(/(?<=\p{Script=Han}), *(?=\p{Script=Han})/gu, '，')
    .replace(/([。，；、！？]) +(?=\p{Script=Han})/gu, '$1')
    .trim()
}

export function normalizePdfText(value: string): string {
  return value.replace(/([a-z]{3,})[-\u00ad][ \t]*\r?\n[ \t]*(?=[a-z]{2})/g, '$1')
    .split(/\r?\n/).map(normalizePdfLine).join('\n').trim()
}

export function searchKey(value: string): string {
  return normalizePdfText(value).normalize('NFKC').toLowerCase().replace(/\s+/g, '')
}

