# 运行期下载资产与版面模型授权核查（MODELS-AND-ASSETS）

- **核查日期**：2026-12-27（compliance-dll-models）
- **范围**：BabelDOC / pdf2zh-next 在运行期按需下载的版面模型、字体、cmap、tiktoken 缓存；以及安装包 `resources/pdf2zh-runtime/cache/` 实际随包内容。
- **方法**：只读检查本地代码与元数据（未运行 python / 未启动应用 / 未改运行时代码）；上游许可与元数据通过官方 API / 页面 / raw 文件核对（GitHub API、Hugging Face API 与模型页、ModelScope API、raw.githubusercontent.com），获取日期均为 2026-12-27。
- **配套**：`DOWNLOADED-AT-RUNTIME.md`（原披露表，已追加核对结果）；`docs/compliance/06-dll-and-model-licenses.md`（结论与未解决项）。

## 1. 本机代码依据（只读）

| 位置 | 事实 |
|---|---|
| `resources/pdf2zh-runtime/python/Lib/site-packages/babeldoc/const.py` | `__version__ = "0.7.1"`；`CACHE_FOLDER = Path.home()/".cache"/"babeldoc"`；`TIKTOKEN_CACHE_DIR = CACHE_FOLDER/"tiktoken"`（模块导入时即 mkdir） |
| `babeldoc/assets/assets.py` `async_warmup()` | 先 `tiktoken.encoding_for_model("gpt-4o")`（→ `o200k_base`），再并发：`get_doclayout_onnx_model_path_async`、`download_all_fonts_async`、`download_all_cmaps_async`；每个文件写盘后用 `sha3_256` 校验，不符删除重试（3 次） |
| `babeldoc/assets/assets.py` `get_table_detection_rapidocr_model_path_async` | 表格检测 RapidOCR 模型**已退役**：仅写入 `models/rapidocr-retired-dummy.txt`，不再下载任何 RapidOCR 模型 |
| `babeldoc/assets/embedding_assets_metadata.py` | `DOC_LAYOUT_ONNX_MODEL_URL`（huggingface / hf-mirror / modelscope 三源）；`DOCLAYOUT_YOLO_DOCSTRUCTBENCH_IMGSZ1024ONNX_SHA3_256 = 60be061226930524958b5465c8c04af3d7c03bcb0beb66454f5da9f792e3cf2a`；`FONT_METADATA_URL` 与 `FONT_URL_BY_UPSTREAM`（github / huggingface / hf-mirror / modelscope）；`CMAP_URL_BY_UPSTREAM`（同上）；`TIKTOKEN_CACHES`（1 个键）；`EMBEDDING_FONT_METADATA`（38 个 ttf）；`CMAP_METADATA`（146 个 json） |
| `src/main/pdf2zh/pdf2zhService.ts:273-331` | `prepareBabeldocHome()`：把 `USERPROFILE`/`HOME` 设为 `app.getPath('userData')/pdf2zh-home`，`XDG_CACHE_HOME=home/.cache`；若随包 `cache/babeldoc` 已含完整字体+模型则首次复制，否则交由 BabelDOC warmup 下载；`hasBabeldocAssets()` 检查 `fonts/*.ttf` 与 `models/doclayout_yolo_docstructbench_imgsz1024.onnx` |
| `electron-builder.yml:24-28` | `extraResources: from resources/pdf2zh-runtime to pdf2zh-runtime, filter '**/*'` → 该目录全部文件随安装包进入 `resources/pdf2zh-runtime/` |
| `resources/pdf2zh-runtime/cache/`（实测） | **仅** `babeldoc/tiktoken/fb374d419588a4632f3f557e76b4b70aebbca790`（3,613,922 字节）；无 `fonts/`、`models/`、`cmap/` |

## 2. 模型 / 资产清单

