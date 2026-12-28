/**
 * 全应用常规编辑快捷键兜底：
 * Electron 菜单 role 之外的渲染层兜底，保证任意输入框 / 文本域 / 可编辑区里
 * Ctrl/Cmd+A 都能稳定「全选当前编辑区」，不被局部的 keydown 处理或自定义编辑器吞掉。
 * 其余常规快捷键（复制 / 粘贴 / 剪切 / 撤销 / 重做）由主进程应用菜单的 role 提供。
 */

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'date',
  'datetime-local',
  'file',
  'hidden',
  'image',
  'month',
  'number',
  'radio',
  'range',
  'reset',
  'search',
  'submit',
  'time',
  'week'
])

function findEditable(target: EventTarget | null): HTMLElement | null {
  const element = target instanceof HTMLElement ? target : null
  if (!element) return null
  const editable = element.closest(
    'input, textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'
  ) as HTMLElement | null
  if (!editable) return null
  if (editable instanceof HTMLInputElement) {
    // search 类型支持选区，其余非文本类型不接管
    if (editable.type !== 'search' && NON_TEXT_INPUT_TYPES.has(editable.type)) return null
    if (editable.disabled || editable.readOnly) return null
  }
  if (editable instanceof HTMLTextAreaElement) {
    if (editable.disabled || editable.readOnly) return null
  }
  if (editable.isContentEditable) {
    const host = element.closest('[contenteditable="false"]') as HTMLElement | null
    if (host && editable.contains(host)) return null
  }
  return editable
}

export function selectAllInEditable(editable: HTMLElement): void {
  if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
    editable.focus({ preventScroll: true })
    try {
      editable.setSelectionRange(0, editable.value.length)
    } catch {
      editable.select()
    }
    return
  }
  // contenteditable / 富文本编辑器：只全选编辑区内容，避免把整个应用界面文字一起选中
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(editable)
  selection.removeAllRanges()
  selection.addRange(range)
  editable.focus({ preventScroll: true })
}

export function installGlobalEditShortcuts(): () => void {
  const handler = (event: KeyboardEvent): void => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return
    if (event.key.toLowerCase() !== 'a') return
    const editable = findEditable(event.target)
    if (!editable) return
    event.preventDefault()
    event.stopPropagation()
    selectAllInEditable(editable)
  }
  window.addEventListener('keydown', handler, true)
  return () => window.removeEventListener('keydown', handler, true)
}
