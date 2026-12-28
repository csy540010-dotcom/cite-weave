/**
 * 中文文献识别调度器。
 *
 * 流程（与 Jasminum metaSearch 的数据源优先级一致，并加入 Cite Weave 的交叉验证）：
 *   PubScholar → NCPSSD → CNKI → Yiigle → AI 多模态
 *   - 按顺序检索中文数据源，收集候选；
 *   - 用本地标题、作者、年份做交叉验证打分；
 *   - 找到精确标题命中或最高分已足够可信后，停止并不再请求后续数据源；
 *   - 无可靠结果且已配置 AI 时，用 AI 多模态识别 PDF 前几页；
 *   - 所有候选（含低分/被拒）都返回，供用户确认；
 *   - 数据源失败只记录诊断，绝不清空已有本地标题/作者；
 *   - 对 403 / 429 的来源做进程内冷却，避免反复请求加重限流、拖慢每次识别。
 *
 * 不依赖 Electron / IPC，可在 Node 验收脚本中直接测试。
 */

import { pubScholarProvider } from './pubScholarProvider'
import { ncpssdProvider } from './ncpssdProvider'
import { cnkiProvider } from './cnkiProvider'
import { yiigleProvider } from './yiigleProvider'
import { recognizePdfWithAi, type AiProviderConfig } from './aiMetadataProvider'
import type {
  ChineseProvider,
  ChineseProviderDiagnostic,
  ChineseProviderResult,
  ChineseSourceId
} from './types'

export const DEFAULT_CHINESE_SOURCE_ORDER: ChineseSourceId[] = [
  'pubscholar',
  'ncpssd',
  'cnki',
  'yiigle'
]

const PROVIDERS: Record<string, ChineseProvider> = {
  pubscholar: pubScholarProvider,
  ncpssd: ncpssdProvider,
  cnki: cnkiProvider,
  yiigle: yiigleProvider
}

/**
 * 来源级冷却：某来源返回 403 / 429 后，在冷却期内不再重复请求。
 * 403 通常意味着需要登录/验证，短时间内重试没有意义；429 是频率限制。
 * 冷却只作用于进程内这次会话，重启即恢复，不持久化。
 */
const SOURCE_COOLDOWN_MS: Partial<Record<ChineseSourceId, number>> = {
  pubscholar: 60_000,
  ncpssd: 5 * 60_000,
  cnki: 5 * 60_000,
  yiigle: 5 * 60_000
}
const cooldownUntil = new Map<ChineseSourceId, number>()

