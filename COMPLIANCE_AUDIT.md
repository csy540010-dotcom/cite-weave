# Cite Weave 发布前开源合规审计报告

- **审计日期**：2026-12-26
- **审计对象**：`D:\CiteWeave` 本地工作区（版本 1.0.0）及其公开 GitHub 仓库 `csy540010-dotcom/cite-weave`
- **审计范围**：自身许可证与源码可获得性、复用代码的署名与兼容性、随安装包分发的本地运行时（Python/PDF2ZH/BabelDOC/PyMuPDF/Poppler/Tesseract 等）、前端依赖、外部数据/翻译接口、图标与商标、发布流程与敏感文件。
- **性质声明**：本报告是工程侧合规盘点，**不构成法律意见**；涉及许可证兼容性（尤其 citeproc-js、Poppler/GPL）与对外商业化/赞助前，建议由专业律师复核。
- **证据时点**：本地 `git status`、`git ls-files`、GitHub API、`package-lock.json`、`resources/` 实际文件与元数据；截至 2026-12-26。

## 整改进展（2026-12-27 专项审计）

> 本节为滚动进展，原报告正文（一～九节）保留未改；详细证据与方案见 `docs/compliance/`。

- **整体状态**：**P0（R1/R2/R3/R6）仍未关闭**，仍不建议对外分发安装包、公开仓库或开启赞助收款入口。本轮未改业务源码、未打包、未做任何 git 写操作。
- **新增产出**：`docs/compliance/01-secret-scan.md`（阶段 1 敏感信息排查 + 公开源码文件清单规则 + PubScholar 迁移方案）、`02-code-provenance.md`（阶段 2 代码溯源登记表 P-01~P-18 + 法务清单 L-1~L-8）、`03-runtime-licenses.md`（阶段 3 运行时许可清点与 `resources/licenses/` 结构）、`04-data-sources.md`（阶段 4 数据源/接口台账）、`05-remediation-status.md`（R1–R13 状态与下一步）；`scripts/audit/run-audit.mjs` + `package.json` 的 `audit:secrets|licenses|resources|release|all`。
- **本轮核对结果**：
  - 敏感信息：1,125 个文本文件 + Git 全历史扫描；**真实硬编码仅 `pubScholarProvider.ts:14`**（`6m6…95`，32 位，即 R6），其余命中均为占位符/变量名/运行时注入；无 `.env`、无私钥/JWT/sk-/ghp_ 等；未发现本机路径或个人信息入库。
  - `.gitignore` 追加 `__pycache__/`、`*.py[cod]` 与 `resources/{pdf2zh-runtime/python,pdf2zh-runtime/cache,poppler,tesseract}/`（运行时二进制不入源码仓库；已用 `git check-ignore` 验证）；`.acceptance/` 覆盖确认（其中含第三方论文译文 PDF、用户文献库 LevelDB 快照、上游源码副本，禁止 `git add -f`）。
  - 代码溯源：Zotero 主程序/Reader 未发现源码复用（仅数据格式兼容）；Jasminum 为同系 AGPL 合法移植（需补上游 LICENSE 副本/版权行）；zotero-reference、zotero-reference-linker、reference-guard 对本地副本实测行级重合 0–1 行（属仅参考思路/独立重写）；**新发现 2 处披露遗漏**：LLM-for-Zotero（AGPL-3.0）、UB-Mannheim/zotero-ocr（AGPL-3.0）；"Zotero PDF Translate 同款 tk 算法"表述指向不明待修订。
  - 运行时许可：Python 133 包中 5 个缺许可文件（ffmpy/gradio_client/onnxruntime/tencentcloud-sdk×2）；`resources/tesseract/` 与 `resources/poppler/bin/` 仍无许可文本；**更正**：`resources/poppler/share/poppler/` 下存在 `COPYING`/`COPYING.gpl2`/`COPYING.adobe`，但仅覆盖 poppler-data 编码数据（且缺 `COPYING.gpl3`），不覆盖 Poppler 本体。`licenses/` 目前仍只有 `runtime-python-packages.csv`。
  - 数据源：完成域名/接口台账（`04-data-sources.md`）；Crossref/OpenAlex/Semantic Scholar/Europe PMC/arXiv/DataCite/Open Library/DOAJ/GitHub 为官方公开 API；CNKI/NCPSSD/Yiigle 为网页接口（待条款复核）；PubScholar 为逆向签名高风险；easyScholar 为官方开放接口 + 用户 Key；Google 免登录/MyMemory 为非官方公共通道；**未删除任何数据源**。
  - 新增运行期安全发现（非仓库泄露，见 `05` N-01~N-03）：WebDAV 同步快照包含 `citeweave.settings.ai`（含 AI Key）；AI Key 存 localStorage 明文；WebDAV/共享池密码明文存 userData。
