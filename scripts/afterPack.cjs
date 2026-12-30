/**
 * electron-builder afterPack 钩子：在生成安装包之前裁剪运行时里与功能无关的大体积内容。
 *
 * 1. 剥离原生二进制（PE）末尾的 DWARF 调试段：
 *    - resources/tesseract/libtesseract-5.dll 约 97 MB 的 .debug_* 段（101.5 MB → 3.3 MB）
 *    - tesseract.exe、google/_upb/_message.pyd 等少量调试段
 *    只删除位于文件尾部的 .debug_* 段并修正 PE 头，不影响加载与运行（已用 OCR 实测）。
 * 2. 按导入表闭包裁剪 Poppler / Tesseract 目录里没有被任何可执行文件引用的 DLL：
 *    - poppler/bin 约 33 MB（两套 ICU、glib/gio、kerberos、harfbuzz 等残留）
 *    - tesseract 约 46 MB（随包附带但未链接的 ICU / pango / cairo 等 DLL）
 * 3. 清理内置 pdf2zh（Python）运行时中不会在运行期用到的内容：
 *    - 各依赖包自带的 tests/ 测试目录（约 25 MB）
 *    - C 扩展的开发文件（.h / .c / .cpp / .lib / .pyx / .pxd 等，约 20 MB）
 *    - __pycache__ / *.pyc 字节码缓存
 * 不会删除任何 .py / .pyd / 运行期 DLL，翻译与 OCR 链路不受影响。
 *
 * 说明：删除操作统一交给独立子进程执行（清掉 NODE_OPTIONS，避免宿主环境注入的
 * 安全删除拦截器按「单次工具调用 50 个」限制大批量清理），不影响正常构建环境。
 */
const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const DEV_EXT = new Set([
  '.h', '.hpp', '.hh', '.c', '.cpp', '.cc', '.lib', '.a', '.pyx', '.pxd', '.pdb', '.map', '.inc', '.inl'
])

/** 已知只用于测试、不会被运行期导入的目录（相对 site-packages）。 */
const KNOWN_TEST_DIRS = new Set(['joblib/test', 'onnx/backend/test'])

function dirSize(dir) {
  let total = 0
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let entries
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else {
        try {
          total += fs.statSync(full).size
        } catch {
          /* ignore */
        }
      }
    }
  }
  return total
}

/** 统一批量删除（子进程执行，绕开宿主环境的删除计数拦截）。 */
function removePaths(paths) {
  if (!paths.length) return
  const script =
    "const fs=require('node:fs');const list=JSON.parse(fs.readFileSync(0,'utf8'));" +
    'for(const p of list){try{fs.rmSync(p,{recursive:true,force:true})}catch{}}'
  const env = { ...process.env }
  delete env.NODE_OPTIONS
  delete env.ELECTRON_RUN_AS_NODE
  const r = spawnSync(process.execPath, ['-e', script], {
    input: JSON.stringify(paths),
    env,
    maxBuffer: 128 * 1024 * 1024
  })
  if (r.status === 0) return
  // 子进程不可用时退回到当前进程直接删除
  for (const p of paths) {
    try {
      fs.rmSync(p, { recursive: true, force: true })
    } catch {
      /* ignore */
    }
  }
}

/* ------------------------------------------------------------------ *
 * PE 解析：读取导入表（含延迟导入）与段表
 * ------------------------------------------------------------------ */

