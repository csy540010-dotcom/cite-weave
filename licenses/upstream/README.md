# licenses/upstream — 上游复用项目 LICENSE 原文副本

- **归档日期**：2026-12-27
- **用途**：`THIRD_PARTY_LICENSES.md` 第 2、3 节披露的复用/参考来源项目，其上游仓库 `LICENSE` 原文的逐字节副本，
  供源码公开、审计与发布包附带时使用（对应风险项 R5 / N-04）。
- **原则**：本目录文件均为上游原文，未做任何改写；获取后以 Git blob SHA-1（`sha1("blob <字节数>\0" + 内容)`）
  与 GitHub API `/repos/{owner}/{repo}/license` 返回的 `sha` 逐一核对一致。中文说明仅写在本 README，不写入副本。

## 1. 清单

| 副本文件 | 组件 | 上游仓库 | 默认分支 | 版本 / tag（获取时最新） | 获取时默认分支最新 commit | 许可 | 字节数 | 文件 blob SHA-1 | 本项目对应文件 |
|---|---|---|---|---|---|---|---|---|---|
| `jasminum-LICENSE` | Jasminum | <https://github.com/l0o0/jasminum> | `main` | Release `v1.1.49`（本地清单原参考 1.1.48） | `745131068513bd305f6de37b34005bceed852989`（2026-12-26，`chore: release v1.1.49`） | AGPL-3.0 | 34520 | `dbbe3558157f5861bff35dcb37b328b679b0ccfd` | `src/main/metadata/providers/chinese/pubScholarProvider.ts`、`ncpssdProvider.ts`、`cnkiProvider.ts`、`yiigleProvider.ts`、`aiMetadataProvider.ts`、`chineseMetadataProvider.ts`（见 `THIRD_PARTY_LICENSES.md` §2） |
| `zotero-reference-LICENSE` | Zotero Reference（Ethereal Reference） | <https://github.com/MuiseDestiny/zotero-reference> | `bootstrap` | Release `1.8.36` | `4a64b65a3ad18e2d98dc2aaad93dffa8f03fde27`（2024-09-23） | AGPL-3.0 | 34520 | `dbbe3558157f5861bff35dcb37b328b679b0ccfd` | `src/renderer/src/reading/pdfNavigation.ts`（分栏阅读顺序 / 条目切分思路） |
| `zotero-reference-linker-LICENSE` | zotero-reference-linker | <https://github.com/ottersem/zotero-reference-linker> | `main` | Release `v0.9.7` | `9423c0bae60c933337983fed8d874ff54343cac6`（2026-09-05） | MIT（Copyright (c) 2026 Seungmin Park） | 1070 | `5d69b7b5b2c79d547cdcc53eead43175b0a6da8d` | `src/renderer/src/reading/pdfNavigation.ts`（编号连续性校验思路） |
| `reference-guard-LICENSE` | Reference Guard | <https://github.com/liangliu-nlp/reference-guard> | `main` | Release `v0.3.4` | `b737f6ef96f0803dfd4e07a9612d3eba8b5fe05d`（2026-11-18） | MIT（Copyright (c) 2026 Reference Guard contributors） | 1085 | `f0282e6898d443147986f39b33e3dac89bcf0aa0` | `src/renderer/src/reading/readerAnnotationHit.ts`（按点命中最小标注矩形思路） |
| `zotero-style-LICENSE` | zotero-style | <https://github.com/MuiseDestiny/zotero-style> | `ethereal` | 最新 tag `6.0.8`；latest release 为 `download-guide`（非版本 tag） | `ca397ac7d53b51dc0f0c5b25f7ccf3d8aa987cbf`（2026-11-28） | AGPL-3.0 | 34520 | `dbbe3558157f5861bff35dcb37b328b679b0ccfd` | `src/main/journal/easyScholarApi.ts`（期刊指标字段映射 / 调用方式参考） |
| `easyscholar-mcp-LICENSE` | easyscholar-mcp | <https://github.com/tanskeran/easyscholar-mcp> | `main` | Release `v0.2.0` | `4fded3ae6bab217bd1aa9c74d84f4557575bcded`（2026-11-15） | MIT（Copyright (c) 2026 tanskeran） | 1066 | `06aa915736edb8edc17c1d356ce7b23a4c7d82f9` | `src/main/journal/easyScholarApi.ts`（字段映射 / 名称变体 / 限流思路） |
| `zotero-updateifsE-LICENSE` | zotero-updateifsE | <https://github.com/redleafnew/zotero-updateifsE> | `bootstrap` | Release `v0.23.0` | `10b7a18ee07f742eb580e86df92a5ba14f65f8ae`（2026-12-22，`chore(publish): release v0.23.0`） | AGPL-3.0 | 34520 | `dbbe3558157f5861bff35dcb37b328b679b0ccfd` | `src/main/journal/easyScholarApi.ts`（仅参考 issue 讨论中的接口返回样例，未复制代码） |
| `llm-for-zotero-LICENSE` | LLM-for-Zotero | <https://github.com/yilewang/llm-for-zotero> | `main` | 本地夹具 manifest 记录 `3.9.24`；获取时 latest release `v3.9.24`、最新 tag `v3.9.25-beta.3` | `8c66baf873bd799b27ed5a5edd2fef91aff28cb4`（2026-12-26） | AGPL-3.0 | 34520 | `dbbe3558157f5861bff35dcb37b328b679b0ccfd` | `src/main/ai/aiClient.ts`（多协议适配思路参考，独立实现）；`src/renderer/src/settings/SettingsPage.tsx`（致谢条目） |
| `zotero-ocr-LICENSE` | zotero-ocr | <https://github.com/UB-Mannheim/zotero-ocr> | `master` | Release `0.9.7.1`（引用时代码未记录具体版本） | `d6a907e432db907f3d4f8a24fc33db01b5d4a760`（2026-12-20，`Release 0.9.7.1`） | AGPL-3.0 | 34520 | `dbbe3558157f5861bff35dcb37b328b679b0ccfd` | `src/main/metadata/nativeOcrService.ts`、`src/main/metadata/popplerService.ts`（OCR 调用方式与默认参数参考） |

