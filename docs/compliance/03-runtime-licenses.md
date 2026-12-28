# 03 第三方运行环境许可证整改台账（阶段 3，初步）

- **盘点日期**：2026-12-27
- **范围**：`resources/` 下随安装包分发的本地运行时（`pdf2zh-runtime/`、`poppler/`、`tesseract/`）、构建/运行期下载资产、npm 依赖（仅索引）、以及 `licenses/` 现有内容。
- **方法**：只读清点目录与 `*.dist-info/METADATA`、`LICENSE/COPYING/NOTICE` 文件；未运行任何二进制；未改动 `resources/`、`build/`、`dist/`。
- **配套**：`licenses/runtime-python-packages.csv`（133 个 Python 发行包，机器生成）、`THIRD_PARTY_LICENSES.md` 第 7 节（文字说明）、`COMPLIANCE_AUDIT.md` R2/R3/R12/R13。

## 1. 结论摘要

1. `licenses/` 目前**只有 1 个文件**：`licenses/runtime-python-packages.csv`（7,769 字节，133 行数据）。**没有**上游 LICENSE 原文副本、没有运行时 NOTICE、没有源码获取/书面要约。
2. **Python 运行时**（`resources/pdf2zh-runtime/python`，3.12.10）：133 个发行包中 **128 个**带许可文件；**5 个缺失**（`ffmpy` MIT、`gradio_client` Apache-2.0、`onnxruntime` MIT、`tencentcloud-sdk-python-common` Apache-2.0、`tencentcloud-sdk-python-tmt` Apache-2.0 —— 元数据均写明许可，仅缺文本）。另有 11 个包 `License` 字段为空（其中 10 个带许可文件；`peewee 4.5.3` 有许可文件但元数据无 License 字段，上游为 MIT）。
   - 重点 copyleft：`pdf2zh-next 2.10.2`（AGPL-3.0）、`BabelDOC 0.7.1`（AGPL-3.0）、`pymupdf 1.28.2`（AGPL-3.0 或 Artifex 商业、本项目按 AGPL）、`Levenshtein 0.28.0`（GPL-2.0-or-later）；MPL 若干（`certifi`、`orjson`、`tqdm`）；`marisa-trie` 为 MIT AND (BSD-2-Clause OR LGPL-2.1-or-later)（可选 BSD-2 路径）。
   - Python 本体 `python/LICENSE.txt`（PSF-2.0 等）存在。
3. **Tesseract 运行时**（`resources/tesseract/`：`tesseract.exe` + 51 个 DLL + `tessdata/`）：Tesseract 5.4.0.20240606（Apache-2.0）、Leptonica 1.84.1（BSD-2-Clause）及依赖 DLL（ICU 75、OpenSSL、glib/pango/cairo、libarchive、GCC 运行时等）。**目录内没有任何 LICENSE / COPYING / NOTICE 文件**（`tessdata/` 内也没有）。
4. **Poppler**（`resources/poppler/bin/`：12 个 exe + 131 个 DLL，`pdftotext version 26.09.0`）：**`bin/` 内没有任何许可文本**。
   - **更正**：`resources/poppler/share/poppler/` 下**存在** `COPYING`、`COPYING.gpl2`、`COPYING.adobe`、`README` —— 但它们是 **poppler-data 编码数据**的许可（cmap 为 Adobe 三条款类 BSD 许可；cidToUnicode/nameToUnicode/unicodeMap 为 Glyph & Cog GPLv2 **或** GPLv3；Makefile 为 MIT），**不是 Poppler 本体**的 GPL 文本，也不能替代 `bin/` 的许可义务。且 `COPYING` 提到的 `COPYING.gpl3` 在该目录**不存在**。
5. **字体 / 版面模型 / cmap / tiktoken 数据**：除 `resources/pdf2zh-runtime/cache/babeldoc/tiktoken/`（1 个 3.6MB 缓存）外不随包分发；由 BabelDOC 首次联网下载到用户目录。
6. **现状结论**：R2（随包许可文本不完整）与 R3（GPL/AGPL 源码提供机制缺失）**未关闭**；本轮产出目标目录结构与脚本/清单方案（第 5 节），供后续一次性补齐。

