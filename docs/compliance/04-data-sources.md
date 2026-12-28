# 04 数据源与网络接口合规台账（阶段 4，初步）

- **盘点日期**：2026-12-27
- **依据**：对 `src/**` 与 `resources/` 自有脚本（共 259 个 `.ts/.tsx/.js/.mjs/.py/.ps1/.bas/.html/.xml` 文件）做 URL/域名字面量抽取（去重后 130+ 个主机），再按调用点逐一归类。
- **原则**：**不直接删除现有中文数据源、不擅自牺牲功能**；本台账只记录"是否官方公开接口 / 凭据来源 / 频率与缓存 / 授权与条款状态 / 商用与再分发 / 处置建议"，供维护者与法务决策。
- **状态口径**（未在后台抓取各站点服务条款原文；"已知"指可核对的公开事实，"待复核"指须由维护者/法务对照最新条款确认）：
  - `官方公开 API`：有公开文档的开放接口（可能需自带 Key 或遵守限流）；
  - `官方开放接口 · 需用户 Key`：接口本身开放但要求用户自有凭据；
  - `网页接口/页面解析`：非公开 API，依赖页面/内部接口，条款风险中等或较高；
  - `网页接口 + 逆向签名`：非公开接口 + 硬编码逆向签名密钥（风险最高，见 S-01）；
  - `内嵌浏览器（用户手动）`：仅作为普通浏览器使用，无自动化抓取；
  - `官方下载源/镜像`：运行期下载公开数据（样式/模型/字体）；
  - `待复核`：未能确认其当前条款是否允许本应用的使用方式。

## 1. 结论摘要

1. **官方公开学术 API（低风险，可继续使用）**：Crossref、OpenAlex、Semantic Scholar、Europe PMC、arXiv、DataCite、Open Library、DOAJ、GitHub REST API。均为官方公开接口；其中 Semantic Scholar 支持可选 `SEMANTIC_SCHOLAR_API_KEY` 环境变量（`src/main/ai/literatureSearch.ts:396`），未配置则匿名调用并自动冷却跳过（`referencesService.ts:6`）。
2. **中文数据源（需逐项条款评估，但不必删除）**：
   - **PubScholar**：`https://pubscholar.cn/hky/open/resources/api/v1/articles`（`pubScholarProvider.ts:11-12`）—— 非公开文档接口 + **硬编码逆向签名密钥**（S-01）→ **风险最高**，建议按 `01-secret-scan.md` 第 7 节改为用户配置/可关闭。
   - **CNKI**：`kns.cnki.net/kns8s/brief/grid`（`cnkiProvider.ts:24`）—— 网页检索 + 用户手动验证会话；代码明确"不读取/不导出 Cookie、不注入脚本、不绕过验证码"（`cnkiProvider.ts:6-13`、`cnkiVerification.ts:1-8`）→ 现状相对克制，**条款待复核**。
   - **NCPSSD**：`https://www.ncpssd.cn/searchHandler/search`（`ncpssdProvider.ts:12-13`）—— 表单 HTTP 请求 + 响应映射，**条款待复核**。
   - **中华医学期刊（Yiigle）**：`https://www.yiigle.com/Paper/Search`（`yiigleProvider.ts:12`）—— 直接 HTTP + HTML 正则解析；遇验证码/403 按失败处理不绕过（`:9-10`）→ **条款待复核**。
   - **万方**：**没有**万方检索 API；仅在题录提取脚本里识别其域名（`literatureExtractor.ts:58`）和内置浏览器快捷入口（`generalBrowser.ts:152`）→ 无接口风险。
   - **科研通（ablesci）**：仅内嵌浏览器 webview，用户自己操作（`ablesciBrowser.ts:1-20`、`AbleSciBrowserPanel.tsx`）→ 无自动化，条款风险低（但需在文档说明"第三方网站，用户自行判断"）。
   - **easyScholar**：`https://www.easyscholar.cc/open/getPublicationRank`（`easyScholarApi.ts:5,18`）—— **用户自备 Secret Key**、主进程 `safeStorage` 加密保存、请求间隔 ≥650ms、本地缓存 30 天（`:19-23`）→ 官方开放接口 + 用户 Key，**商用/批量条款待复核**。
