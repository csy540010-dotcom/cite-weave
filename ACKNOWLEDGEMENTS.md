# Cite Weave 开源致谢与赞助原则

> 本文档同时作为产品内「关于 Cite Weave → 开源致谢 / 支持我们」页面的文案底稿。
> 更新日期：2026-12-27。实际赞助收款入口须在完成 [COMPLIANCE_AUDIT.md](./COMPLIANCE_AUDIT.md)
> 的发布前清单后再接入；在接入前不要展示付款二维码或收款链接。

## 一、开源致谢页文案（产品内 / 官网）

### 关于 Cite Weave

Cite Weave 是一款免费、开源的科研文献管理软件，采用 AGPL-3.0-or-later 许可证。
它受益于 Zotero 及众多优秀开源项目，参考、改写或复用了部分开源代码，也依赖许多上游工具与数据。
向所有原作者与贡献者致谢。

Cite Weave 与 Zotero、EndNote、WPS、Microsoft 等官方均无隶属、合作或背书关系，
相关名称仅用于说明格式兼容、功能参考和来源致谢。

### 开源项目与贡献者

#### 文献管理与引文生态

- **Zotero** — 文献管理理念、CSL 引文生态与 Zotero 样式仓库
  - 维护：Corporation for Digital Scholarship
  - 许可：AGPL-3.0（软件）；CSL 样式为 CC BY-SA 3.0
  - 官网：<https://www.zotero.org/>　仓库：<https://github.com/zotero>
  - 说明：Cite Weave 未使用 Zotero 名称/图标作自身标识，也不代表 Zotero 官方。

- **citeproc-js** — CSL 引文与参考文献渲染
  - 维护：Frank Bennett / Juris-M contributors
  - 许可：CPAL-1.0 OR AGPL-1.0
  - 仓库：<https://github.com/Juris-M/citeproc-js>
  - 说明：通过 npm `citeproc` 使用，采用与 Zotero 一致的处理器以保持排版一致。

- **CSL 样式与语言包**
  - 维护：Citation Style Language 社区
  - 许可：CC BY-SA 3.0
  - 样式：<https://github.com/citation-style-language/styles>　语言包：<https://github.com/citation-style-language/locales>
  - 说明：由用户在应用内按需下载到本地，不随安装包分发，不修改样式内容。

#### 中文文献适配与 Zotero 生态插件

- **Jasminum（茉莉花）** — 中文文献元数据识别、数据源适配逻辑
  - 作者：l0o0 及贡献者
  - 许可：AGPL-3.0-or-later
  - 仓库：<https://github.com/l0o0/jasminum>
  - 说明：PubScholar、NCPSSD、CNKI、中华医学期刊与 AI 元数据识别的提示词/校验等
    适配逻辑移植或改写自 Jasminum。

- **Zotero Reference** — 参考文献识别、PDF 分栏阅读顺序与条目识别思路
  - 作者：MuiseDestiny 及贡献者
  - 许可：AGPL-3.0
  - 仓库：<https://github.com/MuiseDestiny/zotero-reference>

- **zotero-style** — 期刊指标字段映射与 easyScholar 接口调用思路
  - 作者：MuiseDestiny 及贡献者
  - 许可：AGPL-3.0
  - 仓库：<https://github.com/MuiseDestiny/zotero-style>

- **zotero-reference-linker** — 参考文献编号连续性校验思路
  - 作者：Seungmin Park（ottersem）
  - 许可：MIT
  - 仓库：<https://github.com/ottersem/zotero-reference-linker>

- **Reference Guard** — 批注命中检测思路
  - 作者：Reference Guard contributors（liangliu-nlp）
  - 许可：MIT
  - 仓库：<https://github.com/liangliu-nlp/reference-guard>

- **easyscholar-mcp** — easyScholar 字段映射、名称变体与限流思路
  - 作者：tanskeran
  - 许可：MIT
  - 仓库：<https://github.com/tanskeran/easyscholar-mcp>