- **门禁现状**（`npm run audit:release` 如实 exit 1）：`audit:secrets` 仅报 `pubScholarProvider.ts:14`；`audit:licenses` 11 项待补（2 披露 + 9 上游 LICENSE 副本）；`audit:resources` 10 项待补 + 5 个 Python 包缺许可；R1 源码入 Git 仍为 0/248；`package.json` homepage、`electron-builder.yml` appId/publish.url 占位仍在。
- **建议下一步顺序**：① 去掉 PubScholar 硬编码（外置配置/可关闭）→ `audit:secrets` 转绿；② 补 `THIRD_PARTY`/`ACKNOWLEDGEMENTS` 2 项披露与表述修订 + 建 `licenses/upstream/`（9 份 LICENSE）→ `audit:licenses` 转绿；③ 建 `resources/licenses/**`（含 `SOURCE-OFFER.md`）→ `audit:resources` 转绿；④ 合法窗口内提交推送全部源码/文档并打 tag → R1；⑤ 法务确认 citeproc/Poppler；⑥ 修占位元数据与同步 AI Key 问题。详见 `docs/compliance/05-remediation-status.md`。
- **2026-12-27 晚补充（compliance-licenses 整改：R2/R3/R5）**：
  - **R5 门禁转绿**：`THIRD_PARTY_LICENSES.md` §3 与 `ACKNOWLEDGEMENTS.md` 补 LLM-for-Zotero（yilewang，AGPL-3.0）、UB-Mannheim/zotero-ocr（AGPL-3.0）披露与致谢；新建 `licenses/upstream/` 归档 9 份上游 LICENSE 原文（6 份 AGPL-3.0 全文 + 3 份 MIT；3 份复制自 `.acceptance/plugins-research/`，6 份取自 GitHub raw；blob SHA-1 与 GitHub `/license` API 逐一一致）+ `README.md`（仓库/默认分支/版本/tag/commit/获取日期/对应文件/复现命令）；`node scripts/audit/run-audit.mjs licenses` **exit 0**（原 11 项待补清零）。源码文件头版权行与 `src` 内 2 处注释表述（"Zotero PDF Translate 同款"、"Zotero Refs 类插件"）属代码窗口，仍未改。
  - **R2 部分修复**：`resources/licenses/**` 10 个必备文件全部建立——`README.md`、`SOURCE-OFFER.md`、`THIRD-PARTY-NOTICES.txt`、`pdf2zh-runtime/COPIED-LICENSES.txt`（128 包 / 171 个许可文件原样汇总）、`pdf2zh-runtime/MISSING-PACKAGE-LICENSES.txt`（5 个缺许可包原文，逐节注来源/版本/tag/SHA-256）、`pdf2zh-runtime/PYTHON-LICENSE.txt`、`pdf2zh-runtime/requirements-lock.txt`（133 包锁定，N-07）、`tesseract/LICENSE-tesseract.txt`（Apache-2.0，tag 5.4.0）、`tesseract/LICENSE-leptonica.txt`（BSD-2，tag 1.84.1）、`poppler/COPYING`（Poppler 26.09.0 GPLv2）、`poppler/COPYING.gpl3` 与 `poppler/poppler-data/*`（poppler-data 0.4.12，补 `COPYING.gpl3` 35,147 字节）、`tesseract|poppler/DLL-NOTICES.txt`、`runtime-assets/DOWNLOADED-AT-RUNTIME.md`。`node scripts/audit/run-audit.mjs resources` **exit 1**，仅剩 1 项：`site-packages` 中 5 个 dist-info 仍无许可文件（`ffmpy-1.0.0`、`gradio_client-1.10.4`、`onnxruntime-1.32.0`、`tencentcloud_sdk_python_common-3.1.229`、`tencentcloud_sdk_python_tmt-3.1.129`）——许可原文已入 `MISSING-PACKAGE-LICENSES.txt`，未改动 `site-packages`；随附 DLL 的逐组件许可全文仍待补。
  - **R3 部分**：`resources/licenses/SOURCE-OFFER.md` 已建（Poppler 26.09.0、poppler-data 0.4.12、pdf2zh-next 2.10.2、BabelDOC 0.7.1、PyMuPDF 1.28.2、Levenshtein 0.28.0 的版本、上游 tag/commit、源码 URL（GitLab 归档、PyPI sdist + sha256）、未修改说明、GPLv2 §3 / GPLv3 §6 / AGPLv3 §6 ≥3 年书面要约与发布清单）；联系方式仍为占位、未随 Release 分发、法务 L-2/L-3 未确认，**仍未关闭**。
- **2026-12-27 晚主线程整改 + DLL/模型核查（compliance-dll-models）**：
  - **R6 已修复**：`pubScholarProvider.ts` 删除硬编码签名密钥，改为运行期从 `CITEWEAVE_PUBSCHOLAR_SIGNATURE_SECRET` 环境变量或 `userData/pubscholar-config.json` 装载（`src/main/metadata/pubScholarSecret.ts`），未配置时 `chineseMetadataProvider` 记 `errorKind:'unconfigured'` 跳过该源、其余中文源与 AI 兜底不受影响；渲染层仅暴露 `pubScholarStatus()`（`{configured:false,source:'none',masked:''}`）。
  - **N-01 已关闭**：新增 `src/renderer/src/sync/syncSnapshot.ts`，WebDAV 上传快照递归剔除 AI 设置中的密钥字段，恢复时丢弃远程密钥并保留本机已有密钥；`SyncPage` 提示同步内容不含 AI 密钥。N-02/N-03（AI Key、WebDAV/共享池密码 safeStorage）仍待做。
  - **R9 占位元数据已清除**：`package.json homepage` 改为 GitHub 仓库 URL；`electron-builder.yml appId: com.citeweave.app` 并删除占位 `publish` 块；`setAppUserModelId('com.citeweave.app')`。打包脚本入仓/BUILDING.md/运行时校验清单仍未做。
  - **R2/R3 许可补齐**：5 个缺许可 Python 包改为集中归档到 `resources/licenses/pdf2zh-runtime/packages/<包名-版本>/LICENSE` + `package-license-map.json`，`audit:resources` 以 PEP 503 名称归一化 + 版本/字节数/sha256 校验（未修改第三方 `site-packages`；篡改哈希或删映射项会 exit 1）。Tesseract 目录 52/52、Poppler 目录 143/143 二进制全部归属，逐组件许可全文归档于 `resources/licenses/{tesseract,poppler}/dll-licenses/`（39 + 29 份原文及各自 INDEX.md，含来源 URL/tag/获取日期/sha256）；Tesseract 13 个、Poppler 12 个项目版本未判定。`SOURCE-OFFER.md` 联系方式落实为项目公开 Issues URL（仓库公开前不可达），并补 LGPL 源码归档线索；`electron-builder.yml`/`repack.mjs` 已将 `ACKNOWLEDGEMENTS.md` 与 `licenses/**` 随包，重打包后 `app.asar` 实测含 `licenses/upstream/**` 与 `*/dll-licenses/**`。
  - **运行期模型/资产核查（`runtime-assets/MODELS-AND-ASSETS.md`、`docs/compliance/06-dll-and-model-licenses.md`）**：仅 tiktoken `o200k_base` 缓存（3,613,922 B，MIT）随包；版面模型权重（模型卡声明 Apache-2.0，上游代码仓库 AGPL-3.0，定性待法务）、38 个字体（336.3 MB，OFL-1.1/Unlicense，MaruBuri 待确认）、146 个 cmap（7.71 MB，许可未声明）均不随包。
  - **门禁实测**：`audit:secrets`、`audit:licenses`、`audit:resources` 均 **exit 0**；`audit:release` 仅剩 R1（`src/` 等未入 Git，按要求暂不推送）。**自动审计通过不等于全部法律合规义务已履行**：R1 源码公开、R4/L-1~L-3 法务意见、模型/字体/cmap 许可定性、DLL 版本未判定项、MSVC 再分发声明、R13 CSV 校正、R5 源文件头版权行、R7 数据源开关、关于页许可入口等仍未完成。继续不公开发布、不上线赞助、不推送 GitHub。

