# resources/licenses — 随安装包分发的第三方许可文本索引

- **更新日期**：2026-12-27
- **用途**：按 `docs/compliance/03-runtime-licenses.md` §4 建立的随包许可文本目录（R2/R3 整改），
  经 `resources/**` 进入安装包（asar 解包后磁盘可读），应用内「关于 → 第三方许可 / 源码获取」应指向本目录。
- **原则**：所有许可文本均为**上游原文**（取自本机运行时已有文件或上游官方仓库对应版本 tag），未改写、未编造；
  每份文件均在下方登记来源、版本与校验值。仅本索引/声明类 `.md`/`.txt` 为项目撰写的说明文字。

## 1. 目录与文件

| 文件 | 内容 | 覆盖组件 / 版本 | 来源与取证 |
|---|---|---|---|
| `README.md` | 本索引 | — | 项目撰写（2026-12-27） |
| `SOURCE-OFFER.md` | GPL/AGPL 组件清单及 LGPL 源码线索、上游源码 URL、版本/commit、修改说明、≥3 年书面要约（GPLv2 §3 / GPLv3 §6 / AGPLv3 §6） | Poppler 26.09.0、poppler-data 0.4.12、pdf2zh-next 2.10.2、BabelDOC 0.7.1、PyMuPDF 1.28.2、Levenshtein 0.28.0（+ marisa-trie 备用说明） | 项目撰写；上游版本/源码地址经本地 METADATA、GitLab/GitHub tag、PyPI JSON 核对 |
| `THIRD-PARTY-NOTICES.txt` | 随包第三方组件的汇总声明（指向各分项文本） | 全部随包运行时 | 项目撰写 |
| `pdf2zh-runtime/PYTHON-LICENSE.txt` | Python 3.12.10 解释器许可全文 | Python 3.12.10（PSF-2.0 等） | 复制自随包 `resources/pdf2zh-runtime/python/LICENSE.txt`（36,874 字节，逐字节相同） |
| `pdf2zh-runtime/COPIED-LICENSES.txt` | 128 个发行包的 171 个许可文件原样汇总（约 965 KB） | 133 包中自带许可文件的 128 个（含 pdf2zh-next、BabelDOC、PyMuPDF、Levenshtein、certifi、orjson、tqdm 等） | 生成日期 2026-12-27；只读遍历 `site-packages/*.dist-info` 的 `LICENSE*`/`COPYING*`/`NOTICE*` 与 `licenses/**`，逐文件拼接（仅 CRLF→LF） |
| `pdf2zh-runtime/MISSING-PACKAGE-LICENSES.txt` | dist-info 未自带许可文件的 5 个包许可全文 | ffmpy 1.0.0 (MIT)、gradio_client 1.10.4 (Apache-2.0)、onnxruntime 1.32.0 (MIT)、tencentcloud-sdk-python-common 3.1.229 (Apache-2.0)、tencentcloud-sdk-python-tmt 3.1.129 (Apache-2.0) | 2026-12-27 取自上游官方仓库对应版本 tag（ffmpy 1.0.0、gradio@5.35.0、TencentCloud 3.1.229 / 3.1.129）；onnxruntime 取自包内实际随附 `onnxruntime/LICENSE`（RECORD sha256 校验一致）；详见文件内逐节来源 |
| `pdf2zh-runtime/requirements-lock.txt` | 133 个 Python 发行包的 `name==version` 锁定清单（N-07） | Python 运行时全部 133 包 | 2026-12-27 只读重建自 `*.dist-info/METADATA`（不含哈希；完整性可参考各包 `RECORD`） |
| `tesseract/LICENSE-tesseract.txt` | Apache-2.0 全文（11,358 字节） | Tesseract 5.4.0.20240606 | 取自 `tesseract-ocr/tesseract` tag `5.4.0`（commit `1be261dc…`，2024-06-06）`LICENSE` |
| `tesseract/LICENSE-leptonica.txt` | BSD-2-Clause 全文（1,521 字节） | Leptonica 1.84.1 | 取自 `DanBloomberg/leptonica` tag `1.84.1` `leptonica-license.txt` |
| `tesseract/DLL-NOTICES.txt` | Tesseract 运行时 51 个 DLL + tessdata 的组件级归属与清单 | resources/tesseract/ | [39 份许可文本、来源及校验值](tesseract/dll-licenses/INDEX.md) |
| `poppler/COPYING` | GNU GPL v2 全文（17,987 字节） | Poppler 26.09.0 本体 | 取自 `gitlab.freedesktop.org/poppler/poppler` tag `poppler-26.09.0`（commit `e661b7b6…`）`COPYING`；与本地 `poppler-data/COPYING.gpl2` 逐字节相同 |
| `poppler/COPYING.gpl3` | GNU GPL v3 全文（35,147 字节） | poppler-data 可选 GPLv3 / Poppler or-later 情形（L-2 待法务确认） | 取自 `poppler/poppler-data` tag `POPPLER_DATA_0_4_12` `COPYING.gpl3`（补 N-08 缺失） |
| `poppler/poppler-data/{COPYING,COPYING.adobe,COPYING.gpl2,COPYING.gpl3,README}` | poppler-data 0.4.12 数据许可与说明 | poppler-data 0.4.12（`resources/poppler/share/poppler/`） | 前 4 项中 COPYING/COPYING.adobe/COPYING.gpl2/README 复制自随包目录（与上游 tag `POPPLER_DATA_0_4_12` 逐字节一致）；`COPYING.gpl3` 取自该 tag |
| `poppler/DLL-NOTICES.txt` | Poppler 运行时 12 exe + 131 DLL 的组件级归属与清单 | resources/poppler/bin/ | [29 份许可文本、来源及校验值](poppler/dll-licenses/INDEX.md) |
| [模型与资产核对表](runtime-assets/MODELS-AND-ASSETS.md) | PDF2ZH 缓存中仅随包提供 tiktoken o200k_base；版面模型、38 个字体及 146 个 cmap 按需下载 | R12 | 本地清点与上游声明 |
| `runtime-assets/DOWNLOADED-AT-RUNTIME.md` | 运行期按需下载、不随包的资产（字体/版面模型/cmap/CSL/tessdata）来源与许可说明 | R12 | 项目撰写 |

