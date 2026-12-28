/**
 * 期刊指标面板：挂在详情侧栏底部。
 *
 * 单一数据源：easyScholar。
 * - 只展示 easyScholar 接口实际返回的字段，未获取显示「—」，绝不伪造或推算数值。
 * - 未配置密钥时显示简洁的「配置 easyScholar」入口。
 * - 期刊级共享缓存（journalId），保留历史数据与 ISSN 匹配。
 */
import { useEffect, useRef, useState } from 'react'
import './journal.css'
import './easyscholar.css'
import EasyScholarSettings from './EasyScholarSettings'
import {
  CAS_METRIC_KEYS,
  CORE_METRIC_KEYS,
  MORE_METRIC_KEYS,
  METRIC_LABELS,
  METRIC_SOURCE_LABEL,
  type JournalLink,
  type JournalLookupInput,
  type JournalMatchCandidate,
  type JournalMetricKey,
  type JournalMetrics,
  type JournalQueryResult
} from './journalTypes'
import {
  STORE_UPDATED_EVENT,
  appendJournalEntries,
  getJournalEntries,
  getJournalLink,
  setJournalLink
} from './journalMetricsStore'

export type JournalPanelItem = {
  id: string
  doi?: string
  publicationTitle?: string
  metadata?: {
    journal?: string
    doi?: string
    title?: string
    issn?: string
    eissn?: string
    authors?: string[]
    year?: string
    queriedAt?: string
  }
}

/** 面板内的简洁指标名；完整名称仍保留在 METRIC_LABELS 中供其他地方使用。 */
const TILE_LABELS: Partial<Record<JournalMetricKey, string>> = {
  JIF: '影响因子 (JIF)',
  JIF5Year: '五年影响因子',
  JCRQuartile: 'JCR 分区',
  JCI: 'JCI',
  EI: 'EI 收录'
}

/** 中科院小类/预警已并入中科院分区卡片，不再在「更多指标」里重复占位。 */
const EXTRA_METRIC_KEYS = MORE_METRIC_KEYS.filter((key) => !CAS_METRIC_KEYS.includes(key))

function metricValue(entry: JournalMetrics, key: JournalMetricKey): string | undefined {
  const raw = entry[key]
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw.toLocaleString('zh-CN', { maximumFractionDigits: 3 })
  }
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  return undefined
}

function metricYear(entry: JournalMetrics, key: JournalMetricKey): number | undefined {
  switch (key) {
    case 'JIF':
    case 'JIF5Year':
    case 'JCRQuartile':
    case 'JIFPercentile': return entry.JIFYear ?? entry.metricYear
    case 'CASQuartile':
    case 'CASQuartileBasic':
    case 'CASQuartileUp':
    case 'CASQuartileUpTop':
    case 'CASQuartileUpSmall':
    case 'CASWarning': return entry.CASYear ?? entry.metricYear
    default: return entry.metricYear
  }
}

/** 某指标最新一条真实快照（成功且有值）。 */
function latestSnapshot(entries: JournalMetrics[], key: JournalMetricKey): JournalMetrics | undefined {
  return entries
    .filter((entry) => entry.status === 'success' && metricValue(entry, key) !== undefined)
    .sort((a, b) => (metricYear(b, key) ?? 0) - (metricYear(a, key) ?? 0))[0]
}

/** 中科院分区合并成一块：主值取综合/升级版，其他版本作为副行，不逐项占一整行。 */
function readCasBlock(entries: JournalMetrics[]): { main?: string; details: string[] } {
  const pick = (key: JournalMetricKey): string | undefined => {
    const snapshot = latestSnapshot(entries, key)
    return snapshot ? metricValue(snapshot, key) : undefined
  }
  const main = pick('CASQuartile') ?? pick('CASQuartileUp') ?? pick('CASQuartileBasic')
  const labels: Array<[JournalMetricKey, string]> = [
    ['CASQuartileBasic', '基础版'],
    ['CASQuartileUp', '升级版'],
    ['CASQuartileUpTop', '升级版 Top'],
    ['CASQuartileUpSmall', '小类'],
    ['CASWarning', '预警']
  ]
  const details: string[] = []
  for (const [key, label] of labels) {
    const value = pick(key)
    if (value && value !== main) details.push(`${label} ${value}`)
  }
  return { main, details }
}