## 2. 随包分发组件清点

### 2.1 `resources/pdf2zh-runtime/python`（Python 3.12.10 便携版）

| 项目 | 值 | 证据 |
|---|---|---|
| 发行包总数 | 133 | `python/Lib/site-packages/*.dist-info` |
| 带许可文件（含 `licenses/` 子目录） | 128 | 本轮只读清点（`py-dist.json`，临时目录） |
| 缺许可文件 | 5 | 见下表 |
| Python 本体许可 | `python/LICENSE.txt`（PSF-2.0 及历史声明） | 文件存在，已抽查 |
| 追加脚本 | `run_pdf2zh.py`（本项目 AGPL-3.0-or-later）：对 `httpx` 客户端默认超时做运行时放宽后调用 `pdf2zh_next.main:cli` | 未修改上游文件，运行时 monkeypatch |
| 额外缓存 | `cache/babeldoc/tiktoken/fb374…`（3,613,922 字节） | 随包；tiktoken 为 MIT |
| 审计备注 | Python 运行时由 pip 包 + portable Python 组装；**无 `pip`/包来源清单的版本锁定文件**（仅有 `licenses/runtime-python-packages.csv`） | 建议补 `requirements-lock`（R9） |

**缺失许可文件的 5 个包**

| 包 | 版本 | 元数据许可 | 建议 |
|---|---|---|---|
| ffmpy | 1.0.0 | MIT | 从上游仓库补 LICENSE 文本 |
| gradio_client | 1.10.4 | Apache-2.0 | 补 Apache-2.0 全文 + NOTICE（如有） |
| onnxruntime | 1.32.0 | MIT | 补 MIT 全文（含 `ThirdPartyNotices.txt` 如有） |
| tencentcloud-sdk-python-common | 3.1.229 | Apache-2.0 | 补 Apache-2.0 全文 |
| tencentcloud-sdk-python-tmt | 3.1.129 | Apache-2.0 | 补 Apache-2.0 全文 |

**空 `License` 字段但带许可文件的 11 个包**（需在汇总表里人工校正，不得删除原 dist-info）：`colorama`、`freetype-py`、`gradio-i18n`、`groovy`、`Jinja2`、`langcodes`、`language_data`、`markdown-it-py`、`mdurl`、`peewee`、`safehttpx`（均 OSI BSD/MIT/Apache 类；`peewee 4.5.3` 无 classifier，上游 MIT）。

**重点 copyleft / 特殊许可包**（实测 `METADATA`）

| 包 | 版本 | 许可表达式 / 字段 | 许可文件 | 随包形式 | 义务要点 |
|---|---|---|---|---|---|
| pdf2zh-next | 2.10.2 | AGPL-3.0 | 有（dist-info/licenses） | Python 源码包 | 提供对应源码（上游 tag）；网络交互不改变义务；本项目 AGPL 兼容 |
| BabelDOC | 0.7.1 | AGPL-3.0 | 有 | Python 源码包 | 同上；运行时下载的字体/模型不随包 |
| pymupdf | 1.28.2 | Dual Licensed - GNU AFFERO GPL 3.0 or Artifex Commercial License | 有（`pymupdf-*.dist-info/COPYING`） | 二进制 + Python 包装 | 按 AGPL-3.0 使用：附 COPYING、提供对应源码；不得按商业条款分发 |
| Levenshtein | 0.28.0 | GPL-2.0-or-later | 有 | 二进制扩展 | 附 GPL 文本与源码链接；与 AGPLv3 组合建议法务确认（L-3） |
| marisa-trie | 1.4.2 | MIT AND (BSD-2-Clause OR LGPL-2.1-or-later) | 有 | 二进制扩展 | 可按 BSD-2 路径履行（保留声明）；说明选择 BSD-2 |
| certifi | 2026.11.20 | MPL-2.0 | 有 | 数据/源码 | 未修改则保留声明与许可文件 |
| orjson | 3.13.0 | MPL-2.0 AND (Apache-2.0 OR MIT) | 有 | 二进制扩展 | 保留声明/许可；如修改 MPL 文件需公开修改 |
| tqdm | 4.70.2 | MPL-2.0 AND MIT | 有 | 源码 | 保留声明/许可 |
| onnxruntime | 1.32.0 | MIT | **缺** | 二进制扩展 | 补许可文本 |

