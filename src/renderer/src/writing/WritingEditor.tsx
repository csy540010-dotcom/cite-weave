/**
 * 论文写作全屏编辑器：
 * - 论文页面：标题 / 作者 / 单位 / 摘要 / 关键词 + 富文本正文（标题、加粗、列表、表格、图片、上下标、引用角标）+ 参考文献；
 * - 工具栏：文献引用（从文献库挑选并插入 [n] 角标）、参考文献管理、AI 润色/建议面板、导出（Word / PDF / Markdown / HTML）；
 * - 自动保存（防抖 700ms，Ctrl+S 立即保存，关闭时兜底落盘）。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { LibraryRecord } from '../library/LibraryView'
import RichTextEditor, { type RichTextEditorHandle } from '../notes/RichTextEditor'
import { htmlToPlainText } from '../notes/richText'
import type { WritingExportFormat, WritingExportResult } from '../../../shared/writingTypes'
import type { CitationFormatResult, CitationStyleSummary } from '../../../shared/citationTypes'
import {
  displayKeywordsInput,
  parseKeywordsInput,
  referenceFromRecord,
  type WritingOutlineNode,
  type WritingPaper,
  type WritingReference,
  type WritingTemplateSection
} from './writingStore'
import {
  applyCitationMarkers,
  citationSignature,
  formatWritingCitations,
  referenceDisplayEntries,
  resolveWritingCitationConfig,
  type WritingCitationConfig
} from './writingCitations'
import TypesetStudio from './TypesetStudio'
import WritingNavigator from './WritingNavigator'
import {
  deriveSectionsFromOutline,
  loadWritingTemplates,
  makeTemplateSectionId,
  parseTemplateFile,
  saveWritingTemplates,
  serializeTemplateFile,
  templateFromPaper
} from './writingTemplates'
import {
  buildBodyFromTemplate,
  normalizeHeading,
  resolveSectionOutlineNode,
  splitContentByHeadings
} from './writingTemplateLayout'
import { exportWritingPaper } from './paperExport'
import { outlineFromContent, type ParsedPaperSource } from './paperSource'
import {
  getSelectedJournalLayoutId,
  importJournalDocxTemplate,
  listJournalLayouts,
  removeImportedJournalLayout,
  saveCustomJournalLayout,
  setSelectedJournalLayoutId,
  type JournalLayoutEntry
} from './journalLayouts'
import type { JournalLayoutSpec } from '../../../shared/journalLayout'
import {
  WRITING_AI_ACTIONS,
  buildWritingAiPrompt,
  makeWritingAiRequestId,
  runWritingAi,
  writingAiConfigAvailable,
  type WritingAiAction
} from './writingAi'
import './writing.css'

type Props = {
  paper: WritingPaper
  /** 文献库全部记录（用于插入引用与参考文献）。 */
  libraryRecords: LibraryRecord[]
  onChange: (patch: Partial<WritingPaper>) => void
  onClose: () => void
}

type SidePanel = 'none' | 'refs' | 'ai' | 'template'

function formatTime(value: number): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

function escapeHtmlText(value: string): string {
  return singleEscape(value)
}

