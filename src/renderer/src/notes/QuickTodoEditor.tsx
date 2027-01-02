/**
 * 待办清单编辑区（随记内页与随记浮窗共用）：
 * - 圆形勾选框；已完成项置灰 + 删除线，保留原有顺序；
 * - 单项回车在其下方插入新待办并聚焦；空待办按 Backspace 删除并回到上一项；空待办失焦自动移除；
 * - 删除按钮默认隐藏，悬停 / 聚焦该行（或键盘聚焦按钮）才显示；触屏设备常显；
 * - 添加行固定在列表末尾，回车连续添加并保持聚焦；
 * - 顶部一行紧凑进度：已完成 x / y · 进度条 · 百分比，右侧「清除已完成」。
 * 仅负责交互与展示，数据的持久化（自动保存）由调用方通过 onChange 完成。
 */
import { useRef, type JSX, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react'
import { makeTodoItem, type QuickTodoItem } from './quickNotes'

export type QuickTodoEditorProps = {
  /** 当前待办列表（可含尚未填写文字的空项，空项不会被持久化）。 */
  items: QuickTodoItem[]
  /** 列表变更（勾选 / 改文字 / 插入 / 删除 / 清除已完成）。 */
  onChange: (next: QuickTodoItem[]) => void
  /** 列表末尾「添加行」输入框的值（受控）。 */
  addValue: string
  onAddValueChange: (value: string) => void
  /** 添加行回车 / 点击「添加」。 */
  onAdd: () => void
  /** 外部持有「添加行」输入框引用（新建待办后自动聚焦）。 */
  addInputRef?: RefObject<HTMLInputElement | null>
  /** 位置：随记内页（data-quicknotes-*）/ 浮窗（data-quicknote-*）。 */
  scope?: 'page' | 'popup'
  /** 布局修饰类名（内页 cw-todo--page / 浮窗 cw-todo--qn）。 */
  className?: string
}

const EMPTY_ITEM_PLACEHOLDER = '待办事项'

function toggleItem(item: QuickTodoItem): QuickTodoItem {
  if (item.done) {
    return { id: item.id, text: item.text, done: false, createdAt: item.createdAt }
  }
  return { ...item, done: true, doneAt: Date.now() }
}

export default function QuickTodoEditor({
  items,
  onChange,
  addValue,
  onAddValueChange,
  onAdd,
  addInputRef,
  scope = 'page',
  className
}: QuickTodoEditorProps): JSX.Element {
  const rowRefs = useRef(new Map<string, HTMLInputElement>())

  /** 聚焦某一待办行（等新行挂载后执行，光标落在末尾）。 */
  const focusRow = (id: string, attempt = 0): void => {
    window.setTimeout(
      () => {
        const el = rowRefs.current.get(id)
        if (!el) {
          if (attempt < 5) focusRow(id, attempt + 1)
          return
        }
        el.focus()
        try {
          const length = el.value.length
          el.setSelectionRange(length, length)
        } catch {
          /* ignore */
        }
      },
      attempt === 0 ? 0 : 16
    )
  }

  /** 在某项下方插入一条空待办并聚焦（随后旧空行会因失焦自动移除）。 */
  const insertAfter = (itemId: string): void => {
    const index = items.findIndex((item) => item.id === itemId)
    if (index < 0) return
    const created = makeTodoItem('')
    onChange([...items.slice(0, index + 1), created, ...items.slice(index + 1)])
    focusRow(created.id)
  }

  /** 删除某项；moveFocus 时回到上一项（没有上一项则下一项，再没有则回到添加行）。 */
  const removeItem = (itemId: string, moveFocus = false): void => {
    const index = items.findIndex((item) => item.id === itemId)
    if (index < 0) return
    const prev = index > 0 ? items[index - 1] : null
    const next = index < items.length - 1 ? items[index + 1] : null
    onChange(items.filter((item) => item.id !== itemId))
    if (!moveFocus) return
    const target = prev ?? next
    if (target) focusRow(target.id)
    else window.setTimeout(() => addInputRef?.current?.focus(), 0)
  }

  const changeText = (itemId: string, text: string): void => {
    onChange(items.map((item) => (item.id === itemId ? { ...item, text } : item)))
  }

  const handleRowKeyDown = (
    event: ReactKeyboardEvent<HTMLInputElement>,
    item: QuickTodoItem
  ): void => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault()
      insertAfter(item.id)
      return
    }
    if (event.key === 'Backspace' && item.text.length === 0) {
      event.preventDefault()
      removeItem(item.id, true)
    }
  }

  /** 空待办失焦即移除（未填写任何内容的行不保留）。 */
  const handleRowBlur = (item: QuickTodoItem): void => {
    if (item.text.trim()) return
    if (!items.some((entry) => entry.id === item.id)) return
    onChange(items.filter((entry) => entry.id !== item.id))
  }

  const clearDone = (): void => {
    onChange(items.filter((item) => !item.done))
  }

  // 进度只统计已填写文字的待办（尚未键入内容的空行不计入分母）
  const filled = items.filter((item) => item.text.trim().length > 0)
  const total = filled.length
  const doneCount = filled.filter((item) => item.done).length
  const percent = total > 0 ? Math.round((doneCount / total) * 100) : 0
  const hasAddValue = addValue.trim().length > 0
  const isPopup = scope === 'popup'

  return (
    <div
      className={`cw-todo${className ? ` ${className}` : ''}`}
      data-quicknotes-todo={isPopup ? undefined : ''}
      data-quicknote-todo={isPopup ? '' : undefined}
    >
      {total > 0 && (
        <div className="cw-todo-head">
          <span className="cw-todo-count" data-quicknotes-todo-count={isPopup ? undefined : ''}>
            已完成 {doneCount} / {total}
          </span>
          <div
            className="cw-todo-bar"
            role="progressbar"
            aria-label="待办完成进度"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={doneCount}
          >
            <i style={{ width: `${percent}%` }} />
          </div>
          <span className="cw-todo-pct" aria-hidden="true">
            {percent}%
          </span>
          {doneCount > 0 && (
            <button
              type="button"
              className="cw-todo-clear"
              data-quicknotes-todo-clear={isPopup ? undefined : ''}
              onClick={clearDone}
            >
              清除已完成
            </button>
          )}
        </div>
      )}

      <div className="cw-todo-list">
        {items.map((item) => (
          <div
            key={item.id}
            className={`cw-todo-item${item.done ? ' is-done' : ''}`}
            data-quicknotes-todo-item={isPopup ? undefined : item.id}
            data-quicknote-todo-item={isPopup ? item.id : undefined}
          >
            <button
              type="button"
              role="checkbox"
              aria-checked={item.done}
              aria-label={item.done ? '标记为未完成' : '标记为已完成'}
              className="cw-todo-check"
              data-quicknotes-todo-toggle={isPopup ? undefined : item.id}
              data-quicknote-todo-toggle={isPopup ? item.id : undefined}
              onClick={() =>
                onChange(items.map((entry) => (entry.id === item.id ? toggleItem(entry) : entry)))
              }
            >
              {item.done && (
                <svg
                  viewBox="0 0 24 24"
                  width="11"
                  height="11"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m5 12.5 4.5 4.5L19 7" />
                </svg>
              )}
            </button>
            <input
              ref={(el) => {
                if (el) rowRefs.current.set(item.id, el)
                else rowRefs.current.delete(item.id)
              }}
              className="cw-todo-text"
              type="text"
              value={item.text}
              placeholder={EMPTY_ITEM_PLACEHOLDER}
              aria-label="待办事项内容"
              onChange={(event) => changeText(item.id, event.target.value)}
              onKeyDown={(event) => handleRowKeyDown(event, item)}
              onBlur={() => handleRowBlur(item)}
            />
            <button
              type="button"
              className="cw-todo-del"
              title="删除该待办事项"
              aria-label="删除该待办事项"
              data-quicknotes-todo-remove={isPopup ? undefined : item.id}
              data-quicknote-todo-remove={isPopup ? item.id : undefined}
              onClick={() => removeItem(item.id)}
            >
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M6 6l12 12M18 6 6 18" />
              </svg>
            </button>
          </div>
        ))}

        <div className={`cw-todo-add${hasAddValue ? ' has-value' : ''}`}>
          <span className="cw-todo-add-plus" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M12 5v14M5 12h14" />
            </svg>
          </span>
          <input
            ref={addInputRef}
            type="text"
            className="cw-todo-add-input"
            data-quicknotes-todo-input={isPopup ? undefined : ''}
            data-quicknote-todo-input={isPopup ? '' : undefined}
            value={addValue}
            placeholder="添加待办事项，回车确认"
            aria-label="添加待办事项"
            onChange={(event) => onAddValueChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return
              if (event.ctrlKey || event.metaKey || event.altKey) return
              if (event.nativeEvent.isComposing) return
              event.preventDefault()
              onAdd()
            }}
          />
          <button
            type="button"
            className="cw-todo-add-btn"
            data-quicknotes-todo-add={isPopup ? undefined : ''}
            data-quicknote-todo-add={isPopup ? '' : undefined}
            disabled={!hasAddValue}
            onClick={onAdd}
          >
            添加
          </button>
        </div>
      </div>
    </div>
  )
}
