# 05 开源合规整改进展与下一步（阶段 5，滚动更新）

- **更新日期**：2026-12-27（专项合规 agent：只读审计 + 文档/忽略规则/审计脚本，未改业务源码、未打包、未 git 写操作）
- **基线**：`COMPLIANCE_AUDIT.md`（2026-12-26，13 项风险 R1–R13）
- **总体判断（未变）**：**仍不建议对外分发安装包、公开仓库或开启赞助收款入口**。P0 四项（R1/R2/R3/R6）**均未关闭**；本轮完成的是"证据固化 + 新增发现 + 门禁脚本"，让后续每一项都能被客观验收。
- **主线程整改（2026-12-27 晚，已完成并实测）**：R6（PubScholar 签名密钥外置，未配置时跳过中文源并影响不变）、N-01（WebDAV 同步快照剔除 AI 密钥字段，恢复时保留本机密钥）、R9（homepage / appId / 删除占位 publish，元数据占位已清除）、R2 DLL 许可全文（compliance-dll-models，见第 8 节）、5 个缺许可 Python 包集中归档 + 映射校验。实测 `audit:secrets` / `audit:licenses` / `audit:resources` 均 **exit 0**；`audit:release` 仅剩 R1（源码与许可文件尚未入 Git，按用户要求暂不推送）。
- **2026-12-27 晚 compliance-licenses 整改（R2/R3/R5、N-04/N-06/N-07/N-08）**：见下方 R2/R3/R5 行、N 表对应行与文末第 7 节；`node scripts/audit/run-audit.mjs licenses` **exit 0**；resources 原 exit 1 的 5 个 Python dist-info 缺许可问题已由主线程改为集中归档 + 映射校验（不修改第三方 `site-packages`），现 **exit 0**。

## 1. 13 项风险状态总览（截至 2026-12-27）