| 模型 / 资产 | 运行期来源（实际 URL / 仓库） | 是否随包 | 上游许可 | 义务 | 依据 URL / 日期 |
|---|---|---|---|---|---|
| 版面分析模型 `doclayout_yolo_docstructbench_imgsz1024.onnx`（75,324,598 字节，ModelScope files API；BabelDOC 校验值 sha3-256 `60be0612…e3cf2a`） | ① HuggingFace `https://huggingface.co/wybxc/DocLayout-YOLO-DocStructBench-onnx/resolve/main/doclayout_yolo_docstructbench_imgsz1024.onnx?download=true`<br>② hf-mirror 同路径<br>③ ModelScope `https://www.modelscope.cn/models/AI-ModelScope/DocLayout-YOLO-DocStructBench-onnx/resolve/master/doclayout_yolo_docstructbench_imgsz1024.onnx`<br>落到 `<userData>/pdf2zh-home/.cache/babeldoc/models/` | **否** | **权重**：原始仓库 `juliozhao/DocLayout-YOLO-DocStructBench`（HF）模型卡 `license: apache-2.0`；ONNX 转换仓库 `wybxc/DocLayout-YOLO-DocStructBench-onnx`（HF）`license: apache-2.0`、`base_model: juliozhao/DocLayout-YOLO-DocStructBench`；ModelScope 镜像 `License = apache-2.0`、ReadMe "Converted from juliozhao/DocLayout-YOLO-DocStructBench"。<br>**代码仓库** `opendatalab/DocLayout-YOLO`（GitHub）为 `AGPL-3.0`（代码许可，与权重模型卡声明不同） | 不随包分发 → 当前不触发 Apache-2.0 的随包署名/NOTICE 义务；宜在关于页/首次下载提示标明模型来源与许可。若将来随包：保留版权与许可声明、附 Apache-2.0 全文与 NOTICE（如有）、标注修改。权重许可最终以法务确认为准（见 §3） | GitHub `api.github.com/repos/opendatalab/DocLayout-YOLO`（license AGPL-3.0）；HF `huggingface.co/api/models/juliozhao/DocLayout-YOLO-DocStructBench`（sha `8c3299a3…`，tags `license:apache-2.0`）；HF `huggingface.co/api/models/wybxc/DocLayout-YOLO-DocStructBench-onnx`（sha `ee7c3d74…`，`license:apache-2.0`，`base_model:juliozhao/…`）；ModelScope `api/v1/models/AI-ModelScope/DocLayout-YOLO-DocStructBench-onnx`（License `apache-2.0`）与 `repo/files`（onnx 75,324,598 B，sha256 `fece9af0…5b21`）。均 2026-12-27 |
| 字体 38 个 `.ttf`（合计 336.3 MB；`GoNotoKurrent`×2、`SourceHan{Sans,Serif}*`×18、`LXGWWenKai*`×5、`NotoSans/Serif`×8、`KleeOne`×1、`MaruBuri`×1 等） | ① GitHub `raw.githubusercontent.com/funstory-ai/BabelDOC-Assets/refs/heads/main/fonts/<name>`<br>② HF `datasets/awwaawwa/BabelDOC-Assets/resolve/main/fonts/<name>?download=true`<br>③ hf-mirror 同路径<br>④ ModelScope `datasets/awwaawwa/BabelDOCAssets`<br>落到 `<userData>/pdf2zh-home/.cache/babeldoc/fonts/` | **否** | BabelDOC-Assets README / HF 数据集卡 "Fonts and Licenses" 所列：Go Noto Universal → **The Unlicense**；Source Han（Pal3love/Source-Han-TrueType）→ **SIL OFL-1.1**；LXGW WenKai GB/TC → **OFL-1.1**；Klee（fontworks-fonts/Klee）→ **OFL-1.1**；Noto Sans/Serif → **OFL-1.1**；MaruBuri（fonts-archive/MaruBuri）→ 指向其仓库 README「라이선스」节，**未归纳为标准许可，待确认** | 不随包 → 当前无 OFL 随包附文义务；若将来随包或离线包分发：每个 OFL 字体须随附版权声明与 OFL-1.1 全文，不得单独出售字体；Unlicense 无署名义务；MaruBuri 先确认许可 | `raw.githubusercontent.com/funstory-ai/BabelDOC-Assets/main/README.md`；`huggingface.co/datasets/awwaawwa/BabelDOC-Assets`（页面 "Fonts and Licenses" 节）；`api.github.com/repos/funstory-ai/BabelDOC-Assets`（license: null）。2026-12-27 |
| cmap 数据 146 个 `.json`（合计 7.71 MB） | 同上四个源的 `cmap/<name>`；落到 `<userData>/pdf2zh-home/.cache/babeldoc/cmap/` | **否** | **未声明**：BabelDOC-Assets GitHub 仓库 `license: null`，README 与 HF 数据集卡只列字体许可，未说明 cmap 数据来源与许可（BabelDOC 项目自行维护的编码映射数据，来源待上游确认） | 许可未核定；不随包 → 当前不构成随包再分发。若将来随包须先确认许可 | `api.github.com/repos/funstory-ai/BabelDOC-Assets`（license: null；根目录含 `cmap/`、`cmap_metadata.json`）；README 同上。2026-12-27 |
| tiktoken BPE 缓存 `fb374d419588a4632f3f557e76b4b70aebbca790`（3,613,922 字节） | 该键名 = `sha1("https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken")`（本机重算一致）→ 即 `o200k_base` 编码文件；BabelDOC warmup 用 `encoding_for_model("gpt-4o")` 触发；tiktoken 读取 `TIKTOKEN_CACHE_DIR` 命中随包缓存 | **是**：`resources/pdf2zh-runtime/cache/babeldoc/tiktoken/fb374d…`，经 `extraResources **/*` 进入安装包 `resources/pdf2zh-runtime/` | tiktoken 代码：**MIT**（`openai/tiktoken` LICENSE，Copyright (c) 2022 OpenAI, Shantanu Jain）；BPE 数据文件由 OpenAI 公开托管，tiktoken 仓库未对数据文件单独声明不同许可（是否同样按 MIT 处理建议法务确认） | 随包分发：保留 tiktoken MIT 许可文本（已在 `resources/licenses/pdf2zh-runtime/COPIED-LICENSES.txt` 的 tiktoken 0.14.0 条目）；声明该数据为 tiktoken `o200k_base` 编码文件 | 本地 sha1 计算；`raw.githubusercontent.com/openai/tiktoken/main/LICENSE`；`babeldoc/assets/embedding_assets_metadata.py` 的 `TIKTOKEN_CACHES`。2026-12-27 |
| RapidOCR 表格检测模型 | 无（已退役，仅写 dummy 文件 `rapidocr-retired-dummy.txt`） | 否 | 不适用 | 无 | `babeldoc/assets/assets.py`（本机只读），2026-12-27 |

