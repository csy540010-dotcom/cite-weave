// 阅读会话计时：只有阅读器真正打开且处于活动状态才累计时间。
// 处理页面切换、失焦/后台、无操作超时等边界；本模块不直接写 localStorage。

import type { ReadingSegment } from './readingStats'

export type ReadingDelta = {
  seconds: number
  page: number
  sectionKey?: string
  at: number
  isNewPage?: boolean
  isNewSession?: boolean
  /** 阅读器从真实 PDF 目录/书签识别出的章节结构，随首次 delta 上报一次 */
  outline?: ReadingSegment[]
  pageCount?: number
}

export const SESSION_RULES = {
  /** 无任何交互超过该时长即暂停，避免打开 PDF 后离开电脑仍累计 */
  idleTimeoutMs: 120_000,
  /** 定时把累计片段交给上层批量保存 */
  flushIntervalMs: 10_000,
  /** 短于此时长的片段不上报，减少抖动 */
  minDeltaSeconds: 0.5
}

type SessionOptions = {
  pageCount: number
  segments: ReadingSegment[]
  onDelta: (delta: ReadingDelta) => void
  now?: () => number
}

export class ReadingSession {
  private options: SessionOptions
  private active = false
  private lastTick = 0
  private lastInteraction = 0
  private currentPage = 1
  private pendingSeconds = 0
  private started = false
  private now: () => number

  constructor(options: SessionOptions) {
    this.options = options
    this.now = options.now ?? (() => Date.now())
  }

  /** 阅读器打开：开始计时，记录首次进入当前页。 */
  start(page = 1) {
    const t = this.now()
    this.active = true
    this.started = true
    this.lastTick = t
    this.lastInteraction = t
    this.currentPage = page
    this.pendingSeconds = 0
    this.options.onDelta({
      seconds: 0,
      page,
      sectionKey: this.sectionOf(page),
      at: t,
      isNewPage: true,
      isNewSession: true
    })
  }

  /** 活动状态恢复（窗口聚焦、从后台返回）。 */
  resume() {
    if (!this.started || this.active) return
    const t = this.now()
    this.active = true
    this.lastTick = t
    this.lastInteraction = t
  }

  /** 失焦、应用进入后台、阅读器暂时不可见时暂停；先结算已累计片段。 */
  pause() {
    if (!this.active) return
    this.settle(this.now(), false)
    this.active = false
  }

  /** 用户交互：重置无操作计时。 */
  interact() {
    this.lastInteraction = this.now()
    if (this.started && !this.active) this.resume()
  }

  /** 切换 PDF 页面：及时结算上一页停留时间，再开始新页。 */
  setPage(page: number) {
    const next = Math.max(1, Math.min(this.options.pageCount || 1, page))
    if (next === this.currentPage) return
    if (this.active) this.settle(this.now(), false)
    this.currentPage = next
    this.lastInteraction = this.now()
    this.options.onDelta({
      seconds: 0,
      page: next,
      sectionKey: this.sectionOf(next),
      at: this.now(),
      isNewPage: true
    })
  }

  /** 定时心跳：结算累计时间并检查无操作超时。 */
  tick() {
    if (!this.started || !this.active) return
    const t = this.now()
    const idleDeadline = this.lastInteraction + SESSION_RULES.idleTimeoutMs
    if (t > idleDeadline) {
      // 只把「最后一次交互 + 无操作阈值」之前的时间算作阅读。
      // 直接调用 pause() 会把用户离开电脑后的整段时间也结算进来，这里必须先截断。
      this.settle(idleDeadline, false)
      this.active = false
      return
    }
    this.settle(t, true)
  }

  /** 关闭阅读器：完成最后一次结算。 */
  finish() {
    if (this.active) this.settle(this.now(), false)
    this.flush()
    this.active = false
    this.started = false
  }

  /** 把当前累计片段交给上层（不等于写 localStorage，由上层批量控制）。 */
  flush() {
    if (this.pendingSeconds < SESSION_RULES.minDeltaSeconds) return
    this.options.onDelta({
      seconds: this.pendingSeconds,
      page: this.currentPage,
      sectionKey: this.sectionOf(this.currentPage),
      at: this.now()
    })
    this.pendingSeconds = 0
  }

  isActive() {
    return this.active
  }

  getPage() {
    return this.currentPage
  }

  private settle(t: number, keepActive: boolean) {
    const elapsed = (t - this.lastTick) / 1000
    this.lastTick = t
    if (elapsed > 0 && this.active) this.pendingSeconds += elapsed
    if (!keepActive) this.flush()
  }

  private sectionOf(page: number): string | undefined {
    const seg = this.options.segments.find(
      (item) => page >= item.startPage && page <= item.endPage
    )
    return seg?.key
  }
}
