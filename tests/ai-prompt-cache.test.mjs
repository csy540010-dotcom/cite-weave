/**
 * AI 助手「省额度」回归测试（node:test + Node 原生 TypeScript 类型擦除）：
 * - 系统提示词前缀稳定可缓存：同一论文、不同 query 两次 buildPaperSystemPrompt 的公共前缀 ≥ 稳定主体长度；
 * - query 相关补充页只出现在稳定主体之后，且不与稳定正文里已有的页重复；
 * - 工作区提示词同样保持「规则 + 元信息 + 稳定正文」前缀稳定；
 * - 上下文档位默认值（标准档 8k–12k）、历史截断规则、累计 token 统计、图表自动截页开关 key。
 *
 * 桌面端源码按打包器习惯写无扩展名导入，Node 只能解析带扩展名的相对路径，因此先注册解析钩子。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { register } from 'node:module'

register(new URL('./helpers/ts-extension-resolve.mjs', import.meta.url))

const paperContext = await import('../src/renderer/src/ai/paperContext.ts')
const promptBuilders = await import('../src/renderer/src/ai/promptBuilders.ts')
const promptBudget = await import('../src/renderer/src/ai/promptBudget.ts')
const { AI_CONTEXT_BUDGETS, AI_EXTRA_CONTEXT_BUDGETS, AI_TUNING_DEFAULTS } =
  await import('../src/shared/aiTypes.ts')

const {
  PAPER_CONTEXT_BUDGET,
  SUPPLEMENT_BLOCK_HEAD,
  VARIABLE_PAGE_BUDGET,
  buildPaperReference,
  buildPaperSystemPrompt,
  selectContextPages,
  selectRelatedPages,
  splitContextBudget
} = paperContext

const { buildWorkspaceSystemPrompt } = promptBuilders
const {
  FIGURE_AUTO_CAPTURE_KEY,
  HISTORY_ASSISTANT_CHAR_LIMIT,
  HISTORY_USER_CHAR_LIMIT,
  MAX_HISTORY_MESSAGES,
  clipHistoryMessages,
  clipHistoryText,
  formatContextBudgetChars,
  formatSessionUsage,
  formatSessionUsageTitle,
  sumUsage
} = promptBudget

const PAPER = {
  recordId: 'paper-1',
  title: 'Visible Light Photoredox Catalysis with Transition Metal Complexes',
  authors: ['Christopher K. Prier', 'Daniel A. Rankic', 'David W. C. MacMillan'],
  year: '2013',
  venue: 'Chemical Reviews',
  doi: '10.1021/cr300503r',
  abstract: 'We review visible light photoredox catalysis.'
}

/** 24 页合成论文：每页约 800 字；第 5 页含 cryo 关键词，第 13 页含 photosynthesis 关键词。 */
function makePages() {
  const pages = []
  for (let i = 1; i <= 24; i += 1) {
    pages.push(
      `第 ${i} 页正文。` +
        `Section ${i} describes routine experimental steps and measurements in detail. `.repeat(12)
    )
  }
  pages[4] += '\nWe apply cryo vitrification in liquid ethane to preserve the ruthenium complex.'
  pages[12] += '\nThe photosynthesis photosystem pathway is compared with the photoredox cycle.'
  return pages
}

function commonPrefixLength(a, b) {
  const limit = Math.min(a.length, b.length)
  let index = 0
  while (index < limit && a[index] === b[index]) index += 1
  return index
}

/** 从提示词里提取所有 `[第 N 页]` 的行号（按出现顺序）。 */
function pageMarkers(text) {
  return [...text.matchAll(/\[第 (\d+) 页\]/g)].map((match) => Number(match[1]))
}

const PAGES = makePages()

test('上下文档位默认值：标准档落在 8k–12k，完整档保留 36000', () => {
  assert.equal(AI_CONTEXT_BUDGETS.eco, 6000)
  assert.equal(AI_CONTEXT_BUDGETS.standard, 10000)
  assert.equal(AI_CONTEXT_BUDGETS.full, 36000)
  assert.ok(AI_CONTEXT_BUDGETS.standard >= 8000 && AI_CONTEXT_BUDGETS.standard <= 12000)
  assert.deepEqual(AI_EXTRA_CONTEXT_BUDGETS, { eco: 3000, standard: 6000, full: 16000 })
  assert.equal(AI_TUNING_DEFAULTS.context, 'standard')
  assert.equal(PAPER_CONTEXT_BUDGET, AI_CONTEXT_BUDGETS.standard)
  assert.equal(formatContextBudgetChars(6000), '6k 字')
  assert.equal(formatContextBudgetChars(10000), '10k 字')
  assert.equal(formatContextBudgetChars(36000), '36k 字')
})

