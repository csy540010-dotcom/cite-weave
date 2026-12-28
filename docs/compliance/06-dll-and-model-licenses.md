# 06 DLL 许可全文补齐与运行期版面模型授权核查（compliance-dll-models，2026-12-27）

- **范围**：① `resources/tesseract/`（`tesseract.exe` + 51 个 DLL）与 `resources/poppler/bin/`（12 个 exe + 131 个 DLL）的逐二进制归属与上游许可全文归档；② BabelDOC / pdf2zh-next 运行期下载的版面模型、字体、cmap、tiktoken 缓存的授权与"是否随包"核查。
- **方法**：只读清点（PE `VersionInfo`、二进制内嵌字符串、既有 `DLL-NOTICES.txt` / `03-runtime-licenses.md` 记录；只读检查 `babeldoc` 代码与 `electron-builder.yml`）；上游许可原文与元数据经 `curl` 取自官方仓库 / 官方发布包 raw 地址与 GitHub / Hugging Face / ModelScope 官方 API（2026-12-27）。**未编造任何许可文本、版本号或归属**；无法判定者标「未判定」，无法确认者列入未确认表。
- **可写范围**：仅 `resources/licenses/{tesseract,poppler,runtime-assets}/**`、`docs/compliance/06-dll-and-model-licenses.md` 及 `03`/`05` 的追加小节。**未改** `src/**`、`package.json`、`electron-builder.yml`、`.gitignore`、`.acceptance/**`、`build/**`、`dist/**`、`out/**`、`scripts/audit/run-audit.mjs`、`resources/tesseract/**`、`resources/poppler/**`、`resources/pdf2zh-runtime/**`、`resources/licenses/README.md`、`resources/licenses/THIRD-PARTY-NOTICES.txt`；未构建/打包、未启动或终止 `cite-weave.exe`、未运行任何随包二进制、未执行 git 写操作。
- **配套产物**：
  - `resources/licenses/tesseract/dll-licenses/`：39 个许可 `.txt`（合计 449,985 字节）+ `INDEX.md`（26,538 字节）
  - `resources/licenses/poppler/dll-licenses/`：29 个许可 `.txt`（合计 349,302 字节）+ `INDEX.md`（48,582 字节）
  - `resources/licenses/tesseract/DLL-NOTICES.txt`、`resources/licenses/poppler/DLL-NOTICES.txt`：原文保留，末尾分别追加第四 / 第五节索引
  - `resources/licenses/runtime-assets/MODELS-AND-ASSETS.md`（新增）；`resources/licenses/runtime-assets/DOWNLOADED-AT-RUNTIME.md`（原文保留，末尾追加核对结果）

## 1. DLL / 二进制清点与归属结论

| 目录 | 二进制 | 归属结论 | 上游项目数（取得许可全文） | 版本可判定 | 版本未判定 |
|---|---|---|---|---|---|
| `resources/tesseract/` | 1 exe + 51 DLL = **52** | **52/52 全部可归入明确上游项目**（0 个归属不明） | **39** 个（39 份 `.txt`，其中 tesseract / leptonica 复用 `../LICENSE-tesseract.txt`、`../LICENSE-leptonica.txt` 同内容副本） | 26 个（其中 Leptonica 1.84.1、ICU 75 沿用既有记录，其余 24 个由 PE 版本资源或内嵌串直接判定） | 13 个：libb2、brotli、bzip2、libdatrie、libdeflate、libffi、giflib、graphite2、libthai、libwebp、libLerc、zlib、GCC 运行库（仅判得含 `gcc-13.2.0`/`gcc-14.1.0` 构建串，精确版本未判定） |
| `resources/poppler/bin/` | 12 exe + 131 DLL = **143** | **143/143 全部可归属**：12 exe + 3 DLL 为 Poppler 26.09.0；其余 128 个 DLL 中 73 个为开源三方组件、13 个为 Microsoft VC 运行库（专有可再分发）、45 个为 `api-ms-win-*` Windows API 转发存根（非独立第三方作品） | **29** 个开源项目（29 份 `.txt`，含 Poppler 本体 GPL） | 17 个：Poppler 26.09.0、OpenSSL 3.6.4、libcurl 8.22.0、ICU 78.3、FreeType 2.14.3、GLib 2.90.0、libtiff 4.7.2、libpng 1.6.58、libjpeg-turbo 3.2.0、zlib 1.3.2、zstd 1.5.7、liblzma 5.8.3、Expat 2.8.1、libssh2 1.11.1、lcms2 2.19.0、MIT Kerberos KfW 4.1-prerelease、gettext libintl 0.22.5 | 12 个：cairo、libdeflate、libffi、fontconfig、graphite2、harfbuzz、libiconv/libcharset、LERC、bzip2、openjpeg、PCRE2、pixman |

