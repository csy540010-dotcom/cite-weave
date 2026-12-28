import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import CitationPicker from './citation/CitationPicker'

/**
 * 同一个渲染入口服务两种界面：
 * - 默认是完整的 CiteWeave 主界面；
 * - #citation-picker 是文档内选文献用的置顶小窗（独立 BrowserWindow 打开）。
 */
const isPicker = window.location.hash.replace(/^#/, '').startsWith('citation-picker')
// 选文献小窗比主界面窄，给根元素加类名以解除主界面的最小宽度限制。
if (isPicker) document.documentElement.classList.add('cw-picker-window')

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isPicker ? <CitationPicker /> : <App />}</StrictMode>
)
