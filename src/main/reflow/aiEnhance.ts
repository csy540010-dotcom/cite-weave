/**
 * AI 增强重排：在本地规则引擎产出草稿之后，用「电脑上已有的 AI 能力」做二次整理：
 * - 后端由桌面端「设置 → AI」的对话运行时就决定：
 *   · codex / claude：调用本机已安装并登录的 CLI（花的是用户自己的额度，无需 API Key）
 *   · builtin：调用设置里配置的云端/兼容接口（DeepSeek、OpenAI 兼容、Ollama 等，用用户自己的 Key）
 * - 只修改块的文字/类型/标题层级/公式 LaTeX，不增删块、不改变顺序，图表图片原样保留；
 * - 任一分块失败都保留本地草稿，整体失败时回退本地引擎，不阻断重排。
 */
import { spawn } from 'node:child_process'
import type { ReflowAiRuntimeConfig, ReflowBlock, ReflowResult } from '../../shared/reflowTypes'
import { locateBinary } from '../ai/cliLocate.ts'
import { streamChatCompletion } from '../ai/aiClient.ts'
import { latexToHtml } from './latex.ts'

const AI_TIMEOUT_MS = 240_000
const CHUNK_CHARS = 9000
const ALLOWED_TYPES = new Set(['heading', 'paragraph', 'formula', 'list', 'caption', 'quote'])

const SYSTEM_PROMPT = `你是学术论文版面重构助手。输入是按阅读顺序排列的 PDF 重排草稿块（JSON）。请在不增删块、不改变块顺序、不改变页面归属的前提下，修正草稿：
1. 段落：修复断行/连字符、去掉误并入的页眉页脚/页码/脚注符号，保证句子通顺；不要把不同段落合并、也不要拆分段落。
2. 标题：type=heading 的块可调整 level（1 章、2 节、3 小节），误判为段落的短标题可改为 heading 并给 level。
3. 公式：type=formula 的块必须输出准确的 LaTeX 到 latex 字段（行内公式，不含 $ 定界符，不要用 \\\\text 包裹整个公式）；text 保留可读纯文本。多行公式用 \\\\ 表示换行。
4. 列表：type=list 的块可整理 items 数组和 ordered 布尔值。
5. 其它块保持原样。
只输出 JSON：{"blocks":[{"id":"原 id","type":"heading|paragraph|formula|list|caption|quote","text":"...","level":1,"latex":"...","items":["..."],"ordered":false}]}，必须包含输入里的所有 id 且顺序一致，不要输出解释或 Markdown 代码围栏。`

function labelOf(cfg: ReflowAiRuntimeConfig): string {
  if (cfg.runtime === 'codex') return 'Codex CLI'
  if (cfg.runtime === 'claude') return 'Claude Code'
  return cfg.model ? `云端模型 ${cfg.model}` : '云端模型'
}

/** 从模型输出中提取 JSON 对象 */
function extractJson(text: string): Record<string, unknown> | null {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  const tryParse = (raw: string): Record<string, unknown> | null => {
    try {
      const value = JSON.parse(raw) as unknown
      return value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : Array.isArray(value)
          ? { blocks: value }
          : null
    } catch {
      return null
    }
  }
  const direct = tryParse(cleaned)
  if (direct) return direct
  const start = cleaned.indexOf('{')
  const end = cleaned.lastIndexOf('}')
  if (start >= 0 && end > start) {
    const sliced = tryParse(cleaned.slice(start, end + 1))
    if (sliced) return sliced
  }
  return null
}

function runCli(runtime: 'codex' | 'claude', model: string | undefined, prompt: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const bin = locateBinary(runtime)
    if (!bin) {
      reject(new Error(runtime === 'codex' ? '未检测到 Codex CLI，请先安装并登录。' : '未检测到 Claude Code，请先安装并登录。'))
      return
    }
    const selectedModel = typeof model === 'string' ? model.trim() : ''
    const args =
      runtime === 'codex'
        ? [
            'exec',
            '--skip-git-repo-check',
            '-s',
            'read-only',
            '-c',
            'approval_policy="never"',
            ...(selectedModel ? ['-m', selectedModel] : []),
            '-'
          ]
        : ['-p', '--output-format', 'text', ...(selectedModel ? ['--model', selectedModel] : [])]
    const isWin = process.platform === 'win32'
    const cmd = isWin ? `"${bin}"` : bin
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
        shell: isWin,
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' }
      })
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
      return
    }
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(stdout)
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // ignore
      }
      finish(new Error('AI 调用超时'))
    }, AI_TIMEOUT_MS)
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => finish(error))
    child.on('close', (code) => {
      if (code === 0 || stdout.trim()) finish()
      else finish(new Error(`${labelOf({ runtime, model, baseURL: '', apiKey: '' })} 退出码 ${code ?? '未知'}${stderr ? `：${stderr.slice(-300)}` : ''}`))
    })
    try {
      child.stdin?.write(prompt)
      child.stdin?.end()
    } catch {
      // stdin 写入失败时由 close/error 统一上报
    }
  })
}

async function callAi(cfg: ReflowAiRuntimeConfig, prompt: string): Promise<string> {
  if (cfg.runtime === 'codex' || cfg.runtime === 'claude') {
    return runCli(cfg.runtime, cfg.model, prompt)
  }
  if (!cfg.baseURL || !cfg.model) throw new Error('云端模型未配置（缺少接口地址或模型名）')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS)
  try {
    const result = await streamChatCompletion({
      config: { baseURL: cfg.baseURL, apiKey: cfg.apiKey ?? '', model: cfg.model },
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: prompt }
      ],
      temperature: 0.1,
      maxTokens: 16000,
      signal: controller.signal,
      onDelta: () => undefined
    })
    return result.content
  } finally {
    clearTimeout(timer)
  }
}

