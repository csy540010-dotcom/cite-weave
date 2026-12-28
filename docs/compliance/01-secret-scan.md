# 01 敏感信息与源码安全排查（阶段 1）

- **排查日期**：2026-12-27
- **排查对象**：`D:\CiteWeave` 工作区（源码、配置、自有资源脚本、根目录文档、`.vscode`、`.acceptance/` 文本产物、Git 全历史）
- **性质**：工程侧只读排查；**本文件不含任何完整凭据**，所有命中值均做脱敏（前 3 位 + 后 2 位 + 长度）。
- **对应风险项**：R6（PubScholar 硬编码签名密钥）、R8（源码发布卫生）、R7（外部接口条款）。

## 1. 结论摘要

1. **源码中的真实硬编码凭据只有 1 处**：`src/main/metadata/providers/chinese/pubScholarProvider.ts:14` 的 `PUBSCHOLAR_SIGNATURE_SECRET`（32 位，`6m6…95`）。它是从 Jasminum 移植的 PubScholar 网页接口签名密钥（注释自述"逆向分析得到"）。
   - 它**不是本项目任何账号/服务的私有密钥**（Jasminum 以 AGPL 公开，属于公开的第三方逆向常量），因此**无需轮换我方账号凭据**；
   - 但随源码/安装包再分发会放大站点条款与反爬风险（R6/R7）。本轮按边界**只报告不改业务源码**，迁移方案见第 7 节。
2. **未发现** `.env` 文件、OpenAI/DeepSeek `sk-`、Google `AIza`、GitHub `ghp_/github_pat_`、AWS `AKIA`、JWT、`Bearer/Basic` 字面量、私钥块、带口令的 URL 等私有凭据（全量规则扫描 1,125 个文本文件，0 命中）。
3. **其余 11 处规则命中均为占位符、变量名或运行时注入**（如 `__CW_TOKEN__`、`PREF_LABELS.apiKey`、`'gem-key'` 测试桩），逐条列于 3.2。
4. **Git 全历史干净**：`main` 与 `backup-before-email-cleanup` 共 7 个 commit、仅 4 个历史 blob 文件（`.gitignore`、`README.md`、`package.json`、`src/index.js`），逐 commit 检查无敏感内容；但**也因此没有任何许可证/源码入 Git（R1 仍未关闭）**。
5. **运行期凭据存储现状**（非仓库泄露，但属于发布前应知的隐私/安全风险，见 3.3）：AI API Key 存于渲染层 `localStorage`（键 `citeweave.settings.ai`）；**WebDAV 同步会把所有 `citeweave*` 键值快照上传到用户 WebDAV**，其中包含 AI Key；WebDAV/共享池密码以明文 JSON 存 `userData`。
6. **`.acceptance/` 内含高风险私有/第三方数据**（见第 4 节），已被 `.gitignore` 覆盖，**禁止 `git add -f`**；本轮补充了 `.gitignore` 规则（第 6 节）。

## 2. 扫描范围与方法

| 项 | 说明 |
|---|---|
| 扫描器 | 临时只读 Node 脚本（`secret-scan.mjs`、`leveldb-scan.mjs`），对命中值脱敏后输出到 `.tmp-pack/compliance/secret-scan.json`，未落盘到项目内 |
| 文本文件数 | 1,125（约 22.1 MB）；跳过二进制扩展名、`node_modules/`、`.git/`、`resources/pdf2zh-runtime/` 第三方运行时、`.acceptance/pdf2zh-venv` 等大体积目录 |
| 覆盖目录 | `src/**`（248 文件）、根目录全部文件（`*.md/*.json/*.yml/*.ts/.gitignore` 等）、`licenses/`、`.vscode/`、`resources/` 自有脚本层（`word/`、`wps-addin/`、`agent-cli/`、两个 `pdf2zh_*_translator.py`）、`.acceptance/` 顶层文本与 `backup/`、`native/`、`plugins-research/` 等子目录文本、`.eb-build.log` |
| 规则 | 高置信度凭据格式（`sk-`、`sk-ant-`、`AIza`、`ghp_/github_pat_`、`AKIA/ASIA`、`xox?-`、私钥块、JWT、`Bearer/Basic` 字面量、带凭据 URL）；键名赋值字面量（`apiKey/secretKey/token/password/signatureSecret/...`，含 JSON 引号键）；键名配置面统计（`apiKey/webdav/easyscholar/...`） |
| Git 历史 | `git rev-list --objects --all`、`git log --all -p` 全量 diff 关键词扫描；`git ls-tree` 核对每个 commit 文件清单 |
| LevelDB 备份 | `.acceptance/backup/**/leveldb` 共 21 个文件做可打印字符串扫描（表数据块可能为 snappy 压缩，**未解压核验**） |
| 未做 | 未读取 `%APPDATA%/cite-weave` 用户数据目录中的加密密钥文件（`citeweave-easyscholar-key.bin` 等）；未对二进制运行时时扫描字符串；未扫描 `out/`、`dist/` 构建产物 |

