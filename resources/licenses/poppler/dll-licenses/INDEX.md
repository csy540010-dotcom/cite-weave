# resources/poppler/bin/dll-licenses — Poppler 运行时随附二进制许可全文索引

- **整理日期**：2026-12-27（compliance-dll-models 核对：只读清点二进制 + 从上游官方地址取得许可原文并校验）
- **范围**：`resources/poppler/bin/`：12 个 exe 与 131 个 DLL（其中 45 个为 `api-ms-win-*` Windows API 转发 DLL）
- **取证方式**：① PE 版本资源（`Get-Item <dll>` 的 `VersionInfo`，由独立命令读取，未运行任何二进制）；② 二进制内嵌字符串（`grep -aoE`）；③ 既有核查记录（`../DLL-NOTICES.txt`、`docs/compliance/03-runtime-licenses.md`）。三者都未给出确定版本者一律标「未判定」，不猜测。
- **许可原文**：全部取自各项目**官方仓库 / 官方发布包**的原始地址（`raw.githubusercontent.com`、`gitlab.freedesktop.org`、`gitlab.com`、`ftp.gnu.org`、`cl.cam.ac.uk`、`sourceforge.net` giflib 官方仓库），获取日期 2026-12-27；未改写原文。多文件许可按上游文件顺序拼接，每段以 `===== 上游文件: <路径> =====` 开头。
- **校验值**：§2 列出每个许可文件的字节数、`sha256` 与逐条来源 URL（及每条上游文件的 sha256）；拼接文件的 sha256 为拼接结果。
- **配套**：`../DLL-NOTICES.txt`（组件归属声明，已追加指向本目录的说明）；`docs/compliance/06-dll-and-model-licenses.md`（结论与未解决项）。

## 1. 二进制 → 上游项目 → 版本 → 许可 → 许可全文

