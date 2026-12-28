#!/usr/bin/env node
/**
 * CiteWeave 本机 CLI —— 让外部智能体（以及终端里的你）直接操作 CiteWeave 文献库：
 * 检索、按页读 PDF、查看/写回笔记、按 CSL 样式生成引用。
 *
 * 用法：node citeweave.mjs <命令> [参数] [--json]
 * 详细说明见 --help。
 */
import { callAgentApi, readConnector, toQuery } from './connector.mjs'

const HELP = `CiteWeave 本机 CLI

用法：node citeweave.mjs <命令> [参数] [--json]
（在客户端里也可以把它登记为命令别名，例如 citeweave）

命令：
  status
      查看连接状态、外部智能体开关与已同步数量
  search <关键词…> [--limit 12] [--scope library|notes]
      检索文献库（标题 / 作者 / 期刊 / DOI / 摘要 / 关键词 / 阅读笔记），
      scope=notes 时只搜自写笔记
  list [--limit 50]
      列出文献库（最近入库在前，不带关键词）
  get <文献id>
      查看一篇文献的题录、附件与阅读笔记
  read <文献id> [--pages 1-3,5] [--attachment <附件id>]
      逐页读取 PDF 文字（默认前 2 页；每页最多 1 万字，单次最多 8 页）
  notes [--record <文献id>] [--type all|own|reader]
      查看自写笔记与阅读笔记
  write-own --title <标题> [--content <正文>] [--tags a,b]
      新建一条自写笔记（省略 --content 时从标准输入读取正文）
  write-reader <文献id> --page <页码> [--quote <原文摘录>] [--content <批注>]
      给某篇文献的某一页追加阅读笔记（省略 --content 时从标准输入读取）
  cite <id1,id2,…> [--style <样式id>] [--locale zh-CN]
      按 CSL 样式生成正文引用与参考文献表

通用选项：
  --connector-file <path>   指定 connector.json 路径
                            （默认读环境变量 CITEWEAVE_CONNECTOR_FILE 或用户数据目录）
  --json                    输出原始 JSON（便于其他程序消费）
  -h, --help                显示本帮助

示例：
  node citeweave.mjs search "attention mechanism" --limit 5
  node citeweave.mjs read 3f2a9c1d --pages 1-3
  node citeweave.mjs write-reader 3f2a9c1d --page 4 --content "这里的方法可以借鉴" --quote "we propose …"
  node citeweave.mjs cite 3f2a9c1d,b8170e55
`

function fail(message) {
  process.stderr.write(`错误：${message}\n`)
  process.exitCode = 1
}

function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      flags.help = true
      continue
    }
    if (arg === '--json') {
      flags.json = true
      continue
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=')
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1)
        continue
      }
      const key = arg.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) {
        flags[key] = true
        continue
      }
      flags[key] = next
      i += 1
      continue
    }
    positional.push(arg)
  }
  return { positional, flags }
}

function flagString(flags, key) {
  const value = flags[key]
  if (value === undefined || value === null || value === true) return ''
  return String(value)
}

function positiveInt(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? Math.floor(num) : fallback
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) {
      resolve('')
      return
    }
    let data = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => {
      data += chunk
    })
    process.stdin.on('end', () => resolve(data))
    process.stdin.resume()
  })
}

async function resolveContent(flags) {
  if (flags.content !== undefined && flags.content !== true) return String(flags.content)
  return (await readStdin()).trim()
}

