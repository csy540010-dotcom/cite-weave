import { useCallback, useEffect, useMemo, useState } from 'react'
import { PLUGIN_CATEGORIES, type PluginCategory } from '../../../shared/pluginTypes'
import type { CommunityListResult } from '../../../shared/communityGithubTypes'
import { COMMUNITY_GITHUB_DEFAULT_REPO } from '../../../shared/communityGithubTypes'
import AbleSciBrowserPanel from './AbleSciBrowserPanel'
import DiscussionPanel from './DiscussionPanel'
import {
  buildDownloadableManifest,
  loadGithubCommunityPlugins,
  OFFICIAL_COMMUNITY_PLUGINS,
  type CommunityPlugin
} from './communityPlugins'
import PluginDetailModal from './PluginDetailModal'
import { pluginRecommendation } from './communityReactions'
import {
  CommunityGithubLoginModal,
  useCommunityGithubAuth
} from './githubAuth'
import { PluginAvatar } from '../plugins/pluginIcons'
import {
  downloadCommunityTemplate,
  loadCommunityTemplates,
  loadFavoriteTemplateIds,
  parseTemplateOutlineText,
  publishCommunityTemplate,
  subscribeNoteTemplates,
  type CommunityNoteTemplate
} from '../reading/noteTemplates'
import './community.css'

export type CommunityPageProps = {
  onOpenAbleSci?: () => Promise<{ opened: boolean }>
  /** 插件下载并自动安装成功后通知外层，切回文献库并打开对应入口。 */
  onPluginInstalled?: (plugin: CommunityPlugin) => void
}

type CategoryFilter = '全部插件' | PluginCategory

const CATEGORY_FILTERS: readonly CategoryFilter[] = ['全部插件', ...PLUGIN_CATEGORIES]

type PluginsListInfo = {
  fromCache: boolean
  error?: string
  fetchedAt: string
  repoUrl: string
  repo: string
}

