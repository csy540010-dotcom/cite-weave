# CiteWeave 自建热更新服务（Expo Updates 协议 v1）

给安卓端（`android-app/`，Expo SDK 58 + `expo-updates`）用的自建 OTA 服务：**只更新 JS bundle 与静态资源，不用重新安装 APK**。
零第三方依赖，只用 Node 18+ 内置模块；发版用 `npx expo export` 导出产物后生成 manifest 并落到 `data/` 目录，服务每次请求重新读 manifest，**发布后不用重启服务**。

## 目录与文件

```
tools/ota-server/
├── protocol.mjs     协议 v1 纯函数（manifest 构造、响应头、内容协商、selectUpdate），可被 node:test 直接 import
├── server.mjs       热更新服务（GET /manifest、/assets/<file>、/health）
├── publish.mjs      发版脚本（导出 → 复制资产 → 原子写 manifest）
├── package.json     npm start / npm publish（node server.mjs / node publish.mjs）
├── README.md        本文件
└── data/            发布数据（不入库，.gitignore 已忽略）
    └── <runtimeVersion>/
        ├── manifest.json
        └── assets/<sha256-base64url>.<ext>
```

## 原理与协议要点

- 协议：Expo Updates v1（https://docs.expo.dev/technical-specs/expo-updates-1/ ）。客户端（`expo-updates` 58.0.25 Android）请求 `GET <url>`，带 `expo-platform: android`、`expo-runtime-version: <runtimeVersion>`、`accept: multipart/mixed,application/expo+json,application/json`、`expo-current-update-id` 等头。
- `GET /manifest` 返回：
  - `200` + JSON manifest，响应头：`expo-protocol-version: 1`、`expo-sfv-version: 0`、`expo-manifest-filters:`（空 SFV 字典，写空字符串）、`expo-server-defined-headers:`（同上）、`cache-control: private, max-age=0`、`content-type: application/expo+json`（或协商成 `application/json`）。
  - `204` 无可用更新（该 runtimeVersion 没发布过 / 客户端已是最新 / 缺 runtimeVersion），仍带协议头、不带 content-type。
  - `404` 平台不是 `android`；`406` Accept 不是 JSON（例如只要 `multipart/mixed` 或 `text/html`）；`405` 非 GET/HEAD。
- manifest 字段：`id`（UUID）、`createdAt`（ISO 8601）、`runtimeVersion`、`launchAsset { hash, key, contentType, url }`、`assets [{ hash, key, contentType, fileExtension, url }]`、`metadata {}`、`extra {}`。
  - `hash` 是文件内容的 SHA-256（base64url，无 `=` 填充），客户端下载资产后会校验；所以资产按内容寻址、URL 永久不可变。
  - `assets[].key` 取自 `expo export` 导出时的 Metro 资源名（即 MD5 文件名），`expo-asset` 用它把 `require()` 的图片映射到 `expo-updates` 下载到本地的文件；`launchAsset.key` 用 bundle 内容的 MD5。
  - `launchAsset.fileExtension` 按规范省略。
- `GET /assets/<file>`：从 `data/*/assets/<file>` 读取（文件名必须单段安全名，拒绝 `..` 与路径分隔符），返回 `content-type`（`.hbc`/`.js` → `application/javascript`）、`content-length`、`cache-control: public, max-age=31536000, immutable`；不存在 `404`。
- `GET /health`：`{ ok: true, runtimeVersion, updateId, createdAt, updates: [...] }`，用于探活。

## 首次部署

1. 安装 Node 18+（推荐 22）。服务本身不需要 `npm install`。
2. 在仓库根目录启动服务：

   ```bash
   npm run ota:server
   # 等价于：node tools/ota-server/server.mjs
   ```

   默认监听 `0.0.0.0:8787`（方便同局域网手机访问），数据目录 `tools/ota-server/data`。启动日志会打印本机与局域网 manifest 地址、已发布的版本。

   可用环境变量：
   - `PORT`：端口，默认 `8787`
   - `HOST`：监听地址，默认 `0.0.0.0`
   - `OTA_DATA_DIR`：数据目录，默认 `tools/ota-server/data`
   - `OTA_PUBLIC_URL`：发版时未传 `--url` 的兜底对外地址，默认 `http://127.0.0.1:$PORT`

