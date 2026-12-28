import { isOfficialPluginId, type PluginManifest } from '../../shared/pluginTypes'
import { normalizeManifest } from './pluginStore'

const owner = 'csy540010-dotcom'
const repo = owner + '/cite-weave'
const pageSize = 20

export function readPluginIssue(issue: {
  user?: { login?: string }
  pull_request?: unknown
  body?: string
}): PluginManifest | null {
  // Only owner-published copies: submitters can edit their own Issues after review.
  if (issue?.user?.login !== owner || issue.pull_request || typeof issue.body !== 'string') return null
  const body = issue.body.trim()
  if (body.length > 64000) return null
  try {
    const raw = JSON.parse(body.replace(/^`{3}json\s*([\s\S]*?)\s*`{3}$/i, '$1'))
    const manifest = normalizeManifest(raw)
    if (manifest.zotero || isOfficialPluginId(manifest.id) || manifest.id.startsWith('official.')) return null
    return manifest
  } catch {
    return null
  }
}

export async function listPublicPlugins(page: number) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 1000) throw new Error('无效页码')
  const url = new URL('https://api.github.com/repos/' + repo + '/issues')
  url.search = new URLSearchParams({
    labels: 'cw-plugin', creator: owner, state: 'open', per_page: String(pageSize), page: String(page)
  }).toString()
  const res = await fetch(url, {
    signal: AbortSignal.timeout(12000), redirect: 'error',
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CiteWeave' }
  })
  if (!res.ok) throw new Error('GitHub HTTP ' + res.status)
  const entries = await res.json()
  if (!Array.isArray(entries)) throw new Error('GitHub 返回格式异常')
  return {
    plugins: entries.map(readPluginIssue).filter((m): m is PluginManifest => !!m),
    more: entries.length === pageSize
  }
}
