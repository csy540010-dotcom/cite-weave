#!/usr/bin/env node
/**
 * OTA 发版脚本：导出安卓 JS bundle + 资源 → 复制到 tools/ota-server/data/<runtimeVersion>/ → 写 manifest.json。
 *
 * 用法（在仓库任意目录执行均可）：
 *   node tools/ota-server/publish.mjs --url http://192.168.1.10:8787
 *   node tools/ota-server/publish.mjs --runtime 1.0.0 --url https://ota.example.com
 *   node tools/ota-server/publish.mjs --url http://127.0.0.1:8787 --no-export --dist android-app/.tmp-ota-export
 *
 * 参数：
 *   --runtime <v>     目标 runtimeVersion，默认读取 android-app/app.json 的 runtimeVersion
 *   --url <base>      手机访问热更新服务的根地址（不含 /manifest），默认 OTA_PUBLIC_URL 或 http://127.0.0.1:8787
 *   --dist <dir>      复用已有导出目录（配合 --no-export），默认 android-app/.tmp-ota-export
 *   --no-export       跳过 npx expo export，直接用 --dist 目录
 *   --data-dir <dir>  数据目录，默认 OTA_DATA_DIR 或 tools/ota-server/data
 *   --keep            发布完成后保留导出目录（默认删除临时导出目录）
 *   --help            显示帮助
 */
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  assetFileName,
  buildManifest,
  contentTypeForExtension,
  md5Hex,
  normalizeFileExtension,
  sha256Base64Url
} from './protocol.mjs'

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(SERVER_DIR, '..', '..')
const APP_DIR = path.join(REPO_ROOT, 'android-app')
const APP_JSON_FILE = path.join(APP_DIR, 'app.json')

const HELP = `OTA 发版脚本（Expo Updates 协议 v1）

用法：node tools/ota-server/publish.mjs [选项]

  --runtime <v>     目标 runtimeVersion（默认读取 android-app/app.json 的 runtimeVersion）
  --url <base>      手机访问服务的根地址，如 http://192.168.1.10:8787（必须不带 /manifest）
  --dist <dir>      导出目录（默认 android-app/.tmp-ota-export）
  --no-export       跳过 npx expo export，复用 --dist 目录里已有产物
  --data-dir <dir>  数据目录（默认 OTA_DATA_DIR 或 tools/ota-server/data）
  --keep            保留导出目录
  --help            显示本帮助`

