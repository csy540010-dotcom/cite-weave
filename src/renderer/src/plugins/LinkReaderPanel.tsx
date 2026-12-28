/**
 * 官方可选插件「链接解读」的右侧栏面板。
 * 粘贴一个文章/视频链接 → 主进程用内置浏览器隔离会话打开页面 → 抓取正文、图片与视频字幕文稿
 * → 调用全局 AI助手生成总结（视频笔记为「视频总结」，不保存视频文件）→ 保存到「文章库」。
 * 入口由插件安装/启用状态控制，主进程侧做同样门禁。
 */
import { useEffect, useRef, useState } from 'react'
import { LINK_IMPORT_CANCELLED } from '../../../shared/clippingTypes'
import type { LinkReaderResult } from '../../../shared/clippingTypes'
import { readAiConfigForTranslation } from '../settings/translationConfig'
import './linkImportPanel.css'
import './linkReaderPanel.css'

export default function LinkReaderPanel({ onClose }: { onClose?: () => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [stage, setStage] = useState('')
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const [result, setResult] = useState<LinkReaderResult | null>(null)
  const requestIdRef = useRef<string | null>(null)
  const aiConfig = readAiConfigForTranslation()

  // 主进程进度（正在打开页面 / 读取正文并拍摄整页快照 / 整理文章内容 / 保存到文章库），避免长时间只显示一句话。
  useEffect(() => {
    const unsubscribe = window.api.onLinkReaderProgress?.((progress) => {
      if (!progress || !requestIdRef.current || progress.requestId !== requestIdRef.current) return
      if (progress.text) setStage(progress.text)
    })
    return () => unsubscribe?.()
  }, [])

  const interpret = async () => {
    if (busy || !url.trim()) return
    const requestId = `link-reader-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    requestIdRef.current = requestId
    setNotice(null)
    setResult(null)
    setStage('正在准备…')
    setBusy(true)
    try {
      const record = await window.api.linkReaderInterpret({
        url: url.trim(),
        requestId,
        ...(aiConfig ? { ai: aiConfig } : {})
      })
      // 同步写入「文章库」：App 监听该事件后建立对应条目并刷新文章库列表。
      window.dispatchEvent(new CustomEvent('citeweave-clip-to-library', { detail: record }))
      setResult(record)
      setNotice({
        kind: 'info',
        text: record.summaryGenerated
          ? `已保存到文章库：${record.title}（${record.siteLabel} · 已完成 AI 摘要）`
          : `已保存到文章库：${record.title}（${record.siteLabel} · 未做 AI 摘要）`
      })
      setUrl('')
    } catch (error) {
      if (error instanceof Error && error.message === LINK_IMPORT_CANCELLED) {
        setNotice({ kind: 'info', text: '已取消解读，未保存任何内容。' })
      } else {
        setNotice({
          kind: 'error',
          text: error instanceof Error ? error.message : String(error)
        })
      }
    } finally {
      requestIdRef.current = null
      setStage('')
      setBusy(false)
    }
  }

  const cancel = () => {
    const requestId = requestIdRef.current
    if (!requestId) return
    void window.api.linkReaderCancel(requestId)
    setNotice({ kind: 'info', text: '正在取消…' })
  }

  const resultIsVideo = Boolean(result && (result.video || /【视频字幕\s*·/.test(result.text || '')))

  return (
    <section className="cw-link-import-panel cw-link-reader-panel" aria-label="链接解读插件">
      <header className="cw-link-import-header">
        <div>
          <strong>链接解读</strong>
          <span>官方可选插件 · 与内置浏览器「文章抓取」同款解读</span>
        </div>
        {onClose && (
          <button type="button" aria-label="关闭链接解读" title="关闭" onClick={onClose}>
            ×
          </button>
        )}
      </header>

      <div className="cw-link-import-body">
        <label className="cw-link-import-field">
          <span>文章 / 视频链接</span>
          <input
            type="text"
            inputMode="url"
            value={url}
            placeholder="粘贴链接，或直接粘贴小红书/公众号分享文案"
            aria-label="文章或视频链接"
            disabled={busy}
            onChange={(event) => setUrl(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void interpret()
            }}
          />
        </label>
        {!aiConfig && (
          <div className="cw-link-import-notice info">
            尚未配置 AI 接口：会保存正文/字幕文稿与图片，但不会生成总结；可在「设置 → AI 识别」配置后再到文章库生成。
          </div>
        )}
        <div className="cw-link-import-actions">
          <button
            type="button"
            className="cw-link-import-submit"
            disabled={busy || !url.trim()}
            onClick={() => void interpret()}
          >
            {busy
              ? stage || (aiConfig ? '正在读取并总结…' : '正在读取内容…')
              : aiConfig
                ? '解读并保存到文章库'
                : '读取并保存到文章库'}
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
        {result && (
          <div className="cw-link-reader-result">
            <div className="cw-link-reader-result-head">
              <strong>{result.summary ? 'AI 摘要' : '已保存内容'}</strong>
              {resultIsVideo && <span>视频笔记 · 仅保存字幕文稿与总结</span>}
            </div>
            {result.summary ? (
              <p className="cw-link-reader-summary">{result.summary}</p>
            ) : (
              <p className="cw-link-reader-summary empty">
                {result.summaryError
                  ? `AI 摘要失败：${result.summaryError}。原文${resultIsVideo ? '/字幕文稿' : ''}与整页快照已保存，可在文章库中重新整理。`
                  : `尚未做 AI 摘要：原文${resultIsVideo ? '/字幕文稿' : ''}与整页快照已保存，配置 AI 后可在文章库中整理。`}
              </p>
            )}
            <div className="cw-link-reader-meta">
              <span>标题：{result.title}</span>
              <span>
                图片 {result.images.length} 张
                {resultIsVideo ? ' · 视频不保存文件' : ''}
              </span>
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