## 3. 发现清单

### 3.1 需处置：真实硬编码第三方签名密钥（1 处）

| ID | 位置 | 脱敏值 | 性质判断 | 处置建议 |
|---|---|---|---|---|
| S-01 | `src/main/metadata/providers/chinese/pubScholarProvider.ts:14`（使用于 `:215` `buildPubScholarHeaders` 的 `sha1Hex([SECRET, timestamp, nonce].sort().join(''))`） | `6m6…95`，长度 32 | **真实硬编码第三方逆向签名密钥**。文件头 :4 声明"移植自 Jasminum（AGPL-3.0-or-later）src/modules/services/pubscholar.ts"，:13 注释"逆向分析得到的请求签名密钥（来自 Jasminum）"；Jasminum 上游同址公开 | 见第 7 节迁移方案；源码公开前至少将其外置为"用户配置/环境变量"，未配置时禁用该 Provider 并提示，不静默失败；保留来源注释 |

> 补充说明：
> - 该值**不是**我方账号密钥，删除/替换不需要在 Jasminum 或任何站点改密。
> - 同一密钥出现在构建产物中（`out/main/index.js`、`.acceptance/ui-build/main/index.js:1919`、`.acceptance/ui-build-ai/main/index.js:1920`、`dist/`、已安装的 `cite-weave.exe` 的 asar）。**只要公开源码或重新分发安装包，该常量就会随之公开**；旧版安装包不在本轮处理范围（本轮不改 `dist/`，不重打包）。

### 3.2 已核实为安全的规则命中（占位符 / 变量名 / 运行时注入，共 11 条）

| 位置 | 命中 | 判断 |
|---|---|---|
| `src/main/plugins/zoteroXpi.ts:19` | `apiKey: 'API 密钥'` | `PREF_LABELS` 展示标签，非凭据；`.acceptance/{_main_build,tmp-zotero}/.../zoteroXpi.js` 为同源构建副本 |
| `src/renderer/src/community/communityMarkdown.ts:18` | `` `\u0000${stash.length}\u0001` `` | 渲染占位 token，非凭据 |
| `src/renderer/src/reading/readerTranslation.ts:422` | `` `CWTK${replacements.length}X` `` | 术语替换占位 token，非凭据 |
| `resources/wps-addin/main.js:6-7` | `var CW_PORT = __CW_PORT__; var CW_TOKEN = "__CW_TOKEN__";` | 模板占位符，运行时由主进程 `src/main/citation/wpsAddin.ts` 注入端口/一次性令牌；文件头已说明 |
| `resources/word/CiteWeave.bas:15-16` | 读取 `%APPDATA%\CiteWeave\connector.json` | 运行时读取本机连接器配置，不含内嵌令牌 |
| `resources/agent-cli/connector.mjs` | 读取 `citation/connector.json` 的端口/令牌 | 本机回环连接器，运行时文件，非硬编码 |
| `.acceptance/_ai-client-test.mjs:154` | `apiKey: 'gem-key'` | 单元测试桩，非真实 key |
| `.acceptance/ui-build-ai/main/index.js:9989` | `apiKey` 标签对象 | 与 `zoteroXpi.ts:19` 同源 |

