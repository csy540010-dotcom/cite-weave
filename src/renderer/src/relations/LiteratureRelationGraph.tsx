/**
 * 关联文献网络图（Obsidian Graph View 风格）：
 * - 力导向布局（斥力 + 弹簧 + 碰撞 + 中心引力）；
 * - 节点可拖动，空白处按住拖动平移，滚轮缩放，工具栏可放大/缩小/重置；
 * - 点击节点选中，双击打开文献；悬停高亮直接关联邻居与连线；点击空白取消选择。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent
} from 'react'
import type { LiteratureEdge, LiteratureNode, RelationNodeKind } from './literatureRelations'

type GraphNode = {
  id: string
  item: LiteratureNode
  x: number
  y: number
  vx: number
  vy: number
  degree: number
  radius: number
}

type ViewTransform = { x: number; y: number; k: number }

const VIEW_W = 1000
const VIEW_H = 640
const PADDING = 72
const MIN_K = 0.45
const MAX_K = 3
const LABEL_MAX = 16

function hashSeed(value: string): number {
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return Math.abs(hash)
}

function initialPosition(id: string, index: number, count: number): { x: number; y: number } {
  const cx = VIEW_W / 2
  const cy = VIEW_H / 2
  if (count <= 1) return { x: cx, y: cy }
  const seed = hashSeed(id)
  const golden = Math.PI * (3 - Math.sqrt(5))
  const ring = Math.sqrt((index + 0.5) / count)
  const radius = 120 + ring * 195
  const angle = index * golden + (seed % 360) * (Math.PI / 360) * 0.2
  return {
    x: cx + Math.cos(angle) * radius,
    y: cy + Math.sin(angle) * radius * 0.84
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function truncateLabel(title: string): string {
  return title.length > LABEL_MAX ? `${title.slice(0, LABEL_MAX - 1)}…` : title
}

export default function LiteratureRelationGraph({
  nodes: items,
  edges,
  selectedId,
  onSelect,
  onOpen,
  onClear,
  emptyTitle = '没有匹配的文献'
}: {
  nodes: LiteratureNode[]
  edges: LiteratureEdge[]
  selectedId: string | null
  onSelect: (id: string) => void
  onOpen?: (id: string) => void
  onClear: () => void
  emptyTitle?: string
}) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const nodesRef = useRef<GraphNode[]>([])
  const draggingRef = useRef<string | null>(null)
  const transformRef = useRef<ViewTransform>({ x: 0, y: 0, k: 1 })
  const [transform, setTransform] = useState<ViewTransform>({ x: 0, y: 0, k: 1 })
  const [nodes, setNodes] = useState<GraphNode[]>([])
  const [hoverId, setHoverId] = useState<string | null>(null)
  const [panning, setPanning] = useState(false)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [reheat, setReheat] = useState(0)
  const panMovedRef = useRef(false)
  const dragMovedRef = useRef(false)

  transformRef.current = transform

  // 根据当前节点与边重建邻接表（供悬停/选中高亮与度数计算使用）。
  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const item of items) map.set(item.id, new Set())
    for (const edge of edges) {
      map.get(edge.a)?.add(edge.b)
      map.get(edge.b)?.add(edge.a)
    }
    return map
  }, [items, edges])

  // 数据变化：保留已有节点位置，新增节点从外围开始，并重新加热模拟。
  useEffect(() => {
    const previous = new Map(nodesRef.current.map((node) => [node.id, node]))
    const next: GraphNode[] = items.map((item, index) => {
      const degree = adjacency.get(item.id)?.size ?? 0
      const old = previous.get(item.id)
      const position = old
        ? { x: old.x, y: old.y }
        : initialPosition(item.id, index, items.length)
      return {
        id: item.id,
        item,
        x: position.x,
        y: position.y,
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
        degree,
        radius: Math.min(16, 7 + Math.sqrt(degree) * 2.6)
      }
    })
    nodesRef.current = next
    setNodes(next)
    setReheat((value) => value + 1)
  }, [items, adjacency])

  // 力导向模拟：斥力 + 边弹簧 + 碰撞 + 中心引力。
  useEffect(() => {
    if (items.length === 0) return
    let frame = 0
    let alpha = 1
    const edgeSet = edges
    const run = () => {
      const list = nodesRef.current
      if (list.length === 0) return
      const count = list.length
      const cx = VIEW_W / 2
      const cy = VIEW_H / 2
      const index = new Map(list.map((node) => [node.id, node]))
      for (let i = 0; i < count; i += 1) {
        const a = list[i]
        if (a.id === draggingRef.current) continue
        for (let j = 0; j < count; j += 1) {
          if (i === j) continue
          const b = list[j]
          let dx = a.x - b.x
          let dy = a.y - b.y
          let distSq = dx * dx + dy * dy
          if (distSq < 0.0001) {
            dx = ((i + 1) % 5) - 2 + 0.1
            dy = ((j + 1) % 7) - 3 + 0.1
            distSq = dx * dx + dy * dy
          }
          const dist = Math.sqrt(distSq)
          const repel = (5200 * alpha) / Math.max(distSq, 120)
          a.vx += (dx / dist) * repel
          a.vy += (dy / dist) * repel
          const minDist = a.radius + b.radius + 34
          if (dist < minDist) {
            const push = ((minDist - dist) / minDist) * 1.8 * alpha
            a.vx += (dx / dist) * push
            a.vy += (dy / dist) * push
          }
        }
        a.vx += (cx - a.x) * 0.0028 * alpha
        a.vy += (cy - a.y) * 0.0028 * alpha
      }
      for (const edge of edgeSet) {
        const a = index.get(edge.a)
        const b = index.get(edge.b)
        if (!a || !b) continue
        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.max(0.01, Math.hypot(dx, dy))
        const desired = 150
        const strength = 0.011 * Math.min(2.4, 0.7 + edge.weight * 0.18) * alpha
        const force = (dist - desired) * strength
        const fx = (dx / dist) * force
        const fy = (dy / dist) * force
        if (a.id !== draggingRef.current) {
          a.vx += fx
          a.vy += fy
        }
        if (b.id !== draggingRef.current) {
          b.vx -= fx
          b.vy -= fy
        }
      }
      let moved = 0
      for (const node of list) {
        if (node.id === draggingRef.current) {
          node.vx = 0
          node.vy = 0
          continue
        }
        node.vx *= 0.8
        node.vy *= 0.8
        node.vx = clamp(node.vx, -9, 9)
        node.vy = clamp(node.vy, -9, 9)
        node.x = clamp(node.x + node.vx, PADDING, VIEW_W - PADDING)
        node.y = clamp(node.y + node.vy, PADDING, VIEW_H - PADDING)
        moved += Math.abs(node.vx) + Math.abs(node.vy)
      }
      alpha *= 0.985
      setNodes(list.map((node) => ({ ...node })))
      if (alpha > 0.005 && moved > 0.1) {
        frame = window.requestAnimationFrame(run)
      }
    }
    frame = window.requestAnimationFrame(run)
    return () => window.cancelAnimationFrame(frame)
  }, [items, edges, reheat])

  const clientToLocal = useCallback((clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const ctm = svg.getScreenCTM()
    if (!ctm) return { x: 0, y: 0 }
    const point = svg.createSVGPoint()
    point.x = clientX
    point.y = clientY
    const local = point.matrixTransform(ctm.inverse())
    return { x: local.x, y: local.y }
  }, [])

  const applyTransform = useCallback((next: ViewTransform) => {
    transformRef.current = next
    setTransform(next)
  }, [])

  const zoomAt = useCallback(
    (factor: number, centerX = VIEW_W / 2, centerY = VIEW_H / 2) => {
      const current = transformRef.current
      const nextK = clamp(current.k * factor, MIN_K, MAX_K)
      if (nextK === current.k) return
      const ratio = nextK / current.k
      applyTransform({
        k: nextK,
        x: centerX - (centerX - current.x) * ratio,
        y: centerY - (centerY - current.y) * ratio
      })
    },
    [applyTransform]
  )

  // 滚轮缩放（非 passive，阻止页面滚动）。
  useEffect(() => {
    const svg = svgRef.current
    if (!svg) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const point = clientToLocal(event.clientX, event.clientY)
      const current = transformRef.current
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
      const nextK = clamp(current.k * factor, MIN_K, MAX_K)
      if (nextK === current.k) return
      const ratio = nextK / current.k
      applyTransform({
        k: nextK,
        x: point.x - (point.x - current.x) * ratio,
        y: point.y - (point.y - current.y) * ratio
      })
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [applyTransform, clientToLocal])

  const handleBackgroundPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if ((event.target as Element | null)?.closest?.('.cw-relation-node')) return
    const svg = svgRef.current
    if (!svg) return
    const startLocal = clientToLocal(event.clientX, event.clientY)
    const startClientX = event.clientX
    const startClientY = event.clientY
    event.preventDefault()
    const start = transformRef.current
    panMovedRef.current = false
    setPanning(true)
    const onMove = (ev: PointerEvent) => {
      const local = clientToLocal(ev.clientX, ev.clientY)
      if (Math.abs(ev.clientX - startClientX) > 3 || Math.abs(ev.clientY - startClientY) > 3) {
        panMovedRef.current = true
      }
      applyTransform({
        ...start,
        x: start.x + (local.x - startLocal.x),
        y: start.y + (local.y - startLocal.y)
      })
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      setPanning(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const handleNodePointerDown = (event: ReactPointerEvent<SVGGElement>, node: GraphNode) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    event.preventDefault()
    event.stopPropagation()
    const startClientX = event.clientX
    const startClientY = event.clientY
    const originX = node.x
    const originY = node.y
    let moved = false
    dragMovedRef.current = false
    draggingRef.current = node.id
    setDraggingId(node.id)
    const onMove = (ev: PointerEvent) => {
      const startLocal = clientToLocal(startClientX, startClientY)
      const local = clientToLocal(ev.clientX, ev.clientY)
      const k = Math.max(0.01, transformRef.current.k)
      if (Math.abs(ev.clientX - startClientX) > 3 || Math.abs(ev.clientY - startClientY) > 3) {
        moved = true
      }
      const nextX = clamp(originX + (local.x - startLocal.x) / k, PADDING, VIEW_W - PADDING)
      const nextY = clamp(originY + (local.y - startLocal.y) / k, PADDING, VIEW_H - PADDING)
      const list = nodesRef.current
      const target = list.find((item) => item.id === node.id)
      if (target) {
        target.x = nextX
        target.y = nextY
        target.vx = 0
        target.vy = 0
        setNodes(list.map((item) => ({ ...item })))
      }
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      draggingRef.current = null
      setDraggingId(null)
      if (moved) {
        dragMovedRef.current = true
        setReheat((value) => value + 1)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const resetView = () => {
    applyTransform({ x: 0, y: 0, k: 1 })
    setHoverId(null)
    setReheat((value) => value + 1)
  }

  const hoverNeighbors = hoverId ? adjacency.get(hoverId) : null
  const selectedNeighbors = selectedId ? adjacency.get(selectedId) : null

  const nodeClass = (id: string, kind: RelationNodeKind) => {
    const classes = ['cw-relation-node', kind === 'article' ? 'is-article' : 'is-literature']
    if (id === selectedId) classes.push('active')
    if (id === hoverId) classes.push('hover')
    if (hoverId && (hoverId === id || hoverNeighbors?.has(id))) classes.push('neighbor')
    if (selectedId && (selectedId === id || selectedNeighbors?.has(id))) classes.push('linked')
    if (draggingId === id) classes.push('dragging')
    return classes.join(' ')
  }

  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const renderedEdges = edges
    .map((edge) => {
      const from = nodeById.get(edge.a)
      const to = nodeById.get(edge.b)
      return from && to ? { edge, from, to } : null
    })
    .filter((item): item is { edge: LiteratureEdge; from: GraphNode; to: GraphNode } => Boolean(item))

  return (
    <div className="cw-relation-canvas">
      <div className="cw-relation-toolbar">
        <div className="cw-relation-tools" role="group" aria-label="关联视图控制">
          <button
            type="button"
            className="cw-relation-btn"
            data-graph-zoom="out"
            title="缩小"
            onClick={() => zoomAt(1 / 1.18)}
          >
            −
          </button>
          <button
            type="button"
            className="cw-relation-btn"
            data-graph-zoom="in"
            title="放大"
            onClick={() => zoomAt(1.18)}
          >
            ＋
          </button>
          <button
            type="button"
            className="cw-relation-btn cw-relation-reset"
            title="重置缩放与位置"
            onClick={resetView}
          >
            重置
          </button>
        </div>
      </div>
      {items.length === 0 ? (
        <div className="cw-relation-graph-empty">
          <strong>{emptyTitle}</strong>
        </div>
      ) : (
        <svg
          ref={svgRef}
          className={`cw-literature-relation-graph ${panning ? 'is-panning' : ''}`}
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          role="img"
          aria-label="关联网络图"
          onPointerDown={handleBackgroundPointerDown}
          onWheel={(event: ReactWheelEvent<SVGSVGElement>) => {
            event.stopPropagation()
          }}
          onClick={(event) => {
            if (panMovedRef.current) {
              panMovedRef.current = false
              return
            }
            if ((event.target as Element | null)?.closest?.('.cw-relation-node')) return
            onClear()
          }}
        >
          <defs>
            <pattern id="cw-relation-grid" width="28" height="28" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="0.9" fill="#dcd6ec" />
            </pattern>
            {renderedEdges.map(({ edge, from, to }, index) =>
              edge.kind === 'mixed' ? (
                <linearGradient
                  key={`mixed-${edge.a}-${edge.b}`}
                  id={`cw-edge-mixed-${index}`}
                  gradientUnits="userSpaceOnUse"
                  x1={from.x.toFixed(1)}
                  y1={from.y.toFixed(1)}
                  x2={to.x.toFixed(1)}
                  y2={to.y.toFixed(1)}
                >
                  <stop
                    offset="0%"
                    stopColor={from.item.kind === 'article' ? '#efb92f' : '#a493da'}
                  />
                  <stop
                    offset="100%"
                    stopColor={from.item.kind === 'article' ? '#a493da' : '#efb92f'}
                  />
                </linearGradient>
              ) : null
            )}
          </defs>
          <rect
            className="cw-relation-graph-bg"
            width={VIEW_W}
            height={VIEW_H}
            fill="url(#cw-relation-grid)"
          />
          <g
            transform={`translate(${transform.x.toFixed(2)} ${transform.y.toFixed(2)}) scale(${transform.k.toFixed(3)})`}
          >
            {renderedEdges.map(({ edge, from, to }, index) => {
              const touched =
                edge.a === selectedId ||
                edge.b === selectedId ||
                edge.a === hoverId ||
                edge.b === hoverId
              const linked =
                (hoverId != null && (edge.a === hoverId || edge.b === hoverId)) ||
                (selectedId != null && (edge.a === selectedId || edge.b === selectedId))
              return (
                <line
                  key={`${edge.a}-${edge.b}`}
                  x1={from.x.toFixed(1)}
                  y1={from.y.toFixed(1)}
                  x2={to.x.toFixed(1)}
                  y2={to.y.toFixed(1)}
                  className={`cw-relation-edge is-${edge.kind} ${touched ? 'active' : ''} ${linked ? 'linked' : ''}`}
                  style={
                    edge.kind === 'mixed'
                      ? { stroke: `url(#cw-edge-mixed-${index})` }
                      : undefined
                  }
                  strokeWidth={Math.min(3.4, 0.9 + edge.weight * 0.22)}
                  data-edge-a={edge.a}
                  data-edge-b={edge.b}
                  data-edge-kind={edge.kind}
                >
                  <title>
                    {edge.shared.length ? `关联依据：${edge.shared.join('、')}` : '文献与文章关联'}
                  </title>
                </line>
              )
            })}
            {nodes.map((node) => {
              const active = node.id === selectedId
              const dimmed =
                hoverId != null && hoverId !== node.id && !hoverNeighbors?.has(node.id)
              const label = truncateLabel(node.item.title)
              return (
                <g
                  key={node.id}
                  className={`${nodeClass(node.id, node.item.kind)} ${dimmed ? 'dimmed' : ''}`}
                  data-record-id={node.id}
                  data-kind={node.item.kind}
                  data-graph-x={node.x.toFixed(1)}
                  data-graph-y={node.y.toFixed(1)}
                  transform={`translate(${node.x.toFixed(1)} ${node.y.toFixed(1)})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`${node.item.kind === 'article' ? '文章' : '文献'}：${node.item.title}`}
                  onPointerDown={(event) => handleNodePointerDown(event, node)}
                  onPointerEnter={() => setHoverId(node.id)}
                  onPointerLeave={() =>
                    setHoverId((current) => (current === node.id ? null : current))
                  }
                  onClick={(event) => {
                    event.stopPropagation()
                    if (dragMovedRef.current) {
                      dragMovedRef.current = false
                      return
                    }
                    if (panning) return
                    onSelect(node.id)
                  }}
                  onDoubleClick={(event) => {
                    event.stopPropagation()
                    onOpen?.(node.id)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelect(node.id)
                    }
                  }}
                >
                  {active && <circle className="cw-relation-halo" r={node.radius + 8} />}
                  <circle
                    className="cw-relation-dot"
                    r={active ? node.radius + 3 : node.radius}
                  />
                  <text y={node.radius + 14} textAnchor="middle">
                    {label}
                  </text>
                  <title>
                    {`${node.item.kind === 'article' ? '文章' : '文献'}：${node.item.title}${
                      node.item.year ? `（${node.item.year}）` : ''
                    }${node.degree ? ` · ${node.degree} 条关联` : ''}`}
                  </title>
                </g>
              )
            })}
          </g>
        </svg>
      )}
    </div>
  )
}