test('预算拆分：稳定主体占大头，可变尾部不超过 VARIABLE_PAGE_BUDGET', () => {
  const standard = splitContextBudget(10000)
  assert.equal(standard.variableBudget, 2000)
  assert.equal(standard.stableBudget, 8000)
  assert.ok(standard.variableBudget <= VARIABLE_PAGE_BUDGET)
  const eco = splitContextBudget(6000)
  assert.equal(eco.stableBudget + eco.variableBudget, 6000)
  assert.deepEqual(splitContextBudget(0), { stableBudget: 0, variableBudget: 0 })
})

test('不同提问的公共前缀 ≥ 稳定主体长度（规则 + 元信息 + 稳定正文逐字节不变）', () => {
  const stablePrompt = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: '',
    budget: 10000,
    extraBudget: 6000
  })
  // 空提问不产生补充页 → 这次的结果就是纯稳定主体
  assert.ok(!stablePrompt.includes(SUPPLEMENT_BLOCK_HEAD))
  assert.ok(stablePrompt.includes('【论文正文】'))

  const questionA = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: 'What does the cryo vitrification step do in this experiment?',
    budget: 10000,
    extraBudget: 6000
  })
  const questionB = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: '这篇论文里的 photosynthesis photosystem 结论怎么理解？',
    budget: 10000,
    extraBudget: 6000
  })

  const prefix = commonPrefixLength(questionA, questionB)
  assert.ok(
    prefix >= stablePrompt.length,
    `公共前缀 ${prefix} 应 ≥ 稳定主体长度 ${stablePrompt.length}`
  )
  assert.ok(questionA.startsWith(stablePrompt))
  assert.ok(questionB.startsWith(stablePrompt))

  // 稳定正文块本身在两次提问中完全相同
  const blockOf = (text) => text.slice(text.indexOf('【当前论文】'), stablePrompt.length)
  assert.equal(blockOf(questionA), blockOf(questionB))

  // 同一提问重复调用输出确定
  const again = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: '这篇论文里的 photosynthesis photosystem 结论怎么理解？',
    budget: 10000,
    extraBudget: 6000
  })
  assert.equal(again, questionB)
})

test('query 相关补充页只出现在稳定主体之后，且不与稳定正文的页重复', () => {
  const stable = buildPaperSystemPrompt({ paper: PAPER, pages: PAGES, query: '', budget: 10000 })
  const stablePages = new Set(pageMarkers(stable))
  assert.ok(stablePages.size > 0)

  const prompt = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: 'photosynthesis photosystem pathway',
    budget: 10000,
    extraBudget: 6000
  })
  const headIndex = prompt.indexOf(SUPPLEMENT_BLOCK_HEAD)
  assert.ok(headIndex > 0, '应生成补充页块')
  assert.ok(headIndex >= stable.length, '补充页块必须排在稳定主体之后')

  const supplement = prompt.slice(headIndex)
  const supplementPages = pageMarkers(supplement)
  assert.ok(supplementPages.length > 0)
  // 第 13 页不在稳定主体里，作为本问题相关页补充；且全文只出现一次（不重复）
  assert.ok(supplementPages.includes(13), `补充页应包含第 13 页：${supplementPages}`)
  assert.ok(!stablePages.has(13))
  for (const page of supplementPages) {
    assert.ok(!stablePages.has(page), `第 ${page} 页已在稳定正文里，不应重复补充`)
  }
  assert.equal(pageMarkers(prompt).filter((page) => page === 13).length, 1)

  // 另一条提问补充的是第 5 页
  const cryoPrompt = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: 'cryo vitrification liquid ethane',
    budget: 10000,
    extraBudget: 6000
  })
  const cryoHead = cryoPrompt.indexOf(SUPPLEMENT_BLOCK_HEAD)
  assert.ok(cryoHead >= stable.length)
  assert.ok(pageMarkers(cryoPrompt.slice(cryoHead)).includes(5))
})