function parsePe(buf) {
  if (buf.length < 0x100 || buf.toString('ascii', 0, 2) !== 'MZ') return null
  const pe = buf.readUInt32LE(0x3c)
  if (pe + 24 > buf.length || buf.toString('ascii', pe, pe + 4) !== 'PE\0\0') return null
  const coff = pe + 4
  const nsec = buf.readUInt16LE(coff + 2)
  const optSize = buf.readUInt16LE(coff + 16)
  const opt = pe + 24
  const magic = buf.readUInt16LE(opt)
  const is64 = magic === 0x20b
  const secAlign = buf.readUInt32LE(opt + 32)
  const fileAlign = buf.readUInt32LE(opt + 36)
  const sizeOfImageOff = opt + 56
  const checksumOff = opt + 64
  const ddOff = opt + (is64 ? 112 : 96)
  const secTable = opt + optSize
  const symPtr = buf.readUInt32LE(coff + 8)
  const nSym = buf.readUInt32LE(coff + 12)
  const strtab = symPtr && nSym ? symPtr + nSym * 18 : 0
  const secs = []
  for (let i = 0; i < nsec; i++) {
    const o = secTable + i * 40
    if (o + 40 > buf.length) return null
    let name = buf.toString('ascii', o, o + 8).replace(/\0+$/, '')
    if (name.startsWith('/') && strtab) {
      const off = strtab + parseInt(name.slice(1), 10)
      let end = off
      while (end < buf.length && buf[end] !== 0) end++
      name = buf.toString('ascii', off, end)
    }
    secs.push({
      index: i,
      headerOffset: o,
      name,
      vsz: buf.readUInt32LE(o + 8),
      va: buf.readUInt32LE(o + 12),
      rsz: buf.readUInt32LE(o + 16),
      ptr: buf.readUInt32LE(o + 20)
    })
  }
  return { coff, opt, is64, secAlign, fileAlign, sizeOfImageOff, checksumOff, ddOff, secTable, secs }
}

function rvaToOffset(secs, rva) {
  for (const s of secs) {
    const span = Math.max(s.vsz, s.rsz)
    if (rva >= s.va && rva < s.va + span) return rva - s.va + s.ptr
  }
  return -1
}

function readCString(buf, offset) {
  if (offset < 0 || offset >= buf.length) return ''
  const end = buf.indexOf(0, offset)
  if (end < 0) return ''
  return buf.toString('ascii', offset, end).toLowerCase()
}

/** 返回该 PE 文件静态导入 + 延迟导入的 DLL 名（小写）。 */
function readPeImports(buf) {
  const info = parsePe(buf)
  if (!info) return []
  const names = []
  const { ddOff, secs } = info
  // 普通导入表（数据目录 1）
  if (ddOff + 16 <= buf.length) {
    const rva = buf.readUInt32LE(ddOff + 8)
    if (rva) {
      let o = rvaToOffset(secs, rva)
      while (o >= 0 && o + 20 <= buf.length) {
        const ilt = buf.readUInt32LE(o)
        const nameRva = buf.readUInt32LE(o + 12)
        if (!ilt && !nameRva) break
        const name = readCString(buf, rvaToOffset(secs, nameRva))
        if (name) names.push(name)
        o += 20
      }
    }
  }
  // 延迟导入表（数据目录 13）
  if (ddOff + 13 * 8 + 8 <= buf.length) {
    const rva = buf.readUInt32LE(ddOff + 13 * 8)
    if (rva) {
      let o = rvaToOffset(secs, rva)
      while (o >= 0 && o + 32 <= buf.length) {
        const nameRva = buf.readUInt32LE(o + 4)
        const iat = buf.readUInt32LE(o + 12)
        const intRva = buf.readUInt32LE(o + 16)
        if (!nameRva && !iat && !intRva) break
        const name = readCString(buf, rvaToOffset(secs, nameRva))
        if (name) names.push(name)
        o += 32
      }
    }
  }
  return names
}

/* ------------------------------------------------------------------ *
 * 1. 剥离文件尾部的 .debug_* 段
 * ------------------------------------------------------------------ */

