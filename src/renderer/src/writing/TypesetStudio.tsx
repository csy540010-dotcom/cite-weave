/**
 * 排版工作室（Overleaf 风格：左侧源码 / 右侧真 PDF 预览）：
 * - 双引擎：Typst（约 1 秒，即时预览、中文原生）/ Tectonic（自包含 XeTeX，官方期刊会议模板投稿 PDF）；
 * - 左侧源码由大纲（思维导图同源）生成章节，CodeMirror 6 提供高亮、行号、补全与折叠；
 * - 源码改动实时解析回写论文，章节标题增删同步回大纲与导图；
 * - 顶部可切换引擎、模板与引用样式，导出 Word / PDF / HTML / LaTeX。
 */
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { CitationStyleSummary } from '../../../shared/citationTypes'
import type { WritingExportFormat } from '../../../shared/writingTypes'
import type {
  TypesetCompileResult,
  TypesetEngine,
  TypesetTemplateId
} from '../../../shared/typesetTypes'
import {
  buildTypesetPreamble,
  replaceTypesetPreamble,
  TYPESET_TEMPLATES
} from '../../../shared/typesetTemplates'
import {
  normalizeLayoutSpec,
  resolveJournalLayout,
  type JournalLayoutSpec
} from '../../../shared/journalLayout'
import type { WritingExportPaperInput } from './paperExport'
import { buildPaperSource, parsePaperSource, type ParsedPaperSource } from './paperSource'
import { buildPaperTypst, buildTypstBibliography, parsePaperTypst } from './paperTypst'
import type { WritingOutlineNode } from './writingStore'
import type { JournalLayoutEntry } from './journalLayouts'
import { styleOptionLabel } from './writingCitations'
import LatexSourceEditor from './LatexSourceEditor'
import PaperPdfPreview from './PaperPdfPreview'
import './writing.css'

type Props = {
  input: WritingExportPaperInput
  outline: WritingOutlineNode[]
  styles: CitationStyleSummary[]
  citationStyleId: string
  onCitationStyleChange: (styleId: string) => void
  layouts: JournalLayoutEntry[]
  selectedLayoutId: string
  onSelectLayout: (id: string) => void
  onImportTemplate: () => Promise<string>
  onDeleteLayout: (id: string) => void
  onSaveLayout: (name: string, spec: JournalLayoutSpec) => void
  onSourceApply: (draft: ParsedPaperSource) => void
  onClose: () => void
  onExport: (
    format: WritingExportFormat,
    spec: JournalLayoutSpec,
    draft: ParsedPaperSource,
    pdfBase64?: string
  ) => void
  exportBusy: WritingExportFormat | null
}

const EXPORT_FORMATS: Array<{ format: WritingExportFormat; label: string }> = [
  { format: 'docx', label: 'Word' },
  { format: 'pdf', label: 'PDF' },
  { format: 'html', label: 'HTML' },
  { format: 'tex', label: 'LaTeX' }
]

const ENGINE_KEY = 'citeweave.writing.typeset-engine.v1'
const TEMPLATE_KEY = 'citeweave.writing.typeset-template.v1'

function readStoredEngine(): TypesetEngine {
  try {
    return localStorage.getItem(ENGINE_KEY) === 'tectonic' ? 'tectonic' : 'typst'
  } catch {
    return 'typst'
  }
}

function readStoredTemplate(): TypesetTemplateId {
  try {
    const raw = localStorage.getItem(TEMPLATE_KEY)
    if (TYPESET_TEMPLATES.some((item) => item.id === raw)) return raw as TypesetTemplateId
  } catch {
    /* 忽略存储不可用 */
  }
  return 'default'
}

function twipsToMm(twips: number): number {
  return Math.round((twips / 1440) * 25.4)
}

function mmToTwips(mm: number): number {
  return Math.round((mm / 25.4) * 1440)
}

function countOutlineNodes(nodes: WritingOutlineNode[]): number {
  let total = 0
  for (const node of nodes) total += 1 + countOutlineNodes(node.children || [])
  return total
}

function assetsFromMap(map: Record<string, { name?: string; src: string; alt: string }>) {
  return Object.entries(map).map(([key, asset]) => ({
    name: asset.name || key,
    dataUrl: asset.src
  }))
}

