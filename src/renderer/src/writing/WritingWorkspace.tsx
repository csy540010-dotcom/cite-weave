/**
 * 「写作」主区（仿文献库 / 文章库的文件管理风格）：
 * - 顶部工具栏：搜索、排序、新建论文；
 * - 论文列表：题目 / 作者 / 字数 / 更新时间 / 收藏，双击打开全屏写作编辑器；
 * - 右侧浮层详情：查看论文信息、开始写作、导出 Word、收藏、分类、回收站等操作。
 */
import { useMemo, useRef, useState, type ChangeEvent, type MouseEvent as ReactMouseEvent } from 'react'
import type { LibraryRecord } from '../library/LibraryView'
import type { WritingWorkspaceApi } from './useWritingWorkspace'
import {
  formatReference,
  paperWordCount,
  type WritingOutlineNode,
  type WritingPaper
} from './writingStore'
import { exportWritingPaper } from './paperExport'
import { getSelectedJournalLayout } from './journalLayouts'
import {
  listBuiltinTemplates,
  loadWritingTemplates,
  parseTemplateFile,
  saveWritingTemplates,
  serializeTemplateFile,
  type WritingTemplate
} from './writingTemplates'
import './writing.css'

type Props = {
  workspace: WritingWorkspaceApi
  /** 文献库 / 文章库记录（写作只读引用，不参与关系）。 */
  libraryRecords: LibraryRecord[]
  leftSidebarCollapsed?: boolean
  onToggleLeftSidebar?: () => void
}

type SortKey = 'updatedAt' | 'createdAt' | 'title' | 'words'

function formatTime(value: number): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function countOutlineNodes(nodes: WritingOutlineNode[] | undefined): number {
  let total = 0
  for (const node of nodes || []) {
    total += 1
    total += countOutlineNodes(node.children)
  }
  return total
}

/** 模板结构摘要：模板区域 → 章节标题路径，用于新建论文时预览模板内容。 */
function templateSectionPath(template: WritingTemplate): string {
  const titles = (template.sections || []).map((section) => section.title.trim()).filter(Boolean)
  if (titles.length === 0) return ''
  return titles.length > 6
    ? `${titles.slice(0, 6).join(' → ')} → …（共 ${titles.length} 节）`
    : titles.join(' → ')
}