- 版本判定依据（详见两份 `INDEX.md` §1）：PE `VersionInfo`（如 OpenSSL、GLib、FreeType、Pango、libtiff、zlib、curl、libssh2、lcms2、liblzma、lz4、libiconv、libintl）、二进制内嵌串（如 `libpng version 1.6.43/1.6.58`、`libjpeg-turbo version 3.0.3`、`cairo-1.18.0`、`harfbuzz-8.5.0`、`pixman-0.43.4`、`fontconfig-2.15.0`、`expat_2.6.2`、`libarchive 3.7.4`、`JBIG-KIT 2.1`、`5.4.0.20240606`、`26.09.0`）。无版本资源且无可判定内嵌串者一律「未判定」，未根据文件名 ABI 号猜测版本。
- 关键更正 / 新证据：
  - Tesseract 版本由 `libtesseract-5.dll` 与 `tesseract.exe` 内嵌串 `5.4.0.20240606` 确认；Poppler 由 `poppler.dll` 内嵌串 `26.09.0` 确认；OpenSSL 3.3.1（tesseract 目录）与 3.6.4（poppler 目录）为两份不同版本，分别取对应 tag 的 `LICENSE.txt`；
  - `libgcc_s_seh-1.dll` / `libstdc++-6.dll` 内同时含 GCC 13.2.0 与 14.1.0 的构建串（MSYS2 多版本目标文件混合），故只报"含构建串"，不报单一版本；
  - pango 的 `COPYING` 实为 GNU Library General Public License **v2** 文本，归档文件名因此定为 `LGPL-2.0-or-later-pango.txt`（非 2.1）；
  - `libiconv` 的库许可在官方 tarball 的 `COPYING.LIB`（LGPL-2.1），根 `COPYING` 是 GPLv3（程序部分），归档取 `COPYING.LIB`。

## 2. 许可全文归档（68 个文件，全部取自上游官方地址）

- `resources/licenses/tesseract/dll-licenses/`：**39 个 `.txt` + `INDEX.md`**（目录合计 476,523 字节）。
- `resources/licenses/poppler/dll-licenses/`：**29 个 `.txt` + `INDEX.md`**（目录合计 397,884 字节）。
- 每个文件的**来源 URL、参考 tag、获取日期（2026-12-27）、字节数、sha256** 均逐条写入各自 `INDEX.md` §2；拼接文件（cairo 3 文件、freetype 2 文件、libjpeg-turbo 2 文件、GCC 运行时 2 文件）逐段标注 `===== 上游文件: <路径> =====` 并逐条给出上游文件 sha256。
- 来源站点：`raw.githubusercontent.com`（多数）、`gitlab.freedesktop.org`（cairo / fontconfig / pixman / poppler）、`gitlab.com`（libtiff）、`ftp.gnu.org`（libiconv 1.17 官方 tarball 内 `COPYING.LIB`）、`www.cl.cam.ac.uk`（jbigkit 2.2 官方 tarball 内 `COPYING`）、`sourceforge.net/p/giflib`（giflib 官方仓库 `COPYING`）。
- 特殊取舍：
  - bzip2：上游 `libarchive/bzip2` 默认分支 `COPYING`（tag 路径 404，已如实记录为 master 分支）；
  - ICU：tesseract 用 `release-75-1`、poppler 用 `release-78.3`（与 PE 版本一致）；
  - krb5：取 `krb5/krb5` 默认分支 `NOTICE`（MIT 许可正文 + 项目内第三方声明，65,139 字节）；
  - OpenSSL 3.3.1 与 3.6.4 的 `LICENSE.txt` 字节相同（10,175），仍分别按各自 tag 取得；
  - 多许可未替项目"选定"分支，归档全部相关文本并在 INDEX 注明二选一。

