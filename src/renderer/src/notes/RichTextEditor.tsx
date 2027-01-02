/**
 * 轻量所见即所得富文本编辑器（零依赖，基于 contenteditable）：
 * - 工具条：撤销/重做、标题/正文、加粗/斜体/下划线/删除线、行内代码/代码块、高亮、引用、
 *   无序/有序/待办列表、对齐、链接、清除格式；
 * - 工具条按钮按选区状态高亮（queryCommandState + 祖先节点判断）；
 * - 支持 Markdown 快捷输入（# / > / - / 1. / [ ] / ```），粘贴富文本做安全清理，粘贴 Markdown 转换，纯文本保留换行；
 * - 保存时由外部调用 sanitizeRichHtml 处理；输入过程中不重置 DOM 以避免光标跳动。
 */
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent as ReactChangeEvent,
  type DragEvent as ReactDragEvent,
  type JSX,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type Ref
} from 'react'
import { createPortal } from 'react-dom'
import { getLibrarySnapshot } from '../ai/librarySnapshot'
import { looksLikeMarkdown, markdownOrTextToHtml, normalizeLinkUrl, sanitizeRichHtml } from './richText'

export type RichTextEditorHandle = {
  /** 在当前光标（或上次保存的选区）插入一段 HTML（如引用角标）。 */
  insertHtml: (html: string) => void
  /** 聚焦到正文末尾。 */
  focusEnd: () => void
}

type BlockTag = 'p' | 'h1' | 'h2' | 'h3' | 'h4' | 'blockquote' | 'pre'
type AlignValue = 'left' | 'center' | 'right'

type EditorFormatState = {
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
  unordered: boolean
  ordered: boolean
  todo: boolean
  block: BlockTag | 'li'
  align: AlignValue
  inlineCode: boolean
  highlight: boolean
  link: boolean
  superscript: boolean
  subscript: boolean
}

const INITIAL_FORMAT: EditorFormatState = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  unordered: false,
  ordered: false,
  todo: false,
  block: 'p',
  align: 'left',
  inlineCode: false,
  highlight: false,
  link: false,
  superscript: false,
  subscript: false
}

const BLOCK_TAG_NAMES = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'BLOCKQUOTE', 'PRE', 'LI'])
const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4'])
const ALIGN_TAGS = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'LI', 'BLOCKQUOTE'])

function findAncestor(
  node: Node | null,
  root: HTMLElement,
  predicate: (element: HTMLElement) => boolean
): HTMLElement | null {
  let current: Node | null = node
  while (current && current !== root) {
    if (current.nodeType === 1) {
      const element = current as HTMLElement
      if (predicate(element)) return element
    }
    current = current.parentNode
  }
  return null
}

function getBlockElement(node: Node | null, root: HTMLElement): HTMLElement | null {
  return findAncestor(node, root, (element) => BLOCK_TAG_NAMES.has(element.tagName))
}

function getBlockTag(node: Node | null, root: HTMLElement): BlockTag | 'li' {
  const block = getBlockElement(node, root)
  if (!block) return 'p'
  const tag = block.tagName
  if (tag === 'LI') return 'li'
  if (HEADING_TAGS.has(tag)) return tag.toLowerCase() as BlockTag
  if (tag === 'BLOCKQUOTE') return 'blockquote'
  if (tag === 'PRE') return 'pre'
  return 'p'
}

function isTodoList(list: HTMLElement | null): boolean {
  return Boolean(list && (list.tagName === 'UL' || list.tagName === 'OL') && list.getAttribute('data-todo') === 'true')
}

function isEmptyEditor(editor: HTMLElement): boolean {
  const text = (editor.textContent || '').replace(/\u200b/g, '').trim()
  if (text) return false
  return !editor.querySelector('hr, li, pre, table')
}

function setSelectionAtStart(element: HTMLElement): void {
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(element)
  range.collapse(true)
  selection.removeAllRanges()
  selection.addRange(range)
}

function selectNodeContents(element: HTMLElement): void {
  const selection = window.getSelection()
  if (!selection) return
  const range = document.createRange()
  range.selectNodeContents(element)
  selection.removeAllRanges()
  selection.addRange(range)
}

const BLOCK_HTML_RE = /<(?:p|div|h[1-6]|ul|ol|li|blockquote|pre|table|hr)\b/i

/** 光标所在的可编辑文本块（P / DIV / H1-4 / LI / BLOCKQUOTE / PRE），用于块级 HTML 插入时拆分段落。 */
function closestEditableBlock(node: Node, editor: HTMLElement): HTMLElement | null {
  let current: Node | null = node.nodeType === 1 ? node : node.parentNode
  while (current && current !== editor) {
    if (current.nodeType === 1) {
      const el = current as HTMLElement
      if (/^(P|DIV|H1|H2|H3|H4|LI|BLOCKQUOTE|PRE)$/.test(el.tagName)) {
        if (el !== editor) return el
      }
    }
    current = current.parentNode
  }
  return null
}

function currentRangeInside(editor: HTMLElement): Range | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!editor.contains(range.commonAncestorContainer)) return null
  return range
}

function selectionIsInside(element: HTMLElement): boolean {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0 || !selection.anchorNode) return false
  return element.contains(selection.anchorNode)
}

/** 选区快照：记录端点节点 / 偏移与锚点块内文本偏移，DOM 重排后用于把光标放回原处。 */
type SelectionSnapshot = {
  startNode: Node
  startOffset: number
  endNode: Node
  endOffset: number
  collapsed: boolean
  /** 锚点在其所在块内的文本偏移：原节点被整体移除时用于把光标放回等价位置。 */
  textOffset: number | null
}

function captureSelection(editor: HTMLElement, range?: Range | null): SelectionSnapshot | null {
  const target = range && editor.contains(range.commonAncestorContainer) ? range : currentRangeInside(editor)
  if (!target) return null
  const block = getBlockElement(target.startContainer, editor)
  let textOffset: number | null = null
  if (block) {
    try {
      const before = document.createRange()
      before.selectNodeContents(block)
      before.setEnd(target.startContainer, target.startOffset)
      textOffset = before.toString().length
    } catch {
      textOffset = null
    }
  }
  return {
    startNode: target.startContainer,
    startOffset: target.startOffset,
    endNode: target.endContainer,
    endOffset: target.endOffset,
    collapsed: target.collapsed,
    textOffset
  }
}

function restoreRangeSnapshot(editor: HTMLElement, snapshot: SelectionSnapshot | null): boolean {
  if (!snapshot) return false
  const { startNode, startOffset, endNode, endOffset } = snapshot
  if (!startNode.isConnected || !editor.contains(startNode)) return false
  if (!endNode.isConnected || !editor.contains(endNode)) return false
  const selection = window.getSelection()
  if (!selection) return false
  try {
    const range = document.createRange()
    range.setStart(startNode, startOffset)
    range.setEnd(endNode, endOffset)
    selection.removeAllRanges()
    selection.addRange(range)
    return true
  } catch {
    return false
  }
}

/** 在容器内按文本偏移放置折叠光标（节点被替换后仍能回到接近原来的位置）。 */
function placeCaretAtTextOffset(container: HTMLElement, offset: number): void {
  const selection = window.getSelection()
  if (!selection) return
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let remaining = Math.max(0, offset)
  let node = walker.nextNode()
  let last: Text | null = null
  while (node) {
    const text = node as Text
    const length = text.data.length
    if (remaining <= length) {
      const range = document.createRange()
      range.setStart(text, remaining)
      range.collapse(true)
      selection.removeAllRanges()
      selection.addRange(range)
      return
    }
    remaining -= length
    last = text
    node = walker.nextNode()
  }
  const range = document.createRange()
  if (last) {
    range.setStart(last, last.data.length)
    range.collapse(true)
  } else {
    range.selectNodeContents(container)
    range.collapse(true)
  }
  selection.removeAllRanges()
  selection.addRange(range)
}

/**
 * 恢复选区：优先按原端点还原（保留原选区 / 光标偏移）；
 * 端点节点已随 DOM 重排移除时，按锚点文本偏移放进 fallback 块。
 */
function restoreSelection(
  editor: HTMLElement,
  snapshot: SelectionSnapshot | null,
  fallback: HTMLElement | null
): boolean {
  if (restoreRangeSnapshot(editor, snapshot)) return true
  if (!fallback) return false
  if (snapshot && snapshot.textOffset !== null) {
    placeCaretAtTextOffset(fallback, snapshot.textOffset)
    return true
  }
  setSelectionAtStart(fallback)
  return true
}

/** 编辑器内的文本偏移（用于撤销 / 重做后把光标放到大致相同的位置）。 */
function textOffsetsInEditor(editor: HTMLElement): { start: number; end: number } | null {
  const selection = window.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  if (!editor.contains(range.commonAncestorContainer)) return null
  try {
    const before = document.createRange()
    before.selectNodeContents(editor)
    before.setEnd(range.startContainer, range.startOffset)
    const start = before.toString().length
    before.setEnd(range.endContainer, range.endOffset)
    const end = before.toString().length
    return { start: Math.min(start, end), end: Math.max(start, end) }
  } catch {
    return null
  }
}