## 一、结论摘要

1. **当前状态不适合对外分发安装包或开启赞助**。最核心的问题不是“用了 Zotero 生态代码”，而是 **AGPL-3.0 的对应源码提供义务尚未落实**：
   - 本地 `src/` 共 234 个文件，Git 跟踪的 `src` 文件只有已删除的 `src/index.js` 1 个；`LICENSE`、`THIRD_PARTY_LICENSES.md`、全部业务源码与大部分配置均未提交；
   - 公开仓库 `csy540010-dotcom/cite-weave` 为 public、默认分支 `main`，最后推送时间为 2026-12-17（size 1KB），`src/main/index.ts` 返回 Not Found；
   - 如果已把 `dist/win-unpacked` 或安装包发给任何人，而对方拿不到对应版本完整源码，则已触发 AGPL 合规风险；如果尚未对外分发，仍处于可修复阶段。
2. **复用开源代码本身法律上可行**：项目已采用 AGPL-3.0-or-later，与 Jasminum（AGPL-3.0-or-later）、zotero-reference / zotero-style（AGPL-3.0）、MIT 插件方向兼容；但清单与来源声明已发现遗漏（zotero-style、easyscholar-mcp），且上游版权/许可文本未系统归档。
3. **随包运行时是第二个高风险区**：安装包实际分发 Poppler（GPL）、Tesseract（Apache-2.0 及其他 DLL 许可）、Python 3.12 + 133 个发行包（含 pdf2zh-next / BabelDOC / PyMuPDF AGPL-3.0、Levenshtein GPL-2.0-or-later 等），这些目录目前没有集中、完备的许可证文本与源码获取说明；`resources/poppler`、`resources/tesseract` 下甚至没有任何 LICENSE/COPYING 文件。
4. **`citeproc`（CPAL-1.0 OR AGPL-1.0）的兼容性不能想当然**：原清单将其视为普通依赖，但 CPAL/AGPL-1.0 与 AGPL-3.0-or-later 的组合需要专业确认，属于发布前必须关闭的待核项。
5. **外部接口条款风险独立存在**：`pubScholarProvider.ts` 硬编码了从 Jasminum 移植的、注释称为“逆向分析得到”的签名密钥；CNKI/NCPSSD/亿高/easyScholar/Google Translate/MyMemory 等接口均有各自服务条款，建议对外发布前处理硬编码密钥并保留可关闭开关。
6. **赞助模式可以保留**：在遵守 AGPL 与各上游许可的前提下，自愿赞助本身不违法；但必须坚持“免费开源、透明致谢、自愿赞助、尊重上游作者”，不设付费功能/付费墙、不卖他人插件，且先完成本报告 P0 项再上线收款入口。

### 风险等级统计

| 等级 | 数量 | 说明 |
|---|---|---|
| 高 | 4 | 阻断发布/赞助，需立即修复 |
| 中 | 6 | 发布前需补齐或法务确认 |
| 低 | 3 | 完善项，持续维护 |

## 二、关键证据清单

### 2.1 项目自身与仓库状态

| 检查项 | 实测结果 | 证据来源 |
|---|---|---|
| 本地 `package.json` 版本 | `1.0.0`，`license: AGPL-3.0-or-later` | `package.json` |
| 根目录 `LICENSE` | GNU AGPL v3 全文（34520 字节） | `LICENSE` |
| 本地 `src/` 文件数 | 234 个，全部未跟踪 | `find src -type f` / `git ls-files -o src` |
| Git 已跟踪文件总数 | 4 个：`.gitignore`、`README.md`、`package.json`、`src/index.js`（已删除） | `git ls-files` |
| 工作区变更 | 25 项变更（3 修改、21 未跟踪 + 删除），不含忽略目录；另有 `.acceptance/` 等未被忽略/跟踪的验收产物 | `git status --porcelain` |
| `LICENSE` / `THIRD_PARTY_LICENSES.md` 入 Git | 否（`??` 未跟踪） | `git status` |
| 公开仓库 | `csy540010-dotcom/cite-weave`，public，最后 push `2026-12-17T14:30:07Z`，size 1KB | GitHub API `/repos` |
| 公开仓库源码可见性 | `GET /contents/src/main/index.ts` → `Not Found` | GitHub API |
| 本地主分支 | `main` 指向 `dfe5d9c`（2026-12-17 Add initial source code） | `git log` |
| 打包配置 | `electron-builder.yml` 含 `files: resources/**`、`extraResources: resources/pdf2zh-runtime`；`appId: com.electron.app`、`publish.url: https://example.com/auto-updates` 为占位 | `electron-builder.yml` |
| README 宣称 | 已写明「开源」「AGPL-3.0-or-later」及部分致谢，但先前未覆盖运行时、缺失来源与源码对应关系 | `README.md` |
| 文档范围 | `README.md` 74 行、`THIRD_PARTY_LICENSES.md` 712 行，原清单无「本地运行时」章节 | 审计时文件 |

### 2.2 复用代码及上游许可证（已实测）

| 上游项目 | 上游许可证（GitHub API / LICENSE 实测） | 本项目使用位置 | 原清单是否披露 | 评价 |
|---|---|---|---|---|
| Zotero 软件/生态 | AGPL-3.0（软件）；CSL 样式为 CC BY-SA 3.0 | 引文样式下载、citeproc 生态、插件导入（metadata-only） | 部分说明 | 未随包分发 Zotero 代码本身；需商标声明与来源说明 |
| l0o0/jasminum | AGPL-3.0-or-later | `src/main/metadata/providers/chinese/*`、`aiMetadataProvider.ts` 等 | 已披露（第 2 节） | 方向兼容；源文件有来源头注释；未附上游 LICENSE 副本 |
| MuiseDestiny/zotero-reference | AGPL-3.0 | `src/renderer/src/reading/pdfNavigation.ts` 分栏/条目思路改写 | 已披露（第 3 节） | 改写思路为主；保留声明即可 |
| ottersem/zotero-reference-linker | MIT（Copyright (c) 2026 Seungmin Park） | `pdfNavigation.ts` 编号连续性校验思路 | 已披露（第 3 节） | 已附 MIT 文本 |
| liangliu-nlp/reference-guard | MIT（Copyright (c) 2026 Reference Guard contributors） | `readerAnnotationHit.ts` 命中检测思路 | 已披露（第 3 节） | 已附 MIT 文本 |
| MuiseDestiny/zotero-style | **AGPL-3.0** | `src/main/journal/easyScholarApi.ts` 字段映射/接口调用思路 | **未披露（本次补齐）** | 需补来源声明与许可证 |
| tanskeran/easyscholar-mcp | **MIT（Copyright (c) 2026 tanskeran）** | `src/main/journal/easyScholarApi.ts` 字段映射/名称变体/限流 | **未披露（本次补齐）** | 需附 MIT 文本 |
| redleafnew/zotero-updateifsE | 项目公开（以仓库为准） | issue 样例参考，未复制代码 | 未提及 | 仅鸣谢即可，已补充 |

