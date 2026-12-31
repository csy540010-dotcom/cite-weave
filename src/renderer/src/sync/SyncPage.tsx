import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  SyncConfig,
  SyncDownloadResult,
  SyncStatus,
  SyncTestResult
} from '../../../shared/syncTypes'
import { buildSyncSnapshot, resolveRestoredEntries } from './syncSnapshot'
import './sync.css'

const NUTSTORE_URL = 'https://dav.jianguoyun.com/dav/'
const NUTSTORE_SITE = 'https://www.jianguoyun.com/'
const NUTSTORE_APP_PASSWORD_HELP = 'https://help.jianguoyun.com/?p=2064'
const DEFAULT_REMOTE_DIR = 'CiteWeave'

/** 收集本应用写入 localStorage 的键值快照（citeweave-* 与 citeweave.*）。 */
function collectEntries(): Record<string, string> {
  const entries: Record<string, string> = {}
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index)
    if (!key || !key.startsWith('citeweave')) continue
    const value = localStorage.getItem(key)
    if (value !== null) entries[key] = value
  }
  return entries
}

function formatTime(iso?: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', { hour12: false })
}

type Notice = { kind: 'ok' | 'error'; text: string } | null
type Busy = 'save' | 'test' | 'upload' | 'download' | null

export default function SyncPage() {
  const [config, setConfig] = useState<SyncConfig>({
    enabled: false,
    provider: 'nutstore',
    url: NUTSTORE_URL,
    username: '',
    password: '',
    remoteDir: DEFAULT_REMOTE_DIR
  })
  const [status, setStatus] = useState<SyncStatus | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState<Busy>(null)
  const autoRan = useRef(false)

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await window.api.syncStatus())
    } catch {
      // 状态刷新失败不打断页面操作
    }
  }, [])

  const doUpload = useCallback(async () => {
    setBusy('upload')
    setNotice(null)
    try {
      // 上传前剔除 AI Key 等凭据字段：同步文件里不含明文密钥。
      const result = await window.api.syncUpload(buildSyncSnapshot(collectEntries()))
      setNotice({ kind: result.ok ? 'ok' : 'error', text: result.message })
      await refreshStatus()
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '上传失败' })
    } finally {
      setBusy(null)
    }
  }, [refreshStatus])

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const loaded = await window.api.syncGetConfig()
        if (!alive) return
        setConfig(loaded)
        if (loaded.enabled && loaded.url && loaded.username && loaded.password && !autoRan.current) {
          autoRan.current = true
          await doUpload()
        }
      } catch {
        // 配置读取失败时保留默认表单
      }
      if (alive) await refreshStatus()
    })()
    return () => {
      alive = false
    }
  }, [doUpload, refreshStatus])

  const update = (patch: Partial<SyncConfig>) => setConfig((prev) => ({ ...prev, ...patch }))

  const handleProvider = (provider: SyncConfig['provider']) => {
    setConfig((prev) => ({
      ...prev,
      provider,
      url: provider === 'nutstore' ? NUTSTORE_URL : prev.url
    }))
  }

  const handleSave = async () => {
    setBusy('save')
    setNotice(null)
    try {
      setConfig(await window.api.syncSetConfig(config))
      setNotice({ kind: 'ok', text: '配置已保存' })
      await refreshStatus()
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '保存失败' })
    } finally {
      setBusy(null)
    }
  }

  const handleTest = async () => {
    setBusy('test')
    setNotice(null)
    try {
      const result: SyncTestResult = await window.api.syncTest(config)
      setNotice({ kind: result.ok ? 'ok' : 'error', text: result.message })
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '测试失败' })
    } finally {
      setBusy(null)
    }
  }

  const handleDownload = async () => {
    setBusy('download')
    setNotice(null)
    try {
      const result: SyncDownloadResult = await window.api.syncDownload()
      if (result.ok && result.data) {
        // 远程快照不含 AI Key：恢复时保留本机密钥，避免下载后把本机 AI 配置清空。
        const restored = resolveRestoredEntries(result.data, (key) => localStorage.getItem(key))
        const count = Object.keys(restored).length
        for (const [key, value] of Object.entries(restored)) {
          localStorage.setItem(key, value)
        }
        setNotice({ kind: 'ok', text: `下载成功，已恢复 ${count} 项数据，正在重新加载…` })
        window.setTimeout(() => window.location.reload(), 800)
      } else {
        setNotice({ kind: 'error', text: result.message })
      }
      await refreshStatus()
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : '下载失败' })
    } finally {
      setBusy(null)
    }
  }

  const locked = busy !== null
  const statusRows: Array<[string, string]> = [
    ['配置状态', status?.configured ? '已配置' : '未配置'],
    ['自动同步', status?.enabled ? '已开启' : '已关闭'],
    ['上次同步', formatTime(status?.lastSyncAt)],
    ['上次上传', formatTime(status?.lastUploadAt)],
    ['上次下载', formatTime(status?.lastDownloadAt)]
  ]

  return (
    <div className="settings-page sync-page">
      <div className="settings-header">
        <h1>同步</h1>
      </div>

      <div className="sync-layout">
        <div className="sync-main">
          <div className="settings-ai-card sync-card">
            <div className="settings-ai-row">
              <div className="settings-ai-label">服务商</div>
              <div className="settings-ai-control">
                <select
                  className="settings-field-input settings-select"
                  value={config.provider}
                  onChange={(event) => handleProvider(event.target.value as SyncConfig['provider'])}
                >
                  <option value="nutstore">坚果云</option>
                  <option value="custom">自定义 WebDAV</option>
                </select>
              </div>
            </div>
            <div className="settings-ai-row">
              <div className="settings-ai-label">服务地址（URL）</div>
              <div className="settings-ai-control">
                <input
                  className="settings-field-input"
                  value={config.url}
                  placeholder="https://dav.jianguoyun.com/dav/"
                  onChange={(event) => update({ url: event.target.value })}
                />
              </div>
            </div>
            <div className="settings-ai-row">
              <div className="settings-ai-label">用户名</div>
              <div className="settings-ai-control">
                <input
                  className="settings-field-input"
                  value={config.username}
                  autoComplete="off"
                  placeholder={config.provider === 'nutstore' ? '坚果云登录邮箱' : 'WebDAV 用户名'}
                  onChange={(event) => update({ username: event.target.value })}
                />
              </div>
            </div>
            <div className="settings-ai-row">
              <div className="settings-ai-label">密码</div>
              <div className="settings-ai-control">
                <input
                  className="settings-field-input"
                  type="password"
                  value={config.password}
                  autoComplete="new-password"
                  placeholder={config.provider === 'nutstore' ? '坚果云应用密码（非登录密码）' : 'WebDAV 密码'}
                  onChange={(event) => update({ password: event.target.value })}
                />
              </div>
            </div>
            <div className="settings-ai-row">
              <div className="settings-ai-label">远程目录</div>
              <div className="settings-ai-control">
                <input
                  className="settings-field-input"
                  value={config.remoteDir}
                  placeholder="CiteWeave"
                  onChange={(event) => update({ remoteDir: event.target.value })}
                />
                <div className="sync-field-hint">
                  坚果云网盘里的文件夹名，同步文件会上传到这里（不存在会自动创建）；不是本地路径，留空默认 CiteWeave。
                </div>
              </div>
            </div>
            <div className="settings-ai-row">
              <div className="settings-ai-label">自动同步</div>
              <div className="settings-ai-control">
                <label className="settings-ai-check">
                  <input
                    type="checkbox"
                    checked={config.enabled}
                    onChange={(event) => update({ enabled: event.target.checked })}
                  />
                  开启后打开同步页自动上传
                </label>
              </div>
            </div>
          </div>

          <div className="sync-actions">
            <button className="settings-ai-save" disabled={locked} onClick={() => void handleSave()}>
              保存配置
            </button>
            <button className="sync-btn" disabled={locked} onClick={() => void handleTest()}>
              {busy === 'test' ? '测试中…' : '测试连接'}
            </button>
            <button className="sync-btn primary" disabled={locked} onClick={() => void doUpload()}>
              {busy === 'upload' ? '上传中…' : '立即上传'}
            </button>
            <button className="sync-btn" disabled={locked} onClick={() => void handleDownload()}>
              {busy === 'download' ? '下载中…' : '立即下载'}
            </button>
          </div>

          {notice && <div className={`sync-notice ${notice.kind}`}>{notice.text}</div>}
        </div>

        <aside className="sync-side">
          <div className="sync-side-card">
            <div className="settings-ai-card-title">
              <strong>同步状态</strong>
            </div>
            <div className="sync-status-list">
              {statusRows.map(([label, value]) => (
                <div className="sync-status-row" key={label}>
                  <span>{label}</span>
                  <b>{value}</b>
                </div>
              ))}
            </div>
            {status?.lastError && <div className="sync-notice error">{status.lastError}</div>}
            <div className="sync-hint">坚果云密码请填写应用密码 · 配置仅本地保存 · 同步内容不含 AI 密钥</div>
          </div>
          {config.provider === 'nutstore' && (
            <div className="sync-nutstore">
              <div className="sync-nutstore-head">
                <strong>坚果云 WebDAV</strong>
                <a
                  href={NUTSTORE_SITE}
                  onClick={(event) => {
                    event.preventDefault()
                    void window.api.openExternalUrl?.(NUTSTORE_SITE)
                  }}
                >
                  坚果云官网 ↗
                </a>
                <a
                  href={NUTSTORE_APP_PASSWORD_HELP}
                  onClick={(event) => {
                    event.preventDefault()
                    void window.api.openExternalUrl?.(NUTSTORE_APP_PASSWORD_HELP)
                  }}
                >
                  如何获取应用密码 ↗
                </a>
              </div>
              <p>
                填写方式与 Zotero 的 WebDAV 文件同步相同：服务地址填 <code>{NUTSTORE_URL}</code>，用户名填坚果云登录邮箱，
                密码填在坚果云「账户信息 → 安全选项 → 第三方应用管理」中生成的应用密码。
              </p>
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
