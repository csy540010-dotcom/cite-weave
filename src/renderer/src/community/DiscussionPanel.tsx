import { useCallback, useEffect, useMemo, useState } from 'react'
import MenuSelect from '../components/MenuSelect'
import type {
  CommunityReactionContent,
  CommunityReactionSummary
} from '../../../shared/communityGithubTypes'
import {
  DISCUSSION_CATEGORIES,
  deleteGithubReply,
  detectDiscussionMeta,
  loadGithubDiscussions,
  loadGithubReplies,
  publishGithubDiscussion,
  replyGithubDiscussion,
  type DiscussionCategory,
  type DiscussionPost,
  type DiscussionReply
} from './communityDiscussions'
import {
  CommunityGithubLoginModal,
  useCommunityGithubAuth
} from './githubAuth'
import { renderCommunityMarkdown } from './communityMarkdown'
import {
  DISCUSSION_REACTION_OPTIONS,
  REPLY_USEFUL_CONTENT,
  associationLabel,
  discussionUsefulness,
  helpfulCount,
  isReactionActive,
  reactionCount,
  snapshotFromReactions,
  snapshotToReactionSummary
} from './communityReactions'

type CategoryFilter = DiscussionCategory | 'all'
type SortMode = 'latest' | 'useful'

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

type ListInfo = {
  fromCache: boolean
  error?: string
  fetchedAt: string
  repoUrl: string
}

