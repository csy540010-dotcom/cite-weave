/**
 * 同步协议 + 随记纯函数回归测试（Node 22 原生 TypeScript 支持 + node:test，不引入额外依赖）。
 * 覆盖：
 * - 桌面端 / 安卓端两份 canonical.ts 合并结果一致（镜像文件不能漂移）；
 * - mergeDocs：条目级 LWW、墓碑删除、墓碑之后的编辑胜出、collections 并集、extras/settings 按 updatedAt；
 * - stableStringify / hashText 稳定；
 * - paperKeyOf / articleKeyOf 的 DOI / URL / 标题兜底规则。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import * as desktop from '../src/shared/sync/canonical.ts'
import * as android from '../android-app/src/sync/canonical.ts'

const {
  emptyDoc,
  mergeDocs,
  stableStringify,
  hashText,
  paperKeyOf,
  articleKeyOf,
  normalizeDoi,
  normalizeUrl
} = desktop

function paper(id, title, updatedAt) {
  return { id, title, updatedAt }
}

function docWith(papers, tombstones = {}) {
  const doc = emptyDoc()
  doc.papers = papers
  doc.tombstones.papers = tombstones
  return doc
}

test('两端 canonical.ts 合并结果一致（镜像不漂移）', () => {
  const local = emptyDoc()
  local.papers = { a: paper('a', '本地旧', 100), b: paper('b', '本地新', 300) }
  local.articles = { x: { id: 'x', title: '文章本地', updatedAt: 200 } }
  local.notes = { n1: { id: 'n1', title: '随记', updatedAt: 50 } }
  local.collections = { papers: ['分类甲'], articles: [], notes: ['随记分组'] }
  local.extras = { k1: { value: 'l1', updatedAt: 10 }, k2: { value: 'l2', updatedAt: 90 } }
  local.settings = { shared: { aiModel: 'local-model', updatedAt: 5 } }
  local.tombstones.papers = { gone: 400 }

  const remote = emptyDoc()
  remote.papers = {
    a: paper('a', '远程新', 150),
    b: paper('b', '远程旧', 250),
    gone: paper('gone', '复活?', 350),
    c: paper('c', '远程独有', 120)
  }
  remote.articles = { x: { id: 'x', title: '文章远程', updatedAt: 300 } }
  remote.notes = {}
  remote.collections = { papers: ['分类乙'], articles: ['文章分类'], notes: [] }
  remote.extras = { k1: { value: 'r1', updatedAt: 20 }, k2: { value: 'r2', updatedAt: 80 }, k3: { value: 'r3', updatedAt: 1 } }
  remote.settings = { shared: { aiModel: 'remote-model', updatedAt: 9 } }

  const expected = mergeDocs(local, remote)
  const actual = android.mergeDocs(local, remote)
  assert.deepEqual(actual, expected)

  // 合并语义断言（避免两端一起错）
  assert.equal(expected.papers.a.title, '远程新', 'updatedAt 更大者胜')
  assert.equal(expected.papers.b.title, '本地新', 'updatedAt 更小者不覆盖本地')
  assert.equal(expected.papers.c.title, '远程独有')
  assert.equal(expected.papers.gone, undefined, '墓碑 ts=400 > 远程 updatedAt=350 → 删除')
  assert.equal(expected.tombstones.papers.gone, 400, '墓碑需要继续保留以传播删除')
  assert.deepEqual(expected.collections.papers.sort(), ['分类乙', '分类甲'].sort(), '分类名取并集')
  assert.deepEqual(expected.collections.articles, ['文章分类'])
  assert.equal(expected.extras.k1.value, 'r1')
  assert.equal(expected.extras.k2.value, 'l2')
  assert.equal(expected.extras.k3.value, 'r3')
  assert.equal(expected.settings.shared.aiModel, 'remote-model')
})

test('墓碑之后的编辑以编辑为准', () => {
  const local = docWith({}, { p9: 500 })
  const remote = docWith({ p9: paper('p9', '墓碑后编辑', 600) })
  const merged = mergeDocs(local, remote)
  assert.equal(merged.papers.p9.title, '墓碑后编辑')
  assert.equal(merged.tombstones.papers.p9, undefined)
})

test('本地墓碑删除远端旧版本', () => {
  const local = docWith({}, { p1: 800 })
  const remote = docWith({ p1: paper('p1', '旧数据', 100) })
  const merged = mergeDocs(local, remote)
  assert.equal(merged.papers.p1, undefined)
  assert.equal(merged.tombstones.papers.p1, 800)
})

test('remote 为 null 时返回本地副本', () => {
  const local = docWith({ a: paper('a', 'A', 1) })
  const merged = mergeDocs(local, null)
  assert.deepEqual(merged, local)
  merged.papers.a.title = '改动副本'
  assert.equal(local.papers.a.title, 'A', '不应共享引用')
})

test('stableStringify 与 hashText 稳定且键序无关', () => {
  const a = { b: 1, a: [1, { y: 2, x: 1 }], c: null }
  const b = { c: null, a: [1, { x: 1, y: 2 }], b: 1 }
  assert.equal(stableStringify(a), stableStringify(b))
  assert.equal(hashText(stableStringify(a)), hashText(stableStringify(b)))
  assert.notEqual(hashText('a'), hashText('b'))
})

test('DOI / URL 归一化与 key 生成', () => {
  assert.equal(normalizeDoi('https://doi.org/10.1000/ABC'), '10.1000/abc')
  assert.equal(normalizeDoi('DOI: 10.1000/xyz'), '10.1000/xyz')
  assert.equal(paperKeyOf({ doi: 'https://doi.org/10.1000/Abc', id: 'id1' }), 'doi:10.1000/abc')
  assert.equal(paperKeyOf({ id: '  id2  ', title: '标题' }), 'id:id2')
  assert.equal(paperKeyOf({ title: 'Deep Learning', year: '2015' }), 'title:deeplearning|2015')

  assert.equal(normalizeUrl('HTTPS://Example.COM/PATH/?q=1#frag'), 'https://example.com/PATH?q=1')
  assert.equal(normalizeUrl('https://example.com/path/'), 'https://example.com/path')
  assert.equal(articleKeyOf({ url: 'https://Example.com/p/1/', id: 'a1' }), 'url:https://example.com/p/1')
  assert.equal(articleKeyOf({ id: 'a2', title: '文章' }), 'id:a2')
})