> 其余 120+ 包为 MIT / BSD / Apache-2.0 / PSF-2.0 / ISC 等宽松许可；逐包数据见 `licenses/runtime-python-packages.csv` 与本报告配套的只读清点结果。

### 2.2 `resources/tesseract/`（Tesseract 5.4.0.20240606 + Leptonica 1.84.1）

| 项 | 内容 |
|---|---|
| 可执行文件 | `tesseract.exe`（另含 `tessdata/configs/`、`tessdata/tessconfigs/`） |
| 语言数据 | `tessdata/chi_sim.traineddata`（2.5MB）、`tessdata/eng.traineddata`（4.1MB）；`osd.traineddata` 不随包 |
| 动态库 | 51 个 DLL：`libtesseract-5.dll`、`libleptonica-6.dll`、`libicu{dt,in,uc}75.dll`、`libcrypto-3-x64.dll`、`libarchive-13.dll`、`libcairo-2.dll`、`libpango*.dll`、`libglib-2.0-0.dll`、`libgio/gobject/gmodule`、`libharfbuzz-0.dll`、`libfreetype-6.dll`、`libfontconfig-1.dll`、`libfribidi-0.dll`、`libthai-0.dll`、`libgraphite2.dll`、`libpixman-1-0.dll`、`libpng16-16.dll`、`libjpeg-8.dll`、`libtiff-6.dll`、`libwebp*.dll`、`libopenjp2-7.dll`、`libjbig-0.dll`、`libzstd.dll`、`zlib1.dll`、`libbz2-1.dll`、`liblzma-5.dll`、`libbrotli*.dll`、`libdeflate.dll`、`libexpat-1.dll`、`libffi-8.dll`、`libiconv-2.dll`、`libintl-8.dll`、`libpcre2-8-0.dll`、`libb2-1.dll`、`libdatrie-1.dll`、`liblz4.dll`、`libgif-7.dll`、`libsharpyuv-0.dll`、`libgcc_s_seh-1.dll`、`libstdc++-6.dll`、`libwinpthread-1.dll` 等 |
| 许可文件现状 | **目录内 0 个 LICENSE/COPYING/NOTICE**（`resources/tesseract` 及 `tessdata` 均无） |
| 许可证（组件级） | Tesseract：Apache-2.0（© Google LLC / tesseract-ocr contributors）；Leptonica：BSD-2-Clause（© Dan Bloomberg）；ICU：Unicode License v3；OpenSSL：Apache-2.0；glib/gio/gobject/gmodule/libintl/libiconv/pango/cairo/fribidi/thai：LGPL-2.1（或 LGPL-2.1+）；graphite2：LGPL-2.1 / MPL-2.0 双许可；freetype：FTL / GPLv2；fontconfig：MIT 类；harfbuzz：MIT；pixman：MIT；libpng：libpng 许可；libjpeg：IJG/BSD 类；libtiff：libtiff 许可；libwebp：BSD-3；openjp2：BSD-2；libarchive：BSD-2；libexpat：MIT；zlib/libzstd/lz4/brotli/lzma/bz2/pcre2/deflate/jbig/b2/datrie/gif：各自 BSD/zlib/公有领域类；libgcc/libstdc++/libwinpthread：GPL-3.0 with GCC Runtime Library Exception / MIT |
| 说明 | 以上为按 DLL 名称与常见 MSYS2/mingw-w64 打包来源的**初步归类，需按实际构建来源逐项核对**（`tesseract --version`/DLL 版本资源可作补充证据）；LGPL 组件以独立 DLL 动态链接形式随包，需附 LGPL 文本与源码链接并允许用户替换 DLL（待法务确认）。 |

### 2.3 `resources/poppler/`（Poppler 26.09.0）