> 说明：CSL 样式/locales、其他 tessdata 语言模型属于本项目其他功能的运行期下载，不在本次 BabelDOC 资产核查范围，仍见 `DOWNLOADED-AT-RUNTIME.md`。

## 3. 结论

1. **随包现状**：安装包里与 BabelDOC 相关的运行期资产**只有** tiktoken 的 `o200k_base` 缓存文件（3.6 MB，`resources/pdf2zh-runtime/cache/babeldoc/tiktoken/`），因为 `electron-builder.yml` 的 `extraResources` 以 `filter: '**/*'` 整体打包 `resources/pdf2zh-runtime`。版面模型、38 个字体（336.3 MB）、146 个 cmap（7.71 MB）均**不在安装包内**，由 BabelDOC 首次翻译时下载到用户目录 `<userData>/pdf2zh-home/.cache/babeldoc/{models,fonts,cmap}`，并带 sha3-256 校验。
2. **版面模型许可**：原始权重仓库（HF `juliozhao/DocLayout-YOLO-DocStructBench`）、ONNX 转换仓库（HF `wybxc/DocLayout-YOLO-DocStructBench-onnx`）与 ModelScope 镜像 `AI-ModelScope/DocLayout-YOLO-DocStructBench-onnx` 的元数据均声明 **apache-2.0**；而代码仓库 `opendatalab/DocLayout-YOLO` 为 **AGPL-3.0**。本报告按"权重以模型卡声明为准"记录为 Apache-2.0，**该区分与适用范围（权重 vs 代码、ONNX 转换是否衍生作品）待法务确认**。原 `DOWNLOADED-AT-RUNTIME.md` 中"模型许可尚未核定"的表述据此更新。
3. **字体许可**：BabelDOC-Assets 卡/README 明确列出：Unlicense（Go Noto Universal）、OFL-1.1（Source Han、LXGW WenKai、Klee、Noto Sans/Serif）；`MaruBuri` 仅给链接未给标准名，**待确认**。
4. **cmap 许可**：BabelDOC-Assets 未声明 cmap 数据许可（GitHub license: null，README 未提），**未核定**。
5. **风险**：① 不随包 → 当前无 Apache-2.0 / OFL 随包附文义务，但应用未向用户展示模型与字体的来源/许可（仅显示下载进度）；② 若未来改为离线随包（把 `cache/babeldoc` 塞回安装包），将触发 Apache-2.0（版权/NOTICE）、OFL-1.1（版权声明+全文）、以及 cmap 许可未明的阻塞，**不得在未逐项核对前随包**；③ 运行期从第三方源下载依赖网络与上游可用性，BabelDOC 以 sha3-256 校验缓解完整性问题，但未固定源站版本（HF/ModelScope 镜像可被上游更新）；④ tiktoken BPE 数据文件许可未单独声明，建议按 tiktoken 项目（MIT）标注并请法务确认。
6. **建议动作**：
   - 法务确认：DocLayout-YOLO 权重 Apache-2.0 声明与代码 AGPL-3.0 的关系；tiktoken `o200k_base` 数据文件许可。
   - 向 BabelDOC 维护方/上游确认：`BabelDOC-Assets` 的 `cmap` 数据来源与许可、`MaruBuri-Regular.ttf` 的许可。
   - 应用内「首次下载提示 / 关于 → 第三方许可」补充说明：版面模型来自 DocLayout-YOLO（Apache-2.0 声明），字体来自 BabelDOC-Assets（OFL-1.1 / Unlicense），tiktoken 为 MIT。
   - 保持"不随包"策略；如调整，按 §2 义务列逐项重评并补全文。