## 3. 运行期模型 / 运行期下载资产授权核查结论（详见 `resources/licenses/runtime-assets/MODELS-AND-ASSETS.md`）

1. **实际随包内容**：`electron-builder.yml` 以 `extraResources: resources/pdf2zh-runtime → pdf2zh-runtime, filter '**/*'` 整体打包；实测 `resources/pdf2zh-runtime/cache/babeldoc/` 仅含 `tiktoken/fb374d419588a4632f3f557e76b4b70aebbca790`（3,613,922 字节）。该键名 = `sha1("https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken")`（本机重算吻合），即 **o200k_base** 编码文件（BabelDOC `warmup()` 通过 `encoding_for_model("gpt-4o")` 使用）。**字体、版面模型、cmap 均不随包**。
2. **版面模型 `doclayout_yolo_docstructbench_imgsz1024.onnx`**（75,324,598 字节；BabelDOC 校验 sha3-256 `60be0612…e3cf2a`）：
   - 运行期三源：HF `wybxc/DocLayout-YOLO-DocStructBench-onnx`、hf-mirror、ModelScope `AI-ModelScope/DocLayout-YOLO-DocStructBench-onnx`；`babeldoc/assets/assets.py` 下载到 `<userData>/pdf2zh-home/.cache/babeldoc/models/`（`Home` 被主进程重定向到 `userData/pdf2zh-home`）。
   - 上游许可事实：HF `juliozhao/DocLayout-YOLO-DocStructBench` 模型卡 `license: apache-2.0`；HF `wybxc/DocLayout-YOLO-DocStructBench-onnx` `license: apache-2.0` 且 `base_model: juliozhao/…`；ModelScope 镜像 `License = apache-2.0`、"Converted from juliozhao/…"；**代码仓库** `opendatalab/DocLayout-YOLO` 为 **AGPL-3.0**。
   - 结论：权重按模型卡声明记录为 **Apache-2.0**；"权重 Apache-2.0 vs 代码 AGPL-3.0"的区分及 ONNX 转换是否构成衍生作品**待法务确认**。因不随包，当前不触发 Apache-2.0 随包署名/NOTICE 义务。
3. **字体**：BabelDOC-Assets 元数据含 **38 个 `.ttf`、336.3 MB**（原披露"约 254 MB"为旧估）；来源 GitHub `funstory-ai/BabelDOC-Assets`、HF `awwaawwa/BabelDOC-Assets`、hf-mirror、ModelScope。BabelDOC-Assets README / HF 数据集卡 "Fonts and Licenses"：Go Noto Universal → The Unlicense；Source Han（Pal3love/Source-Han-TrueType）→ SIL OFL-1.1；LXGW WenKai GB/TC → OFL-1.1；Klee → OFL-1.1；Noto Sans/Serif → OFL-1.1；**MaruBuri → 仅给仓库 README「라이선스」链接，未归纳为标准许可，待确认**。
4. **cmap**：**146 个 `.json`、7.71 MB**；BabelDOC-Assets 仓库 `license: null`，README / 数据集卡未声明 cmap 数据许可 → **未核定**（不随包）。
5. **其他**：RapidOCR 表格检测模型在 BabelDOC 0.7.1 已退役（仅写 `rapidocr-retired-dummy.txt`），不再下载；CSL 样式/locales 与其他 tessdata 语言模型不属本次 BabelDOC 资产范围，仍见 `DOWNLOADED-AT-RUNTIME.md` 原表。

