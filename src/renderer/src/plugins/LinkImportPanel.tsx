import { useRef, useState } from 'react'
import { LINK_IMPORT_CANCELLED } from '../../../shared/clippingTypes'
import './linkImportPanel.css'

/**
 * 官方可选插件「链接转资料」的软件级右侧栏面板。
 * 它不是浏览器内置插件：入口由插件安装/启用状态控制，转换服务在主进程侧做同样门禁。
 */
export default function LinkImportPanel({ onClose }: { onClose?: () => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const requestIdRef = useRef<string | null>(null)

  const convert = async () => {
    if (busy || !url.trim()) return
    const requestId = `link-import-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    requestIdRef.current = requestId
    setNotice(null)
    setBusy(true)
    try {
      const result = await window.api.linkImportConvert(url.trim(), requestId)
      // 同步写入「文章库」：App 监听该事件后建立对应条目并刷新文章库列表。
      window.dispatchEvent(new CustomEvent('citeweave-clip-to-library', { detail: result }))
      setNotice({
        kind: 'info',
        text: `已保存到文章库：${result.title}（${result.siteLabel}，${result.markdownLength} 字符）`
      })
      setUrl('')
    } catch (error) {
      if (error instanceof Error && error.message === LINK_IMPORT_CANCELLED) {
        setNotice({ kind: 'info', text: '已取消转换，未保存任何内容。' })
      } else {
        setNotice({
          kind: 'error',
          text: error instanceof Error ? error.message : String(error)
        })
      }
    } finally {
      requestIdRef.current = null
      setBusy(false)
    }
  }

  const cancel = () => {
    const requestId = requestIdRef.current
    if (!requestId) return
    void window.api.linkImportCancel(requestId)
    setNotice({ kind: 'info', text: '正在取消…' })
  }

  return (
    <section className="cw-link-import-panel" aria-label="链接转资料插件">
      <header className="cw-link-import-header">
        <div>
          <strong>链接转资料</strong>
          <span>官方可选插件 · 实验版</span>
        </div>
        {onClose && (
          <button type="button" aria-label="关闭链接转资料" title="关闭" onClick={onClose}>
            ×
          </button>
        )}
      </header>

      <div className="cw-link-import-body">
        <p className="cw-link-import-desc">
          把微信公众号、小红书、哔哩哔哩文章链接解析为 Markdown，并保存到「文章库」。
        </p>
        <label className="cw-link-import-field">
          <span>文章链接</span>
          <input
            type="text"
            inputMode="url"
            value={url}
            placeholder="粘贴链接，或直接粘贴小红书分享文案"
            aria-label="文章链接"
            disabled={busy}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void convert()
            }}
          />
        </label>
        <div className="cw-link-import-actions">
          <button
            type="button"
            className="cw-link-import-submit"
            disabled={busy || !url.trim()}
            onClick={() => void convert()}
          >
            {busy ? '正在转换…' : '转换并保存到文章库'}
          </button>
          {busy && (
            <button type="button" className="cw-link-import-cancel" onClick={cancel}>
              取消
            </button>
          )}
        </div>
        {notice && (
          <div className={`cw-link-import-notice ${notice.kind}`} role="status">
            {notice.text}
          </div>
        )}
      </div>
    </section>
  )
}
