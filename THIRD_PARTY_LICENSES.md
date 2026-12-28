# Cite Weave 第三方许可证清单

> 更新日期：2026-12-27。本文件是合规披露清单，不构成法律意见。
>
> 本文件覆盖 Cite Weave 分发物中的四类内容：
> 1. npm 依赖（含仅构建期使用与随应用分发的包）；
> 2. 参考/改写/复用的第三方开源代码（Jasminum、Zotero 生态插件等）；
> 3. 随安装包分发的本地运行时（Python、PDF2ZH/BabelDOC、PyMuPDF、Poppler、Tesseract 等）；
> 4. 运行期从上游下载、不随包再分发的数据与样式（CSL 样式、BabelDOC 字体/模型等）。
>
> 相关文档：许可证义务与整改项见 [COMPLIANCE_AUDIT.md](./COMPLIANCE_AUDIT.md)；开源致谢与赞助原则见
> [ACKNOWLEDGEMENTS.md](./ACKNOWLEDGEMENTS.md)；本项目自身许可见 [LICENSE](./LICENSE)（AGPL-3.0-or-later）。
>
> 随包 Python 运行时的逐包清单见 `licenses/runtime-python-packages.csv`（133 个发行包，机器生成）。
>
> 上游复用项目的 LICENSE 原文副本见 `licenses/upstream/`（9 份 + `README.md`，含仓库/版本/commit/获取日期）；
> 随安装包分发的运行时许可文本与 GPL/AGPL 源码提供说明见 `resources/licenses/`（`README.md`、`SOURCE-OFFER.md`）。

## 1. 直接依赖（package.json dependencies / 实际随包组件）

| 组件 | 版本 | 许可证 | 说明 |
|---|---|---|---|
| @electron-toolkit/preload | 3.0.2 | MIT | Electron preload 工具集 |
| @electron-toolkit/utils | 4.0.0 | MIT | Electron 工具函数 |
| @napi-rs/canvas | 1.2.1 | MIT | 服务端 Canvas，用于 PDF 页面渲染与 OCR 图像 |
| @napi-rs/canvas-win32-x64-msvc | 随 lock | MIT | Canvas 的 Windows 原生二进制（含 Skia 等内嵌组件） |
| pdfjs-dist | 6.5.438 | Apache-2.0 | PDF.js，PDF 文本提取 / 渲染 / 缩略图 |
| citeproc | 2.5.0 | CPAL-1.0 OR AGPL-1.0 | citeproc-js，CSL 引文 / 参考文献渲染（见 6.1 与审计报告风险项） |
| katex | 0.16.21 | MIT | 数学公式排版；仅渲染进程构建期使用，已由 Vite 打入 out/renderer |
| commander | 5.1.0 | MIT | 间接依赖，随手工 asar 包分发 |
| Electron | 44.13.2 | MIT | 桌面运行时（Electron/Chromium/Node.js 及各自第三方声明见 `dist/win-unpacked/LICENSES.chromium.html`，发布包需保留） |
| React / React DOM | 19.3.1 | MIT | 渲染进程 UI（由 Vite 打入 out/renderer） |

> 早期版本的本表曾列 `tesseract.js` / `tesseract.js-core`（Apache-2.0），但当前 `package.json` 与
> `package-lock.json` 已不再包含它们；OCR 改用随包的本地 Tesseract 5.4 可执行文件（见 7.2）。

## 2. 复用自 Jasminum 的代码（AGPL-3.0-or-later）

- 项目：Jasminum（https://github.com/l0o0/jasminum）
- 许可证：AGPL-3.0-or-later
- 作者/版权：Jasminum 作者 l0o0 及贡献者；原版权声明保留在 Jasminum 仓库 LICENSE 中。
- 版本参考：Jasminum 1.1.48（main 分支）
- 复用范围（数据源适配核心逻辑，剥离 Zotero 运行环境）：
  - `src/modules/services/pubscholar.ts` → `src/main/metadata/providers/chinese/pubScholarProvider.ts`
    （PubScholar API 签名、查询构建、字段映射；移除 Zotero.Translate / RIS 导入）
  - `src/modules/services/ncpssd.ts` → `ncpssdProvider.ts`（检索表达式、响应映射）
  - `src/modules/services/cnki.ts` → `cnkiProvider.ts`（检索表达式 / 查询 JSON / 结果解析；移除 CookieSandbox 验码注入）
  - `src/modules/services/yiigle.ts` → `yiigleProvider.ts`（检索 URL 与结果解析思路）
  - `src/utils/llm.ts`、`src/utils/prompts.ts`、`src/utils/pdfMetadata.ts` → `aiMetadataProvider.ts`（识别提示词、JSON Schema 与校验）
  - `src/modules/services/index.ts` 的候选评分与数据源顺序思路 → `chineseMetadataProvider.ts`
- 修改内容：剥离 Zotero.Translate / Zotero.HTTP / CookieSandbox / HiddenBrowser 依赖；
  请求改为主进程 `fetch`；结果直接映射为 Cite Weave 的 `ChineseProviderResult`；
  接入 Cite Weave 现有 IPC 与元数据服务，不整体移植 Zotero 插件运行环境。

## 3. 复用自 Zotero 生态开源插件的代码

- 项目：zotero-reference / Ethereal Reference（https://github.com/MuiseDestiny/zotero-reference）
  - 许可证：AGPL-3.0（与 Cite Weave 相同）
  - 作者/版权：MuiseDestiny 及贡献者；原版权声明保留在项目 LICENSE 中。
  - 复用范围：`src/modules/pdf.ts` 中按栏分组与参考文献条目分栏阅读顺序思路，
    改写为 `src/renderer/src/reading/pdfNavigation.ts` 的 `buildLines` / 参考文献章节起始定位：
    按「左栏自上而下 → 右栏自上而下」排序，解决左栏中部参考文献标题后右栏顶部条目被漏检的问题。
  - 修改内容：剥离 Zotero Reader / PDFViewerApplication 环境，改用 PDF.js `viewport`
    视口坐标，并接入 Cite Weave 热区索引。
- 项目：zotero-reference-linker（https://github.com/ottersem/zotero-reference-linker）
  - 许可证：MIT（Copyright (c) 2026 Seungmin Park）
  - 复用范围：`src/core/PdfSectionExtractor.ts` 中 `plausibleLabeledStarts` 的编号连续性校验思路，
    改写为 `src/renderer/src/reading/pdfNavigation.ts` 中的参考文献条目顺序校验，
    过滤换行续行（如 `69. (in Chinese)`）被误识别为独立条目的情况。
  - MIT 许可声明：Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal in the Software
    without restriction, including without limitation the rights to use, copy, modify, merge,
    publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to
    whom the Software is furnished to do so, subject to the following conditions: The above
    copyright notice and this permission notice shall be included in all copies or substantial
    portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
