/**
 * 引用书签命名（主进程、渲染层与文档桥接脚本共用同一规则）。
 *
 * Word 书签名只允许字母、数字与下划线，且最长 40 个字符：
 * - 参考文献条目编号标签：CiteWeaveRef_<键>（标签全文，如 [1]）；
 * - 参考文献条目纯数字部分：CiteWeaveNum_<键>（如 1），供「正常引用 → 自动引用（REF 域）」使用；
 * - 正文引用角标：上标 CiteWeaveCiteS_<序号>，普通 CiteWeaveCite_<序号>（序号从 1 开始）。
 * 条目 ID 过长时截断并追加 8 位 FNV-1a 哈希，保证总长不超过 40 且不同条目不会撞名。
 */

/** FNV-1a 32 位哈希（UTF-8 字节），输出 8 位小写十六进制。 */
export function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5
  const bytes = new TextEncoder().encode(text)
  for (const byte of bytes) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** 条目 ID → 书签键（≤27 字符，与 citeweave-bridge.ps1 / wps-addin/main.js 一致）。 */
export function bibliographyBookmarkKey(itemId: string): string {
  const raw = itemId ?? ''
  const safe = raw.replace(/[^A-Za-z0-9_]/g, '_')
  if (safe.length <= 27) return safe
  // 18 + 1 + 8 = 27；加前缀 13 = 40
  return `${safe.slice(0, 18)}_${fnv1aHex(raw)}`
}

/** 参考文献条目的书签名（覆盖编号标签如 [1]，≤40 字符）。 */
export function bibliographyBookmarkName(itemId: string): string {
  return `CiteWeaveRef_${bibliographyBookmarkKey(itemId)}`
}

/** 参考文献条目编号数字部分的书签名（如仅 1，用于自动引用 REF 域）。 */
export function bibliographyNumberBookmarkName(itemId: string): string {
  return `CiteWeaveNum_${bibliographyBookmarkKey(itemId)}`
}

/** 正文引用角标的书签名；index 为文档内引用域序号（从 1 开始）。 */
export function citationBookmarkName(index: number, superscript: boolean): string {
  return `${superscript ? 'CiteWeaveCiteS_' : 'CiteWeaveCite_'}${index}`
}
