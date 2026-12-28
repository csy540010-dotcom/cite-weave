import type { RightTool } from './browserTools'
import { RailIcon } from './browserTools'

export type { RightTool } from './browserTools'

/**
 * 右侧竖排按钮条：信息 / 浏览器为常驻项，AI 与官方插件入口按上下文和插件状态显示。
 * 收藏·历史·推荐、插件、下载已收进浏览器面板内部工具栏（见 BrowserTools）。
 */
export default function RightToolRail({
  mode,
  showDetail = true,
  showAi = false,
  showLauncher = false,
  showLinkImport = false,
  showLinkReader = false,
  onSelect,
  onOpenPlugins: _onOpenPlugins,
  onNavigate: _onNavigate
}: {
  mode: RightTool | null
  showDetail?: boolean
  /** 阅读器内显示 AI助手入口（需要当前打开的文献作为上下文）。 */
  showAi?: boolean
  /** 官方可选插件安装并启用后显示入口。 */
  showLauncher?: boolean
  showLinkImport?: boolean
  showLinkReader?: boolean
  onSelect: (mode: RightTool) => void
  onOpenPlugins?: () => void
  onNavigate?: (input: string) => void
}) {
  void _onOpenPlugins
  void _onNavigate
  return (
    <div className="right-sidebar-rail cw-tool-rail" role="tablist" aria-orientation="vertical">
      {showDetail && (
        <button
          type="button"
          className={`right-sidebar-tab ${mode === 'detail' ? 'active' : ''}`}
          title="信息"
          aria-label="信息"
          onClick={() => onSelect('detail')}
        >
          <RailIcon name="info" />
        </button>
      )}
      <button
        type="button"
        className={`right-sidebar-tab ${mode === 'browser' ? 'active' : ''}`}
        title="浏览器"
        aria-label="浏览器"
        onClick={() => onSelect('browser')}
      >
        <RailIcon name="browser" />
      </button>
      {showAi && (
        <button
          type="button"
          className={`right-sidebar-tab cw-tool-rail-ai ${mode === 'ai' ? 'active' : ''}`}
          title="AI助手"
          aria-label="AI助手"
          onClick={() => onSelect('ai')}
        >
          <RailIcon name="ai" />
        </button>
      )}
      {showLauncher && (
        <button
          type="button"
          className={`right-sidebar-tab ${mode === 'launcher' ? 'active' : ''}`}
          title="桌面启动器"
          aria-label="桌面启动器"
          onClick={() => onSelect('launcher')}
        >
          <RailIcon name="launcher" />
        </button>
      )}
      {showLinkImport && (
        <button
          type="button"
          className={`right-sidebar-tab ${mode === 'linkImport' ? 'active' : ''}`}
          title="链接转资料"
          aria-label="链接转资料"
          onClick={() => onSelect('linkImport')}
        >
          <RailIcon name="linkImport" />
        </button>
      )}
      {showLinkReader && (
        <button
          type="button"
          className={`right-sidebar-tab ${mode === 'linkReader' ? 'active' : ''}`}
          title="链接解读"
          aria-label="链接解读"
          onClick={() => onSelect('linkReader')}
        >
          <RailIcon name="linkReader" />
        </button>
      )}
    </div>
  )
}