| ID | 风险 | 等级 | 2026-12-26 状态 | 本轮（12-27）进展 | 当前状态 | 关闭条件 / 下一步 |
|---|---|---|---|---|---|---|
| R1 | 完整对应源码未公开（AGPL §6/§13） | 高 | 未修复 | 复核确认 `git ls-files` 仍只有 4 项（`.gitignore`/`README.md`/`package.json`/已删除的 `src/index.js`），`src/` 248 个文件 0 跟踪；`audit:release` 已把"源码入 Git"做成门禁 | **未修复** | 维护者在合规窗口执行 `git add` 全部应公开文件 → 提交 → 推送 → 打 tag；`npm run audit:release` 通过 |
| R2 | 随包运行时许可文本不完整 | 高 | 文档已补 | 逐项清点 Python 133 包（5 缺许可、11 空字段）；**更正** `resources/poppler/share/poppler/` 有 poppler-data 的 4 个许可文件（不覆盖 `bin/` 本体，且缺 `COPYING.gpl3`）；`resources/tesseract/`、`resources/poppler/bin/` 仍无任何许可文本；产出 `resources/licenses/` 目录结构与 `audit:resources` 门禁（当时 10 项待补 + 5 个缺许可包）。**12-27 晚 compliance-licenses 已建 `resources/licenses/**` 全部 10 个必备文件**：`README.md`、`SOURCE-OFFER.md`、`THIRD-PARTY-NOTICES.txt`、`pdf2zh-runtime/{COPIED-LICENSES.txt（128 包/171 文件原样汇总）,MISSING-PACKAGE-LICENSES.txt（5 包许可原文）,PYTHON-LICENSE.txt,requirements-lock.txt}`、`tesseract/{LICENSE-tesseract.txt（Apache-2.0，tag 5.4.0）,LICENSE-leptonica.txt（BSD-2，tag 1.84.1）,DLL-NOTICES.txt}`、`poppler/{COPYING（26.09.0 GPLv2）,COPYING.gpl3,poppler-data/*（0.4.12 五份）,DLL-NOTICES.txt}`、`runtime-assets/DOWNLOADED-AT-RUNTIME.md`；`audit:resources` 由 10 项待补降为 **1 项阻塞（exit 1）** | **部分（10 个必备文件已建；5 个 Python dist-info 仍缺许可文件 → audit:resources exit 1）** | ① 把 `MISSING-PACKAGE-LICENSES.txt` 中 5 包许可文本复制进 `site-packages/*.dist-info/`（改动随包第三方目录，需主线程/维护者决定或由审计判定确认）→ `npm run audit:resources` 转绿；② 补 Tesseract/Poppler 随附 DLL 的逐组件许可全文（现仅 `DLL-NOTICES.txt` 初步归属）；③ 法务 L-2 |
| R3 | GPL/AGPL 源码提供机制 | 高 | 未修复 | 明确 GPL/AGPL 组件清单（pdf2zh-next/BabelDOC/PyMuPDF/Levenshtein/Poppler + 2 个 poppler-data 数据项）与上游源码 URL 模板；`SOURCE-OFFER.md` 模板位置已定（未创建）；确认 `run_pdf2zh.py` 为运行时包装、未改上游文件。**12-27 晚 compliance-licenses 已建 `resources/licenses/SOURCE-OFFER.md`**：列明 Poppler 26.09.0（tag `poppler-26.09.0`/`e661b7b6…`）、poppler-data 0.4.12（`POPPLER_DATA_0_4_12`/`af9f452b…`）、pdf2zh-next 2.10.2、BabelDOC 0.7.1、PyMuPDF 1.28.2、Levenshtein 0.28.0 的版本/许可/上游 tag+commit/源码 URL（GitLab 归档 + PyPI sdist 及 sha256）/修改说明（均未修改上游；pdf2zh-next 仅 `run_pdf2zh.py` 运行时包装）；含 GPLv2 §3 / GPLv3 §6 / AGPLv3 §6 的 ≥3 年书面要约条款与发布前清单 | **部分（文书已建，要约未生效）** | ① 填写真实联系方式（当前占位 `<维护者邮箱或 GitHub Issues 地址>`，填写前不得分发）；② 随 Release 附对应 tag 源码归档 + `resources/licenses/` 文本包并在应用内「关于 → 第三方许可 / 源码获取」可达；③ 法务确认 L-2（Poppler GPL 版本/聚合）与 L-3（Levenshtein 与 AGPLv3）；④ R1 源码入 Git 并打 tag 后要约才可执行 |
| R4 | `citeproc`（CPAL-1.0 OR AGPL-1.0）兼容性 | 中高 | 未修复 | 无变化（待法务）；在 `02`/`03` 中登记为 L-1 | **未修复（待法务）** | 律师意见；关于页展示 citeproc-js 署名与 CPAL 链接；必要时替换 |
| R5 | 未披露复用来源 / 上游版权文本 | 中 | 文档已补 | **新发现 2 处披露遗漏**：LLM-for-Zotero（AGPL-3.0，`aiClient.ts:9`）、UB-Mannheim/zotero-ocr（AGPL-3.0，`nativeOcrService.ts:6`）；新发现 1 处授权不明表述（"Zotero PDF Translate 同款 tk 算法"）；9 个上游许可已核实；本地 3 个上游副本实测为"仅参考思路/独立重写"；`audit:licenses` 当时 11 项待补。**12-27 晚 compliance-licenses 已完成**：`THIRD_PARTY_LICENSES.md` §3 补 LLM-for-Zotero（yilewang，AGPL-3.0）、zotero-ocr（UB-Mannheim，AGPL-3.0）条目并更新头部/§10/日期；`ACKNOWLEDGEMENTS.md` 补 2 条致谢；新建 `licenses/upstream/` 9 份 LICENSE 原文（6 AGPL-3.0 + 3 MIT：3 份复制自 `.acceptance/plugins-research/`，6 份取自 GitHub raw；blob SHA-1 与 GitHub `/license` API 逐一一致）+ `README.md`（仓库/默认分支/版本/tag/commit/获取日期/对应文件/复现命令）；**`audit:licenses` exit 0（原 11 项待补清零）** | **部分（披露 + 9 份上游副本 + audit:licenses 通过；源文件头版权行与 2 处 src 注释表述属代码窗口，待主线程）** | ① 源文件头补版权/许可行（`src/**`，主线程改）；② 改 `translationService.ts` "Zotero PDF Translate 同款" 与 `referencesService.ts` "Zotero Refs 类插件" 注释（N-05/P-12/P-13，属 src）；③ 保持 `npm run audit:licenses` exit 0 |
| R6 | PubScholar 硬编码签名密钥 & 数据源条款 | 中高 | 未修复（报告披露） | 精确定位 `pubScholarProvider.ts:14`（32 位，`6m6…95`，`sha1Hex([SECRET,timestamp,nonce].sort())` @ `:215`）；扫描确认**全仓库仅此 1 处真实硬编码**；给出迁移方案（`01-secret-scan.md` §7）；`audit:secrets` 原报出该处（exit 1）且已把 7 条已知安全命中白名单化。**2026-12-27 晚主线程已修复**：删除硬编码常量；密钥改由启动时从环境变量 `CITEWEAVE_PUBSCHOLAR_SIGNATURE_SECRET` 或 `userData/pubscholar-config.json` 装载（`src/main/metadata/pubScholarSecret.ts`），未配置时 `chineseMetadataProvider` 记 `errorKind:'unconfigured'` 并跳过 PubScholar，其余中文源与 AI 兜底不受影响；渲染层仅能通过 `window.api.pubScholarStatus()` 得到 `{configured, source, masked}`。实测实例 `{configured:false,source:'none',masked:''}`；`audit:secrets` **exit 0** | **已修复（代码/门禁，2026-12-27 晚）** | 发布前在设置/文档说明需配置 PubScholar 密钥（可选数据源）；`npm run audit:secrets` 保持 exit 0 |
| R7 | 外部翻译/指标接口条款 | 中 | 文档已补 | 完成全部域名/接口台账（`04-data-sources.md`）：Google 免登录（gtx/apis）、MyMemory、easyScholar（用户 Key + 650ms + 30 天缓存）、PDF2ZH 两个适配器；标注公共非官方通道风险与建议开关 | **部分（台账完成，机制待改）** | 设置页加数据源/翻译通道开关与非官方提示；批量翻译限速/退避；法务/条款复核回填 |
| R8 | 源码发布卫生与敏感文件 | 中 | 部分 | 全量扫描 1,125 文件 + Git 全历史（7 commit 干净）；`.acceptance/` 风险细化（第三方论文译文 PDF、用户文献库 LevelDB 快照、上游源码副本、zotero.sqlite）；`.gitignore` 追加 `__pycache__/`、`*.py[cod]`、`resources/{pdf2zh-runtime/python,pdf2zh-runtime/cache,poppler,tesseract}/`（共 4 条运行时 + 2 条 Python 缓存），`git check-ignore` 验证通过；源码/脚本无本机路径与个人信息；发现运行期凭据存储风险 S-02/S-03/S-04（非仓库泄露） | **部分（仓库侧已收紧；运行期凭据建议待改）** | 禁止 `git add -f .acceptance/`；WebDAV 同步剔除/加密 AI Key（N-02）；认证凭据统一 safeStorage（N-01/N-03） |
| R9 | 构建可复现与项目元数据占位 | 中 | 部分 | `audit:release` 显式检查并报告：`homepage=https://electron-vite.org`、`publish.url=https://example.com/auto-updates`、`appId=com.electron.app` 仍为占位；打包脚本仍未入仓。**2026-12-27 晚主线程已改**：`package.json homepage` = GitHub 仓库 URL、`electron-builder.yml appId: com.citeweave.app` 并删除占位 `publish` 块、`src/main/index.ts setAppUserModelId('com.citeweave.app')`；`audit:release` 不再报占位项 | **部分（占位元数据已清除；打包脚本入仓 / BUILDING.md / 运行时版本校验清单未做）** | 把资源组装/打包脚本迁入 `scripts/` 并参数化；补 `BUILDING.md` 与运行时版本/校验值清单；R1 源码入 Git |
| R10 | 插件生态/社区合规规则 | 中 | 未修复 | 复核：`zoteroXpi.ts` 仍为 metadata-only（不执行脚本）；社区 Issues 官方 API + OAuth Device Flow（`communityGithubTypes.ts:19-20`，scope `public_repo`）；插件 manifest 的许可/来源/审核规则尚未实现 | **未修复（计划随社区实施）** | 社区插件 manifest 必填 license/sourceRepo/权限，举报下架机制 |
| R11 | 商标与品牌 | 低-中 | 文档已补 | 复核源码中 Zotero 字样均为说明性使用（格式兼容/来源致谢）；未发现 Zotero/EndNote Logo；新图标由主线程本轮更新（`resources/icon.png`、`build/icon.*`，本 agent 未改）；建议在对外文案避免"同款"（`translationService.ts:144,185` 注释亦含"同款"，属内部注释） | **部分（文档已补，设计记录待存）** | 留存图标原创源文件与设计记录；对外文案审校 |
| R12 | 运行期下载资产许可 | 低 | 文档已补 | 复核：字体/版面模型/cmap 不随包；仅 `cache/babeldoc/tiktoken`（3.6MB，tiktoken MIT）随包；CSL 样式 CC BY-SA 3.0 运行期下载 | **文档已补** | 关于页展示；离线打包前重评 |
| R13 | 子组件许可证元数据缺陷 | 低 | 已建清单（待校订） | 实测：5 包无许可文件（`ffmpy`/`gradio_client`/`onnxruntime`/`tencentcloud-sdk-python-common`/`-tmt`）；11 包 `License` 字段为空但有许可文件（`peewee 4.5.3` 上游 MIT）；`marisa-trie` 为 `MIT AND (BSD-2-Clause OR LGPL-2.1-or-later)`（建议按 BSD-2 路径声明） | **部分（数据已核）** | 校正 CSV（`peewee` 等）；汇总以 LICENSE 文本为准 |

