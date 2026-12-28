# 运行期按需下载、不随安装包分发的资产（runtime-assets）

- **整理日期**：2026-12-27（对应 R12 披露，`docs/compliance/03-runtime-licenses.md` §2.4）
- **说明**：下列资产由 BabelDOC / Cite Weave 在用户机器上**按需联网下载到用户目录**（如 `userData/pdf2zh-home`），
  **不在 Cite Weave 安装包内**，因此不构成随包再分发；若未来改为离线随包分发，必须重新逐项核对许可并附全文。

| 资产 | 大致体积 | 运行期来源 | 许可/条款（发布前需按实际下载文件最终确认） | 随包状态 |
|---|---|---|---|---|
| 版面分析模型 `doclayout_yolo_docstructbench_imgsz1024.onnx` | 约 75 MB | BabelDOC 从 GitHub / HuggingFace / ModelScope 下载（`DocLayout-YOLO-DocStructBench-onnx` 衍生） | 上游项目的模型许可（DocLayout-YOLO / 衍生仓库）**尚未核定**；不得在未核对前将其随包分发 | 不随包 |
| 字体文件（BabelDOC 翻译用字体集） | 约 254 MB | 同上，按需下载 | 多为 SIL OFL-1.1 等开放字体许可（以各字体自带许可为准） | 不随包 |
| cmap 数据 | 约 8 MB | 同上，按需下载 | 来自 PDF 相关开源数据（按上游包声明） | 不随包 |
| tiktoken BPE 编码缓存 | 约 3.6 MB | 已缓存于 `resources/pdf2zh-runtime/cache/babeldoc/tiktoken/`（1 个文件） | tiktoken：MIT | **随包（数据）**，见 `pdf2zh-runtime/COPIED-LICENSES.txt` 中 tiktoken 条目 |
| CSL 引文样式（10,800+ 样式） | 按需 | `zotero.org/styles/<id>`、`zotero.org/styles-files/styles.json`、jsDelivr/gcore 镜像、`raw.githubusercontent.com` | CC BY-SA 3.0（citation-style-language/styles） | 不随包（按需下载到用户目录、不修改样式内容） |
| CSL 语言包（locales） | 按需 | `citation-style-language/locales` | CC BY-SA 3.0 | 不随包 |
| Tesseract 其他语言模型 | 按需 | tessdata 官方仓库（用户自行放置） | Apache-2.0 | 不随包（仅 `chi_sim.traineddata`、`eng.traineddata` 随包；`osd.traineddata` 不随包） |

## 应用内应展示的说明（建议）

- 以上运行期下载资产来自其各自上游项目，版权归原作者所有；Cite Weave 不主张对其拥有权利。
- 下载行为发生在用户本地，用于 BabelDOC 版面分析/字体渲染与 CSL 引文排版；不需要这些功能时可离线使用其余功能。
- 如用户所在网络无法访问上述来源，可通过用户数据目录手工放置对应文件（以实际实现为准）。

## 尚未关闭的事项

- `doclayout_yolo_docstructbench_imgsz1024.onnx` 等模型的**具体许可与版本**需在对外发布前核对并留档（当前仅登记来源，未取得/验证许可原文）。
- 本文件不包含任何运行期下载资产的许可全文（因为不随包分发）。

## 核对结果（2026-12-27，compliance-dll-models；上文原表保留未改）

> 详细表格（来源 URL、是否随包、上游许可、义务、依据 URL/日期）见同目录 `MODELS-AND-ASSETS.md`。
> 核对方式：只读检查 `babeldoc/assets/assets.py`、`embedding_assets_metadata.py`、`const.py`、
> `src/main/pdf2zh/pdf2zhService.ts`、`electron-builder.yml`，并查询 GitHub / Hugging Face / ModelScope 官方元数据。

| 资产 | 实测/核对结果 | 是否随包 | 许可核对结论 |
|---|---|---|---|
| 版面模型 `doclayout_yolo_docstructbench_imgsz1024.onnx` | 75,324,598 字节（ModelScope files API）；BabelDOC 元数据校验值 sha3-256 `60be0612…e3cf2a`；来源：HF `wybxc/DocLayout-YOLO-DocStructBench-onnx`（转换自 `juliozhao/DocLayout-YOLO-DocStructBench`）、hf-mirror、ModelScope `AI-ModelScope/DocLayout-YOLO-DocStructBench-onnx`；落盘 `<userData>/pdf2zh-home/.cache/babeldoc/models/` | 否 | 权重仓库模型卡与 ModelScope 镜像均声明 **apache-2.0**；上游代码仓库 `opendatalab/DocLayout-YOLO` 为 **AGPL-3.0**（代码）。权重按 Apache-2.0 记录，**待法务确认** |
| 字体（BabelDOC-Assets） | 实测元数据含 **38 个 `.ttf`，合计 336.3 MB**（原表"约 254 MB"为旧估）；来源 GitHub `funstory-ai/BabelDOC-Assets` / HF `awwaawwa/BabelDOC-Assets` / hf-mirror / ModelScope，落盘 `.cache/babeldoc/fonts/` | 否 | BabelDOC-Assets 卡列明：Go Noto Universal — The Unlicense；Source Han、LXGW WenKai、Klee、Noto Sans/Serif — SIL OFL-1.1；`MaruBuri-Regular.ttf` 许可**未归纳、待确认** |
| cmap 数据 | 实测元数据含 **146 个 `.json`，合计 7.71 MB**；来源同上，落盘 `.cache/babeldoc/cmap/` | 否 | **未声明**：BabelDOC-Assets 仓库 `license: null`，README/数据集卡未提 cmap 许可 → 未核定 |
| tiktoken BPE 缓存 | 随包文件名 `fb374d419588a4632f3f557e76b4b70aebbca790` = `sha1("https://openaipublic.blob.core.windows.net/encodings/o200k_base.tiktoken")`，即 **o200k_base** 编码（3,613,922 字节，BabelDOC warmup 以 `encoding_for_model("gpt-4o")` 使用）；`extraResources` `filter '**/*'` 使其进入安装包 | **是**（仅此一项） | tiktoken 代码 MIT（`openai/tiktoken` LICENSE）；BPE 数据文件是否同样按 MIT 处理**待法务确认**；MIT 全文已在 `../pdf2zh-runtime/COPIED-LICENSES.txt`（tiktoken 0.14.0） |
| RapidOCR 表格检测模型 | BabelDOC 0.7.1 已退役该模型下载（仅写 `models/rapidocr-retired-dummy.txt`） | 否 | 不适用 |

**结论**：原表"发布前需按实际下载文件最终确认"中，版面模型与字体已获上游元数据依据（Apache-2.0 声明 / OFL-1.1 & Unlicense）；
仍待确认项为：① 权重 Apache-2.0 声明与代码 AGPL-3.0 的法务定性；② `cmap` 数据许可；③ `MaruBuri` 字体许可；④ tiktoken BPE 数据文件许可。
现状"不随包"不变；任何离线随包计划须先关闭上述 ①②③ 并补 Apache-2.0 / OFL-1.1 全文与版权声明。
