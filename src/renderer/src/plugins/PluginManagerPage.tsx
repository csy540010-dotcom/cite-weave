import { useEffect, useMemo, useState } from 'react'
import type {
  BuiltinCapability,
  InstalledPlugin,
  PluginCatalogUpdate,
  PluginSettingDefinition,
  PluginSettingValues
} from '../../../shared/pluginTypes'
import { publishPluginToCommunity } from '../community/communityPlugins'
import {
  CommunityGithubLoginModal,
  useCommunityGithubAuth
} from '../community/githubAuth'
import { PluginAvatar } from './pluginIcons'
import './pluginManager.css'

type PluginManagerPageProps = {
  /** 便于无头验收注入，正常运行时使用 window.api。 */
  api?: Window['api']
  /** 内置能力开关/设置变化后通知外层刷新（用于显示/隐藏右侧边栏入口）。 */
  onBuiltinChange?: () => void
}

function formatDate(value: string): string {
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

function SettingFields({
  definitions,
  values,
  onChange
}: {
  definitions: PluginSettingDefinition[]
  values: PluginSettingValues
  onChange: (key: string, value: string | boolean | number) => void
}) {
  return (
    <>
      {definitions
        .filter((definition) => !definition.hidden)
        .map((definition) => (
          <label key={definition.key} className="cw-plugins-setting">
            <span className="cw-plugins-setting-label">{definition.label}</span>
            {definition.type === 'boolean' ? (
              <input
                type="checkbox"
                checked={Boolean(values[definition.key])}
                onChange={(event) => onChange(definition.key, event.target.checked)}
              />
            ) : definition.type === 'number' ? (
              <input
                type="number"
                value={String(values[definition.key] ?? '')}
                onChange={(event) =>
                  onChange(definition.key, event.target.value === '' ? 0 : Number(event.target.value))
                }
              />
            ) : definition.type === 'select' ? (
              <select
                value={String(values[definition.key] ?? '')}
                onChange={(event) => onChange(definition.key, event.target.value)}
              >
                {(definition.options ?? []).map((option) => (
                  <option key={option} value={option}>
                    {definition.optionLabels?.[option] ?? option}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={String(values[definition.key] ?? '')}
                onChange={(event) => onChange(definition.key, event.target.value)}
              />
            )}
            {definition.description && <small>{definition.description}</small>}
          </label>
        ))}
    </>
  )
}

export default function PluginManagerPage({ api, onBuiltinChange }: PluginManagerPageProps) {
  const manager = api ?? window.api
  const [plugins, setPlugins] = useState<InstalledPlugin[]>([])
  const [updates, setUpdates] = useState<PluginCatalogUpdate[]>([])
  const [builtins, setBuiltins] = useState<BuiltinCapability[]>([])
  const [builtinDrafts, setBuiltinDrafts] = useState<Record<string, PluginSettingValues>>({})
  /** 当前选中的条目：内置能力 ID 或已安装插件 ID。 */
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [settingsDraft, setSettingsDraft] = useState<PluginSettingValues>({})
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null)
  const [templateOpen, setTemplateOpen] = useState(false)
  const [templateText, setTemplateText] = useState('')
  /** 当前 GitHub 账号已上传到社区插件板块的插件 ID，用于按钮提示与详情状态。 */
  const [uploadedIds, setUploadedIds] = useState<string[]>([])
  const auth = useCommunityGithubAuth()

  useEffect(() => {
    let alive = true
    void window.api
      .communityGithubListPlugins(1)
      .then((result) => {
        if (!alive || !result.ok) return
        setUploadedIds(
          result.items.filter((item) => item.isOwn).map((item) => item.id)
        )
      })
      .catch(() => {
        /* 离线或未配置仓库时保持“未上传”展示 */
      })
    return () => {
      alive = false
    }
  }, [auth.status.loggedIn, auth.status.login])

  const refresh = async (): Promise<InstalledPlugin[]> => {
    const list = await manager.pluginList()
    const available = await manager.pluginCheckUpdates().catch(() => [])
    const builtinList =
      typeof manager.builtinList === 'function' ? await manager.builtinList().catch(() => []) : []
    setPlugins(list)
    setUpdates(available)
    setBuiltins(builtinList)
    setBuiltinDrafts((previous) => {
      const next = { ...previous }
      for (const capability of builtinList) {
        if (!next[capability.id]) next[capability.id] = { ...capability.values }
      }
      return next
    })
    const appBuiltinList = builtinList.filter((capability) => capability.scope !== 'browser')
    const selectable = [
      ...list.map((plugin) => plugin.manifest.id),
      ...appBuiltinList.map((capability) => capability.id)
    ]
    setSelectedId((previous) =>
      previous && selectable.includes(previous)
        ? previous
        : (list[0]?.manifest.id ?? appBuiltinList[0]?.id ?? null)
    )
    return list
  }

  useEffect(() => {
    void refresh().catch(() => setPlugins([]))
  }, [])

  const selectedPlugin = useMemo(
    () => plugins.find((plugin) => plugin.manifest.id === selectedId) ?? null,
    [plugins, selectedId]
  )
  // 浏览器作用域的内置能力（文献抓取 / 文章抓取）只在内置浏览器工具栏「插件」中显示，不在应用插件页列出。
  const appBuiltins = useMemo(
    () => builtins.filter((capability) => capability.scope !== 'browser'),
    [builtins]
  )
  const selectedBuiltin = useMemo(
    () => appBuiltins.find((capability) => capability.id === selectedId) ?? null,
    [appBuiltins, selectedId]
  )
  const selectedUpdate = updates.find((update) => update.id === selectedId)

  useEffect(() => {
    setSettingsDraft(selectedPlugin?.settings ?? {})
  }, [selectedId, selectedPlugin?.settings])

  const searching = query.trim().length > 0
  const visibleBuiltins = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return appBuiltins
    return appBuiltins.filter((capability) =>
      [capability.name, capability.description, capability.surface, capability.id]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    )
  }, [appBuiltins, query])
  const visiblePlugins = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return plugins
    return plugins.filter((plugin) =>
      [
        plugin.manifest.name,
        plugin.manifest.author,
        plugin.manifest.description,
        plugin.manifest.id
      ]
        .join(' ')
        .toLowerCase()
        .includes(needle)
    )
  }, [plugins, query])
  const noMatches = searching && visibleBuiltins.length === 0 && visiblePlugins.length === 0

  // 搜索时若当前选中项被过滤掉，自动落到第一条可见结果；清空搜索后回到可用条目。
  useEffect(() => {
    const visibleIds = [
      ...visiblePlugins.map((plugin) => plugin.manifest.id),
      ...visibleBuiltins.map((capability) => capability.id)
    ]
    if (selectedId && visibleIds.includes(selectedId)) return
    if (noMatches) return
    const nextId = visiblePlugins[0]?.manifest.id ?? visibleBuiltins[0]?.id ?? null
    if (nextId !== selectedId) setSelectedId(nextId)
  }, [selectedId, visiblePlugins, visibleBuiltins, noMatches])

  const enabledPluginCount = plugins.filter((plugin) => plugin.enabled).length
  const enabledBuiltinCount = appBuiltins.filter((capability) => capability.enabled).length

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return
    setBusy(key)
    setNotice(null)
    try {
      await action()
    } catch (error) {
      setNotice({ kind: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(null)
    }
  }

  const handleInstall = () =>
    run('install', async () => {
      const result = await manager.pluginInstall()
      if (!result) return
      await refresh()
      setSelectedId(result.plugin.manifest.id)
      setNotice({
        kind: 'info',
        text: result.plugin.manifest.zotero
          ? `已导入 Zotero 插件「${result.plugin.manifest.name}」：保留元数据与 ${Object.keys(result.plugin.manifest.zotero.preferences).length} 项偏好设置，原插件脚本未执行`
          : result.updated
            ? `已更新「${result.plugin.manifest.name}」至 ${result.plugin.manifest.version}`
            : `已安装「${result.plugin.manifest.name}」`
      })
    })

  const handleUpload = () => {
    if (!selectedPlugin) {
      setNotice({ kind: 'error', text: '请先在左侧选中一个已安装的插件，再上传到社区。' })
      return
    }
    if (!auth.status.loggedIn) {
      setNotice({
        kind: 'info',
        text: '上传插件到社区需要先登录，请在弹窗中完成登录后再点击「上传插件」。'
      })
      void auth.startLogin()
      return
    }
    const wasUploaded = uploadedIds.includes(selectedPlugin.manifest.id)
    void run('upload', async () => {
      const result = await publishPluginToCommunity(selectedPlugin)
      if (!result.ok || !result.item) {
        if (result.authRequired) void auth.startLogin()
        setNotice({ kind: 'error', text: result.error || '上传插件失败，请检查网络后重试。' })
        return
      }
      const entry = result.item
      setUploadedIds((previous) =>
        previous.includes(entry.id) ? previous : [...previous, entry.id]
      )
      setNotice({
        kind: 'info',
        text: `${wasUploaded ? '已更新' : '已上传'}「${entry.name}」到社区插件板块（分类：${entry.category}）`
      })
    })
  }

  const handleCheckUpdates = () =>
    run('updates', async () => {
      const found = await manager.pluginCheckUpdates()
      setUpdates(found)
      setNotice({
        kind: 'info',
        text: found.length ? `发现 ${found.length} 个插件有可用更新` : '没有发现可用更新'
      })
    })

  const handleTemplate = () =>
    run('template', async () => {
      setTemplateText(await manager.pluginManifestTemplate())
      setTemplateOpen((previous) => !previous)
    })

  const handleToggle = (plugin: InstalledPlugin) =>
    run(`toggle:${plugin.manifest.id}`, async () => {
      const next = await manager.pluginSetEnabled(plugin.manifest.id, !plugin.enabled)
      await refresh()
      setSelectedId(next.manifest.id)
      setNotice({ kind: 'info', text: next.enabled ? '插件已启用' : '插件已禁用' })
    })

  const handleUninstall = (plugin: InstalledPlugin) =>
    run(`uninstall:${plugin.manifest.id}`, async () => {
      if (!window.confirm(`确定卸载「${plugin.manifest.name}」？其配置也会一并删除。`)) return
      await manager.pluginUninstall(plugin.manifest.id)
      await refresh()
      setNotice({ kind: 'info', text: '插件已卸载' })
    })

  const handleSaveSettings = () =>
    run('settings', async () => {
      if (!selectedPlugin) return
      await manager.pluginSaveSettings(selectedPlugin.manifest.id, settingsDraft)
      await refresh()
      setNotice({ kind: 'info', text: '设置已保存' })
    })

  const updateBuiltinDraft = (id: string, key: string, value: string | boolean | number) => {
    setBuiltinDrafts((previous) => ({
      ...previous,
      [id]: { ...(previous[id] ?? {}), [key]: value }
    }))
  }

  const handleBuiltinToggle = (capability: BuiltinCapability) =>
    run(`builtin-toggle:${capability.id}`, async () => {
      const next = await manager.builtinSetEnabled(capability.id, !capability.enabled)
      setBuiltins((previous) => previous.map((item) => (item.id === next.id ? next : item)))
      onBuiltinChange?.()
      setNotice({
        kind: 'info',
        text: next.enabled
          ? `已启用「${next.name}」，${next.surface}中会显示入口`
          : `已禁用「${next.name}」`
      })
    })

  const handleBuiltinSave = (capability: BuiltinCapability) =>
    run(`builtin-save:${capability.id}`, async () => {
      const values = builtinDrafts[capability.id] ?? capability.values
      const next = await manager.builtinSaveSettings(capability.id, values)
      setBuiltins((previous) => previous.map((item) => (item.id === next.id ? next : item)))
      setBuiltinDrafts((previous) => ({ ...previous, [next.id]: { ...next.values } }))
      onBuiltinChange?.()
      setNotice({ kind: 'info', text: `「${next.name}」设置已保存` })
    })

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice({ kind: 'info', text: '已复制到剪贴板' })
    } catch {
      setNotice({ kind: 'error', text: '复制失败，请手动选中文本复制。' })
    }
  }

  const settingsChanged = selectedPlugin
    ? JSON.stringify(settingsDraft) !== JSON.stringify(selectedPlugin.settings)
    : false

  const renderBuiltinDetail = (capability: BuiltinCapability) => {
    const draft = builtinDrafts[capability.id] ?? capability.values
    const changed = JSON.stringify(draft) !== JSON.stringify(capability.values)
    return (
      <div className="cw-plugins-detail-card cw-builtin-detail" data-builtin-id={capability.id}>
        <div className="cw-plugins-detail-top">
          <div className="cw-plugins-detail-title">
            <PluginAvatar fallbackName={capability.name} large className="cw-plugins-avatar" />
            <div>
              <h2>{capability.name}</h2>
              <p>
                内置能力 · v{capability.version} · {capability.surface}
              </p>
            </div>
          </div>
          <button
            type="button"
            className={`cw-builtin-toggle ${capability.enabled ? 'on' : ''}`}
            role="switch"
            aria-checked={capability.enabled}
            disabled={busy !== null}
            onClick={() => {
              void handleBuiltinToggle(capability)
            }}
          >
            {capability.enabled ? '已启用' : '已禁用'}
          </button>
        </div>

        <p className="cw-plugins-description">{capability.description}</p>

        <table className="settings-meta cw-plugins-meta">
          <tbody>
            <tr>
              <th>类型</th>
              <td>内置能力（随软件提供，不加载外部脚本）</td>
            </tr>
            <tr>
              <th>状态</th>
              <td>{capability.enabled ? '已启用' : '已禁用'}</td>
            </tr>
            <tr>
              <th>版本</th>
              <td>v{capability.version}</td>
            </tr>
            <tr>
              <th>显示位置</th>
              <td>{capability.surface}</td>
            </tr>
          </tbody>
        </table>

        {capability.settings.length > 0 && (
          <div className="cw-plugins-section-block cw-builtin-settings">
            <h3>能力设置</h3>
            <div className="cw-plugins-settings">
              <SettingFields
                definitions={capability.settings}
                values={draft}
                onChange={(key, value) => updateBuiltinDraft(capability.id, key, value)}
              />
            </div>
            <button
              type="button"
              className="cw-plugins-primary"
              disabled={!changed || busy !== null}
              onClick={() => {
                void handleBuiltinSave(capability)
              }}
            >
              保存设置
            </button>
          </div>
        )}

        <div className="cw-plugins-footer">
          <span>
            内置能力 {appBuiltins.length} 项，已启用 {enabledBuiltinCount}{' '}
            项（内置浏览器插件在浏览器工具栏「插件」中管理）
          </span>
        </div>
      </div>
    )
  }

  const renderPluginDetail = (plugin: InstalledPlugin) => {
    const uploaded = uploadedIds.includes(plugin.manifest.id)
    const zotero = plugin.manifest.zotero
    const allSettingDefs = plugin.manifest.settings ?? []
    return (
      <div className="cw-plugins-detail-card cw-plugin-detail">
        <div className="cw-plugins-detail-top">
          <div className="cw-plugins-detail-title">
            <PluginAvatar
              id={plugin.manifest.id}
              fallbackName={plugin.manifest.name}
              large
              className="cw-plugins-avatar"
            />
            <div>
              <h2>{plugin.manifest.name}</h2>
              <p>
                {plugin.manifest.id} · v{plugin.manifest.version} ·{' '}
                {plugin.manifest.author || '未署名'}
              </p>
            </div>
          </div>
          {plugin.manifest.homepage && (
            <button
              type="button"
              onClick={() => void manager.pluginOpenHomepage(plugin.manifest.id)}
            >
              打开主页
            </button>
          )}
        </div>

        {plugin.error && <div className="cw-plugins-error">清单读取失败：{plugin.error}</div>}
        {zotero && (
          <div className="cw-plugins-zotero-note">
            <strong>Zotero 插件（仅导入元数据）</strong>
            <span>原插件脚本不执行，仅保留 .xpi 与 {Object.keys(zotero.preferences).length} 项偏好。</span>
          </div>
        )}
        {selectedUpdate && (
          <div className="cw-plugins-update">
            <strong>发现新版本 {selectedUpdate.version}</strong>
            {selectedUpdate.notes && <span> · {selectedUpdate.notes}</span>}
            <span>。选择新版本清单文件后通过「安装插件…」更新。</span>
          </div>
        )}

        <p className="cw-plugins-description">{plugin.manifest.description || '暂无描述'}</p>

        <table className="settings-meta cw-plugins-meta">
          <tbody>
            <tr>
              <th>分类</th>
              <td>{plugin.manifest.category}</td>
            </tr>
            {zotero && (
              <tr>
                <th>Zotero 插件 ID</th>
                <td>{zotero.addonId}</td>
              </tr>
            )}
            {zotero && (
              <tr>
                <th>兼容性</th>
                <td>
                  仅元数据导入（原插件脚本未执行）
                  {zotero.minVersion || zotero.maxVersion
                    ? ` · 原要求 Zotero ${zotero.minVersion ?? '*'} – ${zotero.maxVersion ?? '*'}`
                    : ''}
                </td>
              </tr>
            )}
            <tr>
              <th>状态</th>
              <td>{plugin.enabled ? '已启用' : '已禁用'}</td>
            </tr>
            <tr>
              <th>安装时间</th>
              <td>{formatDate(plugin.installedAt)}</td>
            </tr>
            <tr>
              <th>更新时间</th>
              <td>{formatDate(plugin.updatedAt)}</td>
            </tr>
            <tr>
              <th>最低版本</th>
              <td>{plugin.manifest.minAppVersion || '不限'}</td>
            </tr>
            <tr>
              <th>社区状态</th>
              <td>{uploaded ? '已上传到社区插件板块' : '未上传'}</td>
            </tr>
          </tbody>
        </table>

        {zotero && zotero.runtimeApis.length > 0 && (
          <table className="settings-meta cw-plugins-meta cw-plugins-zotero-apis">
            <tbody>
              <tr>
                <th>依赖的 Zotero 接口</th>
                <td>
                  <span className="cw-plugins-tags">
                    {zotero.runtimeApis.map((api) => (
                      <span key={api} className="cw-plugins-tag">
                        {api}
                      </span>
                    ))}
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        )}

        {allSettingDefs.length > 0 && (
          <div className="cw-plugins-section-block">
            <h3>插件设置</h3>
            <div className="cw-plugins-settings">
              <SettingFields
                definitions={allSettingDefs}
                values={settingsDraft}
                onChange={(key, value) =>
                  setSettingsDraft((previous) => ({ ...previous, [key]: value }))
                }
              />
            </div>
            <button
              type="button"
              className="cw-plugins-primary"
              onClick={() => void handleSaveSettings()}
              disabled={!settingsChanged || busy !== null}
            >
              保存设置
            </button>
          </div>
        )}

        {(plugin.manifest.noteTemplates?.length ?? 0) > 0 && (
          <div className="cw-plugins-templates">
            <h3>笔记模板</h3>
            {(plugin.manifest.noteTemplates ?? []).map((template) => (
              <div key={template.name} className="cw-plugins-template-card">
                <div className="cw-plugins-template-head">
                  <strong>{template.name}</strong>
                  <button type="button" onClick={() => void copyText(template.content)}>
                    复制
                  </button>
                </div>
                <pre>{template.content}</pre>
              </div>
            ))}
          </div>
        )}

        <div className="cw-plugins-footer">
          <span>
            共 {plugins.length} 项插件，已启用 {enabledPluginCount} 项
          </span>
          <span className="cw-plugins-spacer" />
          <div className="cw-plugins-footer-actions">
            <button
              type="button"
              onClick={() => void handleToggle(plugin)}
              disabled={busy !== null}
            >
              {plugin.enabled ? '禁用' : '启用'}
            </button>
            <button
              type="button"
              className="cw-plugins-danger"
              onClick={() => void handleUninstall(plugin)}
              disabled={busy !== null}
            >
              卸载
            </button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <section className="settings-page cw-plugins" aria-label="插件管理">
      <header className="settings-header cw-plugins-header">
        <h1>插件</h1>
        <div className="cw-plugins-header-actions">
          {auth.status.loggedIn ? (
            <span className="cw-plugins-github-status">
              已登录：@{auth.status.login}
              <button type="button" onClick={() => void auth.logout()}>
                退出
              </button>
            </span>
          ) : (
            <button type="button" onClick={() => void auth.startLogin()}>
              登录 GitHub
            </button>
          )}
          <button type="button" onClick={() => void handleTemplate()}>
            清单格式
          </button>
          <button type="button" onClick={() => void handleCheckUpdates()} disabled={busy !== null}>
            检查更新
          </button>
          <button
            type="button"
            className="cw-plugins-primary"
            onClick={() => void handleInstall()}
            disabled={busy !== null}
          >
            安装插件…
          </button>
        </div>
      </header>

      {notice && (
        <div className={`cw-plugins-notice ${notice.kind}`} role="status">
          <span>{notice.text}</span>
          <button type="button" aria-label="关闭提示" onClick={() => setNotice(null)}>
            ×
          </button>
        </div>
      )}

      {/* 与设置页一致的左右双栏：左侧统一列表（内置能力 + 已安装插件），右侧详情面板（更宽）。 */}
      <div className="settings-layout cw-plugins-layout">
        <nav className="settings-nav cw-plugins-nav" aria-label="插件列表">
          <div className="cw-plugins-nav-search">
            <input
              className="cw-plugins-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="搜索插件"
              aria-label="搜索插件"
            />
          </div>

          <div className="cw-plugins-nav-list">
            {noMatches ? (
              <div className="cw-plugins-nav-empty">没有匹配「{query.trim()}」的条目</div>
            ) : (
              <>
                {visibleBuiltins.length > 0 && (
                  <section className="cw-plugins-group" aria-label="内置能力">
                    <div className="cw-plugins-group-title">
                      <span>内置能力</span>
                      <span className="cw-plugins-group-count">{visibleBuiltins.length}</span>
                    </div>
                    {visibleBuiltins.map((capability) => (
                      <button
                        key={capability.id}
                        type="button"
                        role="row"
                        title={`${capability.name} · v${capability.version} · ${capability.surface}`}
                        className={`settings-nav-item cw-plugins-row ${selectedId === capability.id ? 'active' : ''}`}
                        onClick={() => setSelectedId(capability.id)}
                      >
                        <PluginAvatar
                          fallbackName={capability.name}
                          className="cw-plugins-avatar"
                        />
                        <span className="cw-plugins-nav-item-text">
                          <strong>{capability.name}</strong>
                          <small>{capability.surface}</small>
                        </span>
                        <span
                          className={`cw-plugins-nav-dot ${capability.enabled ? 'on' : 'off'}`}
                          title={capability.enabled ? '已启用' : '已禁用'}
                        />
                      </button>
                    ))}
                  </section>
                )}

                {visiblePlugins.length > 0 && (
                  <section className="cw-plugins-group" aria-label="已安装插件">
                    <div className="cw-plugins-group-title">
                      <span>已安装插件</span>
                      <span className="cw-plugins-group-count">{visiblePlugins.length}</span>
                    </div>
                    {visiblePlugins.map((plugin) => {
                      const update = updates.find((item) => item.id === plugin.manifest.id)
                      return (
                        <button
                          key={plugin.manifest.id}
                          type="button"
                          role="row"
                          title={`${plugin.manifest.name} · v${plugin.manifest.version}${update ? ' · 可更新' : ''}`}
                          className={`settings-nav-item cw-plugins-row ${selectedId === plugin.manifest.id ? 'active' : ''}`}
                          onClick={() => setSelectedId(plugin.manifest.id)}
                        >
                          <PluginAvatar
                            id={plugin.manifest.id}
                            fallbackName={plugin.manifest.name}
                            className="cw-plugins-avatar"
                          />
                          <span className="cw-plugins-nav-item-text">
                            <strong>{plugin.manifest.name}</strong>
                            <small>
                              v{plugin.manifest.version}
                              {plugin.manifest.zotero ? ' · Zotero 导入' : ''}
                              {update ? ' · 可更新' : ''}
                            </small>
                          </span>
                          <span
                            className={`cw-plugins-nav-dot ${plugin.enabled ? 'on' : 'off'}`}
                            title={plugin.enabled ? '已启用' : '已禁用'}
                          />
                        </button>
                      )
                    })}
                  </section>
                )}
              </>
            )}
          </div>

          <button
            type="button"
            className="cw-plugins-nav-upload"
            onClick={handleUpload}
            disabled={busy !== null}
            title={
              selectedPlugin
                ? `${uploadedIds.includes(selectedPlugin.manifest.id) ? '重新上传并更新' : '上传'}「${selectedPlugin.manifest.name}」到社区插件板块`
                : '先在左侧选中一个已安装的插件，再上传到社区插件板块'
            }
          >
            ↑ 上传插件
          </button>
        </nav>

        <div className="settings-panel cw-plugins-panel">
          {noMatches ? (
            <div className="cw-plugins-empty">
              <div className="cw-plugins-empty-mark">P</div>
              <strong>没有匹配的插件</strong>
              <span>没有找到与「{query.trim()}」匹配的内置能力或已安装插件。</span>
              <button type="button" onClick={() => setQuery('')}>
                清空搜索
              </button>
            </div>
          ) : selectedBuiltin ? (
            renderBuiltinDetail(selectedBuiltin)
          ) : selectedPlugin ? (
            renderPluginDetail(selectedPlugin)
          ) : (
            <div className="cw-plugins-empty">
              <div className="cw-plugins-empty-mark">P</div>
              <strong>还没有安装插件</strong>
            </div>
          )}

          {templateOpen && (
            <div className="cw-plugins-manifest-help">
              <div className="cw-plugins-help-head">
                <div>
                  <h3>插件清单格式（manifest.json）</h3>
                  <p>保存为 JSON 文件或放入含 manifest.json 的目录，再点右上角「安装插件…」。</p>
                </div>
                <div className="cw-plugins-help-actions">
                  <button type="button" onClick={() => void copyText(templateText)}>
                    复制模板
                  </button>
                  <button type="button" onClick={() => setTemplateOpen(false)}>
                    收起
                  </button>
                </div>
              </div>
              <pre>{templateText}</pre>
              <p className="cw-plugins-help-foot">
                更新源位于用户数据目录的 plugins/catalog.json：
                {'{ "updates": [{ "id": "插件 ID", "version": "新版本", "notes": "说明" }] }'}。
              </p>
            </div>
          )}
        </div>
      </div>

      {auth.error && !auth.login && (
        <div className="cw-plugins-notice error" role="alert">
          <span>{auth.error}</span>
          <button type="button" aria-label="关闭提示" onClick={auth.clearError}>
            ×
          </button>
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
