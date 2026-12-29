/**
 * 排版工作室（Overleaf 风格：左侧源码 / 右侧编译预览）：
 * - 左侧源码以 LaTeX 子集展示论文，并按大纲（思维导图同源）生成章节，可直接在章节下填写内容；
 *   源码改动会实时解析回论文正文与标题等字段，并同步到右侧排版预览；
 * - 右侧按当前期刊/会议模板、引用样式与版式参数实时预览；
 * - 顶部可切换模板与引用样式、展开版式调整，并导出 Word / PDF / HTML / LaTeX。
 */
import { useEffect, useMemo, useRef, useState, type JSX } from 'react'
import type { CitationStyleSummary } from '../../../shared/citationTypes'
import type { WritingExportFormat } from '../../../shared/writingTypes'
import {
  normalizeLayoutSpec,
  resolveJournalLayout,
  type JournalLayoutSpec
} from '../../../shared/journalLayout'
import {
  buildExportPaper,
  buildPaperHtml,
  prepareWritingExport,
  type WritingExportPaperInput
} from './paperExport'
import {
  buildPaperSource,
  parsePaperSource,
  type ParsedPaperSource
} from './paperSource'
import type { WritingOutlineNode } from './writingStore'
import type { JournalLayoutEntry } from './journalLayouts'
import { styleOptionLabel } from './writingCitations'
import './writing.css'

type Props = {
  input: WritingExportPaperInput
  /** 论文大纲（思维导图同源）；用于生成左侧章节骨架。 */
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
  /** 源码编辑后回写论文（标题、作者、摘要、关键词、正文）。 */
  onSourceApply: (draft: ParsedPaperSource) => void
  onClose: () => void
  onExport: (format: WritingExportFormat, spec: JournalLayoutSpec, draft: ParsedPaperSource) => void
  exportBusy: WritingExportFormat | null
}

