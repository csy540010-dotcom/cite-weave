/**
 * 写作条目详情面板：渲染在 App 的全局右侧边栏（与文献库 / 文章库同一套浮动侧栏，
 * 宽度可拖动、与右侧工具条对齐），支持直接重命名论文、收藏、分类、导出与回收站操作。
 */
import { useState } from 'react'
import type { WritingWorkspaceApi } from './useWritingWorkspace'
import { formatReference, paperWordCount, type WritingOutlineNode } from './writingStore'
import { exportWritingPaper } from './paperExport'
import { getSelectedJournalLayout } from './journalLayouts'
import './writing.css'

type Props = {
  workspace: WritingWorkspaceApi
  /** 点 × 关闭详情（默认仅清空选中）。 */
  onClose?: () => void
}

function countOutlineNodes(nodes: WritingOutlineNode[] | undefined): number {
  let total = 0
  for (const node of nodes || []) {
    total += 1
    total += countOutlineNodes(node.children)
  }
  return total
}

function formatTime(value: number): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function viewTitle(view: WritingWorkspaceApi['view']): string {
  switch (view.kind) {
    case 'favorite':
      return '收藏'
    case 'trash':
      return '回收站'
    case 'recent':
      return '最近编辑'
    case 'collection':
      return view.name
    case 'tag':
      return `# ${view.name}`
    case 'uncategorized':
      return '未分类'
    case 'all':
    default:
      return '全部论文'
  }
}

