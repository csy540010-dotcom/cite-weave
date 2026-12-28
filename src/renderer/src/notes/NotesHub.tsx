/**
 * 「笔记」栏目：
 * - 汇总显示全部笔记：文献阅读笔记（大纲 / 思维导图节点）、PDF 批注、以及用户自己新建的笔记；
 * - 支持搜索与按类型筛选（全部 / 阅读笔记 / 批注 / 我的笔记）；
 * - 可新建、编辑、删除自己的笔记；阅读笔记与批注可跳回所属文献或打开「笔记」弹窗。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { LibraryRecord } from '../library/LibraryView'
import {
  READER_ANNOTATIONS_CHANGED_EVENT,
  annotationKindLabel,
  listAllReaderAnnotations,
  type ReaderAnnotation
} from '../reading/readerAnnotations'
import {
  READER_NOTES_CHANGED_EVENT,
  listAllReaderNotes,
  type ReaderNote
} from '../reading/readerNotes'
import {
  OWN_NOTES_CHANGED_EVENT,
  createOwnNote,
  deleteOwnNote,
  loadOwnNotes,
  updateOwnNote,
  type OwnNote
} from './ownNotes'
import RichTextEditor from './RichTextEditor'
import { noteContentToEditorHtml, noteContentToPlainText, sanitizeRichHtml } from './richText'
import './notes.css'

type NoteType = 'reader' | 'annotation' | 'own'
type NoteFilter = 'all' | NoteType

type UnifiedNote = {
  key: string
  type: NoteType
  id: string
  docKey?: string
  updatedAt: number
  createdAt: number
  record?: LibraryRecord
  readerNote?: ReaderNote
  annotation?: ReaderAnnotation
  ownNote?: OwnNote
}

/** 左侧列表的分组（集合）：同一文献的批注 / 阅读笔记收在一个「笔记附件」集合里，我的笔记单独一组。 */
type NoteGroup = {
  id: string
  record?: LibraryRecord
  docKey: string
  items: UnifiedNote[]
  updatedAt: number
}

type NotesHubProps = {
  records: LibraryRecord[]
  /** 跳回所属文献（有 PDF 附件时打开阅读器，否则切到文献库详情）。 */
  onOpenRecord: (record: LibraryRecord) => void
  /** 打开统一「笔记」弹窗并定位到该笔记 / 页码。 */
  onOpenNotes: (record: LibraryRecord, docKey: string, noteId?: string, page?: number) => void
}

function recordTitle(record: LibraryRecord): string {
  return (record.metadata?.title || record.name || '未命名文献').trim()
}

function resolveRecord(records: LibraryRecord[], docKey: string): LibraryRecord | undefined {
  if (!docKey) return undefined
  let best: LibraryRecord | undefined
  for (const record of records) {
    // 已移入回收站 / 已删除的文献不再关联笔记，避免「删了条目笔记还在」。
    if (record.trashedAt) continue
    if (docKey === record.id || docKey.startsWith(`${record.id}:`)) {
      if (!best || record.id.length > best.id.length) best = record
    }
  }
  return best
}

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

