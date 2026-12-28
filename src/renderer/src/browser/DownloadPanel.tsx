import { useEffect, useState } from 'react'

type DownloadItem = {
  id: string
  filename: string
  url: string
  path: string
  totalBytes: number
  receivedBytes: number
  state: 'progressing' | 'completed' | 'cancelled' | 'interrupted'
  startTime: number
  endTime?: number
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(value: number): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

const STATE_LABEL: Record<DownloadItem['state'], string> = {
  progressing: '下载中',
  completed: '已完成',
  cancelled: '已取消',
  interrupted: '已中断'
}

export default function DownloadPanel({ onClose }: { onClose?: () => void }) {
  const [downloads, setDownloads] = useState<DownloadItem[]>([])

  useEffect(() => {
    const off = window.api.onBrowserDownloads(setDownloads)
    void window.api.browserGetDownloads().then((result) => {
      if (result.ok && result.downloads) setDownloads(result.downloads)
    })
    return off
  }, [])

  return (
    <div className="cw-download-panel">
      <div className="cw-download-head">
        <div>
          <strong>下载</strong>
          <span>浏览器下载的文件都在这里</span>
        </div>
        <div className="cw-download-head-actions">
          <button type="button" onClick={() => { void window.api.browserDownloadClear().then((r) => { if (r.downloads) setDownloads(r.downloads) }) }}>清空记录</button>
          {onClose && <button type="button" onClick={onClose}>×</button>}
        </div>
      </div>
      <div className="cw-download-list">
        {downloads.length === 0 && (
          <div className="cw-download-empty">还没有下载记录。在右侧浏览器里下载的文件会自动出现在这里。</div>
        )}
        {downloads.map((item) => {
          const percent = item.totalBytes > 0 ? Math.min(100, Math.round((item.receivedBytes / item.totalBytes) * 100)) : 0
          return (
            <div className="cw-download-item" key={item.id}>
              <div className="cw-download-item-main">
                <div className="cw-download-name" title={item.path}>{item.filename}</div>
                <div className="cw-download-meta">
                  <span className={`cw-download-state cw-download-state-${item.state}`}>{STATE_LABEL[item.state]}</span>
                  <span>{formatSize(item.receivedBytes)} / {formatSize(item.totalBytes)}</span>
                  <span>{formatTime(item.startTime)}</span>
                </div>
                {item.state === 'progressing' && (
                  <div className="cw-download-bar"><div style={{ width: `${percent}%` }} /></div>
                )}
              </div>
              <div className="cw-download-actions">
                <button type="button" onClick={() => { void window.api.browserDownloadOpen(item.id) }}>打开</button>
                <button type="button" onClick={() => { void window.api.browserDownloadShow(item.id) }}>所在文件夹</button>
                <button type="button" onClick={() => { void window.api.browserDownloadRemove(item.id).then((r) => { if (r.downloads) setDownloads(r.downloads) }) }}>移除</button>
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
