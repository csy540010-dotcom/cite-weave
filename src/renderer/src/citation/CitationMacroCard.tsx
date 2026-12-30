/**
 * 「引用宏助手」卡片（官方可选插件）。
 *
 * 作用：只读检测 Word / WPS 里是否已经安装 CiteWeave 宏，并在没装时给出
 * 图文安装指引 —— 很多人卡在「不知道宏怎么装」这一步。
 *
 * 边界：只读。不写注册表、不导入 VBA 模块、不动用户的模板；
 * 未安装 / 未启用该插件时这张卡片不会渲染，引用功能本身也不依赖宏。
 */
import { useCallback, useEffect, useState, type JSX } from 'react'
import type { CitationMacroStatus, OfficeSuiteStatus } from '../../../shared/citationMacroTypes'

type Props = {
  /** 把提示冒泡到工作台顶部的通知条。 */
  onNotice?: (kind: 'ok' | 'error' | 'info', text: string) => void
}

/** 安装指引：Word 与 WPS 的入口不同，分开写。 */
const INSTALL_GUIDE: Record<string, string[]> = {
  word: [
    '在 Word 中按 Alt + F11 打开「Visual Basic 编辑器」。',
    '点击菜单「文件 → 导入文件…」，选择上一步导出的 CiteWeave.bas。',
    '在导入对话框中选择「Normal（全局模板）」，确定完成导入。',
    '关闭 VBA 编辑器，回到工作台点击「重新检测」。'
  ],
  wps: [
    '在 WPS 文字中点击「工具 → 宏 → 编辑宏 / VBA 编辑器」。',
    '若提示缺少 VBA 组件，请先在 WPS 官网安装对应的 VBA 支持组件。',
    '在 VBA 编辑器中「文件 → 导入文件…」，选择导出的 CiteWeave.bas 并导入到 Normal.dotm。',
    '回到工作台点击「重新检测」。'
  ]
}

function suiteState(suite: OfficeSuiteStatus): { text: string; tone: string } {
  if (!suite.installed) return { text: '未检测到', tone: 'off' }
  if (suite.macroFiles.length > 0) return { text: '已安装宏', tone: 'ok' }
  return { text: '未检测到宏', tone: 'warn' }
}

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