3. **翻译通道**：Google 免登录端点（`translate.googleapis.com` + `translate.google.com/.cn` 的 `gtx` + `tk`）、MyMemory 公共 API 均属**非官方/免费公共接口**，批量翻译（整篇 PDF）易受限流与条款风险；百度/DeepL/有道为**官方 API + 用户 Key**。建议在设置页区分"官方 API（推荐）"与"公共通道（可能受限）"，并把后者做成可关闭。
4. **AI 通道**：全部由**用户自备 Key/端点**（含本地 Ollama `localhost:11434`），应用不内置任何厂商 Key；MinerU（`mineru.net`）同理。第三方 CLI（Codex/Claude/Gemini）走本机已登录 CLI，不经本项目服务器。
5. **CSL 样式下载**：`www.zotero.org/styles/<id>`、`www.zotero.org/styles-files/styles.json`（`cslStyleStore.ts:4-5,35-36`）及 jsDelivr/gcore/raw.githubusercontent 镜像（`cslEngine.ts:67-73`、`cslStyleStore.ts:41-51`）→ 内容许可 CC BY-SA 3.0；作为下载源需遵守各 CDN 与 zotero.org 的使用规则（轻量按需）。
6. **GitHub 社区**：`api.github.com` 读写 `csy540010-dotcom/citeweave-community` 的 Issues（`communityGithubTypes.ts:11-13`、`communityGithub.ts:599-1064`），OAuth Device Flow（公开 Client ID `Ov23likbdxEiHXucE8Q6`，**非密钥**，device flow 无 client secret），scope `public_repo`（`:19-20`）；token 经 `safeStorage` 加密。属官方 API，遵守 GitHub 条款与限流。
7. **WebDAV**：坚果云 `https://dav.jianguoyun.com/dav/`（`webdavSyncService.ts:14`）与自定义地址，**用户自己的凭据**（Basic Auth，应用密码），数据存用户自己的 WebDAV；应用不设服务器。另见 S-03（同步快照含 AI Key 明文上传，建议修正）。

## 2. 分类统计（主机数按调用点出现次数粗分）

| 类别 | 数量级 | 授权状态 |
|---|---|---|
| 国际开放学术 API | 9 类（Crossref/OpenAlex/S2/Europe PMC/arXiv/DataCite/OpenLibrary/DOAJ/github） | 官方公开 API |
| 中文文献数据源 | 6（CNKI / NCPSSD / Yiigle / PubScholar / easyScholar / 科研通浏览器） + 万方（仅网站入口） | 1 官方开放+用户 Key（easyScholar）、1 网页+逆向签名（PubScholar，高风险）、3 网页接口（待复核）、1 内嵌浏览器、1 无接口 |
| 翻译 | Google（公共免登录/gtx）、MyMemory（公共）、百度/DeepL/有道（官方+用户 Key） | 2 公共非官方（待复核/限流）、3 官方+用户 Key |
| AI 大模型/文档解析 | OpenAI 兼容 16+ 家、Anthropic、Gemini、Ollama 本地、MinerU | 全部用户自备 Key/本地 |
| 资源下载 | zotero.org 样式库、jsDelivr 三镜像、raw.githubusercontent、GitHub/HuggingFace/ModelScope（BabelDOC 运行期） | 官方源 + CDN 镜像 |
| 同步/连接器 | 坚果云 WebDAV、`127.0.0.1` 本机连接器 | 用户凭据 / 本地回环 |
| 内置浏览器入口预设（非接口） | ~30 个（知网/万方/维普/百度学术/Google Scholar/PubMed/Web of Science/Scopus/小红书/公众号等） | 仅地址簿，不自动抓取 |

## 3. 中文文献数据源（逐项）

