/**
 * 自建 OTA 热更新服务的协议纯函数测试（node:test，不引入第三方依赖）。
 * 覆盖 tools/ota-server/protocol.mjs：
 * - manifest 必填字段与字段顺序、资产 hash 格式（SHA-256 base64url 无填充）、URL 拼接；
 * - 响应头：expo-protocol-version: 1 / expo-sfv-version: 0 / expo-manifest-filters /
 *   expo-server-defined-headers（空 SFV 字典写空字符串）/ cache-control / content-type；
 * - 内容协商与 selectUpdate：android + 匹配 runtime → 最新 createdAt；runtime 不匹配 → 204；
 *   非 android → 404；不支持的 accept → 406；客户端已在最新版本 → 204。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ASSET_FILE_RE,
  MANIFEST_CONTENT_TYPE,
  PROTOCOL_VERSION,
  SFV_VERSION,
  assetFileName,
  buildManifest,
  contentTypeForExtension,
  joinUrl,
  manifestHeaders,
  negotiateManifestContentType,
  noUpdateHeaders,
  normalizeFileExtension,
  selectUpdate,
  sha256Base64Url
} from '../tools/ota-server/protocol.mjs'

const BASE_URL = 'http://192.168.1.10:8787'
const FIXED_CREATED_AT = '2027-01-01T08:00:00.000Z'
const FIXED_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301'

function sampleManifest(overrides = {}) {
  return buildManifest({
    id: FIXED_ID,
    createdAt: FIXED_CREATED_AT,
    runtimeVersion: '1.0.0',
    publicBaseUrl: `${BASE_URL}/`,
    bundle: {
      key: 'bundle-md5-key',
      hash: sha256Base64Url('bundle-content'),
      contentType: 'application/javascript',
      file: 'bundle-hash.hbc'
    },
    assets: [
      {
        key: '778ffc9fe8773a878e9c30a6304784de',
        hash: sha256Base64Url('asset-content'),
        contentType: contentTypeForExtension('png'),
        fileExtension: '.png',
        file: 'asset-hash.png'
      }
    ],
    ...overrides
  })
}

test('sha256Base64Url 输出 base64url 且无填充（标准向量）', () => {
  assert.equal(sha256Base64Url(''), '47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU')
  assert.equal(sha256Base64Url('hello'), 'LPJNul-wow4m6DsqxbninhsWHlwfp0JecwQzYpOLmCQ')
  for (const sample of ['', 'hello', '中文内容', 'x'.repeat(4096)]) {
    const hash = sha256Base64Url(sample)
    assert.match(hash, /^[A-Za-z0-9_-]{43}$/)
    assert.ok(!hash.includes('='), 'base64url 不应包含 = 填充')
  }
})

test('buildManifest 产出协议 v1 必填字段', () => {
  const manifest = sampleManifest()
  assert.deepEqual(Object.keys(manifest), [
    'id',
    'createdAt',
    'runtimeVersion',
    'launchAsset',
    'assets',
    'metadata',
    'extra'
  ])
  assert.equal(manifest.id, FIXED_ID)
  assert.equal(manifest.createdAt, FIXED_CREATED_AT)
  assert.equal(manifest.runtimeVersion, '1.0.0')
  assert.deepEqual(manifest.metadata, {})
  assert.deepEqual(manifest.extra, {})
  assert.ok(!Number.isNaN(Date.parse(manifest.createdAt)), 'createdAt 必须是合法 ISO 8601')

  // launchAsset：key / contentType / url 必填，hash 有值；按规范省略 fileExtension
  assert.equal(manifest.launchAsset.key, 'bundle-md5-key')
  assert.equal(manifest.launchAsset.contentType, 'application/javascript')
  assert.equal(manifest.launchAsset.url, `${BASE_URL}/assets/bundle-hash.hbc`)
  assert.ok(!('fileExtension' in manifest.launchAsset), 'launchAsset 不应带 fileExtension')
  assert.match(manifest.launchAsset.hash, /^[A-Za-z0-9_-]{43}$/)

  // assets：hash / key / contentType / fileExtension(以 . 开头) / url
  assert.equal(manifest.assets.length, 1)
  const asset = manifest.assets[0]
  assert.equal(asset.key, '778ffc9fe8773a878e9c30a6304784de')
  assert.equal(asset.contentType, 'image/png')
  assert.equal(asset.fileExtension, '.png')
  assert.equal(asset.url, `${BASE_URL}/assets/asset-hash.png`)
  assert.match(asset.hash, /^[A-Za-z0-9_-]{43}$/)
  assert.ok(!asset.hash.includes('='))
})

test('buildManifest 拒绝非法输入（id / hash / url / 文件名）', () => {
  assert.throws(() => sampleManifest({ id: 'not-a-uuid' }), /UUID/)
  assert.throws(() => sampleManifest({ createdAt: 'not-a-date' }), /ISO 8601/)
  assert.throws(() => sampleManifest({ runtimeVersion: '' }), /runtimeVersion/)
  assert.throws(() => sampleManifest({ publicBaseUrl: 'ftp://x' }), /http/)
  assert.throws(
    () =>
      sampleManifest({
        assets: [
          {
            key: 'k',
            hash: 'has-padding=',
            contentType: 'image/png',
            fileExtension: '.png',
            file: 'a.png'
          }
        ]
      }),
    /base64url/
  )
  assert.throws(
    () =>
      sampleManifest({
        assets: [
          {
            key: 'k',
            hash: sha256Base64Url('x'),
            contentType: 'image/png',
            fileExtension: '.png',
            file: '../escape.png'
          }
        ]
      }),
    /文件名不合法/
  )
})

test('joinUrl / assetFileName / normalizeFileExtension / contentTypeForExtension', () => {
  assert.equal(joinUrl('http://a:1/', 'assets', 'x.png'), 'http://a:1/assets/x.png')
  assert.equal(joinUrl('http://a:1', '/assets/', 'x.png'), 'http://a:1/assets/x.png')
  assert.equal(assetFileName('abc', '.PNG'), 'abc.png')
  assert.equal(normalizeFileExtension('.HBC'), 'hbc')
  assert.equal(contentTypeForExtension('hbc'), 'application/javascript')
  assert.equal(contentTypeForExtension('.js'), 'application/javascript')
  assert.equal(contentTypeForExtension('png'), 'image/png')
  assert.equal(contentTypeForExtension('JPG'), 'image/jpeg')
  assert.equal(contentTypeForExtension('ttf'), 'font/ttf')
  assert.equal(contentTypeForExtension('unknown-ext'), 'application/octet-stream')
  // 内容寻址文件名可能以 base64url 的 '-' / '_' 开头，但绝不能带路径分隔符或 '..'
  assert.ok(ASSET_FILE_RE.test('_6fuRbdkBbpzkhSVAI99aMneY5X0tpQdsGNGX244IyA.png'))
  assert.ok(ASSET_FILE_RE.test('-abc.hbc'))
  assert.ok(!ASSET_FILE_RE.test('../manifest.json'))
  assert.ok(!ASSET_FILE_RE.test('a/b.png'))
  assert.ok(!ASSET_FILE_RE.test('.hidden'))
})

test('manifestHeaders 包含协议必需响应头（SFV 空字典写空字符串）', () => {
  const manifest = sampleManifest()
  const headers = manifestHeaders({ manifest, contentType: MANIFEST_CONTENT_TYPE })
  assert.equal(headers['expo-protocol-version'], '1')
  assert.equal(headers['expo-sfv-version'], '0')
  assert.equal(headers['expo-protocol-version'], String(PROTOCOL_VERSION))
  assert.equal(headers['expo-sfv-version'], String(SFV_VERSION))
  assert.ok('expo-manifest-filters' in headers, '必须发送 expo-manifest-filters')
  assert.ok('expo-server-defined-headers' in headers, '必须发送 expo-server-defined-headers')
  // 无过滤条件 / 无自定义头：空 SFV 字典（客户端 Parser("") 解析为 {}）
  assert.equal(headers['expo-manifest-filters'], '')
  assert.equal(headers['expo-server-defined-headers'], '')
  assert.equal(headers['cache-control'], 'private, max-age=0')
  assert.equal(headers['content-type'], 'application/expo+json')

  // 默认 content-type 为 application/expo+json，可切换为 application/json
  assert.equal(manifestHeaders()['content-type'], 'application/expo+json')
  assert.equal(manifestHeaders({ contentType: 'application/json' })['content-type'], 'application/json')
})

test('noUpdateHeaders 只含协议头，不含 content-type', () => {
  const headers = noUpdateHeaders()
  assert.equal(headers['expo-protocol-version'], '1')
  assert.equal(headers['expo-sfv-version'], '0')
  assert.equal(headers['expo-manifest-filters'], '')
  assert.equal(headers['expo-server-defined-headers'], '')
  assert.equal(headers['cache-control'], 'private, max-age=0')
  assert.ok(!('content-type' in headers))
})

test('negotiateManifestContentType 按 Accept 协商 JSON 响应', () => {
  // expo-updates 安卓客户端实际发送的 Accept
  assert.equal(
    negotiateManifestContentType('multipart/mixed,application/expo+json,application/json'),
    'application/expo+json'
  )
  assert.equal(negotiateManifestContentType('application/json'), 'application/json')
  assert.equal(negotiateManifestContentType('application/expo+json;q=0.9, application/json;q=0.8'), 'application/expo+json')
  assert.equal(negotiateManifestContentType('application/json;q=0.5, application/expo+json;q=0.9'), 'application/expo+json')
  assert.equal(negotiateManifestContentType('*/*'), 'application/expo+json')
  assert.equal(negotiateManifestContentType('application/*'), 'application/expo+json')
  assert.equal(negotiateManifestContentType(''), 'application/expo+json')
  assert.equal(negotiateManifestContentType(undefined), 'application/expo+json')
  // 只接受 multipart 或 HTML：无法用 JSON manifest 满足 → null（406）
  assert.equal(negotiateManifestContentType('multipart/mixed'), null)
  assert.equal(negotiateManifestContentType('text/html'), null)
  assert.equal(negotiateManifestContentType('application/expo+json;q=0'), null)
})

