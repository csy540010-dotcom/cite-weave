#!/usr/bin/env node
/**
 * Cite Weave 合规审计脚本（只读、零依赖）。
 *
 * 用法：
 *   node scripts/audit/run-audit.mjs secrets            # 扫描"将被提交的源码"中的凭据（默认模式：有非占位命中则退出码 1）
 *   node scripts/audit/run-audit.mjs secrets --report   # 只报告，始终退出 0
 *   node scripts/audit/run-audit.mjs licenses           # 上游 LICENSE 副本 / 披露清单检查（报告）
 *   node scripts/audit/run-audit.mjs resources          # 随包运行时许可文本检查（报告）
 *   node scripts/audit/run-audit.mjs release            # 发布门禁汇总（任何阻塞项 → 退出码 1）
 *   node scripts/audit/run-audit.mjs all                # 依次运行以上全部（不阻断，仅汇总）
 *
 * 说明：
 * - 只读取文件，不修改仓库、不联网、不启动/终止任何进程；
 * - secrets 子命令用 `git ls-files --cached --others --exclude-standard` 枚举"进入公开仓库的文件"，
 *   因此被 .gitignore 忽略的 .acceptance/、运行时二进制、node_modules 等天然不在范围内；
 * - 输出中的命中值一律脱敏（前 3 位 + 后 2 位 + 长度），不打印完整凭据。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const args = process.argv.slice(2)
const cmd = args[0] || 'all'
const REPORT = args.includes('--report')

const C = {
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`
}

// ---------------------------------------------------------------- secrets
const BIN_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.icns', '.pdf', '.zip', '.xpi', '.7z', '.rar',
  '.gz', '.tgz', '.node', '.dll', '.exe', '.so', '.dylib', '.wasm', '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.sqlite', '.sqlite3', '.db', '.bin', '.traineddata', '.pyc', '.pyo', '.pyd', '.msi', '.asar', '.jar',
  '.mp4', '.mp3', '.wav', '.ogg', '.onnx', '.pt', '.pth', '.npy', '.npz'
])
const HIGH = [
  ['openai/deepseek-like sk- key', /\bsk-[A-Za-z0-9_-]{20,}\b/g],
  ['anthropic sk-ant key', /\bsk-ant-[A-Za-z0-9_-]{10,}\b/g],
  ['google AIza key', /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ['github token', /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g],
  ['github fine-grained pat', /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g],
  ['aws access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g],
  ['slack token', /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g],
  ['private key block', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\b/g],
  ['bearer literal', /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/g],
  ['basic auth literal', /\bBasic\s+[A-Za-z0-9+/]{12,}={0,2}/g],
  ['url with credentials', /\b(?:https?|ftp|webdavs?|s3):\/\/[^\s/:@'"`<>]+:[^\s/@'"`<>]+@[^\s'"`<>]+/gi]
]
const ASSIGN = new RegExp(
  String.raw`['"\x60]?(api[_-]?key|apikey|api[_-]?secret|secret[_-]?key|secretKey|client[_-]?secret|access[_-]?token|accessToken|auth[_-]?token|authToken|refresh[_-]?token|signature[_-]?secret|private[_-]?key|password|passwd|pwd|token|easyscholarApiKey|easyscholar_api_key|webdavPassword|webdav_password)['"\x60]?\s*[:=]\s*(['"\x60])([^'"\x60\r\n]{6,})\2`,
  'gi'
)
const PLACEHOLDER = /^(your|your[_-]|xxx|xxxx|example|test|dummy|placeholder|changeme|change[_-]?me|<|\$\{|%|\(|\*{3,}|none|null|undefined|todo|abc123|123456|\s*$)/i
const MAX_BYTES = 1024 * 1024

// 已人工核对的已知安全命中（非凭据：展示标签 / 运行时占位符 / 审计文档里的脱敏示例）。
// 新增条目必须先人工核实并在 docs/compliance/01-secret-scan.md 登记。
const KNOWN_SAFE = [
  { file: 'src/main/plugins/zoteroXpi.ts', rule: 'assign:apiKey', reason: 'PREF_LABELS 展示标签"API 密钥"' },
  { file: 'resources/wps-addin/main.js', rule: 'assign:TOKEN', reason: '模板占位符 __CW_TOKEN__，运行时由主进程注入' },
  { file: 'src/renderer/src/community/communityMarkdown.ts', rule: 'assign:token', reason: 'Markdown 渲染内部占位 token' },
  { file: 'src/renderer/src/reading/readerTranslation.ts', rule: 'assign:token', reason: '术语替换内部占位 token' },
  { file: 'docs/compliance/01-secret-scan.md', rule: '*', reason: '审计文档内仅出现脱敏值与占位示例' }
]
function isKnownSafe(h) {
  return KNOWN_SAFE.some((k) => k.file === h.file && (k.rule === '*' || k.rule === h.rule))
}

function mask(v) {
  const s = String(v).trim()
  if (s.length <= 6) return `<len=${s.length}>`
  return `${s.slice(0, 3)}…${s.slice(-2)} <len=${s.length}>`
}
function classify(v) {
  const s = String(v).trim()
  if (PLACEHOLDER.test(s)) return 'placeholder-like'
  if (/^[A-Z][A-Z0-9_]{3,}$/.test(s)) return 'const-name'
  if (/^[a-z][A-Za-z0-9_]*$/.test(s) && /(key|secret|token|password|env|value|name|id)$/i.test(s)) return 'identifier'
  if (/^https?:\/\//.test(s)) return 'url'
  if (/^[\w./-]+\.(ts|tsx|js|mjs|cjs|json|py|md)$/.test(s)) return 'path'
  return 'literal'
}

function listRepoFiles() {
  try {
    const out = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    return out.split('\0').filter(Boolean)
  } catch {
    // git 不可用：退化为目录遍历（仍跳过常见忽略目录）
    const skip = new Set(['node_modules', '.git', 'dist', 'out', 'release', '.acceptance'])
    const acc = []
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (skip.has(e.name)) continue
        const p = path.join(d, e.name)
        if (e.isDirectory()) walk(p)
        else acc.push(path.relative(ROOT, p).split(path.sep).join('/'))
      }
    }
    walk(ROOT)
    return acc
  }
}

function runSecrets() {
  console.log(C.bold('\n== audit:secrets =='))
  const files = listRepoFiles()
  const hits = []
  let scanned = 0
  let bytes = 0
  const missing = []
  for (const rel of files) {
    if (rel.startsWith('resources/pdf2zh-runtime/python/') || rel.startsWith('resources/poppler/') || rel.startsWith('resources/tesseract/')) continue
    if (BIN_EXT.has(path.extname(rel).toLowerCase())) continue
    const abs = path.join(ROOT, rel)
    let buf
    try { buf = fs.readFileSync(abs) } catch { missing.push(rel); continue }
    if (buf.length > MAX_BYTES) buf = buf.subarray(0, MAX_BYTES)
    const sample = buf.subarray(0, Math.min(buf.length, 4096))
    let nul = 0
    for (let i = 0; i < sample.length; i++) if (sample[i] === 0) nul++
    if (nul > 4) continue
    scanned++
    bytes += buf.length
    const lines = buf.toString('utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (line.length > 3000) continue
      for (const [name, re] of HIGH) {
        re.lastIndex = 0
        let m
        while ((m = re.exec(line))) {
          const v = m[0]
          const ph = /(sk-xxx|example|placeholder|dummy|abcdef|123456|your)/i.test(v) && !/eyJ/.test(v)
          hits.push({ rule: name, file: rel, line: i + 1, masked: mask(v), cls: ph ? 'placeholder-like' : 'literal' })
        }
      }
      ASSIGN.lastIndex = 0
      let m
      while ((m = ASSIGN.exec(line))) {
        const cls = classify(m[3])
        if (cls === 'placeholder-like' || cls === 'identifier' || cls === 'const-name' || cls === 'path') continue
        hits.push({ rule: `assign:${m[1]}`, file: rel, line: i + 1, masked: mask(m[3]), cls })
      }
    }
  }
  const safe = hits.filter((h) => h.cls === 'placeholder-like' || isKnownSafe(h))
  const blocking = hits.filter((h) => !safe.includes(h))
  console.log(`仓库文件清单：${files.length} 个（git ls-files --cached --others --exclude-standard）；已扫描 ${scanned} 个文本文件 / ${(bytes / 1048576).toFixed(1)} MB`)
  if (missing.length) console.log(C.dim(`跳过不存在条目 ${missing.length} 个（多为已删除/未生成路径）`))
  if (!hits.length) {
    console.log(C.green('✔ 未发现疑似凭据'))
  } else {
    for (const h of hits) {
      const tag = safe.includes(h) ? C.dim('[已核对·安全]') : C.red('[需处置]')
      console.log(`${tag} ${h.file}:${h.line}  [${h.rule}] ${h.masked}`)
    }
  }
  if (blocking.length) {
    console.log(C.red(`✘ 发现 ${blocking.length} 处需人工确认的硬编码疑似凭据（处置方案见 docs/compliance/01-secret-scan.md 第 7 节；已知安全项 ${safe.length} 条）`))
    return 1
  }
  console.log(C.green(`✔ audit:secrets 通过（已核对安全命中 ${safe.length} 条）`))
  return 0
}

// ---------------------------------------------------------------- licenses
const UPSTREAM_EXPECTED = [
  ['jasminum-LICENSE', 'Jasminum', 'AGPL-3.0-or-later'],
  ['zotero-reference-LICENSE', 'MuiseDestiny/zotero-reference', 'AGPL-3.0'],
  ['zotero-reference-linker-LICENSE', 'ottersem/zotero-reference-linker', 'MIT'],
  ['reference-guard-LICENSE', 'liangliu-nlp/reference-guard', 'MIT'],
  ['zotero-style-LICENSE', 'MuiseDestiny/zotero-style', 'AGPL-3.0'],
  ['easyscholar-mcp-LICENSE', 'tanskeran/easyscholar-mcp', 'MIT'],
  ['zotero-updateifsE-LICENSE', 'redleafnew/zotero-updateifsE', 'AGPL-3.0'],
  ['llm-for-zotero-LICENSE', 'yilewang/llm-for-zotero', 'AGPL-3.0'],
  ['zotero-ocr-LICENSE', 'UB-Mannheim/zotero-ocr', 'AGPL-3.0']
]
const DISCLOSURE_EXPECTED = [
  'Jasminum',
  'zotero-reference',
  'zotero-reference-linker',
  'reference-guard',
  'zotero-style',
  'easyscholar-mcp',
  'zotero-updateifsE',
  'LLM-for-Zotero',
  'zotero-ocr',
  'accurate locate' // 占位，不参与匹配
].filter((x) => x !== 'accurate locate')

function readIf(p) { try { return fs.readFileSync(path.join(ROOT, p), 'utf8') } catch { return '' } }

function runLicenses() {
  console.log(C.bold('\n== audit:licenses =='))
  const blockers = []
  for (const f of ['LICENSE', 'THIRD_PARTY_LICENSES.md', 'ACKNOWLEDGEMENTS.md', 'COMPLIANCE_AUDIT.md', 'licenses/runtime-python-packages.csv']) {
    const ok = fs.existsSync(path.join(ROOT, f))
    console.log(`${ok ? C.green('✔') : C.red('✘')} 文档存在：${f}`)
    if (!ok) blockers.push(`${f} 缺失`)
  }
  const third = readIf('THIRD_PARTY_LICENSES.md')
  const ack = readIf('ACKNOWLEDGEMENTS.md')
  for (const name of DISCLOSURE_EXPECTED) {
    const inThird = third.toLowerCase().includes(name.toLowerCase())
    const inAck = ack.toLowerCase().includes(name.toLowerCase())
    console.log(`${inThird ? C.green('✔') : C.red('✘')} THIRD_PARTY_LICENSES.md 披露：${name}${inAck ? '' : C.yellow('（致谢未提及）')}`)
    if (!inThird) blockers.push(`THIRD_PARTY_LICENSES.md 未披露 ${name}`)
  }
  for (const [file, name, lic] of UPSTREAM_EXPECTED) {
    const p = `licenses/upstream/${file}`
    const ok = fs.existsSync(path.join(ROOT, p))
    console.log(`${ok ? C.green('✔') : C.yellow('○')} 上游许可副本：${p}  (${name}, ${lic})`)
    if (!ok) blockers.push(`缺少 ${p}`)
  }
  const upstreamDir = path.join(ROOT, 'licenses/upstream')
  if (fs.existsSync(upstreamDir) && !fs.existsSync(path.join(upstreamDir, 'README.md'))) {
    blockers.push('licenses/upstream/README.md 缺失（需记录版本/commit/获取日期/对应文件）')
  }
  const pkg = JSON.parse(readIf('package.json') || '{}')
  const ownLicense = pkg.license === 'AGPL-3.0-or-later'
  console.log(`${ownLicense ? C.green('✔') : C.red('✘')} package.json license = ${pkg.license}`)
  if (!ownLicense) blockers.push('package.json license 非 AGPL-3.0-or-later')
  return blockers
}

// ---------------------------------------------------------------- resources
function runResources() {
  console.log(C.bold('\n== audit:resources =='))
  const blockers = []
  const notes = []
  const must = [
    'resources/pdf2zh-runtime/python/LICENSE.txt',
    'resources/licenses/README.md',
    'resources/licenses/SOURCE-OFFER.md',
    'resources/licenses/THIRD-PARTY-NOTICES.txt',
    'resources/licenses/pdf2zh-runtime/COPIED-LICENSES.txt',
    'resources/licenses/pdf2zh-runtime/MISSING-PACKAGE-LICENSES.txt',
    'resources/licenses/pdf2zh-runtime/package-license-map.json',
    'resources/licenses/tesseract/LICENSE-tesseract.txt',
    'resources/licenses/tesseract/LICENSE-leptonica.txt',
    'resources/licenses/poppler/COPYING',
    'resources/licenses/runtime-assets/DOWNLOADED-AT-RUNTIME.md'
  ]
  for (const f of must) {
    const ok = fs.existsSync(path.join(ROOT, f))
    console.log(`${ok ? C.green('✔') : C.red('✘')} ${f}`)
    if (!ok) blockers.push(`缺少 ${f}`)
  }
  // 运行时目录是否存在（本地可能被 .gitignore 排除，这是预期行为）
  for (const d of ['resources/poppler/bin', 'resources/tesseract', 'resources/pdf2zh-runtime/python/Lib/site-packages']) {
    const ok = fs.existsSync(path.join(ROOT, d))
    console.log(`${ok ? C.dim('·') : C.yellow('○')} 本地运行时目录${ok ? '存在' : '不存在（需按文档重建）'}：${d}`)
  }
  // Python 包许可：优先看 dist-info 自带许可文件；缺失时按「集中归档 + 版本映射」校验，
  // 不修改第三方运行时目录，也不允许简单跳过（未映射/版本不符/文件缺失或哈希不符都会阻塞）。
  const sp = path.join(ROOT, 'resources/pdf2zh-runtime/python/Lib/site-packages')
  if (fs.existsSync(sp)) {
    const mapPath = path.join(ROOT, 'resources/licenses/pdf2zh-runtime/package-license-map.json')
    const archiveRoot = path.join(ROOT, 'resources/licenses/pdf2zh-runtime')
    let licenseMap = null
    if (fs.existsSync(mapPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(mapPath, 'utf8'))
        if (parsed && typeof parsed.packages === 'object' && parsed.packages) licenseMap = parsed.packages
      } catch (error) {
        notes.push(`package-license-map.json 解析失败：${error instanceof Error ? error.message : error}`)
      }
    }
    let total = 0
    const coveredByMap = []
    const missing = []
    for (const e of fs.readdirSync(sp, { withFileTypes: true })) {
      if (!e.isDirectory() || !e.name.endsWith('.dist-info')) continue
      total++
      const dir = path.join(sp, e.name)
      const names = fs.readdirSync(dir)
      const has = names.some((n) => /^(LICEN[CS]E|COPYING|NOTICE)(\.|$)/i.test(n)) || (fs.existsSync(path.join(dir, 'licenses')) && fs.readdirSync(path.join(dir, 'licenses')).length > 0)
      if (has) continue
      const short = e.name.replace(/\.dist-info$/, '')
      const entry = licenseMap ? licenseMap[e.name] : null
      if (!entry) {
        missing.push(`${short}（未在 package-license-map.json 映射）`)
        continue
      }
      const problems = []
      // PEP 503 名称归一化（tencentcloud_sdk_python_common 与 tencentcloud-sdk-python-common 等价）
      const normName = (value) => String(value ?? '').toLowerCase().replace(/[-_.]+/g, '-')
      if (`${normName(entry.name)}-${normName(entry.version)}` !== normName(short)) {
        problems.push(`名称/版本与 dist-info 不一致（映射 ${entry.name}-${entry.version}）`)
      }
      const rel = typeof entry.file === 'string' ? entry.file : ''
      const abs = rel ? path.resolve(archiveRoot, rel) : ''
      const insideArchive = abs && abs.startsWith(path.resolve(archiveRoot) + path.sep)
      if (!insideArchive || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
        problems.push('归档许可文件不存在')
      } else {
        const buf = fs.readFileSync(abs)
        if (buf.length < 50) problems.push('许可文件过短(空文件)')
        if (typeof entry.bytes === 'number' && buf.length !== entry.bytes) {
          problems.push(`字节数与记录不一致（记录 ${entry.bytes}，实际 ${buf.length}）`)
        }
        if (typeof entry.sha256 === 'string' && entry.sha256) {
          const actual = createHash('sha256').update(buf).digest('hex')
          if (actual !== entry.sha256) problems.push('sha256 与记录不一致')
        } else {
          problems.push('缺少 sha256 记录')
        }
      }
      if (problems.length) missing.push(`${short}（${problems.join('；')}）`)
      else coveredByMap.push(short)
    }
    const missingLabel = missing.length ? `，缺失/校验失败 ${missing.length} 个：` + missing.join(', ') : ''
    console.log(
      `Python 运行时：${total} 个发行包，dist-info 自带许可缺失 ${coveredByMap.length + missing.length} 个，` +
        `其中已集中归档并通过版本/哈希校验 ${coveredByMap.length} 个${missingLabel}`
    )
    if (coveredByMap.length) {
      notes.push(`集中归档许可（resources/licenses/pdf2zh-runtime/packages/**，经 package-license-map.json 校验）：${coveredByMap.join(', ')}`)
    }
    if (missing.length) {
      blockers.push(`Python 发行包缺许可文件且未通过集中归档校验：${missing.join('; ')}（对照 package-license-map.json 与 MISSING-PACKAGE-LICENSES.txt）`)
    }
  }
  // poppler-data 许可线索
  const pd = 'resources/poppler/share/poppler/COPYING'
  if (fs.existsSync(path.join(ROOT, pd))) notes.push(`已存在 ${pd}（仅覆盖 poppler-data 编码数据，不覆盖 poppler/bin 本体）`)
  for (const n of notes) console.log(C.dim('  · ' + n))
  return blockers
}

// ---------------------------------------------------------------- release
function runRelease() {
  console.log(C.bold('\n== audit:release =='))
  const blockers = []
  // 1) 源码入 Git 状态（AGPL 对应源码义务）
  try {
    const tracked = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\0').filter(Boolean)
    const srcTracked = tracked.filter((f) => f.startsWith('src/') && !f.endsWith('src/index.js'))
    const srcOnDisk = []
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else srcOnDisk.push(p) } }
    walk(path.join(ROOT, 'src'))
    console.log(`${srcTracked.length >= srcOnDisk.length * 0.95 ? C.green('✔') : C.red('✘')} 源码入 Git：${srcTracked.length}/${srcOnDisk.length} 个 src 文件已被跟踪`)
    if (srcTracked.length === 0) blockers.push('src/ 未纳入 Git（AGPL 对应源码义务未落实，R1）')
    else if (srcTracked.length < srcOnDisk.length) blockers.push(`src/ 仍有 ${srcOnDisk.length - srcTracked.length} 个文件未纳入 Git`)
    for (const f of ['LICENSE', 'THIRD_PARTY_LICENSES.md', 'ACKNOWLEDGEMENTS.md', 'COMPLIANCE_AUDIT.md', 'package-lock.json']) {
      const t = tracked.includes(f)
      console.log(`${t ? C.green('✔') : C.red('✘')} 已入 Git：${f}`)
      if (!t) blockers.push(`${f} 未纳入 Git`)
    }
  } catch {
    console.log(C.yellow('○ 无法调用 git，跳过 Git 跟踪检查'))
    blockers.push('无法确认 Git 跟踪状态')
  }
  // 2) 元数据占位
  const pkg = JSON.parse(readIf('package.json') || '{}')
  const eb = readIf('electron-builder.yml')
  if (/example\.com|electron-vite\.org/.test(pkg.homepage || '')) blockers.push(`package.json homepage 仍为占位：${pkg.homepage}`)
  if (/example\.com/.test(eb)) blockers.push('electron-builder.yml publish.url 仍为 example.com 占位')
  if (/appId:\s*com\.electron\.app/.test(eb)) blockers.push('electron-builder.yml appId 仍为占位 com.electron.app')
  // 3) 子审计
  const licBlockers = runLicenses()
  const resBlockers = runResources()
  // 4) secrets（报告模式，不重复阻断统计）
  const secCode = runSecretsReportOnly()
  blockers.push(...licBlockers, ...resBlockers)
  if (secCode !== 0) blockers.push('secrets：存在需处置的硬编码疑似凭据')
  // 5) 不可提交内容是否误入暂存/跟踪
  try {
    const tracked = execFileSync('git', ['-c', 'core.quotepath=false', 'ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean)
    const bad = tracked.filter((f) => /^(\.acceptance\/|dist\/|out\/|node_modules\/|resources\/pdf2zh-runtime\/(python|cache)\/|resources\/poppler\/|resources\/tesseract\/)/.test(f) || /\.(env|log|tsbuildinfo)$/.test(f))
    console.log(`${bad.length === 0 ? C.green('✔') : C.red('✘')} Git 跟踪列表不含 .acceptance/构建产物/运行时二进制/日志（命中 ${bad.length} 个）`)
    if (bad.length) blockers.push(...bad.slice(0, 10).map((f) => `不应跟踪的文件被 Git 跟踪：${f}`))
  } catch {}
  return blockers
}

function runSecretsReportOnly() {
  const orig = console.log
  const buf = []
  console.log = (...a) => buf.push(a.join(' '))
  let code = 0
  try { code = runSecrets() } finally { console.log = orig }
  for (const l of buf) console.log(l)
  return code
}

// ---------------------------------------------------------------- main
let exitCode = 0
if (cmd === 'secrets') exitCode = REPORT ? (runSecrets(), 0) : runSecrets()
else if (cmd === 'licenses') {
  const b = runLicenses()
  console.log(b.length ? C.red(`✘ ${b.length} 项待补（见 docs/compliance/02-code-provenance.md、03-runtime-licenses.md）`) : C.green('✔ audit:licenses 通过'))
  exitCode = REPORT ? 0 : (b.length ? 1 : 0)
} else if (cmd === 'resources') {
  const b = runResources()
  console.log(b.length ? C.red(`✘ ${b.length} 项待补（见 docs/compliance/03-runtime-licenses.md）`) : C.green('✔ audit:resources 通过'))
  exitCode = REPORT ? 0 : (b.length ? 1 : 0)
} else if (cmd === 'release') {
  const b = runRelease()
  console.log(C.bold('\n== 汇总 =='))
  if (!b.length) console.log(C.green('✔ release gate 通过'))
  else for (const x of b) console.log(C.red('  ✘ ' + x))
  exitCode = b.length ? 1 : 0
} else if (cmd === 'all') {
  runSecrets()
  const lb = runLicenses()
  const rb = runResources()
  console.log(C.bold('\n== 汇总（report 模式，不阻断）=='))
  console.log(`licenses 待补 ${lb.length} 项；resources 待补 ${rb.length} 项`)
  for (const x of [...lb, ...rb]) console.log(C.dim('  · ' + x))
} else {
  console.error(`未知子命令：${cmd}（可用：secrets | licenses | resources | release | all）`)
  exitCode = 2
}
process.exit(exitCode)