### 2.3 随包前端/Node 组件（实际分发）

| 组件 | 版本 | 许可证 | 证据/备注 |
|---|---|---|---|
| Electron | 44.13.2（package.json `^44.7.2`，本地安装 44.13.2） | MIT | Chromium/Node 自带第三方声明需随包保留 `LICENSES.chromium.html` |
| React / React DOM | 19.3.1 | MIT | 经 Vite 打入 `out/renderer` |
| pdfjs-dist | 6.5.438 | Apache-2.0 | PDF.js |
| @napi-rs/canvas | 1.2.1 | MIT | 原生 `.node` 在 `app.asar.unpacked` |
| citeproc | 2.5.0 | **CPAL-1.0 OR AGPL-1.0** | 见风险 R4；原清单第 6.1 节未评估兼容性 |
| @electron-toolkit/preload / utils | 3.0.2 / 4.0.0 | MIT | — |
| katex | 0.16.21 | MIT | `package.json` dependencies 中有，原清单第 1 节漏列（本次修正） |
| commander | 5.1.0 | MIT | 手工 repack 依赖列表包含，primary deps 未直接声明 |
| tesseract.js / tesseract.js-core | — | Apache-2.0 | **当前 `package.json` 与 `package-lock.json` 均不存在**；原清单第 1 节过期（本次修正） |

> 注：`THIRD_PARTY_LICENSES.md` 原第 4/5 节由 `package-lock.json` 汇总，含 596 个间接包，其中相当部分是
> 构建/开发期工具，并非全部随安装包分发；清单结论“均为宽松许可证、与 AGPL 不冲突”的表述过于绝对（本次已修正）。

### 2.4 随包本地运行时（实际分发，原始清点）

| 组件/目录 | 版本与体量 | 许可证（实测） | 随包许可文件现状 |
|---|---|---|---|
| `resources/pdf2zh-runtime/` Python | Python 3.12.10 便携版（`LICENSE.txt` 存在） | PSF-2.0 及内置声明 | 有 `python/LICENSE.txt` |
| pdf2zh-next | 2.10.2 | AGPL-3.0 | `dist-info/licenses` 有 |
| BabelDOC | 0.7.1 | AGPL-3.0 | `dist-info/licenses` 有 |
| PyMuPDF | 1.28.2 | AGPL-3.0 或 Artifex 商业许可（按 AGPL 使用） | `pymupdf-*.dist-info/COPYING` 有 |
| Levenshtein | 0.28.0 | GPL-2.0-or-later | `dist-info/licenses` 有 |
| Python 其余发行包 | 共 133 个 dist-info | MIT/BSD/Apache/PSF/MPL 等（详见 `licenses/runtime-python-packages.csv`） | 128 个有许可文件；5 个缺失（onnxruntime、ffmpy、gradio_client、tencentcloud-sdk 2 个）；peewee 元数据 License 为空（MIT） |
| BabelDOC 字体/模型/cmap | 原约 254+75+8MB | 字体/模型上游许可 | **已从随包移出**，改首次联网按需下载；随包仅剩 tiktoken 缓存约 3.6MB |
| `resources/tesseract/` | Tesseract 5.4.0.20240606、Leptonica 1.84.1；tessdata `chi_sim`/`eng` | Apache-2.0、BSD-2-Clause、Unicode/Apache/LGPL 等（DLL 栈） | **目录内无任何 LICENSE/COPYING/NOTICE** |
| `resources/poppler/` | `pdftotext version 26.09.0`；DLL 含 ICU78、OpenSSL libcrypto 等 | Poppler 为 **GPL**（上游 `COPYING` 为 GPLv2 文本；or-later 需按源码头确认）；DLL 各自许可 | **目录内无任何 LICENSE/COPYING/NOTICE，无源码获取说明** |
| 翻译桥接脚本 | 项目自写 `pdf2zh_google_translator.py`、`pdf2zh_mymemory_translator.py` | 项目 AGPL-3.0-or-later（调用公开/非官方 Google gtx 与 MyMemory HTTP 接口） | 代码在仓库中；接口条款见 R7 |
| 外部下载资源 | CSL 样式、CSL locales、DocLayout ONNX 模型、字体、cmap、tiktoken 数据 | CSL 为 CC BY-SA 3.0；字体多为 OFL；模型为 DocLayout-YOLO 衍生 | 不随安装包分发；需在文档列明来源与许可（本次已补） |

> **2026-12-27 晚更正与补充**：`resources/poppler/share/poppler/` 实际存在 poppler-data 0.4.12 的 `COPYING`、`COPYING.gpl2`、`COPYING.adobe`、`README`（仅覆盖编码数据，**不覆盖 `bin/` 本体**；`COPYING` 提及而缺失的 `COPYING.gpl3` 已补入 `resources/licenses/poppler/`，N-08）；`resources/tesseract/` 目录内仍无上游许可文件，随包许可文本现由 `resources/licenses/**` 集中提供（10 个必备文件已建，见 `resources/licenses/README.md`）。Python 5 个缺许可包的许可原文已入 `resources/licenses/pdf2zh-runtime/MISSING-PACKAGE-LICENSES.txt`，但 `site-packages/*.dist-info` 未改动，`audit:resources` 仍 exit 1（仅此 1 项）。

### 2.5 外部接口与账号安全

