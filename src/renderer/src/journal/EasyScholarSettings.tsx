/**
 * easyScholar 设置区（独立组件，挂在期刊指标面板内，不改动 App.tsx）。
 *
 * 安全约束：
 * - 密钥输入框只保存在组件临时 state，保存后立即清空；绝不写入 localStorage / sessionStorage；
 * - 渲染层只从主进程拿到「已配置/未配置」状态与掩码，无法读取完整密钥；
 * - 所有密钥读写、加解密、真实请求都在主进程完成，本组件不打印任何密钥内容。
 */
import { useEffect, useState } from 'react'
import './easyscholar.css'
import type { EasyScholarStatus, EasyScholarTestResult } from './journalTypes'

type Props = {
  /** 保存 / 清除密钥后通知父组件重新查询，立即生效。 */
  onStatusChange?: (status: EasyScholarStatus) => void
  onClose?: () => void
}

const CONNECTION_LABELS: Record<EasyScholarStatus['connection'], string> = {
  'not-tested': '尚未测试连接',
  valid: '连接有效',
  'invalid-key': '密钥无效',
  'network-error': '网络错误',
  'rate-limited': '请求频繁',
  unknown: '状态未知'
}

const TEST_LABELS: Record<EasyScholarTestResult['status'], string> = {
  valid: '连接有效：密钥可用，接口已返回真实数据',
  'invalid-key': '密钥无效：请确认已从官网「开放接口」复制正确的 Secret Key',
  'network-error': '网络错误：无法连接 easyScholar 接口，请稍后重试',
  'rate-limited': '请求频繁：接口限流，请稍后再试',
  'no-data': '密钥可用，但测试期刊暂无返回数据',
  'not-configured': '尚未配置密钥'
}

export default function EasyScholarSettings({ onStatusChange, onClose }: Props) {
  const [status, setStatus] = useState<EasyScholarStatus | null>(null)
  const [input, setInput] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState<'save' | 'test' | 'clear' | null>(null)
  const [message, setMessage] = useState('')

  useEffect(() => {
    let alive = true
    if (!window.journalApi) {
      setMessage('期刊指标接口未就绪，请重启应用后重试。')
      return () => { alive = false }
    }
    window.journalApi.easyScholarStatus()
      .then((next) => { if (alive) setStatus(next) })
      .catch(() => { if (alive) setMessage('读取 easyScholar 配置状态失败。') })
    return () => { alive = false }
  }, [])

  function applyStatus(next: EasyScholarStatus): void {
    setStatus(next)
    setInput('')
    setVisible(false)
    onStatusChange?.(next)
  }

  async function handleSave(): Promise<void> {
    if (!input.trim()) {
      setMessage('请先粘贴 Secret Key。')
      return
    }
    setBusy('save')
    setMessage('')
    try {
      applyStatus(await window.journalApi.easyScholarSetKey(input.trim()))
      setMessage('密钥已加密保存，仅主进程可使用。建议点击「测试连接」验证。')
    } catch (error) {
      setMessage(`保存失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setBusy(null)
    }
  }

  async function handleTest(): Promise<void> {
    setBusy('test')
    setMessage('正在用真实请求验证密钥，请稍候…')
    try {
      const result = await window.journalApi.easyScholarTest()
      setStatus(result.state)
      setMessage(`${TEST_LABELS[result.status]}${result.httpStatus ? `（HTTP ${result.httpStatus}）` : ''}${result.apiCode ? ` · 接口 code ${result.apiCode}` : ''}`)
      onStatusChange?.(result.state)
    } catch (error) {
      setMessage(`测试失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setBusy(null)
    }
  }

  async function handleClear(): Promise<void> {
    setBusy('clear')
    setMessage('')
    try {
      applyStatus(await window.journalApi.easyScholarClearKey())
      setMessage('已删除本地加密密钥。')
    } catch (error) {
      setMessage(`清除失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setBusy(null)
    }
  }

  const connection = status?.connection ?? 'not-tested'

  return (
    <div className="es-settings">
      <div className="es-settings-head">
        <strong>学术数据源 · easyScholar</strong>
        <button
          type="button"
          className="es-text-button"
          onClick={() => { void window.api.openExternalUrl('https://www.easyscholar.cc') }}
        >
          前往官网
        </button>
        {onClose && (
          <button type="button" className="es-text-button" onClick={onClose}>收起</button>
        )}
      </div>
      <p className="es-settings-desc">
        在 easyScholar 官网登录后，进入「用户信息 → 开放接口」复制 Secret Key。密钥由 Electron safeStorage 加密保存，
        仅主进程解密并用于请求，不会写入浏览器存储、不会回传前端、不会打印到日志。
      </p>

      <div className="es-status-row">
        <span className={`es-badge ${status?.configured ? 'on' : 'off'}`}>
          {status?.configured ? '已配置' : '未配置'}
        </span>
        {status?.masked && <code className="es-masked">{status.masked}</code>}
        <span className={`es-connection es-connection-${connection}`}>{CONNECTION_LABELS[connection]}</span>
      </div>
      {status?.lastTestAt && (
        <small className="es-hint">最近测试：{new Date(status.lastTestAt).toLocaleString('zh-CN')}{status.lastTestHttpStatus ? ` · HTTP ${status.lastTestHttpStatus}` : ''}</small>
      )}
      {status?.error && <small className="es-hint es-hint-error">{status.error}</small>}
      {!status?.encryptionAvailable && (
        <small className="es-hint es-hint-error">当前系统不支持安全加密存储，无法保存密钥（绝不会明文落盘）。</small>
      )}

      <div className="es-input-row">
        <input
          type={visible ? 'text' : 'password'}
          value={input}
          placeholder={status?.configured ? '如需更换，粘贴新的 Secret Key' : '粘贴 Secret Key'}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setInput(event.target.value)}
        />
        <button type="button" className="es-text-button" onClick={() => setVisible((v) => !v)}>
          {visible ? '隐藏' : '显示'}
        </button>
      </div>
      <div className="es-action-row">
        <button type="button" disabled={busy !== null || !input.trim()} onClick={() => void handleSave()}>
          {busy === 'save' ? '保存中…' : '保存配置'}
        </button>
        <button type="button" disabled={busy !== null || !status?.configured} onClick={() => void handleTest()}>
          {busy === 'test' ? '测试中…' : '测试连接'}
        </button>
        {status?.configured && (
          <button type="button" className="es-danger" disabled={busy !== null} onClick={() => void handleClear()}>
            {busy === 'clear' ? '清除中…' : '清除密钥'}
          </button>
        )}
      </div>
      {message && <div className="es-message">{message}</div>}
    </div>
  )
}
