/**
 * 导出中心：
 * - 选择导出范围（文献库 / 文章库 / 全部）
 * - 选择题录格式（BibTeX、RIS、EndNote 题录、CSL-JSON、Markdown、CSV）
 * - 选择仅导出题录文件，或连同 PDF / 文章图片一起导出到文件夹
 */
import { useMemo, useState } from 'react'
import type { ExportFormat, ExportMode, ExportRunResult } from '../../../shared/exportTypes'
import type { LibraryRecord } from '../library/LibraryView'
import {
  EXPORT_FORMATS,
  buildExportContent,
  buildExportItems,
  exportFormatMeta
} from './exportFormats'
import './export.css'

type ExportScope = 'all' | 'literature' | 'articles'

type Props = {
  literatureRecords: LibraryRecord[]
  articleRecords: LibraryRecord[]
}

export default function ExportPage({ literatureRecords, articleRecords }: Props) {
  const [scope, setScope] = useState<ExportScope>('all')
  const [format, setFormat] = useState<ExportFormat>('bibtex')
  const [mode, setMode] = useState<ExportMode>('metadata')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(null)
  const [result, setResult] = useState<ExportRunResult | null>(null)

  const activeLiterature = useMemo(
    () => literatureRecords.filter((record) => !record.trashedAt),
    [literatureRecords]
  )
  const activeArticles = useMemo(
    () => articleRecords.filter((record) => !record.trashedAt),
    [articleRecords]
  )
  const selectedRecords = useMemo(() => {
    if (scope === 'literature') return activeLiterature
    if (scope === 'articles') return activeArticles
    return [...activeLiterature, ...activeArticles]
  }, [scope, activeLiterature, activeArticles])

  const items = useMemo(() => buildExportItems(selectedRecords), [selectedRecords])
  const attachmentCount = useMemo(
    () => items.reduce((sum, item) => sum + item.attachments.length, 0),
    [items]
  )
  const effectiveMode: ExportMode = mode === 'with-attachments' && attachmentCount > 0 ? mode : 'metadata'
  const formatMeta = exportFormatMeta(format)

  const runExport = async () => {
    if (busy || items.length === 0) return
    setBusy(true)
    setNotice(null)
    setResult(null)
    try {
      const built = buildExportContent(format, items)
      const attachments =
        effectiveMode === 'with-attachments'
          ? items.flatMap((item) => item.attachments)
          : []
      const response = await window.api.exportRun({
        format,
        mode: effectiveMode,
        content: built.content,
        fileName: built.fileName,
        filterName: built.filterName,
        recordCount: items.length,
        attachments,
        bom: built.bom
      })
      if (response.canceled) {
        setNotice({ kind: 'info', text: '已取消导出，未写入任何文件。' })
        return
      }
      if (response.error) {
        setNotice({ kind: 'error', text: response.error })
        return
      }
      setResult(response)
      const skipped = response.skippedAttachments > 0 ? `，跳过 ${response.skippedAttachments} 个缺失附件` : ''
      setNotice({
        kind: 'success',
        text:
          response.kind === 'folder'
            ? `已导出 ${response.recordCount} 条记录与 ${response.attachmentCount} 个附件${skipped}。`
            : `已导出 ${response.recordCount} 条记录（${formatMeta.label}）。`
      })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  const reveal = () => {
    if (result?.path) void window.api.exportReveal(result.path)
  }

  return (
    <div className="cw-export-page">
      <div className="cw-export-inner">
        <header className="cw-export-head">
          <h1>导出</h1>
        </header>

        <section className="cw-export-card">
          <div className="cw-export-card-head">
            <h2>导出范围</h2>
            <span>共 {items.length} 条记录</span>
          </div>
          <div className="cw-export-options" role="radiogroup" aria-label="导出范围">
            {(
              [
                ['all', '全部', 0],
                ['literature', '文献库', activeLiterature.length],
                ['articles', '文章库', activeArticles.length]
              ] as Array<[ExportScope, string, number]>
            ).map(([id, label, count]) => (
              <label key={id} className={`cw-export-option ${scope === id ? 'active' : ''}`}>
                <input
                  type="radio"
                  name="export-scope"
                  checked={scope === id}
                  onChange={() => setScope(id)}
                />
                <span className="cw-export-option-main">
                  <strong>
                    {label}
                    {id === 'all' ? `（${activeLiterature.length + activeArticles.length}）` : `（${count}）`}
                  </strong>
                </span>
              </label>
            ))}
          </div>
        </section>

        <section className="cw-export-card">
          <div className="cw-export-card-head">
            <h2>文件格式</h2>
            <span>当前：{formatMeta.label}（.{formatMeta.ext}）</span>
          </div>
          <div className="cw-export-formats" role="radiogroup" aria-label="导出格式">
            {EXPORT_FORMATS.map((meta) => (
              <label
                key={meta.id}
                className={`cw-export-format ${format === meta.id ? 'active' : ''}`}
              >
                <input
                  type="radio"
                  name="export-format"
                  checked={format === meta.id}
                  onChange={() => setFormat(meta.id)}
                />
                <span className="cw-export-format-title">
                  <strong>{meta.label}</strong>
                  <code>.{meta.ext}</code>
                </span>
                <small>{meta.description}</small>
              </label>
            ))}
          </div>
        </section>

        <section className="cw-export-card">
          <div className="cw-export-card-head">
            <h2>附件</h2>
            <span>
              可导出附件 {attachmentCount} 个
              {attachmentCount === 0 ? '（所选范围没有 PDF 或图片）' : '（PDF 与文章图片）'}
            </span>
          </div>
          <div className="cw-export-options" role="radiogroup" aria-label="附件导出方式">
            <label className={`cw-export-option ${effectiveMode === 'metadata' ? 'active' : ''}`}>
              <input
                type="radio"
                name="export-mode"
                checked={effectiveMode === 'metadata'}
                onChange={() => setMode('metadata')}
              />
              <span className="cw-export-option-main">
                <strong>仅导出文件</strong>
              </span>
            </label>
            <label
              className={`cw-export-option ${effectiveMode === 'with-attachments' ? 'active' : ''} ${attachmentCount === 0 ? 'disabled' : ''}`}
            >
              <input
                type="radio"
                name="export-mode"
                checked={effectiveMode === 'with-attachments'}
                disabled={attachmentCount === 0}
                onChange={() => setMode('with-attachments')}
              />
              <span className="cw-export-option-main">
                <strong>导出文件和附件</strong>
                {attachmentCount > 0 && <small>{attachmentCount} 个附件</small>}
              </span>
            </label>
          </div>
        </section>

        <div className="cw-export-actions">
          <button
            type="button"
            className="cw-export-submit"
            disabled={busy || items.length === 0}
            onClick={() => void runExport()}
          >
            {busy ? '正在导出…' : effectiveMode === 'with-attachments' ? '导出文件和附件' : '导出文件'}
          </button>
          <span className="cw-export-summary">
            将导出 {items.length} 条记录 · {formatMeta.label}（.{formatMeta.ext}）
            {effectiveMode === 'with-attachments' ? ` · ${attachmentCount} 个附件` : ''}
          </span>
        </div>

        {notice && (
          <div className={`cw-export-notice ${notice.kind}`} role="status">
            <span>{notice.text}</span>
            {result && result.kind === 'folder' && (
              <button type="button" className="cw-export-link-btn" onClick={reveal}>
                打开所在文件夹
              </button>
            )}
          </div>
        )}

        {result && (
          <div className="cw-export-result">
            <div className="cw-export-result-row">
              <span>导出位置</span>
              <code title={result.path}>{result.path}</code>
            </div>
            <div className="cw-export-result-row">
              <span>导出内容</span>
              <span>
                {result.recordCount} 条记录
                {result.kind === 'folder'
                  ? ` · ${result.attachmentCount} 个附件${result.skippedAttachments > 0 ? ` · 跳过 ${result.skippedAttachments} 个` : ''}`
                  : ' · 仅题录文件'}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
