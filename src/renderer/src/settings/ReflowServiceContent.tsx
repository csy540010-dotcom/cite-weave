/**
 * 设置 → 重排服务：桌面端作为「接单电脑」的配置面板。
 * 默认本机中继（零配置，免费体验）；也可切到官方远程服务并登录账号。
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type {
  ReflowDesktopState,
  ReflowDevice,
  ReflowJob,
  ReflowPairingCode
} from '../../../shared/reflowTypes'
import { AI_CONFIG_CHANGED_EVENT, readRuntimeAiConfig } from '../ai/aiChatStore'

const JOB_STATUS_TEXT: Record<string, string> = {
  queued: '等待上传',
  source_ready: '排队中（等待电脑接单）',
  running: '电脑正在重排',
  preview_ready: '待手机预览（已扣发送次数，可退回）',
  done: '已完成（保留本次发送次数）',
  failed: '失败（已退回发送次数）',
  canceled: '已取消（已退回发送次数）'
}

function formatTime(value?: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export default function ReflowServiceContent(): React.JSX.Element {
  const [state, setState] = useState<ReflowDesktopState | null>(null)
  const [devices, setDevices] = useState<ReflowDevice[]>([])
  const [jobs, setJobs] = useState<ReflowJob[]>([])
  const [pairing, setPairing] = useState<ReflowPairingCode | null>(null)
  const [remoteInput, setRemoteInput] = useState('')
  const [mode, setMode] = useState<'local' | 'remote'>('local')
  const [account, setAccount] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [copied, setCopied] = useState('')

  const refresh = useCallback(async (withLists = false): Promise<void> => {
    try {
      const next = await window.api.reflowGetState()
      setState(next)
      setMode(next.remote ? 'remote' : 'local')
      if (!remoteInput && next.remote) setRemoteInput(next.serverUrl)
      if (withLists && next.loggedIn) {
        const [deviceList, jobList] = await Promise.all([
          window.api.reflowListDevices().catch(() => [] as ReflowDevice[]),
          window.api.reflowListJobs().catch(() => [] as ReflowJob[])
        ])
        setDevices(deviceList)
        setJobs(jobList)
      }
    } catch {
      // 主进程暂未就绪时忽略，下一轮再试
    }
  }, [remoteInput])

  const syncAiConfig = useCallback(async (): Promise<void> => {
    const cfg = readRuntimeAiConfig()
    try {
      const next = await window.api.reflowSetAiConfig(
        cfg
          ? {
              runtime: cfg.runtime === 'codex' ? 'codex' : cfg.runtime === 'claude' ? 'claude' : 'builtin',
              model: cfg.model || undefined,
              baseURL: cfg.baseURL || undefined,
              apiKey: cfg.apiKey || undefined
            }
          : null
      )
      setState(next)
    } catch {
      // 主进程未就绪时忽略
    }
  }, [])

  useEffect(() => {
    void syncAiConfig()
    void refresh(true)
    const timer = setInterval(() => void refresh(false), 3000)
    const slow = setInterval(() => void refresh(true), 8000)
    const onAiChanged = (): void => void syncAiConfig()
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, onAiChanged)
    window.addEventListener('focus', onAiChanged)
    return () => {
      clearInterval(timer)
      clearInterval(slow)
      window.removeEventListener(AI_CONFIG_CHANGED_EVENT, onAiChanged)
      window.removeEventListener('focus', onAiChanged)
    }
  }, [refresh, syncAiConfig])

  const run = async (key: string, action: () => Promise<void>): Promise<void> => {
    setBusy(key)
    setNotice(null)
    try {
      await action()
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const switchMode = (next: 'local' | 'remote'): void => {
    if (next === 'local') {
      void run('mode', async () => {
        const stateNext = await window.api.reflowSetServerUrl('')
        setState(stateNext)
        setMode('local')
        setRemoteInput('')
        await refresh(true)
      })
    } else {
      setMode('remote')
    }
  }

  const applyRemote = (): void => {
    void run('mode', async () => {
      const stateNext = await window.api.reflowSetServerUrl(remoteInput.trim())
      setState(stateNext)
      await refresh(true)
      if (!stateNext.loggedIn) setNotice({ kind: 'ok', text: '已切换到远程服务，请登录或注册账号。' })
    })
  }

  const submitAuth = (kind: 'login' | 'register'): void => {
    void run(kind, async () => {
      if (!account.trim() || password.length < 6) {
        throw new Error('请填写账号和至少 6 位密码。')
      }
      const next =
        kind === 'login'
          ? await window.api.reflowLogin({ account: account.trim(), password })
          : await window.api.reflowRegister({
              account: account.trim(),
              password,
              name: displayName.trim() || undefined
            })
      setState(next)
      setPassword('')
      await refresh(true)
      setNotice({ kind: 'ok', text: kind === 'login' ? '登录成功。' : '注册成功，已赠送免费发送次数。' })
    })
  }

  const createCode = (): void => {
    void run('code', async () => {
      const result = await window.api.reflowCreatePairingCode()
      setPairing(result)
      await refresh(true)
    })
  }

  const unbind = (id: string): void => {
    void run(`unbind:${id}`, async () => {
      await window.api.reflowUnbindDevice(id)
      await refresh(true)
    })
  }

  const copy = async (text: string, key: string): Promise<void> => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(key)
      setTimeout(() => setCopied(''), 1500)
    } catch {
      setNotice({ kind: 'error', text: '复制失败，请手动选择复制。' })
    }
  }

  const urls = useMemo(() => {
    if (!state) return [] as string[]
    if (state.remote) return [state.serverUrl]
    return state.serverUrls.filter((u) => !u.includes('127.0.0.1'))
  }, [state])

  const deviceList = devices.filter((d) => d.platform !== 'desktop')
  const desktopDevice = devices.find((d) => d.platform === 'desktop')

  return (
    <div className="reflow-service">
      <div className="settings-ai-card">
        <div className="settings-ai-card-title">
          <strong>官方重排服务</strong>
        </div>
        <p className="reflow-desc">
          手机端「重排」由这台电脑计算：安卓把 PDF 派给电脑，电脑用内置的版面分析引擎重排成连续文字流（含图表内嵌与公式 LaTeX）再回传。
          计费口径是「发送次数」：每次发送重排先扣 1 次（本地或云端引擎都一样），生成预览后如果结果不满意点「取消」，这 1 次会原路退回；点「确认」才保留，同一篇文献确认后再读命中缓存、不再扣次数。预览 24 小时未确认会自动取消并退回。目前为免费体验期，新账号赠送发送次数。
          手机发起时可选择「本地引擎」（不调用大模型、不花额度）或「AI 增强」（复用这台电脑的 AI：已登录的 Codex / Claude CLI，或「设置 → AI」里配置的云端模型）。
          只有 PDF 版面重构会消耗发送次数；文章库里的文章本身已是文字流，不经过重排、也不消耗次数。
        </p>

        <div className="settings-ai-row">
          <div className="settings-ai-label">服务模式</div>
          <div className="settings-ai-control">
            <div className="reflow-mode-tabs">
              <button
                type="button"
                className={mode === 'local' ? 'active' : ''}
                disabled={Boolean(busy)}
                onClick={() => switchMode('local')}
              >
                本机中继（免费体验）
              </button>
              <button
                type="button"
                className={mode === 'remote' ? 'active' : ''}
                disabled={Boolean(busy)}
                onClick={() => switchMode('remote')}
              >
                官方服务
              </button>
            </div>
            {mode === 'remote' && (
              <div className="reflow-remote-box">
                <input
                  className="settings-field-input"
                  value={remoteInput}
                  placeholder="https://reflow.example.com（官方服务地址）"
                  onChange={(event) => setRemoteInput(event.target.value)}
                />
                <button
                  type="button"
                  className="settings-ai-save"
                  disabled={Boolean(busy)}
                  onClick={applyRemote}
                >
                  {busy === 'mode' ? '应用中…' : '应用地址'}
                </button>
              </div>
            )}
          </div>
        </div>

        {state && (
          <>
            <div className="settings-ai-row">
              <div className="settings-ai-label">服务状态</div>
              <div className="settings-ai-control reflow-status-line">
                {state.remote ? (
                  <span>远程服务：{state.serverUrl || '未填写'}</span>
                ) : state.localServerRunning ? (
                  <span className="reflow-ok">● 本机中继运行中（端口 {state.localServerPort}）</span>
                ) : (
                  <span className="reflow-bad">● 本机中继未启动</span>
                )}
                {state.workerBusy && <span className="reflow-working">正在重排：{state.workerJobTitle}</span>}
              </div>
            </div>
            <div className="settings-ai-row">
              <div className="settings-ai-label">当前账号</div>
              <div className="settings-ai-control reflow-status-line">
                {state.loggedIn ? (
                  <>
                    <span>
                      {state.localAccount
                        ? '本机账号（无需登录，自动创建）'
                        : `${state.displayName || state.account}${state.account ? `（${state.account}）` : ''}`}
                    </span>
                    <span className="reflow-quota">
                      剩余发送次数：<b>{state.quota?.balance ?? 0}</b>
                      {typeof state.freeGrant === 'number' ? `（新账号赠送 ${state.freeGrant} 次）` : ''}
                    </span>
                    <span className={state.aiSummary ? 'reflow-ok' : 'reflow-hint'}>
                      AI 增强后端：{state.aiSummary || '未检测到（手机选 AI 增强时会回退到本地引擎）'}
                    </span>
                  </>
                ) : (
                  <span className="reflow-bad">未登录</span>
                )}
                {state.lastError && <span className="reflow-bad">{state.lastError}</span>}
              </div>
            </div>
          </>
        )}
      </div>

      {state?.remote && !state.loggedIn && (
        <div className="settings-ai-card">
          <div className="settings-ai-card-title">
            <strong>登录官方服务</strong>
          </div>
          <div className="settings-ai-row">
            <div className="settings-ai-label">账号</div>
            <div className="settings-ai-control">
              <input
                className="settings-field-input"
                value={account}
                placeholder="手机号或邮箱"
                onChange={(event) => setAccount(event.target.value)}
              />
            </div>
          </div>
          <div className="settings-ai-row">
            <div className="settings-ai-label">密码</div>
            <div className="settings-ai-control">
              <input
                className="settings-field-input"
                type="password"
                value={password}
                placeholder="至少 6 位"
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          </div>
          <div className="settings-ai-row">
            <div className="settings-ai-label">昵称</div>
            <div className="settings-ai-control">
              <input
                className="settings-field-input"
                value={displayName}
                placeholder="仅注册时填写，可留空"
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </div>
          </div>
          <div className="reflow-form-actions">
            <button
              type="button"
              className="settings-ai-save"
              disabled={Boolean(busy)}
              onClick={() => submitAuth('login')}
            >
              {busy === 'login' ? '登录中…' : '登录'}
            </button>
            <button
              type="button"
              className="sync-btn"
              disabled={Boolean(busy)}
              onClick={() => submitAuth('register')}
            >
              {busy === 'register' ? '注册中…' : '注册新账号'}
            </button>
          </div>
        </div>
      )}

      {state?.loggedIn && (
        <div className="settings-ai-card">
          <div className="settings-ai-card-title">
            <strong>配对安卓</strong>
          </div>
          <p className="reflow-desc">
            在安卓端打开「设置 → 重排服务」，填写下面的服务地址与配对码即可绑定。配对码 10 分钟内有效。
          </p>
          <div className="settings-ai-row">
            <div className="settings-ai-label">服务地址</div>
            <div className="settings-ai-control">
              {urls.length ? (
                urls.map((url) => (
                  <div className="reflow-copy-row" key={url}>
                    <code>{url}</code>
                    <button type="button" className="settings-link" onClick={() => void copy(url, url)}>
                      {copied === url ? '已复制' : '复制'}
                    </button>
                  </div>
                ))
              ) : (
                <span className="reflow-bad">未获取到可用地址</span>
              )}
              {!state.remote && (
                <div className="reflow-hint">
                  手机与电脑需在同一局域网；Windows 首次启动若弹出防火墙提示，请选择「允许访问」。
                </div>
              )}
            </div>
          </div>
          <div className="settings-ai-row">
            <div className="settings-ai-label">配对码</div>
            <div className="settings-ai-control reflow-pair-row">
              <button
                type="button"
                className="settings-ai-save"
                disabled={Boolean(busy)}
                onClick={createCode}
              >
                {busy === 'code' ? '生成中…' : pairing ? '重新生成' : '生成配对码'}
              </button>
              {pairing && (
                <div className="reflow-pair-code">
                  <b>{pairing.code}</b>
                  <span>有效至 {formatTime(pairing.expiresAt)}</span>
                </div>
              )}
            </div>
          </div>
          <div className="settings-ai-row">
            <div className="settings-ai-label">电脑设备</div>
            <div className="settings-ai-control">
              {desktopDevice ? (
                <span>
                  {desktopDevice.name} {desktopDevice.online ? '· 在线' : '· 离线'}
                </span>
              ) : (
                <span>生成配对码后自动登记</span>
              )}
            </div>
          </div>
          <div className="settings-ai-row">
            <div className="settings-ai-label">已绑定手机</div>
            <div className="settings-ai-control">
              {deviceList.length ? (
                deviceList.map((device) => (
                  <div className="reflow-device-row" key={device.id}>
                    <span>
                      {device.name} · {device.online ? '在线' : '离线'} · 绑定于 {formatTime(device.createdAt)}
                    </span>
                    <button
                      type="button"
                      className="settings-link reflow-danger"
                      disabled={Boolean(busy)}
                      onClick={() => unbind(device.id)}
                    >
                      解绑
                    </button>
                  </div>
                ))
              ) : (
                <span className="reflow-hint">还没有安卓设备绑定。</span>
              )}
            </div>
          </div>
        </div>
      )}

      {state?.loggedIn && (
        <div className="settings-ai-card">
          <div className="settings-ai-card-title">
            <strong>最近重排任务</strong>
          </div>
          {jobs.length ? (
            <div className="reflow-job-list">
              {jobs.slice(0, 8).map((job) => (
                <div className="reflow-job-row" key={job.id}>
                  <div className="reflow-job-main">
                    <span className="reflow-job-title">{job.title || job.fileName || '未命名文档'}</span>
                    <span className={`reflow-job-status is-${job.status}`}>
                      {job.engine === 'ai' ? 'AI · ' : '本地 · '}
                      {JOB_STATUS_TEXT[job.status] ?? job.status}
                      {(job.status === 'failed' || job.status === 'canceled') && job.error ? `：${job.error}` : ''}
                    </span>
                  </div>
                  <span className="reflow-job-time">{formatTime(job.createdAt)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="reflow-desc">还没有任务。安卓端发起重排后会出现在这里。</p>
          )}
        </div>
      )}

      {notice && <div className={`sync-notice ${notice.kind}`}>{notice.text}</div>}
    </div>
  )
}