function viewTitle(view: LibraryViewApiView): string {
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

type LibraryViewApiView = WritingWorkspaceApi['view']

export default function WritingWorkspace({
  workspace,
  leftSidebarCollapsed,
  onToggleLeftSidebar
}: Props) {
  const {
    visiblePapers,
    view,
    favorites,
    selectedPaper,
    setSelectedId,
    createPaper,
    openEditor,
    trashPapers,
    restorePapers,
    purgePapers,
    toggleFavorite,
    assignCollection,
    collections
  } = workspace

  const [query, setQuery] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('updatedAt')
  const [exportNotice, setExportNotice] = useState<{ text: string; path?: string; error?: boolean } | null>(null)
  const [exportBusy, setExportBusy] = useState(false)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [templates, setTemplates] = useState<WritingTemplate[]>([])
  const builtinTemplates = useMemo(() => listBuiltinTemplates(), [])
  const [templateNotice, setTemplateNotice] = useState('')
  const templateFileRef = useRef<HTMLInputElement | null>(null)

  const openTemplatePicker = (): void => {
    setTemplates(loadWritingTemplates())
    setTemplateNotice('')
    setTemplateOpen(true)
  }

  const persistTemplates = (next: WritingTemplate[]): void => {
    setTemplates(next)
    saveWritingTemplates(next)
  }

  const useTemplate = (template?: WritingTemplate): void => {
    setTemplateOpen(false)
    createPaper(template)
  }

  const exportTemplate = (template: WritingTemplate): void => {
    try {
      const blob = new Blob([serializeTemplateFile(template)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${template.name.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || '模板'}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      setTemplateNotice(`已导出模板「${template.name}」`)
    } catch {
      setTemplateNotice('导出模板失败')
    }
  }

  const importTemplates = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    let imported: WritingTemplate[] = []
    const errors: string[] = []
    for (const file of files) {
      try {
        const text = await file.text()
        const result = parseTemplateFile(text)
        if (result.error) errors.push(`${file.name}：${result.error}`)
        imported = [...imported, ...result.templates]
      } catch {
        errors.push(`${file.name}：读取失败`)
      }
    }
    if (imported.length > 0) {
      const existing = loadWritingTemplates()
      persistTemplates([...imported, ...existing])
      setTemplateNotice(`已导入 ${imported.length} 个模板${errors.length ? `（${errors.join('；')}）` : ''}`)
    } else if (errors.length > 0) {
      setTemplateNotice(errors.join('；'))
    }
  }

  const papers = useMemo(() => {
    const needle = query.trim().toLowerCase()
    const filtered = visiblePapers.filter((paper) => {
      if (!needle) return true
      return [
        paper.title,
        paper.authors,
        paper.affiliation,
        paper.abstract,
        paper.keywords.join(' '),
        paper.tags.join(' '),
        paper.collections.join(' ')
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    })
    const sorted = [...filtered]
    sorted.sort((a, b) => {
      if (sortKey === 'title') return a.title.localeCompare(b.title, 'zh-CN')
      if (sortKey === 'words') return paperWordCount(b) - paperWordCount(a)
      if (sortKey === 'createdAt') return b.createdAt - a.createdAt
      return b.updatedAt - a.updatedAt
    })
    return sorted
  }, [visiblePapers, query, sortKey])

  const isTrashView = view.kind === 'trash'

  const exportWord = async (paper: WritingPaper): Promise<void> => {
    setExportBusy(true)
    setExportNotice(null)
    const result = await exportWritingPaper(paper, 'docx', {
      layout: getSelectedJournalLayout()?.spec ?? null
    })
    setExportBusy(false)
    if (result?.canceled) return
    if (result?.error) setExportNotice({ text: `导出失败：${result.error}`, error: true })
    else if (result?.path) setExportNotice({ text: '已导出 Word：', path: result.path })
  }

  const selectRow = (event: ReactMouseEvent, paper: WritingPaper): void => {
    event.stopPropagation()
    setSelectedId(paper.id)
  }

  return (
    <div className="cw-writer-view" data-writing-workspace>
      <div className="lib-toolbar cw-writer-toolbar">
        <div className="lib-sidebar-switch-wrap">
          <button
            type="button"
            className={`lib-sidebar-switch ${leftSidebarCollapsed ? '' : 'active'}`}
            title={leftSidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
            aria-label={leftSidebarCollapsed ? '展开左侧边栏' : '收起左侧边栏'}
            onClick={() => onToggleLeftSidebar?.()}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="3" y="4" width="18" height="16" rx="2" />
              <path d="M9 4v16" />
            </svg>
          </button>
        </div>
        <div className="lib-search cw-writer-search">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索论文标题、作者、摘要、关键词…"
            aria-label="搜索论文"
          />
          {query && (
            <button type="button" className="lib-search-clear" onClick={() => setQuery('')}>
              ×
            </button>
          )}
        </div>
        <select
          className="cw-writer-sort"
          aria-label="排序"
          value={sortKey}
          onChange={(event) => setSortKey(event.target.value as SortKey)}
        >
          <option value="updatedAt">最近更新</option>
          <option value="createdAt">最新创建</option>
          <option value="title">标题 A→Z</option>
          <option value="words">字数从多到少</option>
        </select>
        <div className="lib-toolbar-spacer" />
        <span className="lib-count">{papers.length} 篇</span>
        <button
          type="button"
          className="cw-writer-new-btn"
          data-writer-action="new-paper"
          title="新建论文：空白文档或使用我的模板"
          onClick={openTemplatePicker}
        >
          ＋ 新建论文
        </button>
      </div>

      {papers.length === 0 ? (
        <div className="cw-writer-empty">
          <svg viewBox="0 0 24 24" width="46" height="46" fill="none" stroke="currentColor" strokeWidth="1.4">
            <path d="M5 3h10l4 4v14H5z" />
            <path d="M15 3v5h4M8 12h8M8 16h6" />
          </svg>
          <strong>
            {query.trim()
              ? '没有匹配的论文'
              : isTrashView
                ? '回收站是空的'
                : view.kind === 'favorite'
                  ? '还没有收藏的论文'
                  : '还没有论文'}
          </strong>
          <span>
            {isTrashView || view.kind === 'favorite'
              ? '切换左侧视图查看全部论文。'
              : '点击右上角「＋ 新建论文」，开始撰写你的论文；支持摘要、关键词、表格、图片、文献引用与 Word 导出。'}
          </span>
          {!isTrashView && view.kind !== 'favorite' && (
            <button type="button" className="cw-writer-new-btn" onClick={openTemplatePicker}>
              ＋ 新建论文
            </button>
          )}
        </div>
      ) : (
        <div className="cw-writer-table" role="table" aria-label="论文列表">
          <div className="cw-writer-table-head" role="row">
            <span className="cw-writer-col-title">题目</span>
            <span className="cw-writer-col-authors">作者</span>
            <span className="cw-writer-col-words">字数</span>
            <span className="cw-writer-col-time">更新时间</span>
            <span className="cw-writer-col-fav">收藏</span>
          </div>
          <div className="cw-writer-table-body" role="rowgroup">
            {papers.map((paper) => {
              const words = paperWordCount(paper)
              const active = selectedPaper?.id === paper.id
              return (
                <div
                  key={paper.id}
                  className={`cw-writer-row ${active ? 'is-active' : ''}`}
                  role="row"
                  data-paper-id={paper.id}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.effectAllowed = 'move'
                    event.dataTransfer.setData(
                      'application/x-citeweave-library-rows',
                      JSON.stringify([paper.id])
                    )
                    event.dataTransfer.setData('text/plain', paper.id)
                  }}
                  onClick={(event) => selectRow(event, paper)}
                  onDoubleClick={(event) => {
                    event.stopPropagation()
                    openEditor(paper)
                  }}
                >
                  <span className="cw-writer-col-title">
                    <span className="cw-writer-doc-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8">
                        <path d="M5 3h10l4 4v14H5z" />
                        <path d="M15 3v5h4M8 12h8M8 16h6" />
                      </svg>
                    </span>
                    <span className="cw-writer-row-title" title={paper.title}>
                      {paper.title || '未命名论文'}
                    </span>
                    {paper.templateName && (
                      <span className="cw-writer-row-tpl" title={`模板：${paper.templateName}`}>
                        {paper.templateName}
                      </span>
                    )}
                  </span>
                  <span className="cw-writer-col-authors">{paper.authors || '—'}</span>
                  <span className="cw-writer-col-words">{words.toLocaleString('zh-CN')}</span>
                  <span className="cw-writer-col-time">{formatTime(paper.updatedAt)}</span>
                  <span
                    className="cw-writer-col-fav"
                    onClick={(event) => {
                      event.stopPropagation()
                      toggleFavorite(paper.id)
                    }}
                  >
                    <button
                      type="button"
                      className={`lib-star ${favorites[paper.id] ? 'is-active' : ''}`}
                      title={favorites[paper.id] ? '取消收藏' : '收藏'}
                      aria-label={favorites[paper.id] ? '取消收藏' : '收藏'}
                    >
                      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                        <path
                          d="m12 3.6 2.6 5.4 5.9.8-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9L3.5 9.8l5.9-.8z"
                          fill={favorites[paper.id] ? 'currentColor' : 'none'}
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </button>
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {selectedPaper && (
        <aside className="cw-writer-detail" aria-label="论文详情">
          <div className="cw-writer-detail-head">
            <span className="cw-writer-detail-kicker">{viewTitle(view)}</span>
            <button
              type="button"
              className="cw-writer-detail-close"
              title="关闭详情"
              onClick={() => setSelectedId(null)}
            >
              ×
            </button>
          </div>
          <h2 className="cw-writer-detail-title">{selectedPaper.title || '未命名论文'}</h2>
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
                onClick={() => void exportWord(selectedPaper)}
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
      )}

      {templateOpen && (
        <div
          className="cw-writer-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setTemplateOpen(false)
          }}
        >
          <div className="cw-writer-template-modal" role="dialog" aria-modal="true" aria-label="选择模板新建论文">
            <div className="cw-writer-cite-head">
              <strong>新建论文</strong>
              <button
                type="button"
                className="cw-writer-btn"
                data-template-action="close"
                onClick={() => setTemplateOpen(false)}
              >
                ×
              </button>
            </div>
            <div className="cw-writer-template-body">
              <div className="cw-writer-template-section-head">
                <div>
                  <strong>常用模板</strong>
                </div>
              </div>
              <div className="cw-writer-template-grid">
                <button
                  type="button"
                  className="cw-writer-template-blank"
                  data-template-blank
                  onClick={() => useTemplate()}
                >
                  <strong>空白论文</strong>
                  <span>从空白页开始写作</span>
                </button>
                {builtinTemplates.map((template) => (
                  <div key={template.id} className="cw-writer-template-card" data-template-id={template.id}>
                    <div className="cw-writer-template-info">
                      <strong>{template.name}</strong>
                      <p>{template.description}</p>
                      {templateSectionPath(template) && (
                        <span className="cw-writer-template-struct" title={templateSectionPath(template)}>
                          {templateSectionPath(template)}
                        </span>
                      )}
                    </div>
                    <div className="cw-writer-template-actions">
                      <button
                        type="button"
                        className="cw-writer-btn primary"
                        data-template-use
                        onClick={() => useTemplate(template)}
                      >
                        使用
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <div className="cw-writer-template-section-head">
                <div>
                  <strong>我的模板</strong>
                  {templates.length > 0 && <span>{templates.length} 个</span>}
                </div>
                <button
                  type="button"
                  className="cw-writer-btn"
                  data-template-action="import"
                  title="从 JSON 模板文件导入"
                  onClick={() => templateFileRef.current?.click()}
                >
                  导入模板
                </button>
                <input
                  ref={templateFileRef}
                  type="file"
                  accept=".json,application/json"
                  multiple
                  hidden
                  data-template-import-input
                  onChange={(event) => void importTemplates(event)}
                />
              </div>
              {templateNotice && (
                <div className="cw-writer-template-notice" data-template-notice>
                  {templateNotice}
                </div>
              )}
              {templates.length === 0 ? (
                <p className="cw-writer-template-empty">
                  在写作编辑器点「存为模板」，即可保存自己的论文结构。
                </p>
              ) : (
                <div className="cw-writer-template-list">
                  {templates.map((template) => (
                    <div key={template.id} className="cw-writer-template-card" data-template-id={template.id}>
                      <div className="cw-writer-template-info">
                        <strong>{template.name}</strong>
                        {template.description && <p>{template.description}</p>}
                        {templateSectionPath(template) && (
                          <span className="cw-writer-template-struct" title={templateSectionPath(template)}>
                            {templateSectionPath(template)}
                          </span>
                        )}
                      </div>
                      <div className="cw-writer-template-actions">
                        <button
                          type="button"
                          className="cw-writer-btn primary"
                          data-template-use
                          onClick={() => useTemplate(template)}
                        >
                          使用
                        </button>
                        <button
                          type="button"
                          className="cw-writer-btn"
                          data-template-export
                          onClick={() => exportTemplate(template)}
                        >
                          导出
                        </button>
                        <button
                          type="button"
                          className="cw-writer-btn"
                          data-template-delete
                          onClick={() => {
                            const next = loadWritingTemplates().filter((item) => item.id !== template.id)
                            persistTemplates(next)
                            setTemplateNotice(`已删除模板「${template.name}」`)
                          }}
                        >
                          删除
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

