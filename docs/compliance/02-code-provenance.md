# 02 Zotero 及第三方插件代码溯源（阶段 2）

- **取证日期**：2026-12-27
- **对象**：`D:\CiteWeave\src`（248 文件）、`resources/` 自有脚本、`THIRD_PARTY_LICENSES.md`、`ACKNOWLEDGEMENTS.md`、`README.md`、`package.json`
- **方法**：全文检索来源注释/标识符/URL/依赖 → 对本地上游副本做相似度实测 → 通过公开 GitHub API / raw LICENSE 核实上游许可证（仅访问公开仓库的许可文件，未上传任何本地代码或凭据）。
- **性质声明**：工程侧取证，不构成法律意见。分类用语：
  - **自主实现**：未发现与上游代码的实质重合，或仅使用公开规范/接口；
  - **仅参考思路**：注释声明参考，实测代码不重合或仅个别通用写法重合；
  - **合法移植**：声明移植且上游许可证与 AGPL-3.0-or-later 兼容，需履行保留版权/许可/修改说明义务；
  - **大量复制但声明不完整**：实测重合高而声明缺失（**本次未发现**）；
  - **授权不明**：来源描述模糊、未指明具体上游或无法确认许可；
  - **明确不允许当前用法**：**本次未发现**（站点条款风险见 `04-data-sources.md`，属服务条款而非代码许可）。
- **原则**：不为隐藏来源而改名/改结构；源文件中的"移植自/参考/改写自"注释**全部保留**，并在本表如实登记。本轮**未修改任何 `src/**` 业务源码**。

## 1. 结论摘要

1. **Zotero 主程序 / Zotero Reader 源码：未发现复用或复制**。`src/**` 中不存在 `Zotero.Translate/Zotero.HTTP/Zotero.Prefs/ChromeUtils/Services./XPCOM/PDFViewerApplication` 等调用（仅出现在注释和 `zoteroXpi.ts` 的静态扫描规则字符串中）。与 Zotero 的交互属于**数据格式兼容**：只读导入 `zotero.sqlite`（`node:sqlite` 复制副本读取，`zoteroImportService.ts:1-5`）、读取 `.xpi` 元数据（`zoteroXpi.ts`，`metadata-only`，不执行脚本）、解析 `itemAnnotations` 坐标（`zoteroAnnotations.ts`），以及通过官方 CSL 样式库下载 CSL 样式（CC BY-SA 3.0）。→ **自主实现**；只需现有致谢与商标声明（README / ACKNOWLEDGEMENTS 已含"无隶属关系"）。
2. **Jasminum（AGPL-3.0-or-later，已核实 LICENSE）**：8 个中文 Provider 文件声明"移植自 Jasminum"并剥离 Zotero 运行环境改写 → **合法移植**（同系 AGPL，方向兼容），义务 = 保留上游版权/许可、标注修改、发布时提供对应源码；**待补**：`licenses/upstream/` 上游 LICENSE 副本、版权行（当前只写了项目名+许可证，没有 "Copyright (c) l0o0 …" 版权行）。
3. **Zotero 生态插件（zotero-reference / zotero-reference-linker / reference-guard / zotero-style / easyscholar-mcp / zotero-updateifsE）**：声明"参考/改写自"，对本地可得的上游副本实测**行级重合 0–1 行、token 8-gram 重合极少**（见第 2 节），符合**仅参考思路 + 独立重写**；上游许可均为 AGPL-3.0 或 MIT，均已记入 `THIRD_PARTY_LICENSES.md` 第 3 节（本次核实一致）。
4. **本次新发现的披露遗漏（2 项）**：
   - **LLM-for-Zotero**（`yilewang/llm-for-zotero`，AGPL-3.0；`aiClient.ts:9`、`SettingsPage.tsx:1373` 注明"协议适配思路参考/独立实现"）——**未列入** `THIRD_PARTY_LICENSES.md` 与 `ACKNOWLEDGEMENTS.md`、设置页"关于/致谢"清单。→ 需补披露（低成本，文档改动）。
   - **UB-Mannheim/zotero-ocr**（AGPL-3.0；`nativeOcrService.ts:2,6,196`、`popplerService.ts:6,242` 注明"复用调用思路"与默认参数）——**未列入**上述两份文档。→ 需补披露。