| ID | 数据源 | 接口/域名 | 代码位置 | 调用方式与凭据 | 频率 / 缓存 | 授权现状 | 商用 / 再分发 / 缓存 | 处置建议（不删源、不降级） |
|---|---|---|---|---|---|---|---|---|
| C-01 | **CNKI 知网** | `https://kns.cnki.net/kns8s/brief/grid`（及验证 URL） | `cnkiProvider.ts:24,201-202`；`cnkiVerification.ts:25,102`；`chinese/index.ts` | 网页检索表单/JSON；独立持久化验证会话 + 用户手动完成登录/验证；**不读 Cookie、不注入、不绕过** | 单次点击/单条查询；无批量爬取 | **待复核**（网页解析，非官方公开 API；受站点条款约束） | 仅返回题录给用户本地使用；不缓存再分发 | ① 设置页加"中文数据源"逐项开关；② 文档明示"网页检索、保持低频、不绕过验证"；③ 法务/条款复核后决定是否保留为默认开启 |
| C-02 | **NCPSSD 国家哲学社会科学文献中心** | `https://www.ncpssd.cn/searchHandler/search` | `ncpssdProvider.ts:10-13` | 表单 POST + JSON 映射；无用户凭据 | 单次查询 | **待复核**（网页内部接口） | 本地使用，不缓存再分发 | 同上；加低频/超时/失败降级（已有失败记录） |
| C-03 | **中华医学期刊全文数据库（Yiigle）** | `https://www.yiigle.com/Paper/Search`、`rs.yiigle.com/cmaid/…` | `yiigleProvider.ts:12,34`、`parseYiigleSearchHtml` | 直接 HTTP + HTML 正则解析；无凭据；遇 403/验证码仅记失败 | 单次查询 | **待复核**（网页页面解析） | 本地使用 | 同上；文档注明"仅检索公开页、不绕过验证/付费墙" |
| C-04 | **PubScholar 公益学术平台** | `https://pubscholar.cn/hky/open/resources/api/v1/articles` | `pubScholarProvider.ts:11-14,212-231` | JSON API + **硬编码逆向签名密钥**（SHA-1(secret+timestamp+nonce) 排序拼接）+ XSRF/finger 随机值 | 单次查询 | **授权不明 + 高风险**：非公开文档的内部 API；签名密钥来自 Jasminum 的逆向分析（S-01） | 本地使用；但密钥随源码/安装包再分发 | ① 按 `01-secret-scan.md` 第 7 节去硬编码并改为可配置/可关闭；② 向平台方确认接口使用条款；③ 若无法确认，发布版默认关闭并在 UI 说明 |
| C-05 | **easyScholar** | `https://www.easyscholar.cc/open/getPublicationRank` | `easyScholarApi.ts:5,18,19-23`；`journalMetricsService.ts`（调用与 30 天缓存）；`journal/easyScholarKeyStore.ts`（safeStorage 加密） | 官方开放接口；**用户自己的 Secret Key**；GET `?secretKey=&publicationName=`；请求间隔 ≥650ms；本地缓存 30 天；不写日志、不回传渲染层（`:14-17`） | 已限速 + 缓存 | **官方开放接口（需用户 Key）**；"免费接口有频率限制"（源码注释） | 缓存仅本机、30 天过期；不向第三方再分发 | ① 设置页保留"去 easyScholar 官网获取 Key"与条款链接（`EasyScholarSettings.tsx:117` 已外链官网）；② 商务/赞助上线前确认其接口是否允许商业产品使用；③ 若不允许，改为可选插件/用户自填 Key 并默认关闭 |
| C-06 | **科研通（ablesci）** | `https://www.ablesci.com/` | `ablesciBrowser.ts:1-20`；`AbleSciBrowserPanel.tsx:4,199-201`；`generalBrowser.ts:103` | 内嵌浏览器，仅普通网页浏览（不注入、不自动点击、不读 DOM/Cookie） | 用户手动 | **低风险**（等同用户自行访问） | 不保存/不再分发内容 | 文档备注"第三方网站，内容与条款由该站负责"；不添加自动化抓取 |
| C-07 | **万方** | `www.wanfangdata.com.cn` | `literatureExtractor.ts:58`（域名识别）、`generalBrowser.ts:152`（入口预设） | 无 API 调用 | — | 无接口 | — | 无需处置 |
| C-08 | **内置浏览器入口预设**（知网/维普/百度学术/Google Scholar/PubMed/Web of Science/Scopus/Elsevier/Springer/Wiley/WPS 等 ~30 项） | `generalBrowser.ts:79-171` 等 | 仅显示为快捷入口，用户点击打开网页 | 用户手动 | 低 | 不自动抓取 | 保持 |

> 说明：`src/main/clipping/literatureExtractor.ts:58` 仅**识别**来源站点（用于题录提取与显示），不是数据源接口；`xueshu.baidu.com`（`ReferenceListPanel.tsx:31`）等为外链/提示链接。

## 4. 国际开放学术 API（官方公开）

