import { useEffect, useState } from 'react'
import ReflowServiceContent from './ReflowServiceContent'
import {
  TRANSLATION_ENGINES,
  loadTranslationSettings,
  saveTranslationSettings,
  type TranslationEngineId,
  type TranslationSettings
} from './translationConfig'
import './settings.css'
import type { ExternalAgentRuntimeInfo, MineruConfig } from '../../../shared/aiTypes'
import type { AgentSettings, AgentSetupInfo } from '../../../shared/agentTypes'
import type { AppUpdateCheckResult, AppUpdateProgress } from '../../../shared/updateTypes'
import { AI_CONFIG_CHANGED_EVENT } from '../ai/aiChatStore'

export type SettingsPageProps = {
  title?: string
  /** 打开时显示的设置分区（默认「关于」）。 */
  initialSection?: SettingsSectionId
  /** 退出全屏设置页。 */
  onClose?: () => void
}

export type SettingsSectionId = 'translation' | 'ai' | 'ocr' | 'paths' | 'reflow' | 'about' | 'license'

type AiRuntime = 'builtin' | 'codex' | 'claude' | 'gemini'

type AiConfig = {
  provider: string
  baseURL: string
  apiKey: string
  model: string
  /** MinerU PDF 解析（CiteWeave 自有设置，与任何插件的 AI 偏好互不共享）。 */
  mineru: MineruConfig
  /** 对话运行时：内置模型，或本机 Codex CLI / Claude Code CLI 桥接。 */
  agentRuntime: AiRuntime
  /** CLI 运行时使用的模型；留空表示使用 CLI 自身默认模型。 */
  agentModel: string
  /** 用户自定义提示词，追加到助手系统提示词末尾。 */
  customPrompt: string
}

type AppPaths = {
  appPath: string
  userDataPath: string
  defaultUserDataPath: string
  userDataCustom: boolean
  userDataNotice?: string
  userDataNoticeType?: 'success' | 'error'
  exePath: string
  downloadDir: string
  downloadDirCustom: boolean
}

const DEFAULT_MINERU: MineruConfig = { enabled: false, mode: 'local', backend: 'pipeline' }

const AI_CONFIG_KEY = 'citeweave.settings.ai'

type AiModelOption = {
  id: string
  label: string
  vision: boolean
  note?: string
}

type AiProvider = {
  id: string
  label: string
  baseURL: string
  model: string
  site: string
  note: string
  group: 'domestic' | 'overseas' | 'local'
  /** 可选模型清单：vision=true 为图片（多模态）模型，false 为文本模型。 */
  models: AiModelOption[]
}

