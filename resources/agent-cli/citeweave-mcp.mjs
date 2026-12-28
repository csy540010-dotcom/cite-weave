#!/usr/bin/env node
/**
 * CiteWeave MCP Server（stdio，零依赖）。
 *
 * 把一个本机 CiteWeave 文献库暴露给支持 MCP 的客户端（Claude Code、Codex 等）：
 * 检索全库、查看题录、按页读 PDF、读/写笔记、按 CSL 样式生成引用。
 * 实际数据由 CiteWeave 桌面端的本地连接器（127.0.0.1）提供，
 * 连接配置来自环境变量 CITEWEAVE_CONNECTOR_FILE 或默认用户数据目录。
 */
import readline from 'node:readline'
import { callAgentApi, readConnector, toQuery } from './connector.mjs'

const SERVER_INFO = { name: 'citeweave-mcp', version: '1.0.0' }
const DEFAULT_PROTOCOL = '2024-11-05'

const TOOLS = [
  {
    name: 'get_status',
    description:
      '查看 CiteWeave 连接状态：是否开启外部访问、是否允许写回笔记，以及已同步的文献与笔记数量。开始操作前可先调用它确认服务正常。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'search_library',
    description:
      '在 CiteWeave 本地文献库中检索文献：按标题、作者、期刊、年份、DOI、摘要、关键词与阅读笔记全文匹配。返回匹配文献的 id、题录摘要与命中的阅读笔记片段。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词，多个词用空格分隔（需同时命中）' },
        limit: { type: 'integer', description: '最多返回条数（默认 12，最多 50）', minimum: 1, maximum: 50 }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'list_library',
    description: '列出 CiteWeave 文献库中的文献（不带关键词，按最近入库在前）。适合先了解库里有哪些文献。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', description: '最多返回条数（默认 50，最多 50）', minimum: 1, maximum: 50 }
      },
      additionalProperties: false
    }
  },
  {
    name: 'get_record',
    description: '按文献 id 查看完整题录信息、PDF 附件列表与这篇文献的阅读笔记（含页码、原文摘录与批注）。',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: '文献记录 id（由 search_library / list_library 返回）' } },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'read_pdf_pages',
    description:
      '按页读取某篇文献 PDF 的文字内容（默认前 2 页；单次最多 8 页、每页最多 1 万字）。适合逐页精读、核对数据、定位图表所在页。没有 PDF 的文献只有题录信息。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '文献记录 id' },
        pages: { type: 'string', description: '页码，如 "1"、"1-3"、"1,3,5"、"2-4,7"；省略时读取前 2 页' },
        attachmentId: { type: 'string', description: '可选：指定 PDF 附件 id（翻译版 / 多个 PDF 时使用）' }
      },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'list_notes',
    description: '查看笔记：自写笔记（不关联文献）与阅读笔记（关联某篇文献的某页，含原文摘录与批注）。',
    inputSchema: {
      type: 'object',
      properties: {
        recordId: { type: 'string', description: '可选：只看某篇文献的阅读笔记' },
        type: { type: 'string', enum: ['all', 'own', 'reader'], description: '笔记类型，默认 all' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'write_note',
    description:
      '写回笔记（需要 CiteWeave 设置中开启「允许写回笔记」）。type=own 新建自写笔记（title + content + tags）；type=reader 给某篇文献的某一页追加阅读笔记（recordId + page + content，可带 quote 原文摘录）。',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['own', 'reader'], description: 'own=自写笔记（默认），reader=阅读笔记' },
        title: { type: 'string', description: '自写笔记标题（type=own 时可用）' },
        content: { type: 'string', description: '笔记正文 / 批注内容' },
        tags: { type: 'array', items: { type: 'string' }, description: '自写笔记标签（type=own 时可用）' },
        recordId: { type: 'string', description: '文献记录 id（type=reader 时必填）' },
        page: { type: 'integer', description: '页码（type=reader 时使用，默认 1）', minimum: 1 },
        quote: { type: 'string', description: '原文摘录（type=reader 时可选）' }
      },
      required: ['content'],
      additionalProperties: false
    }
  },
  {
    name: 'generate_citation',
    description:
      '按 CSL 样式为一批文献生成正文引用角标与参考文献表（默认使用 CiteWeave 当前设置的样式，例如 GB/T 7714）。',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: '要引用的文献 id 列表（按引用顺序）' },
        styleId: { type: 'string', description: '可选：CSL 样式 id，省略时使用 CiteWeave 当前样式' },
        locale: { type: 'string', description: '可选：语言区域，如 zh-CN / en-US' }
      },
      required: ['ids'],
      additionalProperties: false
    }
  }
]

