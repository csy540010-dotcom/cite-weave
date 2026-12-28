import { useCallback, useEffect, useState } from 'react'
import type {
  CommunityReactionContent,
  CommunityReactionSummary,
  CommunityReply
} from '../../../shared/communityGithubTypes'
import type { CommunityPlugin } from './communityPlugins'
import { openGithubUrl, type CommunityGithubAuthController } from './githubAuth'
import { renderCommunityMarkdown } from './communityMarkdown'
import {
  PLUGIN_REACTION_OPTIONS,
  REPLY_USEFUL_CONTENT,
  associationLabel,
  emptyReactionSummary,
  isReactionActive,
  pluginRecommendation,
  reactionCount,
  snapshotFromReactions,
  snapshotToReactionSummary
} from './communityReactions'
import { PluginAvatar } from '../plugins/pluginIcons'

function formatTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  })
}

export type PluginDetailModalProps = {
  plugin: CommunityPlugin
  auth: CommunityGithubAuthController
  downloading: boolean
  onDownload: (plugin: CommunityPlugin) => void
  onClose: () => void
  onCommentAdded?: (pluginId: string) => void
  onCommentRemoved?: (pluginId: string) => void
}

export default function PluginDetailModal({
  plugin,
  auth,
  downloading,
  onDownload,
  onClose,
  onCommentAdded,
  onCommentRemoved
}: PluginDetailModalProps) {
  const issueNumber = plugin.issueNumber
  const [comments, setComments] = useState<CommunityReply[]>([])
  const [commentsLoading, setCommentsLoading] = useState(false)
  const [commentsError, setCommentsError] = useState('')
  const [reactions, setReactions] = useState<CommunityReactionSummary[]>(() =>
    emptyReactionSummary()
  )
  const [reactionsLoading, setReactionsLoading] = useState(false)
  const [reactionsError, setReactionsError] = useState('')
  const [reactionBusy, setReactionBusy] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [commentReactions, setCommentReactions] = useState<
    Record<number, CommunityReactionSummary[]>
  >({})
  const [commentReactionBusy, setCommentReactionBusy] = useState<Record<number, boolean>>({})
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(
    null
  )

  const loggedIn = auth.status.loggedIn

  const loadCommentReactionStates = useCallback(async (commentIds: number[]) => {
    await Promise.all(
      commentIds.map(async (commentId) => {
        try {
          const result = await window.api.communityGithubListCommentReactions(commentId)
          if (result.ok) {
            setCommentReactions((previous) => ({ ...previous, [commentId]: result.reactions }))
          }
        } catch {
          /* 评价明细读取失败不影响评论展示，用户点击时再试 */
        }
      })
    )
  }, [])

  const loadComments = useCallback(async () => {
    if (!issueNumber) return
    setCommentsLoading(true)
    setCommentsError('')
    try {
      const result = await window.api.communityGithubListComments(issueNumber)
      if (result.ok) {
        setComments(result.items)
        if (loggedIn) void loadCommentReactionStates(result.items.map((item) => item.id))
      } else {
        setCommentsError(result.error || '读取评论失败。')
      }
    } catch (error) {
      setCommentsError(error instanceof Error ? error.message : String(error))
    } finally {
      setCommentsLoading(false)
    }
  }, [issueNumber, loggedIn, loadCommentReactionStates])

  const loadReactions = useCallback(async () => {
    if (!issueNumber) return
    setReactionsLoading(true)
    setReactionsError('')
    try {
      const result = await window.api.communityGithubListReactions(issueNumber)
      if (result.ok) {
        setReactions(result.reactions)
        if (result.error) setReactionsError(result.error)
      } else {
        setReactionsError(result.error || '读取评价失败。')
      }
    } catch (error) {
      setReactionsError(error instanceof Error ? error.message : String(error))
    } finally {
      setReactionsLoading(false)
    }
  }, [issueNumber])

  useEffect(() => {
    setComments([])
    setReactions(emptyReactionSummary())
    setCommentsError('')
    setReactionsError('')
    setCommentReactions({})
    setCommentReactionBusy({})
    setNotice(null)
    setDraft('')
    if (!issueNumber) return
    void loadComments()
    void loadReactions()
  }, [plugin.id, issueNumber, loadComments, loadReactions])

  const recommendation = pluginRecommendation({
    ...plugin,
    comments: comments.length || plugin.comments
  })

  const handleReact = async (content: CommunityReactionContent) => {
    if (!issueNumber) return
    if (!auth.status.loggedIn) {
      setNotice({
        kind: 'error',
        text: '评价插件需要先登录 GitHub，请按弹窗提示完成登录。'
      })
      void auth.startLogin()
      return
    }
    if (reactionBusy) return
    setReactionBusy(content)
    setNotice(null)
    try {
      const result = await window.api.communityGithubToggleReaction(issueNumber, content)
      if (result.ok) {
        setReactions(result.reactions)
        if (result.error) setReactionsError(result.error)
        else setReactionsError('')
      } else {
        if (result.authRequired) void auth.startLogin()
        setNotice({ kind: 'error', text: result.error || '提交评价失败，请稍后重试。' })
      }
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setReactionBusy(null)
    }
  }

  const handleSendComment = async () => {
    if (!issueNumber) return
    if (!auth.status.loggedIn) {
      setNotice({
        kind: 'error',
        text: '发表评论需要先登录 GitHub，请按弹窗提示完成登录。'
      })
      void auth.startLogin()
      return
    }
    const body = draft.trim()
    if (!body) {
      setNotice({ kind: 'error', text: '请先填写评论内容。' })
      return
    }
    if (sending) return
    setSending(true)
    setNotice(null)
    try {
      const result = await window.api.communityGithubReplyDiscussion(issueNumber, body)
      if (!result.ok || !result.item) {
        if (result.authRequired) void auth.startLogin()
        setNotice({ kind: 'error', text: result.error || '发表评论失败，请稍后重试。' })
        return
      }
      setComments((previous) => [...previous, result.item as CommunityReply])
      setDraft('')
      onCommentAdded?.(plugin.id)
      setNotice({ kind: 'info', text: '评论已发表，感谢分享！' })
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setSending(false)
    }
  }

  const handleCommentReact = async (reply: CommunityReply) => {
    if (!auth.status.loggedIn) {
      setNotice({
        kind: 'error',
        text: '标记「有用」需要先登录 GitHub，请按弹窗提示完成登录。'
      })
      void auth.startLogin()
      return
    }
    if (commentReactionBusy[reply.id]) return
    setCommentReactionBusy((previous) => ({ ...previous, [reply.id]: true }))
    setNotice(null)
    try {
      const result = await window.api.communityGithubToggleCommentReaction(
        reply.id,
        REPLY_USEFUL_CONTENT
      )
      if (!result.ok) {
        if (result.authRequired) void auth.startLogin()
        setNotice({ kind: 'error', text: result.error || '提交评价失败，请稍后重试。' })
        return
      }
      setCommentReactions((previous) => ({ ...previous, [reply.id]: result.reactions }))
      const snapshot = snapshotFromReactions(result.reactions)
      setComments((previous) =>
        previous.map((item) =>
          item.id === reply.id ? { ...item, reactions: snapshot } : item
        )
      )
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setCommentReactionBusy((previous) => ({ ...previous, [reply.id]: false }))
    }
  }

  const handleDeleteComment = async (reply: CommunityReply) => {
    if (!reply.isOwn) return
    if (!window.confirm('删除这条评论？此操作不可撤销。')) return
    setDeletingId(reply.id)
    setNotice(null)
    try {
      const result = await window.api.communityGithubDeleteReply(reply.id)
      if (!result.ok) {
        setNotice({ kind: 'error', text: result.error || '删除评论失败。' })
        return
      }
      setComments((previous) => previous.filter((item) => item.id !== reply.id))
      onCommentRemoved?.(plugin.id)
      setNotice({ kind: 'info', text: '已删除该评论。' })
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setDeletingId(null)
    }
  }

  return (
    <div className="cw-modal-backdrop" onClick={onClose} role="presentation">
      <div
        className="cw-modal cw-plugin-detail-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${plugin.name} 详情`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="cw-modal-head">
          <div className="cw-modal-heading">
            <PluginAvatar id={plugin.id} fallbackName={plugin.name} />
            <h2>{plugin.name}</h2>
          </div>
          <button type="button" aria-label="关闭详情" onClick={onClose}>
            ×
          </button>
        </div>

        <div className="cw-modal-meta">
          <span>{plugin.source === 'official' ? '官方推荐' : '社区上传'}</span>
          <span>{plugin.category}</span>
          <span>v{plugin.version}</span>
          <span>{plugin.author || '匿名'}</span>
          {plugin.uploadedAt && <span>更新于 {formatTime(plugin.uploadedAt)}</span>}
          {plugin.license ? <span>许可证：{plugin.license}</span> : null}
        </div>

        {notice && (
          <div className={`cw-community-notice ${notice.kind} cw-plugin-detail-notice`} role="status">
            <span>{notice.text}</span>
            <button type="button" aria-label="关闭提示" onClick={() => setNotice(null)}>
              ×
            </button>
          </div>
        )}

        <div
          className="cw-plugin-detail-desc cw-community-markdown"
          dangerouslySetInnerHTML={{
            __html: renderCommunityMarkdown(plugin.summary || '暂无描述')
          }}
        />

        {plugin.issueNumber ? (
          <>
            <div className="cw-plugin-recommend">
              <div className="cw-plugin-recommend-head">
                <h3>推荐与评价</h3>
                <span
                  className="cw-plugin-recommend-score"
                  title="根据大家的推荐、喜欢、好用等评价和评论综合计算"
                >
                  推荐分 <strong>{recommendation.score}</strong>
                </span>
              </div>
              <div className="cw-plugin-recommend-meta">
                <span>👍 {recommendation.positive} 人推荐</span>
                <span>💬 {recommendation.commentCount} 条评论</span>
                {recommendation.approvalRate !== null ? (
                  <span className="cw-plugin-approval">好评 {recommendation.approvalRate}%</span>
                ) : (
                  <span className="cw-plugin-approval muted">暂无评价，来写下第一条</span>
                )}
              </div>
              <div className="cw-reaction-buttons" aria-label="插件评价">
                {PLUGIN_REACTION_OPTIONS.map((option) => {
                  const count = reactionCount(reactions, option.content)
                  const active = isReactionActive(reactions, option.content)
                  const busy = reactionBusy === option.content
                  return (
                    <button
                      key={option.content}
                      type="button"
                      className={`cw-reaction-btn ${active ? 'active' : ''}`}
                      disabled={Boolean(reactionBusy)}
                      onClick={() => void handleReact(option.content)}
                      title={
                        auth.status.loggedIn
                          ? active
                            ? `取消「${option.label}」评价`
                            : `给插件一个「${option.label}」评价`
                          : `「${option.label}」（登录后即可评价）`
                      }
                    >
                      <span>{option.emoji}</span>
                      <span>{option.label}</span>
                      {count > 0 && <span className="cw-reaction-count">{count}</span>}
                      {active && <span className="cw-reaction-mine">已选</span>}
                      {busy && <span className="cw-reaction-mine">…</span>}
                    </button>
                  )
                })}
              </div>
              {reactionsLoading && <p className="cw-plugin-inline-state">正在读取评价…</p>}
              {reactionsError && (
                <p className="cw-plugin-inline-state error">
                  {reactionsError}
                  <button type="button" onClick={() => void loadReactions()}>
                    重试
                  </button>
                </p>
              )}
              <p className="cw-plugin-recommend-tip">
                你的评价会公开显示在社区里，所有人都能看到；点赞或取消评价需要先登录 GitHub。
              </p>
            </div>

            <div className="cw-plugin-comments">
              <div className="cw-plugin-comments-head">
                <h3>相关评论</h3>
                <span>{commentsLoading ? '加载中…' : `${comments.length} 条`}</span>
              </div>

              {commentsError ? (
                <div className="cw-plugin-comments-state error" role="status">
                  <span>{commentsError}</span>
                  <button type="button" onClick={() => void loadComments()}>
                    重试
                  </button>
                </div>
              ) : commentsLoading && comments.length === 0 ? (
                <p className="cw-plugin-inline-state">正在读取评论…</p>
              ) : comments.length > 0 ? (
                <div className="cw-plugin-comment-list">
                  {comments.map((reply) => {
                    const assoc =
                      reply.authorAssociation === 'OWNER'
                        ? associationLabel(reply.authorAssociation)
                        : ''
                    const replyViewReactions =
                      commentReactions[reply.id] ?? snapshotToReactionSummary(reply.reactions)
                    const usefulVotes = reactionCount(replyViewReactions, '+1')
                    const usefulActive = isReactionActive(replyViewReactions, '+1')
                    const usefulBusy = Boolean(commentReactionBusy[reply.id])
                    return (
                      <div
                        key={reply.id}
                        className={`cw-plugin-comment ${usefulActive ? 'is-useful' : ''}`}
                      >
                        <div
                          className="cw-plugin-comment-body cw-community-markdown"
                          dangerouslySetInnerHTML={{
                            __html: renderCommunityMarkdown(reply.body)
                          }}
                        />
                        <div className="cw-plugin-comment-foot">
                          <button
                            type="button"
                            className={`cw-reply-useful-btn ${usefulActive ? 'active' : ''}`}
                            aria-pressed={usefulActive}
                            disabled={usefulBusy}
                            title={
                              auth.status.loggedIn
                                ? usefulActive
                                  ? '取消「有用」'
                                  : '这条评论对你有帮助'
                                : '「有用」（登录后即可标记）'
                            }
                            onClick={() => void handleCommentReact(reply)}
                          >
                            <span>👍</span>
                            <span>有用</span>
                            {usefulVotes > 0 && (
                              <span className="cw-reply-useful-count">{usefulVotes}</span>
                            )}
                            {usefulBusy && <span>…</span>}
                          </button>
                          <span className="cw-plugin-comment-byline">
                            {assoc && <span className="cw-reply-assoc owner">{assoc}</span>}
                            <span className="cw-plugin-comment-author">
                              {reply.author?.login ?? '已删除用户'}
                            </span>
                            <span className="cw-plugin-comment-time">
                              {formatTime(reply.createdAt)}
                            </span>
                            {reply.isOwn && (
                              <button
                                type="button"
                                className="cw-plugin-comment-delete"
                                disabled={deletingId === reply.id}
                                onClick={() => void handleDeleteComment(reply)}
                              >
                                {deletingId === reply.id ? '删除中…' : '删除'}
                              </button>
                            )}
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="cw-community-empty cw-plugin-comments-empty">
                  <p>还没有评论。登录后可以写下使用体验、推荐理由或遇到的问题。</p>
                </div>
              )}

              <div className="cw-plugin-comment-composer">
                <textarea
                  rows={3}
                  placeholder={
                    auth.status.loggedIn
                      ? `以 @${auth.status.login} 写下使用体验、推荐理由或问题…`
                      : '登录 GitHub 后发表评论…'
                  }
                  aria-label="插件评论内容"
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                />
                <div className="cw-plugin-comment-composer-foot">
                  <small>支持加粗、列表等格式；评论会公开显示在社区里</small>
                  <button
                    type="button"
                    className="cw-plugin-download"
                    disabled={sending || (auth.status.loggedIn && !draft.trim())}
                    onClick={() => void handleSendComment()}
                  >
                    {sending
                      ? '发送中…'
                      : auth.status.loggedIn
                        ? '发表评论'
                        : '登录后评论'}
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="cw-plugin-official-note">
            <strong>官方推荐插件</strong>
            <span>
              这是官方推荐的插件，下载安装后在「插件」页启用即可。推荐评价与评论功能对社区用户上传的插件开放。
            </span>
          </div>
        )}

        <div className="cw-modal-actions cw-plugin-detail-actions">
          {plugin.sourceRepo && (
            <button type="button" onClick={() => openGithubUrl(plugin.sourceRepo || '')}>
              项目源码
            </button>
          )}
          <button type="button" onClick={onClose}>
            关闭
          </button>
          <button
            type="button"
            className="cw-plugin-download"
            disabled={downloading}
            onClick={() => onDownload(plugin)}
          >
            {downloading ? '下载安装中…' : '下载并安装'}
          </button>
        </div>
      </div>
    </div>
  )
}