3. 让手机能访问到该地址：
   - **同局域网**：用电脑内网 IP，例如 `http://192.168.1.10:8787`；Windows 防火墙需放行 8787 端口（或首次启动时允许 Node 的专用网络访问）。
   - **公网**：部署到有公网 IP 的服务器，建议用 Nginx/Caddy 反代并上 HTTPS（`https://ota.example.com`），APK 的 `usesCleartextTraffic=true` 也能访问 http，但公网建议 HTTPS。
   - 地址要填**服务根地址**（`http://IP:端口`）或完整的 `.../manifest`，两种写法 App 都会规范化。

4. 首次发布一个版本（见下一节），然后按「App 端设置步骤」在手机上填地址检查更新。

> 注意：APK 里默认写死的 `updates.url` 是占位地址 `http://127.0.0.1:8787/manifest`（只用于通过 expo-updates 的启动校验），真正的服务地址由 App 内「设置 → 关于 → 热更新」填写并在运行时覆盖。

## 每次发版流程

改完 JS/TS/样式/图片后，在仓库根目录执行（`--url` 填手机能访问到的服务根地址）：

```bash
npm run ota:publish -- --url http://192.168.1.10:8787
```

脚本会：在 `android-app/` 执行 `npx expo export --platform android --output-dir android-app/.tmp-ota-export` → 读取 `metadata.json` → 把 bundle 与 assets 按 `<sha256-base64url>.<ext>` 复制到 `tools/ota-server/data/<runtimeVersion>/assets/` → 生成新 manifest（新 UUID + 当前时间）原子写入 `data/<runtimeVersion>/manifest.json` → 删除临时导出目录 → 打印 updateId、文件数、总大小、manifest 地址。

常用参数：

| 参数 | 说明 |
| --- | --- |
| `--url <base>` | 手机访问服务的根地址，**不要带 `/manifest`**（写了也会自动裁掉）；默认 `OTA_PUBLIC_URL` 或 `http://127.0.0.1:8787` |
| `--runtime <v>` | 目标 runtimeVersion，默认读 `android-app/app.json` 的 `runtimeVersion` |
| `--dist <dir>` | 导出目录，默认 `android-app/.tmp-ota-export` |
| `--no-export` | 跳过导出，复用 `--dist` 已有产物（重复发布/离线测试用） |
| `--data-dir <dir>` | 数据目录，默认 `OTA_DATA_DIR` 或 `tools/ota-server/data` |
| `--keep` | 保留导出目录（默认发布完删除） |

- 服务不需要重启：下次客户端请求 `/manifest` 就读到新的 manifest。
- 每次发布都会生成新的 `updateId`，已安装的 App 启动时（或手动点「检查热更新」）会发现更新并下载，重启后生效。
- `data/` 里的旧资产不会自动清理（资产 URL 必须不可变，且老客户端可能还在下载），需要腾空间时可手动删除 `data/<runtimeVersion>/assets/` 中当前 manifest 未引用的文件。

## App 端设置步骤

1. 安装新的 release APK（本次已内置 `expo-updates`，启动即启用 OTA）。
2. 打开 App → 「设置」→ 右上角菜单/右滑打开分类 → 「关于」（默认就是此页）→ 找到「热更新」小节。
3. 在「热更新服务地址」填入 `http://<电脑或服务器 IP>:8787/manifest`（只填 `http://IP:端口` 也行，会自动补 `/manifest`）。
4. 点「保存地址」：保存到本地并立即生效，同时会立刻检查一次更新。
5. 点「检查热更新」：
   - 有更新：自动下载，下载完成后显示「新版本已下载，重启应用后生效」+「立即重启」按钮，点它重启应用即可切到新包。
   - 没更新：提示「当前已是最新版本（服务端没有该 runtimeVersion 的更新）」。
   - 失败：红字显示原因（连不上服务、HTTP 404/406、开发模式不可用等）。
6. 「启动时自动检查热更新」默认开启：之后每次冷启动会读取保存的地址 → 覆盖更新地址 → 检查并下载 → 有更新就自动重启应用生效；已经是最新版本时不会重载，不会出现「启动即重启」循环。
7. 清空地址后点「保存地址」= 取消热更新地址覆盖，回到安装包内置版本。

「当前运行」一行会显示当前加载的是「安装包内嵌版本」还是某个「热更新 <updateId>」以及更新时间，方便确认热更新是否真的生效。