- 项目：reference-guard（https://github.com/liangliu-nlp/reference-guard）
  - 许可证：MIT（Copyright (c) 2026 Reference Guard contributors）
  - 复用范围：`ref-guard.js` 中「按点命中最小标注矩形」的命中检测思路，
    改写为 `src/renderer/src/reading/readerAnnotationHit.ts` 的 `findAnnotationAtPoint`，
    用于在 PDF 页面点击高亮 / 下划线 / 注释时打开对应批注弹层。
  - 修改内容：剥离浏览器脚本环境，改为接收归一化坐标（0~1）的纯函数并接入 React 阅读器。
  - MIT 许可声明：Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal in the Software
    without restriction, including without limitation the rights to use, copy, modify, merge,
    publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to
    whom the Software is furnished to do so, subject to the following conditions: The above
    copyright notice and this permission notice shall be included in all copies or substantial
    portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
- 项目：zotero-style（https://github.com/MuiseDestiny/zotero-style）
  - 许可证：AGPL-3.0（Copyright (c) MuiseDestiny 及贡献者，AGPL-3.0 全文见上游 LICENSE）
  - 复用范围：`src/main/journal/easyScholarApi.ts` 的期刊指标字段映射与响应解析思路
    参考并改写自其 `src/modules/easyscholar.ts`；同时参考该仓库对 easyScholar 接口的调用方式。
  - 修改内容：改为主进程 `fetch` 调用，移除 Zotero 偏好与 UI 依赖；加入本地 30 天缓存、
    名称变体人工确认与限流间隔，字段只按接口真实返回原样写入。
- 项目：easyscholar-mcp（https://github.com/tanskeran/easyscholar-mcp）
  - 许可证：MIT（Copyright (c) 2026 tanskeran）
  - 复用范围：`src/main/journal/easyScholarApi.ts` 的字段映射、期刊名变体与限流思路
    参考并改写自其 `src/easyscholar_mcp/server.py`。
  - MIT 许可声明：Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal in the Software
    without restriction, including without limitation the rights to use, copy, modify, merge,
    publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to
    whom the Software is furnished to do so, subject to the following conditions: The above
    copyright notice and this permission notice shall be included in all copies or substantial
    portions of the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND.
  - 特别鸣谢：redleafnew/zotero-updateifsE（https://github.com/redleafnew/zotero-updateifsE）
    的 issue 讨论为接口返回样例提供了参考，未直接复制其代码。
- 项目：LLM-for-Zotero（https://github.com/yilewang/llm-for-zotero）
  - 许可证：AGPL-3.0（与 Cite Weave 相同；上游仓库 LICENSE 全文副本见
    `licenses/upstream/llm-for-zotero-LICENSE`）
  - 作者/版权：Yile Wang 及贡献者。
  - 参考版本：3.9.24（本地验收夹具 `.acceptance/zotero-llm/xpi-src/manifest.json` 记载）；
    许可副本取自上游默认分支 `main`，见 `licenses/upstream/README.md`。
  - 复用范围：`src/main/ai/aiClient.ts` 的多协议 AI 请求适配参考其协议分支与交互思路，
    由 Cite Weave 在 Electron 主进程用 `fetch` 独立实现请求构造、流式解析与错误处理，
    未直接复制其源码；`src/renderer/src/settings/SettingsPage.tsx` 的开源致谢列出该项目。
  - 修改内容：不移植其 Zotero 脚本运行环境与偏好存储，改接 Cite Weave 的 AI 配置与 IPC 接口。
- 项目：zotero-ocr（https://github.com/UB-Mannheim/zotero-ocr）
  - 许可证：AGPL-3.0（与 Cite Weave 相同；上游仓库 LICENSE 全文副本见
    `licenses/upstream/zotero-ocr-LICENSE`）
  - 作者/版权：UB Mannheim 及 zotero-ocr 贡献者。
  - 参考版本：引用时未记录具体版本；许可副本取自上游默认分支 `master`（commit/tag 见
    `licenses/upstream/README.md`）。
  - 复用范围：`src/main/metadata/nativeOcrService.ts` 与 `src/main/metadata/popplerService.ts`
    的 OCR 调用方式（Poppler `pdftoppm -png -r <dpi>` 渲染页面 + 原生 Tesseract CLI）及默认参数
    （`--psm 3`、语言 `chi_sim+eng`、300 DPI）参考自该项目的做法，属调用思路参考，未复制上游源码。
  - 修改内容：页面调度、缓存、进度与 IPC 由 Cite Weave 主进程独立实现。

> 以上复用代码均已在本项目源文件头标注来源；上游项目各自的 LICENSE 全文可在其仓库获取，
> 本项目归档的原文副本见 `licenses/upstream/`。
> 发布对外源码时，应连同本清单及上游 LICENSE 副本一并提供（见 COMPLIANCE_AUDIT.md 整改项）。

## 4. 间接依赖许可证汇总

| 许可证 | 包数量 |
|---|---|
| MIT | 476 |
| ISC | 38 |
| Apache-2.0 | 29 |
| BSD-2-Clause | 12 |
| MPL-2.0 | 12 |
| BlueOak-1.0.0 | 11 |
| BSD-3-Clause | 11 |
| Python-2.0 | 1 |
| CC-BY-4.0 | 1 |
| WTFPL OR ISC | 1 |
| WTFPL | 1 |
| 0BSD | 1 |
| (MIT OR CC0-1.0) | 1 |
| (WTFPL OR MIT) | 1 |

## 5. 全部间接依赖清单（名称@版本 — 许可证）