| 项目 | 现状 | 位置 |
|---|---|---|
| PubScholar | 硬编码 `PUBSCHOLAR_SIGNATURE_SECRET`（来源注释：逆向分析 / 来自 Jasminum） | `src/main/metadata/providers/chinese/pubScholarProvider.ts` |
| CNKI | 人工验证窗口、用户会话 `session.fetch()`；不注入脚本/不绕过验证码 | `cnkiProvider.ts` / `cnkiVerification.ts` |
| NCPSSD / Yiigle | HTTP 请求 + 表单/HTML 解析 | `ncpssdProvider.ts` / `yiigleProvider.ts` |
| easyScholar | 用户自备密钥，主进程加密保存 `citeweave-easyscholar-key.bin`，本地缓存 30 天 | `easyScholarApi.ts` / `easyScholarKeyStore.ts` |
| Google / MyMemory 翻译 | 非官方公开接口 + 公共 API（googleapis/gtx/google.com/google.cn；api.mymemory.translated.net） | `resources/pdf2zh_*_translator.py`、`src/main/ai/literatureSearch.ts` 等 |
| 社区原型 | 从 `csy540010-dotcom/cite-weave` 的 Issues（标签 `cw-plugin`）读取插件清单；本地共享池/`localStorage` 伪社区 | `githubCatalog.ts`、`communityPlugins.ts` |
| 用户凭据落盘 | easyScholar key 加密保存；AI API key 由用户配置；请确认 `.acceptance/`、`userData` 不入公开仓库 | 见 R8 |

## 三、风险登记表

> 状态说明：「未修复」= 本次未改动代码/二进制；「文档已补」= 本次更新了说明，仍需提交/发布才生效；「已完成」= 本地已落实。

