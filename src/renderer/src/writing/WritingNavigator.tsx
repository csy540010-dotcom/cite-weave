/**
 * 写作左侧导航栏：目录 / 大纲 / 思维导图
 * - 目录：自动从正文 H1–H4 标题生成，点击定位到正文标题；顶部固定定位标题 / 摘要 / 关键词 / 正文 / 参考文献。
 * - 大纲：可编辑的树形章节规划（增删改、上下移动、从正文标题生成、写入正文标题）。
 * - 思维导图：与大纲同源，自动布局的横向导图，可选中 / 双击改名 / 加子节点 / 删除 / 写入正文。
 */
import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import type { WritingOutlineNode } from './writingStore'

type NavTab = 'toc' | 'outline' | 'mindmap'

type Props = {
  title: string
  content: string
  outline: WritingOutlineNode[]
  collapsed: boolean
  onChangeOutline: (next: WritingOutlineNode[]) => void
  onToggleCollapse: () => void
  /** 把大纲转成正文标题 HTML 插入编辑器（由编辑器实现）。 */
  onWriteOutline: (html: string) => void
  /** 打开排版工作室，按大纲/导图逐节填写正文（左侧源码、右侧排版预览）。 */
  onCompose?: () => void
}

type FlatHeading = { level: number; text: string }

function extractHeadings(html: string): FlatHeading[] {
  try {
    const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html')
    return Array.from(doc.querySelectorAll('h1, h2, h3, h4')).map((node) => ({
      level: Number(node.tagName.slice(1)) || 1,
      text: (node.textContent || '').replace(/\s+/g, ' ').trim() || '（空标题）'
    }))
  } catch {
    return []
  }
}