function firstLine(text: string, max = 52): string {
  const line = String(text || '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return line.length > max ? `${line.slice(0, max)}…` : line
}

export default function NotesHub({ records, onOpenRecord, onOpenNotes }: NotesHubProps) {
  const [revision, setRevision] = useState(0)
  const [filter, setFilter] = useState<NoteFilter>('all')
  const [query, setQuery] = useState('')
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  /** 展开的集合；默认收起，像「笔记附件」一样整组显示在列表里，点开才看组内条目。 */
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())
  const [newDraft, setNewDraft] = useState<{ title: string; content: string; tags: string } | null>(null)
  const [ownTitle, setOwnTitle] = useState('')
  /** 当前编辑中的富文本 HTML（保存时再清理为安全 HTML）。 */
  const [ownContent, setOwnContent] = useState('')
  const [ownTags, setOwnTags] = useState('')
  /** 是否有未保存的修改（用于顶部提示）。 */
  const [dirty, setDirty] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const newTitleRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const bump = (): void => {
      setRevision((value) => value + 1)
    }
    window.addEventListener(READER_NOTES_CHANGED_EVENT, bump)
    window.addEventListener(READER_ANNOTATIONS_CHANGED_EVENT, bump)
    window.addEventListener(OWN_NOTES_CHANGED_EVENT, bump)
    return () => {
      window.removeEventListener(READER_NOTES_CHANGED_EVENT, bump)
      window.removeEventListener(READER_ANNOTATIONS_CHANGED_EVENT, bump)
      window.removeEventListener(OWN_NOTES_CHANGED_EVENT, bump)
    }
  }, [])

  const items = useMemo<UnifiedNote[]>(() => {
    // revision 仅用于触发重新读取本地存储
    void revision
    const all: UnifiedNote[] = []
    for (const entry of listAllReaderNotes()) {
      const record = resolveRecord(records, entry.docKey)
      // 所属文献已被删除（不在库中或已进回收站）的阅读笔记不再展示。
      if (!record) continue
      all.push({
        key: `reader:${entry.docKey}:${entry.note.id}`,
        type: 'reader',
        id: entry.note.id,
        docKey: entry.docKey,
        updatedAt: entry.note.updatedAt,
        createdAt: entry.note.createdAt,
        record,
        readerNote: entry.note
      })
    }
    for (const entry of listAllReaderAnnotations()) {
      const record = resolveRecord(records, entry.docKey)
      if (!record) continue
      all.push({
        key: `annotation:${entry.docKey}:${entry.annotation.id}`,
        type: 'annotation',
        id: entry.annotation.id,
        docKey: entry.docKey,
        updatedAt: entry.annotation.updatedAt,
        createdAt: entry.annotation.createdAt,
        record,
        annotation: entry.annotation
      })
    }
    for (const note of loadOwnNotes()) {
      all.push({
        key: `own:${note.id}`,
        type: 'own',
        id: note.id,
        updatedAt: note.updatedAt,
        createdAt: note.createdAt,
        ownNote: note
      })
    }
    return all.sort((a, b) => b.updatedAt - a.updatedAt)
  }, [records, revision])

  const counts = useMemo(
    () => ({
      all: items.length,
      reader: items.filter((item) => item.type === 'reader').length,
      annotation: items.filter((item) => item.type === 'annotation').length,
      own: items.filter((item) => item.type === 'own').length
    }),
    [items]
  )

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return items.filter((item) => {
      if (filter !== 'all' && item.type !== filter) return false
      if (!needle) return true
      const linked = item.record ? recordTitle(item.record) : ''
      const haystack = [
        linked,
        item.readerNote?.text || '',
        item.readerNote?.quote || '',
        item.annotation?.text || '',
        item.annotation?.comment || '',
        item.annotation?.translation?.text || '',
        item.annotation?.tags?.join(' ') || '',
        item.ownNote?.title || '',
        item.ownNote ? noteContentToPlainText(item.ownNote.content, item.ownNote.format) : '',
        item.ownNote?.tags.join(' ') || ''
      ]
        .join(' ')
        .toLowerCase()
      return haystack.includes(needle)
    })
  }, [items, filter, query])

  const selected = newDraft ? null : items.find((item) => item.key === selectedKey) ?? null

  const groupIdOf = (item: UnifiedNote): string =>
    item.type === 'own' ? 'own' : item.record ? `record:${item.record.id}` : 'unknown'

  /** 按所属文献聚合成集合（同一篇文献的批注 + 阅读笔记 + 自建笔记都在一个集合里）。 */
  const groups = useMemo<NoteGroup[]>(() => {
    const map = new Map<string, NoteGroup>()
    for (const item of filtered) {
      const id = groupIdOf(item)
      let group = map.get(id)
      if (!group) {
        const docKey =
          item.docKey ||
          (item.record
            ? (item.record.fileAttachments?.[0]?.id
                ? `${item.record.id}:${item.record.fileAttachments[0].id}`
                : `${item.record.id}:`)
            : '')
        group = { id, record: item.record, docKey, items: [], updatedAt: 0 }
        map.set(id, group)
      }
      group.items.push(item)
      group.updatedAt = Math.max(group.updatedAt, item.updatedAt)
    }
    return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt)
  }, [filtered])

  // 选中某条笔记时自动展开它所在的集合，方便看到上下文。
  useEffect(() => {
    if (!selectedKey) return
    const current = items.find((item) => item.key === selectedKey)
    if (!current) return
    const gid = groupIdOf(current)
    setExpandedGroups((previous) => {
      if (previous.has(gid)) return previous
      const next = new Set(previous)
      next.add(gid)
      return next
    })
  }, [selectedKey, items])

  const toggleGroup = (id: string) => {
    setExpandedGroups((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  useEffect(() => {
    if (selected?.type === 'own' && selected.ownNote) {
      setOwnTitle(selected.ownNote.title)
      // 旧纯文本按换行转段落/br，旧 HTML 先做安全清理再放入编辑器。
      setOwnContent(noteContentToEditorHtml(selected.ownNote.content, selected.ownNote.format))
      setOwnTags(selected.ownNote.tags.join(', '))
    }
    setDirty(false)
  }, [selectedKey, selected?.type, selected?.ownNote?.updatedAt])

  useEffect(() => {
    if (newDraft) newTitleRef.current?.focus()
  }, [newDraft !== null])

  const markDirty = (): void => {
    setDirty(true)
    setError('')
  }

  /** 切换 / 新建前提醒未保存的修改，避免静默丢弃编辑内容。 */
  const confirmDiscard = (): boolean => {
    if (!dirty) return true
    return window.confirm('当前笔记有未保存的修改，确定放弃这些修改吗？')
  }

  const startNew = (): void => {
    if (!confirmDiscard()) return
    setSelectedKey(null)
    setNewDraft({ title: '', content: '', tags: '' })
    setDirty(false)
    setNotice('')
    setError('')
  }

  const saveNew = (): void => {
    if (!newDraft) return
    const plainText = noteContentToPlainText(newDraft.content, 'html')
    if (!newDraft.title.trim() && !plainText.trim()) {
      setError('请至少填写标题或正文。')
      return
    }
    const safeHtml = sanitizeRichHtml(newDraft.content)
    const content = plainText.trim() || /<(hr|ul|ol|li|pre|blockquote)\b/i.test(safeHtml) ? safeHtml : ''
    const created = createOwnNote({
      title: newDraft.title,
      content,
      format: 'html',
      tags: newDraft.tags
    })
    setNewDraft(null)
    setSelectedKey(`own:${created.id}`)
    setDirty(false)
    setError('')
    setNotice('已新建笔记')
  }

  const saveOwn = (): void => {
    if (!selected || selected.type !== 'own' || !selected.ownNote) return
    const plainText = noteContentToPlainText(ownContent, 'html')
    if (!ownTitle.trim() && !plainText.trim()) {
      setError('笔记内容不能为空。')
      return
    }
    const safeHtml = sanitizeRichHtml(ownContent)
    const content = plainText.trim() || /<(hr|ul|ol|li|pre|blockquote)\b/i.test(safeHtml) ? safeHtml : ''
    const updated = updateOwnNote(selected.ownNote.id, {
      title: ownTitle,
      content,
      format: 'html',
      tags: ownTags
    })
    if (updated) {
      setError('')
      setNotice('已保存')
      setDirty(false)
    }
  }

  const removeOwn = (): void => {
    if (!selected || selected.type !== 'own' || !selected.ownNote) return
    if (!window.confirm(`确定删除笔记「${selected.ownNote.title}」？`)) return
    deleteOwnNote(selected.ownNote.id)
    setSelectedKey(null)
    setDirty(false)
    setNotice('已删除笔记')
  }

  const renderListMeta = (item: UnifiedNote): string => {
    if (item.type === 'own') return `我的笔记 · ${formatTime(item.updatedAt)}`
    const linked = item.record ? recordTitle(item.record) : '所属文献已不在文库'
    if (item.type === 'annotation' && item.annotation) {
      return `批注 · ${annotationKindLabel(item.annotation.kind)} · ${linked}`
    }
    if (item.readerNote) {
      return `阅读笔记 · ${item.readerNote.page > 0 ? `第 ${item.readerNote.page} 页 · ` : ''}${linked}`
    }
    return linked
  }

  const renderListTitle = (item: UnifiedNote): string => {
    if (item.type === 'own' && item.ownNote) return item.ownNote.title
    if (item.type === 'annotation' && item.annotation) {
      const a = item.annotation
      return firstLine(a.comment || a.text || a.translation?.text || `第 ${a.page} 页批注`)
    }
    if (item.readerNote) {
      return firstLine(item.readerNote.text || item.readerNote.quote || '（仅摘录）')
    }
    return '未命名笔记'
  }

  const renderListSnippet = (item: UnifiedNote): string => {
    if (item.type === 'own' && item.ownNote) {
      // 富文本正文只取纯文本摘要，避免把 HTML 标签当正文展示。
      return firstLine(noteContentToPlainText(item.ownNote.content, item.ownNote.format), 80)
    }
    if (item.type === 'annotation' && item.annotation) {
      const a = item.annotation
      return firstLine(a.comment && a.text ? a.text : a.translation?.text || a.tags?.join(' ') || '', 80)
    }
    if (item.readerNote) return firstLine(item.readerNote.quote || '', 80)
    return ''
  }

  const openRecordActions = (record: LibraryRecord | undefined, docKey: string, noteId?: string, page?: number) => {
    if (!record) return null
    return (
      <div className="cw-notes-actions">
        <button type="button" className="cw-notes-btn primary" onClick={() => onOpenRecord(record)}>
          打开文献
        </button>
        <button type="button" className="cw-notes-btn" onClick={() => onOpenNotes(record, docKey, noteId, page)}>
          在笔记弹窗中查看
        </button>
      </div>
    )
  }

  return (
    <div className="cw-notes-hub">
      <aside className="cw-notes-hub-list" aria-label="全部笔记列表">
        <div className="cw-notes-hub-list-head">
          <div className="cw-notes-hub-title-row">
            <h1>笔记</h1>
            <button type="button" className="cw-notes-new-btn" onClick={startNew}>
              ＋ 新建笔记
            </button>
          </div>
          <input
            className="cw-notes-hub-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索标题、正文、批注或所属文献"
            aria-label="搜索笔记"
          />
          <div className="cw-notes-hub-tabs" role="tablist" aria-label="笔记类型">
            {(
              [
                ['all', '全部', counts.all],
                ['reader', '阅读笔记', counts.reader],
                ['annotation', '批注', counts.annotation],
                ['own', '我的笔记', counts.own]
              ] as Array<[NoteFilter, string, number]>
            ).map(([id, label, count]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filter === id}
                className={`cw-notes-hub-tab ${filter === id ? 'active' : ''}`}
                onClick={() => setFilter(id)}
              >
                {label}
                <span>{count}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="cw-notes-hub-list-body">
          {filtered.length === 0 ? (
            <div className="cw-notes-hub-empty-list">
              <strong>{items.length === 0 ? '还没有笔记' : '没有匹配的笔记'}</strong>
              {items.length === 0 && <span>点击右上角「新建笔记」记录你的想法，或到文献阅读器里添加笔记与批注。</span>}
            </div>
          ) : (
            groups.map((group) => {
              const expanded = expandedGroups.has(group.id)
              return (
                <div key={group.id} className={`cw-notes-group ${expanded ? 'expanded' : ''}`}>
                  <div className="cw-notes-group-head">
                    <button
                      type="button"
                      className="cw-notes-group-toggle"
                      aria-expanded={expanded}
                      title={expanded ? '收起集合' : `展开集合（${group.items.length} 条）`}
                      onClick={() => toggleGroup(group.id)}
                    >
                      <span className="cw-notes-group-headline">
                        <span className="cw-notes-group-caret" aria-hidden="true">▸</span>
                        <span className="cw-notes-group-title">
                          {group.record ? recordTitle(group.record) : '我的笔记'}
                        </span>
                      </span>
                    </button>
                  </div>
                  {expanded && (
                    <div className="cw-notes-group-items">
                      {group.items.map((item) => (
                        <button
                          key={item.key}
                          type="button"
                          className={`cw-notes-hub-item ${!newDraft && selectedKey === item.key ? 'active' : ''}`}
                          onClick={() => {
                            const leavingCurrent = newDraft !== null || selectedKey !== item.key
                            if (leavingCurrent && !confirmDiscard()) return
                            setNewDraft(null)
                            setSelectedKey(item.key)
                            setNotice('')
                            setError('')
                          }}
                        >
                          <span className="cw-notes-hub-item-top">
                            <span className={`cw-notes-badge type-${item.type}`}>
                              {item.type === 'own' ? '我的笔记' : item.type === 'annotation' ? '批注' : '阅读笔记'}
                            </span>
                            <span className="cw-notes-hub-item-time">{formatTime(item.updatedAt)}</span>
                          </span>
                          <span className="cw-notes-hub-item-title">{renderListTitle(item)}</span>
                          {renderListSnippet(item) && (
                            <span className="cw-notes-hub-item-snippet">{renderListSnippet(item)}</span>
                          )}
                          <span className="cw-notes-hub-item-meta">{renderListMeta(item)}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>
      </aside>

      <section className="cw-notes-hub-detail" aria-label="笔记详情">
        {newDraft ? (
          <div className="cw-notes-hub-editor cw-notes-ima">
            <div className="cw-notes-ima-head">
              <div className="cw-notes-ima-head-info">
                <div className="cw-notes-ima-badges">
                  <span className="cw-notes-badge type-own">我的笔记</span>
                  {dirty && <span className="cw-notes-ima-dirty">未保存</span>}
                </div>
                <h2>新建笔记</h2>
              </div>
              <div className="cw-notes-actions">
                <button type="button" className="cw-notes-btn primary" onClick={saveNew}>
                  保存笔记
                </button>
                <button
                  type="button"
                  className="cw-notes-btn"
                  onClick={() => {
                    setNewDraft(null)
                    setDirty(false)
                    setError('')
                    setNotice('')
                  }}
                >
                  取消
                </button>
              </div>
            </div>
            {error && <div className="cw-notes-hub-error">{error}</div>}
            <div className="cw-notes-ima-paper">
              <input
                ref={newTitleRef}
                className="cw-notes-ima-title-input"
                type="text"
                value={newDraft.title}
                placeholder="无标题笔记"
                aria-label="笔记标题"
                onChange={(event) => {
                  const title = event.target.value
                  setNewDraft((previous) => (previous ? { ...previous, title } : previous))
                  markDirty()
                }}
              />
              <RichTextEditor
                value={newDraft.content}
                onChange={(html) => {
                  setNewDraft((previous) => (previous ? { ...previous, content: html } : previous))
                  markDirty()
                }}
                placeholder="写下你的想法、摘录或待办…（支持 Markdown 快捷输入与粘贴）"
                ariaLabel="新建笔记正文"
                onSave={saveNew}
              />
              <div className="cw-notes-ima-tags">
                <span className="cw-notes-ima-label">标签（用逗号分隔）</span>
                <input
                  type="text"
                  value={newDraft.tags}
                  placeholder="例如：待读, 方法, 组会"
                  aria-label="标签（用逗号分隔）"
                  onChange={(event) => {
                    const tags = event.target.value
                    setNewDraft((previous) => (previous ? { ...previous, tags } : previous))
                    markDirty()
                  }}
                />
              </div>
            </div>
          </div>
        ) : !selected ? (
          <div className="cw-notes-hub-placeholder">
            <strong>选择或新建一篇笔记</strong>
          </div>
        ) : selected.type === 'own' && selected.ownNote ? (
          <div className="cw-notes-hub-editor cw-notes-ima">
            <div className="cw-notes-ima-head">
              <div className="cw-notes-ima-head-info">
                <div className="cw-notes-ima-badges">
                  <span className="cw-notes-badge type-own">我的笔记</span>
                  {dirty && <span className="cw-notes-ima-dirty">未保存的修改</span>}
                </div>
                <span className="cw-notes-hub-detail-time">
                  创建于 {formatTime(selected.ownNote.createdAt)} · 最近更新 {formatTime(selected.ownNote.updatedAt)}
                </span>
              </div>
              <div className="cw-notes-actions">
                <button type="button" className="cw-notes-btn primary" onClick={saveOwn}>
                  保存
                </button>
                <button type="button" className="cw-notes-btn danger" onClick={removeOwn}>
                  删除
                </button>
              </div>
            </div>
            {notice && !dirty && <div className="cw-notes-hub-notice">{notice}</div>}
            {error && <div className="cw-notes-hub-error">{error}</div>}
            <div className="cw-notes-ima-paper">
              <input
                className="cw-notes-ima-title-input"
                type="text"
                value={ownTitle}
                placeholder="无标题笔记"
                aria-label="笔记标题"
                onChange={(event) => {
                  setOwnTitle(event.target.value)
                  markDirty()
                }}
              />
              <RichTextEditor
                value={ownContent}
                onChange={(html) => {
                  setOwnContent(html)
                  markDirty()
                }}
                placeholder="写下你的想法、摘录或待办…（支持 Markdown 快捷输入与粘贴）"
                ariaLabel="笔记正文"
                onSave={saveOwn}
              />
              <div className="cw-notes-ima-tags">
                <span className="cw-notes-ima-label">标签（用逗号分隔）</span>
                <input
                  type="text"
                  value={ownTags}
                  placeholder="用逗号分隔多个标签"
                  aria-label="标签（用逗号分隔）"
                  onChange={(event) => {
                    setOwnTags(event.target.value)
                    markDirty()
                  }}
                />
              </div>
            </div>
          </div>
        ) : selected.type === 'reader' && selected.readerNote ? (
          <div className="cw-notes-hub-view">
            <div className="cw-notes-hub-view-head">
              <div>
                <span className="cw-notes-badge type-reader">阅读笔记</span>
                {selected.readerNote.source === 'ai' && <span className="cw-notes-badge type-ai">AI 写入</span>}
                <h2>{selected.record ? recordTitle(selected.record) : '所属文献已不在文库中'}</h2>
                <span className="cw-notes-hub-detail-time">
                  第 {selected.readerNote.page} 页 · 创建于 {formatTime(selected.readerNote.createdAt)} · 更新于{' '}
                  {formatTime(selected.readerNote.updatedAt)}
                </span>
              </div>
              {openRecordActions(selected.record, selected.docKey || '', selected.id, selected.readerNote.page)}
            </div>
            {selected.readerNote.quote && (
              <blockquote className="cw-notes-quote">{selected.readerNote.quote}</blockquote>
            )}
            <div className="cw-notes-body-text">
              {selected.readerNote.text || '（该节点只有原文摘录）'}
            </div>
          </div>
        ) : selected.type === 'annotation' && selected.annotation ? (
          <div className="cw-notes-hub-view">
            <div className="cw-notes-hub-view-head">
              <div>
                <span className="cw-notes-badge type-annotation">批注</span>
                <span className="cw-notes-badge type-plain">{annotationKindLabel(selected.annotation.kind)}</span>
                {selected.annotation.source === 'ai' && <span className="cw-notes-badge type-ai">AI 写入</span>}
                {selected.annotation.pinned && <span className="cw-notes-badge type-plain">已置顶</span>}
                <h2>{selected.record ? recordTitle(selected.record) : '所属文献已不在文库中'}</h2>
                <span className="cw-notes-hub-detail-time">
                  <i
                    className="cw-notes-color-dot"
                    style={{ backgroundColor: selected.annotation.color }}
                  />
                  第 {selected.annotation.page} 页 · 更新于 {formatTime(selected.annotation.updatedAt)}
                </span>
              </div>
              {openRecordActions(
                selected.record,
                selected.docKey || '',
                undefined,
                selected.annotation.page
              )}
            </div>
            {selected.annotation.text && (
              <section className="cw-notes-section">
                <h3>{selected.annotation.kind === 'text' ? '文本内容' : '原文摘录'}</h3>
                <blockquote className="cw-notes-quote">{selected.annotation.text}</blockquote>
                {selected.annotation.translation?.text && (
                  <div className="cw-notes-translation">
                    <span>译文（{selected.annotation.translation.source}）</span>
                    <p>{selected.annotation.translation.text}</p>
                  </div>
                )}
              </section>
            )}
            {selected.annotation.comment && (
              <section className="cw-notes-section">
                <h3>批注 / 评论</h3>
                <div className="cw-notes-body-text">{selected.annotation.comment}</div>
              </section>
            )}
            {selected.annotation.tags && selected.annotation.tags.length > 0 && (
              <section className="cw-notes-section">
                <h3>标签</h3>
                <div className="cw-notes-tags">
                  {selected.annotation.tags.map((tag) => (
                    <span className="cw-notes-tag" key={tag}>
                      #{tag}
                    </span>
                  ))}
                </div>
              </section>
            )}
          </div>
        ) : null}
      </section>
    </div>
  )
}
