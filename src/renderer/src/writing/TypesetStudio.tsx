/**
 * 一键排版工作室：
 * - 左侧选期刊/会议模板与引用样式，并可微调版式（分栏、页边距、正文字号、行距、行号）；
 * - 右侧按当前论文与排版参数实时预览；
 * - 顶部直接导出 Word / PDF / HTML（Word 文档保持可继续编辑）。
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
import type { JournalLayoutEntry } from './journalLayouts'
import { styleOptionLabel } from './writingCitations'
import './writing.css'

type Props = {
  input: WritingExportPaperInput
  styles: CitationStyleSummary[]
  citationStyleId: string
  onCitationStyleChange: (styleId: string) => void
  layouts: JournalLayoutEntry[]
  selectedLayoutId: string
  onSelectLayout: (id: string) => void
  onImportTemplate: () => Promise<string>
  onDeleteLayout: (id: string) => void
  onSaveLayout: (name: string, spec: JournalLayoutSpec) => void
  onClose: () => void
  onExport: (format: WritingExportFormat, spec: JournalLayoutSpec) => void
  exportBusy: WritingExportFormat | null
}

function twipsToMm(twips: number): number {
  return Math.round((twips / 1440) * 25.4)
}

function mmToTwips(mm: number): number {
  return Math.round((mm / 25.4) * 1440)
}

export default function TypesetStudio({
  input,
  styles,
  citationStyleId,
  onCitationStyleChange,
  layouts,
  selectedLayoutId,
  onSelectLayout,
  onImportTemplate,
  onDeleteLayout,
  onSaveLayout,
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
  const [previewHtml, setPreviewHtml] = useState('')
  const [notice, setNotice] = useState('')
  const [importing, setImporting] = useState(false)
  const [rendering, setRendering] = useState(false)
  const inputRef = useRef(input)
  inputRef.current = input

  // 切换模板时回到该模板的原始版式。
  useEffect(() => {
    setDraftSpec(resolveJournalLayout(baseEntry?.spec ?? null))
    setNotice('')
  }, [baseKey])

  // 论文 / 引用样式 / 排版参数变化时刷新预览。
  useEffect(() => {
    let alive = true
    setRendering(true)
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const prepared = await prepareWritingExport(inputRef.current)
          const exportPaper = buildExportPaper(inputRef.current, prepared)
          const html = buildPaperHtml(exportPaper, draftSpec)
          if (alive) setPreviewHtml(html)
        } catch {
          if (alive) setPreviewHtml('')
        } finally {
          if (alive) setRendering(false)
        }
      })()
    }, 200)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [input, draftSpec, citationStyleId])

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

  return (
    <div className="cw-typeset-backdrop" data-typeset-studio role="dialog" aria-modal="true" aria-label="一键排版">
      <header className="cw-typeset-topbar">
        <button type="button" className="cw-typeset-btn" data-typeset-close onClick={onClose}>
          ← 返回编辑
        </button>
        <strong className="cw-typeset-title">一键排版</strong>
        <span className="cw-typeset-spacer" />
        {(['docx', 'pdf', 'html'] as WritingExportFormat[]).map((format) => (
          <button
            key={format}
            type="button"
            className="cw-typeset-btn primary"
            data-typeset-export={format}
            disabled={exportBusy !== null}
            onClick={() => onExport(format, draftSpec)}
          >
            {exportBusy === format
              ? '正在导出…'
              : format === 'docx'
                ? '导出 Word'
                : format === 'pdf'
                  ? '导出 PDF'
                  : '导出 HTML'}
          </button>
        ))}
      </header>

      <div className="cw-typeset-body">
        <aside className="cw-typeset-side">
          <section className="cw-typeset-group">
            <label className="cw-typeset-label" htmlFor="cw-typeset-layout">
              期刊 / 会议模板
            </label>
            <select
              id="cw-typeset-layout"
              className="cw-typeset-select"
              data-typeset-layout-select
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
                  删除
                </button>
              )}
            </div>
          </section>

          <section className="cw-typeset-group">
            <label className="cw-typeset-label" htmlFor="cw-typeset-style">
              引用样式
            </label>
            <select
              id="cw-typeset-style"
              className="cw-typeset-select"
              data-typeset-style-select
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
          </section>

          <section className="cw-typeset-group">
            <div className="cw-typeset-group-head">
              <span className="cw-typeset-label">排版调整</span>
              <button
                type="button"
                className="cw-typeset-link"
                data-typeset-reset
                onClick={() => {
                  setDraftSpec(resolveJournalLayout(baseEntry?.spec ?? null))
                  setNotice('')
                }}
              >
                恢复模板默认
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
            {notice && (
              <div className="cw-typeset-notice" data-typeset-notice>
                {notice}
              </div>
            )}
          </section>
        </aside>

        <main className="cw-typeset-preview">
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
        </main>
      </div>
    </div>
  )
}