| ID | 数据源 | 域名 / 端点 | 代码位置 | 凭据 | 频率 / 缓存 | 授权现状 | 商用 / 再分发 / 缓存 | 备注 |
|---|---|---|---|---|---|---|---|---|
| A-01 | **Crossref** | `api.crossref.org`（`/works`、`/works/{doi}`、期刊匹配等） | `metadataService.ts:989-1031`；`journalMetricsService.ts:255-483`；`clipping/literatureService.ts:238-244`；`ai/literatureSearch.ts:377`；`identifierService.ts`；`referencesService.ts` | 无 | 源码内独立超时（4.5–5.5s）；失败跳过 | **官方公开 REST API** | 题录为事实性元数据；不整库镜像/再分发；缓存仅本地 | 建议加 `mailto` 进入 polite pool（条款请求）；遵守速率 |
| A-02 | **OpenAlex** | `api.openalex.org`（`/works`、`/works/https://doi.org/...` 等） | `metadataService.ts:849,1031,1626,1641`；`journalMetricsService.ts:364,449`；`referencesService.ts:19`；`openAccessPdf.ts:10`；`identifierService.ts:260`；`ai/literatureSearch.ts:365` | 无 | 需控制并发（refs 可能一次多请求） | **官方公开 API**（数据 CC0 的公开事实） | 可缓存；不整库再分发 | 建议带 `mailto`；对 `cited_by`/`referenced_works` 走真实字段不伪造（代码已如此） |
| A-03 | **Semantic Scholar** | `api.semanticscholar.org/graph/v1` | `referencesService.ts:21`；`metadataService.ts:850,1050,1058,1710,1728`；`ai/literatureSearch.ts:392` | 可选环境变量 `SEMANTIC_SCHOLAR_API_KEY`（`:396`） | 匿名易 429 → 自动冷却跳过（`referencesService.ts:6`） | **官方公开 API**（条款待复核：是否允许商业产品直接调用/大量调用） | 本地显示；不批量下载数据集 | 商业发布前核对其 API 条款；建议文档提示可配置 API Key |
| A-04 | **Europe PMC** | `www.ebi.ac.uk/europepmc/webservices/rest/search`；`europepmc.org` | `metadataService.ts:1075,1089`；`ai/literatureSearch.ts:236,405` | 无 | 单次查询 | **官方公开 API** | 元数据事实；摘要等需按来源 | — |
| A-05 | **arXiv** | `export.arxiv.org/api/query`；`arxiv.org` | `ai/literatureSearch.ts:424`；`literatureExtractor.ts:62,630`；`generalBrowser.ts:128` | 无 | 单次查询（≤10 条） | **官方公开 API**（arXiv 要求遵守使用条款与请求间隔） | 元数据事实；不批量镜像 PDF | 建议加请求间隔/退避（arXiv 对高频不友好） |
| A-06 | **DataCite** | `api.datacite.org/dois/{doi}` | `metadataService.ts:1068`；`identifierService.ts:255` | 无 | 单次 | **官方公开 API** | 元数据事实 | — |
| A-07 | **Open Library** | `openlibrary.org/isbn/{isbn}.json`、`/api/books`、`covers.openlibrary.org/b/id/...` | `identifierService.ts:307,379,382` | 无 | 单次 | **官方公开 API** | 封面图有版权，仅本地展示 | 封面可加说明（封面版权归出版方/Open Library 提供方） |
| A-08 | **DOAJ** | `doaj.org/api/search/articles/{query}` | `ai/literatureSearch.ts:434-441` | 无 | 单次 | **官方公开 API** | 元数据事实 | — |
| A-09 | **GitHub REST API** | `api.github.com`（Issues/评论/Reactions/Contents 等）、`github.com/.../releases` | `communityGithub.ts:599-1196`；`githubCatalog.ts:29`（`csy540010-dotcom` 插件目录） | OAuth Device Flow 用户授权（scope `public_repo`，Client ID `Ov23likbdxEiHXucE8Q6` 公开标识）；token 经 safeStorage 加密（`communityGithub.ts:215-259`） | 按需拉取 Issues（分页 100/页） | **官方公开 API** | 社区内容为用户发布；仓库目录数据来自本账号公开仓库 | 遵守 GitHub 条款/限流；发布前把社区目录切到独立仓库（`citeweave-community` 已为默认） |

## 5. 翻译通道