（规则计数：`assign:apiKey`×5、`assign:SIGNATURE_SECRET`×3、`assign:token`×2、`assign:TOKEN`×1，共 11 条，已全部核对。）

### 3.3 非仓库内、但属于凭据处理的运行期现状（建议改进，本轮不改业务代码）

| ID | 位置 | 现状 | 风险 / 建议 |
|---|---|---|---|
| S-02 | `src/renderer/src/ai/aiChatStore.ts:128,647-834` | AI 配置（含 `apiKey`、`mineru.apiKey`）存于渲染层 `localStorage` 键 `citeweave.settings.ai`，明文 | 明文落盘在 `userData/Local Storage`；建议改走主进程 `safeStorage`（与 `easyScholarKeyStore.ts` 一致） |
| S-03 | `src/renderer/src/sync/SyncPage.tsx:13-22` + `src/main/sync/webdavSyncService.ts:16,256` | WebDAV 同步收集所有以 `citeweave` 开头的 `localStorage` 键，打包成 `citeweave-sync.json` 上传到用户 WebDAV | **`citeweave.settings.ai` 会连同 API Key 一起上传到第三方 WebDAV（明文快照）**；建议同步前排除密钥字段或改为加密上传，并在同步页提示 |
| S-04 | `src/main/sync/webdavSyncService.ts:18-31`、`src/main/community/communityPool.ts:56-76`、`src/shared/syncTypes.ts:6` | WebDAV 应用密码 / 共享池密码明文存 `userData/sync-config.json`、共享池配置 JSON（注释也写明"明文保存"） | 建议改用 `safeStorage` 加密存储（`communityGithub.ts:231-259`、`easyScholarKeyStore.ts:78-114` 已有现成模式），并提示用户使用坚果云应用密码 |
| S-05 | `src/main/community/communityGithub.ts:215-259`、`src/main/journal/easyScholarKeyStore.ts:78-114` | GitHub OAuth token、easyScholar key 已用 Electron `safeStorage`（Windows DPAPI）加密落盘 | 现状良好；保持 |
| S-06 | `src/main/metadata/providers/chinese/cnkiProvider.ts`、`cnkiVerification.ts`、`cnkiProvider.ts:24` 注释 | CNKI 人工验证会话只观察 URL/标题，不读取/导出 Cookie；`preload/index.ts` 注释"不读取、不导出 Cookie" | 与注释一致，无需处理 |
| S-07 | `resources/pdf2zh_google_translator.py:12-13` | `B = 406644`、`B1 = 3293161072`（Google 翻译 tk 公开常量） | 非凭据；属非官方接口回退算法，条款风险见 `04-data-sources.md`（T-02） |
| S-08 | `src/main/appPaths.ts:12`、`src/shared/appPaths.ts` | 用户配置位于 `app.getPath('userData')`（默认 `%APPDATA%/cite-weave`），不在项目目录 | 仓库内不包含运行期 userData；确认 |

### 3.4 其它扫描结论

- `.vscode/launch.json`、`settings.json`、`extensions.json`：仅通用配置，无本地路径/凭据（可随源码公开）。
- `src/**` 与 `resources/` 自有脚本中**未发现**本机绝对路径、用户名、邮箱、手机号硬编码；`csy540010-dotcom` 是公开 GitHub 账号/组织名（`communityGithubTypes.ts`、`githubCatalog.ts`），可公开。
- `.env*`：工作区不存在；`.gitignore` 已有 `.env`、`.env.*`、`!.env.example`。
- `src/shared/communityGithubTypes.ts:19` 的 `COMMUNITY_GITHUB_CLIENT_ID = 'Ov23lik…8Q6'` 是 GitHub OAuth App 的 **Client ID（公开标识，Device Flow 不含 client secret）**，可公开，非凭据；token 由用户授权后经 `safeStorage` 加密保存（`communityGithub.ts:215-259`）。
- 根目录 `.eb-build.log`、`tsconfig.*.tsbuildinfo`：本地构建产物，已被忽略。
- `scripts/audit/run-audit.mjs`（本轮新增，随源码公开）：只含规则定义与已知安全项白名单，无凭据；`npm run audit:secrets` 当前仅报告 1 处待处置（`pubScholarProvider.ts:14`），另有 7 条"已核对·安全"命中。

