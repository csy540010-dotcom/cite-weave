# Cite Weave — 随包 GPL/AGPL 组件对应源码提供说明与书面要约（SOURCE-OFFER.md）

- **文档版本**：2026-12-27（首次建立，对应风险项 R3 / 合规整改 ②③）
- **适用对象**：Cite Weave 安装包/便携包（`dist/`、`resources/`）中随附分发的 GPL / AGPL / LGPL 组件
- **性质**：合规机制文档，不构成法律意见；Poppler 的 GPL "v2 only / or-later" 与聚合定性待法务确认（L-2，见 `docs/compliance/02-code-provenance.md`、`03-runtime-licenses.md`）

> **发布前必读（当前阻塞）**
> 1. 源码索取渠道已落实为项目仓库的公开 Issues：`https://github.com/csy540010-dotcom/cite-weave/issues`（标题注明「GPL/AGPL 源码索取 + 版本号」），并以每个 Release 同时附带对应 tag 源码归档为主要提供方式（无需申请即可直接获取）。**仓库尚未公开推送（R1），该 Issues 通道在仓库公开前不可达，因此正式对外分发前仍需先完成公开仓库与 tag 推送。**
> 2. Cite Weave 自身源码尚未提交/推送到公开仓库并打 tag（R1 未关闭，当前按要求暂不推送），`SOURCE-OFFER.md` 尚未随安装包进入发布流程。
> 3. 上游源码可从下列公共地址免费获取；随每个 Release 还应同时附本文件、`resources/licenses/` 文本包、以及对应 tag 的 Cite Weave 源码归档（含 `resources/pdf2zh-runtime/run_pdf2zh.py` 等包装脚本）。

---

## 1. 书面要约（Written Offer）

依据 GNU GPL v2 第 3 节、GNU GPL v3 第 6 节、GNU AGPL v3 第 6 节及 GNU LGPL 相应条款：

> 自 Cite Weave 发行物首次分发之日起**不少于三（3）年**内，分发者（Cite Weave 项目维护者）向任何第三方提供本安装包中所含 GPL/AGPL/LGPL 组件的**完整对应源码**（包括用于生成、安装、运行这些目标代码的构建与安装脚本），
> 可通过下方联系方式以书面形式索取；提供方式为电子副本（下载地址或可读介质），费用不超过分发者执行源码分发的实际成本（通常为免费）。
> 本要约对同一版本（同一 tag/发布包）的所有接收者有效，不因接收者是否为商业用户、是否修改过软件而区别对待。

- **要约有效期**：自各版本首次分发之日起 ≥ 3 年（逐版本以 Release 发布日期起算）。
- **索取方式（已落实）**：向项目仓库公开 Issues 提交书面请求 `https://github.com/csy540010-dotcom/cite-weave/issues`（标题注明「GPL/AGPL 源码索取 + 版本号」）；同时每个 Release 直接附带对应 tag 的 Cite Weave 源码归档与本文件，接收者无需申请即可获取。
- **生效前提**：仓库公开推送（R1）与按 Release 分发源码归档；仓库公开前 Issues 通道不可达，不得对外分发本安装包。
- **同时提供**：对应版本 Cite Weave 自身的完整源码（AGPL-3.0-or-later，含修改后的修改文件与构建/打包脚本），见本项目仓库与 Release tag。
- **免费公开来源**：下表每一组件的上游源码均可从官方仓库/PyPI 源发行包（sdist）直接免费获取；下方 URL 为 2026-12-27 实测可访问地址。

---

## 2. 随包 GPL / AGPL 组件清单（§6 / §3 义务核心）