**统计**：高 3 项（R1/R2/R3）全部未关闭 + 中高 2 项（R4/R6）未关闭；本轮无任何风险从"未修复"转为"已修复"（因为未动业务源码、未提交 Git、未补物理许可证文件）。已从"文档/工具"侧切断的是：**凭据误提交门禁**、**运行时二进制误入 Git**、**占位符检测**、**披露遗漏可被自动发现**。

## 2. 本轮新增发现（N 系列，非原 13 项）

| ID | 级别 | 发现 | 证据 | 建议 |
|---|---|---|---|---|
| N-01 | 中 | WebDAV 同步快照包含 `citeweave.settings.ai`（其中含 AI `apiKey`/`mineru.apiKey`）→ 随 `citeweave-sync.json` 明文上传到用户 WebDAV，并可由其他设备拉回 | `src/renderer/src/ai/aiChatStore.ts:128`（键名）、`src/renderer/src/sync/SyncPage.tsx:13-22`（收集 `citeweave*`）、`src/main/sync/webdavSyncService.ts:16,256` | **已修复/已关闭（2026-12-27 晚主线程）**：新增 `src/renderer/src/sync/syncSnapshot.ts`，`buildSyncSnapshot` 上传前递归剔除 AI 设置中 `apiKey/secret/secretKey/password/token` 等字段；`resolveRestoredEntries` 恢复时丢弃远程密钥字段、与本机已有密钥合并（远程旧密钥不覆盖本机）；`SyncPage.tsx` 接入并改提示「同步内容不含 AI 密钥」。单元验证：上传快照无密钥（`upload stripped: true`）、恢复保留本机密钥（`restore keeps local keys: true`）。**N-01 关闭**；N-02（AI Key）、N-03（WebDAV/共享池密码）的 safeStorage 迁移仍待做 |
| N-02 | 中 | AI API Key 存渲染层 `localStorage` 明文 | `aiChatStore.ts:128,647-834` | 迁移到主进程 `safeStorage`（参考 `easyScholarKeyStore.ts`） |
| N-03 | 中 | WebDAV 密码 / 共享池密码明文 JSON 存 `userData` | `webdavSyncService.ts:18-31`、`communityPool.ts:56-76`、`shared/syncTypes.ts:6`（注释自述明文） | 改 `safeStorage` 加密；文档提示使用坚果云应用密码 |
| N-04 | 低 | 披露遗漏：LLM-for-Zotero、UB-Mannheim/zotero-ocr 未列入 `THIRD_PARTY_LICENSES.md` / `ACKNOWLEDGEMENTS.md` | `02-code-provenance.md` P-10/P-11 | **已关闭（2026-12-27 晚）**：两份文档各补 2 条披露/致谢；`licenses/upstream/llm-for-zotero-LICENSE`、`zotero-ocr-LICENSE` 归档；`audit:licenses` exit 0 |
| N-05 | 低 | "Zotero PDF Translate 同款 tk 算法"表述指向不明 | `translationService.ts:144,185`、`pdf2zh_google_translator.py:2` | 改为"公开流传的 Google 翻译 tk 参数/算法（非官方接口）" |
| N-06 | 低 | 此前"poppler 目录无任何许可文件"的表述不准确 | `resources/poppler/share/poppler/{COPYING,COPYING.gpl2,COPYING.adobe,README}` | 已在 03 报告更正；**2026-12-27 晚**：`05` 的 R2 行、`COMPLIANCE_AUDIT.md` §2.4/R2 证据栏已同步更正，并在 `resources/licenses/poppler/poppler-data/` 归档 4 份原文（+ `COPYING.gpl3`） |
| N-07 | 低 | `resources/pdf2zh-runtime/python` 无 pip 包锁定文件（仅 CSV 清单） | 清点结果 | **已补（2026-12-27 晚）**：`resources/licenses/pdf2zh-runtime/requirements-lock.txt`（133 包 `name==version`，只读重建自 `dist-info/METADATA`，不含哈希，完整性可参考各包 `RECORD` 的 sha256）；含下载哈希的原始 pip 锁文件因安装时未保留日志而无法还原，如需可复现安装仍需重新解析依赖后生成 |
| N-08 | 观察 | `resources/poppler/share/poppler/COPYING` 引用 `COPYING.gpl3` 但目录内缺失 | 目录清点 | **已补（2026-12-27 晚）**：`resources/licenses/poppler/poppler-data/COPYING.gpl3` 与 `resources/licenses/poppler/COPYING.gpl3`（取自 poppler-data tag `POPPLER_DATA_0_4_12`，35,147 字节，GNU GPLv3 全文）；原 `resources/poppler/share/poppler/` 运行时目录未改动 |