function api(method, pathname, options = {}) {
  return callAgentApi(method, pathname, { ...options, connectorFile: process.env.CITEWEAVE_CONNECTOR_FILE })
}

function truncate(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

function formatAuthors(authors) {
  if (!Array.isArray(authors) || authors.length === 0) return '作者未知'
  return authors.length > 4 ? `${authors.slice(0, 4).join(', ')} 等` : authors.join(', ')
}

function formatSummary(item, index) {
  const lines = [`${index + 1}. ${item.title || '未命名文献'}   id=${item.id}`]
  const meta = [formatAuthors(item.authors)]
  if (item.year) meta.push(item.year)
  if (item.venue) meta.push(truncate(item.venue, 60))
  if (item.hasPdf) meta.push('有 PDF')
  else if (item.attachmentCount) meta.push(`${item.attachmentCount} 个附件`)
  if (item.doi) meta.push(`doi:${item.doi}`)
  lines.push(`   ${meta.join(' · ')}`)
  for (const note of item.matchedNotes ?? []) {
    lines.push(
      `   命中阅读笔记${note.page ? `（第 ${note.page} 页）` : ''}：${truncate(note.excerpt, 120)}`
    )
  }
  return lines.join('\n')
}

function formatRecordDetail(record, readerNotes) {
  const lines = [
    `《${record.title || '未命名文献'}》  id=${record.id}`,
    `作者：${formatAuthors(record.authors)}`,
    `年份：${record.year || '—'}    期刊/来源：${record.venue || '—'}`,
    `类型：${record.itemType || '—'}    DOI：${record.doi || '—'}`
  ]
  if (record.abstract) lines.push(`摘要：${record.abstract}`)
  if (record.keywords?.length) lines.push(`关键词：${record.keywords.join('、')}`)
  if (record.tags?.length) lines.push(`标签：${record.tags.join('、')}`)
  const attachments = record.attachments ?? []
  if (attachments.length) {
    lines.push('附件：')
    for (const attachment of attachments) {
      lines.push(
        `  - ${attachment.fileName}${attachment.isPdf ? '（PDF，可用 read_pdf_pages 读取）' : ''}  attachmentId=${attachment.id}`
      )
    }
  } else {
    lines.push('附件：无 PDF')
  }
  if (readerNotes?.length) {
    lines.push(`阅读笔记（${readerNotes.length} 条）：`)
    for (const note of readerNotes) {
      lines.push(`  - 第 ${note.page} 页  id=${note.id}`)
      if (note.quote) lines.push(`    原文：${truncate(note.quote, 120)}`)
      if (note.text) lines.push(`    批注：${truncate(note.text, 160)}`)
    }
  }
  return lines.join('\n')
}

async function runTool(name, args) {
  const a = args && typeof args === 'object' ? args : {}
  switch (name) {
    case 'get_status': {
      const data = await api('GET', '/agent/status')
      const settings = data.settings ?? {}
      const counts = data.counts ?? {}
      return {
        text: [
          `${data.app ?? 'CiteWeave'} ${data.version ?? ''} · 本地服务 127.0.0.1:${data.connectorPort || '—'}`,
          `外部智能体访问：${settings.enabled ? '已开启' : '已关闭'}（${settings.writesEnabled ? '允许写回笔记' : '只读'}）`,
          `已同步：${counts.records ?? 0} 篇文献 · ${counts.ownNotes ?? 0} 条自写笔记 · ${counts.readerNotes ?? 0} 条阅读笔记`
        ].join('\n'),
        raw: data
      }
    }
    case 'search_library': {
      const query = String(a.query ?? '').trim()
      if (!query) throw new Error('query 不能为空。')
      const limit = Math.min(50, Math.max(1, Number(a.limit) || 12))
      const data = await api('GET', `/agent/search${toQuery({ q: query, limit })}`)
      const items = data.items ?? []
      return {
        text: items.length
          ? `文献库命中 ${items.length} 条（关键词：${query}）：\n${items.map(formatSummary).join('\n')}`
          : `没有找到与「${query}」相关的文献。`,
        raw: data
      }
    }
    case 'list_library': {
      const limit = Math.min(50, Math.max(1, Number(a.limit) || 50))
      const data = await api('GET', `/agent/library${toQuery({ limit })}`)
      const items = data.items ?? []
      return {
        text: items.length
          ? `文献库共显示 ${items.length} 篇（最近入库在前）：\n${items.map(formatSummary).join('\n')}`
          : '文献库还是空的（或尚未同步完成）。',
        raw: data
      }
    }
    case 'get_record': {
      const id = String(a.id ?? '').trim()
      if (!id) throw new Error('id 不能为空。')
      const data = await api('GET', `/agent/record${toQuery({ id })}`)
      return { text: formatRecordDetail(data.record ?? {}, data.readerNotes ?? []), raw: data }
    }
    case 'read_pdf_pages': {
      const id = String(a.id ?? '').trim()
      if (!id) throw new Error('id 不能为空。')
      const pages = a.pages === undefined || a.pages === null ? '' : String(a.pages)
      const attachmentId = a.attachmentId ? String(a.attachmentId) : ''
      const data = await api('GET', `/agent/read${toQuery({ id, pages, attachmentId })}`)
      const lines = [
        `《${data.title || ''}》  共 ${data.numPages ?? '?'} 页  （${data.attachment?.fileName ?? ''}）`
      ]
      if (Array.isArray(data.pages) && data.pages.length) {
        lines.push(`本次读取第 ${data.pages[0].page}–${data.pages[data.pages.length - 1].page} 页`)
      }
      if (data.truncated) lines.push(`（单次最多返回 ${data.maxPagesPerCall ?? 8} 页，其余请分批读取）`)
      if (Array.isArray(data.outOfRange) && data.outOfRange.length) {
        lines.push(`（这些页码超出 PDF 范围：${data.outOfRange.join('、')}）`)
      }
      for (const page of data.pages ?? []) {
        lines.push('', `--- 第 ${page.page} 页 ---`, page.text || '')
      }
      return { text: lines.join('\n'), raw: data }
    }
    case 'list_notes': {
      const recordId = a.recordId ? String(a.recordId) : ''
      const type = ['own', 'reader'].includes(a.type) ? a.type : 'all'
      const data = await api('GET', `/agent/notes${toQuery({ recordId, type })}`)
      const out = []
      const ownNotes = data.ownNotes ?? []
      const readerNotes = data.readerNotes ?? []
      if (type !== 'reader') {
        out.push(ownNotes.length ? `自写笔记（${ownNotes.length} 条）：` : '自写笔记：暂无')
        ownNotes.forEach((note, i) => {
          out.push(`${i + 1}. [自写笔记] ${note.title || '未命名笔记'}  id=${note.id}`)
          if (note.tags?.length) out.push(`   标签：${note.tags.join('、')}`)
          out.push(`   ${truncate(note.content, 200)}`)
        })
      }
      if (type !== 'own') {
        out.push(readerNotes.length ? `阅读笔记（${readerNotes.length} 条）：` : '阅读笔记：暂无')
        readerNotes.forEach((note, i) => {
          out.push(
            `${i + 1}. [阅读笔记] 第 ${note.page ?? '-'} 页  id=${note.id}  docKey=${note.docKey}`
          )
          if (note.quote) out.push(`   原文：${truncate(note.quote, 120)}`)
          if (note.text) out.push(`   批注：${truncate(note.text, 160)}`)
        })
      }
      return { text: out.join('\n'), raw: data }
    }
    case 'write_note': {
      const content = String(a.content ?? '').trim()
      if (!content) throw new Error('content 不能为空。')
      const type = a.type === 'reader' ? 'reader' : 'own'
      const body =
        type === 'reader'
          ? {
              type: 'reader',
              recordId: a.recordId ? String(a.recordId) : '',
              docKey: a.recordId ? `${a.recordId}:` : '',
              page: Math.max(1, Math.floor(Number(a.page)) || 1),
              quote: a.quote ? String(a.quote) : '',
              content
            }
          : {
              type: 'own',
              title: a.title ? String(a.title) : '',
              content,
              tags: Array.isArray(a.tags) ? a.tags.map((tag) => String(tag)) : []
            }
      const data = await api('POST', '/agent/notes', { body })
      const note = data.note ?? {}
      return {
        text:
          type === 'reader'
            ? `已写入阅读笔记：第 ${note.page ?? body.page} 页（id=${note.id}）`
            : `已新建自写笔记：${note.title || '未命名笔记'}（id=${note.id}）`,
        raw: data
      }
    }
    case 'generate_citation': {
      const ids = Array.isArray(a.ids) ? a.ids.map((item) => String(item)).filter(Boolean) : []
      if (!ids.length) throw new Error('ids 不能为空（要引用的文献 id 列表）。')
      const body = { ids }
      if (a.styleId) body.styleId = String(a.styleId)
      if (a.locale) body.locale = String(a.locale)
      const data = await api('POST', '/agent/cite', { body })
      const lines = [`样式：${data.styleTitle || data.styleId || '—'}（${data.locale || 'zh-CN'}）`, '', '正文引用：']
      ;(data.citations ?? []).forEach((citation, i) => lines.push(`  ${i + 1}. ${citation.text}`))
      lines.push('', '参考文献表：')
      for (const entry of data.bibliography ?? []) {
        lines.push(`  ${entry.label || `[${entry.index}]`} ${entry.text}`)
      }
      if (Array.isArray(data.warnings) && data.warnings.length) {
        lines.push('', `提示：${data.warnings.join('；')}`)
      }
      return { text: lines.join('\n'), raw: data }
    }
    default:
      throw new Error(`未知工具：${name}`)
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })
}

