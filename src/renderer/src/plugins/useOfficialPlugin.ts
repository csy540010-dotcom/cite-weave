import { useEffect, useState } from 'react'
import type { InstalledPlugin, PluginSettingValues } from '../../../shared/pluginTypes'

/** 读取某个官方可选插件的安装/启用状态与设置；插件变化后立即刷新。 */
export function useOfficialPlugin(pluginId: string): {
  plugin: InstalledPlugin | undefined
  enabled: boolean
  settings: PluginSettingValues
} {
  const [plugin, setPlugin] = useState<InstalledPlugin | undefined>()
  useEffect(() => {
    let alive = true
    const refresh = () => {
      void window.api.pluginList().then((list) => {
        if (alive) setPlugin(list.find((item) => item.manifest.id === pluginId))
      }).catch(() => undefined)
    }
    refresh()
    const off = window.api.onPluginsChanged(refresh)
    window.addEventListener('focus', refresh)
    return () => {
      alive = false
      off()
      window.removeEventListener('focus', refresh)
    }
  }, [pluginId])
  return {
    plugin,
    enabled: Boolean(plugin?.enabled && !plugin.error),
    settings: plugin?.settings ?? {}
  }
}