test('selectUpdate：android + 匹配 runtime 返回 createdAt 最新的更新', () => {
  const older = sampleManifest({ id: '00000000-0000-4000-8000-000000000001', createdAt: '2027-01-01T01:00:00.000Z' })
  const newer = sampleManifest({ id: '00000000-0000-4000-8000-000000000002', createdAt: '2027-01-02T01:00:00.000Z' })
  const otherRuntime = sampleManifest({
    id: '00000000-0000-4000-8000-000000000003',
    createdAt: '2027-01-03T01:00:00.000Z',
    runtimeVersion: '2.0.0'
  })

  const result = selectUpdate({
    updates: [older, otherRuntime, newer],
    platform: 'android',
    runtimeVersion: '1.0.0',
    accept: 'multipart/mixed,application/expo+json,application/json'
  })
  assert.equal(result.status, 200)
  assert.equal(result.manifest.id, newer.id)
  assert.equal(result.contentType, 'application/expo+json')
  assert.equal(result.reason, null)

  // Accept: application/json 时 content-type 跟着变
  const jsonResult = selectUpdate({
    updates: [older, newer],
    platform: 'ANDROID',
    runtimeVersion: '1.0.0',
    accept: 'application/json'
  })
  assert.equal(jsonResult.status, 200)
  assert.equal(jsonResult.contentType, 'application/json')

  // 客户端已运行最新版本 → 204
  const upToDate = selectUpdate({
    updates: [older, newer],
    platform: 'android',
    runtimeVersion: '1.0.0',
    accept: 'application/json',
    currentUpdateId: newer.id
  })
  assert.equal(upToDate.status, 204)
  assert.equal(upToDate.manifest, null)
})

