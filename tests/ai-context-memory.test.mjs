/**
 * AI 助手「省额度 / 记忆」回归测试（node:test + Node 原生 TypeScript 类型擦除）：
 * - 上下文路由：问候 / 通用问答不带文献上下文，通用知识只带摘要，涉及文献或文献库才全量，追问延续上一轮；
 * - 文献库索引：默认覆盖全部文献、按 id 稳定排序、预算内补摘要、超预算注明省略；
 * - 相关其他文献：排除当前文献、按关键词相关度挑选、预算限制；
 * - 会话记忆 / 线程复用：哈希与线程键稳定、任一要素变化换键；更早提问摘要只含窗口外的提问；
 * - 提示词拆分：稳定前缀不随提问变化，文献库索引在稳定前缀里，可变尾部单独返回。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register(new URL('./helpers/ts-extension-resolve.mjs', import.meta.url))

const { resolveContextPlan, paperKeywordOverlap } = await import(
  '../src/renderer/src/ai/contextRouter.ts'
)
const { buildLibraryIndexBlock, selectRelatedLibraryPapers } = await import(
  '../src/renderer/src/ai/libraryContext.ts'
)
const { buildEarlierQuestionsDigest, buildThreadKey, hashStableText } = await import(
  '../src/renderer/src/ai/contextMemory.ts'
)
const {
  buildBriefSystemPrompt,
  buildLightSystemPrompt,
  buildPaperPromptParts,
  buildWorkspacePromptParts
} = await import('../src/renderer/src/ai/promptBuilders.ts')

const PAPER = {
  recordId: 'paper-a',
  title: 'Ferulic acid production in Escherichia coli',
  authors: ['Alice Zhang', 'Bob Li'],
  year: '2025',
  venue: 'Metabolic Engineering',
  doi: '10.1000/xyz',
  abstract: 'We engineered Escherichia coli for ferulic acid production via caffeic acid O-methyltransferase.'
}

const LIBRARY = [
  {
    id: 'p2',
    title: 'Caffeic acid biosynthesis in yeast',
    authors: ['C. Wang', 'D. Zhao'],
    year: '2023',
    venue: 'Nature Communications',
    doi: '10.1000/p2',
    abstract: 'Engineering yeast for caffeic acid production with O-methyltransferase.'
  },
  {
    id: 'p1',
    title: 'Ferulic acid production in Escherichia coli',
    authors: ['Alice Zhang', 'Bob Li'],
    year: '2025',
    venue: 'Metabolic Engineering',
    doi: '10.1000/xyz',
    abstract: 'We engineered Escherichia coli for ferulic acid production via caffeic acid O-methyltransferase.'
  },
  {
    id: 'p3',
    title: 'CRISPR screens in human T cells',
    authors: ['E. Chen'],
    year: '2022',
    venue: 'Cell',
    doi: '10.1000/p3',
    abstract: 'Genome-wide CRISPR screening identifies regulators of T cell activation.'
  }
]

test('上下文路由：问候 / 身份 / 通用任务走轻量，不附文献上下文', () => {
  const base = { hasPaper: true, libraryCount: 3, workspaceMode: false }
  for (const question of ['你好', '谢谢！', 'hi', '你是谁', '你能做什么']) {
    const plan = resolveContextPlan({ ...base, question, paperTitle: PAPER.title, paperAbstract: PAPER.abstract })
    assert.equal(plan.level, 'none', question)
    assert.equal(plan.includePaperBody, false)
    assert.equal(plan.includeLibraryIndex, false)
  }
  for (const question of ['翻译一下这段话：hello world', '帮我写一段自我介绍', '计算 123 * 456']) {
    const plan = resolveContextPlan({ ...base, question, paperTitle: PAPER.title, paperAbstract: PAPER.abstract })
    assert.equal(plan.level, 'none', question)
    assert.equal(plan.includePaperBody, false)
  }
})

test('上下文路由：通用知识只带摘要（论文关键词重合时才给全文）', () => {
  const base = { hasPaper: true, libraryCount: 3, workspaceMode: false }
  const unrelated = resolveContextPlan({
    ...base,
    question: '什么是量子纠缠？',
    paperTitle: PAPER.title,
    paperAbstract: PAPER.abstract
  })
  assert.equal(unrelated.level, 'brief')
  assert.equal(unrelated.includePaperMeta, true)
  assert.equal(unrelated.includePaperBody, false)
  assert.equal(unrelated.includeLibraryIndex, false)

  // 问的正是论文主题（ferulic acid 命中标题/摘要）→ 给全文 + 文献库索引
  const related = resolveContextPlan({
    ...base,
    question: '什么是 ferulic acid？',
    paperTitle: PAPER.title,
    paperAbstract: PAPER.abstract
  })
  assert.equal(related.level, 'full')
  assert.equal(related.includePaperBody, true)
  assert.equal(related.includeLibraryIndex, true)
  assert.equal(related.reason, 'paper-keyword')
})

test('上下文路由：涉及当前文献正文 / 图表 / 页码走 full', () => {
  for (const question of [
    '这篇论文的方法是什么',
    '第 3 页的结果怎么理解',
    '图 2 说明了什么',
    'What does this paper conclude?',
    'Summarize the abstract'
  ]) {
    const plan = resolveContextPlan({
      question,
      hasPaper: true,
      libraryCount: 3,
      paperTitle: PAPER.title,
      paperAbstract: PAPER.abstract
    })
    assert.equal(plan.level, 'full', question)
    assert.equal(plan.includePaperBody, true)
    assert.equal(plan.includeLibraryIndex, true)
    assert.equal(plan.includeRelatedLibrary, true)
  }
})

test('上下文路由：文献库意图 / 工作区默认都带全部文献索引，并排除当前文献做相关检索', () => {
  const libIntent = resolveContextPlan({
    question: '我的文献库里还有哪些关于 caffeic acid 的文献？',
    hasPaper: true,
    libraryCount: 3
  })
  assert.equal(libIntent.level, 'full')
  assert.equal(libIntent.includeLibraryIndex, true)
  assert.equal(libIntent.reason, 'library-intent')

  const workspace = resolveContextPlan({
    question: 'caffeic acid 这个方向接下来可以怎么做',
    hasPaper: false,
    workspaceMode: true,
    libraryCount: 3
  })
  assert.equal(workspace.level, 'full')
  assert.equal(workspace.includePaperBody, false)
  assert.equal(workspace.includeLibraryIndex, true)
  assert.equal(workspace.includeRelatedLibrary, true)

  // 没有文献库也没有选中文献：不附文献上下文
  const empty = resolveContextPlan({ question: '你好', hasPaper: false, libraryCount: 0 })
  assert.equal(empty.level, 'none')
  assert.equal(empty.includeLibraryIndex, false)
})

test('上下文路由：追问延续上一轮级别（通用问答后的追问问只补摘要）', () => {
  const followFull = resolveContextPlan({
    question: '为什么会这样？',
    hasPaper: true,
    libraryCount: 3,
    hasHistory: true,
    lastLevel: 'full',
    paperTitle: PAPER.title,
    paperAbstract: PAPER.abstract
  })
  assert.equal(followFull.level, 'full')
  assert.equal(followFull.reason, 'follow-up')

  const followBrief = resolveContextPlan({
    question: '那它有什么用途？',
    hasPaper: true,
    libraryCount: 3,
    hasHistory: true,
    lastLevel: 'brief',
    paperTitle: PAPER.title,
    paperAbstract: PAPER.abstract
  })
  assert.equal(followBrief.level, 'brief')

  const followNone = resolveContextPlan({
    question: '为什么？',
    hasPaper: true,
    libraryCount: 3,
    hasHistory: true,
    lastLevel: 'none',
    paperTitle: PAPER.title,
    paperAbstract: PAPER.abstract
  })
  assert.equal(followNone.level, 'brief')
})

test('paperKeywordOverlap 只把有意义的词算作重合', () => {
  assert.ok(paperKeywordOverlap('这个 ferulic acid 是怎么合成的', PAPER.title, PAPER.abstract) > 0)
  assert.equal(paperKeywordOverlap('什么是量子纠缠', PAPER.title, PAPER.abstract), 0)
  assert.equal(paperKeywordOverlap('what is the meaning of life', PAPER.title, PAPER.abstract), 0)
})

test('文献库索引：默认包含全部文献标题，按 id 稳定排序，标记当前选中', () => {
  const block = buildLibraryIndexBlock(LIBRARY, { budget: 5000, selectedId: 'p1' })
  assert.ok(block.startsWith('【文献库全部文献索引】（共 3 篇）'))
  assert.ok(block.includes('Ferulic acid production in Escherichia coli（当前选中）'))
  assert.ok(block.includes('Caffeic acid biosynthesis in yeast'))
  assert.ok(block.includes('CRISPR screens in human T cells'))
  // 按 id 稳定排序：p1 在 p2 前，p2 在 p3 前
  assert.ok(block.indexOf('id=p1') < block.indexOf('id=p2'))
  assert.ok(block.indexOf('id=p2') < block.indexOf('id=p3'))
  // 预算充足时补摘要节选
  assert.ok(block.includes('【摘要节选'))
  // 打乱输入顺序输出不变
  const shuffled = buildLibraryIndexBlock([LIBRARY[2], LIBRARY[0], LIBRARY[1]], {
    budget: 5000,
    selectedId: 'p1'
  })
  assert.equal(shuffled, block)
  // 空文献库返回空串
  assert.equal(buildLibraryIndexBlock([], { budget: 5000 }), '')
})

test('文献库索引：预算不足时优先保留标题并注明省略数量', () => {
  const many = Array.from({ length: 40 }, (_, index) => ({
    id: `id-${String(index).padStart(3, '0')}`,
    title: `A fairly long paper title about metabolic engineering topic number ${index}`,
    authors: ['Author One', 'Author Two'],
    year: '2024',
    venue: 'Journal',
    abstract: 'Long abstract text. '.repeat(20)
  }))
  const block = buildLibraryIndexBlock(many, { budget: 900 })
  assert.ok(block.startsWith('【文献库全部文献索引】（共 40 篇）'))
  const titles = block.match(/^- \[/gm) || []
  assert.ok(titles.length > 0 && titles.length < 40)
  assert.ok(/其余 \d+ 篇因上下文额度省略/.test(block))
  assert.ok(block.length <= 900)
  assert.ok(!block.includes('【摘要节选'))
})

test('相关其他文献：排除当前文献，按关键词相关度挑选并限制预算', () => {
  const result = selectRelatedLibraryPapers(LIBRARY, 'caffeic acid O-methyltransferase production', {
    excludeId: 'p1',
    budget: 2000,
    limit: 3
  })
  assert.ok(result.items.length >= 1)
  assert.ok(!result.items.some((item) => item.id === 'p1'), '当前文献不应出现在相关文献中')
  assert.equal(result.items[0].id, 'p2')
  assert.ok(result.block.startsWith('【文献库中与当前问题相关的其他文献】'))
  assert.ok(result.block.includes('Caffeic acid biosynthesis in yeast'))
  assert.ok(result.block.includes('摘要：'))
  // 完全不相关的问题不返回结果
  const none = selectRelatedLibraryPapers(LIBRARY, 'quantum entanglement cosmology', {
    excludeId: 'p1',
    budget: 2000
  })
  assert.equal(none.items.length, 0)
  assert.equal(none.block, '')
})

test('会话记忆：哈希稳定且不同内容不同；线程键随会话 / 文献 / 提示词 / Agent 变化', () => {
  assert.equal(hashStableText('abc'), hashStableText('abc'))
  assert.notEqual(hashStableText('abc'), hashStableText('abd'))
  const base = {
    scope: 'paper-a',
    conversationId: 'conv-1',
    runtime: 'codex',
    model: 'gpt-5',
    agent: false,
    stableSystem: 'SYSTEM'
  }
  const key = buildThreadKey(base)
  assert.equal(key, buildThreadKey({ ...base }))
  assert.notEqual(key, buildThreadKey({ ...base, conversationId: 'conv-2' }))
  assert.notEqual(key, buildThreadKey({ ...base, scope: 'paper-b' }))
  assert.notEqual(key, buildThreadKey({ ...base, agent: true }))
  assert.notEqual(key, buildThreadKey({ ...base, model: 'gpt-5-mini' }))
  assert.notEqual(key, buildThreadKey({ ...base, stableSystem: 'SYSTEM+' }))
  assert.ok(key.includes('conv-1'))
})

test('更早提问摘要：只包含窗口外的提问，不含回答，条数与长度受限', () => {
  const messages = [
    { role: 'user', content: '第一个问题：这篇论文的研究背景是什么？' },
    { role: 'assistant', content: '这是很长的回答，不应该出现在摘要里'.repeat(20) },
    { role: 'user', content: '第二个问题' },
    { role: 'assistant', content: '第二个回答' },
    { role: 'user', content: '最近的提问 A' },
    { role: 'assistant', content: '最近的回答 A' },
    { role: 'user', content: '最近的提问 B' }
  ]
  const digest = buildEarlierQuestionsDigest(messages, 4)
  assert.ok(digest.startsWith('【更早的提问】'))
  assert.ok(digest.includes('第一个问题'))
  assert.ok(digest.includes('第二个问题'))
  assert.ok(!digest.includes('最近的提问 A'), '窗口内的提问不应重复出现在摘要')
  assert.ok(!digest.includes('这是很长的回答'), '回答正文不应出现在摘要里')
  assert.ok(digest.includes('回答未附'))
  // 窗口覆盖全部消息时返回空串
  assert.equal(buildEarlierQuestionsDigest(messages, 20), '')
  // 超长提问被截断
  const long = buildEarlierQuestionsDigest(
    [
      { role: 'user', content: '长'.repeat(300) },
      { role: 'user', content: '当前提问' }
    ],
    1,
    { charLimit: 50 }
  )
  assert.ok(long.includes('…'))
  const line = long.split('\n').pop() || ''
  assert.ok(line.length <= 55)
})

test('提示词拆分：稳定前缀不随提问变化，文献库索引在稳定前缀，可变尾部单独返回', () => {
  const pages = Array.from({ length: 12 }, (_, index) => {
    const no = index + 1
    return `第 ${no} 页正文。` + 'routine procedure and measurement details. '.repeat(10) +
      (no === 9 ? '\n特别提到 caffeic acid O-methyltransferase 的催化步骤。' : '')
  })
  const libraryIndex = buildLibraryIndexBlock(LIBRARY, { budget: 5000, selectedId: 'paper-a' })
  const partsA = buildPaperPromptParts({
    paper: PAPER,
    pages,
    query: '第 9 页 caffeic acid O-methyltransferase 的步骤',
    budget: 3000,
    extraBudget: 6000,
    libraryIndex
  })
  const partsB = buildPaperPromptParts({
    paper: PAPER,
    pages,
    query: '这篇论文的结论是什么',
    budget: 3000,
    extraBudget: 6000,
    libraryIndex
  })
  // 稳定前缀逐字节一致，且包含文献库索引与规则
  assert.equal(partsA.system, partsB.system)
  assert.ok(partsA.system.includes('【文献库全部文献索引】'))
  assert.ok(partsA.system.includes('【当前论文】'))
  assert.ok(partsA.system.includes('文献库全部文献的索引'))
  // 相关补充页属于可变尾部
  assert.ok(partsA.volatile.includes('【本问题可能相关的补充页】'))
  assert.ok(!partsA.system.includes('【本问题可能相关的补充页】'))
  assert.ok(!partsA.volatile.includes('【文献库全部文献索引】'))
  // 不同提问的尾部不同
  assert.notEqual(partsA.volatile, partsB.volatile)
})

test('轻量 / 精简提示词不含正文与文献库索引', () => {
  const light = buildLightSystemPrompt()
  assert.ok(light.includes('通用问答'))
  assert.ok(!light.includes('【当前论文】'))
  assert.ok(!light.includes('【文献库'))
  const brief = buildBriefSystemPrompt({ paper: PAPER })
  assert.ok(brief.includes('标题：Ferulic acid production in Escherichia coli'))
  assert.ok(brief.includes('摘要：'))
  assert.ok(brief.includes('只附带当前选中文献的元信息与摘要'))
  assert.ok(!brief.includes('【论文正文】'))
  assert.ok(!brief.includes('【文献库'))
})

test('工作区提示词拆分：文献库索引在稳定前缀，相关文献与检索结果在可变尾部', () => {
  const libraryIndex = buildLibraryIndexBlock(LIBRARY, { budget: 5000 })
  const related = selectRelatedLibraryPapers(LIBRARY, 'caffeic acid', {
    excludeId: 'paper-a',
    budget: 2000
  })
  const literatureBlock = '【本次文献检索结果（检索词：caffeic acid）】\n本地文献库与在线数据库均未检索到相关文献。'
  const parts = buildWorkspacePromptParts({
    paper: PAPER,
    pages: ['第 1 页内容'],
    query: 'caffeic acid 相关文献还有哪些',
    libraryCount: 3,
    budget: 10000,
    literatureBlock,
    libraryIndex,
    relatedLibraryBlock: related.block
  })
  assert.ok(parts.system.includes('【当前选中的文献】'))
  assert.ok(parts.system.includes('【文献库全部文献索引】'))
  assert.ok(parts.system.includes('文献库全部文献的索引'))
  assert.ok(!parts.system.includes(literatureBlock))
  assert.ok(parts.volatile.includes(literatureBlock))
  assert.ok(parts.volatile.includes(related.block))
  assert.ok(parts.volatile.indexOf(literatureBlock) > parts.volatile.indexOf(related.block))
})
