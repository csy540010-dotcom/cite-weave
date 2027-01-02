import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildBatches,
  collectTranslatable,
  extractJsonObject,
  headingTranslationOverride,
  mergeTranslations,
  needsTranslation,
  TITLE_KEY
} from '../android-app/src/reader/reflowTranslateCore.ts'
import { parseRichMarkup, toUnicodeScript } from '../android-app/src/components/richTextMarkup.ts'

const baseResult = () => ({
  version: 1,
  engine: 'local-layout-v5',
  fileHash: 'fh',
  title: 'Visible Light Photoredox Catalysis',
  pages: 3,
  createdAt: '2027-01-01T00:00:00.000Z',
  stats: { blocks: 7, chars: 0, headings: 2, figures: 0, formulas: 1 },
  blocks: [
    { id: 'b1', type: 'heading', role: 'title', level: 1, text: 'Visible Light Photoredox Catalysis', page: 1 },
    { id: 'b2', type: 'heading', role: 'authors', level: 2, text: 'Christopher K. Prier', page: 1 },
    { id: 'b3', type: 'heading', role: 'abstract', level: 1, text: 'Abstract', page: 1 },
    { id: 'b4', type: 'paragraph', text: 'Catalysis is the key.', richText: 'Catalysis is the key to Ru(bpy)^{2+} and k_{cat}.', page: 1 },
    { id: 'b5', type: 'list', items: ['First item', 'Second item'], text: 'First item\nSecond item', page: 2 },
    { id: 'b6', type: 'formula', text: 'E = mc2', latex: 'E = mc^2', page: 2 },
    { id: 'b9', type: 'figure', text: 'Figure 1. Catalytic cycle', page: 2 },
    { id: 'b10', type: 'paragraph', text: '这是一段已经翻译好的中文段落。', page: 2 },
    { id: 'b7', type: 'heading', role: 'references', level: 1, text: 'References', page: 3 },
    { id: 'b8', type: 'paragraph', role: 'references', text: '1. A reference entry in English.', page: 3 }
  ]
})

test('needsTranslation 跳过中文、纯数字与过短文本', () => {
  assert.equal(needsTranslation('Catalysis is the key.'), true)
  assert.equal(needsTranslation('这是一段中文。'), false)
  assert.equal(needsTranslation('12 + 3 = 15'), false)
  assert.equal(needsTranslation('a'), false)
  assert.equal(needsTranslation(''), false)
})

test('collectTranslatable 跳过作者/参考文献/公式，优先取 richText 保留上下标标记', () => {
  const units = collectTranslatable(baseResult())
  const ids = units.map((unit) => unit.id)
  assert.equal(ids.includes(TITLE_KEY), true)
  assert.equal(ids.includes('b2'), false, '作者不翻译')
  assert.equal(ids.includes('b6'), false, '公式不翻译')
  assert.equal(ids.includes('b7'), false, '参考文献标题不翻译')
  assert.equal(ids.includes('b8'), false, '参考文献条目不翻译')
  assert.equal(ids.includes('b10'), false, '已是中文的段落不翻译')
  const para = units.find((unit) => unit.id === 'b4')
  assert.ok(para)
  assert.match(para.text, /\^\{2\+\}.*_\{cat\}/)
  const list = units.find((unit) => unit.id === 'b5')
  assert.equal(list.text, 'First item\nSecond item')
  const fig = units.find((unit) => unit.id === 'b9')
  assert.equal(fig.text, 'Figure 1. Catalytic cycle')
  const seen = new Set(units.map((unit) => unit.text))
  assert.equal(seen.size, units.length, '同一文本只翻译一次')
})

test('buildBatches 按字符数与条数分批且不丢条目', () => {
  const units = Array.from({ length: 25 }, (_, i) => ({ id: `u${i}`, text: 'word '.repeat(20) }))
  const batches = buildBatches(units)
  assert.ok(batches.length > 1)
  assert.equal(batches.flat().length, 25)
  for (const batch of batches) {
    assert.ok(batch.length <= 10)
    assert.ok(batch.reduce((sum, unit) => sum + unit.text.length, 0) <= 1600 + 120)
  }
  assert.deepEqual(buildBatches([]), [])
})

test('extractJsonObject 容忍代码块与前后解释文字', () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":"译文"}\n```'), { a: '译文' })
  assert.deepEqual(extractJsonObject('结果如下：{"b":"x"} 完毕'), { b: 'x' })
  assert.equal(extractJsonObject('not json'), null)
  assert.equal(extractJsonObject('[1,2,3]'), null)
})

test('mergeTranslations 只写入非空字符串并统计新增数', () => {
  const map = {}
  const added = mergeTranslations(
    map,
    [
      { id: 'a', text: 'A' },
      { id: 'b', text: 'B' },
      { id: 'c', text: 'C' }
    ],
    { a: '甲', b: '   ', d: '丁' }
  )
  assert.equal(added, 1)
  assert.deepEqual(map, { a: '甲' })
})

test('章节标题固定译名：Abstract → 摘要，不会出现「抽象的」', () => {
  assert.equal(headingTranslationOverride('Abstract'), '摘要')
  assert.equal(headingTranslationOverride('ABSTRACT:'), '摘要')
  assert.equal(headingTranslationOverride('2.1 Introduction'), '引言')
  assert.equal(headingTranslationOverride('Keywords'), '关键词')
  assert.equal(headingTranslationOverride('References'), '参考文献')
  assert.equal(headingTranslationOverride('A Novel Method for Catalysis'), undefined)
})

test('上下标标记解析与 Unicode 转换', () => {
  const segments = parseRichMarkup('Ru(bpy)_{3}^{2+} 与 k_{cat} 以及 x^{n}')
  assert.deepEqual(
    segments.filter((seg) => seg.script),
    [
      { text: '3', script: 'sub' },
      { text: '2+', script: 'sup' },
      { text: 'cat', script: 'sub' },
      { text: 'n', script: 'sup' }
    ]
  )
  assert.equal(toUnicodeScript('2+', 'sup'), '²⁺')
  assert.equal(toUnicodeScript('n', 'sup'), 'ⁿ')
  assert.equal(toUnicodeScript('cat', 'sub'), null)
  assert.equal(parseRichMarkup('没有标记的文本').length, 1)
})
