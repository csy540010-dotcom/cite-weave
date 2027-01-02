/**
 * AI 助手（阅读器内论文对话）共享类型。
 * - 主进程负责流式请求大模型、MinerU 解析与外部 Agent（Codex / Claude Code）桥接；
 * - 渲染进程负责拼装上下文、Agent 工具循环与界面展示。
 */

export type AiChatRole = 'system' | 'user' | 'assistant'

export type AiChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

export type AiChatMessage = {
  role: AiChatRole
  content: string | AiChatContentPart[]
}

/** 不支持多模态的协议/运行时统一取文本部分，图片以占位标记提示。 */
export function chatMessageText(content: AiChatMessage['content']): string {
  if (typeof content === 'string') return content
  return content
    .map((part) => (part.type === 'text' ? part.text : '[图片]'))
    .join('\n')
    .trim()
}

export type AiChatConfig = {
  baseURL: string
  apiKey: string
  model: string
  /** 设置页保存的服务商 id（可选，用于判断 Anthropic / Gemini 协议）。 */
  provider?: string
}

export type AiChatStartPayload = {
  requestId: string
  config: AiChatConfig
  messages: AiChatMessage[]
  temperature?: number
  /** 单次回答的最大输出 token 数（不同协议各自映射）。 */
  maxTokens?: number
}

export type AiChatStreamEvent =
  | { requestId: string; type: 'delta'; delta: string }
  | { requestId: string; type: 'done'; content: string; finishReason?: string; aborted?: boolean }
  | { requestId: string; type: 'error'; message: string }

// ---------------------------------------------------------- AI 额度调节（省额度）
/**
 * 推理强度：auto 跟随 Codex 自身配置（config.toml）；其余值覆盖 model_reasoning_effort。
 * 强度越高，输出里的推理 token 越多，额度消耗越大。
 */
export type AiReasoningEffort = 'auto' | 'low' | 'medium' | 'high'

/**
 * 服务档位：
 * - standard：标准处理（默认，省额度；Codex 的 Fast 会被关闭）；
 * - fast：Codex Fast（priority 档位，约 2x 速度但用量成倍计费）；
 * - auto：跟随 Codex 自身配置（config.toml 里若开了 Fast 就会继续按 Fast 计费）。
 */
export type AiServiceTier = 'standard' | 'fast' | 'auto'

/** 随请求附带的文献正文字符预算档位：eco 精简 / standard 标准 / full 完整。 */
export type AiContextLevel = 'eco' | 'standard' | 'full'

/** AI 额度调节（全局生效，主进程保存在 userData/ai-tuning.json）。 */
export type AiTuning = {
  effort: AiReasoningEffort
  serviceTier: AiServiceTier
  context: AiContextLevel
}

export const AI_TUNING_DEFAULTS: AiTuning = {
  effort: 'auto',
  serviceTier: 'standard',
  context: 'standard'
}

/**
 * 单次请求随提示词附带的文献正文字符上限（按档位）。
 * - 标准档默认 10000 字（约 5k–8k tokens），在「回答质量」与「每条提问都重发正文的额度消耗」之间取平衡；
 * - 正文按固定顺序摘录成稳定前缀，不同提问只在尾部追加少量相关页，便于模型端前缀缓存命中；
 * - 完整档保留 36000 字，仅在需要通读全文时手动选择。
 */
export const AI_CONTEXT_BUDGETS: Record<AiContextLevel, number> = {
  eco: 6000,
  standard: 10000,
  full: 36000
}

/** 附加对比文献 / 上传文件的总字符上限（按档位）。 */
export const AI_EXTRA_CONTEXT_BUDGETS: Record<AiContextLevel, number> = {
  eco: 3000,
  standard: 6000,
  full: 16000
}

/**
 * 默认随提示词附带的「文献库全部文献索引」字符上限（按档位）。
 * 索引只含标题/作者/年份/期刊/DOI，预算有余时再补摘要节选；内容只随文献库变化，
 * 属于稳定前缀，可被模型端前缀缓存；同一会话内复用 Codex 线程时后续提问不再重传。
 */
export const AI_LIBRARY_INDEX_BUDGETS: Record<AiContextLevel, number> = {
  eco: 2500,
  standard: 5000,
  full: 12000
}

/** 自动带出的「文献库中与本问题相关的其他文献（摘要）」字符上限（按档位）。 */
export const AI_RELATED_LIBRARY_BUDGETS: Record<AiContextLevel, number> = {
  eco: 1000,
  standard: 2000,
  full: 4000
}

// ---------------------------------------------------------------- MinerU 解析

/** MinerU 配置（存于设置页 AI 分区，随 ai 配置一起保存）。 */
export type MineruConfig = {
  enabled: boolean
  /** cloud：mineru.net 官方接口；local：自托管 mineru-api。 */
  mode: 'cloud' | 'local'
  /** 云端 API Key（本地模式可留空）。 */
  apiKey?: string
  /** 自定义接口地址：云端默认 https://mineru.net/api/v4，本地默认 http://127.0.0.1:8000。 */
  baseURL?: string
  /** 本地 mineru-api 后端：pipeline / vlm / hybrid。 */
  backend?: 'pipeline' | 'vlm' | 'hybrid'
}

export type MineruParsePayload = {
  bytes: Uint8Array
  fileName: string
  config: MineruConfig
  /** 为 true 时跳过缓存强制重新解析。 */
  force?: boolean
}

export type MineruParseResult = {
  ok: boolean
  /** 解析得到的完整 Markdown（full.md）。 */
  markdown?: string
  /** 按页整理的正文（来源 content_list.json；没有时为空数组）。 */
  pages?: string[]
  /** cache：命中本地缓存；local / cloud：本次解析来源。 */
  source?: 'cache' | 'local' | 'cloud'
  cachedAt?: number
  error?: string
}