## 注意事项

- **热更新只发 JS/资源**：JS bundle、样式、图片、字体等可以 OTA；原生代码、原生依赖、原生配置（`AndroidManifest`、`app.json` 的 `android` 段、`runtimeVersion`）变了必须重新打 APK。
- **升级 SDK / 改原生依赖时要升 `runtimeVersion`**：`android-app/app.json` 的 `runtimeVersion`（当前 `1.0.0`）和 `version` 要一起改并重打 APK；只接受同 `runtimeVersion` 的更新，旧 runtimeVersion 的更新不会被新 APK 加载（服务会按客户端请求的 runtime 返回 204）。`patch-android-gradle.js` 会在 prebuild 后把 `EXPO_RUNTIME_VERSION` 同步写入 AndroidManifest。
- **回滚方式**：
  - 重新发布上一版代码（`git checkout` 回旧版本后重新 `npm run ota:publish -- --url ...`），新 manifest 的 `createdAt` 更新，客户端会拉到旧的代码内容。
  - 兜底是安装包内嵌包：本服务不可达 / 没发布过更新 / 检查失败时 App 一直用内嵌包，不受影响。
- **关于 `disableAntiBrickingMeasures` 与地址覆盖的安全机制**（重要，排错时看）：
  - 运行时改更新地址需要 `app.json` 的 `updates.disableAntiBrickingMeasures: true`。
  - 此时只要原生侧存着地址覆盖，expo-updates 会把「内嵌包」从启动候选中排除，冷启动只认「当前覆盖地址对应 scope + 当前 runtimeVersion」的已下载更新。
  - 因此 App 端（`src/state/otaUpdate.ts`）保证：只有**成功下载到更新**后才保留地址覆盖（记在 `ota-state.json`）；检查失败、没有更新、或升级 APK 后旧覆盖已不适用时都会立刻清掉覆盖（传 `null`），下次冷启动回到内嵌包。最坏情况是退回内嵌包，不会卡死；极端情况（比如升级 APK 后第一次启动）会走一次 expo-updates 的应急启动（内嵌包），随后自动清掉失效覆盖。
  - 服务不可达时 App 继续用内嵌包（或上一次已下载的更新），不提示、不阻塞启动；设置页手动检查会如实显示连接失败原因。
- **Android 明文 HTTP**：manifest 里已开 `usesCleartextTraffic="true"`，内网 `http://` 可用；公网建议上 HTTPS。
- **服务端安全**：该服务只提供只读的公开 manifest/资产，不含任何鉴权；如部署在公网，建议只在反代层限制来源或加访问控制，不要把 `data/` 目录暴露成静态目录列表。
- **native 工程注意**：`android/` 目录由 `expo prebuild` 生成，本次对 `AndroidManifest.xml` 的 expo-updates 改动已同步写进 `android-app/scripts/patch-android-gradle.js` 的 `patchManifest()`（幂等），以后 prebuild 后执行该脚本即可复现。

## 手动验证（排错用）

```bash
# 探活
curl http://127.0.0.1:8787/health

# 模拟客户端拉 manifest（应 200 + expo-* 响应头 + JSON）
curl -i -H "expo-platform: android" -H "expo-runtime-version: 1.0.0" -H "accept: application/json" http://127.0.0.1:8787/manifest

# runtime 不匹配应 204；非 android 应 404；accept 不支持应 406
curl -s -o /dev/null -w "%{http_code}\n" -H "expo-platform: android" -H "expo-runtime-version: 9.9.9" -H "accept: application/json" http://127.0.0.1:8787/manifest
curl -s -o /dev/null -w "%{http_code}\n" -H "expo-platform: ios" -H "expo-runtime-version: 1.0.0" -H "accept: application/json" http://127.0.0.1:8787/manifest
curl -s -o /dev/null -w "%{http_code}\n" -H "expo-platform: android" -H "expo-runtime-version: 1.0.0" -H "accept: text/html" http://127.0.0.1:8787/manifest

# 资产头与大小（文件名取自 manifest.json 的 launchAsset.url）
curl -sI http://127.0.0.1:8787/assets/<hash>.hbc
```

协议纯函数的单元测试在仓库根目录：`node --test tests/ota-server.test.mjs`。