| ID | 风险项 | 等级 | 证据 | 影响 | 具体修复动作 | 状态 |
|---|---|---|---|---|---|---|
| R1 | 完整对应源码未公开，AGPL 源码义务未落实 | **高** | `git ls-files` 仅 4 个文件；`src/` 234 个文件全部未跟踪；公开仓库主分支无 `src/main/index.ts`；`LICENSE`/`THIRD_PARTY` 未提交 | 若已对外发过安装包：违反 AGPL §6/§13 的源码提供义务；尚未发行则属于可修复阶段 | ① `git add` 全部源码/配置/`LICENSE`/`THIRD_PARTY`/`ACKNOWLEDGEMENTS`；② 首次完整提交并推送；③ 每个 Release 对应 tag 与源码归档；④ 随安装包附源码获取说明；⑤ 在发布流程中加校验（源码与二进制版本一致） | 未修复（文档已补） |
| R2 | 随包运行时许可证文本与声明不完整 | **高** | `resources/poppler`、`resources/tesseract` 无 LICENSE/COPYING/NOTICE；Python 运行时有 5 个 dist-info 无许可文件、peewee 元数据缺失；原 `THIRD_PARTY` 无第 7 节 | Apache-2.0/BSD/GPL/AGPL 等要求随分发保留声明与许可文本；缺失会放大侵权/违约风险 | ① 新增 `resources/licenses/` 或集中 `NOTICES.txt`，放入 Poppler GPL、Tesseract Apache-2.0、Leptonica BSD-2、ICU/OpenSSL 等文本；② 为 5 个缺失包补 LICENSE；③ 在 `THIRD_PARTY_LICENSES.md` 第 7 节固定披露；④ 打包脚本校验必备许可证文件存在 | 文档已补（物理文件待补）→ **2026-12-27 晚部分修复**：`resources/licenses/**` 10 个必备文件已建（`COPIED-LICENSES.txt` 128 包/171 文件、`MISSING-PACKAGE-LICENSES.txt` 5 包原文、Tesseract Apache-2.0、Leptonica BSD-2、Poppler 26.09.0 `COPYING`+`COPYING.gpl3`、poppler-data 0.4.12 五份、`THIRD-PARTY-NOTICES.txt`、`DLL-NOTICES.txt`、`SOURCE-OFFER.md`、`requirements-lock.txt`）；`audit:resources` exit 1，仅剩 5 个 dist-info 缺许可文件（未改 `site-packages`）；DLL 逐组件许可全文、法务 L-2 待补。**更正**：`resources/poppler/share/poppler/` 实有 poppler-data 的 `COPYING`/`COPYING.gpl2`/`COPYING.adobe`/`README`（不覆盖 `bin/` 本体；缺 `COPYING.gpl3` 已补副本） |
| R3 | GPL/AGPL 组件的源码提供义务未建立 | **高** | Poppler(GPL)、Levenshtein(GPL-2.0-or-later)、pdf2zh-next/BabelDOC/PyMuPDF(AGPL-3.0) 随包分发；无源码链接/书面要约/修改说明 | 接收二进制者有权获得对应源码；缺失会被要求补发/下架；商业发布前尤甚 | ① 在仓库/官网发布「第三方源码获取」页，列明上游版本、源码链接、修改情况；② 对自带修改（若有）提供 patch；③ Poppler 提供对应版本源码归档或有效期≥3 年的书面要约；④ 在安装包“关于/许可”页可访问；⑤ 法务确认 Poppler GPL 版本（v2 only/or later）与聚合方式 | 未修复（文档已补原则）→ **2026-12-27 晚部分修复**：`resources/licenses/SOURCE-OFFER.md` 已建（6 项 GPL/AGPL 组件版本、上游 tag/commit、源码 URL（GitLab 归档 / PyPI sdist+sha256）、未修改说明、GPLv2 §3 / GPLv3 §6 / AGPLv3 §6 ≥3 年书面要约与发布清单；marisa-trie 备用说明；Tesseract/Leptonica/Python 归档附录）；联系方式仍为占位（要约未生效）、未随 Release 分发、法务 L-2/L-3 未确认 → **仍未关闭** |
| R4 | `citeproc`（CPAL-1.0 OR AGPL-1.0）与 AGPL-3.0-or-later 的组合兼容性未确认 | **中高** | `node_modules/citeproc/package.json`: `"license": "CPAL-1.0 OR AGPL-1.0"`；原清单 6.1 仅标注双许可，未做兼容性说明 | CPAL 含归属/署名等条款，且 AGPL-1.0 与 AGPL-3.0 不同版本；若处理不当可能导致整个组合的再分发不合规 | ① 请法务确认可否依赖 CPAL-1.0 条款及具体署名/来源展示义务；② 在致谢/关于页展示 citeproc-js 署名与 CPAL 链接；③ 若结论不兼容，评估替换 CSL 处理器、隔离进程边界或向权利方取得许可；④ 未确认前不要将“与 AGPL 不冲突”写成结论 | 未修复（清单已改为风险提示） |
| R5 | 未披露复用来源与上游版权/许可文本缺失 | **中** | `easyScholarApi.ts` 头注释注明来源 `zotero-style`、`easyscholar-mcp`，原清单无记录；各复用文件仅写“移植自/改写自”，未附上游 LICENSE 全文 | 署名义务未履行，易被原作者/用户质疑；对 AGPL 项目可能构成额外违约 | ① 本次已在 `THIRD_PARTY_LICENSES.md` 第 3 节补 zotero-style/easyscholar-mcp 与 MIT 文本（已做）；② 将上游 LICENSE 副本收入 `licenses/upstream/`；③ 在源码文件头补版权/许可标识；④ 发布前对照 `git grep` 注释复核全部“移植/参考/改写”来源 | 文档已补（代码头/上游副本待补）→ **2026-12-27 晚部分修复**：`THIRD_PARTY_LICENSES.md` §3 与 `ACKNOWLEDGEMENTS.md` 已补 LLM-for-Zotero（yilewang，AGPL-3.0）、UB-Mannheim/zotero-ocr（AGPL-3.0）；`licenses/upstream/` 已归档 9 份上游 LICENSE 原文（6 AGPL-3.0 + 3 MIT，blob SHA-1 与 GitHub `/license` API 一致）+ `README.md`（版本/commit/获取日期/对应文件/命令）；`audit:licenses` **exit 0**（原 11 项待补清零）；剩余源码文件头版权行与 2 处 `src` 注释表述（代码窗口，未改） |
| R6 | PubScholar 硬编码签名密钥与数据源接口条款 | **中高** | `pubScholarProvider.ts` 常量 `PUBSCHOLAR_SIGNATURE_SECRET`，注释“逆向分析得到的请求签名密钥（来自 Jasminum）”；同类 CNKI/NCPSSD/Yiigle 网页解析 | 公开源码/安装包会再分发该密钥；可能违反站点条款、触发反爬/封禁；商业化后被投诉风险高 | ① 源码公开前移除硬编码密钥；② 改用官方公开 API/用户配置，或经授权方式；③ 为各数据源增加独立可关闭开关与合规说明；④ 对外宣传不承诺“破解/绕过验证”；⑤ 如保留功能需做服务条款评估与应急预案 | 未修复（报告披露） |
| R7 | 外部翻译/指标接口条款与可用性 | **中** | `pdf2zh_google_translator.py` 调用 `translate.googleapis.com/translate_a/single`、google.com/cn 的 gtx；`pdf2zh_mymemory_translator.py` 调用 MyMemory 公共 API；easyScholar 免费接口有频率限制 | 非官方接口可能随时变更/限流/违反服务条款；批量翻译（全文）易触发封禁；赞助/公开展示可能被质疑 | ① 关于页/文档明确说明使用公共/非官方接口、可替换为自有/官方 API；② 增加用户选择与限流/退避，默认低并发；③ 评估对外分发时是否保留 Google 非官方通道；④ 保留 easyScholar 用户自备密钥模式与条款链接 | 文档已补（机制待改） |
| R8 | 源码发布卫生与敏感文件 | **中** | `.acceptance/` 目录未被忽略（共 542 个顶层条目，含大量截图、native 日志、`backup/local-storage-*` 备份、fixtures；对非图片文件关键词扫描命中 `apiKey/Bearer/easyscholar` 等 20+ 文件，需确认是否含真实凭据）；`.eb-build.log`、`tsconfig.web.tsbuildinfo` 等本地产物；`.gitignore` 原缺这些条目 | 全量提交会泄露本地路径、测试数据、截图、可能包含用户配置/密钥；仓库体积膨胀 | ① 本次已在 `.gitignore` 追加 `.acceptance/`、`.eb-build.log`、`*.tsbuildinfo`；② 提交前执行 `git status --ignored` 与 secret 扫描（`git grep -I -E 'sk-|apiKey|secret|token'`）；③ 确认 userData 目录（含 `citeweave-easyscholar-key.bin`）不在仓库内；④ 不要把 `dist/`、`out/`、`resources/pdf2zh-runtime/cache` 误提交（`dist/`/`out/` 已忽略，runtime 在 `resources/` 下仍会被跟踪，需决定是否只跟踪脚本/版本清单） | 部分修复（已补 ignore，待提交） |
| R9 | 构建可复现与项目元数据占位 | **中** | 仓库无构建说明/手工 `repack.mjs`（在临时目录，硬编码 D:/ 路径）未入仓；`package.json` `homepage: https://electron-vite.org`；`electron-builder.yml` `appId: com.electron.app`、`publish.url: https://example.com/auto-updates`；python runtime 依赖由人工整理 | AGPL 要求提供安装/构建相关脚本；元数据占位影响发布与更新安全 | ① 本次 README 增加构建章节；② 把资源整理/asar 打包脚本整理为 `scripts/` 并参数化；③ 在仓库记录 `resources/` 各二进制来源、版本、校验值；④ 修改 appId/productName/homepage/publish 占位；⑤ 生成 `BUILDING.md`（含 Windows 打包、运行依赖准备）；⑥ CI 校验 tag 源码与 dist 一致 | 部分（README 已补） |
| R10 | 插件生态/社区合规规则缺位 | **中** | `zoteroXpi.ts` 仅提取元数据/偏好（`runtime: 'metadata-only'`），未复制插件脚本；`githubCatalog.ts` 以 Issues 作目录；未来社区要支持上传/下载插件 | 若未来分发第三方插件包而不核许可/源码，平台需承担侵权与下架风险；XPI 转换需保留原许可信息 | ① 社区插件 manifest 必填 `license`、`sourceRepo`、版权/来源与权限声明；② 禁止上传无许可/闭源再分发他人插件；③ 安装前展示许可与权限，保留原 LICENSE；④ 为社区仓库建立举报/下架机制；⑤ 上线前完成插件审核规则（与 GitHub 社区方案配套） | 未修复（计划随社区实施） |
| R11 | 商标与品牌使用风险 | **低-中** | 源码/README 中 Zotero 字样 66 个文件、部分提及 EndNote/WPS/Word；`resources/icon.png`、`build/icon.*` 未见 Zotero 图标；README 原用“样式来自 Zotero”等表述 | 不当使用名称/图标可能构成商标混淆或暗示官方背书 | ① 本次 README/致谢/清单补无隶属与商标声明；② 确认应用图标/界面素材为原创并留存源文件；③ 宣传文案用“兼容 CSL 样式 / 支持导入 Zotero 插件元数据”等事实性表述，避免“官方/同款/合作”暗示；④ 不使用 Zotero/EndNote Logo | 文档已补（图标记录待补） |
| R12 | 运行期下载的字体/模型/CSL 许可披露 | **低** | 字体/版面模型/cmap 已移出随包，首次联网从 BabelDOC 上游下载；CSL 样式运行时下载（CC BY-SA 3.0） | 不随包再分发则义务较轻，但用户可能误以为归属本项目；未来若要离线打包需重新评估 | ① 本次清单第 6.2/7.4 节与致谢已说明来源、许可与不随包分发；② 应用内“关于/许可”展示来源说明；③ 不将下载的字体/模型/CSL 再次打包分发，除非逐项核对许可（OFL 等）并附声明 | 文档已补 |
| R13 | 子组件许可证元数据缺陷（次要） | **低** | Python 包 `peewee` 元数据无 License 字段（上游为 MIT）；`pillow` 为 MIT-CMU、`Levenshtein` GPL-2.0-or-later 等特殊条目；`certifi` MPL-2.0 | 清单误读或许可判断偏差 | ① 在 `licenses/runtime-python-packages.csv` 基础上人工校正 peewee 等条目；② 生成完整 NOTICE 时以各包 LICENSE 文本为准而非仅 METADATA；③ 保留各 dist-info 原文件不删改 | 已建清单（待校订） |