## 4. 未解决项与建议动作

| 编号 | 事项 | 现状 | 建议 / 责任方 |
|---|---|---|---|
| M-1 | DocLayout-YOLO 权重许可定性 | 模型卡/镜像声明 apache-2.0；代码仓库 AGPL-3.0；未取得法务意见 | 法务确认；确认前不得对外宣称"权重已确认 Apache-2.0 无义务" |
| M-2 | tiktoken BPE 数据文件（o200k_base）许可 | tiktoken 代码 MIT；数据文件未单独声明 | 法务确认按 MIT 标注是否足够；在 NOTICE 中写明 `o200k_base` 来自 tiktoken/OpenAI |
| M-3 | BabelDOC-Assets `cmap` 数据许可 | 未声明（license: null） | 向 BabelDOC 维护方确认来源与许可；**确认前不得随包** |
| M-4 | `MaruBuri-Regular.ttf` 许可 | 仅链接，未归纳 | 核对 fonts-archive/MaruBuri 许可原文后再判断（当前不随包） |
| M-5 | 打包来源 SBOM / 包版本清单 | 未取得；DLL 归属依靠文件名 + PE 版本资源 + 内嵌串；tesseract 目录 13 个项目、poppler 目录 12 个项目版本「未判定」 | 向打包来源索取 SBOM 或在 `docs/` 登记构建命令与 MSYS2/vcpkg 包版本 |
| M-6 | 多许可项目未选定分支 | cairo（LGPL-2.1-only/MPL-1.1）、freetype（FTL/GPLv2）、graphite2（LGPL-2.1+/MPL/GPLv2+） | 在对外声明中书面选定分支（建议 cairo→LGPL-2.1、freetype→FTL、graphite2→LGPL-2.1-or-later）并由法务确认 |
| M-7 | LGPL 组件源码提供未进入 `SOURCE-OFFER.md` | 本目录新增的 LGPL 项目（cairo、libdatrie、fribidi、libthai、glib、girepository、graphite2、libiconv/libcharset、libintl、pango）对应版本源码归档地址未写入 `resources/licenses/SOURCE-OFFER.md` | 维护者/主线程按两份 INDEX 的参考版本补入 `SOURCE-OFFER.md`（LGPL 要求可替换 DLL 与对应源码） |
| M-8 | MSVC 运行库再分发条款 | poppler 目录 13 个 MSVC/UCRT DLL 为专有可再分发组件，未附 Microsoft 许可全文 | 法务确认随 VS 可再分发清单分发并保留微软声明（参考 https://visualstudio.microsoft.com/license-terms/） |
| M-9 | `psl-5.dll` / `krbcc64.dll` 归属证据 | 无 PE 版本资源，按同批 MIT Kerberos for Windows 组件归类 | 打包来源确认属 KfW 4.1 发行包 |
| M-10 | 根索引未同步 | `resources/licenses/README.md`、`resources/licenses/THIRD-PARTY-NOTICES.txt` 仍写"DLL 级许可全文未附、模型许可未核定" | 二者不在本 agent 可写范围，请主线程更新指向 `*/dll-licenses/INDEX.md` 与 `runtime-assets/MODELS-AND-ASSETS.md` |

## 5. 门禁实测（只读）

- `node scripts/audit/run-audit.mjs resources` → **exit 0**（`✔ audit:resources 通过`）；输出中与 DLL/模型相关的提示仅为既有说明行：`· 已存在 resources/poppler/share/poppler/COPYING（仅覆盖 poppler-data 编码数据，不覆盖 resources/poppler/bin 本体）`。该脚本当前不检查 `*/dll-licenses/` 或模型清单，是否把它纳入门禁由主线程决定。
- 未修改 `scripts/audit/run-audit.mjs`；未执行任何 git 写操作。
