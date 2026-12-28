/**
 * 文档内选文献窗口（渲染层）。
 *
 * 在独立置顶窗口里检索 CiteWeave 文献库、勾选文献、按当前样式预览引文，
 * 确认后由应用侧写回 Word / WPS 光标处（宏触发时由宏自己写入）。
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react'
import type {
  CitationMarkerMode,
  CitationPickerOptions,
  CitationRecordInput,
  CitationSnapshotRecord,
  CitationStyleSummary
} from '../../../shared/citationTypes'
import MenuSelect from '../components/MenuSelect'
import './citation.css'

const MARKER_MODE_OPTIONS: Array<{ value: CitationMarkerMode; label: string }> = [
  { value: 'style', label: '跟随期刊样式' },
  { value: 'sup', label: '上标 1,2' },
  { value: 'sup-bracket', label: '上标 [1,2]' },
  { value: 'sup-paren', label: '上标 (1,2)' },
  { value: 'bracket', label: '[1,2]' },
  { value: 'paren', label: '(1,2)' },
  { value: 'plain', label: '纯数字 1,2' }
]

const FORMAT_LABELS: Record<string, string> = {
  numeric: '数字制',
  'author-date': '著者-年份制',
  note: '注释制',
  label: '标签制'
}

/** 快照条目 → 引用条目。 */
function toCitationRecord(record: CitationSnapshotRecord): CitationRecordInput {
  return {
    id: record.id,
    itemType: record.itemType || 'journalArticle',
    title: record.title,
    authors: record.authors ?? [],
    year: record.year ?? '',
    publicationTitle: record.venue ?? '',
    doi: record.doi ?? ''
  }
}