const AI_PROVIDERS: AiProvider[] = [
  // ---------- 国内 ----------
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseURL: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    site: 'https://platform.deepseek.com',
    note: '极便宜；目前以文本模型为主，视觉识别可尝试 deepseek-vl2',
    group: 'domestic',
    models: [
      { id: 'deepseek-chat', label: 'deepseek-chat', vision: false, note: '文本' },
      { id: 'deepseek-reasoner', label: 'deepseek-reasoner', vision: false, note: '文本（推理）' },
      { id: 'deepseek-vl2', label: 'deepseek-vl2', vision: true, note: '视觉' }
    ]
  },
  {
    id: 'siliconflow',
    label: '硅基流动',
    baseURL: 'https://api.siliconflow.cn/v1',
    model: 'Qwen/Qwen2.5-VL-72B-Instruct',
    site: 'https://cloud.siliconflow.cn',
    note: '注册送额度，国内访问稳定，多模态',
    group: 'domestic',
    models: [
      {
        id: 'Qwen/Qwen2.5-VL-72B-Instruct',
        label: 'Qwen/Qwen2.5-VL-72B-Instruct',
        vision: true,
        note: '视觉（推荐）'
      },
      {
        id: 'Qwen/Qwen2.5-VL-7B-Instruct',
        label: 'Qwen/Qwen2.5-VL-7B-Instruct',
        vision: true,
        note: '视觉（轻量）'
      },
      {
        id: 'Qwen/Qwen2.5-72B-Instruct',
        label: 'Qwen/Qwen2.5-72B-Instruct',
        vision: false,
        note: '文本'
      },
      {
        id: 'deepseek-ai/DeepSeek-V3',
        label: 'deepseek-ai/DeepSeek-V3',
        vision: false,
        note: '文本'
      }
    ]
  },
  {
    id: 'dashscope',
    label: '通义千问',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen-vl-max',
    site: 'https://bailian.console.aliyun.com',
    note: '新用户有免费额度，多模态',
    group: 'domestic',
    models: [
      { id: 'qwen-vl-max', label: 'qwen-vl-max', vision: true, note: '视觉（推荐）' },
      { id: 'qwen-vl-plus', label: 'qwen-vl-plus', vision: true, note: '视觉' },
      { id: 'qwen-max', label: 'qwen-max', vision: false, note: '文本' },
      { id: 'qwen-plus', label: 'qwen-plus', vision: false, note: '文本' }
    ]
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4v-flash',
    site: 'https://open.bigmodel.cn',
    note: 'glm-4v-flash 有免费额度，多模态',
    group: 'domestic',
    models: [
      { id: 'glm-4v-flash', label: 'glm-4v-flash', vision: true, note: '视觉（免费）' },
      { id: 'glm-4v-plus', label: 'glm-4v-plus', vision: true, note: '视觉' },
      { id: 'glm-4-plus', label: 'glm-4-plus', vision: false, note: '文本' },
      { id: 'glm-4-flash', label: 'glm-4-flash', vision: false, note: '文本（免费）' }
    ]
  },
  {
    id: 'moonshot',
    label: 'Kimi（月之暗面）',
    baseURL: 'https://api.moonshot.cn/v1',
    model: 'kimi-latest',
    site: 'https://platform.moonshot.cn',
    note: '支持长上下文；kimi-latest 为多模态模型',
    group: 'domestic',
    models: [
      { id: 'kimi-latest', label: 'kimi-latest', vision: true, note: '多模态' },
      { id: 'moonshot-v1-128k', label: 'moonshot-v1-128k', vision: false, note: '文本' },
      { id: 'moonshot-v1-32k', label: 'moonshot-v1-32k', vision: false, note: '文本' }
    ]
  },
  {
    id: 'baichuan',
    label: '百川智能',
    baseURL: 'https://api.baichuan-ai.com/v1',
    model: 'Baichuan4-Turbo',
    site: 'https://platform.baichuan-ai.com',
    note: '国产大模型',
    group: 'domestic',
    models: [
      { id: 'Baichuan4-Turbo', label: 'Baichuan4-Turbo', vision: false, note: '文本' },
      { id: 'Baichuan4', label: 'Baichuan4', vision: false, note: '文本' }
    ]
  },
  {
    id: 'minimax',
    label: 'MiniMax',
    baseURL: 'https://api.minimax.cn/v1',
    model: 'MiniMax-M3.1-Flash',
    site: 'https://platform.minimax.cn',
    note: 'OpenAI 兼容；国际账号把域名换成 api.minimax.io',
    group: 'domestic',
    models: [
      { id: 'MiniMax-M3.1-Flash', label: 'MiniMax-M3.1-Flash', vision: false, note: '快速' },
      { id: 'MiniMax-M3', label: 'MiniMax-M3', vision: false, note: '旗舰' }
    ]
  },
  {
    id: 'hunyuan',
    label: '腾讯混元',
    baseURL: 'https://api.hunyuan.cloud.tencent.com/v1',
    model: 'hunyuan-vision',
    site: 'https://console.cloud.tencent.com/hunyuan',
    note: 'hunyuan-vision 支持多模态',
    group: 'domestic',
    models: [
      { id: 'hunyuan-vision', label: 'hunyuan-vision', vision: true, note: '视觉' },
      { id: 'hunyuan-turbo', label: 'hunyuan-turbo', vision: false, note: '文本' },
      { id: 'hunyuan-large', label: 'hunyuan-large', vision: false, note: '文本' }
    ]
  },
  {
    id: 'qianfan',
    label: '百度千帆',
    baseURL: 'https://qianfan.baidubce.com/v2',
    model: 'ernie-4.5-vision',
    site: 'https://console.bce.baidu.com/qianfan',
    note: 'ERNIE 视觉模型，OpenAI 兼容模式',
    group: 'domestic',
    models: [
      { id: 'ernie-4.5-vision', label: 'ernie-4.5-vision', vision: true, note: '视觉' },
      { id: 'ernie-4.5-turbo', label: 'ernie-4.5-turbo', vision: false, note: '文本' }
    ]
  },
  // ---------- 国外 ----------
  {
    id: 'openai',
    label: 'OpenAI',
    baseURL: 'https://api.openai.com/v1',
    model: 'gpt-4o',
    site: 'https://platform.openai.com',
    note: 'gpt-4o / gpt-4o-mini 支持视觉；国内访问需代理',
    group: 'overseas',
    models: [
      { id: 'gpt-4o', label: 'gpt-4o', vision: true, note: '视觉（推荐）' },
      { id: 'gpt-4o-mini', label: 'gpt-4o-mini', vision: true, note: '视觉（便宜）' },
      { id: 'gpt-4.1', label: 'gpt-4.1', vision: true, note: '视觉' },
      { id: 'gpt-4.1-mini', label: 'gpt-4.1-mini', vision: true, note: '视觉' },
      { id: 'gpt-3.5-turbo', label: 'gpt-3.5-turbo', vision: false, note: '文本' }
    ]
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    baseURL: 'https://api.anthropic.com/v1',
    model: 'claude-sonnet-4-20250514',
    site: 'https://console.anthropic.com',
    note: 'Claude 原生接口非 OpenAI 兼容，建议用 OpenRouter 中转',
    group: 'overseas',
    models: [
      { id: 'claude-sonnet-4-20250514', label: 'claude-sonnet-4', vision: true, note: '视觉' },
      { id: 'claude-haiku-4-5-20251001', label: 'claude-haiku-4.5', vision: true, note: '视觉' }
    ]
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.0-flash',
    site: 'https://aistudio.google.com',
    note: 'OpenAI 兼容端点，gemini-2.0-flash 支持视觉',
    group: 'overseas',
    models: [
      { id: 'gemini-2.0-flash', label: 'gemini-2.0-flash', vision: true, note: '视觉（推荐）' },
      { id: 'gemini-2.5-flash', label: 'gemini-2.5-flash', vision: true, note: '视觉' },
      { id: 'gemini-1.5-pro', label: 'gemini-1.5-pro', vision: true, note: '视觉' }
    ]
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseURL: 'https://openrouter.ai/api/v1',
    model: 'openai/gpt-4o-mini',
    site: 'https://openrouter.ai',
    note: '一个 Key 聚合多家模型，OpenAI 兼容',
    group: 'overseas',
    models: [
      { id: 'openai/gpt-4o-mini', label: 'openai/gpt-4o-mini', vision: true, note: '视觉' },
      { id: 'openai/gpt-4o', label: 'openai/gpt-4o', vision: true, note: '视觉' },
      {
        id: 'anthropic/claude-sonnet-4',
        label: 'anthropic/claude-sonnet-4',
        vision: true,
        note: '视觉'
      },
      {
        id: 'google/gemini-2.0-flash',
        label: 'google/gemini-2.0-flash',
        vision: true,
        note: '视觉'
      }
    ]
  },
  {
    id: 'groq',
    label: 'Groq',
    baseURL: 'https://api.groq.com/openai/v1',
    model: 'llama-3.2-11b-vision-preview',
    site: 'https://console.groq.com',
    note: '推理快，免费额度；视觉模型可用',
    group: 'overseas',
    models: [
      {
        id: 'llama-3.2-11b-vision-preview',
        label: 'llama-3.2-11b-vision-preview',
        vision: true,
        note: '视觉'
      },
      {
        id: 'llama-3.3-70b-versatile',
        label: 'llama-3.3-70b-versatile',
        vision: false,
        note: '文本'
      }
    ]
  },
  {
    id: 'mistral',
    label: 'Mistral',
    baseURL: 'https://api.mistral.ai/v1',
    model: 'pixtral-12b-2409',
    site: 'https://console.mistral.ai',
    note: 'pixtral 支持视觉',
    group: 'overseas',
    models: [
      { id: 'pixtral-12b-2409', label: 'pixtral-12b-2409', vision: true, note: '视觉' },
      { id: 'mistral-large-latest', label: 'mistral-large-latest', vision: false, note: '文本' }
    ]
  },
  {
    id: 'xai',
    label: 'xAI（Grok）',
    baseURL: 'https://api.x.ai/v1',
    model: 'grok-2-vision-1212',
    site: 'https://console.x.ai',
    note: 'grok-2-vision 支持视觉',
    group: 'overseas',
    models: [
      { id: 'grok-2-vision-1212', label: 'grok-2-vision-1212', vision: true, note: '视觉' },
      { id: 'grok-3-mini', label: 'grok-3-mini', vision: false, note: '文本' }
    ]
  },
  // ---------- 本地 ----------
  {
    id: 'ollama',
    label: '本地 Ollama',
    baseURL: 'http://localhost:11434/v1',
    model: 'qwen2.5vl',
    site: 'https://ollama.com',
    note: '完全免费、离线，需本机安装并拉取模型',
    group: 'local',
    models: [
      { id: 'qwen2.5vl', label: 'qwen2.5vl', vision: true, note: '视觉' },
      { id: 'llama3.2-vision', label: 'llama3.2-vision', vision: true, note: '视觉' },
      { id: 'llava', label: 'llava', vision: true, note: '视觉' },
      { id: 'qwen2.5', label: 'qwen2.5', vision: false, note: '文本' }
    ]
  },
  {
    id: 'custom',
    label: '自定义',
    baseURL: '',
    model: '',
    site: '',
    note: '任意 OpenAI 兼容接口',
    group: 'local',
    models: []
  }
]

/** 供 AI 助手面板的模型切换菜单读取服务商可选模型（自定义服务商返回空数组）。 */
export function getBuiltinModels(providerId?: string): AiModelOption[] {
  const provider = providerId
    ? AI_PROVIDERS.find((item) => item.id === providerId)
    : AI_PROVIDERS.find((item) => item.id === 'siliconflow') || AI_PROVIDERS[0]
  return provider ? provider.models.map((item) => ({ ...item })) : []
}

function normalizeMineru(value: unknown): MineruConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_MINERU }
  const raw = value as Partial<MineruConfig>
  return {
    enabled: raw.enabled === true,
    mode: raw.mode === 'cloud' ? 'cloud' : 'local',
    ...(typeof raw.apiKey === 'string' ? { apiKey: raw.apiKey } : {}),
    ...(typeof raw.baseURL === 'string' ? { baseURL: raw.baseURL } : {}),
    ...(raw.backend === 'vlm' || raw.backend === 'hybrid' || raw.backend === 'pipeline'
      ? { backend: raw.backend }
      : { backend: 'pipeline' })
  }
}

/** 选中服务商后 Base URL / 模型留空时补上该服务商预置值，避免只填 API Key 保存成空配置。 */
function applyProviderDefaults(config: AiConfig): AiConfig {
  const provider = AI_PROVIDERS.find((p) => p.id === config.provider)
  if (!provider) return { ...config, provider: 'siliconflow' }
  const baseURL = config.baseURL.trim() ? config.baseURL : provider.baseURL
  const model = config.model.trim() ? config.model : provider.model
  if (baseURL === config.baseURL && model === config.model) return config
  return { ...config, baseURL, model }
}

function loadAiConfig(): AiConfig {
  const fallback: AiConfig = {
    provider: 'siliconflow',
    baseURL: '',
    apiKey: '',
    model: '',
    mineru: { ...DEFAULT_MINERU },
    agentRuntime: 'builtin',
    agentModel: '',
    customPrompt: ''
  }
  try {
    const raw = window.localStorage.getItem(AI_CONFIG_KEY)
    if (!raw) return applyProviderDefaults(fallback)
    const parsed = JSON.parse(raw) as Partial<AiConfig>
    return applyProviderDefaults({
      provider: typeof parsed.provider === 'string' ? parsed.provider : 'siliconflow',
      baseURL: typeof parsed.baseURL === 'string' ? parsed.baseURL : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      mineru: normalizeMineru(parsed.mineru),
      agentRuntime:
        parsed.agentRuntime === 'codex' ||
        parsed.agentRuntime === 'claude' ||
        parsed.agentRuntime === 'gemini'
          ? parsed.agentRuntime
          : 'builtin',
      agentModel: typeof parsed.agentModel === 'string' ? parsed.agentModel : '',
      customPrompt: typeof parsed.customPrompt === 'string' ? parsed.customPrompt : ''
    })
  } catch {
    return applyProviderDefaults(fallback)
  }
}