test('selectContextPages(pages, "", budget)：结果确定，且不受其它提问选页顺序影响', () => {
  const first = selectContextPages(PAGES, '', 8000)
  const second = selectContextPages(PAGES, '', 8000)
  assert.deepEqual(first, second)
  assert.ok(first.length > 0)
  // 先按别的提问选一次，再选空提问，结果不变（无共享可变状态）
  selectContextPages(PAGES, 'photosynthesis photosystem', 8000)
  assert.deepEqual(selectContextPages(PAGES, '', 8000), first)
  // 页号严格递增且不重复
  const pageNumbers = first.map((entry) => entry.page)
  assert.deepEqual(
    pageNumbers,
    [...new Set(pageNumbers)].sort((a, b) => a - b)
  )
  // 超预算时首页/次页优先保留
  assert.ok(pageNumbers.includes(1))
  assert.ok(pageNumbers.includes(2))
})

test('selectRelatedPages：排除稳定页、按相关度挑选、结果按页号升序', () => {
  const related = selectRelatedPages(PAGES, 'photosynthesis photosystem', 2000, [1, 2, 13])
  assert.ok(!related.some((entry) => entry.page === 13), '被排除的页不应返回')
  const all = selectRelatedPages(PAGES, 'photosynthesis photosystem', 2000, [1, 2])
  assert.ok(all.some((entry) => entry.page === 13))
  assert.deepEqual(
    all.map((entry) => entry.page),
    [...all.map((entry) => entry.page)].sort((a, b) => a - b)
  )
  assert.deepEqual(selectRelatedPages(PAGES, '', 2000, []), [])
  assert.deepEqual(selectRelatedPages(PAGES, 'photosynthesis', 0, []), [])
})

test('budget 很小时不抛错，仍返回规则与元信息', () => {
  for (const budget of [0, 1, 50, 400]) {
    const prompt = buildPaperSystemPrompt({
      paper: PAPER,
      pages: PAGES,
      query: 'cryo vitrification',
      budget,
      extraBudget: 0
    })
    assert.ok(prompt.includes('你是 CiteWeave 的 AI助手'))
    assert.ok(prompt.includes('【当前论文】'))
    assert.ok(prompt.includes(`标题：${PAPER.title}`))
    assert.ok(
      prompt.includes('作者：Christopher K. Prier, Daniel A. Rankic, David W. C. MacMillan')
    )
  }
  const minimal = buildPaperSystemPrompt({
    paper: { recordId: 'empty', kind: 'paper' },
    pages: [],
    query: '',
    budget: 0
  })
  assert.ok(minimal.includes('（无元信息）'))
})

test('对比文献 / 附加文件排在稳定正文之后，且同一附加集合下前缀仍稳定', () => {
  const extras = [
    {
      id: 'extra-a',
      kind: 'paper',
      label: '文献 B：Related photoredox review',
      pages: [
        'Review page one about iridium photocatalysts.',
        'Review page two about cryo vitrification of catalysts.',
        'Review page three about photosynthesis photosystem analogies.'
      ]
    }
  ]
  const stableWithExtras = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    extras,
    query: '',
    budget: 10000,
    extraBudget: 6000
  })
  // 附加文献按提问选页 → 属于可变尾部；稳定前缀到「【对比文献与附加文件】」之前为止
  const extrasHead = '【对比文献与附加文件】'
  const stableExtrasIndex = stableWithExtras.indexOf(extrasHead)
  assert.ok(stableExtrasIndex > 0)
  const stablePrefix = stableWithExtras.slice(0, stableExtrasIndex).replace(/\n+$/, '')
  const q1 = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    extras,
    query: 'cryo vitrification liquid ethane',
    budget: 10000,
    extraBudget: 6000
  })
  const q2 = buildPaperSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    extras,
    query: 'photosynthesis photosystem pathway',
    budget: 10000,
    extraBudget: 6000
  })
  assert.ok(stableWithExtras.includes(extrasHead))
  // 稳定前缀包含「规则（含第 6 条附加文献规则）+ 【当前论文】元信息 + 稳定正文」，两次提问逐字节相同
  assert.ok(q1.startsWith(stablePrefix))
  assert.ok(q2.startsWith(stablePrefix))
  assert.ok(commonPrefixLength(q1, q2) >= stablePrefix.length)
  // 稳定前缀里不应出现按提问选出的附加文献块
  assert.ok(!stablePrefix.includes(extrasHead))
  assert.ok(stablePrefix.includes('【论文正文】'))
  // 规则 6 只在有附加文献时出现，且属于稳定前缀
  assert.ok(stablePrefix.includes('6. 用户附加了其他论文或文件'))
  // 附加文献块排在稳定前缀之后
  assert.ok(q1.indexOf(extrasHead) >= stablePrefix.length)
  assert.ok(q1.indexOf(extrasHead) > q1.indexOf(SUPPLEMENT_BLOCK_HEAD))
})