## 3. 本轮自动化门禁（阶段 7 的第一批）

新增 `scripts/audit/run-audit.mjs`（只读、零依赖、不联网、不启动进程），并在 `package.json` 增加脚本：

| npm 脚本 | 作用 | 当前结果（2026-12-27） |
|---|---|---|
| `npm run audit:secrets` | 用 `git ls-files --cached --others --exclude-standard` 枚举"将入公开仓库的文件"，扫描硬编码凭据；白名单 4 个来源 + 1 个审计文档的已知安全命中 | **exit 0**（2026-12-27 晚主线程外置 PubScholar 签名密钥后）：已核对安全命中 7 条，无待处置项 |
| `npm run audit:licenses` | 检查 LICENSE/THIRD_PARTY/ACK/CSV 存在、9 个上游在 `THIRD_PARTY_LICENSES.md` 披露、`licenses/upstream/*` 9 份副本、`package.json` license | **exit 0**（2026-12-27 晚 compliance-licenses 整改后）：9 项披露（含新增 LLM-for-Zotero、zotero-ocr）+ 9 份上游 LICENSE 副本 + `licenses/upstream/README.md` 全部通过（原 exit 1 / 11 项待补清零） |
| `npm run audit:resources` | 检查 `resources/licenses/**` 必备文件、本地运行时目录、Python 缺许可包、poppler-data 线索（主线程已更新：Python 缺许可包按 `package-license-map.json` 校验集中归档，PEP 503 名称归一化 + 版本/字节数/sha256 校验，不改第三方 `site-packages`） | **exit 0**（2026-12-27 晚）：10 个必备文件 + 5 个缺许可包集中归档校验通过 + DLL 逐组件许可全文（tesseract 39 份 / poppler 29 份，见第 8 节）。负向验证：篡改 sha256 或删映射项均 exit 1 拦截 |
| `npm run audit:release` | 以上 + Git 跟踪状态（src/248、LICENSE 等）、占位元数据（homepage/publish/appId）、禁止跟踪路径检查 | **exit 1**：secrets/licenses/resources 均通过，占位元数据已清除；仅剩 R1 阻塞（`src/`、`LICENSE`、`THIRD_PARTY_LICENSES.md`、`ACKNOWLEDGEMENTS.md`、`COMPLIANCE_AUDIT.md`、`package-lock.json` 未入 Git） |
| `npm run audit:all` | 只报告不阻断（exit 0） | 汇总（2026-12-27 晚主线程整改后）：secrets/licenses/resources 均通过；release 仅剩 R1 未入 Git |