## 四、许可证兼容性初步判断（需专业复核）

| 组件 | 许可证 | 与 AGPL-3.0-or-later 的关系（初步） | 义务/待办 |
|---|---|---|---|
| Cite Weave 自身代码 | AGPL-3.0-or-later | 主许可 | 分发/网络服务时提供对应源码；保留声明 |
| Jasminum、zotero-reference、zotero-style、pdf2zh-next、BabelDOC | AGPL-3.0 / AGPL-3.0-or-later | 同系 copyleft，方向兼容 | 保留版权/许可；提供对应源码（含修改说明） |
| PyMuPDF | AGPL-3.0 或商业许可 | 按 AGPL-3.0 使用可行 | 附 `COPYING`、提供源；不要混入闭源/商业限制 |
| MIT/BSD/Apache-2.0/PSF/ISC/0BSD/MIT-CMU | 宽松 | 兼容 | 保留 copyright + 许可文本；Apache 还须保留 NOTICE（如有） |
| MPL-2.0（certifi/orjson/tqdm 等） | 弱 copyleft | 未修改源码时通常可与 AGPL 组合 | 保留声明/许可文件；若修改 MPL 文件需公开该文件源码 |
| Levenshtein（GPL-2.0-or-later） | GPL-2.0-or-later | 大概率兼容（or-later 路径 + GPLv3/AGPLv3 组合） | 保留声明；提供 GPL 许可文本与源码链接；建议法务确认 |
| Poppler（GPL） | GPL（上游 COPYING 为 GPLv2 文本，or-later 待核） | 独立可执行文件聚合，义务独立适用；不建议与 AGPL 代码静态链接 | 提供 GPL 全文、源码获取/书面要约；确认版本条款与分发方式 |
| citeproc-js | CPAL-1.0 OR AGPL-1.0 | **待专业确认，不可假设兼容** | 署名/许可展示、源/链接；必要时替换或另取授权 |
| CSL 样式（运行期下载） | CC BY-SA 3.0 | 不随包分发、不修改 | 若未来打包需署名、标识修改、同许可共享 |

## 五、赞助模式意见

- **结论：可以接受自愿赞助，但必须在完成 P0 整改后上线收款入口。**
- 法律层面：AGPL-3.0 与 MIT/BSD/Apache 等许可并未禁止接收赞助/捐赠或商业收费；真正的硬约束是源码提供、版权保留、许可证兼容与商标边界。不要把“代码开源所以不能收费”与“使用了 AGPL 代码”混为一谈，也不要在未履行 AGPL 义务时开始接受赞助或公开宣传。
- 运营原则（对应文案已写入 `ACKNOWLEDGEMENTS.md`）：
  1. 永久保留免费功能，不设会员专属、付费解锁、免费用户次数限制；
  2. 不出售其他作者的插件/代码，不以赞助额区分功能；
  3. 不强制弹窗、不用诱导话术；致谢应比赞助入口更醒目；
  4. 赞助资金仅用于持续开发、维护、兼容适配与社区建设，并可透明说明；
  5. 明确鼓励用户直接支持上游项目及作者，使用其官方公开渠道；
  6. 任何赞助/付费安排不得限制 AGPL 赋予用户的源码获取、修改与再分发权利。

## 六、发布前检查清单（Gate）

| 检查项 | 当前状态 | 关闭条件 |
|---|---|---|
| 完整源码与 `LICENSE`、`THIRD_PARTY_LICENSES`、`ACKNOWLEDGEMENTS` 已公开 | ❌ | 完成全量提交并推送；公开仓库可见 `src/` 与文档；核对默认分支 |
| 每个对外安装包对应可获取的同版本源码（含构建脚本） | ❌ | Release 附源码归档 + tag；脚本入仓；版本号一致 |
| 随包运行时许可证文本齐全（Poppler/Tesseract/Python 等） | ⚠️ | 安装包内置/随附完整声明；5 个缺失包补 LICENSE；Poppler/Tesseract 根目录许可文本存在 |
| GPL/AGPL 组件源码提供/书面要约 | ❌ | 提供上游源码链接、版本、修改说明及 Poppler 源码要约 |
| 移除 PubScholar 硬编码密钥，外部数据接口有条款说明与开关 | ❌ | 密钥改用户配置/官方 API；代码公开前扫描无硬编码 secret |
| `citeproc`（CPAL/AGPL-1.0）兼容性获确认或替换 | ❌ | 律师意见/替代方案；关于页展示署名与 CPAL 说明 |
| 复用代码来源与上游 LICENSE 齐全（含 zotero-style/easyscholar-mcp） | ⚠️ | 本次文档已补；待补上游 LICENSE 副本与源文件版权头并提交 |
| 图标/美术/字体无第三方侵权；Zotero 等商标仅合理使用 | ⚠️ | 保留原创设计记录；全站/宣传无误导、无第三方 Logo；保留声明 |
| 构建配置元数据修正（appId/homepage/publish 等） | ❌ | 替换占位；构建说明与脚本完成 |
| 仓库卫生：测试产物/密钥不入库 | ⚠️ | `.gitignore` 已补 `.acceptance` 等；提交前 secret 扫描通过 |
| 插件社区许可与审核规则 | ❌ | 随 GitHub 社区方案落地 manifest 许可/源码字段、举报下架机制 |
| 法律复核 | ❌ | 针对 AGPL 义务、Poppler GPL、citeproc、数据接口条款出具意见 |

