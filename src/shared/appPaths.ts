export type AppPathsInfo = {
  /** 程序所在目录（开发环境为源码目录）。 */
  appPath: string
  /** 用户数据目录（文献、缓存、插件等默认位置）。 */
  userDataPath: string
  /** 用户数据默认目录（可随时迁回）。 */
  defaultUserDataPath: string
  /** 用户数据目录是否已改为自定义位置。 */
  userDataCustom: boolean
  /** 上次用户数据迁移的结果提示（读取后清除）。 */
  userDataNotice?: string
  /** 上次迁移结果类型。 */
  userDataNoticeType?: 'success' | 'error'
  /** 可执行文件完整路径。 */
  exePath: string
  /** 当前资源下载目录。 */
  downloadDir: string
  /** 是否为自定义下载目录。 */
  downloadDirCustom: boolean
}
