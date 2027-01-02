/**
 * 阅读器内 AI助手面板：
 * - 基于当前 PDF 全文（MinerU 解析优先，否则按页文本裁剪）+ 论文元信息对话；
 * - 多篇 / 附加文件对比：可加入其他已打开文献或上传 PDF / TXT / MD / DOCX / PPTX 作为额外上下文；
 * - 支持快捷提问、选中文字解释与翻译、Markdown 回答与 [p.N] 跳页；
 * - 回答可一键写入左侧「笔记」栏目；
 * - Agent 模式：模型可调用只读工具（检索/读页/附件/笔记/技能）与写入工具（写笔记需用户批准、可撤销）；
 * - 可切换本机 Codex CLI / Claude Code CLI 运行时（桥接）。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AI_CONTEXT_BUDGETS,
  AI_EXTRA_CONTEXT_BUDGETS,
  AI_LIBRARY_INDEX_BUDGETS,
  AI_RELATED_LIBRARY_BUDGETS,
  AI_TUNING_DEFAULTS,
  chatMessageText,
  type AiChatContentPart,
  type AiChatMessage as LlmMessage,
  type AiLiteratureCandidate,
  type AiTuning,
  type ExternalAgentRuntimeId,
  type ExternalAgentRuntimeInfo,
  type ExternalAgentUsage,
  type MineruConfig,
  type RuntimeModelOption,
  type RuntimeQuotaInfo,
  type RuntimeQuotaWindow
} from '../../../shared/aiTypes'
import type { AiExtraContext, AiPaperInfo } from './paperContext'
import {
  buildBriefSystemPrompt,
  buildLightSystemPrompt,
  buildPaperPromptParts,
  buildWorkspacePromptParts
} from './promptBuilders'
import { resolveContextPlan, type ContextPlan } from './contextRouter'
import { buildLibraryIndexBlock, selectRelatedLibraryPapers } from './libraryContext'
import { buildEarlierQuestionsDigest, buildThreadKey } from './contextMemory'
import { getLibrarySnapshot } from './librarySnapshot'
import {
  FIGURE_AUTO_CAPTURE_KEY,
  MAX_HISTORY_MESSAGES,
  clipHistoryMessages,
  formatContextBudgetChars,
  formatSessionUsage,
  formatSessionUsageTitle,
  formatTokenCount,
  sumUsage
} from './promptBudget'
import {
  AI_CONFIG_CHANGED_EVENT,
  deleteConversation,
  exportConversationMarkdown,
  getActiveConversationId,
  listConversations,
  loadConversationById,
  readAgentModel,
  readAgentRuntime,
  readAiChatConfig,
  readCustomPrompt,
  readMineruConfig,
  renameConversation,
  saveConversationById,
  setActiveConversation,
  setConversationPinned,
  writeAgentModel,
  writeAgentRuntime,
  writeChatModel,
  writeCustomPrompt,
  type AiChatItem,
  type AiConversationSummary,
  type AiMessageVersion,
  type AiToolTrace
} from './aiChatStore'
import {
  flushQuickAsk,
  patchQuickAskUpdate,
  subscribeQuickAsk,
  type QuickAskImage,
  type QuickAskRequest
} from './quickAsk'
import { getBuiltinModels } from '../settings/SettingsPage'
import {
  AGENT_MAX_ROUNDS,
  buildAgentSystemPrompt,
  buildExternalToolSpecs,
  executeAgentTool,
  formatAgentLibraryMatches,
  formatLiteratureCandidates,
  isWriteTool,
  parseAgentOutput,
  searchAgentLibrary,
  toolLabel,
  type AgentLibraryItem,
  type AgentToolCall,
  type AgentToolContext
} from './agentTools'
import { detectTopFieldPhrase, TOP_FIELD_LABELS, TOP_FIELD_WORD_PATTERN, type TopField } from '../../../shared/topFields'
import { matchSkills, type AiSkill } from './skills'
import {
  buildFigurePromptBlock,
  detectFigureIntent,
  extractFigureCaptions,
  pickFigurePages
} from './figureContext'
import { renderPdfPagesToJpeg } from './figureImage'
import {
  appendReaderNote,
  buildNotesFromOutline,
  deleteReaderNote,
  loadReaderNotes,
  makeReaderNote,
  replaceReaderNotes
} from '../reading/readerNotes'
import { markdownToPlainText, outlineFromMarkdown } from '../reading/outlineOrganizer'
import { saveGeneratedTemplate } from '../reading/noteTemplates'
import Markdown from './markdown'
import './aiAssistant.css'

export type AiTabInfo = { key: string; title: string }

/** send 的可选参数：供「划词 / 截图问 AI」复用同一条发送链路。 */
type SendOptions = {
  images?: QuickAskImage[]
  /** 占位消息与用户消息已同步进对话后立即回调（同步执行，便于调用方拿到 assistantId）。 */
  onStarted?: (assistantId: string) => void
  /** 未能启动（未配置 / 正忙等）时同步回调原因。 */
  onRejected?: (message: string) => void
}

export type AiAssistantPanelProps = {
  paper: AiPaperInfo
  /** 当前文献唯一键（recordId:attachmentId），写入笔记时使用。 */
  docKey?: string
  /** 当前 PDF 页码，作为未标注页码时的笔记页码。 */
  currentPage?: number
  /** 读取当前 PDF 的逐页文本（阅读器内会缓存结果）。 */
  getPageTexts: () => Promise<string[]>
  /** 读取当前 PDF 原始字节（供 MinerU 解析）。 */
  getPdfBytes?: () => Promise<Uint8Array>
  /** 已打开的其他文献标签（用于多篇对比）。 */
  tabs?: AiTabInfo[]
  activeTabKey?: string
  /** 读取其他文献标签的逐页文本。 */
  loadPaperPages?: (tabKey: string) => Promise<string[] | null>
  /** PDF 中当前选中的文字（无选中为空串）。 */
  selectionText?: string
  onClearSelection?: () => void
  onJumpToPage: (page: number) => void
  /** 打开「设置 → AI 识别」配置接口。 */
  onOpenSettings?: () => void
  /** 由笔记栏「AI 整理」等入口发起的预填请求（id 递增触发）。 */
  prefillRequest?: { id: number; text: string; enableAgent?: boolean } | null
  /** 全局工作区模式：无当前 PDF，聚焦笔记、模板与文献库管理。 */
  workspaceMode?: boolean
  /** 本地文献库快照（供「找文献」与检索提示词使用）。 */
  libraryItems?: AgentLibraryItem[]
  /** 在应用内置浏览器中打开链接（不传时回退为系统浏览器）。 */
  onOpenInBrowser?: (url: string) => void
  /** 把 AI 回答写入阅读器当前文献的批注（注释区）；仅阅读器内提供。 */
  onSaveAnnotation?: (
    text: string,
    preferredPage?: number
  ) => { ok: boolean; message: string } | Promise<{ ok: boolean; message: string }>
  /** 将联网找到的文献导入文献库（由宿主写入记录，必要时附带开放获取 PDF）。 */
  onImportLiterature?: (
    candidate: AiLiteratureCandidate
  ) => Promise<{ ok: boolean; message: string }>
}