function setCaretByTextOffsets(editor: HTMLElement, start: number, end: number): void {
  const selection = window.getSelection()
  if (!selection) return
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT)
  let node = walker.nextNode() as Text | null
  let consumed = 0
  let startPos: { node: Text; offset: number } | null = null
  let endPos: { node: Text; offset: number } | null = null
  while (node) {
    const length = node.data.length
    if (!startPos && start <= consumed + length) {
      startPos = { node, offset: Math.max(0, start - consumed) }
    }
    if (!endPos && end <= consumed + length) {
      endPos = { node, offset: Math.max(0, end - consumed) }
      break
    }
    consumed += length
    node = walker.nextNode() as Text | null
  }
  const range = document.createRange()
  if (startPos && endPos) {
    range.setStart(startPos.node, Math.min(startPos.offset, startPos.node.data.length))
    range.setEnd(endPos.node, Math.min(endPos.offset, endPos.node.data.length))
  } else {
    range.selectNodeContents(editor)
    range.collapse(false)
  }
  selection.removeAllRanges()
  selection.addRange(range)
}

type HistoryEntry = {
  html: string
  start: number
  end: number
}

const HISTORY_LIMIT = 60

/** 取编辑器内的有效选区；选区不在编辑器内时回退到最近保存的选区。 */
function activeRange(editor: HTMLElement, saved: Range | null): Range | null {
  const live = currentRangeInside(editor)
  if (live) return live
  if (saved && editor.contains(saved.commonAncestorContainer)) {
    const selection = window.getSelection()
    if (selection) {
      selection.removeAllRanges()
      selection.addRange(saved)
    }
    return saved.cloneRange()
  }
  return null
}

/** 找到包含 block 的顶层子块（如列表项所在的 ul/ol），用于在列表外插入表格 / 分割线。 */
function topLevelBlock(block: HTMLElement | null, editor: HTMLElement): HTMLElement | null {
  let current = block
  while (current && current.parentElement && current.parentElement !== editor) {
    current = current.parentElement
  }
  return current && current.parentElement === editor ? current : null
}

/**
 * 把列表项取出并转成独立的块（标题 / 引用 / 代码块 / 正文）：
 * 所在列表在前后剩余项处拆分，避免 execCommand('formatBlock') 把整个列表包进 <h1><ul>…
 */
function convertListItemToBlock(item: HTMLElement, tag: string): HTMLElement | null {
  const list = item.parentElement
  if (!list || (list.tagName !== 'UL' && list.tagName !== 'OL')) return null
  const parent = list.parentNode
  if (!parent) return null
  const children = Array.from(list.children)
  const index = children.indexOf(item)
  if (index < 0) return null
  const splitList = (items: Element[]): HTMLElement | null => {
    if (items.length === 0) return null
    const clone = list.cloneNode(false) as HTMLElement
    for (const child of items) clone.appendChild(child)
    return clone
  }
  const before = splitList(children.slice(0, index))
  const after = splitList(children.slice(index + 1))
  const block = document.createElement(tag)
  while (item.firstChild) block.appendChild(item.firstChild)
  ensureBlockHasContent(block)
  if (before) parent.insertBefore(before, list)
  parent.insertBefore(block, list)
  if (after) parent.insertBefore(after, list)
  list.remove()
  return block
}

/** 收集选区覆盖的块级元素（尽量支持跨多个顶层段落）。 */
function collectSelectedBlocks(editor: HTMLElement, range: Range): HTMLElement[] {
  const startBlock = getBlockElement(range.startContainer, editor)
  if (!startBlock) return []
  const endBlock = getBlockElement(range.endContainer, editor)
  if (range.collapsed || !endBlock || startBlock === endBlock) return [startBlock]
  if (startBlock.parentElement === editor && endBlock.parentElement === editor) {
    const blocks: HTMLElement[] = []
    let current: Element | null = startBlock
    while (current) {
      if (current.nodeType === 1 && BLOCK_TAG_NAMES.has((current as HTMLElement).tagName)) {
        blocks.push(current as HTMLElement)
      }
      if (current === endBlock) break
      current = current.nextElementSibling
    }
    if (blocks.length > 0) return blocks
  }
  return [startBlock]
}

function ensureBlockHasContent(element: HTMLElement): void {
  const hasStructure = Boolean(element.querySelector('br, hr, ul, ol, li, pre, blockquote, table'))
  if (hasStructure) return
  if (!(element.textContent || '').trim()) element.appendChild(document.createElement('br'))
}

/** 替换块级标签（保留子节点与行内格式），空块补 <br>；比 execCommand formatBlock 更干净。 */
function replaceBlockTag(block: HTMLElement, tag: string): HTMLElement {
  const next = document.createElement(tag)
  while (block.firstChild) next.appendChild(block.firstChild)
  ensureBlockHasContent(next)
  block.replaceWith(next)
  return next
}

function blockToListItem(block: HTMLElement): HTMLLIElement {
  const item = document.createElement('li')
  while (block.firstChild) item.appendChild(block.firstChild)
  ensureBlockHasContent(item)
  return item
}

/** 用 DOM 直接建列表：避免 Chromium 在 <p>/<h1> 里执行 insertUnorderedList 时产生 <p><ul> 嵌套。 */
function createListFromBlocks(
  blocks: HTMLElement[],
  kind: 'ul' | 'ol' | 'todo'
): { list: HTMLElement; items: HTMLLIElement[] } | null {
  const first = blocks[0]
  const parent = first?.parentNode
  if (!first || !parent) return null
  const list = document.createElement(kind === 'ol' ? 'ol' : 'ul')
  if (kind === 'todo') list.setAttribute('data-todo', 'true')
  parent.insertBefore(list, first)
  const items: HTMLLIElement[] = []
  for (const block of blocks) {
    if (!block.parentNode) continue
    const item = blockToListItem(block)
    list.appendChild(item)
    block.remove()
    items.push(item)
  }
  if (!list.firstChild) {
    list.remove()
    return null
  }
  return { list, items }
}

function convertListType(list: HTMLElement, target: 'ul' | 'ol', todo: boolean): HTMLElement {
  const sameTag = list.tagName.toLowerCase() === target
  if (sameTag) {
    if (todo) {
      list.setAttribute('data-todo', 'true')
    } else {
      list.removeAttribute('data-todo')
      for (const item of Array.from(list.querySelectorAll('li'))) item.removeAttribute('data-checked')
    }
    return list
  }
  const next = document.createElement(target)
  if (todo) next.setAttribute('data-todo', 'true')
  while (list.firstChild) next.appendChild(list.firstChild)
  if (todo) {
    for (const item of Array.from(next.querySelectorAll('li'))) item.setAttribute('data-checked', 'false')
  } else {
    for (const item of Array.from(next.querySelectorAll('li'))) item.removeAttribute('data-checked')
  }
  list.replaceWith(next)
  return next
}

/** 取消选中的列表项（转成段落），其余列表项按原位置重新组成列表。 */
function dissolveListItems(list: HTMLElement, selected: HTMLElement[]): HTMLElement[] {
  const parent = list.parentNode
  if (!parent) return []
  const created: HTMLElement[] = []
  const attributes = Array.from(list.attributes).map((attribute) => [attribute.name, attribute.value] as const)
  let currentList: HTMLElement | null = null
  const ensureList = (): HTMLElement => {
    if (currentList) return currentList
    const next = document.createElement(list.tagName.toLowerCase())
    for (const [name, value] of attributes) next.setAttribute(name, value)
    parent.insertBefore(next, list)
    currentList = next
    return next
  }
  for (const child of Array.from(list.children)) {
    if (selected.includes(child as HTMLElement)) {
      currentList = null
      const paragraph = document.createElement('p')
      while (child.firstChild) paragraph.appendChild(child.firstChild)
      ensureBlockHasContent(paragraph)
      parent.insertBefore(paragraph, list)
      created.push(paragraph)
      child.remove()
    } else {
      ensureList().appendChild(child)
    }
  }
  list.remove()
  return created
}

const MAX_IMAGE_EDGE = 1400
const MAX_IMAGE_BYTES = 480 * 1024

function isSupportedImageType(type: string): boolean {
  return /^image\/(png|jpe?g|gif|webp)$/i.test(type)
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('图片加载失败'))
    image.src = src
  })
}

/** 本地图片转 data URL：尺寸过大或文件过大时等比压缩为 JPEG，避免笔记体积失控。 */
async function prepareImageFile(file: File): Promise<{ dataUrl: string; alt: string } | null> {
  if (!isSupportedImageType(file.type)) return null
  const raw = await readFileAsDataUrl(file)
  if (!/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(raw)) return null
  const alt = (file.name || '图片').replace(/\.[a-z0-9]+$/i, '').slice(0, 80) || '图片'
  try {
    const image = await loadImageElement(raw)
    const longest = Math.max(image.naturalWidth, image.naturalHeight, 1)
    if (longest <= MAX_IMAGE_EDGE && file.size <= MAX_IMAGE_BYTES) return { dataUrl: raw, alt }
    const scale = Math.min(1, MAX_IMAGE_EDGE / longest)
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return { dataUrl: raw, alt }
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.85), alt }
  } catch {
    return { dataUrl: raw, alt }
  }
}

type ToolButtonProps = {
  label?: string
  icon?: JSX.Element
  title: string
  active?: boolean
  disabled?: boolean
  className?: string
  onClick: () => void
}