test('工作区提示词：规则 + 选中文献稳定正文不变，补充页与检索结果排在后面', () => {
  const workspaceStable = buildWorkspaceSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: '',
    libraryCount: 42,
    budget: 10000
  })
  const literatureBlock =
    '【本次文献检索结果（检索词：photoredox）】\n本地文献库与在线数据库均未检索到相关文献。'
  const wsA = buildWorkspaceSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: 'cryo vitrification liquid ethane',
    libraryCount: 42,
    budget: 10000
  })
  const wsB = buildWorkspaceSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: 'photosynthesis photosystem pathway',
    libraryCount: 42,
    budget: 10000
  })
  assert.ok(wsA.startsWith(workspaceStable))
  assert.ok(wsB.startsWith(workspaceStable))
  assert.ok(commonPrefixLength(wsA, wsB) >= workspaceStable.length)
  assert.ok(wsA.includes('【当前选中的文献】'))
  assert.ok(wsA.indexOf(SUPPLEMENT_BLOCK_HEAD) >= workspaceStable.length)

  const wsWithLiterature = buildWorkspaceSystemPrompt({
    paper: PAPER,
    pages: PAGES,
    query: 'photosynthesis photosystem pathway',
    literatureBlock,
    libraryCount: 42,
    budget: 10000
  })
  assert.ok(
    wsWithLiterature.indexOf(literatureBlock) > wsWithLiterature.indexOf(SUPPLEMENT_BLOCK_HEAD)
  )
  // 没有选中文献时不塞入论文正文块
  const empty = buildWorkspaceSystemPrompt({
    paper: { recordId: 'workspace' },
    pages: [],
    query: '帮我找几篇关于光催化的文献',
    libraryCount: 0,
    budget: 10000
  })
  assert.ok(empty.includes('当前没有选中任何文献'))
  assert.ok(!empty.includes('【当前选中的文献】'))
})

test('buildPaperReference 返回稳定正文与可变尾部两个字段', () => {
  const reference = buildPaperReference({
    paper: PAPER,
    pages: PAGES,
    query: 'photosynthesis photosystem pathway',
    budget: 10000
  })
  assert.ok(reference.metaLines.some((line) => line.startsWith('标题：')))
  assert.ok(reference.contextBlock.includes('【论文正文】'))
  assert.ok(reference.supplementBlock.startsWith(SUPPLEMENT_BLOCK_HEAD))
  assert.equal(reference.hasPages, true)
  assert.equal(reference.hasContent, true)
  const stableOnly = buildPaperReference({
    paper: PAPER,
    pages: PAGES,
    query: '',
    budget: 10000
  })
  assert.equal(stableOnly.contextBlock, reference.contextBlock)
  assert.equal(stableOnly.supplementBlock, '')
})

test('历史截断：12 → 6 条；旧回答 600 字、旧提问 1200 字截断，最后一条用户消息保持原文', () => {
  assert.equal(MAX_HISTORY_MESSAGES, 6)
  assert.equal(HISTORY_ASSISTANT_CHAR_LIMIT, 600)
  assert.equal(HISTORY_USER_CHAR_LIMIT, 1200)

  assert.equal(clipHistoryText('a'.repeat(600), 'assistant').length, 600)
  const clippedAssistant = clipHistoryText('a'.repeat(601), 'assistant')
  assert.equal(clippedAssistant.length, 601)
  assert.ok(clippedAssistant.endsWith('…'))
  assert.equal(clippedAssistant.slice(0, 600), 'a'.repeat(600))

  const clippedUser = clipHistoryText('问'.repeat(1201), 'user')
  assert.equal(clippedUser, `${'问'.repeat(1200)}…`)
  assert.equal(clipHistoryText('短问题', 'user'), '短问题')

  const history = [
    { id: 'u1', role: 'user', content: '长提问'.repeat(500) },
    { id: 'a1', role: 'assistant', content: '长回答'.repeat(400) },
    { id: 'u2', role: 'user', content: '本次提问' },
    { id: 'a2', role: 'assistant', content: 'x'.repeat(650) }
  ]
  const snapshot = JSON.parse(JSON.stringify(history))
  const clipped = clipHistoryMessages(history)
  // 原数组与元素未被修改（界面与持久化保持原样）
  assert.deepEqual(history, snapshot)
  assert.equal(clipped[0].content.length, 1200 + 1)
  assert.equal(clipped[1].content.length, 600 + 1)
  assert.equal(clipped[2].content, '本次提问')
  assert.equal(clipped[3].content.length, 600 + 1)
  // 未超限的消息沿用原对象
  assert.equal(clipped[2], history[2])
  // 最后一条是 assistant 时，前面最后一条 user 仍视为「本次提问」不截断
  const tailAssistant = clipHistoryMessages([
    { role: 'user', content: 'q'.repeat(2000) },
    { role: 'assistant', content: 'a'.repeat(900) }
  ])
  assert.equal(tailAssistant[0].content.length, 2000)
  assert.equal(tailAssistant[1].content.length, 601)
})