- @babel/code-frame@7.29.20 — MIT
- @babel/compat-data@7.29.17 — MIT
- @babel/core@7.29.20 — MIT
- @babel/generator@7.29.20 — MIT
- @babel/helper-compilation-targets@7.29.17 — MIT
- @babel/helper-globals@7.29.17 — MIT
- @babel/helper-module-imports@7.29.17 — MIT
- @babel/helper-module-transforms@7.29.20 — MIT
- @babel/helper-plugin-utils@7.29.17 — MIT
- @babel/helper-string-parser@7.29.20 — MIT
- @babel/helper-validator-identifier@7.29.20 — MIT
- @babel/helper-validator-option@7.29.17 — MIT
- @babel/helpers@7.29.20 — MIT
- @babel/parser@7.29.20 — MIT
- @babel/plugin-transform-arrow-functions@7.29.17 — MIT
- @babel/template@7.29.17 — MIT
- @babel/traverse@7.29.20 — MIT
- @babel/types@7.29.20 — MIT
- @dual-bundle/import-meta-resolve@4.2.1 — MIT
- @electron-internal/extract-zip@1.0.11 — MIT
- @electron-toolkit/eslint-config-prettier@3.0.1 — MIT
- @electron-toolkit/eslint-config-ts@4.0.0 — MIT
- @electron-toolkit/preload@3.0.2 — MIT
- @electron-toolkit/tsconfig@2.0.0 — MIT
- @electron-toolkit/utils@4.0.0 — MIT
- @electron/asar@3.4.1 — MIT
- @electron/fuses@1.8.0 — MIT
- @electron/get@5.1.1 — MIT
- @electron/get@3.1.0 — MIT
- @electron/notarize@2.5.0 — MIT
- @electron/osx-sign@1.3.3 — BSD-2-Clause
- @electron/rebuild@4.2.1 — MIT
- @electron/universal@2.0.3 — MIT
- @electron/windows-sign@1.2.2 — BSD-2-Clause
- @emnapi/core@2.0.0-beta.2 — MIT
- @emnapi/runtime@2.0.0-beta.2 — MIT
- @emnapi/wasi-threads@2.2.0 — MIT
- @eslint-community/eslint-utils@4.10.1 — MIT
- @eslint-community/regexpp@4.12.4 — MIT
- @eslint/config-array@0.21.2 — Apache-2.0
- @eslint/config-helpers@0.4.2 — Apache-2.0
- @eslint/core@0.17.0 — Apache-2.0
- @eslint/eslintrc@3.3.7 — MIT
- @eslint/js@10.0.1 — MIT
- @eslint/js@9.39.5 — MIT
- @eslint/object-schema@2.1.7 — Apache-2.0
- @eslint/plugin-kit@0.4.1 — Apache-2.0
- @humanfs/core@0.19.2 — Apache-2.0
- @humanfs/node@0.16.8 — Apache-2.0
- @humanfs/types@0.15.0 — Apache-2.0
- @humanwhocodes/module-importer@1.0.1 — Apache-2.0
- @humanwhocodes/retry@0.4.3 — Apache-2.0
- @isaacs/fs-minipass@4.0.1 — ISC
- @isaacs/nonrecursive-glob-match@1.1.0 — BlueOak-1.0.0
- @jridgewell/gen-mapping@0.3.13 — MIT
- @jridgewell/remapping@2.3.5 — MIT
- @jridgewell/resolve-uri@3.1.3 — MIT
- @jridgewell/sourcemap-codec@1.6.0 — MIT
- @jridgewell/trace-mapping@0.3.31 — MIT
- @malept/cross-spawn-promise@2.0.0 — Apache-2.0
- @malept/flatpak-bundler@0.4.0 — MIT
- @napi-rs/canvas@1.2.1 — MIT
- @napi-rs/canvas-android-arm64@1.2.1 — MIT
- @napi-rs/canvas-darwin-arm64@1.2.1 — MIT
- @napi-rs/canvas-darwin-x64@1.2.1 — MIT
- @napi-rs/canvas-linux-arm-gnueabihf@1.2.1 — MIT
- @napi-rs/canvas-linux-arm64-gnu@1.2.1 — MIT
- @napi-rs/canvas-linux-arm64-musl@1.2.1 — MIT
- @napi-rs/canvas-linux-riscv64-gnu@1.2.1 — MIT
- @napi-rs/canvas-linux-x64-gnu@1.2.1 — MIT
- @napi-rs/canvas-linux-x64-musl@1.2.1 — MIT
- @napi-rs/canvas-win32-arm64-msvc@1.2.1 — MIT
- @napi-rs/canvas-win32-x64-msvc@1.2.1 — MIT
- @napi-rs/wasm-runtime@1.2.6 — MIT
- @noble/hashes@1.8.2 — MIT
- @noble/hashes@1.8.0 — MIT
- @oxc-project/types@0.156.0 — MIT
- @oxc-project/types@0.163.0 — MIT
- @peculiar/asn1-schema@2.11.1 — MIT
- @peculiar/json-schema@1.1.12 — MIT
- @peculiar/utils@2.0.3 — MIT
- @peculiar/webcrypto@1.7.2 — MIT
- @pkgr/core@0.3.6 — MIT
- @rolldown/binding-android-arm-eabi@1.2.19 — MIT
- @rolldown/binding-android-arm-eabi@1.5.1 — MIT
- @rolldown/binding-android-arm64@1.2.19 — MIT
- @rolldown/binding-android-arm64@1.5.1 — MIT
- @rolldown/binding-darwin-arm64@1.2.19 — MIT
- @rolldown/binding-darwin-arm64@1.5.1 — MIT
- @rolldown/binding-darwin-x64@1.2.19 — MIT
- @rolldown/binding-darwin-x64@1.5.1 — MIT
- @rolldown/binding-freebsd-x64@1.2.19 — MIT
- @rolldown/binding-freebsd-x64@1.5.1 — MIT
- @rolldown/binding-linux-arm-gnueabihf@1.2.19 — MIT
- @rolldown/binding-linux-arm-gnueabihf@1.5.1 — MIT
- @rolldown/binding-linux-arm64-gnu@1.2.19 — MIT
- @rolldown/binding-linux-arm64-gnu@1.5.1 — MIT
- @rolldown/binding-linux-arm64-musl@1.2.19 — MIT
- @rolldown/binding-linux-arm64-musl@1.5.1 — MIT
- @rolldown/binding-linux-ppc64-gnu@1.2.19 — MIT
- @rolldown/binding-linux-ppc64-gnu@1.5.1 — MIT
- @rolldown/binding-linux-s390x-gnu@1.2.19 — MIT
- @rolldown/binding-linux-s390x-gnu@1.5.1 — MIT
- @rolldown/binding-linux-x64-gnu@1.2.19 — MIT
- @rolldown/binding-linux-x64-gnu@1.5.1 — MIT
- @rolldown/binding-linux-x64-musl@1.2.19 — MIT
- @rolldown/binding-linux-x64-musl@1.5.1 — MIT
- @rolldown/binding-openharmony-arm64@1.2.19 — MIT
- @rolldown/binding-openharmony-arm64@1.5.1 — MIT
- @rolldown/binding-wasm32-wasi@1.2.19 — MIT
- @rolldown/binding-wasm32-wasi@1.5.1 — MIT
- @rolldown/binding-win32-arm64-msvc@1.2.19 — MIT
- @rolldown/binding-win32-arm64-msvc@1.5.1 — MIT
- @rolldown/binding-win32-x64-msvc@1.2.19 — MIT
- @rolldown/binding-win32-x64-msvc@1.5.1 — MIT
- @rolldown/pluginutils@1.1.2 — MIT
- @sindresorhus/is@4.6.0 — MIT
- @szmarczak/http-timer@4.0.6 — MIT
- @tybys/wasm-util@0.10.5 — MIT
- @types/cacheable-request@6.0.3 — MIT
- @types/debug@4.1.13 — MIT
- @types/estree@1.0.11 — MIT
- @types/fs-extra@9.0.13 — MIT
- @types/http-cache-semantics@4.2.0 — MIT
- @types/json-schema@7.0.15 — MIT
- @types/keyv@3.1.4 — MIT
- @types/ms@2.1.0 — MIT
- @types/node@24.19.5 — MIT
- @types/react@19.3.4 — MIT
- @types/react-dom@19.3.0 — MIT
- @types/responselike@1.0.3 — MIT
- @typescript-eslint/eslint-plugin@8.76.0 — MIT
- @typescript-eslint/parser@8.76.0 — MIT
- @typescript-eslint/project-service@8.76.0 — MIT
- @typescript-eslint/scope-manager@8.76.0 — MIT
- @typescript-eslint/tsconfig-utils@8.76.0 — MIT
- @typescript-eslint/type-utils@8.76.0 — MIT
- @typescript-eslint/types@8.76.0 — MIT
- @typescript-eslint/typescript-estree@8.76.0 — MIT
- @typescript-eslint/utils@8.76.0 — MIT
- @typescript-eslint/visitor-keys@8.76.0 — MIT
- @vitejs/plugin-react@6.3.1 — MIT
- @xmldom/xmldom@0.8.15 — MIT
- abbrev@4.0.0 — ISC
- acorn@8.19.2 — MIT
- acorn-jsx@5.3.2 — MIT
- agent-base@7.1.4 — MIT
- ajv@6.15.0 — MIT
- ajv@8.20.0 — MIT
- ansi-regex@5.0.1 — MIT
- ansi-styles@4.3.0 — MIT
- app-builder-lib@26.18.0 — MIT
- argparse@2.0.1 — Python-2.0
- array-buffer-byte-length@1.0.2 — MIT
- array-includes@3.2.1 — MIT
- array.prototype.findlast@1.2.5 — MIT
- array.prototype.flat@1.3.3 — MIT
- array.prototype.flatmap@1.3.3 — MIT
- array.prototype.tosorted@1.1.4 — MIT
- arraybuffer.prototype.slice@1.0.4 — MIT
- asn1js@3.1.0 — BSD-3-Clause
- async@3.2.6 — MIT
- async-exit-hook@2.0.1 — MIT
- async-function@1.0.0 — MIT
- asynckit@0.4.0 — MIT
- at-least-node@1.0.0 — ISC
- available-typed-arrays@1.0.7 — MIT
- aws4@1.13.2 — MIT
- balanced-match@1.0.2 — MIT
- balanced-match@4.0.4 — MIT
- base64-js@1.5.1 — MIT
- baseline-browser-mapping@2.11.44 — Apache-2.0
- bluebird@3.7.2 — MIT
- bmp-js@0.1.0 — MIT
- boolean@3.2.0 — MIT
- brace-expansion@1.1.22 — MIT
- brace-expansion@2.1.8 — MIT
- brace-expansion@5.1.6 — MIT
- browserslist@4.29.6 — MIT
- buffer-from@1.1.2 — MIT
- builder-util@26.16.0 — MIT
- builder-util-runtime@9.7.0 — MIT
- bytestreamjs@2.0.1 — BSD-3-Clause
- cac@7.1.1 — MIT
- cacheable-lookup@5.0.4 — MIT
- cacheable-request@7.0.4 — MIT
- call-bind@1.0.9 — MIT
- call-bind-apply-helpers@1.0.2 — MIT
- call-bound@1.0.4 — MIT
- callsites@3.1.0 — MIT
- caniuse-lite@1.0.30001835 — CC-BY-4.0
- chalk@4.1.2 — MIT
- chownr@3.0.0 — BlueOak-1.0.0
- chromium-pickle-js@0.2.0 — MIT
- ci-info@4.3.1 — MIT
- ci-info@4.5.0 — MIT
- cliui@8.0.1 — ISC
- clone-response@1.0.3 — MIT
- color-convert@2.0.1 — MIT
- color-name@1.1.4 — MIT
- combined-stream@1.0.8 — MIT
- commander@5.1.0 — MIT
- commander@9.5.0 — MIT
- compare-version@0.1.2 — MIT
- concat-map@0.0.1 — MIT
- convert-source-map@2.0.0 — MIT
- core-util-is@1.0.3 — MIT
- cross-dirname@0.1.0 — MIT
- cross-spawn@7.1.2 — MIT
- csstype@3.2.4 — MIT
- data-view-buffer@1.0.2 — MIT
- data-view-byte-length@1.0.2 — MIT
- data-view-byte-offset@1.0.1 — MIT
- debug@4.4.3 — MIT
- decompress-response@6.0.0 — MIT
- deep-is@0.1.4 — MIT
- defer-to-connect@2.0.1 — MIT
- define-data-property@1.1.4 — MIT
- define-properties@1.2.1 — MIT
- delayed-stream@1.0.0 — MIT
- detect-libc@2.1.2 — Apache-2.0
- detect-node@2.1.0 — MIT
- dir-compare@4.2.0 — MIT
- dmg-builder@26.18.0 — MIT
- doctrine@2.1.0 — Apache-2.0
- dotenv@16.6.1 — BSD-2-Clause
- dotenv-expand@11.0.7 — BSD-2-Clause
- dunder-proto@1.0.1 — MIT
- duplexer2@0.1.4 — BSD-3-Clause
- ejs@3.1.10 — Apache-2.0
- electron@44.13.2 — MIT
- electron-builder@26.18.0 — MIT
- electron-builder-squirrel-windows@26.18.0 — MIT
- electron-publish@26.18.0 — MIT
- electron-to-chromium@1.5.511 — ISC
- electron-vite@6.0.0 — MIT
- electron-winstaller@5.4.0 — MIT
- emoji-regex@8.0.0 — MIT
- end-of-stream@1.4.5 — MIT
- env-paths@2.2.1 — MIT
- env-paths@3.0.0 — MIT
- err-code@2.0.3 — MIT
- es-abstract@1.24.2 — MIT
- es-abstract-get@1.0.0 — MIT
- es-define-property@1.0.1 — MIT
- es-errors@1.3.0 — MIT
- es-iterator-helpers@1.4.0 — MIT
- es-object-atoms@1.1.2 — MIT
- es-set-tostringtag@2.1.0 — MIT
- es-shim-unscopables@1.1.0 — MIT
- es-to-primitive@1.3.4 — MIT
- es6-error@4.1.1 — MIT
- escalade@3.2.0 — MIT
- escape-string-regexp@4.0.0 — MIT
- eslint@9.39.5 — MIT
- eslint-config-prettier@10.2.0 — MIT
- eslint-plugin-prettier@5.5.7 — MIT
- eslint-plugin-react@7.37.5 — MIT
- eslint-plugin-react-hooks@7.1.1 — MIT
- eslint-plugin-react-refresh@0.5.8 — MIT
- eslint-scope@8.4.0 — BSD-2-Clause
- eslint-visitor-keys@3.4.3 — Apache-2.0
- eslint-visitor-keys@5.0.1 — Apache-2.0
- eslint-visitor-keys@4.2.1 — Apache-2.0
- espree@10.4.0 — BSD-2-Clause
- esquery@1.7.0 — BSD-3-Clause
- esrecurse@4.3.0 — BSD-2-Clause
- estraverse@5.3.0 — BSD-2-Clause
- esutils@2.0.3 — BSD-2-Clause
- exponential-backoff@3.1.3 — Apache-2.0
- fast-deep-equal@3.1.3 — MIT
- fast-diff@1.3.0 — Apache-2.0
- fast-json-stable-stringify@2.1.0 — MIT
- fast-levenshtein@2.0.6 — MIT
- fast-uri@3.1.9 — BSD-3-Clause
- fdir@6.5.0 — MIT
- file-entry-cache@8.0.0 — MIT
- filelist@1.0.6 — Apache-2.0
- find-up@5.0.0 — MIT
- flat-cache@4.0.1 — MIT
- flatted@3.6.1 — ISC
- for-each@0.3.5 — MIT
- form-data@4.0.7 — MIT
- fs-extra@9.1.0 — MIT
- fs-extra@11.4.1 — MIT
- fs-extra@8.1.0 — MIT
- fs-extra@7.0.1 — MIT
- fs-extra@10.1.0 — MIT
- fs-extra@11.3.1 — MIT
- fs.realpath@1.0.0 — ISC
- fsevents@2.3.3 — MIT
- function-bind@1.1.2 — MIT
- function.prototype.name@1.2.0 — MIT
- functions-have-names@1.2.3 — MIT
- generator-function@2.0.1 — MIT
- gensync@1.0.0-beta.2 — MIT
- get-caller-file@2.0.5 — ISC
- get-intrinsic@1.3.0 — MIT
- get-proto@1.0.1 — MIT
- get-stream@5.2.0 — MIT
- get-symbol-description@1.1.0 — MIT
- glob@7.2.3 — ISC
- glob-parent@6.0.2 — ISC
- global-agent@3.0.0 — BSD-3-Clause
- globals@14.0.0 — MIT
- globals@17.15.0 — MIT
- globalthis@1.0.4 — MIT
- gopd@1.2.0 — MIT
- got@11.8.6 — MIT
- graceful-fs@4.2.12 — BlueOak-1.0.0
- has-bigints@1.1.0 — MIT
- has-flag@4.0.0 — MIT
- has-property-descriptors@1.0.2 — MIT
- has-proto@1.2.0 — MIT
- has-symbols@1.1.0 — MIT
- has-tostringtag@1.0.2 — MIT
- hasown@2.0.4 — MIT
- hermes-estree@0.25.1 — MIT
- hermes-parser@0.25.1 — MIT
- hosted-git-info@4.1.0 — ISC
- http-cache-semantics@4.3.0 — BSD-2-Clause
- http-proxy-agent@7.0.2 — MIT
- http2-wrapper@1.0.3 — MIT
- https-proxy-agent@7.0.6 — MIT
- idb-keyval@6.3.0 — Apache-2.0
- ignore@7.0.18 — MIT
- ignore@5.3.2 — MIT
- import-fresh@3.3.1 — MIT
- imurmurhash@0.1.4 — MIT
- inflight@1.0.6 — ISC
- inherits@2.0.4 — ISC
- internal-slot@1.1.0 — MIT
- is-array-buffer@3.0.5 — MIT
- is-async-function@2.1.1 — MIT
- is-bigint@1.1.0 — MIT
- is-boolean-object@1.2.2 — MIT
- is-callable@1.2.7 — MIT
- is-core-module@2.19.0 — MIT
- is-data-view@1.0.3 — MIT
- is-date-object@1.1.0 — MIT
- is-document.all@1.0.0 — MIT
- is-extglob@2.1.1 — MIT
- is-finalizationregistry@1.1.1 — MIT
- is-fullwidth-code-point@3.0.0 — MIT
- is-generator-function@1.1.2 — MIT
- is-glob@4.0.3 — MIT
- is-map@2.0.3 — MIT
- is-negative-zero@2.0.3 — MIT
- is-number-object@1.1.1 — MIT
- is-regex@1.2.1 — MIT
- is-set@2.0.3 — MIT
- is-shared-array-buffer@1.0.4 — MIT
- is-string@1.1.1 — MIT
- is-symbol@1.1.1 — MIT
- is-typed-array@1.1.15 — MIT
- is-url@1.2.4 — MIT
- is-weakmap@2.0.2 — MIT
- is-weakref@1.1.1 — MIT
- is-weakset@2.0.4 — MIT
- isarray@2.0.5 — MIT
- isarray@1.0.0 — MIT
- isbinaryfile@4.0.10 — MIT
- isbinaryfile@5.0.7 — MIT
- isexe@2.0.0 — ISC
- isexe@3.1.5 — BlueOak-1.0.0
- isexe@4.0.0 — BlueOak-1.0.0
- iterator.prototype@1.1.5 — MIT
- jake@10.9.4 — Apache-2.0
- jiti@2.7.0 — MIT
- js-tokens@4.0.0 — MIT
- js-yaml@4.3.3 — MIT
- jsesc@3.1.0 — MIT
- json-buffer@3.0.1 — MIT
- json-schema-traverse@0.4.1 — MIT
- json-schema-traverse@1.0.0 — MIT
- json-stable-stringify-without-jsonify@1.0.1 — MIT
- json-stringify-safe@5.0.1 — ISC
- json5@2.2.3 — MIT
- jsonfile@4.0.0 — MIT
- jsonfile@6.2.1 — MIT
- jsx-ast-utils@3.3.5 — MIT
- keyv@4.5.4 — MIT
- lazy-val@1.0.5 — MIT
- levn@0.4.1 — MIT
- lightningcss@1.33.0 — MPL-2.0
- lightningcss-android-arm64@1.33.0 — MPL-2.0
- lightningcss-darwin-arm64@1.33.0 — MPL-2.0
- lightningcss-darwin-x64@1.33.0 — MPL-2.0
- lightningcss-freebsd-x64@1.33.0 — MPL-2.0
- lightningcss-linux-arm-gnueabihf@1.33.0 — MPL-2.0
- lightningcss-linux-arm64-gnu@1.33.0 — MPL-2.0
- lightningcss-linux-arm64-musl@1.33.0 — MPL-2.0
- lightningcss-linux-x64-gnu@1.33.0 — MPL-2.0
- lightningcss-linux-x64-musl@1.33.0 — MPL-2.0
- lightningcss-win32-arm64-msvc@1.33.0 — MPL-2.0
- lightningcss-win32-x64-msvc@1.33.0 — MPL-2.0
- locate-path@6.0.0 — MIT
- lodash@4.18.1 — MIT
- lodash.merge@4.6.2 — MIT
- loose-envify@1.4.0 — MIT
- lowercase-keys@2.0.0 — MIT
- lru-cache@6.0.0 — ISC
- lru-cache@5.1.1 — ISC
- magic-string@1.5.1 — MIT
- matcher@3.0.0 — MIT
- math-intrinsics@1.1.0 — MIT
- mime@2.6.0 — MIT
- mime-db@1.52.0 — MIT
- mime-types@2.1.35 — MIT
- mimic-response@3.1.0 — MIT
- mimic-response@1.0.1 — MIT
- minimatch@3.1.5 — ISC
- minimatch@9.0.9 — ISC
- minimatch@11.0.13 — BlueOak-1.0.0
- minimatch@5.1.9 — ISC
- minimatch@10.2.6 — BlueOak-1.0.0
- minimist@1.2.8 — MIT
- minipass@7.1.3 — BlueOak-1.0.0
- minizlib@3.1.0 — MIT
- mkdirp@0.5.6 — MIT
- ms@2.1.3 — MIT
- nanoid@3.3.20 — MIT
- napi-windows-process-start-time@0.1.0 — MIT
- natural-compare@1.4.0 — MIT
- node-abi@4.43.0 — MIT
- node-api-version@0.2.1 — MIT
- node-exports-info@1.6.2 — MIT
- node-fetch@2.7.0 — MIT
- node-gyp@12.4.0 — MIT
- node-int64@0.4.0 — MIT
- node-releases@2.0.69 — MIT
- nopt@9.0.0 — ISC
- normalize-url@6.1.0 — MIT
- object-assign@4.1.1 — MIT
- object-inspect@1.14.0 — MIT
- object-keys@1.1.1 — MIT
- object.assign@4.1.7 — MIT
- object.entries@1.1.9 — MIT
- object.fromentries@2.0.8 — MIT
- object.values@1.2.1 — MIT
- once@1.4.0 — ISC
- opencollective-postinstall@2.0.3 — MIT
- optionator@0.9.4 — MIT
- own-keys@1.0.2 — MIT
- p-cancelable@2.1.1 — MIT
- p-limit@3.1.0 — MIT
- p-locate@5.0.0 — MIT
- parent-module@1.0.1 — MIT
- path-exists@4.0.0 — MIT
- path-is-absolute@1.0.1 — MIT
- path-key@3.1.1 — MIT
- path-parse@1.0.7 — MIT
- pdfjs-dist@6.5.438 — Apache-2.0
- pe-library@0.4.1 — MIT
- picocolors@1.1.1 — ISC
- picomatch@4.0.7 — MIT
- pkijs@3.4.3 — BSD-3-Clause
- plist@3.1.0 — MIT
- possible-typed-array-names@1.1.0 — MIT
- postcss@8.5.35 — MIT
- postject@1.0.0-alpha.6 — MIT
- prelude-ls@1.2.1 — MIT
- prettier@3.10.3 — MIT
- prettier-linter-helpers@1.0.1 — MIT
- proc-log@6.1.0 — ISC
- process-nextick-args@2.0.1 — MIT
- progress@2.0.3 — MIT
- promise-retry@2.0.1 — MIT
- prop-types@15.8.1 — MIT
- proper-lockfile@4.1.2 — MIT
- pump@3.0.4 — MIT
- punycode@2.3.1 — MIT
- pvtsutils@1.3.6 — MIT
- pvutils@1.2.0 — MIT
- quick-lru@5.1.1 — MIT
- react@19.3.1 — MIT
- react-dom@19.3.1 — MIT
- react-is@16.13.1 — MIT
- read-binary-file-arch@1.0.6 — MIT
- readable-stream@2.3.8 — MIT
- reflect.getprototypeof@1.0.10 — MIT
- regenerator-runtime@0.13.11 — MIT
- regexp.prototype.flags@1.5.4 — MIT
- require-directory@2.1.1 — MIT
- require-from-string@2.0.2 — MIT
- resedit@1.7.2 — MIT
- resolve@2.0.0-next.7 — MIT
- resolve-alpn@1.2.1 — MIT
- resolve-from@4.0.0 — MIT
- responselike@2.0.1 — MIT
- retry@0.12.0 — MIT
- rimraf@2.6.3 — ISC
- roarr@2.15.4 — BSD-3-Clause
- rolldown@1.2.19 — MIT
- rolldown@1.5.1 — MIT
- safe-array-concat@1.1.4 — MIT
- safe-buffer@5.1.2 — MIT
- safe-push-apply@1.0.0 — MIT
- safe-regex-test@1.1.0 — MIT
- sanitize-filename@1.6.5 — WTFPL OR ISC
- sax@1.8.1 — BlueOak-1.0.0
- scheduler@0.28.0 — MIT
- semver@6.3.2 — ISC
- semver@7.7.4 — ISC
- semver@7.8.6 — ISC
- semver@5.7.3 — ISC
- semver-compare@1.0.0 — MIT
- serialize-error@7.0.1 — MIT
- set-function-length@1.2.2 — MIT
- set-function-name@2.0.2 — MIT
- set-proto@1.0.0 — MIT
- shebang-command@2.0.0 — MIT
- shebang-regex@3.0.0 — MIT
- side-channel@1.1.1 — MIT
- side-channel-list@1.0.1 — MIT
- side-channel-map@1.0.1 — MIT
- side-channel-weakmap@1.0.2 — MIT
- signal-exit@3.0.7 — ISC
- simple-update-notifier@2.0.0 — MIT
- source-map@0.6.1 — BSD-3-Clause
- source-map-js@1.3.0 — BSD-3-Clause
- source-map-support@0.5.21 — MIT
- sprintf-js@1.1.3 — BSD-3-Clause
- stat-mode@1.0.0 — MIT
- stop-iteration-iterator@1.1.0 — MIT
- string_decoder@1.1.1 — MIT
- string-width@4.2.3 — MIT
- string.prototype.matchall@4.1.0 — MIT
- string.prototype.repeat@1.0.0 — MIT
- string.prototype.trim@1.2.11 — MIT
- string.prototype.trimend@1.0.10 — MIT
- string.prototype.trimstart@1.0.8 — MIT
- strip-ansi@6.0.1 — MIT
- strip-json-comments@3.1.1 — MIT
- sumchecker@3.0.1 — Apache-2.0
- supports-color@7.2.0 — MIT
- supports-preserve-symlinks-flag@1.0.0 — MIT
- synckit@0.12.3 — MIT
- tar@7.5.24 — BlueOak-1.0.0
- temp@0.9.4 — MIT
- temp-file@3.4.0 — MIT
- tesseract.js@6.0.1 — Apache-2.0
- tesseract.js-core@6.1.2 — Apache-2.0
- tiny-async-pool@1.3.0 — MIT
- tinyglobby@0.2.17 — MIT
- tmp@0.2.7 — MIT
- tmp-promise@3.0.3 — MIT
- tr46@0.0.3 — MIT
- truncate-utf8-bytes@1.0.2 — WTFPL
- ts-api-utils@2.5.0 — MIT
- tslib@2.9.1 — 0BSD
- type-check@0.4.0 — MIT
- type-fest@0.13.1 — (MIT OR CC0-1.0)
- typed-array-buffer@1.0.3 — MIT
- typed-array-byte-length@1.0.3 — MIT
- typed-array-byte-offset@1.0.5 — MIT
- typed-array-length@1.0.8 — MIT
- typescript@5.9.3 — Apache-2.0
- typescript-eslint@8.76.0 — MIT
- unbox-primitive@1.1.0 — MIT
- undici@6.29.2 — MIT
- undici@7.30.5 — MIT
- undici-types@7.24.6 — MIT
- universalify@0.1.2 — MIT
- universalify@2.0.1 — MIT
- unzipper@0.12.5 — MIT
- update-browserslist-db@1.4.0 — MIT
- uri-js@4.4.1 — BSD-2-Clause
- utf8-byte-length@1.0.5 — (WTFPL OR MIT)
- util-deprecate@1.0.2 — MIT
- vite@8.4.4 — MIT
- wasm-feature-detect@1.10.1 — Apache-2.0
- webcrypto-core@1.9.2 — MIT
- webidl-conversions@3.0.1 — BSD-2-Clause
- whatwg-url@5.0.0 — MIT
- which@2.0.2 — ISC
- which@6.0.1 — ISC
- which@5.0.0 — ISC
- which-boxed-primitive@1.1.1 — MIT
- which-builtin-type@1.2.1 — MIT
- which-collection@1.0.2 — MIT
- which-typed-array@1.1.24 — MIT
- word-wrap@1.2.5 — MIT
- wrap-ansi@7.0.0 — MIT
- wrappy@1.0.2 — ISC
- xmlbuilder@15.1.1 — MIT
- y18n@5.0.8 — ISC
- yallist@4.0.0 — ISC
- yallist@5.0.0 — BlueOak-1.0.0
- yallist@3.1.1 — ISC
- yargs@17.7.3 — MIT
- yargs-parser@21.1.1 — ISC
- yocto-queue@0.1.0 — MIT
- zlibjs@0.3.1 — MIT
- zod@4.6.7 — MIT
- zod-validation-error@4.0.2 — MIT