test('selectUpdate：runtime 不匹配 / 无发布 → 204', () => {
  const manifest = sampleManifest()
  const mismatch = selectUpdate({
    updates: [manifest],
    platform: 'android',
    runtimeVersion: '9.9.9',
    accept: 'application/json'
  })
  assert.equal(mismatch.status, 204)
  assert.equal(mismatch.manifest, null)

  const empty = selectUpdate({ updates: [], platform: 'android', runtimeVersion: '1.0.0', accept: '*/*' })
  assert.equal(empty.status, 204)
  assert.equal(empty.manifest, null)

  const missingRuntime = selectUpdate({ updates: [manifest], platform: 'android', accept: '*/*' })
  assert.equal(missingRuntime.status, 204)
})

test('selectUpdate：非 android 平台 → 404', () => {
  const manifest = sampleManifest()
  for (const platform of ['ios', 'web', '', undefined]) {
    const result = selectUpdate({
      updates: [manifest],
      platform,
      runtimeVersion: '1.0.0',
      accept: 'application/json'
    })
    assert.equal(result.status, 404, `platform=${String(platform)} 应返回 404`)
    assert.equal(result.manifest, null)
  }
})

test('selectUpdate：不支持的 accept → 406', () => {
  const manifest = sampleManifest()
  const result = selectUpdate({
    updates: [manifest],
    platform: 'android',
    runtimeVersion: '1.0.0',
    accept: 'text/html'
  })
  assert.equal(result.status, 406)
  assert.equal(result.manifest, null)

  const multipartOnly = selectUpdate({
    updates: [manifest],
    platform: 'android',
    runtimeVersion: '1.0.0',
    accept: 'multipart/mixed'
  })
  assert.equal(multipartOnly.status, 406)
})