| # | 组件 | 随包版本 | 许可证（以随包文件为准） | 上游仓库 / 版本对应 | 对应源码获取地址（官方 sdist/源码归档） | 是否修改 | 随包位置（对应本地文件） |
|---|---|---|---|---|---|---|---|
| 1 | **Poppler** | 26.09.0 | **GPL**（上游 `COPYING` 为 GPLv2 全文；v2 only 或 or-later 待法务确认 L-2） | <https://gitlab.freedesktop.org/poppler/poppler>，tag `poppler-26.09.0`（commit `e661b7b61a1b1feeb3193e5eced6274cc03e0ffa`） | <https://gitlab.freedesktop.org/poppler/poppler/-/archive/poppler-26.09.0/poppler-poppler-26.09.0.tar.gz> | 未修改上游源码/二进制 | `resources/poppler/bin/`（12 个 exe + `poppler.dll`、`poppler-cpp.dll`、`poppler-glib.dll` 等 131 DLL）；取证副本 `resources/licenses/poppler/COPYING` |
| 2 | **poppler-data** | 0.4.12 | cMap：Adobe 三条款类 BSD（`COPYING.adobe`）；cidToUnicode/nameToUnicode/unicodeMap：**GPLv2 或 GPLv3**（`COPYING.gpl2` / `COPYING.gpl3`）；Makefile：MIT | <https://gitlab.freedesktop.org/poppler/poppler-data>，tag `POPPLER_DATA_0_4_12`（commit `af9f452b427d5ce8abe81ff98cc40c5f39fad90b`） | <https://gitlab.freedesktop.org/poppler/poppler-data/-/archive/POPPLER_DATA_0_4_12/poppler-data-POPPLER_DATA_0_4_12.tar.gz>（上游发布包 `poppler-data-0.4.12.tar.gz` 同源） | 未修改（5 个文件与 tag 逐字节一致） | `resources/poppler/share/poppler/`（`cMap/`、`cidToUnicode/`、`nameToUnicode/`、`unicodeMap/` 等）；副本见 `resources/licenses/poppler/poppler-data/` |
| 3 | **pdf2zh-next**（`pdf2zh_next`） | 2.10.2 | **AGPL-3.0**（dist-info `License-Expression: AGPL-3.0`） | <https://github.com/PDFMathTranslate-next/PDFMathTranslate-next>，tag `v2.10.2` | PyPI sdist：<https://files.pythonhosted.org/packages/a7/a8/48f01379885296baa2be864cb7c384b7190c9de6506950d50eaab9fa5fd1/pdf2zh_next-2.10.2.tar.gz>（sha256 `2f2549a9a217b8d4c9c0064cefbea02090cdfa90f12ff9e298c6bc7bcc7a258f`，7,759,452 字节）；GitHub：<https://github.com/PDFMathTranslate-next/PDFMathTranslate-next/archive/refs/tags/v2.10.2.tar.gz> | 未修改上游文件；仅由本项目包装脚本 `resources/pdf2zh-runtime/run_pdf2zh.py` 在运行时放宽 httpx 默认超时后调用 `pdf2zh_next.main:cli`（运行时 monkeypatch，未改磁盘文件） | `resources/pdf2zh-runtime/python/Lib/site-packages/pdf2zh_next/`；许可文本在 `COPIED-LICENSES.txt`（`pdf2zh_next-2.10.2.dist-info/licenses/LICENSE`） |
| 4 | **BabelDOC**（`babeldoc`） | 0.7.1 | **AGPL-3.0** | <https://github.com/funstory-ai/BabelDOC>，tag `v0.7.1` | PyPI sdist：<https://files.pythonhosted.org/packages/9c/47/e8f94cbc6703b801f4c43d33322e2fff81ac11f00427f5169d8a6f136a49/babeldoc-0.7.1.tar.gz>（sha256 `05a27d19e0b02e6afb4ca2946fa6fe7b431658d534628de33afd10d93d888b34`，13,773,635 字节）；GitHub：<https://github.com/funstory-ai/BabelDOC/archive/refs/tags/v0.7.1.tar.gz> | 未修改 | `resources/pdf2zh-runtime/python/Lib/site-packages/babeldoc/`；许可文本在 `COPIED-LICENSES.txt`（`babeldoc-0.7.1.dist-info/licenses/LICENSE`） |
| 5 | **PyMuPDF**（`pymupdf`，含 MuPDF） | 1.28.2 | 双许可：**AGPL-3.0** 或 Artifex 商业许可；**本项目按 AGPL-3.0 使用/分发** | <https://github.com/pymupdf/PyMuPDF>，tag `1.28.2` | PyPI sdist：<https://files.pythonhosted.org/packages/a3/fb/b6761fa2d5266f2cdb24c3b91f4023070ab7848381417678e7a289a1d52a/pymupdf-1.28.2.tar.gz>（sha256 `5e0be7908a715aa20333caddd73f1d6f01e4cd0c26e869fa2dd0b7f344da2249`，87,903,557 字节）；GitHub：<https://github.com/pymupdf/PyMuPDF/archive/refs/tags/1.28.2.tar.gz> | 未修改 | `resources/pdf2zh-runtime/python/Lib/site-packages/pymupdf/` 与 `pymupdf-1.28.2.dist-info/COPYING` |
| 6 | **Levenshtein** | 0.28.0 | **GPL-2.0-or-later**（dist-info `License-Expression: GPL-2.0-or-later`） | <https://github.com/rapidfuzz/Levenshtein>，tag `v0.28.0` | PyPI sdist：<https://files.pythonhosted.org/packages/03/43/aebdfb138a179bb99e9f7f3e75e19496c2758f4f74e80f2a3f8bda977767/levenshtein-0.28.0.tar.gz>（sha256 `3a465bccb3baf0de3d12a06ea260c0eac7d806170106db58d42489757f4d0c0c`，547,849 字节）；GitHub：<https://github.com/rapidfuzz/Levenshtein/archive/refs/tags/v0.28.0.tar.gz> | 未修改（二进制扩展） | `resources/pdf2zh-runtime/python/Lib/site-packages/levenshtein/`（源码包名 `Levenshtein`）；许可文本见 `COPIED-LICENSES.txt`（`levenshtein-0.28.0.dist-info/licenses/LICENSE`） |