const EXPORT_FORMATS: Array<{ format: WritingExportFormat; label: string }> = [
  { format: 'docx', label: 'Word' },
  { format: 'pdf', label: 'PDF' },
  { format: 'html', label: 'HTML' },
  { format: 'tex', label: 'LaTeX' }
]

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
  const [initial] = useState(() => {
    const built = buildPaperSource(input, outline || [], input.references || [])
    return {
      ...built,
      draft: parsePaperSource(built.text, {
        images: built.images,
        references: input.references || [],
        citeKeys: built.citeKeys
      })
    }
  })
  const [source, setSource] = useState(initial.text)
  const [draft, setDraft] = useState<ParsedPaperSource>(initial.draft)
  const [previewHtml, setPreviewHtml] = useState('')
  const [notice, setNotice] = useState('')
  const [importing, setImporting] = useState(false)
  const [rendering, setRendering] = useState(true)
  const [settingsOpen, setSettingsOpen] = useState(false)

  const imagesRef = useRef(initial.images)
  const citeKeysRef = useRef(initial.citeKeys)
  const refsRef = useRef(input.references || [])
  refsRef.current = input.references || []
  const sourceRef = useRef(source)
  sourceRef.current = source
  const appliedSourceRef = useRef(initial.text)
  const onSourceApplyRef = useRef(onSourceApply)
  onSourceApplyRef.current = onSourceApply
  const outlineCount = useMemo(() => countOutlineNodes(outline || []), [outline])

  /** 立即解析当前源码；若还有未回写的编辑，先回写，避免关闭 / 导出时丢掉最后几个字。 */
  const flushPendingSource = (): ParsedPaperSource => {
    const current = sourceRef.current
    const parsed = parsePaperSource(current, {
      images: imagesRef.current,
      references: refsRef.current,
      citeKeys: citeKeysRef.current
    })
    if (current !== appliedSourceRef.current) {
      appliedSourceRef.current = current
      setDraft(parsed)
      onSourceApplyRef.current(parsed)
    }
    return parsed
  }

  // 关闭工作室时兜底回写尚未解析的源码。
  useEffect(() => {
    return () => {
      const current = sourceRef.current
      if (current === appliedSourceRef.current) return
      appliedSourceRef.current = current
      const parsed = parsePaperSource(current, {
        images: imagesRef.current,
        references: refsRef.current,
        citeKeys: citeKeysRef.current
      })
      onSourceApplyRef.current(parsed)
    }
  }, [])

  // 切换模板时回到该模板的原始版式。
  useEffect(() => {
    setDraftSpec(resolveJournalLayout(baseEntry?.spec ?? null))
    setNotice('')
  }, [baseKey])

  // 左侧源码改动：防抖解析并回写论文。
  useEffect(() => {
    if (source === appliedSourceRef.current) return
    let alive = true
    const timer = window.setTimeout(() => {
      if (!alive) return
      const parsed = parsePaperSource(source, {
        images: imagesRef.current,
        references: refsRef.current,
        citeKeys: citeKeysRef.current
      })
      appliedSourceRef.current = source
      setDraft(parsed)
      onSourceApplyRef.current(parsed)
    }, 320)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [source])

  // 草稿 / 版式 / 引用样式变化时刷新右侧编译预览。
  useEffect(() => {
    let alive = true
    setRendering(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const paperInput: WritingExportPaperInput = {
            ...draft,
            references: refsRef.current,
            citationStyleId,
            citationLocale: input.citationLocale,
            citationMarkerMode: input.citationMarkerMode
          }
          const prepared = await prepareWritingExport(paperInput)
          const exportPaper = buildExportPaper(paperInput, prepared)
          const html = buildPaperHtml(exportPaper, draftSpec)
          if (alive) setPreviewHtml(html)
        } catch {
          if (alive) setPreviewHtml('')
        } finally {
          if (alive) setRendering(false)
        }
      })()
    }, 180)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [
    draft,
    draftSpec,
    citationStyleId,
    input.citationLocale,
    input.citationMarkerMode,
    input.references
  ])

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
    onExport(format, draftSpec, parsedNow)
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
        <select
          className="cw-typeset-select cw-typeset-top-select"
          data-typeset-layout-select
          aria-label="期刊 / 会议模板"
          title="期刊 / 会议模板"
          value={selectedLayoutId}
          onChange={(event) => onSelectLayout(event.target.value)}
        >
          <option value="">通用默认版式</option>
          <optgroup label="内置预设">
            {layouts
              .filter((item) => item.source === 'builtin')
              .map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
          </optgroup>
          {layouts.some((item) => item.source !== 'builtin') && (
            <optgroup label="我的模板">
              {layouts
                .filter((item) => item.source !== 'builtin')
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
            </optgroup>
          )}
        </select>
        <select
          className="cw-typeset-select cw-typeset-top-select"
          data-typeset-style-select
          aria-label="引用样式"
          title="引用样式"
          value={citationStyleId}
          onChange={(event) => onCitationStyleChange(event.target.value)}
        >
          {styles.length === 0 && (
            <option value={citationStyleId}>默认样式（GB/T 7714）</option>
          )}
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
              <span>显示行号</span>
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
            <span className="cw-typeset-pane-title">源码</span>
            <span className="cw-typeset-pane-meta" data-typeset-meta>
              {outlineCount > 0 ? `大纲联动 · ${outlineCount} 节` : '未设大纲 · 自由写作'}
            </span>
          </div>
          <textarea
            className="cw-typeset-editor"
            data-typeset-source
            value={source}
            spellCheck={false}
            aria-label="论文源码"
            placeholder={'按大纲填写内容，例如：\n\\section{引言}\n研究背景与问题……'}
            onChange={(event) => setSource(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Tab') return
              event.preventDefault()
              const el = event.currentTarget
              const start = el.selectionStart ?? 0
              const end = el.selectionEnd ?? 0
              const next = `${source.slice(0, start)}  ${source.slice(end)}`
              setSource(next)
              window.requestAnimationFrame(() => {
                el.selectionStart = start + 2
                el.selectionEnd = start + 2
              })
            }}
          />
        </section>

        <main className="cw-typeset-preview">
          <div className="cw-typeset-pane-head is-preview">
            <span className="cw-typeset-pane-title">编译预览</span>
            <span className="cw-typeset-pane-meta">{rendering ? '正在编译…' : '实时更新'}</span>
          </div>
          <div className="cw-typeset-preview-stage">
            {previewHtml ? (
              <iframe
                className="cw-typeset-frame"
                data-typeset-preview
                title="排版预览"
                srcDoc={previewHtml}
                sandbox=""
              />
            ) : (
              <div className="cw-typeset-empty">{rendering ? '正在生成预览…' : '暂无预览'}</div>
            )}
          </div>
        </main>
      </div>
    </div>
  )
}
