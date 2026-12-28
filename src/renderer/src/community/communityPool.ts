/**
 * 社区共享池（渲染层封装）。
 *
 * - 主进程负责真正的 WebDAV 读写（见 src/main/community/communityPool.ts），
 *   这里缓存最近一次拉取到的共享池条目（localStorage），并在变化时广播事件；
 * - 本机发布（插件 / 模板 / 讨论 / 回复）后同时把条目推送到共享池：已配置时别人
 *   刷新即可看到，未配置时静默失败，保持「仅本机可见」的旧行为。
 */
import type {
  CommunityPoolConfig,
  CommunityPoolItem,
  CommunityPoolItemKind,
  CommunityPoolPullResult,
  CommunityPoolPushResult,
  CommunityPoolStatus
} from '../../../shared/communityPoolTypes'

const POOL_CACHE_KEY = 'citeweave.community.pool.v1'
export const COMMUNITY_POOL_EVENT = 'citeweave:community-pool-changed'

type PoolCache = {
  syncedAt?: string
  items: CommunityPoolItem[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function normalizeItem(raw: unknown): CommunityPoolItem | null {
  if (!isRecord(raw)) return null
  const kind = raw.kind
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (
    !['plugin', 'template', 'post', 'reply', 'delete'].includes(String(kind)) ||
    !id
  ) {
    return null
  }
  return {
    kind: kind as CommunityPoolItemKind,
    id,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : '',
    data: isRecord(raw.data) ? raw.data : {}
  }
}

function itemKey(item: Pick<CommunityPoolItem, 'kind' | 'id'>): string {
  return `${item.kind}:${item.id}`
}

function readCache(): PoolCache {
  try {
    const raw = window.localStorage.getItem(POOL_CACHE_KEY)
    if (!raw) return { items: [] }
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed) || !Array.isArray(parsed.items)) return { items: [] }
    return {
      syncedAt: typeof parsed.syncedAt === 'string' ? parsed.syncedAt : undefined,
      items: parsed.items
        .map(normalizeItem)
        .filter((item): item is CommunityPoolItem => item !== null)
    }
  } catch {
    return { items: [] }
  }
}

function writeCache(cache: PoolCache): void {
  try {
    window.localStorage.setItem(POOL_CACHE_KEY, JSON.stringify(cache))
  } catch {
    /* ignore */
  }
  try {
    window.dispatchEvent(new CustomEvent(COMMUNITY_POOL_EVENT))
  } catch {
    /* ignore */
  }
}

/** 合并条目：同一 kind:id 保留 updatedAt 更新的一条。 */
export function mergePoolItems(
  incoming: CommunityPoolItem[],
  options: { replace?: boolean } = {}
): CommunityPoolItem[] {
  const cache = readCache()
  const map = new Map<string, CommunityPoolItem>()
  if (!options.replace) {
    cache.items.forEach((item) => map.set(itemKey(item), item))
  }
  for (const raw of incoming) {
    const item = normalizeItem(raw)
    if (!item) continue
    const key = itemKey(item)
    const existing = map.get(key)
    if (!existing || String(item.updatedAt) >= String(existing.updatedAt)) {
      map.set(key, item)
    }
  }
  const items = Array.from(map.values()).sort((a, b) =>
    String(b.updatedAt).localeCompare(String(a.updatedAt))
  )
  writeCache({ syncedAt: cache.syncedAt, items })
  return items
}

export function getPoolSyncedAt(): string | undefined {
  return readCache().syncedAt
}

/** 共享池里某类条目（不含墓碑）。 */
export function getPoolItems<K extends CommunityPoolItemKind>(
  kind: K
): CommunityPoolItem[] {
  return readCache()
    .items.filter((item) => item.kind === kind)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
}

/** 已删除条目的集合，元素形如 `post:xxx` / `reply:yyy`。 */
export function getPoolDeletedKeys(): Set<string> {
  const set = new Set<string>()
  for (const item of readCache().items) {
    if (item.kind !== 'delete') continue
    const targetKind = String(item.data.targetKind ?? '')
    const targetId = String(item.data.targetId ?? '')
    if (targetKind && targetId) set.add(`${targetKind}:${targetId}`)
  }
  return set
}

export function subscribeCommunityPool(listener: () => void): () => void {
  const handler = (): void => listener()
  window.addEventListener(COMMUNITY_POOL_EVENT, handler)
  window.addEventListener('storage', handler)
  return () => {
    window.removeEventListener(COMMUNITY_POOL_EVENT, handler)
    window.removeEventListener('storage', handler)
  }
}