5. **授权不明（1 项，低风险）**：`translationService.ts:144,185`、`resources/pdf2zh_google_translator.py:2` 注释写"Zotero PDF Translate 同款 Google tk 签名算法"，但未写具体上游仓库（Zotero 生态中存在多个"PDF Translate"项目）。`B=406644 / B1=3293161072` 与 `googleTk` 算法是多年来公开流传的 Google 翻译参数/算法，未见与某一插件的逐行复制证据 → 建议把注释改为"公开流传的 Google 翻译 tk 参数/算法（非官方接口）"，并核实参考来源名称，避免指向不明。
6. **citeproc-js（npm `citeproc` 2.5.0，CPAL-1.0 OR AGPL-1.0）**：作为 npm 依赖使用，非复制代码；兼容性仍属**待法务确认**（R4，见 `03-runtime-licenses.md` 与 `COMPLIANCE_AUDIT.md`）。
7. 未发现 `cross-poppler` / `cross-xpdf` 的任何源码引用；Poppler 仅以独立 CLI（`resources/poppler/bin/*.exe`）被 `popplerService.ts` 调用。未发现 `zotero-pdf2zh`、`zotero-better-bibtex`、`chartero` 等其它插件代码。

## 2. 溯源登记表（主表）

| ID | 上游项目 | 上游许可证 / 版权（核实来源） | 我方命中位置（文件:行） | 证据摘要 | 复用形态判断 | 许可义务与当前状态 | 建议处置 |
|---|---|---|---|---|---|---|---|
| P-01 | **Zotero 主程序**（zotero/zotero） | AGPL-3.0（软件）；本项目未复制源码 | 数据接口：`src/main/zotero/zoteroImportService.ts:1-5,132-140`、`src/renderer/src/library/zoteroAnnotations.ts:1-10`、`src/renderer/src/library/zoteroImport.ts:1-8` | 只读复制 `zotero.sqlite` 到临时副本后用 `node:sqlite` 读取；按公开表结构换算批注坐标；grep `Zotero.` API 仅命中注释/扫描规则 | **自主实现**（数据格式兼容） | 无代码许可义务；已声明无隶属（`README.md:76-77`、`ACKNOWLEDGEMENTS.md:15-16`、`THIRD_PARTY_LICENSES.md` 第 9 节） | 保持；在文档中明示"未包含 Zotero 源代码" |
| P-02 | **Zotero Reader**（zotero/reader 及 Zotero 内置阅读器） | AGPL-3.0 | 无源码引用；PDF 渲染用 npm `pdfjs-dist`（Apache-2.0），批注模型自研 `src/renderer/src/reading/readerAnnotations.ts` | grep `PDFViewerApplication/ReaderInstance/Zotero.Reader` 无实现代码 | **自主实现** | 无；`pdfjs-dist` 已列入 `THIRD_PARTY_LICENSES.md:24` | 无需处置 |
| P-03 | **Jasminum（茉莉花）** l0o0/jasminum | **AGPL-3.0-or-later**（2026-12-27 拉取 `raw…/jasminum/main/LICENSE` 为 AGPLv3 全文；"or later" 依据上游源码头，审计记录版本 1.1.48） | `src/main/metadata/providers/chinese/pubScholarProvider.ts:4,13,123,215`；`ncpssdProvider.ts:4,39`；`cnkiProvider.ts:4,7,42,49,101,217`；`cnkiVerification.ts:2,4,50`；`yiigleProvider.ts:4,5,31`；`aiMetadataProvider.ts:4,10,107`；`chineseMetadataProvider.ts:4,60,63,244,251`；`types.ts:4`；`index.ts:4-5`；`src/main/metadata/metadataService.ts:2271`；`src/main/clipping/literatureService.ts:8`；`src/renderer/src/settings/SettingsPage.tsx:1369,1812` | 每个文件头均注明"移植自 Jasminum（AGPL-3.0-or-later）"及对应上游路径（`src/modules/services/*.ts`、`src/utils/llm.ts`、`prompts.ts`、`pdfMetadata.ts`）；剥离 `Zotero.Translate/HTTP/CookieSandbox/HiddenBrowser` 改为 Electron 主进程 `fetch` | **合法移植**（同系 AGPL，兼容）；本地**无** Jasminum 源码副本，**未做相似度实测**（移植程度按上游声明采信） | 保留版权/许可 + 标注修改 + 对应源码。现状：`THIRD_PARTY_LICENSES.md:34-50` 已披露；**缺**上游 LICENSE 副本与明确版权行；`pubScholarProvider.ts:14` 的签名密钥来自 Jasminum（S-01/R6） | ① 归档 `licenses/upstream/jasminum-LICENSE` + 版本/来源快照；② 文件头补 `Copyright (c) l0o0 及 Jasminum 贡献者`；③ 处理 R6；④ 具备条件时拉取 Jasminum 1.1.48 做一次 diff 复核并记录 |
| P-04 | **zotero-reference / Ethereal Reference** MuiseDestiny/zotero-reference | **AGPL-3.0**（GitHub API `/repos/MuiseDestiny/zotero-reference/license` → `agpl-3.0`；本地副本 `.acceptance/plugins-research/zotero-reference/LICENSE` 为 AGPLv3 全文，`pdf.ts`/`utils.ts`） | `src/renderer/src/reading/pdfNavigation.ts:11-13`（头注释），及同文件分栏阅读顺序/条目切分实现（:`参考 MuiseDestiny/zotero-reference` 注释处） | 头注释声明"分栏阅读顺序与条目切分思路参考并改写"；实测 vs `pdf.ts`(622 行)/`utils.ts`(384 行)：行级重合 **0**，token 8-gram 交集 16/5324、11/3420（均为 `.sort((a,b)=>…)`、`replace(/\s+/g,'')` 等通用写法）；我方 `pdfNavigation.ts` 1,127 行 | **仅参考思路 + 独立重写** | AGPL 同系，兼容；保留来源声明即可；`THIRD_PARTY_LICENSES.md:54-61` 已披露 | 归档上游 LICENSE 副本（`.acceptance/plugins-research/zotero-reference/LICENSE` 可复用）至 `licenses/upstream/` |
| P-05 | **zotero-reference-linker** ottersem/zotero-reference-linker | **MIT**（Copyright (c) 2026 Seungmin Park；本地 `.acceptance/plugins-research/zotero-reference-linker/LICENSE` 全文核对一致） | `src/renderer/src/reading/pdfNavigation.ts:13-14` 及"顺序编号校验（参考 zotero-reference-linker 的 plausibleLabeledStarts）"处 | 参考 `PdfSectionExtractor.ts` 的编号连续性校验；实测 vs `PdfSectionExtractor.ts`(380 行)：行级重合 **1**（`for (const item of items) {`），token 8-gram 交集 37/4919（多为正则片段 `\d{1,4}` 等）；vs `CitationParser.ts`(221 行)：行级 0、8-gram 14/3766 | **仅参考思路 + 独立重写** | MIT：保留版权与许可声明；`THIRD_PARTY_LICENSES.md:62-73` 已含 MIT 文本与版权行 | 归档 `licenses/upstream/zotero-reference-linker-LICENSE` |
| P-06 | **reference-guard** liangliu-nlp/reference-guard | **MIT**（Copyright (c) 2026 Reference Guard contributors；本地 `.acceptance/plugins-research/reference-guard/LICENSE` 核对一致；README 说明其为 OpenAI Codex 实现的独立 Zotero 插件、交互受 Google Scholar PDF Reader 启发但未捆绑其代码） | `src/renderer/src/reading/readerAnnotationHit.ts:1-5,19-43` | 复用"按点命中最小标注矩形（重叠取最小面积）"做法；实测 vs `ref-guard.js`(662 行)：我方 43 行，行级重合 **0**，token 8-gram 交集 3/466（`hits.reduce((best, …` 一行） | **仅参考思路 + 独立重写** | MIT：保留版权与许可声明；`THIRD_PARTY_LICENSES.md:74-86` 已含 MIT 文本与版权行 | 归档 `licenses/upstream/reference-guard-LICENSE` |
| P-07 | **zotero-style** MuiseDestiny/zotero-style | **AGPL-3.0**（GitHub API `/repos/MuiseDestiny/zotero-style/license` → `agpl-3.0`；`raw …/main/LICENSE` 404，默认分支文件名不同） | `src/main/journal/easyScholarApi.ts:9`（头注释"字段映射参考并改写自 `src/modules/easyscholar.ts`"）；同文件 easyScholar 字段映射/调用实现 | 声明"参考并改写"；本地**无** zotero-style 源码快照，**未做相似度实测** | **声明改写/参考（改写程度待核）**；因上游 AGPL-3.0 与项目兼容，分类上按**合法移植/改写**处理 | AGPL 同系兼容；保留来源与上游 LICENSE；`THIRD_PARTY_LICENSES.md:87-92` 已披露、`ACKNOWLEDGEMENTS.md:54-57` 已致谢 | ① 拉取上游 `easyscholar.ts` 做一次 diff 复核并归档版本；② 归档 LICENSE 至 `licenses/upstream/zotero-style-LICENSE` |
| P-08 | **easyscholar-mcp** tanskeran/easyscholar-mcp | **MIT**（Copyright (c) 2026 tanskeran；2026-12-27 拉取 `raw…/main/LICENSE` 核实） | `src/main/journal/easyScholarApi.ts:10`（字段映射 / 名称变体 / 限流思路） | 声明参考 `src/easyscholar_mcp/server.py`；本地无副本，未实测 | **仅参考思路（声明）** | MIT：保留版权与许可；`THIRD_PARTY_LICENSES.md:93-103` 已含 MIT 文本与版权行 | 归档 `licenses/upstream/easyscholar-mcp-LICENSE` |
| P-09 | **zotero-updateifsE** redleafnew/zotero-updateifsE | **AGPL-3.0**（GitHub API `/repos/redleafnew/zotero-updateifsE/license` → `agpl-3.0`） | `src/main/journal/easyScholarApi.ts:8`（issue #38 返回样例、issue #156 调用代码） | 仅参考公开 issue 的返回样例/调用方式，未复制代码 | **仅参考思路/样例** | 致谢即可；`THIRD_PARTY_LICENSES.md:104-105`、`ACKNOWLEDGEMENTS.md:74-76` 已列 | 保持 |
| P-10 | **LLM-for-Zotero** yilewang/llm-for-zotero（manifest：`"name": "LLM for Zotero"`, `"version": "3.9.24"`, `"author": "Yile Wang"`, `homepage_url: https://github.com/yilewang/llm-for-zotero`，见 `.acceptance/zotero-llm/xpi-src/manifest.json`） | **AGPL-3.0**（2026-12-27 拉取 `raw…/llm-for-zotero/main/LICENSE` 为 AGPLv3 全文） | `src/main/ai/aiClient.ts:9-10`（"协议适配思路参考…多协议支持，此处为…独立实现，未直接复制其源码"）；`src/renderer/src/settings/SettingsPage.tsx:1373`（"LLM-for-Zotero（AI助手协议与交互参考，独立实现）"） | 仅声明参考多协议适配思路；本地测试夹具 `.acceptance/zotero-llm/xpi-src/prefs.js` 与 `aiClient.ts` 实测：行级重合 0、token 8-gram 交集 0（但该夹具只有 prefs/manifest，非完整上游源码，不构成充分比对） | **仅参考思路（声明）；独立实现** | **披露遗漏**：未列入 `THIRD_PARTY_LICENSES.md` / `ACKNOWLEDGEMENTS.md`；上游 AGPL-3.0 与项目兼容 | ① 在 `THIRD_PARTY_LICENSES.md` 第 3 节与 `ACKNOWLEDGEMENTS.md` 增补 LLM-for-Zotero（Yile Wang，AGPL-3.0）；② 归档上游 LICENSE；③ 若后续引入其更多实现需按 AGPL 附源 |
| P-11 | **zotero-ocr** UB-Mannheim/zotero-ocr | **AGPL-3.0**（GitHub API `/repos/UB-Mannheim/zotero-ocr/license` → `agpl-3.0`，LICENSE 路径 `LICENSE`） | `src/main/metadata/nativeOcrService.ts:2,6,196`（调用思路、默认参数 PSM 3 / `chi_sim+eng` / 300 DPI）；`src/main/metadata/popplerService.ts:6,242`（`pdftoppm -png -r <dpi>`） | 仅参考命令行调用方式与默认参数；本地无上游源码，未实测 | **仅参考思路** | **披露遗漏**：未列入两份文档；上游 AGPL-3.0，兼容 | ① 增补致谢（UB-Mannheim/zotero-ocr，AGPL-3.0）；② 归档 LICENSE；③ 若后续移植其 TS 代码需按 AGPL 声明 |
| P-12 | **Zotero PDF Translate**（注释未写仓库；Zotero 生态存在多个同名/近名项目） | **授权不明**（未指明具体项目；`tk` 算法与 `B/B1` 常量系公开流传的 Google 翻译参数） | `src/main/translation/translationService.ts:144-185`（`googleTk`，`b = 406644`、`b1 = 3293161072`）；`resources/pdf2zh_google_translator.py:2,12-13` | 注释"同款 Google tk 签名算法"；无其它插件代码特征；属于对公开逆向常量的复刻 | **授权不明（仅算法复刻，未见代码复制）** | 风险低；但注释指向不明，且该接口为非官方端点（R7） | ① 将注释改为"公开流传的 Google 翻译 tk 参数/算法（非官方接口）"，不再写"某某插件同款"或补全具体项目+许可核实；② 保留可关闭/替换官方 API 的能力（见 04 报告 T-02） |
| P-13 | "Zotero Refs 类插件"（泛称） | 未指具体项目 | `src/main/reference/referencesService.ts:4`（"对齐 Zotero Refs 类插件的做法"） | 实际为 OpenAlex/Crossref/Semantic Scholar 公开 API 组合，属常规用法 | **仅做法参考（无具体来源）** | 无 | 注释改为明确列出公开 API 数据源即可；低风险 |
| P-14 | **citeproc-js**（npm `citeproc` 2.5.0） | **CPAL-1.0 OR AGPL-1.0**（npm 元数据） | `src/main/citation/cslEngine.ts:67` 等；`package.json` 依赖 | npm 依赖，随包分发 | **第三方依赖（非复制）** | **待法务确认**（R4）；`THIRD_PARTY_LICENSES.md:737-741` 已改为风险提示；`ACKNOWLEDGEMENTS.md:28-32` 已署名 | 法务意见；关于页展示 CPAL 链接与署名（R4） |
| P-15 | **CSL 样式/语言包**（citation-style-language/styles、locales，经 zotero.org 下载） | **CC BY-SA 3.0** | `src/main/citation/cslStyleStore.ts:4-5,35-36,41-51`、`cslEngine.ts:67-73`、`src/shared/journalStylePresets.ts:9`（预装样式列表为样式 ID） | 运行期按需下载到用户目录，不随包分发 | **数据/内容引用（不复制进仓库）** | 不随包则义务轻；需署名与来源说明（已有 `THIRD_PARTY_LICENSES.md:743-748`） | 关于页/引用页保留来源与许可说明（R12） |
| P-16 | **Zotero 官方样式镜像**（`fastly/gcore/cdn.jsdelivr.net`、`raw.githubusercontent.com`） | 属 CDN 镜像，非代码来源 | `cslEngine.ts:67-73`、`cslStyleStore.ts:41-51` | 样式下载失败时的回退镜像 | **仅网络端点** | 无 | 见 `04-data-sources.md` |
| P-17 | **PDF2ZH / BabelDOC / PyMuPDF / Tesseract / Leptonica / Poppler / Python** | AGPL-3.0 / GPL / Apache-2.0 / BSD-2 / PSF-2.0 | `resources/pdf2zh-runtime/**`、`resources/tesseract/**`、`resources/poppler/**`；调用处 `src/main/pdf2zh/pdf2zhService.ts`、`nativeOcrService.ts`、`popplerService.ts` | 二进制/库分发，非源码复制 | **第三方运行时（再分发）** | 详见 `03-runtime-licenses.md`；**当前许可文本与源码要约不全（R2/R3）** | 见 03 报告 |
| P-18 | **cross-poppler / cross-xpdf / zotero-pdf2zh / zotero-better-bibtex 等** | — | 无命中 | 全文检索无相关标识符（历史调研结论是"直接调用 Poppler/Tesseract CLI"） | **未使用** | — | 无 |