> 用法：子命令均支持 `--report`（只报告、始终 exit 0），默认模式作为门禁（有问题 exit 1）。`audit:secrets` 失败是**预期**的——它正对应尚未修复的 R6，不应通过调白名单来"变绿"。

## 4. 下一步优先级清单（建议按序执行）

**P0（对外分发/开赞助前必须完成）**

1. **R6**：`pubScholarProvider.ts` 去硬编码（按 `01-secret-scan.md` §7）→ 改设置/环境变量读取 + 未配置时禁用提示 → `npm run build` → 重新打包 → `npm run audit:secrets` 转绿。*（约 30 行代码 + 设置页文案，主线程代码窗口）*
2. **R5 文档**：`THIRD_PARTY_LICENSES.md` 第 3 节、`ACKNOWLEDGEMENTS.md` 补 LLM-for-Zotero / zotero-ocr；改 "Zotero PDF Translate 同款" 与 "Zotero Refs 类插件" 两处表述；源文件头补版权行。*（纯文档/注释）*
3. **R5 许可副本**：建 `licenses/upstream/` + 9 份 LICENSE + `README.md`（版本/commit/获取日期/对应我方文件）。本地已有 3 份可直接复制：`.acceptance/plugins-research/{zotero-reference,zotero-reference-linker,reference-guard}/LICENSE`；Jasminum、easyscholar-mcp、zotero-style、zotero-updateifsE、llm-for-zotero、zotero-ocr 可从各仓库 LICENSE 取（本轮已核实许可，未落盘原文）。*（`audit:licenses` 转绿）*
4. **R2/R3 运行时许可**：按 `03-runtime-licenses.md` §4 建 `resources/licenses/**`（可先离线汇总 128 个已有 Python 许可文件；再补 5 个缺失包、Tesseract/Leptonica、Poppler COPYING、DLL-NOTICES、SOURCE-OFFER）。*（`audit:resources` 转绿）*
5. **R1**：`git add`（只加未忽略、非运行时二进制的白名单文件，见 `01-secret-scan.md` §5）→ commit → push → tag；确认公开仓库 `src/` 与文档可见。
6. **法务 L-1/L-2**：citeproc（CPAL/AGPL-1.0）与 Poppler GPL 版本；结论前不宣传"完全合规"。
7. **R9**：修正 `package.json` homepage、`electron-builder.yml` appId/publish.url；打包/资源脚本入仓并参数化；补 `BUILDING.md`。

**P1（发布同期）**

8. **N-01/S-02~S-04**：WebDAV 同步剔除/加密 AI Key；AI Key、WebDAV/共享池密码迁移 `safeStorage`。
9. **R7**：设置页数据源逐项开关与非官方通道提示；pdf2zh 批量翻译限速/退避；`THIRD_PARTY_LICENSES.md` 第 8 节补 Semantic Scholar/arXiv/OpenLibrary/DOAJ/DataCite/GitHub OAuth 说明。
10. **关于页**：开源致谢补 zotero-ocr / LLM-for-Zotero，并新增"第三方许可 / 源码获取 / 网络与数据来源"入口（主线程 UI）。
11. 发布流程：Release 附件 = 安装包 + 对应 tag 源码归档 + `resources/licenses` 文本包；每次发版跑 `audit:all`，`audit:release` 必须 exit 0。
12. `electron-builder.yml` 的 `files` 增加 `ACKNOWLEDGEMENTS.md`、`licenses/runtime-python-packages.csv`（或确认 `resources/licenses/**` 已覆盖）。

**P2**

13. R10 社区/插件许可字段与审核下架；R11 设计记录归档；`audit:resources` 增加"运行时版本/校验值"比对；SBOM 自动生成。

## 5. 本轮产出与改动文件

**新增**