export type MineruTestResult = {
  ok: boolean
  message: string
}

// ------------------------------------------------- 外部 Agent 运行时（桥接）

export type ExternalAgentRuntimeId = 'codex' | 'claude' | 'gemini'

export type ExternalAgentRuntimeInfo = {
  runtime: ExternalAgentRuntimeId
  label: string
  available: boolean
  path?: string
  version?: string
  /**
   * 探测结论：
   * - ready：已找到且可启动；
   * - missing：PATH 与常见安装目录里都没有（未安装或未加入 PATH）；
   * - blocked：找到了文件但无法启动（典型情况是受限环境禁止应用创建子进程）。
   */
  state: 'ready' | 'missing' | 'blocked'
  /** 不可用时的原因或安装/登录提示。 */
  detail?: string
}

/** 外部 Agent 可调用的工具定义（Codex 原生 dynamicTools 使用） */
export type ExternalAgentToolSpec = {
  name: string
  description: string
  inputSchema: Record<string, unknown>
}

export type ExternalAgentStartPayload = {
  requestId: string
  runtime: ExternalAgentRuntimeId
  /** 可选：指定 CLI 使用的模型；留空则使用 CLI 自身默认模型。 */
  model?: string
  /** 完整提示词（系统提示 + 最近对话），经 stdin 传入 CLI。 */
  prompt: string
  /** 附加工作目录（可选）。 */
  cwd?: string
  /** 原生动态工具（仅 Codex app-server 使用）；为空则不注册 */
  toolSpecs?: ExternalAgentToolSpec[]
  /**
   * 同一段对话复用的线程键（仅 Codex app-server 使用）：
   * 相同键的连续提问复用同一个 Codex 线程，后续只需发送 deltaPrompt，不再重传系统提示与历史。
   */
  threadKey?: string
  /** 复用线程时本轮实际发送的增量内容（新提问 + 本轮可变上下文）；线程不可用时回退到完整 prompt。 */
  deltaPrompt?: string
}

/** 渲染端执行完外部 Agent 的工具调用后回传结果 */
export type ExternalAgentToolResult = {
  requestId: string
  callId: string
  ok: boolean
  text: string
}

export type ExternalAgentUsage = {
  /** 本轮输入 token（含缓存命中与推理）。 */
  inputTokens?: number
  /** 本轮输出 token。 */
  outputTokens?: number
  /** 本轮总 token。 */
  totalTokens?: number
  /** 输入中命中的缓存 token。 */
  cachedInputTokens?: number
  /** 输出中的推理 token。 */
  reasoningOutputTokens?: number
}

export type ExternalAgentEvent =
  | { requestId: string; type: 'delta'; delta: string }
  | {
      requestId: string
      type: 'done'
      content: string
      aborted?: boolean
      usage?: ExternalAgentUsage
    }
  | { requestId: string; type: 'error'; message: string }
  | {
      requestId: string
      type: 'tool-call'
      callId: string
      tool: string
      arguments: Record<string, unknown>
    }

/** 在线学术文献检索候选（OpenAlex / Crossref）。 */
export type AiLiteratureCandidate = {
  title: string
  authors: string[]
  year?: string
  venue?: string
  doi?: string
  url?: string
  citedByCount?: number
  abstract?: string
  source?: string
  isOpenAccess?: boolean
  pdfUrl?: string
  /** 期刊属于 Nature / Science / Cell 等顶级期刊系列（或计算机顶会）。 */
  topJournal?: boolean
  /** 所属学科标签：综合 / 医学 / 生命科学 / 化学 / 物理 / 材料 / 计算机 / 经管 / 数学 / 地学。 */
  topField?: string
}

export type AiLiteratureSearchResult = {
  ok: boolean
  query: string
  /** 中文检索词自动转成英文检索式时回填实际查询词 */
  translatedQuery?: string
  results: AiLiteratureCandidate[]
  source?: string
  /** 本次检索限定在顶刊（Nature / Science / Cell 等）范围内。 */
  topJournals?: boolean
  error?: string
}

/** CLI 运行时额度窗口（Codex：5 小时主窗口 + 每周次窗口）。 */
export type RuntimeQuotaWindow = {
  /** 已用百分比 0–100。 */
  usedPercent: number
  /** 窗口长度（分钟）：300 = 5 小时，10080 = 7 天。 */
  windowMinutes: number
  /** 下次重置时间（Unix 毫秒时间戳）。 */
  resetsAt?: number
}

/** 本机 CLI 运行时额度信息（当前仅 Codex 提供）。 */
export type RuntimeQuotaInfo = {
  runtime: ExternalAgentRuntimeId
  available: boolean
  primary?: RuntimeQuotaWindow
  secondary?: RuntimeQuotaWindow
  credits?: { hasCredits: boolean; unlimited: boolean; balance?: string }
  /** 读取到的记录时间（Unix 毫秒时间戳）。 */
  capturedAt?: number
  message?: string
}

export type RuntimeModelOption = {
  id: string
  label: string
  note?: string
}

/** 本机 CLI 运行时可选模型清单。 */
export type ExternalRuntimeModelsInfo = {
  runtime: ExternalAgentRuntimeId
  /** 默认模型（Codex 读取 config.toml 的 model）。 */
  defaultModel?: string
  models: RuntimeModelOption[]
}

/** 文档文本抽取（AI 附加文件：docx / pptx 等压缩包格式）。 */
export type ExtractDocumentPayload = {
  bytes: Uint8Array
  fileName: string
}