| 项 | 内容 |
|---|---|
| 可执行文件 | `poppler/bin/` 12 个：`pdftotext.exe`、`pdftoppm.exe`、`pdftocairo.exe`、`pdftops.exe`、`pdftohtml.exe`、`pdfinfo.exe`、`pdffonts.exe`、`pdfimages.exe`、`pdfattach.exe`、`pdfdetach.exe`、`pdfseparate.exe`、`pdfunite.exe` |
| 动态库 | `poppler/bin/` 131 个 DLL：`poppler.dll`、`poppler-cpp.dll`、`poppler-glib.dll`、`icudt78/icuin78/icuuc78/icuio78/icutu78/icutest78.dll`、`libcrypto-3-x64.dll` / `libssl-3-x64.dll`、`libcurl.dll`、`libssh2.dll`、`krb5_64.dll`/`k5sprt64.dll`/`gssapi64.dll`/`comerr64.dll`/`kfwlogon.dll`/`leashw64.dll`/`xpprof64.dll`、`glib-2.0-0.dll`/`gio-2.0-0.dll`/`gobject-2.0-0.dll`/`gmodule-2.0-0.dll`/`gthread-2.0-0.dll`/`girepository-2.0-0.dll`、`cairo.dll`/`cairo-gobject.dll`/`cairo-script-interpreter.dll`、`harfbuzz*.dll`（含 subset/icu/gpu 等）、`freetype.dll`、`fontconfig-1.dll`、`expat.dll`/`libexpat.dll`、`iconv.dll`/`intl-8.dll`、`ffi-8.dll`、`lcms2.dll`、`jpeg8.dll`/`turbojpeg.dll`、`openjp2.dll`、`libpng16.dll`、`tiff.dll`、`libcurl` 依赖、`pcre2-*.dll`、`pixman-1-0.dll`、`zlib.dll`/`zstd.dll`/`deflate.dll`/`libbz2.dll`/`liblzma.dll`/`Lerc.dll`、`graphite2.dll`、`charset.dll`、VC/UCRT 运行时（`msvcp140*.dll`、`vcruntime140*.dll`、`concrt140.dll`、`ucrtbase.dll`、`vcomp140.dll` 等）与 `api-ms-win-*` 转发 DLL |
| `share/poppler/` | **poppler-data** 编码数据 + 许可：`COPYING`（说明三类数据许可）、`COPYING.adobe`（cmap；Adobe BSD 三条款类）、`COPYING.gpl2`（GPLv2 全文，用于 cidToUnicode/nameToUnicode/unicodeMap）、`README`、`Makefile`；**缺** `COPYING.gpl3`（`COPYING` 中提及）；含 `cMap/`、`cidToUnicode/`、`nameToUnicode/`、`unicodeMap/` |
| Poppler 本体许可文本 | **缺**（`bin/` 与 `resources/poppler/` 根目录均无 `COPYING`） |
| 许可证（组件级） | Poppler：**GPL**（上游 `COPYING` 为 GPLv2 文本；`or-later` 需按源码头核定，L-2）；poppler-data：见上；ICU 78：Unicode License v3；OpenSSL：Apache-2.0；libcurl：curl 许可；libssh2：BSD-3；MIT Kerberos：MIT；pcre2：BSD-2；glib/gio/gobject/gmodule/girepository/cairo/harfbuzz-gobject/icu：LGPL-2.1(+) / MPL-1.1（cairo 为 LGPL-2.1 或 MPL-1.1）；harfbuzz：MIT；freetype：FTL/GPLv2；fontconfig：MIT 类；expat：MIT；libpng/libtiff/openjp2/zstd（BSD-3）/bzip2/zlib/lzma/lcms2（MIT）/jpeg（IJG/BSD 类）/pixman（MIT）/pcre2 等各自许可；MSVC 运行时分发受再分发许可约束（随 VS 可再分发组件） |

### 2.4 运行期下载、不随包分发的资产（R12）