function formatUploadedAt(value: string): string {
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

export default function CommunityPage({
  onOpenAbleSci: _onOpenAbleSci,
  onPluginInstalled
}: CommunityPageProps) {
  const auth = useCommunityGithubAuth()
  const [tab, setTab] = useState<'plugins' | 'templates' | 'discussions' | 'literature'>('plugins')
  const [category, setCategory] = useState<CategoryFilter>('全部插件')
  const [pluginSort, setPluginSort] = useState<'recommended' | 'latest'>('recommended')
  const [communityPlugins, setCommunityPlugins] = useState<CommunityPlugin[]>([])
  const [pluginsPage, setPluginsPage] = useState(1)
  const [pluginsHasMore, setPluginsHasMore] = useState(false)
  const [pluginsLoading, setPluginsLoading] = useState(true)
  const [pluginsLoadingMore, setPluginsLoadingMore] = useState(false)
  const [pluginsInfo, setPluginsInfo] = useState<PluginsListInfo | null>(null)
  const [downloadingId, setDownloadingId] = useState<string | null>(null)
  const [downloadProgress, setDownloadProgress] = useState<{
    pluginId: string
    percent: number
    stage: string
  } | null>(null)
  const [detailPlugin, setDetailPlugin] = useState<CommunityPlugin | null>(null)
  const [downloadNotice, setDownloadNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const [communityTemplates, setCommunityTemplates] = useState<CommunityNoteTemplate[]>(() =>
    loadCommunityTemplates()
  )
  const [favoriteTemplateIds, setFavoriteTemplateIds] = useState<string[]>(() =>
    loadFavoriteTemplateIds()
  )
  const [templateNotice, setTemplateNotice] = useState<{
    kind: 'info' | 'error'
    text: string
  } | null>(null)
  const [uploadTemplateOpen, setUploadTemplateOpen] = useState(false)
  const [uploadTemplateName, setUploadTemplateName] = useState('')
  const [uploadTemplateContent, setUploadTemplateContent] = useState('')
  const [uploadTemplateError, setUploadTemplateError] = useState('')

  const applyPluginsResult = useCallback(
    (result: CommunityListResult<CommunityPlugin>, append: boolean) => {
      setPluginsInfo({
        fromCache: result.fromCache,
        error: result.error,
        fetchedAt: result.fetchedAt,
        repoUrl: result.repoUrl,
        repo: result.repo
      })
      if (!result.ok) return
      setCommunityPlugins((previous) => {
        if (!append) return result.items
        const seen = new Set(previous.map((item) => item.id))
        return [...previous, ...result.items.filter((item) => !seen.has(item.id))]
      })
    },
    []
  )

  const loadPlugins = useCallback(
    async (page = 1) => {
      if (page <= 1) setPluginsLoading(true)
      try {
        const result = await loadGithubCommunityPlugins(page)
        applyPluginsResult(result, page > 1)
        if (result.ok) {
          setPluginsPage(page)
          setPluginsHasMore(result.hasMore)
        }
      } catch (error) {
        setPluginsInfo({
          fromCache: false,
          error: error instanceof Error ? error.message : String(error),
          fetchedAt: new Date().toISOString(),
          repoUrl: `https://github.com/${COMMUNITY_GITHUB_DEFAULT_REPO}`,
          repo: COMMUNITY_GITHUB_DEFAULT_REPO
        })
      } finally {
        if (page <= 1) setPluginsLoading(false)
      }
    },
    [applyPluginsResult]
  )

  const loadMorePlugins = async () => {
    if (pluginsLoadingMore || !pluginsHasMore) return
    setPluginsLoadingMore(true)
    try {
      const nextPage = pluginsPage + 1
      const result = await loadGithubCommunityPlugins(nextPage)
      applyPluginsResult(result, true)
      if (result.ok) {
        setPluginsPage(nextPage)
        setPluginsHasMore(result.hasMore)
      }
    } catch (error) {
      setDownloadNotice({
        kind: 'error',
        text: `加载更多失败：${error instanceof Error ? error.message : String(error)}`
      })
    } finally {
      setPluginsLoadingMore(false)
    }
  }

  useEffect(() => {
    void loadPlugins(1)
  }, [loadPlugins])

  useEffect(() => {
    if (typeof window.api?.onPluginDownloadProgress !== 'function') return
    return window.api.onPluginDownloadProgress((progress) => setDownloadProgress(progress))
  }, [])

  useEffect(
    () =>
      subscribeNoteTemplates(() => {
        setCommunityTemplates(loadCommunityTemplates())
        setFavoriteTemplateIds(loadFavoriteTemplateIds())
      }),
    []
  )

  const handleDownloadTemplate = (template: CommunityNoteTemplate) => {
    const result = downloadCommunityTemplate(template)
    setCommunityTemplates(loadCommunityTemplates())
    setFavoriteTemplateIds(loadFavoriteTemplateIds())
    setTemplateNotice({
      kind: 'info',
      text: result.already
        ? `「${template.name}」已在收藏模板中`
        : `已下载「${template.name}」到收藏模板`
    })
  }

  const handleUploadTemplate = () => {
    const name = uploadTemplateName.trim()
    if (!name) {
      setUploadTemplateError('请填写模板名称')
      return
    }
    const nodes = parseTemplateOutlineText(uploadTemplateContent)
    if (nodes.length === 0) {
      setUploadTemplateError('请填写大纲内容：每行一个节点，缩进表示层级')
      return
    }
    const entry = publishCommunityTemplate({ name, nodes })
    if (!entry) {
      setUploadTemplateError('上传失败，请检查模板内容')
      return
    }
    downloadCommunityTemplate(entry)
    setCommunityTemplates(loadCommunityTemplates())
    setFavoriteTemplateIds(loadFavoriteTemplateIds())
    setUploadTemplateOpen(false)
    setUploadTemplateName('')
    setUploadTemplateContent('')
    setUploadTemplateError('')
    setTemplateNotice({ kind: 'info', text: `已上传「${entry.name}」并加入收藏模板` })
  }

  const handleDownload = async (plugin: CommunityPlugin) => {
    if (downloadingId) return
    setDownloadNotice(null)
    setDownloadingId(plugin.id)
    setDownloadProgress({ pluginId: plugin.id, percent: 0, stage: '准备下载' })
    try {
      const result = await window.api.pluginDownload(buildDownloadableManifest(plugin))
      if (result?.saved) {
        const installedText = result.installed
          ? result.reusedInstalled
            ? '，已启用本地已安装版本'
            : '，已自动安装并启用'
          : ''
        setDownloadNotice({
          kind: 'info',
          text: `已下载「${plugin.name}」${installedText}${result.filePath ? `：${result.filePath}` : ''}`
        })
        setDownloadProgress({ pluginId: plugin.id, percent: 100, stage: '完成' })
        // 让进度条短暂停留，避免瞬间切页看不到真实进度。
        if (result.installed) {
          await new Promise((resolve) => setTimeout(resolve, 450))
          onPluginInstalled?.(plugin)
        }
      }
    } catch (error) {
      setDownloadNotice({
        kind: 'error',
        text: error instanceof Error ? error.message : String(error)
      })
    } finally {
      setDownloadingId(null)
      setDownloadProgress(null)
      setDetailPlugin(null)
    }
  }

  /** 官方插件置顶 / 社区插件按推荐指数或最新排序，展示时同 id 去重。 */
  const allPlugins = useMemo(() => {
    const officialIds = new Set(OFFICIAL_COMMUNITY_PLUGINS.map((plugin) => plugin.id))
    const uploaded = communityPlugins.filter((plugin) => !officialIds.has(plugin.id))
    const byUpdated = (a: CommunityPlugin, b: CommunityPlugin): number =>
      String(b.updatedAt || b.uploadedAt || '').localeCompare(
        String(a.updatedAt || a.uploadedAt || '')
      )
    const byRecommended = (a: CommunityPlugin, b: CommunityPlugin): number => {
      const diff = pluginRecommendation(b).score - pluginRecommendation(a).score
      return diff !== 0 ? diff : byUpdated(a, b)
    }
    if (pluginSort === 'latest') {
      return [...[...uploaded].sort(byUpdated), ...OFFICIAL_COMMUNITY_PLUGINS]
    }
    return [...OFFICIAL_COMMUNITY_PLUGINS, ...[...uploaded].sort(byRecommended)]
  }, [communityPlugins, pluginSort])

  const visiblePlugins = allPlugins.filter(
    (plugin) => category === '全部插件' || plugin.category === category
  )

  return (
    <section className="cw-community" aria-label="社区">
      <header className="cw-community-header">
        <h1>社区</h1>
      </header>

      <div className="cw-community-tabs" role="tablist" aria-label="社区板块">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'plugins'}
          className={tab === 'plugins' ? 'active' : ''}
          onClick={() => setTab('plugins')}
        >
          插件
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'templates'}
          className={tab === 'templates' ? 'active' : ''}
          onClick={() => setTab('templates')}
        >
          笔记模板
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'discussions'}
          className={tab === 'discussions' ? 'active' : ''}
          onClick={() => setTab('discussions')}
        >
          讨论
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'literature'}
          className={tab === 'literature' ? 'active' : ''}
          onClick={() => setTab('literature')}
        >
          文献
        </button>
      </div>

      <div className="cw-community-github-bar" role="status">
        <span className={`cw-github-dot ${auth.status.loggedIn ? 'on' : ''}`} />
        {auth.status.loggedIn ? (
          <span className="cw-github-bar-text">已登录：@{auth.status.login}</span>
        ) : (
          <span className="cw-github-bar-text">未登录 GitHub</span>
        )}
        <div className="cw-github-bar-actions">
          {auth.status.loggedIn ? (
            <button type="button" onClick={() => void auth.logout()}>
              退出登录
            </button>
          ) : (
            <button
              type="button"
              className="cw-plugin-download"
              onClick={() => void auth.startLogin()}
            >
              登录 GitHub
            </button>
          )}
        </div>
      </div>
      {auth.error && !auth.login && (
        <div className="cw-community-notice error" role="alert">
          <span>{auth.error}</span>
          <button type="button" aria-label="关闭提示" onClick={auth.clearError}>
            ×
          </button>
        </div>
      )}

      {tab === 'plugins' ? (
        <div className="cw-community-body" role="tabpanel">
          {downloadNotice && (
            <div className={`cw-community-notice ${downloadNotice.kind}`} role="status">
              <span>{downloadNotice.text}</span>
              <button type="button" aria-label="关闭提示" onClick={() => setDownloadNotice(null)}>
                ×
              </button>
            </div>
          )}

          {pluginsInfo?.error && (
            <div className="cw-community-notice error" role="status">
              <span>
                {pluginsInfo.fromCache ? '刷新失败，当前显示本地缓存：' : ''}
                {pluginsInfo.error}
              </span>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => setPluginsInfo({ ...pluginsInfo, error: undefined })}
              >
                ×
              </button>
            </div>
          )}
          <div className="cw-community-section">
            <div className="cw-community-section-head">
              <h2>插件</h2>
              <div className="cw-discussion-head-actions">
                <div className="cw-discussion-sort" aria-label="插件排序">
                  <button
                    type="button"
                    className={pluginSort === 'recommended' ? 'active' : ''}
                    title="按推荐指数（推荐、喜欢、好用等评价与评论）排序，官方推荐插件在前"
                    onClick={() => setPluginSort('recommended')}
                  >
                    推荐指数
                  </button>
                  <button
                    type="button"
                    className={pluginSort === 'latest' ? 'active' : ''}
                    title="按最近更新排序"
                    onClick={() => setPluginSort('latest')}
                  >
                    最新
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => void loadPlugins(1)}
                  disabled={pluginsLoading}
                  title="重新读取社区插件列表"
                >
                  {pluginsLoading ? '刷新中…' : '刷新'}
                </button>
              </div>
            </div>
            <div className="cw-community-filters" aria-label="插件分类">
              {CATEGORY_FILTERS.map((item) => (
                <button
                  key={item}
                  type="button"
                  className={category === item ? 'active' : ''}
                  onClick={() => setCategory(item)}
                >
                  {item}
                </button>
              ))}
            </div>

            {visiblePlugins.length > 0 ? (
              <>
                <div className="cw-plugin-grid">
                  {visiblePlugins.map((plugin) => {
                    const rec = pluginRecommendation(plugin)
                    const isCommunity = plugin.source === 'uploaded'
                    return (
                      <article
                        key={plugin.id}
                        className={`cw-plugin-card ${plugin.source === 'official' ? 'is-official' : ''} ${plugin.source === 'uploaded' ? 'is-uploaded' : ''}`}
                      >
                        <div className="cw-plugin-card-top">
                          <div className="cw-plugin-card-heading">
                            <PluginAvatar id={plugin.id} fallbackName={plugin.name} />
                            <h3>{plugin.name}</h3>
                          </div>
                          <span
                            className={
                              plugin.source === 'official'
                                ? 'cw-badge-official'
                                : plugin.source === 'uploaded'
                                  ? 'cw-badge-uploaded'
                                  : 'cw-badge-local'
                            }
                          >
                            {plugin.source === 'official'
                              ? '官方'
                              : plugin.source === 'uploaded'
                                ? '社区'
                                : '示例'}
                          </span>
                        </div>
                        <p className="cw-plugin-tagline">
                          {plugin.tagline || plugin.summary.split(/[。；;]/)[0] || '暂无描述'}
                        </p>
                        {isCommunity ? (
                          <div className="cw-plugin-card-stats" aria-label="插件评价">
                            <span className="cw-plugin-stat" title="推荐 / 喜欢 / 好用等评价人数">
                              👍 {rec.positive} 人推荐
                            </span>
                            <span className="cw-plugin-stat" title="评论数">
                              💬 {plugin.comments ?? 0} 条评论
                            </span>
                            {rec.approvalRate !== null ? (
                              <span className="cw-plugin-stat cw-plugin-approval">
                                好评 {rec.approvalRate}%
                              </span>
                            ) : (
                              <span className="cw-plugin-stat muted">暂无评价</span>
                            )}
                            {rec.score >= 4 && (
                              <span className="cw-badge-recommend">推荐</span>
                            )}
                          </div>
                        ) : (
                          <div className="cw-plugin-card-stats" aria-label="插件说明">
                            <span className="cw-plugin-stat muted">官方推荐</span>
                          </div>
                        )}
                        <div className="cw-plugin-card-meta">
                          <span className="cw-plugin-category">v{plugin.version}</span>
                          <span className="cw-plugin-category">{plugin.author || '匿名'}</span>
                          {plugin.source === 'uploaded' && plugin.uploadedAt && (
                            <span className="cw-plugin-version">
                              更新于 {formatUploadedAt(plugin.uploadedAt)}
                            </span>
                          )}
                        </div>
                        <div className="cw-plugin-card-actions">
                          <button
                            type="button"
                            className="cw-plugin-detail"
                            onClick={() => setDetailPlugin(plugin)}
                          >
                            详情{isCommunity ? '与评价' : ''}
                          </button>
                          {downloadingId === plugin.id ? (
                            <div className="cw-download-progress" role="status">
                              <div className="cw-download-track">
                                <div
                                  className="cw-download-fill"
                                  style={{ width: `${downloadProgress?.percent ?? 0}%` }}
                                />
                              </div>
                              <span className="cw-download-stage">
                                {downloadProgress?.stage || '下载中…'} {downloadProgress?.percent ?? 0}%
                              </span>
                            </div>
                          ) : (
                            <button
                              type="button"
                              className="cw-plugin-download"
                              disabled={downloadingId !== null}
                              title={`下载「${plugin.name}」为 .cwplugin 插件包`}
                              onClick={() => void handleDownload(plugin)}
                            >
                              下载
                            </button>
                          )}
                        </div>
                      </article>
                    )
                  })}
                </div>
                {pluginsHasMore && (
                  <div className="cw-discussion-loadmore">
                    <button
                      type="button"
                      onClick={() => void loadMorePlugins()}
                      disabled={pluginsLoadingMore}
                    >
                      {pluginsLoadingMore ? '加载中…' : '加载更多插件'}
                    </button>
                  </div>
                )}
              </>
            ) : pluginsLoading ? (
              <div className="cw-community-empty">
                <p>正在读取社区插件…</p>
              </div>
            ) : (
              <div className="cw-community-empty">
                <p>
                  {category === '全部插件'
                    ? pluginsInfo?.error
                      ? '暂时无法读取社区插件，请检查网络后稍后重试。'
                      : '社区里还没有用户上传的插件。在「插件」页选中已安装插件，点击「上传插件」即可发布到这里。'
                    : `「${category}」分类下还没有插件。`}
                </p>
                {category !== '全部插件' && (
                  <button type="button" onClick={() => setCategory('全部插件')}>
                    查看全部插件
                  </button>
                )}
                {category === '全部插件' && (
                  <button type="button" onClick={() => void loadPlugins(1)} disabled={pluginsLoading}>
                    {pluginsLoading ? '加载中…' : '重新加载'}
                  </button>
                )}
              </div>
            )}
          </div>

          {detailPlugin && (
            <PluginDetailModal
              plugin={detailPlugin}
              auth={auth}
              downloading={downloadingId === detailPlugin.id}
              onDownload={(plugin) => void handleDownload(plugin)}
              onClose={() => setDetailPlugin(null)}
              onCommentAdded={(pluginId) =>
                setCommunityPlugins((previous) =>
                  previous.map((item) =>
                    item.id === pluginId
                      ? { ...item, comments: (item.comments ?? 0) + 1 }
                      : item
                  )
                )
              }
              onCommentRemoved={(pluginId) =>
                setCommunityPlugins((previous) =>
                  previous.map((item) =>
                    item.id === pluginId
                      ? { ...item, comments: Math.max(0, (item.comments ?? 0) - 1) }
                      : item
                  )
                )
              }
            />
          )}
        </div>
      ) : tab === 'templates' ? (
        <div className="cw-community-body" role="tabpanel">
          {templateNotice && (
            <div className={`cw-community-notice ${templateNotice.kind}`} role="status">
              <span>{templateNotice.text}</span>
              <button type="button" aria-label="关闭提示" onClick={() => setTemplateNotice(null)}>
                ×
              </button>
            </div>
          )}
          <div className="cw-community-section">
            <div className="cw-community-section-head">
              <h2>笔记模板</h2>
              <button
                type="button"
                className="cw-community-upload-toggle"
                onClick={() => {
                  setUploadTemplateOpen((value) => !value)
                  setUploadTemplateError('')
                }}
              >
                {uploadTemplateOpen ? '取消上传' : '上传模板'}
              </button>
            </div>
            {uploadTemplateOpen && (
              <div className="cw-template-upload-form">
                <input
                  type="text"
                  className="cw-template-upload-name"
                  placeholder="模板名称"
                  aria-label="模板名称"
                  value={uploadTemplateName}
                  onChange={(event) => setUploadTemplateName(event.target.value)}
                />
                <textarea
                  className="cw-template-upload-body"
                  rows={6}
                  placeholder={'大纲内容（每行一个节点，缩进表示层级）\n研究问题\n  背景与动机\n  研究缺口'}
                  aria-label="模板内容"
                  value={uploadTemplateContent}
                  onChange={(event) => setUploadTemplateContent(event.target.value)}
                />
                {uploadTemplateError && (
                  <div className="cw-template-upload-error" role="alert">
                    {uploadTemplateError}
                  </div>
                )}
                <div className="cw-template-upload-actions">
                  <button
                    type="button"
                    className="cw-plugin-download"
                    onClick={handleUploadTemplate}
                  >
                    上传
                  </button>
                </div>
              </div>
            )}
            {communityTemplates.length > 0 ? (
              <div className="cw-plugin-grid">
                {communityTemplates.map((template) => {
                  const downloaded = favoriteTemplateIds.includes(template.id)
                  return (
                    <article
                      key={template.id}
                      className={`cw-plugin-card ${template.source === 'uploaded' ? 'is-uploaded' : ''}`}
                    >
                      <div className="cw-plugin-card-top">
                        <h3>{template.name}</h3>
                        <span
                          className={
                            template.source === 'uploaded'
                              ? 'cw-badge-uploaded'
                              : 'cw-badge-local'
                          }
                        >
                          {template.source === 'uploaded' ? '社区' : '官方'}
                        </span>
                      </div>
                      <div className="cw-plugin-card-meta">
                        <span className="cw-plugin-category">{template.author || 'Cite Weave'}</span>
                      </div>
                      <div className="cw-plugin-card-actions">
                        <span />
                        <button
                          type="button"
                          className="cw-plugin-download"
                          title={`下载「${template.name}」到笔记模板收藏`}
                          onClick={() => handleDownloadTemplate(template)}
                        >
                          {downloaded ? '已收藏' : '下载'}
                        </button>
                      </div>
                    </article>
                  )
                })}
              </div>
            ) : (
              <div className="cw-community-empty">
                <p>还没有笔记模板，点击「上传模板」发布第一个模板。</p>
              </div>
            )}
          </div>
        </div>
      ) : tab === 'discussions' ? (
        <DiscussionPanel />
      ) : (
        <div className="cw-community-body cw-ablesci-simple" role="tabpanel">
          <AbleSciBrowserPanel />
        </div>
      )}

      <CommunityGithubLoginModal
        login={auth.login}
        error={auth.error}
        onClose={auth.closeLogin}
      />
    </section>
  )
}