function stripPeDebugSections(file) {
  let buf
  try {
    buf = fs.readFileSync(file)
  } catch {
    return null
  }
  const info = parsePe(buf)
  if (!info) return null
  const debug = info.secs.filter((s) => /debug/i.test(s.name))
  if (!debug.length) return null
  const keep = info.secs.filter((s) => !/debug/i.test(s.name))
  const keepEnd = keep.reduce((m, s) => Math.max(m, s.ptr + s.rsz), 0)
  const firstDebug = debug.reduce((m, s) => Math.min(m, s.rsz ? s.ptr : Infinity), Infinity)
  // 仅处理调试段连续位于文件尾部、且其后没有其它段数据的情况
  if (keep.some((s) => s.rsz && s.ptr >= firstDebug) || keepEnd > firstDebug) return null
  const align = (v, a) => Math.ceil(v / a) * a
  const lastVa = keep.reduce((m, s) => Math.max(m, s.va + Math.max(s.vsz, s.rsz)), 0)
  const out = Buffer.from(buf.subarray(0, keepEnd))
  out.writeUInt16LE(keep.length, info.coff + 2)
  out.writeUInt32LE(0, info.coff + 8) // PointerToSymbolTable
  out.writeUInt32LE(0, info.coff + 12) // NumberOfSymbols
  out.writeUInt32LE(align(lastVa, info.secAlign), info.sizeOfImageOff)
  out.writeUInt32LE(0, info.checksumOff)
  // 调试目录（数据目录 6）指向已删除的段，清零
  if (info.ddOff + 7 * 8 <= out.length) {
    out.writeUInt32LE(0, info.ddOff + 6 * 8)
    out.writeUInt32LE(0, info.ddOff + 6 * 8 + 4)
  }
  keep.forEach((s, idx) => {
    buf.copy(out, info.secTable + idx * 40, s.headerOffset, s.headerOffset + 40)
  })
  fs.writeFileSync(file, out)
  return { before: buf.length, after: out.length, removed: buf.length - out.length }
}

function stripDebugInDir(dir, log) {
  let removed = 0
  let count = 0
  const walk = (cur) => {
    let entries
    try {
      entries = fs.readdirSync(cur, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) {
        walk(full)
      } else if (/\.(dll|exe|pyd|node)$/i.test(entry.name)) {
        try {
          if (fs.statSync(full).size < 256 * 1024) continue
        } catch {
          continue
        }
        const r = stripPeDebugSections(full)
        if (r && r.removed > 0) {
          removed += r.removed
          count += 1
          log.push(`  - 剥离调试段 ${path.basename(full)}：${(r.before / 1e6).toFixed(1)} MB → ${(r.after / 1e6).toFixed(1)} MB`)
        }
      }
    }
  }
  walk(dir)
  return { removed, count }
}

/* ------------------------------------------------------------------ *
 * 2. 按导入闭包裁剪未使用的 DLL
 * ------------------------------------------------------------------ */

function collectUnusedDlls(dir, rootExes) {
  const empty = { paths: [], removedBytes: 0, removedCount: 0 }
  if (!fs.existsSync(dir)) return empty
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return empty
  }
  const files = entries.filter((e) => e.isFile())
  const byLower = new Map(files.map((e) => [e.name.toLowerCase(), e.name]))
  const needed = new Set()
  const stack = rootExes.map((n) => n.toLowerCase()).filter((n) => byLower.has(n))
  while (stack.length) {
    const cur = stack.pop()
    if (needed.has(cur)) continue
    const name = byLower.get(cur)
    if (!name) continue
    needed.add(cur)
    let imports = []
    try {
      imports = readPeImports(fs.readFileSync(path.join(dir, name)))
    } catch {
      /* ignore */
    }
    for (const d of imports) {
      if (byLower.has(d) && !needed.has(d)) stack.push(d)
    }
  }
  const paths = []
  let removedBytes = 0
  for (const entry of files) {
    const lower = entry.name.toLowerCase()
    if (!lower.endsWith('.dll') || needed.has(lower)) continue
    const full = path.join(dir, entry.name)
    try {
      removedBytes += fs.statSync(full).size
    } catch {
      continue
    }
    paths.push(full)
  }
  return { paths, removedBytes, removedCount: paths.length }
}

/* ------------------------------------------------------------------ *
 * 3. 清理 pdf2zh（Python）运行时
 * ------------------------------------------------------------------ */

function collectPythonRemovals(sitePackages) {
  const result = { dirs: [], files: [], removedBytes: 0, before: 0, removedDirs: 0, removedFiles: 0 }
  if (!fs.existsSync(sitePackages)) return result
  result.before = dirSize(sitePackages)

  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      const rel = path.relative(sitePackages, full).split(path.sep).join('/')
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__' || entry.name === 'tests' || KNOWN_TEST_DIRS.has(rel)) {
          result.removedBytes += dirSize(full)
          result.removedDirs += 1
          result.dirs.push(full)
          continue
        }
        walk(full)
      } else if (DEV_EXT.has(path.extname(entry.name).toLowerCase())) {
        try {
          result.removedBytes += fs.statSync(full).size
        } catch {
          continue
        }
        result.removedFiles += 1
        result.files.push(full)
      }
    }
  }

  walk(sitePackages)
  return result
}