## 4. 测试产物 / 私有数据 / 第三方文件（不得进入公开仓库）

| 路径 | 内容（抽检） | 风险 | 状态 |
|---|---|---|---|
| `.acceptance/pdf2zh-out/*.zh.dual.pdf`、`*.zh.mono.pdf`（约 9.9MB + 5.6MB） | 一篇已发表英文论文（"Biodegradation and up-cycling of polyurethanes…"，来源标注科研通）的整篇中文译文 PDF | **第三方受版权保护论文全文**，不可再分发 | 已被 `.acceptance/` 忽略；不要 `git add -f` |
| `.acceptance/backup/local-storage-*/**/leveldb/*`（4 组快照，24 个文件） | 用户真实文献库 localStorage 快照（`.latest.txt` 为真实文献条目 JSON，含私人文库标题/路径）；`.ldb` 为压缩块，**可能含 `citeweave.settings.ai` 等配置**（未解压核验） | 个人隐私数据、潜在凭据 | 同上；建议发布前确认不随包/不随仓库分发 |
| `.acceptance/plugins-research/{reference-guard,zotero-reference,zotero-reference-linker}/` | 上游插件源码与 LICENSE 副本（研究用） | 第三方代码副本，非本项目源码；误提交会混淆源码边界 | 同上；可保留作溯源证据（不公开） |
| `.acceptance/zotero-llm/` | `llm-for-zotero` 测试 xpi/manifest/prefs 样例 | 第三方插件测试夹具 | 同上 |
| `.acceptance/zotero-sample/zotero.sqlite`、`storage/` | 测试用 Zotero 数据库/附件 | 测试数据（可能含样例文献） | 同上 |
| `.acceptance/fixtures/*.pdf`（6 个，<3KB） | 自造的最小 PDF 测试夹具 | 低（合成文本） | 仍需忽略，避免把验收脚本一并公开 |
| `.acceptance/native/**`（518 项，日志/HTML/探针脚本/截图） | 抓取到的网页 HTML、运行日志、诊断输出、截图 | 日志可能含 Cookie/URL/本机路径；截图含界面与文献信息 | 已被忽略 |
| `.acceptance/pdf2zh-venv/`、`screenshot-profile/`、`ui-build*/`、`_main_build/`、`_trans_build/`、`tmp-zotero/`、`electron-build/` | 临时 venv、Chromium 配置、旧构建副本 | 体积大、含第三方代码与运行时数据 | 已被忽略 |
| `out/`、`dist/`、`node_modules/` | 构建产物与依赖 | — | 已被忽略 |
| `resources/pdf2zh-runtime/python/`、`resources/pdf2zh-runtime/cache/`、`resources/poppler/`、`resources/tesseract/` | 随包第三方运行时（二进制/库/语言数据） | 体量大、第三方再分发对象；不应作为源码提交（本轮追加忽略，见第 6 节） | 已被忽略 |

`.acceptance/` 顶层文件清单（542 个顶层条目：181 png、155 mjs、96 log、27 json、18 out、15 cjs、13 txt、10 miora、7 html、2 pdf 等）均为历史验收脚本/结果，没有纳入公开源码的必要。

## 5. 公开源码文件清单规则

> 目标：公开仓库 = "构建 Cite Weave 所需的全部自有源码/配置/文档/脚本" + "版本与许可证清单"；不包含个人数据、测试产物、第三方二进制运行时与第三方仓库副本。

### 5.1 应纳入公开仓库（白名单）