function api(): Window['api'] | undefined {
  return typeof window !== 'undefined' ? window.api : undefined
}

export async function getCommunityPoolStatus(): Promise<CommunityPoolStatus | null> {
  try {
    if (typeof api()?.communityPoolStatus !== 'function') return null
    return await api()!.communityPoolStatus()
  } catch {
    return null
  }
}

export async function getCommunityPoolConfig(): Promise<CommunityPoolConfig | null> {
  try {
    if (typeof api()?.communityPoolGetConfig !== 'function') return null
    return await api()!.communityPoolGetConfig()
  } catch {
    return null
  }
}

export async function saveCommunityPoolConfig(
  config: Partial<CommunityPoolConfig>
): Promise<CommunityPoolConfig | null> {
  try {
    if (typeof api()?.communityPoolSetConfig !== 'function') return null
    return await api()!.communityPoolSetConfig(config)
  } catch {
    return null
  }
}

export async function testCommunityPool(
  config?: Partial<CommunityPoolConfig>
): Promise<{ ok: boolean; message: string }> {
  try {
    if (typeof api()?.communityPoolTest !== 'function') {
      return { ok: false, message: '当前版本不支持社区共享池。' }
    }
    return await api()!.communityPoolTest(config)
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** 从共享池拉取全部条目并合并进本地缓存。 */
export async function pullCommunityPool(): Promise<CommunityPoolPullResult> {
  try {
    if (typeof api()?.communityPoolPull !== 'function') {
      return { ok: false, items: [], message: '当前版本不支持社区共享池。' }
    }
    const result = await api()!.communityPoolPull()
    if (result.ok) {
      mergePoolItems(result.items)
      const next = readCache()
      writeCache({ syncedAt: result.syncedAt, items: next.items })
    }
    return result
  } catch (error) {
    return { ok: false, items: [], message: error instanceof Error ? error.message : String(error) }
  }
}

/** 推送一个条目到共享池；未启用/未配置时返回 ok:false（静默降级为本机模式）。 */
export async function pushCommunityPoolItem(
  kind: CommunityPoolItemKind,
  id: string,
  data: Record<string, unknown>
): Promise<CommunityPoolPushResult> {
  const item: CommunityPoolItem = {
    kind,
    id,
    updatedAt: new Date().toISOString(),
    data
  }
  // 先并入本地缓存，界面立即显示；远端失败也不影响本机使用。
  mergePoolItems([item])
  try {
    if (typeof api()?.communityPoolPush !== 'function') {
      return { ok: false, message: '当前版本不支持社区共享池。' }
    }
    const result = await api()!.communityPoolPush([item])
    if (!result.ok) {
      console.info('[community-pool] 未同步到共享池：', result.message)
    }
    return result
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) }
  }
}

/** 删除共享池条目：写入墓碑条目，其他人拉取后也会隐藏。 */
export async function removeCommunityPoolItem(
  targetKind: CommunityPoolItemKind,
  targetId: string
): Promise<CommunityPoolPushResult> {
  return pushCommunityPoolItem('delete', `${targetKind}:${targetId}`, {
    targetKind,
    targetId
  })
}

export type CommunityPack = {
  app: 'CiteWeave'
  pack: 'community'
  version: number
  exportedAt: string
  items: CommunityPoolItem[]
}

/** 导出共享池缓存为数据包（离线互传兜底）。 */
export function buildCommunityPack(): CommunityPack {
  return {
    app: 'CiteWeave',
    pack: 'community',
    version: 1,
    exportedAt: new Date().toISOString(),
    items: readCache().items
  }
}

/** 导入数据包：合并进本地缓存，返回导入条数。 */
export function importCommunityPack(raw: unknown): { ok: boolean; count: number; message: string } {
  if (!isRecord(raw) || !Array.isArray(raw.items)) {
    return { ok: false, count: 0, message: '不是有效的 CiteWeave 社区数据包' }
  }
  const items = raw.items
    .map(normalizeItem)
    .filter((item): item is CommunityPoolItem => item !== null)
  if (!items.length) {
    return { ok: false, count: 0, message: '数据包里没有可用条目' }
  }
  mergePoolItems(items)
  return { ok: true, count: items.length, message: `已导入 ${items.length} 条社区内容` }
}