export default function CitationMacroCard({ onNotice }: Props): JSX.Element {
  const [status, setStatus] = useState<CitationMacroStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)

  /** 拉取一次检测结果（不在 effect 里同步改 state，避免级联渲染）。 */
  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await window.api.citationMacroStatus()
      setStatus(next)
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  /** 用户手动触发的检测（带 loading 态）。 */
  const detect = useCallback(async (): Promise<void> => {
    setBusy(true)
    try {
      await load()
    } finally {
      setBusy(false)
    }
  }, [load])

  useEffect(() => {
    void (async () => {
      try {
        const next = await window.api.citationMacroStatus()
        setStatus(next)
      } catch {
        // 插件未启用等情况下静默失败，展开面板时会看到具体提示。
      }
    })()
    // 主进程在检测到 Word / WPS 开关或宏安装变化时会主动推送。
    return window.api.citationMacroChanged((next) => setStatus(next))
  }, [])

  const exportModule = useCallback(async (): Promise<void> => {
    try {
      const result = await window.api.citationMacroExport()
      onNotice?.('ok', `宏模块已导出：${result.path}`)
    } catch (err) {
      onNotice?.('error', err instanceof Error ? err.message : String(err))
    }
  }, [onNotice])

  const openFolder = useCallback(
    async (path: string): Promise<void> => {
      try {
        const result = await window.api.citationMacroOpenFolder(path)
        if (!result.opened) onNotice?.('error', `无法打开目录：${path}`)
      } catch (err) {
        onNotice?.('error', err instanceof Error ? err.message : String(err))
      }
    },
    [onNotice]
  )

  const installed = status?.macroInstalled ?? false
  const missing = (status?.suites ?? []).filter((suite) => suite.installed && !suite.macroFiles.length)

  return (
    <section className={`citation-macro-card${open ? ' is-open' : ''}`}>
      <button
        className="citation-macro-toggle"
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span className={`citation-macro-dot ${installed ? 'is-ok' : 'is-warn'}`} />
        <span className="citation-macro-toggle-text">引用宏助手</span>
        <span className="citation-macro-toggle-hint">
          {open ? '收起' : installed ? '已安装 · 查看' : status ? '未安装 · 安装指引' : '检测中…'}
        </span>
      </button>

      {open ? (
        <div className="citation-macro-body">
          <p className="citation-macro-desc">
            只读检测，不会改动你的 Office 配置。宏只是可选增强 —— 不装也能用全局快捷键
            Ctrl+Alt+I（可在「引用」页自定义）在文档里选文献。
          </p>

          <div className="citation-macro-head-side">
            <span className={`citation-macro-badge ${installed ? 'is-ok' : 'is-warn'}`}>
              {installed ? '已安装宏' : '未检测到宏'}
            </span>
            <button
              className="citation-btn ghost"
              type="button"
              disabled={busy}
              onClick={() => void detect()}
            >
              {busy ? '检测中…' : '重新检测'}
            </button>
          </div>

          {error ? <div className="citation-macro-error">{error}</div> : null}

          <div className="citation-macro-suites">
            {(status?.suites ?? []).map((suite) => {
              const state = suiteState(suite)
              return (
                <div className="citation-macro-suite" key={suite.kind}>
                  <div className="citation-macro-suite-main">
                    <span className="citation-macro-suite-name">{suite.label}</span>
                    <span className={`citation-macro-tag ${state.tone}`}>{state.text}</span>
                    <span className={`citation-macro-tag ${suite.running ? 'is-on' : 'off'}`}>
                      {suite.running ? '运行中' : '未运行'}
                    </span>
                  </div>
                  {suite.macroFiles.length > 0 ? (
                    <div className="citation-macro-files">
                      {suite.macroFiles.map((file) => (
                        <code key={file}>{file}</code>
                      ))}
                    </div>
                  ) : null}
                  {suite.templateDirs.length > 0 ? (
                    <div className="citation-macro-dirs">
                      {suite.templateDirs.map((dir) => (
                        <button
                          className="citation-macro-dir"
                          key={dir}
                          type="button"
                          title="在文件管理器中打开该模板目录"
                          onClick={() => void openFolder(dir)}
                        >
                          {dir}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>

          {!installed && status ? (
            <div className="citation-macro-guide">
              {missing.length > 0 ? (
                missing.map((suite) => (
                  <div className="citation-macro-guide-block" key={suite.kind}>
                    <h4>{suite.label} 安装步骤</h4>
                    <ol>
                      {(INSTALL_GUIDE[suite.kind] ?? []).map((step) => (
                        <li key={step}>{step}</li>
                      ))}
                    </ol>
                  </div>
                ))
              ) : (
                <p className="citation-macro-hint">
                  先点「导出宏模块」拿到 CiteWeave.bas，再按下面的步骤导入到你的 Word / WPS
                  模板。
                </p>
              )}
              <div className="citation-macro-actions">
                <button
                  className="citation-btn primary"
                  type="button"
                  onClick={() => void exportModule()}
                >
                  导出宏模块
                </button>
                {status.suites.map((suite) =>
                  suite.templateDirs.map((dir) => (
                    <button
                      className="citation-btn ghost"
                      key={dir}
                      type="button"
                      onClick={() => void openFolder(dir)}
                    >
                      打开模板目录
                    </button>
                  ))
                )}
              </div>
            </div>
          ) : null}

          {status?.notes.length ? (
            <ul className="citation-macro-notes">
              {status.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}

          {status ? <div className="citation-macro-foot">检测时间 {formatTime(status.checkedAt)}</div> : null}
        </div>
      ) : null}
    </section>
  )
}