## 3. 相似度实测记录（本地上游副本）

> 脚本：只读比对；对非空行去注释、压空白后按 ≥18 字符行集合求交；token 按 `[A-Za-z_$][\w$]*|\d+|\S` 切分后取 8-gram 交集。上游副本取自 `.acceptance/plugins-research/`（研究用克隆，不公开）。

| 我方文件（行数） | 上游副本（行数） | 行级重合 | token 8-gram 交集（我方/上游） | 结论 |
|---|---|---|---|---|
| `src/renderer/src/reading/pdfNavigation.ts`（1,127） | `zotero-reference/pdf.ts`（621） | 0 | 16 / 10636 / 5324 | 思路参考，独立实现 |
| 同上 | `zotero-reference/utils.ts`（383） | 0 | 11 / 10636 / 3420 | 同上 |
| 同上 | `zotero-reference-linker/PdfSectionExtractor.ts`（380） | 1（`for (const item of items) {`） | 37 / 10636 / 4919 | 同上 |
| 同上 | `zotero-reference-linker/CitationParser.ts`（221） | 0 | 14 / 10636 / 3766 | 同上 |
| `src/renderer/src/reading/readerAnnotationHit.ts`（43） | `reference-guard/ref-guard.js`（662） | 0 | 3 / 466 / 5652 | 思路参考，独立实现 |
| `src/main/ai/aiClient.ts`（529） | `.acceptance/zotero-llm/xpi-src/prefs.js`（176，非完整上游） | 0 | 0 / 4210 / 1686 | 夹具不含可比对实现，仅作旁证 |