> 说明：上表由 `package-lock.json` 的 npm 依赖树汇总，**包含仅构建期使用、不会随应用分发的
> 开发工具**（electron-builder、eslint、prettier、typescript、vite 等），并非最终安装包的精确清单。
> 其中绝大多数为宽松许可证，但 MPL-2.0 / CC-BY-4.0 等有声明保留要求；实际随包分发内容见第 1、7 节。
> 许可证兼容性不能仅靠“宽松/宽松”判断：例如 `citeproc` 的 CPAL-1.0 OR AGPL-1.0 与本项目
> AGPL-3.0-or-later 的组合仍需专业确认（见第 6.1 节与 COMPLIANCE_AUDIT.md 风险 R4）。
> 第三方组件版权声明归各自作者所有；发布包应附带实际分发组件的许可证/版权文本。

## 6. 引用工作台的第三方组件与样式资源

### 6.1 citeproc-js（npm 包 `citeproc`）
- 项目：https://github.com/Juris-M/citeproc-js
- 许可证：CPAL-1.0 OR AGPL-1.0（双许可，Zotero 亦使用同一处理器）
- 用途：按 CSL 1.0.2 规范渲染引文与参考文献表（`src/main/citation/cslEngine.ts`）
- 说明：与 Zotero 保持一致，采用同一 citeproc-js 处理器，避免同一文献在不同软件里排版不一致。