async function handleMessage(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return
  const { id, method, params } = message
  const isNotification = id === undefined || id === null
  try {
    if (method === 'initialize') {
      const requested =
        params && typeof params.protocolVersion === 'string' && params.protocolVersion
          ? params.protocolVersion
          : DEFAULT_PROTOCOL
      sendResult(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions:
          '这是 CiteWeave 本地文献库。先用 search_library / list_library 找到文献，再用 get_record 查看题录与笔记、read_pdf_pages 按页读取 PDF 原文；需要沉淀时用 write_note 写回笔记，generate_citation 生成引用。数据只在本机传输。'
      })
      return
    }
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
      return
    }
    if (method === 'ping') {
      if (!isNotification) sendResult(id, {})
      return
    }
    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS })
      return
    }
    if (method === 'tools/call') {
      const name = params && typeof params.name === 'string' ? params.name : ''
      const tool = TOOLS.find((item) => item.name === name)
      if (!tool) {
        sendResult(id, {
          content: [{ type: 'text', text: `错误：未知工具 ${name}。可用工具：${TOOLS.map((t) => t.name).join(', ')}` }],
          isError: true
        })
        return
      }
      try {
        const result = await runTool(name, params?.arguments)
        sendResult(id, { content: [{ type: 'text', text: result.text }] })
      } catch (error) {
        sendResult(id, {
          content: [
            { type: 'text', text: `错误：${error instanceof Error ? error.message : String(error)}` }
          ],
          isError: true
        })
      }
      return
    }
    if (!isNotification) sendError(id, -32601, `Method not found: ${method}`)
  } catch (error) {
    if (!isNotification) {
      sendError(id, -32603, error instanceof Error ? error.message : String(error))
    }
  }
}

// 启动时先确认能读到连接配置；读不到也继续提供服务（工具调用时会返回明确错误），
// 这样 MCP 客户端仍能完成握手并看到错误原因。
try {
  readConnector(process.env.CITEWEAVE_CONNECTOR_FILE)
} catch (error) {
  process.stderr.write(`[citeweave-mcp] ${error instanceof Error ? error.message : String(error)}\n`)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
let queue = Promise.resolve()
rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  queue = queue.then(async () => {
    let parsed
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      sendError(null, -32700, 'Parse error')
      return
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) await handleMessage(item)
      return
    }
    await handleMessage(parsed)
  })
})
rl.on('close', () => {
  queue.finally(() => process.exit(0))
})