| 资产 | 来源（运行期） | 许可 | 随包状态 |
|---|---|---|---|
| 版面分析模型 `doclayout_yolo_docstructbench_imgsz1024.onnx`（约 75MB） | BabelDOC 从 HuggingFace / GitHub 按需下载到 `userData/pdf2zh-home` | 上游为 DocLayout-YOLO 衍生（需在使用时自行遵守其许可；若未来随包需重新评估） | 不随包 |
| 字体（约 254MB）与 cmap（约 8MB） | 同上 | 字体多为 SIL OFL-1.1；cmap 来自 PDF 相关开源数据 | 不随包 |
| tiktoken BPE 缓存（3.6MB） | 已缓存于 `resources/pdf2zh-runtime/cache/babeldoc/tiktoken/` | tiktoken：MIT | 随包（数据） |
| CSL 样式（10,800+）与 locales | `zotero.org/styles/<id>`、`zotero.org/styles-files/styles.json`、jsDelivr/gcore 镜像、`raw.githubusercontent.com`；`citation-style-language/locales` | CC BY-SA 3.0 | 不随包（按需下载到用户目录） |
| tessdata 其他语言 | 未随包，当前仅 chi_sim / eng | Apache-2.0 | 仅 2 个 |

## 3. 现有 `licenses/` 内容盘点

```
licenses/
└── runtime-python-packages.csv   # 133 个 Python 发行包：name, version, license_expression_or_field, license_classifiers, license_file_in_dist_info
```

缺口：无上游 LICENSE 原文、无统一 NOTICE、无源码获取/书面要约、无版本锁定/校验值清单、无 `resources/licenses/`（随包展示用）。`electron-builder.yml` 的 `files` 仅包含 `LICENSE` 与 `THIRD_PARTY_LICENSES.md`（未包含 `licenses/` 目录、`ACKNOWLEDGEMENTS.md`），安装包内用户目前看不到任何运行时许可文本（`resources/**` 仅含二进制目录与脚本）。

## 4. 建议的目录结构与落地方式

> 目标：① 随安装包可见（`resources/licenses/**` 会经 `files: resources/**` 进入 asar，并在 `asarUnpack: resources/**` 解包到磁盘可读）；② 源码仓可审计（`licenses/upstream/**` + 生成脚本）。

```
resources/licenses/                     # 随包分发、应用内「关于 → 第三方许可」可打开的文本
├── README.md                           # 索引：谁、什么版本、许可、文本位置、源码获取地址
├── THIRD-PARTY-NOTICES.txt             # 汇总声明（由脚本从下列分项生成/校对）
├── pdf2zh-runtime/
│   ├── PYTHON-LICENSE.txt              # 复制自 resources/pdf2zh-runtime/python/LICENSE.txt
│   ├── COPIED-LICENSES.txt             # 从 133 个 dist-info 的 LICENSE/COPYING 自动汇总（本机即可生成，不需联网）
│   └── MISSING-PACKAGE-LICENSES.txt    # ffmpy(MIT) / gradio_client(Apache-2.0) / onnxruntime(MIT) /
│                                       # tencentcloud-sdk-common+ tmt(Apache-2.0) 的许可全文（手工补入）
├── tesseract/
│   ├── LICENSE-tesseract.txt           # Apache-2.0（© Google LLC / tesseract-ocr contributors）
│   ├── LICENSE-leptonica.txt           # BSD-2-Clause（© Dan Bloomberg）
│   ├── LGPL-2.1.txt / LICENSE-icu.txt / LICENSE-openssl.txt / ...
│   └── DLL-NOTICES.txt                 # 51 个 DLL 的三方声明（按实际来源核对）
├── poppler/
│   ├── COPYING                         # Poppler 本体 GPLv2 文本（取自 poppler 26.09.0 源码包；并按 L-2 结论补充 or-later 说明）
│   ├── COPYING.gpl3                    # 若确认 or-later，一并附 GPLv3
│   ├── poppler-data/                   # 复用现有 resources/poppler/share/poppler/{COPYING,COPYING.gpl2,COPYING.adobe}
│   └── DLL-NOTICES.txt                 # ICU/OpenSSL/libcurl/glib/cairo/... 声明
├── runtime-assets/
│   └── DOWNLOADED-AT-RUNTIME.md        # 字体/版面模型/cmap/CSL：不随包、来源与许可说明
└── SOURCE-OFFER.md                     # GPL/AGPL 组件对应源码获取方式（URL + 版本/tag + 修改说明 + 书面要约有效期≥3 年）

licenses/                               # 源码仓库内（不随安装包，或经 resources 同步）
├── runtime-python-packages.csv         # 已有
├── upstream/                           # 9 份上游 LICENSE 原文 + README（项目、版本、commit/tag、获取日期、对应我方文件）
│   ├── jasminum-LICENSE
│   ├── zotero-reference-LICENSE
│   ├── zotero-reference-linker-LICENSE
│   ├── reference-guard-LICENSE
│   ├── zotero-style-LICENSE
│   ├── easyscholar-mcp-LICENSE
│   ├── zotero-updateifsE-LICENSE
│   ├── llm-for-zotero-LICENSE
│   ├── zotero-ocr-LICENSE
│   └── README.md
└── runtime-sources.json                # 机读清单：组件→版本→源码 URL→许可→校验值（供 audit:resources 校验）
```