**局限**：Jasminum、zotero-style、easyscholar-mcp、zotero-ocr、LLM-for-Zotero 的完整上游源码本地均不存在，**未做代码级比对**；这些项目的复用程度以源文件头声明为准，列入"待核实/待补证据"。

## 4. 上游许可证核实结果（2026-12-27）

| 上游 | 核实方式 | 结果 | 备注 |
|---|---|---|---|
| l0o0/jasminum | `raw.githubusercontent.com/l0o0/jasminum/main/LICENSE` | AGPLv3 全文 | 文档按 AGPL-3.0-or-later 记录（上游源码头）；归档时保留原文 |
| MuiseDestiny/zotero-reference | GitHub API `/license` + 本地副本 | AGPL-3.0 | 本地副本 LICENSE = AGPLv3 全文 |
| ottersem/zotero-reference-linker | 本地副本 LICENSE | MIT (c) 2026 Seungmin Park | 与 `THIRD_PARTY_LICENSES.md` 一致 |
| liangliu-nlp/reference-guard | 本地副本 LICENSE + README | MIT (c) 2026 Reference Guard contributors | 与 `THIRD_PARTY_LICENSES.md` 一致 |
| MuiseDestiny/zotero-style | GitHub API `/license` | AGPL-3.0 | LICENSE 文件名非 `main/LICENSE` |
| tanskeran/easyscholar-mcp | `raw…/main/LICENSE` | MIT (c) 2026 tanskeran | 与 `THIRD_PARTY_LICENSES.md` 一致 |
| redleafnew/zotero-updateifsE | GitHub API `/license` | AGPL-3.0 | 仅 issue 参考 |
| yilewang/llm-for-zotero | `raw…/main/LICENSE` + 本地插件 manifest | AGPL-3.0 | **本次新增披露** |
| UB-Mannheim/zotero-ocr | GitHub API `/license` | AGPL-3.0 | **本次新增披露** |