| 文件 | 说明 |
|---|---|
| `docs/compliance/01-secret-scan.md` | 阶段 1：扫描范围、发现（脱敏）、运行期凭据风险、公开源码文件清单规则、`.gitignore` 修补说明、PubScholar 迁移方案 |
| `docs/compliance/02-code-provenance.md` | 阶段 2：Zotero/Jasminum/插件逐项溯源登记表（P-01~P-18）、相似度实测、上游许可核实、待法务清单 L-1~L-8 |
| `docs/compliance/03-runtime-licenses.md` | 阶段 3：Python 133 包 / Tesseract / Poppler / poppler-data / 运行期资产清点、`resources/licenses` 与 `licenses/upstream` 目录方案、源码提供机制 |
| `docs/compliance/04-data-sources.md` | 阶段 4：中文源、国际 API、翻译、AI、资源下载、WebDAV/本地回环逐项台账（C/A/T/R 编号） |
| `docs/compliance/05-remediation-status.md` | 本文件：R1–R13 状态、N-01~N-08 新发现、门禁结果、下一步清单 |
| `scripts/audit/run-audit.mjs` | 只读合规审计脚本（secrets/licenses/resources/release/all） |

**修改**

| 文件 | 改动 |
|---|---|
| `.gitignore` | 仅追加：`__pycache__/`、`*.py[cod]`、`resources/pdf2zh-runtime/python/`、`resources/pdf2zh-runtime/cache/`、`resources/poppler/`、`resources/tesseract/`（附注释）；原有规则与 BOM/CRLF 未动 |
| `package.json` | 新增 `audit:secrets`、`audit:licenses`、`audit:resources`、`audit:release`、`audit:all` 五个脚本（JSON 已校验合法）；其余字段未动 |
| `COMPLIANCE_AUDIT.md` | 顶部插入"整改进展（2026-12-27）"小节，原内容保留未改 |

**未改动（边界遵守）**：`src/**`（含 `src/renderer/src/**`、`src/main/**`）、`resources/**` 内任何文件、`build/**`、`dist/**`、`out/**`、`README.md`、`THIRD_PARTY_LICENSES.md`、`ACKNOWLEDGEMENTS.md`、`electron-builder.yml`；未执行任何 git 写操作（无 add/commit/push/reset/clean）；未运行/终止 `cite-weave.exe`；未读取 `%APPDATA%/cite-weave` 用户数据。

## 6. 沿用的发布 Gate（关闭判据，速查）

| 门禁 | 对应命令 / 检查 | 当前 |
|---|---|---|
| 完整源码 + LICENSE/第三方清单/致谢/审计已入公开仓库 | `npm run audit:release`（Git 跟踪检查） | ❌ |
| 每个安装包对应同版本源码（tag/归档/构建脚本） | Release 流程 + `scripts/` 入仓 | ❌ |
| 随包许可文本齐全 | `npm run audit:resources` | ⚠️ 部分：10 个必备文件已建；**exit 1**，仅剩 5 个 dist-info 缺许可文件（许可原文已在 `MISSING-PACKAGE-LICENSES.txt`） |
| GPL/AGPL 源码提供/书面要约 | `resources/licenses/SOURCE-OFFER.md` | ⚠️ 文档已建（6 项组件 + ≥3 年要约）；联系方式占位未生效、未随 Release 分发、法务 L-2/L-3 未确认 → ❌ 门禁未过 |
| 无硬编码凭据、数据源有开关/条款说明 | `npm run audit:secrets` | ❌（仅 `pubScholarProvider.ts:14`） |
| 上游复用披露 + 上游 LICENSE 副本 | `npm run audit:licenses` | ✅ 2026-12-27 晚：**exit 0**（9 项披露 + 9 份副本 + README）；剩余 src 版权行 / 2 处注释表述待代码窗口 |
| citeproc / Poppler 法务结论 | 律师意见 | ❌ |
| 元数据占位修正 | `audit:release` 占位检查 | ❌（homepage/appId/publish.url） |
| 运行期凭据安全（N-01~N-03） | 代码审查（暂无自动检查） | ❌ |

## 7. compliance-licenses 整改记录（2026-12-27 晚，R2 / R3 / R5）

**新增文件**

