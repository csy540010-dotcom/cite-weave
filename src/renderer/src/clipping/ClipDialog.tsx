/**
 * 文章抓取弹窗：展示并编辑从内置浏览器提取的图文/视频帖子与文章内容，
 * 保存到「文章库」，可调用全局 AI助手生成理解性整理与标签。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ClipCaptureDraft, ClipRecord, ClipSaveInput } from '../../../shared/clippingTypes'
import { readAiConfigForTranslation } from '../settings/translationConfig'
import ClipImageGallery from './ClipImageGallery'
import './clipping.css'

type SummaryStatus = 'idle' | 'loading' | 'done' | 'error'

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export default function ClipDialog({
  draft,
  onCancel,
  onSaved
}: {
  draft: ClipCaptureDraft
  onCancel: () => void
  onSaved: (record: ClipRecord) => void
}) {
  const aiConfig = readAiConfigForTranslation()

  const [title, setTitle] = useState(draft.title || draft.url)
  const [text, setText] = useState(draft.text || draft.description || '')
  const [tags, setTags] = useState<string[]>(draft.tags ?? [])
  const [tagInput, setTagInput] = useState('')
  const [summary, setSummary] = useState('')
  const [summaryStatus, setSummaryStatus] = useState<SummaryStatus>('idle')
  const [summaryError, setSummaryError] = useState('')
  const [summaryGeneratedAt, setSummaryGeneratedAt] = useState<string | undefined>(undefined)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const autoRanRef = useRef(false)

  const displayText = text
  const videoInfo = draft.video
  /** 视频笔记：正文含「【视频字幕 · …】」文稿，整理区按视频字幕处理。 */
  const hasSubtitleText = /【视频字幕\s*·/.test(displayText || draft.text || '')
  const isVideoNote = Boolean(videoInfo) || hasSubtitleText
  /** 原文之外多出来的 AI 摘要（概括正文）。 */
  const summaryLabel = 'AI 摘要'
  const canSummarize = Boolean(aiConfig) && Boolean((displayText || draft.text || draft.description || '').trim())

  const addTags = (raw: string) => {
    const parts = raw
      .split(/[,，;；\n#]+/)
      .map((item) => item.trim())
      .filter((item) => item.length > 0 && item.length <= 40)
    if (parts.length === 0) return
    setTags((previous) => {
      const next = [...previous]
      for (const part of parts) {
        if (!next.some((item) => item.toLowerCase() === part.toLowerCase())) next.push(part)
      }
      return next.slice(0, 40)
    })
    setTagInput('')
  }

  const generateSummary = async () => {
    if (summaryStatus === 'loading' || saving) return
    if (!aiConfig) {
      setSummaryStatus('error')
      setSummaryError('尚未配置 AI 接口，请先在「设置 → AI」中完成配置。')
      return
    }
    setSummaryStatus('loading')
    setSummaryError('')
    try {
      const result = await window.api.clipSummarize({
        title: title.trim(),
        text: (displayText || draft.description || '').trim(),
        tags,
        video: isVideoNote,
        ai: aiConfig
      })
      setSummary(result.summary)
      if (tags.length === 0 && result.keywords.length > 0) {
        setTags(result.keywords.slice(0, 12))
      }
      setSummaryGeneratedAt(new Date().toISOString())
      setSummaryStatus('done')
    } catch (error) {
      setSummaryStatus('error')
      setSummaryError(error instanceof Error ? error.message : String(error))
    }
  }

  useEffect(() => {
    if (autoRanRef.current) return
    autoRanRef.current = true
    if (aiConfig) {
      void generateSummary()
    }
    // 仅在弹窗打开时自动触发一次；后续由用户手动点击重新生成。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleCancel = () => {
    if (saving) return
    const paths = draft.images.map((image) => image.path)
    if (paths.length > 0) void window.api.clipDiscardImages(paths).catch(() => 0)
    onCancel()
  }

  const handleSave = async () => {
    if (saving) return
    setSaving(true)
    setSaveError('')
    try {
      const finalTitle = title.trim() || draft.url
      let tagsToSave = tags
      if (tagInput.trim()) {
        const extra = tagInput
          .split(/[,，;；\n#]+/)
          .map((item) => item.trim())
          .filter((item) => item.length > 0 && item.length <= 40)
        tagsToSave = [...tags]
        for (const part of extra) {
          if (!tagsToSave.some((item) => item.toLowerCase() === part.toLowerCase())) tagsToSave.push(part)
        }
        tagsToSave = tagsToSave.slice(0, 40)
        setTags(tagsToSave)
        setTagInput('')
      }
      const input: ClipSaveInput = {
        draftId: draft.draftId,
        title: finalTitle,
        url: draft.url,
        site: draft.site,
        author: draft.author,
        publishedAt: draft.publishedAt,
        description: draft.description,
        text: displayText.trim(),
        selection: draft.selection,
        tags: tagsToSave,
        images: draft.images,
        failedImages: draft.failedImages,
        ...(draft.snapshot ? { snapshot: draft.snapshot } : {}),
        video: draft.video,
        summary: summary.trim(),
        summaryGeneratedAt,
        summaryError: summaryError || undefined,
        destination: 'notes'
      }
      const record = await window.api.clipSave(input)
      // 同步写入「文章库」：App 监听该事件后建立对应条目并刷新文章库列表。
      window.dispatchEvent(new CustomEvent('citeweave-clip-to-library', { detail: record }))
      onSaved(record)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const imageCount = draft.images.length
  const siteLabel = draft.site === 'xiaohongshu' ? '小红书' : '文章'
  const videoMetaParts = draft.video
    ? [
        draft.video.durationSec ? `时长 ${formatDuration(draft.video.durationSec)}` : '',
        draft.video.width && draft.video.height ? `${draft.video.width}×${draft.video.height}` : ''
      ].filter(Boolean)
    : []
  const metaRows = useMemo(
    () => [
      { label: '站点', value: siteLabel },
      { label: '作者', value: draft.author || '未识别' },
      { label: '发布时间', value: draft.publishedAt || '未识别' },
      ...(videoMetaParts.length > 0
        ? [{ label: '视频', value: `${videoMetaParts.join(' · ')}（不保存视频文件）` }]
        : []),
      { label: '链接', value: draft.url, title: draft.url }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [draft.author, draft.publishedAt, draft.url, siteLabel, draft.video]
  )

  return createPortal(
    <div className="cw-clip-backdrop">
      <div className="cw-clip-dialog" role="dialog" aria-modal="true" aria-label="抓取文章内容">
        <header className="cw-clip-head">
          <div className="cw-clip-head-text">
            <span className={`cw-clip-site-badge site-${draft.site}`}>{siteLabel}</span>
            <strong>文章抓取</strong>
            <span className="cw-clip-head-url" title={draft.url}>{draft.url}</span>
            <button
              type="button"
              className="cw-clip-link-btn"
              onClick={() => { void window.api.openExternalUrl(draft.url) }}
              title="在系统浏览器打开原页面"
            >
              原页跳转
            </button>
          </div>
          <button type="button" className="cw-clip-close" title="关闭" aria-label="关闭抓取弹窗" onClick={handleCancel} disabled={saving}>×</button>
        </header>

        <div className="cw-clip-body">
          <section className="cw-clip-fields">
            <label className="cw-clip-field">
              <span>题目</span>
              <input
                type="text"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                placeholder="输入标题"
              />
            </label>

            <div className="cw-clip-meta">
              {metaRows.map((row) => (
                <div className="cw-clip-meta-item" key={row.label}>
                  <span>{row.label}</span>
                  <strong title={row.title || row.value}>{row.value}</strong>
                </div>
              ))}
            </div>

            <div className="cw-clip-field">
              <span>标签</span>
              <div className="cw-clip-tags">
                {tags.map((tag) => (
                  <span className="cw-clip-tag" key={tag}>
                    #{tag}
                    <button
                      type="button"
                      title={`移除标签 ${tag}`}
                      aria-label={`移除标签 ${tag}`}
                      onClick={() => setTags((previous) => previous.filter((item) => item !== tag))}
                    >×</button>
                  </span>
                ))}
                <input
                  type="text"
                  className="cw-clip-tag-input"
                  value={tagInput}
                  onChange={(event) => setTagInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ',') {
                      event.preventDefault()
                      addTags(tagInput)
                    }
                  }}
                  onBlur={() => { if (tagInput.trim()) addTags(tagInput) }}
                  placeholder="输入标签后回车"
                />
              </div>
            </div>

            <div className="cw-clip-field">
              <div className="cw-clip-field-head">
                <span>正文</span>
                <span className="cw-clip-field-actions">
                  {draft.selection && (
                    <button
                      type="button"
                      className="cw-clip-link-btn"
                      onClick={() => setText(draft.selection || '')}
                      title="用页面中当前选中的文本替换正文"
                    >
                      使用页面选中文本
                    </button>
                  )}
                  <span className="cw-clip-count">{displayText.length} 字</span>
                </span>
              </div>
              <textarea
                className="cw-clip-textarea"
                value={text}
                onChange={(event) => setText(event.target.value)}
                rows={8}
                placeholder="页面正文（可编辑）"
              />
            </div>

            <div className="cw-clip-field">
              <div className="cw-clip-field-head">
                <span>{summaryLabel}</span>
                <span className="cw-clip-field-actions">
                  <button
                    type="button"
                    className="cw-clip-link-btn"
                    onClick={() => { void generateSummary() }}
                    disabled={summaryStatus === 'loading' || saving || !canSummarize}
                    title={!aiConfig ? '请先在设置页配置 AI 接口' : isVideoNote ? '调用 AI助手整理这段字幕文稿与标签' : '调用 AI助手整理这篇内容与标签'}
                  >
                    {summaryStatus === 'loading'
                      ? '正在整理…'
                      : summary
                        ? '重新整理'
                        : 'AI 摘要'}
                  </button>
                </span>
              </div>
              {!aiConfig && (
                <div className="cw-clip-hint">
                  {isVideoNote
                    ? '尚未配置 AI 接口，可先保存字幕文稿与图片，配置后再用 AI 摘要。'
                    : '尚未配置 AI 接口，可先保存原文与图片，配置后再用 AI 摘要。'}
                </div>
              )}
              {summaryError && <div className="cw-clip-hint error">{summaryError}</div>}
              <textarea
                className="cw-clip-textarea summary"
                value={summary}
                onChange={(event) => setSummary(event.target.value)}
                rows={isVideoNote ? 6 : 4}
                placeholder={
                  summaryStatus === 'loading'
                    ? '正在整理内容…'
                    : 'AI 摘要会显示在这里（概括文章主要内容），也可以手动填写'
                }
              />
            </div>
          </section>

          <section className="cw-clip-media">
            <div className="cw-clip-media-head">
              <strong>附件（图片 {imageCount} 张）</strong>
              {draft.failedImages > 0 && (
                <span className="cw-clip-hint warn">有 {draft.failedImages} 张图片未能下载（可能受站点防盗链或登录限制）</span>
              )}
            </div>
            {isVideoNote && (
              <div className="cw-clip-video-tip">
                <span className="cw-clip-video-play" aria-hidden="true">▶</span>
                <span>
                  {hasSubtitleText
                    ? `已读取字幕文稿，可由 AI 生成「视频总结」；视频不下载、不保存文件${videoMetaParts.length > 0 ? `（${videoMetaParts.join(' · ')}）` : ''}。`
                    : '该视频笔记未提供字幕：无法读取视频内容，只能基于标题与文案生成总结；视频文件本身不保存。'}
                </span>
              </div>
            )}
            <ClipImageGallery
              images={draft.images}
              emptyText={isVideoNote ? '该视频笔记没有保存图片（视频本身不存文件）' : '未抓取到可保存的图片'}
            />
            <p className="cw-clip-media-note">
              图片已保存到本地附件目录，点击缩略图可查看全部图片。
            </p>
          </section>
        </div>

        <footer className="cw-clip-foot">
          <span className="cw-clip-hint">
            保存位置：左侧「文章库」（含原文{isVideoNote ? '/视频字幕文稿' : ''}、整页快照、AI 摘要与标签）；需要抓取文献题录与 PDF 请使用「插件 → 文献抓取」。
          </span>
          <div className="cw-clip-foot-actions">
            {saveError && <span className="cw-clip-hint error">{saveError}</span>}
            <button type="button" onClick={handleCancel} disabled={saving}>取消</button>
            <button type="button" className="cw-clip-primary" onClick={() => { void handleSave() }} disabled={saving}>
              {saving ? '保存中…' : '保存到文章库'}
            </button>
          </div>
        </footer>
      </div>
    </div>,
    document.body
  )
}