> 许可证兼容性提示：Levenshtein（GPL-2.0-or-later）与 AGPLv3 的组合、Poppler（GPLv2 文本）与 AGPLv3 的聚合/组合定性均列入法务清单（L-2 / L-3）；本文件仅列事实与获取方式，不作法律结论。

### 2.1 可选 LGPL 路径的组件（非强制源码提供，仅备用说明）

| 组件 | 版本 | 许可 | 说明 |
|---|---|---|---|
| marisa-trie | 1.4.2 | `MIT AND (BSD-2-Clause OR LGPL-2.1-or-later)` | 本项目按 **BSD-2-Clause** 路径履行（保留版权与许可声明）；若选择 LGPL 路径，源码为 PyPI sdist：<https://files.pythonhosted.org/packages/8f/93/103a159d5482b6717ba41a457d167e553d3371f19cf63f21ed4db03ef846/marisa_trie-1.4.2.tar.gz>（sha256 `036bea00b28251e9842d91c3cd1a065038b3cd2c499a65c4201c454388d2eb5f`），上游 <https://github.com/pytries/marisa-trie> |

### 2.2 随包但非 GPL/AGPL 的运行时（源码公开可获取，便于核对；详见 README）

| 组件 | 版本 | 许可 | 源码归档 |
|---|---|---|---|
| Tesseract OCR | 5.4.0.20240606（tag 5.4.0，commit `1be261dc226d49bdcad0ab2fcb10f8395edc1225`） | Apache-2.0 | <https://github.com/tesseract-ocr/tesseract/archive/refs/tags/5.4.0.tar.gz> |
| Leptonica | 1.84.1（tag 1.84.1，commit `7e803e73511fbd320f01314c141d35d2b8491dde`） | BSD-2-Clause | <https://github.com/DanBloomberg/leptonica/archive/refs/tags/1.84.1.tar.gz> |
| Python | 3.12.10 | PSF-2.0 等 | <https://www.python.org/downloads/release/python-31210/> |
| 其余 Python 发行包（共 133 个） | 见 `requirements-lock.txt` | 见 `licenses/runtime-python-packages.csv` | 各包 PyPI 源发行包（sdist）或上游仓库 |

---

### 2.3 随包 DLL 的 LGPL 及多许可组件源码线索（M-7）

根据 [Tesseract 索引](tesseract/dll-licenses/INDEX.md) 与 [Poppler 索引](poppler/dll-licenses/INDEX.md) 中的版本证据整理。链接仅核实了 HTTP 响应及归档类型，尚未校验源码包、发行方补丁与构建脚本，不能据此认定已提供完整对应源码。此表不替多许可组件选定许可分支。