### 6.2 CSL 样式与语言包
- 样式库：Zotero 官方样式仓库（citation-style-language/styles），经 `https://www.zotero.org/styles/<id>` 获取
- 语言包：CSL 官方语言包（citation-style-language/locales）
- 许可证：Creative Commons Attribution-ShareAlike 3.0 Unported（CC BY-SA 3.0）
- 说明：样式文件在用户本地安装（`userData/citation/styles`），Cite Weave 只做下载与本地保存，
  不修改样式内容，也不重新分发样式包本身；用户可在「引用 → 样式库」中安装任意官方样式。

### 6.3 Word / WPS 文档联用
- 实现方式：Windows COM 自动化（PowerShell 脚本 `resources/word/citeweave-bridge.ps1`）
- 宏模块：`resources/word/CiteWeave.bas`（本项目原创，AGPL-3.0-or-later）
- 说明：未引入任何第三方 Word / WPS 插件代码，也未捆绑 Zotero 的 Word 插件二进制文件。

## 7. 随安装包分发的本地运行时（Windows x64）

> 本节覆盖 `resources/` 与安装包内实际分发的可执行文件/代码。除特别说明外，各上游完整许可证文本
> 应随发布包一并提供；GPL/AGPL 组件的对应源代码获取方式见第 10 节。