test('sumUsage：统计当前会话已保存的 usage，缺失/部分字段按 0 处理', () => {
  const empty = sumUsage([])
  assert.equal(empty.hasUsage, false)
  assert.equal(formatSessionUsage(empty), '')
  assert.equal(formatSessionUsageTitle(empty), '')

  const noUsage = sumUsage([{ role: 'user' }, { role: 'assistant' }])
  assert.equal(noUsage.hasUsage, false)
  assert.equal(noUsage.totalTokens, 0)

  const partial = sumUsage([
    { usage: { inputTokens: 1200, outputTokens: 300 } },
    { usage: { totalTokens: 500 } },
    { usage: { inputTokens: 800 } },
    { usage: undefined },
    {}
  ])
  assert.equal(partial.inputTokens, 2000)
  assert.equal(partial.outputTokens, 300)
  // 第一条无 totalTokens → 1200+300；第二条用显式 totalTokens 500；第三条只有 input（按 800 计）
  assert.equal(partial.totalTokens, 2800)
  assert.equal(partial.hasUsage, true)

  const detailed = sumUsage([
    {
      usage: {
        inputTokens: 9000,
        outputTokens: 2345,
        totalTokens: 11345,
        cachedInputTokens: 6000,
        reasoningOutputTokens: 345
      }
    },
    {
      usage: { inputTokens: 100, outputTokens: 5, cachedInputTokens: 80, reasoningOutputTokens: 5 }
    }
  ])
  assert.equal(detailed.totalTokens, 11450)
  assert.equal(detailed.inputTokens, 9100)
  assert.equal(detailed.outputTokens, 2350)
  assert.equal(detailed.cachedInputTokens, 6080)
  assert.equal(detailed.reasoningOutputTokens, 350)

  const text = formatSessionUsage(detailed)
  assert.ok(text.includes('本会话累计 11,450 tokens'))
  assert.ok(text.includes('输入 9,100'))
  assert.ok(text.includes('输出 2,350'))
  const title = formatSessionUsageTitle(detailed)
  assert.ok(title.includes('缓存命中输入：6,080 tokens'))
  assert.ok(title.includes('推理输出：350 tokens'))
  // 无缓存 / 推理时 title 不出现这两行
  const plainTitle = formatSessionUsageTitle(
    sumUsage([{ usage: { inputTokens: 10, outputTokens: 2 } }])
  )
  assert.ok(!plainTitle.includes('缓存命中'))
  assert.ok(!plainTitle.includes('推理输出'))
})

test('图表自动截页开关：默认关的 localStorage key 固定', () => {
  assert.equal(FIGURE_AUTO_CAPTURE_KEY, 'citeweave.ai.figure.auto.v1')
})

test('源码护栏：AGENT_MAX_ROUNDS 已降为 2；图表自动截页受开关控制', async () => {
  const { readFile } = await import('node:fs/promises')
  const tools = await readFile(
    new URL('../src/renderer/src/ai/agentTools.ts', import.meta.url),
    'utf8'
  )
  assert.match(tools, /export const AGENT_MAX_ROUNDS = 2\b/)
  assert.ok(!/export const AGENT_MAX_ROUNDS = [3-9]/.test(tools))

  const panel = await readFile(
    new URL('../src/renderer/src/ai/AiAssistantPanel.tsx', import.meta.url),
    'utf8'
  )
  assert.match(panel, /figureAutoRef\.current &&\s*\n\s*currentRuntime === 'builtin'/)
  assert.match(panel, /MAX_HISTORY_MESSAGES = 6|MAX_HISTORY_MESSAGES,/)
  assert.ok(!panel.includes('const MAX_HISTORY_MESSAGES = 12'))
  assert.ok(!panel.includes('buildWorkspaceSystemPrompt(args'))
})
