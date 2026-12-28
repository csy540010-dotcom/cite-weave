import { OFFICIAL_PLUGIN_IDS } from '../../../shared/pluginTypes'
import './pluginIcons.css'

export type OfficialPluginIconName = 'link' | 'reader' | 'launcher' | 'macro'

const OFFICIAL_ICON_BY_ID: Record<string, OfficialPluginIconName> = {
  [OFFICIAL_PLUGIN_IDS.linkToMarkdown]: 'link',
  [OFFICIAL_PLUGIN_IDS.linkReader]: 'reader',
  [OFFICIAL_PLUGIN_IDS.desktopLauncher]: 'launcher',
  [OFFICIAL_PLUGIN_IDS.citationMacroHelper]: 'macro'
}

/** 官方插件使用专属图标；第三方插件或内置能力没有专属图标时回退到首字母。 */
export function officialPluginIconName(id?: string): OfficialPluginIconName | null {
  if (!id) return null
  return OFFICIAL_ICON_BY_ID[id] ?? null
}

export function PluginGlyph({
  name,
  size = 18
}: {
  name: OfficialPluginIconName
  size?: number
}) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.8,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true
  }

  if (name === 'link') {
    return (
      <svg {...common}>
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
      </svg>
    )
  }
  if (name === 'reader') {
    return (
      <svg {...common}>
        <path d="M4 3.5h9l4 4V20a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5V4a.5.5 0 0 1 .5-.5z" />
        <path d="M13 3.5V8h4" />
        <path d="M7 11.5h6" />
        <path d="M7 15h4" />
        <path d="M18.2 11.2l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (name === 'launcher') {
    return (
      <svg {...common}>
        <rect x="3" y="4" width="18" height="12" rx="2" />
        <path d="M8 20h8" />
        <path d="M12 16v4" />
      </svg>
    )
  }
  if (name === 'macro') {
    return (
      <svg {...common}>
        <path d="M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5z" />
        <path d="M14 3.5V8h4" />
        <path d="m8.4 10.5 1 5.2 2.6-3.4 2.6 3.4 1-5.2" />
      </svg>
    )
  }
  return (
    <svg {...common}>
      <path d="M6 3.5h8l4 4V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5z" />
      <path d="M14 3.5V8h4" />
      <path d="M8.5 11h7" />
      <path d="M8.5 14h7" />
      <path d="M8.5 17h4" />
    </svg>
  )
}

export function PluginAvatar({
  id,
  fallbackName,
  large = false,
  className = ''
}: {
  id?: string
  fallbackName: string
  large?: boolean
  /** 无专属图标时复用的首字母头像样式类（例如 cw-plugins-avatar）。 */
  className?: string
}) {
  const icon = officialPluginIconName(id)
  if (!icon) {
    return (
      <span className={`${className} ${large ? 'large' : ''}`} aria-hidden="true">
        {fallbackName.trim().charAt(0).toUpperCase() || 'P'}
      </span>
    )
  }
  return (
    <span
      className={`plugin-glyph-avatar ${large ? 'large' : ''}`}
      data-icon={icon}
      title={fallbackName}
      aria-hidden="true"
    >
      <PluginGlyph name={icon} size={large ? 22 : 18} />
    </span>
  )
}
