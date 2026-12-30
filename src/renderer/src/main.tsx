import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import CitationPicker from './citation/CitationPicker'
import QuickNotePopup from './notes/QuickNotePopup'

/**
 * 同一个渲染入口服务三种界面：
 * - 默认是完整的 CiteWeave 主界面；
 * - #citation-picker 是文档内选文献用的置顶小窗（独立 BrowserWindow 打开）；
 * - #quick-note 是全局快捷键唤出的随记浮窗（独立置顶小窗）。
 */
const hash = window.location.hash.replace(/^#/, '')
const isPicker = hash.startsWith('citation-picker')
const isQuickNote = hash.startsWith('quick-note')
// 小窗比主界面窄，给根元素加类名以解除主界面的最小宽度限制。
if (isPicker) document.documentElement.classList.add('cw-picker-window')
if (isQuickNote) document.documentElement.classList.add('cw-quicknote-window')

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isPicker ? <CitationPicker /> : isQuickNote ? <QuickNotePopup /> : <App />}
  </StrictMode>
)