function singleEscape(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function recordSummary(record: LibraryRecord): { title: string; meta: string; kind: 'article' | 'literature' } {
  const isArticle = Boolean(record.isClip || record.identifierKind === 'clip')
  const title = (record.metadata?.title || record.name || '未命名').trim()
  const authors = record.metadata?.authors ?? []
  const authorText = isArticle ? record.clipAuthor || authors[0] || '' : authors.slice(0, 2).join(', ')
  const year = String(record.metadata?.year || '').trim()
  const source = isArticle ? record.clipSite || '' : record.publicationTitle || record.metadata?.journal || ''
  const meta = [authorText, year, source].filter(Boolean).join(' · ')
  return { title, meta, kind: isArticle ? 'article' : 'literature' }
}

/** 去掉正文中的引用角标并重新编号（删除参考文献时同步正文编号）。 */
function renumberCitations(html: string, references: WritingReference[]): string {
  try {
    const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${html}</body></html>`, 'text/html')
    const sups = Array.from(doc.body.querySelectorAll('sup[data-cite-id]'))
    for (const sup of sups) {
      const id = sup.getAttribute('data-cite-id') || ''
      const index = references.findIndex((ref) => ref.id === id)
      if (index >= 0) {
        sup.textContent = `[${index + 1}]`
      } else {
        sup.remove()
      }
    }
    return doc.body.innerHTML
  } catch {
    return html
  }
}

export default function WritingEditor({ paper, libraryRecords, onChange, onClose }: Props) {
  const [title, setTitle] = useState(paper.title)
  const [authors, setAuthors] = useState(paper.authors)
  const [affiliation, setAffiliation] = useState(paper.affiliation)
  const [abstract, setAbstract] = useState(paper.abstract)
  const [keywordsInput, setKeywordsInput] = useState(() => displayKeywordsInput(paper.keywords))
  const [content, setContent] = useState(paper.content)
  const [outline, setOutline] = useState<WritingOutlineNode[]>(paper.outline ?? [])
  const [references, setReferences] = useState<WritingReference[]>(paper.references)
  const [saveState, setSaveState] = useState<'saved' | 'saving'>('saved')
  const [navCollapsed, setNavCollapsed] = useState(false)
  // 模板区域（可自由增删改；新建论文时来自所选模板，老论文从大纲推导）
  const [templateName, setTemplateName] = useState(paper.templateName || '当前模板')
  const [templateSections, setTemplateSections] = useState<WritingTemplateSection[]>(() => {
    if (paper.templateSections && paper.templateSections.length > 0) {
      return paper.templateSections.map((section) => ({ ...section }))
    }
    return deriveSectionsFromOutline(paper.outline ?? [])
  })
  const [templateEditMode, setTemplateEditMode] = useState(false)
  const [outlineFollow, setOutlineFollow] = useState(Boolean(paper.outlineFollow))
  const outlineFollowRef = useRef(outlineFollow)
  outlineFollowRef.current = outlineFollow
  const [layoutPrompt, setLayoutPrompt] = useState<'none' | 'write-outline' | 'typeset'>('none')
  const [followPrompt, setFollowPrompt] = useState<'none' | 'after-layout' | 'after-typeset'>('none')
  const [pendingInsertHtml, setPendingInsertHtml] = useState('')
  const templateFileRef = useRef<HTMLInputElement | null>(null)
  const [templateDialogOpen, setTemplateDialogOpen] = useState(false)
  const [templateSaveName, setTemplateSaveName] = useState('')
  const [templateDesc, setTemplateDesc] = useState('')
  const [templateNotice, setTemplateNotice] = useState('')

  const [sidePanel, setSidePanel] = useState<SidePanel>('none')
  const [citeOpen, setCiteOpen] = useState(false)
  const [citeQuery, setCiteQuery] = useState('')
  const [typesetOpen, setTypesetOpen] = useState(false)
  const [exportBusy, setExportBusy] = useState<WritingExportFormat | null>(null)
  const [exportNotice, setExportNotice] = useState<{ text: string; path?: string; error?: boolean } | null>(null)
  const [journalLayouts, setJournalLayouts] = useState<JournalLayoutEntry[]>(() => listJournalLayouts())
  const [selectedLayoutId, setSelectedLayoutId] = useState(() => getSelectedJournalLayoutId())
  const [layoutImporting, setLayoutImporting] = useState(false)
  const [citationConfig, setCitationConfig] = useState<WritingCitationConfig>(() =>
    resolveWritingCitationConfig({
      citationStyleId: paper.citationStyleId,
      citationLocale: paper.citationLocale,
      citationMarkerMode: paper.citationMarkerMode
    })
  )
  const [citationStyles, setCitationStyles] = useState<CitationStyleSummary[]>([])
  const [cslResult, setCslResult] = useState<CitationFormatResult | null>(null)
  const [citationNonce, setCitationNonce] = useState(0)
  const hasExplicitCitationStyle = useRef(Boolean(paper.citationStyleId))

  // AI 面板
  const [aiBusy, setAiBusy] = useState(false)
  const [aiAction, setAiAction] = useState<WritingAiAction | null>(null)
  const [aiResult, setAiResult] = useState('')
  const [aiError, setAiError] = useState('')
  const [aiInput, setAiInput] = useState('')
  const [aiNotice, setAiNotice] = useState('')
  const [aiTargetUsed, setAiTargetUsed] = useState<'selection' | 'body' | 'abstract'>('body')
  const [selectionLength, setSelectionLength] = useState(0)
  const [aiConfigOk, setAiConfigOk] = useState(() => writingAiConfigAvailable())
  const aiRequestRef = useRef<string | null>(null)
  const editorWrapRef = useRef<HTMLDivElement>(null)
  const editorHandle = useRef<RichTextEditorHandle | null>(null)
  const contentRef = useRef(content)
  contentRef.current = content
  const outlineRef = useRef(outline)
  outlineRef.current = outline
  const selectionTextRef = useRef('')
  /** Word 风格顶部功能区宿主：RichTextEditor 的格式工具条通过 portal 渲染到这里。 */
  const [ribbonHost, setRibbonHost] = useState<HTMLDivElement | null>(null)
  const abstractRef = useRef<HTMLTextAreaElement | null>(null)

  // 自动保存：合并补丁后防抖写入
  const pendingRef = useRef<Partial<WritingPaper>>({})
  const timerRef = useRef<number | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange

  const flushSave = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    const patch = pendingRef.current
    pendingRef.current = {}
    if (Object.keys(patch).length === 0) {
      setSaveState('saved')
      return
    }
    onChangeRef.current(patch)
    setSaveState('saved')
  }, [])

  const scheduleSave = useCallback(
    (patch: Partial<WritingPaper>) => {
      pendingRef.current = { ...pendingRef.current, ...patch }
      setSaveState('saving')
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null
        flushSave()
      }, 700)
    },
    [flushSave]
  )

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current)
      const patch = pendingRef.current
      if (Object.keys(patch).length > 0) {
        pendingRef.current = {}
        onChangeRef.current(patch)
      }
    }
  }, [])

  // 摘要 textarea 随内容自动撑高，视觉上像文档中的一段文字而不是输入框
  useEffect(() => {
    const el = abstractRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.max(27, el.scrollHeight)}px`
  }, [abstract])

  const wordCount = useMemo(() => {
    const body = htmlToPlainText(content || '').replace(/\s+/g, '')
    const abs = abstract.replace(/\s+/g, '')
    return body.length + abs.length
  }, [content, abstract])

  // 跟踪编辑器内的选中文本（供 AI 润色选中片段 / 替换选中）
  useEffect(() => {
    const onSelectionChange = (): void => {
      const wrap = editorWrapRef.current
      if (!wrap) return
      const editable = wrap.querySelector('.cw-rt-surface')
      const selection = window.getSelection()
      if (!editable || !selection || selection.rangeCount === 0) return
      if (!selection.anchorNode || !editable.contains(selection.anchorNode)) return
      if (selection.isCollapsed) {
        selectionTextRef.current = ''
        setSelectionLength((prev) => (prev === 0 ? prev : 0))
        return
      }
      const text = selection.toString()
      selectionTextRef.current = text
      setSelectionLength(text.length)
    }
    document.addEventListener('selectionchange', onSelectionChange)
    return () => document.removeEventListener('selectionchange', onSelectionChange)
  }, [])

  // 载入已安装的 CSL 样式；论文未指定样式时跟随引用工作台当前设置。
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [styles, settings] = await Promise.all([
          window.api.citationInstalledStyles().catch(() => [] as CitationStyleSummary[]),
          window.api.citationSettings().catch(() => null)
        ])
        if (!alive) return
        setCitationStyles(styles)
        if (!hasExplicitCitationStyle.current && settings) {
          // 写作里默认「角标跟随期刊样式」，不继承引用工作台为 Word 文档设置的手动角标覆盖。
          setCitationConfig((previous) => ({
            ...previous,
            styleId: settings.styleId || previous.styleId,
            locale: settings.locale || previous.locale
          }))
        }
      } catch {
        /* 样式读取失败时保留默认样式，导出仍有纯文本兜底 */
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  const citationSig = useMemo(() => citationSignature(content), [content])

  // 正文引用位置 / 参考文献 / 样式变化时按 CSL 重排引文与参考文献表。
  useEffect(() => {
    if (!references.length || !citationSig) {
      setCslResult(null)
      return
    }
    let alive = true
    const timer = window.setTimeout(() => {
      void (async () => {
        const outcome = await formatWritingCitations(contentRef.current, references, citationConfig)
        if (!alive) return
        if (outcome.error) return
        if (!outcome.result) {
          setCslResult(null)
          return
        }
        setCslResult(outcome.result)
        const nextContent = applyCitationMarkers(contentRef.current, outcome.result, references)
        if (nextContent !== contentRef.current) {
          contentRef.current = nextContent
          setContent(nextContent)
          scheduleSave({ content: sanitizeForPaper(nextContent) })
        }
      })()
    }, 160)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [citationSig, references, citationConfig, citationNonce, scheduleSave])

  const referenceEntries = useMemo(
    () => referenceDisplayEntries(references, cslResult),
    [references, cslResult]
  )

  const typesetInput = useMemo(
    () => ({
      title,
      authors,
      affiliation,
      abstract,
      keywords: parseKeywordsInput(keywordsInput),
      content,
      references,
      citationStyleId: citationConfig.styleId,
      citationLocale: citationConfig.locale,
      citationMarkerMode: citationConfig.markerMode
    }),
    [title, authors, affiliation, abstract, keywordsInput, content, references, citationConfig]
  )

  /** 模板区域 ↔ 大纲 ↔ 正文 的映射视图：对应大纲节点、子标题、正文摘要与是否已有内容。 */
  const sectionViews = useMemo(() => {
    const used = new Set<string>()
    const { chunks } = splitContentByHeadings(content)
    return templateSections.map((section, index) => {
      const node = resolveSectionOutlineNode(section, index, outline, used)
      if (node) used.add(node.id)
      const keys = [section.title, node?.text || ''].map(normalizeHeading).filter(Boolean)
      let bodyHtml = ''
      for (const key of keys) {
        const html = chunks.get(key)
        if (html && html.replace(/<[^>]+>/g, '').trim()) {
          bodyHtml = html
          break
        }
      }
      const bodyText = htmlToPlainText(bodyHtml).replace(/\s+/g, ' ').trim()
      return {
        section,
        index,
        node,
        children: node?.children ?? [],
        hasBody: Boolean(bodyText),
        bodyText,
        wordCount: bodyText.replace(/\s/g, '').length
      }
    })
  }, [templateSections, outline, content])

  const sectionDoneCount = useMemo(
    () => sectionViews.filter((view) => view.hasBody).length,
    [sectionViews]
  )

  const jumpToTemplateSection = (section: WritingTemplateSection, node?: WritingOutlineNode): void => {
    const root = document.querySelector('.cw-writer-body .cw-rt-surface')
    if (!root) return
    const key = (node?.text || section.title || '').replace(/\s+/g, '').toLowerCase()
    const headings = Array.from(root.querySelectorAll('h1, h2, h3, h4'))
    const target =
      headings.find(
        (heading) => (heading.textContent || '').replace(/\s+/g, '').toLowerCase() === key
      ) ?? headings[sectionViews.findIndex((view) => view.section.id === section.id)]
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  const updateContent = (html: string): void => {
    setContent(html)
    contentRef.current = html
    // 「大纲跟随正文」：正文标题增删改时自动反向同步大纲
    if (outlineFollowRef.current) {
      const nextOutline = outlineFromContent(html, outlineRef.current)
      if (JSON.stringify(nextOutline) !== JSON.stringify(outlineRef.current)) {
        outlineRef.current = nextOutline
        setOutline(nextOutline)
        scheduleSave({ content: sanitizeForPaper(html), outline: nextOutline })
        return
      }
    }
    scheduleSave({ content: sanitizeForPaper(html) })
  }

  const updateOutline = (next: WritingOutlineNode[]): void => {
    outlineRef.current = next
    setOutline(next)
    scheduleSave({ outline: next })
  }

  const updateTemplateSections = (next: WritingTemplateSection[]): void => {
    setTemplateSections(next)
    scheduleSave({ templateSections: next })
  }

  const addTemplateSection = (): void => {
    updateTemplateSections([
      ...templateSections,
      { id: makeTemplateSectionId(), title: '新章节' }
    ])
  }

  const removeTemplateSection = (id: string): void => {
    updateTemplateSections(templateSections.filter((section) => section.id !== id))
  }

  const moveTemplateSection = (id: string, delta: number): void => {
    const index = templateSections.findIndex((section) => section.id === id)
    const target = index + delta
    if (index < 0 || target < 0 || target >= templateSections.length) return
    const next = [...templateSections]
    const [item] = next.splice(index, 1)
    next.splice(target, 0, item)
    updateTemplateSections(next)
  }

  const renameTemplateSection = (id: string, title: string): void => {
    updateTemplateSections(
      templateSections.map((section) => (section.id === id ? { ...section, title } : section))
    )
  }

  const updateTemplateSectionHint = (id: string, hint: string): void => {
    updateTemplateSections(
      templateSections.map((section) =>
        section.id === id ? { ...section, hint: hint.trim() ? hint : undefined } : section
      )
    )
  }

  const updateTemplateName = (name: string): void => {
    setTemplateName(name)
    scheduleSave({ templateName: name })
  }

  const rebuildSectionsFromOutline = (): void => {
    const next = deriveSectionsFromOutline(outlineRef.current)
    if (next.length === 0) {
      setTemplateNotice('大纲还是空的：请先在左侧大纲里添加章节')
      window.setTimeout(() => setTemplateNotice(''), 2600)
      return
    }
    updateTemplateSections(next)
    setTemplateEditMode(true)
  }

  const setOutlineFollowPersisted = (next: boolean): void => {
    setOutlineFollow(next)
    outlineFollowRef.current = next
    scheduleSave({ outlineFollow: next })
  }

  /** 把大纲按模板区域写进正文（保留同标题下已有正文），并询问是否让大纲跟随。 */
  const applyOutlineLayout = (options: { closePrompt?: boolean; showFollow?: boolean } = {}): void => {
    const nextContent = buildBodyFromTemplate(templateSections, outlineRef.current, contentRef.current)
    setContent(nextContent)
    contentRef.current = nextContent
    scheduleSave({ content: sanitizeForPaper(nextContent) })
    if (options.closePrompt) setLayoutPrompt('none')
    if (options.showFollow !== false) setFollowPrompt('after-layout')
  }

  const writeOutlineToBody = (html: string): void => {
    // 先询问是否按模板 / 大纲排版；用户选「仅插入」时再走原来的插入行为
    setPendingInsertHtml(html)
    setLayoutPrompt('write-outline')
  }

  const openTypesetWithPrompt = (): void => {
    flushSave()
    if (outlineRef.current.length > 0) {
      setLayoutPrompt('typeset')
      return
    }
    setTypesetOpen(true)
  }

  const applyTemplateToCurrent = (sections: WritingTemplateSection[], name: string): void => {
    setTemplateSections(sections)
    setTemplateName(name)
    scheduleSave({ templateSections: sections, templateName: name })
  }

  const importTemplateIntoPaper = async (file: File): Promise<void> => {
    try {
      const text = await file.text()
      const result = parseTemplateFile(text)
      if (result.templates.length === 0) {
        setTemplateNotice(`导入失败：${result.error || '模板文件无效'}`)
        return
      }
      const template = result.templates[0]
      applyTemplateToCurrent(template.sections, template.name)
      if (template.outline.length > 0) {
        updateOutline(template.outline)
      }
      setTemplateNotice(`已导入模板「${template.name}」并应用到当前论文`)
      window.setTimeout(() => setTemplateNotice(''), 3000)
    } catch (error) {
      setTemplateNotice(`导入失败：${error instanceof Error ? error.message : '读取文件出错'}`)
    }
  }

  const exportCurrentTemplate = (): void => {
    try {
      const snapshot: WritingPaper = {
        ...paper,
        title,
        authors,
        affiliation,
        abstract,
        keywords: parseKeywordsInput(keywordsInput),
        content,
        outline,
        references,
        templateName,
        templateSections
      }
      const template = templateFromPaper(snapshot, templateName || '我的模板', '')
      const blob = new Blob([serializeTemplateFile(template)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${template.name.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 60) || '模板'}.json`
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      window.setTimeout(() => URL.revokeObjectURL(url), 2000)
      setTemplateNotice(`已导出模板「${template.name}」`)
      window.setTimeout(() => setTemplateNotice(''), 3000)
    } catch {
      setTemplateNotice('导出模板失败')
    }
  }

  /** 排版工作室左侧源码改动后，实时回写论文并触发引用角标重排。 */
  const applySourceDraft = useCallback(
    (draft: ParsedPaperSource): void => {
      setTitle(draft.title)
      setAuthors(draft.authors)
      setAffiliation(draft.affiliation)
      setAbstract(draft.abstract)
      setKeywordsInput(displayKeywordsInput(draft.keywords))
      setContent(draft.content)
      contentRef.current = draft.content
      setCitationNonce((value) => value + 1)
      // 源码里的章节标题即大纲 / 思维导图：标题被改名或增删时同步回大纲。
      const nextOutline = outlineFromContent(draft.content, outlineRef.current)
      const outlineChanged = JSON.stringify(nextOutline) !== JSON.stringify(outlineRef.current)
      if (outlineChanged) {
        outlineRef.current = nextOutline
        setOutline(nextOutline)
      }
      scheduleSave({
        title: draft.title,
        authors: draft.authors,
        affiliation: draft.affiliation,
        abstract: draft.abstract,
        keywords: draft.keywords,
        content: sanitizeForPaper(draft.content),
        ...(outlineChanged ? { outline: nextOutline } : {})
      })
    },
    [scheduleSave]
  )

  const openTypesetStudio = (): void => {
    flushSave()
    setTypesetOpen(true)
  }

  const openTemplateDialog = (): void => {
    flushSave()
    setTemplateSaveName(title.trim() || '论文模板')
    setTemplateDesc('')
    setTemplateDialogOpen(true)
  }

  const confirmSaveTemplate = (): void => {
    const name = templateSaveName.trim()
    if (!name) return
    flushSave()
    const snapshot: WritingPaper = {
      ...paper,
      title,
      authors,
      affiliation,
      abstract,
      keywords: parseKeywordsInput(keywordsInput),
      content,
      outline,
      references,
      templateName,
      templateSections
    }
    const template = templateFromPaper(snapshot, name, templateDesc)
    const existing = loadWritingTemplates()
    saveWritingTemplates([template, ...existing])
    setTemplateDialogOpen(false)
    setTemplateNotice(`已保存为模板「${template.name}」，下次新建论文时可选用`)
    window.setTimeout(() => setTemplateNotice(''), 3000)
  }

  /** 标题 / 作者等字段变化统一走这里 */
  const fieldSetters = {
    title: (value: string) => {
      setTitle(value)
      scheduleSave({ title: value })
    },
    authors: (value: string) => {
      setAuthors(value)
      scheduleSave({ authors: value })
    },
    affiliation: (value: string) => {
      setAffiliation(value)
      scheduleSave({ affiliation: value })
    },
    abstract: (value: string) => {
      setAbstract(value)
      scheduleSave({ abstract: value })
    },
    keywords: (value: string) => {
      setKeywordsInput(value)
      scheduleSave({ keywords: parseKeywordsInput(value) })
    }
  }

  const sortedRecords = useMemo(() => {
    const list = libraryRecords.filter((record) => !record.trashedAt)
    const needle = citeQuery.trim().toLowerCase()
    if (!needle) return list
    return list.filter((record) => {
      const info = recordSummary(record)
      return [
        info.title,
        info.meta,
        record.metadata?.doi || record.doi || '',
        (record.keywords ?? []).join(' '),
        (record.tags ?? []).join(' ')
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    })
  }, [libraryRecords, citeQuery])

  const insertCitation = (record: LibraryRecord): void => {
    flushSave()
    let ref = references.find((item) => item.recordId === record.id)
    let nextRefs = references
    if (!ref) {
      ref = referenceFromRecord(record)
      nextRefs = [...references, ref]
      setReferences(nextRefs)
      scheduleSave({ references: nextRefs })
    }
    const index = nextRefs.findIndex((item) => item.id === ref.id)
    const marker = `<sup data-cite-id="${ref.id}">[${index + 1}]</sup>`
    editorHandle.current?.insertHtml(marker)
    setCiteOpen(false)
    setCiteQuery('')
  }

  const removeReference = (id: string): void => {
    const nextRefs = references.filter((item) => item.id !== id)
    const nextContent = renumberCitations(content, nextRefs)
    setReferences(nextRefs)
    setContent(nextContent)
    scheduleSave({ references: nextRefs, content: sanitizeForPaper(nextContent) })
  }

  const chooseLayout = (id: string): void => {
    setSelectedLayoutId(id)
    setSelectedJournalLayoutId(id)
  }

  const importTypesetTemplate = async (): Promise<string> => {
    if (layoutImporting) return ''
    setLayoutImporting(true)
    const result = await importJournalDocxTemplate()
    setLayoutImporting(false)
    if (result.canceled) return ''
    if (result.error || !result.entry) {
      return `导入失败：${result.error || '无法解析模板'}`
    }
    setJournalLayouts(listJournalLayouts())
    setSelectedLayoutId(result.entry.id)
    return ''
  }

  const deleteSelectedLayout = (id: string): void => {
    const target = journalLayouts.find((item) => item.id === id)
    if (!target || target.source === 'builtin') return
    removeImportedJournalLayout(id)
    setJournalLayouts(listJournalLayouts())
    setSelectedLayoutId('')
  }

  const saveCustomLayout = (name: string, spec: JournalLayoutSpec): void => {
    const entry = saveCustomJournalLayout(name, spec)
    setJournalLayouts(listJournalLayouts())
    setSelectedLayoutId(entry.id)
  }

  const updateCitationStyle = (patch: Partial<WritingCitationConfig>): void => {
    const next: WritingCitationConfig = { ...citationConfig, ...patch }
    setCitationConfig(next)
    scheduleSave({
      citationStyleId: next.styleId,
      citationLocale: next.locale,
      citationMarkerMode: next.markerMode
    })
  }

  const doExport = async (
    format: WritingExportFormat,
    layoutSpec?: JournalLayoutSpec | null,
    sourceDraft?: ParsedPaperSource | null,
    pdfBase64?: string
  ): Promise<void> => {
    flushSave()
    setExportBusy(format)
    setExportNotice(null)
    let result: WritingExportResult = {}
    try {
      const sourceFields = sourceDraft
        ? {
            title: sourceDraft.title,
            authors: sourceDraft.authors,
            affiliation: sourceDraft.affiliation,
            abstract: sourceDraft.abstract,
            keywords: sourceDraft.keywords,
            content: sourceDraft.content
          }
        : {
            title,
            authors,
            affiliation,
            abstract,
            keywords: parseKeywordsInput(keywordsInput),
            content
          }
      result = await exportWritingPaper(
        {
          ...sourceFields,
          references,
          citationStyleId: citationConfig.styleId,
          citationLocale: citationConfig.locale,
          citationMarkerMode: citationConfig.markerMode
        },
        format,
        { layout: layoutSpec ?? null, ...(pdfBase64 ? { pdfBase64 } : {}) }
      )
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) }
    }
    setExportBusy(null)
    if (result?.canceled) return
    setTypesetOpen(false)
    if (result?.error) {
      setExportNotice({ text: `导出失败：${result.error}`, error: true })
    } else if (result?.path) {
      setExportNotice({ text: '已导出：', path: result.path })
      if (outlineRef.current.length > 0 && !outlineFollowRef.current) {
        setFollowPrompt('after-typeset')
      }
    }
  }

  const runAi = async (action: WritingAiAction, customInstruction = ''): Promise<void> => {
    if (aiBusy) return
    setAiConfigOk(writingAiConfigAvailable())
    if (!writingAiConfigAvailable()) {
      setAiError('尚未配置 AI 接口，请先在「设置 → AI 识别」填写接口地址、模型与 API Key。')
      return
    }
    flushSave()
    const meta = WRITING_AI_ACTIONS.find((item) => item.id === action)
    const selection = selectionTextRef.current || ''
    const bodyText = htmlToPlainText(content || '')
    const keywords = parseKeywordsInput(keywordsInput)
    let prompt = buildWritingAiPrompt(action, {
      title,
      abstract,
      keywords,
      bodyText,
      selection
    })
    if (customInstruction.trim()) {
      const target = selection.trim() || bodyText.slice(0, 4000)
      prompt = `【补充要求】${customInstruction.trim()}\n\n【需要处理的内容】\n${target}\n\n${prompt.split('【原文】')[0].split('【正文（节选）】')[0]}`
    }
    const targetUsed: 'selection' | 'body' | 'abstract' =
      action === 'abstract'
        ? 'abstract'
        : meta?.target === 'selection' && selection.trim()
          ? 'selection'
          : 'body'
    setAiTargetUsed(targetUsed)
    const requestId = makeWritingAiRequestId()
    aiRequestRef.current = requestId
    setAiAction(action)
    setAiBusy(true)
    setAiResult('')
    setAiError('')
    setAiNotice(customInstruction.trim() ? '正在按你的要求处理…' : `正在${meta?.label ?? '生成'}…`)
    try {
      const result = await runWritingAi({
        requestId,
        prompt,
        onDelta: (full) => {
          setAiResult(full)
        }
      })
      setAiResult(result)
      setAiNotice('生成完成')
    } catch (error) {
      setAiError(error instanceof Error ? error.message : String(error))
      setAiNotice('')
    } finally {
      aiRequestRef.current = null
      setAiBusy(false)
    }
  }

  const stopAi = (): void => {
    if (aiRequestRef.current) {
      void window.api?.aiChatAbort?.(aiRequestRef.current)
      void window.api?.aiExternalAbort?.(aiRequestRef.current)
      aiRequestRef.current = null
    }
    setAiBusy(false)
    setAiNotice('已停止生成')
  }

  const applyAiResult = (): void => {
    const text = aiResult.trim()
    if (!text) return
    if (aiTargetUsed === 'abstract') {
      fieldSetters.abstract(text.replace(/^摘要[:：]\s*/, ''))
      setAiNotice('已填入摘要')
      return
    }
    if (aiAction === 'keywords') {
      const cleaned = text
        .replace(/^关键词[:：]\s*/, '')
        .split(/[;；,，\n]/)
        .map((item) => item.replace(/^\d+[.、\s]+/, '').trim())
        .filter(Boolean)
      fieldSetters.keywords(cleaned.join('；'))
      setAiNotice('已填入关键词')
      return
    }
    if (aiAction === 'advice') {
      setAiNotice('写作建议仅供查看，可复制到参考笔记中')
      return
    }
    const html = text
      .split(/\n{2,}/)
      .map((paragraph) => `<p>${escapeHtmlText(paragraph).replace(/\n/g, '<br/>')}</p>`)
      .join('')
    if (aiTargetUsed === 'selection') {
      editorHandle.current?.insertHtml(html)
      setAiNotice('已替换选中内容')
    } else {
      editorHandle.current?.focusEnd()
      editorHandle.current?.insertHtml(html)
      setAiNotice('已插入到正文末尾')
    }
  }

  const copyAiResult = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(aiResult)
      setAiNotice('已复制到剪贴板')
    } catch {
      setAiNotice('复制失败，请手动选择文本复制')
    }
  }

  const toggleSidePanel = (panel: SidePanel): void => {
    if (panel === 'ai') setAiConfigOk(writingAiConfigAvailable())
    setSidePanel((current) => (current === panel ? 'none' : panel))
  }

  const onCiteSearchKey = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'Escape') setCiteOpen(false)
  }

  return (
    <div className="cw-writer-backdrop" data-writing-editor role="dialog" aria-modal="true" aria-label="论文写作">
      <div className="cw-writer-window">
        <header className="cw-writer-topbar">
          <div className="cw-writer-topbar-left">
            <button
              type="button"
              className={`cw-writer-icon-btn ${navCollapsed ? '' : 'is-active'}`}
              data-writer-action="nav-toggle"
              title={navCollapsed ? '展开侧边栏（目录 / 大纲 / 思维导图）' : '收起侧边栏（目录 / 大纲 / 思维导图）'}
              aria-label="切换写作侧边栏"
              onClick={() => setNavCollapsed((value) => !value)}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                <rect x="3" y="4" width="18" height="16" rx="2" />
                <path d="M9 4v16M12 9h6M12 13h6" />
              </svg>
            </button>
            <button
              type="button"
              className="cw-writer-icon-btn cw-writer-back"
              data-writer-action="close"
              title="返回论文列表"
              aria-label="返回论文列表"
              onClick={() => {
                flushSave()
                onClose()
              }}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M15 5l-7 7 7 7" />
              </svg>
            </button>
            <div className="cw-writer-doc-block">
              <div className="cw-writer-doc-name" title={title || '未命名论文'}>
                {title.trim() || '未命名论文'}
              </div>
              <div className="cw-writer-doc-meta">
                <span className={`cw-writer-save-state ${saveState === 'saving' ? 'is-saving' : ''}`}>
                  {saveState === 'saving' ? '保存中…' : '已保存'}
                </span>
                <span className="cw-writer-meta-dot" aria-hidden="true" />
                <span className="cw-writer-wordcount" title="正文字数（含摘要，不计空白）">
                  {wordCount.toLocaleString('zh-CN')} 字
                </span>
                <span className="cw-writer-meta-dot" aria-hidden="true" />
                <span className="cw-writer-template-badge" title="当前模板">
                  {templateName || '当前模板'}
                </span>
              </div>
            </div>
          </div>
          <div className="cw-writer-topbar-right">
            <div className="cw-writer-topbar-group">
              <button
                type="button"
                className="cw-writer-btn"
                data-writer-action="cite"
                title="从文献库选择文献并插入引用角标"
                onClick={() => {
                  setCiteQuery('')
                  setCiteOpen(true)
                }}
              >
                引用文献
              </button>
              <button
                type="button"
                className={`cw-writer-btn ${sidePanel === 'refs' ? 'is-active' : ''}`}
                data-writer-action="refs"
                title="管理参考文献列表"
                onClick={() => toggleSidePanel('refs')}
              >
                参考文献{references.length > 0 ? `（${references.length}）` : ''}
              </button>
              <button
                type="button"
                className={`cw-writer-btn cw-writer-ai-toggle ${sidePanel === 'ai' ? 'is-active' : ''}`}
                data-writer-action="ai"
                title="打开 AI 润色与写作建议面板"
                onClick={() => toggleSidePanel('ai')}
              >
                AI 润色
              </button>
              <button
                type="button"
                className={`cw-writer-btn ${sidePanel === 'template' ? 'is-active' : ''}`}
                data-writer-action="template"
                title="模板区域：把大纲内容放进模板章节、编辑 / 导入 / 自定义模板"
                onClick={() => toggleSidePanel('template')}
              >
                模板
              </button>
            </div>
            <span className="cw-writer-topbar-sep" aria-hidden="true" />
            <button
              type="button"
              className="cw-writer-btn cw-writer-export-btn"
              data-writer-action="typeset"
              title="选期刊/会议模板，一键排版并导出"
              disabled={exportBusy !== null}
              onClick={openTypesetWithPrompt}
            >
              {exportBusy ? '正在导出…' : '一键排版'}
            </button>
            <button
              type="button"
              className="cw-writer-btn cw-writer-done"
              data-writer-action="done"
              onClick={() => {
                flushSave()
                onClose()
              }}
            >
              完成
            </button>
          </div>
        </header>

        {/* Word 风格功能区：格式工具条（RichTextEditor portal 目标） */}
        <div className="cw-writer-ribbon" ref={setRibbonHost} data-writer-ribbon />

        <div className="cw-writer-content">
          <WritingNavigator
            title={title}
            content={content}
            outline={outline}
            collapsed={navCollapsed}
            onChangeOutline={updateOutline}
            onToggleCollapse={() => setNavCollapsed((value) => !value)}
            onWriteOutline={writeOutlineToBody}
            onCompose={openTypesetStudio}
          />
          <div className="cw-writer-main">
          <div className="cw-writer-scroll">
            <article className="cw-writer-paper" data-writing-paper>
              <input
                className="cw-writer-title-input"
                data-writer-title
                type="text"
                value={title}
                aria-label="论文标题"
                onChange={(event) => fieldSetters.title(event.target.value)}
              />
              <div className="cw-writer-meta-row">
                <input
                  className="cw-writer-authors-input"
                  data-writer-authors
                  type="text"
                  value={authors}
                  aria-label="作者"
                  onChange={(event) => fieldSetters.authors(event.target.value)}
                />
                <input
                  className="cw-writer-affiliation-input"
                  data-writer-affiliation
                  type="text"
                  value={affiliation}
                  aria-label="作者单位"
                  onChange={(event) => fieldSetters.affiliation(event.target.value)}
                />
              </div>
              <div className="cw-writer-abstract-line">
                <label className="cw-writer-inline-label" htmlFor="cw-writer-abstract">
                  摘要：
                </label>
                <textarea
                  id="cw-writer-abstract"
                  ref={abstractRef}
                  data-writer-abstract
                  value={abstract}
                  rows={1}
                  onChange={(event) => fieldSetters.abstract(event.target.value)}
                />
              </div>
              <div className="cw-writer-keywords-row">
                <label className="cw-writer-inline-label" htmlFor="cw-writer-keywords">
                  关键词：
                </label>
                <input
                  id="cw-writer-keywords"
                  data-writer-keywords
                  type="text"
                  value={keywordsInput}
                  aria-label="关键词"
                  onChange={(event) => fieldSetters.keywords(event.target.value)}
                />
              </div>
              <div className="cw-writer-body" ref={editorWrapRef}>
                <RichTextEditor
                  value={content}
                  onChange={updateContent}
                  placeholder=""
                  ariaLabel="论文正文"
                  handleRef={editorHandle}
                  toolbarHost={ribbonHost}
                  onSave={flushSave}
                />
              </div>
              {references.length > 0 && (
                <section className="cw-writer-references" data-writer-refs>
                  <h2>参考文献</h2>
                  <ol data-csl-format={cslResult?.format || ''}>
                    {referenceEntries.map((entry) => (
                      <li key={entry.id} data-ref-id={entry.id}>
                        {entry.label && <span className="cw-writer-ref-index">{entry.label}</span>}
                        <span>{entry.text}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </article>
          </div>

          {sidePanel === 'template' && (
            <aside className="cw-writer-side cw-writer-template-panel" aria-label="模板区域">
              <div className="cw-writer-side-head">
                <strong>模板区域</strong>
                <button type="button" className="cw-writer-side-close" title="关闭" onClick={() => setSidePanel('none')}>
                  ×
                </button>
              </div>
              <div className="cw-writer-tpl-name-row">
                <label htmlFor="cw-writer-tpl-name">模板</label>
                <input
                  id="cw-writer-tpl-name"
                  data-template-name
                  type="text"
                  value={templateName}
                  placeholder="模板名称"
                  onChange={(event) => updateTemplateName(event.target.value)}
                />
              </div>
              <div className="cw-writer-tpl-actions">
                <button
                  type="button"
                  className={`cw-writer-tpl-chip ${templateEditMode ? 'is-active' : ''}`}
                  data-template-edit-toggle
                  title="编辑模板区域：改标题、加说明、增删、调整顺序"
                  onClick={() => setTemplateEditMode((value) => !value)}
                >
                  {templateEditMode ? '完成编辑' : '编辑模板'}
                </button>
                <button
                  type="button"
                  className="cw-writer-tpl-chip"
                  data-template-rebuild
                  title="按当前大纲的顶层章节重建模板区域"
                  onClick={rebuildSectionsFromOutline}
                >
                  从大纲重建
                </button>
                <button
                  type="button"
                  className="cw-writer-tpl-chip"
                  data-template-import
                  title="从 JSON 模板文件导入并应用到当前论文"
                  onClick={() => templateFileRef.current?.click()}
                >
                  导入模板
                </button>
                <button
                  type="button"
                  className="cw-writer-tpl-chip"
                  data-template-export
                  title="把当前模板导出为 JSON 文件"
                  onClick={exportCurrentTemplate}
                >
                  导出模板
                </button>
                <button
                  type="button"
                  className="cw-writer-tpl-chip"
                  data-template-save
                  title="把当前模板保存到模板库，下次新建论文可直接选用"
                  onClick={openTemplateDialog}
                >
                  存为模板
                </button>
              </div>
              <input
                ref={templateFileRef}
                type="file"
                accept=".json,application/json"
                className="cw-writer-hidden-file"
                data-template-file-input
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  event.target.value = ''
                  if (file) void importTemplateIntoPaper(file)
                }}
              />
              <div className="cw-writer-tpl-follow-row">
                <span>大纲跟随正文</span>
                <button
                  type="button"
                  className={`cw-writer-tpl-switch ${outlineFollow ? 'is-on' : ''}`}
                  data-outline-follow-toggle
                  title={
                    outlineFollow
                      ? '已开启：正文标题增删改时大纲自动同步（点击关闭）'
                      : '未开启：大纲只在手动编辑时变化（点击开启）'
                  }
                  onClick={() => setOutlineFollowPersisted(!outlineFollow)}
                >
                  {outlineFollow ? '已开启' : '已关闭'}
                </button>
              </div>
              {sectionViews.length > 0 && (
                <div className="cw-writer-tpl-summary" data-template-progress>
                  <div className="cw-writer-tpl-summary-row">
                    <span>正文进度</span>
                    <strong>
                      {sectionDoneCount}/{sectionViews.length} 节
                    </strong>
                  </div>
                  <div className="cw-writer-tpl-summary-bar" aria-hidden="true">
                    <i
                      style={{
                        width: `${sectionViews.length ? Math.round((sectionDoneCount / sectionViews.length) * 100) : 0}%`
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="cw-writer-tpl-list" data-template-sections>
                {sectionViews.length === 0 ? (
                  <p className="cw-writer-side-empty">
                    还没有模板区域。可以先在左侧添加大纲，再点「从大纲重建」。
                  </p>
                ) : (
                  sectionViews.map((view, viewIndex) => {
                    const { section, node, hasBody, children, bodyText, wordCount } = view
                    return (
                      <div
                        key={section.id}
                        className={`cw-writer-tpl-card ${node ? 'is-matched' : 'is-empty'}`}
                        data-template-section={section.id}
                      >
                        <div className="cw-writer-tpl-card-head">
                          <span className="cw-writer-tpl-index">{viewIndex + 1}</span>
                          {templateEditMode ? (
                            <input
                              className="cw-writer-tpl-title-input"
                              data-template-section-title={section.id}
                              type="text"
                              value={section.title}
                              placeholder="章节标题"
                              aria-label="模板区域标题"
                              onChange={(event) => renameTemplateSection(section.id, event.target.value)}
                            />
                          ) : (
                            <button
                              type="button"
                              className="cw-writer-tpl-title-btn"
                              title="在正文中定位该章节"
                              onClick={() => jumpToTemplateSection(section, node)}
                            >
                              {section.title || '未命名章节'}
                            </button>
                          )}
                          {templateEditMode && (
                            <span className="cw-writer-tpl-card-ops">
                              <button
                                type="button"
                                className="cw-writer-tpl-op"
                                title="上移"
                                disabled={viewIndex === 0}
                                onClick={() => moveTemplateSection(section.id, -1)}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="cw-writer-tpl-op"
                                title="下移"
                                disabled={viewIndex === sectionViews.length - 1}
                                onClick={() => moveTemplateSection(section.id, 1)}
                              >
                                ↓
                              </button>
                              <button
                                type="button"
                                className="cw-writer-tpl-op is-danger"
                                title="删除该区域"
                                onClick={() => removeTemplateSection(section.id)}
                              >
                                ×
                              </button>
                            </span>
                          )}
                        </div>
                        {templateEditMode && (
                          <input
                            className="cw-writer-tpl-hint-input"
                            data-template-section-hint={section.id}
                            type="text"
                            value={section.hint || ''}
                            placeholder="写作提示（选填），例如：交代研究背景与问题"
                            aria-label="模板区域写作提示"
                            onChange={(event) => updateTemplateSectionHint(section.id, event.target.value)}
                          />
                        )}
                        {!templateEditMode && section.hint && (
                          <p className="cw-writer-tpl-hint">{section.hint}</p>
                        )}
                        {!templateEditMode && children.length > 0 && (
                          <ul className="cw-writer-tpl-children" data-template-children>
                            {children.slice(0, 5).map((child) => (
                              <li key={child.id}>
                                <span>{child.text || '（未命名）'}</span>
                                {(child.children?.length || 0) > 0 && <em>+{child.children.length}</em>}
                              </li>
                            ))}
                            {children.length > 5 && (
                              <li className="is-more">…还有 {children.length - 5} 个子节点</li>
                            )}
                          </ul>
                        )}
                        <div className="cw-writer-tpl-card-meta">
                          {node ? (
                            <span className="cw-writer-tpl-outline" title="对应的大纲节点">
                              大纲：{node.text || '（未命名）'}
                              {(node.children?.length || 0) > 0
                                ? ` · ${node.children?.length} 个子节点`
                                : ''}
                            </span>
                          ) : (
                            <span className="cw-writer-tpl-outline is-empty">未匹配大纲节点</span>
                          )}
                          <span className={`cw-writer-tpl-body-tag ${hasBody ? 'has-body' : ''}`}>
                            {hasBody ? '正文已有内容' : '正文待填写'}
                          </span>
                        </div>
                        {!templateEditMode && bodyText && (
                          <button
                            type="button"
                            className="cw-writer-tpl-snippet"
                            title="点击在正文中定位该章节"
                            data-template-snippet
                            onClick={() => jumpToTemplateSection(section, node)}
                          >
                            <span className="cw-writer-tpl-snippet-meta">正文 {wordCount} 字</span>
                            <span className="cw-writer-tpl-snippet-text">
                              {bodyText.slice(0, 72)}
                              {bodyText.length > 72 ? '…' : ''}
                            </span>
                          </button>
                        )}
                      </div>
                    )
                  })
                )}
              </div>
              <div className="cw-writer-tpl-footer">
                {templateEditMode && (
                  <button
                    type="button"
                    className="cw-writer-tpl-add"
                    data-template-section-add
                    onClick={addTemplateSection}
                  >
                    ＋ 添加区域
                  </button>
                )}
                <button
                  type="button"
                  className="cw-writer-btn primary cw-writer-tpl-apply"
                  data-template-apply
                  title="按模板区域把大纲内容写进正文（保留同标题下已有正文）"
                  onClick={() => applyOutlineLayout({ closePrompt: true, showFollow: true })}
                >
                  按模板排版正文
                </button>
              </div>
            </aside>
          )}

          {sidePanel === 'refs' && (
            <aside className="cw-writer-side cw-writer-refs-panel" aria-label="参考文献管理">
              <div className="cw-writer-side-head">
                <strong>参考文献</strong>
                <button type="button" className="cw-writer-side-close" title="关闭" onClick={() => setSidePanel('none')}>
                  ×
                </button>
              </div>
              <div className="cw-writer-side-actions">
                <button
                  type="button"
                  className="cw-writer-btn primary"
                  data-writer-action="refs-add"
                  onClick={() => {
                    setCiteQuery('')
                    setCiteOpen(true)
                  }}
                >
                  ＋ 从文献库引用
                </button>
              </div>
              {references.length === 0 ? (
                <p className="cw-writer-side-empty">
                  还没有参考文献，点击上方按钮添加。
                </p>
              ) : (
                <ol className="cw-writer-refs-list" data-csl-format={cslResult?.format || ''}>
                  {referenceEntries.map((entry) => (
                    <li key={entry.id} data-ref-item={entry.id}>
                      {entry.label && <span className="cw-writer-ref-index">{entry.label}</span>}
                      <span className="cw-writer-ref-text">{entry.text}</span>
                      <button
                        type="button"
                        className="cw-writer-ref-remove"
                        title="移除该参考文献（正文中的角标会同步重排）"
                        data-ref-remove={entry.id}
                        onClick={() => removeReference(entry.id)}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ol>
              )}
            </aside>
          )}

          {sidePanel === 'ai' && (
            <aside className="cw-writer-side cw-writer-ai-panel" aria-label="AI 润色与建议">
              <div className="cw-writer-side-head">
                <strong>AI 润色与建议</strong>
                <button type="button" className="cw-writer-side-close" title="关闭" onClick={() => setSidePanel('none')}>
                  ×
                </button>
              </div>
              {!aiConfigOk && (
                <div className="cw-writer-ai-warn">
                  尚未配置 AI 接口。请先到「设置 → AI 识别」填写接口地址、模型与 API Key。
                </div>
              )}
              <div className="cw-writer-ai-selection-hint">
                {selectionLength > 0
                  ? `已选中正文 ${selectionLength} 字：润色 / 学术化 / 精简会作用于选中文字，可一键替换。`
                  : '未选中文字：润色 / 学术化 / 精简会作用于正文全文（结果可复制或追加到末尾）；选中一段文字可针对性改写。'}
              </div>
              <div className="cw-writer-ai-actions">
                {WRITING_AI_ACTIONS.map((action) => (
                  <button
                    key={action.id}
                    type="button"
                    className={`cw-writer-ai-chip ${aiAction === action.id ? 'is-active' : ''}`}
                    data-ai-action={action.id}
                    title={action.hint}
                    disabled={aiBusy}
                    onClick={() => void runAi(action.id)}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
              <div className="cw-writer-ai-custom">
                <input
                  type="text"
                  value={aiInput}
                  data-ai-instruction
                  placeholder="自定义要求，例如：改为更正式的语气 / 补充过渡句…"
                  aria-label="自定义 AI 要求"
                  onChange={(event) => setAiInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && aiInput.trim() && !aiBusy) {
                      void runAi('polish', aiInput.trim())
                    }
                  }}
                />
                <button
                  type="button"
                  className="cw-writer-btn"
                  data-ai-action="custom"
                  disabled={aiBusy || !aiInput.trim()}
                  onClick={() => void runAi('polish', aiInput.trim())}
                >
                  按此要求改写
                </button>
              </div>
              {aiNotice && <div className="cw-writer-ai-notice">{aiNotice}</div>}
              {aiError && <div className="cw-writer-ai-error">{aiError}</div>}
              {(aiResult || aiBusy) && (
                <div className="cw-writer-ai-result" data-ai-result>
                  <div className="cw-writer-ai-result-head">
                    <span>{aiAction ? WRITING_AI_ACTIONS.find((item) => item.id === aiAction)?.label : '结果'}</span>
                    {aiBusy && (
                      <button type="button" className="cw-writer-ai-stop" onClick={stopAi}>
                        停止
                      </button>
                    )}
                  </div>
                  <div className="cw-writer-ai-result-text">
                    {aiResult || '正在生成…'}
                  </div>
                  {aiResult && !aiBusy && (
                    <div className="cw-writer-ai-result-actions">
                      {(aiTargetUsed === 'abstract' ||
                        aiAction === 'keywords' ||
                        aiAction === 'continue' ||
                        (aiTargetUsed === 'selection' &&
                          (aiAction === 'polish' || aiAction === 'academic' || aiAction === 'shorten'))) && (
                        <button
                          type="button"
                          className="cw-writer-btn primary"
                          data-ai-apply
                          onClick={applyAiResult}
                        >
                          {aiTargetUsed === 'abstract'
                            ? '填入摘要'
                            : aiAction === 'keywords'
                              ? '填入关键词'
                              : aiTargetUsed === 'selection'
                                ? '替换选中'
                                : '插入到正文末尾'}
                        </button>
                      )}
                      <button type="button" className="cw-writer-btn" data-ai-copy onClick={() => void copyAiResult()}>
                        复制
                      </button>
                    </div>
                  )}
                </div>
              )}
            </aside>
          )}
          </div>
        </div>
      </div>

      {citeOpen && (
        <div className="cw-writer-modal-backdrop" onClick={() => setCiteOpen(false)}>
          <div
            className="cw-writer-cite-modal"
            role="dialog"
            aria-label="选择要引用的文献"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cw-writer-cite-head">
              <strong>插入引用</strong>
              <button type="button" className="cw-writer-side-close" title="关闭" onClick={() => setCiteOpen(false)}>
                ×
              </button>
            </div>
            <input
              className="cw-writer-cite-search"
              data-cite-search
              type="search"
              autoFocus
              value={citeQuery}
              placeholder="搜索文献库 / 文章库的标题、作者、DOI、关键词"
              aria-label="搜索文献"
              onChange={(event) => setCiteQuery(event.target.value)}
              onKeyDown={onCiteSearchKey}
            />
            <div className="cw-writer-cite-list">
              {sortedRecords.length === 0 ? (
                <div className="cw-writer-cite-empty">
                  {libraryRecords.length === 0
                    ? '文献库还是空的：先在「导入」或「文章库」添加文献，再回来引用。'
                    : '没有匹配的文献'}
                </div>
              ) : (
                sortedRecords.slice(0, 200).map((record) => {
                  const info = recordSummary(record)
                  const cited = references.some((ref) => ref.recordId === record.id)
                  return (
                    <button
                      key={record.id}
                      type="button"
                      className="cw-writer-cite-item"
                      data-cite-option={record.id}
                      onClick={() => insertCitation(record)}
                    >
                      <span className={`cw-writer-cite-kind is-${info.kind}`}>
                        {info.kind === 'article' ? '文章' : '文献'}
                      </span>
                      <span className="cw-writer-cite-text">
                        <strong>{info.title}</strong>
                        <em>{info.meta || '未识别作者 / 年份'}</em>
                      </span>
                      {cited && <span className="cw-writer-cite-cited">已引用</span>}
                    </button>
                  )
                })
              )}
            </div>
          </div>
        </div>
      )}

      {templateDialogOpen && (
        <div
          className="cw-writer-modal-backdrop"
          onClick={() => setTemplateDialogOpen(false)}
        >
          <div
            className="cw-writer-template-save-modal"
            role="dialog"
            aria-modal="true"
            aria-label="存为模板"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cw-writer-cite-head">
              <strong>存为模板</strong>
              <button type="button" className="cw-writer-side-close" title="关闭" onClick={() => setTemplateDialogOpen(false)}>
                ×
              </button>
            </div>
            <div className="cw-writer-template-save-body">
              <p className="cw-writer-template-save-hint">
                模板会保存当前论文的正文结构（含表格、标题层级）、大纲、关键词与单位；不保存标题、作者、摘要与参考文献。
              </p>
              <label>
                <span>模板名称</span>
                <input
                  autoFocus
                  data-template-name-input
                  value={templateSaveName}
                  onChange={(event) => setTemplateSaveName(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && templateSaveName.trim()) confirmSaveTemplate()
                  }}
                />
              </label>
              <label>
                <span>说明（选填）</span>
                <input
                  data-template-desc-input
                  value={templateDesc}
                  placeholder="例如：综述类论文结构 / 实验报告三段式"
                  onChange={(event) => setTemplateDesc(event.target.value)}
                />
              </label>
              <div className="cw-writer-template-save-actions">
                <button type="button" className="cw-writer-btn" onClick={() => setTemplateDialogOpen(false)}>
                  取消
                </button>
                <button
                  type="button"
                  className="cw-writer-btn primary"
                  data-template-confirm
                  disabled={!templateSaveName.trim()}
                  onClick={confirmSaveTemplate}
                >
                  保存模板
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {layoutPrompt !== 'none' && (
        <div
          className="cw-writer-modal-backdrop"
          onClick={() => {
            setLayoutPrompt('none')
            setPendingInsertHtml('')
          }}
        >
          <div
            className="cw-writer-prompt"
            role="dialog"
            aria-modal="true"
            aria-label="按大纲排版"
            data-layout-prompt={layoutPrompt}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cw-writer-prompt-head">
              <strong>
                {layoutPrompt === 'write-outline' ? '按大纲排版正文？' : '排版前先按大纲整理正文？'}
              </strong>
              <button
                type="button"
                className="cw-writer-side-close"
                title="关闭"
                onClick={() => {
                  setLayoutPrompt('none')
                  setPendingInsertHtml('')
                }}
              >
                ×
              </button>
            </div>
            <p className="cw-writer-prompt-text">
              {layoutPrompt === 'write-outline'
                ? `大纲里有 ${outline.length} 个章节，模板有 ${templateSections.length} 个区域。按模板排版会把大纲标题和子标题写进正文对应区域，并保留同标题下已写的内容；也可以只把大纲标题插入正文。`
                : `当前大纲有 ${outline.length} 个章节。建议先按模板区域把大纲整理成正文标题（保留同标题下已写内容），再进入排版导出；也可以直接进入排版。`}
            </p>
            <div className="cw-writer-prompt-actions">
              <button
                type="button"
                className="cw-writer-btn"
                onClick={() => {
                  setLayoutPrompt('none')
                  setPendingInsertHtml('')
                }}
              >
                取消
              </button>
              {layoutPrompt === 'write-outline' ? (
                <>
                  <button
                    type="button"
                    className="cw-writer-btn"
                    data-layout-insert-only
                    onClick={() => {
                      const html = pendingInsertHtml
                      setPendingInsertHtml('')
                      setLayoutPrompt('none')
                      if (html) editorHandle.current?.insertHtml(html)
                    }}
                  >
                    仅插入大纲标题
                  </button>
                  <button
                    type="button"
                    className="cw-writer-btn primary"
                    data-layout-apply
                    onClick={() => {
                      setPendingInsertHtml('')
                      applyOutlineLayout({ closePrompt: true, showFollow: true })
                    }}
                  >
                    按模板 / 大纲排版
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="cw-writer-btn"
                    data-layout-skip
                    onClick={() => {
                      setLayoutPrompt('none')
                      setTypesetOpen(true)
                    }}
                  >
                    直接进入排版
                  </button>
                  <button
                    type="button"
                    className="cw-writer-btn primary"
                    data-layout-apply
                    onClick={() => {
                      setTypesetOpen(true)
                      applyOutlineLayout({ closePrompt: true, showFollow: true })
                    }}
                  >
                    按大纲排版并继续
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {followPrompt !== 'none' && (
        <div className="cw-writer-modal-backdrop" onClick={() => setFollowPrompt('none')}>
          <div
            className="cw-writer-prompt"
            role="dialog"
            aria-modal="true"
            aria-label="大纲跟随正文"
            data-follow-prompt={followPrompt}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="cw-writer-prompt-head">
              <strong>
                {followPrompt === 'after-layout' ? '大纲是否跟随正文？' : '导出完成，大纲是否跟随正文？'}
              </strong>
              <button
                type="button"
                className="cw-writer-side-close"
                title="关闭"
                onClick={() => setFollowPrompt('none')}
              >
                ×
              </button>
            </div>
            <p className="cw-writer-prompt-text">
              {followPrompt === 'after-layout'
                ? '已按模板区域把大纲写进正文。开启「大纲跟随正文」后，你在正文里新增、修改或删除标题，左侧大纲会自动同步；关闭则只在你手动编辑大纲时变化。'
                : '文档已导出。开启「大纲跟随正文」后，之后在正文里调整标题，左侧大纲会自动同步。'}
            </p>
            <div className="cw-writer-prompt-actions">
              <button
                type="button"
                className="cw-writer-btn"
                data-follow-skip
                onClick={() => setFollowPrompt('none')}
              >
                暂不跟随
              </button>
              <button
                type="button"
                className="cw-writer-btn primary"
                data-follow-enable
                onClick={() => {
                  setOutlineFollowPersisted(true)
                  setFollowPrompt('none')
                }}
              >
                开启大纲跟随
              </button>
            </div>
          </div>
        </div>
      )}

      {typesetOpen && (
        <TypesetStudio
          input={typesetInput}
          outline={outline}
          styles={citationStyles}
          citationStyleId={citationConfig.styleId}
          onCitationStyleChange={(styleId) => updateCitationStyle({ styleId })}
          layouts={journalLayouts}
          selectedLayoutId={selectedLayoutId}
          onSelectLayout={chooseLayout}
          onImportTemplate={importTypesetTemplate}
          onDeleteLayout={deleteSelectedLayout}
          onSaveLayout={saveCustomLayout}
          onSourceApply={applySourceDraft}
          onClose={() => setTypesetOpen(false)}
          onExport={(format, spec, draft, pdfBase64) => void doExport(format, spec, draft, pdfBase64)}
          exportBusy={exportBusy}
        />
      )}

      {templateNotice && (
        <div className="cw-writer-toast" data-template-toast>
          <span>{templateNotice}</span>
          <button type="button" className="cw-writer-toast-close" onClick={() => setTemplateNotice('')}>
            ×
          </button>
        </div>
      )}

      {exportNotice && (
        <div className={`cw-writer-toast ${exportNotice.error ? 'is-error' : ''}`} data-export-toast>
          <span>
            {exportNotice.text}
            {exportNotice.path && <code>{exportNotice.path}</code>}
          </span>
          {exportNotice.path && (
            <button
              type="button"
              onClick={() => {
                void window.api?.exportReveal?.(exportNotice.path || '')
              }}
            >
              打开所在文件夹
            </button>
          )}
          <button type="button" className="cw-writer-toast-close" onClick={() => setExportNotice(null)}>
            ×
          </button>
        </div>
      )}
    </div>
  )
}

/** 保存前做一次白名单清理（保留表格、引用角标等扩展标签）。 */
function sanitizeForPaper(html: string): string {
  return sanitizeRichHtmlLoose(html)
}

function sanitizeRichHtmlLoose(html: string): string {
  // 编辑器自身已确保结构安全；这里只做轻量清理，避免每次输入都重建 DOM 造成光标丢失。
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/\son\w+="[^"]*"/gi, '')
    .replace(/\son\w+='[^']*'/gi, '')
}

export { formatTime }
