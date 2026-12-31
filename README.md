# Cite Weave

[![Release](https://img.shields.io/github/v/release/csy540010-dotcom/cite-weave?color=6f5bd6)](https://github.com/csy540010-dotcom/cite-weave/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/csy540010-dotcom/cite-weave/total?color=4caf50)](https://github.com/csy540010-dotcom/cite-weave/releases)
[![License](https://img.shields.io/github/license/csy540010-dotcom/cite-weave?color=blue)](./LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-0078D4)](#下载安装windows-x64)

一个开源的知识管理与文献研究平台：**文献管理 · PDF 阅读批注 · 知识笔记 · 网页采集 · 学术写作与引用 · AI 助手**。

> 关键词：文献管理软件、文献阅读器、PDF 批注、Zotero 开源替代、EndNote 替代、Word / WPS 引用插件、参考文献格式（GB/T 7714、APA、IEEE）、论文写作排版、PDF 全文翻译、知识管理、笔记软件、Windows 开源软件。

## 项目愿景
连接文献、笔记、网页与AI，帮助用户建立自己的知识网络。
##  核心方向
- 文献管理
- PDF 阅读与批注
- 知识笔记
- 网页内容采集
- AI 知识助手
- 开放插件生态

## 主要功能

- **文献管理**：PDF / DOI / 标识符 / BibTeX 等导入，中文文献数据源，期刊指标，分类、标签与回收站
- **PDF 阅读与批注**：高亮 / 下划线 / 区域 / 文本框（WPS 风格，拖控点只换行、整框调字号）、双栏阅读、截图问 AI、沉浸阅读
- **文章库与知识整理**：网页 / 公众号文章抓取与解读；随记（Markdown 所见即所得编辑器与待办清单两种类型、文献库式文件管理、保存到随记库文件夹与添加式标签、待办管理视图 + 阅读器侧栏 + 全局快捷键可自由缩放的置顶浮窗）
- **学术写作**：模板选择（预览章节结构）→ 大纲与模板分区联动（区域卡片显示大纲子节点、正文摘要与字数，面板显示正文进度）→ 按大纲排版 / 大纲跟随；Typst / Tectonic 排版工作室；导出 Word / PDF / LaTeX
- **引用工作台**：Zotero 官方 CSL 样式、Word / WPS 零安装引用联动、交叉引用、文档内选文献全局快捷键（默认 `Ctrl+Alt+I`）
- **翻译**：划词 / 全文对照 / 整篇 PDF 翻译；免费引擎 Google → Bing → MyMemory 自动回退，另支持 DeepL、百度、有道、Azure 官方通道与 AI 翻译（需自备 Key）
- **AI 助手与插件**：内置模型或本机 Codex / Claude / Gemini CLI；本地连接器与 MCP 默认关闭，需手动开启
## 正在开发中

当前为 **v1.0.0 首个公开测试版（Windows x64）**：学术写作模块仍在持续完善；安卓端与 macOS 版暂未发布。

写作模块正在开发期刊排版与引用排版能力（当前源码已集成，后续版本发布）：点工具栏「一键排版」进入 Overleaf 风格排版工作室——左侧 CodeMirror 源码、右侧 pdf.js 真 PDF 编译预览，双引擎可切换：**Typst**（约 1 秒增量编译、中文原生，适合边写边看）与 **Tectonic**（自包含 XeTeX，支持 ctex / IEEE / ACM 等官方 LaTeX 模板投稿）。源码按大纲/思维导图生成章节，可逐节填写并实时回写正文，修改章节标题同步回大纲与导图；支持内置期刊/会议预设、导入 Word 模板、微调分栏/页边距/正文字号/行距/行号并保存为我的模板；CSL 引用样式可在 GB/T 7714、APA、Nature、IEEE 等样式间切换，正文引文与参考文献同步重排；支持导出 Word / PDF（真引擎产物）/ HTML / LaTeX（.tex 可直接用 XeLaTeX 编译或上传 Overleaf）。

## 下载安装（Windows x64）

前往 [GitHub Releases](https://github.com/csy540010-dotcom/cite-weave/releases/latest) 下载：

- `cite-weave-1.0.0-setup.exe`（标准版，约 346 MB；安装后约占 1.2 GB 磁盘空间，含 PDF 全文翻译运行时）
- `cite-weave-1.0.0-setup-lite.exe`（精简版，约 188 MB；不含 PDF 全文翻译运行时，其余功能一致）
- 系统要求：Windows 10 / 11 x64
- 向导式安装，可自行选择安装路径（默认安装到当前用户目录，无需管理员权限）；应用名为 **CiteWeave**（可执行文件 `CiteWeave.exe`）
- 覆盖安装或升级新版本不会丢失数据：用户数据固定沿用 `%APPDATA%\cite-weave`（自定义数据目录记录在 `%APPDATA%\cite-weave-data-location.json`），已有文献库、PDF 附件、设置、随记、翻译缓存均保留
- 应用内更新：打开「设置 → 关于」点「检查更新」，发现新版本后会自动匹配标准版 / 精简版安装包下载并静默覆盖安装，安装完成后自动重启；已有数据全部保留
- SHA-256（v1.0.0 标准版）：`6c83a1fab062e0e6384b57ace628d5ab51edaf769a54b46d66d726319f482b12`
- SHA-256（v1.0.0 精简版）：`cfca78b0fdbac7878ffbeca355a42ec8a006461eaedaf6ca0ebb63b0d37ac87f`
- 国内下载较慢时，可使用第三方 GitHub 加速代理（非本项目维护，请下载后核对上面的 SHA-256）：
  - <https://gh-proxy.com/https://github.com/csy540010-dotcom/cite-weave/releases/download/v1.0.0/cite-weave-1.0.0-setup.exe>
  - <https://ghproxy.net/https://github.com/csy540010-dotcom/cite-weave/releases/download/v1.0.0/cite-weave-1.0.0-setup.exe>
  - 把链接中的 `cite-weave-1.0.0-setup.exe` 换成 `cite-weave-1.0.0-setup-lite.exe` 即可加速下载精简版
- 当前安装包**未做代码签名**，首次运行 Windows SmartScreen 会提示「未知发布者」，
  点「更多信息 → 仍要运行」即可；请只从本仓库 Release 下载并核对上面的 SHA-256。
- 安装包**不包含任何用户数据、账号或密钥**，安装后是全新空白软件；文献库与设置只保存在本机用户目录。
- 全文翻译所需版式/字体模型不随包分发，首次使用时会按需下载；AI 功能需在「设置 → AI」中配置自己的模型接口。

## 当前的开发方向：PDF阅读功能
## 引用工作台（与 Word / WPS 双向联用）

侧边栏「学术写作 → 引用」提供完整的引用写作能力：

- **样式来自 Zotero**：引用格式直接使用 Zotero 官方样式包（citation-style-language/styles），
  可在「样式库」中搜索 10000+ 官方样式并安装，也可导入本地 `.csl`；
  渲染引擎使用与 Zotero 相同的 citeproc-js，排版结果与 Zotero 一致。
- **与 Word / WPS 双向联用**：
  - CiteWeave → 文档：把文献库中的文献插入为引用域（数字制样式自动使用上标编号），
    一键写入参考文献表；
  - 文档 → CiteWeave：读回文档中已有的引用，可反向加入本文引用或导入文献库；
  - 刷新：切换样式后一键重算文档内全部引用与参考文献表，编号自动重排。
- **交叉引用**：参考文献条目带书签，交叉引用以 Word 原生 REF 域写入，
  参考文献重排后编号自动同步（支持 Word 的「交叉引用」对话框）。
- **在文档里当场选文献**（对齐 EndNote CWYW 的交互模型）：
  - Word / WPS 内按全局快捷键（默认 `Ctrl+Alt+I`，被占用时自动换用候选键，也可在「引用」页自定义），
    立即弹出 CiteWeave 置顶小窗，搜索文献库 → 勾选 → 预览引文 → 「插入到文档」，
    引用直接落在 Word 光标处，数字制样式自动上标编号；
  - Word / WPS **零安装**：不装 COM 加载项、不写注册表，因此不会像 EndNote 插件那样
    因 Office 更新或 32/64 位不匹配而失效；
  - 快捷键被其它软件占用时，「引用」页会明确提示，不会静默失效。
- **文档内宏（可选）**：在「引用 → 导出 Word 插件」中导出 `CiteWeave.bas`，
  在 Word / WPS 中按 Alt+F11 导入后，可在文档里直接运行
  `CiteWeave_PickCitation`（文档内选文献）、`CiteWeave_InsertCitation` /
  `CiteWeave_Refresh` / `CiteWeave_InsertCrossReference` 等宏。
  宏通过本机回环地址上的连接器与应用通信（需 CiteWeave 在运行）。

### 官方可选插件：引用宏助手

很多用户不知道宏要怎么装。「引用宏助手」把这些步骤变成可自动判断的事：

- 在「社区」板块下载插件包（`.cwplugin`），到「插件」页安装并启用；
- 启用后，「引用」页的「文档」栏底部出现可折叠的检测卡片：
  - 显示 Microsoft Word 与 WPS Office 各自是否安装、是否正在运行、
    以及模板目录里**是否已经装有 CiteWeave 宏**；
  - 打开 / 关闭办公软件后自动刷新（主进程轮询并推送，无需手动点）；
  - 没装宏时给出分软件的图文安装步骤，并可一键「导出宏模块」、
    「打开模板目录」。
- **只读探测**：不写注册表、不导入 VBA 模块、不修改用户的模板与 Office 配置；
  判定依据是扫描模板里的 VBA 工程（`.dotm` / `.docm` 解包 `word/vbaProject.bin`），
  因此**不依赖「信任对 VBA 工程对象模型的访问」**，Word 与 WPS 通用。
- 宏只是可选增强：没装宏也能用全局快捷键在文档里选文献；
  插件未安装、已禁用或已卸载时完全不影响其它功能。

> 仅支持 Windows 桌面版 Word 与 WPS；文档联用通过 Windows COM 自动化实现，
> 不会上传文档内容，全部在本地完成。
> 应用只附着到**已经打开**的 Word / WPS 实例，不会擅自启动办公软件或新建空白文档。

## 开源许可证

本项目采用 [GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)](./LICENSE) 开源。

- 你可以自由使用、修改和分发本软件，也可用于商业目的；
- 分发安装包或通过网络向他人提供本软件（含修改版本）时，需按 AGPL 履行对应源码提供义务、
  保留版权与许可证声明，并附带第三方许可证/致谢说明；
- 对外发布的每个版本应提供与二进制对应的完整源码（含构建与打包脚本）；源码仓库：
  <https://github.com/csy540010-dotcom/cite-weave>
- 第三方开源组件及其许可证见 [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md)，
  开源致谢与赞助原则见 [ACKNOWLEDGEMENTS.md](./ACKNOWLEDGEMENTS.md)，
  发布前合规审计与待办见 [COMPLIANCE_AUDIT.md](./COMPLIANCE_AUDIT.md)。

> 本项目与 Zotero、EndNote、Microsoft、WPS 等官方均无隶属或背书关系；相关名称仅用于说明格式兼容
> 与来源致谢。Zotero 是 Corporation for Digital Scholarship 的商标。

## 第三方组件与上游致谢（摘要）

- 中文文献数据源适配逻辑移植/参考自 [Jasminum](https://github.com/l0o0/jasminum)（AGPL-3.0-or-later）；
- 参考文献分栏与条目识别思路参考并改写自 [zotero-reference](https://github.com/MuiseDestiny/zotero-reference)（AGPL-3.0）、
  [zotero-reference-linker](https://github.com/ottersem/zotero-reference-linker)（MIT）与
  [reference-guard](https://github.com/liangliu-nlp/reference-guard)（MIT）；
- 期刊指标字段映射参考自 [zotero-style](https://github.com/MuiseDestiny/zotero-style)（AGPL-3.0）与
  [easyscholar-mcp](https://github.com/tanskeran/easyscholar-mcp)（MIT）；
- 随包运行时包括 pdf2zh-next / BabelDOC / PyMuPDF（AGPL-3.0，本项目按 AGPL 使用）、Poppler（GPL）、
  Tesseract（Apache-2.0）、Python 3.12（PSF-2.0）等，完整清单与许可证见
  [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md)。

完整的开源项目名单、作者与支持上游的入口见 [ACKNOWLEDGEMENTS.md](./ACKNOWLEDGEMENTS.md)。

## 赞助与独立性

Cite Weave 坚持**免费开源、透明致谢、自愿赞助、尊重上游作者**：

- 赞助完全自愿，不解锁任何功能，不设付费墙、会员专属或使用次数限制；
- 不出售其他作者的插件，不以赞助金额区分功能或服务质量，不强制弹窗；
- 赞助资金仅用于本项目的持续开发、功能维护、兼容性适配与社区建设；
- 我们鼓励用户直接支持为本项目提供帮助的原始开源项目及其作者；
- 接受赞助不影响任何人依据 AGPL-3.0-or-later 享有的全部权利。

赞助页文案与开源致谢页文案见 [ACKNOWLEDGEMENTS.md](./ACKNOWLEDGEMENTS.md)。

目前项目暂未开放赞赏入口；未来若开放，只会在本页与仓库说明中公布，且仍然完全不改变任何功能。
赞赏不是购买，不构成任何服务合同；无论是否赞赏，本软件始终以 AGPL-3.0-or-later 发布。

> 主仓库：<https://github.com/csy540010-dotcom/cite-weave>（也用于反馈问题与查看更新）

## 构建与源码获取

环境：Windows 10/11 x64、Node.js 22.x、npm 10.x。应用运行所需的本地运行时已整理在 `resources/`
（来源与版本见 [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) 第 7 节）。

```bash
npm ci                # 安装依赖
npm run typecheck     # 类型检查
npm run build         # 类型检查 + electron-vite 构建到 out/
npm run build:win     # electron-builder 生成 Windows 安装包（输出到 dist/）
```

> 说明：随包 `resources/pdf2zh-runtime/` 的 Python 依赖与本地运行时需要按其上游版本重新组装；
> 当前仓库尚未收纳手工打包脚本，完整可复现构建步骤与脚本整理见合规审计报告待办 R10。

## 许可证合规与发布说明

- 发布安装包前请先核对 [COMPLIANCE_AUDIT.md](./COMPLIANCE_AUDIT.md) 的发布前清单，尤其是：
  同步公开对应版本完整源码、补齐随包运行时的许可证文本与 GPL/AGPL 源码获取方式、
  移除接口硬编码密钥、确认 citeproc 等组件的许可证兼容性。
- 本项目代码与文档中涉及的第三方名称、服务条款和接口使用风险见
  [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) 第 8、9 节。
