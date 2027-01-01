import { useCallback, useEffect, useState } from 'react'
import type { SyncConfig, SyncStatus, SyncTestResult } from '../../../shared/syncTypes'
import { readDesktopSyncMeta, runDesktopSync, type SyncTrigger } from './startupSync'
import './sync.css'

const NUTSTORE_URL = 'https://dav.jianguoyun.com/dav/'
const NUTSTORE_SITE = 'https://www.jianguoyun.com/'
const NUTSTORE_APP_PASSWORD_HELP = 'https://help.jianguoyun.com/?p=2064'
const DEFAULT_REMOTE_DIR = 'CiteWeave'

function formatTime(iso?: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', { hour12: false })
}

type Notice = { kind: 'ok' | 'error'; text: string } | null
type Busy = 'save' | 'test' | SyncTrigger | null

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
  const [localMeta, setLocalMeta] = useState(() => readDesktopSyncMeta())
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState<Busy>(null)

  const refreshStatus = useCallback(async () => {
    setLocalMeta(readDesktopSyncMeta())
    try {
      setStatus(await window.api.syncStatus())
    } catch {
      // 状态刷新失败不打断页面操作
    }
  }, [])

  const runSync = useCallback(
    async (trigger: SyncTrigger) => {
      setBusy(trigger)
      setNotice(null)
      try {
        const result = await runDesktopSync(trigger)
        setNotice({ kind: result.ok ? 'ok' : 'error', text: result.message || (result.ok ? '同步完成' : '同步失败') })
        await refreshStatus()
      } catch (error) {
        setNotice({ kind: 'error', text: error instanceof Error ? error.message : '同步失败' })
      } finally {
        setBusy(null)
      }
    },
    [refreshStatus]
  )

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const loaded = await window.api.syncGetConfig()
        if (alive) setConfig(loaded)
      } catch {
        // 配置读取失败时保留默认表单
      }
      if (alive) await refreshStatus()
    })()
    return () => {
      alive = false
    }
  }, [refreshStatus])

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

  const locked = busy !== null
  const statusRows: Array<[string, string]> = [
    ['本机设备', localMeta.deviceName],
    ['上次同步', formatTime(localMeta.lastSyncAt)],
    ['同步版本', localMeta.lastRev > 0 ? `v${localMeta.lastRev}` : '—'],
    ['待同步改动', localMeta.pendingCount > 0 ? `${localMeta.pendingCount} 项` : '无'],
    ['自动同步', status?.enabled ? '已开启' : '已关闭']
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
                  开启后每次启动自动检测云端更新，有更新才跳框提示同步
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
            <button className="sync-btn primary" disabled={locked} onClick={() => void runSync('upload')}>
              {busy === 'upload' ? '同步中…' : '立即同步'}
            </button>
            <button className="sync-btn" disabled={locked} onClick={() => void runSync('download')}>
              {busy === 'download' ? '同步中…' : '从云端同步'}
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
            <div className="sync-hint">
              电脑端与安卓端共用同一份云端文件，启动时发现另一端有新数据才会跳框；点「确定」按条目合并（后改者生效，删除同步到回收站）。
              坚果云密码请填写应用密码 · 配置仅本地保存 · 同步内容不含 AI 密钥与网盘密码
            </div>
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