> 6 份 AGPL 副本的 blob SHA-1 均为 `dbbe3558…`（即与仓库根 `LICENSE` 相同的 GNU AGPL v3 全文，34520 字节）；
> 3 份 MIT 副本为各自版权行不同的 MIT 文本（上方已列版权行原文）。

## 2. 获取方式（可复现命令）

获取日期均为 **2026-12-27**；GitHub 元数据通过 `https://api.github.com/repos/{owner}/{repo}`、
`/license`、`/commits?per_page=1`、`/releases/latest`、`/tags` 只读查询。

### 2.1 本地已有副本（直接复制，未联网）

```bash
# 来源：验收阶段已下载到 .acceptance/plugins-research/*/LICENSE（.acceptance/ 已被 .gitignore 忽略，不入公开仓库）
cp .acceptance/plugins-research/zotero-reference/LICENSE        licenses/upstream/zotero-reference-LICENSE
cp .acceptance/plugins-research/zotero-reference-linker/LICENSE licenses/upstream/zotero-reference-linker-LICENSE
cp .acceptance/plugins-research/reference-guard/LICENSE         licenses/upstream/reference-guard-LICENSE
```

三份复制后计算 blob SHA-1 与上游 `/license` API 返回值一致（见上表），证明本地副本与上游原文相同。

### 2.2 从 GitHub 官方仓库 raw 地址下载（2026-12-27）

```bash
curl -sS -f -o licenses/upstream/jasminum-LICENSE           https://raw.githubusercontent.com/l0o0/jasminum/main/LICENSE
curl -sS -f -o licenses/upstream/zotero-style-LICENSE       https://raw.githubusercontent.com/MuiseDestiny/zotero-style/ethereal/LICENSE
curl -sS -f -o licenses/upstream/easyscholar-mcp-LICENSE    https://raw.githubusercontent.com/tanskeran/easyscholar-mcp/main/LICENSE
curl -sS -f -o licenses/upstream/zotero-updateifsE-LICENSE  https://raw.githubusercontent.com/redleafnew/zotero-updateifsE/bootstrap/LICENSE
curl -sS -f -o licenses/upstream/llm-for-zotero-LICENSE     https://raw.githubusercontent.com/yilewang/llm-for-zotero/main/LICENSE
curl -sS -f -o licenses/upstream/zotero-ocr-LICENSE         https://raw.githubusercontent.com/UB-Mannheim/zotero-ocr/master/LICENSE
```

> 注意默认分支并非都是 `main`：`zotero-reference`、`zotero-updateifsE` 为 `bootstrap`，`zotero-style` 为 `ethereal`，
> `zotero-ocr` 为 `master`。若要锁定到上表 commit 而非分支头，把 URL 中的分支名替换为 commit SHA 即可
> （例如 `https://raw.githubusercontent.com/UB-Mannheim/zotero-ocr/d6a907e432db907f3d4f8a24fc33db01b5d4a760/LICENSE`）。
> 上表 commit 为获取当日各仓库默认分支最新提交；上游后续更新不会改变已归档副本。

### 2.3 本地校验（Node，零依赖）

```bash
node -e "
const fs=require('fs'),crypto=require('crypto');
for(const f of fs.readdirSync('licenses/upstream').filter(x=>x!=='README.md').sort()){
  const b=fs.readFileSync('licenses/upstream/'+f);
  const h=crypto.createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex');
  console.log(f, b.length, h);
}"
```

期望输出与上表「字节数 / 文件 blob SHA-1」两列一致。

## 3. 许可结论与说明

- Jasminum（AGPL-3.0-or-later）、zotero-reference（AGPL-3.0）、zotero-style（AGPL-3.0）、zotero-updateifsE（AGPL-3.0）、
  LLM-for-Zotero（AGPL-3.0）、zotero-ocr（AGPL-3.0）与本项目 AGPL-3.0-or-later 方向兼容；
  zotero-reference-linker、reference-guard、easyscholar-mcp 为 MIT，保留版权与许可声明即可。
- 本目录仅归档上游 LICENSE 原文；复用范围、修改说明与「仅参考思路/独立实现」的证据见
  `THIRD_PARTY_LICENSES.md` 第 2、3 节与 `docs/compliance/02-code-provenance.md`（P-01~P-18）。
- 源码文件头补充版权/许可标识属代码改动（R5 剩余项，见 `docs/compliance/05-remediation-status.md`），本轮未改 `src/**`。
- 自动检查：`node scripts/audit/run-audit.mjs licenses` 要求本目录 9 份文件名齐全且存在本 `README.md`。