/** 从地址栏 hash 读取初始参数。 */
function readHashOptions(): CitationPickerOptions {
  const fallback: CitationPickerOptions = {
    source: 'window',
    styleId: 'china-national-standard-gb-t-7714-2015-numeric',
    locale: 'zh-CN',
    superscript: true,
    markerMode: 'style'
  }
  const hash = window.location.hash.replace(/^#/, '')
  const query = hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : ''
  if (!query) return fallback
  const params = new URLSearchParams(query)
  return {
    source: (params.get('source') as CitationPickerOptions['source']) ?? fallback.source,
    styleId: params.get('styleId') || fallback.styleId,
    locale: params.get('locale') || fallback.locale,
    superscript: params.get('superscript') === '1',
    markerMode: (params.get('markerMode') as CitationMarkerMode) || 'style',
    keyword: params.get('keyword') || undefined
  }
}

export default function CitationPicker(): JSX.Element {
  const options = useMemo(() => readHashOptions(), [])
  const [keyword, setKeyword] = useState(options.keyword ?? '')
  const [results, setResults] = useState<CitationSnapshotRecord[]>([])
  // 已选文献单独保存：换了关键词后结果集会变，勾选不能跟着丢。
  const [selectedMap, setSelectedMap] = useState<Record<string, CitationSnapshotRecord>>({})
  const [styles, setStyles] = useState<CitationStyleSummary[]>([])
  const [styleId, setStyleId] = useState(options.styleId)
  const [locale, setLocale] = useState(options.locale)
  const [markerMode, setMarkerMode] = useState<CitationMarkerMode>(options.markerMode ?? 'style')
  const [preview, setPreview] = useState<{ text: string; superscript: boolean }>({
    text: '',
    superscript: false
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const searchToken = useRef(0)

  // 载入样式与文献。
  useEffect(() => {
    void (async () => {
      const installed = await window.api.citationInstalledStyles()
      setStyles(installed)
      const list = await window.api.citationSearchLibrary(options.keyword ?? '')
      setResults(list)
    })()
    // 主窗口勾选过的文献在这里预填（宏触发时没有预填）。
    void (async () => {
      const state = await window.api.citationPickerOptions()
      const records = state?.preselectedRecords ?? []
      if (!records.length) return
      setSelectedMap((prev) => {
        const next = { ...prev }
        for (const record of records) next[record.id] = record
        return next
      })
    })()
  }, [options.keyword])

  // 关键词检索（输入即搜）。
  useEffect(() => {
    const token = ++searchToken.current
    const timer = window.setTimeout(() => {
      void (async () => {
        const list = await window.api.citationSearchLibrary(keyword)
        if (searchToken.current === token) setResults(list)
      })()
    }, 140)
    return () => window.clearTimeout(timer)
  }, [keyword])

  // 选文献窗已打开时，主进程可能推送新的检索条件（例如宏再次发起）。
  useEffect(() => {
    return window.api.citationPickerOptionsChanged((state) => {
      if (!state) return
      setKeyword(state.keyword ?? '')
      setStyleId(state.styleId)
      setLocale(state.locale)
      setMarkerMode(state.markerMode ?? 'style')
      const records = state.preselectedRecords ?? []
      if (!records.length) return
      setSelectedMap((prev) => {
        const next = { ...prev }
        for (const record of records) next[record.id] = record
        return next
      })
    })
  }, [])

  const selectedRecords = useMemo(
    () => Object.values(selectedMap).map(toCitationRecord),
    [selectedMap]
  )

  // 引文预览。
  useEffect(() => {
    if (!selectedRecords.length) return
    const token = ++searchToken.current
    void (async () => {
      const result = await window.api.citationFormat({
        styleId,
        locale,
        markerMode,
        clusters: [{ items: selectedRecords }]
      })
      if (searchToken.current !== token) return
      const citation = result.citations[0]
      if (!citation) {
        setPreview({ text: '', superscript: false })
        return
      }
      const text = citation.markerText || citation.text
      setPreview({ text, superscript: Boolean(citation.markerSuperscript) })
    })()
  }, [selectedRecords, styleId, locale, markerMode])

  // 没有勾选文献时不显示上一次的预览。
  const previewText = selectedRecords.length ? preview.text : ''
  const previewSuperscript = selectedRecords.length ? preview.superscript : false

  const toggle = useCallback((record: CitationSnapshotRecord) => {
    setSelectedMap((prev) => {
      const next = { ...prev }
      if (next[record.id]) delete next[record.id]
      else next[record.id] = record
      return next
    })
  }, [])

  const submit = useCallback(async () => {
    if (!selectedRecords.length) {
      setError('请先勾选要引用的文献。')
      return
    }
    setBusy(true)
    setError('')
    try {
      await window.api.citationPickerSubmit({
        source: options.source,
        records: selectedRecords,
        text: previewText,
        superscript: previewSuperscript,
        styleId,
        locale
      })
      window.close()
    } catch (err) {
      setError(err instanceof Error ? err.message : '提交失败。')
    } finally {
      setBusy(false)
    }
  }, [selectedRecords, previewText, previewSuperscript, options.source, styleId, locale])

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        window.close()
        return
      }
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
        const target = event.target as HTMLElement | null
        if (target?.tagName === 'SELECT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'BUTTON') {
          return
        }
        event.preventDefault()
        if (!busy && selectedRecords.length) void submit()
      }
    },
    [busy, selectedRecords.length, submit]
  )

  return (
    <div className="citation-picker" onKeyDown={handleKeyDown}>
      <header className="citation-picker-head">
        <div className="citation-picker-brand">
          <span className="citation-picker-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15.5H6.5A2.5 2.5 0 0 0 4 21z" />
              <path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20" />
              <path d="M9 8h6M9 11.5h4" />
            </svg>
          </span>
          <div className="citation-picker-title">
            <strong>插入引用文献</strong>
            <span>CiteWeave · 任意文献（含无 PDF 题录）勾选后确定即可插入正文</span>
          </div>
        </div>
        <button
          className="citation-picker-close"
          type="button"
          title="关闭（Esc）"
          aria-label="关闭"
          onClick={() => window.close()}
        >
          ✕
        </button>
      </header>

      <div className="citation-picker-searchbox">
        <svg className="citation-picker-search-icon" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
          <circle cx="11" cy="11" r="6.5" />
          <path d="m16 16 4 4" />
        </svg>
        <input
          className="citation-search citation-picker-search"
          value={keyword}
          autoFocus
          placeholder="搜索作者、标题、年份、期刊或 DOI"
          onChange={(event) => setKeyword(event.target.value)}
        />
        {keyword && (
          <button
            className="citation-picker-search-clear"
            type="button"
            title="清空搜索"
            aria-label="清空搜索"
            onClick={() => setKeyword('')}
          >
            ✕
          </button>
        )}
      </div>

      <div className="citation-picker-summary">
        <span>
          {keyword ? `找到 ${results.length} 篇文献` : `文献库共 ${results.length} 篇`}
        </span>
        <span className={selectedRecords.length ? 'citation-picker-count is-active' : 'citation-picker-count'}>
          已选 {selectedRecords.length} 篇
        </span>
      </div>

      <div className="citation-picker-list">
        {results.length === 0 && (
          <div className="citation-picker-empty">
            <strong>{keyword ? '没有匹配的文献' : '文献库为空'}</strong>
            <span>{keyword ? '换个关键词试试，或清空搜索查看全部文献。' : '请先在 CiteWeave 中导入文献，再回到这里插入引用。'}</span>
          </div>
        )}
        {results.map((record) => {
          const active = Boolean(selectedMap[record.id])
          const meta = [record.authors.slice(0, 3).join('、'), record.year, record.venue]
            .filter(Boolean)
            .join(' · ')
          return (
            <label
              className={active ? 'citation-picker-item is-selected' : 'citation-picker-item'}
              key={record.id}
            >
              <input
                type="checkbox"
                checked={active}
                onChange={() => toggle(record)}
              />
              <span className="citation-picker-item-body">
                <span className="citation-picker-item-title">{record.title}</span>
                {meta && <span className="citation-picker-item-meta">{meta}</span>}
              </span>
            </label>
          )
        })}
      </div>

      <div className="citation-picker-options">
        <div className="citation-field citation-picker-style">
          <span>引用样式</span>
          <MenuSelect
            ariaLabel="引用样式"
            title="引用样式"
            value={styleId}
            menuMinWidth={260}
            options={styles.length === 0
              ? [{ value: styleId, label: '尚未安装样式' }]
              : styles.map((style) => ({
                  value: style.id,
                  label: `${style.title}（${FORMAT_LABELS[style.format] ?? style.format}${style.marker?.label ? ` · ${style.marker.label}` : ''}）`
                }))}
            onChange={setStyleId}
          />
        </div>
        <div className="citation-field citation-field-narrow">
          <span>语言</span>
          <MenuSelect
            ariaLabel="语言"
            title="引文语言"
            value={locale}
            options={[
              { value: 'zh-CN', label: '中文' },
              { value: 'en-US', label: '英文' }
            ]}
            onChange={setLocale}
          />
        </div>
        <div className="citation-field citation-field-marker" title="正文角标样式：默认跟随所选期刊样式（上标 / 方括号 / 圆括号）">
          <span>角标</span>
          <MenuSelect
            ariaLabel="角标样式"
            title="角标样式"
            value={markerMode}
            options={MARKER_MODE_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
            onChange={(next) => setMarkerMode(next as CitationMarkerMode)}
          />
        </div>
      </div>

      <footer className="citation-picker-footer">
        <div className="citation-picker-preview">
          <span className="citation-picker-preview-label">
            引文预览
            {previewText && (
              <em className={previewSuperscript ? 'citation-picker-preview-tag is-sup' : 'citation-picker-preview-tag'}>
                {previewSuperscript ? '上标' : '基线'}
              </em>
            )}
          </span>
          <span className={previewText ? 'citation-picker-preview-text' : 'citation-picker-preview-text is-empty'}>
            {previewText ? (
              previewSuperscript ? (
                <sup>{previewText}</sup>
              ) : (
                previewText
              )
            ) : (
              '勾选文献后在此预览引文格式'
            )}
          </span>
        </div>
        {error && <div className="citation-picker-error">{error}</div>}
        <div className="citation-picker-actions">
          <button className="citation-picker-cancel" type="button" onClick={() => window.close()}>
            取消
          </button>
          <button
            className="citation-picker-confirm"
            type="button"
            disabled={busy || !selectedRecords.length}
            title={selectedRecords.length ? '确定插入（Enter）' : '请先勾选要引用的文献'}
            onClick={() => void submit()}
          >
            {busy ? '插入中…' : selectedRecords.length ? `确定插入（${selectedRecords.length}）` : '确定插入'}
          </button>
        </div>
      </footer>
    </div>
  )
}
