/**
 * 引用工作台（侧边栏「学术写作 → 引用」）。
 *
 * 能力：
 * - 从文献库挑选文献，按所选 Zotero 样式实时预览引文与参考文献表；
 * - 内置常用期刊 / 出版社样式一键安装，角标（上标 / 方括号 / 圆括号）自动跟随期刊样式，也可手动覆盖；
 * - 与 Word / WPS 双向联用：写入上标引用、写入参考文献表、刷新文档、读回文档中的引用；
 * - 数字型样式支持交叉引用：正常引用（CiteWeave 引用域）点「交叉引用」即可原位转为自动引用（REF 域），编号随刷新自动更新；
 * - 样式库直接使用 Zotero 官方样式包，可搜索、安装、导入本地 .csl。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react'
import MenuSelect from '../components/MenuSelect'
import { DEFAULT_CITATION_HOTKEY } from '../../../shared/citationTypes'
import type {
  CitationCatalogEntry,
  CitationClusterInput,
  CitationDocumentState,
  CitationFormatResult,
  CitationMarkerMode,
  CitationMergeMode,
  CitationRecordInput,
  CitationSettings,
  CitationStyleSummary,
  DocumentCitation
} from '../../../shared/citationTypes'
import type { LibraryRecord } from '../library/LibraryView'
import { bibliographyBookmarkName } from '../../../shared/citationBookmark'
import { JOURNAL_STYLE_PRESETS } from '../../../shared/journalStylePresets'
import { OFFICIAL_PLUGIN_IDS } from '../../../shared/pluginTypes'
import CitationMacroCard from './CitationMacroCard'
import './citation.css'

type Props = {
  records: LibraryRecord[]
  /** 把文档里读回的引用导入文献库。 */
  onImportToLibrary?: (items: Array<Record<string, unknown>>) => void
}

type Notice = { kind: 'ok' | 'error' | 'info'; text: string } | null

const LOCALE_OPTIONS = [
  { value: 'zh-CN', label: '中文（zh-CN）' },
  { value: 'en-US', label: '英文（en-US）' }
]

const FORMAT_LABELS: Record<string, string> = {
  numeric: '数字制',
  'author-date': '著者-年份制',
  note: '注释制',
  label: '标签制'
}

const MARKER_MODE_OPTIONS: Array<{ value: CitationMarkerMode; label: string }> = [
  { value: 'style', label: '跟随期刊样式' },
  { value: 'sup', label: '上标 · 无括号（1,2）' },
  { value: 'sup-bracket', label: '上标 · 方括号（[1,2]）' },
  { value: 'sup-paren', label: '上标 · 圆括号（(1,2)）' },
  { value: 'bracket', label: '方括号（[1,2]）' },
  { value: 'paren', label: '圆括号（(1,2)）' },
  { value: 'plain', label: '纯数字（1,2）' }
]

/** 文献库记录 → 引用条目（顶层字段兜底：仅题录、无 PDF 的条目同样可引用）。 */
function toCitationRecord(record: LibraryRecord): CitationRecordInput {
  const meta = record.metadata
  return {
    id: record.id,
    itemType: record.itemType ?? 'journalArticle',
    title: meta?.title?.trim() || record.name.replace(/\.pdf$/i, '').trim() || '未命名文献',
    authors: meta?.authors ?? [],
    year: meta?.year ?? '',
    publicationTitle: meta?.journal ?? record.publicationTitle ?? '',
    doi: meta?.doi ?? record.doi ?? '',
    issn: meta?.issn ?? record.issn ?? '',
    publisher: meta?.publisher ?? record.publisher ?? '',
    volume: meta?.volume ?? record.volume ?? '',
    issue: meta?.issue ?? record.issue ?? '',
    pages: meta?.pages ?? record.pages ?? '',
    abstract: meta?.abstract ?? record.abstract ?? '',
    keywords: meta?.keywords ?? record.keywords ?? []
  }
}

/** CSL-JSON → 引用条目（文档读回的引用用）。 */
function cslToCitationRecord(
  item: Record<string, unknown>,
  fallbackId: string
): CitationRecordInput {
  const authors = Array.isArray(item.author)
    ? (item.author as Array<Record<string, unknown>>)
        .map((author) => {
          const family = String(author?.family ?? '').trim()
          const given = String(author?.given ?? '').trim()
          return given ? `${family}, ${given}` : family
        })
        .filter(Boolean)
    : []
  const issued = item.issued as { 'date-parts'?: number[][] } | undefined
  const year = issued?.['date-parts']?.[0]?.[0]
  return {
    id: String(item.id ?? fallbackId),
    itemType: String(item.type ?? 'journalArticle'),
    title: String(item.title ?? '未命名文献'),
    authors,
    year: year ? String(year) : '',
    publicationTitle: String(item['container-title'] ?? ''),
    doi: String(item.DOI ?? ''),
    issn: String(item.ISSN ?? ''),
    publisher: String(item.publisher ?? ''),
    volume: String(item.volume ?? ''),
    issue: String(item.issue ?? ''),
    pages: String(item.page ?? ''),
    abstract: String(item.abstract ?? ''),
    keywords: Array.isArray(item.keyword)
      ? (item.keyword as string[]).map((keyword) => String(keyword))
      : []
  }
}

