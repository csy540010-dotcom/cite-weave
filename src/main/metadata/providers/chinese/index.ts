/**
 * 中文文献 Provider 统一导出。
 *
 * 代码来源与许可：数据源适配逻辑移植自 Jasminum
 * （https://github.com/l0o0/jasminum，AGPL-3.0-or-later），
 * 剥离 Zotero 插件运行环境后适配 Cite Weave 的 Electron 主进程架构。
 */

export * from './types'
export {
  pubScholarProvider,
  buildPubScholarHeaders,
  buildSearchQueries,
  mapPubScholarResponse,
  articleToProviderResult,
  isTitleMatch,
  configurePubScholarSignatureSecret,
  getPubScholarSignatureSecret,
  isPubScholarConfigured,
  PubScholarUnconfiguredError
} from './pubScholarProvider'
export { ncpssdProvider, buildNCPSSDSearchExpression, mapNCPSSDSearchResponse, buildNCPSSDArticleURL } from './ncpssdProvider'
export { cnkiProvider, buildCNKISearchExpression, parseCNKIResultHtml } from './cnkiProvider'
export { yiigleProvider, parseYiigleSearchHtml } from './yiigleProvider'
export { recognizePdfWithAi, renderPdfPagesAsPng, validateJSON } from './aiMetadataProvider'
export {
  resolveChineseMetadata,
  scoreChineseCandidate,
  titleSimilarityScore,
  getChineseProvidersStatus,
  resetChineseSourceCooldown,
  DEFAULT_CHINESE_SOURCE_ORDER
} from './chineseMetadataProvider'