function truncate(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max)}…` : clean
}

function formatAuthors(authors) {
  if (!Array.isArray(authors) || authors.length === 0) return '作者未知'
  return authors.length > 4
    ? `${authors.slice(0, 4).join(', ')} 等`
    : authors.join(', ')
}

function formatSummary(item, index) {
  const lines = []
  const head = `${index !== undefined ? `${index}. ` : ''}${item.title || '未命名文献'}`
  lines.push(`${head}   id=${item.id}`)
  const meta = []
  meta.push(formatAuthors(item.authors))
  if (item.year) meta.push(item.year)
  if (item.venue) meta.push(truncate(item.venue, 60))
  if (item.hasPdf) meta.push('有 PDF')
  else if (item.attachmentCount) meta.push(`${item.attachmentCount} 个附件`)
  if (item.doi) meta.push(`doi:${item.doi}`)
  lines.push(`   ${meta.join(' · ')}`)
  if (Array.isArray(item.matchedNotes) && item.matchedNotes.length) {
    for (const note of item.matchedNotes) {
      lines.push(
        `   命中阅读笔记${note.page ? `（第 ${note.page} 页）` : ''}：${truncate(note.excerpt, 110)}`
      )
    }
  }
  return lines.join('\n')
}

function formatNoteLine(note, index, kind) {
  if (kind === 'reader') {
    const head = `${index}. [阅读笔记] 第 ${note.page ?? '-'} 页  id=${note.id}`
    const body = [note.quote ? `原文：${truncate(note.quote, 100)}` : '', note.text ? `批注：${truncate(note.text, 140)}` : '']
      .filter(Boolean)
      .join('  ')
    return `${head}\n   ${body}`
  }
  const head = `${index}. [自写笔记] ${note.title || '未命名笔记'}  id=${note.id}`
  const tags = Array.isArray(note.tags) && note.tags.length ? `\n   标签：${note.tags.join('、')}` : ''
  return `${head}${tags}\n   ${truncate(note.content, 160)}`
}

async function cmdStatus(flags) {
  const data = await callAgentApi('GET', '/agent/status', {
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
  const settings = data.settings ?? {}
  const counts = data.counts ?? {}
  const lines = [
    `${data.app ?? 'CiteWeave'} ${data.version ?? ''} · 本地服务 127.0.0.1:${data.connectorPort || '—'}`,
    `外部智能体访问：${settings.enabled ? '已开启' : '已关闭'}（${settings.writesEnabled ? '允许写回笔记' : '只读'}）`,
    `已同步：${counts.records ?? 0} 篇文献 · ${counts.ownNotes ?? 0} 条自写笔记 · ${counts.readerNotes ?? 0} 条阅读笔记`,
    `CLI：${data.cliPath || '—'}`,
    `MCP：${data.mcpPath || '—'}`
  ]
  process.stdout.write(`${lines.join('\n')}\n`)
}

async function cmdSearch(positional, flags) {
  const query = positional.join(' ').trim()
  if (!query) {
    fail('请输入检索关键词，例如：node citeweave.mjs search "attention"')
    return
  }
  const scope = flagString(flags, 'scope') === 'notes' ? 'notes' : 'library'
  const limit = positiveInt(flagString(flags, 'limit'), 12)
  const path = `/agent/search${toQuery({ q: query, limit, scope })}`
  const data = await callAgentApi('GET', path, {
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
  if (scope === 'notes') {
    const notes = data.ownNotes ?? []
    if (!notes.length) {
      process.stdout.write(`没有找到与「${query}」相关的自写笔记。\n`)
      return
    }
    process.stdout.write(
      `自写笔记命中 ${notes.length} 条（关键词：${query}）：\n${notes.map((note, i) => formatNoteLine(note, i + 1, 'own')).join('\n')}\n`
    )
    return
  }
  const items = data.items ?? []
  if (!items.length) {
    process.stdout.write(`没有找到与「${query}」相关的文献。\n`)
    return
  }
  process.stdout.write(
    `文献库命中 ${items.length} 条（关键词：${query}）：\n${items.map((item, i) => formatSummary(item, i + 1)).join('\n')}\n`
  )
}

async function cmdList(flags) {
  const limit = positiveInt(flagString(flags, 'limit'), 50)
  const data = await callAgentApi('GET', `/agent/library${toQuery({ limit })}`, {
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
  const items = data.items ?? []
  if (!items.length) {
    process.stdout.write('文献库还是空的（或尚未同步完成）。\n')
    return
  }
  process.stdout.write(
    `文献库共显示 ${items.length} 篇（最近入库在前）：\n${items.map((item, i) => formatSummary(item, i + 1)).join('\n')}\n`
  )
}

async function cmdGet(positional, flags) {
  const id = positional[0]
  if (!id) {
    fail('请提供文献 id，例如：node citeweave.mjs get 3f2a9c1d')
    return
  }
  const data = await callAgentApi('GET', `/agent/record${toQuery({ id })}`, {
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
  const record = data.record ?? {}
  const lines = [
    `《${record.title || '未命名文献'}》  id=${record.id}`,
    `作者：${formatAuthors(record.authors)}`,
    `年份：${record.year || '—'}    期刊/来源：${record.venue || '—'}`,
    `类型：${record.itemType || '—'}    DOI：${record.doi || '—'}`
  ]
  if (record.abstract) lines.push(`摘要：${record.abstract}`)
  if (Array.isArray(record.keywords) && record.keywords.length) {
    lines.push(`关键词：${record.keywords.join('、')}`)
  }
  if (Array.isArray(record.tags) && record.tags.length) {
    lines.push(`标签：${record.tags.join('、')}`)
  }
  const attachments = record.attachments ?? []
  if (attachments.length) {
    lines.push('附件：')
    for (const attachment of attachments) {
      lines.push(
        `  - ${attachment.fileName}${attachment.isPdf ? '（PDF，可用 read 读取）' : ''}  attachmentId=${attachment.id}`
      )
    }
  } else {
    lines.push('附件：无 PDF')
  }
  const notes = data.readerNotes ?? []
  if (notes.length) {
    lines.push(`阅读笔记（${notes.length} 条）：`)
    for (const [index, note] of notes.entries()) {
      lines.push(`  ${index + 1}. 第 ${note.page} 页  id=${note.id}`)
      if (note.quote) lines.push(`     原文：${truncate(note.quote, 120)}`)
      if (note.text) lines.push(`     批注：${truncate(note.text, 160)}`)
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`)
}

async function cmdRead(positional, flags) {
  const id = positional[0]
  if (!id) {
    fail('请提供文献 id，例如：node citeweave.mjs read 3f2a9c1d --pages 1-3')
    return
  }
  const pages = flagString(flags, 'pages')
  const attachmentId = flagString(flags, 'attachment')
  const data = await callAgentApi(
    'GET',
    `/agent/read${toQuery({ id, pages, attachmentId })}`,
    { connectorFile: flagString(flags, 'connector-file') }
  )
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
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
  process.stdout.write(`${lines.join('\n')}\n`)
}