- **zotero-updateifsE** — easyScholar 接口返回样例与调用方式的公开讨论参考（未直接复制代码）
  - 作者：redleafnew 及贡献者
  - 许可：AGPL-3.0
  - 仓库：<https://github.com/redleafnew/zotero-updateifsE>

- **LLM-for-Zotero** — AI 助手多协议适配与交互思路参考（独立实现）
  - 作者：Yile Wang 及贡献者
  - 许可：AGPL-3.0
  - 仓库：<https://github.com/yilewang/llm-for-zotero>
  - 说明：Cite Weave 主进程 AI 客户端参考其多协议适配思路，用 `fetch` 独立实现请求与流式解析，未直接复制其源码；上游 LICENSE 副本见 `licenses/upstream/llm-for-zotero-LICENSE`。

#### PDF 全文翻译、OCR 与阅读

- **PDF2ZH（pdf2zh-next）** — PDF 全文翻译流水线
  - 维护：funstory-ai 及贡献者
  - 许可：AGPL-3.0
  - 仓库：<https://github.com/funstory-ai/pdf2zh>

- **BabelDOC** — PDF 版面分析与文档处理
  - 维护：funstory-ai 及贡献者
  - 许可：AGPL-3.0
  - 仓库：<https://github.com/funstory-ai/BabelDOC>

- **PyMuPDF** — PDF 解析与渲染（以 AGPL-3.0 方式使用）
  - 维护：Artifex Software
  - 许可：AGPL-3.0（或商业许可）
  - 仓库：<https://github.com/pymupdf/PyMuPDF>

- **PDF.js** — PDF 文本提取、渲染与缩略图
  - 维护：Mozilla Foundation 及贡献者
  - 许可：Apache-2.0
  - 仓库：<https://github.com/mozilla/pdf.js>

- **Poppler** — PDF 文本提取等命令行能力
  - 维护：Poppler developers（原 xpdf 版权 Glyph & Cog）
  - 许可：GPL（详见上游 COPYING）
  - 官网：<https://poppler.freedesktop.org/>

- **Tesseract OCR** — 本地光学字符识别
  - 维护：tesseract-ocr 社区、Google LLC
  - 许可：Apache-2.0
  - 仓库：<https://github.com/tesseract-ocr/tesseract>

- **zotero-ocr** — OCR 命令行调用方式与默认参数参考
  - 作者：UB Mannheim 及 zotero-ocr 贡献者
  - 许可：AGPL-3.0
  - 仓库：<https://github.com/UB-Mannheim/zotero-ocr>
  - 说明：Cite Weave 的 OCR 调度参考其 Poppler `pdftoppm` 渲染 + Tesseract CLI 调用方式与默认参数（PSM 3、`chi_sim+eng`、300 DPI），全部逻辑独立实现；上游 LICENSE 副本见 `licenses/upstream/zotero-ocr-LICENSE`。

- **Leptonica** — 图像处理
  - 作者：Dan Bloomberg 及贡献者
  - 许可：BSD-2-Clause
  - 仓库：<https://github.com/DanBloomberg/leptonica>

- **Python** — 内置 PDF2ZH 运行时基础（Python 3.12，PSF-2.0）
  - 官网：<https://www.python.org/>

#### 桌面框架与前端基础设施

- **Electron**（MIT）<https://github.com/electron/electron>
- **Chromium**（BSD 等，随 Electron 分发）<https://www.chromium.org/>
- **Node.js**（MIT）<https://github.com/nodejs/node>
- **React / React DOM**（MIT）<https://github.com/facebook/react>
- **Vite**（MIT）<https://github.com/vitejs/vite>
- **electron-vite**（MIT）<https://github.com/alex8088/electron-vite>
- **electron-builder**（MIT）<https://github.com/electron-userland/electron-builder>
- **@napi-rs/canvas**（MIT，内含 Skia 等组件）<https://github.com/Brooooooklyn/canvas>
- **KaTeX**（MIT）<https://github.com/KaTeX/KaTeX>
- **@electron-toolkit** 工具集（MIT）<https://github.com/alex8088/electron-toolkit>