function ToolButton({
  label,
  icon,
  title,
  active = false,
  disabled = false,
  className = '',
  onClick
}: ToolButtonProps): JSX.Element {
  return (
    <button
      type="button"
      className={`cw-rt-tool${active ? ' active' : ''}${icon && !label ? ' is-icon' : ''}${className ? ` ${className}` : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
    >
      {icon}
      {label && <span>{label}</span>}
    </button>
  )
}

type ToolIconName =
  | 'undo'
  | 'redo'
  | 'ul'
  | 'ol'
  | 'todo'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'link'
  | 'image'
  | 'hr'

function ToolIcon({ name }: { name: ToolIconName }): JSX.Element {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {name === 'undo' && (
        <>
          <path d="M5 6.5h5.4a3.25 3.25 0 0 1 0 6.5H6.8" />
          <path d="M7.4 4 4.9 6.5 7.4 9" />
        </>
      )}
      {name === 'redo' && (
        <>
          <path d="M11 6.5H5.6a3.25 3.25 0 0 0 0 6.5h3.6" />
          <path d="M8.6 4 11.1 6.5 8.6 9" />
        </>
      )}
      {name === 'ul' && (
        <>
          <path d="M5.8 4.3h7.4M5.8 8h7.4M5.8 11.7h7.4" />
          <circle cx="2.8" cy="4.3" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="2.8" cy="8" r="0.9" fill="currentColor" stroke="none" />
          <circle cx="2.8" cy="11.7" r="0.9" fill="currentColor" stroke="none" />
        </>
      )}
      {name === 'ol' && (
        <>
          <path d="M6.6 4.3h6.6M6.6 8h6.6M6.6 11.7h6.6" />
          <path d="M2.3 3.9 3 3.5v2.2M1.8 8.2c.1-.5.5-.8 1-.8.6 0 1 .3 1 .8 0 .4-.3.7-.9 1.1l-1.1.7h2.2M1.9 11.1c.2-.4.6-.6 1-.6.6 0 1 .3 1 .8 0 .4-.3.6-.7.6.5 0 .9.3.9.8 0 .5-.5.9-1.1.9-.5 0-.9-.2-1.1-.6" />
        </>
      )}
      {name === 'todo' && (
        <>
          <rect x="1.9" y="3.2" width="4" height="4" rx="1" />
          <path d="m2.6 5.2.8.8 1.4-1.6" />
          <rect x="1.9" y="9" width="4" height="4" rx="1" />
          <path d="M8.4 5.2h5.2M8.4 11h5.2" />
        </>
      )}
      {name === 'align-left' && <path d="M2.4 4h11.2M2.4 8h7.2M2.4 12h11.2" />}
      {name === 'align-center' && <path d="M2.4 4h11.2M4.4 8h7.2M2.4 12h11.2" />}
      {name === 'align-right' && <path d="M2.4 4h11.2M6.4 8h7.2M2.4 12h11.2" />}
      {name === 'link' && (
        <>
          <path d="M6.6 9.4 9.4 6.6" />
          <path d="M5.6 7.3 4.4 8.5a2.3 2.3 0 0 0 3.2 3.2l1.2-1.2" />
          <path d="M10.4 8.7l1.2-1.2a2.3 2.3 0 0 0-3.2-3.2L7.2 5.5" />
        </>
      )}
      {name === 'image' && (
        <>
          <rect x="2.1" y="3" width="11.8" height="10" rx="2" />
          <circle cx="5.5" cy="6.3" r="1.05" />
          <path d="m2.8 11.4 3.1-2.6 2.2 1.9 2-1.8 3 2.6" />
        </>
      )}
      {name === 'hr' && (
        <>
          <path d="M2.4 8h11.2" />
          <path d="M4.4 4.3h7.2M4.4 11.7h7.2" opacity="0.45" />
        </>
      )}
    </svg>
  )
}

export type RichTextEditorProps = {
  value: string
  onChange: (html: string) => void
  placeholder?: string
  ariaLabel?: string
  /** 按 Ctrl/Cmd+S 时触发外部保存。 */
  onSave?: () => void
  /** 外部调用编辑器能力（如论文编辑器插入引用角标）。 */
  handleRef?: Ref<RichTextEditorHandle>
  /** 把格式工具条渲染到外部容器（论文编辑器顶部 Word 风格功能区）；不传则内联渲染。 */
  toolbarHost?: HTMLElement | null
  /** 打开链接：外部 http(s) 或文献库链接 citeweave://library/<id>；不传时外部链接用系统浏览器打开。 */
  onOpenLink?: (href: string) => void
}

const RECORD_LINK_RE = /^citeweave:\/\/(library|article)\/([A-Za-z0-9_.:-]{1,120})$/

type LibraryPickItem = {
  id: string
  title: string
  authors?: string[]
  year?: string
  venue?: string
}

/** 文献库候选：优先内存快照（主窗口）；浮窗等独立页面没有快照时回退读本地文献记录。 */
function collectLibraryPickItems(): LibraryPickItem[] {
  const snapshot = getLibrarySnapshot()
  if (snapshot.length > 0) {
    return snapshot.map((item) => ({
      id: String(item.id),
      title: String(item.title || '未命名文献'),
      authors: Array.isArray(item.authors) ? item.authors : undefined,
      year: item.year ? String(item.year) : undefined,
      venue: item.venue ? String(item.venue) : undefined
    }))
  }
  const out: LibraryPickItem[] = []
  const seen = new Set<string>()
  try {
    const raw = JSON.parse(localStorage.getItem('citeweave-recent-imports') || '[]')
    if (Array.isArray(raw)) {
      for (const record of raw) {
        if (!record || typeof record !== 'object') continue
        const id = String((record as { id?: unknown }).id || '')
        if (!id || seen.has(id)) continue
        if ((record as { isClip?: boolean }).isClip) continue
        const meta = ((record as { metadata?: Record<string, unknown> }).metadata || {}) as Record<string, unknown>
        const title = String(meta.title || (record as { name?: unknown }).name || '').trim()
        if (!title) continue
        seen.add(id)
        const rawAuthors = meta.authors
        const authors = Array.isArray(rawAuthors)
          ? rawAuthors.map((author) => String(author)).filter(Boolean)
          : typeof rawAuthors === 'string' && rawAuthors.trim()
            ? rawAuthors.split(/[,;，；]/).map((author) => author.trim()).filter(Boolean)
            : undefined
        out.push({
          id,
          title,
          ...(authors && authors.length ? { authors } : {}),
          ...(meta.year ? { year: String(meta.year) } : {}),
          ...(meta.venue || meta.journal
            ? { venue: String(meta.venue || meta.journal) }
            : {})
        })
      }
    }
  } catch {
    /* 本地记录不可读时只保留快照结果 */
  }
  return out
}

export default function RichTextEditor({
  value,
  onChange,
  placeholder = '写下你的想法、摘录或待办…',
  ariaLabel = '笔记正文',
  onSave,
  handleRef,
  toolbarHost,
  onOpenLink
}: RichTextEditorProps): JSX.Element {
  const editorRef = useRef<HTMLDivElement>(null)
  const lastValueRef = useRef<string>('\u0000')
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const onOpenLinkRef = useRef(onOpenLink)
  const linkInputRef = useRef<HTMLInputElement>(null)
  const libraryQueryRef = useRef<HTMLInputElement>(null)
  const savedRangeRef = useRef<Range | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  /** 编辑器内撤销 / 重做栈：覆盖自定义 DOM 操作（列表、标题、表格、分割线等），
   *  浏览器原生 execCommand('undo') 无法撤销这些 DOM 重排。 */
  const historyRef = useRef<{ entries: HistoryEntry[]; index: number }>({ entries: [], index: -1 })
  const historyTimerRef = useRef<number | null>(null)
  onChangeRef.current = onChange
  onSaveRef.current = onSave
  onOpenLinkRef.current = onOpenLink

  const [format, setFormat] = useState<EditorFormatState>(INITIAL_FORMAT)
  const [isEmpty, setIsEmpty] = useState(true)
  const [linkInput, setLinkInput] = useState<string | null>(null)
  const [linkError, setLinkError] = useState('')
  /** 链接栏模式：外部网址 / 从文献库选一条文献嵌入链接。 */
  const [linkTab, setLinkTab] = useState<'external' | 'library'>('external')
  const [libraryQuery, setLibraryQuery] = useState('')
  const [imageBusy, setImageBusy] = useState(false)
  const linkBarOpen = linkInput !== null

  const updateFormatState = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const selection = window.getSelection()
    if (!selection || selection.rangeCount === 0) return
    const anchor = selection.anchorNode
    if (!anchor || !editor.contains(anchor)) return

    const query = (command: string): boolean => {
      try {
        return Boolean(document.queryCommandState(command))
      } catch {
        return false
      }
    }

    const list = findAncestor(anchor, editor, (element) => element.tagName === 'UL' || element.tagName === 'OL')
    const todo = isTodoList(list)
    const block = getBlockTag(anchor, editor)
    const codeElement = findAncestor(anchor, editor, (element) => element.tagName === 'CODE')
    const preElement = findAncestor(anchor, editor, (element) => element.tagName === 'PRE')
    const alignElement = findAncestor(anchor, editor, (element) => ALIGN_TAGS.has(element.tagName))
    const alignStyle = alignElement?.style.textAlign || ''
    const align: AlignValue = alignStyle === 'center' ? 'center' : alignStyle === 'right' ? 'right' : 'left'
    // 已勾选的待办行靠 CSS 画删除线，queryCommandState('strikeThrough') 会误判成「删除线」；
    // 只有在真的存在 s/strike/del 或行内删除线样式时才算删除线激活。
    const strikeMarkup = Boolean(
      findAncestor(
        anchor,
        editor,
        (element) =>
          element.tagName === 'S' ||
          element.tagName === 'STRIKE' ||
          element.tagName === 'DEL' ||
          /line-through/i.test(element.style.textDecoration || element.style.textDecorationLine || '')
      )
    )
    const todoItem = findAncestor(anchor, editor, (element) => element.tagName === 'LI')
    const inCheckedTodo = Boolean(
      todoItem &&
        todoItem.parentElement &&
        isTodoList(todoItem.parentElement) &&
        todoItem.getAttribute('data-checked') === 'true'
    )

    const next: EditorFormatState = {
      bold: query('bold'),
      italic: query('italic'),
      underline: query('underline'),
      strike: strikeMarkup || (query('strikeThrough') && !inCheckedTodo),
      unordered: Boolean(list && list.tagName === 'UL' && !todo),
      ordered: Boolean(list && list.tagName === 'OL' && !todo),
      todo,
      block,
      align,
      inlineCode: Boolean(codeElement && !preElement),
      highlight: Boolean(findAncestor(anchor, editor, (element) => element.tagName === 'MARK')),
      link: Boolean(findAncestor(anchor, editor, (element) => element.tagName === 'A')),
      superscript:
        query('superscript') ||
        Boolean(findAncestor(anchor, editor, (element) => element.tagName === 'SUP')),
      subscript:
        query('subscript') ||
        Boolean(findAncestor(anchor, editor, (element) => element.tagName === 'SUB'))
    }
    setFormat((previous) => {
      for (const key of Object.keys(next) as Array<keyof EditorFormatState>) {
        if (previous[key] !== next[key]) return next
      }
      return previous
    })
  }, [])

  const snapshotHistory = useCallback((): HistoryEntry => {
    const editor = editorRef.current
    const html = editor ? editor.innerHTML : ''
    const offsets = editor ? textOffsetsInEditor(editor) : null
    return { html, start: offsets?.start ?? 0, end: offsets?.end ?? 0 }
  }, [])

  const commitHistory = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const entry = snapshotHistory()
    const history = historyRef.current
    const current = history.entries[history.index]
    if (current && current.html === entry.html) {
      // 内容未变时只同步光标偏移，不新增历史步
      history.entries[history.index] = { ...current, start: entry.start, end: entry.end }
      return
    }
    history.entries = history.entries.slice(0, history.index + 1)
    history.entries.push(entry)
    if (history.entries.length > HISTORY_LIMIT) {
      history.entries.splice(0, history.entries.length - HISTORY_LIMIT)
    }
    history.index = history.entries.length - 1
  }, [snapshotHistory])

  /** 执行会修改 DOM 的操作前调用：先把当前内容记入历史，便于撤销回到操作前。 */
  const beginHistoryChange = useCallback(() => {
    if (historyTimerRef.current) {
      window.clearTimeout(historyTimerRef.current)
      historyTimerRef.current = null
    }
    commitHistory()
  }, [commitHistory])

  const emitChange = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const html = editor.innerHTML
    lastValueRef.current = html
    onChangeRef.current(html)
    setIsEmpty(isEmptyEditor(editor))
    updateFormatState()
    // 输入 / 命令执行后延迟记入历史：连续输入合并成一步，避免每个字符一条记录
    if (historyTimerRef.current) window.clearTimeout(historyTimerRef.current)
    historyTimerRef.current = window.setTimeout(() => {
      historyTimerRef.current = null
      commitHistory()
    }, 450)
  }, [commitHistory, updateFormatState])

  // 外部 value 变化（切换笔记 / 保存后刷新）时同步到编辑器 DOM；自身输入产生的回流不重设，避免光标跳动。
  useLayoutEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    if (value !== lastValueRef.current) {
      editor.innerHTML = value || '<p><br></p>'
      lastValueRef.current = value
      setIsEmpty(isEmptyEditor(editor))
      if (historyTimerRef.current) {
        window.clearTimeout(historyTimerRef.current)
        historyTimerRef.current = null
      }
      historyRef.current = { entries: [{ html: editor.innerHTML, start: 0, end: 0 }], index: 0 }
    } else if (!editor.innerHTML) {
      editor.innerHTML = '<p><br></p>'
      setIsEmpty(true)
    }
  }, [value])

  useEffect(
    () => () => {
      if (historyTimerRef.current) window.clearTimeout(historyTimerRef.current)
    },
    []
  )

  /** 撤销 / 重做：基于内部 HTML 历史栈，自定义 DOM 操作与浏览器命令都能撤回。 */
  const applyHistory = useCallback(
    (direction: 'undo' | 'redo') => {
      const editor = editorRef.current
      if (!editor) return
      if (historyTimerRef.current) {
        window.clearTimeout(historyTimerRef.current)
        historyTimerRef.current = null
      }
      const history = historyRef.current
      if (!history.entries[history.index]) {
        historyRef.current = { entries: [{ ...snapshotHistory() }], index: 0 }
        return
      }
      const live = snapshotHistory()
      // 还有未记入历史的最新输入 / 变更：先把它压栈，撤销应回到它之前的状态
      if (history.entries[history.index].html !== live.html) commitHistory()
      const targetIndex = history.index + (direction === 'undo' ? -1 : 1)
      if (targetIndex < 0 || targetIndex >= history.entries.length) return
      history.index = targetIndex
      const entry = history.entries[targetIndex]
      const html = entry.html || '<p><br></p>'
      editor.focus()
      editor.innerHTML = html
      lastValueRef.current = html
      setCaretByTextOffsets(editor, entry.start, entry.end)
      const selection = window.getSelection()
      if (selection && selection.rangeCount > 0) {
        savedRangeRef.current = selection.getRangeAt(0).cloneRange()
      }
      emitChange()
    },
    [commitHistory, emitChange, snapshotHistory]
  )

  useEffect(() => {
    const handleSelectionChange = (): void => {
      const editor = editorRef.current
      const selection = window.getSelection()
      if (!editor || !selection || selection.rangeCount === 0) return
      if (!selection.anchorNode || !editor.contains(selection.anchorNode)) return
      try {
        savedRangeRef.current = selection.getRangeAt(0).cloneRange()
      } catch {
        /* 忽略不可克隆的选区 */
      }
      updateFormatState()
    }
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => document.removeEventListener('selectionchange', handleSelectionChange)
  }, [updateFormatState])

  useEffect(() => {
    if (!linkBarOpen) return
    const input = linkTab === 'library' ? libraryQueryRef.current : linkInputRef.current
    if (!input) return
    input.focus()
    if (linkTab !== 'library') input.select()
  }, [linkBarOpen, linkTab])

  const runCommand = useCallback(
    (command: string, commandValue?: string) => {
      const editor = editorRef.current
      if (!editor) return
      beginHistoryChange()
      if (selectionIsInside(editor)) {
        editor.focus()
      } else {
        editor.focus()
        activeRange(editor, savedRangeRef.current)
      }
      try {
        document.execCommand(command, false, commandValue)
      } catch {
        // 不支持的命令忽略
      }
      emitChange()
    },
    [beginHistoryChange, emitChange]
  )

  const toggleBlock = useCallback(
    (tag: BlockTag) => {
      const editor = editorRef.current
      if (!editor) return
      const range = activeRange(editor, savedRangeRef.current)
      if (!range) return
      const snapshot = captureSelection(editor, range)
      beginHistoryChange()
      const current = getBlockTag(range.startContainer, editor)
      if (current === 'li') {
        // 列表项内切换块类型：把该项从列表里取出并转成目标块，避免生成 <h1><ul><li> 之类的非法嵌套
        const item = getBlockElement(range.startContainer, editor)
        if (!item || item.tagName !== 'LI') return
        const nextTag = tag === 'p' ? 'p' : tag
        const next = convertListItemToBlock(item, nextTag)
        if (!next) return
        restoreSelection(editor, snapshot, next)
        emitChange()
        return
      }
      const block = getBlockElement(range.startContainer, editor)
      if (!block) return
      const nextTag = current === tag ? 'p' : tag
      const next = replaceBlockTag(block, nextTag)
      restoreSelection(editor, snapshot, next)
      emitChange()
    },
    [beginHistoryChange, emitChange]
  )

  const toggleAlign = useCallback(
    (align: AlignValue) => {
      const command = align === 'center' ? 'justifyCenter' : align === 'right' ? 'justifyRight' : 'justifyLeft'
      runCommand(command)
    },
    [runCommand]
  )

  const toggleInlineWrap = useCallback(
    (tag: 'code' | 'mark') => {
      const editor = editorRef.current
      if (!editor) return
      const selection = window.getSelection()
      const range = activeRange(editor, savedRangeRef.current)
      if (!selection || !range) return
      beginHistoryChange()
      const tagName = tag.toUpperCase()
      const existing =
        tag === 'code'
          ? findAncestor(
              range.commonAncestorContainer,
              editor,
              (element) =>
                element.tagName === 'CODE' &&
                !findAncestor(element, editor, (parent) => parent.tagName === 'PRE')
            )
          : findAncestor(range.commonAncestorContainer, editor, (element) => element.tagName === tagName)
      if (existing) {
        const parent = existing.parentNode
        if (!parent) return
        const text = existing.textContent || ''
        const textNode = document.createTextNode(text || '\u200b')
        parent.replaceChild(textNode, existing)
        const nextRange = document.createRange()
        nextRange.selectNodeContents(textNode)
        selection.removeAllRanges()
        selection.addRange(nextRange)
        emitChange()
        return
      }
      if (range.collapsed) return
      const text = range.toString()
      if (!text) return
      const wrapper = document.createElement(tag)
      wrapper.textContent = text
      range.deleteContents()
      range.insertNode(wrapper)
      const after = document.createRange()
      after.selectNodeContents(wrapper)
      after.collapse(false)
      selection.removeAllRanges()
      selection.addRange(after)
      emitChange()
    },
    [beginHistoryChange, emitChange]
  )

  const openLinkEditor = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const range = currentRangeInside(editor)
    if (!range) return
    savedRangeRef.current = range.cloneRange()
    const existing = findAncestor(range.commonAncestorContainer, editor, (element) => element.tagName === 'A')
    const existingHref = existing?.getAttribute('href') || 'https://'
    setLinkInput(existingHref)
    setLinkTab(RECORD_LINK_RE.test(existingHref) ? 'library' : 'external')
    setLibraryQuery('')
    setLinkError('')
  }, [])

  const cancelLinkEditor = useCallback(() => {
    savedRangeRef.current = null
    setLinkInput(null)
    setLinkError('')
    setLibraryQuery('')
  }, [])

  /** 把链接写入保存的选区：有选中文字则包住文字，无选区则插入 label（文献链接用标题）。 */
  const applyLinkHref = useCallback(
    (rawHref: string, labelOverride?: string, titleOverride?: string): boolean => {
      const href = normalizeLinkUrl(rawHref)
      if (!href) {
        setLinkError('请输入 http(s):// 开头的网址或 mailto: 邮箱地址，或从文献库选择一条文献')
        return false
      }
      const editor = editorRef.current
      const saved = savedRangeRef.current
      if (!editor) return false
      beginHistoryChange()
      editor.focus()
      if (!saved || !editor.contains(saved.commonAncestorContainer)) {
        setLinkError('原选区已失效，请重新选择文字后再试')
        return false
      }
      const selection = window.getSelection()
      if (!selection) return false
      const existingLink = findAncestor(saved.commonAncestorContainer, editor, (element) => element.tagName === 'A')
      if (existingLink) {
        existingLink.setAttribute('href', href)
        existingLink.setAttribute('target', '_blank')
        existingLink.setAttribute('rel', 'noopener noreferrer')
        if (titleOverride) existingLink.setAttribute('title', titleOverride.slice(0, 300))
        else existingLink.removeAttribute('title')
        if (labelOverride && !existingLink.textContent?.trim()) existingLink.textContent = labelOverride
      } else {
        selection.removeAllRanges()
        selection.addRange(saved)
        const range = selection.getRangeAt(0)
        const anchor = document.createElement('a')
        anchor.setAttribute('href', href)
        anchor.setAttribute('target', '_blank')
        anchor.setAttribute('rel', 'noopener noreferrer')
        if (titleOverride) anchor.setAttribute('title', titleOverride.slice(0, 300))
        if (range.collapsed) {
          anchor.textContent = labelOverride || href
          range.insertNode(anchor)
          const after = document.createRange()
          after.setStartAfter(anchor)
          after.collapse(true)
          selection.removeAllRanges()
          selection.addRange(after)
        } else {
          anchor.textContent = range.toString()
          range.deleteContents()
          range.insertNode(anchor)
          selectNodeContents(anchor)
        }
      }
      savedRangeRef.current = null
      setLinkInput(null)
      setLinkError('')
      setLibraryQuery('')
      emitChange()
      return true
    },
    [beginHistoryChange, emitChange]
  )

  const applyLink = useCallback(() => {
    if (linkInput === null) return
    applyLinkHref(linkInput)
  }, [applyLinkHref, linkInput])

  const applyLibraryLink = useCallback(
    (item: LibraryPickItem, kind: 'library' | 'article' = 'library') => {
      const title = (item.title || '未命名文献').trim()
      const meta = [item.authors?.slice(0, 1).join(', '), item.year, item.venue].filter(Boolean).join(' · ')
      applyLinkHref(`citeweave://${kind}/${item.id}`, title, meta ? `${title}（${meta}）` : title)
    },
    [applyLinkHref]
  )

  const libraryPickItems = useMemo(
    () => (linkBarOpen && linkTab === 'library' ? collectLibraryPickItems() : []),
    [linkBarOpen, linkTab]
  )
  const filteredLibraryPickItems = useMemo(() => {
    const keyword = libraryQuery.trim().toLowerCase()
    const list = keyword
      ? libraryPickItems.filter((item) =>
          `${item.title} ${(item.authors ?? []).join(' ')} ${item.year ?? ''} ${item.venue ?? ''}`
            .toLowerCase()
            .includes(keyword)
        )
      : libraryPickItems
    return list.slice(0, 80)
  }, [libraryPickItems, libraryQuery])

  const toggleList = useCallback(
    (kind: 'ul' | 'ol' | 'todo') => {
      const editor = editorRef.current
      if (!editor) return
      const range = activeRange(editor, savedRangeRef.current)
      if (!range) return
      const snapshot = captureSelection(editor, range)
      beginHistoryChange()
      const blocks = collectSelectedBlocks(editor, range)
      if (blocks.length === 0) return
      const startIndex = Math.max(
        0,
        blocks.findIndex(
          (block) => block === range.startContainer || block.contains(range.startContainer)
        )
      )
      const firstItem = blocks[0].tagName === 'LI' ? blocks[0] : null
      const list = firstItem?.parentElement
      if (firstItem && list && (list.tagName === 'UL' || list.tagName === 'OL')) {
        const selectedItems = blocks.filter(
          (block): block is HTMLElement => block.tagName === 'LI' && block.parentElement === list
        )
        const items = selectedItems.length > 0 ? selectedItems : [firstItem]
        const isTodo = list.getAttribute('data-todo') === 'true'
        const listTag = list.tagName.toLowerCase()
        const activeItem =
          items.find(
            (item) => item === range.startContainer || item.contains(range.startContainer)
          ) ?? items[0]
        let fallback: HTMLElement | null = activeItem
        const dropTodoMarks = (target: HTMLElement): void => {
          target.removeAttribute('data-todo')
          for (const item of Array.from(target.querySelectorAll('li'))) item.removeAttribute('data-checked')
        }
        if (kind === 'todo') {
          if (isTodo) {
            dropTodoMarks(list)
          } else if (listTag === 'ol') {
            const next = convertListType(list, 'ul', true)
            fallback = next.querySelector('li')
          } else {
            list.setAttribute('data-todo', 'true')
            for (const item of Array.from(list.querySelectorAll('li'))) {
              if (!item.hasAttribute('data-checked')) item.setAttribute('data-checked', 'false')
            }
          }
        } else if (kind === 'ul') {
          if (listTag === 'ul') {
            if (isTodo) {
              dropTodoMarks(list)
            } else {
              const paragraphs = dissolveListItems(list, items)
              const activeIndex = Math.max(0, items.indexOf(activeItem))
              fallback = paragraphs[Math.min(activeIndex, paragraphs.length - 1)] ?? null
            }
          } else {
            const next = convertListType(list, 'ul', false)
            fallback = next.querySelector('li')
          }
        } else if (listTag === 'ol') {
          if (isTodo) {
            dropTodoMarks(list)
          } else {
            const paragraphs = dissolveListItems(list, items)
            const activeIndex = Math.max(0, items.indexOf(activeItem))
            fallback = paragraphs[Math.min(activeIndex, paragraphs.length - 1)] ?? null
          }
        } else {
          const next = convertListType(list, 'ol', false)
          fallback = next.querySelector('li')
        }
        // 列表结构重排后把光标 / 选区放回原条目，避免选区掉到编辑器根节点导致后续按钮失效
        restoreSelection(editor, snapshot, fallback)
        emitChange()
        return
      }
      if (blocks.length === 1 && blocks[0].tagName === 'LI') return
      const result = createListFromBlocks(blocks, kind)
      if (result) {
        const targetItem =
          result.items[Math.min(startIndex, result.items.length - 1)] ?? result.items[0] ?? null
        restoreSelection(editor, snapshot, targetItem)
      }
      emitChange()
    },
    [beginHistoryChange, emitChange]
  )

  const clearFormat = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const range = activeRange(editor, savedRangeRef.current)
    if (!range) return
    beginHistoryChange()
    editor.focus()
    try {
      document.execCommand('removeFormat', false)
    } catch {
      // 忽略
    }
    const tag = getBlockTag(range.startContainer, editor)
    if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'blockquote' || tag === 'pre') {
      try {
        document.execCommand('formatBlock', false, '<p>')
      } catch {
        // 忽略
      }
    }
    emitChange()
  }, [beginHistoryChange, emitChange])

  const handleInput = useCallback(() => {
    emitChange()
  }, [emitChange])

  /** 打开正文里的链接：文献库链接交给宿主 / 主窗口定位记录，外部链接用系统浏览器。 */
  const openLinkHref = useCallback((rawHref: string) => {
    const href = String(rawHref || '').trim()
    if (!href) return
    if (RECORD_LINK_RE.test(href)) {
      if (onOpenLinkRef.current) {
        onOpenLinkRef.current(href)
        return
      }
      const api = window.api as typeof window.api & { quickNoteOpenLink?: (url: string) => Promise<{ ok: boolean }> }
      if (typeof api?.quickNoteOpenLink === 'function') void api.quickNoteOpenLink(href)
      return
    }
    if (/^(https?:\/\/|mailto:)/i.test(href)) {
      if (onOpenLinkRef.current) {
        onOpenLinkRef.current(href)
        return
      }
      void window.api?.openExternalUrl?.(href)
    }
  }, [])

  const handleEditorClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const editor = editorRef.current
      if (!editor) return
      const target = event.target as HTMLElement | null
      if (!target) return
      // 单击链接打开（双击选词 / 拖选文字时保留编辑行为）。
      const anchor = findAncestor(target, editor, (element) => element.tagName === 'A')
      if (anchor) {
        const href = anchor.getAttribute('href') || ''
        const selection = window.getSelection()
        const collapsed = !selection || selection.isCollapsed
        if (href && collapsed) {
          event.preventDefault()
          openLinkHref(href)
          return
        }
      }
      const listItem = findAncestor(target, editor, (element) => element.tagName === 'LI')
      if (!listItem) return
      const list = listItem.parentElement
      if (!isTodoList(list)) return
      const rect = listItem.getBoundingClientRect()
      if (event.clientX - rect.left > 24) return
      event.preventDefault()
      beginHistoryChange()
      const checked = listItem.getAttribute('data-checked') === 'true'
      listItem.setAttribute('data-checked', checked ? 'false' : 'true')
      emitChange()
    },
    [beginHistoryChange, emitChange, openLinkHref]
  )

  const insertImageElements = useCallback(
    (items: Array<{ dataUrl: string; alt: string }>) => {
      const editor = editorRef.current
      if (!editor || !items.length) return
      beginHistoryChange()
      editor.focus()
      const selection = window.getSelection()
      if (!selection) return
      let range = currentRangeInside(editor)
      if (!range && savedRangeRef.current && editor.contains(savedRangeRef.current.commonAncestorContainer)) {
        range = savedRangeRef.current
      }
      if (!range) {
        range = document.createRange()
        range.selectNodeContents(editor)
        range.collapse(false)
      }
      selection.removeAllRanges()
      selection.addRange(range)
      for (const item of items) {
        range.deleteContents()
        const image = document.createElement('img')
        image.setAttribute('src', item.dataUrl)
        image.setAttribute('alt', item.alt)
        const imageBlock = document.createElement('p')
        imageBlock.appendChild(image)
        const after = document.createElement('p')
        after.appendChild(document.createElement('br'))
        const block = getBlockElement(range.startContainer, editor)
        const blockIsEmpty =
          Boolean(block && block.parentElement) &&
          (block?.textContent || '').replace(/\u200b/g, '').trim() === '' &&
          !block?.querySelector('img, ul, ol, table, pre, blockquote')
        if (block && block.parentElement && blockIsEmpty) {
          block.replaceWith(imageBlock)
        } else if (block && block.parentElement) {
          block.after(imageBlock)
        } else {
          editor.appendChild(imageBlock)
        }
        imageBlock.after(after)
        const nextRange = document.createRange()
        nextRange.setStart(after, 0)
        nextRange.collapse(true)
        selection.removeAllRanges()
        selection.addRange(nextRange)
        range = nextRange
      }
      savedRangeRef.current = null
      emitChange()
    },
    [beginHistoryChange, emitChange]
  )

  const insertImageFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((file) => isSupportedImageType(file.type))
      if (!imageFiles.length) return
      setImageBusy(true)
      try {
        const prepared: Array<{ dataUrl: string; alt: string }> = []
        for (const file of imageFiles) {
          try {
            const item = await prepareImageFile(file)
            if (item) prepared.push(item)
          } catch {
            // 单张图片失败不影响其余图片
          }
        }
        if (prepared.length) insertImageElements(prepared)
      } finally {
        setImageBusy(false)
      }
    },
    [insertImageElements]
  )

  const openImagePicker = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const range = currentRangeInside(editor)
    if (range) savedRangeRef.current = range.cloneRange()
    imageInputRef.current?.click()
  }, [])

  const handleImageInput = useCallback(
    (event: ReactChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || [])
      event.target.value = ''
      if (files.length) void insertImageFiles(files)
    },
    [insertImageFiles]
  )

  const insertHorizontalRule = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    const selection = window.getSelection()
    const range = activeRange(editor, savedRangeRef.current)
    if (!selection) return
    beginHistoryChange()
    // 在列表 / 引用内插入时按最外层块定位，避免把 <hr><p> 塞进 <ul> 里
    const block = range
      ? topLevelBlock(getBlockElement(range.startContainer, editor), editor)
      : null
    const paragraph = document.createElement('p')
    paragraph.appendChild(document.createElement('br'))
    const rule = document.createElement('hr')
    if (block && block.parentElement) {
      block.after(rule)
      rule.after(paragraph)
    } else {
      editor.appendChild(rule)
      editor.appendChild(paragraph)
    }
    setSelectionAtStart(paragraph)
    savedRangeRef.current = selection.rangeCount > 0 ? selection.getRangeAt(0).cloneRange() : null
    emitChange()
  }, [beginHistoryChange, emitChange])

  /** 插入一个 3 列 4 行的表格（表头 + 3 行数据），并在表格后补一个段落方便继续输入。 */
  const insertTable = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    beginHistoryChange()
    const table = document.createElement('table')
    const headRow = document.createElement('tr')
    for (let col = 1; col <= 3; col += 1) {
      const th = document.createElement('th')
      th.textContent = `列 ${col}`
      headRow.appendChild(th)
    }
    const thead = document.createElement('thead')
    thead.appendChild(headRow)
    const tbody = document.createElement('tbody')
    for (let row = 0; row < 3; row += 1) {
      const tr = document.createElement('tr')
      for (let col = 0; col < 3; col += 1) {
        const td = document.createElement('td')
        td.appendChild(document.createElement('br'))
        tr.appendChild(td)
      }
      tbody.appendChild(tr)
    }
    table.appendChild(thead)
    table.appendChild(tbody)

    const range = activeRange(editor, savedRangeRef.current)
    const block = range
      ? topLevelBlock(getBlockElement(range.startContainer, editor), editor)
      : null
    if (block && block.tagName === 'P' && !(block.textContent || '').trim() && !block.querySelector('img, table')) {
      block.replaceWith(table)
    } else if (block) {
      block.after(table)
    } else {
      editor.appendChild(table)
    }
    const after = document.createElement('p')
    after.appendChild(document.createElement('br'))
    table.after(after)

    // 光标落到表格后的空段落：插入表格后可继续写作，引用/表格等后续插入也不会误进表头。
    setSelectionAtStart(after)
    const afterSelection = window.getSelection()
    if (afterSelection && afterSelection.rangeCount > 0) {
      savedRangeRef.current = afterSelection.getRangeAt(0).cloneRange()
    }
    emitChange()
  }, [beginHistoryChange, emitChange])

  /**
   * 在光标处插入 HTML（论文引用角标、AI 润色片段等）；无有效选区时追加到正文末尾。
   * 不走 execCommand('insertHTML')：Chromium 在段落内插入 <sup> 会把标签改写成 <span style>，
   * 导致 data-cite-id 丢失、角标无法重排；这里用模板解析 + Range API 保证节点原样插入。
   */
  const insertHtml = useCallback(
    (html: string) => {
      const editor = editorRef.current
      if (!editor || !html) return
      beginHistoryChange()
      editor.focus()
      const selection = window.getSelection()
      if (!selection) return
      const saved = savedRangeRef.current
      const savedUsable = Boolean(saved && editor.contains(saved.commonAncestorContainer))
      // 优先恢复编辑器内最后一次选区（含已选片段：AI 润色「替换选中」、点工具栏后回到原光标），
      // 无记录时再用当前 DOM 光标。
      const baseRange = savedUsable && saved ? saved.cloneRange() : currentRangeInside(editor)
      const range =
        baseRange ||
        (() => {
          const end = document.createRange()
          end.selectNodeContents(editor)
          end.collapse(false)
          return end
        })()
      const template = document.createElement('template')
      template.innerHTML = html
      const fragment = template.content
      if (!fragment.firstChild) return

      const placeCaret = (caret: Range): void => {
        selection.removeAllRanges()
        selection.addRange(caret)
        savedRangeRef.current = caret.cloneRange()
      }

      if (!BLOCK_HTML_RE.test(html)) {
        // 行内片段（引用角标等）：原样插入并删除原选区内容。
        if (!range.collapsed) range.deleteContents()
        const lastNode = fragment.lastChild
        range.insertNode(fragment)
        const caret = document.createRange()
        if (lastNode) caret.setStartAfter(lastNode)
        else caret.setStart(range.startContainer, range.startOffset)
        caret.collapse(true)
        placeCaret(caret)
        emitChange()
        return
      }

      // 块级片段：按块插入，必要时把当前段落从光标处拆开。
      if (!range.collapsed) range.deleteContents()
      const block =
        range.startContainer === editor ? null : closestEditableBlock(range.startContainer, editor)
      if (!block) {
        const last = fragment.lastChild
        range.insertNode(fragment)
        if (last) {
          const caret = document.createRange()
          caret.setStartAfter(last)
          caret.collapse(true)
          placeCaret(caret)
        }
        emitChange()
        return
      }
      const parent = block.parentNode
      if (!parent) return
      const tailRange = document.createRange()
      tailRange.setStart(range.startContainer, range.startOffset)
      tailRange.setEnd(block, block.childNodes.length)
      const tail = tailRange.extractContents()
      const tailHasContent =
        Boolean((tail.textContent || '').trim()) || Boolean(tail.querySelector?.('img,table,hr,br'))
      const blockEmpty =
        !(block.textContent || '').trim() && !block.querySelector('img,table,hr')
      const marker = document.createComment('cw-insert')
      if (blockEmpty) {
        parent.insertBefore(marker, block)
        block.remove()
      } else {
        parent.insertBefore(marker, block.nextSibling)
      }
      parent.insertBefore(fragment, marker)
      if (tailHasContent) {
        let wrapper: HTMLElement
        if (block.tagName === 'LI') wrapper = document.createElement('li')
        else if (block.tagName === 'BLOCKQUOTE') wrapper = document.createElement('blockquote')
        else if (/^H[1-4]$/.test(block.tagName)) wrapper = document.createElement(block.tagName.toLowerCase())
        else wrapper = document.createElement('p')
        wrapper.appendChild(tail)
        parent.insertBefore(wrapper, marker)
        marker.remove()
        const caret = document.createRange()
        caret.selectNodeContents(wrapper)
        caret.collapse(true)
        placeCaret(caret)
      } else {
        const after = document.createElement('p')
        after.appendChild(document.createElement('br'))
        parent.insertBefore(after, marker)
        marker.remove()
        const caret = document.createRange()
        caret.selectNodeContents(after)
        caret.collapse(true)
        placeCaret(caret)
      }
      emitChange()
    },
    [beginHistoryChange, emitChange]
  )

  const focusEnd = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    editor.focus()
    const selection = window.getSelection()
    if (!selection) return
    const range = document.createRange()
    range.selectNodeContents(editor)
    range.collapse(false)
    selection.removeAllRanges()
    selection.addRange(range)
    // 同步记录选区：insertHtml 优先使用 savedRangeRef，避免紧跟 focusEnd 的插入落回旧光标。
    savedRangeRef.current = range.cloneRange()
  }, [])

  useImperativeHandle(handleRef, () => ({ insertHtml, focusEnd }), [insertHtml, focusEnd])

  const handlePaste = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      const clipboard = event.clipboardData
      if (!clipboard) return
      const pastedImages = Array.from(clipboard.files || []).filter((file) =>
        isSupportedImageType(file.type)
      )
      if (pastedImages.length) {
        event.preventDefault()
        const editor = editorRef.current
        if (editor) {
          const range = currentRangeInside(editor)
          if (range) savedRangeRef.current = range.cloneRange()
        }
        void insertImageFiles(pastedImages)
        return
      }
      const html = clipboard.getData('text/html')
      const text = clipboard.getData('text/plain')
      if (!html && !text) return
      event.preventDefault()
      beginHistoryChange()
      if (html && html.trim()) {
        const safe = sanitizeRichHtml(html)
        const hasText = Boolean(safe.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim())
        const hasBlocks = /<(hr|br|ul|ol|li|pre|blockquote|h[1-4])\b/i.test(safe)
        if (safe && (hasText || hasBlocks)) {
          try {
            document.execCommand('insertHTML', false, safe)
          } catch {
            // 忽略
          }
          emitChange()
          return
        }
      }
      if (!text) return
      if (!text.includes('\n') && !looksLikeMarkdown(text)) {
        try {
          document.execCommand('insertText', false, text)
        } catch {
          // 忽略
        }
        emitChange()
        return
      }
      const converted = markdownOrTextToHtml(text)
      try {
        document.execCommand('insertHTML', false, converted)
      } catch {
        document.execCommand('insertText', false, text)
      }
      emitChange()
    },
    [beginHistoryChange, emitChange, insertImageFiles]
  )

  const handleDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (Array.from(event.dataTransfer?.types || []).includes('Files')) event.preventDefault()
  }, [])

  const handleDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      const files = Array.from(event.dataTransfer?.files || []).filter((file) =>
        isSupportedImageType(file.type)
      )
      if (!files.length) return
      event.preventDefault()
      const editor = editorRef.current
      if (!editor) return
      const caret = (
        document as Document & {
          caretRangeFromPoint?: (x: number, y: number) => Range | null
        }
      ).caretRangeFromPoint?.(event.clientX, event.clientY)
      if (caret && editor.contains(caret.commonAncestorContainer)) {
        savedRangeRef.current = caret
      } else {
        const live = currentRangeInside(editor)
        savedRangeRef.current = live ? live.cloneRange() : null
      }
      void insertImageFiles(files)
    },
    [insertImageFiles]
  )

  const applyMarkdownShortcut = useCallback(
    (block: HTMLElement, beforeRange: Range, kind: 'h1' | 'h2' | 'h3' | 'h4' | 'quote' | 'ul' | 'ol' | 'todo') => {
      const editor = editorRef.current
      if (!editor) return
      beginHistoryChange()
      beforeRange.deleteContents()
      const selection = window.getSelection()
      if (!selection) return
      if (kind === 'ul' || kind === 'ol' || kind === 'todo') {
        const collapsed = document.createRange()
        collapsed.selectNodeContents(block)
        collapsed.collapse(true)
        selection.removeAllRanges()
        selection.addRange(collapsed)
        const result = createListFromBlocks([block], kind)
        if (result) {
          const item = result.items[0]
          if (item && !selectionIsInside(item)) setSelectionAtStart(item)
        }
        emitChange()
        return
      }
      const collapsed = document.createRange()
      collapsed.selectNodeContents(block)
      collapsed.collapse(true)
      selection.removeAllRanges()
      selection.addRange(collapsed)
      const next = replaceBlockTag(block, kind === 'quote' ? 'blockquote' : kind)
      if (!selectionIsInside(next)) setSelectionAtStart(next)
      emitChange()
    },
    [beginHistoryChange, emitChange]
  )

  const handleMarkdownSpace = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): boolean => {
      const editor = editorRef.current
      if (!editor) return false
      const selection = window.getSelection()
      if (!selection || selection.rangeCount === 0) return false
      const range = selection.getRangeAt(0)
      if (!range.collapsed) return false
      const block = getBlockElement(range.startContainer, editor)
      if (!block) return false
      if (block.tagName === 'PRE') return false
      const beforeRange = document.createRange()
      beforeRange.selectNodeContents(block)
      beforeRange.setEnd(range.startContainer, range.startOffset)
      const textBefore = beforeRange.toString()
      if (!textBefore || textBefore.length > 8) return false
      // 只处理行首/块首的 Markdown 标记（且在光标前没有其他内容）
      if (textBefore !== textBefore.replace(/^\s+/, '')) return false

      const listItem = block.tagName === 'LI' ? block : null
      if (listItem) {
        const list = listItem.parentElement
        if (list && isTodoList(list)) return false
        if (/^\[\s?\]$/.test(textBefore) && list) {
          event.preventDefault()
          beforeRange.deleteContents()
          list.setAttribute('data-todo', 'true')
          const collapsed = document.createRange()
          collapsed.selectNodeContents(block)
          collapsed.collapse(true)
          selection.removeAllRanges()
          selection.addRange(collapsed)
          emitChange()
          return true
        }
        return false
      }

      let kind: 'h1' | 'h2' | 'h3' | 'h4' | 'quote' | 'ul' | 'ol' | 'todo' | null = null
      const headingMatch = textBefore.match(/^(#{1,4})$/)
      if (headingMatch) kind = `h${headingMatch[1].length}` as 'h1' | 'h2' | 'h3' | 'h4'
      else if (textBefore === '>') kind = 'quote'
      else if (/^(?:[-*+]\s?)?\[\s?\]$/.test(textBefore)) kind = 'todo'
      else if (/^[-*+]$/.test(textBefore)) kind = 'ul'
      else if (/^\d{1,3}[.)]$/.test(textBefore)) kind = 'ol'
      if (!kind) return false
      event.preventDefault()
      applyMarkdownShortcut(block, beforeRange, kind)
      return true
    },
    [applyMarkdownShortcut, emitChange]
  )

  const handleEnter = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): boolean => {
      const editor = editorRef.current
      if (!editor) return false
      const selection = window.getSelection()
      if (!selection || selection.rangeCount === 0) return false
      const range = selection.getRangeAt(0)
      const block = getBlockElement(range.startContainer, editor)
      if (!block) return false

      if (block.tagName === 'PRE') {
        event.preventDefault()
        beginHistoryChange()
        document.execCommand('insertLineBreak', false)
        emitChange()
        return true
      }

      if (block.tagName !== 'LI' && (block.textContent || '').trim() === '```') {
        event.preventDefault()
        beginHistoryChange()
        block.textContent = ''
        const pre = replaceBlockTag(block, 'pre')
        setSelectionAtStart(pre)
        emitChange()
        return true
      }

      if (HEADING_TAGS.has(block.tagName)) {
        event.preventDefault()
        beginHistoryChange()
        if (!(block.textContent || '').trim()) {
          const paragraph = document.createElement('p')
          paragraph.appendChild(document.createElement('br'))
          block.replaceWith(paragraph)
          setSelectionAtStart(paragraph)
          emitChange()
          return true
        }
        const beforeRange = document.createRange()
        beforeRange.selectNodeContents(block)
        beforeRange.setEnd(range.startContainer, range.startOffset)
        const hasBefore = Boolean(beforeRange.toString())
        if (!hasBefore) {
          const paragraph = document.createElement('p')
          paragraph.appendChild(document.createElement('br'))
          block.before(paragraph)
          setSelectionAtStart(paragraph)
          emitChange()
          return true
        }
        const afterRange = document.createRange()
        afterRange.selectNodeContents(block)
        afterRange.setStart(range.endContainer, range.endOffset)
        const fragment = afterRange.extractContents()
        const paragraph = document.createElement('p')
        if (fragment.textContent?.trim() || fragment.querySelector('*')) paragraph.appendChild(fragment)
        else paragraph.appendChild(document.createElement('br'))
        block.after(paragraph)
        setSelectionAtStart(paragraph)
        emitChange()
        return true
      }

      if (block.tagName === 'BLOCKQUOTE' && !(block.textContent || '').trim()) {
        event.preventDefault()
        beginHistoryChange()
        const paragraph = document.createElement('p')
        paragraph.appendChild(document.createElement('br'))
        block.replaceWith(paragraph)
        setSelectionAtStart(paragraph)
        emitChange()
        return true
      }

      if (block.tagName === 'LI') {
        const list = block.parentElement
        if (list && isTodoList(list) && !(block.textContent || '').trim()) {
          event.preventDefault()
          beginHistoryChange()
          const paragraph = document.createElement('p')
          paragraph.appendChild(document.createElement('br'))
          const items = Array.from(list.children).filter((child) => child.tagName === 'LI')
          if (items.length <= 1) {
            list.replaceWith(paragraph)
          } else {
            block.remove()
            list.after(paragraph)
          }
          setSelectionAtStart(paragraph)
          emitChange()
          return true
        }
      }
      return false
    },
    [beginHistoryChange, emitChange]
  )

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.nativeEvent.isComposing) return
      const mod = event.ctrlKey || event.metaKey
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 's') {
        event.preventDefault()
        onSaveRef.current?.()
        return
      }
      // 显式处理撤销 / 重做：避免被主进程菜单 role 或宿主快捷键拦截后编辑器状态不同步。
      if (mod && !event.altKey && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        applyHistory(event.shiftKey ? 'redo' : 'undo')
        return
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        applyHistory('redo')
        return
      }
      if (event.key === 'Enter' && !event.shiftKey && !mod && !event.altKey) {
        handleEnter(event)
        return
      }
      if (event.key === ' ' && !mod && !event.altKey) {
        handleMarkdownSpace(event)
      }
    },
    [applyHistory, handleEnter, handleMarkdownSpace]
  )

  const toolbarContent = (
    <>
      <div className="cw-rt-toolbar" role="toolbar" aria-label="正文格式工具条">
        <div className="cw-rt-toolbar-group" data-group="编辑">
          <ToolButton icon={<ToolIcon name="undo" />} title="撤销 (Ctrl+Z)" onClick={() => applyHistory('undo')} />
          <ToolButton
            icon={<ToolIcon name="redo" />}
            title="重做 (Ctrl+Y / Ctrl+Shift+Z)"
            onClick={() => applyHistory('redo')}
          />
        </div>
        <div className="cw-rt-toolbar-group" data-group="样式">
          <ToolButton
            label="正文"
            title="正文段落"
            active={format.block === 'p' || format.block === 'li'}
            onClick={() => toggleBlock('p')}
          />
          <ToolButton label="H1" title="一级标题" active={format.block === 'h1'} onClick={() => toggleBlock('h1')} />
          <ToolButton label="H2" title="二级标题" active={format.block === 'h2'} onClick={() => toggleBlock('h2')} />
          <ToolButton label="H3" title="三级标题" active={format.block === 'h3'} onClick={() => toggleBlock('h3')} />
        </div>
        <div className="cw-rt-toolbar-group" data-group="字体">
          <ToolButton
            label="B"
            className="is-bold"
            title="加粗 (Ctrl+B)"
            active={format.bold}
            onClick={() => runCommand('bold')}
          />
          <ToolButton
            label="I"
            className="is-italic"
            title="斜体 (Ctrl+I)"
            active={format.italic}
            onClick={() => runCommand('italic')}
          />
          <ToolButton
            label="U"
            className="is-underline"
            title="下划线 (Ctrl+U)"
            active={format.underline}
            onClick={() => runCommand('underline')}
          />
          <ToolButton
            label="S"
            className="is-strike"
            title="删除线"
            active={format.strike}
            onClick={() => runCommand('strikeThrough')}
          />
          <ToolButton
            label="代码"
            title="行内代码"
            active={format.inlineCode}
            onClick={() => toggleInlineWrap('code')}
          />
          <ToolButton
            label="高亮"
            title="高亮选中文字"
            active={format.highlight}
            onClick={() => toggleInlineWrap('mark')}
          />
        </div>
        <div className="cw-rt-toolbar-group" data-group="段落">
          <ToolButton
            label="引用"
            title="引用块"
            active={format.block === 'blockquote'}
            onClick={() => toggleBlock('blockquote')}
          />
          <ToolButton
            label="代码块"
            title="代码块"
            active={format.block === 'pre'}
            onClick={() => toggleBlock('pre')}
          />
          <ToolButton
            icon={<ToolIcon name="ul" />}
            title="无序列表"
            active={format.unordered}
            onClick={() => toggleList('ul')}
          />
          <ToolButton
            icon={<ToolIcon name="ol" />}
            title="有序列表"
            active={format.ordered}
            onClick={() => toggleList('ol')}
          />
          <ToolButton
            icon={<ToolIcon name="todo" />}
            title="待办勾选列表"
            active={format.todo}
            onClick={() => toggleList('todo')}
          />
        </div>
        <div className="cw-rt-toolbar-group" data-group="插入">
          <ToolButton label="表格" title="插入表格（表头 + 3 行）" onClick={insertTable} />
          <ToolButton
            label="x²"
            title="上标"
            active={format.superscript}
            onClick={() => runCommand('superscript')}
          />
          <ToolButton
            label="x₂"
            title="下标"
            active={format.subscript}
            onClick={() => runCommand('subscript')}
          />
        </div>
        <div className="cw-rt-toolbar-group" data-group="对齐">
          <ToolButton
            icon={<ToolIcon name="align-left" />}
            title="左对齐"
            active={format.align === 'left'}
            onClick={() => toggleAlign('left')}
          />
          <ToolButton
            icon={<ToolIcon name="align-center" />}
            title="居中对齐"
            active={format.align === 'center'}
            onClick={() => toggleAlign('center')}
          />
          <ToolButton
            icon={<ToolIcon name="align-right" />}
            title="右对齐"
            active={format.align === 'right'}
            onClick={() => toggleAlign('right')}
          />
        </div>
        <div className="cw-rt-toolbar-group" data-group="工具">
          <ToolButton
            icon={<ToolIcon name="link" />}
            title="插入 / 修改链接"
            active={format.link}
            onClick={openLinkEditor}
          />
          <ToolButton
            icon={<ToolIcon name="image" />}
            title={imageBusy ? '正在处理图片…' : '插入图片（也可直接粘贴或拖入图片）'}
            disabled={imageBusy}
            onClick={openImagePicker}
          />
          <ToolButton icon={<ToolIcon name="hr" />} title="插入分割线" onClick={insertHorizontalRule} />
          <ToolButton label="清除格式" title="清除选中文字的格式" onClick={clearFormat} />
        </div>
      </div>
      {linkBarOpen && (
        <div className="cw-rt-link-bar" role="group" aria-label="插入链接">
          <div className="cw-rt-link-tabs" role="tablist" aria-label="链接类型">
            <button
              type="button"
              role="tab"
              aria-selected={linkTab === 'external'}
              className={`cw-rt-link-tab${linkTab === 'external' ? ' is-active' : ''}`}
              data-rt-link-tab="external"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setLinkTab('external')
                setLinkError('')
              }}
            >
              外部链接
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={linkTab === 'library'}
              className={`cw-rt-link-tab${linkTab === 'library' ? ' is-active' : ''}`}
              data-rt-link-tab="library"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setLinkTab('library')
                setLinkError('')
              }}
            >
              文献链接
            </button>
          </div>
          {linkTab === 'external' ? (
            <>
              <input
                ref={linkInputRef}
                className="cw-rt-link-input"
                type="text"
                value={linkInput ?? ''}
                placeholder="https://example.com"
                aria-label="链接地址"
                data-rt-link-input
                onChange={(event) => {
                  setLinkInput(event.target.value)
                  if (linkError) setLinkError('')
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    applyLink()
                  } else if (event.key === 'Escape') {
                    event.preventDefault()
                    cancelLinkEditor()
                  }
                }}
              />
              <button type="button" className="cw-rt-link-btn primary" data-rt-link-apply onClick={applyLink}>
                确定
              </button>
            </>
          ) : (
            <input
              ref={libraryQueryRef}
              className="cw-rt-link-input"
              type="search"
              value={libraryQuery}
              placeholder="搜索文献库标题 / 作者 / 年份…"
              aria-label="搜索文献库"
              data-rt-link-library-query
              onChange={(event) => setLibraryQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault()
                  cancelLinkEditor()
                } else if (event.key === 'Enter') {
                  event.preventDefault()
                  const first = filteredLibraryPickItems[0]
                  if (first) applyLibraryLink(first)
                }
              }}
            />
          )}
          <button type="button" className="cw-rt-link-btn" onClick={cancelLinkEditor}>
            取消
          </button>
          {linkError && (
            <span className="cw-rt-link-error" role="alert">
              {linkError}
            </span>
          )}
          {linkTab === 'library' && (
            <div className="cw-rt-link-library" role="listbox" aria-label="文献库列表" data-rt-link-library>
              {filteredLibraryPickItems.length === 0 ? (
                <div className="cw-rt-link-library-empty">
                  {libraryQuery.trim()
                    ? '没有匹配的文献，换个关键词试试'
                    : '文献库暂无记录，请先在文献库导入文献'}
                </div>
              ) : (
                filteredLibraryPickItems.map((item) => {
                  const meta = [
                    item.authors?.slice(0, 1).join(', '),
                    item.year,
                    item.venue
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={false}
                      className="cw-rt-link-library-item"
                      data-rt-link-library-item={item.id}
                      title={meta ? `${item.title}（${meta}）` : item.title}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applyLibraryLink(item)}
                    >
                      <span className="cw-rt-link-library-title">{item.title}</span>
                      {meta && <span className="cw-rt-link-library-meta">{meta}</span>}
                    </button>
                  )
                })
              )}
            </div>
          )}
        </div>
      )}
    </>
  )

  return (
    <div className="cw-rt">
      <input
        ref={imageInputRef}
        className="cw-rt-file-input"
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={handleImageInput}
      />
      {toolbarHost ? createPortal(toolbarContent, toolbarHost) : toolbarContent}
      <div className="cw-rt-surface-wrap">
        <div
          ref={editorRef}
          className="cw-rt-surface"
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={ariaLabel}
          onInput={handleInput}
          onKeyDown={handleKeyDown}
          onKeyUp={updateFormatState}
          onMouseUp={updateFormatState}
          onFocus={updateFormatState}
          onPaste={handlePaste}
          onClick={handleEditorClick}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
        />
        {isEmpty && placeholder.trim().length > 0 && (
          <div className="cw-rt-placeholder" aria-hidden="true">
            {placeholder}
          </div>
        )}
      </div>
    </div>
  )
}