| ID | 服务 | 端点 | 代码位置 | 凭据 | 授权现状 | 风险 / 处置 |
|---|---|---|---|---|---|---|
| T-01 | **Google 翻译（免登录/公开端点）** | `translate.googleapis.com/translate_a/single`（gtx）、`translate.google.com/.cn`（gtx + tk） | `translationService.ts:201,212,144-200`；`resources/pdf2zh_google_translator.py:146,149` | **无 Key**（非官方公开端点 + 公开 tk 参数 `B/B1`） | **非官方接口，授权不明**（条款待复核） | 整篇 PDF 批量翻译易被限流/封禁；对外发布/商业化有条款风险。建议：默认提示"非官方通道"、可关闭、保留官方 API 选项；对 pdf2zh 批量翻译加限速/分块 |
| T-02 | **MyMemory 公共 API** | `api.mymemory.translated.net/get` | `translationService.ts:252`；`ai/literatureSearch.ts:533`；`resources/pdf2zh_mymemory_translator.py:17` | 无 | 公共免费 API（有匿名配额；返回体带 `MYMEMORY WARNING` 时已识别降级，`literatureSearch.ts:544`） | 中文检索词翻译兜底（≤200 字符）；可选官方付费 key（如需批量应改用官方/自有） |
| T-03 | **百度翻译** | `fanyi-api.baidu.com` | `translationService.ts:391`；`translationConfig.ts:35` | 用户自备 APPID/Key（`appKey: appId`） | **官方 API · 用户 Key** | 保持；条款/配额由用户与百度约定 |
| T-04 | **DeepL** | `api.deepl.com` / `api-free.deepl.com` | `translationService.ts:273-274`（`Authorization: DeepL-Auth-Key`） | 用户自备 Key | **官方 API · 用户 Key** | 保持 |
| T-05 | **有道翻译** | `openapi.youdao.com` | `translationService.ts:432` | 用户自备 Key | **官方 API · 用户 Key** | 保持 |

## 6. AI 大模型 / 文档解析（全部用户自备凭据）

| 类别 | 端点（源码中出现的常量/预设） | 代码位置 | 凭据 | 授权现状 |
|---|---|---|---|---|
| OpenAI 兼容（协议适配） | 用户 `baseURL`；预设：`api.openai.com`、`api.deepseek.com`、`api.siliconflow.cn`、`open.bigmodel.cn`、`openrouter.ai`、`dashscope.aliyuncs.com`、`api.moonshot.cn`、`api.baichuan-ai.com`、`api.minimax.cn`、`api.hunyuan.cloud.tencent.com`、`qianfan.baidubce.com`、`api.groq.com`、`api.mistral.ai`、`api.x.ai`、`localhost:11434`（Ollama） | `src/shared/aiTypes.ts`、`src/renderer/src/ai/aiChatStore.ts`、`src/main/ai/aiClient.ts:1-10,56,197,214` | 用户自备 `apiKey`（本地 Ollama 可为空） | 官方 API（各厂商条款由用户自行同意）；应用不内置任何 Key |
| Anthropic | `api.anthropic.com`（`x-api-key`） | `aiClient.ts:197` | 用户自备 | 官方 API |
| Google Gemini | `generativelanguage.googleapis.com`（`?key=`） | `aiClient.ts:56` | 用户自备 | 官方 API |
| MinerU | `https://mineru.net`（`Bearer`） | `ai/mineruCore.ts:13,179-181,290` | 用户自备 | 官方 API（需注册） |
| 第三方 CLI 登录站点 | `chatgpt.com`、`claude.ai`、`gemini.google.com`、`grok.com`、`chat.deepseek.com`、`www.kimi.com`、`www.doubao.com`、`tongyi.aliyun.com`、`yiyan.baidu.com`、`chatglm.cn`、`yuanbao.tencent.com`、`xinghuo.xfyun.cn`、`www.perplexity.ai`、`copilot.microsoft.com` 等 | `src/main/ai/cliRuntime.ts` / `cliLocate.ts` / `SettingsPage.tsx`（外链与说明） | 本机 CLI 已登录态；**不经过本项目** | 仅作为提示/外链；保持 |

## 7. 资源下载 / 同步 / 本地回环

