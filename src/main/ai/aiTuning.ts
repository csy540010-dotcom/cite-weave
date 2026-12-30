/**
 * AI 额度调节的全局持久化（userData/ai-tuning.json）：
 * - 渲染端通过 ai:tuning-get / ai:tuning-set 读写；
 * - 主进程所有 Codex CLI 调用（AI 助手对话、文章解读、翻译、AI 识别等）都读取这里，
 *   用 -c 覆盖 ~/.codex/config.toml 的 service_tier / model_reasoning_effort，
 *   避免 Codex 全局的 Fast（priority）档位让 CiteWeave 的每次调用都按加速档计费；
 * - 上下文档位（context）由渲染端读取，用来决定随提示词附带的文献正文字符预算。
 */
import { app, ipcMain } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  AI_TUNING_DEFAULTS,
  type AiContextLevel,
  type AiReasoningEffort,
  type AiServiceTier,
  type AiTuning
} from '../../shared/aiTypes'

function tuningPath(): string {
  return join(app.getPath('userData'), 'ai-tuning.json')
}

function normalizeTuning(raw: unknown): AiTuning {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const effort: AiReasoningEffort =
    source.effort === 'low' || source.effort === 'medium' || source.effort === 'high'
      ? source.effort
      : AI_TUNING_DEFAULTS.effort
  const serviceTier: AiServiceTier =
    source.serviceTier === 'fast' || source.serviceTier === 'auto'
      ? source.serviceTier
      : AI_TUNING_DEFAULTS.serviceTier
  const context: AiContextLevel =
    source.context === 'eco' || source.context === 'full'
      ? source.context
      : AI_TUNING_DEFAULTS.context
  return { effort, serviceTier, context }
}

export function readAiTuning(): AiTuning {
  try {
    const file = tuningPath()
    if (!existsSync(file)) return { ...AI_TUNING_DEFAULTS }
    return normalizeTuning(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return { ...AI_TUNING_DEFAULTS }
  }
}

export function writeAiTuning(patch: Partial<AiTuning>): AiTuning {
  const next = normalizeTuning({
    ...readAiTuning(),
    ...(patch && typeof patch === 'object' ? patch : {})
  })
  try {
    const file = tuningPath()
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify(next, null, 2), 'utf8')
  } catch (error) {
    console.warn('[CiteWeave AI] 保存额度调节失败', error)
  }
  return next
}

/**
 * 服务档位映射到 Codex 的 service_tier 取值：
 * - standard → "default"（若模型未公布该档位，Codex 会按标准处理，不会走 priority）；
 * - fast → "priority"（Codex Fast，官方模型缓存里 priority 档位的名字就是 Fast）；
 * - auto → null（不覆盖，沿用 config.toml）。
 */
export function codexServiceTierValue(tier: AiServiceTier): string | null {
  if (tier === 'fast') return 'priority'
  if (tier === 'standard') return 'default'
  return null
}

/** `codex -c` 配置覆盖参数：关闭 / 开启 Fast，以及可选的推理强度。 */
export function codexConfigOverrideArgs(tuning: AiTuning = readAiTuning()): string[] {
  const args: string[] = []
  const tier = codexServiceTierValue(tuning.serviceTier)
  if (tier) args.push('-c', `service_tier="${tier}"`)
  if (tuning.effort !== 'auto') args.push('-c', `model_reasoning_effort="${tuning.effort}"`)
  return args
}

/** 常驻进程（app-server）是否因调节项变化而需要重启。 */
export function tuningKey(tuning: AiTuning = readAiTuning()): string {
  return `${tuning.serviceTier}|${tuning.effort}`
}

export function registerAiTuningHandlers(): void {
  ipcMain.handle('ai:tuning-get', () => readAiTuning())
  ipcMain.handle('ai:tuning-set', (_event, patch: Partial<AiTuning>) => writeAiTuning(patch))
}