**落地步骤（建议由后续窗口执行，本 agent 本轮未创建这些文件）**

1. **本机可离线完成**：写一个 Node 脚本（`scripts/audit/collect-python-licenses.mjs`）遍历 133 个 `*.dist-info` 的 `licenses/`、`LICENSE*`、`COPYING*`，汇总成 `resources/licenses/pdf2zh-runtime/COPIED-LICENSES.txt`（保留原文，不改写）；同时从 `runtime-python-packages.csv` 生成 `README.md` 表格。
2. **需联网/取上游包**：补 5 个缺失包的许可全文；取 Poppler 26.09.0 的 `COPYING`；取 Tesseract/Leptonica/ICU/OpenSSL 等文本；下载/复用 9 份上游 LICENSE（其中 3 份已在 `.acceptance/plugins-research/*/LICENSE`）。
3. **打包可见性**：`electron-builder.yml` 增加 `resources/licenses/**`（已在 `resources/**` 通配内）并在应用「关于 → 第三方许可 / 源码获取」增加入口（主线程 UI 编辑窗口）；`THIRD_PARTY_LICENSES.md` 末尾注明安装包内路径 `resources/licenses/`。
4. **源码提供机制**（R3）：
   - 每个 GPL/AGPL 组件在 `SOURCE-OFFER.md` 写：名称、版本、上游仓库与 tag/commit、许可证、修改情况（`run_pdf2zh.py` 为运行时包装不修改上游；其余未发现修改，需维护者确认）、源码获取 URL；
   - 书面要约：自发行日起 ≥3 年的有效源码提供承诺（GPLv2 §3 / GPLv3 §6 要求），含维护者联系方式（当前为占位）；
   - 与发布流程绑定：Release 附件同时上传安装包、源码归档（tag）、`resources/licenses/` 文本包。
5. **自动化**：`scripts/audit/check-runtime-licenses.mjs`（建议随 `npm run audit:resources`）检查：`resources/licenses/**` 必备文件存在；`resources/tesseract`、`resources/poppler/bin` 对应声明存在；`pymupdf-*.dist-info/COPYING` 等 3 个 AGPL 包许可文件存在；`electron-builder.yml` 仍包含许可文件。**当前必然失败**——正好作为 R2/R3 的关闭门禁（可先用 `--report` 模式输出清单、不阻断 `npm run build`）。

## 5. npm / Node 侧（索引，不在本轮展开）

- 直接依赖：`citeproc 2.5.0`（CPAL-1.0 OR AGPL-1.0，**待法务** R4）、`pdfjs-dist`（Apache-2.0）、`katex`（MIT）、`@napi-rs/canvas`（MIT，含 Skia 等内嵌组件）、`@electron-toolkit/*`（MIT）、`commander`（MIT）。
- Electron 44.x：MIT；Chromium/Node 第三方声明依赖 electron-builder 生成的 `LICENSES.chromium.html`（位于 `dist/win-unpacked/`，由主线程重打包流程产出；本 agent 未改动 `dist/`，建议发布前确认该文件存在于最终安装包内）。
- 详见 `THIRD_PARTY_LICENSES.md` 第 1、4、5 节与 `COMPLIANCE_AUDIT.md` §2.3。

