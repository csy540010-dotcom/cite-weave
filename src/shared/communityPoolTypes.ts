/**
 * 社区共享池类型（主进程 ⇄ 渲染层）。
 *
 * 「社区共享池」把社区上传的插件 / 笔记模板 / 讨论 / 回复以独立 JSON 条目文件的形式
 * 放进一个共享 WebDAV 目录（如坚果云）。每个条目一个文件，上传互不覆盖，读取时合并；
 * 不需要自建服务器，任何支持 WebDAV 的网盘都能当共享池。
 */
export type CommunityPoolItemKind = 'plugin' | 'template' | 'post' | 'reply' | 'delete'

export type CommunityPoolItem = {
  kind: CommunityPoolItemKind
  id: string
  updatedAt: string
  /** 条目载荷；kind='delete' 时为 { targetKind, targetId } */
  data: Record<string, unknown>
}

export type CommunityPoolConfig = {
  /** 是否启用共享池；未启用时上传仅保存在本机。 */
  enabled: boolean
  url: string
  username: string
  /** 网盘应用密码（坚果云需使用应用密码），仅保存在本机 userData。 */
  password: string
  remoteDir: string
}

export type CommunityPoolStatus = {
  configured: boolean
  enabled: boolean
  remoteDir: string
  lastPullAt?: string
  lastPushAt?: string
  lastError?: string
}

export type CommunityPoolTestResult = {
  ok: boolean
  message: string
}

export type CommunityPoolPullResult = {
  ok: boolean
  items: CommunityPoolItem[]
  message: string
  syncedAt?: string
}

export type CommunityPoolPushResult = {
  ok: boolean
  message: string
  pushed?: number
}

export const COMMUNITY_POOL_DEFAULT_URL = 'https://dav.jianguoyun.com/dav/'
export const COMMUNITY_POOL_DEFAULT_DIR = 'CiteWeave-Community'