| 路径 | 说明 |
|---|---|
| `licenses/upstream/{jasminum,zotero-reference,zotero-reference-linker,reference-guard,zotero-style,easyscholar-mcp,zotero-updateifsE,llm-for-zotero,zotero-ocr}-LICENSE` | 9 份上游 LICENSE 原文（6 份 AGPL-3.0 全文 34,520 字节 + 3 份 MIT）；blob SHA-1 与 GitHub `/license` API 返回 `sha` 逐一一致 |
| `licenses/upstream/README.md` | 组件、仓库 URL、默认分支（`main`/`bootstrap`/`ethereal`/`master`）、版本/tag、获取时 commit、获取日期（2026-12-27）、对应我方文件、复现命令与校验命令 |
| `resources/licenses/README.md` | 随包许可文本索引：文件 → 组件/版本 → 来源与取证 |
| `resources/licenses/SOURCE-OFFER.md` | GPL/AGPL 源码提供说明 + ≥3 年书面要约（Poppler、poppler-data、pdf2zh-next、BabelDOC、PyMuPDF、Levenshtein；marisa-trie 备用说明；Tesseract/Leptonica/Python 源码归档附录） |
| `resources/licenses/THIRD-PARTY-NOTICES.txt` | 随包第三方组件汇总声明 |
| `resources/licenses/pdf2zh-runtime/PYTHON-LICENSE.txt` | 复制自 `resources/pdf2zh-runtime/python/LICENSE.txt`（36,874 字节） |
| `resources/licenses/pdf2zh-runtime/COPIED-LICENSES.txt` | 128 个发行包 / 171 个许可文件原样汇总（965,047 字节；只读遍历 dist-info，CRLF→LF） |
| `resources/licenses/pdf2zh-runtime/MISSING-PACKAGE-LICENSES.txt` | ffmpy 1.0.0、gradio_client 1.10.4、onnxruntime 1.32.0、tencentcloud-sdk-python-common 3.1.229、-tmt 3.1.129 许可原文（来源/版本/tag/SHA-256 逐节列明；41,670 字节） |
| `resources/licenses/pdf2zh-runtime/requirements-lock.txt` | 133 包 `name==version`（N-07；重建自 dist-info METADATA，3,090 字节） |
| `resources/licenses/tesseract/LICENSE-tesseract.txt` | Apache-2.0（tag 5.4.0，commit `1be261dc…`，11,358 字节） |
| `resources/licenses/tesseract/LICENSE-leptonica.txt` | BSD-2-Clause（tag 1.84.1，commit `7e803e73…`，1,521 字节） |
| `resources/licenses/tesseract/DLL-NOTICES.txt` | 51 DLL + tessdata 组件级归属与清单（DLL 许可全文未附，剩余缺口） |
| `resources/licenses/poppler/COPYING` | Poppler 26.09.0 GPLv2 全文（tag `poppler-26.09.0`，commit `e661b7b6…`，17,987 字节） |
| `resources/licenses/poppler/COPYING.gpl3` + `poppler/poppler-data/{COPYING,COPYING.adobe,COPYING.gpl2,COPYING.gpl3,README}` | poppler-data 0.4.12 许可（`POPPLER_DATA_0_4_12`；本地 4 份与上游逐字节一致，补 `COPYING.gpl3` 35,147 字节） |
| `resources/licenses/poppler/DLL-NOTICES.txt` | 12 exe + 131 DLL 组件级归属与清单（DLL 许可全文未附，剩余缺口） |
| `resources/licenses/runtime-assets/DOWNLOADED-AT-RUNTIME.md` | 运行期下载（字体/版面模型/cmap/CSL/tessdata）来源与许可说明（R12） |

**修改文件**

| 文件 | 改动 |
|---|---|
| `THIRD_PARTY_LICENSES.md` | 头部加 `licenses/upstream/`、`resources/licenses/` 指引；§3 增补 LLM-for-Zotero（AGPL-3.0）、zotero-ocr（AGPL-3.0）两条；§10 补上游副本/随包许可文本/`SOURCE-OFFER.md` 指引；更新日期 2026-12-27 |
| `ACKNOWLEDGEMENTS.md` | 在「中文文献适配与 Zotero 生态插件」补 LLM-for-Zotero，在「PDF 全文翻译、OCR 与阅读」补 zotero-ocr；更新日期 2026-12-27 |
| `COMPLIANCE_AUDIT.md` | 顶部整改进展补 compliance-licenses 小节；§2.4 补 poppler-data 更正；R2/R3/R5 行证据与状态更新为实际结果 |
| `docs/compliance/05-remediation-status.md` | 本文件：顶部进展、R2/R3/R5 行、N-04/N-06/N-07/N-08 行、§3/§6 门禁表、本第 7 节 |

**门禁实测（2026-12-27 晚）**

- `node scripts/audit/run-audit.mjs licenses` → **exit 0**（✔ audit:licenses 通过；9 项披露 + 9 份副本 + README）。
- `node scripts/audit/run-audit.mjs resources` → **exit 1**，剩余 1 项：
  `Python 发行包缺许可文件：ffmpy-1.0.0, gradio_client-1.10.4, onnxruntime-1.32.0, tencentcloud_sdk_python_common-3.1.229, tencentcloud_sdk_python_tmt-3.1.129`。
  10 个必备文件全部 ✔；许可原文已在 `MISSING-PACKAGE-LICENSES.txt`，未修改 `site-packages`（不在本 agent 可写范围）。
- `node scripts/audit/run-audit.mjs secrets --report` → 0 处需处置（新增约 1.3MB 文本未引入疑似凭据命中）。

**未拿到的许可原文 / 阻塞原因**