function saveAiConfig(config: AiConfig): void {
  try {
    window.localStorage.setItem(AI_CONFIG_KEY, JSON.stringify(config))
    window.dispatchEvent(new Event(AI_CONFIG_CHANGED_EVENT))
  } catch {
    // 写入失败时静默，界面仍保留当前输入
  }
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      className={`settings-chevron ${open ? 'open' : ''}`}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}

function AiContent() {
  const [config, setConfig] = useState<AiConfig>(() => loadAiConfig())
  const [saved, setSaved] = useState(false)
  const [mineruTesting, setMineruTesting] = useState(false)
  const [mineruTestMsg, setMineruTestMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [runtimes, setRuntimes] = useState<ExternalAgentRuntimeInfo[]>([])
  const [detecting, setDetecting] = useState(false)
  const [agentSetup, setAgentSetup] = useState<AgentSetupInfo | null>(null)
  const [agentError, setAgentError] = useState('')
  const [agentSaving, setAgentSaving] = useState(false)
  const [agentCopied, setAgentCopied] = useState<'json' | 'command' | ''>('')

  useEffect(() => {
    setSaved(false)
  }, [config])

  const detectRuntimes = () => {
    if (typeof window.api?.aiRuntimeDetect !== 'function') return
    setDetecting(true)
    void window.api
      .aiRuntimeDetect()
      .then((list) => setRuntimes(Array.isArray(list) ? list : []))
      .catch(() => setRuntimes([]))
      .finally(() => setDetecting(false))
  }

  useEffect(() => {
    detectRuntimes()
  }, [])

  const refreshAgentSetup = () => {
    if (typeof window.api?.agentGetSetup !== 'function') {
      setAgentError('当前版本不支持外部智能体访问设置。')
      return
    }
    void window.api
      .agentGetSetup()
      .then((info) => {
        setAgentSetup(info)
        setAgentError('')
      })
      .catch(() => setAgentError('读取外部智能体状态失败，请稍后重试。'))
  }

  useEffect(() => {
    refreshAgentSetup()
  }, [])

  const saveAgentSettings = (patch: Partial<AgentSettings>) => {
    if (typeof window.api?.agentSaveSettings !== 'function') return
    setAgentSaving(true)
    void window.api
      .agentSaveSettings(patch)
      .then(() => window.api.agentGetSetup())
      .then((info) => {
        setAgentSetup(info)
        setAgentError('')
      })
      .catch(() => setAgentError('保存外部智能体设置失败，请稍后重试。'))
      .finally(() => setAgentSaving(false))
  }

  const copyAgentText = (text: string, key: 'json' | 'command') => {
    const done = (): void => {
      setAgentCopied(key)
      window.setTimeout(() => setAgentCopied(''), 1800)
    }
    const fallback = (): void => {
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        document.execCommand('copy')
        document.body.removeChild(area)
      } catch {
        /* 忽略复制失败 */
      }
    }
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(done, () => {
        fallback()
        done()
      })
    } else {
      fallback()
      done()
    }
  }

  const updateMineru = (patch: Partial<MineruConfig>) =>
    setConfig((prev) => ({ ...prev, mineru: { ...prev.mineru, ...patch } }))

  const testMineru = () => {
    if (typeof window.api?.mineruTest !== 'function') {
      setMineruTestMsg({ ok: false, text: '当前环境不支持测试连接' })
      return
    }
    setMineruTesting(true)
    setMineruTestMsg(null)
    void window.api
      .mineruTest(config.mineru)
      .then((result) => setMineruTestMsg({ ok: Boolean(result?.ok), text: result?.message || '' }))
      .catch((error) =>
        setMineruTestMsg({
          ok: false,
          text: error instanceof Error ? error.message : String(error)
        })
      )
      .finally(() => setMineruTesting(false))
  }

  const activeProvider = AI_PROVIDERS.find((p) => p.id === config.provider) ?? AI_PROVIDERS[0]
  const visionModels = activeProvider.models.filter((m) => m.vision)
  const textModels = activeProvider.models.filter((m) => !m.vision)
  const currentModel = activeProvider.models.find((m) => m.id === config.model)
  const isCustomModel = activeProvider.models.length > 0 && !currentModel

  const handleProviderChange = (id: string) => {
    const provider = AI_PROVIDERS.find((p) => p.id === id)
    if (!provider) return
    setConfig((prev) => ({
      ...prev,
      provider: id,
      baseURL: provider.baseURL,
      model: provider.model
    }))
  }

  const update = (patch: Partial<AiConfig>) => setConfig((prev) => ({ ...prev, ...patch }))

  const handleModelSelect = (value: string) => {
    if (value === '__custom__') {
      setConfig((prev) => ({ ...prev, model: '' }))
      return
    }
    update({ model: value })
  }

  const persistConfig = (next: AiConfig) => {
    const normalized = applyProviderDefaults({
      ...next,
      baseURL: next.baseURL.trim(),
      apiKey: next.apiKey.trim(),
      model: next.model.trim()
    })
    setConfig(normalized)
    saveAiConfig(normalized)
  }

  const handleSave = () => {
    persistConfig(config)
    setSaved(true)
  }

  const renderModels = () => {
    if (activeProvider.models.length === 0) {
      return (
        <input
          className="settings-field-input"
          type="text"
          value={config.model}
          placeholder="输入自定义模型名"
          spellCheck={false}
          onChange={(event) => update({ model: event.target.value })}
        />
      )
    }
    return (
      <>
        <select
          className={'settings-field-input settings-select'}
          value={isCustomModel ? '__custom__' : config.model}
          onChange={(event) => handleModelSelect(event.target.value)}
        >
          {visionModels.length > 0 && (
            <optgroup label="图片模型（可识别 PDF 截图）">
              {visionModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                  {model.note ? ` · ${model.note}` : ''}
                </option>
              ))}
            </optgroup>
          )}
          {textModels.length > 0 && (
            <optgroup label="文本模型（不支持读图）">
              {textModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                  {model.note ? ` · ${model.note}` : ''}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="自定义">
            <option value="__custom__">手动输入模型名…</option>
          </optgroup>
        </select>
        {isCustomModel && (
          <input
            className="settings-field-input"
            type="text"
            value={config.model}
            placeholder="输入模型名，如 Qwen/Qwen2.5-VL-72B-Instruct"
            spellCheck={false}
            onChange={(event) => update({ model: event.target.value })}
          />
        )}
        {currentModel && !currentModel.vision && (
          <div className="settings-model-warn">
            当前选择的是文本模型，不能读取 PDF 截图（识别元数据需要图片模型）。
          </div>
        )}
      </>
    )
  }

  return (
    <div className="settings-ai">
      <div className="settings-ai-card">
        <div className="settings-ai-row">
          <div className="settings-ai-label">服务商</div>
          <div className="settings-ai-control">
            <select
              className="settings-field-input settings-select"
              value={config.provider}
              onChange={(event) => handleProviderChange(event.target.value)}
            >
              <optgroup label="国内">
                {AI_PROVIDERS.filter((p) => p.group === 'domestic').map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="国外">
                {AI_PROVIDERS.filter((p) => p.group === 'overseas').map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </optgroup>
              <optgroup label="本地 / 自定义">
                {AI_PROVIDERS.filter((p) => p.group === 'local').map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.label}
                  </option>
                ))}
              </optgroup>
            </select>
            <div className="settings-ai-note">
              {activeProvider.note}
              {activeProvider.site && (
                <>
                  {' · '}
                  <button
                    type="button"
                    className="settings-link"
                    onClick={() => {
                      void window.api.openExternalUrl(activeProvider.site)
                    }}
                  >
                    获取 API Key
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="settings-ai-row">
          <div className="settings-ai-label">Base URL</div>
          <div className="settings-ai-control">
            <input
              className="settings-field-input"
              type="text"
              value={config.baseURL}
              placeholder="https://api.siliconflow.cn/v1"
              spellCheck={false}
              onChange={(event) => update({ baseURL: event.target.value })}
            />
          </div>
        </div>

        <div className="settings-ai-row">
          <div className="settings-ai-label">API Key</div>
          <div className="settings-ai-control">
            <input
              className="settings-field-input"
              type="password"
              value={config.apiKey}
              placeholder="sk-..."
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => update({ apiKey: event.target.value })}
            />
          </div>
        </div>

        <div className="settings-ai-row">
          <div className="settings-ai-label">模型</div>
          <div className="settings-ai-control">{renderModels()}</div>
        </div>
      </div>

      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>MinerU 解析（可选）</strong>
          <span>
            高精度提取 PDF 表格、公式与复杂版式；属于 CiteWeave 自己的 AI 设置，不会读写任何插件的
            AI 偏好。
          </span>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">启用解析</div>
          <div className="settings-ai-control">
            <label className="settings-ai-check">
              <input
                type="checkbox"
                checked={config.mineru.enabled}
                onChange={(event) => updateMineru({ enabled: event.target.checked })}
              />
              启用 MinerU（AI助手优先使用解析后的 Markdown / 逐页文本）
            </label>
          </div>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">解析方式</div>
          <div className="settings-ai-control">
            <select
              className="settings-field-input settings-select"
              value={config.mineru.mode}
              onChange={(event) =>
                updateMineru({ mode: event.target.value === 'cloud' ? 'cloud' : 'local' })
              }
            >
              <option value="local">本地 mineru-api 服务</option>
              <option value="cloud">MinerU 云端（mineru.net）</option>
            </select>
          </div>
        </div>
        {config.mineru.mode === 'cloud' ? (
          <div className="settings-ai-row">
            <div className="settings-ai-label">API Key</div>
            <div className="settings-ai-control">
              <input
                className="settings-field-input"
                type="password"
                value={config.mineru.apiKey || ''}
                placeholder="在 mineru.net 账户设置中生成"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => updateMineru({ apiKey: event.target.value })}
              />
            </div>
          </div>
        ) : (
          <div className="settings-ai-row">
            <div className="settings-ai-label">后端</div>
            <div className="settings-ai-control">
              <select
                className="settings-field-input settings-select"
                value={config.mineru.backend || 'pipeline'}
                onChange={(event) =>
                  updateMineru({
                    backend:
                      event.target.value === 'vlm' || event.target.value === 'hybrid'
                        ? event.target.value
                        : 'pipeline'
                  })
                }
              >
                <option value="pipeline">pipeline（CPU 友好）</option>
                <option value="vlm">vlm（需 GPU）</option>
                <option value="hybrid">hybrid（更高精度）</option>
              </select>
            </div>
          </div>
        )}
        <div className="settings-ai-row">
          <div className="settings-ai-label">接口地址</div>
          <div className="settings-ai-control">
            <input
              className="settings-field-input"
              type="text"
              value={config.mineru.baseURL || ''}
              placeholder={
                config.mineru.mode === 'cloud'
                  ? 'https://mineru.net/api/v4（可留空）'
                  : 'http://127.0.0.1:8000（可留空）'
              }
              spellCheck={false}
              onChange={(event) => updateMineru({ baseURL: event.target.value })}
            />
          </div>
        </div>
        <div className="settings-ai-inline-actions">
          <button
            type="button"
            className="settings-link"
            onClick={testMineru}
            disabled={mineruTesting}
          >
            {mineruTesting ? '正在测试…' : '测试连接'}
          </button>
          {mineruTestMsg && (
            <span className={`settings-ai-test ${mineruTestMsg.ok ? 'ok' : 'fail'}`}>
              {mineruTestMsg.text}
            </span>
          )}
        </div>
      </div>

      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>对话运行时</strong>
          <span>可直接使用内置模型，或桥接本机已登录的 Codex CLI / Claude Code CLI / Gemini CLI。</span>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">运行时</div>
          <div className="settings-ai-control">
            <select
              className="settings-field-input settings-select"
              value={config.agentRuntime}
              onChange={(event) => {
                const nextRuntime: AiRuntime =
                  event.target.value === 'codex' ||
                  event.target.value === 'claude' ||
                  event.target.value === 'gemini'
                    ? event.target.value
                    : 'builtin'
                // 运行时切换立即生效，不依赖滚动到底部再点「保存」
                persistConfig({ ...config, agentRuntime: nextRuntime })
                setSaved(true)
              }}
            >
              <option value="builtin">内置模型（使用上方 API 配置）</option>
              <option value="codex">Codex CLI（codex exec）</option>
              <option value="claude">Claude Code CLI（claude -p）</option>
              <option value="gemini">Gemini CLI（gemini -p）</option>
            </select>
            {config.agentRuntime !== 'builtin' && (
              <input
                className="settings-field-input"
                type="text"
                value={config.agentModel}
                placeholder={
                  config.agentRuntime === 'codex'
                    ? '模型（留空＝CLI 默认，如 gpt-5-codex）'
                    : config.agentRuntime === 'gemini'
                      ? '模型（留空＝CLI 默认，如 pro / flash）'
                      : '模型（留空＝CLI 默认）'
                }
                spellCheck={false}
                onChange={(event) => update({ agentModel: event.target.value })}
                onBlur={() => {
                  const current = config.agentModel.trim()
                  if (current !== config.agentModel) persistConfig({ ...config, agentModel: current })
                }}
              />
            )}
            <div className="settings-ai-note">
              <button
                type="button"
                className="settings-link"
                onClick={detectRuntimes}
                disabled={detecting}
              >
                {detecting ? '正在检测…' : '重新检测本机 CLI'}
              </button>
              {runtimes.length > 0 && (
                <span className="settings-ai-runtime-status">
                  {runtimes.map((item) => {
                    const blocked = !item.available && item.state === 'blocked'
                    const label = item.available
                      ? item.version || '已安装'
                      : blocked
                        ? '已找到但无法启动'
                        : '未安装或未加入 PATH'
                    return (
                      <span
                        key={item.runtime}
                        className={item.available ? 'ok' : blocked ? 'warn' : 'fail'}
                        title={item.detail || ''}
                      >
                        {item.label}：{label}
                      </span>
                    )
                  })}
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>自定义提示词（可选）</strong>
          <span>会追加到助手系统提示词末尾，内置模型与外部 CLI 运行时均生效。</span>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-control">
            <textarea
              className="settings-field-input settings-prompt-textarea"
              rows={5}
              value={config.customPrompt}
              placeholder="例如：回答时优先引用当前文献的原文，并给出页码。"
              spellCheck={false}
              onChange={(event) => update({ customPrompt: event.target.value })}
            />
          </div>
        </div>
      </div>

      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>外部智能体访问（本地 CLI / MCP）</strong>
          <span>
            允许 Claude Code、Codex 等外部智能体在本机检索文献库、逐页读
            PDF、写回笔记；数据只在本机回环地址内传输，不经过云端。默认关闭，
            需要时手动开启，开启后仅本机已授权令牌的请求可用。
          </span>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">访问权限</div>
          <div className="settings-ai-control">
            <label className="settings-ai-check">
              <input
                type="checkbox"
                checked={agentSetup?.settings.enabled ?? false}
                disabled={!agentSetup || agentSaving}
                onChange={(event) => saveAgentSettings({ enabled: event.target.checked })}
              />
              <span>允许外部智能体访问本地文献库</span>
            </label>
            <label className="settings-ai-check settings-agent-write-check">
              <input
                type="checkbox"
                checked={agentSetup?.settings.writesEnabled ?? false}
                disabled={!agentSetup || agentSaving || !agentSetup.settings.enabled}
                onChange={(event) => saveAgentSettings({ writesEnabled: event.target.checked })}
              />
              <span>允许写回笔记（关闭后仅可读取）</span>
            </label>
          </div>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">运行状态</div>
          <div className="settings-ai-control">
            {agentSetup ? (
              <div className="settings-agent-status">
                <span
                  className={`settings-agent-dot ${agentSetup.settings.enabled ? 'on' : ''}`}
                />
                <span>
                  已同步 {agentSetup.counts.records} 篇文献 · {agentSetup.counts.ownNotes}{' '}
                  条自写笔记 · {agentSetup.counts.readerNotes} 条阅读笔记
                </span>
                <span className="settings-agent-port">
                  {agentSetup.settings.enabled
                    ? `本地服务 127.0.0.1:${agentSetup.connectorPort || '—'}`
                    : '已关闭，外部请求会被拒绝'}
                </span>
              </div>
            ) : (
              <div className="settings-agent-status">
                <span className={`settings-agent-dot ${agentError ? 'error' : ''}`} />
                <span>{agentError || '正在读取状态…'}</span>
              </div>
            )}
            <div className="settings-ai-note">
              <button type="button" className="settings-link" onClick={refreshAgentSetup}>
                刷新状态
              </button>
            </div>
          </div>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">接入方式</div>
          <div className="settings-ai-control">
            {agentSetup ? (
              <>
                <pre className="settings-agent-code">{agentSetup.mcpConfigJson}</pre>
                <div className="settings-agent-actions">
                  <button
                    type="button"
                    className="settings-agent-copy"
                    onClick={() => copyAgentText(agentSetup.mcpConfigJson, 'json')}
                  >
                    {agentCopied === 'json' ? '已复制' : '复制 MCP 配置'}
                  </button>
                  <button
                    type="button"
                    className="settings-agent-copy"
                    onClick={() => copyAgentText(agentSetup.mcpAddCommand, 'command')}
                  >
                    {agentCopied === 'command' ? '已复制' : '复制 claude mcp add 命令'}
                  </button>
                </div>
                <p className="settings-agent-hint">
                  把 JSON 粘贴到 MCP 客户端配置，或执行复制的命令；也可以直接运行 CLI：
                  <code>{agentSetup.cliPath}</code>
                </p>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="settings-ai-actions">
        <button type="button" className="settings-ai-save" onClick={handleSave}>
          保存
        </button>
        {saved && <span className="settings-ai-saved">已保存</span>}
      </div>
    </div>
  )
}

function TranslationContent() {
  const [settings, setSettings] = useState<TranslationSettings>(() => loadTranslationSettings())
  const [saved, setSaved] = useState(false)
  const [testText, setTestText] = useState('Attention Is All You Need')
  const [testResult, setTestResult] = useState('')
  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState('')

  useEffect(() => {
    setSaved(false)
  }, [settings])

  const update = (patch: Partial<TranslationSettings>) =>
    setSettings((prev) => ({ ...prev, ...patch }))

  const moveEngine = (id: TranslationEngineId, delta: number) => {
    setSettings((prev) => {
      const order = [...prev.order]
      const index = order.indexOf(id)
      if (index < 0) return prev
      const target = index + delta
      if (target < 0 || target >= order.length) return prev
      ;[order[index], order[target]] = [order[target], order[index]]
      return { ...prev, order }
    })
  }

  const toggleEngine = (id: TranslationEngineId) => {
    setSettings((prev) => {
      const has = prev.order.includes(id)
      const order = has ? prev.order.filter((x) => x !== id) : [...prev.order, id]
      return { ...prev, order }
    })
  }

  const handleSave = () => {
    saveTranslationSettings(settings)
    setSaved(true)
  }

  const handleTest = async () => {
    setTesting(true)
    setTestError('')
    setTestResult('')
    try {
      const aiRaw = window.localStorage.getItem('citeweave.settings.ai')
      const ai = (() => {
        try {
          const parsed = JSON.parse(aiRaw || '{}') as {
            baseURL?: string
            apiKey?: string
            model?: string
          }
          if (parsed.baseURL && parsed.apiKey && parsed.model) {
            return { baseURL: parsed.baseURL, apiKey: parsed.apiKey, model: parsed.model }
          }
        } catch {
          // ignore
        }
        return undefined
      })()
      const result = await window.api.translateTitle({
        text: testText,
        langpair: 'en|zh-CN',
        engineOrder: settings.order,
        azureKey: settings.azureKey,
        azureRegion: settings.azureRegion,
        deeplApiKey: settings.deeplApiKey,
        deeplPro: settings.deeplPro,
        baiduAppId: settings.baiduAppId,
        baiduSecret: settings.baiduSecret,
        youdaoAppId: settings.youdaoAppId,
        youdaoSecret: settings.youdaoSecret,
        ai
      })
      setTestResult(`${result.translatedText}（${result.source}）`)
    } catch (error) {
      setTestError((error as Error).message)
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="settings-translation">
      <div className="settings-translation-auto">
        <label className="settings-engine-check">
          <input
            type="checkbox"
            checked={settings.autoTranslateEnglish}
            onChange={(event) => update({ autoTranslateEnglish: event.target.checked })}
          />
          <span className="settings-engine-name">选中英文自动翻译</span>
        </label>
        <span className="settings-engine-note">
          在 PDF 中选中英文文字后自动显示译文（无需点击「翻译」）；选中后仍可继续高亮 / 下划线 / 注释
        </span>
      </div>
      <div className="settings-translation-auto">
        <span className="settings-engine-name">全文翻译引擎</span>
        <select
          className="settings-field-input settings-select"
          aria-label="全文翻译引擎"
          value={settings.fullTranslateEngine}
          onChange={(event) =>
            update({ fullTranslateEngine: event.target.value === 'ai' ? 'ai' : 'free' })
          }
        >
          <option value="free">免费引擎（不耗 AI 额度）</option>
          <option value="ai">AI 翻译（消耗 AI 额度）</option>
        </select>
        <span className="settings-engine-note">
          整篇 PDF 翻译默认使用免费引擎（Google / Bing / MyMemory），不占用 AI 额度；选择 AI 才会调用上方 AI 配置。免费引擎暂不套用术语表，划词翻译仍按术语模式生效
        </span>
      </div>
      <div className="settings-translation-engines">
        <div className="settings-translation-title">引擎优先级（越靠前越先尝试）</div>
        {[...TRANSLATION_ENGINES]
          .sort((a, b) => {
            const rank = (id: TranslationEngineId): number => {
              const index = settings.order.indexOf(id)
              return index < 0 ? Number.MAX_SAFE_INTEGER : index
            }
            return rank(a.id) - rank(b.id)
          })
          .map((engine) => {
          const enabled = settings.order.includes(engine.id)
          const index = settings.order.indexOf(engine.id)
          return (
            <div key={engine.id} className={`settings-engine ${enabled ? 'enabled' : ''}`}>
              <label className="settings-engine-check">
                <input type="checkbox" checked={enabled} onChange={() => toggleEngine(engine.id)} />
                <span className="settings-engine-name">{engine.label}</span>
              </label>
              <span className="settings-engine-note">{engine.note}</span>
              {enabled && (
                <span className="settings-engine-actions">
                  <button
                    type="button"
                    className="settings-engine-btn"
                    onClick={() => moveEngine(engine.id, -1)}
                    disabled={index <= 0}
                    title="上移"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="settings-engine-btn"
                    onClick={() => moveEngine(engine.id, 1)}
                    disabled={index >= settings.order.length - 1}
                    title="下移"
                  >
                    ↓
                  </button>
                </span>
              )}
              {engine.id === 'azure' && enabled && (
                <div className="settings-engine-keys">
                  <input
                    className="settings-field-input"
                    type="password"
                    value={settings.azureKey}
                    placeholder="Azure 订阅密钥"
                    onChange={(event) => update({ azureKey: event.target.value })}
                  />
                  <input
                    className="settings-field-input"
                    type="text"
                    value={settings.azureRegion}
                    placeholder="区域（如 eastasia，全球资源可留空）"
                    onChange={(event) => update({ azureRegion: event.target.value })}
                  />
                </div>
              )}
              {engine.id === 'deepl' && enabled && (
                <div className="settings-engine-keys">
                  <input
                    className="settings-field-input"
                    type="password"
                    value={settings.deeplApiKey}
                    placeholder="DeepL API Key"
                    onChange={(event) => update({ deeplApiKey: event.target.value })}
                  />
                  <label className="settings-engine-pro">
                    <input
                      type="checkbox"
                      checked={settings.deeplPro}
                      onChange={(event) => update({ deeplPro: event.target.checked })}
                    />
                    <span>Free/Pro（勾选=Pro）</span>
                  </label>
                </div>
              )}
              {engine.id === 'baidu' && enabled && (
                <div className="settings-engine-keys">
                  <input
                    className="settings-field-input"
                    type="text"
                    value={settings.baiduAppId}
                    placeholder="AppID"
                    onChange={(event) => update({ baiduAppId: event.target.value })}
                  />
                  <input
                    className="settings-field-input"
                    type="password"
                    value={settings.baiduSecret}
                    placeholder="密钥"
                    onChange={(event) => update({ baiduSecret: event.target.value })}
                  />
                </div>
              )}
              {engine.id === 'youdao' && enabled && (
                <div className="settings-engine-keys">
                  <input
                    className="settings-field-input"
                    type="text"
                    value={settings.youdaoAppId}
                    placeholder="应用 ID"
                    onChange={(event) => update({ youdaoAppId: event.target.value })}
                  />
                  <input
                    className="settings-field-input"
                    type="password"
                    value={settings.youdaoSecret}
                    placeholder="应用密钥"
                    onChange={(event) => update({ youdaoSecret: event.target.value })}
                  />
                </div>
              )}
              {engine.id === 'ai' && enabled && (
                <div className="settings-engine-note settings-engine-aihint">
                  复用「AI 识别」里保存的接口配置
                </div>
              )}
            </div>
          )
        })}
      </div>

      <div className="settings-ai-actions">
        <button type="button" className="settings-ai-save" onClick={handleSave}>
          保存
        </button>
        {saved && <span className="settings-ai-saved">已保存</span>}
      </div>

      <div className="settings-translation-test">
        <div className="settings-translation-title">试一下</div>
        <input
          className="settings-field-input"
          type="text"
          value={testText}
          onChange={(event) => setTestText(event.target.value)}
        />
        <div className="settings-ai-actions">
          <button
            type="button"
            className="settings-ai-save"
            onClick={() => {
              void handleTest()
            }}
            disabled={testing}
          >
            {testing ? '翻译中…' : '翻译'}
          </button>
          {testResult && <span className="settings-ai-saved">{testResult}</span>}
          {testError && <span className="settings-translation-error">{testError}</span>}
        </div>
      </div>
    </div>
  )
}

function LicenseContent() {
  return (
    <div className="settings-license">
      <p>
        Cite Weave 采用 AGPL-3.0-or-later（GNU Affero General Public License v3.0 或更高版本）发布。
      </p>
      <ul className="settings-license-list">
        <li>
          <span>PDF.js</span>
          <span>Apache-2.0</span>
        </li>
        <li>
          <span>Tesseract.js</span>
          <span>Apache-2.0</span>
        </li>
        <li>
          <span>Tesseract OCR（UB-Mannheim 构建，原生 CLI）</span>
          <span>Apache-2.0</span>
        </li>
        <li>
          <span>Poppler 工具（oschwartz10612/poppler-windows 构建）</span>
          <span>GPL-2.0</span>
        </li>
        <li>
          <span>poppler-data（CMap / 中文映射）</span>
          <span>GPL-2.0 / BSD-like</span>
        </li>
        <li>
          <span>@napi-rs/canvas</span>
          <span>MIT</span>
        </li>
        <li>
          <span>React / Electron</span>
          <span>MIT</span>
        </li>
        <li>
          <span>pdf2zh-next / BabelDOC（内置 PDF 全文翻译引擎）</span>
          <span>AGPL-3.0</span>
        </li>
        <li>
          <span>PyMuPDF（PDF 解析与渲染）</span>
          <span>AGPL-3.0 或 Artifex 商业许可（本项目按 AGPL 使用）</span>
        </li>
        <li>
          <span>Python 运行时（内置 PDF2ZH 环境）</span>
          <span>PSF-2.0</span>
        </li>
        <li>
          <span>Jasminum 中文文献源适配逻辑</span>
          <span>AGPL-3.0-or-later</span>
        </li>
        <li>
          <span>LLM-for-Zotero（AI助手协议与交互参考，独立实现）</span>
          <span>AGPL-3.0</span>
        </li>
      </ul>
    </div>
  )
}

type OcrEnvInfo = {
  tesseract: { available: boolean; version?: string }
  pdftoppm: { available: boolean }
  poppler: { available: boolean; version: string | null }
  languages: string[]
  engine: string
}

function OcrContent() {
  const [env, setEnv] = useState<OcrEnvInfo | null>(null)
  const [envError, setEnvError] = useState('')
  const [loading, setLoading] = useState(true)
  const [cleaning, setCleaning] = useState(false)
  const [cleanResult, setCleanResult] = useState('')
  const [language, setLanguage] = useState(
    () => localStorage.getItem('citeweave-ocr-language') || 'chi_sim+eng'
  )
  const [autoOcr, setAutoOcr] = useState(() => localStorage.getItem('citeweave-ocr-auto') !== 'off')
  const [autoFix, setAutoFix] = useState(
    () => localStorage.getItem('citeweave-ocr-fix-low') !== 'off'
  )
  const [savePolicy, setSavePolicy] = useState(
    () => localStorage.getItem('citeweave-ocr-policy') || 'cache'
  )

  useEffect(() => {
    localStorage.setItem('citeweave-ocr-language', language)
    localStorage.setItem('citeweave-ocr-auto', autoOcr ? 'on' : 'off')
    localStorage.setItem('citeweave-ocr-fix-low', autoFix ? 'on' : 'off')
    localStorage.setItem('citeweave-ocr-policy', savePolicy)
  }, [language, autoOcr, autoFix, savePolicy])

  useEffect(() => {
    let alive = true
    if (!window.api?.ocrEnvironment) {
      setEnvError('OCR 环境接口不可用，请重启应用。')
      setLoading(false)
      return
    }
    window.api
      .ocrEnvironment()
      .then((info) => {
        if (alive) {
          setEnv(info)
          setLoading(false)
        }
      })
      .catch((error: unknown) => {
        if (alive) {
          setEnvError(error instanceof Error ? error.message : '环境检查失败')
          setLoading(false)
        }
      })
    return () => {
      alive = false
    }
  }, [])

  const cleanCache = async () => {
    setCleaning(true)
    setCleanResult('')
    try {
      const result = await window.api.ocrCleanCache()
      setCleanResult(`已清理 ${result.removed} 个缓存文件`)
    } catch (error) {
      setCleanResult(`清理失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setCleaning(false)
    }
  }

  const tesseractOk = env?.tesseract.available ?? false
  const popplerOk = env?.poppler.available ?? false

  return (
    <div className="settings-ocr">
      <div className="settings-ocr-block">
        <div className="settings-ocr-title">OCR 引擎状态</div>
        {loading ? (
          <div className="settings-ocr-note">正在检查 OCR 环境…</div>
        ) : envError ? (
          <div className="settings-ocr-note settings-ocr-error">{envError}</div>
        ) : (
          <ul className="settings-ocr-status">
            <li>
              <span className={`settings-ocr-dot ${tesseractOk ? 'ok' : 'off'}`} />
              <span>原生 Tesseract</span>
              <span className="settings-ocr-value">
                {tesseractOk ? `v${env?.tesseract.version ?? ''}` : '不可用（OCR 功能受限）'}
              </span>
            </li>
            <li>
              <span className={`settings-ocr-dot ${popplerOk ? 'ok' : 'off'}`} />
              <span>Poppler pdftoppm / pdftotext</span>
              <span className="settings-ocr-value">
                {popplerOk ? (env?.poppler.version ?? '已就绪') : '不可用（仅 PDF.js）'}
              </span>
            </li>
            <li>
              <span className={`settings-ocr-dot ${env?.languages.length ? 'ok' : 'off'}`} />
              <span>语言包</span>
              <span className="settings-ocr-value">{env?.languages.join(' · ') || '未检测到'}</span>
            </li>
            <li>
              <span className="settings-ocr-dot ok" />
              <span>当前引擎</span>
              <span className="settings-ocr-value">
                {env?.engine === 'native-tesseract' ? '原生 Tesseract（唯一路径）' : '不可用'}
              </span>
            </li>
          </ul>
        )}
        <div className="settings-ocr-note">
          所需工具随 Cite Weave 一起部署，无需手动安装。原始 PDF 永不被修改。
        </div>
      </div>

      <div className="settings-ocr-block">
        <div className="settings-ocr-title">OCR 语言</div>
        <select
          className="settings-field-input settings-select"
          value={language}
          onChange={(event) => setLanguage(event.target.value)}
        >
          <option value="chi_sim+eng">简体中文 + 英文（默认，chi_sim+eng）</option>
          <option value="chi_sim">仅简体中文（chi_sim）</option>
          <option value="eng">仅英文（eng）</option>
          {env?.languages.includes('chi_tra') && (
            <option value="chi_tra+eng">繁体中文 + 英文（chi_tra+eng）</option>
          )}
        </select>
      </div>

      <div className="settings-ocr-block">
        <div className="settings-ocr-title">自动 OCR</div>
        <label className="settings-ocr-check">
          <input
            type="checkbox"
            checked={autoOcr}
            onChange={(event) => setAutoOcr(event.target.checked)}
          />
          <span>文本层缺失或乱码时自动进行 OCR（推荐开启）</span>
        </label>
        <label className="settings-ocr-check">
          <input
            type="checkbox"
            checked={autoFix}
            onChange={(event) => setAutoFix(event.target.checked)}
          />
          <span>低质量文本自动修复（文本层乱码时用 Poppler / OCR 重新提取）</span>
        </label>
      </div>

      <div className="settings-ocr-block">
        <div className="settings-ocr-title">OCR 文件保存策略</div>
        <select
          className="settings-field-input settings-select"
          value={savePolicy}
          onChange={(event) => setSavePolicy(event.target.value)}
        >
          <option value="cache">仅缓存，不另存 OCR 副本</option>
          <option value="attachment">生成可搜索 PDF 副本作为关联附件（保留原始 PDF）</option>
        </select>
      </div>

      <div className="settings-ocr-block">
        <div className="settings-ocr-title">OCR 缓存管理</div>
        <div className="settings-ocr-cache-row">
          <button
            type="button"
            className="settings-ai-save"
            disabled={cleaning}
            onClick={() => {
              void cleanCache()
            }}
          >
            {cleaning ? '清理中…' : '清理 OCR 缓存'}
          </button>
          {cleanResult && <span className="settings-ocr-note">{cleanResult}</span>}
        </div>
      </div>
    </div>
  )
}

/** 去掉 Electron IPC 包装前缀，只保留主进程给出的中文提示。 */
function cleanIpcError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  const cleaned = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^Error:\s*/i, '')
    .trim()
  return cleaned || fallback
}

function PathsContent() {
  const [paths, setPaths] = useState<AppPaths | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [dataBusy, setDataBusy] = useState(false)
  const [dataMessage, setDataMessage] = useState('')
  const [dataNotice, setDataNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  )

  const refresh = () => {
    if (typeof window.api?.appGetPaths !== 'function') {
      setLoading(false)
      setMessage('当前版本未开放路径接口，请重启应用后重试。')
      return
    }
    void window.api
      .appGetPaths()
      .then((info) => {
        setPaths(info)
        if (info.userDataNotice) {
          setDataNotice({ type: info.userDataNoticeType || 'success', message: info.userDataNotice })
        }
      })
      .catch((error: unknown) => setMessage(error instanceof Error ? error.message : '读取失败'))
      .finally(() => setLoading(false))
  }

  const chooseUserDataDirectory = async () => {
    if (!window.api?.appChooseUserDataDir || !window.api?.appSetUserDataDir) return
    setDataBusy(true)
    setDataMessage('')
    setDataNotice(null)
    try {
      const dir = await window.api.appChooseUserDataDir()
      if (!dir) {
        setDataBusy(false)
        return
      }
      await window.api.appSetUserDataDir(dir)
      setDataMessage('正在把用户数据迁移到新目录并重启应用，请稍候…')
    } catch (error) {
      setDataNotice({ type: 'error', message: cleanIpcError(error, '更改数据目录失败') })
      setDataBusy(false)
    }
  }

  const resetUserDataDirectory = async () => {
    if (!window.api?.appResetUserDataDir) return
    setDataBusy(true)
    setDataMessage('')
    setDataNotice(null)
    try {
      await window.api.appResetUserDataDir()
      setDataMessage('正在把用户数据迁回默认目录并重启应用，请稍候…')
    } catch (error) {
      setDataNotice({ type: 'error', message: cleanIpcError(error, '恢复默认目录失败') })
      setDataBusy(false)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

  const chooseDirectory = async () => {
    if (!window.api?.appChooseDownloadDir || !window.api?.appSetDownloadDir) return
    setBusy(true)
    setMessage('')
    try {
      const dir = await window.api.appChooseDownloadDir()
      if (!dir) return
      setPaths(await window.api.appSetDownloadDir(dir))
      setMessage('资源下载目录已更新')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '设置失败')
    } finally {
      setBusy(false)
    }
  }

  const resetDirectory = async () => {
    if (!window.api?.appResetDownloadDir) return
    setBusy(true)
    setMessage('')
    try {
      setPaths(await window.api.appResetDownloadDir())
      setMessage('已恢复默认目录')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '恢复失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-paths">
      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>当前软件</strong>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">软件目录</div>
          <div className="settings-ai-control">
            <input
              className="settings-field-input"
              type="text"
              readOnly
              value={paths?.appPath || (loading ? '读取中…' : '')}
              title={paths?.appPath}
            />
          </div>
        </div>
      </div>

      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>用户数据目录</strong>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">当前目录</div>
          <div className="settings-ai-control">
            <input
              className="settings-field-input"
              type="text"
              readOnly
              value={paths?.userDataPath || (loading ? '读取中…' : '')}
              title={paths?.userDataPath}
            />
          </div>
        </div>
        {paths?.userDataCustom && (
          <div className="settings-ai-row">
            <div className="settings-ai-label">默认目录</div>
            <div className="settings-ai-control">
              <input
                className="settings-field-input"
                type="text"
                readOnly
                value={paths.defaultUserDataPath}
                title={paths.defaultUserDataPath}
              />
            </div>
          </div>
        )}
        <div className="settings-paths-hint">
          更改目录会完整迁移现有数据并自动重启；请新建一个空文件夹再选择（不要选已有文件的目录，也不要选当前目录的子目录）。
        </div>
        <div className="settings-ai-inline-actions">
          <button
            type="button"
            className="settings-ai-save"
            disabled={dataBusy || !paths}
            onClick={() => {
              void chooseUserDataDirectory()
            }}
          >
            {dataBusy ? '处理中…' : '更改数据目录…'}
          </button>
          {paths?.userDataCustom && (
            <button
              type="button"
              className="settings-link"
              disabled={dataBusy}
              onClick={() => {
                void resetUserDataDirectory()
              }}
            >
              迁回默认目录
            </button>
          )}
          {dataMessage && <span className="settings-ai-saved">{dataMessage}</span>}
        </div>
        {dataNotice && (
          <div className={`settings-paths-notice is-${dataNotice.type}`}>{dataNotice.message}</div>
        )}
      </div>

      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>资源下载目录</strong>
        </div>
        <div className="settings-ai-row">
          <div className="settings-ai-label">当前目录</div>
          <div className="settings-ai-control">
            <input
              className="settings-field-input"
              type="text"
              readOnly
              value={paths?.downloadDir || ''}
              title={paths?.downloadDir}
            />
          </div>
        </div>
        <div className="settings-ai-inline-actions">
          <button
            type="button"
            className="settings-ai-save"
            disabled={busy || !paths}
            onClick={() => {
              void chooseDirectory()
            }}
          >
            {busy ? '处理中…' : '选择其他目录'}
          </button>
          {paths?.downloadDirCustom && (
            <button
              type="button"
              className="settings-link"
              disabled={busy}
              onClick={() => {
                void resetDirectory()
              }}
            >
              恢复默认
            </button>
          )}
          {message && <span className="settings-ai-saved">{message}</span>}
        </div>
      </div>
    </div>
  )
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(0)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function AboutContent() {
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [version, setVersion] = useState('1.0.0')
  const [isLite, setIsLite] = useState(false)
  const [packaged, setPackaged] = useState(true)
  const [checking, setChecking] = useState(false)
  const [updateInfo, setUpdateInfo] = useState<AppUpdateCheckResult | null>(null)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<AppUpdateProgress | null>(null)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let alive = true
    void window.api
      .appUpdateVersion()
      .then((info) => {
        if (!alive) return
        setVersion(info.version || '1.0.0')
        setIsLite(Boolean(info.isLite))
        setPackaged(Boolean(info.packaged))
      })
      .catch(() => undefined)
    const off = window.api.onAppUpdateProgress((next) => {
      setProgress(next)
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const checkUpdate = async (): Promise<void> => {
    setChecking(true)
    setNotice('')
    setError('')
    setProgress(null)
    setUpdateInfo(null)
    setInstalling(false)
    try {
      const result = await window.api.appUpdateCheck()
      setUpdateInfo(result)
      if (result.currentVersion) setVersion(result.currentVersion)
      if (!result.ok) {
        setError(result.error || '检查更新失败，请稍后重试。')
        return
      }
      if (!result.hasUpdate) setNotice('当前已是最新版本。')
    } catch (err) {
      setError(`检查更新失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setChecking(false)
    }
  }

  const installUpdate = async (): Promise<void> => {
    setError('')
    setInstalling(true)
    setProgress({ phase: 'downloading', received: 0, total: updateInfo?.asset?.size || 0, percent: 0 })
    try {
      const downloaded = await window.api.appUpdateDownload()
      if (!downloaded.ok) {
        setError(downloaded.error || '下载更新失败，请重试。')
        setInstalling(false)
        return
      }
      const started = await window.api.appUpdateInstall()
      if (!started.ok) {
        setError(started.error || '启动安装程序失败，请重试。')
        setInstalling(false)
      }
    } catch (err) {
      setError(`更新失败：${err instanceof Error ? err.message : String(err)}`)
      setInstalling(false)
    }
  }

  const downloading = installing && (!progress || progress.phase === 'downloading' || progress.phase === 'verifying')
  const downloadPercent = Math.max(0, Math.min(100, Math.round(progress?.percent || 0)))
  const downloadText =
    progress?.phase === 'verifying'
      ? '下载完成，正在校验安装包…'
      : progress?.phase === 'installing'
        ? '正在启动安装程序，应用即将关闭并自动完成更新…'
        : '正在准备下载…'

  return (
    <div className="settings-about">
      <table className="settings-meta">
        <tbody>
          <tr>
            <th>版本</th>
            <td>
              <span className="settings-version-text">
                v{version}
                {isLite ? ' · 精简版' : ''}
              </span>
              <button
                type="button"
                className="settings-update-btn"
                data-settings-check-update
                disabled={checking || installing}
                onClick={() => void checkUpdate()}
              >
                {checking ? '检查中…' : '检查更新'}
              </button>
            </td>
          </tr>
          <tr>
            <th>软件</th>
            <td>CiteWeave 开源科研知识管理软件</td>
          </tr>
          <tr>
            <th>核心能力</th>
            <td>文献管理 · PDF 阅读 · 元数据识别 · 引用管理 · 开放插件生态</td>
          </tr>
          <tr>
            <th>来源</th>
            <td>中文数据源适配逻辑复用自 Jasminum（github.com/l0o0/jasminum）</td>
          </tr>
        </tbody>
      </table>

      {(updateInfo?.hasUpdate || notice || error || installing) && (
        <div className="settings-update-box" data-settings-update-box>
          {error && (
            <div className="settings-update-row is-error" data-settings-update-error>
              <span>{error}</span>
              {packaged && (
                <button
                  type="button"
                  className="settings-link"
                  onClick={() => void window.api.appUpdateOpenRelease()}
                >
                  打开 Releases 页面
                </button>
              )}
            </div>
          )}
          {notice && !error && (
            <div className="settings-update-row is-ok" data-settings-update-notice>
              {notice}
            </div>
          )}
          {updateInfo?.hasUpdate && !installing && !error && (
            <div className="settings-update-available">
              <div className="settings-update-head">
                <strong>发现新版本 v{updateInfo.latestVersion}</strong>
                {updateInfo.asset?.kind === 'lite' ? <span>精简版安装包</span> : <span>标准版安装包</span>}
                {updateInfo.asset?.size ? (
                  <span>{formatFileSize(updateInfo.asset.size)}</span>
                ) : null}
              </div>
              {updateInfo.releaseNotes && (
                <p className="settings-update-notes">{updateInfo.releaseNotes.slice(0, 280)}</p>
              )}
              <div className="settings-update-actions">
                <button
                  type="button"
                  className="settings-update-primary"
                  data-settings-install-update
                  disabled={!updateInfo.asset}
                  onClick={() => void installUpdate()}
                >
                  下载并安装更新
                </button>
                <button
                  type="button"
                  className="settings-link"
                  onClick={() => void window.api.appUpdateOpenRelease()}
                >
                  查看发布说明
                </button>
              </div>
              <p className="settings-update-hint">
                更新会覆盖安装到当前安装目录，已有文献库、PDF 附件、设置与随记都会保留，不会丢失。
              </p>
            </div>
          )}
          {installing && (
            <div className="settings-update-progress" data-settings-update-progress>
              <div className="settings-update-progress-head">
                <span>{downloadText}</span>
                {downloading && <span>{downloadPercent}%</span>}
              </div>
              {downloading && (
                <div className="settings-update-bar" aria-hidden="true">
                  <i style={{ width: `${downloadPercent}%` }} />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="settings-license-block">
        <button
          type="button"
          className="settings-license-toggle"
          aria-expanded={licenseOpen}
          onClick={() => setLicenseOpen((v) => !v)}
        >
          <ChevronIcon open={licenseOpen} />
          <span>开源许可</span>
        </button>
        {licenseOpen && <LicenseContent />}
      </div>

    </div>
  )
}

export default function SettingsPage({
  title = '设置',
  initialSection = 'about',
  onClose
}: SettingsPageProps) {
  const [section, setSection] = useState<SettingsSectionId>(initialSection)

  useEffect(() => {
    if (!onClose) return
    const handler = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        target.blur()
        return
      }
      onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  return (
    <section className="settings-page" aria-label="设置">
      <header className="settings-header">
        <h1>{title}</h1>
        {onClose && (
          <button
            type="button"
            className="settings-exit"
            data-action="settings-exit"
            onClick={onClose}
            title="退出设置（Esc）"
          >
            退出设置
          </button>
        )}
      </header>

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分类">
          <button
            type="button"
            className={`settings-nav-item ${section === 'translation' ? 'active' : ''}`}
            onClick={() => setSection('translation')}
          >
            翻译
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === 'ai' ? 'active' : ''}`}
            onClick={() => setSection('ai')}
          >
            AI 识别
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === 'ocr' ? 'active' : ''}`}
            onClick={() => setSection('ocr')}
          >
            OCR
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === 'paths' ? 'active' : ''}`}
            onClick={() => setSection('paths')}
          >
            路径
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === 'reflow' ? 'active' : ''}`}
            onClick={() => setSection('reflow')}
          >
            重排服务
          </button>
          <button
            type="button"
            className={`settings-nav-item ${section === 'about' ? 'active' : ''}`}
            onClick={() => setSection('about')}
          >
            关于
          </button>
        </nav>

        <div className="settings-panel">
          {section === 'translation' && <TranslationContent />}
          {section === 'ai' && <AiContent />}
          {section === 'ocr' && <OcrContent />}
          {section === 'paths' && <PathsContent />}
          {section === 'reflow' && <ReflowServiceContent />}
          {section === 'about' && <AboutContent />}
        </div>
      </div>
    </section>
  )
}