## 2. 上游复用项目许可副本（仓库根，不随包）

`licenses/upstream/` 归档了 9 个参考/改写来源项目的上游 LICENSE 原文（6 份 AGPL-3.0 + 3 份 MIT）及 `README.md`
（仓库 URL、默认分支、版本/tag、commit、获取日期、blob SHA-1 校验、本项目对应文件），详见该目录 README。

## 3. 复现下载命令（2026-12-27 实测均可访问）

```bash
# Tesseract 5.4.0 (Apache-2.0) / Leptonica 1.84.1 (BSD-2)
curl -sS -f -o resources/licenses/tesseract/LICENSE-tesseract.txt https://raw.githubusercontent.com/tesseract-ocr/tesseract/5.4.0/LICENSE
curl -sS -f -o resources/licenses/tesseract/LICENSE-leptonica.txt https://raw.githubusercontent.com/DanBloomberg/leptonica/1.84.1/leptonica-license.txt
# Poppler 26.09.0 COPYING (GPLv2) / poppler-data COPYING.gpl3 (GPLv3)
curl -sS -f -o resources/licenses/poppler/COPYING          https://gitlab.freedesktop.org/poppler/poppler/-/raw/poppler-26.09.0/COPYING
curl -sS -f -o resources/licenses/poppler/COPYING.gpl3     https://gitlab.freedesktop.org/poppler/poppler-data/-/raw/POPPLER_DATA_0_4_12/COPYING.gpl3
curl -sS -f -o resources/licenses/poppler/poppler-data/COPYING.gpl3 https://gitlab.freedesktop.org/poppler/poppler-data/-/raw/POPPLER_DATA_0_4_12/COPYING.gpl3
# 5 个缺许可 Python 包
curl -sS -f -o /tmp/ffmpy-LICENSE        https://raw.githubusercontent.com/Ch00k/ffmpy/1.0.0/LICENSE
curl -sS -f -o /tmp/gradio-LICENSE       https://raw.githubusercontent.com/gradio-app/gradio/gradio%405.35.0/LICENSE
curl -sS -f -o /tmp/tc-LICENSE            https://raw.githubusercontent.com/TencentCloud/tencentcloud-sdk-python/3.1.229/LICENSE
curl -sS -f -o /tmp/tc-LICENSE-3.1.129    https://raw.githubusercontent.com/TencentCloud/tencentcloud-sdk-python/3.1.129/LICENSE
# onnxruntime: 直接使用包内已有文件 resources/pdf2zh-runtime/python/Lib/site-packages/onnxruntime/LICENSE
#   （RECORD sha256=wlDWJ48LR6ZDn7dZKwi1ilXrn1NapJodtjIRw_mCtnQ，与上游 microsoft/onnxruntime main LICENSE 一致）
# 复制已有的 Python/poppler-data 文件
cp resources/pdf2zh-runtime/python/LICENSE.txt resources/licenses/pdf2zh-runtime/PYTHON-LICENSE.txt
cp resources/poppler/share/poppler/{COPYING,COPYING.gpl2,COPYING.adobe,README} resources/licenses/poppler/poppler-data/
```