export default function WritingDetail({ workspace, onClose }: Props) {
  const {
    selectedPaper,
    setSelectedId,
    updatePaper,
    openEditor,
    trashPapers,
    restorePapers,
    purgePapers,
    toggleFavorite,
    assignCollection,
    favorites,
    collections,
    view
  } = workspace
  const [exportBusy, setExportBusy] = useState(false)
  const [exportNotice, setExportNotice] = useState<{ text: string; path?: string; error?: boolean } | null>(null)

  if (!selectedPaper) {
    return (
      <div className="detail-empty-hint" data-writer-detail-empty>
        <div className="detail-empty-hint-icon">✎</div>
        <strong>尚未选择论文</strong>
        <span>在中间的论文列表中单击任意一条，即可在这里查看详情、重命名或继续写作。</span>
      </div>
    )
  }

  const exportWord = async (): Promise<void> => {
    setExportBusy(true)
    setExportNotice(null)
    const result = await exportWritingPaper(selectedPaper, 'docx', {
      layout: getSelectedJournalLayout()?.spec ?? null
    })
    setExportBusy(false)
    if (result?.canceled) return
    if (result?.error) setExportNotice({ text: `导出失败：${result.error}`, error: true })
    else if (result?.path) setExportNotice({ text: '已导出 Word：', path: result.path })
  }

  return (
    <aside className="cw-writer-detail cw-writer-detail-inline" aria-label="论文详情" data-writer-detail>
      <div className="cw-writer-detail-head">
        <span className="cw-writer-detail-kicker">{viewTitle(view)}</span>
        <button
          type="button"
          className="cw-writer-detail-close"
          title="关闭详情"
          onClick={() => {
            if (onClose) onClose()
            else setSelectedId(null)
          }}
        >
          ×
        </button>
      </div>
      <input
        className="cw-writer-detail-title-input"
        data-writer-detail-title
        type="text"
        value={selectedPaper.title}
        placeholder="未命名论文（点击命名）"
        aria-label="论文名称"
        title="点击直接修改论文名称"
        onChange={(event) => updatePaper(selectedPaper.id, { title: event.target.value })}
      />
      <div className="cw-writer-detail-meta">
        <span>{paperWordCount(selectedPaper).toLocaleString('zh-CN')} 字</span>
        <span>更新于 {formatTime(selectedPaper.updatedAt)}</span>
      </div>

      <div className="cw-writer-detail-actions">
        {!selectedPaper.trashedAt ? (
          <button
            type="button"
            className="cw-writer-btn primary"
            data-writer-detail="edit"
            onClick={() => openEditor(selectedPaper)}
          >
            开始写作
          </button>
        ) : (
          <button
            type="button"
            className="cw-writer-btn primary"
            onClick={() => restorePapers([selectedPaper.id])}
          >
            恢复
          </button>
        )}
        {!selectedPaper.trashedAt && (
          <button
            type="button"
            className="cw-writer-btn"
            data-writer-detail="export-word"
            disabled={exportBusy}
            onClick={() => void exportWord()}
          >
            {exportBusy ? '正在导出…' : '导出 Word'}
          </button>
        )}
        {!selectedPaper.trashedAt && (
          <button
            type="button"
            className={`cw-writer-btn ${favorites[selectedPaper.id] ? 'is-active' : ''}`}
            onClick={() => toggleFavorite(selectedPaper.id)}
          >
            {favorites[selectedPaper.id] ? '★ 已收藏' : '☆ 收藏'}
          </button>
        )}
        {selectedPaper.trashedAt ? (
          <button
            type="button"
            className="cw-writer-btn danger"
            onClick={() => purgePapers([selectedPaper.id])}
          >
            彻底删除
          </button>
        ) : (
          <button
            type="button"
            className="cw-writer-btn danger"
            onClick={() => trashPapers([selectedPaper.id])}
          >
            移入回收站
          </button>
        )}
      </div>
      {exportNotice && (
        <div className={`cw-writer-detail-notice ${exportNotice.error ? 'is-error' : ''}`}>
          {exportNotice.text}
          {exportNotice.path && <code>{exportNotice.path}</code>}
        </div>
      )}

      {(selectedPaper.templateName ||
        (selectedPaper.templateSections?.length ?? 0) > 0 ||
        (selectedPaper.outline?.length ?? 0) > 0) && (
        <section className="cw-writer-detail-section">
          <h3>写作结构</h3>
          <div className="cw-writer-detail-struct">
            {selectedPaper.templateName && (
              <span className="cw-writer-chip template" title="使用的模板">
                模板 · {selectedPaper.templateName}
              </span>
            )}
            <span className="cw-writer-chip">
              模板区域 {selectedPaper.templateSections?.length ?? 0}
            </span>
            <span className="cw-writer-chip">
              大纲节点 {countOutlineNodes(selectedPaper.outline)}
            </span>
          </div>
          {(selectedPaper.templateSections?.length ?? 0) > 0 && (
            <ol className="cw-writer-detail-sections">
              {(selectedPaper.templateSections ?? []).slice(0, 8).map((section) => (
                <li key={section.id}>{section.title || '未命名章节'}</li>
              ))}
            </ol>
          )}
          {(selectedPaper.templateSections?.length ?? 0) > 8 && (
            <p className="cw-writer-detail-muted">
              还有 {(selectedPaper.templateSections?.length ?? 0) - 8} 个区域…
            </p>
          )}
        </section>
      )}

      <section className="cw-writer-detail-section">
        <h3>作者</h3>
        <p>{selectedPaper.authors || '未填写'}</p>
        {selectedPaper.affiliation && <p className="cw-writer-detail-muted">{selectedPaper.affiliation}</p>}
      </section>

      <section className="cw-writer-detail-section">
        <h3>摘要</h3>
        <p className="cw-writer-detail-abstract">
          {selectedPaper.abstract.trim() || '尚未填写摘要'}
        </p>
      </section>

      {selectedPaper.keywords.length > 0 && (
        <section className="cw-writer-detail-section">
          <h3>关键词</h3>
          <div className="cw-writer-detail-chips">
            {selectedPaper.keywords.map((keyword) => (
              <span key={keyword} className="cw-writer-chip keyword">
                {keyword}
              </span>
            ))}
          </div>
        </section>
      )}

      {selectedPaper.references.length > 0 && (
        <section className="cw-writer-detail-section">
          <h3>参考文献（{selectedPaper.references.length}）</h3>
          <ol className="cw-writer-detail-refs">
            {selectedPaper.references.slice(0, 5).map((ref) => (
              <li key={ref.id}>{formatReference(ref)}</li>
            ))}
          </ol>
          {selectedPaper.references.length > 5 && (
            <p className="cw-writer-detail-muted">还有 {selectedPaper.references.length - 5} 条…</p>
          )}
        </section>
      )}

      {!selectedPaper.trashedAt && (
        <section className="cw-writer-detail-section">
          <h3>分类</h3>
          {collections.length === 0 ? (
            <p className="cw-writer-detail-muted">暂无分类，可在左侧文件管理栏新建分类后拖入论文。</p>
          ) : (
            <div className="cw-writer-detail-collections">
              {collections.map((name) => {
                const included = selectedPaper.collections.includes(name)
                return (
                  <button
                    key={name}
                    type="button"
                    className={`cw-writer-chip collection ${included ? 'is-active' : ''}`}
                    title={included ? `从「${name}」移出` : `归入分类「${name}」`}
                    onClick={() => assignCollection([selectedPaper.id], included ? null : name)}
                  >
                    {name}
                  </button>
                )
              })}
            </div>
          )}
        </section>
      )}
    </aside>
  )
}
