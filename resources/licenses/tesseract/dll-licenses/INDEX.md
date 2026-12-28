# resources/tesseract/dll-licenses — Tesseract 运行时随附 DLL 许可全文索引

- **整理日期**：2026-12-27（compliance-dll-models 核对：只读清点二进制 + 从上游官方地址取得许可原文并校验）
- **范围**：`resources/tesseract/`：`tesseract.exe`（1 个）与 51 个 DLL（`tessdata/` 见 §4）
- **取证方式**：① PE 版本资源（`Get-Item <dll>` 的 `VersionInfo`，由独立命令读取，未运行任何二进制）；② 二进制内嵌字符串（`grep -aoE`）；③ 既有核查记录（`../DLL-NOTICES.txt`、`docs/compliance/03-runtime-licenses.md`）。三者都未给出确定版本者一律标「未判定」，不猜测。
- **许可原文**：全部取自各项目**官方仓库 / 官方发布包**的原始地址（`raw.githubusercontent.com`、`gitlab.freedesktop.org`、`gitlab.com`、`ftp.gnu.org`、`cl.cam.ac.uk`、`sourceforge.net` giflib 官方仓库），获取日期 2026-12-27；未改写原文。多文件许可按上游文件顺序拼接，每段以 `===== 上游文件: <路径> =====` 开头。
- **校验值**：§2 列出每个许可文件的字节数、`sha256` 与逐条来源 URL（及每条上游文件的 sha256）；拼接文件的 sha256 为拼接结果。
- **配套**：`../DLL-NOTICES.txt`（组件归属声明，已追加指向本目录的说明）；`docs/compliance/06-dll-and-model-licenses.md`（结论与未解决项）。

## 1. 二进制 → 上游项目 → 版本 → 许可 → 许可全文