/** 分区/等级着色：只影响视觉标签，不改动原始返回值。 */
function tierClass(value?: string): string {
  if (!value) return ''
  const text = value.trim()
  if (/^Q1\b/i.test(text) || /(^|\D)1\s*区/.test(text) || /一区/.test(text)) return 'tier-1'
  if (/^Q2\b/i.test(text) || /(^|\D)2\s*区/.test(text) || /二区/.test(text)) return 'tier-2'
  if (/^Q3\b/i.test(text) || /(^|\D)3\s*区/.test(text) || /三区/.test(text)) return 'tier-3'
  if (/^Q4\b/i.test(text) || /(^|\D)4\s*区/.test(text) || /四区/.test(text)) return 'tier-4'
  return ''
}

export default function JournalMetricsPanel({
  item,
  embedded = false,
  open = true,
  onToggleOpen
}: {
  item: JournalPanelItem
  /** 嵌入详情面板时使用统一的折叠标题，由外部控制展开状态。 */
  embedded?: boolean
  open?: boolean
  onToggleOpen?: () => void
}) {
  const [result, setResult] = useState<JournalQueryResult | null>(null)
  const [link, setLink] = useState<JournalLink | null>(() => getJournalLink(item.id))
  const [entries, setEntries] = useState<JournalMetrics[]>(() => {
    const current = getJournalLink(item.id)
    return current ? getJournalEntries(current.journalId) : []
  })
  // 首次挂载就会触发 runQuery；初始即为加载态，避免先闪一下「尚未配置 easyScholar」。
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [manualIssn, setManualIssn] = useState('')
  const [showMore, setShowMore] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const lastRunRef = useRef('')

  useEffect(() => {
    const refresh = (): void => {
      const current = getJournalLink(item.id)
      setLink(current)
      setEntries(current ? getJournalEntries(current.journalId) : [])
    }
    window.addEventListener(STORE_UPDATED_EVENT, refresh)
    return () => window.removeEventListener(STORE_UPDATED_EVENT, refresh)
  }, [item.id])

  async function runQuery(override: JournalLookupInput = {}): Promise<void> {
    if (!window.journalApi) {
      setMessage('期刊指标接口未就绪，请重启应用后重试。')
      return
    }
    setLoading(true)
    setMessage('')
    try {
      const payload: JournalLookupInput = {
        doi: item.metadata?.doi || item.doi || '',
        journalTitle: item.metadata?.journal || '',
        publicationTitle: item.publicationTitle || '',
        issn: item.metadata?.issn || '',
        eissn: item.metadata?.eissn || '',
        paperTitle: item.metadata?.title || '',
        authors: Array.isArray(item.metadata?.authors) ? item.metadata?.authors ?? [] : [],
        year: item.metadata?.year || '',
        documentId: item.id,
        ...override
      }
      const response = await window.journalApi.queryMetrics(payload)
      setResult(response)
      setMessage(response.message)
      const candidate = response.resolve.candidate
      if (
        response.journalId &&
        candidate &&
        response.resolve.status === 'matched' &&
        !response.resolve.requiresConfirmation
      ) {
        const nextLink: JournalLink = {
          journalId: response.journalId,
          journalTitle: candidate.journalTitle,
          ISSN: candidate.ISSN,
          eISSN: candidate.eISSN,
          matchBasis: candidate.matchBasis,
          confirmedAt: new Date().toISOString()
        }
        setJournalLink(item.id, nextLink)
        appendJournalEntries(response.journalId, response.entries)
        setLink(nextLink)
        setEntries(getJournalEntries(response.journalId))
      }
    } catch (error) {
      setMessage(`期刊指标查询失败：${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      setLoading(false)
    }
  }

  // 首次展开详情、以及重新识别（metadata.queriedAt 变化）后都重新执行完整期刊匹配 + easyScholar 查询。
  const runKey = `${item.id}|${item.metadata?.queriedAt ?? ''}`
  useEffect(() => {
    if (lastRunRef.current === runKey) return
    lastRunRef.current = runKey
    void runQuery()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runKey])

  async function confirmCandidate(candidate: JournalMatchCandidate): Promise<void> {
    await runQuery({
      userConfirmedJournalId: candidate.journalId,
      journalTitle: candidate.journalTitle,
      issn: candidate.ISSN || '',
      eissn: candidate.eISSN || ''
    })
  }

  const configs = result?.sourceConfigs ?? []
  const esConfig = configs.find((config) => config.id === 'easyscholar')
  const configured = Boolean(esConfig?.configured)
  const state = result?.state
  const realEntries = entries.filter((entry) => entry.status === 'success')
  const cas = readCasBlock(entries)
  // 只展示 easyScholar 真实返回且有值的字段；未返回的指标不生成空卡片。
  const availableCore = CORE_METRIC_KEYS.filter((key) => latestSnapshot(entries, key) !== undefined)
  const availableExtra = EXTRA_METRIC_KEYS.filter((key) => latestSnapshot(entries, key) !== undefined)
  const hasCas = Boolean(cas.main || cas.details.length > 0)
  const hasPrimaryMetrics = availableCore.length > 0 || hasCas
  const hasIdentity = Boolean(link?.journalTitle || result?.resolve.candidate?.journalTitle)
  const journalTitleLabel = link?.journalTitle || result?.resolve.candidate?.journalTitle || ''
  const shownIssn = link?.ISSN || result?.resolve.candidate?.ISSN || item.metadata?.issn || ''
  const shownEissn = link?.eISSN || result?.resolve.candidate?.eISSN || item.metadata?.eissn || ''

  const lastSuccess = realEntries.length
    ? realEntries
        .map((entry) => entry.lastSuccessfulAt || entry.lastAttemptAt)
        .filter(Boolean)
        .sort()
        .pop()
    : undefined

  const statePill = (() => {
    if (loading || !result) return null
    switch (result.state) {
      case 'success': return { text: '已获取', cls: 'ok' }
      case 'matched-no-data': return { text: '无指标数据', cls: 'empty' }
      case 'journal-not-matched': return { text: '未匹配', cls: 'warn' }
      case 'easyscholar-unconfigured': return { text: '未配置', cls: 'warn' }
      case 'easyscholar-rate-limited': return { text: '请求受限', cls: 'warn' }
      case 'easyscholar-failed': return { text: '获取失败', cls: 'error' }
      default: return null
    }
  })()

  const renderMetricTile = (key: JournalMetricKey, hero = false) => {
    const snapshot = latestSnapshot(entries, key)
    const value = snapshot ? metricValue(snapshot, key) : undefined
    const year = snapshot ? metricYear(snapshot, key) : undefined
    const label = TILE_LABELS[key] ?? METRIC_LABELS[key]
    const isQuartile = key === 'JCRQuartile'
    const tier = tierClass(value)
    return (
      <div
        className={[
          'journal-tile',
          hero ? 'journal-tile-hero' : '',
          value ? 'has-value' : 'is-empty',
          tier ? `journal-tile-${tier}` : ''
        ].filter(Boolean).join(' ')}
        key={key}
      >
        <span className="journal-tile-label">{label}</span>
        <strong className="journal-tile-value">
          {value ? (
            isQuartile
              ? <span className={`journal-tier-badge ${tier}`}>{value}</span>
              : value
          ) : <span className="journal-tile-none">—</span>}
        </strong>
        <span className="journal-tile-meta">
          {value
            ? `${year ? `${year} 年` : '年份未标注'} · ${METRIC_SOURCE_LABEL}`
            : state === 'success'
              ? `${METRIC_SOURCE_LABEL} 未返回`
              : '暂无数据'}
        </span>
      </div>
    )
  }

  const renderCasTile = () => {
    const tier = tierClass(cas.main)
    return (
      <div className={`journal-cas ${cas.main ? 'has-value' : 'is-empty'}`}>
        <div className="journal-cas-head">
          <span className="journal-tile-label">中科院分区</span>
          {cas.main
            ? <span className={`journal-tier-badge ${tier}`}>{cas.main}</span>
            : <span className="journal-tile-none">—</span>}
        </div>
        <div className="journal-cas-details">
          {cas.details.length > 0 ? (
            cas.details.map((detail) => (
              <span className="journal-chip" key={detail}>{detail}</span>
            ))
          ) : (
            <span className="journal-tile-meta">
              {cas.main
                ? `仅返回主分区 · ${METRIC_SOURCE_LABEL}`
                : state === 'success' ? `${METRIC_SOURCE_LABEL} 未返回` : '暂无数据'}
            </span>
          )}
        </div>
      </div>
    )
  }

  const statusBanner = () => {
    if (loading || !result) return null
    switch (result.state) {
      case 'success':
        return (
          <div className="es-state es-state-ok">
            <span className="es-state-dot" />
            <span className="es-state-text">
              {result.message} 仅显示实际返回的字段，未返回项不显示、不推算。
            </span>
          </div>
        )
      case 'journal-not-matched':
        return (
          <div className="es-state es-state-error">
            <span className="es-state-dot" />
            <span className="es-state-text">{result.message}</span>
          </div>
        )
      case 'easyscholar-unconfigured':
        return (
          <div className="es-state">
            <span className="es-state-dot" />
            <span className="es-state-text">{result.message}</span>
          </div>
        )
      case 'easyscholar-failed':
        return (
          <div className="es-state es-state-error">
            <span className="es-state-dot" />
            <span className="es-state-text">{result.message}</span>
          </div>
        )
      case 'easyscholar-rate-limited':
        return (
          <div className="es-state es-state-error">
            <span className="es-state-dot" />
            <span className="es-state-text">{result.message}</span>
          </div>
        )
      case 'matched-no-data':
        return (
          <div className="es-state es-state-empty">
            <span className="es-state-dot" />
            <span className="es-state-text">{result.message}</span>
          </div>
        )
      default:
        return null
    }
  }

  const manualIssnRow = !loading && (
    <div className="journal-manual-issn">
      <span className="journal-manual-label">按 ISSN 匹配</span>
      <input
        type="text"
        value={manualIssn}
        placeholder="如 0734-9750"
        aria-label="手动输入 ISSN"
        onChange={(event) => setManualIssn(event.target.value)}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && manualIssn.trim()) {
            event.stopPropagation()
            void runQuery({ issn: manualIssn.trim() })
          }
        }}
      />
      <button
        type="button"
        disabled={loading || !manualIssn.trim()}
        onClick={(event) => {
          event.stopPropagation()
          void runQuery({ issn: manualIssn.trim() })
        }}
      >
        匹配
      </button>
    </div>
  )

  const headingActions = (
    <div className="journal-heading-actions">
      <button
        className={`journal-icon-button journal-refresh-button ${loading ? 'is-refreshing' : ''}`}
        type="button"
        disabled={loading}
        title={loading ? '正在刷新期刊指标' : '刷新期刊指标'}
        aria-label={loading ? '正在刷新期刊指标' : '刷新期刊指标'}
        onClick={(event) => {
          event.stopPropagation()
          void runQuery()
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 11a8 8 0 1 0-2.3 5.7" />
          <path d="M20 4v7h-7" />
        </svg>
      </button>
      <button
        className={`journal-icon-button journal-settings-button ${showSettings ? 'active' : ''}`}
        type="button"
        title="easyScholar 设置"
        aria-label="easyScholar 设置"
        onClick={(event) => {
          event.stopPropagation()
          setShowSettings((value) => !value)
        }}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 0 1-4 0v-.09A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 0 1 0-4h.09A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6h.08A1.7 1.7 0 0 0 10.1 3V3a2 2 0 0 1 4 0v.09A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9v.08A1.7 1.7 0 0 0 21 10.1h.09a2 2 0 0 1 0 4H21a1.7 1.7 0 0 0-1.6 1z" />
        </svg>
      </button>
    </div>
  )

  return (
    <div
      className={`journal-section ${embedded ? 'journal-section-embedded' : ''}`}
      onClick={(event) => event.stopPropagation()}
    >
      {embedded ? (
        <div className="detail-section-head">
          <button
            className="detail-section-toggle"
            type="button"
            aria-expanded={open}
            onClick={() => onToggleOpen?.()}
          >
            <span className={open ? 'detail-caret open' : 'detail-caret'}>▸</span>
            <span>期刊指标</span>
            <span className="journal-source-tag">{METRIC_SOURCE_LABEL}</span>
          </button>
          {headingActions}
        </div>
      ) : (
        <div className="journal-heading">
          <div className="journal-heading-title">
            <h4>期刊指标</h4>
            <span className="journal-source-tag">{METRIC_SOURCE_LABEL}</span>
          </div>
          {headingActions}
        </div>
      )}

      {(!embedded || open) && (
      <div className="journal-body">
      {loading && (
        <div className="es-state es-state-loading">
          <span className="es-state-dot" />
          <span className="es-state-text">正在匹配期刊并查询 easyScholar 指标…</span>
        </div>
      )}

      {statusBanner()}

      {!loading && !configured && (
        <div className="es-state">
          <span className="es-state-dot" />
          <span className="es-state-text">尚未配置 easyScholar。</span>
          <button className="es-link" type="button" onClick={(event) => {
            event.stopPropagation()
            setShowSettings((value) => !value)
          }}>
            {showSettings ? '收起配置' : '配置 easyScholar'}
          </button>
        </div>
      )}

      {showSettings && (
        <EasyScholarSettings
          onStatusChange={() => { void runQuery() }}
          onClose={() => setShowSettings(false)}
        />
      )}

      {manualIssnRow}

      {/* 只有配置好 easyScholar 之后才展开指标数值；未配置时保持状态提示 + 手动 ISSN 入口。 */}
      {configured && (
        <>
          {hasIdentity && (
            <div className={`journal-identity ${state ?? 'idle'}`}>
              <div className="journal-identity-main">
                <span className="journal-identity-kicker">匹配期刊</span>
                <strong className="journal-identity-name" title={journalTitleLabel}>{journalTitleLabel}</strong>
                {(shownIssn || shownEissn) && (
                  <div className="journal-identity-ids">
                    {shownIssn && <span className="journal-id-chip">ISSN {shownIssn}</span>}
                    {shownEissn && <span className="journal-id-chip">eISSN {shownEissn}</span>}
                  </div>
                )}
              </div>
              {statePill && <span className={`journal-state-pill ${statePill.cls}`}>{statePill.text}</span>}
            </div>
          )}

          {availableCore.length > 0 && (
            <div className="journal-tiles">
              {availableCore.map((key) => renderMetricTile(key, key === 'JIF'))}
            </div>
          )}

          {hasCas && renderCasTile()}

          {availableExtra.length > 0 && (
            hasPrimaryMetrics ? (
              <div className="journal-more">
                <button
                  className="journal-more-toggle"
                  type="button"
                  aria-expanded={showMore}
                  onClick={(event) => { event.stopPropagation(); setShowMore((v) => !v) }}
                >
                  <span className={`journal-more-arrow ${showMore ? 'open' : ''}`}>▸</span>
                  <span>更多指标</span>
                  <span className="journal-more-count">已返回 {availableExtra.length} 项</span>
                </button>
                {showMore && (
                  <div className="journal-tiles journal-more-fields">
                    {availableExtra.map((key) => renderMetricTile(key))}
                  </div>
                )}
              </div>
            ) : (
              <div className="journal-tiles journal-more-fields">
                {availableExtra.map((key) => renderMetricTile(key))}
              </div>
            )
          )}

          {lastSuccess && (
            <div className="journal-updated">
              <span>最近更新</span>
              <strong className="journal-value">
                {new Date(lastSuccess).toLocaleString('zh-CN')}
              </strong>
            </div>
          )}

          {result && result.resolve.requiresConfirmation && result.resolve.candidates.length > 0 && (
            <div className="journal-confirm">
              <strong>需要人工确认期刊匹配</strong>
              <p>{result.resolve.message}</p>
              {result.resolve.candidates.map((candidate) => (
                <button
                  className="journal-confirm-button"
                  type="button"
                  key={candidate.journalId}
                  disabled={loading}
                  onClick={(event) => {
                    event.stopPropagation()
                    void confirmCandidate(candidate)
                  }}
                >
                  确认关联：{candidate.journalTitle} · {[candidate.ISSN, candidate.eISSN].filter(Boolean).join(' / ') || candidate.journalId}
                </button>
              ))}
            </div>
          )}

          {message && message !== result?.message && <div className="journal-message">{message}</div>}
        </>
      )}
      </div>
      )}
    </div>
  )
}