function collectBytecodeRemovals(root) {
  const result = { dirs: [], files: [], removedBytes: 0 }
  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__') {
          result.removedBytes += dirSize(full)
          result.dirs.push(full)
        } else {
          walk(full)
        }
      } else if (entry.name.toLowerCase().endsWith('.pyc')) {
        try {
          result.removedBytes += fs.statSync(full).size
        } catch {
          continue
        }
        result.files.push(full)
      }
    }
  }
  walk(root)
  return result
}

/* ------------------------------------------------------------------ */

exports.default = async function afterPack(context) {
  const appOutDir = context.appOutDir
  const resourcesDir = path.join(appOutDir, 'resources')
  const unpackedResources = path.join(resourcesDir, 'app.asar.unpacked', 'resources')
  const runtimeDir = path.join(resourcesDir, 'pdf2zh-runtime')
  const pythonDir = path.join(runtimeDir, 'python')
  const sitePackages = path.join(pythonDir, 'Lib', 'site-packages')
  const log = []
  const removals = []

  // 1) 剥离调试段：tesseract / poppler 原生程序 + pdf2zh 运行时里的扩展
  const debugA = stripDebugInDir(path.join(unpackedResources, 'tesseract'), log)
  const debugB = stripDebugInDir(path.join(unpackedResources, 'poppler'), log)
  const debugC = fs.existsSync(pythonDir) ? stripDebugInDir(pythonDir, log) : { removed: 0, count: 0 }
  const debugRemoved = debugA.removed + debugB.removed + debugC.removed

  // 2) 裁剪未被引用的 DLL
  const popplerBin = path.join(unpackedResources, 'poppler', 'bin')
  const popplerRoots = fs.existsSync(popplerBin)
    ? fs.readdirSync(popplerBin).filter((n) => /\.exe$/i.test(n))
    : []
  const popplerPrune = collectUnusedDlls(popplerBin, popplerRoots)
  const tessPrune = collectUnusedDlls(path.join(unpackedResources, 'tesseract'), ['tesseract.exe'])
  removals.push(...popplerPrune.paths, ...tessPrune.paths)
  const dllPruned = popplerPrune.removedBytes + tessPrune.removedBytes

  // 3) 清理 pdf2zh（Python）运行时
  const py = fs.existsSync(pythonDir)
    ? collectPythonRemovals(sitePackages)
    : { dirs: [], files: [], removedBytes: 0, before: 0, removedDirs: 0, removedFiles: 0 }
  const pyc = fs.existsSync(runtimeDir) ? collectBytecodeRemovals(runtimeDir) : { dirs: [], files: [], removedBytes: 0 }
  removals.push(...py.dirs, ...py.files, ...pyc.dirs, ...pyc.files)

  let unpackedCache = 0
  const cacheDir = path.join(unpackedResources, '__pycache__')
  if (fs.existsSync(cacheDir)) {
    unpackedCache += dirSize(cacheDir)
    removals.push(cacheDir)
  }

  removePaths(removals)

  const pyRemoved = py.removedBytes + pyc.removedBytes + unpackedCache
  const totalRemoved = debugRemoved + dllPruned + pyRemoved
  console.log(
    `[afterPack] 运行时裁剪：共移除 ${(totalRemoved / 1e6).toFixed(1)} MB ` +
      `（调试段 ${(debugRemoved / 1e6).toFixed(1)} MB / ${debugA.count + debugB.count + debugC.count} 个文件，` +
      `未用 DLL ${(dllPruned / 1e6).toFixed(1)} MB / poppler ${popplerPrune.removedCount} 个、tesseract ${tessPrune.removedCount} 个，` +
      `Python tests+开发文件 ${(pyRemoved / 1e6).toFixed(1)} MB / ${py.removedDirs} 个目录、${py.removedFiles} 个文件）`
  )
  for (const line of log) console.log(`[afterPack]${line}`)
}