> 获取许可证文本只读公开 URL；未向任何外部服务提交本仓库代码、截图或凭据。

## 5. 与现有文档的差异（需同步修订）

| 文档 | 现状 | 需补 |
|---|---|---|
| `THIRD_PARTY_LICENSES.md` 第 2 节 | 列 Jasminum 与复用范围 | 补版权行说明；补"上游 LICENSE 副本位置" |
| `THIRD_PARTY_LICENSES.md` 第 3 节 | 列 zotero-reference、linker、reference-guard、zotero-style、easyscholar-mcp、zotero-updateifsE | **补 LLM-for-Zotero（AGPL-3.0）、UB-Mannheim/zotero-ocr（AGPL-3.0）**；"Zotero PDF Translate 同款"改为"公开流传的 Google 翻译 tk 参数"；"Zotero Refs 类插件"改为公开 API 列表 |
| `ACKNOWLEDGEMENTS.md` 一、"开源项目与贡献者" | 未含上述两项 | 补 **LLM for Zotero（Yile Wang）**、**zotero-ocr（UB-Mannheim）** 条目（含许可、链接、用途） |
| 设置页「关于→开源致谢」（`SettingsPage.tsx`，主线程编辑中） | 列为"LLM-for-Zotero（AI助手协议与交互参考，独立实现）"与"Tesseract OCR（UB-Mannheim 构建）" | 建议致谢页补 `zotero-ocr` 条目（与 Tesseract 分开），并注明 LLM-for-Zotero 为 AGPL-3.0；**由主线程改 UI，本 agent 未改** |
| `licenses/upstream/` | 不存在 | 新建并归档 9 份上游 LICENSE（Jasminum、zotero-reference、linker、reference-guard、zotero-style、easyscholar-mcp、updateifsE、llm-for-zotero、zotero-ocr）+ 来源/版本/获取日期 `README.md` |

