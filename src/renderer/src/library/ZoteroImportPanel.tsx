/**
 * 从本机 Zotero 数据库只读导入：题录、分类、子笔记与附件路径。
 * 点击「从 Zotero 导入」后自动识别本机 Zotero 库（偏好设置 dataDir → 默认目录 → 磁盘扫描），
 * 读取完成后直接弹框显示「检测到 N 条，是否导入」，无需手动点「读取条目」。
 * 不修改 Zotero 数据；用户确认后交回外层写入文献库。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ZoteroImportedItem } from '../../../shared/zoteroTypes'
import './zoteroImport.css'

export type ZoteroImportPayload = {
  items: ZoteroImportedItem[]
  importAttachments: boolean
}

type Phase = 'detecting' | 'reading' | 'ready' | 'error' | 'not-found'

export default function ZoteroImportPanel({
  onClose,
  onImport,
  existingIds = []
}: {
  onClose: () => void
  onImport: (payload: ZoteroImportPayload) => void
  /** 文献库中已有的记录 id（`zotero-<key>`），用于识别已导入条目并跳过。 */
  existingIds?: string[]
}) {
  const [phase, setPhase] = useState<Phase>('detecting')
  const [dbPath, setDbPath] = useState('')
  const [source, setSource] = useState('')
  const [candidates, setCandidates] = useState<string[]>([])
  const [items, setItems] = useState<ZoteroImportedItem[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [importAttachments, setImportAttachments] = useState(true)
  const [showList, setShowList] = useState(false)

  const existingSet = useMemo(() => new Set(existingIds), [existingIds])
  const isImported = useCallback((item: ZoteroImportedItem) => existingSet.has(`zotero-${item.key}`), [existingSet])

  const read = useCallback(
    async (path: string, fromSource?: string) => {
      if (!path) return
      setBusy(true)
      setError('')
      setItems([])
      setPhase('reading')
      try {
        const result = await window.api.zoteroRead(path)
        if (!result.ok) {
          setError(result.error || '读取 Zotero 数据库失败。')
          setPhase('error')
          return
        }
        if (result.items.length === 0) {
          setError('这个 Zotero 库里没有可导入的条目。')
          setPhase('error')
          return
        }
        setItems(result.items)
        // 已导入的条目也默认勾选：再次导入会把旧记录刷新成 Cite Weave 格式、合并重复项，并把笔记补迁到阅读器。
        setSelected(new Set(result.items.map((item) => item.key)))
        if (fromSource) setSource(fromSource)
        setPhase('ready')
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught))
        setPhase('error')
      } finally {
        setBusy(false)
      }
    },
    [existingSet]
  )

  /** 打开弹窗即自动识别：Zotero 偏好设置 → 默认目录 → 磁盘扫描，识别到直接读取。 */
  const detect = useCallback(async () => {
    setPhase('detecting')
    setError('')
    setItems([])
    setShowList(false)
    try {
      const found = await window.api.zoteroFind()
      if (!found.ok || !found.path) {
        setDbPath('')
        setCandidates([])
        setPhase('not-found')
        return
      }
      setDbPath(found.path)
      setCandidates(found.candidates ?? [found.path])
      setSource(found.source || '')
      await read(found.path, found.source || '')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
      setPhase('error')
    }
  }, [read])

  useEffect(() => {
    void detect()
  }, [detect])

  const choose = async () => {
    const result = await window.api.zoteroChoose()
    if (!result.ok || !result.path) return
    setDbPath(result.path)
    setCandidates([result.path])
    await read(result.path, '手动选择')
  }

  const toggle = (key: string) => {
    setSelected((previous) => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const freshItems = useMemo(() => items, [items])
  const importedCount = items.filter((item) => isImported(item)).length
  const noteCount = items.filter((item) => item.notes.length > 0).length
  const attachmentCount = items.filter((item) => item.attachmentPaths.length > 0).length
  const selectedItems = items.filter((item) => selected.has(item.key))
  const selectedImportedCount = selectedItems.filter((item) => isImported(item)).length

  const selectable = freshItems
  const allSelected = selectable.length > 0 && selectedItems.length === selectable.length

  const pathLine = (path: string) => {
    const parts = path.split(/[\\/]/)
    if (parts.length <= 4) return path
    return `…${path.slice(path.length - 58)}`
  }

  return (
    <div className="zotero-import-backdrop" role="presentation" onClick={onClose}>
      <div
        className="zotero-import-modal"
        role="dialog"
        aria-modal="true"
        aria-label="从 Zotero 导入"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="zotero-import-head">
          <h2>从 Zotero 导入</h2>
          <button type="button" aria-label="关闭" onClick={onClose}>×</button>
        </div>

        {(phase === 'detecting' || phase === 'reading') && (
          <div className="zotero-import-progress" role="status">
            <span className="zotero-import-spinner" aria-hidden="true" />
            <div>
              <strong>{phase === 'detecting' ? '正在自动识别本机 Zotero 数据库…' : '正在读取 Zotero 文献库…'}</strong>
              <span className="zotero-import-progress-sub">
                {dbPath ? pathLine(dbPath) : '依次检查 Zotero 偏好设置里的数据目录、默认目录与磁盘常见位置'}
              </span>
            </div>
          </div>
        )}

        {phase === 'not-found' && (
          <div className="zotero-import-empty">
            <strong>未自动找到 Zotero 数据库</strong>
            <p>
              已检查 Zotero 偏好设置里的数据目录（如 D:\Zotero）、默认目录（文档 / 用户目录 / OneDrive）以及磁盘常见位置，
              都没有发现 zotero.sqlite。请确认本机安装并打开过 Zotero，或手动选择数据库文件。
            </p>
            <div className="zotero-import-empty-actions">
              <button type="button" className="zotero-primary" onClick={() => void choose()}>手动选择数据库</button>
              <button type="button" onClick={() => void detect()}>重新识别</button>
            </div>
          </div>
        )}

        {phase === 'error' && (
          <>
            <div className="zotero-import-error" role="alert">
              {dbPath && <div className="zotero-import-error-path">{dbPath}</div>}
              {error || '读取 Zotero 数据库失败。'}
            </div>
            <div className="zotero-import-empty-actions">
              {dbPath ? (
                <button type="button" className="zotero-primary" onClick={() => void read(dbPath)}>重试读取</button>
              ) : (
                <button type="button" className="zotero-primary" onClick={() => void detect()}>重新识别</button>
              )}
              <button type="button" onClick={() => void choose()}>手动选择数据库</button>
            </div>
          </>
        )}

        {phase === 'ready' && (
          <>
            <div className="zotero-import-detected">
              <div className="zotero-import-detected-head">
                <span className="zotero-import-dot" aria-hidden="true" />
                <strong>已定位到 Zotero 文献库</strong>
                {source && <span className="zotero-import-source-tag">{source}</span>}
              </div>
              <div className="zotero-import-detected-path" title={dbPath}>{dbPath}</div>
              {candidates.length > 1 && (
                <label className="zotero-import-switch">
                  检测到 {candidates.length} 个 Zotero 库：
                  <select
                    value={dbPath}
                    onChange={(event) => {
                      const next = event.target.value
                      setDbPath(next)
                      void read(next, '手动切换')
                    }}
                  >
                    {candidates.map((path) => (
                      <option key={path} value={path}>{path}</option>
                    ))}
                  </select>
                </label>
              )}
            </div>

            <div className="zotero-import-summary" role="status">
              <div className="zotero-import-summary-main">
                <strong>{items.length}</strong>
                <span>条识别到的文献</span>
              </div>
              <div className="zotero-import-summary-facts">
                <span>{noteCount} 条带子笔记</span>
                <span>{attachmentCount} 条带 PDF 附件</span>
                {importedCount > 0 && (
                  <span className="zotero-import-skip" title="再次导入会更新格式、自动合并重复项，并把笔记迁移到阅读器">
                    {importedCount} 条已在文献库，将自动更新并合并
                  </span>
                )}
              </div>
            </div>

            <div className="zotero-import-options">
              {attachmentCount > 0 && (
                <label>
                  <input
                    type="checkbox"
                    checked={importAttachments}
                    onChange={(event) => setImportAttachments(event.target.checked)}
                  />
                  同时导入 PDF 附件（{attachmentCount} 条文献有附件）
                </label>
              )}
              {freshItems.length > 0 && (
                <button type="button" className="zotero-import-link" onClick={() => setShowList((value) => !value)}>
                  {showList ? '收起文献列表' : `查看 ${freshItems.length} 条文献列表`}
                </button>
              )}
            </div>

            {freshItems.length === 0 && (
              <div className="zotero-import-already">没有识别到可导入的 Zotero 条目。</div>
            )}

            {showList && freshItems.length > 0 && (
              <div className="zotero-import-list-wrap">
                <div className="zotero-import-toolbar">
                  <label>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={(event) => {
                        setSelected(event.target.checked ? new Set(selectable.map((item) => item.key)) : new Set())
                      }}
                    /> 全选
                  </label>
                  <span>已选 {selectedItems.length} / {freshItems.length}</span>
                </div>
                <div className="zotero-import-list">
                  {freshItems.map((item) => (
                    <div key={item.key} className={`zotero-import-row ${selected.has(item.key) ? 'checked' : ''}`}>
                      <input type="checkbox" checked={selected.has(item.key)} onChange={() => toggle(item.key)} />
                      <div className="zotero-import-row-main">
                        <strong title={item.title}>{item.title}</strong>
                        <span>
                          {item.authors.slice(0, 3).join(', ')}{item.authors.length > 3 ? ' 等' : ''}
                          {item.year ? ` · ${item.year}` : ''}
                          {item.journal ? ` · ${item.journal}` : ''}
                        </span>
                      </div>
                      <div className="zotero-import-badges">
                        {isImported(item) && (
                          <span className="zotero-import-imported" title="已在文献库，再次导入将更新格式并自动合并重复项">
                            已在文献库
                          </span>
                        )}
                        {item.notes.length > 0 && <span title="Zotero 子笔记">{item.notes.length} 条笔记</span>}
                        {item.attachmentPaths.length > 0 && <span title="本地 PDF 附件">{item.attachmentPaths.length} 个 PDF</span>}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="zotero-import-actions zotero-import-actions-split">
              <div className="zotero-import-secondary">
                <button type="button" className="zotero-import-link" onClick={() => void choose()} disabled={busy}>
                  不是这个库？手动选择
                </button>
                <button type="button" className="zotero-import-link" onClick={() => void detect()} disabled={busy}>
                  重新识别
                </button>
              </div>
              <div className="zotero-import-primary-actions">
                <button type="button" onClick={onClose}>取消</button>
                <button
                  type="button"
                  className="zotero-primary"
                  disabled={selectedItems.length === 0}
                  onClick={() =>
                    onImport({
                      items: selectedItems,
                      importAttachments: importAttachments && attachmentCount > 0
                    })
                  }
                >
                  导入 {selectedItems.length} 条到文献库
                  {selectedImportedCount > 0 ? '（更新并合并）' : ''}
                </button>
              </div>
            </div>
          </>
        )}

        {busy && phase !== 'reading' && <div className="zotero-import-busy">处理中…</div>}
      </div>
    </div>
  )
}