| 类别 | 路径 | 说明 |
|---|---|---|
| 自有源码 | `src/**`（248 个文件，含 `src/renderer/src/assets/*`） | 主进程 / preload / 渲染层 / shared |
| 自有资源脚本 | `resources/pdf2zh_google_translator.py`、`resources/pdf2zh_mymemory_translator.py`、`resources/pdf2zh-runtime/run_pdf2zh.py`、`resources/agent-cli/{citeweave.mjs,citeweave-mcp.mjs,connector.mjs}`、`resources/word/{CiteWeave.bas,citeweave-bridge.ps1}`、`resources/wps-addin/{main.js,index.html,crossref.html,manifest.xml,ribbon.xml,images/citeweave.svg}` | 应用自有代码；`resources/wps-addin/main.js` 的 `__CW_TOKEN__` 为模板占位符 |
| 自有静态资产 | `resources/icon.png`、`build/**`、`src/renderer/src/assets/**` | 图标/构建资源；需另存原创设计记录（R11） |
| 构建与工程配置 | `package.json`、`package-lock.json`、`electron-builder.yml`、`electron.vite.config.ts`、`tsconfig*.json`、`eslint.config.mjs`、`.prettierrc.yaml`、`.prettierignore`、`.editorconfig`、`.vscode/*` | 其中 `homepage`/`appId`/`publish.url` 仍为占位（R9） |
| 合规文档 | `LICENSE`、`README.md`、`THIRD_PARTY_LICENSES.md`、`ACKNOWLEDGEMENTS.md`、`COMPLIANCE_AUDIT.md`、`docs/compliance/**` | 对外披露与审计证据 |
| 许可证/版本清单 | `licenses/**`（`runtime-python-packages.csv`，后续新增 `licenses/upstream/**`、`resources/licenses/**`） | 上游 LICENSE 副本与运行时声明 |
| 审计与打包脚本 | `scripts/**` | 需参数化、去硬编码本机路径（R9/R10） |

**规则**：新增文件默认不纳入；纳入前须过"敏感信息扫描 + 是否第三方受版权内容 + 是否含本机路径/用户数据"三道检查。

### 5.2 应排除（永不提交）

| 规则/路径 | 原因 |
|---|---|
| `.acceptance/**` | 验收脚本/截图/日志/备份/第三方论文译文/上游副本 |
| `node_modules/`、`out/`、`dist/`、`release/` | 依赖与构建产物 |
| `*.log`、`*.log*`、`.eb-build.log`、`*.tsbuildinfo`、`.eslintcache` | 本机日志与缓存（可能含路径/会话信息） |
| `.env`、`.env.*`（保留 `!.env.example`） | 环境变量凭据 |
| `resources/pdf2zh-runtime/python/**`、`resources/pdf2zh-runtime/cache/**` | 第三方 Python 运行时与缓存（数百 MB，按 `licenses/runtime-python-packages.csv` + 获取说明重建） |
| `resources/poppler/**`、`resources/tesseract/**` | 第三方二进制（Poppler/Tesseract/Leptonica 及 DLL 栈），不应作为项目源码提交；按 `03-runtime-licenses.md` 的版本/校验值/来源重建 |
| `**/__pycache__/`、`*.py[cod]` | Python 字节码缓存（`resources/__pycache__` 曾出现） |
| 用户数据目录（`%APPDATA%/cite-weave`、`zotero.sqlite`、`citeweave-easyscholar-key.bin`、`sync-config.json`、`connector.json`、下载目录） | 个人数据与运行期凭据，本就不在仓库内，不得复制进仓库或 `.acceptance/` |

## 6. `.gitignore` 覆盖核查与本次修补

修补前（16 条）：`node_modules/`、`dist/`、`out/`、`release/`、`.env`、`.env.*`、`!.env.example`、`.DS_Store`、`.eslintcache`、`*.log`、`*.log*`、`.acceptance/`、`.eb-build.log`、`*.tsbuildinfo` —— 已覆盖主要风险；**遗漏**：Python 字节码缓存、随包第三方运行时的大体积二进制（若直接 `git add .` 会被全部纳入，仓库将包含数百 MB 第三方二进制并触发 GitHub 大文件限制）。

本次**仅追加**（不删除、不改动原有规则），追加段如下：