/** 从用户提问中识别「找文献」意图并提取检索词；不匹配时返回 null。 */
function extractLiteratureQuery(text: string): string | null {
  const raw = (text || '').trim()
  if (!raw) return null
  const hasTarget = /(文献|论文|\bpaper|\bpapers\b|\bliterature\b|\barticle\b)/i.test(raw)
  const hasAction =
    /(找|搜|检索|查|推荐|列举|有哪些|有没有|相关|最新|find|search|recommend|look\s+for)/i.test(raw)
  if (!hasTarget || !hasAction) return null
  let query = raw
    .replace(
      /^(请你?|麻烦你?|帮我|帮忙|给我|我想|我要|能不能|可以)?\s*(帮我)?\s*(找一下|找几篇|找|搜一下|搜搜|搜索|搜|检索一下|检索|查一下|查查|查找|查|推荐几篇|推荐|列举|列出|介绍)\s*(一下|一些|几篇|关于|有关)?\s*/i,
      ''
    )
    .replace(/^(please\s+)?(find|search(\s+for)?|recommend|look\s+for)\s+(me\s+)?/i, '')
    .replace(/^(关于|有关|related to|about|on)\s*/i, '')
    .replace(/(相关的?|有关的?|最新的?|近期的?|方面的?)?的?\s*(文献|论文|文章|papers?|literature|articles?)\s*$/i, '')
    .replace(/\b(papers?|literature|articles?|about|on|for)\b/gi, ' ')
    .replace(/[，。！？,.!?：:；;、"“”‘’（）()【】\[\]《》<>]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (query.length < 2) query = raw.replace(/[，。！？,.!?：:；;]/g, ' ').trim()
  // 去掉「计算机顶刊 / 医学顶刊 / 顶刊 / 顶会 / Nature 上」等修饰，只留下主题词用于检索
  const topWordPattern =
    '(顶刊|顶级期刊|顶尖期刊|顶级刊物|高水平期刊|顶级论文|顶会|顶级会议|顶尖会议|顶级会议论文|\\bCNS\\b|\\bNSC\\b)'
  const fieldPrefix = `(?:(?:${TOP_FIELD_WORD_PATTERN})\\s*(?:类的?|领域的?|方向的?|学科的?|专业)?\\s*)?`
  query = query
    .replace(new RegExp(`${fieldPrefix}${topWordPattern}\\s*(上的?|里的?|中的?)?`, 'gi'), ' ')
    .replace(
      /^(nature|science|cell)\s*(期刊|杂志|正刊|子刊|系列)?\s*(上|里|中|的)?\s*(关于|有关)?\s*/i,
      ''
    )
    .replace(/^(关于|有关)\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
  return query.length >= 2 ? query : null
}

/** 识别用户是否在要「顶刊 / 顶会 / CNS / Nature 等期刊」上的文献。 */
function detectTopJournalIntent(text: string): boolean {
  const raw = (text || '').trim()
  if (!raw) return false
  if (
    /(顶刊|顶级期刊|顶尖期刊|顶级刊物|高水平期刊|顶级论文|顶会|顶级会议|顶尖会议|顶级会议论文|\bCNS\b|\bNSC\b)/i.test(
      raw
    )
  ) {
    return true
  }
  return (
    /\b(nature|science|cell)\b[\s\S]{0,10}(上|里|中|期刊|杂志|正刊|子刊|系列)/i.test(raw) ||
    /(nature|science|cell)\s*(期刊|杂志|正刊|子刊|系列)/i.test(raw)
  )
}

function toolArgsPreview(trace: AiToolTrace): string {
  const args = trace.arguments || {}
  if (trace.name === 'write_note' && typeof args.text === 'string') {
    return String(args.text).slice(0, 180)
  }
  if (trace.name === 'create_note_outline') {
    const nodes = Array.isArray(args.nodes) ? args.nodes : []
    const first =
      nodes[0] && typeof nodes[0] === 'object'
        ? String((nodes[0] as { text?: unknown }).text ?? '')
        : ''
    return `${nodes.length} 个顶层分支${first ? `：${first}` : ''}${args.mode === 'replace' ? '（替换现有笔记）' : '（追加）'}`
  }
  if (trace.name === 'update_note') {
    return `id=${String(args.id ?? '')}${typeof args.text === 'string' ? ` · ${String(args.text).slice(0, 120)}` : ''}`
  }
  if (trace.name === 'delete_note') return `id=${String(args.id ?? '')}`
  if (trace.name === 'apply_note_template') {
    return `${String(args.templateId ?? '')} · ${args.mode === 'replace' ? '替换现有笔记' : '追加'}`
  }
  if (trace.name === 'generate_note_template') {
    return `模板草稿：${String(args.name ?? '')}`
  }
  return ''
}

function safeExternalHttpUrl(raw?: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return ''
  try {
    const url = new URL(raw.trim())
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : ''
  } catch {
    return ''
  }
}

const ABLESCI_CREATE_URL = 'https://www.ablesci.com/assist/create'

/** 复制纯文本到剪贴板；优先 Clipboard API，失败时用临时 textarea 回退。 */
async function copyPlainText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    /* 回退到 execCommand */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

/** 联网找文献的候选卡片：可打开原文链接 / 开放 PDF，或一键导入文献库。 */
function LiteratureResultList({
  candidates,
  onImport,
  onOpenInBrowser
}: {
  candidates: AiLiteratureCandidate[]
  onImport?: (candidate: AiLiteratureCandidate) => Promise<{ ok: boolean; message: string }>
  onOpenInBrowser?: (url: string) => void
}) {
  const [states, setStates] = useState<
    Record<number, { status: 'busy' | 'done' | 'error'; message?: string }>
  >({})
  const [feedbacks, setFeedbacks] = useState<
    Record<number, { status: 'done' | 'error'; message: string }>
  >({})
  const [bulkRunning, setBulkRunning] = useState(false)
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null)
  const [bulkSummary, setBulkSummary] = useState<{ ok: boolean; message: string } | null>(null)
  if (!Array.isArray(candidates) || candidates.length === 0) return null

  const openUrl = (url: string) => {
    const safe = safeExternalHttpUrl(url)
    if (safe) void window.api.openExternalUrl?.(safe)
  }

  const openInBrowser = (url: string) => {
    const safe = safeExternalHttpUrl(url)
    if (!safe) return
    if (onOpenInBrowser) onOpenInBrowser(safe)
    else openUrl(safe)
  }

  /** 付费墙文献：把 DOI（或标题/出处）复制到剪贴板，并打开科研通发布求助页。 */
  const requestViaAbleSci = async (index: number, candidate: AiLiteratureCandidate) => {
    const doi = (candidate.doi || '').trim()
    const authors =
      candidate.authors && candidate.authors.length > 0
        ? candidate.authors.slice(0, 4).join(', ') + (candidate.authors.length > 4 ? ' 等' : '')
        : ''
    const source = [candidate.venue || '', candidate.year || ''].filter(Boolean).join('，')
    const text =
      doi ||
      [
        `标题：${candidate.title}`,
        authors ? `作者：${authors}` : '',
        source ? `出处：${source}` : '',
        candidate.url ? `链接：${candidate.url}` : ''
      ]
        .filter(Boolean)
        .join('\n')
    const copied = await copyPlainText(text)
    if (!copied) {
      setFeedbacks((previous) => ({
        ...previous,
        [index]: {
          status: 'error',
          message: doi
            ? `复制失败，请手动复制 DOI：${doi}`
            : `复制失败，请手动复制标题：${candidate.title}`
        }
      }))
      return
    }
    setFeedbacks((previous) => ({
      ...previous,
      [index]: {
        status: 'done',
        message: doi
          ? `已复制 DOI（${doi}），在科研通发布求助页粘贴即可自动识别。`
          : '已复制标题与出处，在科研通发布求助页粘贴即可。'
      }
    }))
    openUrl(ABLESCI_CREATE_URL)
  }

  const importCandidate = async (index: number, candidate: AiLiteratureCandidate) => {
    if (
      !onImport ||
      bulkRunning ||
      states[index]?.status === 'busy' ||
      states[index]?.status === 'done'
    ) {
      return
    }
    setStates((previous) => ({ ...previous, [index]: { status: 'busy' } }))
    try {
      const result = await onImport(candidate)
      setStates((previous) => ({
        ...previous,
        [index]: { status: result.ok ? 'done' : 'error', message: result.message }
      }))
    } catch (error) {
      setStates((previous) => ({
        ...previous,
        [index]: {
          status: 'error',
          message: `导入失败：${error instanceof Error ? error.message : String(error)}`
        }
      }))
    }
  }

  const pendingIndexes = candidates
    .map((_, index) => index)
    .filter((index) => states[index]?.status !== 'done')
  const onlyFailedPending =
    pendingIndexes.length > 0 && pendingIndexes.every((index) => states[index]?.status === 'error')

  /** 依次导入所有尚未导入的候选（失败的不影响其余项，可再次点击重试失败项）。 */
  const importAllCandidates = async () => {
    if (!onImport || bulkRunning) return
    const targets = candidates
      .map((_, index) => index)
      .filter((index) => {
        const status = states[index]?.status
        return status !== 'done' && status !== 'busy'
      })
    if (targets.length === 0) {
      setBulkSummary({ ok: true, message: '候选文献都已导入，无需重复操作。' })
      return
    }
    setBulkRunning(true)
    setBulkSummary(null)
    setBulkProgress({ done: 0, total: targets.length })
    let succeeded = 0
    let failed = 0
    for (let step = 0; step < targets.length; step += 1) {
      const index = targets[step]
      const candidate = candidates[index]
      setStates((previous) => ({ ...previous, [index]: { status: 'busy' } }))
      try {
        const result = await onImport(candidate)
        if (result.ok) succeeded += 1
        else failed += 1
        setStates((previous) => ({
          ...previous,
          [index]: { status: result.ok ? 'done' : 'error', message: result.message }
        }))
      } catch (error) {
        failed += 1
        setStates((previous) => ({
          ...previous,
          [index]: {
            status: 'error',
            message: `导入失败：${error instanceof Error ? error.message : String(error)}`
          }
        }))
      }
      setBulkProgress({ done: step + 1, total: targets.length })
    }
    setBulkRunning(false)
    setBulkProgress(null)
    setBulkSummary(
      failed === 0
        ? { ok: true, message: `已处理 ${targets.length} 篇候选，全部成功。` }
        : {
            ok: false,
            message: `已处理 ${targets.length} 篇候选：成功 ${succeeded} 篇，失败 ${failed} 篇，可重试失败项。`
          }
    )
  }

  const bulkLabel =
    bulkRunning && bulkProgress
      ? `正在导入 ${bulkProgress.done}/${bulkProgress.total}…`
      : pendingIndexes.length === 0
        ? '已全部导入'
        : onlyFailedPending
          ? `重试失败项（${pendingIndexes.length} 篇）`
          : `全部导入（${pendingIndexes.length} 篇）`

  return (
    <div className="cw-ai-lit-list" role="list" aria-label="检索到的文献">
      {onImport && candidates.length > 1 && (
        <div className="cw-ai-lit-bulk">
          <button
            type="button"
            className="cw-ai-lit-import"
            onClick={() => void importAllCandidates()}
            disabled={bulkRunning || pendingIndexes.length === 0}
          >
            {bulkLabel}
          </button>
          {bulkSummary && (
            <span className={`cw-ai-lit-bulk-msg ${bulkSummary.ok ? 'done' : 'error'}`}>
              {bulkSummary.message}
            </span>
          )}
        </div>
      )}
      {candidates.map((item, index) => {
        const state = states[index]
        const feedback = feedbacks[index]
        const link = safeExternalHttpUrl(item.url) || (item.doi ? `https://doi.org/${item.doi}` : '')
        const pdf = safeExternalHttpUrl(item.pdfUrl)
        /** 未标记开放获取且没有开放 PDF：按付费墙文献处理，提供内置/外部浏览器与科研通求助。 */
        const paywalled = !item.isOpenAccess && !pdf
        const authors =
          item.authors && item.authors.length > 0
            ? item.authors.slice(0, 4).join(', ') + (item.authors.length > 4 ? ' 等' : '')
            : ''
        const meta = [
          authors,
          item.year || '',
          item.venue || '',
          typeof item.citedByCount === 'number' ? `被引 ${item.citedByCount}` : ''
        ]
          .filter(Boolean)
          .join(' · ')
        const importLabel =
          state?.status === 'busy'
            ? '正在导入…'
            : state?.status === 'done'
              ? '已导入'
              : pdf || item.isOpenAccess
                ? '导入并下载 PDF'
                : '导入文献库'
        return (
          <div className="cw-ai-lit-card" role="listitem" key={`${item.doi || item.url || item.title}-${index}`}>
            <div className="cw-ai-lit-head">
              <span className="cw-ai-lit-index">[{index + 1}]</span>
              <button
                type="button"
                className="cw-ai-lit-title"
                onClick={() => openUrl(link)}
                disabled={!link}
                title={link || item.title}
              >
                {item.title}
              </button>
              {item.topJournal && (
                <span
                  className="cw-ai-lit-top"
                  title={
                    item.topField && item.topField !== '综合'
                      ? `${item.topField}学科顶刊/顶会`
                      : 'Nature / Science / Cell 等顶级期刊系列'
                  }
                >
                  {item.topField && item.topField !== '综合' ? `${item.topField}顶刊` : '顶刊'}
                </span>
              )}
              {item.isOpenAccess && <span className="cw-ai-lit-oa">开放获取</span>}
              {paywalled && (
                <span className="cw-ai-lit-paywall" title="未标记为开放获取，全文可能需要机构订阅或付费">
                  付费墙
                </span>
              )}
            </div>
            {meta && <div className="cw-ai-lit-meta">{meta}</div>}
            {item.abstract && <div className="cw-ai-lit-abstract">{item.abstract}</div>}
            <div className="cw-ai-lit-actions">
              {paywalled ? (
                <>
                  {link && (
                    <>
                      <button
                        type="button"
                        className="cw-ai-lit-btn"
                        onClick={() => openInBrowser(link)}
                        title="在应用右侧内置浏览器中打开"
                      >
                        内置浏览器
                      </button>
                      <button
                        type="button"
                        className="cw-ai-lit-btn"
                        onClick={() => openUrl(link)}
                        title="在系统默认浏览器中打开"
                      >
                        外部浏览器
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="cw-ai-lit-btn cw-ai-lit-ablesci"
                    onClick={() => void requestViaAbleSci(index, item)}
                    title="复制 DOI/标题并打开科研通发布求助页"
                  >
                    复制到科研通求助
                  </button>
                </>
              ) : (
                <>
                  {link && (
                    <button type="button" className="cw-ai-lit-btn" onClick={() => openUrl(link)}>
                      打开链接
                    </button>
                  )}
                  {pdf && (
                    <button type="button" className="cw-ai-lit-btn" onClick={() => openUrl(pdf)}>
                      打开 PDF
                    </button>
                  )}
                </>
              )}
              {onImport && (
                <button
                  type="button"
                  className="cw-ai-lit-import"
                  onClick={() => void importCandidate(index, item)}
                  disabled={bulkRunning || state?.status === 'busy' || state?.status === 'done'}
                >
                  {importLabel}
                </button>
              )}
            </div>
            {state?.message && (
              <div className={`cw-ai-lit-msg ${state.status}`}>{state.message}</div>
            )}
            {feedback?.message && (
              <div className={`cw-ai-lit-msg ${feedback.status}`}>{feedback.message}</div>
            )}
          </div>
        )
      })}
    </div>
  )
}

const QUICK_ACTIONS: Array<{ id: string; label: string; prompt: string }> = [
  {
    id: 'summary',
    label: '总结全文',
    prompt:
      '请总结这篇论文：研究问题、方法、主要发现与结论，并指出局限。引用具体内容时请标注页码，如 [p.2]。'
  },
  {
    id: 'method',
    label: '研究方法',
    prompt:
      '请梳理这篇论文的研究方法与实验设计，按步骤说明关键做法。引用具体内容时请标注页码，如 [p.3]。'
  },
  {
    id: 'findings',
    label: '主要结论',
    prompt: '这篇论文的主要结论与贡献是什么？请列出 3–5 点并标注对应页码。'
  },
  {
    id: 'limits',
    label: '局限与不足',
    prompt: '这篇论文有哪些局限性或值得进一步研究的问题？请结合原文说明并标注页码。'
  }
]

const QUICK_ACTIONS_ARTICLE: Array<{ id: string; label: string; prompt: string }> = [
  {
    id: 'summary',
    label: '总结全文',
    prompt: '请总结这篇文章的主要内容：讲了什么、关键观点与结论，并指出局限。'
  },
  {
    id: 'points',
    label: '要点提炼',
    prompt: '请提炼这篇文章的要点，按 3–5 点说明，并保留关键方法名、工具名与数字。'
  },
  {
    id: 'terms',
    label: '解释术语',
    prompt: '请解释这篇文章里出现的关键专业术语与概念，用通俗的话说明。'
  },
  {
    id: 'questions',
    label: '追问清单',
    prompt: '读完这篇文章后，还有哪些值得进一步查证或思考的问题？'
  }
]

const AGENT_MODE_KEY = 'citeweave.ai.agent.v1'

/** 额度调节：上下文档位选项（稳定正文随每条提问附带，字数越多消耗越大；档位字数由共享常量决定）。 */
const TUNING_CONTEXT_OPTIONS: Array<{ id: AiTuning['context']; label: string; note: string }> = [
  { id: 'eco', label: '省额度', note: formatContextBudgetChars(AI_CONTEXT_BUDGETS.eco) },
  { id: 'standard', label: '标准', note: formatContextBudgetChars(AI_CONTEXT_BUDGETS.standard) },
  { id: 'full', label: '完整', note: formatContextBudgetChars(AI_CONTEXT_BUDGETS.full) }
]

/** 图表自动截页：默认关（命中图表意图只做文字解读），开启后自动附带整页 JPEG 截图（更耗额度）。 */
const TUNING_FIGURE_AUTO_OPTIONS: Array<{ id: boolean; label: string; note: string }> = [
  { id: false, label: '关（默认）', note: '只附带自动提取的图表标题与上下文文字，不额外截图，最省额度' },
  { id: true, label: '开', note: '命中图表意图时自动截取对应页整页 JPEG 作为图片附件，更耗额度（仅内置模型运行时生效）' }
]

/** 额度调节：Codex 服务档位（standard 关闭 Fast 省额度）。 */
const TUNING_TIER_OPTIONS: Array<{ id: AiTuning['serviceTier']; label: string; note: string }> = [
  { id: 'standard', label: '标准', note: '省额度（关闭 Fast）' },
  { id: 'fast', label: 'Fast', note: '约 2x 速度，更耗额度' },
  { id: 'auto', label: '跟随 Codex', note: '按 config.toml' }
]

/** 额度调节：Codex 推理强度（越高推理 token 越多）。 */
const TUNING_EFFORT_OPTIONS: Array<{ id: AiTuning['effort']; label: string; note: string }> = [
  { id: 'auto', label: '跟随 Codex', note: '按 config.toml' },
  { id: 'low', label: '低', note: '最快最省' },
  { id: 'medium', label: '中', note: '均衡' },
  { id: 'high', label: '高', note: '深入但更耗' }
]

function tuningSummaryText(tuning: AiTuning): string {
  const contextLabel = { eco: '省额度', standard: '标准', full: '完整' }[tuning.context]
  const contextChars = formatContextBudgetChars(AI_CONTEXT_BUDGETS[tuning.context])
  const tierLabel = { standard: '标准（已关闭 Fast）', fast: 'Fast 快速', auto: '跟随 Codex' }[
    tuning.serviceTier
  ]
  const effortLabel = { auto: '跟随 Codex', low: '低', medium: '中', high: '高' }[tuning.effort]
  return `上下文 ${contextLabel} ${contextChars} · 档位 ${tierLabel} · 推理强度 ${effortLabel}`
}

type PaperContext = { pages: string[]; mineruMarkdown?: string; source: 'pdf' | 'mineru' | 'article' }

type ContextState = {
  status: 'idle' | 'loading' | 'ready' | 'failed'
  count: number
  source?: 'pdf' | 'mineru' | 'article'
}

type TurnState = {
  assistantId: string
  llmMessages: LlmMessage[]
  round: number
  agent: boolean
  runtime: 'builtin' | ExternalAgentRuntimeId
  usedSkill?: string
  /** 本轮使用的上下文级别（保存到助手消息，用于下一轮追问延续与展示）。 */
  contextLevel?: 'none' | 'brief' | 'full'
  /** Codex 线程键（仅 runtime=codex 且非重新生成时提供）：相同键复用线程，只发 deltaPrompt。 */
  threadKey?: string
  /** 复用线程时的增量内容（新一轮提问 + 本轮可变上下文）。 */
  deltaPrompt?: string
}

type ApprovalState = {
  assistantId: string
  traceId: string
  call: AgentToolCall
} & (
  | { mode: 'builtin'; rawContent: string; turn: TurnState }
  | { mode: 'external'; requestId: string; callId: string }
)

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

function looksChinese(text: string): boolean {
  const cjk = (text.match(/[\u3400-\u9fff]/g) || []).length
  const latin = (text.match(/[A-Za-z]/g) || []).length
  return cjk > 0 && cjk >= latin * 0.25
}

function readAgentMode(): boolean {
  try {
    return window.localStorage.getItem(AGENT_MODE_KEY) === '1'
  } catch {
    return false
  }
}

function writeAgentMode(value: boolean): void {
  try {
    window.localStorage.setItem(AGENT_MODE_KEY, value ? '1' : '0')
  } catch {
    // 忽略
  }
}

/** 图表自动截页开关（默认关；只有显式写入 '1' 才开启）。 */
function readFigureAutoCapture(): boolean {
  try {
    return window.localStorage.getItem(FIGURE_AUTO_CAPTURE_KEY) === '1'
  } catch {
    return false
  }
}

function writeFigureAutoCapture(value: boolean): void {
  try {
    window.localStorage.setItem(FIGURE_AUTO_CAPTURE_KEY, value ? '1' : '0')
  } catch {
    // 忽略
  }
}

function citedPage(content: string): number | null {
  const match = /\[p\.(\d+)/i.exec(content || '')
  if (!match) return null
  const page = Number(match[1])
  return Number.isFinite(page) && page >= 1 ? Math.floor(page) : null
}

function formatUsageTitle(usage?: ExternalAgentUsage): string {
  if (!usage) return ''
  const lines = [
    `输入：${formatTokenCount(usage.inputTokens ?? 0)} tokens${
      usage.cachedInputTokens ? `（缓存命中 ${formatTokenCount(usage.cachedInputTokens)}）` : ''
    }`,
    `输出：${formatTokenCount(usage.outputTokens ?? 0)} tokens${
      usage.reasoningOutputTokens ? `（其中推理 ${formatTokenCount(usage.reasoningOutputTokens)}）` : ''
    }`
  ]
  const total = usage.totalTokens ?? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
  if (total > 0) lines.push(`合计：${formatTokenCount(total)} tokens`)
  return lines.join('\n')
}

function formatUsageText(usage?: ExternalAgentUsage): string {
  if (!usage) return ''
  const input = usage.inputTokens ?? 0
  const output = usage.outputTokens ?? 0
  const total = usage.totalTokens ?? input + output
  const parts = [`输入 ${formatTokenCount(input)}`, `输出 ${formatTokenCount(output)}`]
  if (total > 0) parts.push(`共 ${formatTokenCount(total)}`)
  return `Tokens：${parts.join(' · ')}`
}

/** 在现有回答上追加一个新的候选版本（保留旧版本，可左右切换）。 */
function withNewAnswerVersion(message: AiChatItem, prompt: string): AiChatItem {
  const versions: AiMessageVersion[] = Array.isArray(message.versions) ? [...message.versions] : []
  if (versions.length === 0 && (message.content.trim() || message.error)) {
    versions.push({
      id: `${message.id}-v0`,
      content: message.content,
      createdAt: message.createdAt,
      prompt,
      ...(message.error ? { error: message.error } : {}),
      ...(message.aborted ? { aborted: true } : {}),
      ...(message.usage ? { usage: message.usage } : {}),
      ...(message.skill ? { skill: message.skill } : {})
    })
  }
  versions.push({
    id: `${message.id}-v${versions.length}-${Date.now().toString(36)}`,
    content: '',
    createdAt: Date.now(),
    prompt
  })
  const next: AiChatItem = {
    ...message,
    content: '',
    tools: [],
    versions,
    versionIndex: versions.length - 1
  }
  delete next.error
  delete next.aborted
  delete next.usage
  return next
}

function buildExternalPrompt(systemPrompt: string, messages: LlmMessage[]): string {
  const lines = [systemPrompt, '', '【对话记录】']
  for (const message of messages) {
    if (message.role === 'system') continue
    lines.push(`${message.role === 'user' ? '用户' : '助手'}：${chatMessageText(message.content)}`)
  }
  lines.push('', '请回答最后一条用户消息。')
  return lines.join('\n')
}

const RUNTIME_LABEL: Record<'builtin' | ExternalAgentRuntimeId, string> = {
  builtin: '内置模型',
  codex: 'Codex CLI',
  claude: 'Claude Code',
  gemini: 'Gemini CLI'
}

function formatConversationTime(timestamp: number): string {
  const date = new Date(timestamp)
  const now = new Date()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  if (date.toDateString() === now.toDateString()) return `今天 ${hh}:${mm}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${hh}:${mm}`
  if (date.getFullYear() === now.getFullYear()) return `${date.getMonth() + 1}月${date.getDate()}日`
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
}

function windowLabel(minutes: number): string {
  if (minutes >= 10080) return '周'
  if (minutes >= 1440) return `${Math.round(minutes / 1440)}天`
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60}h`
  return `${Math.round(minutes)}m`
}

function formatResetsAt(resetsAt?: number): string {
  if (!resetsAt) return ''
  const date = new Date(resetsAt)
  const now = new Date()
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const dayLabel =
    date.toDateString() === now.toDateString()
      ? '今天'
      : `${date.getMonth() + 1}月${date.getDate()}日`
  return `${dayLabel} ${hh}:${mm}`
}

function quotaWindowText(window: RuntimeQuotaWindow): string {
  const remaining = Math.max(0, Math.round(100 - window.usedPercent))
  return `${windowLabel(window.windowMinutes)} 剩 ${remaining}%`
}

export default function AiAssistantPanel({
  paper,
  docKey,
  currentPage = 1,
  getPageTexts,
  getPdfBytes,
  tabs = [],
  activeTabKey,
  loadPaperPages,
  selectionText = '',
  onClearSelection,
  onJumpToPage,
  onOpenSettings,
  prefillRequest,
  workspaceMode = false,
  libraryItems = [],
  onOpenInBrowser,
  onSaveAnnotation,
  onImportLiterature
}: AiAssistantPanelProps) {
  const noteDocKey = docKey || paper.recordId
  /** 对话历史作用域：工作区模式全局共用，阅读器内按文献独立。 */
  const scope = workspaceMode ? 'workspace' : paper.recordId
  const [config, setConfig] = useState(() => readAiChatConfig())
  const [runtime, setRuntime] = useState<'builtin' | ExternalAgentRuntimeId>(() =>
    readAgentRuntime()
  )
  const [cliRuntimes, setCliRuntimes] = useState<ExternalAgentRuntimeInfo[]>([])
  /** 已找到 CLI 但当前环境不允许启动的运行时（与「没安装」区分显示）。 */
  const [cliBlocked, setCliBlocked] = useState<ExternalAgentRuntimeInfo[]>([])
  const [convId, setConvId] = useState<string | null>(() => getActiveConversationId(scope))
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyItems, setHistoryItems] = useState<AiConversationSummary[]>([])
  const [historyQuery, setHistoryQuery] = useState('')
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const historyRef = useRef<HTMLDivElement | null>(null)
  const [quota, setQuota] = useState<RuntimeQuotaInfo | null>(null)
  const [agentModel, setAgentModel] = useState(() => readAgentModel())
  const [modelOptions, setModelOptions] = useState<RuntimeModelOption[]>([])
  const [defaultModel, setDefaultModel] = useState('')
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  const modelMenuRef = useRef<HTMLSpanElement | null>(null)
  /** 额度调节（推理强度 / 服务档位 / 上下文档位）：默认值即省额度配置，随后从主进程读取已保存值。 */
  const [tuning, setTuning] = useState<AiTuning>(() => ({ ...AI_TUNING_DEFAULTS }))
  const tuningRef = useRef(tuning)
  tuningRef.current = tuning
  const [tuningMenuOpen, setTuningMenuOpen] = useState(false)
  const tuningMenuRef = useRef<HTMLSpanElement | null>(null)
  /** 图表自动截页开关：默认关（命中图表意图只做图表标题/上下文文字解读），开启后才自动截取整页 JPEG。 */
  const [figureAuto, setFigureAuto] = useState(() => readFigureAutoCapture())
  const figureAutoRef = useRef(figureAuto)
  figureAutoRef.current = figureAuto
  const [messages, setMessages] = useState<AiChatItem[]>(() => {
    const activeId = getActiveConversationId(scope)
    return activeId ? loadConversationById(scope, activeId) : []
  })
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  /** 已创建占位消息、正在准备上下文/等待响应（尚未进入流式阶段）的消息 id。 */
  const [pendingMsgId, setPendingMsgId] = useState<string | null>(null)
  /** 当前等待 AI 响应的秒数（用于明确告知用户正在等待而不是卡死）。 */
  const [waitSeconds, setWaitSeconds] = useState(0)
  /** 划词 / 截图问 AI：正在跟进的助手消息（用于把流式状态回传原地浮框）。 */
  const [quickAskTrack, setQuickAskTrack] = useState<{
    requestId: number
    scope: string
    messageId: string
  } | null>(null)
  const quickAskInFlightRef = useRef(false)
  const [activeMsgId, setActiveMsgId] = useState<string | null>(null)
  const [ctxState, setCtxState] = useState<ContextState>({ status: 'idle', count: 0 })
  const [agentOn, setAgentOn] = useState(() => readAgentMode())
  const [activeSkill, setActiveSkill] = useState<AiSkill | null>(null)
  const [extras, setExtras] = useState<AiExtraContext[]>([])
  const [extraBusy, setExtraBusy] = useState('')
  const [paperMenuOpen, setPaperMenuOpen] = useState(false)
  const [quickMenuOpen, setQuickMenuOpen] = useState(false)
  const [promptEditorOpen, setPromptEditorOpen] = useState(false)
  const [promptDraft, setPromptDraft] = useState(() => readCustomPrompt())
  const [attachedImages, setAttachedImages] = useState<Array<{ id: string; name: string; dataUrl: string }>>([])
  const [approval, setApproval] = useState<ApprovalState | null>(null)
  const [notice, setNotice] = useState('')
  /** 在 AI 回答中选中文字后浮出的「加入对话」按钮位置与内容。 */
  const [messageSelection, setMessageSelection] = useState<{
    text: string
    left: number
    top: number
  } | null>(null)
  const attachmentInputRef = useRef<HTMLInputElement | null>(null)
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const imagesRef = useRef(attachedImages)
  imagesRef.current = attachedImages

  const messagesRef = useRef(messages)
  messagesRef.current = messages
  const paperRef = useRef(paper)
  paperRef.current = paper
  const pageRef = useRef(currentPage)
  pageRef.current = currentPage
  const extrasRef = useRef(extras)
  extrasRef.current = extras
  const skillRef = useRef(activeSkill)
  skillRef.current = activeSkill
  const agentOnRef = useRef(agentOn)
  agentOnRef.current = agentOn
  const runtimeRef = useRef(runtime)
  runtimeRef.current = runtime
  const docKeyRef = useRef(noteDocKey)
  docKeyRef.current = noteDocKey
  const scopeRef = useRef(scope)
  scopeRef.current = scope
  const convIdRef = useRef<string | null>(convId)
  convIdRef.current = convId
  /** 上一轮实际使用的上下文级别：追问时延续，避免「为什么？」这类追问被当成通用问答。 */
  const lastLevelRef = useRef<ContextPlan['level'] | null>(
    (() => {
      const activeId = getActiveConversationId(scope)
      const stored = activeId ? loadConversationById(scope, activeId) : []
      for (let index = stored.length - 1; index >= 0; index -= 1) {
        const level = stored[index]?.contextLevel
        if (level === 'none' || level === 'brief' || level === 'full') return level
      }
      return null
    })()
  )

  const contextRef = useRef<PaperContext | null>(null)
  const contextPromiseRef = useRef<Promise<PaperContext | null> | null>(null)
  const paperKeyRef = useRef(paper.recordId)
  paperKeyRef.current = paper.recordId
  const libraryItemsRef = useRef<AgentLibraryItem[]>(libraryItems)
  libraryItemsRef.current = libraryItems
  const requestIdRef = useRef<string | null>(null)
  const streamMsgIdRef = useRef<string | null>(null)
  const streamContentRef = useRef('')
  const turnRef = useRef<TurnState | null>(null)
  const approvalRef = useRef<ApprovalState | null>(null)
  approvalRef.current = approval
  const scrollRef = useRef<HTMLDivElement>(null)
  const quickStripRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const noticeTimerRef = useRef<number | null>(null)

  const configured = Boolean(config)
  const ready = configured || runtime !== 'builtin'

  const showNotice = useCallback((text: string) => {
    setNotice(text)
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = window.setTimeout(() => setNotice(''), 2600)
  }, [])

  /** 把消息写入当前对话（必要时新建对话并切换 convId），并刷新历史列表。 */
  const persistMessages = useCallback((next: AiChatItem[]) => {
    const currentScope = scopeRef.current
    if (!currentScope || next.length === 0) return
    const savedId = saveConversationById(currentScope, convIdRef.current, next)
    if (!savedId) return
    if (savedId !== convIdRef.current) {
      convIdRef.current = savedId
      setConvId(savedId)
    }
    setHistoryItems(listConversations(currentScope))
  }, [])

  const updateMessage = useCallback(
    (id: string, updater: (message: AiChatItem) => AiChatItem) => {
      const next = messagesRef.current.map((message) => {
        if (message.id !== id) return message
        const updated = updater(message)
        // 多版本回答：当前展示字段始终与激活版本保持同步
        if (
          updated.role === 'assistant' &&
          Array.isArray(updated.versions) &&
          updated.versions.length > 0
        ) {
          const rawIndex =
            typeof updated.versionIndex === 'number' ? updated.versionIndex : updated.versions.length - 1
          const index = Math.min(updated.versions.length - 1, Math.max(0, rawIndex))
          const target = updated.versions[index]
          const version: AiMessageVersion = {
            id: target.id,
            content: updated.content,
            createdAt: target.createdAt,
            ...(target.prompt ? { prompt: target.prompt } : {}),
            ...(updated.error ? { error: updated.error } : {}),
            ...(updated.aborted ? { aborted: true } : {}),
            ...(updated.usage ? { usage: updated.usage } : {}),
            ...(updated.skill ? { skill: updated.skill } : {})
          }
          return {
            ...updated,
            versions: updated.versions.map((item, itemIndex) =>
              itemIndex === index ? version : item
            ),
            versionIndex: index
          }
        }
        return updated
      })
      messagesRef.current = next
      setMessages(next)
      persistMessages(next)
    },
    [persistMessages]
  )

  const updateToolTrace = useCallback(
    (messageId: string, traceId: string, patch: Partial<AiToolTrace>) => {
      updateMessage(messageId, (message) => ({
        ...message,
        tools: (message.tools || []).map((trace) =>
          trace.id === traceId ? { ...trace, ...patch } : trace
        )
      }))
    },
    [updateMessage]
  )

  // 切换文献 / 重进面板时载入当前作用域的激活对话与全文缓存
  useEffect(() => {
    setConfig(readAiChatConfig())
    setRuntime(readAgentRuntime())
    setAgentModel(readAgentModel())
    const activeId = getActiveConversationId(scope)
    const stored = activeId ? loadConversationById(scope, activeId) : []
    convIdRef.current = activeId
    setConvId(activeId)
    messagesRef.current = stored
    setMessages(stored)
    lastLevelRef.current = (() => {
      for (let index = stored.length - 1; index >= 0; index -= 1) {
        const level = stored[index]?.contextLevel
        if (level === 'none' || level === 'brief' || level === 'full') return level
      }
      return null
    })()
    setInput('')
    setActiveSkill(null)
    setExtras([])
    setApproval(null)
    setAgentOn(readAgentMode())
    setHistoryOpen(false)
    setHistoryQuery('')
    setRenamingId(null)
    setEditingId(null)
    setEditDraft('')
    setModelMenuOpen(false)
    setTuningMenuOpen(false)
    contextRef.current = null
    contextPromiseRef.current = null
    setCtxState({ status: 'idle', count: 0 })
    requestIdRef.current = null
    streamMsgIdRef.current = null
    streamContentRef.current = ''
    turnRef.current = null
    setStreaming(false)
    setActiveMsgId(null)
  }, [scope])

  // 设置页保存 AI 配置后立即同步；面板常驻右侧栏时也能从「未配置」切到可用状态
  useEffect(() => {
    const refresh = () => {
      setConfig(readAiChatConfig())
      setRuntime(readAgentRuntime())
      setAgentModel(readAgentModel())
    }
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, refresh)
    window.addEventListener('focus', refresh)
    window.addEventListener('storage', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener(AI_CONFIG_CHANGED_EVENT, refresh)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('storage', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  // 历史对话弹层打开时刷新列表
  useEffect(() => {
    if (!historyOpen) return
    setHistoryItems(listConversations(scope))
  }, [historyOpen, scope, convId, messages])

  // 点击历史弹层 / 模型菜单 / 额度调节菜单外部时关闭
  useEffect(() => {
    if (!historyOpen && !modelMenuOpen && !tuningMenuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null
      if (historyOpen && historyRef.current && target && !historyRef.current.contains(target)) {
        setHistoryOpen(false)
      }
      if (modelMenuOpen && modelMenuRef.current && target && !modelMenuRef.current.contains(target)) {
        setModelMenuOpen(false)
      }
      if (
        tuningMenuOpen &&
        tuningMenuRef.current &&
        target &&
        !tuningMenuRef.current.contains(target)
      ) {
        setTuningMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [historyOpen, modelMenuOpen, tuningMenuOpen])

  // 读取主进程保存的额度调节（所有 Codex CLI 调用共用同一份），并在窗口重新聚焦时同步
  useEffect(() => {
    let cancelled = false
    const load = () => {
      const getter = window.api?.aiTuningGet
      if (typeof getter !== 'function') return
      void getter()
        .then((value) => {
          if (!cancelled && value) setTuning(value)
        })
        .catch(() => {
          // 读取失败时保持当前值（默认即省额度配置）
        })
    }
    load()
    window.addEventListener('focus', load)
    window.addEventListener('citeweave:ai-tuning-changed', load)
    return () => {
      cancelled = true
      window.removeEventListener('focus', load)
      window.removeEventListener('citeweave:ai-tuning-changed', load)
    }
  }, [])

  /** 更新图表自动截页开关：写入本地存储并给出提示（默认关闭，避免每次图表提问都附带整页截图消耗额度）。 */
  const updateFigureAuto = useCallback(
    (value: boolean) => {
      setFigureAuto(value)
      figureAutoRef.current = value
      writeFigureAutoCapture(value)
      showNotice(
        value
          ? '已开启图表自动截页：命中图表意图会自动附带整页截图（更耗额度）'
          : '已关闭图表自动截页：图表问题只用标题与上下文文字解读'
      )
    },
    [showNotice]
  )

  /** 更新额度调节：先本地生效（当前面板立即使用），同时写入主进程供后续所有调用使用。 */
  const updateTuning = useCallback((patch: Partial<AiTuning>) => {
    setTuning((current) => ({ ...current, ...patch }))
    const setter = window.api?.aiTuningSet
    if (typeof setter !== 'function') return
    void setter(patch)
      .then((saved) => {
        if (saved) setTuning(saved)
        // 通知其它已挂载的面板（工作区 / 阅读器）同步刷新
        window.dispatchEvent(new CustomEvent('citeweave:ai-tuning-changed'))
      })
      .catch(() => {
        // 写入失败时界面保留本次选择，下次打开面板会回到已保存值
      })
  }, [])

  // 工作区切换选中文献时，丢弃上一篇的全文缓存，重新读取当前选中文献
  useEffect(() => {
    contextRef.current = null
    contextPromiseRef.current = null
    setCtxState({ status: 'idle', count: 0 })
  }, [paper.recordId])

  // 读取本机 CLI 运行时的可选模型与默认模型
  useEffect(() => {
    if (runtime === 'builtin') {
      setModelOptions([])
      setDefaultModel('')
      return
    }
    if (typeof window.api?.aiRuntimeModels !== 'function') return
    let cancelled = false
    void window.api
      .aiRuntimeModels(runtime)
      .then((info) => {
        if (cancelled) return
        setDefaultModel(info?.defaultModel || '')
        setModelOptions(Array.isArray(info?.models) ? info.models : [])
      })
      .catch(() => {
        if (!cancelled) setModelOptions([])
      })
    return () => {
      cancelled = true
    }
  }, [runtime])

  // 预热 Codex app-server 与空闲线程：首次发送无需等待 CLI 冷启动；Agent 开启时顺带注册工具
  useEffect(() => {
    if (ready && runtime === 'codex') {
      void window.api?.aiRuntimePrewarm?.(
        'codex',
        agentOn ? buildExternalToolSpecs() : undefined
      )
    }
  }, [ready, runtime, agentOn])

  // Codex 额度：进入面板、回答结束后、窗口重新聚焦时主动读取，并接收主进程推送的实时更新
  useEffect(() => {
    if (runtime !== 'codex') {
      setQuota(null)
      return
    }
    const quotaApi = window.api.aiRuntimeQuota
    if (typeof quotaApi !== 'function') return
    let cancelled = false
    const apply = (info: RuntimeQuotaInfo | null) => {
      if (!cancelled && info && info.runtime === 'codex') setQuota(info)
    }
    const load = () => {
      void quotaApi('codex')
        .then((info) => apply(info))
        .catch(() => {
          // 读取失败保留上一次额度
        })
    }
    load()
    const unsubscribe = window.api.onAiRuntimeQuotaUpdated?.((info) => apply(info))
    const timer = window.setInterval(load, 15000)
    window.addEventListener('focus', load)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener('focus', load)
      unsubscribe?.()
    }
  }, [runtime, streaming])

  // 接口未配置好时检测本机 CLI（Codex / Claude Code），在空态提供一键切换
  useEffect(() => {
    if (ready) {
      setCliRuntimes([])
      return
    }
    if (typeof window.api?.aiRuntimeDetect !== 'function') return
    let cancelled = false
    void window.api
      .aiRuntimeDetect()
      .then((list) => {
        if (cancelled) return
        const items = Array.isArray(list) ? list : []
        setCliRuntimes(items.filter((item) => item?.available))
        setCliBlocked(items.filter((item) => !item?.available && item?.state === 'blocked'))
      })
      .catch(() => {
        if (!cancelled) {
          setCliRuntimes([])
          setCliBlocked([])
        }
      })
    return () => {
      cancelled = true
    }
  }, [ready, runtime])
  // 笔记栏「AI 整理」等入口：预填提示词并开启 Agent 模式
  useEffect(() => {
    if (!prefillRequest?.text) return
    setInput(prefillRequest.text)
    if (prefillRequest.enableAgent) {
      setAgentOn(true)
      writeAgentMode(true)
    }
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }, [prefillRequest?.id, prefillRequest?.text, prefillRequest?.enableAgent])

  const loadPaperContext = useCallback((): Promise<PaperContext | null> => {
    if (contextRef.current) return Promise.resolve(contextRef.current)
    if (contextPromiseRef.current) return contextPromiseRef.current
    const key = paperKeyRef.current
    const promise = (async (): Promise<PaperContext | null> => {
      const mineruConfig: MineruConfig = readMineruConfig()
      if (
        mineruConfig.enabled &&
        typeof window.api?.mineruParse === 'function' &&
        typeof getPdfBytes === 'function' &&
        workspaceMode === false
      ) {
        try {
          setCtxState({ status: 'loading', count: 0, source: 'mineru' })
          const bytes = await getPdfBytes()
          const result = await window.api.mineruParse({
            bytes,
            fileName: paperRef.current.title || 'paper.pdf',
            config: mineruConfig
          })
          if (
            result?.ok &&
            (result.markdown || (result.pages && result.pages.some((page) => page.trim())))
          ) {
            const pages = Array.isArray(result.pages)
              ? result.pages.map((page) => String(page || ''))
              : []
            const context: PaperContext = {
              pages,
              ...(result.markdown ? { mineruMarkdown: result.markdown } : {}),
              source: 'mineru'
            }
            if (paperKeyRef.current !== key) return context
            contextRef.current = context
            setCtxState({
              status: 'ready',
              count: pages.filter((page) => page.trim()).length || 1,
              source: 'mineru'
            })
            return context
          }
          console.warn('[CiteWeave AI] MinerU 解析失败，回退到普通文本提取', result?.error)
        } catch (error) {
          console.warn('[CiteWeave AI] MinerU 解析异常，回退到普通文本提取', error)
        }
      }
      const raw = await getPageTexts()
      const pages = Array.isArray(raw)
        ? raw.map((text) => (typeof text === 'string' ? text : ''))
        : []
      const isArticleContext = paperRef.current.kind === 'article'
      const context: PaperContext = { pages, source: isArticleContext ? 'article' : 'pdf' }
      if (paperKeyRef.current !== key) return context
      contextRef.current = context
      const hasText = pages.some((text) => text.trim())
      if (hasText) {
        setCtxState(
          isArticleContext
            ? {
                status: 'ready',
                count: pages.join('').replace(/\s+/g, '').length,
                source: 'article'
              }
            : { status: 'ready', count: pages.length, source: 'pdf' }
        )
      } else {
        setCtxState({ status: 'idle', count: 0 })
      }
      return context
    })()
      .catch((error) => {
        console.warn('[CiteWeave AI] 读取 PDF 全文失败', error)
        if (paperKeyRef.current === key) setCtxState({ status: 'failed', count: 0 })
        return null
      })
      .finally(() => {
        contextPromiseRef.current = null
      })
    contextPromiseRef.current = promise
    return promise
  }, [getPageTexts, getPdfBytes, workspaceMode])

  // 配置可用时提前读取全文，首次提问无需等待
  useEffect(() => {
    if (ready) void loadPaperContext()
  }, [ready, loadPaperContext])

  const setStreamForMessage = useCallback(
    (assistantId: string, llmMessages: LlmMessage[], turn: TurnState) => {
      const requestId = makeId('req')
      requestIdRef.current = requestId
      streamMsgIdRef.current = assistantId
      streamContentRef.current = ''
      turnRef.current = turn
      setActiveMsgId(assistantId)
      setStreaming(true)
      setPendingMsgId(null)
      if (turn.runtime === 'builtin') {
        const cfg = readAiChatConfig()
        if (!cfg) {
          requestIdRef.current = null
          streamMsgIdRef.current = null
          turnRef.current = null
          setActiveMsgId(null)
          setStreaming(false)
          updateMessage(assistantId, (message) => ({
            ...message,
            error: '尚未配置 AI 接口，请先在「设置 → AI 识别」填写。'
          }))
          return
        }
        void window.api
          .aiChatStart({
            requestId,
            config: cfg,
            messages: llmMessages,
            temperature: 0.3,
            maxTokens: 2048
          })
          .then((result) => {
            if (!result?.started && requestIdRef.current === requestId) {
              requestIdRef.current = null
              turnRef.current = null
              setActiveMsgId(null)
              setStreaming(false)
              updateMessage(assistantId, (message) => ({
                ...message,
                content: streamContentRef.current,
                error: 'AI 服务未能启动，请重试。'
              }))
            }
          })
          .catch((error) => {
            if (requestIdRef.current !== requestId) return
            requestIdRef.current = null
            turnRef.current = null
            setActiveMsgId(null)
            setStreaming(false)
            updateMessage(assistantId, (message) => ({
              ...message,
              content: streamContentRef.current,
              error: error instanceof Error ? error.message : String(error)
            }))
          })
      } else {
        if (typeof window.api?.aiExternalStart !== 'function') {
          requestIdRef.current = null
          streamMsgIdRef.current = null
          turnRef.current = null
          setActiveMsgId(null)
          setStreaming(false)
          updateMessage(assistantId, (message) => ({
            ...message,
            error: '当前环境未提供外部 Agent 桥接接口。'
          }))
          return
        }
        const systemText = typeof llmMessages[0]?.content === 'string' ? llmMessages[0].content : ''
        const promptBody = buildExternalPrompt(systemText, llmMessages.slice(1))
        const toolSpecs = turn.runtime === 'codex' && turn.agent ? buildExternalToolSpecs() : undefined
        void window.api
          .aiExternalStart({
            requestId,
            runtime: turn.runtime,
            ...(readAgentModel() ? { model: readAgentModel() } : {}),
            prompt: promptBody,
            ...(turn.threadKey ? { threadKey: turn.threadKey } : {}),
            ...(turn.deltaPrompt ? { deltaPrompt: turn.deltaPrompt } : {}),
            ...(toolSpecs && toolSpecs.length > 0 ? { toolSpecs } : {})
          })
          .then((result) => {
            if (!result?.started && requestIdRef.current === requestId) {
              requestIdRef.current = null
              turnRef.current = null
              setActiveMsgId(null)
              setStreaming(false)
              updateMessage(assistantId, (message) => ({
                ...message,
                content: streamContentRef.current,
                error: `${RUNTIME_LABEL[turn.runtime]} 未能启动，请检查 CLI 是否已安装并登录。`
              }))
            }
          })
          .catch((error) => {
            if (requestIdRef.current !== requestId) return
            requestIdRef.current = null
            turnRef.current = null
            setActiveMsgId(null)
            setStreaming(false)
            updateMessage(assistantId, (message) => ({
              ...message,
              content: streamContentRef.current,
              error: error instanceof Error ? error.message : String(error)
            }))
          })
      }
    },
    [updateMessage]
  )

  const buildToolContext = useCallback((): AgentToolContext => {
    return {
      docKey: docKeyRef.current,
      currentPage: pageRef.current || 1,
      currentTitle: paperRef.current.title,
      getPages: async () => {
        const context = await loadPaperContext()
        return context?.pages ?? []
      },
      extras: extrasRef.current,
      library: libraryItemsRef.current,
      searchLiterature: async (
        query: string,
        limit?: number,
        options?: { topJournals?: boolean; topField?: string }
      ): Promise<AiLiteratureCandidate[]> => {
        if (typeof window.api?.aiSearchLiterature !== 'function') return []
        const result = await window.api.aiSearchLiterature(
          query,
          limit ?? 6,
          options?.topJournals,
          options?.topField
        )
        return result?.ok && Array.isArray(result.results) ? result.results : []
      },
      writeNote: (input) => {
        const note = makeReaderNote({
          page: input.page,
          quote: input.quote,
          text: input.text,
          source: 'ai',
          parentId: input.parentId ?? null
        })
        appendReaderNote(docKeyRef.current, note)
        return note
      }
    }
  }, [loadPaperContext])

  const startNextRound = useCallback(
    (turn: TurnState, llmMessages: LlmMessage[]) => {
      const assistantId = makeId('a')
      const placeholder: AiChatItem = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        ...(turn.usedSkill ? { skill: turn.usedSkill } : {})
      }
      const nextMessages = [...messagesRef.current, placeholder]
      messagesRef.current = nextMessages
      setMessages(nextMessages)
      const nextTurn: TurnState = { ...turn, assistantId, llmMessages }
      setStreamForMessage(assistantId, llmMessages, nextTurn)
    },
    [setStreamForMessage]
  )

  const continueWithObservation = useCallback(
    (turn: TurnState, rawContent: string, observation: string, call: AgentToolCall) => {
      if (turn.round + 1 >= AGENT_MAX_ROUNDS) {
        updateMessage(turn.assistantId, (message) => ({
          ...message,
          content: message.content || '',
          error: `已达到工具调用上限（${AGENT_MAX_ROUNDS} 轮），请缩小问题范围后重试。`
        }))
        requestIdRef.current = null
        streamMsgIdRef.current = null
        streamContentRef.current = ''
        turnRef.current = null
        setActiveMsgId(null)
        setStreaming(false)
        return
      }
      const nextLlm: LlmMessage[] = [
        ...turn.llmMessages,
        { role: 'assistant', content: rawContent },
        { role: 'user', content: `【工具结果：${call.name}】\n${observation}` }
      ]
      const nextTurn: TurnState = { ...turn, round: turn.round + 1, llmMessages: nextLlm }
      startNextRound(nextTurn, nextLlm)
    },
    [startNextRound, updateMessage]
  )

  // 流式事件统一处理
  const handleStreamEvent = useCallback(
    (event: {
      requestId: string
      type: string
      delta?: string
      content?: string
      message?: string
      aborted?: boolean
      usage?: ExternalAgentUsage
      callId?: string
      tool?: string
      arguments?: Record<string, unknown>
    }) => {
      const currentRequest = requestIdRef.current
      if (!currentRequest || event.requestId !== currentRequest) return
      const msgId = streamMsgIdRef.current
      if (!msgId) return
      if (event.type === 'tool-call') {
        // Codex 原生工具调用：渲染端执行后把观察结果回传给 app-server
        const callId = event.callId || ''
        const toolName = event.tool || ''
        if (!callId || !toolName) return
        const call: AgentToolCall = { name: toolName, arguments: event.arguments || {} }
        const write = isWriteTool(toolName)
        // 工具调用前的过渡文字不保留，最终回答由后续 agentMessage 提供
        streamContentRef.current = ''
        const trace: AiToolTrace = {
          id: callId,
          name: toolName,
          arguments: call.arguments,
          status: write ? 'awaiting-approval' : 'running'
        }
        updateMessage(msgId, (message) => ({
          ...message,
          content: '',
          tools: [...(message.tools || []), trace]
        }))
        if (write) {
          setApproval({
            mode: 'external',
            assistantId: msgId,
            traceId: callId,
            call,
            requestId: event.requestId,
            callId
          })
          return
        }
        void executeAgentTool(call, buildToolContext()).then((result) => {
          const ok =
            Boolean(result.noteId) ||
            Boolean(result.undoSnapshot) ||
            Boolean(result.templateProposal) ||
            !result.observation.startsWith('错误')
          updateToolTrace(msgId, callId, {
            status: ok ? 'done' : 'error',
            result: result.observation,
            ...(result.noteId ? { noteId: result.noteId } : {}),
            ...(result.undoSnapshot ? { undoSnapshot: result.undoSnapshot } : {}),
            ...(result.templateProposal ? { templateProposal: result.templateProposal } : {}),
            ...(result.literature ? { literature: result.literature } : {})
          })
          void window.api?.aiExternalToolResult?.({
            requestId: event.requestId,
            callId,
            ok,
            text: result.observation
          })
        })
        return
      }
      if (event.type === 'delta') {
        streamContentRef.current += event.delta || ''
        const content = streamContentRef.current
        const next = messagesRef.current.map((message) => {
          if (message.id !== msgId) return message
          if (Array.isArray(message.versions) && message.versions.length > 0) {
            const rawIndex =
              typeof message.versionIndex === 'number'
                ? message.versionIndex
                : message.versions.length - 1
            const index = Math.min(message.versions.length - 1, Math.max(0, rawIndex))
            return {
              ...message,
              content,
              versions: message.versions.map((version, itemIndex) =>
                itemIndex === index ? { ...version, content } : version
              )
            }
          }
          return { ...message, content }
        })
        messagesRef.current = next
        setMessages(next)
        return
      }
      const turn = turnRef.current
      if (event.type === 'done') {
        const rawContent = event.content || streamContentRef.current
        requestIdRef.current = null
        streamMsgIdRef.current = null
        streamContentRef.current = ''
        setActiveMsgId(null)
        if (event.aborted) {
          updateMessage(msgId, (message) => ({
            ...message,
            content: rawContent,
            aborted: true,
            ...(message.tools && message.tools.length > 0
              ? {
                  tools: message.tools.map((trace) =>
                    trace.status === 'awaiting-approval'
                      ? { ...trace, status: 'denied' as const, result: '已停止生成' }
                      : trace.status === 'running'
                        ? { ...trace, status: 'error' as const, result: '已停止生成' }
                        : trace
                  )
                }
              : {}),
            ...(event.usage ? { usage: event.usage } : {})
          }))
          turnRef.current = null
          setStreaming(false)
          return
        }
        // 内置模型、Claude 与 Gemini（无原生工具协议）走 <tool_call> XML 循环；Codex 使用原生 dynamicTools
        if (
          turn &&
          turn.agent &&
          (turn.runtime === 'builtin' || turn.runtime === 'claude' || turn.runtime === 'gemini')
        ) {
          const parsed = parseAgentOutput(rawContent)
          const parsedCall = parsed.call
          if (parsedCall) {
            const write = isWriteTool(parsedCall.name)
            const trace: AiToolTrace = {
              id: makeId('tool'),
              name: parsedCall.name,
              arguments: parsedCall.arguments,
              status: write ? 'awaiting-approval' : 'running'
            }
            updateMessage(msgId, (message) => ({
              ...message,
              content: parsed.text,
              tools: [...(message.tools || []), trace]
            }))
            if (write) {
              turnRef.current = null
              setStreaming(false)
              setApproval({
                mode: 'builtin',
                assistantId: msgId,
                traceId: trace.id,
                call: parsedCall,
                rawContent,
                turn
              })
              return
            }
            void executeAgentTool(parsedCall, buildToolContext()).then((result) => {
              updateToolTrace(msgId, trace.id, {
                status:
                  result.noteId || result.templateProposal || !result.observation.startsWith('错误')
                    ? 'done'
                    : 'error',
                result: result.observation,
                ...(result.noteId ? { noteId: result.noteId } : {}),
                ...(result.undoSnapshot ? { undoSnapshot: result.undoSnapshot } : {}),
                ...(result.templateProposal ? { templateProposal: result.templateProposal } : {}),
            ...(result.literature ? { literature: result.literature } : {})
              })
              continueWithObservation(turn, rawContent, result.observation, parsedCall)
            })
            return
          }
        }
        updateMessage(msgId, (message) => ({
          ...message,
          content: rawContent,
          ...(turn?.contextLevel ? { contextLevel: turn.contextLevel } : {}),
          ...(event.usage ? { usage: event.usage } : {})
        }))
        turnRef.current = null
        setStreaming(false)
        return
      }
      // error
      const partial = streamContentRef.current
      updateMessage(msgId, (message) => ({
        ...message,
        content: partial,
        error: event.message || 'AI 请求失败'
      }))
      requestIdRef.current = null
      streamMsgIdRef.current = null
      streamContentRef.current = ''
      turnRef.current = null
      setActiveMsgId(null)
      setStreaming(false)
    },
    [buildToolContext, continueWithObservation, updateMessage, updateToolTrace]
  )

  const streamEventRef = useRef(handleStreamEvent)
  streamEventRef.current = handleStreamEvent

  // 订阅内置模型与外部 Agent 的流式事件
  useEffect(() => {
    const offChat = window.api?.onAiChatEvent?.((event) => streamEventRef.current(event))
    const offExternal = window.api?.onAiExternalEvent?.((event) => streamEventRef.current(event))
    return () => {
      offChat?.()
      offExternal?.()
      const pendingId = requestIdRef.current
      if (pendingId) {
        void window.api?.aiChatAbort?.(pendingId)
        void window.api?.aiExternalAbort?.(pendingId)
        const msgId = streamMsgIdRef.current
        if (msgId) {
          const next = messagesRef.current.map((message) =>
            message.id === msgId
              ? { ...message, content: streamContentRef.current, aborted: true }
              : message
          )
          messagesRef.current = next
          saveConversationById(scopeRef.current, convIdRef.current, next)
        }
        requestIdRef.current = null
        streamMsgIdRef.current = null
        streamContentRef.current = ''
      }
    }
  }, [])

  // 新消息或流式更新时吸底滚动（用户上翻查看历史时不打扰）
  useEffect(() => {
    const element = scrollRef.current
    if (!element || !stickRef.current) return
    element.scrollTop = element.scrollHeight
  }, [messages, activeMsgId])

  // 等待计时：只要处于请求中（准备上下文或等待首个片段）就每秒刷新，便于展示已等待时长
  useEffect(() => {
    if (!streaming && !pendingMsgId) {
      setWaitSeconds(0)
      return
    }
    const startedAt = Date.now()
    setWaitSeconds(0)
    const timer = window.setInterval(() => {
      setWaitSeconds(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [streaming, pendingMsgId])

  const isMessageWaiting = useCallback(
    (message: AiChatItem): boolean =>
      message.role === 'assistant' &&
      !message.content.trim() &&
      !message.error &&
      ((streaming && activeMsgId === message.id) || pendingMsgId === message.id),
    [streaming, activeMsgId, pendingMsgId]
  )

  const generateAnswer = useCallback(
    async (
      text: string,
      assistantId: string,
      baseMessages: AiChatItem[],
      options?: { images?: Array<{ name: string; dataUrl: string }>; freshThread?: boolean }
    ) => {
      const currentRuntime = readAgentRuntime()
      const cfg = readAiChatConfig()
      setRuntime(currentRuntime)
      setConfig(cfg)
      if (currentRuntime === 'builtin' && !cfg) {
        updateMessage(assistantId, (message) => ({
          ...message,
          error: '尚未配置 AI 接口，请先在「设置 → AI 识别」填写。'
        }))
        return
      }
      stickRef.current = true
      setNotice('')
      const useAgent = agentOnRef.current
      const skill = skillRef.current
      const pendingImages = options?.images ?? []
      const paperNow = paperRef.current
      const hasSelectedPaper = Boolean(paperNow.recordId && paperNow.recordId !== 'workspace')
      // 文献库：工作区传入的完整列表优先；阅读器 / 文章编辑页没有传参时读全局快照（默认覆盖整个文献库）
      const library =
        libraryItemsRef.current.length > 0 ? libraryItemsRef.current : getLibrarySnapshot()
      const tuningNow = tuningRef.current
      const contextBudget =
        AI_CONTEXT_BUDGETS[tuningNow.context] ?? AI_CONTEXT_BUDGETS.standard
      const extraContextBudget =
        AI_EXTRA_CONTEXT_BUDGETS[tuningNow.context] ?? AI_EXTRA_CONTEXT_BUDGETS.standard
      const libraryIndexBudget =
        AI_LIBRARY_INDEX_BUDGETS[tuningNow.context] ?? AI_LIBRARY_INDEX_BUDGETS.standard
      const relatedBudget =
        AI_RELATED_LIBRARY_BUDGETS[tuningNow.context] ?? AI_RELATED_LIBRARY_BUDGETS.standard

      // 本轮上下文级别：问候 / 通用问答不附文献正文与文献库索引；通用知识只附摘要；涉及文献/文献库才全量
      const priorMessages = baseMessages.filter(
        (item) => item.content.trim().length > 0 && !item.error
      )
      const hasConversationHistory =
        priorMessages.filter((item) => item.role === 'user').length > 1
      const plan = resolveContextPlan({
        question: text,
        hasPaper: hasSelectedPaper,
        workspaceMode,
        libraryCount: library.length,
        hasHistory: hasConversationHistory,
        lastLevel: lastLevelRef.current,
        ...(paperNow.title ? { paperTitle: paperNow.title } : {}),
        ...(paperNow.abstract ? { paperAbstract: paperNow.abstract } : {})
      })
      lastLevelRef.current = plan.level

      let pages: string[] = []
      let mineruMarkdown: string | undefined
      if (plan.includePaperBody) {
        const contextLoading = loadPaperContext()
        const context = await Promise.race([
          contextLoading,
          new Promise<null>((resolve) => {
            window.setTimeout(() => resolve(null), 25000)
          })
        ])
        if (!context) {
          showNotice('读取论文全文较慢（可能正在进行解析/OCR），本次回答先不等待，可稍后重新提问以获得全文上下文')
        }
        pages = context?.pages ?? []
        mineruMarkdown = context?.mineruMarkdown
      }
      if (plan.level === 'none') {
        showNotice('本轮按通用问答处理，未附带文献正文与文献库内容（省额度）')
      } else if (plan.level === 'brief') {
        showNotice('本轮只附带文献标题与摘要，未附带正文（省额度）')
      }

      // 「找文献」意图：自动检索本地文献库与在线学术数据库，把候选注入系统提示词。
      // 开启 Agent 模式时可直接调用 search_library / search_literature 工具，无需预取。
      let literatureBlock = ''
      let preLiterature: AiLiteratureCandidate[] = []
      const litQuery = extractLiteratureQuery(text)
      const litTopJournals = detectTopJournalIntent(text)
      const litTopField: TopField | null = litTopJournals ? detectTopFieldPhrase(text) : null
      const litScopeLabel = litTopJournals
        ? litTopField
          ? `${TOP_FIELD_LABELS[litTopField]}顶刊/顶会`
          : '顶刊/顶会'
        : ''
      if (litQuery && !useAgent) {
        const localMatches = searchAgentLibrary(library, litQuery, 6)
        const sections: string[] = []
        if (localMatches.length > 0) {
          sections.push(
            `【本地文献库匹配（共 ${localMatches.length} 篇）】\n${formatAgentLibraryMatches(localMatches, 6)}`
          )
        }
        try {
          if (typeof window.api?.aiSearchLiterature === 'function') {
            const online = await window.api.aiSearchLiterature(
              litQuery,
              6,
              litTopJournals,
              litTopField || undefined
            )
            if (online?.ok && Array.isArray(online.results) && online.results.length > 0) {
              const onlineSource = online.source || '公开学术数据库'
              preLiterature = online.results.slice(0, 6)
              sections.push(
                `【在线检索候选（${onlineSource}${online.topJournals || litTopJournals ? `，仅限${litScopeLabel}` : ''}，公开元数据，未加入文献库）】\n${formatLiteratureCandidates(online.results, 6)}`
              )
            }
          }
        } catch (error) {
          console.warn('[CiteWeave AI] 在线文献检索失败', error)
        }
        if (sections.length > 0) {
          literatureBlock = `【本次文献检索结果（检索词：${litQuery}${litTopJournals ? `，仅限${litScopeLabel}` : ''}）】\n${sections.join('\n\n')}`
          showNotice(`已检索文献：${litQuery}`)
        } else {
          literatureBlock = `【本次文献检索结果（检索词：${litQuery}${litTopJournals ? `，仅限${litScopeLabel}` : ''}）】\n本地文献库与在线数据库均未检索到相关文献${litTopJournals ? `（${litScopeLabel}范围内）` : ''}。请如实告知用户未找到，不要编造文献或 DOI；可以建议更换关键词（中文主题可尝试英文关键词）${litTopJournals ? '，或去掉顶刊限制再试' : ''}。`
        }
        // 候选卡片附加到本条回答：每条候选都有真实链接与「导入文献库」按钮；未检索到则清掉旧卡片
        updateMessage(assistantId, (message) => {
          const next = { ...message }
          if (preLiterature.length > 0) next.literature = preLiterature
          else delete next.literature
          return next
        })
      }

      // 「画图/图表理解」意图：提问涉及论文中的图/表时自动触发（无需按钮）。
      // 默认关闭自动截页：只注入自动提取的图表标题/上下文文字（figureBlock），不额外附带整页截图以省额度；
      // 用户在「额度调节 → 图表自动截页」显式开启后，内置模型才会自动截取图表所在页 JPEG 作为图片附件。
      // 外部 CLI 运行时本来就不支持图片，始终只走文字解读。
      let figureBlock = ''
      let autoFigureImages: Array<{ name: string; dataUrl: string }> = []
      let capturedFigurePages: number[] = []
      if (plan.includePaperBody && detectFigureIntent(text)) {
        const targetPages = pickFigurePages(text, pages, pageRef.current || 1)
        const captions = extractFigureCaptions(pages, targetPages)
        if (
          figureAutoRef.current &&
          currentRuntime === 'builtin' &&
          pendingImages.length === 0 &&
          typeof getPdfBytes === 'function' &&
          targetPages.length > 0
        ) {
          try {
            showNotice(`正在截取第 ${targetPages.join('、')} 页用于图表理解…`)
            const pdfBytes = await getPdfBytes()
            const shots = await renderPdfPagesToJpeg(pdfBytes, targetPages)
            if (shots.length > 0) {
              capturedFigurePages = shots.map((shot) => shot.page)
              autoFigureImages = shots.map((shot) => ({
                name: `第 ${shot.page} 页（图表截图）`,
                dataUrl: shot.dataUrl
              }))
              showNotice(`已自动附上第 ${capturedFigurePages.join('、')} 页截图进行图表理解`)
            }
          } catch (error) {
            console.warn('[CiteWeave AI] 自动截取图表页失败', error)
          }
        }
        figureBlock = buildFigurePromptBlock({
          pages: targetPages,
          capturedPages: capturedFigurePages,
          captions
        })
      }

      // 文献库索引（全部文献，稳定前缀）与自动带出的相关其他文献摘要（可变尾部）
      const selectedId = hasSelectedPaper ? paperNow.recordId : ''
      const libraryIndex =
        plan.includeLibraryIndex && library.length > 0
          ? buildLibraryIndexBlock(library, {
              budget: libraryIndexBudget,
              ...(selectedId ? { selectedId } : {})
            })
          : ''
      const related =
        plan.includeRelatedLibrary && library.length > 0
          ? selectRelatedLibraryPapers(library, text, {
              ...(selectedId ? { excludeId: selectedId } : {}),
              budget: relatedBudget,
              limit: 3
            })
          : { items: [], block: '' }

      // 提示词拆分：稳定前缀（可缓存 / Codex 复用线程时不重传）+ 可变尾部（随本轮提问变化）
      let stableSystem = ''
      let promptVolatile = ''
      if (plan.level === 'none') {
        stableSystem = buildLightSystemPrompt({ workspaceMode })
      } else if (plan.level === 'brief') {
        stableSystem = buildBriefSystemPrompt({
          paper: paperNow,
          workspaceMode,
          libraryCount: library.length
        })
      } else {
        const parts = workspaceMode
          ? buildWorkspacePromptParts({
              paper: paperNow,
              pages,
              ...(mineruMarkdown ? { mineruMarkdown } : {}),
              query: text,
              ...(literatureBlock ? { literatureBlock } : {}),
              libraryCount: library.length,
              budget: contextBudget,
              ...(libraryIndex ? { libraryIndex } : {}),
              ...(related.block ? { relatedLibraryBlock: related.block } : {})
            })
          : buildPaperPromptParts({
              paper: paperNow,
              pages,
              ...(mineruMarkdown ? { mineruMarkdown } : {}),
              extras: extrasRef.current,
              query: text,
              budget: contextBudget,
              extraBudget: extraContextBudget,
              ...(libraryIndex ? { libraryIndex } : {}),
              ...(related.block ? { relatedLibraryBlock: related.block } : {})
            })
        stableSystem = parts.system
        promptVolatile = parts.volatile
      }
      if (useAgent) {
        stableSystem += `\n${buildAgentSystemPrompt(skill?.id, {
          nativeTools: currentRuntime === 'codex'
        })}`
      }
      const customPrompt = readCustomPrompt()
      if (customPrompt.trim()) {
        stableSystem += `\n\n【用户自定义提示词】\n${customPrompt}`
      }

      // 可变尾部：检索到的文献候选、图表说明等；排在稳定前缀之后（放进本轮用户消息）
      const volatileParts: string[] = []
      if (promptVolatile) volatileParts.push(promptVolatile)
      if (!workspaceMode && literatureBlock) volatileParts.push(literatureBlock)
      if (figureBlock) volatileParts.push(figureBlock)
      const volatileText = volatileParts.join('\n\n')

      // 历史 6 条（原 12 条），且旧回答/旧提问只发截断后的副本（界面与存储里的消息不变），避免每轮重发长历史
      const history = clipHistoryMessages(priorMessages.slice(-MAX_HISTORY_MESSAGES))
      // 超出窗口的更早提问压成简短清单（只保留问过什么），延续跨轮记忆又几乎不耗 token
      const earlierDigest = buildEarlierQuestionsDigest(baseMessages, MAX_HISTORY_MESSAGES)

      const composeUserTurn = (prefix: string, question: string): string =>
        prefix ? `${prefix}\n\n${question}` : question
      const lastUserContent = composeUserTurn(
        [volatileText, earlierDigest].filter(Boolean).join('\n\n'),
        text
      )
      const imageParts: AiChatContentPart[] = [...pendingImages, ...autoFigureImages].map(
        (image) => ({
          type: 'image_url',
          image_url: { url: image.dataUrl }
        })
      )
      if (imageParts.length > 0 && currentRuntime !== 'builtin') {
        showNotice('外部 CLI 运行时（Codex / Claude / Gemini）不支持图片，图片仅在内置模型生效')
      }
      const llmMessages: LlmMessage[] = [
        { role: 'system', content: stableSystem },
        ...history.map((item, index): LlmMessage => {
          const lastUser = item.role === 'user' && index === history.length - 1
          const content = lastUser ? lastUserContent : item.content
          return {
            role: item.role,
            content:
              lastUser && imageParts.length > 0
                ? [{ type: 'text', text: content }, ...imageParts]
                : content
          }
        })
      ]

      // Codex 线程复用：同一对话 + 同一稳定提示词前缀下复用 Codex 线程，本轮只发增量（新提问 + 可变上下文）
      const modelNow = readAgentModel()
      const threadKey =
        currentRuntime === 'codex' && !options?.freshThread
          ? buildThreadKey({
              scope,
              conversationId: convIdRef.current,
              runtime: currentRuntime,
              model: modelNow || '',
              agent: useAgent,
              stableSystem
            })
          : undefined
      const deltaPrompt = threadKey ? composeUserTurn(volatileText, text) : undefined

      const turn: TurnState = {
        assistantId,
        llmMessages,
        round: 0,
        agent: useAgent,
        runtime: currentRuntime,
        contextLevel: plan.level,
        ...(skill && useAgent ? { usedSkill: skill.id } : {}),
        ...(threadKey ? { threadKey } : {}),
        ...(deltaPrompt ? { deltaPrompt } : {})
      }
      updateMessage(assistantId, (message) => ({ ...message, contextLevel: plan.level }))
      setStreamForMessage(assistantId, llmMessages, turn)
    },
    [getPdfBytes, loadPaperContext, setStreamForMessage, showNotice, updateMessage]
  )

  const send = useCallback(
    async (rawText: string, options?: SendOptions) => {
      const text = rawText.trim()
      if (!text) return
      if (requestIdRef.current) {
        options?.onRejected?.('AI 正在回答上一条问题，请稍候')
        return
      }
      const currentRuntime = readAgentRuntime()
      const cfg = readAiChatConfig()
      if (currentRuntime === 'builtin' && !cfg) {
        setRuntime(currentRuntime)
        setConfig(cfg)
        showNotice('尚未配置 AI 接口，请先在「设置 → AI 识别」填写')
        options?.onRejected?.('尚未配置 AI 接口，请先在「设置 → AI 识别」填写')
        return
      }
      stickRef.current = true
      setNotice('')
      // 划词 / 截图问 AI 走显式传入的截图，不影响侧栏输入框里已有的附件
      const explicitImages = options?.images
      const pendingImages = explicitImages
        ? explicitImages.map((image) => ({ name: image.name, dataUrl: image.dataUrl }))
        : imagesRef.current.map((image) => ({ name: image.name, dataUrl: image.dataUrl }))
      const userItem: AiChatItem = {
        id: makeId('u'),
        role: 'user',
        content: text,
        createdAt: Date.now()
      }
      const assistantId = makeId('a')
      const placeholder: AiChatItem = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now()
      }
      const base = [...messagesRef.current, userItem]
      const next = [...base, placeholder]
      messagesRef.current = next
      setMessages(next)
      persistMessages(next)
      if (!options) setInput('')
      if (pendingImages.length > 0 && !explicitImages) setAttachedImages([])
      setPendingMsgId(assistantId)
      options?.onStarted?.(assistantId)
      try {
        await generateAnswer(text, assistantId, base, { images: pendingImages })
      } finally {
        setPendingMsgId((current) => (current === assistantId ? null : current))
      }
    },
    [generateAnswer, persistMessages, showNotice]
  )

  // 划词 / 截图问 AI：认领同 scope 的请求，复用当前面板的发送链路（同一会话、同一份文献上下文），
  // 并把助手消息的实时状态回传给原地浮框，实现「原地浮框 + 右侧栏」同步。
  useEffect(() => {
    const deliver = (request: QuickAskRequest): boolean => {
      if (requestIdRef.current || quickAskInFlightRef.current) return false
      if (!request.text.trim()) return true
      const started: { id: string | null } = { id: null }
      const rejected: { message: string | null } = { message: null }
      void send(request.text, {
        images: request.images,
        onStarted: (id) => {
          started.id = id
        },
        onRejected: (message) => {
          rejected.message = message
        }
      })
      if (started.id) {
        quickAskInFlightRef.current = true
        setQuickAskTrack({ requestId: request.id, scope: request.scope, messageId: started.id })
        return true
      }
      if (rejected.message) {
        patchQuickAskUpdate(request.id, {
          phase: 'error',
          answer: '',
          error: rejected.message
        })
        return true
      }
      return false
    }
    return subscribeQuickAsk(scope, deliver)
  }, [scope, send])

  // 把划词 / 截图问答对应的助手消息状态回传浮框（流式期间随 messages 更新）
  useEffect(() => {
    if (!quickAskTrack) return
    const message = messages.find((item) => item.id === quickAskTrack.messageId)
    if (!message) return
    const active = streaming && streamMsgIdRef.current === quickAskTrack.messageId
    if (message.error && !active) {
      patchQuickAskUpdate(quickAskTrack.requestId, {
        phase: 'error',
        answer: message.content,
        error: message.error
      })
      quickAskInFlightRef.current = false
      setQuickAskTrack(null)
      return
    }
    if (active) {
      patchQuickAskUpdate(quickAskTrack.requestId, { phase: 'streaming', answer: message.content })
      return
    }
    if (message.content.trim() || message.aborted) {
      const stoppedEmpty = message.aborted && !message.content.trim()
      patchQuickAskUpdate(quickAskTrack.requestId, {
        phase: stoppedEmpty ? 'error' : 'done',
        answer: message.content,
        ...(stoppedEmpty ? { error: '已停止生成' } : {})
      })
      quickAskInFlightRef.current = false
      setQuickAskTrack(null)
    }
  }, [messages, streaming, quickAskTrack])

  // 空闲后继续认领排队中的请求（例如上一次回答还在生成时又划词提问）
  useEffect(() => {
    if (streaming) return
    flushQuickAsk()
  }, [streaming, scope, send])

  /** 重新生成某条回答：作为新版本追加，旧回答保留可切换。 */
  const regenerate = useCallback(
    async (message: AiChatItem) => {
      if (requestIdRef.current) {
        showNotice('回答生成中，请先停止')
        return
      }
      const all = messagesRef.current
      const index = all.findIndex((item) => item.id === message.id)
      if (index < 0 || message.role !== 'assistant') return
      const base = all.slice(0, index)
      const prevUser = [...base].reverse().find((item) => item.role === 'user' && item.content.trim())
      if (!prevUser) return
      const updated = withNewAnswerVersion(message, prevUser.content)
      const next = all.map((item, itemIndex) => (itemIndex === index ? updated : item))
      messagesRef.current = next
      setMessages(next)
      persistMessages(next)
      stickRef.current = true
      setNotice('')
      await generateAnswer(prevUser.content, message.id, base, { freshThread: true })
    },
    [generateAnswer, persistMessages, showNotice]
  )

  const switchVersion = useCallback(
    (messageId: string, direction: number) => {
      if (requestIdRef.current) return
      const all = messagesRef.current
      const index = all.findIndex((item) => item.id === messageId)
      if (index < 0) return
      const message = all[index]
      const versions = message.versions
      if (!versions || versions.length < 2) return
      const currentIndex =
        typeof message.versionIndex === 'number' ? message.versionIndex : versions.length - 1
      const nextIndex = currentIndex + direction
      if (nextIndex < 0 || nextIndex >= versions.length) return
      const version = versions[nextIndex]
      const updated: AiChatItem = {
        ...message,
        content: version.content,
        versionIndex: nextIndex,
        error: version.error,
        aborted: version.aborted,
        usage: version.usage,
        skill: version.skill ?? message.skill
      }
      const next = all.map((item, itemIndex) => (itemIndex === index ? updated : item))
      messagesRef.current = next
      setMessages(next)
      persistMessages(next)
    },
    [persistMessages]
  )

  const copyMessage = useCallback(
    async (message: AiChatItem) => {
      const value = message.content
      if (!value.trim()) return
      try {
        await navigator.clipboard.writeText(value)
        showNotice('已复制到剪贴板')
      } catch {
        showNotice('复制失败，请手动选择文本复制')
      }
    },
    [showNotice]
  )

  const deleteMessage = useCallback(
    (message: AiChatItem) => {
      if (requestIdRef.current) {
        showNotice('回答生成中，请先停止')
        return
      }
      const all = messagesRef.current
      const index = all.findIndex((item) => item.id === message.id)
      if (index < 0) return
      const remove = new Set<number>([index])
      if (message.role === 'assistant' && index > 0 && all[index - 1].role === 'user') {
        remove.add(index - 1)
      }
      if (
        message.role === 'user' &&
        index + 1 < all.length &&
        all[index + 1].role === 'assistant'
      ) {
        remove.add(index + 1)
      }
      const next = all.filter((_, itemIndex) => !remove.has(itemIndex))
      if (next.length === 0) {
        messagesRef.current = []
        setMessages([])
        lastLevelRef.current = null
        if (convIdRef.current) {
          const nextActive = deleteConversation(scope, convIdRef.current)
          convIdRef.current = nextActive
          setConvId(nextActive)
        }
        setHistoryItems(listConversations(scope))
        return
      }
      messagesRef.current = next
      setMessages(next)
      persistMessages(next)
    },
    [persistMessages, scope, showNotice]
  )

  const startEdit = useCallback((message: AiChatItem) => {
    if (requestIdRef.current) return
    setEditingId(message.id)
    setEditDraft(message.content)
  }, [])

  const submitEdit = useCallback(
    async (message: AiChatItem) => {
      if (requestIdRef.current) {
        showNotice('回答生成中，请先停止')
        return
      }
      const nextText = editDraft.trim()
      if (!nextText) return
      const all = messagesRef.current
      const index = all.findIndex((item) => item.id === message.id)
      if (index < 0 || message.role !== 'user') return
      const editedUser: AiChatItem = { ...message, content: nextText }
      const base = [...all.slice(0, index), editedUser]
      const target = all[index + 1]
      let next: AiChatItem[]
      let assistantId: string
      if (target && target.role === 'assistant') {
        const updated = withNewAnswerVersion(target, nextText)
        next = [...base, updated]
        assistantId = updated.id
      } else {
        const placeholder: AiChatItem = {
          id: makeId('a'),
          role: 'assistant',
          content: '',
          createdAt: Date.now()
        }
        next = [...base, placeholder]
        assistantId = placeholder.id
      }
      messagesRef.current = next
      setMessages(next)
      setEditingId(null)
      setEditDraft('')
      persistMessages(next)
      stickRef.current = true
      setNotice('')
      await generateAnswer(nextText, assistantId, base, { freshThread: true })
    },
    [editDraft, generateAnswer, persistMessages, showNotice]
  )

  const submit = () => {
    if (requestIdRef.current) return
    const value = input.trim()
    if (!value) return
    void send(value)
  }

  const handleStop = () => {
    const pendingId = requestIdRef.current
    if (!pendingId) return
    setApproval(null)
    if (runtimeRef.current === 'builtin') void window.api.aiChatAbort(pendingId)
    else void window.api.aiExternalAbort?.(pendingId)
  }

  const handleNewChat = () => {
    if (requestIdRef.current) return
    // 不清空历史：旧对话保留在「历史」中，这里只开启一个新的空白对话
    setActiveConversation(scope, null)
    convIdRef.current = null
    setConvId(null)
    lastLevelRef.current = null
    messagesRef.current = []
    setMessages([])
    setInput('')
    setActiveSkill(null)
    setApproval(null)
    setActiveMsgId(null)
    setEditingId(null)
    setEditDraft('')
    setHistoryOpen(false)
  }

  const switchConversation = (id: string) => {
    if (requestIdRef.current) {
      showNotice('回答生成中，请先停止再切换历史对话')
      return
    }
    const stored = loadConversationById(scope, id)
    setActiveConversation(scope, id)
    convIdRef.current = id
    setConvId(id)
    messagesRef.current = stored
    setMessages(stored)
    lastLevelRef.current = (() => {
      for (let index = stored.length - 1; index >= 0; index -= 1) {
        const level = stored[index]?.contextLevel
        if (level === 'none' || level === 'brief' || level === 'full') return level
      }
      return null
    })()
    setApproval(null)
    setActiveMsgId(null)
    setEditingId(null)
    setEditDraft('')
    setRenamingId(null)
    setHistoryOpen(false)
  }

  const removeConversationById = (id: string) => {
    if (id === convIdRef.current && requestIdRef.current) {
      showNotice('回答生成中，请先停止再删除对话')
      return
    }
    const nextActive = deleteConversation(scope, id)
    if (id === convIdRef.current) {
      const stored = nextActive ? loadConversationById(scope, nextActive) : []
      convIdRef.current = nextActive
      setConvId(nextActive)
      messagesRef.current = stored
      setMessages(stored)
      setApproval(null)
      setActiveMsgId(null)
    }
    setHistoryItems(listConversations(scope))
  }

  const filteredHistory = useMemo(() => {
    const query = historyQuery.trim().toLowerCase()
    if (!query) return historyItems
    return historyItems.filter(
      (item) =>
        item.title.toLowerCase().includes(query) ||
        item.preview.toLowerCase().includes(query)
    )
  }, [historyItems, historyQuery])

  const startRenameConversation = (item: AiConversationSummary) => {
    setRenamingId(item.id)
    setRenameDraft(item.title)
  }

  const submitRenameConversation = (id: string) => {
    const value = renameDraft.trim()
    if (value && renameConversation(scope, id, value)) {
      setHistoryItems(listConversations(scope))
      showNotice('已重命名对话')
    }
    setRenamingId(null)
    setRenameDraft('')
  }

  const toggleConversationPin = (item: AiConversationSummary) => {
    if (setConversationPinned(scope, item.id, !item.pinned)) {
      setHistoryItems(listConversations(scope))
      showNotice(item.pinned ? '已取消置顶' : '已置顶对话')
    }
  }

  const exportConversationById = (item: AiConversationSummary) => {
    const markdown = exportConversationMarkdown(scope, item.id)
    if (!markdown) {
      showNotice('没有可导出的对话内容')
      return
    }
    try {
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${item.title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 40) || '对话'}.md`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      showNotice('已导出 Markdown 文件')
    } catch {
      void navigator.clipboard
        .writeText(markdown)
        .then(() => showNotice('已复制 Markdown 到剪贴板'))
        .catch(() => showNotice('导出失败'))
    }
  }

  const builtinModelOptions = useMemo<RuntimeModelOption[]>(() => {
    if (runtime !== 'builtin') return []
    const list = getBuiltinModels(config?.provider).map((model) => ({
      id: model.id,
      label: model.label || model.id,
      ...(model.note ? { note: model.note } : {})
    }))
    const current = config?.model
    if (current && !list.some((item) => item.id === current)) {
      list.unshift({ id: current, label: current })
    }
    return list
  }, [runtime, config])

  const activeModelOptions = runtime === 'builtin' ? builtinModelOptions : modelOptions
  const currentModelLabel =
    runtime === 'builtin'
      ? config?.model || '未配置'
      : agentModel || defaultModel || '默认'

  const selectModel = (modelId: string) => {
    setModelMenuOpen(false)
    if (streaming) {
      showNotice('回答生成中，结束后再切换模型')
      return
    }
    if (runtime === 'builtin') {
      if (!modelId || !config) return
      writeChatModel(modelId)
      setConfig(readAiChatConfig())
      showNotice(`已切换模型：${modelId}`)
      return
    }
    writeAgentModel(modelId)
    setAgentModel(modelId)
    showNotice(modelId ? `已切换模型：${modelId}` : '已恢复 CLI 默认模型')
  }

  // 额度文案（Codex）：替换原先的工作区模式占位文案
  /** 本会话累计 token：对当前对话消息里已保存的 usage 求和（没有 usage 时不显示）。 */
  const sessionUsage = useMemo(() => sumUsage(messages), [messages])
  const sessionUsageText = sessionUsage.hasUsage ? formatSessionUsage(sessionUsage) : ''
  const sessionUsageTitle = sessionUsage.hasUsage ? formatSessionUsageTitle(sessionUsage) : ''

  const quotaStatus = useMemo(() => {
    if (runtime !== 'codex') return ''
    if (!quota) return '额度读取中…'
    if (!quota.available) return quota.message || '暂无额度记录'
    const parts: string[] = []
    if (quota.primary) parts.push(quotaWindowText(quota.primary))
    if (quota.secondary) parts.push(quotaWindowText(quota.secondary))
    if (parts.length > 0) return `额度 ${parts.join(' · ')}`
    if (quota.credits?.hasCredits) {
      return quota.credits.unlimited ? '额度 不限' : `额度 余额 ${quota.credits.balance || '0'}`
    }
    return '额度可用'
  }, [runtime, quota])

  const quotaTitle = useMemo(() => {
    if (runtime !== 'codex' || !quota?.available) return ''
    const lines: string[] = []
    const pushWindow = (name: string, window?: RuntimeQuotaWindow) => {
      if (!window) return
      const reset = formatResetsAt(window.resetsAt)
      lines.push(
        `${name}（${windowLabel(window.windowMinutes)}）：已用 ${Math.round(window.usedPercent)}%${reset ? ` · ${reset} 重置` : ''}`
      )
    }
    pushWindow('短周期', quota.primary)
    pushWindow('长周期', quota.secondary)
    if (quota.credits?.hasCredits) {
      lines.push(
        quota.credits.unlimited ? '额外额度：不限' : `额外额度：${quota.credits.balance || '0'}`
      )
    }
    if (quota.capturedAt) {
      lines.push(`记录更新于 ${new Date(quota.capturedAt).toLocaleString('zh-CN', { hour12: false })}`)
    }
    return lines.join('\n')
  }, [runtime, quota])

  const toggleAgent = () => {
    if (streaming) return
    setAgentOn((previous) => {
      const next = !previous
      writeAgentMode(next)
      return next
    })
  }

  const approvedTool = async (approved: boolean) => {
    const current = approvalRef.current
    if (!current) return
    setApproval(null)
    const { call, assistantId, traceId } = current
    let observation = '用户拒绝了此次写入，未修改笔记。'
    let ok = true
    if (approved) {
      const result = await executeAgentTool(call, buildToolContext())
      observation = result.observation
      ok =
        Boolean(result.noteId) ||
        Boolean(result.undoSnapshot) ||
        Boolean(result.templateProposal) ||
        !observation.startsWith('错误')
      updateToolTrace(assistantId, traceId, {
        status: ok ? 'done' : 'error',
        result: observation,
        ...(result.noteId ? { noteId: result.noteId } : {}),
        ...(result.undoSnapshot ? { undoSnapshot: result.undoSnapshot } : {}),
        ...(result.templateProposal ? { templateProposal: result.templateProposal } : {}),
            ...(result.literature ? { literature: result.literature } : {})
      })
      if (result.noteId) {
        showNotice(paper.kind === 'article' ? '已写入左侧「思维导图」' : '已写入左侧「笔记」栏目')
      }
    } else {
      updateToolTrace(assistantId, traceId, { status: 'denied', result: '用户拒绝了写入' })
    }
    if (current.mode === 'external') {
      // Codex 原生工具调用：回传结果后由同一回合继续输出最终回答
      void window.api?.aiExternalToolResult?.({
        requestId: current.requestId,
        callId: current.callId,
        ok,
        text: observation
      })
      return
    }
    const { rawContent, turn } = current
    const nextTurn: TurnState = { ...turn, round: turn.round + 1 }
    const nextLlm: LlmMessage[] = [
      ...turn.llmMessages,
      { role: 'assistant', content: rawContent },
      { role: 'user', content: `【工具结果：${call.name}】\n${observation}` }
    ]
    if (nextTurn.round >= AGENT_MAX_ROUNDS) {
      updateMessage(assistantId, (message) => ({ ...message, content: message.content || '' }))
      setStreaming(false)
      return
    }
    nextTurn.llmMessages = nextLlm
    startNextRound(nextTurn, nextLlm)
  }

  const undoNote = (trace: AiToolTrace) => {
    if (!trace.undoSnapshot && !trace.noteId) return
    // 单条 write_note 只移除该条；批量大纲 / 更新 / 删除 / 模板等操作恢复执行前完整快照
    if (trace.name === 'write_note' && trace.noteId) {
      deleteReaderNote(noteDocKey, trace.noteId)
    } else if (trace.undoSnapshot) {
      replaceReaderNotes(noteDocKey, trace.undoSnapshot)
    } else if (trace.noteId) {
      deleteReaderNote(noteDocKey, trace.noteId)
    }
    const messageId = messagesRef.current.find((message) =>
      message.tools?.some((item) => item.id === trace.id)
    )?.id
    if (messageId) updateToolTrace(messageId, trace.id, { undone: true })
    showNotice('已撤销 AI 对笔记的写入')
  }

  const addTemplateProposal = (trace: AiToolTrace) => {
    const proposal = trace.templateProposal
    if (!proposal || trace.templateAdded) return
    const saved = saveGeneratedTemplate(proposal)
    if (!saved) {
      showNotice('模板生成失败：名称或大纲为空')
      return
    }
    const messageId = messagesRef.current.find((message) =>
      message.tools?.some((item) => item.id === trace.id)
    )?.id
    if (messageId) updateToolTrace(messageId, trace.id, { templateAdded: true })
    showNotice(`已加入笔记模板「${saved.name}」`)
  }

  /** 把 AI 回答自动整理成层级大纲写入左侧「笔记」：去掉 ## / ** 等标记，按标题与列表拆分节点。 */
  const saveAnswerToNote = (message: AiChatItem) => {
    const content = message.content.trim()
    if (!content) return
    const page = citedPage(content) || pageRef.current || 1
    const outline = outlineFromMarkdown(content)
    const created = buildNotesFromOutline(
      outline.length > 0 ? outline : [{ text: markdownToPlainText(content) || content }],
      { page, baseTime: Date.now(), parentId: null, source: 'ai' }
    )
    if (created.length === 0) {
      showNotice('回答内容为空，无法写入笔记')
      return
    }
    const existing = loadReaderNotes(noteDocKey)
    // 同一条回答早先以原始 Markdown 写成的单条笔记，重新写入时用整理后的节点替换，避免重复
    const kept = existing.filter((note) => !(note.source === 'ai' && note.text.trim() === content))
    const seen = new Set(kept.map((note) => note.text.replace(/\s+/g, ' ').trim()))
    const fresh = created.filter((note) => {
      const key = note.text.replace(/\s+/g, ' ').trim()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    if (fresh.length === 0) {
      showNotice('相同内容已在大纲中，未重复写入')
      return
    }
    replaceReaderNotes(noteDocKey, [...fresh, ...kept])
    showNotice(
      paper.kind === 'article'
        ? `已自动整理成 ${fresh.length} 条大纲笔记，可在左侧「思维导图」查看`
        : `已自动整理成 ${fresh.length} 条大纲笔记（第 ${page} 页），可在左侧「笔记」查看`
    )
  }

  /** 把 AI 回答原样写入当前文献的批注（保留 TXT / Markdown 的换行、缩进与编号）。 */
  const saveAnswerToAnnotation = async (message: AiChatItem) => {
    if (!message.content.trim()) return
    if (!onSaveAnnotation) {
      showNotice('请先在阅读器中打开这篇文献，再写入注释')
      return
    }
    const page = citedPage(message.content) || pageRef.current || 1
    try {
      const result = await onSaveAnnotation(message.content, page)
      showNotice(result.message || (result.ok ? '已写入注释' : '写入注释失败'))
    } catch (error) {
      showNotice(`写入注释失败：${error instanceof Error ? error.message : '未知错误'}`)
    }
  }

  /** 把 AI 回答中的 text / TXT 代码块原样写入当前文献的批注（保留每一行与缩进）。 */
  const saveCodeBlockToAnnotation = async (code: string) => {
    if (!code.trim()) return
    if (!onSaveAnnotation) {
      showNotice('请先在阅读器中打开这篇文献，再写入注释')
      return
    }
    const page = citedPage(code) || pageRef.current || 1
    try {
      const result = await onSaveAnnotation(code, page)
      showNotice(result.message || (result.ok ? '已写入注释' : '写入注释失败'))
    } catch (error) {
      showNotice(`写入注释失败：${error instanceof Error ? error.message : '未知错误'}`)
    }
  }

  const removeExtra = (id: string) =>
    setExtras((previous) => previous.filter((item) => item.id !== id))

  const addPaperExtra = async (tab: AiTabInfo) => {
    setPaperMenuOpen(false)
    if (extrasRef.current.some((item) => item.id === `paper:${tab.key}`)) return
    if (extrasRef.current.length >= 5) {
      showNotice('最多附加 5 个对比文献或文件')
      return
    }
    if (!loadPaperPages) {
      showNotice('当前无法读取其他文献')
      return
    }
    setExtraBusy(`正在读取「${tab.title.slice(0, 20)}」…`)
    try {
      const pages = await loadPaperPages(tab.key)
      if (!pages || pages.length === 0) {
        showNotice('未能读取该文献的全文')
        return
      }
      setExtras((previous) => [
        ...previous,
        {
          id: `paper:${tab.key}`,
          kind: 'paper',
          label: `文献：${tab.title}`,
          detail: `${pages.length} 页`,
          pages
        }
      ])
    } catch (error) {
      showNotice(error instanceof Error ? error.message : '读取对比文献失败')
    } finally {
      setExtraBusy('')
    }
  }

  const addFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return
    const files = [...fileList].slice(0, Math.max(0, 5 - extrasRef.current.length))
    if (files.length === 0) {
      showNotice('最多附加 5 个对比文献或文件')
      return
    }
    for (const file of files) {
      setExtraBusy(`正在读取「${file.name.slice(0, 24)}」…`)
      try {
        const lower = file.name.toLowerCase()
        const extra: AiExtraContext = {
          id: `file:${file.name}:${Date.now()}`,
          kind: 'file',
          label: `附件：${file.name}`
        }
        if (lower.endsWith('.pdf')) {
          const bytes = new Uint8Array(await file.arrayBuffer())
          const pages = await window.api.pdfPageTexts(bytes)
          extra.pages = Array.isArray(pages) ? pages : []
          extra.detail = `${extra.pages.length} 页`
        } else if (/\.(txt|md|markdown|csv)$/.test(lower)) {
          extra.text = await file.text()
          extra.detail = `${extra.text.length} 字`
        } else if (/\.(docx|pptx)$/.test(lower)) {
          if (typeof window.api.extractDocumentText !== 'function') {
            showNotice('当前环境不支持读取 DOCX / PPTX')
            continue
          }
          const bytes = new Uint8Array(await file.arrayBuffer())
          const result = await window.api.extractDocumentText({ bytes, fileName: file.name })
          if (!result?.ok || !result.text) {
            showNotice(result?.error || `读取 ${file.name} 失败`)
            continue
          }
          extra.text = result.text
          extra.detail = `${extra.text.length} 字`
        } else {
          showNotice(`不支持的文件类型：${file.name}`)
          continue
        }
        setExtras((previous) => [...previous, extra])
      } catch (error) {
        showNotice(error instanceof Error ? error.message : `读取 ${file.name} 失败`)
      }
    }
    setExtraBusy('')
  }

  const addImages = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return
    const files = [...fileList].filter((file) => file.type.startsWith('image/')).slice(0, 4)
    if (files.length === 0) {
      showNotice('请选择图片文件')
      return
    }
    const next: Array<{ id: string; name: string; dataUrl: string }> = []
    for (const file of files) {
      try {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result || ''))
          reader.onerror = () => reject(new Error(`读取 ${file.name} 失败`))
          reader.readAsDataURL(file)
        })
        next.push({ id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, name: file.name, dataUrl })
      } catch (error) {
        showNotice(error instanceof Error ? error.message : `读取 ${file.name} 失败`)
      }
    }
    if (next.length > 0) setAttachedImages((previous) => [...previous, ...next].slice(0, 4))
  }

  const removeImage = (id: string) => setAttachedImages((previous) => previous.filter((item) => item.id !== id))

  const selected = selectionText.trim()

  const askAboutSelection = (kind: 'explain' | 'translate') => {
    if (!selected || requestIdRef.current) return
    const quoted = selected
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    const prompt =
      kind === 'explain'
        ? `请解释下面这段选中文字的含义、关键概念，以及它在论文中的作用：\n\n${quoted}`
        : `请将下面这段选中文字翻译为${looksChinese(selected) ? '英文' : '中文'}，保持学术术语准确、语句通顺，只输出译文：\n\n${quoted}`
    onClearSelection?.()
    void send(prompt)
  }

  const paperContextReady = ctxState.status === 'ready' && ctxState.count > 0

  /** 把选中文字以引用块追加到输入框，方便接着追问（加入对话）。 */
  const appendSelectionToInput = useCallback((rawText: string) => {
    const text = rawText.trim()
    if (!text) return
    const quoted = text
      .split(/\r?\n/)
      .map((line) => `> ${line}`)
      .join('\n')
    const current = (inputRef.current?.value ?? '').replace(/\s+$/, '')
    setInput(current ? `${current}\n\n${quoted}\n\n` : `${quoted}\n\n`)
    setMessageSelection(null)
    window.getSelection()?.removeAllRanges()
    window.setTimeout(() => {
      const element = inputRef.current
      if (!element) return
      element.focus()
      element.setSelectionRange(element.value.length, element.value.length)
    }, 0)
  }, [])

  // 回答区域内的文字被选中时，在选区附近浮出「加入对话」按钮（PDF 选区另有按钮）。
  useEffect(() => {
    const handleSelectionChange = () => {
      const container = scrollRef.current
      const selection = window.getSelection()
      if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) {
        setMessageSelection((previous) => (previous ? null : previous))
        return
      }
      const range = selection.getRangeAt(0)
      if (!container.contains(range.commonAncestorContainer)) {
        setMessageSelection((previous) => (previous ? null : previous))
        return
      }
      const text = selection.toString().replace(/\u00a0/g, ' ').trim()
      if (!text) {
        setMessageSelection((previous) => (previous ? null : previous))
        return
      }
      const rects = Array.from(range.getClientRects()).filter(
        (rect) => rect.width > 1 && rect.height > 1
      )
      const rect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect()
      const buttonWidth = 92
      const left = Math.min(
        Math.max(8, window.innerWidth - buttonWidth - 8),
        Math.max(8, rect.left + rect.width / 2 - buttonWidth / 2)
      )
      let top = rect.bottom + 6
      if (top + 34 > window.innerHeight) top = Math.max(8, rect.top - 34)
      setMessageSelection({ text: text.slice(0, 4000), left, top })
    }
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [])
  const isArticlePaper = paper.kind === 'article'
  const contextStatus = workspaceMode
    ? ctxState.status === 'loading'
      ? isArticlePaper
        ? '正在读取当前文章…'
        : '正在读取当前文献…'
      : ctxState.status === 'ready' && ctxState.count > 0
        ? isArticlePaper
          ? `已读取当前文章 · ${ctxState.count} 字`
          : `已读取当前文献 · ${ctxState.count} 页`
        : ctxState.status === 'failed'
          ? isArticlePaper
            ? '读取当前文章失败，仅使用元信息'
            : '读取当前文献失败，仅使用元信息'
          : paper.recordId !== 'workspace'
            ? isArticlePaper
              ? '当前文章没有正文，仅使用摘要'
              : '当前文献无 PDF 正文，仅使用元信息'
            : '未选中文献'
    : ctxState.status === 'loading'
      ? isArticlePaper
        ? '正在读取文章正文…'
        : ctxState.source === 'mineru'
          ? '正在用 MinerU 解析…'
          : '正在读取 PDF 全文…'
      : ctxState.status === 'ready'
        ? isArticlePaper
          ? '已读取文章正文'
          : ctxState.source === 'mineru'
            ? `MinerU 解析 · ${ctxState.count > 0 ? `${ctxState.count} 页` : 'Markdown'}`
            : `已读取全文 · ${ctxState.count} 页`
        : ctxState.status === 'failed'
          ? isArticlePaper
            ? '未能读取文章正文，将基于摘要与元信息回答'
            : '未能读取全文，将基于摘要与元信息回答'
          : ''

  /** 快捷提问（总结全文等）只在有可提问的当前文献时显示。 */
  const showQuickActions =
    !workspaceMode || (paperContextReady && paper.recordId !== 'workspace')

  // 快捷提问条：滚轮纵向滚动转为横向滚动，提示词再多也能放得下。
  useEffect(() => {
    const element = quickStripRef.current
    if (!element || !showQuickActions) return
    const onWheel = (event: WheelEvent) => {
      if (element.scrollWidth <= element.clientWidth) return
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      element.scrollLeft += event.deltaY
      event.preventDefault()
    }
    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [showQuickActions, streaming])

  const otherPapers = useMemo(
    () =>
      tabs.filter(
        (tab) =>
          tab.key !== activeTabKey && !extras.some((extra) => extra.id === `paper:${tab.key}`)
      ),
    [tabs, activeTabKey, extras]
  )
  const slashSkills = agentOn && runtime === 'builtin' ? matchSkills(input) : []
  const showSlashMenu = slashSkills.length > 0 && input.trimStart().startsWith('/')

  const applySkill = (skill: AiSkill) => {
    setActiveSkill(skill)
    if (!agentOn) {
      setAgentOn(true)
      writeAgentMode(true)
    }
    setInput((previous) => previous.replace(/^\/[^\s]*\s?/, ''))
    window.setTimeout(() => inputRef.current?.focus(), 0)
  }

  return (
    <div className="cw-ai-panel">
      <header className="cw-ai-header">
        <div className="cw-ai-heading">
          <span className="cw-ai-heading-icon" aria-hidden="true">
            ✦
          </span>
          <div className="cw-ai-heading-text">
            <strong>AI助手</strong>
            <small
              title={
                runtime === 'builtin'
                  ? config
                    ? `${config.model} · ${config.baseURL}`
                    : undefined
                  : `${RUNTIME_LABEL[runtime]} · ${currentModelLabel}`
              }
            >
              {runtime === 'builtin'
                ? config
                  ? config.model
                  : '未配置'
                : `${RUNTIME_LABEL[runtime]} · ${currentModelLabel}`}
            </small>
          </div>
        </div>
        <div className="cw-ai-header-actions">
          <button
            type="button"
            className={`cw-ai-agent-toggle ${agentOn ? 'active' : ''}`}
            onClick={toggleAgent}
            disabled={streaming}
            aria-pressed={agentOn}
            title={
              runtime === 'codex'
                ? 'Agent 模式：让 Codex 调用应用内工具（检索文献库、联网找文献、读取当前论文、写笔记等，写入需你批准）'
                : 'Agent 模式：允许模型调用只读工具与写入笔记（写入需你批准）'
            }
          >
            Agent
          </button>
          <button
            type="button"
            className={`cw-ai-history-toggle ${historyOpen ? 'active' : ''}`}
            onClick={() =>
              setHistoryOpen((open) => {
                if (!open) setModelMenuOpen(false)
                return !open
              })
            }
            disabled={streaming}
            aria-expanded={historyOpen}
            title="查看历史对话"
          >
            历史
          </button>
          <button
            type="button"
            className="cw-ai-new"
            onClick={handleNewChat}
            disabled={streaming || messages.length === 0}
            title="开启新对话（旧对话保留在历史中）"
          >
            新对话
          </button>
        </div>
      </header>

      {historyOpen && (
        <div className="cw-ai-history" ref={historyRef} role="dialog" aria-label="历史对话">
          <div className="cw-ai-history-head">
            <strong>历史对话</strong>
            <span>
              {historyQuery.trim() ? `${filteredHistory.length}/${historyItems.length}` : `${historyItems.length}`} 个
            </span>
            <button
              type="button"
              className="cw-ai-history-close"
              aria-label="关闭历史对话"
              onClick={() => setHistoryOpen(false)}
            >
              ×
            </button>
          </div>
          <div className="cw-ai-history-search-wrap">
            <input
              type="search"
              className="cw-ai-history-search"
              placeholder="搜索历史对话标题或内容…"
              aria-label="搜索历史对话"
              value={historyQuery}
              onChange={(event) => setHistoryQuery(event.target.value)}
            />
          </div>
          <div className="cw-ai-history-list">
            {historyItems.length === 0 && <div className="cw-ai-history-empty">暂无历史对话</div>}
            {historyItems.length > 0 && filteredHistory.length === 0 && (
              <div className="cw-ai-history-empty">没有匹配「{historyQuery.trim()}」的对话</div>
            )}
            {filteredHistory.map((item) => (
              <div
                key={item.id}
                className={`cw-ai-history-item ${item.id === convId ? 'active' : ''} ${item.pinned ? 'pinned' : ''}`}
              >
                {renamingId === item.id ? (
                  <div className="cw-ai-history-rename">
                    <input
                      type="text"
                      className="cw-ai-history-rename-input"
                      aria-label="对话新标题"
                      value={renameDraft}
                      autoFocus
                      maxLength={60}
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault()
                          submitRenameConversation(item.id)
                        } else if (event.key === 'Escape') {
                          setRenamingId(null)
                          setRenameDraft('')
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="cw-ai-history-rename-save"
                      onClick={() => submitRenameConversation(item.id)}
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      className="cw-ai-history-rename-cancel"
                      onClick={() => {
                        setRenamingId(null)
                        setRenameDraft('')
                      }}
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      className="cw-ai-history-main"
                      onClick={() => switchConversation(item.id)}
                      title={item.preview || item.title}
                    >
                      <span className="cw-ai-history-title">
                        {item.pinned && <span className="cw-ai-history-pin-badge">置顶</span>}
                        {item.title}
                      </span>
                      <span className="cw-ai-history-meta">
                        {formatConversationTime(item.updatedAt)} · {item.messageCount} 条
                      </span>
                    </button>
                    <div className="cw-ai-history-item-actions">
                      <button
                        type="button"
                        className={`cw-ai-history-act ${item.pinned ? 'active' : ''}`}
                        title={item.pinned ? '取消置顶' : '置顶'}
                        aria-label={item.pinned ? `取消置顶 ${item.title}` : `置顶 ${item.title}`}
                        onClick={() => toggleConversationPin(item)}
                      >
                        {item.pinned ? '取消置顶' : '置顶'}
                      </button>
                      <button
                        type="button"
                        className="cw-ai-history-act"
                        title="重命名"
                        aria-label={`重命名 ${item.title}`}
                        onClick={() => startRenameConversation(item)}
                      >
                        改名
                      </button>
                      <button
                        type="button"
                        className="cw-ai-history-act"
                        title="导出为 Markdown 文件"
                        aria-label={`导出 ${item.title}`}
                        onClick={() => exportConversationById(item)}
                      >
                        导出
                      </button>
                      <button
                        type="button"
                        className="cw-ai-history-del"
                        aria-label={`删除对话 ${item.title}`}
                        title="删除对话"
                        onClick={() => removeConversationById(item.id)}
                      >
                        ×
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {!ready ? (
        <div className="cw-ai-empty-config" role="status">
          <div className="cw-ai-empty-icon" aria-hidden="true">
            ✦
          </div>
          <strong>尚未配置 AI 接口</strong>
          <p>
            AI助手复用「设置 → AI 识别」中保存的接口配置（Base URL、API Key
            与模型）；公网服务必须填写 API Key。
            {cliRuntimes.length > 0
              ? ` 已检测到本机 ${cliRuntimes.map((item) => item.label).join(' / ')}，可直接切换，使用本机已登录账号，无需 API Key。`
              : ' 也可在该页切换到本机 Codex / Claude Code / Gemini CLI。'}
          </p>
          {cliBlocked.length > 0 && (
            <p className="cw-ai-empty-blocked" role="alert">
              本机已找到 {cliBlocked.map((item) => item.label).join(' / ')}，但当前环境不允许启动它（可能被安全策略或权限限制拦截）。
              请从桌面或开始菜单正常打开 CiteWeave 后重新检测。
            </p>
          )}
          <div className="cw-ai-empty-actions">
            {cliRuntimes.map((item) => (
              <button
                key={item.runtime}
                type="button"
                className="cw-ai-primary"
                onClick={() => {
                  writeAgentRuntime(item.runtime)
                  setRuntime(item.runtime)
                }}
              >
                使用 {item.label}
              </button>
            ))}
            {onOpenSettings && (
              <button
                type="button"
                className={cliRuntimes.length > 0 ? 'cw-ai-secondary' : 'cw-ai-primary'}
                onClick={onOpenSettings}
              >
                去设置 → AI 识别
              </button>
            )}
            <button
              type="button"
              className="cw-ai-secondary"
              onClick={() => {
                setConfig(readAiChatConfig())
                setRuntime(readAgentRuntime())
                if (typeof window.api?.aiRuntimeDetect === 'function') {
                  void window.api
                    .aiRuntimeDetect()
                    .then((list) => {
                      const items = Array.isArray(list) ? list : []
                      setCliRuntimes(items.filter((item) => item?.available))
                      setCliBlocked(items.filter((item) => !item?.available && item?.state === 'blocked'))
                    })
                    .catch(() => {
                      setCliRuntimes([])
                      setCliBlocked([])
                    })
                }
              }}
            >
              重新检测
            </button>
          </div>
        </div>
      ) : (
        <>
          <div
            className="cw-ai-messages"
            ref={scrollRef}
            onScroll={(event) => {
              const element = event.currentTarget
              stickRef.current =
                element.scrollHeight - element.scrollTop - element.clientHeight < 48
              setMessageSelection((previous) => (previous ? null : previous))
            }}
          >
            {messages.length === 0 && (
              <div className="cw-ai-welcome">
                <div className="cw-ai-welcome-icon" aria-hidden="true">
                  ✦
                </div>
                <strong>
                  {workspaceMode
                    ? paper.recordId !== 'workspace'
                      ? isArticlePaper
                        ? '向 AI 提问当前选中的文章'
                        : '向 AI 提问当前选中的文献'
                      : '让 AI 协助管理文献工作区'
                    : isArticlePaper
                      ? '向 AI 提问这篇文章'
                      : '向 AI 提问这篇论文'}
                </strong>
                <p>
                  {workspaceMode
                    ? paperContextReady
                      ? isArticlePaper
                        ? `已读取《${paper.title || '当前文章'}》正文（${ctxState.count} 字），可直接让我总结要点、解释术语、提炼结论或整理成笔记；也可以直接说「帮我找几篇关于……的文献」。`
                        : `已读取《${paper.title || '当前文献'}》全文（${ctxState.count} 页），可直接让我总结、梳理方法、解释统计或比较其他文献；也可以直接说「帮我找几篇关于……的文献」。`
                      : '直接说出需求即可，例如「帮我找几篇关于……的文献」「整理一下笔记」「生成一个笔记模板」；也可以先在上方文献库或文章库中选中一篇，再针对它提问。'
                    : isArticlePaper
                      ? '可以让我总结全文、解释或翻译选中文字，也可以直接追问细节；回答可保存到左侧「思维导图」或「批注」，还能一键整理成大纲。'
                      : '可以让我总结全文、解释或翻译选中文字，直接问「图2是什么意思」会依据图表标题与上下文解读（在右上角「额度调节 → 图表自动截页」开启后才会自动附上整页截图看图）；回答可保存到左侧「笔记」或「批注」，页码引用可点击跳回原文。'}
                </p>
              </div>
            )}

            {messages.map((message) => (
              <div className={`cw-ai-msg ${message.role}`} key={message.id}>
                {message.role === 'assistant' && (
                  <div className="cw-ai-avatar" aria-hidden="true">
                    ✦
                  </div>
                )}
                <div className="cw-ai-bubble">
                  {message.role === 'assistant' && message.skill && (
                    <div className="cw-ai-msg-skill">技能：{message.skill}</div>
                  )}
                  {message.role === 'assistant' && message.tools && message.tools.length > 0 && (
                    <div className="cw-ai-tools">
                      {message.tools.map((trace) => (
                        <div
                          key={trace.id}
                          className={`cw-ai-tool ${trace.status}`}
                          data-tool={trace.name}
                        >
                          <div className="cw-ai-tool-head">
                            <span className="cw-ai-tool-name">{toolLabel(trace.name)}</span>
                            <span className="cw-ai-tool-status">
                              {trace.status === 'awaiting-approval'
                                ? '等待批准'
                                : trace.status === 'running'
                                  ? '执行中…'
                                  : trace.status === 'done'
                                    ? trace.undone
                                      ? '已撤销'
                                      : '完成'
                                    : trace.status === 'denied'
                                      ? '已拒绝'
                                      : trace.status === 'error'
                                        ? '失败'
                                        : '待执行'}
                            </span>
                            {trace.status === 'awaiting-approval' &&
                              approval?.traceId === trace.id && (
                                <span className="cw-ai-tool-actions">
                                  <button
                                    type="button"
                                    className="cw-ai-approve"
                                    onClick={() => void approvedTool(true)}
                                  >
                                    允许写入
                                  </button>
                                  <button
                                    type="button"
                                    className="cw-ai-deny"
                                    onClick={() => void approvedTool(false)}
                                  >
                                    拒绝
                                  </button>
                                </span>
                              )}
                            {trace.status === 'done' &&
                              (trace.noteId || trace.undoSnapshot) &&
                              !trace.undone && (
                                <button
                                  type="button"
                                  className="cw-ai-undo"
                                  onClick={() => undoNote(trace)}
                                >
                                  撤销写入
                                </button>
                              )}
                          </div>
                          {toolArgsPreview(trace) && (
                            <div className="cw-ai-tool-args">{toolArgsPreview(trace)}</div>
                          )}
                          {trace.literature && trace.literature.length > 0 && (
                            <LiteratureResultList
                              candidates={trace.literature}
                              onImport={onImportLiterature}
                              onOpenInBrowser={onOpenInBrowser}
                            />
                          )}
                          {trace.templateProposal && (
                            <div className="cw-ai-template-proposal">
                              <div className="cw-ai-template-proposal-head">
                                <strong>{trace.templateProposal.name}</strong>
                                <span>
                                  {trace.templateProposal.nodes.length} 个顶层分支 · 待你确认
                                </span>
                              </div>
                              <div className="cw-ai-template-proposal-branches">
                                {trace.templateProposal.nodes
                                  .slice(0, 8)
                                  .map((node, index) => (
                                    <span key={`${node.text}-${index}`}>{node.text}</span>
                                  ))}
                              </div>
                              {!trace.templateAdded && (
                                <button
                                  type="button"
                                  className="cw-ai-add-template"
                                  onClick={() => addTemplateProposal(trace)}
                                >
                                  加入笔记模板
                                </button>
                              )}
                              {trace.templateAdded && (
                                <span className="cw-ai-template-added">已加入模板库</span>
                              )}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {message.role === 'user' ? (
                    editingId === message.id ? (
                      <div className="cw-ai-edit">
                        <textarea
                          className="cw-ai-edit-input"
                          rows={3}
                          value={editDraft}
                          autoFocus
                          aria-label="编辑提问"
                          onChange={(event) => setEditDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                              event.preventDefault()
                              void submitEdit(message)
                            } else if (event.key === 'Escape') {
                              setEditingId(null)
                              setEditDraft('')
                            }
                          }}
                        />
                        <div className="cw-ai-edit-actions">
                          <button
                            type="button"
                            className="cw-ai-edit-cancel"
                            onClick={() => {
                              setEditingId(null)
                              setEditDraft('')
                            }}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="cw-ai-edit-save"
                            disabled={!editDraft.trim() || streaming}
                            onClick={() => void submitEdit(message)}
                          >
                            保存并重新发送
                          </button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="cw-ai-user-text">{message.content}</div>
                        {!(streaming && activeMsgId === message.id) && (
                          <div className="cw-ai-msg-actions cw-ai-user-actions">
                            <button
                              type="button"
                              className="cw-ai-msg-act"
                              onClick={() => void copyMessage(message)}
                              title="复制提问"
                            >
                              复制
                            </button>
                            <button
                              type="button"
                              className="cw-ai-msg-act"
                              onClick={() => startEdit(message)}
                              disabled={streaming}
                              title="修改这条提问并重新生成（旧回答保留为版本）"
                            >
                              编辑
                            </button>
                            <button
                              type="button"
                              className="cw-ai-msg-act danger"
                              onClick={() => deleteMessage(message)}
                              disabled={streaming}
                              title="删除这轮对话"
                            >
                              删除
                            </button>
                          </div>
                        )}
                      </>
                    )
                  ) : (
                    <>
                      {message.versions && message.versions.length > 1 && (
                        <div className="cw-ai-versions" role="group" aria-label="回答版本">
                          <button
                            type="button"
                            className="cw-ai-version-btn"
                            aria-label="上一个版本"
                            title="上一个版本"
                            disabled={
                              streaming ||
                              (typeof message.versionIndex === 'number'
                                ? message.versionIndex
                                : message.versions.length - 1) <= 0
                            }
                            onClick={() => switchVersion(message.id, -1)}
                          >
                            ‹
                          </button>
                          <span className="cw-ai-version-label">
                            版本{' '}
                            {(typeof message.versionIndex === 'number'
                              ? message.versionIndex
                              : message.versions.length - 1) + 1}
                            /{message.versions.length}
                          </span>
                          <button
                            type="button"
                            className="cw-ai-version-btn"
                            aria-label="下一个版本"
                            title="下一个版本"
                            disabled={
                              streaming ||
                              (typeof message.versionIndex === 'number'
                                ? message.versionIndex
                                : message.versions.length - 1) >=
                                message.versions.length - 1
                            }
                            onClick={() => switchVersion(message.id, 1)}
                          >
                            ›
                          </button>
                        </div>
                      )}
                      {message.content && (
                        <Markdown
                          text={message.content}
                          onCite={onJumpToPage}
                          onOpenLink={(url) => {
                            void window.api.openExternalUrl?.(url)
                          }}
                          onSaveCodeBlock={(code) => void saveCodeBlockToAnnotation(code)}
                        />
                      )}
                      {message.role === 'assistant' &&
                        message.literature &&
                        message.literature.length > 0 && (
                          <LiteratureResultList
                            candidates={message.literature}
                            onImport={onImportLiterature}
                            onOpenInBrowser={onOpenInBrowser}
                          />
                        )}
                      {isMessageWaiting(message) && (
                        <div className="cw-ai-msg-wait" role="status" aria-live="polite">
                          <span className="cw-ai-msg-wait-dot" aria-hidden="true" />
                          <span>
                            {!streaming && pendingMsgId === message.id
                              ? '正在准备文献上下文并连接 AI…'
                              : waitSeconds >= 20
                                ? `仍在等待 AI 响应（已等待 ${waitSeconds} 秒）… 可点击「停止」取消；若长时间无响应，请检查 AI 接口是否可用`
                                : `正在等待 AI 响应…${waitSeconds >= 3 ? `（已等待 ${waitSeconds} 秒）` : ''}`}
                          </span>
                        </div>
                      )}
                      {streaming && activeMsgId === message.id && message.content.trim() && (
                        <span className="cw-ai-cursor" aria-hidden="true" />
                      )}
                      {message.aborted && !message.error && (
                        <div className="cw-ai-msg-note">已停止生成</div>
                      )}
                      {message.error && (
                        <div className="cw-ai-msg-error" role="alert">
                          {message.content ? '生成中断：' : ''}
                          {message.error}
                        </div>
                      )}
                      {!message.content &&
                        !message.error &&
                        !isMessageWaiting(message) &&
                        !(streaming && activeMsgId === message.id) && (
                          <div className="cw-ai-msg-note">
                            {message.tools?.length ? '已调用工具' : '（无内容）'}
                          </div>
                        )}
                      {!(streaming && activeMsgId === message.id) &&
                        (message.content || message.error) && (
                          <div className="cw-ai-msg-actions">
                            {message.content && (
                              <button
                                type="button"
                                className="cw-ai-msg-act"
                                onClick={() => void copyMessage(message)}
                                title="复制回答（Markdown 原文）"
                              >
                                复制
                              </button>
                            )}
                            <button
                              type="button"
                              className="cw-ai-msg-act"
                              onClick={() => void regenerate(message)}
                              disabled={streaming}
                              title="重新生成回答（旧回答保留为版本，可切换）"
                            >
                              {message.error && !message.content ? '重试' : '重新生成'}
                            </button>
                            <button
                              type="button"
                              className="cw-ai-msg-act danger"
                              onClick={() => deleteMessage(message)}
                              disabled={streaming}
                              title="删除这轮对话"
                            >
                              删除
                            </button>
                            {(message.content && !message.error) && (
                              <span className="cw-ai-save-group">
                                <button
                                  type="button"
                                  className="cw-ai-save-note"
                                  onClick={() => saveAnswerToNote(message)}
                                  title={
                                    isArticlePaper
                                      ? '把这条回答自动整理成层级大纲写入左侧「思维导图」（去掉 ##、** 等 Markdown 标记）'
                                      : '把这条回答自动整理成层级大纲写入左侧「笔记」（去掉 ##、** 等 Markdown 标记）'
                                  }
                                >
                                  写入笔记
                                </button>
                                {onSaveAnnotation && (
                                  <button
                                    type="button"
                                    className="cw-ai-save-note"
                                    onClick={() => void saveAnswerToAnnotation(message)}
                                    title="把这条回答原样写入当前页的批注（左侧「批注」注释区，保留换行、缩进与编号）"
                                  >
                                    写入注释
                                  </button>
                                )}
                              </span>
                            )}
                          </div>
                        )}
                      {message.contextLevel === 'none' || message.contextLevel === 'brief' ? (
                        <div
                          className="cw-ai-msg-context"
                          title="AI 会按提问自动决定上下文：问候、通用问答不带文献；通用常识只带标题与摘要；涉及当前文献或文献库时才附正文与全部文献索引。"
                        >
                          {message.contextLevel === 'none'
                            ? '本轮未附带文献上下文（省额度）'
                            : '本轮仅附带文献标题与摘要（省额度）'}
                        </div>
                      ) : null}
                      {message.usage && (
                        <div className="cw-ai-msg-usage" title={formatUsageTitle(message.usage)}>
                          {formatUsageText(message.usage)}
                        </div>
                      )}
                    </>
                  )}
                </div>
                {message.role === 'user' && (
                  <div className="cw-ai-avatar user" aria-hidden="true">
                    我
                  </div>
                )}
              </div>
            ))}
          </div>

          {sessionUsageText && (
            <div className="cw-ai-session-usage" title={sessionUsageTitle}>
              {sessionUsageText}
            </div>
          )}

          {selected && (
            <div className="cw-ai-selection" onMouseDown={(event) => event.preventDefault()}>
              <div className="cw-ai-selection-head">
                <span>已选中 {selected.length} 字</span>
                <button type="button" onClick={() => onClearSelection?.()} title="取消选择">
                  取消选择
                </button>
              </div>
              <div className="cw-ai-selection-preview">{selected}</div>
              <div className="cw-ai-selection-actions">
                <button
                  type="button"
                  onClick={() => askAboutSelection('explain')}
                  disabled={streaming}
                >
                  解释选中
                </button>
                <button
                  type="button"
                  onClick={() => askAboutSelection('translate')}
                  disabled={streaming}
                >
                  翻译选中
                </button>
                <button
                  type="button"
                  onClick={() => appendSelectionToInput(selected)}
                  title="把选中的原文作为引用加入输入框，接着追问"
                >
                  加入对话
                </button>
              </div>
            </div>
          )}

          {notice && (
            <div className="cw-ai-notice" role="status">
              {notice}
            </div>
          )}

          {showQuickActions && (
            <div
              className="cw-ai-quick-strip"
              ref={quickStripRef}
              role="group"
              aria-label="快捷提问（可横向滚动）"
            >
              {(isArticlePaper ? QUICK_ACTIONS_ARTICLE : QUICK_ACTIONS).map((action) => (
                <button
                  key={action.id}
                  type="button"
                  className="cw-ai-quick-chip"
                  onClick={() => void send(action.prompt)}
                  disabled={streaming}
                  title={action.prompt}
                >
                  {action.label}
                </button>
              ))}
            </div>
          )}

          <div className="cw-ai-context-bar">
            <span
              className="cw-ai-context-chip current"
              title={
                workspaceMode
                  ? isArticlePaper
                    ? paper.title || '当前文章'
                    : 'CiteWeave 工作区'
                  : paper.title || '当前论文'
              }
            >
              {workspaceMode ? (isArticlePaper ? '当前文章' : '工作区') : '当前文献'}
            </span>
            {extras.map((extra) => (
              <span
                key={extra.id}
                className={`cw-ai-context-chip ${extra.kind}`}
                title={`${extra.label}${extra.detail ? ` · ${extra.detail}` : ''}`}
              >
                {extra.label.length > 22 ? `${extra.label.slice(0, 22)}…` : extra.label}
                <button
                  type="button"
                  aria-label={`移除 ${extra.label}`}
                  onClick={() => removeExtra(extra.id)}
                >
                  ×
                </button>
              </span>
            ))}
            {extraBusy && <span className="cw-ai-extra-busy">{extraBusy}</span>}
            <span className="cw-ai-context-actions">
              {otherPapers.length > 0 && (
                <span className="cw-ai-add-wrap">
                  <button
                    type="button"
                    className="cw-ai-add-paper"
                    onClick={() => setPaperMenuOpen((open) => !open)}
                    disabled={Boolean(extraBusy) || extras.length >= 5}
                  >
                    ＋ 对比文献
                  </button>
                  {paperMenuOpen && (
                    <div className="cw-ai-paper-menu" role="menu">
                      {otherPapers.map((tab) => (
                        <button
                          key={tab.key}
                          type="button"
                          role="menuitem"
                          className="cw-ai-paper-option"
                          onClick={() => void addPaperExtra(tab)}
                        >
                          {tab.title}
                        </button>
                      ))}
                    </div>
                  )}
                </span>
              )}
              <span className="cw-ai-model-wrap" ref={modelMenuRef}>
                <button
                  type="button"
                  className="cw-ai-model-btn"
                  aria-haspopup="menu"
                  aria-expanded={modelMenuOpen}
                  title={`当前模型：${currentModelLabel}（点击切换）`}
                  onClick={() =>
                    setModelMenuOpen((open) => {
                      if (!open) setHistoryOpen(false)
                      return !open
                    })
                  }
                >
                  <span className="cw-ai-model-name">{currentModelLabel}</span>
                  <span className="cw-ai-model-caret" aria-hidden="true">
                    ▾
                  </span>
                </button>
                {modelMenuOpen && (
                  <div className="cw-ai-model-menu" role="menu" aria-label="选择模型">
                    <div className="cw-ai-model-menu-head">
                      {runtime === 'builtin' ? '选择模型' : `${RUNTIME_LABEL[runtime]} 模型`}
                    </div>
                    <div className="cw-ai-model-menu-list">
                      {runtime !== 'builtin' && (
                        <button
                          type="button"
                          role="menuitemradio"
                          aria-checked={!agentModel}
                          className={`cw-ai-model-option ${!agentModel ? 'active' : ''}`}
                          onClick={() => selectModel('')}
                        >
                          <span className="cw-ai-model-option-label">默认</span>
                          {defaultModel && (
                            <small className="cw-ai-model-option-note">{defaultModel}</small>
                          )}
                        </button>
                      )}
                      {activeModelOptions.map((option) => {
                        const selected =
                          runtime === 'builtin'
                            ? config?.model === option.id
                            : agentModel === option.id
                        return (
                          <button
                            key={option.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={selected}
                            className={`cw-ai-model-option ${selected ? 'active' : ''}`}
                            title={option.note || option.id}
                            onClick={() => selectModel(option.id)}
                          >
                            <span className="cw-ai-model-option-label">{option.label}</span>
                            {option.note && (
                              <small className="cw-ai-model-option-note">{option.note}</small>
                            )}
                          </button>
                        )
                      })}
                      {activeModelOptions.length === 0 && (
                        <div className="cw-ai-model-empty">
                          {runtime === 'builtin' ? '请在设置中配置服务商模型' : '暂无可选模型'}
                        </div>
                      )}
                    </div>
                    {runtime === 'builtin' && onOpenSettings && (
                      <button
                        type="button"
                        className="cw-ai-model-more"
                        onClick={() => {
                          setModelMenuOpen(false)
                          onOpenSettings()
                        }}
                      >
                        更多模型 / 服务商设置…
                      </button>
                    )}
                  </div>
                )}
              </span>
              <span className="cw-ai-tune-wrap" ref={tuningMenuRef}>
                <button
                  type="button"
                  className={`cw-ai-tune-btn ${tuningMenuOpen ? 'active' : ''} ${tuning.serviceTier === 'fast' ? 'is-fast' : ''}`}
                  aria-label="额度调节"
                  aria-haspopup="menu"
                  aria-expanded={tuningMenuOpen}
                  title={`额度调节（${tuningSummaryText(tuning)}）`}
                  onClick={() =>
                    setTuningMenuOpen((open) => {
                      if (!open) {
                        setModelMenuOpen(false)
                        setHistoryOpen(false)
                        setQuickMenuOpen(false)
                      }
                      return !open
                    })
                  }
                >
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M4 7h8M16 7h4M4 17h4M12 17h8" />
                    <circle cx="14" cy="7" r="2" />
                    <circle cx="10" cy="17" r="2" />
                  </svg>
                </button>
                {tuningMenuOpen && (
                  <div className="cw-ai-tune-menu" role="menu" aria-label="额度调节">
                    <div className="cw-ai-tune-head" title={tuningSummaryText(tuning)}>
                      <strong>额度调节</strong>
                    </div>
                    <div className="cw-ai-tune-section">
                      <div
                        className="cw-ai-tune-title"
                        title={
                          `AI 按提问自动决定上下文（省额度）：问候与通用问答不带文献，通用常识只带标题与摘要，涉及当前文献或文献库时才附带稳定正文（最多约 ${formatContextBudgetChars(AI_CONTEXT_BUDGETS[tuning.context])}）和文献库全部文献索引（最多约 ${formatContextBudgetChars(AI_LIBRARY_INDEX_BUDGETS[tuning.context])}），同一对话内 Codex 复用线程只发本轮增量、不重复上传。` +
                          (runtime === 'codex'
                            ? ''
                            : '\n服务档位与推理强度只对 Codex CLI 运行时生效；当前运行时仅应用上下文档位。')
                        }
                      >
                        文献上下文
                      </div>
                      <div className="cw-ai-tune-options" role="group" aria-label="文献上下文档位">
                        {TUNING_CONTEXT_OPTIONS.map((option) => (
                          <button
                            key={option.id}
                            type="button"
                            role="menuitemradio"
                            aria-checked={tuning.context === option.id}
                            className={`cw-ai-tune-option ${tuning.context === option.id ? 'active' : ''}`}
                            title={`${option.label}：随提示词附带的正文最多 ${option.note}`}
                            onClick={() => updateTuning({ context: option.id })}
                          >
                            <span className="cw-ai-tune-option-label">{option.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="cw-ai-tune-section">
                      <div
                        className="cw-ai-tune-title"
                        title="默认关闭：提问涉及图表时只附带自动提取的图表标题与页面上下文文字；开启后，内置模型命中图表意图会自动截取图表所在页的整页 JPEG 作为图片附件（更耗额度；外部 CLI 运行时始终不支持传图）。"
                      >
                        图表自动截页
                      </div>
                      <div className="cw-ai-tune-options" role="group" aria-label="图表自动截页">
                        {TUNING_FIGURE_AUTO_OPTIONS.map((option) => (
                          <button
                            key={option.id ? 'on' : 'off'}
                            type="button"
                            role="menuitemradio"
                            aria-checked={figureAuto === option.id}
                            className={`cw-ai-tune-option ${figureAuto === option.id ? 'active' : ''}`}
                            title={`${option.label}：${option.note}`}
                            onClick={() => updateFigureAuto(option.id)}
                          >
                            <span className="cw-ai-tune-option-label">{option.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                    {runtime === 'codex' && (
                      <>
                        <div className="cw-ai-tune-section">
                          <div
                            className="cw-ai-tune-title"
                            title={
                              tuning.serviceTier === 'standard'
                                ? '已关闭 Codex 的 Fast 加速档（priority），按标准档计费，额度更省。'
                                : tuning.serviceTier === 'fast'
                                  ? 'Fast（priority）约 2 倍速度，但 Codex 会按更高倍率计入额度消耗。'
                                  : '沿用本机 ~/.codex/config.toml 的 service_tier；若那里开了 Fast，额度会消耗更快。'
                            }
                          >
                            服务档位（Codex）
                          </div>
                          <div className="cw-ai-tune-options" role="group" aria-label="服务档位">
                            {TUNING_TIER_OPTIONS.map((option) => (
                              <button
                                key={option.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={tuning.serviceTier === option.id}
                                className={`cw-ai-tune-option ${tuning.serviceTier === option.id ? 'active' : ''}`}
                                title={`${option.label}：${option.note}`}
                                onClick={() => updateTuning({ serviceTier: option.id })}
                              >
                                <span className="cw-ai-tune-option-label">{option.label}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className="cw-ai-tune-section">
                          <div
                            className="cw-ai-tune-title"
                            title="推理强度越高，模型思考用的推理 token 越多，额度消耗也越大；「跟随 Codex」按 config.toml 的设置。"
                          >
                            推理强度（Codex）
                          </div>
                          <div className="cw-ai-tune-options" role="group" aria-label="推理强度">
                            {TUNING_EFFORT_OPTIONS.map((option) => (
                              <button
                                key={option.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={tuning.effort === option.id}
                                className={`cw-ai-tune-option ${tuning.effort === option.id ? 'active' : ''}`}
                                title={`${option.label}：${option.note}`}
                                onClick={() => updateTuning({ effort: option.id })}
                              >
                                <span className="cw-ai-tune-option-label">{option.label}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      </>
                    )}
                  </div>
                )}
              </span>
              <span className="cw-ai-quick-add-wrap">
                <button
                  type="button"
                  className="cw-ai-quick-add"
                  aria-label="更多操作"
                  aria-expanded={quickMenuOpen}
                  title="上传附件 / 编辑提示词 / 上传图片"
                  onClick={() => setQuickMenuOpen((open) => !open)}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="9" />
                    <path d="M12 8v8M8 12h8" />
                  </svg>
                </button>
                {quickMenuOpen && (
                  <div className="cw-ai-quick-menu" role="menu">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setQuickMenuOpen(false)
                        attachmentInputRef.current?.click()
                      }}
                    >
                      上传附件
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setQuickMenuOpen(false)
                        setPromptDraft(readCustomPrompt())
                        setPromptEditorOpen(true)
                      }}
                    >
                      编辑提示词
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setQuickMenuOpen(false)
                        imageInputRef.current?.click()
                      }}
                    >
                      上传图片
                    </button>
                  </div>
                )}
              </span>
              <input
                ref={attachmentInputRef}
                type="file"
                multiple
                accept=".pdf,.txt,.md,.markdown,.csv,.docx,.pptx"
                className="cw-ai-hidden-input"
                aria-label="上传附件"
                onChange={(event) => {
                  void addFiles(event.target.files)
                  event.target.value = ''
                }}
              />
              <input
                ref={imageInputRef}
                type="file"
                multiple
                accept="image/*"
                className="cw-ai-hidden-input"
                aria-label="上传图片"
                onChange={(event) => {
                  void addImages(event.target.files)
                  event.target.value = ''
                }}
              />
            </span>
          </div>

          {attachedImages.length > 0 && (
            <div className="cw-ai-image-chips">
              {attachedImages.map((image) => (
                <span key={image.id} className="cw-ai-image-chip" title={image.name}>
                  {image.name}
                  <button type="button" aria-label={`移除图片 ${image.name}`} onClick={() => removeImage(image.id)}>×</button>
                </span>
              ))}
            </div>
          )}

          <form
            className="cw-ai-composer"
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            {showSlashMenu && (
              <div className="cw-ai-skill-menu" role="listbox" aria-label="技能">
                {slashSkills.map((skill) => (
                  <button
                    key={skill.id}
                    type="button"
                    role="option"
                    aria-selected={activeSkill?.id === skill.id}
                    className="cw-ai-skill-option"
                    onClick={() => applySkill(skill)}
                  >
                    <strong>/{skill.name}</strong>
                    <span>
                      {skill.title} · {skill.description}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <textarea
              ref={inputRef}
              className="cw-ai-input"
              value={input}
              rows={3}
              placeholder={
                streaming
                  ? 'AI 正在回答…'
                  : '输入问题，Enter 发送，Shift+Enter 换行；输入 / 使用技能'
              }
              aria-label="向 AI 提问"
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  submit()
                }
              }}
            />
            <div className="cw-ai-composer-bar">
              {quotaStatus ? (
                <span
                  className={`cw-ai-context-status quota ${quota?.available ? '' : 'failed'}`}
                  title={quotaTitle || quota?.message || quotaStatus}
                >
                  {quotaStatus}
                </span>
              ) : (
                <span className={`cw-ai-context-status ${ctxState.status}`} title={contextStatus}>
                  {contextStatus}
                </span>
              )}
              {activeSkill && (
                <span className="cw-ai-skill-chip">
                  技能：{activeSkill.title}
                  <button type="button" aria-label="取消技能" onClick={() => setActiveSkill(null)}>
                    ×
                  </button>
                </span>
              )}
              {extras.length > 0 && (
                <span className="cw-ai-extra-count">已附加 {extras.length} 项</span>
              )}
              {streaming ? (
                <button type="button" className="cw-ai-stop" onClick={handleStop}>
                  停止
                </button>
              ) : (
                <button type="submit" className="cw-ai-send" disabled={!input.trim()}>
                  发送
                </button>
              )}
            </div>
          </form>
        </>
      )}

      {promptEditorOpen && (
        <div className="cw-ai-modal-backdrop" onClick={() => setPromptEditorOpen(false)} role="presentation">
          <div
            className="cw-ai-modal"
            role="dialog"
            aria-modal="true"
            aria-label="编辑提示词"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cw-ai-modal-head">
              <strong>编辑提示词</strong>
              <button type="button" aria-label="关闭" onClick={() => setPromptEditorOpen(false)}>×</button>
            </div>
            <p className="cw-ai-modal-hint">这段内容会追加到 AI助手的系统提示词末尾，对所有对话生效。</p>
            <textarea
              className="cw-ai-modal-textarea"
              rows={10}
              value={promptDraft}
              placeholder={'例如：回答时优先给出可执行的步骤，并标注依据来源。'}
              aria-label="自定义提示词"
              onChange={(event) => setPromptDraft(event.target.value)}
            />
            <div className="cw-ai-modal-actions">
              <button type="button" onClick={() => setPromptEditorOpen(false)}>取消</button>
              <button
                type="button"
                className="cw-ai-primary"
                onClick={() => {
                  writeCustomPrompt(promptDraft)
                  setPromptEditorOpen(false)
                  showNotice('提示词已保存')
                }}
              >
                保存
              </button>
            </div>
          </div>
        </div>
      )}

      {messageSelection && (
        <button
          type="button"
          className="cw-ai-selection-add"
          style={{ left: messageSelection.left, top: messageSelection.top }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => appendSelectionToInput(messageSelection.text)}
          title="把选中的内容以引用形式加入输入框，接着追问"
        >
          加入对话
        </button>
      )}
    </div>
  )
}