## 6. 尚需原作者授权或专业法律复核清单

| # | 事项 | 为什么需要 | 建议动作 | 优先级 |
|---|---|---|---|---|
| L-1 | `citeproc`（CPAL-1.0 OR AGPL-1.0）与 AGPL-3.0-or-later 组合 | CPAL 有归属/署名条款；AGPL-1.0 与 AGPL-3.0 是不同版本，不能想当然兼容 | 律师意见；关于页展示 citeproc-js 署名与 CPAL 链接；必要时替换/隔离 | P0 |
| L-2 | Poppler（GPLv2-only 还是 or-later）随包分发义务 | 上游 `COPYING` 为 GPLv2 文本；`resources/poppler/share/poppler/COPYING` 只是 poppler-data 的许可，`bin/` 无许可文本 | 核对 Poppler 26.09.0 源码头；提供 GPL 全文 + 对应源码/书面要约；确认"独立可执行聚合"边界 | P0 |
| L-3 | Levenshtein 0.28.0（GPL-2.0-or-later）随 Python 运行时分发 | GPL-2.0-or-later 与 AGPLv3 组合的相容性路径 | 律师确认；保留许可文本、提供源码链接 | P1 |
| L-4 | Jasminum 移植范围与版本（1.1.48） | 本地无上游快照，无法 diff；"合法移植"结论基于声明 | 拉取对应 tag 复核 + 归档；保留版权行与修改说明 | P1 |
| L-5 | zotero-style 改写程度 | 声明"参考并改写"，未实测 | 拉取 `src/modules/easyscholar.ts` diff 并归档 | P1 |
| L-6 | LLM-for-Zotero / zotero-ocr 是否仅"思路参考" | 声明独立实现/调用思路，但无本地完整上游可 diff；上游均为 AGPL-3.0 | 内部复核（拉取上游比对）→ 若仅为思路，补致谢即可；若有复制，补 AGPL 许可与来源 | P1 |
| L-7 | "Zotero PDF Translate 同款 tk 算法"来源 | 指向不明；算法/常量属公开流传 | 修订注释为公开参数来源；若确有某插件代码来源则补披露或重写 | P2 |
| L-8 | Zotero 名称/商标使用边界（R11） | 源码/文档中 Zotero 字样众多，属说明性使用 | 保留"无隶属"声明；不使用 Logo；对外文案避免"官方/同款/合作"暗示 | P1 |

> 结论：**当前未发现"明确不允许当前用法"的复用**；也未发现"大量复制但声明不完整"。需要补的是：2 项新披露（P-10、P-11）、上游 LICENSE 副本与版权行（P-03、P-04~P-08）、1 项来源表述修订（P-12），以及 L-1/L-2/L-3 的法务确认。

## 7. 本轮未做（边界说明）

- 未修改 `src/renderer/src/**`、`src/main/**` 业务源码（含注释）；文档修订建议由主线程或后续文档窗口实施。
- 未创建 `licenses/upstream/`（需要下载/复制上游 LICENSE 原文；可在下一轮按上表执行，`.acceptance/plugins-research/*/LICENSE` 已有 3 份本地副本可直接复用）。
- 未对上游仓库做更深克隆；未将任何本地文件上传外部服务。