```gitignore
# 安全与合规（2026-12-27 审计补充）：不得进入公开仓库的内容
# 1) Python 字节码缓存
__pycache__/
*.py[cod]

# 2) 随包第三方本地运行时（体量大、属上游再分发对象）：
#    不随源码仓库存放；按 licenses/runtime-python-packages.csv、
#    docs/compliance/03-runtime-licenses.md 记录的版本与来源重建到本地 resources/。
#    自有脚本 resources/pdf2zh_*.py、resources/pdf2zh-runtime/run_pdf2zh.py 仍正常纳入版本管理。
resources/pdf2zh-runtime/python/
resources/pdf2zh-runtime/cache/
resources/poppler/
resources/tesseract/
```

验证：`git check-ignore -v` 对 `resources/poppler/bin/pdftotext.exe`、`resources/tesseract/tesseract.exe`、`resources/pdf2zh-runtime/python/LICENSE.txt`、`resources/__pycache__/x.pyc` 均命中新规则；而 `resources/pdf2zh-runtime/run_pdf2zh.py`、`resources/pdf2zh_google_translator.py`、`resources/word/CiteWeave.bas` 仍不被忽略（保持可提交）。`git status --porcelain` 中不再出现四个运行时目录。

> 若项目后续决定把运行时二进制也纳入仓库（不推荐），仅需删除上述 4 行——不影响本地文件与运行。

## 7. PubScholar 硬编码签名密钥迁移方案（建议，未改业务源码）

> 约束：不能"静默删功能"。方案目标 = 代码公开/新安装包中不再含该常量，同时保留用户可自行配置后的 PubScholar 查询能力，并在未配置时给出清晰降级提示。

**建议实现（由主线程在代码窗口期实施，约 30 行改动）**

1. 新增读取函数（主进程）：
   ```ts
   // 优先级：环境变量 > userData/pubscholar-config.json > 空
   function getPubScholarSignatureSecret(): string {
     const env = process.env.CITEWEAVE_PUBSCHOLAR_SIGNATURE_SECRET?.trim()
     if (env) return env
     // 读取 userData 下用户自填的签名密钥（可选，纳入设置页「中文数据源」）
     return readPubScholarUserSecret() ?? ''
   }
   ```
2. `pubScholarProvider.ts`：删除常量 `PUBSCHOLAR_SIGNATURE_SECRET`；`buildPubScholarHeaders` 在 `secret` 为空时返回 `null`/抛专用错误；Provider 入口检测到未配置时返回 `{ ok: false, error: 'PubScholar 未配置签名密钥，已在设置中关闭/跳过' }`，并在 `chineseMetadataProvider`/设置页展示"未配置"状态（与 easyScholar 的 `unconfigured` 三态一致）。
3. 已安装用户兼容：旧版本升级后若未配置，PubScholar 默认"未启用"；可在设置页「中文数据源」放置说明文本与可选输入框（不预填密钥）。是否向用户提供密钥获取/填写指引由维护者决定（建议仅引导"前往 PubScholar 官方渠道获取/自行申请"，不代发密钥）。
4. 历史版本：旧安装包/旧 `out/` 已含该常量；重新打包后新版本不再含。发布说明中建议注明该版本的调整原因（接口合规），不必提及密钥值。
5. 文档同步：`THIRD_PARTY_LICENSES.md` 第 8 节、`COMPLIANCE_AUDIT.md` R6 状态由「未修复」改为「已修复（外置配置）」；`01-secret-scan.md` 标注关闭；审计脚本 `audit:secrets` 必须通过。

**验收标准**：`src/` 与 `out/` 中不再出现该 32 位常量（`audit:secrets` 0 命中）；未配置时元数据识别流程可正常回退到其他中文源且 UI 有明确状态；配置后 PubScholar 查询回归通过。

## 8. 其它后续建议

1. 发布前在全新 clone 上运行一次 `npm run audit:secrets`（本轮已提供脚本雏形，见 `COMPLIANCE_AUDIT.md` 整改进展）；确认 `git status --ignored` 中没有任何待提交的敏感文件。
2. 把 WebDAV 同步快照中的 `citeweave.settings.ai`（含 AI Key）排除或加密（S-03，优先级高：用户从 WebDAV 拉取快照时也会带走明文 Key）。
3. 认证凭据统一迁移到 `safeStorage`（S-02/S-04）。
4. 本次未读取也未修改 `%APPDATA%/cite-weave` 下任何运行中用户数据文件。