type AiBlockPatch = {
  id?: string
  type?: string
  text?: string
  level?: number
  latex?: string
  items?: string[]
  ordered?: boolean
}

function chunkBlocks(blocks: ReflowBlock[]): ReflowBlock[][] {
  const chunks: ReflowBlock[][] = []
  let cur: ReflowBlock[] = []
  let chars = 0
  for (const block of blocks) {
    if (block.type === 'figure') continue
    const size = block.text.length + (block.latex?.length ?? 0) + 80
    if (cur.length && chars + size > CHUNK_CHARS) {
      chunks.push(cur)
      cur = []
      chars = 0
    }
    cur.push(block)
    chars += size
  }
  if (cur.length) chunks.push(cur)
  return chunks
}

/**
 * 对本地重排结果做 AI 增强；任一环节失败都会尽量保留可用结果。
 * 抛错表示整体不可用（调用方回退本地草稿）。
 */
export async function runAiEnhance(result: ReflowResult, cfg: ReflowAiRuntimeConfig): Promise<ReflowResult> {
  const chunks = chunkBlocks(result.blocks)
  if (!chunks.length) {
    return { ...result, engineLabel: `AI 增强（${labelOf(cfg)}）` }
  }
  const patches = new Map<string, AiBlockPatch>()
  let failedChunks = 0
  let lastError = ''
  for (const chunk of chunks) {
    const input = chunk.map((block) => ({
      id: block.id,
      type: block.type,
      text: block.text,
      ...(block.level ? { level: block.level } : {}),
      ...(block.latex ? { latex: block.latex } : {}),
      ...(block.items ? { items: block.items } : {}),
      ...(block.ordered !== undefined ? { ordered: block.ordered } : {}),
      page: block.page
    }))
    const prompt = `请整理以下重排草稿块，并按系统要求只返回 JSON：\n${JSON.stringify({ blocks: input })}`
    try {
      const raw = await callAi(cfg, prompt)
      const parsed = extractJson(raw)
      const list = parsed?.blocks
      if (!Array.isArray(list)) throw new Error('AI 返回内容不是有效 JSON')
      for (const item of list as AiBlockPatch[]) {
        if (item && typeof item.id === 'string') patches.set(item.id, item)
      }
    } catch (error) {
      failedChunks += 1
      lastError = error instanceof Error ? error.message : String(error)
    }
  }
  if (failedChunks >= chunks.length) {
    throw new Error(lastError || 'AI 增强失败')
  }

  let formulaChanged = 0
  const blocks: ReflowBlock[] = result.blocks.map((block) => {
    if (block.type === 'figure') return block
    const patch = patches.get(block.id)
    if (!patch) return block
    const next: ReflowBlock = { ...block }
    if (typeof patch.text === 'string' && patch.text.trim()) next.text = patch.text.trim()
    if (typeof patch.type === 'string' && ALLOWED_TYPES.has(patch.type)) next.type = patch.type as ReflowBlock['type']
    if (typeof patch.level === 'number' && patch.level >= 1 && patch.level <= 3) next.level = Math.round(patch.level)
    if (next.type === 'heading' && !next.level) next.level = 2
    if (next.type !== 'heading') delete next.level
    if (next.type === 'list') {
      if (Array.isArray(patch.items)) next.items = patch.items.map((it) => String(it)).filter((it) => it.trim())
      if (typeof patch.ordered === 'boolean') next.ordered = patch.ordered
    }
    if (next.type === 'formula') {
      let latex = typeof patch.latex === 'string' ? patch.latex.trim() : next.latex
      if (latex) {
        // 去掉模型可能带上的 $ / $$ 定界符
        latex = latex.replace(/^\$+/, '').replace(/\$+$/, '').trim()
        if (latex !== block.latex) formulaChanged += 1
        next.latex = latex
        const html = latexToHtml(latex)
        if (html) next.formulaHtml = html
        else delete next.formulaHtml
      }
    } else {
      delete next.latex
      delete next.formulaHtml
    }
    return next
  })

  const stats = {
    blocks: blocks.length,
    chars: blocks.reduce((sum, b) => sum + b.text.length, 0),
    headings: blocks.filter((b) => b.type === 'heading').length,
    figures: blocks.filter((b) => b.type === 'figure').length,
    formulas: blocks.filter((b) => b.type === 'formula').length
  }
  return {
    ...result,
    engine: `${result.engine}+ai`,
    engineLabel:
      `AI 增强（${labelOf(cfg)}）` +
      (failedChunks ? `（${failedChunks}/${chunks.length} 段回退本地）` : '') +
      (formulaChanged ? ` · 修正公式 ${formulaChanged} 处` : ''),
    blocks,
    stats
  }
}

/** 把同步给主进程的 AI 配置格式化成简短说明 */
export function describeAiRuntime(cfg: ReflowAiRuntimeConfig | null | undefined): string {
  if (!cfg) return ''
  if (cfg.runtime === 'codex' || cfg.runtime === 'claude') {
    const bin = locateBinary(cfg.runtime)
    return bin ? labelOf(cfg) + (cfg.model ? `（${cfg.model}）` : '') : `${labelOf(cfg)}（未检测到）`
  }
  return labelOf(cfg)
}