| ID | 类型 | 端点 | 代码位置 | 凭据 | 授权现状 | 备注 |
|---|---|---|---|---|---|---|
| R-01 | CSL 样式库 | `https://www.zotero.org/styles/<id>`、`https://www.zotero.org/styles-files/styles.json`；镜像 `cdn/fastly/gcore.jsdelivr.net`、`raw.githubusercontent.com` | `cslStyleStore.ts:4-5,35-36,41-51`；`cslEngine.ts:67-73`；`shared/journalStylePresets.ts:9` | 无 | **CC BY-SA 3.0**（citation-style-language/styles） | 运行期按需下载、不随包；保留署名与许可；预装列表仅样式 ID（内容仍为下载） |
| R-02 | BabelDOC 运行期资产 | GitHub / HuggingFace / ModelScope / 上游配置 | `resources/pdf2zh-runtime/run_pdf2zh.py`（放宽首次下载超时）；`pdf2zhService.ts` | 无 | 字体 OFL 类、模型 DocLayout-YOLO 衍生（待核） | 不随包；如要离线打包需重评（R12） |
| R-03 | WebDAV 同步 | `https://dav.jianguoyun.com/dav/`（坚果云）或自定义 | `webdavSyncService.ts:14-22`；`SyncPage.tsx:10,189`；`communityPoolTypes.ts:55` | **用户自己的账号 + 应用密码**（Basic Auth） | 官方服务条款（用户自行同意） | 数据存用户自己的 WebDAV；**注意 S-03：当前快照含 `citeweave.settings.ai` 明文 Key**，建议修正 |
| R-04 | 共享池（社区原型） | 同 WebDAV（复用同步通道） | `communityPool.ts:1-90` | 用户自己的 WebDAV 凭据 | 同上 | 密码明文存 userData（S-04） |
| R-05 | 本机连接器（CLI/MCP/Word/WPS 宏） | `http://127.0.0.1:47816-47820`（`connector.json` 令牌） | `resources/agent-cli/connector.mjs`；`citation/connectorServer.ts:223`；`wpsAddin.ts:7`；`resources/word/CiteWeave.bas:15-16,110`；`resources/wps-addin/main.js:15` | 本机生成的一次性令牌（用户目录 `connector.json`） | 本地回环，无外部接口 | 不暴露公网；保持 |
| R-06 | 文献抓取/浏览器 | `xiaohongshu.com`、`mp.weixin.qq.com`、`weixin.sogou.com`、`www.bing.com`、`www.baidu.com`、`xueshu.baidu.com`、`www.ncbi.nlm.nih.gov`、`arxiv.org` 等 | `clipping/clippingService.ts`、`generalBrowser.ts`、`pageExtractor.ts`、`literatureExtractor.ts` | 用户在内置浏览器中的登录态（不读 Cookie） | **待复核**（页面解析/剪藏，属于用户主动访问的辅助工具） | 源码注释声明"不读 Cookie、不调用站点私有接口、不做批量遍历"（`pageExtractor.ts`、`literatureExtractor.ts:1-8`）；保留声明并在文档说明"仅处理用户主动打开/粘贴的页面" |

## 8. 与现有文档的差异（需同步）

| 文档/位置 | 现状 | 建议 |
|---|---|---|
| `THIRD_PARTY_LICENSES.md` 第 8 节 | 已列 PubScholar / CNKI·NCPSSD·亿高 / easyScholar / Google·MyMemory / GitHub | 补齐未列项：Semantic Scholar（可选 API key + 条款）、arXiv（请求间隔条款）、OpenLibrary 封面、DOAJ、DataCite、GitHub OAuth Client ID 性质说明；把 PubScholar 标为"高风险，待整改" |
| 应用设置页 | 无逐数据源开关 | 建议在「设置 → 数据源/元数据识别」为中文源（CNKI/NCPSSD/Yiigle/PubScholar/easyScholar）分别加启用开关与"条款提示"小字；**由主线程改 UI** |
| 关于页 | 已有致谢 | 建议增加"网络与数据来源"说明（列出上述官方 API、公共翻译通道、用户自备 Key 项） |

## 9. 下一步（与风险项对应）

1. **R6（P0）**：去硬编码 PubScholar 签名 → 用户配置/可关闭（`01-secret-scan.md` 第 7 节）。
2. **R7（P1）**：Google 免登录通道标注"非官方/可能限流"并支持关闭；pdf2zh 批量翻译默认低并发/可切换官方 API；补各公共接口的超时与退避（cd 已部分存在）。
3. **条款复核（P1）**：由维护者/法务按最新站点条款逐项确认 C-01~C-05、A-03、T-01、T-02、R-06，并把结论回填本表"授权现状"列。
4. **数据最小化**：确认所有外部请求只发检索词/DOI/期刊名，不上传用户文献库内容、阅读记录或凭据（现状：AI 对话按用户配置发往所选模型；翻译按选中段落发往所选引擎；未发现批量上传文献库的行为）。
5. **不改功能**：上述建议均为"加开关 / 加提示 / 加限速 / 去硬编码"，不删除任何现有数据源。