export default function TypesetStudio({
  input,
  outline,
  styles,
  citationStyleId,
  onCitationStyleChange,
  layouts,
  selectedLayoutId,
  onSelectLayout,
  onImportTemplate,
  onDeleteLayout,
  onSaveLayout,
  onSourceApply,
  onClose,
  onExport,
  exportBusy
}: Props): JSX.Element {
  const baseEntry = useMemo(
    () => layouts.find((item) => item.id === selectedLayoutId) ?? null,
    [layouts, selectedLayoutId]
  )
  const baseKey = `${selectedLayoutId}:${JSON.stringify(baseEntry?.spec ?? null)}`
  const [draftSpec, setDraftSpec] = useState<JournalLayoutSpec>(() =>
    resolveJournalLayout(baseEntry?.spec ?? null)
  )
  const [engine, setEngine] = useState<TypesetEngine>(readStoredEngine)
  const [templateId, setTemplateId] = useState<TypesetTemplateId>(readStoredTemplate)
  const [initial] = useState(() => {
    const layout = resolveJournalLayout(baseEntry?.spec ?? null)
    const te = readStoredEngine()
    const tid = readStoredTemplate()
    const refs = input.references || []
    const built =
      te === 'typst'
        ? buildPaperTypst(input, outline || [], refs, layout, tid)
        : buildPaperSource(input, outline || [], refs)
    return {
      engine: te,
      ...built,
      draft:
        te === 'typst'
          ? parsePaperTypst(built.text, {
              images: built.images,
              references: refs,
              citeKeys: built.citeKeys
            })
          : parsePaperSource(built.text, {
              images: built.images,
              references: refs,
              citeKeys: built.citeKeys
            })
    }
  })
  const [source, setSource] = useState(initial.text)
  const draftRef = useRef<ParsedPaperSource>(initial.draft)
  const [compileResult, setCompileResult] = useState<TypesetCompileResult | null>(null)
  const [compiling, setCompiling] = useState(true)
  const [notice, setNotice] = useState('')
  const [importing, setImporting] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [pageCount, setPageCount] = useState(0)

  const imagesRef = useRef(initial.images)
  const citeKeysRef = useRef(initial.citeKeys)
  const refsRef = useRef(input.references || [])
  refsRef.current = input.references || []
  const engineRef = useRef(engine)
  engineRef.current = engine
  const templateRef = useRef(templateId)
  templateRef.current = templateId
  const specRef = useRef(draftSpec)
  specRef.current = draftSpec
  const sourceRef = useRef(source)
  sourceRef.current = source
  const appliedSourceRef = useRef(initial.text)
  const onSourceApplyRef = useRef(onSourceApply)
  onSourceApplyRef.current = onSourceApply
  const compileSeqRef = useRef(0)
  const outlineCount = useMemo(() => countOutlineNodes(outline || []), [outline])

  const parseCurrent = (text: string, te: TypesetEngine): ParsedPaperSource =>
    te === 'typst'
      ? parsePaperTypst(text, {
          images: imagesRef.current,
          references: refsRef.current,
          citeKeys: citeKeysRef.current
        })
      : parsePaperSource(text, {
          images: imagesRef.current,
          references: refsRef.current,
          citeKeys: citeKeysRef.current
        })

  /** 立即解析当前源码；若还有未回写的编辑，先回写，避免关闭 / 导出时丢掉最后几个字。 */
  const flushPendingSource = (): ParsedPaperSource => {
    const current = sourceRef.current
    const parsed = parseCurrent(current, engineRef.current)
    if (current !== appliedSourceRef.current) {
      appliedSourceRef.current = current
      draftRef.current = parsed
      onSourceApplyRef.current(parsed)
    }
    return parsed
  }

  useEffect(() => {
    return () => {
      const current = sourceRef.current
      if (current === appliedSourceRef.current) return
      appliedSourceRef.current = current
      onSourceApplyRef.current(parseCurrent(current, engineRef.current))
    }
  }, [])

  // 切换期刊版式预设时同步版式参数。
  useEffect(() => {
    setDraftSpec(resolveJournalLayout(baseEntry?.spec ?? null))
    setNotice('')
  }, [baseKey])

  // 版式参数或模板变化时，只替换源码的导言区，保留用户正文。
  useEffect(() => {
    const preamble = buildTypesetPreamble(engine, templateId, draftSpec)
    const next = replaceTypesetPreamble(engine, sourceRef.current, preamble)
    if (next !== sourceRef.current) {
      appliedSourceRef.current = next
      setSource(next)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, templateId, draftSpec])

  // 左侧源码改动：防抖解析并回写论文。
  useEffect(() => {
    if (source === appliedSourceRef.current) return
    let alive = true
    const timer = window.setTimeout(() => {
      if (!alive) return
      const parsed = parseCurrent(source, engine)
      appliedSourceRef.current = source
      draftRef.current = parsed
      onSourceApplyRef.current(parsed)
    }, 320)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, engine])

  // 源码 / 引擎 / 版式变化：调用真引擎编译出 PDF 预览。
  useEffect(() => {
    let alive = true
    const seq = ++compileSeqRef.current
    setCompiling(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const payload = {
            engine,
            source,
            assets: assetsFromMap(imagesRef.current),
            bibliography: buildTypstBibliography(refsRef.current, citeKeysRef.current)
          }
          const result = await window.api.writingTypesetCompile(payload)
          if (!alive || seq !== compileSeqRef.current || result.cancelled) return
          setCompileResult(result)
        } catch (error) {
          if (alive && seq === compileSeqRef.current) {
            setCompileResult({
              diagnostics: [],
              elapsedMs: 0,
              error: error instanceof Error ? error.message : String(error)
            })
          }
        } finally {
          if (alive && seq === compileSeqRef.current) setCompiling(false)
        }
      })()
    }, 450)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [source, engine, draftSpec, templateId, citationStyleId])

  const patchPage = (patch: Partial<JournalLayoutSpec['page']>): void => {
    setDraftSpec((previous) =>
      normalizeLayoutSpec({ ...previous, page: { ...previous.page, ...patch } })
    )
  }
  const patchBody = (patch: Partial<NonNullable<JournalLayoutSpec['styles']['body']>>): void => {
    setDraftSpec((previous) =>
      normalizeLayoutSpec({
        ...previous,
        styles: { ...previous.styles, body: { ...previous.styles.body, ...patch } }
      })
    )
  }

  const bodyStyle = draftSpec.styles.body || {}
  const marginMm = twipsToMm(draftSpec.page.marginTopTwips)
  const citeKeys = Object.values(citeKeysRef.current)

  const changeEngine = (next: TypesetEngine): void => {
    if (next === engine) return
    const parsed = flushPendingSource()
    const refs = refsRef.current
    const built =
      next === 'typst'
        ? buildPaperTypst({ ...parsed, references: refs }, outline || [], refs, draftSpec, templateId)
        : buildPaperSource({ ...parsed, references: refs }, outline || [], refs)
    imagesRef.current = built.images
    citeKeysRef.current = built.citeKeys
    appliedSourceRef.current = built.text
    setEngine(next)
    setSource(built.text)
    draftRef.current = parsed
    try {
      localStorage.setItem(ENGINE_KEY, next)
    } catch {
      /* 忽略存储不可用 */
    }
  }

  const changeTemplate = (next: TypesetTemplateId): void => {
    if (next === templateId) return
    setTemplateId(next)
    try {
      localStorage.setItem(TEMPLATE_KEY, next)
    } catch {
      /* 忽略存储不可用 */
    }
  }

  const importTemplate = async (): Promise<void> => {
    if (importing) return
    setImporting(true)
    setNotice('')
    const message = await onImportTemplate()
    setImporting(false)
    if (message) setNotice(message)
  }

  const saveAsMine = (): void => {
    const baseName = baseEntry?.name || '通用版式'
    const name = baseEntry?.source === 'custom' ? baseName : `${baseName} · 自定义`
    onSaveLayout(name, draftSpec)
    setNotice('已保存为我的模板')
  }

  const exportNow = (format: WritingExportFormat): void => {
    const parsedNow = flushPendingSource()
    onExport(
      format,
      draftSpec,
      parsedNow,
      format === 'pdf' ? compileResult?.pdf : undefined
    )
  }

  const closeStudio = (): void => {
    flushPendingSource()
    onClose()
  }

  return (
    <div className="cw-typeset-backdrop" data-typeset-studio role="dialog" aria-modal="true" aria-label="一键排版">
      <header className="cw-typeset-topbar">
        <button type="button" className="cw-typeset-btn" data-typeset-close onClick={closeStudio}>
          ← 返回编辑
        </button>
        <strong className="cw-typeset-title">排版工作室</strong>
        <div className="cw-typeset-engine" role="group" aria-label="排版引擎">
          <button
            type="button"
            className={`cw-typeset-btn ${engine === 'typst' ? 'is-active' : ''}`}
            data-typeset-engine="typst"
            title="Typst：约 1 秒增量编译，中文原生，适合即时预览"
            onClick={() => changeEngine('typst')}
          >
            Typst 预览
          </button>
          <button
            type="button"
            className={`cw-typeset-btn ${engine === 'tectonic' ? 'is-active' : ''}`}
            data-typeset-engine="tectonic"
            title="Tectonic：自包含 XeTeX，支持 IEEE / ACM 等官方 LaTeX 模板"
            onClick={() => changeEngine('tectonic')}
          >
            LaTeX 投稿
          </button>
        </div>
        <select
          className="cw-typeset-select cw-typeset-top-select"
          data-typeset-template-select
          aria-label="期刊 / 会议模板"
          title="期刊 / 会议模板"
          value={templateId}
          onChange={(event) => changeTemplate(event.target.value as TypesetTemplateId)}
        >
          {TYPESET_TEMPLATES.map((item) => (
            <option key={item.id} value={item.id} title={item.hint}>
              {item.name}
            </option>
          ))}
        </select>
        <select
          className="cw-typeset-select cw-typeset-top-select"
          data-typeset-style-select
          aria-label="引用样式"
          title="引用样式"
          value={citationStyleId}
          onChange={(event) => onCitationStyleChange(event.target.value)}
        >
          {styles.length === 0 && <option value={citationStyleId}>默认样式（GB/T 7714）</option>}
          {styles.map((style) => (
            <option key={style.id} value={style.id}>
              {styleOptionLabel(style)}
            </option>
          ))}
          {styles.length > 0 && !styles.some((style) => style.id === citationStyleId) && (
            <option value={citationStyleId}>{citationStyleId}（未安装）</option>
          )}
        </select>
        <button
          type="button"
          className={`cw-typeset-btn ${settingsOpen ? 'is-active' : ''}`}
          data-typeset-settings-toggle
          title="调整分栏、页边距、字号、行距与模板管理"
          onClick={() => setSettingsOpen((value) => !value)}
        >
          版式
        </button>
        <span className="cw-typeset-spacer" />
        {EXPORT_FORMATS.map(({ format, label }) => (
          <button
            key={format}
            type="button"
            className="cw-typeset-btn"
            data-typeset-export={format}
            disabled={exportBusy !== null}
            onClick={() => exportNow(format)}
          >
            {exportBusy === format ? '正在导出…' : `导出 ${label}`}
          </button>
        ))}
      </header>

      <div className="cw-typeset-body">
        {settingsOpen && (
          <aside className="cw-typeset-settings" data-typeset-settings aria-label="版式调整">
            <div className="cw-typeset-group-head">
              <span className="cw-typeset-label">版式调整</span>
              <button
                type="button"
                className="cw-typeset-link"
                data-typeset-reset
                onClick={() => {
                  setDraftSpec(resolveJournalLayout(baseEntry?.spec ?? null))
                  setNotice('')
                }}
              >
                恢复默认
              </button>
            </div>
            <div className="cw-typeset-grid">
              <label style={{ gridColumn: '1 / -1' }}>
                <span>版式预设（含导入的 Word 模板）</span>
                <select
                  data-typeset-layout-select
                  value={selectedLayoutId}
                  onChange={(event) => onSelectLayout(event.target.value)}
                >
                  <option value="">通用默认版式</option>
                  {layouts.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.source === 'builtin' ? '内置 · ' : '我的 · '}
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>分栏</span>
                <select
                  data-typeset-columns
                  value={draftSpec.page.columns}
                  onChange={(event) => patchPage({ columns: Number(event.target.value) })}
                >
                  <option value={1}>单栏</option>
                  <option value={2}>双栏</option>
                  <option value={3}>三栏</option>
                </select>
              </label>
              <label>
                <span>页边距（mm）</span>
                <input
                  type="number"
                  data-typeset-margin
                  min={10}
                  max={50}
                  step={1}
                  value={marginMm}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    if (!Number.isFinite(value) || value <= 0) return
                    const twips = mmToTwips(value)
                    patchPage({
                      marginTopTwips: twips,
                      marginBottomTwips: twips,
                      marginLeftTwips: twips,
                      marginRightTwips: twips
                    })
                  }}
                />
              </label>
              <label>
                <span>正文字号（pt）</span>
                <input
                  type="number"
                  data-typeset-body-size
                  min={7}
                  max={18}
                  step={0.5}
                  value={bodyStyle.sizePt ?? 12}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    if (!Number.isFinite(value)) return
                    patchBody({ sizePt: value })
                  }}
                />
              </label>
              <label>
                <span>行距</span>
                <input
                  type="number"
                  data-typeset-line-spacing
                  min={1}
                  max={3}
                  step={0.05}
                  value={bodyStyle.lineSpacing ?? 1.5}
                  onChange={(event) => {
                    const value = Number(event.target.value)
                    if (!Number.isFinite(value)) return
                    patchBody({ lineSpacing: value })
                  }}
                />
              </label>
            </div>
            <label className="cw-typeset-check">
              <input
                type="checkbox"
                data-typeset-line-numbers
                checked={draftSpec.page.lineNumbers}
                onChange={(event) => patchPage({ lineNumbers: event.target.checked })}
              />
              <span>显示行号（LaTeX）</span>
            </label>
            <button
              type="button"
              className="cw-typeset-btn is-wide"
              data-typeset-save
              onClick={saveAsMine}
            >
              保存为我的模板
            </button>
            <div className="cw-typeset-inline">
              <button
                type="button"
                className="cw-typeset-btn"
                data-typeset-import
                disabled={importing}
                onClick={() => void importTemplate()}
              >
                {importing ? '正在解析…' : '导入 Word 模板'}
              </button>
              {baseEntry && baseEntry.source !== 'builtin' && (
                <button
                  type="button"
                  className="cw-typeset-btn is-danger"
                  data-typeset-delete
                  onClick={() => onDeleteLayout(baseEntry.id)}
                >
                  删除模板
                </button>
              )}
            </div>
            {notice && (
              <div className="cw-typeset-notice" data-typeset-notice>
                {notice}
              </div>
            )}
          </aside>
        )}

        <section className="cw-typeset-source" aria-label="论文源码">
          <div className="cw-typeset-pane-head">
            <span className="cw-typeset-pane-title">
              源码 · {engine === 'typst' ? 'Typst' : 'LaTeX'}
            </span>
            <span className="cw-typeset-pane-meta" data-typeset-meta>
              {outlineCount > 0 ? `大纲联动 · ${outlineCount} 节` : '未设大纲 · 自由写作'}
            </span>
          </div>
          <LatexSourceEditor
            value={source}
            engine={engine}
            citeKeys={citeKeys}
            onChange={setSource}
          />
        </section>

        <main className="cw-typeset-preview">
          <div className="cw-typeset-pane-head is-preview">
            <span className="cw-typeset-pane-title">编译预览 · PDF</span>
            <span className="cw-typeset-pane-meta">
              {compiling ? '正在编译…' : `${engine === 'typst' ? 'Typst' : 'Tectonic'}${pageCount ? ` · ${pageCount} 页` : ''}`}
            </span>
          </div>
          <PaperPdfPreview
            pdfBase64={compileResult?.pdf}
            diagnostics={compileResult?.diagnostics}
            error={compileResult?.error}
            elapsedMs={compileResult?.elapsedMs}
            rendering={compiling}
            onStats={setPageCount}
          />
        </main>
      </div>
    </div>
  )
}