## 6. 缺口与状态（对应风险项）

| 风险 | 现状（2026-12-27） | 关闭条件 |
|---|---|---|
| R2 随包许可文本不完整 | ❌ 未补齐；本次更正 poppler-data 许可位置 | `resources/licenses/**` 落地 + 5 个 Python 包补齐 + Tesseract/Poppler bin 许可存在 + `audit:resources` 通过 |
| R3 GPL/AGPL 源码提供 | ❌ 未建立；`SOURCE-OFFER.md` 未创建；维护者联系方式仍是占位 | 书面要约/源码链接/版本对应/修改说明齐备并在安装包内可访问 |
| R12 运行期下载资产 | 文档已补（`THIRD_PARTY_LICENSES.md:810-816`） | 关于页展示来源与许可说明 |
| R13 元数据缺陷 | 已建 CSV 清单；本次确认 5 缺失 + 11 空字段 | 校正 `licenses/runtime-python-packages.csv` 的 `peewee` 等条目（标注"上游 MIT"）；以 LICENSE 文本为准 |
| 上游复用副本 | `licenses/upstream/` 仍未创建 | 9 份 LICENSE + README 入库 |

## 7. 2026-12-27 晚追加：DLL 逐组件许可全文与运行期模型授权核查（compliance-dll-models）

> 详见 `docs/compliance/06-dll-and-model-licenses.md`；本节仅记录对本报告 §2.2 / §2.3 / §2.4 清点结论的更新，正文未改。

1. **DLL 许可全文已归档**：`resources/licenses/tesseract/dll-licenses/`（39 个 `.txt` + `INDEX.md`，449,985 + 26,538 字节）与 `resources/licenses/poppler/dll-licenses/`（29 个 `.txt` + `INDEX.md`，349,302 + 48,582 字节）。每个文件均记录来源 URL、参考 tag、获取日期（2026-12-27）、字节数与 sha256；两份 `DLL-NOTICES.txt` 末尾已追加指向索引的说明（原文保留）。
2. **归属与版本**：tesseract 目录 52 个二进制全部归属到 39 个上游项目（13 个项目版本「未判定」；Leptonica 1.84.1、ICU 75 沿用既有记录）；poppler 目录 143 个二进制：12 exe + 3 DLL 为 Poppler 26.09.0，73 个开源三方 DLL 归属 28 个上游项目（12 个版本「未判定」），13 个 MSVC 运行库（专有可再分发，未附开源许可全文），45 个 `api-ms-win-*` 转发存根。以上更正 / 细化本报告 §2.2、§2.3 的"初步归类"。
3. **§2.4 运行期资产核对**：`resources/pdf2zh-runtime/cache/babeldoc/` 实测仅含 tiktoken `o200k_base` 缓存（`fb374d…` = sha1(o200k_base.tiktoken URL)，3,613,922 字节，随包；tiktoken MIT）；版面模型（HF `wybxc/DocLayout-YOLO-DocStructBench-onnx` / ModelScope `AI-ModelScope/…`，权重声明 apache-2.0，代码仓库 `opendatalab/DocLayout-YOLO` 为 AGPL-3.0）、38 个字体（336.3 MB，OFL-1.1 / Unlicense，MaruBuri 待确认）、146 个 cmap（7.71 MB，许可未声明）均不随包。详见 `resources/licenses/runtime-assets/MODELS-AND-ASSETS.md` 与 `DOWNLOADED-AT-RUNTIME.md` 追加的核对结果。
4. **仍未关闭**：法务确认项（权重 Apache-2.0 声明 vs 代码 AGPL-3.0、tiktoken BPE 数据文件、Poppler GPL 版本 L-2）、cmap 与 MaruBuri 许可、打包来源 SBOM、多许可分支选定、LGPL 组件源码归档地址补入 `SOURCE-OFFER.md`、MSVC 再分发声明；根索引 `resources/licenses/README.md` 与 `THIRD-PARTY-NOTICES.txt` 中"DLL 许可全文未附 / 模型许可未核定"的表述待主线程更新。