| 二进制（相对 `resources/tesseract/`） | 字节 | 上游项目 | 版本（证据） | 许可 | 许可全文 |
|---|---:|---|---|---|---|
| `libLerc.dll` | 761,261 | LERC（libLerc） | 未判定 | Apache-2.0 | [`Apache-2.0-lerc.txt`](./Apache-2.0-lerc.txt) |
| `libarchive-13.dll` | 769,154 | libarchive | 3.7.4（内嵌串 `libarchive 3.7.4`） | BSD-2-Clause | [`BSD-2-Clause-libarchive.txt`](./BSD-2-Clause-libarchive.txt) |
| `libb2-1.dll` | 34,372 | libb2（BLAKE2 参考实现） | 未判定（仅 ABI 主版本 1） | CC0-1.0 | [`CC0-1.0-libb2.txt`](./CC0-1.0-libb2.txt) |
| `libbrotlicommon.dll` | 143,397 | Brotli | 未判定 | MIT | [`MIT-brotli.txt`](./MIT-brotli.txt) |
| `libbrotlidec.dll` | 60,412 | Brotli | 未判定 | MIT | [`MIT-brotli.txt`](./MIT-brotli.txt) |
| `libbz2-1.dll` | 100,964 | bzip2 / libbzip2 | 未判定（文件名 ABI 主版本 1） | bzip2 许可（BSD 类，含署名与不得误标来源条款） | [`bzip2-LICENSE.txt`](./bzip2-LICENSE.txt) |
| `libcairo-2.dll` | 1,213,715 | cairo | 1.18.0（内嵌源码路径 `cairo-1.18.0/src/…`） | LGPL-2.1-only OR MPL-1.1（二选一，上游 COPYING 说明） | [`LGPL-2.1-OR-MPL-1.1-cairo.txt`](./LGPL-2.1-OR-MPL-1.1-cairo.txt) |
| `libcrypto-3-x64.dll` | 5,130,880 | OpenSSL | 3.3.1（PE VersionInfo；内嵌串 `OpenSSL 3.3.1 4 Jun 2024`） | Apache-2.0 | [`Apache-2.0-openssl.txt`](./Apache-2.0-openssl.txt) |
| `libdatrie-1.dll` | 34,386 | libdatrie | 未判定 | LGPL-2.1-or-later | [`LGPL-2.1-or-later-libdatrie.txt`](./LGPL-2.1-or-later-libdatrie.txt) |
| `libdeflate.dll` | 91,035 | libdeflate | 未判定 | MIT | [`MIT-libdeflate.txt`](./MIT-libdeflate.txt) |
| `libexpat-1.dll` | 188,909 | Expat | 2.6.2（内嵌串 `expat_2.6.2`） | MIT | [`MIT-expat.txt`](./MIT-expat.txt) |
| `libffi-8.dll` | 33,708 | libffi | 未判定（ABI 8） | MIT | [`MIT-libffi.txt`](./MIT-libffi.txt) |
| `libfontconfig-1.dll` | 350,185 | fontconfig | 2.15.0（内嵌源码路径 `fontconfig-2.15.0/src/…`） | MIT（fontconfig COPYING） | [`MIT-fontconfig.txt`](./MIT-fontconfig.txt) |
| `libfreetype-6.dll` | 776,690 | FreeType | 2.13.2（PE VersionInfo） | FTL 或 GPLv2（双许可，二选一） | [`FTL-OR-GPLv2-freetype.txt`](./FTL-OR-GPLv2-freetype.txt) |
| `libfribidi-0.dll` | 144,627 | GNU FriBidi | 1.0.14（内嵌串 `FriBidi) 1.0.14`） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-fribidi.txt`](./LGPL-2.1-or-later-fribidi.txt) |
| `libgcc_s_seh-1.dll` | 150,707 | GCC 运行库（libgcc_s / libstdc++） | 内嵌构建串 `gcc-13.2.0` / `gcc-14.1.0`（`libstdc++-6.dll` 含 `gcc-14.1.0`）；MSYS2 多版本目标文件混合，精确版本未判定 | GPL-3.0-or-later WITH GCC-exception-3.1（GCC Runtime Library Exception） | [`GPL-3.0-with-GCC-exception-3.1.txt`](./GPL-3.0-with-GCC-exception-3.1.txt) |
| `libgif-7.dll` | 41,367 | giflib | 未判定（ABI 7） | MIT | [`MIT-giflib.txt`](./MIT-giflib.txt) |
| `libgio-2.0-0.dll` | 1,814,226 | GLib（glib/gio/gmodule/gobject） | 2.80.2（PE VersionInfo 2.80.2.0） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `libglib-2.0-0.dll` | 1,456,928 | GLib（glib/gio/gmodule/gobject） | 2.80.2（PE VersionInfo 2.80.2.0） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `libgmodule-2.0-0.dll` | 26,783 | GLib（glib/gio/gmodule/gobject） | 2.80.2（PE VersionInfo 2.80.2.0） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `libgobject-2.0-0.dll` | 359,001 | GLib（glib/gio/gmodule/gobject） | 2.80.2（PE VersionInfo 2.80.2.0） | LGPL-2.1-or-later | [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) |
| `libgraphite2.dll` | 152,538 | Graphite2 | 未判定 | LGPL-2.1-or-later（上游 COPYING 同时说明可选 MPL 或 GPLv2+） | [`LGPL-2.1-or-later-graphite2.txt`](./LGPL-2.1-or-later-graphite2.txt) |
| `libharfbuzz-0.dll` | 1,329,363 | HarfBuzz | 8.5.0（内嵌源码路径 `harfbuzz-8.5.0/src/…`） | MIT（Old MIT / "HarfBuzz" 许可文本） | [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) |
| `libiconv-2.dll` | 1,118,202 | GNU libiconv | 1.17（PE VersionInfo） | LGPL-2.1（库部分 COPYING.LIB） | [`LGPL-2.1-libiconv.txt`](./LGPL-2.1-libiconv.txt) |
| `libicudt75.dll` | 30,743,046 | ICU（International Components for Unicode） | 75（DLL 名 `libicu*75` 与既有核查记录；PE 版本资源为空） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `libicuin75.dll` | 3,381,215 | ICU（International Components for Unicode） | 75（DLL 名 `libicu*75` 与既有核查记录；PE 版本资源为空） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `libicuuc75.dll` | 1,932,464 | ICU（International Components for Unicode） | 75（DLL 名 `libicu*75` 与既有核查记录；PE 版本资源为空） | Unicode License v3（Unicode-3.0） | [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) |
| `libintl-8.dll` | 188,681 | GNU gettext（libintl） | 0.22.5（PE VersionInfo） | LGPL-2.1-or-later（COPYING.LIB） | [`LGPL-2.1-or-later-gettext-libintl.txt`](./LGPL-2.1-or-later-gettext-libintl.txt) |
| `libjbig-0.dll` | 62,083 | JBIG-KIT | 2.1（内嵌串 `JBIG-KIT 2.1`） | GPL-2.0（上游 COPYING 为 GPLv2 文本） | [`GPL-2.0-jbigkit.txt`](./GPL-2.0-jbigkit.txt) |
| `libjpeg-8.dll` | 912,746 | libjpeg-turbo | 3.0.3（内嵌串 `libjpeg-turbo version 3.0.3`） | IJG + BSD-3-Clause + Zlib（三部分，上游 LICENSE.md 与 README.ijg） | [`IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt`](./IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt) |
| `libleptonica-6.dll` | 2,721,006 | Leptonica | 1.84.1（既有核查记录；DLL 内仅见 `leptonica` 标识串，未含版本号） | BSD-2-Clause | [`BSD-2-Clause-leptonica.txt`](./BSD-2-Clause-leptonica.txt) |
| `liblz4.dll` | 147,105 | LZ4 | 1.9.4（PE VersionInfo） | BSD-2-Clause | [`BSD-2-Clause-lz4.txt`](./BSD-2-Clause-lz4.txt) |
| `liblzma-5.dll` | 184,667 | XZ Utils（liblzma） | 5.6.2（PE VersionInfo） | 0BSD（liblzma；上游 COPYING 载明各目录许可划分） | [`0BSD-xz.txt`](./0BSD-xz.txt) |
| `libopenjp2-7.dll` | 462,194 | OpenJPEG | 2.5.2（内嵌串 `2.5.2`） | BSD-2-Clause | [`BSD-2-Clause-openjpeg.txt`](./BSD-2-Clause-openjpeg.txt) |
| `libpango-1.0-0.dll` | 401,912 | Pango（pango/pangocairo/pangoft2/pangowin32） | 1.52.2（PE VersionInfo） | LGPL-2.0-or-later（上游 COPYING 为 GNU Library General Public License v2 文本） | [`LGPL-2.0-or-later-pango.txt`](./LGPL-2.0-or-later-pango.txt) |
| `libpangocairo-1.0-0.dll` | 74,540 | Pango（pango/pangocairo/pangoft2/pangowin32） | 1.52.2（PE VersionInfo） | LGPL-2.0-or-later（上游 COPYING 为 GNU Library General Public License v2 文本） | [`LGPL-2.0-or-later-pango.txt`](./LGPL-2.0-or-later-pango.txt) |
| `libpangoft2-1.0-0.dll` | 102,261 | Pango（pango/pangocairo/pangoft2/pangowin32） | 1.52.2（PE VersionInfo） | LGPL-2.0-or-later（上游 COPYING 为 GNU Library General Public License v2 文本） | [`LGPL-2.0-or-later-pango.txt`](./LGPL-2.0-or-later-pango.txt) |
| `libpangowin32-1.0-0.dll` | 114,044 | Pango（pango/pangocairo/pangoft2/pangowin32） | 1.52.2（PE VersionInfo） | LGPL-2.0-or-later（上游 COPYING 为 GNU Library General Public License v2 文本） | [`LGPL-2.0-or-later-pango.txt`](./LGPL-2.0-or-later-pango.txt) |
| `libpcre2-8-0.dll` | 399,737 | PCRE2 | 10.43（内嵌串 `10.43`） | BSD-3-Clause | [`BSD-3-Clause-pcre2.txt`](./BSD-3-Clause-pcre2.txt) |
| `libpixman-1-0.dll` | 714,812 | Pixman | 0.43.4（内嵌源码路径 `pixman-0.43.4/…`） | MIT | [`MIT-pixman.txt`](./MIT-pixman.txt) |
| `libpng16-16.dll` | 247,380 | libpng | 1.6.43（内嵌串 `libpng version 1.6.43`） | libpng-2.0 | [`libpng-2.0-libpng.txt`](./libpng-2.0-libpng.txt) |
| `libsharpyuv-0.dll` | 57,852 | libwebp（webp/mux/sharpyuv） | 未判定（`libwebp-7` / `libwebpmux-3` / `libsharpyuv-0` 仅 ABI 主版本） | BSD-3-Clause | [`BSD-3-Clause-libwebp.txt`](./BSD-3-Clause-libwebp.txt) |
| `libstdc++-6.dll` | 2,409,896 | GCC 运行库（libgcc_s / libstdc++） | 内嵌构建串 `gcc-13.2.0` / `gcc-14.1.0`（`libstdc++-6.dll` 含 `gcc-14.1.0`）；MSYS2 多版本目标文件混合，精确版本未判定 | GPL-3.0-or-later WITH GCC-exception-3.1（GCC Runtime Library Exception） | [`GPL-3.0-with-GCC-exception-3.1.txt`](./GPL-3.0-with-GCC-exception-3.1.txt) |
| `libtesseract-5.dll` | 101,471,336 | Tesseract OCR | 5.4.0.20240606（`libtesseract-5.dll` 与 `tesseract.exe` 内嵌串 `5.4.0.20240606`；UB Mannheim 构建，见 ../DLL-NOTICES.txt 既有记录） | Apache-2.0 | [`Apache-2.0-tesseract.txt`](./Apache-2.0-tesseract.txt) |
| `libthai-0.dll` | 69,739 | libthai | 未判定 | LGPL-2.1-or-later | [`LGPL-2.1-or-later-libthai.txt`](./LGPL-2.1-or-later-libthai.txt) |
| `libtiff-6.dll` | 576,887 | libtiff | 4.6.0（内嵌串 `LIBTIFF, Version 4.6.0`） | libtiff 许可（BSD 类） | [`libtiff-LICENSE.txt`](./libtiff-LICENSE.txt) |
| `libwebp-7.dll` | 743,580 | libwebp（webp/mux/sharpyuv） | 未判定（`libwebp-7` / `libwebpmux-3` / `libsharpyuv-0` 仅 ABI 主版本） | BSD-3-Clause | [`BSD-3-Clause-libwebp.txt`](./BSD-3-Clause-libwebp.txt) |
| `libwebpmux-3.dll` | 78,730 | libwebp（webp/mux/sharpyuv） | 未判定（`libwebp-7` / `libwebpmux-3` / `libsharpyuv-0` 仅 ABI 主版本） | BSD-3-Clause | [`BSD-3-Clause-libwebp.txt`](./BSD-3-Clause-libwebp.txt) |
| `libwinpthread-1.dll` | 60,798 | mingw-w64 winpthreads | 1.0.0.0（PE VersionInfo `1, 0, 0, 0`） | MIT | [`MIT-winpthreads.txt`](./MIT-winpthreads.txt) |
| `libzstd.dll` | 1,179,848 | Zstandard（zstd） | 1.5.6（内嵌串 `1.5.6`） | BSD-3-Clause | [`BSD-3-Clause-zstd.txt`](./BSD-3-Clause-zstd.txt) |
| `tesseract.exe` | 1,585,024 | Tesseract OCR | 5.4.0.20240606（`libtesseract-5.dll` 与 `tesseract.exe` 内嵌串 `5.4.0.20240606`；UB Mannheim 构建，见 ../DLL-NOTICES.txt 既有记录） | Apache-2.0 | [`Apache-2.0-tesseract.txt`](./Apache-2.0-tesseract.txt) |
| `zlib1.dll` | 120,814 | zlib | 未判定（DLL 内未检出可判定版本串） | Zlib | [`Zlib-zlib.txt`](./Zlib-zlib.txt) |

## 2. 许可全文文件、来源 URL 与校验值

| 许可文件 | 字节 | sha256（成品文件） | 上游来源 URL | 上游 tag / 版本说明 | 获取日期 | 上游文件 sha256 / 字节 |
|---|---:|---|---|---|---|---|
| [`0BSD-xz.txt`](./0BSD-xz.txt) | 3,885 | `ee3b35b82f7bb0ba5fd9f13ca34ebbe757a59c05bfde5ab9d50ff4188ed33396` | https://raw.githubusercontent.com/tukaani-project/xz/v5.6.2/COPYING | xz 5.6.2 | 2026-12-27 | ee3b35b82f7bb0ba… / 3,885 B |
| [`Apache-2.0-lerc.txt`](./Apache-2.0-lerc.txt) | 9,198 | `77a8b761727c75e2167b15bfdf61b2c0bcf8792271228bebe80779106ad00671` | https://raw.githubusercontent.com/Esri/lerc/master/LICENSE | tag/分支 `master` | 2026-12-27 | 77a8b761727c75e2… / 9,198 B |
| [`Apache-2.0-openssl.txt`](./Apache-2.0-openssl.txt) | 10,175 | `7d5450cb2d142651b8afa315b5f238efc805dad827d91ba367d8516bc9d49e7a` | https://raw.githubusercontent.com/openssl/openssl/openssl-3.3.1/LICENSE.txt | OpenSSL 3.3.1 | 2026-12-27 | 7d5450cb2d142651… / 10,175 B |
| [`Apache-2.0-tesseract.txt`](./Apache-2.0-tesseract.txt) | 11,358 | `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30` | 随包既有副本 `resources/licenses/tesseract/LICENSE-tesseract.txt` | Tesseract 5.4.0.20240606; https://raw.githubusercontent.com/tesseract-ocr/tesseract/5.4.0/LICENSE | 2026-12-27 | cfc7749b96f63bd3… / 11,358 B |
| [`BSD-2-Clause-leptonica.txt`](./BSD-2-Clause-leptonica.txt) | 1,521 | `87829abb5bbb00b55a107365da89e9a33f86c4250169e5a1e5588505be7d5806` | 随包既有副本 `resources/licenses/tesseract/LICENSE-leptonica.txt` | Leptonica 1.84.1; https://raw.githubusercontent.com/DanBloomberg/leptonica/1.84.1/leptonica-license.txt | 2026-12-27 | 87829abb5bbb00b5… / 1,521 B |
| [`BSD-2-Clause-libarchive.txt`](./BSD-2-Clause-libarchive.txt) | 3,086 | `b2cdf763345de2de34cebf54394df3c61a105c3b71288603c251f2fa638200ba` | https://raw.githubusercontent.com/libarchive/libarchive/v3.7.4/COPYING | tag/分支 `v3.7.4` | 2026-12-27 | b2cdf763345de2de… / 3,086 B |
| [`BSD-2-Clause-lz4.txt`](./BSD-2-Clause-lz4.txt) | 1,311 | `8b58c446121a109ccf32edc094bba3010a3d85e4ee3702950db55e4d3e87736c` | https://raw.githubusercontent.com/lz4/lz4/v1.9.4/lib/LICENSE | tag/分支 `v1.9.4` | 2026-12-27 | 8b58c446121a109c… / 1,311 B |
| [`BSD-2-Clause-openjpeg.txt`](./BSD-2-Clause-openjpeg.txt) | 2,112 | `a6af136f3e15038a666b61f376612a07d9a4e48cb7c01adbf3e33b3f14ab49b6` | https://raw.githubusercontent.com/uclouvain/openjpeg/master/LICENSE | tag/分支 `master` | 2026-12-27 | a6af136f3e15038a… / 2,112 B |
| [`BSD-3-Clause-libwebp.txt`](./BSD-3-Clause-libwebp.txt) | 1,496 | `5aec868f669e384a22372a4e8a1a6cd7d44c64cd451f960ca69cc170d1e13acf` | https://raw.githubusercontent.com/webmproject/libwebp/v1.4.0/COPYING | tag/分支 `v1.4.0` | 2026-12-27 | 5aec868f669e384a… / 1,496 B |
| [`BSD-3-Clause-pcre2.txt`](./BSD-3-Clause-pcre2.txt) | 3,477 | `030087e2e8dd7c1bdd26057d25d4ded8f45bbf01ad458d68665ad04b8b0fbedf` | https://raw.githubusercontent.com/PCRE2Project/pcre2/pcre2-10.44/LICENCE | tag/分支 `pcre2-10.44` | 2026-12-27 | 030087e2e8dd7c1b… / 3,477 B |
| [`BSD-3-Clause-zstd.txt`](./BSD-3-Clause-zstd.txt) | 1,549 | `7055266497633c9025b777c78eb7235af13922117480ed5c674677adc381c9d8` | https://raw.githubusercontent.com/facebook/zstd/v1.5.7/LICENSE | tag/分支 `v1.5.7` | 2026-12-27 | 7055266497633c90… / 1,549 B |
| [`CC0-1.0-libb2.txt`](./CC0-1.0-libb2.txt) | 6,556 | `6a1ee543e5282cd9061881edf462e6fdab181f328da71fc2c9a6950a80e94d01` | https://raw.githubusercontent.com/BLAKE2/libb2/master/COPYING | libb2 master (default branch) | 2026-12-27 | 6a1ee543e5282cd9… / 6,556 B |
| [`FTL-OR-GPLv2-freetype.txt`](./FTL-OR-GPLv2-freetype.txt) | 24,817 | `ceb247e661ed9e0366855713458b30d3aed0da3d38544071d96ad5b8bbbd541e` | https://raw.githubusercontent.com/freetype/freetype/VER-2-13-2/docs/FTL.TXT<br>https://raw.githubusercontent.com/freetype/freetype/VER-2-13-2/docs/GPLv2.TXT | FreeType 2.13.2 | 2026-12-27 | 08c135755dd58903… / 6,743 B<br>c4120c6752c910c2… / 17,994 B |
| [`GPL-2.0-jbigkit.txt`](./GPL-2.0-jbigkit.txt) | 17,982 | `91df39d1816bfb17a4dda2d3d2c83b1f6f2d38d53e53e41e8f97ad5ac46a0cad` | 随包既有副本 `resources/licenses/tesseract/C:/Users/Administrator/AppData/Local/Temp/cw_lic/jbigkit-COPYING` | jbigkit 2.2 | 2026-12-27 | 91df39d1816bfb17… / 17,982 B |
| [`GPL-3.0-with-GCC-exception-3.1.txt`](./GPL-3.0-with-GCC-exception-3.1.txt) | 38,548 | `59af12c43aec0ad909faa13fa09d5084a750a1b76b50197619df591d008c0f30` | https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-14.1.0/COPYING3<br>https://raw.githubusercontent.com/gcc-mirror/gcc/releases/gcc-14.1.0/COPYING.RUNTIME | GCC 14.1.0 runtime library exception | 2026-12-27 | 8ceb4b9ee5adedde… / 35,147 B<br>9d6b43ce4d8de0c8… / 3,324 B |
| [`IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt`](./IJG-AND-BSD-3-AND-Zlib-libjpeg-turbo.txt) | 18,447 | `2bbd504a2a917bd8594b1463a8bba864ef8146d833ad1324a1aac250b034c01d` | https://raw.githubusercontent.com/libjpeg-turbo/libjpeg-turbo/3.0.3/LICENSE.md<br>https://raw.githubusercontent.com/libjpeg-turbo/libjpeg-turbo/3.0.3/README.ijg | libjpeg-turbo 3.0.3 | 2026-12-27 | e548c96c0c09397c… / 5,620 B<br>5c1f9094835d21f6… / 12,739 B |
| [`LGPL-2.0-or-later-pango.txt`](./LGPL-2.0-or-later-pango.txt) | 25,292 | `d245807f90032872d1438d741ed21e2490e1175dc8aa3afa5ddb6c8e529b58e5` | https://raw.githubusercontent.com/GNOME/pango/1.52.2/COPYING | tag/分支 `1.52.2` | 2026-12-27 | d245807f90032872… / 25,292 B |
| [`LGPL-2.1-OR-MPL-1.1-cairo.txt`](./LGPL-2.1-OR-MPL-1.1-cairo.txt) | 53,983 | `82eff218c68679076067e86bbf6c5dc1641a3990ed713d138276f6ad0a2d5de5` | https://gitlab.freedesktop.org/cairo/cairo/-/raw/1.18.0/COPYING<br>https://gitlab.freedesktop.org/cairo/cairo/-/raw/1.18.0/COPYING-LGPL-2.1<br>https://gitlab.freedesktop.org/cairo/cairo/-/raw/1.18.0/COPYING-MPL-1.1 | cairo 1.18.0 | 2026-12-27 | 67228a9f7c5f9b67… / 1,576 B<br>9e9e8608c4cdda51… / 26,533 B<br>53692a2ed6c6a2c6… / 25,755 B |
| [`LGPL-2.1-libiconv.txt`](./LGPL-2.1-libiconv.txt) | 26,530 | `dc626520dcd53a22f727af3ee42c770e56c97a64fe3adb063799d8ab032fe551` | 随包既有副本 `resources/licenses/tesseract/C:/Users/Administrator/AppData/Local/Temp/cw_lic/libiconv-COPYING.LIB` | libiconv 1.17 (also libcharset) | 2026-12-27 | dc626520dcd53a22… / 26,530 B |
| [`LGPL-2.1-or-later-fribidi.txt`](./LGPL-2.1-or-later-fribidi.txt) | 26,440 | `32434afcc8666ba060e111d715bfdb6c2d5dd8a35fa4d3ab8ad67d8f850d2f2b` | https://raw.githubusercontent.com/fribidi/fribidi/v1.0.14/COPYING | tag/分支 `v1.0.14` | 2026-12-27 | 32434afcc8666ba0… / 26,440 B |
| [`LGPL-2.1-or-later-gettext-libintl.txt`](./LGPL-2.1-or-later-gettext-libintl.txt) | 26,545 | `3fe5361f24b7c49ba12911c08f5a33f9cb18871d95d9fb881f5b8a4793e04288` | https://raw.githubusercontent.com/autotools-mirror/gettext/v0.22.5/gettext-runtime/intl/COPYING.LIB | gettext 0.22.5 libintl | 2026-12-27 | 3fe5361f24b7c49b… / 26,545 B |
| [`LGPL-2.1-or-later-glib.txt`](./LGPL-2.1-or-later-glib.txt) | 25,967 | `fa6f36630bb1e0c571d34b2bbdf188d08495c9dbf58f28cac112f303fc1f58fb` | https://raw.githubusercontent.com/GNOME/glib/2.80.2/LICENSES/LGPL-2.1-or-later.txt | GLib 2.80.2 | 2026-12-27 | fa6f36630bb1e0c5… / 25,967 B |
| [`LGPL-2.1-or-later-graphite2.txt`](./LGPL-2.1-or-later-graphite2.txt) | 1,235 | `2c272829ff23f182c8bf7ea12fedea69b0ae148663123ed5240c117cb129c9c1` | https://raw.githubusercontent.com/silnrsi/graphite/master/COPYING | tag/分支 `master` | 2026-12-27 | 2c272829ff23f182… / 1,235 B |
| [`LGPL-2.1-or-later-libdatrie.txt`](./LGPL-2.1-or-later-libdatrie.txt) | 26,419 | `20e50fe7aae3e56378ebf0417d9de904f55a0e61e4df315333e632a4d3555d95` | https://raw.githubusercontent.com/tlwg/libdatrie/master/COPYING | tag/分支 `master` | 2026-12-27 | 20e50fe7aae3e563… / 26,419 B |
| [`LGPL-2.1-or-later-libthai.txt`](./LGPL-2.1-or-later-libthai.txt) | 26,419 | `20e50fe7aae3e56378ebf0417d9de904f55a0e61e4df315333e632a4d3555d95` | https://raw.githubusercontent.com/tlwg/libthai/master/COPYING | tag/分支 `master` | 2026-12-27 | 20e50fe7aae3e563… / 26,419 B |
| [`MIT-brotli.txt`](./MIT-brotli.txt) | 1,084 | `3d180008e36922a4e8daec11c34c7af264fed5962d07924aea928c38e8663c94` | https://raw.githubusercontent.com/google/brotli/v1.1.0/LICENSE | tag/分支 `v1.1.0` | 2026-12-27 | 3d180008e36922a4… / 1,084 B |
| [`MIT-expat.txt`](./MIT-expat.txt) | 1,144 | `122f2c27000472a201d337b9b31f7eb2b52d091b02857061a8880371612d9534` | https://raw.githubusercontent.com/libexpat/libexpat/R_2_6_2/expat/COPYING | Expat 2.6.2 | 2026-12-27 | 122f2c27000472a2… / 1,144 B |
| [`MIT-fontconfig.txt`](./MIT-fontconfig.txt) | 8,616 | `51a51aa9823704fd90bccc616cdd17ebabb5b2b3e9cbde886ca02c7002288067` | https://gitlab.freedesktop.org/fontconfig/fontconfig/-/raw/2.15.0/COPYING | tag/分支 `2.15.0` | 2026-12-27 | 51a51aa9823704fd… / 8,616 B |
| [`MIT-giflib.txt`](./MIT-giflib.txt) | 1,039 | `ed5d90cb4a041bddad679470a071302ab05ae5d0ec2cf8f9c97ad7b2708751e6` | https://sourceforge.net/p/giflib/code/ci/master/tree/COPYING?format=raw | giflib 官方仓库 `master` 分支 | 2026-12-27 | ed5d90cb4a041bdd… / 1,039 B |
| [`MIT-harfbuzz.txt`](./MIT-harfbuzz.txt) | 1,971 | `ba8f810f2455c2f08e2d56bb49b72f37fcf68f1f4fade38977cfd7372050ad64` | https://raw.githubusercontent.com/harfbuzz/harfbuzz/8.5.0/COPYING | HarfBuzz 8.5.0 | 2026-12-27 | ba8f810f2455c2f0… / 1,971 B |
| [`MIT-libdeflate.txt`](./MIT-libdeflate.txt) | 1,052 | `5d246dd2537307b80fed9ba5fdddf5d0fe7a8f023393a071182b9daed56b40fe` | https://raw.githubusercontent.com/ebiggers/libdeflate/v1.20/COPYING | tag/分支 `v1.20` | 2026-12-27 | 5d246dd2537307b8… / 1,052 B |
| [`MIT-libffi.txt`](./MIT-libffi.txt) | 1,132 | `67894089811f93fca47a76f85e017da6f8582d4ba0905963c6e0f1ad6df7a195` | https://raw.githubusercontent.com/libffi/libffi/v3.4.6/LICENSE | tag/分支 `v3.4.6` | 2026-12-27 | 67894089811f93fc… / 1,132 B |
| [`MIT-pixman.txt`](./MIT-pixman.txt) | 2,087 | `fac9270f0987b96ff4533fca3548c633e02083cbba4a0172a3b149b2e4019793` | https://gitlab.freedesktop.org/pixman/pixman/-/raw/pixman-0.43.4/COPYING | tag/分支 `pixman-0.43.4` | 2026-12-27 | fac9270f0987b96f… / 2,087 B |
| [`MIT-winpthreads.txt`](./MIT-winpthreads.txt) | 2,883 | `63263614cdd29f2f93cba85e992f041b31f9fc7b4033692f31269489a8a1b177` | https://raw.githubusercontent.com/mingw-w64/mingw-w64/master/mingw-w64-libraries/winpthreads/COPYING | tag/分支 `master` | 2026-12-27 | 63263614cdd29f2f… / 2,883 B |
| [`Unicode-3.0-icu.txt`](./Unicode-3.0-icu.txt) | 25,223 | `3ae033da0bfd60f4609c5c99fe50c0c840685889d3b705d3f527fd7b52032f5c` | https://raw.githubusercontent.com/unicode-org/icu/release-75-1/LICENSE | ICU 75 | 2026-12-27 | 3ae033da0bfd60f4… / 25,223 B |
| [`Zlib-zlib.txt`](./Zlib-zlib.txt) | 1,002 | `845efc77857d485d91fb3e0b884aaa929368c717ae8186b66fe1ed2495753243` | https://raw.githubusercontent.com/madler/zlib/v1.3.1/LICENSE | zlib 1.3.1 | 2026-12-27 | 845efc77857d485d… / 1,002 B |
| [`bzip2-LICENSE.txt`](./bzip2-LICENSE.txt) | 1,895 | `452871c08826ffb38b1a77960f23ef9c4b8b457887c3a6b691b7d42e882426e3` | https://raw.githubusercontent.com/libarchive/bzip2/master/COPYING | bzip2 master (default branch) | 2026-12-27 | 452871c08826ffb3… / 1,895 B |
| [`libpng-2.0-libpng.txt`](./libpng-2.0-libpng.txt) | 5,345 | `7317e078e2d3b5d7ba5a6159e650945153262b44b76f6700f8e9edb261c5143e` | https://raw.githubusercontent.com/pnggroup/libpng/v1.6.43/LICENSE | libpng 1.6.43 | 2026-12-27 | 7317e078e2d3b5d7… / 5,345 B |
| [`libtiff-LICENSE.txt`](./libtiff-LICENSE.txt) | 1,164 | `0780558a8bfba0af1160ec1ff11ade4f41c0d7deafd6ecfc796b492a788e380d` | https://gitlab.com/libtiff/libtiff/-/raw/v4.6.0/LICENSE.md | libtiff 4.6.0 | 2026-12-27 | 0780558a8bfba0af… / 1,164 B |

> 注：单文件条目时「上游文件 sha256」即该文件自身的 sha256（成品文件与之相同）；多文件拼接条目（cairo、freetype、libjpeg-turbo、GCC 运行时）成品 sha256 为拼接后结果，逐条上游文件校验值列于最后一列。

## 3. 未确认 / 需进一步确认项

| 项 | 说明 | 建议 |
|---|---|---|
| 构建来源（SBOM） | 归属依据文件名、PE 版本资源与内嵌字符串，与 MSYS2/mingw-w64 构建特征一致（多份 DLL 含 `Built by MSYS2 project` 构建串）；但**未取得打包时的包清单/SBOM**，无法逐项证明具体 MSYS2 包版本与构建哈希 | 向打包来源索取 SBOM，或在 `docs/compliance/` 登记构建命令与 MSYS2 包版本 |
| 版本未判定（归属明确、版本未知） | `libb2`、`brotli`、`bzip2`、`libdatrie`、`libdeflate`、`libffi`、`giflib`、`graphite2`、`libthai`、`libwebp`、`libLerc`、`zlib`、`gccrt`（精确版本） | 许可文本与版本无关（已按上游当前/参考 tag 归档）；如需逐版本归档，按 MSYS2 包版本重取对应 tag 文本 |
| 版本沿用既有记录 | `leptonica` 1.84.1、`ICU` 75 来自上一轮 `DLL-NOTICES.txt` 的核查记录，二进制内未直接检出完整版本号 | 由打包来源确认 `libleptonica` 与 ICU 75 补丁版本 |
| 双许可未选定 | cairo / freetype / graphite2 未选定许可分支 | 在对外声明中明确所选分支（见 §4） |
| LGPL 源码归档 | LGPL 项目（cairo/libdatrie/fribidi/libthai/glib/graphite2/libiconv/libintl/pango）对应版本的源码归档 URL 尚未写入 `../SOURCE-OFFER.md` | 由维护者补入 `../SOURCE-OFFER.md`（含版本 tag 与归档地址）；LGPL 要求可替换 DLL 与对应源码 |

## 4. 备注

- **LGPL 组件以独立 DLL 动态链接**：cairo（LGPL-2.1-only 或 MPL-1.1）、libdatrie / fribidi / libthai / glib / graphite2（LGPL-2.1-or-later）、libiconv（LGPL-2.1）、libintl（LGPL-2.1-or-later）、pango（LGPL-2.0-or-later）。用户可替换这些独立 DLL；对应源码链接与书面要约见 `../SOURCE-OFFER.md`（该文件目前只列 GPL/AGPL 主组件，LGPL 组件的源码归档地址待按本 INDEX 所列版本补齐）。
- **GCC 运行库**：`libgcc_s_seh-1.dll`、`libstdc++-6.dll` 以 GPL-3.0-or-later WITH GCC-exception-3.1 随附（运行时例外允许专有程序动态链接，不要求本项目开源）。
- **双许可选择未定**：cairo（LGPL-2.1-only 或 MPL-1.1）、freetype（FTL 或 GPLv2）、graphite2（LGPL-2.1-or-later 或 MPL 或 GPLv2+）为多许可，本项目尚未书面选定分支；建议在对外声明中写明所选分支（如 cairo 选 LGPL-2.1、freetype 选 FTL、graphite2 选 LGPL-2.1-or-later）并由法务确认。
- **tessdata**：`tessdata/chi_sim.traineddata`、`tessdata/eng.traineddata` 为 Apache-2.0（见 `../LICENSE-tesseract.txt`、`../DLL-NOTICES.txt`），不属于本目录 DLL 范围。
- **未附全文的组件**：本目录无 Microsoft 运行库；`tesseract.exe` 的构建来源（UB Mannheim 5.4.0.20240606）未被上游单独给出 LICENSE 文件，以 Tesseract 项目 Apache-2.0 为准。