export default function CommunityDiscussions() {
  const auth = useCommunityGithubAuth()
  const [posts, setPosts] = useState<DiscussionPost[]>([])
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [listInfo, setListInfo] = useState<ListInfo | null>(null)
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [sortBy, setSortBy] = useState<SortMode>('useful')
  const [composerOpen, setComposerOpen] = useState(false)
  const [postTitle, setPostTitle] = useState('')
  const [postBody, setPostBody] = useState('')
  const [composerCategory, setComposerCategory] = useState<'auto' | DiscussionCategory>('auto')
  const [composerPreview, setComposerPreview] = useState(false)
  const [postError, setPostError] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [expandedNumber, setExpandedNumber] = useState<number | null>(null)
  const [replies, setReplies] = useState<Record<number, DiscussionReply[]>>({})
  const [repliesLoading, setRepliesLoading] = useState<Record<number, boolean>>({})
  const [repliesError, setRepliesError] = useState<Record<number, string>>({})
  const [replyDrafts, setReplyDrafts] = useState<Record<number, string>>({})
  const [replySending, setReplySending] = useState<Record<number, boolean>>({})
  const [deletingReplyId, setDeletingReplyId] = useState<number | null>(null)
  const [postReactions, setPostReactions] = useState<Record<number, CommunityReactionSummary[]>>({})
  const [reactionsLoading, setReactionsLoading] = useState<Record<number, boolean>>({})
  const [reactionsError, setReactionsError] = useState<Record<number, string>>({})
  const [reactionBusy, setReactionBusy] = useState<Record<number, string | null>>({})
  const [replyReactions, setReplyReactions] = useState<Record<number, CommunityReactionSummary[]>>({})
  const [replyReactionBusy, setReplyReactionBusy] = useState<Record<number, boolean>>({})
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)

  const applyListResult = useCallback(
    (
      result: Awaited<ReturnType<typeof loadGithubDiscussions>>,
      append: boolean
    ): void => {
      setListInfo({
        fromCache: result.fromCache,
        error: result.error,
        fetchedAt: result.fetchedAt,
        repoUrl: result.repoUrl
      })
      if (!result.ok) return
      setPosts((previous) => {
        if (!append) return result.items
        const seen = new Set(previous.map((item) => item.number))
        return [
          ...previous,
          ...result.items.filter((item) => !seen.has(item.number))
        ]
      })
    },
    []
  )

  const loadFirst = useCallback(async () => {
    setLoading(true)
    try {
      const result = await loadGithubDiscussions(1)
      applyListResult(result, false)
      setPage(1)
      setHasMore(Boolean(result.ok && result.hasMore))
    } catch (error) {
      setListInfo({
        fromCache: false,
        error: error instanceof Error ? error.message : String(error),
        fetchedAt: new Date().toISOString(),
        repoUrl: ''
      })
    } finally {
      setLoading(false)
    }
  }, [applyListResult])

  useEffect(() => {
    void loadFirst()
  }, [loadFirst])

  const loadMore = async () => {
    if (loadingMore || !hasMore) return
    setLoadingMore(true)
    try {
      const nextPage = page + 1
      const result = await loadGithubDiscussions(nextPage)
      applyListResult(result, true)
      if (result.ok) {
        setPage(nextPage)
        setHasMore(result.hasMore)
      }
    } catch (error) {
      setNotice({
        kind: 'error',
        text: `加载更多失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setLoadingMore(false)
    }
  }

  const loggedIn = auth.status.loggedIn

  const loadReplyReactions = useCallback(async (replyIds: number[]) => {
    await Promise.all(
      replyIds.map(async (replyId) => {
        try {
          const result = await window.api.communityGithubListCommentReactions(replyId)
          if (result.ok) {
            setReplyReactions((previous) => ({ ...previous, [replyId]: result.reactions }))
          }
        } catch {
          /* 评价明细读取失败不影响回复展示，用户点击时再试 */
        }
      })
    )
  }, [])

  const loadReplies = useCallback(
    async (discussionNumber: number) => {
      setRepliesLoading((previous) => ({ ...previous, [discussionNumber]: true }))
      setRepliesError((previous) => ({ ...previous, [discussionNumber]: '' }))
      try {
        const result = await loadGithubReplies(discussionNumber)
        if (result.ok) {
          setReplies((previous) => ({
            ...previous,
            [discussionNumber]: result.items
          }))
          if (loggedIn) void loadReplyReactions(result.items.map((item) => item.id))
        } else {
          setRepliesError((previous) => ({
            ...previous,
            [discussionNumber]: result.error || '读取回复失败。'
          }))
        }
      } catch (error) {
        setRepliesError((previous) => ({
          ...previous,
          [discussionNumber]: error instanceof Error ? error.message : String(error)
        }))
      } finally {
        setRepliesLoading((previous) => ({ ...previous, [discussionNumber]: false }))
      }
    },
    [loggedIn, loadReplyReactions]
  )

  const loadReactions = useCallback(async (discussionNumber: number) => {
    setReactionsLoading((previous) => ({ ...previous, [discussionNumber]: true }))
    setReactionsError((previous) => ({ ...previous, [discussionNumber]: '' }))
    try {
      const result = await window.api.communityGithubListReactions(discussionNumber)
      if (result.ok) {
        setPostReactions((previous) => ({
          ...previous,
          [discussionNumber]: result.reactions
        }))
        const snapshot = snapshotFromReactions(result.reactions)
        setPosts((previous) =>
          previous.map((item) =>
            item.number === discussionNumber ? { ...item, reactions: snapshot } : item
          )
        )
        if (result.error) {
          setReactionsError((previous) => ({
            ...previous,
            [discussionNumber]: result.error || ''
          }))
        }
      } else {
        setReactionsError((previous) => ({
          ...previous,
          [discussionNumber]: result.error || '读取评价失败。'
        }))
      }
    } catch (error) {
      setReactionsError((previous) => ({
        ...previous,
        [discussionNumber]: error instanceof Error ? error.message : String(error)
      }))
    } finally {
      setReactionsLoading((previous) => ({ ...previous, [discussionNumber]: false }))
    }
  }, [])

  const categoryLabel = (id: DiscussionCategory): string =>
    DISCUSSION_CATEGORIES.find((item) => item.id === id)?.label ?? '讨论'

  const autoMeta = useMemo(
    () => detectDiscussionMeta(postTitle, postBody),
    [postTitle, postBody]
  )

  const effectiveCategory: DiscussionCategory =
    composerCategory === 'auto' ? autoMeta.category : composerCategory
  const effectivePrimary = categoryLabel(effectiveCategory)
  const effectiveTags = [
    effectivePrimary,
    ...autoMeta.tags.filter(
      (tag) => tag !== categoryLabel(autoMeta.category) && tag !== effectivePrimary
    )
  ].slice(0, 5)

  const visiblePosts = useMemo(() => {
    const filtered =
      category === 'all' ? posts : posts.filter((post) => post.category === category)
    const list = [...filtered]
    if (sortBy === 'useful') {
      list.sort((a, b) => {
        const diff = discussionUsefulness(b) - discussionUsefulness(a)
        return diff !== 0
          ? diff
          : String(b.updatedAt || b.createdAt).localeCompare(
              String(a.updatedAt || a.createdAt)
            )
      })
      return list
    }
    list.sort((a, b) =>
      String(b.updatedAt || b.createdAt).localeCompare(
        String(a.updatedAt || a.createdAt)
      )
    )
    return list
  }, [posts, category, sortBy])

  const handlePublish = async () => {
    const title = postTitle.trim()
    if (!title) {
      setPostError('请填写标题')
      return
    }
    if (!auth.status.loggedIn) {
      setPostError('发布讨论需要先登录 GitHub，请按弹窗提示完成登录。')
      void auth.startLogin()
      return
    }
    setPublishing(true)
    setPostError('')
    try {
      const result = await publishGithubDiscussion({
        title,
        body: postBody.trim(),
        category: effectiveCategory,
        tags: effectiveTags
      })
      if (!result.ok || !result.item) {
        if (result.authRequired) void auth.startLogin()
        setPostError(result.error || '发布失败，请检查内容后重试。')
        return
      }
      const created = result.item
      setPosts((previous) => [
        created,
        ...previous.filter((item) => item.number !== created.number)
      ])
      setReplies((previous) => ({ ...previous, [created.number]: [] }))
      setPostReactions((previous) => ({
        ...previous,
        [created.number]: snapshotToReactionSummary(created.reactions)
      }))
      setExpandedNumber(created.number)
      setCategory('all')
      setComposerOpen(false)
      setComposerPreview(false)
      setComposerCategory('auto')
      setPostTitle('')
      setPostBody('')
      setPostError('')
      setNotice({
        kind: 'info',
        text: `发布成功！已归入「${categoryLabel(created.category)}」，标签：${created.tags.join('、')}`
      })
    } catch (error) {
      setPostError(error instanceof Error ? error.message : String(error))
    } finally {
      setPublishing(false)
    }
  }

  const togglePost = (post: DiscussionPost) => {
    if (expandedNumber === post.number) {
      setExpandedNumber(null)
      return
    }
    setExpandedNumber(post.number)
    if (!replies[post.number] && !repliesLoading[post.number]) {
      void loadReplies(post.number)
    }
    if (!postReactions[post.number] && !reactionsLoading[post.number]) {
      void loadReactions(post.number)
    }
  }

  const handleReact = async (
    post: DiscussionPost,
    content: CommunityReactionContent
  ) => {
    if (!auth.status.loggedIn) {
      setNotice({
        kind: 'error',
        text: '评价讨论需要先登录 GitHub，请按弹窗提示完成登录。'
      })
      void auth.startLogin()
      return
    }
    if (reactionBusy[post.number]) return
    setReactionBusy((previous) => ({ ...previous, [post.number]: content }))
    try {
      const result = await window.api.communityGithubToggleReaction(post.number, content)
      if (!result.ok) {
        if (result.authRequired) void auth.startLogin()
        setReactionsError((previous) => ({
          ...previous,
          [post.number]: result.error || '提交评价失败，请稍后重试。'
        }))
        return
      }
      setPostReactions((previous) => ({
        ...previous,
        [post.number]: result.reactions
      }))
      setReactionsError((previous) => ({ ...previous, [post.number]: '' }))
      const snapshot = snapshotFromReactions(result.reactions)
      setPosts((previous) =>
        previous.map((item) =>
          item.number === post.number ? { ...item, reactions: snapshot } : item
        )
      )
    } catch (error) {
      setReactionsError((previous) => ({
        ...previous,
        [post.number]: error instanceof Error ? error.message : String(error)
      }))
    } finally {
      setReactionBusy((previous) => ({ ...previous, [post.number]: null }))
    }
  }

  const handleReplyReact = async (post: DiscussionPost, reply: DiscussionReply) => {
    if (!auth.status.loggedIn) {
      setNotice({
        kind: 'error',
        text: '标记「有用」需要先登录 GitHub，请按弹窗提示完成登录。'
      })
      void auth.startLogin()
      return
    }
    if (replyReactionBusy[reply.id]) return
    setReplyReactionBusy((previous) => ({ ...previous, [reply.id]: true }))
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
      setReplyReactions((previous) => ({ ...previous, [reply.id]: result.reactions }))
      const snapshot = snapshotFromReactions(result.reactions)
      setReplies((previous) => ({
        ...previous,
        [post.number]: (previous[post.number] ?? []).map((item) =>
          item.id === reply.id ? { ...item, reactions: snapshot } : item
        )
      }))
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setReplyReactionBusy((previous) => ({ ...previous, [reply.id]: false }))
    }
  }

  const handleReply = async (post: DiscussionPost) => {
    const body = (replyDrafts[post.number] ?? '').trim()
    if (!body) return
    if (!auth.status.loggedIn) {
      setNotice({ kind: 'error', text: '回复需要先登录 GitHub，请先完成登录。' })
      void auth.startLogin()
      return
    }
    if (replySending[post.number]) return
    setReplySending((previous) => ({ ...previous, [post.number]: true }))
    try {
      const result = await replyGithubDiscussion(post.number, body)
      if (!result.ok || !result.item) {
        if (result.authRequired) void auth.startLogin()
        setNotice({ kind: 'error', text: result.error || '回复失败，请稍后重试。' })
        return
      }
      const added = result.item
      setReplies((previous) => ({
        ...previous,
        [post.number]: [...(previous[post.number] ?? []), added]
      }))
      setPosts((previous) =>
        previous.map((item) =>
          item.number === post.number ? { ...item, comments: item.comments + 1 } : item
        )
      )
      setReplyDrafts((previous) => ({ ...previous, [post.number]: '' }))
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setReplySending((previous) => ({ ...previous, [post.number]: false }))
    }
  }

  const handleDeleteReply = async (post: DiscussionPost, reply: DiscussionReply) => {
    if (!reply.isOwn) return
    if (!window.confirm('删除这条回复？此操作不可撤销。')) return
    setDeletingReplyId(reply.id)
    try {
      const result = await deleteGithubReply(reply.id)
      if (!result.ok) {
        setNotice({ kind: 'error', text: result.error || '删除回复失败。' })
        return
      }
      setReplies((previous) => ({
        ...previous,
        [post.number]: (previous[post.number] ?? []).filter((item) => item.id !== reply.id)
      }))
      setPosts((previous) =>
        previous.map((item) =>
          item.number === post.number
            ? { ...item, comments: Math.max(0, item.comments - 1) }
            : item
        )
      )
      setNotice({ kind: 'info', text: '已删除该回复' })
    } catch (error) {
      setNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setDeletingReplyId(null)
    }
  }

  return (
    <div className="cw-community-body cw-discussions" role="tabpanel">
      {notice && (
        <div className={`cw-community-notice ${notice.kind}`} role="status">
          <span>{notice.text}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}

      {listInfo?.error && (
        <div className="cw-community-notice error" role="status">
          <span>
            {listInfo.fromCache ? '刷新失败，当前显示本地缓存：' : ''}
            {listInfo.error}
          </span>
          <button
            type="button"
            aria-label="关闭提示"
            onClick={() => setListInfo({ ...listInfo, error: undefined })}
          >
            ×
          </button>
        </div>
      )}

      <div className="cw-community-section">
        <div className="cw-community-section-head cw-discussion-head">
          <h2>讨论</h2>
          <div className="cw-discussion-head-actions">
            <button
              type="button"
              className={`cw-discussion-refresh ${loading ? 'is-loading' : ''}`}
              onClick={() => void loadFirst()}
              disabled={loading}
              aria-label="刷新讨论列表"
              title="刷新讨论列表"
            >
              <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
                <path
                  d="M20 11a8 8 0 1 0-2.3 5.7"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
                <path
                  d="M20 5v6h-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <button
              type="button"
              className={`cw-discussion-compose ${composerOpen ? 'is-open' : ''}`}
              aria-expanded={composerOpen}
              onClick={() => {
                setComposerOpen((value) => !value)
                setPostError('')
              }}
            >
              {!composerOpen && (
                <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true">
                  <path
                    d="M12 5v14M5 12h14"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                  />
                </svg>
              )}
              {composerOpen ? '取消发布' : '发起讨论'}
            </button>
          </div>
        </div>

        {composerOpen && (
          <div className="cw-discussion-composer">
            <input
              type="text"
              className="cw-discussion-title"
              placeholder="标题（2–150 字）"
              aria-label="讨论标题"
              maxLength={150}
              value={postTitle}
              onChange={(event) => setPostTitle(event.target.value)}
            />
            {composerPreview ? (
              <div
                className="cw-discussion-composer-preview cw-community-markdown"
                aria-label="正文预览"
                dangerouslySetInnerHTML={{
                  __html: renderCommunityMarkdown(
                    postBody.trim() || '*还没有正文内容，返回编辑写下讨论内容。*'
                  )
                }}
              />
            ) : (
              <textarea
                className="cw-discussion-body"
                rows={6}
                maxLength={20000}
                placeholder="写下你的问题、想法或 Bug 复现步骤…（支持标题、列表、加粗等格式）"
                aria-label="讨论内容"
                value={postBody}
                onChange={(event) => setPostBody(event.target.value)}
              />
            )}
            <div className="cw-discussion-composer-options">
              <span className="cw-discussion-auto-label">发布到</span>
              <div className="cw-discussion-cat-picker" role="group" aria-label="讨论分类">
                <button
                  type="button"
                  className={composerCategory === 'auto' ? 'active' : ''}
                  onClick={() => setComposerCategory('auto')}
                >
                  自动识别（{categoryLabel(autoMeta.category)}）
                </button>
                {DISCUSSION_CATEGORIES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={composerCategory === item.id ? 'active' : ''}
                    onClick={() => setComposerCategory(item.id)}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="cw-discussion-auto-tags" aria-label="系统自动标签">
              <span className="cw-discussion-auto-label">标签预览</span>
              <span className={`cw-discussion-cat cw-discussion-cat-${effectiveCategory}`}>
                {effectivePrimary}
              </span>
              {effectiveTags
                .filter((tag) => tag !== effectivePrimary)
                .map((tag) => (
                  <span key={tag} className="cw-discussion-tag">
                    {tag}
                  </span>
                ))}
            </div>
            <div className="cw-discussion-composer-hint">
              <span>
                支持加粗、列表、引用等格式；标题 {postTitle.length}/150，正文{' '}
                {postBody.length}/20000
              </span>
              <button type="button" onClick={() => setComposerPreview((value) => !value)}>
                {composerPreview ? '返回编辑' : '预览正文'}
              </button>
            </div>
            {postError && (
              <div className="cw-template-upload-error" role="alert">
                {postError}
              </div>
            )}
            <div className="cw-discussion-composer-actions">
              <button
                type="button"
                className="cw-plugin-download"
                onClick={() => void handlePublish()}
                disabled={publishing}
              >
                {publishing ? '发布中…' : auth.status.loggedIn ? '发布' : '登录并发布'}
              </button>
            </div>
          </div>
        )}

        <div className="cw-discussion-toolbar">
          <div className="cw-discussion-filters" role="group" aria-label="按讨论分类筛选">
            <button
              type="button"
              className={category === 'all' ? 'active' : ''}
              aria-pressed={category === 'all'}
              onClick={() => setCategory('all')}
            >
              全部
            </button>
            {DISCUSSION_CATEGORIES.map((item) => (
              <button
                key={item.id}
                type="button"
                className={category === item.id ? 'active' : ''}
                aria-pressed={category === item.id}
                title={item.description}
                onClick={() => setCategory(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          <MenuSelect
            className="cw-discussion-sort-select"
            ariaLabel="讨论排序"
            title="切换讨论排序方式"
            value={sortBy}
            options={[
              { value: 'useful', label: '推荐指数' },
              { value: 'latest', label: '最新' }
            ]}
            onChange={(next) => setSortBy(next as SortMode)}
            leading={(
              <svg
                className="cw-discussion-sort-icon"
                viewBox="0 0 24 24"
                width="13"
                height="13"
                aria-hidden="true"
              >
                <path
                  d="M4 7h16M7 12h10M10 17h4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                />
              </svg>
            )}
          />
        </div>

        {loading && posts.length === 0 ? (
          <div className="cw-community-empty">
            <p>正在读取讨论…</p>
          </div>
        ) : visiblePosts.length > 0 ? (
          <>
            <div className="cw-discussion-list">
              {visiblePosts.map((post) => {
                const expanded = expandedNumber === post.number
                const postReplies = replies[post.number] ?? []
                const postRepliesLoading = Boolean(repliesLoading[post.number])
                const postRepliesError = repliesError[post.number]
                const viewReactions =
                  postReactions[post.number] ?? snapshotToReactionSummary(post.reactions)
                const usefulVotes = helpfulCount(post.reactions)
                const authorLogin = post.author?.login ?? '已删除用户'
                return (
                  <article
                    key={post.number}
                    className={`cw-discussion-item ${expanded ? 'is-expanded' : ''}`}
                  >
                    <button
                      type="button"
                      className="cw-discussion-head"
                      onClick={() => togglePost(post)}
                      aria-expanded={expanded}
                    >
                      <span className={`cw-discussion-cat cw-discussion-cat-${post.category}`}>
                        {categoryLabel(post.category)}
                      </span>
                      <span className="cw-discussion-title-text">{post.title}</span>
                      <span className="cw-discussion-tags">
                        {post.tags
                          .filter((tag) => tag !== categoryLabel(post.category))
                          .map((tag) => (
                            <span key={tag} className="cw-discussion-tag">
                              {tag}
                            </span>
                          ))}
                      </span>
                      <span className="cw-discussion-meta">
                        {usefulVotes > 0 && (
                          <span className="cw-discussion-meta-useful">
                            👍 {usefulVotes} 人觉得有用
                          </span>
                        )}
                        <span>{post.comments} 条回复</span>
                        <span>{formatTime(post.createdAt)}</span>
                        <span className="cw-discussion-meta-author">{authorLogin}</span>
                      </span>
                    </button>

                    {expanded && (
                      <div className="cw-discussion-detail">
                        {post.body ? (
                          <div
                            className="cw-discussion-content cw-community-markdown"
                            dangerouslySetInnerHTML={{
                              __html: renderCommunityMarkdown(post.body)
                            }}
                          />
                        ) : (
                          <p className="cw-discussion-content cw-discussion-empty-body">
                            （无正文）
                          </p>
                        )}

                        <div className="cw-discussion-reactions" aria-label="讨论评价">
                          <div className="cw-discussion-reactions-head">
                            <span>这篇讨论对你有帮助吗？</span>
                            {reactionsLoading[post.number] && (
                              <span className="cw-reaction-loading">读取评价…</span>
                            )}
                          </div>
                          <div className="cw-reaction-buttons">
                            {DISCUSSION_REACTION_OPTIONS.map((option) => {
                              const count = reactionCount(viewReactions, option.content)
                              const active = isReactionActive(viewReactions, option.content)
                              const busy = reactionBusy[post.number] === option.content
                              return (
                                <button
                                  key={option.content}
                                  type="button"
                                  className={`cw-reaction-btn ${active ? 'active' : ''}`}
                                  disabled={Boolean(reactionBusy[post.number])}
                                  onClick={() => void handleReact(post, option.content)}
                                  title={
                                    auth.status.loggedIn
                                      ? active
                                        ? `取消「${option.label}」评价`
                                        : `给这篇讨论一个「${option.label}」评价`
                                      : `「${option.label}」（登录后可评价）`
                                  }
                                >
                                  <span>{option.emoji}</span>
                                  <span>{option.label}</span>
                                  {count > 0 && (
                                    <span className="cw-reaction-count">{count}</span>
                                  )}
                                  {active && <span className="cw-reaction-mine">已选</span>}
                                  {busy && <span className="cw-reaction-mine">…</span>}
                                </button>
                              )
                            })}
                          </div>
                          {reactionsError[post.number] && (
                            <div className="cw-reaction-error" role="status">
                              <span>{reactionsError[post.number]}</span>
                              <button
                                type="button"
                                onClick={() => void loadReactions(post.number)}
                              >
                                重试
                              </button>
                            </div>
                          )}
                          {!auth.status.loggedIn && (
                            <span className="cw-reaction-hint">
                              登录后即可评价，评价会公开显示在社区里。
                            </span>
                          )}
                        </div>

                        {postRepliesLoading && postReplies.length === 0 ? (
                          <div className="cw-discussion-replies">
                            <p className="cw-discussion-replies-state">正在读取回复…</p>
                          </div>
                        ) : postRepliesError ? (
                          <div className="cw-discussion-replies">
                            <p className="cw-discussion-replies-state error">
                              {postRepliesError}
                            </p>
                            <button
                              type="button"
                              onClick={() => void loadReplies(post.number)}
                            >
                              重试
                            </button>
                          </div>
                        ) : postReplies.length > 0 ? (
                          <div className="cw-discussion-replies">
                            {postReplies.map((reply) => {
                              const assoc =
                                reply.authorAssociation === 'OWNER'
                                  ? associationLabel(reply.authorAssociation)
                                  : ''
                              const replyViewReactions =
                                replyReactions[reply.id] ??
                                snapshotToReactionSummary(reply.reactions)
                              const usefulVotes = reactionCount(replyViewReactions, '+1')
                              const usefulActive = isReactionActive(replyViewReactions, '+1')
                              const usefulBusy = Boolean(replyReactionBusy[reply.id])
                              return (
                                <div
                                  key={reply.id}
                                  className={`cw-discussion-reply ${usefulActive ? 'is-useful' : ''}`}
                                >
                                  <div
                                    className="cw-discussion-reply-body cw-community-markdown"
                                    dangerouslySetInnerHTML={{
                                      __html: renderCommunityMarkdown(reply.body)
                                    }}
                                  />
                                  <div className="cw-discussion-reply-foot">
                                    <button
                                      type="button"
                                      className={`cw-reply-useful-btn ${usefulActive ? 'active' : ''}`}
                                      aria-pressed={usefulActive}
                                      disabled={usefulBusy}
                                      title={
                                        auth.status.loggedIn
                                          ? usefulActive
                                            ? '取消「有用」'
                                            : '这条回复对你有帮助'
                                          : '「有用」（登录后即可标记）'
                                      }
                                      onClick={() => void handleReplyReact(post, reply)}
                                    >
                                      <span>👍</span>
                                      <span>有用</span>
                                      {usefulVotes > 0 && (
                                        <span className="cw-reply-useful-count">{usefulVotes}</span>
                                      )}
                                      {usefulBusy && <span>…</span>}
                                    </button>
                                    <span className="cw-discussion-reply-byline">
                                      {assoc && (
                                        <span className="cw-reply-assoc owner">{assoc}</span>
                                      )}
                                      <span className="cw-reply-author">
                                        {reply.author?.login ?? '已删除用户'}
                                      </span>
                                      <span>{formatTime(reply.createdAt)}</span>
                                      {reply.isOwn && (
                                        <button
                                          type="button"
                                          className="cw-discussion-reply-delete"
                                          aria-label="删除回复"
                                          disabled={deletingReplyId === reply.id}
                                          onClick={() => void handleDeleteReply(post, reply)}
                                        >
                                          {deletingReplyId === reply.id ? '删除中…' : '删除'}
                                        </button>
                                      )}
                                    </span>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        ) : null}

                        <div className="cw-discussion-reply-composer">
                          <textarea
                            rows={2}
                            maxLength={10000}
                            placeholder={
                              auth.status.loggedIn
                                ? `以 @${auth.status.login} 回复…`
                                : '登录 GitHub 后回复…'
                            }
                            aria-label="回复内容"
                            value={replyDrafts[post.number] ?? ''}
                            onChange={(event) =>
                              setReplyDrafts((previous) => ({
                                ...previous,
                                [post.number]: event.target.value
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="cw-plugin-download"
                            onClick={() => void handleReply(post)}
                            disabled={Boolean(replySending[post.number]) || !auth.status.loggedIn}
                          >
                            {replySending[post.number]
                              ? '发送中…'
                              : auth.status.loggedIn
                                ? '回复'
                                : '登录后回复'}
                          </button>
                        </div>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
            {hasMore && (
              <div className="cw-discussion-loadmore">
                <button
                  type="button"
                  onClick={() => void loadMore()}
                  disabled={loadingMore}
                >
                  {loadingMore ? '加载中…' : '加载更多讨论'}
                </button>
              </div>
            )}
          </>
        ) : (
          <div className={`cw-community-empty ${listInfo?.error ? 'is-error' : ''}`}>
            <p>
              {listInfo?.error
                ? '暂时无法读取社区讨论，请检查网络后重试。'
                : category === 'all'
                  ? '还没有讨论，点右上角「发起讨论」发布第一个话题吧。'
                  : `「${categoryLabel(category)}」分类下还没有讨论。`}
            </p>
            {listInfo?.error ? (
              <button type="button" onClick={() => void loadFirst()} disabled={loading}>
                {loading ? '加载中…' : '重试'}
              </button>
            ) : category !== 'all' ? (
              <button type="button" onClick={() => setCategory('all')}>
                查看全部讨论
              </button>
            ) : null}
          </div>
        )}
      </div>

      <CommunityGithubLoginModal
        login={auth.login}
        error={auth.error}
        onClose={auth.closeLogin}
      />
    </div>
  )
}