function makeOutlineId(): string {
  return `out-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function mapText(nodes: WritingOutlineNode[], id: string, text: string): WritingOutlineNode[] {
  return nodes.map((node) =>
    node.id === id
      ? { ...node, text }
      : node.children.length > 0
        ? { ...node, children: mapText(node.children, id, text) }
        : node
  )
}

function appendChild(nodes: WritingOutlineNode[], parentId: string | null, child: WritingOutlineNode): WritingOutlineNode[] {
  if (parentId === null) return [...nodes, child]
  return nodes.map((node) =>
    node.id === parentId
      ? { ...node, children: [...node.children, child] }
      : node.children.length > 0
        ? { ...node, children: appendChild(node.children, parentId, child) }
        : node
  )
}

function removeNode(nodes: WritingOutlineNode[], id: string): WritingOutlineNode[] {
  return nodes
    .filter((node) => node.id !== id)
    .map((node) =>
      node.children.length > 0 ? { ...node, children: removeNode(node.children, id) } : node
    )
}

function findParentId(nodes: WritingOutlineNode[], id: string, parentId: string | null = null): string | null | undefined {
  for (const node of nodes) {
    if (node.id === id) return parentId
    if (node.children.length > 0) {
      const found = findParentId(node.children, id, node.id)
      if (found !== undefined) return found
    }
  }
  return undefined
}

function moveInList(list: WritingOutlineNode[], id: string, dir: -1 | 1): { list: WritingOutlineNode[]; moved: boolean } {
  const index = list.findIndex((node) => node.id === id)
  if (index >= 0) {
    const target = index + dir
    if (target < 0 || target >= list.length) return { list, moved: true }
    const next = [...list]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    return { list: next, moved: true }
  }
  let moved = false
  const next = list.map((node) => {
    if (moved || node.children.length === 0) return node
    const result = moveInList(node.children, id, dir)
    if (result.moved) {
      moved = true
      return { ...node, children: result.list }
    }
    return node
  })
  return { list: next, moved }
}

function moveNode(nodes: WritingOutlineNode[], id: string, dir: -1 | 1): WritingOutlineNode[] {
  return moveInList(nodes, id, dir).list
}

function countNodes(nodes: WritingOutlineNode[]): number {
  let total = 0
  for (const node of nodes) {
    total += 1 + countNodes(node.children)
  }
  return total
}

function outlineFromHeadings(headings: FlatHeading[]): WritingOutlineNode[] {
  const roots: WritingOutlineNode[] = []
  const stack: Array<{ level: number; node: WritingOutlineNode }> = []
  for (const heading of headings) {
    const node: WritingOutlineNode = { id: makeOutlineId(), text: heading.text, children: [] }
    while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) stack.pop()
    if (stack.length === 0) roots.push(node)
    else stack[stack.length - 1].node.children.push(node)
    stack.push({ level: heading.level, node })
  }
  return roots
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function outlineToHtml(nodes: WritingOutlineNode[], level = 1): string {
  let html = ''
  for (const node of nodes) {
    const tag = `h${Math.min(4, Math.max(1, level))}`
    const text = node.text.trim()
    if (text) html += `<${tag}>${escapeHtml(text)}</${tag}>`
    if (node.children.length > 0) html += outlineToHtml(node.children, level + 1)
  }
  return html
}

type MindNode = {
  id: string
  text: string
  depth: number
  x: number
  y: number
  parentId: string | null
  isRoot?: boolean
}

const NODE_W = 152
const ROOT_W = 168
const NODE_H = 34
const COL_GAP = 58
const ROW_GAP = 44
const PAD = 26

function layoutMindmap(rootText: string, tree: WritingOutlineNode[]): { nodes: MindNode[]; width: number; height: number } {
  const nodes: MindNode[] = []
  let cursorY = 0
  const place = (node: WritingOutlineNode, depth: number, parentId: string): number => {
    const children = node.children
    let y: number
    if (children.length === 0) {
      y = cursorY
      cursorY += NODE_H + ROW_GAP
    } else {
      const ys = children.map((child) => place(child, depth + 1, node.id))
      y = (ys[0] + ys[ys.length - 1]) / 2
    }
    nodes.push({
      id: node.id,
      text: node.text,
      depth,
      parentId,
      x: PAD + depth * (NODE_W + COL_GAP),
      y: PAD + y
    })
    return y
  }
  const topYs = tree.map((node) => place(node, 1, '__root__'))
  const rootY = topYs.length > 0 ? (topYs[0] + topYs[topYs.length - 1]) / 2 : 0
  nodes.push({
    id: '__root__',
    text: rootText.trim() || '论文主题',
    depth: 0,
    parentId: null,
    x: PAD,
    y: PAD + rootY,
    isRoot: true
  })
  const maxDepth = nodes.reduce((max, node) => Math.max(max, node.depth), 0)
  const maxY = nodes.reduce((max, node) => Math.max(max, node.y), 0)
  return {
    nodes,
    width: PAD * 2 + maxDepth * (NODE_W + COL_GAP) + (maxDepth === 0 ? ROOT_W : NODE_W),
    height: PAD * 2 + maxY + NODE_H
  }
}

export default function WritingNavigator({
  title,
  content,
  outline,
  collapsed,
  onChangeOutline,
  onToggleCollapse,
  onWriteOutline,
  onCompose
}: Props) {
  const [tab, setTab] = useState<NavTab>('toc')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [zoom, setZoom] = useState(1)
  const [notice, setNotice] = useState('')
  const noticeTimer = useRef<number | null>(null)
  const editInputRef = useRef<HTMLInputElement | null>(null)

  const headings = useMemo(() => extractHeadings(content), [content])
  const mindmap = useMemo(() => layoutMindmap(title, outline), [title, outline])

  const flash = (text: string): void => {
    setNotice(text)
    if (noticeTimer.current !== null) window.clearTimeout(noticeTimer.current)
    noticeTimer.current = window.setTimeout(() => setNotice(''), 2400)
  }

  const jumpSection = (key: string): void => {
    const selectors: Record<string, string> = {
      title: '.cw-writer-paper [data-writer-title]',
      abstract: '.cw-writer-abstract-line',
      keywords: '.cw-writer-keywords-row',
      body: '.cw-writer-body',
      refs: '.cw-writer-references'
    }
    const selector = selectors[key]
    if (!selector) return
    const el = document.querySelector(selector)
    if (!el) {
      if (key === 'refs') flash('还没有参考文献：插入一条引用后会自动生成')
      return
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    if (key === 'title') (el as HTMLInputElement).focus({ preventScroll: true })
  }

  const jumpHeading = (index: number): void => {
    const root = document.querySelector('.cw-writer-body .cw-rt-surface')
    if (!root) return
    const headingEls = root.querySelectorAll('h1, h2, h3, h4')
    const target = headingEls[index]
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  const addNode = (parentId: string | null, text = '新章节'): void => {
    const node: WritingOutlineNode = { id: makeOutlineId(), text, children: [] }
    onChangeOutline(appendChild(outline, parentId, node))
    setSelectedId(node.id)
    if (tab === 'outline') {
      setEditingId(node.id)
      window.setTimeout(() => editInputRef.current?.focus(), 30)
    }
  }

  const addSibling = (): void => {
    if (!selectedId) {
      addNode(null)
      return
    }
    const parentId = findParentId(outline, selectedId)
    addNode(parentId === undefined ? null : parentId)
  }

  const deleteSelected = (): void => {
    if (!selectedId) return
    onChangeOutline(removeNode(outline, selectedId))
    setSelectedId(null)
    setEditingId(null)
  }

  const outlineFromDocument = (): void => {
    const fromDoc = outlineFromHeadings(headings)
    if (fromDoc.length === 0) {
      flash('正文中还没有 H1–H4 标题，请先在功能区用「H1 / H2 / H3」写标题')
      return
    }
    if (outline.length > 0 && !window.confirm('用正文标题替换当前大纲与思维导图？')) return
    onChangeOutline(fromDoc)
    setSelectedId(null)
    flash(`已从正文标题生成 ${countNodes(fromDoc)} 个大纲节点`)
  }

  const writeOutline = (): void => {
    if (outline.length === 0) {
      flash('大纲还是空的：先添加章节节点')
      return
    }
    const html = outlineToHtml(outline)
    if (!html) {
      flash('大纲节点没有文字')
      return
    }
    // 由编辑器弹出「按模板排版 / 仅插入大纲标题」确认框，这里不再提前提示成功
    onWriteOutline(html)
  }

  if (collapsed) {
    return (
      <aside className="cw-writer-nav is-collapsed" aria-label="写作导航栏（已收起）">
        <button
          type="button"
          className="cw-writer-nav-expand"
          data-writer-action="nav-expand"
          title="展开侧边栏（目录 / 大纲 / 思维导图）"
          onClick={onToggleCollapse}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M9 6l6 6-6 6" />
          </svg>
        </button>
        <span className="cw-writer-nav-rail-label">目录 · 大纲 · 导图</span>
      </aside>
    )
  }

  return (
    <aside className={`cw-writer-nav ${tab === 'mindmap' ? 'is-mindmap' : ''}`} aria-label="写作侧边栏">
      <div className="cw-writer-nav-head">
        <div className="cw-writer-nav-tabs" role="tablist" aria-label="写作导航">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'toc'}
            className={`cw-writer-nav-tab ${tab === 'toc' ? 'is-active' : ''}`}
            data-nav-tab="toc"
            onClick={() => setTab('toc')}
          >
            目录
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'outline'}
            className={`cw-writer-nav-tab ${tab === 'outline' ? 'is-active' : ''}`}
            data-nav-tab="outline"
            onClick={() => setTab('outline')}
          >
            大纲
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'mindmap'}
            className={`cw-writer-nav-tab ${tab === 'mindmap' ? 'is-active' : ''}`}
            data-nav-tab="mindmap"
            onClick={() => setTab('mindmap')}
          >
            导图
          </button>
        </div>
        <button
          type="button"
          className="cw-writer-nav-collapse"
          data-writer-action="nav-collapse"
          title="收起侧边栏"
          onClick={onToggleCollapse}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <path d="M15 6l-6 6 6 6" />
          </svg>
        </button>
      </div>

      {notice && (
        <div className="cw-writer-nav-notice" data-nav-notice>
          {notice}
        </div>
      )}

      {tab === 'toc' && (
        <div className="cw-writer-toc" role="tabpanel" aria-label="目录" data-nav-panel="toc">
          <div className="cw-writer-toc-group">
            <span className="cw-writer-toc-caption">文档结构</span>
            {[
              ['title', '标题与作者'],
              ['abstract', '摘要'],
              ['keywords', '关键词'],
              ['body', '正文'],
              ['refs', '参考文献']
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="cw-writer-toc-item"
                data-toc-section={key}
                onClick={() => jumpSection(key)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="cw-writer-toc-group">
            <span className="cw-writer-toc-caption">正文标题（{headings.length}）</span>
            {headings.length === 0 ? (
              <p className="cw-writer-nav-empty">
                正文里还没有标题。在功能区选中文字后点 H1 / H2 / H3，或在「大纲」里先规划章节。
              </p>
            ) : (
              headings.map((heading, index) => (
                <button
                  key={`${index}-${heading.text}`}
                  type="button"
                  className={`cw-writer-toc-heading level-${heading.level}`}
                  data-toc-heading={index}
                  title={heading.text}
                  onClick={() => jumpHeading(index)}
                >
                  <span className="cw-writer-toc-bullet">H{heading.level}</span>
                  <span className="cw-writer-toc-text">{heading.text}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {tab === 'outline' && (
        <div className="cw-writer-outline" role="tabpanel" aria-label="大纲" data-nav-panel="outline">
          <div className="cw-writer-nav-actions">
            <button type="button" className="cw-writer-nav-btn primary" data-outline-action="add" onClick={() => addNode(null)}>
              ＋ 章节
            </button>
            <button type="button" className="cw-writer-nav-btn" data-outline-action="from-doc" title="用正文里的 H1–H4 标题生成大纲" onClick={outlineFromDocument}>
              从正文生成
            </button>
            {onCompose && (
              <button
                type="button"
                className="cw-writer-nav-btn"
                data-outline-action="compose"
                title="打开排版工作室：左侧按大纲逐节填写，右侧实时排版预览"
                onClick={onCompose}
              >
                按大纲填写
              </button>
            )}
            <button type="button" className="cw-writer-nav-btn" data-outline-action="write" title="把大纲写进正文：可选按模板排版，或只插入大纲标题" onClick={writeOutline}>
              写入正文
            </button>
          </div>
          {outline.length === 0 ? (
            <p className="cw-writer-nav-empty">
              大纲是空的。点「＋ 章节」规划论文结构（如 引言 / 材料与方法 / 结果与分析 / 讨论 / 结论），子节点会自动同步到「导图」；写完后可一键「写入正文」生成标题。
            </p>
          ) : (
            <div className="cw-writer-outline-tree" role="tree" aria-label="论文大纲">
              <OutlineRows
                nodes={outline}
                depth={0}
                selectedId={selectedId}
                editingId={editingId}
                editInputRef={editInputRef}
                onSelect={setSelectedId}
                onStartEdit={setEditingId}
                onChangeText={(id, text) => onChangeOutline(mapText(outline, id, text))}
                onAddChild={(id) => addNode(id, '新小节')}
                onAddSibling={(id) => {
                  const parentId = findParentId(outline, id)
                  addNode(parentId === undefined ? null : parentId)
                }}
                onDelete={(id) => {
                  onChangeOutline(removeNode(outline, id))
                  if (selectedId === id) setSelectedId(null)
                }}
                onMove={(id, dir) => onChangeOutline(moveNode(outline, id, dir))}
              />
            </div>
          )}
          <p className="cw-writer-nav-tip">双击节点或直接改名；子节点即下一级标题（H1 → H2 → H3）。</p>
        </div>
      )}

      {tab === 'mindmap' && (
        <div className="cw-writer-mindmap-panel" role="tabpanel" aria-label="思维导图" data-nav-panel="mindmap">
          <div className="cw-writer-nav-actions">
            <button
              type="button"
              className="cw-writer-nav-btn primary"
              data-mindmap-action="add-child"
              onClick={() => addNode(selectedId, '新分支')}
            >
              ＋ 子节点
            </button>
            <button type="button" className="cw-writer-nav-btn" data-mindmap-action="add-sibling" onClick={addSibling}>
              ＋ 同级
            </button>
            <button type="button" className="cw-writer-nav-btn" data-mindmap-action="delete" disabled={!selectedId} onClick={deleteSelected}>
              删除
            </button>
          </div>
          <div className="cw-writer-nav-actions">
            <button type="button" className="cw-writer-nav-btn" data-mindmap-action="from-doc" onClick={outlineFromDocument}>
              从正文生成
            </button>
            {onCompose && (
              <button
                type="button"
                className="cw-writer-nav-btn"
                data-mindmap-action="compose"
                title="打开排版工作室：按思维导图逐节填写，右侧实时排版预览"
                onClick={onCompose}
              >
                按导图填写
              </button>
            )}
            <button type="button" className="cw-writer-nav-btn" data-mindmap-action="write" onClick={writeOutline}>
              写入正文
            </button>
            <span className="cw-writer-mindmap-zoom">
              <button type="button" className="cw-writer-nav-btn" title="缩小" onClick={() => setZoom((z) => Math.max(0.6, Math.round((z - 0.1) * 10) / 10))}>
                −
              </button>
              <span>{Math.round(zoom * 100)}%</span>
              <button type="button" className="cw-writer-nav-btn" title="放大" onClick={() => setZoom((z) => Math.min(1.5, Math.round((z + 0.1) * 10) / 10))}>
                ＋
              </button>
            </span>
          </div>
          {outline.length === 0 && (
            <p className="cw-writer-nav-empty">
              思维导图和大纲是同一份数据：先在「大纲」或上方「＋ 子节点」建立章节，导图会自动排布。双击节点即可改名。
            </p>
          )}
          <div className="cw-writer-mindmap-scroll">
            <div
              className="cw-writer-mindmap"
              data-writing-mindmap
              style={{ width: mindmap.width * zoom, height: mindmap.height * zoom }}
            >
              <div
                className="cw-writer-mindmap-inner"
                style={{ width: mindmap.width, height: mindmap.height, zoom }}
              >
                <svg className="cw-writer-mindmap-links" width={mindmap.width} height={mindmap.height} aria-hidden="true">
                  {mindmap.nodes.map((node) => {
                    if (!node.parentId) return null
                    const parent = mindmap.nodes.find((item) => item.id === node.parentId)
                    if (!parent) return null
                    const x1 = parent.x + (parent.isRoot ? ROOT_W : NODE_W)
                    const y1 = parent.y + NODE_H / 2
                    const x2 = node.x
                    const y2 = node.y + NODE_H / 2
                    const dx = Math.max(24, (x2 - x1) / 2)
                    return (
                      <path
                        key={`link-${node.id}`}
                        d={`M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`}
                        fill="none"
                        stroke={node.depth === 1 ? '#b9a8e6' : '#d9cff2'}
                        strokeWidth={node.depth === 1 ? 1.6 : 1.2}
                      />
                    )
                  })}
                </svg>
                {mindmap.nodes.map((node) => {
                  const isRoot = Boolean(node.isRoot)
                  const selected = selectedId === node.id
                  const editing = editingId === node.id
                  return (
                    <div
                      key={node.id}
                      className={`cw-writer-mindmap-node ${isRoot ? 'is-root' : ''} ${selected ? 'is-selected' : ''} depth-${Math.min(node.depth, 4)}`}
                      data-mindmap-node={node.id}
                      data-mindmap-depth={node.depth}
                      style={{ left: node.x, top: node.y, width: isRoot ? ROOT_W : NODE_W, height: NODE_H }}
                      title={isRoot ? node.text : `${node.text}（双击改名）`}
                      onClick={(event) => {
                        event.stopPropagation()
                        if (!isRoot) setSelectedId(node.id)
                      }}
                      onDoubleClick={(event) => {
                        event.stopPropagation()
                        if (isRoot) return
                        setSelectedId(node.id)
                        setEditingId(node.id)
                      }}
                    >
                      {editing ? (
                        <input
                          autoFocus
                          defaultValue={node.text}
                          aria-label="节点文字"
                          onBlur={(event) => {
                            const value = event.target.value.trim()
                            if (value !== node.text) onChangeOutline(mapText(outline, node.id, value))
                            setEditingId(null)
                          }}
                          onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
                            if (event.key === 'Enter') event.currentTarget.blur()
                            if (event.key === 'Escape') setEditingId(null)
                          }}
                          onClick={(event) => event.stopPropagation()}
                        />
                      ) : (
                        <span>{node.text || '（未命名）'}</span>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
          <p className="cw-writer-nav-tip">点选节点后点「＋ 子节点」扩展分支；导图与大纲、正文标题可互相生成。</p>
        </div>
      )}
    </aside>
  )
}

type OutlineRowsProps = {
  nodes: WritingOutlineNode[]
  depth: number
  selectedId: string | null
  editingId: string | null
  editInputRef: RefObject<HTMLInputElement | null>
  onSelect: (id: string) => void
  onStartEdit: (id: string | null) => void
  onChangeText: (id: string, text: string) => void
  onAddChild: (id: string) => void
  onAddSibling: (id: string) => void
  onDelete: (id: string) => void
  onMove: (id: string, dir: -1 | 1) => void
}

function OutlineRows({
  nodes,
  depth,
  selectedId,
  editingId,
  editInputRef,
  onSelect,
  onStartEdit,
  onChangeText,
  onAddChild,
  onAddSibling,
  onDelete,
  onMove
}: OutlineRowsProps) {
  return (
    <>
      {nodes.map((node, index) => {
        const selected = selectedId === node.id
        const editing = editingId === node.id
        return (
          <div key={node.id} className="cw-writer-outline-branch" role="treeitem" aria-selected={selected}>
            <div
              className={`cw-writer-outline-row ${selected ? 'is-selected' : ''}`}
              data-outline-node={node.id}
              style={{ paddingLeft: depth * 14 }}
              onClick={() => onSelect(node.id)}
            >
              <input
                ref={editing ? editInputRef : undefined}
                className="cw-writer-outline-input"
                value={node.text}
                placeholder="章节标题"
                aria-label="章节标题"
                onFocus={() => {
                  onSelect(node.id)
                  onStartEdit(node.id)
                }}
                onChange={(event) => onChangeText(node.id, event.target.value)}
                onBlur={() => {
                  if (editing) onStartEdit(null)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    onAddSibling(node.id)
                  }
                  if (event.key === 'Escape') event.currentTarget.blur()
                }}
              />
              <div className="cw-writer-outline-row-actions">
                <button type="button" title="添加子节点" data-outline-add-child onClick={(event) => { event.stopPropagation(); onAddChild(node.id) }}>
                  ＋
                </button>
                <button type="button" title="上移" data-outline-move-up disabled={index === 0} onClick={(event) => { event.stopPropagation(); onMove(node.id, -1) }}>
                  ↑
                </button>
                <button type="button" title="下移" data-outline-move-down disabled={index === nodes.length - 1} onClick={(event) => { event.stopPropagation(); onMove(node.id, 1) }}>
                  ↓
                </button>
                <button type="button" title="删除节点及其子节点" data-outline-delete onClick={(event) => { event.stopPropagation(); onDelete(node.id) }}>
                  ×
                </button>
              </div>
            </div>
            {node.children.length > 0 && (
              <OutlineRows
                nodes={node.children}
                depth={depth + 1}
                selectedId={selectedId}
                editingId={editingId}
                editInputRef={editInputRef}
                onSelect={onSelect}
                onStartEdit={onStartEdit}
                onChangeText={onChangeText}
                onAddChild={onAddChild}
                onAddSibling={onAddSibling}
                onDelete={onDelete}
                onMove={onMove}
              />
            )}
          </div>
        )
      })}
    </>
  )
}