function recordSummary(record: CitationRecordInput): string {
  const authors = record.authors.filter(Boolean)
  const head = authors.length
    ? `${authors.slice(0, 2).join('、')}${authors.length > 2 ? ' 等' : ''}`
    : '未署名'
  const year = record.year ? `（${record.year}）` : ''
  return `${head}${year}`
}

export default function CitationWorkbench({ records, onImportToLibrary }: Props): JSX.Element {
  const [settings, setSettings] = useState<CitationSettings>({
    styleId: 'china-national-standard-gb-t-7714-2015-numeric',
    locale: 'zh-CN',
    hotkey: DEFAULT_CITATION_HOTKEY,
    superscript: true,
    markerMode: 'style',
    mergeSuperscript: true,
    mergeMode: 'style',
    sortBy: 'citation'
  })
  const [styles, setStyles] = useState<CitationStyleSummary[]>([])
  const [clusters, setClusters] = useState<CitationClusterInput[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [keyword, setKeyword] = useState('')
  const [formattedState, setFormatted] = useState<CitationFormatResult | null>(null)
  const [docState, setDocState] = useState<CitationDocumentState>({
    app: 'none',
    ready: false,
    citationCount: 0,
    hasBibliography: false
  })
  const [docCitations, setDocCitations] = useState<DocumentCitation[]>([])
  const [notice, setNotice] = useState<Notice>(null)
  const [busy, setBusy] = useState('')
  const [stylePanelOpen, setStylePanelOpen] = useState(false)
  const [catalog, setCatalog] = useState<CitationCatalogEntry[]>([])
  const [catalogKeyword, setCatalogKeyword] = useState('')
  const [catalogLoading, setCatalogLoading] = useState(false)
  const [hotkey, setHotkey] = useState(DEFAULT_CITATION_HOTKEY)
  const [hotkeyReady, setHotkeyReady] = useState(true)
  const [hotkeyHint, setHotkeyHint] = useState('')
  const [macroHelperEnabled, setMacroHelperEnabled] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const formatToken = useRef(0)

  const libraryRecords = useMemo(() => records.map((record) => toCitationRecord(record)), [records])

  const filteredRecords = useMemo(() => {
    const query = keyword.trim().toLowerCase()
    if (!query) return libraryRecords
    return libraryRecords.filter((record) =>
      [record.title, record.publicationTitle, record.doi, ...record.authors]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(query)
    )
  }, [libraryRecords, keyword])

  const recordById = useMemo(() => {
    const map = new Map<string, CitationRecordInput>()
    for (const record of libraryRecords) map.set(record.id, record)
    return map
  }, [libraryRecords])

  // 没有引用时不再展示上一次的渲染结果（避免看到过期编号）。
  const formatted = clusters.length ? formattedState : null

  // 初始化：读取设置、已安装样式、文档状态。
  useEffect(() => {
    let alive = true
    void (async () => {
      const [saved, installed] = await Promise.all([
        window.api.citationSettings(),
        window.api.citationInstalledStyles()
      ])
      if (!alive) return
      setSettings(saved)
      setStyles(installed)
    })()
    void (async () => {
      const state = await window.api.citationDocumentState()
      if (alive) setDocState(state)
      // 打开工作台时读回正文引用，文档列表直接提供「交叉引用」入口。
      try {
        const doc = await window.api.citationReadDocument()
        if (alive) setDocCitations(doc.citations ?? [])
      } catch {
        // 没有打开的文档时忽略。
      }
    })()
    // 读取全局快捷键的真实注册状态（可能被别的程序占用）。
    void (async () => {
      const status = await window.api.citationHotkey()
      if (!alive) return
      setHotkey(status.accelerator)
      setHotkeyReady(status.registered)
      setHotkeyHint(status.registered ? '' : status.message || '快捷键被占用')
    })()
    return () => {
      alive = false
    }
  }, [])

  // 「引用宏助手」是官方可选插件：只有已安装且启用时才显示检测卡片，
  // 未安装 / 禁用 / 卸载都不影响引用工作台的其它功能。
  useEffect(() => {
    let alive = true
    const check = async (): Promise<void> => {
      try {
        const plugins = await window.api.pluginList()
        if (!alive) return
        const helper = plugins.find(
          (plugin) => plugin.manifest.id === OFFICIAL_PLUGIN_IDS.citationMacroHelper
        )
        setMacroHelperEnabled(Boolean(helper?.enabled))
      } catch {
        if (alive) setMacroHelperEnabled(false)
      }
    }
    void check()
    const unsubscribe = window.api.onPluginsChanged(() => void check())
    return () => {
      alive = false
      unsubscribe()
    }
  }, [])

  // 引文与参考文献表实时预览。
  useEffect(() => {
    if (!clusters.length) return
    const token = ++formatToken.current
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const result = await window.api.citationFormat({
            styleId: settings.styleId,
            locale: settings.locale,
            markerMode: settings.markerMode,
            mergeSuperscript: settings.mergeSuperscript,
            mergeMode: settings.mergeMode,
            clusters
          })
          if (formatToken.current === token) setFormatted(result)
        } catch (error) {
          if (formatToken.current === token) {
            setNotice({
              kind: 'error',
              text: error instanceof Error ? error.message : '引文渲染失败。'
            })
          }
        }
      })()
    }, 160)
    return () => window.clearTimeout(timer)
  }, [
    clusters,
    settings.styleId,
    settings.locale,
    settings.markerMode,
    settings.mergeSuperscript,
    settings.mergeMode
  ])

  const updateSettings = useCallback(async (patch: Partial<CitationSettings>) => {
    const next = await window.api.citationSaveSettings(patch)
    setSettings(next)
  }, [])

  const runAction = useCallback(async (label: string, action: () => Promise<void>) => {
    setBusy(label)
    setNotice(null)
    try {
      await action()
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : `${label}失败。`
      })
    } finally {
      setBusy('')
    }
  }, [])

  /** 清掉过期的引用/参考文献状态后，后续「交叉引用」才看得到最新插入的角标。 */
  const reloadDocCitations = useCallback(async (): Promise<void> => {
    try {
      const result = await window.api.citationReadDocument()
      setDocCitations(result.citations ?? [])
    } catch {
      // 读回失败不影响已经完成的插入。
    }
  }, [])

  const toggleSelected = (id: string): void => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const addSelectedToClusters = (): void => {
    if (!selected.length) return
    const items = selected
      .map((id) => recordById.get(id))
      .filter((record): record is CitationRecordInput => Boolean(record))
    if (!items.length) return
    setClusters((prev) => [...prev, { items }])
    setSelected([])
  }

  const removeCluster = (index: number): void => {
    setClusters((prev) => prev.filter((_, position) => position !== index))
  }

  const moveCluster = (index: number, delta: number): void => {
    setClusters((prev) => {
      const target = index + delta
      if (target < 0 || target >= prev.length) return prev
      const next = [...prev]
      const [moved] = next.splice(index, 1)
      next.splice(target, 0, moved)
      return next
    })
  }

  const insertCluster = (index: number): Promise<void> =>
    runAction('插入引用', async () => {
      const citation = formatted?.citations[index]
      const cluster = clusters[index]
      if (!citation || !cluster) throw new Error('请先选择要插入的引用。')
      const text = citation.markerText || citation.text
      const state = await window.api.citationInsertCitation({
        text,
        superscript: Boolean(citation.markerSuperscript),
        records: cluster.items,
        styleId: settings.styleId,
        locale: settings.locale
      })
      setDocState(state)
      if (!state.ready) throw new Error(state.message || '未找到打开的 Word / WPS 文档。')
      await reloadDocCitations()
      setNotice({ kind: 'ok', text: `已在文档中插入引用：${text}` })
    })

  const queueCluster = (index: number): Promise<void> =>
    runAction('发送到文档队列', async () => {
      const citation = formatted?.citations[index]
      const cluster = clusters[index]
      if (!citation || !cluster) throw new Error('请先选择要发送的引用。')
      const text = citation.markerText || citation.text
      const result = await window.api.citationQueueAdd({
        label: text,
        text,
        superscript: Boolean(citation.markerSuperscript),
        records: cluster.items
      })
      setNotice({
        kind: 'ok',
        text: `已发送到文档队列（${result.queued} 条待插入），在 Word / WPS 中运行 CiteWeave_InsertCitation 宏即可插入。`
      })
    })

  const insertAllCitations = (): Promise<void> =>
    runAction('插入引用', async () => {
      if (!clusters.length || !formatted) throw new Error('尚未添加引用。')
      let last = docState
      for (let index = 0; index < clusters.length; index += 1) {
        const citation = formatted.citations[index]
        if (!citation) continue
        const text = citation.markerText || citation.text
        last = await window.api.citationInsertCitation({
          text,
          superscript: Boolean(citation.markerSuperscript),
          records: clusters[index].items,
          styleId: settings.styleId,
          locale: settings.locale
        })
      }
      setDocState(last)
      if (!last.ready) throw new Error(last.message || '未找到打开的 Word / WPS 文档。')
      await reloadDocCitations()
      setNotice({ kind: 'ok', text: `已插入 ${clusters.length} 条引用。` })
    })

  const insertBibliography = (): Promise<void> =>
    runAction('插入参考文献', async () => {
      if (!formatted?.bibliography.length) throw new Error('尚无参考文献可插入。')
      const state = await window.api.citationInsertBibliography({
        heading: '参考文献',
        entries: formatted.bibliography.map((entry) => ({
          itemId: entry.itemId,
          label: entry.label,
          text: entry.text
        }))
      })
      setDocState(state)
      if (!state.ready) throw new Error(state.message || '未找到打开的 Word / WPS 文档。')
      setNotice({ kind: 'ok', text: '参考文献表已写入文档。' })
    })

  const refreshDocument = (): Promise<void> =>
    runAction('刷新文档', async () => {
      const result = await window.api.citationRefreshDocument({
        styleId: settings.styleId,
        locale: settings.locale,
        superscript: settings.superscript
      })
      setDocState(result.state)
      setDocCitations(result.citations ?? [])
      if (!result.state.ready) throw new Error(result.state.message || '未找到打开的文档。')
      setNotice({
        kind: 'ok',
        text: `已按当前样式刷新 ${result.updated ?? 0} 条引用，并重建参考文献表。`
      })
    })

  const readDocument = (): Promise<void> =>
    runAction('读回文档', async () => {
      const result = await window.api.citationReadDocument()
      setDocState(result.state)
      setDocCitations(result.citations ?? [])
      if (!result.state.ready) throw new Error(result.state.message || '未找到打开的文档。')
      setNotice({
        kind: 'info',
        text: `文档中读到 ${result.citations?.length ?? 0} 条引用。`
      })
    })

  const insertCrossReference = (target: {
    bookmark: string
    text?: string
    superscript?: boolean
    notice: string
  }): Promise<void> =>
    runAction('插入交叉引用', async () => {
      const state = await window.api.citationInsertCrossReference({
        bookmark: target.bookmark,
        text: target.text,
        superscript: target.superscript
      })
      setDocState(state)
      if (!state.ready) throw new Error(state.message || '未找到打开的文档。')
      setNotice({ kind: 'ok', text: target.notice })
    })

  /**
   * 「正常引用 → 自动引用」：把文档里全部 CiteWeave 引用域原位转成 REF 域
   * （指向参考文献编号书签，保留上标 / 括号 / 分隔符）。
   */
  const convertAllCitations = (): Promise<void> =>
    runAction('转换为自动引用', async () => {
      const result = await window.api.citationConvertCitations()
      setDocState(result.state)
      if (!result.state.ready) throw new Error(result.state.message || '未找到打开的文档。')
      setDocCitations(result.citations ?? [])
      if (result.total === 0) {
        setNotice({ kind: 'info', text: '文档里没有可转换的正常引用（CiteWeave 引用域）。' })
        return
      }
      if (result.converted === 0) {
        setNotice({
          kind: 'error',
          text: `有 ${result.skipped} 处正常引用未能转换：请先在文档中插入 / 刷新参考文献表，让每条文献生成编号书签。`
        })
        return
      }
      setNotice({
        kind: 'ok',
        text: `已将 ${result.converted} 处正常引用转为自动引用（REF 域）${
          result.skipped > 0 ? `，另有 ${result.skipped} 处未转换（缺少编号书签）` : ''
        }；编号会随刷新自动更新。`
      })
    })

  const addDocumentCitationToClusters = (citation: DocumentCitation): void => {
    const items = citation.items.map((item, index) =>
      cslToCitationRecord(item, `doc-${citation.index}-${index}`)
    )
    if (!items.length) return
    setClusters((prev) => [...prev, { items }])
    setNotice({ kind: 'ok', text: '已加入本文引用。' })
  }

  const importDocumentCitations = (): void => {
    if (!onImportToLibrary) {
      setNotice({ kind: 'error', text: '当前版本不支持导入到文献库。' })
      return
    }
    const items = docCitations.flatMap((citation) =>
      citation.items.map((item) => item as Record<string, unknown>)
    )
    if (!items.length) {
      setNotice({ kind: 'error', text: '文档中没有可导入的引用。' })
      return
    }
    onImportToLibrary(items)
    setNotice({ kind: 'ok', text: `已把 ${items.length} 条引用导入文献库。` })
  }

  const openStylePanel = (): void => {
    setStylePanelOpen(true)
    setCatalogLoading(true)
    void (async () => {
      try {
        const result = await window.api.citationCatalog(catalogKeyword)
        setCatalog(result.entries)
      } catch (error) {
        setNotice({
          kind: 'error',
          text: error instanceof Error ? error.message : '获取样式目录失败。'
        })
      } finally {
        setCatalogLoading(false)
      }
    })()
  }

  const searchCatalog = (value: string): void => {
    setCatalogKeyword(value)
    setCatalogLoading(true)
    void (async () => {
      try {
        const result = await window.api.citationCatalog(value)
        setCatalog(result.entries)
      } catch (error) {
        setNotice({
          kind: 'error',
          text: error instanceof Error ? error.message : '获取样式目录失败。'
        })
      } finally {
        setCatalogLoading(false)
      }
    })()
  }

  const installStyle = (id: string): Promise<void> =>
    runAction('安装样式', async () => {
      const style = await window.api.citationInstallStyle(id)
      setStyles(await window.api.citationInstalledStyles())
      await updateSettings({ styleId: style.id })
      setNotice({ kind: 'ok', text: `已安装样式：${style.title}` })
    })

  const removeStyle = (id: string): Promise<void> =>
    runAction('删除样式', async () => {
      await window.api.citationRemoveStyle(id)
      setStyles(await window.api.citationInstalledStyles())
      setNotice({ kind: 'ok', text: '样式已删除。' })
    })

  const importStyleFile = (): Promise<void> =>
    runAction('导入样式', async () => {
      const style = await window.api.citationImportStyleFile()
      if (!style) return
      setStyles(await window.api.citationInstalledStyles())
      await updateSettings({ styleId: style.id })
      setNotice({ kind: 'ok', text: `已导入样式：${style.title}` })
    })

  const exportModule = (): Promise<void> =>
    runAction('导出模块', async () => {
      const result = await window.api.citationExportModule()
      setNotice({
        kind: 'info',
        text: `VBA 模块已导出：${result.path}（在 Word/WPS 中按 Alt+F11 导入即可）`
      })
    })

  // 在文档里当场选文献：弹出置顶选文献窗，确认后由应用侧写入 Word / WPS 光标处。
  const openPicker = (): Promise<void> =>
    runAction('选文献', async () => {
      const result = await window.api.citationOpenPicker({
        source: 'window',
        styleId: settings.styleId,
        locale: settings.locale,
        superscript: settings.superscript,
        preselected: selected
      })
      setNotice({
        kind: result.inserted ? 'ok' : 'info',
        text: result.inserted
          ? `已在 ${result.documentName ?? '文档'} 中插入引用。`
          : result.message || '未插入。'
      })
    })

  // 注册文档内选文献的全局快捷键（Word / WPS 内零安装）。
  const applyHotkey = (accelerator: string): Promise<void> =>
    runAction('设置快捷键', async () => {
      const result = await window.api.citationHotkey(accelerator)
      setHotkey(result.accelerator)
      setHotkeyReady(result.registered)
      setHotkeyHint(result.registered ? '' : result.message || '快捷键注册失败')
      setNotice({
        kind: result.registered ? 'ok' : 'error',
        text: result.registered
          ? `快捷键已生效：${result.accelerator}`
          : result.message || '快捷键注册失败。'
      })
    })

  const docAppName = docState.app === 'word' ? 'Word' : docState.app === 'wps' ? 'WPS' : ''

  return (
    <div className="citation-workbench">
      <header className="citation-header">
        <div className="citation-header-title">
          <h1>引用</h1>
          <span
            className={`citation-doc-badge ${docState.ready ? 'is-ready' : ''}`}
            title={
              docState.ready
                ? `已连接 ${docAppName}：${docState.documentName ?? '未命名文档'}`
                : '未连接 Word / WPS'
            }
          >
            <span className="citation-doc-dot" />
            <span className="citation-doc-badge-text">
              {docState.ready
                ? `${docAppName} · ${docState.documentName ?? '未命名文档'}`
                : '未连接 Word / WPS'}
            </span>
          </span>
        </div>
        <div className="citation-header-side">
          <details className="citation-help">
            <summary aria-label="使用说明" title="连接 Word / WPS 与使用说明">
              ?
            </summary>
            <div className="citation-help-panel">
              <p>
                连接成功后，Word 窗口标题会变为「Microsoft Word · CiteWeave
                已连接」；WPS 顶部功能区会出现「CiteWeave」选项卡（首次打开 WPS
                会弹出「CiteWeave」是否信任，点「确定」即可）。在 WPS
                里用「插入引用」选中文献后会自动生成角标并重排参考文献；正文角标会自动加书签，
                右侧「写入文档」列表会出现「交叉引用」按钮。引用不要求文献有 PDF，仅题录条目同样可以插入。
              </p>
            </div>
          </details>
          <button
            className="citation-btn ghost"
            type="button"
            disabled={Boolean(busy)}
            onClick={() => {
              void runAction('检测文档', async () => {
                const state = await window.api.citationDocumentState()
                setDocState(state)
                setNotice({
                  kind: state.ready ? 'ok' : 'info',
                  text: state.ready
                    ? `已连接 ${docAppName}：${state.documentName ?? '未命名文档'}`
                    : state.message || '未检测到打开的 Word / WPS 文档。'
                })
              })
            }}
          >
            重新检测
          </button>
          <button
            className="citation-btn primary"
            type="button"
            disabled={Boolean(busy)}
            title={`在文档中唤起选文献窗（快捷键 ${hotkey}）`}
            onClick={() => void openPicker()}
          >
            在文档中插入
          </button>
        </div>
      </header>

      <div className="citation-toolbar">
        <div className="citation-field citation-field-style">
          <span>引用样式</span>
          <MenuSelect
            ariaLabel="引用样式"
            title="引用样式"
            value={settings.styleId}
            menuMinWidth={280}
            options={styles.length === 0
              ? [{ value: settings.styleId, label: '尚未安装样式' }]
              : styles.map((style) => ({
                  value: style.id,
                  label: `${style.title}（${FORMAT_LABELS[style.format] ?? style.format}${style.marker ? ` · ${style.marker.label}` : ''}）`
                }))}
            onChange={(next) => void updateSettings({ styleId: next })}
          />
        </div>
        <div className="citation-toolbar-actions">
          <button className="citation-btn" type="button" onClick={openStylePanel}>
            样式库
          </button>
          <button
            className="citation-btn ghost"
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((value) => !value)}
          >
            {moreOpen ? '收起设置' : '更多设置'}
          </button>
        </div>
        {moreOpen && (
          <div className="citation-more">
            <div className="citation-field">
              <span>语言</span>
              <MenuSelect
                ariaLabel="语言"
                title="引文语言"
                value={settings.locale}
                options={LOCALE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                onChange={(next) => void updateSettings({ locale: next })}
              />
            </div>
            <div
              className="citation-field citation-field-marker"
              title="正文角标样式：默认跟随所选期刊样式（上标 / 方括号 / 圆括号），也可手动指定"
            >
              <span>角标样式</span>
              <MenuSelect
                ariaLabel="角标样式"
                title="角标样式"
                value={settings.markerMode}
                options={MARKER_MODE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
                onChange={(next) => void updateSettings({ markerMode: next as CitationMarkerMode })}
              />
            </div>
            <label
              className="citation-switch"
              title="在正文中相邻位置插入的多个上标引用自动合并为一个上标组"
            >
              <input
                type="checkbox"
                checked={settings.mergeSuperscript}
                onChange={(event) =>
                  void updateSettings({ mergeSuperscript: event.target.checked })
                }
              />
              <span>合并上标</span>
            </label>
            <div
              className="citation-field citation-field-merge"
              title="多个引用编号在同一上标组里的合并方式"
            >
              <span>合并方式</span>
              <MenuSelect
                ariaLabel="合并方式"
                title="合并方式"
                value={settings.mergeMode}
                disabled={!settings.mergeSuperscript}
                options={[
                  { value: 'style', label: '跟随样式' },
                  { value: 'comma', label: '逗号分隔（1,2,3）' },
                  { value: 'range', label: '连续区间（1-3）' },
                  { value: 'enum', label: '顿号分隔（1、2、3）' }
                ]}
                onChange={(next) => void updateSettings({ mergeMode: next as CitationMergeMode })}
              />
            </div>
            <label className="citation-field citation-field-hotkey">
              <span>文档内快捷键</span>
              <input
                className={`citation-hotkey-input${hotkeyReady ? '' : ' is-unavailable'}`}
                value={hotkey}
                onChange={(event) => setHotkey(event.target.value)}
                onBlur={() => {
                  if (hotkey.trim() !== settings.hotkey) void applyHotkey(hotkey)
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') event.currentTarget.blur()
                }}
                title="在 Word / WPS 中按下即可弹出选文献窗；改完按回车或点击别处生效"
              />
              {!hotkeyReady && (
                <button
                  type="button"
                  className="citation-hotkey-hint"
                  title={hotkeyHint}
                  onClick={() => void applyHotkey(hotkey)}
                >
                  被占用，点此重试
                </button>
              )}
              {hotkey !== DEFAULT_CITATION_HOTKEY && (
                <button
                  type="button"
                  className="citation-hotkey-hint"
                  title={`恢复默认快捷键 ${DEFAULT_CITATION_HOTKEY}`}
                  onClick={() => {
                    setHotkey(DEFAULT_CITATION_HOTKEY)
                    void applyHotkey(DEFAULT_CITATION_HOTKEY)
                  }}
                >
                  恢复默认
                </button>
              )}
            </label>
            <button
              className="citation-btn ghost citation-more-export"
              type="button"
              title="手动安装备用：把 CiteWeave 的 VBA 宏文件保存到本地，在 Word / WPS 里按 Alt+F11 导入后即可使用宏命令（一般无需操作，自动连接已内置）"
              onClick={() => void exportModule()}
            >
              导出 VBA 宏（备用）
            </button>
          </div>
        )}
      </div>

      {notice && (
        <div className={`citation-notice ${notice.kind}`} onClick={() => setNotice(null)}>
          {notice.text}
        </div>
      )}

      <div className="citation-body">
        <section className="citation-pane citation-pane-library">
          <div className="citation-pane-head">
            <h2>文献库</h2>
            <span className="citation-count">
              {selected.length
                ? `已选 ${selected.length} / ${filteredRecords.length}`
                : `${filteredRecords.length} 篇`}
            </span>
          </div>
          <input
            className="citation-search"
            value={keyword}
            placeholder="搜索标题、作者、期刊或 DOI"
            onChange={(event) => setKeyword(event.target.value)}
          />
          <div className="citation-record-list">
            {filteredRecords.map((record) => (
              <label className="citation-record" key={record.id}>
                <input
                  type="checkbox"
                  checked={selected.includes(record.id)}
                  onChange={() => toggleSelected(record.id)}
                />
                <span className="citation-record-body">
                  <span className="citation-record-title">{record.title}</span>
                  <span className="citation-record-meta">
                    {recordSummary(record)}
                    {record.publicationTitle ? ` · ${record.publicationTitle}` : ''}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <button
            className="citation-btn primary"
            type="button"
            disabled={!selected.length}
            onClick={addSelectedToClusters}
          >
            加入引用{selected.length ? `（${selected.length}）` : ''}
          </button>
        </section>

        <section className="citation-pane citation-pane-clusters">
          <div className="citation-pane-head">
            <h2>本文引用</h2>
          </div>
          <div className="citation-cluster-list">
            {clusters.map((cluster, index) => {
              const citation = formatted?.citations[index]
              const preview = citation ? citation.markerText || citation.text : '…'
              const previewSup = citation ? Boolean(citation.markerSuperscript) : false
              return (
                <div className="citation-cluster" key={`${index}-${cluster.items[0]?.id ?? ''}`}>
                  <div className="citation-cluster-index">
                    {previewSup ? <sup>{preview}</sup> : preview}
                  </div>
                  <div className="citation-cluster-body">
                    <div className="citation-cluster-title">
                      {cluster.items.map((item) => item.title).join('；')}
                    </div>
                    <div className="citation-cluster-meta">
                      {cluster.items.map((item) => recordSummary(item)).join('；')}
                    </div>
                  </div>
                  <div className="citation-cluster-actions">
                    <button
                      type="button"
                      title="上移"
                      onClick={() => moveCluster(index, -1)}
                      disabled={index === 0}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      title="下移"
                      onClick={() => moveCluster(index, 1)}
                      disabled={index === clusters.length - 1}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      title="插入到文档"
                      onClick={() => void insertCluster(index)}
                      disabled={Boolean(busy)}
                    >
                      插入
                    </button>
                    <button
                      type="button"
                      title="发送到文档队列（在 Word / WPS 内用宏插入）"
                      onClick={() => void queueCluster(index)}
                      disabled={Boolean(busy)}
                    >
                      队列
                    </button>
                    <button type="button" title="移除" onClick={() => removeCluster(index)}>
                      移除
                    </button>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="citation-pane-head citation-pane-head-sub">
            <h2>参考文献表</h2>
          </div>
          <ol className="citation-bibliography">
            {(formatted?.bibliography ?? []).map((entry) => (
              <li key={`${entry.index}-${entry.itemId}`}>
                <span className="citation-bibliography-label">{entry.label}</span>
                <span className="citation-bibliography-text">{entry.text}</span>
                <button
                  className="citation-link"
                  type="button"
                  title="在文档光标处插入指向该条参考文献的交叉引用（REF 域，随编号自动更新）"
                  onClick={() =>
                    void insertCrossReference({
                      bookmark: bibliographyBookmarkName(entry.itemId),
                      notice: `已插入指向第 ${entry.index} 条参考文献的交叉引用。`
                    })
                  }
                >
                  交叉引用
                </button>
              </li>
            ))}
            {formatted?.warnings.map((warning) => (
              <li className="citation-warning" key={warning}>
                {warning}
              </li>
            ))}
          </ol>
        </section>

        <section className="citation-pane citation-pane-document">
          <div className="citation-pane-head">
            <h2>写入文档</h2>
          </div>
          <div className="citation-doc-actions">
            <button
              className="citation-btn primary"
              type="button"
              disabled={!clusters.length || Boolean(busy)}
              title="把「本文引用」里的全部引用按当前样式写进打开的文档"
              onClick={() => void insertAllCitations()}
            >
              插入全部引用
            </button>
            <div className="citation-doc-actions-row">
              <button
                className="citation-btn"
                type="button"
                disabled={!formatted?.bibliography.length || Boolean(busy)}
                title="把中间生成的参考文献表写到文档末尾"
                onClick={() => void insertBibliography()}
              >
                插入参考文献表
              </button>
              <button
                className="citation-btn"
                type="button"
                disabled={Boolean(busy)}
                title="按当前样式重新渲染文档里的引用，并重建参考文献表（编号自动更新）"
                onClick={() => void refreshDocument()}
              >
                刷新引用与文献表
              </button>
            </div>
            <button
              className="citation-text-btn"
              type="button"
              disabled={Boolean(busy)}
              title="从当前打开的文档里读取已有引用，列在下面"
              onClick={() => void readDocument()}
            >
              读回文档里的引用
            </button>
          </div>
          <div className="citation-doc-list">
            {docCitations.map((citation) => (
              <div className="citation-doc-item" key={citation.index}>
                <span className="citation-doc-index">{citation.index + 1}</span>
                <span className="citation-doc-body">
                  <span className="citation-doc-text">
                    {citation.superscript ? <sup>{citation.text}</sup> : citation.text}
                  </span>
                  <span className="citation-doc-meta">
                    {citation.items
                      .map((item) => String(item.title ?? ''))
                      .filter(Boolean)
                      .join('；') || '（无标题数据）'}
                  </span>
                </span>
                <span className="citation-doc-item-actions">
                  <button
                    type="button"
                    title="把这条引用加入中间的「本文引用」"
                    onClick={() => addDocumentCitationToClusters(citation)}
                  >
                    加入
                  </button>
                </span>
              </div>
            ))}
          </div>
          {docCitations.length > 0 && (
            <div className="citation-doc-foot">
              <button
                type="button"
                className="citation-text-btn"
                disabled={Boolean(busy)}
                title="把全文正常引用原位转为自动引用（REF 域，编号随刷新自动更新）"
                onClick={() => void convertAllCitations()}
              >
                全文转为交叉引用
              </button>
              {onImportToLibrary && (
                <button
                  type="button"
                  className="citation-text-btn"
                  title="把文档里的全部引用导入文献库"
                  onClick={importDocumentCitations}
                >
                  导入文献库
                </button>
              )}
            </div>
          )}
          {macroHelperEnabled && (
            <CitationMacroCard onNotice={(kind, text) => setNotice({ kind, text })} />
          )}
        </section>
      </div>

      {stylePanelOpen && (
        <div className="citation-modal-backdrop" onClick={() => setStylePanelOpen(false)}>
          <div className="citation-modal" onClick={(event) => event.stopPropagation()}>
            <div className="citation-modal-head">
              <h2>样式库（Zotero 官方样式包 · 角标自动跟随样式）</h2>
              <button
                className="citation-btn ghost"
                type="button"
                onClick={() => setStylePanelOpen(false)}
              >
                关闭
              </button>
            </div>
            <div className="citation-presets">
              <div className="citation-presets-head">
                <strong>常用期刊 / 出版社</strong>
                <span>点击一键安装并启用；依赖样式（JAMA、Nature Medicine、JACS 等）会自动合并父样式</span>
              </div>
              {JOURNAL_STYLE_PRESETS.map((group) => (
                <div className="citation-preset-group" key={group.group}>
                  <span className="citation-preset-group-name">{group.group}</span>
                  <div className="citation-preset-chips">
                    {group.items.map((item) => {
                      const installed = styles.find((style) => style.id === item.id)
                      return (
                        <button
                          key={item.id}
                          type="button"
                          className={installed ? 'citation-preset-chip is-installed' : 'citation-preset-chip'}
                          disabled={Boolean(busy) || Boolean(installed)}
                          title={
                            installed
                              ? `已安装：${installed.title}${installed.marker ? ` · ${installed.marker.label}` : ''}`
                              : `安装 ${item.label}（Zotero 样式 ID：${item.id}）${item.note ? ` · ${item.note}` : ''}`
                          }
                          onClick={() => void installStyle(item.id)}
                        >
                          <span>{item.label}</span>
                          {installed?.marker && <em>{installed.marker.label}</em>}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
            </div>
            <div className="citation-modal-toolbar">
              <input
                className="citation-search"
                value={catalogKeyword}
                placeholder="搜索样式名称或学科，例如 GB/T 7714、APA、IEEE"
                onChange={(event) => searchCatalog(event.target.value)}
              />
              <button className="citation-btn" type="button" onClick={() => void importStyleFile()}>
                导入本地 .csl
              </button>
            </div>
            <div className="citation-modal-body">
              <div className="citation-modal-column">
                <h3>已安装（{styles.length}）</h3>
                <ul className="citation-style-list">
                  {styles.map((style) => (
                    <li key={style.id}>
                      <span className="citation-style-name">{style.title}</span>
                      <span className="citation-style-meta">
                        {FORMAT_LABELS[style.format] ?? style.format}
                        {style.marker ? ` · ${style.marker.label}` : ''}
                      </span>
                      <span className="citation-style-actions">
                        {settings.styleId === style.id ? (
                          <em>使用中</em>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void updateSettings({ styleId: style.id })}
                          >
                            设为当前
                          </button>
                        )}
                        <button type="button" onClick={() => void removeStyle(style.id)}>
                          删除
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="citation-modal-column">
                <h3>可安装（{catalog.length}）</h3>
                {catalogLoading && <p className="citation-empty">正在获取 Zotero 样式目录…</p>}
                <ul className="citation-style-list">
                  {catalog
                    .filter((entry) => !entry.installed)
                    .slice(0, 200)
                    .map((entry) => (
                      <li key={entry.id}>
                        <span className="citation-style-name">{entry.title}</span>
                        <span className="citation-style-meta">
                          {FORMAT_LABELS[entry.format] ?? entry.format}
                        </span>
                        <span className="citation-style-actions">
                          <button type="button" onClick={() => void installStyle(entry.id)}>
                            安装
                          </button>
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
