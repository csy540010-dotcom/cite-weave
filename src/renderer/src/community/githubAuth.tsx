/**
 * GitHub 登录状态与 Device Flow（设备码）登录弹窗。
 * 令牌只保存在主进程（safeStorage 加密）；渲染进程仅拿到登录态与账号展示信息。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  CommunityAuthStatus,
  CommunityDeviceLoginStart
} from '../../../shared/communityGithubTypes'

const EMPTY_STATUS: CommunityAuthStatus = {
  loggedIn: false,
  clientConfigured: false,
  encryptionAvailable: true
}

export type CommunityGithubAuthController = {
  status: CommunityAuthStatus
  login: CommunityDeviceLoginStart | null
  error: string | null
  startLogin: () => Promise<boolean>
  closeLogin: () => void
  clearError: () => void
  logout: () => Promise<void>
}

export function useCommunityGithubAuth(): CommunityGithubAuthController {
  const [status, setStatus] = useState<CommunityAuthStatus>(EMPTY_STATUS)
  const [login, setLogin] = useState<CommunityDeviceLoginStart | null>(null)
  const [error, setError] = useState<string | null>(null)
  const loginRef = useRef<CommunityDeviceLoginStart | null>(null)
  loginRef.current = login

  useEffect(() => {
    let alive = true
    void window.api
      .communityGithubAuthStatus()
      .then((next) => {
        if (alive) setStatus(next)
      })
      .catch(() => {
        /* 预加载接口不可用时保持未登录展示 */
      })
    const off = window.api.onCommunityAuthChanged((next) => {
      if (!alive) return
      setStatus(next)
      if (next.loggedIn) {
        setLogin(null)
        setError(null)
      } else if (loginRef.current && next.error) {
        setError(next.error)
      }
    })
    return () => {
      alive = false
      off()
    }
  }, [])

  const startLogin = useCallback(async (): Promise<boolean> => {
    setError(null)
    try {
      const result = await window.api.communityGithubStartLogin()
      if (result.ok) {
        setLogin(result)
        return true
      }
      setError(result.error || '发起 GitHub 登录失败，请稍后重试。')
      return false
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      return false
    }
  }, [])

  const closeLogin = useCallback(() => {
    setLogin(null)
    setError(null)
    void window.api.communityGithubCancelLogin().catch(() => {
      /* ignore */
    })
  }, [])

  const logout = useCallback(async () => {
    try {
      const next = await window.api.communityGithubLogout()
      setStatus(next)
      setLogin(null)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const clearError = useCallback(() => setError(null), [])

  return { status, login, error, startLogin, closeLogin, clearError, logout }
}

export function openGithubUrl(url: string): void {
  if (!url) return
  void window.api.openExternalUrl(url).catch(() => {
    /* ignore */
  })
}

export function CommunityGithubLoginModal({
  login,
  error,
  onClose
}: {
  login: CommunityDeviceLoginStart | null
  error: string | null
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setCopied(false)
  }, [login?.userCode])

  if (!login && !error) return null

  const targetUrl =
    login?.verificationUriComplete || login?.verificationUri || 'https://github.com/login/device'

  const copyCode = async () => {
    if (!login?.userCode) return
    try {
      await navigator.clipboard.writeText(login.userCode)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <div className="cw-modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="cw-modal cw-github-login-modal"
        role="dialog"
        aria-modal="true"
        aria-label="GitHub 登录"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="cw-modal-head">
          <div className="cw-modal-heading">
            <h2>GitHub 登录</h2>
          </div>
          <button type="button" aria-label="关闭 GitHub 登录" onClick={onClose}>
            ×
          </button>
        </div>

        {login ? (
          <>
            <div className="cw-modal-desc">
              发表评价、评论、发帖或上传插件前，需要先登录 GitHub 账号。点击下面按钮打开
              GitHub 登录页，输入验证码并确认授权；完成后这里会自动登录。
            </div>
            <div className="cw-github-code-box">
              <span className="cw-github-code-label">验证码</span>
              <strong className="cw-github-code">{login.userCode}</strong>
              <button type="button" onClick={() => void copyCode()}>
                {copied ? '已复制' : '复制验证码'}
              </button>
            </div>
            <div className="cw-modal-actions">
              <button type="button" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="cw-plugin-download"
                onClick={() => openGithubUrl(targetUrl)}
              >
                打开 GitHub 登录页
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="cw-modal-desc cw-github-login-error" role="alert">
              {error}
            </div>
            <div className="cw-modal-actions">
              <button type="button" className="cw-plugin-download" onClick={onClose}>
                我知道了
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