## 七、建议整改顺序

**P0（对外分发/赞助前必须完成）**

1. 提交并推送完整源码、`LICENSE`、`THIRD_PARTY_LICENSES.md`、`ACKNOWLEDGEMENTS.md`、`COMPLIANCE_AUDIT.md`、构建配置与 lockfile；为当前安装包对应建立 Git tag 与源码归档。
2. 补齐随包运行时许可证：新增集中 NOTICE / `resources/licenses/`，纳入 Poppler GPL、Tesseract Apache-2.0、Leptonica BSD-2、ICU/OpenSSL 等；补 5 个 Python 包许可证文件；把第三方源码获取方式写进安装包可访问的页面。
3. 移除 `pubScholarProvider.ts` 硬编码签名密钥，改为用户配置/官方接口或明确授权方式；复核 CNKI/NCPSSD/Yiigle/easyScholar/Google/MyMemory 条款并增加可关闭开关。
4. 请律师确认 `citeproc`（CPAL-1.0 OR AGPL-1.0）与 Poppler GPL 版本的兼容性/署名义务；在结论出来前不发布对外宣传“完全合规”。
5. 把手工打包/资源整理脚本迁入仓库并参数化；修正 `appId`、`homepage`、`publish.url` 等占位；完善构建文档与版本校验。

**P1（发布同期或随后）**

6. 上游 LICENSE 副本入库 `licenses/upstream/`；源文件补全版权头；在应用关于页展示「开源致谢 / 第三方许可 / 源码获取」。
7. 接入自愿赞助页（优先展示致谢，不弹窗、不设付费功能）；在赞助页明确资金用途与上游支持入口。
8. 提交前进行密钥/个人信息扫描；决定 `resources/pdf2zh-runtime` 是否随源码仓库存放（若含第三方二进制，建议改为版本清单 + 来源/校验值 + 获取指南，减小仓库体积并避免二次分发合规风险）。

**P2（社区与持续治理）**

9. GitHub 社区/插件市场落地许可字段（license/sourceRepo/权限）与审核/下架机制；社区讨论按零服务器方案推进。
10. 每次发版执行本审计清单；建立第三方组件 SBOM 与自动生成 NOTICE 的流程。

## 八、本次已完成的文档与忽略规则更新（2026-12-26）

- 更新 `README.md`：补齐许可证与源码对应义务、源码仓库地址、构建命令、致谢摘要、赞助与独立性原则、合规提示与文档索引；调整 Zotero 等名称表述并补充无隶属声明。
- 更新 `THIRD_PARTY_LICENSES.md`：修订直接依赖表（补 katex，删除已不存在的 tesseract.js 两行）；新增 zotero-style（AGPL-3.0）、easyscholar-mcp（MIT，附全文）与 zotero-updateifsE 鸣谢；修正“所有间接依赖均宽松/不冲突”的绝对表述；新增第 7 节本地运行时（Python 133 包、Tesseract、Poppler、运行期下载资产）、第 8 节外部接口条款、第 9 节商标声明、第 10 节源码与许可获取方式。
- 新增 `ACKNOWLEDGEMENTS.md`：开源致谢页完整文案、官方支持上游建议、赞助页文案与展示规则。
- 新增 `COMPLIANCE_AUDIT.md`：本报告（证据、风险登记、兼容性初判、发布 Gate 与整改路线）。
- 新增 `licenses/runtime-python-packages.csv`：Python 运行时 133 个发行包机器生成清单（名称、版本、许可证字段、是否带许可文件）。
- 更新 `.gitignore`：追加 `.acceptance/`、`.eb-build.log`、`*.tsbuildinfo`，防止测试产物与本地产物误入公开仓库。

> 说明：以上文档更新目前仍是本地工作区变更，**尚未 git 提交/推送**；在提交并推送前，R1 仍未关闭。本次未修改业务代码/二进制资源，未重新打包 `dist`；笔记模块改造与文档更新待下次重打包时一并生效。建议在完成 P0 第 1–3 项后复查本报告并更新状态。

## 九、证据附录：关键版本与命令

```text
本地：Windows x64；Node v22.23.4；npm 10.9.9；Python（随包运行时）3.12.10
公开仓库：csy540010-dotcom/cite-weave（public，默认分支 main，最后 push 2026-12-17T14:30:07Z，size 1KB）
git ls-files：4 个文件（.gitignore, README.md, package.json, src/index.js[已删除]）
src 文件总数：234（全部未跟踪）
关键包：Electron 44.13.2；React 19.3.1；pdfjs-dist 6.5.438；@napi-rs/canvas 1.2.1；citeproc 2.5.0
        pdf2zh-next 2.10.2；BabelDOC 0.7.1；PyMuPDF 1.28.2；Levenshtein 0.28.0
        Tesseract 5.4.0.20240606；Leptonica 1.84.1；Poppler 26.09.0
上游许可实测：Jasminum AGPL-3.0-or-later；zotero-reference AGPL-3.0；zotero-style AGPL-3.0；
        zotero-reference-linker MIT (c) 2026 Seungmin Park；
        reference-guard MIT (c) 2026 Reference Guard contributors；
        easyscholar-mcp MIT (c) 2026 tanskeran；BabelDOC AGPL-3.0
随包 Python 发行包：133 个；AGPL-3.0 组件 3 个（pdf2zh-next / BabelDOC / pymupdf）；
        GPL-2.0-or-later 1 个（Levenshtein）；MPL-2.0 相关若干；
        5 个 dist-info 无许可文件：onnxruntime、ffmpy、gradio_client、
        tencentcloud-sdk-python-common、tencentcloud-sdk-python-tmt；
        peewee 4.5.3 元数据未填 License 字段（上游为 MIT）
```

> 备注：公开仓库状态可能随后续推送变化，建议每次发布前重新执行本报告「关键证据清单」中的检查命令并归档结果。
