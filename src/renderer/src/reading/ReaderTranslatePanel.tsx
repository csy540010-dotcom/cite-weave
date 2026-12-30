/**
 * 阅读器「全文翻译」控制条：
 * - 首选复用 PDFMathTranslate（pdf2zh-next）直接生成保留版式的双语 PDF；
 * - 检测不到组件或翻译失败时，回退到内置逐段对照翻译；
 * - 结果按 文献 + 目标语言 缓存，关闭后重开不重复请求。
 */
import { useEffect, useRef, useState } from 'react'
import type { PdfDocument } from './pdfjs'
import {
  bilingualStateKey,
  startBilingualTranslation,
  stopBilingualTranslation,
  useBilingualDocState
} from './readerBilingual'
import type { ReaderTranslationTarget } from './readerTranslation'
import {
  loadTranslationSettings,
  readAiConfigForTranslation,
  saveTranslationSettings,
  translationEngineOrder,
  type FullTranslateEngine
} from '../settings/translationConfig'

/** 全文翻译完成回调的数据：除了译文字节，还要带上目标语言，供调用方命名译文附件。 */
export type TranslatedPdfPayload = {
  /** 保留版式的双语对照 PDF。 */
  bytes: Uint8Array
  /** 仅译文（单语）PDF；旧版/部分引擎可能没有。 */
  mono?: Uint8Array
  target: ReaderTranslationTarget
  /** 来自内存/已保存的译文缓存：无需再次落盘保存。 */
  cached?: boolean
}

type Props = {
  open: boolean
  docKey: string
  pdf: PdfDocument | null
  currentPage?: number
  target: ReaderTranslationTarget
  onTargetChange: (target: ReaderTranslationTarget) => void
  onClose: () => void
  getPdfBytes?: () => Promise<Uint8Array>
  /** 查找之前保存过的译文附件（重启后仍可用），避免重复翻译。 */
  loadCachedTranslation?: (
    target: ReaderTranslationTarget
  ) => Promise<{ bytes: Uint8Array; mono?: Uint8Array; name: string } | null>
  onTranslatedPdf?: (payload: TranslatedPdfPayload) => void
  /** 是否处于内置逐段对照（pdf2zh 不可用/失败时才为 true，阅读器据此决定是否显示译文页）。 */
  onFallbackChange?: (active: boolean) => void
  /** 当前术语集签名：术语或相关插件设置变化后，内存缓存与已保存译文都不再复用。 */
  glossarySignature?: string
}

type Pdf2zhStatus = 'idle' | 'checking' | 'translating' | 'done' | 'error' | 'fallback'

type Pdf2zhApi = {
  pdf2zhDetect?: () => Promise<{ available: boolean; label: string }>
  pdf2zhTranslate?: (payload: {
    requestId: string
    bytes: Uint8Array
    langIn?: string
    langOut?: string
    service?: string
    model?: string
    api?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
    translationConfig?: {
      order?: string[]
      azureKey?: string
      azureRegion?: string
      deeplApiKey?: string
      deeplPro?: boolean
      baiduAppId?: string
      baiduSecret?: string
      youdaoAppId?: string
      youdaoSecret?: string
      ai?: { baseURL: string; apiKey: string; model: string; runtime?: 'codex' | 'claude' }
    }
    threads?: number
  }) => Promise<{
    ok: boolean
    dual?: Uint8Array
    mono?: Uint8Array
    error?: string
    engine?: string
  }>
  onPdf2zhProgress?: (
    callback: (event: { requestId: string; done: number; total: number; message: string }) => void
  ) => () => void
}

const pdf2zhCache = new Map<string, { dual: Uint8Array; mono?: Uint8Array }>()
let requestSeq = 0

