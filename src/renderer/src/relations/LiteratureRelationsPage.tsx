/**
 * 侧边栏独立模块「关联」：
 * - 文献（浅紫色）与文章（黄色）同为节点，按共享关键词 / 标签 / 作者 / 分类 / 期刊或来源，
 *   以及正文相互提及标题或 DOI 自动连线；
 * - Obsidian 风格网络图：拖拽节点、空白平移、滚轮缩放、悬停高亮邻居；
 * - 右侧展示选中节点的元数据与关联列表，可跳转关联节点、打开阅读器/文章或到对应库查看。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LibraryRecord } from '../library/LibraryView'
import LiteratureRelationGraph from './LiteratureRelationGraph'
import {
  buildLiteratureEdges,
  buildLiteratureNodes,
  literatureMatchesQuery
} from './literatureRelations'
import './relations.css'

type Props = {
  records: LibraryRecord[]
  onOpenReader: (record: LibraryRecord) => void
  /** 打开文章：进入文章全屏编辑视图。未提供时回退到 onOpenReader。 */
  onOpenArticle?: (record: LibraryRecord) => void
  /** 到对应库查看：文献库或文章库（由 App 按记录类型分流）。 */
  onOpenInLibrary?: (record: LibraryRecord) => void
}

export default function LiteratureRelationsPage({
  records,
  onOpenReader,
  onOpenArticle,
  onOpenInLibrary
}: Props) {
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  // 关联列表项：单击延迟切换选中，双击直接打开。
  // 若单击立即切换选中，列表会先随新选中项重渲染，原按钮被卸载导致双击事件无法触发。
  const relatedClickTimerRef = useRef<number | null>(null)
  const clearRelatedClickTimer = () => {
    if (relatedClickTimerRef.current !== null) {
      window.clearTimeout(relatedClickTimerRef.current)
      relatedClickTimerRef.current = null
    }
  }
  useEffect(() => clearRelatedClickTimer, [])

  const allNodes = useMemo(() => buildLiteratureNodes(records), [records])
  const filteredNodes = useMemo(
    () => allNodes.filter((node) => literatureMatchesQuery(node, query)),
    [allNodes, query]
  )
  const edges = useMemo(() => buildLiteratureEdges(filteredNodes), [filteredNodes])
  const selected = filteredNodes.find((node) => node.id === selectedId) ?? null

  const related = useMemo(() => {
    if (!selectedId) return []
    const byId = new Map(filteredNodes.map((node) => [node.id, node]))
    return edges
      .filter((edge) => edge.a === selectedId || edge.b === selectedId)
      .map((edge) => {
        const otherId = edge.a === selectedId ? edge.b : edge.a
        const node = byId.get(otherId)
        return node ? { node, shared: edge.shared, weight: edge.weight } : null
      })
      .filter((item): item is { node: (typeof filteredNodes)[number]; shared: string[]; weight: number } =>
        Boolean(item)
      )
      .sort((x, y) => y.weight - x.weight)
  }, [filteredNodes, edges, selectedId])

  const selectById = (id: string) => {
    setSelectedId(id)
  }

  const openNodeById = (id: string) => {
    clearRelatedClickTimer()
    const node = filteredNodes.find((item) => item.id === id)
    if (!node) return
    setSelectedId(id)
    if (node.kind === 'article') {
      if (onOpenArticle) onOpenArticle(node.record)
      else onOpenReader(node.record)
    } else {
      onOpenReader(node.record)
    }
  }

  const handleRelatedClick = (id: string) => {
    clearRelatedClickTimer()
    relatedClickTimerRef.current = window.setTimeout(() => {
      relatedClickTimerRef.current = null
      setSelectedId(id)
    }, 220)
  }

  const handleRelatedDoubleClick = (id: string) => {
    clearRelatedClickTimer()
    openNodeById(id)
  }

  const selectedIsArticle = selected?.kind === 'article'

  return (
    <div className="cw-relations-page" data-relations-page>
      <main className="cw-relations-main">
        <header className="cw-relations-head">
          <div className="cw-relations-head-text">
            <h1>关联</h1>
            <small>文献（浅紫）与文章（黄色）自动关联 · 双击节点可打开</small>
          </div>
          <input
            className="cw-relations-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题、作者、关键词、期刊/来源"
            aria-label="搜索关联节点"
          />
        </header>
        <div className="cw-relations-canvas-wrap">
          <LiteratureRelationGraph
            nodes={filteredNodes}
            edges={edges}
            selectedId={selectedId}
            onSelect={selectById}
            onOpen={openNodeById}
            onClear={() => setSelectedId(null)}
            emptyTitle={
              allNodes.length === 0 ? '还没有可关联的文献或文章' : '没有匹配的文献或文章'
            }
          />
        </div>
        <div className="cw-relations-legend" aria-label="图例">
          <span className="cw-relations-legend-item">
            <span className="cw-relations-legend-dot literature" />
            文献
          </span>
          <span className="cw-relations-legend-item">
            <span className="cw-relations-legend-dot article" />
            文章
          </span>
          <span className="cw-relations-legend-sep">·</span>
          <span className="cw-relations-legend-hint">
            连线：共享关键词 / 标签 / 作者 / 分类 / 期刊或来源，或正文相互提及标题、DOI
          </span>
        </div>
      </main>

      <aside className="cw-relations-detail" aria-label="关联详情">
        {!selected ? (
          <div className="cw-relations-detail-empty">
            <strong>选择一篇文献或文章查看关联</strong>
            <span>节点颜色区分类型：浅紫为文献，黄色为文章。</span>
          </div>
        ) : (
          <div className="cw-relations-detail-body">
            <div className="cw-relations-detail-head">
              <span
                className={`cw-relations-kicker ${selectedIsArticle ? 'is-article' : 'is-literature'}`}
              >
                {selectedIsArticle ? '已选文章' : '已选文献'}
              </span>
              <h2>{selected.title}</h2>
              <div className="cw-relations-detail-actions">
                {selectedIsArticle ? (
                  onOpenArticle && (
                    <button
                      type="button"
                      className="cw-relations-action primary"
                      onClick={() => onOpenArticle(selected.record)}
                    >
                      打开文章
                    </button>
                  )
                ) : (
                  selected.record.fileAttachments &&
                  selected.record.fileAttachments.length > 0 && (
                    <button
                      type="button"
                      className="cw-relations-action primary"
                      onClick={() => onOpenReader(selected.record)}
                    >
                      打开阅读器
                    </button>
                  )
                )}
                {onOpenInLibrary && (
                  <button
                    type="button"
                    className="cw-relations-action"
                    onClick={() => onOpenInLibrary(selected.record)}
                  >
                    {selectedIsArticle ? '在文章库查看' : '在文献库查看'}
                  </button>
                )}
              </div>
            </div>

            <dl className="cw-relations-meta">
              <div>
                <dt>作者</dt>
                <dd>{selected.authors.length ? selected.authors.join('、') : '未识别'}</dd>
              </div>
              <div>
                <dt>年份</dt>
                <dd>{selected.year || '未识别'}</dd>
              </div>
              <div>
                <dt>{selectedIsArticle ? '来源' : '期刊'}</dt>
                <dd>{selected.journal || '未识别'}</dd>
              </div>
              <div>
                <dt>{selectedIsArticle ? '链接' : 'DOI'}</dt>
                <dd>
                  {(selectedIsArticle ? selected.link || selected.doi : selected.doi) || '未识别'}
                </dd>
              </div>
            </dl>

            <section className="cw-relations-section">
              <h3>关键词</h3>
              {selected.keywords.length ? (
                <div className="cw-relations-chips">
                  {selected.keywords.map((keyword) => (
                    <span key={keyword} className="cw-relations-chip keyword">
                      {keyword}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="cw-relations-muted">未识别到关键词</p>
              )}
            </section>

            {selected.tags.length > 0 && (
              <section className="cw-relations-section">
                <h3>标签</h3>
                <div className="cw-relations-chips">
                  {selected.tags.map((tag) => (
                    <span key={tag} className="cw-relations-chip tag">
                      {tag}
                    </span>
                  ))}
                </div>
              </section>
            )}

            {selected.collections.length > 0 && (
              <section className="cw-relations-section">
                <h3>分类</h3>
                <div className="cw-relations-chips">
                  {selected.collections.map((collection) => (
                    <span key={collection} className="cw-relations-chip collection">
                      {collection}
                    </span>
                  ))}
                </div>
              </section>
            )}

            <section className="cw-relations-section">
              <h3>关联（{related.length}）</h3>
              {related.length === 0 ? (
                <p className="cw-relations-muted">
                  暂未发现与其他文献或文章共享关键词、标签、作者、分类、期刊/来源，或正文相互提及。
                </p>
              ) : (
                <ul className="cw-relations-related-list">
                  {related.map(({ node, shared }) => (
                    <li key={node.id}>
                      <button
                        type="button"
                        className={`cw-relations-related-item ${
                          node.kind === 'article' ? 'is-article' : 'is-literature'
                        }`}
                        data-related-id={node.id}
                        data-kind={node.kind}
                        title={`双击直接打开${node.kind === 'article' ? '文章' : '阅读器'}：${node.title}`}
                        onClick={() => handleRelatedClick(node.id)}
                        onDoubleClick={(event) => {
                          event.preventDefault()
                          handleRelatedDoubleClick(node.id)
                        }}
                      >
                        <div className="cw-relations-related-title">
                          <span className={`cw-relations-node-badge is-${node.kind}`}>
                            {node.kind === 'article' ? '文章' : '文献'}
                          </span>
                          <strong>{node.title}</strong>
                        </div>
                        <span>
                          {[
                            node.authors[0],
                            node.year || (node.kind === 'article' ? node.journal : '')
                          ]
                            .filter(Boolean)
                            .join(' · ') || '未识别作者/年份'}
                        </span>
                        {shared.length > 0 && (
                          <em>{shared.slice(0, 3).join(' / ')}</em>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </aside>
    </div>
  )
}