function parseArgs(argv) {
  const options = {
    runtime: '',
    url: '',
    dist: '',
    dataDir: '',
    noExport: false,
    keep: false,
    help: false
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = () => {
      const value = argv[i + 1]
      if (value === undefined || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少取值`)
      i += 1
      return value
    }
    if (arg === '--runtime') options.runtime = next()
    else if (arg.startsWith('--runtime=')) options.runtime = arg.slice('--runtime='.length)
    else if (arg === '--url') options.url = next()
    else if (arg.startsWith('--url=')) options.url = arg.slice('--url='.length)
    else if (arg === '--dist') options.dist = next()
    else if (arg.startsWith('--dist=')) options.dist = arg.slice('--dist='.length)
    else if (arg === '--data-dir') options.dataDir = next()
    else if (arg.startsWith('--data-dir=')) options.dataDir = arg.slice('--data-dir='.length)
    else if (arg === '--no-export') options.noExport = true
    else if (arg === '--keep') options.keep = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`未知参数：${arg}（用 --help 查看用法）`)
  }
  return options
}

function readAppJson() {
  try {
    const parsed = JSON.parse(fs.readFileSync(APP_JSON_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' && parsed.expo ? parsed.expo : {}
  } catch {
    return {}
  }
}

function normalizeBaseUrl(raw) {
  const value = String(raw || '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\/[^/\s]+/i.test(value)) {
    throw new Error(`--url 必须是 http(s):// 开头的服务根地址（如 http://192.168.1.10:8787）：${raw}`)
  }
  // 允许用户误把 /manifest 带进来，这里自动裁掉
  return value.replace(/\/manifest$/i, '')
}

function normalizeRel(relPath) {
  return String(relPath || '').replace(/\\/g, '/')
}

function resolveDistFile(distDir, relPath) {
  const abs = path.resolve(distDir, normalizeRel(relPath))
  const root = path.resolve(distDir)
  if (!abs.startsWith(root + path.sep)) throw new Error(`导出文件路径超出导出目录：${relPath}`)
  return abs
}

function writeFileAtomic(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  const fd = fs.openSync(tmp, 'w')
  try {
    fs.writeFileSync(fd, content)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmp, file)
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function runExport(distDir) {
  fs.rmSync(distDir, { recursive: true, force: true })
  const args = ['expo', 'export', '--platform', 'android']
  const isWindows = process.platform === 'win32'
  const fullArgs = isWindows
    ? [...args, `"--output-dir=${distDir}"`]
    : [...args, '--output-dir', distDir]
  console.log(`[ota-publish] 执行 npx ${args.join(' ')} --output-dir ${distDir}`)
  const result = spawnSync('npx', fullArgs, {
    cwd: APP_DIR,
    stdio: 'inherit',
    shell: isWindows
  })
  if (result.error) throw result.error
  if (result.status !== 0) {
    throw new Error(`npx expo export 失败（退出码 ${result.status}）`)
  }
}

function stageAsset(distDir, assetsDir, relPath, extHint) {
  const source = resolveDistFile(distDir, relPath)
  const buffer = fs.readFileSync(source)
  const hash = sha256Base64Url(buffer)
  const ext =
    normalizeFileExtension(extHint) ||
    normalizeFileExtension(path.extname(normalizeRel(relPath))) ||
    'bin'
  const fileName = assetFileName(hash, ext)
  const destination = path.join(assetsDir, fileName)
  let existed = false
  try {
    const stat = fs.statSync(destination)
    existed = stat.isFile() && stat.size === buffer.length
  } catch {
    existed = false
  }
  if (!existed) fs.writeFileSync(destination, buffer)
  return {
    key: path.posix.basename(normalizeRel(relPath)),
    hash,
    contentType: contentTypeForExtension(ext),
    fileExtension: `.${ext}`,
    file: fileName,
    size: buffer.length,
    existed
  }
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return
  }

  const appJson = readAppJson()
  const appRuntime = typeof appJson.runtimeVersion === 'string' ? appJson.runtimeVersion : ''
  const runtime = (options.runtime || appRuntime || String(appJson.version || '')).trim()
  if (!runtime) throw new Error('无法确定 runtimeVersion：请传 --runtime 或在 app.json 里设置 runtimeVersion')
  if (appRuntime && runtime !== appRuntime) {
    console.warn(
      `[ota-publish] 警告：--runtime ${runtime} 与 android-app/app.json 的 runtimeVersion（${appRuntime}）不一致，` +
        '当前 APK 只接受与其 runtimeVersion 相同的更新'
    )
  }

  const port = process.env.PORT || '8787'
  const baseUrl = normalizeBaseUrl(options.url || process.env.OTA_PUBLIC_URL || `http://127.0.0.1:${port}`)
  const distDir = options.dist ? path.resolve(process.cwd(), options.dist) : path.join(APP_DIR, '.tmp-ota-export')
  const dataDir = path.resolve(options.dataDir || process.env.OTA_DATA_DIR || path.join(SERVER_DIR, 'data'))
  const runtimeDir = path.join(dataDir, runtime)
  const assetsDir = path.join(runtimeDir, 'assets')

  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/i.test(baseUrl)) {
    console.warn(
      `[ota-publish] 提示：--url ${baseUrl} 是本机回环地址，手机访问不到；给手机用时请改成电脑内网 IP 或公网地址重新发布`
    )
  }

  let exportedByUs = false
  try {
    if (!options.noExport) {
      runExport(distDir)
      exportedByUs = true
    } else if (!fs.existsSync(path.join(distDir, 'metadata.json'))) {
      throw new Error(`--no-export 需要已存在的导出目录（缺 metadata.json）：${distDir}`)
    }

    const metadataPath = path.join(distDir, 'metadata.json')
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8'))
    const platformMeta = metadata && metadata.fileMetadata ? metadata.fileMetadata.android : null
    if (!platformMeta || typeof platformMeta.bundle !== 'string') {
      throw new Error(`导出产物缺少 android fileMetadata：${metadataPath}`)
    }

    fs.mkdirSync(assetsDir, { recursive: true })

    const bundle = stageAsset(distDir, assetsDir, platformMeta.bundle, path.extname(normalizeRel(platformMeta.bundle)))
    bundle.key = md5Hex(fs.readFileSync(resolveDistFile(distDir, platformMeta.bundle)))

    const assets = []
    for (const asset of Array.isArray(platformMeta.assets) ? platformMeta.assets : []) {
      if (!asset || typeof asset.path !== 'string') continue
      const staged = stageAsset(distDir, assetsDir, asset.path, asset.ext)
      assets.push({
        key: staged.key,
        hash: staged.hash,
        contentType: staged.contentType,
        fileExtension: staged.fileExtension,
        file: staged.file
      })
    }

    const manifest = buildManifest({
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      runtimeVersion: runtime,
      publicBaseUrl: baseUrl,
      bundle: {
        key: bundle.key,
        hash: bundle.hash,
        contentType: bundle.contentType,
        file: bundle.file
      },
      assets
    })

    const manifestPath = path.join(runtimeDir, 'manifest.json')
    writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)

    const totalFiles = assets.length + 1
    const assetsBytes = assets.reduce((sum, item) => {
      try {
        return sum + fs.statSync(path.join(assetsDir, item.file)).size
      } catch {
        return sum
      }
    }, 0)
    const grandTotal = bundle.size + assetsBytes

    console.log('')
    console.log('[ota-publish] 发布完成')
    console.log(`  updateId       : ${manifest.id}`)
    console.log(`  runtimeVersion : ${manifest.runtimeVersion}`)
    console.log(`  createdAt      : ${manifest.createdAt}`)
    console.log(`  manifest 地址  : ${baseUrl}/manifest`)
    console.log(`  launchAsset    : ${bundle.file}（${formatBytes(bundle.size)}，key=${bundle.key}）`)
    console.log(`  assets         : ${assets.length} 个（合计 ${formatBytes(assetsBytes)}）`)
    console.log(`  文件总数/总大小: ${totalFiles} 个 / ${formatBytes(grandTotal)}`)
    console.log(`  数据目录       : ${runtimeDir}`)
    console.log(`  manifest 文件  : ${manifestPath}`)
    console.log('')
    console.log('[ota-publish] 下一步：启动（或保持运行）热更新服务，然后在 App「设置 → 关于 → 热更新」填写服务地址并检查更新')
  } finally {
    if (exportedByUs && !options.keep) {
      try {
        fs.rmSync(distDir, { recursive: true, force: true })
      } catch {
        // 清理失败不影响发布结果
      }
    } else if (exportedByUs && options.keep) {
      console.log(`[ota-publish] 已保留导出目录：${distDir}`)
    }
  }
}

try {
  main()
} catch (error) {
  console.error(`[ota-publish] 发布失败：${error.message}`)
  process.exit(1)
}