export default function ReaderTranslatePanel({
  open,
  docKey,
  pdf,
  currentPage,
  target,
  onTargetChange,
  onClose,
  getPdfBytes,
  loadCachedTranslation,
  onTranslatedPdf,
  onFallbackChange,
  glossarySignature = ''
}: Props) {
  const key = bilingualStateKey(docKey, target)
  const state = useBilingualDocState(key)
  const currentPageRef = useRef(currentPage)
  currentPageRef.current = currentPage
  const onTranslatedRef = useRef(onTranslatedPdf)
  onTranslatedRef.current = onTranslatedPdf
  const loadCachedRef = useRef(loadCachedTranslation)
  loadCachedRef.current = loadCachedTranslation
  /** 用户点击「重新翻译」时跳过已保存译文，强制重新请求一次。 */
  const forceRetranslateRef = useRef(false)
  const [pdf2zhStatus, setPdf2zhStatus] = useState<Pdf2zhStatus>('idle')
  const [pdf2zhDetail, setPdf2zhDetail] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [engine, setEngine] = useState('')
  const [retryToken, setRetryToken] = useState(0)
  const [useFallback, setUseFallback] = useState(false)
  /** 全文翻译引擎偏好：free 不耗 AI 额度（默认），ai 才复用已配置的大模型。 */
  const [fullEngine, setFullEngine] = useState<FullTranslateEngine>(
    () => loadTranslationSettings().fullTranslateEngine
  )

  useEffect(() => {
    onFallbackChange?.(useFallback)
  }, [useFallback, onFallbackChange])

  useEffect(() => {
    if (!open || !pdf) return
    if (useFallback) {
      const allowAi = loadTranslationSettings().fullTranslateEngine === 'ai'
      void startBilingualTranslation({
        docKey,
        target,
        pdf,
        pageCount: pdf.numPages,
        priorityPage: currentPageRef.current,
        excludeAi: !allowAi
      })
      return () => stopBilingualTranslation(bilingualStateKey(docKey, target))
    }
    return undefined
  }, [open, docKey, target, pdf, useFallback])

  useEffect(() => {
    if (!open || !getPdfBytes || useFallback) return
    let cancelled = false
    const api = window.api as typeof window.api & Pdf2zhApi
    const translateWithPdf2zh = api.pdf2zhTranslate
    if (typeof translateWithPdf2zh !== 'function') {
      setUseFallback(true)
      return undefined
    }

    const cacheKey = `${docKey}|${target}|${glossarySignature}`
    const cached = pdf2zhCache.get(cacheKey)
    if (cached && !forceRetranslateRef.current) {
      setPdf2zhStatus('done')
      setEngine('缓存')
      setPdf2zhDetail('已加载保存的译文')
      onTranslatedRef.current?.({ bytes: cached.dual, ...(cached.mono ? { mono: cached.mono } : {}), target, cached: true })
      return undefined
    }

    const forceRetranslate = forceRetranslateRef.current
    forceRetranslateRef.current = false
    const requestId = `pdf2zh-${++requestSeq}`
    let offProgress: (() => void) | undefined
    const run = async () => {
      setPdf2zhStatus('checking')
      setPdf2zhDetail('正在检查已保存的译文…')
      setProgress(null)
      // 先找之前保存过的译文附件：有就直接复用，不再重复请求翻译。
      if (!forceRetranslate && loadCachedRef.current) {
        try {
          const saved = await loadCachedRef.current(target)
          if (cancelled) return
          if (saved && saved.bytes.byteLength > 0) {
            pdf2zhCache.set(cacheKey, { dual: saved.bytes, ...(saved.mono ? { mono: saved.mono } : {}) })
            setEngine('已保存的译文')
            setPdf2zhStatus('done')
            setPdf2zhDetail('已加载上次保存的译文')
            onTranslatedRef.current?.({ bytes: saved.bytes, ...(saved.mono ? { mono: saved.mono } : {}), target, cached: true })
            return
          }
        } catch {
          // 读取已保存译文失败时退回正常翻译流程
        }
        if (cancelled) return
        setPdf2zhDetail('正在检查 pdf2zh 组件…')
      }
      try {
        const detected = await api.pdf2zhDetect?.()
        if (cancelled) return
        if (detected && !detected.available) {
          setUseFallback(true)
          setPdf2zhStatus('fallback')
          return
        }
        setPdf2zhStatus('translating')
        setPdf2zhDetail('正在生成译文 PDF…')
        if (typeof api.onPdf2zhProgress === 'function') {
          offProgress = api.onPdf2zhProgress((event) => {
            if (event.requestId !== requestId || cancelled) return
            setProgress({ done: event.done, total: event.total })
            setPdf2zhDetail(event.message)
          })
        }
        const bytes = await getPdfBytes()
        if (cancelled) return
        const settings = loadTranslationSettings()
        const allowAi = settings.fullTranslateEngine === 'ai'
        const ai = allowAi ? readAiConfigForTranslation() : undefined
        const result = await translateWithPdf2zh({
          requestId,
          bytes,
          langIn: target === 'zh' ? 'en' : 'zh',
          langOut: target === 'zh' ? 'zh' : 'en',
          service: ai ? 'openai' : 'google',
          api: ai,
          translationConfig: {
            order: translationEngineOrder(settings.order, allowAi),
            azureKey: settings.azureKey,
            azureRegion: settings.azureRegion,
            deeplApiKey: settings.deeplApiKey,
            deeplPro: settings.deeplPro,
            baiduAppId: settings.baiduAppId,
            baiduSecret: settings.baiduSecret,
            youdaoAppId: settings.youdaoAppId,
            youdaoSecret: settings.youdaoSecret,
            ai
          },
          threads: 4
        })
        if (cancelled) return
        if (!result.ok || !result.dual) {
          // pdf2zh 跑不通时不要让用户面对一个死按钮：自动切到内置逐段对照，
          // 它使用与划词翻译相同的引擎链（也会走 Electron 代理）。
          setPdf2zhStatus('error')
          setPdf2zhDetail(result.error || 'pdf2zh 未返回译文')
          setUseFallback(true)
          return
        }
        pdf2zhCache.set(cacheKey, { dual: result.dual, ...(result.mono ? { mono: result.mono } : {}) })
        setEngine(result.engine || 'PDFMathTranslate')
        setPdf2zhStatus('done')
        setPdf2zhDetail(result.mono ? '已生成译文 PDF（译文 / 双语对照）' : '已生成保留版式的双语 PDF')
        onTranslatedRef.current?.({ bytes: result.dual, ...(result.mono ? { mono: result.mono } : {}), target })
      } catch (error) {
        if (cancelled) return
        setPdf2zhStatus('error')
        setPdf2zhDetail((error as Error).message || '全文翻译失败')
      } finally {
        offProgress?.()
      }
    }
    void run()
    return () => {
      cancelled = true
      offProgress?.()
    }
  }, [open, docKey, target, getPdfBytes, retryToken, useFallback, glossarySignature])

  let translatedBlocks = 0
  let failedBlocks = 0
  if (state) {
    for (const blocks of Object.values(state.blocksByPage)) {
      for (const block of blocks) {
        if (block.translated.trim()) translatedBlocks += 1
        else if (block.error) failedBlocks += 1
      }
    }
  }
  const fallbackTotal = state?.progress.total ?? 0
  const fallbackStatus = state?.status ?? 'idle'
  const fallbackText =
    fallbackStatus === 'loading'
      ? '正在提取段落…'
      : fallbackStatus === 'translating'
        ? `正在翻译 ${state?.progress.done ?? 0} / ${fallbackTotal} 段`
        : fallbackStatus === 'done'
          ? `已翻译 ${translatedBlocks} / ${fallbackTotal} 段${failedBlocks ? `，${failedBlocks} 段失败` : ''}`
          : fallbackStatus === 'stopped'
            ? '已停止翻译'
            : fallbackStatus === 'error'
              ? state?.error || '翻译失败'
              : '准备翻译…'

  const statusText = useFallback
    ? fallbackText
    : pdf2zhStatus === 'checking'
      ? pdf2zhDetail || '正在检查 pdf2zh 组件…'
      : pdf2zhStatus === 'translating'
        ? progress && progress.total > 0
          ? `pdf2zh 正在翻译 ${progress.done} / ${progress.total} 段`
          : pdf2zhDetail || '正在生成保留版式的双语 PDF…'
        : pdf2zhStatus === 'done'
          ? pdf2zhDetail || '已完成（保留版式）'
          : pdf2zhStatus === 'error'
            ? pdf2zhDetail || '翻译失败'
            : pdf2zhStatus === 'fallback'
              ? '已切换到内置逐段翻译'
              : '准备翻译…'

  const busy =
    (!useFallback && (pdf2zhStatus === 'checking' || pdf2zhStatus === 'translating')) ||
    (useFallback && (fallbackStatus === 'loading' || fallbackStatus === 'translating'))

  return (
    <aside
      className={`cw-reader-translate-panel ${open ? '' : 'is-hidden'}`}
      aria-label="全文翻译"
      aria-hidden={!open}
    >
      <div className="cw-translate-head">
        <strong>全文翻译</strong>
        <span className="cw-translate-mode">{useFallback ? '逐段对照' : 'pdf2zh 原版式'}</span>
        <span className="cw-translate-status" title={statusText}>
          {statusText}
        </span>
      </div>
      <label className="cw-translate-target">
        目标语言
        <select
          value={target}
          onChange={(event) => onTargetChange(event.target.value === 'en' ? 'en' : 'zh')}
          aria-label="全文翻译目标语言"
        >
          <option value="zh">中文</option>
          <option value="en">English</option>
        </select>
      </label>
      <label className="cw-translate-engine">
        引擎
        <select
          value={fullEngine}
          aria-label="全文翻译引擎"
          title="免费引擎使用 Google / Bing / MyMemory，不消耗 AI 额度（全文暂不套用术语表）；AI 翻译质量更好但消耗额度。切换后点击「重新翻译」生效。"
          onChange={(event) => {
            const next: FullTranslateEngine = event.target.value === 'ai' ? 'ai' : 'free'
            setFullEngine(next)
            saveTranslationSettings({ ...loadTranslationSettings(), fullTranslateEngine: next })
          }}
        >
          <option value="free">免费引擎（不耗 AI 额度）</option>
          <option value="ai">AI 翻译（消耗额度）</option>
        </select>
      </label>
      {(engine || (!useFallback && pdf2zhStatus === 'done')) && (
        <span className="cw-translate-source">引擎：{engine || 'PDFMathTranslate'}</span>
      )}
      {useFallback && pdf2zhStatus === 'error' && (
        <span className="cw-translate-source" title={pdf2zhDetail}>
          pdf2zh 失败，已切换内置对照：{pdf2zhDetail}
        </span>
      )}
      {!useFallback && pdf2zhStatus === 'error' ? (
        <button type="button" className="cw-translate-retry" onClick={() => setRetryToken((n) => n + 1)}>
          重试 pdf2zh
        </button>
      ) : busy && useFallback ? (
        <button type="button" className="cw-translate-stop" onClick={() => stopBilingualTranslation(key)}>
          停止
        </button>
      ) : (
        <button
          type="button"
          className="cw-translate-retry"
          disabled={!pdf || busy}
          onClick={() => {
            if (!pdf) return
            if (!useFallback) {
              pdf2zhCache.delete(`${docKey}|${target}|${glossarySignature}`)
              forceRetranslateRef.current = true
              setRetryToken((n) => n + 1)
            } else {
              void startBilingualTranslation({
                docKey,
                target,
                pdf,
                pageCount: pdf.numPages,
                priorityPage: currentPageRef.current,
                force: true,
                excludeAi: loadTranslationSettings().fullTranslateEngine !== 'ai'
              })
            }
          }}
        >
          重新翻译
        </button>
      )}
      <button
        type="button"
        className="cw-translate-close"
        onClick={onClose}
        title="关闭全文翻译"
        aria-label="关闭全文翻译"
      >
        ×
      </button>
    </aside>
  )
}
