/**
 * 笔记库底部网络树（Obsidian Graph View 风格）：
 * - 基于共享标签 / 关键词的关系边做力导向布局（斥力 + 弹簧 + 碰撞 + 中心引力）；
 * - 节点可拖动，空白处可按住拖动平移，滚轮缩放；点击节点跳转，点击空白取消选择；
 * - 悬停节点高亮其直接关联邻居与连线。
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
import type { ClipRecord } from '../../../shared/clippingTypes'

export type RelationEdge = { a: string; b: string; weight: number; shared: string[] }

type GraphNode = {
  id: string
  clip: ClipRecord
  x: number
  y: number
  vx: number
  vy: number
  degree: number
  radius: number
}

type ViewTransform = { x: number; y: number; k: number }

const VIEW_W = 360
const VIEW_H = 300
const PADDING = 30
const MIN_K = 0.5
const MAX_K = 2.6

function hashSeed(value: string): number {
  let hash = 2166136261
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return Math.abs(hash)
}

function initialPosition(clipId: string, index: number, count: number): { x: number; y: number } {
  const cx = VIEW_W / 2
  const cy = VIEW_H / 2
  if (count <= 1) return { x: cx, y: cy }
  const seed = hashSeed(clipId)
  const golden = Math.PI * (3 - Math.sqrt(5))
  const ring = Math.sqrt((index + 0.5) / count)
  const radius = 56 + ring * 74
  const angle = index * golden + (seed % 360) * (Math.PI / 360) * 0.18
  return {
    x: cx + Math.cos(angle) * radius,
    y: cy + Math.sin(angle) * radius * 0.86
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export default function NotesRelationGraph({
  clips,
  edges,
  selectedId,
  onSelect,
  onClear
}: {
  clips: ClipRecord[]
  edges: RelationEdge[]
  selectedId: string | null
  onSelect: (id: string) => void
  onClear: () => void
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

  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>()
    for (const clip of clips) map.set(clip.id, new Set())
    for (const edge of edges) {
      map.get(edge.a)?.add(edge.b)
      map.get(edge.b)?.add(edge.a)
    }
    return map
  }, [clips, edges])

  // 数据变化：保留已有节点位置，新增节点从中心附近开始，并重新加热模拟。
  useEffect(() => {
    const previous = new Map(nodesRef.current.map((node) => [node.id, node]))
    const next: GraphNode[] = clips.map((clip, index) => {
      const degree = adjacency.get(clip.id)?.size ?? 0
      const old = previous.get(clip.id)
      const position = old
        ? { x: old.x, y: old.y }
        : initialPosition(clip.id, index, clips.length)
      return {
        id: clip.id,
        clip,
        x: position.x,
        y: position.y,
        vx: old?.vx ?? 0,
        vy: old?.vy ?? 0,
        degree,
        radius: Math.min(14, 6.5 + Math.sqrt(degree) * 2.4)
      }
    })
    nodesRef.current = next
    setNodes(next)
    setReheat((value) => value + 1)
  }, [clips, adjacency])

  // 力导向模拟：斥力 + 边弹簧 + 碰撞 + 中心引力。
  useEffect(() => {
    if (clips.length === 0) return
    let frame = 0
    let alpha = 1
    const edgeSet = edges
    const run = () => {
      const list = nodesRef.current
      if (list.length === 0) return
      const count = list.length
      const cx = VIEW_W / 2
      const cy = VIEW_H / 2
      for (let i = 0; i < count; i += 1) {
        const a = list[i]
        if (a.id === draggingRef.current) continue
        // 斥力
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
          const repel = (1700 * alpha) / Math.max(distSq, 60)
          a.vx += (dx / dist) * repel
          a.vy += (dy / dist) * repel
          // 碰撞（保持节点与标签不重叠）
          const minDist = a.radius + b.radius + 20
          if (dist < minDist) {
            const push = ((minDist - dist) / minDist) * 1.8 * alpha
            a.vx += (dx / dist) * push
            a.vy += (dy / dist) * push
          }
        }
        // 中心引力
        a.vx += (cx - a.x) * 0.0032 * alpha
        a.vy += (cy - a.y) * 0.0032 * alpha
      }
      // 边弹簧
      for (const edge of edgeSet) {
        const a = list.find((node) => node.id === edge.a)
        const b = list.find((node) => node.id === edge.b)
        if (!a || !b) continue
        const dx = b.x - a.x
        const dy = b.y - a.y
        const dist = Math.max(0.01, Math.hypot(dx, dy))
        const desired = 76
        const strength = 0.012 * Math.min(2.2, 0.7 + edge.weight * 0.28) * alpha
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
        node.vx = clamp(node.vx, -8, 8)
        node.vy = clamp(node.vy, -8, 8)
        node.x = clamp(node.x + node.vx, PADDING, VIEW_W - PADDING)
        node.y = clamp(node.y + node.vy, PADDING, VIEW_H - PADDING)
        moved += Math.abs(node.vx) + Math.abs(node.vy)
      }
      alpha *= 0.985
      setNodes(list.map((node) => ({ ...node })))
      if (alpha > 0.005 && moved > 0.08) {
        frame = window.requestAnimationFrame(run)
      }
    }
    frame = window.requestAnimationFrame(run)
    return () => window.cancelAnimationFrame(frame)
  }, [clips, edges, reheat])

  const clientToView = (clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const rect = svg.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return { x: 0, y: 0 }
    return {
      x: ((clientX - rect.left) / rect.width) * VIEW_W,
      y: ((clientY - rect.top) / rect.height) * VIEW_H
    }
  }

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
      const point = clientToView(event.clientX, event.clientY)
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
  }, [applyTransform])

  const handleBackgroundPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return
    if ((event.target as Element | null)?.closest?.('.cw-notes-relation-node')) return
    const svg = svgRef.current
    if (!svg) return
    const rect = svg.getBoundingClientRect()
    if (!(rect.width > 0) || !(rect.height > 0)) return
    event.preventDefault()
    const start = transformRef.current
    const startX = event.clientX
    const startY = event.clientY
    panMovedRef.current = false
    setPanning(true)
    const onMove = (ev: PointerEvent) => {
      const dx = ((ev.clientX - startX) / rect.width) * VIEW_W
      const dy = ((ev.clientY - startY) / rect.height) * VIEW_H
      if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) {
        panMovedRef.current = true
      }
      applyTransform({ ...start, x: start.x + dx, y: start.y + dy })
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
    const startX = event.clientX
    const startY = event.clientY
    const originX = node.x
    const originY = node.y
    const rect = svgRef.current?.getBoundingClientRect()
    if (!rect || !(rect.width > 0) || !(rect.height > 0)) return
    const k = Math.max(0.01, transformRef.current.k)
    let moved = false
    dragMovedRef.current = false
    draggingRef.current = node.id
    setDraggingId(node.id)
    const onMove = (ev: PointerEvent) => {
      const dx = ((ev.clientX - startX) / rect.width) * (VIEW_W / k)
      const dy = ((ev.clientY - startY) / rect.height) * (VIEW_H / k)
      if (Math.abs(ev.clientX - startX) > 3 || Math.abs(ev.clientY - startY) > 3) moved = true
      const nextX = clamp(originX + dx, PADDING, VIEW_W - PADDING)
      const nextY = clamp(originY + dy, PADDING, VIEW_H - PADDING)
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

  const nodeClass = (id: string) => {
    const classes = ['cw-notes-relation-node']
    if (id === selectedId) classes.push('active')
    if (id === hoverId) classes.push('hover')
    if (hoverId && (hoverId === id || hoverNeighbors?.has(id))) classes.push('neighbor')
    if (selectedId && (selectedId === id || selectedNeighbors?.has(id))) classes.push('linked')
    if (draggingId === id) classes.push('dragging')
    return classes.join(' ')
  }

  return (
    <div className="cw-notes-relation">
      <div className="cw-notes-graph-toolbar">
        <span className="cw-notes-graph-tip">
          {clips.length === 0
            ? '暂无笔记节点'
            : `力导向网络树 · ${clips.length} 节点 / ${edges.length} 连线`}
        </span>
        <div className="cw-notes-graph-tools" role="group" aria-label="网络树视图控制">
          <button
            type="button"
            className="cw-notes-graph-btn"
            data-graph-zoom="out"
            title="缩小"
            onClick={() => zoomAt(1 / 1.18)}
          >
            −
          </button>
          <button
            type="button"
            className="cw-notes-graph-btn"
            data-graph-zoom="in"
            title="放大"
            onClick={() => zoomAt(1.18)}
          >
            ＋
          </button>
          <button
            type="button"
            className="cw-notes-graph-btn cw-notes-graph-reset"
            title="重置缩放与位置"
            onClick={resetView}
          >
            重置
          </button>
        </div>
      </div>
      {clips.length === 0 ? (
        <div className="cw-notes-relation-empty">
          <strong>还没有笔记节点</strong>
          <span>保存的笔记会在这里自动连线成网络树。</span>
        </div>
      ) : (
        <svg
          ref={svgRef}
          className={`cw-notes-relation-graph ${panning ? 'is-panning' : ''}`}
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          role="img"
          aria-label="笔记网络树"
          onPointerDown={handleBackgroundPointerDown}
          onWheel={(event: ReactWheelEvent<SVGSVGElement>) => {
            // 原生 wheel 监听处理缩放（passive: false）；这里阻止 React 冒泡即可。
            event.stopPropagation()
          }}
          onClick={(event) => {
            if (panMovedRef.current) {
              panMovedRef.current = false
              return
            }
            if ((event.target as Element | null)?.closest?.('.cw-notes-relation-node')) return
            onClear()
          }}
        >
          <defs>
            <pattern id="cw-notes-graph-grid" width="24" height="24" patternUnits="userSpaceOnUse">
              <circle cx="1" cy="1" r="0.8" fill="#ddd8ec" />
            </pattern>
          </defs>
          <rect className="cw-notes-graph-bg" width={VIEW_W} height={VIEW_H} fill="url(#cw-notes-graph-grid)" />
          <g transform={`translate(${transform.x.toFixed(2)} ${transform.y.toFixed(2)}) scale(${transform.k.toFixed(3)})`}>
            {edges.map((edge) => {
              const from = nodes.find((node) => node.id === edge.a)
              const to = nodes.find((node) => node.id === edge.b)
              if (!from || !to) return null
              const touched =
                edge.a === selectedId ||
                edge.b === selectedId ||
                edge.a === hoverId ||
                edge.b === hoverId
              const neighborLink =
                (hoverId != null && (edge.a === hoverId || edge.b === hoverId)) ||
                (selectedId != null && (edge.a === selectedId || edge.b === selectedId))
              return (
                <line
                  key={`${edge.a}-${edge.b}`}
                  x1={from.x.toFixed(1)}
                  y1={from.y.toFixed(1)}
                  x2={to.x.toFixed(1)}
                  y2={to.y.toFixed(1)}
                  className={`cw-notes-relation-edge ${touched ? 'active' : ''} ${
                    neighborLink ? 'linked' : ''
                  }`}
                  strokeWidth={Math.min(3, 0.8 + edge.weight * 0.28)}
                >
                  <title>{edge.shared.length ? `共享：${edge.shared.join('、')}` : '关键词相近'}</title>
                </line>
              )
            })}
            {nodes.map((node) => {
              const active = node.id === selectedId
              const label = (node.clip.tags[0] ?? node.clip.title.trim()).slice(0, 10) || '未命名'
              const dimmed = hoverId != null && hoverId !== node.id && !hoverNeighbors?.has(node.id)
              return (
                <g
                  key={node.id}
                  className={`${nodeClass(node.id)} ${dimmed ? 'dimmed' : ''}`}
                  data-clip-id={node.id}
                  data-graph-x={node.x.toFixed(1)}
                  data-graph-y={node.y.toFixed(1)}
                  transform={`translate(${node.x.toFixed(1)} ${node.y.toFixed(1)})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`跳转到笔记：${node.clip.title}`}
                  onPointerDown={(event) => handleNodePointerDown(event, node)}
                  onPointerEnter={() => setHoverId(node.id)}
                  onPointerLeave={() => setHoverId((current) => (current === node.id ? null : current))}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (dragMovedRef.current) {
                      dragMovedRef.current = false
                      return
                    }
                    if (panning) return
                    onSelect(node.id)
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      onSelect(node.id)
                    }
                  }}
                >
                  {active && <circle className="cw-notes-relation-halo" r={node.radius + 7} />}
                  <circle
                    className="cw-notes-relation-dot"
                    r={active ? node.radius + 3 : node.radius}
                  />
                  <text y={node.radius + 12} textAnchor="middle">
                    {label}
                  </text>
                  <title>
                    {`${node.clip.title}${node.degree ? `（${node.degree} 条关联）` : ''}`}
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