- 无"拿不到"的上游许可：9 份上游 LICENSE、Tesseract、Leptonica、Poppler/poppler-data、5 个缺许可 Python 包（含 onnxruntime 本地 `onnxruntime/LICENSE`）均取得原文并核对。
- 未补齐的是**覆盖面**：① 5 个 Python 包许可未写入其 `dist-info`（审计按 dist-info 实测，故 `audit:resources` 仍 exit 1）；② Tesseract/Poppler 随附 DLL 的逐组件许可全文未逐项归档（仅有初步归属）；③ 版面模型 `doclayout_yolo_…onnx` 许可未核定（不随包）；④ `SOURCE-OFFER.md` 联系方式仍为占位。

**边界遵守**：未改 `src/**`、`package.json`、`electron-builder.yml`、`.gitignore`、`.acceptance/**`、`build/**`、`dist/**`、`out/**`、`scripts/audit/run-audit.mjs`、`resources/pdf2zh-runtime/**`、`resources/poppler/**`、`resources/tesseract/**`；未运行构建/打包；未启动/终止应用；未执行任何 git 写操作。

## 8. compliance-dll-models 整改记录（2026-12-27，DLL 许可全文 + 运行期模型授权核查）

> 仅追加本节；未改动 R6 / N-01 / R9 等主线程负责的行与上文任何原文。详见 `docs/compliance/06-dll-and-model-licenses.md`。

**新增文件**

| 路径 | 说明 |
|---|---|
| `resources/licenses/tesseract/dll-licenses/*.txt`（39 个，449,985 字节） | Tesseract 目录 52 个二进制所归属的 39 个上游项目官方许可原文（取自官方仓库/发布包；tesseract、leptonica 为 ../LICENSE-*.txt 同内容副本；多许可项目拼接并逐段标注） |
| `resources/licenses/tesseract/dll-licenses/INDEX.md`（26,538 字节） | 逐二进制 → 项目 → 版本（证据）→ 许可 → 许可文件；每个许可文件的来源 URL / 参考 tag / 获取日期 / 字节数 / sha256；未确认项 |
| `resources/licenses/poppler/dll-licenses/*.txt`（29 个，349,302 字节） | Poppler bin/ 143 个二进制所归属的 29 个上游项目许可原文（含 Poppler 本体 GPL-2.0-poppler.txt） |
| `resources/licenses/poppler/dll-licenses/INDEX.md`（48,582 字节） | 同上（含 45 个 api-ms-win 转发存根与 13 个 MSVC 运行库的说明） |
| `resources/licenses/runtime-assets/MODELS-AND-ASSETS.md` | 运行期模型/字体/cmap/tiktoken 的来源 URL、是否随包、上游许可、义务、依据 URL/日期 |
| `docs/compliance/06-dll-and-model-licenses.md` | 本次核查结论、未解决项（M-1~M-10）、建议动作与门禁实测 |

**修改文件（仅追加，原文保留）**

| 路径 | 改动 |
|---|---|
| `resources/licenses/tesseract/DLL-NOTICES.txt` | 末尾追加「四、DLL 逐组件许可全文归档」索引 |
| `resources/licenses/poppler/DLL-NOTICES.txt` | 末尾追加「五、随附二进制逐组件许可全文归档」索引 |
| `resources/licenses/runtime-assets/DOWNLOADED-AT-RUNTIME.md` | 末尾追加「核对结果（2026-12-27）」表与结论 |
| `docs/compliance/03-runtime-licenses.md` | 末尾追加第 7 节（对 §2.2/§2.3/§2.4 的更新） |
| `docs/compliance/05-remediation-status.md` | 追加本节（第 8 节） |

**结论摘要**

- DLL 归属：tesseract 52/52、poppler 143/143 全部可归属（无归属不明项）；许可全文 68 个 `.txt` 已归档；版本「未判定」tesseract 13 个项目、poppler 12 个项目（许可文本与版本无关，来源与校验见 INDEX）；构建来源 SBOM 未取得（M-5）。
- 运行期资产：仅 tiktoken `o200k_base` 缓存（3,613,922 字节）随包（MIT）；版面模型（权重模型卡声明 apache-2.0，代码仓库 AGPL-3.0）、38 字体（336.3 MB，OFL-1.1/Unlicense，MaruBuri 待确认）、146 cmap（7.71 MB，许可未声明）均不随包。待法务/上游确认项见 06 报告 M-1~M-4。

**门禁实测（2026-12-27，只读）**

- `node scripts/audit/run-audit.mjs resources` → **exit 0**（`✔ audit:resources 通过`；主线程已同步更新 audit 脚本与 `package-license-map.json`）。与 DLL/模型相关的提示仅为既有说明行 `已存在 resources/poppler/share/poppler/COPYING（仅覆盖 poppler-data 编码数据，不覆盖 resources/poppler/bin 本体）`；脚本当前不校验 `*/dll-licenses/` 与模型清单。
- 未改 `scripts/audit/run-audit.mjs`；未改 `src/**`、`resources/{tesseract,poppler,pdf2zh-runtime}/**`、`package.json`、`electron-builder.yml`、`.gitignore`；未运行构建/打包；未启动/终止应用；未执行任何 git 写操作。`resources/licenses/README.md` 与 `THIRD-PARTY-NOTICES.txt` 不在可写范围，其过期表述（M-10）请主线程更新。