| 运行时 | 上游归档 |
|---|---|
| Tesseract | [cairo 1.18.0](https://cairographics.org/releases/cairo-1.18.0.tar.xz) |
| Tesseract | [GLib 2.80.2](https://download.gnome.org/sources/glib/2.80/glib-2.80.2.tar.xz) |
| Poppler（girepository 单独待核） | [GLib 2.90.0](https://download.gnome.org/sources/glib/2.90/glib-2.90.0.tar.xz) |
| Tesseract | [Pango 1.52.2](https://download.gnome.org/sources/pango/1.52/pango-1.52.2.tar.xz) |
| 两者 | [GNU gettext 0.22.5（libintl）](https://ftp.gnu.org/gnu/gettext/gettext-0.22.5.tar.xz) |
| Tesseract | [GNU libiconv 1.17](https://ftp.gnu.org/gnu/libiconv/libiconv-1.17.tar.gz) |
| Tesseract | [FriBidi 1.0.14](https://github.com/fribidi/fribidi/releases/download/v1.0.14/fribidi-1.0.14.tar.xz) |

两套运行时的 Graphite2、Tesseract 的 libdatrie 和 libthai、Poppler 的 cairo 和 libiconv/libcharset 版本待核。不得以另一套运行时的版本或许可文本参考版本替代。

## 3. 修改情况说明

1. **上游文件未被修改**：上表 6 项 GPL/AGPL 组件均以未修改的上游发布物/二进制随包；未对 `resources/pdf2zh-runtime/python/Lib/site-packages/**` 内任何上游文件做源码级改写。
2. **本项目自有包装脚本（属 Cite Weave 自身 AGPL-3.0-or-later 源码，若被要求将随对应源码一并提供）**：
   - `resources/pdf2zh-runtime/run_pdf2zh.py`：进程启动包装，运行时放宽 `httpx` 客户端默认超时并调用 `pdf2zh_next.main:cli`（不写回上游文件）；
   - `resources/pdf2zh_google_translator.py`、`resources/pdf2zh_mymemory_translator.py`：本项目翻译桥接脚本；
   - 主进程通过子进程调用 `poppler/bin/*.exe` 与 `tesseract/tesseract.exe`，未链接/修改其源码。
3. **缓存数据**：`resources/pdf2zh-runtime/cache/babeldoc/tiktoken/` 为 tiktoken（MIT）编码缓存，不含上游源码修改。
4. 若未来对上述任一 GPL/AGPL 组件打补丁或修改，必须：在对应 Release 附修改后的源文件与 patch、更新本文件「是否修改」列与 `licenses/upstream/README.md`，并保证书面要约覆盖。

---

## 4. 版本对应与校验值（已核）

| 组件 | 取证依据 | 结果 |
|---|---|---|
| Poppler 26.09.0 | `resources/poppler/bin/pdftotext.exe` 版本输出（见 `03-runtime-licenses.md`）；`COPYING` 与 tag `poppler-26.09.0` 文件逐字节一致 | ✔ |
| poppler-data 0.4.12 | `resources/poppler/share/poppler/poppler-data.pc` 写明 `Version: 0.4.12`；`COPYING`/`COPYING.gpl2`/`COPYING.adobe`/`README`/`Makefile` 与 tag `POPPLER_DATA_0_4_12` 逐字节一致 | ✔ |
| pdf2zh-next 2.10.2 / BabelDOC 0.7.1 / pymupdf 1.28.2 / Levenshtein 0.28.0 | 各 `*.dist-info/METADATA` 的 Name/Version/License 字段；sdist 地址与 sha256 取自 2026-12-27 的 PyPI JSON API（`/pypi/<name>/<version>/json`） | ✔ |
| 构建来源可复现性 | 运行时二进制由人工整理，未保留完整构建日志/校验值清单 | 未完成（R9/N-07 相关；`requirements-lock.txt` 已补版本锁定，无哈希） |

---

## 5. 发布前检查清单（R3 关闭条件）

- [ ] 逐项核对 §2.3 的二进制来源、对应源码、补丁与构建说明，记录校验值并验证发布下载路径。

- [x] 索取渠道已写入真实地址：项目仓库 Issues `https://github.com/csy540010-dotcom/cite-weave/issues`（`THIRD_PARTY_LICENSES.md` §10 已同步替换占位符），并以 Release 源码归档为默认提供方式；
- [ ] 将 `resources/licenses/**`（含本文件）、`licenses/upstream/**`、`THIRD_PARTY_LICENSES.md`、`ACKNOWLEDGEMENTS.md` 随安装包分发并在应用「关于 → 第三方许可 / 源码获取」可达；
- [ ] 每个 Release 同时上传：安装包 + 对应 tag 的 Cite Weave 源码归档 + 本文件 + `resources/licenses/` 文本包；
- [ ] R1：把源码推送到公开仓库并打 tag，使 Issues 索取通道可达（当前按要求暂不推送）；
- [ ] 法务确认 L-2（Poppler GPL 版本与聚合）与 L-3（Levenshtein GPL-2.0-or-later 与 AGPLv3 组合）；
- [ ] 运行 `node scripts/audit/run-audit.mjs resources` 与 `licenses` 通过，并纳入发布门禁。