> 以上为面向用户的简版致谢。完整 npm / Python 依赖清单及许可证信息见
> [THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md) 与 `licenses/runtime-python-packages.csv`。

### 如何支持上游项目

- 如果你喜欢 Cite Weave，也请优先支持上述原始开源项目及作者：
  通过各项目官网、GitHub 仓库的 Sponsors/FUNDING 或作者公开渠道支持，或提交 issue、文档与代码贡献。
- Cite Weave 不会替任何上游作者收取或转交款项；各项目的赞助/捐赠入口以其官方公开信息为准。
- 如你发现致谢名单有遗漏或来源标注不准确，请通过项目仓库 issue 告知，我们会核实补充。

### 查看完整许可证

- [Cite Weave 自身许可证（AGPL-3.0-or-later）](./LICENSE)
- [第三方许可证清单](./THIRD_PARTY_LICENSES.md)
- [合规审计报告与待办](./COMPLIANCE_AUDIT.md)

---

## 二、赞助页文案（产品内「支持 Cite Weave」/ 官网）

> **支持 Cite Weave**
>
> Cite Weave 是一款免费、开源的科研文献管理软件。
>
> 本项目的开发受益于 Zotero 及众多优秀开源项目，也复用和改编了部分开源代码。
> 感谢所有原作者和贡献者的付出。
>
> 如果你喜欢 Cite Weave，可以自愿支持本项目的持续开发、功能维护、兼容性适配和社区建设。
>
> **赞助完全自愿，不影响任何软件功能的使用。** 本项目没有会员专属功能，没有付费解锁，
> 不限制免费用户的使用次数，也不出售其他作者的插件。
>
> 我们同样鼓励你直接支持为本项目提供帮助的原始开源项目及其作者。
>
> 赞助资金用途：持续开发与缺陷修复、跨平台/办公软件兼容性适配、文档与社区建设。
>
> 开源致谢与支持上游入口：[开源致谢页 / ACKNOWLEDGEMENTS.md]
>
> 赞助入口（不强制弹窗，不设置倒计时或诱导）：爱发电（国内）<https://ifdian.net/a/citeweave> ｜ GitHub Sponsors（海外）<https://github.com/sponsors/csy540010-dotcom>

## 三、页面展示与文案使用规则

1. **开源致谢应比赞助入口更醒目**：关于页中先展示「开源项目与贡献者」列表，再出现可选的「支持 Cite Weave」入口。
2. **不设付费墙**：不设置会员专属功能、付费解锁、免费用户次数限制；不以赞助金额区分软件功能。
3. **不强制、不打扰**：不强制弹出赞助窗口，不使用倒计时、恐吓或情绪绑架式文案。
4. **不售卖他人代码/插件**：社区插件与上游代码不得以 Cite Weave 名义出售；赞助不构成对第三方插件或代码的购买。
5. **不改变 AGPL 权利**：不得以赞助为由限制用户依 AGPL-3.0-or-later 享有的获取源码、修改与再分发权利。
6. **准确署名**：引用上游代码时保留文件头来源注释、上游 LICENSE 与版权声明，避免「全部原创」等误导性表述。
7. **商标边界**：使用第三方名称仅做事实例举（如 "CSL 样式""兼容 Zotero 插件导入"），不使用其 Logo、
   不暗示官方合作或背书。
8. **入口位置**：仅在应用内「设置 → 关于 → 支持作者」、README 与仓库 FUNDING 配置展示，使用浏览器跳转到爱发电 / GitHub Sponsors 页面；不展示个人收款码，不接入应用内支付。发布该入口前须同步完成对应版本源码公开。