| 二进制（相对 `resources/poppler/bin/`） | 字节 | 上游项目 | 版本（证据） | 许可 | 许可全文 |
|---|---:|---|---|---|---|
| `Lerc.dll` | 548,864 | LERC（Lerc.dll） | 未判定 | Apache-2.0 | [`Apache-2.0-lerc.txt`](./Apache-2.0-lerc.txt) |
| `api-ms-win-core-console-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-console-l1-2-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-datetime-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-debug-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-errorhandling-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-fibers-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-fibers-l1-1-1.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-file-l1-1-0.dll` | 27,008 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-file-l1-2-0.dll` | 22,888 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-file-l2-1-0.dll` | 22,912 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-handle-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-heap-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-interlocked-l1-1-0.dll` | 22,888 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-kernel32-legacy-l1-1-1.dll` | 22,888 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-libraryloader-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-localization-l1-2-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-memory-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-namedpipe-l1-1-0.dll` | 22,888 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-processenvironment-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-processthreads-l1-1-0.dll` | 22,912 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-processthreads-l1-1-1.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-profile-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-rtlsupport-l1-1-0.dll` | 22,888 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-string-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-synch-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-synch-l1-2-0.dll` | 22,888 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-sysinfo-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-sysinfo-l1-2-0.dll` | 22,912 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-timezone-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-core-util-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-conio-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-convert-l1-1-0.dll` | 26,992 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-environment-l1-1-0.dll` | 22,912 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-filesystem-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-heap-l1-1-0.dll` | 22,872 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-locale-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-math-l1-1-0.dll` | 31,064 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-multibyte-l1-1-0.dll` | 31,064 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-private-l1-1-0.dll` | 76,120 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-process-l1-1-0.dll` | 22,896 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-runtime-l1-1-0.dll` | 26,968 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-stdio-l1-1-0.dll` | 26,968 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-string-l1-1-0.dll` | 26,968 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-time-l1-1-0.dll` | 22,912 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `api-ms-win-crt-utility-l1-1-0.dll` | 22,912 | Windows API 转发 DLL（`api-ms-win-core-*` 30 个 + `api-ms-win-crt-*` 15 个，共 45 个） | — | 不适用（Windows/UCRT API 集转发存根，非独立第三方作品） | — |
| `cairo-gobject.dll` | 28,160 | cairo（cairo/gobject/script-interpreter） | 未判定 | LGPL-2.1-only OR MPL-1.1（二选一） | [`LGPL-2.1-OR-MPL-1.1-cairo.txt`](./LGPL-2.1-OR-MPL-1.1-cairo.txt) |
| `cairo-script-interpreter.dll` | 136,704 | cairo（cairo/gobject/script-interpreter） | 未判定 | LGPL-2.1-only OR MPL-1.1（二选一） | [`LGPL-2.1-OR-MPL-1.1-cairo.txt`](./LGPL-2.1-OR-MPL-1.1-cairo.txt) |
| `cairo.dll` | 1,040,896 | cairo（cairo/gobject/script-interpreter） | 未判定 | LGPL-2.1-only OR MPL-1.1（二选一） | [`LGPL-2.1-OR-MPL-1.1-cairo.txt`](./LGPL-2.1-OR-MPL-1.1-cairo.txt) |
| `charset.dll` | 12,800 | GNU libiconv / libcharset | 未判定（许可文本取自 libiconv 1.17） | LGPL-2.1（库部分 COPYING.LIB） | [`LGPL-2.1-libiconv.txt`](./LGPL-2.1-libiconv.txt) |
| `comerr64.dll` | 21,504 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `concrt140.dll` | 374,200 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `deflate.dll` | 177,664 | libdeflate | 未判定 | MIT | [`MIT-libdeflate.txt`](./MIT-libdeflate.txt) |
| `expat.dll` | 266,752 | Expat | 2.8.1（PE VersionInfo 2.8.1.0） | MIT | [`MIT-expat.txt`](./MIT-expat.txt) |
| `ffi-8.dll` | 31,232 | libffi | 未判定（ABI 8） | MIT | [`MIT-libffi.txt`](./MIT-libffi.txt) |
| `fontconfig-1.dll` | 452,096 | fontconfig | 未判定（许可文本取自 fontconfig 2.15.0） | MIT（fontconfig COPYING） | [`MIT-fontconfig.txt`](./MIT-fontconfig.txt) |
| `freetype.dll` | 684,032 | FreeType | 2.14.3（PE VersionInfo） | FTL 或 GPLv2（双许可，二选一） | [`FTL-OR-GPLv2-freetype.txt`](./FTL-OR-GPLv2-freetype.txt) |
| `gio-2.0-0.dll` | 1,622,016 | GLib（glib/gio/gmodule/gobject/gthread/girepository） | 2.90.0（PE VersionInfo；`girepository-2.0-0.dll` 无版本资源，属 GLib 组件） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `girepository-2.0-0.dll` | 138,240 | GLib（glib/gio/gmodule/gobject/gthread/girepository） | 2.90.0（PE VersionInfo；`girepository-2.0-0.dll` 无版本资源，属 GLib 组件） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `glib-2.0-0.dll` | 1,359,872 | GLib（glib/gio/gmodule/gobject/gthread/girepository） | 2.90.0（PE VersionInfo；`girepository-2.0-0.dll` 无版本资源，属 GLib 组件） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `gmodule-2.0-0.dll` | 19,968 | GLib（glib/gio/gmodule/gobject/gthread/girepository） | 2.90.0（PE VersionInfo；`girepository-2.0-0.dll` 无版本资源，属 GLib 组件） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `gobject-2.0-0.dll` | 320,512 | GLib（glib/gio/gmodule/gobject/gthread/girepository） | 2.90.0（PE VersionInfo；`girepository-2.0-0.dll` 无版本资源，属 GLib 组件） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `graphite2.dll` | 131,072 | Graphite2 | 未判定 | LGPL-2.1-or-later（上游 COPYING 同时说明可选 MPL 或 GPLv2+） | [`LGPL-2.1-or-later-graphite2.txt`](./LGPL-2.1-or-later-graphite2.txt) |
| `gssapi64.dll` | 397,824 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `gthread-2.0-0.dll` | 10,752 | GLib（glib/gio/gmodule/gobject/gthread/girepository） | 2.90.0（PE VersionInfo；`girepository-2.0-0.dll` 无版本资源，属 GLib 组件） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `harfbuzz-cairo.dll` | 36,864 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `harfbuzz-gobject.dll` | 91,136 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `harfbuzz-gpu.dll` | 171,520 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `harfbuzz-icu.dll` | 13,824 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `harfbuzz-raster.dll` | 86,528 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `harfbuzz-subset.dll` | 1,261,056 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `harfbuzz-vector.dll` | 128,000 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `harfbuzz.dll` | 1,192,960 | HarfBuzz（harfbuzz + cairo/gobject/gpu/icu/raster/subset/vector） | 未判定（许可文本取自 HarfBuzz 8.5.0 tag） | MIT（Old MIT） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `iconv.dll` | 1,086,464 | GNU libiconv / libcharset | 未判定（许可文本取自 libiconv 1.17） | LGPL-2.1（库部分 COPYING.LIB） | [`LGPL-2.1-libiconv.txt`](./LGPL-2.1-libiconv.txt) |
| `icudt.dll` | 1,024 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icudt78.dll` | 33,110,528 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icuin.dll` | 4,221,952 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icuin78.dll` | 4,221,952 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icuio.dll` | 272,384 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icuio78.dll` | 272,384 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icutest.dll` | 262,144 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icutest78.dll` | 262,144 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icutu.dll` | 581,120 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icutu78.dll` | 581,120 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icuuc.dll` | 2,728,448 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `icuuc78.dll` | 2,728,448 | ICU（icudt/icuin/icuuc/icuio/icutu/icutest，含 78 版与无版本号转发 DLL） | 78.3（PE VersionInfo `78, 3, 0, 0`） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `intl-8.dll` | 224,256 | GNU gettext（libintl） | 0.22.5（PE VersionInfo） | LGPL-2.1-or-later（COPYING.LIB） | [`LGPL-2.1-or-later-gettext-libintl.txt`](./LGPL-2.1-or-later-gettext-libintl.txt) |
| `jpeg8.dll` | 694,784 | libjpeg-turbo（jpeg8 / turbojpeg） | 3.2.0（内嵌串 `version 3.2.0`；`jpeg8.dll` PE FileVersion `8,3,2,0` 为 libjpeg API 8 兼容层） | IJG + BSD-3-Clause + Zlib | [`IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt`](./IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt) |
| `k5sprt64.dll` | 165,376 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `kfwlogon.dll` | 36,864 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `krb5_64.dll` | 1,226,240 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `krbcc64.dll` | 112,640 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `lcms2.dll` | 581,632 | Little CMS（lcms2） | 2.19.0.0（PE VersionInfo） | MIT | [`MIT-lcms2.txt`](./MIT-lcms2.txt) |
| `leashw64.dll` | 152,576 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `libbz2.dll` | 77,824 | bzip2 / libbzip2 | 未判定 | bzip2 许可（BSD 类） | [`bzip2-LICENSE.txt`](./bzip2-LICENSE.txt) |
| `libcrypto-3-x64.dll` | 7,434,240 | OpenSSL（libcrypto / libssl） | 3.6.4（PE VersionInfo；内嵌串 `OpenSSL 3.6.4 25 Aug 2026`） | Apache-2.0 | [`Apache-2.0-openssl.txt`](./Apache-2.0-openssl.txt) |
| `libcurl.dll` | 795,136 | libcurl | 8.22.0（PE VersionInfo；内嵌串 `libcurl 8.22.0`） | curl 许可（MIT/X 类） | [`curl-LICENSE.txt`](./curl-LICENSE.txt) |
| `libexpat.dll` | 266,752 | Expat | 2.8.1（PE VersionInfo 2.8.1.0） | MIT | [`MIT-expat.txt`](./MIT-expat.txt) |
| `liblzma.dll` | 188,416 | XZ Utils（liblzma） | 5.8.3（PE VersionInfo） | 0BSD（liblzma） | [`0BSD-xz.txt`](./0BSD-xz.txt) |
| `libpng16.dll` | 198,656 | libpng | 1.6.58（内嵌串 `libpng version 1.6.58`） | libpng-2.0 | [`libpng-2.0-libpng.txt`](./libpng-2.0-libpng.txt) |
| `libssh2.dll` | 260,608 | libssh2 | 1.11.1（PE VersionInfo） | BSD-3-Clause | [`BSD-3-Clause-libssh2.txt`](./BSD-3-Clause-libssh2.txt) |
| `libssl-3-x64.dll` | 1,320,960 | OpenSSL（libcrypto / libssl） | 3.6.4（PE VersionInfo；内嵌串 `OpenSSL 3.6.4 25 Aug 2026`） | Apache-2.0 | [`Apache-2.0-openssl.txt`](./Apache-2.0-openssl.txt) |
| `libtiff.dll` | 504,320 | libtiff（libtiff.dll / tiff.dll） | 4.7.2（PE VersionInfo；内嵌串 `LIBTIFF, Version 4.7.2`） | libtiff 许可（BSD 类） | [`libtiff-LICENSE.txt`](./libtiff-LICENSE.txt) |
| `libzstd.dll` | 657,408 | Zstandard（libzstd.dll / zstd.dll） | 1.5.7（PE VersionInfo） | BSD-3-Clause | [`BSD-3-Clause-zstd.txt`](./BSD-3-Clause-zstd.txt) |
| `msvcp140.dll` | 643,512 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `msvcp140_1.dll` | 35,768 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `msvcp140_2.dll` | 274,872 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `msvcp140_atomic_wait.dll` | 57,792 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `msvcp140_codecvt_ids.dll` | 31,160 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `openjp2.dll` | 360,448 | OpenJPEG（openjp2） | 未判定 | BSD-2-Clause | [`BSD-2-Clause-openjpeg.txt`](./BSD-2-Clause-openjpeg.txt) |
| `pcre2-16.dll` | 566,272 | PCRE2（pcre2-8/16/32/posix） | 未判定 | BSD-3-Clause | [`BSD-3-Clause-pcre2.txt`](./BSD-3-Clause-pcre2.txt) |
| `pcre2-32.dll` | 545,280 | PCRE2（pcre2-8/16/32/posix） | 未判定 | BSD-3-Clause | [`BSD-3-Clause-pcre2.txt`](./BSD-3-Clause-pcre2.txt) |
| `pcre2-8.dll` | 603,648 | PCRE2（pcre2-8/16/32/posix） | 未判定 | BSD-3-Clause | [`BSD-3-Clause-pcre2.txt`](./BSD-3-Clause-pcre2.txt) |
| `pcre2-posix.dll` | 13,824 | PCRE2（pcre2-8/16/32/posix） | 未判定 | BSD-3-Clause | [`BSD-3-Clause-pcre2.txt`](./BSD-3-Clause-pcre2.txt) |
| `pdfattach.exe` | 23,040 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdfdetach.exe` | 47,104 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdffonts.exe` | 26,112 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdfimages.exe` | 52,736 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdfinfo.exe` | 66,048 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdfseparate.exe` | 24,064 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdftocairo.exe` | 160,256 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdftohtml.exe` | 134,144 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdftoppm.exe` | 50,176 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdftops.exe` | 48,640 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdftotext.exe` | 71,680 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pdfunite.exe` | 39,936 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `pixman-1-0.dll` | 600,064 | Pixman | 未判定（许可文本取自 pixman-0.43.4） | MIT | [`MIT-pixman.txt`](./MIT-pixman.txt) |
| `poppler-cpp.dll` | 178,688 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `poppler-glib.dll` | 457,728 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `poppler.dll` | 6,739,968 | Poppler（本体 + cpp/glib 绑定 + 12 个命令行工具） | 26.09.0（`poppler.dll` 内嵌串 `26.09.0`；既有 `pdftotext version 26.09.0` 记录，见 ../DLL-NOTICES.txt） | GPL（上游 COPYING 为 GPLv2 文本；v2-only 或 or-later 待法务 L-2 确认） | [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) |
| `psl-5.dll` | 77,312 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `tiff.dll` | 504,320 | libtiff（libtiff.dll / tiff.dll） | 4.7.2（PE VersionInfo；内嵌串 `LIBTIFF, Version 4.7.2`） | libtiff 许可（BSD 类） | [`libtiff-LICENSE.txt`](./libtiff-LICENSE.txt) |
| `turbojpeg.dll` | 1,165,312 | libjpeg-turbo（jpeg8 / turbojpeg） | 3.2.0（内嵌串 `version 3.2.0`；`jpeg8.dll` PE FileVersion `8,3,2,0` 为 libjpeg API 8 兼容层） | IJG + BSD-3-Clause + Zlib | [`IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt`](./IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt) |
| `ucrtbase.dll` | 1,362,264 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `vcamp140.dll` | 417,728 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `vccorlib140.dll` | 350,648 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `vcomp140.dll` | 212,920 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `vcruntime140.dll` | 178,616 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `vcruntime140_1.dll` | 50,112 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `vcruntime140_threads.dll` | 38,840 | Microsoft Visual C++ 运行库（MSVC Redistributable） | 14.51.36247.0（PE VersionInfo）；`ucrtbase.dll` 10.0.26100.4654 | 专有（非开源）：受 Microsoft Visual Studio 可再分发组件许可约束，未附许可全文（见 §3） | —（见 §3） |
| `xpprof64.dll` | 54,784 | MIT Kerberos for Windows（KfW：krb5/k5sprt/gssapi/comerr/kfwlogon/leashw/xpprof/krbcc/psl） | KfW 4.1-prerelease（PE VersionInfo，多数 DLL）；`psl-5.dll`、`krbcc64.dll` 无版本资源，按同批 KfW 组件归类 | MIT | [`MIT-krb5.txt`](./MIT-krb5.txt) |
| `zlib.dll` | 90,624 | zlib（zlib.dll） | 1.3.2（PE VersionInfo；内嵌串 `deflate 1.3.2`） | Zlib | [`Zlib-zlib.txt`](./Zlib-zlib.txt) |
| `zstd.dll` | 657,408 | Zstandard（libzstd.dll / zstd.dll） | 1.5.7（PE VersionInfo） | BSD-3-Clause | [`BSD-3-Clause-zstd.txt`](./BSD-3-Clause-zstd.txt) |

## 2. 许可全文文件、来源 URL 与校验值

| 许可文件 | 字节 | sha256（成品文件） | 上游来源 URL | 上游 tag / 版本说明 | 获取日期 | 上游文件 sha256 / 字节 |
|---|---:|---|---|---|---|---|
| [`0BSD-xz.txt`](./0BSD-xz.txt) | 3,119 | `616a3ad264ce29b8f1cb97e53037b139d406899ca8d1f799651e17bfa09830b8` | https://raw.githubusercontent.com/tukaani-project/xz/v5.8.3/COPYING | xz 5.8.3 | 2026-12-27 | 616a3ad264ce29b8… / 3,119 B |
| [`Apache-2.0-lerc.txt`](./Apache-2.0-lerc.txt) | 9,198 | `77a8b761727c75e2167b15bfdf61b2c0bcf8792271228bebe80779106ad00671` | https://raw.githubusercontent.com/Esri/lerc/master/LICENSE | tag/分支 `master` | 2026-12-27 | 77a8b761727c75e2… / 9,198 B |
| [`Apache-2.0-openssl.txt`](./Apache-2.0-openssl.txt) | 10,175 | `7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a` | https://raw.githubusercontent.com/openssl/openssl/openssl-3.6.4/LICENSE.txt | OpenSSL 3.6.4 | 2026-12-27 | 7d5450cb2d142651… / 10,175 B |
| [`BSD-2-Clause-openjpeg.txt`](./BSD-2-Clause-openjpeg.txt) | 2,112 | `a6af136f3e15038a666b61f376612a07d9a4e48cb7c01adbf3e33b3f14ab49b6` | https://raw.githubusercontent.com/uclouvain/openjpeg/master/LICENSE | tag/分支 `master` | 2026-12-27 | a6af136f3e15038a… / 2,112 B |
| [`BSD-3-Clause-libssh2.txt`](./BSD-3-Clause-libssh2.txt) | 1,959 | `f7f9633cf9ff2f1333f3d7ce46973a8716a4d2a2815ad56f30d437d5fea7bafe` | https://raw.githubusercontent.com/libssh2/libssh2/libssh2-1.11.1/COPYING | libssh2 1.11.1 | 2026-12-27 | f7f9633cf9ff2f13… / 1,959 B |
| [`BSD-3-Clause-pcre2.txt`](./BSD-3-Clause-pcre2.txt) | 3,477 | `030087e2e8dd7c1bdd26057d25d4ded8f45bbf01ad458d68665ad04b8b0fbedf` | https://raw.githubusercontent.com/PCRE2Project/pcre2/pcre2-10.44/LICENCE | tag/分支 `pcre2-10.44` | 2026-12-27 | 030087e2e8dd7c1b… / 3,477 B |
| [`BSD-3-Clause-zstd.txt`](./BSD-3-Clause-zstd.txt) | 1,549 | `7055266497633c9025b777c78eb7235af13922117480ed5c674677adc381c9d8` | https://raw.githubusercontent.com/facebook/zstd/v1.5.7/LICENSE | tag/分支 `v1.5.7` | 2026-12-27 | 7055266497633c90… / 1,549 B |
| [`FTL-OR-GPLv2-freetype.txt`](./FTL-OR-GPLv2-freetype.txt) | 24,817 | `e4219748913a59902306448ebab7a18c0b2ea2b171c06ef149f8efbdbc3fc30c` | https://raw.githubusercontent.com/freetype/freetype/VER-2-14-3/docs/FTL.TXT<br>https://raw.githubusercontent.com/freetype/freetype/VER-2-14-3/docs/GPLv2.TXT | FreeType 2.14.3 | 2026-12-27 | 5a5ee54c5001bbad… / 6,743 B<br>c4120c6752c910c2… / 17,994 B |
| [`GPL-2.0-poppler.txt`](./GPL-2.0-poppler.txt) | 17,987 | `ab15fd526bd8dd18a9e77ebc139656bf4d33e97fc7238cd11bf60e2b9b8666c6` | 随包既有副本 `resources/licenses/poppler/COPYING` | Poppler 26.09.0; https://gitlab.freedesktop.org/poppler/poppler/-/raw/poppler-26.09.0/COPYING | 2026-12-27 | ab15fd526bd8dd18… / 17,987 B |
| [`IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt`](./IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt) | 18,964 | `4f42fcf379d06d3003e16fa46245b6bbc2c5af159f557ba19c38af7a3ceeae57` | https://raw.githubusercontent.com/libjpeg-turbo/libjpeg-turbo/3.2.0/LICENSE.md<br>https://raw.githubusercontent.com/libjpeg-turbo/libjpeg-turbo/3.2.0/README.ijg | libjpeg-turbo 3.2.0 | 2026-12-27 | ba6bceebcba0fdd3… / 6,077 B<br>75815e3bf6484201… / 12,799 B |
| [`LGPL-2.1-OR-MPL-1.1-cairo.txt`](./LGPL-2.1-OR-MPL-1.1-cairo.txt) | 53,983 | `82eff218c68679076067e86bbf6c5dc1641a3990ed713d138276f6ad0a2d5de5` | https://gitlab.freedesktop.org/cairo/cairo/-/raw/1.18.0/COPYING<br>https://gitlab.freedesktop.org/cairo/cairo/-/raw/1.18.0/COPYING-LGPL-2.1<br>https://gitlab.freedesktop.org/cairo/cairo/-/raw/1.18.0/COPYING-MPL-1.1 | cairo 1.18.0 (版本以该 tag 文本为准; binary 版本未判定) | 2026-12-27 | 67228a9f7c5f9b67… / 1,576 B<br>9e9e8608c4cdda51… / 26,533 B<br>53692a2ed6c6a2c6… / 25,755 B |
| [`LGPL-2.1-libiconv.txt`](./LGPL-2.1-libiconv.txt) | 26,530 | `dc626520dcd53a22f727af3ee42c770e56c97a64fe3adb063799d8ab032fe551` | 随包既有副本 `resources/licenses/poppler/C:/Users/Administrator/AppData/Local/Temp/cw_lic/libiconv-COPYING.LIB` | libiconv 1.17 (also charset.dll) | 2026-12-27 | dc626520dcd53a22… / 26,530 B |
| [`LGPL-2.1-or-later-gettext-libintl.txt`](./LGPL-2.1-or-later-gettext-libintl.txt) | 26,545 | `3fe5361f24b7c49ba12911c08f5a33f9cb18871d95d9fb881f5b8a4793e04288` | https://raw.githubusercontent.com/autotools-mirror/gettext/v0.22.5/gettext-runtime/intl/COPYING.LIB | gettext 0.22.5 libintl | 2026-12-27 | 3fe5361f24b7c49b… / 26,545 B |
| [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) | 25,967 | `fa6f36630bb1e0c571d34b2bbdf188d08495c9dbf58f28cac112f303fc1f58fb` | https://raw.githubusercontent.com/GNOME/glib/2.90.0/LICENSES/LGPL-2.1-or-later.txt | GLib 2.90.0 | 2026-12-27 | fa6f36630bb1e0c5… / 25,967 B |
| [`LGPL-2.1-or-later-graphite2.txt`](./LGPL-2.1-or-later-graphite2.txt) | 1,235 | `2c272829ff23f182c8bf7ea12fedea69b0ae148663123ed5240c117cb129c9c1` | https://raw.githubusercontent.com/silnrsi/graphite/master/COPYING | tag/分支 `master` | 2026-12-27 | 2c272829ff23f182… / 1,235 B |
| [`MIT-expat.txt`](./MIT-expat.txt) | 1,144 | `31b15de82aa19a845156169a17a5488bf597e561b2c318d159ed583139b25e87` | https://raw.githubusercontent.com/libexpat/libexpat/R_2_8_1/expat/COPYING | Expat 2.8.1 | 2026-12-27 | 31b15de82aa19a84… / 1,144 B |
| [`MIT-fontconfig.txt`](./MIT-fontconfig.txt) | 8,616 | `51a51aa9823704fd90bccc616cdd17ebabb5b2b3e9cbde886ca02c7002288067` | https://gitlab.freedesktop.org/fontconfig/fontconfig/-/raw/2.15.0/COPYING | tag/分支 `2.15.0` | 2026-12-27 | 51a51aa9823704fd… / 8,616 B |
| [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) | 1,971 | `ba8f810f2455c2f08e2d56bb49b72f37fcf68f1f4fade38977cfd7372050ad64` | https://raw.githubusercontent.com/harfbuzz/harfbuzz/8.5.0/COPYING | HarfBuzz (tag 8.5.0; binary 版本未判定) | 2026-12-27 | ba8f810f2455c2f0… / 1,971 B |
| [`MIT-krb5.txt`](./MIT-krb5.txt) | 65,139 | `a11085f3471c71bead67a61038d45cb60b306434ccaaaeef2f59ffb4b474077e` | https://raw.githubusercontent.com/krb5/krb5/master/NOTICE | MIT Kerberos (krb5 master NOTICE) | 2026-12-27 | a11085f3471c71be… / 65,139 B |
| [`MIT-lcms2.txt`](./MIT-lcms2.txt) | 1,080 | `6dbd60437f8ef91d8de1f08ad75882547fd4931bfcc3566a0735f28db1484d31` | https://raw.githubusercontent.com/mm2/Little-CMS/lcms2.19/LICENSE | Little CMS 2.19 | 2026-12-27 | 6dbd60437f8ef91d… / 1,080 B |
| [`MIT-libdeflate.txt`](./MIT-libdeflate.txt) | 1,052 | `5d246dd2537307b80fed9ba5fdddf5d0fe7a8f023393a071182b9daed56b40fe` | https://raw.githubusercontent.com/ebiggers/libdeflate/v1.20/COPYING | tag/分支 `v1.20` | 2026-12-27 | 5d246dd2537307b8… / 1,052 B |
| [`MIT-libffi.txt`](./MIT-libffi.txt) | 1,132 | `67894089811f93fca47a76f85e017da6f8582d4ba0905963c6e0f1ad6df7a195` | https://raw.githubusercontent.com/libffi/libffi/v3.4.6/LICENSE | tag/分支 `v3.4.6` | 2026-12-27 | 67894089811f93fc… / 1,132 B |
| [`MIT-pixman.txt`](./MIT-pixman.txt) | 2,087 | `fac9270f0987b96ff4533fca3548c633e02083cbba4a0172a3b149b2e4019793` | https://gitlab.freedesktop.org/pixman/pixman/-/raw/pixman-0.43.4/COPYING | tag/分支 `pixman-0.43.4` | 2026-12-27 | fac9270f0987b96f… / 2,087 B |
| [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) | 27,718 | `e55522d81edc687a341a4411e0776e54ca654e90147f354a90458aaced4116af` | https://raw.githubusercontent.com/unicode-org/icu/release-78.3/LICENSE | ICU 78.3 | 2026-12-27 | e55522d81edc687a… / 27,718 B |
| [`Zlib-zlib.txt`](./Zlib-zlib.txt) | 1,002 | `e32ff4e00d9d94930537635291da39e7e612703334bf6fde8c7f1686fe8a45a2` | https://raw.githubusercontent.com/madler/zlib/v1.3.2/LICENSE | zlib 1.3.2 | 2026-12-27 | e32ff4e00d9d9493… / 1,002 B |
| [`bzip2-LICENSE.txt`](./bzip2-LICENSE.txt) | 1,895 | `452871c08826ffb38b1a77960f23ef9c4b8b457887c3a6b691b7d42e882426e3` | https://raw.githubusercontent.com/libarchive/bzip2/master/COPYING | bzip2 master (default branch) | 2026-12-27 | 452871c08826ffb3… / 1,895 B |
| [`curl-LICENSE.txt`](./curl-LICENSE.txt) | 1,088 | `82f2f4427d6545ee5aaac4f0b80428da6cc8ba41c2cf5da3a03680ec327b9681` | https://raw.githubusercontent.com/curl/curl/curl-8_22_0/COPYING | curl 8.22.0 | 2026-12-27 | 82f2f4427d6545ee… / 1,088 B |
| [`libpng-2.0-libpng.txt`](./libpng-2.0-libpng.txt) | 5,345 | `bdb0a645ea18c60507d0368379b1ac5474b92255fcc2d115e07486a7672ba526` | https://raw.githubusercontent.com/pnggroup/libpng/v1.6.58/LICENSE | libpng 1.6.58 | 2026-12-27 | bdb0a645ea18c605… / 5,345 B |
| [`libtiff-LICENSE.txt`](./libtiff-LICENSE.txt) | 2,416 | `0e27c2382d7b8147972bbb746e04059a1152c8d0fda9d03ef1399d1a433c4ade` | https://gitlab.com/libtiff/libtiff/-/raw/v4.7.2/LICENSE.md | libtiff 4.7.2 | 2026-12-27 | 0e27c2382d7b8147… / 2,416 B |

> 注：单文件条目时「上游文件 sha256」即该文件自身的 sha256（成品文件与之相同）；多文件拼接条目（cairo、freetype、libjpeg-turbo、GCC 运行时）成品 sha256 为拼接后结果，逐条上游文件校验值列于最后一列。

## 3. 未确认 / 需进一步确认项

| 项 | 说明 | 建议 |
|---|---|---|
| 构建来源（SBOM） | 归属依据文件名、PE 版本资源与内嵌字符串；多数 DLL 带 MSVC 14.51.36247.0 运行库或 GLib/ICU 等 PE 版本资源，但**未取得打包时的构建清单/SBOM**（无法确认具体 vcpkg/MSYS2 包版本与编译选项） | 向打包来源索取 SBOM 并登记构建命令 |
| 版本未判定（归属明确、版本未知） | cairo、libdeflate、libffi、fontconfig、graphite2、harfbuzz、libiconv/charset、LERC、bzip2、openjpeg、PCRE2、pixman | 许可文本取自对应上游项目（部分取自已判定版本 tag，见 §2「上游 tag」列）；如需逐版本归档，按打包来源版本重取 |
| `psl-5.dll` / `krbcc64.dll` 归属 | 两者无 PE 版本资源；`psl-5.dll` 按同批 KfW DLL 归类为 MIT Kerberos（Path Service Library），`krbcc64.dll` 与 KfW 凭据缓存 DLL 一致 | 打包来源确认两者确属 KfW 4.1 发行包 |
| MSVC 运行库再分发 | 未附 Microsoft 许可全文，需确认随 VS 可再分发组件清单分发并保留微软声明 | 在声明中注明 Microsoft Visual C++ Redistributable 条款并附官方许可条款页面（https://visualstudio.microsoft.com/license-terms/）；由法务确认 |
| Poppler 许可版本（L-2） | GPLv2-only 或 or-later 未定 | 法务确认后决定是否保留 `../COPYING.gpl3` 及对应源码提供条款 |
| 双许可未选定 | cairo、freetype、graphite2 未选定许可分支 | 在对外声明中明确所选分支 |
| LGPL 组件源码提供 | cairo/glib/graphite2/libiconv/libintl/freetype 等对应版本源码归档地址未写入 `../SOURCE-OFFER.md` | 维护者按本 INDEX 的参考版本补齐 |

## 4. 备注

- **Poppler 本体**：许可全文见 `GPL-2.0-poppler.txt`（与 `../COPYING` 相同，取自 `poppler-26.09.0` tag）；上游 COPYING 为 GPLv2 文本，`v2-only` 或 `or-later` 及聚合方式待法务确认（L-2），可选 GPLv3 全文见 `../COPYING.gpl3`。
- **LGPL / 多许可组件**：cairo（LGPL-2.1-only 或 MPL-1.1）、glib/gio/gobject/gmodule/gthread/girepository（LGPL-2.1-or-later）、graphite2（LGPL-2.1-or-later，可选 MPL/GPLv2+）、libiconv/libcharset（LGPL-2.1）、libintl（LGPL-2.1-or-later）、freetype（FTL 或 GPLv2）均以独立 DLL 形式随包，用户可替换；对应源码链接/要约待补入 `../SOURCE-OFFER.md`。
- **HarfBuzz**：上游 `COPYING` 为 "Old MIT" 文本，适用于 `harfbuzz*.dll` 全部 8 个模块。
- **MIT Kerberos（KfW）**：`MIT-krb5.txt` 取自 `krb5/krb5` 默认分支 `NOTICE`（65,139 字节，除 MIT 许可正文外含 Kerberos 项目内第三方组件声明）；二进制为 MIT Kerberos for Windows 4.1-prerelease。
- **MSVC 运行库**：`msvcp140*.dll`、`vcruntime140*.dll`、`concrt140.dll`、`vcamp140.dll`、`vccorlib140.dll`、`vcomp140.dll`、`ucrtbase.dll` 为 Microsoft Visual Studio 可再分发组件，**不是开源组件**，再分发受 Microsoft 许可条款约束，本目录不附其许可全文。
- **Windows API 转发 DLL**：45 个 `api-ms-win-*.dll` 为 Windows/UCRT API 集转发存根，非独立第三方作品，不单独列许可。
- **poppler-data**：`share/poppler/` 编码数据（cmap 等）许可另见 `../poppler-data/` 与 `../COPYING`、`../COPYING.gpl3`，不属本目录。