async function cmdNotes(flags) {
  const recordId = flagString(flags, 'record')
  const type = flagString(flags, 'type') || 'all'
  const data = await callAgentApi('GET', `/agent/notes${toQuery({ recordId, type })}`, {
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
  const ownNotes = data.ownNotes ?? []
  const readerNotes = data.readerNotes ?? []
  const out = []
  if (type !== 'reader') {
    out.push(ownNotes.length ? `自写笔记（${ownNotes.length} 条）：` : '自写笔记：暂无')
    ownNotes.forEach((note, i) => out.push(formatNoteLine(note, i + 1, 'own')))
  }
  if (type !== 'own') {
    out.push(readerNotes.length ? `阅读笔记（${readerNotes.length} 条）：` : '阅读笔记：暂无')
    readerNotes.forEach((note, i) => out.push(`${formatNoteLine(note, i + 1, 'reader')}  docKey=${note.docKey}`))
  }
  process.stdout.write(`${out.join('\n')}\n`)
}

async function cmdWriteOwn(flags) {
  const content = await resolveContent(flags)
  if (!content) {
    fail('请提供笔记正文：--content "…" 或通过标准输入传入。')
    return
  }
  const title = flagString(flags, 'title')
  const tags = flagString(flags, 'tags')
  const restored = await callAgentApi('POST', '/agent/notes', {
    body: { type: 'own', title, content, tags },
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(restored, null, 2)}\n`)
    return
  }
  const note = restored.note ?? {}
  process.stdout.write(
    `已新建自写笔记：${note.title || '未命名笔记'}（id=${note.id}）${Array.isArray(note.tags) && note.tags.length ? `  标签：${note.tags.join('、')}` : ''}\n`
  )
}

async function cmdWriteReader(positional, flags) {
  const recordId = positional[0]
  if (!recordId) {
    fail('请提供文献 id，例如：node citeweave.mjs write-reader 3f2a9c1d --page 4 --content "…"')
    return
  }
  const page = positiveInt(flagString(flags, 'page'), 1)
  const quote = flagString(flags, 'quote')
  const content = await resolveContent(flags)
  if (!content && !quote) {
    fail('阅读笔记至少需要 --content 批注内容或 --quote 原文摘录。')
    return
  }
  const result = await callAgentApi('POST', '/agent/notes', {
    body: { type: 'reader', recordId, page, quote, content: content || quote },
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }
  const note = result.note ?? {}
  process.stdout.write(`已写入阅读笔记：第 ${note.page ?? page} 页（id=${note.id}）\n`)
}

async function cmdCite(positional, flags) {
  const ids = positional
    .join(',')
    .split(/[，,;；\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
  if (!ids.length) {
    fail('请提供要引用的文献 id（逗号分隔），例如：node citeweave.mjs cite 3f2a9c1d,b8170e55')
    return
  }
  const styleId = flagString(flags, 'style')
  const locale = flagString(flags, 'locale')
  const data = await callAgentApi('POST', '/agent/cite', {
    body: { ids, styleId, locale },
    connectorFile: flagString(flags, 'connector-file')
  })
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(data, null, 2)}\n`)
    return
  }
  const out = [
    `样式：${data.styleTitle || data.styleId || '—'}（${data.locale || locale || 'zh-CN'}）`,
    '',
    '正文引用：',
    ...(data.citations ?? []).map((citation, i) => `  ${i + 1}. ${citation.text}`),
    '',
    '参考文献表：'
  ]
  for (const entry of data.bibliography ?? []) {
    out.push(`  ${entry.label || `[${entry.index}]`} ${entry.text}`)
  }
  if (Array.isArray(data.warnings) && data.warnings.length) {
    out.push('', `提示：${data.warnings.join('；')}`)
  }
  process.stdout.write(`${out.join('\n')}\n`)
}

async function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2))
  if (flags.help || positional.length === 0) {
    process.stdout.write(HELP)
    return
  }
  const command = positional[0]
  const rest = positional.slice(1)
  switch (command) {
    case 'status':
      await cmdStatus(flags)
      return
    case 'search':
      await cmdSearch(rest, flags)
      return
    case 'list':
      await cmdList(flags)
      return
    case 'get':
      await cmdGet(rest, flags)
      return
    case 'read':
      await cmdRead(rest, flags)
      return
    case 'notes':
      await cmdNotes(flags)
      return
    case 'write-own':
      await cmdWriteOwn(flags)
      return
    case 'write-reader':
      await cmdWriteReader(rest, flags)
      return
    case 'cite':
      await cmdCite(rest, flags)
      return
    case 'ping':
      readConnector(flagString(flags, 'connector-file'))
      process.stdout.write('连接配置可读取。\n')
      return
    default:
      fail(`未知命令：${command}（用 --help 查看可用命令）`)
  }
}

main().catch((error) => {
  fail(error instanceof Error ? error.message : String(error))
})