function compact(text: string): string {
  return text.replace(/\s+/g, '').replace(/[《》“”"'‘’.,，。;；:：!！?？()[\]（）【】、_—\-·/]/g, '').toLowerCase()
}

/** Jasminum 默认相似度阈值（prefs.js: similarityThresholdForMetaData = "0.6"）。 */
export const JASMINUM_SIMILARITY_THRESHOLD = 0.6

/** Jasminum 的 isTokenCovered：按分隔符切 token，所有 token 都被结果标题包含才算覆盖。 */
export function isTokenCovered(searchTitle: string, resultTitle: string): boolean {
  const tokens = searchTitle
    .replace(/\.{2,}|…+/g, ' ')
    .replace(/[_＿]+/g, ' ')
    .replace(/[《》“”"':：,，.。;；()[\]（）【】]/g, ' ')
    .split(/\s+/g)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2)
  return tokens.length >= 2 && tokens.every((token) => resultTitle.includes(token))
}

export function titleSimilarityScore(left: string, right: string): number {
  const a = compact(left)
  const b = compact(right)
  if (!a || !b) return 0
  if (a === b) return 1
  const shorter = a.length <= b.length ? a : b
  const longer = a.length <= b.length ? b : a
  if (shorter.length >= 6 && longer.includes(shorter)) return 0.95
  // 字符二元组 Dice 系数
  const grams = (s: string) => {
    const map = new Map<string, number>()
    for (let i = 0; i < s.length - 1; i += 1) {
      const gram = s.slice(i, i + 2)
      map.set(gram, (map.get(gram) ?? 0) + 1)
    }
    return map
  }
  const ga = grams(shorter)
  const gb = grams(longer)
  let overlap = 0
  for (const [gram, count] of ga) overlap += Math.min(count, gb.get(gram) ?? 0)
  return ga.size && gb.size ? (2 * overlap) / (ga.size + gb.size) : 0
}

export type ChineseValidationEvidence = {
  title: string
  authors: string[]
  year: string
  journal?: string
}

export type ScoredChineseCandidate = ChineseProviderResult & {
  score: number
  exactTitle: boolean
  authorMatch: number
  yearMatch: boolean
}

export type ChineseMetadataOutcome = {
  candidates: ScoredChineseCandidate[]
  diagnostics: ChineseProviderDiagnostic[]
  /** 首个精确命中（或最高可信）的推荐候选；无可靠结果时为 null。 */
  recommended: ScoredChineseCandidate | null
  /** 是否执行了 AI 兜底识别。 */
  aiTried: boolean
  aiReason?: string
}

function normalizeName(name: string): string {
  return name.replace(/\s+/g, '').replace(/[·•.]/g, '').toLowerCase()
}

export function scoreChineseCandidate(candidate: ChineseProviderResult, evidence: ChineseValidationEvidence): ScoredChineseCandidate {
  const titleScore = titleSimilarityScore(evidence.title, candidate.title)
  const exactTitle = titleScore >= 0.999

  let authorMatch = 0
  if (evidence.authors.length && candidate.authors.length) {
    const candidateNames = new Set(candidate.authors.map(normalizeName))
    let hits = 0
    for (const author of evidence.authors) {
      const name = normalizeName(author)
      if (!name) continue
      if (candidateNames.has(name)) hits += 1
      else if ([...candidateNames].some((c) => c.includes(name) || name.includes(c))) hits += 0.6
    }
    authorMatch = Math.min(1, hits / Math.min(evidence.authors.length, 5))
  } else if (!evidence.authors.length) {
    authorMatch = 0.5 // 本地无作者信息时不扣分
  }

  const yearMatch = Boolean(evidence.year && candidate.year && evidence.year === candidate.year)
  const yearConflict = Boolean(evidence.year && candidate.year && evidence.year !== candidate.year)

  let score = titleScore * 0.7 + authorMatch * 0.2 + (yearMatch ? 0.1 : 0)
  if (yearConflict) score -= 0.08
  score = Math.max(0, Math.min(1, Number(score.toFixed(4))))

  return { ...candidate, score, exactTitle, authorMatch, yearMatch }
}

export type ChineseMetadataInput = {
  title: string
  authors?: string[]
  year?: string
  journal?: string
  /** 仅当无可靠数据库结果且提供 PDF 字节与 AI 配置时启用。 */
  pdfBytes?: Uint8Array
  aiConfig?: AiProviderConfig
  /** 自定义数据源顺序，默认 DEFAULT_CHINESE_SOURCE_ORDER。 */
  sourceOrder?: ChineseSourceId[]
  signal?: AbortSignal
  isInterrupted?: () => boolean
}

function buildAiResult(ai: Awaited<ReturnType<typeof recognizePdfWithAi>>): ChineseProviderResult {
  return {
    source: 'ai',
    sourceLabel: 'AI 多模态',
    title: ai.metadata.title,
    rawTitle: ai.metadata.title,
    authors: ai.metadata.authors,
    journal: ai.metadata.journal,
    year: ai.metadata.date?.match(/(?:19|20)\d{2}/)?.[0],
    volume: ai.metadata.volume,
    issue: ai.metadata.issue,
    pages: ai.metadata.pages,
    doi: ai.metadata.doi,
    abstract: ai.metadata.abstract,
    publisher: ai.metadata.publisher,
    url: ai.metadata.url,
    itemType: (ai.metadata.itemType as ChineseProviderResult['itemType']) || 'other'
  }
}

/**
 * 执行中文文献识别：本地证据检索中文数据源 → 交叉验证 → 无可靠结果时 AI 兜底。
 */
export async function resolveChineseMetadata(input: ChineseMetadataInput): Promise<ChineseMetadataOutcome> {
  const order = (input.sourceOrder ?? DEFAULT_CHINESE_SOURCE_ORDER).filter((id) => id in PROVIDERS)
  const evidence: ChineseValidationEvidence = {
    title: input.title,
    authors: input.authors ?? [],
    year: input.year ?? '',
    journal: input.journal
  }
  const diagnostics: ChineseProviderDiagnostic[] = []
  const candidates: ScoredChineseCandidate[] = []
  const seen = new Set<string>()

  const pushCandidates = (list: ChineseProviderResult[]) => {
    for (const item of list) {
      const key = `${item.source}|${item.articleId || item.title}-${item.authors.join(',')}`
      if (seen.has(key)) continue
      seen.add(key)
      const scored = scoreChineseCandidate(item, evidence)
      candidates.push(scored)
    }
  }

  for (const sourceId of order) {
    if (input.signal?.aborted || input.isInterrupted?.()) break

    // 冷却期内的来源不再重复请求，直接记录诊断并跳过，避免拖慢识别。
    const coolUntil = cooldownUntil.get(sourceId)
    if (coolUntil && coolUntil > Date.now()) {
      diagnostics.push({
        source: sourceId,
        ok: false,
        count: 0,
        error: '该来源近期受限（403/429），冷却中跳过',
        errorKind: 'blocked'
      })
      continue
    }

    const provider = PROVIDERS[sourceId]
    // 未配置（如 PubScholar 签名密钥未设置）的来源直接跳过并给出明确诊断，不影响其余来源。
    if (!provider.configured) {
      diagnostics.push({
        source: sourceId,
        ok: false,
        count: 0,
        error: `${provider.label} 未配置访问密钥，已跳过（其余中文数据源继续）`,
        errorKind: 'unconfigured'
      })
      continue
    }
    try {
      // Bound each network lookup so an offline source cannot block local import.
      const timeout = AbortSignal.timeout(7000)
      const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout
      const results = await Promise.race([
        provider.search({ title: input.title, author: input.authors?.[0], year: input.year }, signal),
        new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      ])
      diagnostics.push({ source: sourceId, ok: true, count: results.length })
      pushCandidates(results)
      // Jasminum 规则：精确标题匹配（相似度 1）或包含目标标题、或相似度高于阈值（默认 0.6）即视为可靠，
      // 命中后停止后续数据源；同时不会把明显无关的结果当可靠。
      const reliable = results.filter((item) => {
        const score = titleSimilarityScore(input.title, item.title)
        return score >= 0.999 || score > JASMINUM_SIMILARITY_THRESHOLD || isTokenCovered(input.title, item.title)
      })
      if (reliable.length > 0) {
        // 精确命中或足够可靠即停（Jasminum: hasExactMatch → break）。
        break
      }
    } catch (error) {
      const err = error as Error & { httpStatus?: number; needsVerification?: boolean }
      // CNKI 需要人工验证：不做冷却跳过，明确告知用户可用外部浏览器验证。
      if (err.needsVerification) {
        diagnostics.push({
          source: sourceId,
          ok: false,
          count: 0,
          error: '需要人工验证（可点击「去 CNKI 验证」后在外部浏览器完成）',
          httpStatus: 403,
          errorKind: 'blocked'
        })
        continue
      }
      const status = err.httpStatus
      const blocked = status === 403 || status === 429
      const errorKind = err.name === 'TimeoutError' ? 'timeout' : blocked
        ? ('blocked' as const)
        : status === 404
          ? ('not-found' as const)
          : ('network' as const)
      if (blocked) {
        const cooldown = SOURCE_COOLDOWN_MS[sourceId] ?? 5 * 60_000
        cooldownUntil.set(sourceId, Date.now() + cooldown)
      }
      diagnostics.push({ source: sourceId, ok: false, count: 0, error: err.message, httpStatus: status, errorKind })
    }
  }

  candidates.sort((a, b) => b.score - a.score)
  let recommended = candidates.find((candidate) => candidate.score >= 0.68) ?? null

  let aiTried = false
  let aiReason: string | undefined
  if (!recommended) {
    const aiRuntime =
      input.aiConfig?.runtime === 'codex' || input.aiConfig?.runtime === 'claude'
        ? input.aiConfig.runtime
        : undefined
    const aiReady = Boolean(
      input.aiConfig &&
        (aiRuntime ||
          (input.aiConfig.baseURL.trim() &&
            input.aiConfig.apiKey.trim() &&
            input.aiConfig.model.trim()))
    )
    if (input.pdfBytes && input.aiConfig && aiReady) {
      aiTried = true
      try {
        const ai = await recognizePdfWithAi(input.pdfBytes, input.aiConfig, {
          maxPages: 2,
          signal: input.signal
        })
        const aiResult = buildAiResult(ai)
        if (aiResult.title || aiResult.authors.length) {
          pushCandidates([aiResult])
          candidates.sort((a, b) => b.score - a.score)
          const aiCandidate = candidates.find((c) => c.source === 'ai') ?? null
          if (aiCandidate) {
            // AI 结果不自动当作推荐（需用户确认），score 仅做提示
            recommended = aiCandidate.score >= 0.5 && aiCandidate.exactTitle ? aiCandidate : null
          }
        }
      } catch (error) {
        const err = error as Error & { httpStatus?: number }
        diagnostics.push({
          source: 'ai',
          ok: false,
          count: 0,
          error: err.message,
          httpStatus: err.httpStatus,
          errorKind: err.httpStatus ? 'network' : 'unconfigured'
        })
        aiReason = err.message
      }
    } else if (input.pdfBytes) {
      aiReason = '未配置 AI 识别（baseURL / apiKey / model）'
    }
  }

  return { candidates, diagnostics, recommended, aiTried, aiReason }
}

/** 清空进程内来源冷却（验收脚本可在不同用例之间重置）。 */
export function resetChineseSourceCooldown(): void {
  cooldownUntil.clear()
}

export function getChineseProvidersStatus(): Array<{ id: ChineseSourceId; label: string; configured: boolean }> {
  return [
    ...Object.values(PROVIDERS).map((provider) => ({
      id: provider.id,
      label: provider.label,
      configured: provider.configured
    })),
    { id: 'ai', label: 'AI 多模态', configured: false }
  ]
}