### 7.1 内置 PDF2ZH 运行时（`resources/pdf2zh-runtime/`，Python 3.12.10）

- 组成：便携式 Python 3.12.10（PSF-2.0，许可证全文见 `python/LICENSE.txt`）+ 133 个 Python 发行包，
  逐包名称/版本/许可证见 `licenses/runtime-python-packages.csv`。
- 关键 copyleft / 重点组件：

| 组件 | 版本 | 许可证 | 位置/说明 |
|---|---|---|---|
| pdf2zh-next | 2.10.2 | AGPL-3.0 | 全文翻译流水线（`Lib/site-packages/pdf2zh_next`）；许可文件在 dist-info/licenses |
| BabelDOC | 0.7.1 | AGPL-3.0 | 版面分析与文档处理（`Lib/site-packages/babeldoc`）；许可文件在 dist-info/licenses |
| PyMuPDF | 1.28.2 | AGPL-3.0 或 Artifex 商业许可（本项目按 AGPL 使用） | PDF 解析/渲染；`pymupdf-*.dist-info/COPYING` 随包 |
| Levenshtein | 0.28.0 | GPL-2.0-or-later | 依赖 `rapidfuzz`；GPL 兼容性需保留声明并注意源码义务 |
| certifi | 2026.11.20 | MPL-2.0 | 证书包；未修改源码，保留声明与许可文件 |
| orjson / tqdm | — | MPL-2.0（与 Apache/MIT 组合） | 保留声明与许可文件 |
| onnxruntime | 1.32.0 | MIT | OCR/版面模型推理；发行包未自带 LICENSE 文件（需补齐） |
| peewee | 4.5.3 | MIT（上游声明） | 元数据未填 License 字段，需在汇总中人工补录 |
| 其他 | — | MIT / BSD / Apache-2.0 / PSF-2.0 等 | 含 aiohttp、pandas、numpy、opencv-python-headless、gradio、pydantic、httpx 等 |