`COPIED-LICENSES.txt` / `MISSING-PACKAGE-LICENSES.txt` / `requirements-lock.txt` 的生成方式见各自文件头说明
（只读遍历 `site-packages`，未改动任何第三方发行包文件）。

## 4. 自动检查与剩余缺口（2026-12-27 如实记录）

- `node scripts/audit/run-audit.mjs resources` 检查本目录必备文件是否存在、Python 包许可覆盖（dist-info 自带或集中归档映射）、poppler-data 线索。
- **5 个缺许可 Python 包的处置（2026-12-27 主线程更新）**：`ffmpy-1.0.0`、`gradio_client-1.10.4`、`onnxruntime-1.32.0`、
  `tencentcloud_sdk_python_common-3.1.229`、`tencentcloud_sdk_python_tmt-3.1.129` 的许可原文已集中归档在
  `pdf2zh-runtime/packages/<包名-版本>/LICENSE`，并由 `pdf2zh-runtime/package-license-map.json` 记录包名、版本、许可类型、
  相对路径、字节数、sha256 与来源；审计脚本对该映射做 PEP 503 名称归一化 + 版本一致性 + 文件存在/非空/哈希校验，
  **不修改第三方 `site-packages` 发行包目录**。映射缺失、版本不符、文件缺失或哈希不符都会被门禁拦截（已做负向验证）。
  汇总文本 `pdf2zh-runtime/MISSING-PACKAGE-LICENSES.txt` 仍保留作为阅读版（格式修正了 gradio_client 的来源行换行）。
- **其他缺口**：部分 DLL 版本、多许可分支、MSVC 再分发条件及 [LGPL 对应源码](SOURCE-OFFER.md) 待确认。版面模型权重与代码的许可声明不同，MaruBuri 和 cmap 许可仍待核。详见仓库 docs/compliance/06-dll-and-model-licenses.md；`license` 元数据缺陷的 CSV 校正（R13）未做；源文件头版权行补充（R5 剩余）与法务 L-2/L-3 未完成。
- 打包覆盖（2026-12-27 晚已确认）：`electron-builder.yml` 的 `files` 已包含 `resources/**`、`licenses/**`、`ACKNOWLEDGEMENTS.md`、`THIRD_PARTY_LICENSES.md`；重打包脚本已随包复制 `ACKNOWLEDGEMENTS.md` 与 `licenses/**`，`resources/licenses/**`（含 `*/dll-licenses/`）已进入 `app.asar`。`audit:resources` 当前不校验 `*/dll-licenses/` 与模型清单（是否纳入门禁由维护者决定）。
- 应用内「关于 → 第三方许可 / 源码获取」入口尚未实现（当前设置页/关于页没有对应面板，仅可打开随包目录），由主线程/维护者决定是否补。