- 运行时不包含 BabelDOC 下载的字体（原约 254MB）、版面模型（`doclayout_yolo_docstructbench_imgsz1024.onnx`，约 75MB）
  与 cmap（约 8MB）；仅保留约 3.6MB 的 tiktoken 缓存（`cache/babeldoc/tiktoken`），供离线编码使用。
- 许可文件情况：133 个发行包中 128 个在 `*.dist-info/licenses` 或包目录内自带许可文件；
  `onnxruntime`、`ffmpy`、`gradio_client`、`tencentcloud-sdk-python-common`、`tencentcloud-sdk-python-tmt`
  的 dist-info 中未发现 LICENSE 文件，发布前需补入对应许可证文本。
- 说明：Python 运行时由第三方包组合而成，不是 Cite Weave 原创代码；Cite Weave 仅提供启动包装脚本
  `run_pdf2zh.py`（本项目 AGPL-3.0-or-later）与翻译桥接脚本 `pdf2zh_google_translator.py`、
  `pdf2zh_mymemory_translator.py`。

### 7.2 Tesseract OCR 运行时（`resources/tesseract/`）

- 版本：Tesseract 5.4.0.20240606（`tesseract.exe` 输出），Leptonica 1.84.1。
- 主要许可证：
  - Tesseract：Apache-2.0（Copyright Google LLC / tesseract-ocr contributors）
  - Leptonica：BSD-2-Clause（Copyright Dan Bloomberg）
  - tessdata 语言数据 `tessdata/chi_sim.traineddata`、`tessdata/eng.traineddata`：来自 Tesseract 官方
    tessdata（Apache-2.0，需按上游 README 核对具体模型版本）
  - 随附第三方 DLL（ICU 75：Unicode License；OpenSSL libcrypto-3-x64：Apache-2.0；libpng/libjpeg-turbo/
    libtiff/zlib/libwebp/openjpeg/zstd/lzma：各自 BSD/zlib 类许可；cairo/pango/glib/gobject/fontconfig/
    freetype/harfbuzz/fribidi：LGPL/MPL/FTL/MIT 等；libarchive：BSD-2-Clause 等）。完整清单需随发行包附带。
- 现状：`resources/tesseract/` 目录内**没有** `LICENSE`/`COPYING`/`NOTICE` 文件；`osd.traineddata` 不随包分发。

### 7.3 Poppler PDF 工具（`resources/poppler/`）

- 版本：`pdftotext version 26.09.0`（Poppler Developers，Copyright 2005-2026；Glyph & Cog, LLC）。
- 许可证：上游明确为 **GPL**（`gitlab.freedesktop.org/poppler/poppler` 的 `COPYING` 为 GPLv2 文本；
  具体 "or later" 以各源文件头为准）。Poppler 以独立可执行文件/动态库形式由主进程调用，属于独立程序
  的聚合分发，但其 GPL 义务独立适用：必须随包提供许可证文本，并按 GPL 要求提供对应源代码或有效书面要约。
- 随附 DLL：ICU 78（Unicode License）、OpenSSL libcrypto（Apache-2.0）、libjpeg/libpng/libtiff/lcms2/
  freetype/fontconfig/zlib 等（需逐项核对并附声明）。
- 现状：`resources/poppler/` 目录内同样**没有**任何许可证文本，也没有源码获取说明。

### 7.4 运行期下载、不随包再分发的资产

- BabelDOC 字体、版面模型、cmap：首次翻译时由 BabelDOC 从 GitHub / HuggingFace / ModelScope 上游下载到
  用户数据目录（`userData/pdf2zh-home`），不由 Cite Weave 安装包分发。字体多为 SIL OFL 等开放许可，
  版面模型来源为 `DocLayout-YOLO-DocStructBench-onnx`（上游许可需核对）；如需离线随包分发，应重新评估其许可证。
- 引文样式（CSL）与语言包：应用在用户本地按需从 Zotero 样式仓库 / CSL locales 下载（CC BY-SA 3.0），
  不随安装包分发、不修改样式内容；应用内应保留来源署名与许可说明（见第 6.2 节）。

## 8. 外部服务、数据接口与条款提示（不属于版权许可，但属于发布风险）

- **PubScholar**：`src/main/metadata/providers/chinese/pubScholarProvider.ts` 中硬编码了一个从 Jasminum
  移植的请求签名密钥（注释称“逆向分析得到”）。在源码公开/再分发前应移除硬编码密钥，改为官方公开接口或
  用户配置；否则存在接口条款与逆向规避风险（详见 COMPLIANCE_AUDIT.md 风险 R7）。
- **CNKI / NCPSSD / 亿高（Yiigle）**：通过公开网页检索/解析结果，可能受各站点服务条款约束；应用不绕过
  验证码（CNKI 采用用户手动验证会话）。对外分发或商业化/接受赞助前应复核各站点条款并保留下线开关。
- **easyScholar**：使用用户自备密钥调用开放接口，密钥仅存于主进程加密文件；数据仅本地缓存 30 天，
  不再分发；需遵守接口频率与使用条款。
- **Google Translate / MyMemory**：翻译桥接脚本调用公开/非官方网页接口，属尽力而为通道；大批量使用可能
  受配额或条款限制，应允许用户改用官方 API 或自有模型。
- **GitHub API / Issues**：社区插件目录原型使用 `csy540010-dotcom/cite-weave` 的 Issues 作为数据源，
  需遵守 GitHub 服务条款与 API 限流；正式社区将改为独立仓库与索引。

## 9. 商标与品牌声明

- Zotero 是 Corporation for Digital Scholarship 的商标/产品名；Zotero Reference、Jasminum、Zotero Style 等
  是其各自作者的项目名。Cite Weave 与这些项目及 Zotero 官方**没有隶属、合作或背书关系**，相关名称仅用于
  说明格式兼容、上游来源与致谢。
- EndNote、Microsoft Word、WPS Office、Windows、GitHub 等名称同样为其各自权利人的商标。
- 本项目图标与界面美术资源（`resources/icon.png`、`build/icon.*`、`src/renderer/src/assets/*`）应为原创或已获授权，
  未使用 Zotero 或其他第三方软件的官方图标；发布前建议保存设计源文件与授权记录备查。

## 10. 对应源代码与许可证获取

- Cite Weave 自身：AGPL-3.0-or-later，源码仓库（开发中）：
  `https://github.com/csy540010-dotcom/cite-weave`；对外发布的每个安装包应同步对应的源码 tag/归档，
  并提供构建与打包说明（见 COMPLIANCE_AUDIT.md 的发布前清单）。
- 复用的上游开源项目：按第 2、3 节各项目链接获取源码与 LICENSE；上游 LICENSE 原文副本已归档在
  `licenses/upstream/`（9 份 + `README.md`）；发布源码包时应一并附带。
- 随安装包分发的运行时许可文本：集中放在 `resources/licenses/`（索引 `README.md`、汇总声明
  `THIRD-PARTY-NOTICES.txt`、Python 许可汇总 `pdf2zh-runtime/COPIED-LICENSES.txt` 与缺许可包补录
  `pdf2zh-runtime/MISSING-PACKAGE-LICENSES.txt`、Tesseract/Leptonica 文本、Poppler `COPYING` 等）。
- 随包 GPL/AGPL 组件（Poppler、Levenshtein、pdf2zh-next、BabelDOC、PyMuPDF 等）：发布者应附带对应版本
  的许可证文本，并提供上游源码链接/书面要约；若对上游有修改，需同时提供修改后的源文件。
  逐组件版本、上游源码 URL、修改说明与 ≥3 年书面要约见 `resources/licenses/SOURCE-OFFER.md`。
- 联系方式（已落实，仓库公开后生效）：项目仓库公开 Issues `https://github.com/csy540010-dotcom/cite-weave/issues`（标题注明「GPL/AGPL 源码索取 + 版本号」）；每个 Release 同时附带对应 tag 的源码归档，可直接获取。收到源码索取请求时，
  应在合理期限内提供对应版本的完整源码与打包脚本。

---

> 本清单更新于 2026-12-27；如发现遗漏或引用有误，请以对应上游仓库的 LICENSE 原文为准并提 issue 更正。
