/**
 * AI 多模态元数据识别 Provider。
 *
 * 移植自 Jasminum（AGPL-3.0-or-later）src/utils/llm.ts、src/utils/prompts.ts、
 * src/utils/pdfMetadata.ts 的识别提示词与 JSON Schema；移除 Zotero.HTTP 依赖。
 *
 * Cite Weave 适配：
 * - 使用 Cite Weave 既有 PDF.js + @napi-rs/canvas 把前几页渲染成 PNG；
 * - 调用用户配置的 OpenAI 兼容 /chat/completions（baseURL/apiKey/model）；
 * - 严格校验返回 JSON（复用 Jasminum 的 validateJSON 子集校验）；
 * - 结果只作为「AI 推测（ai 来源）」，不得标记为数据库匹配。
 */

import { runCliCompletion } from '../../../ai/cliRuntime'

export type AiProviderConfig = {
  baseURL: string
  apiKey: string
  model: string
  /** codex / claude：经本机 CLI 完成识别（Codex 支持图片附件）。 */
  runtime?: 'codex' | 'claude'
}

export type AiRecognizedMetadata = {
  itemType: string
  title: string
  authors: string[]
  abstract?: string
  date?: string
  language?: string
  doi?: string
  url?: string
  journal?: string
  volume?: string
  issue?: string
  pages?: string
  publisher?: string
  conferenceName?: string
  university?: string
  thesisType?: string
}

export type AiRecognitionResult = {
  metadata: AiRecognizedMetadata
  evidence: Array<{ field: string; page: number; text: string }>
}

const PDF_PAGE_RECOGNITION_SYSTEM_PROMPT = `你负责识别学术 PDF 页面中的书目信息。
先判断文献主要语言，再提取对应语言的元数据：
1. 综合所提供页面，优先依据正文段落及章节标题判断主要语言。英文对照标题、Abstract、Keywords、作者拼音和参考文献不代表正文语言；不要根据它们出现的位置、字号或单独存在的英文摘要将中文论文判断为英文论文。
2. 如果截图未包含正文，可结合主标题、主摘要及其他原文信息判断；证据不足或无法确定主次的双语文献，language 返回 null，不要强行选择。
3. 正文主要为中文时，language 返回 zh；主要为英文时返回 en；其他语言使用明确可判断的语言代码。中文论文同时出现中英文信息时，title 使用中文标题，abstract 使用中文摘要，authors 使用中文作者姓名，journal 使用页面中明确出现的中文刊名。英文论文优先使用英文原文信息。
4. 不要拼接中英文标题或摘要，不要把同一作者的中文姓名和英文拼音当作两位作者。不要自行翻译标题、摘要、刊名或作者姓名，也不要从拼音猜测汉字。证据不明确时对应字段返回 null。
条目类型仅可为 journalArticle、conferencePaper、preprint、newspaperArticle、thesis 或 unknown。学位论文使用 thesis：university 填写明确授予学位的学校，thesisType 填写页面明确标注的学位论文类型（如硕士学位论文、博士学位论文）。导师、指导教师不是论文作者，不加入 authors。只使用图片中清晰可见的信息，不要猜测、补全或依据常识推断。无法确定的字段返回 null；无法确定的列表返回空数组。evidence 为关键元数据字段提供图片序号和简短原文证据。`

type JSONSchema = Record<string, unknown>

const nullableString = { type: ['string', 'null'] }

const PDF_RECOGNITION_SCHEMA: JSONSchema = {
  type: 'object',
  properties: {
    metadata: {
      type: 'object',
      properties: {
        itemType: {
          type: 'string',
          enum: ['journalArticle', 'conferencePaper', 'preprint', 'newspaperArticle', 'thesis', 'unknown']
        },
        language: nullableString,
        title: nullableString,
        authors: { type: 'array', items: { type: 'string' } },
        abstract: nullableString,
        date: nullableString,
        doi: nullableString,
        url: nullableString,
        journal: nullableString,
        volume: nullableString,
        issue: nullableString,
        pages: nullableString,
        publisher: nullableString,
        conferenceName: nullableString,
        university: nullableString,
        thesisType: nullableString
      },
      required: ['itemType', 'title', 'authors', 'language'],
      additionalProperties: false
    },
    evidence: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          field: { type: 'string' },
          page: { type: 'integer', minimum: 1 },
          text: { type: 'string' }
        },
        required: ['field', 'page', 'text'],
        additionalProperties: false
      }
    }
  },
  required: ['metadata', 'evidence'],
  additionalProperties: false
}

/** JSON Schema 子集校验（移植自 Jasminum llm.ts 的 validateJSON）。 */
export function validateJSON(value: unknown, schema: JSONSchema, path = '$'): void {
  const types = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string]
  const valid = types.some((type) => {
    if (type === 'null') return value === null
    if (type === 'array') return Array.isArray(value)
    if (type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
    if (type === 'integer') return Number.isInteger(value)
    return typeof value === type
  })
  if (
    !valid ||
    (Array.isArray(schema.enum) && !(schema.enum as unknown[]).includes(value)) ||
    (typeof value === 'number' && typeof schema.minimum === 'number' && value < schema.minimum)
  ) {
    throw new Error(`LLM returned invalid JSON field: ${path}`)
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => validateJSON(entry, schema.items as JSONSchema, `${path}[${index}]`))
  } else if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>
    const properties = schema.properties as Record<string, JSONSchema>
    for (const key of (schema.required as string[]) ?? []) {
      if (!Object.hasOwn(object, key)) throw new Error(`LLM JSON is missing field: ${path}.${key}`)
    }
    for (const [key, entry] of Object.entries(object)) {
      if (Object.hasOwn(properties, key)) validateJSON(entry, properties[key], `${path}.${key}`)
      else if (schema.additionalProperties === false) {
        throw new Error(`LLM JSON contains unexpected field: ${path}.${key}`)
      }
    }
  }
}

export type PdfPageImage = { mimeType: 'image/png'; bytes: Uint8Array }

/** 用 PDF.js + napi-canvas 渲染前 N 页为 PNG（与 Cite Weave 现有 PDF 渲染栈一致）。 */
export async function renderPdfPagesAsPng(bytes: Uint8Array, maxPages = 2, scale = 1.4): Promise<PdfPageImage[]> {
  // 重量级依赖（PDF.js 解析器与原生 canvas）只在真正需要 AI 识别渲染时才加载，
  // 避免应用启动时常驻在主进程内存里。
  const [{ createCanvas }, pdfjsLib] = await Promise.all([
    import('@napi-rs/canvas'),
    import('pdfjs-dist/legacy/build/pdf.mjs')
  ])
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true
  })
  const pdf = await loadingTask.promise
  const images: PdfPageImage[] = []
  try {
    const pages = Math.min(pdf.numPages, maxPages)
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const viewport = page.getViewport({ scale })
      const width = Math.max(1, Math.ceil(viewport.width))
      const height = Math.max(1, Math.ceil(viewport.height))
      const canvas = createCanvas(width, height)
      const ctx = canvas.getContext('2d')
      await page.render({
        canvas: canvas as unknown as HTMLCanvasElement,
        canvasContext: ctx as unknown as CanvasRenderingContext2D,
        viewport
      }).promise
      images.push({ mimeType: 'image/png', bytes: new Uint8Array(canvas.toBuffer('image/png')) })
    }
  } finally {
    await loadingTask.destroy()
  }
  return images
}

function bytesToDataURL(bytes: Uint8Array, mimeType: string): string {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return `data:${mimeType};base64,${Buffer.from(binary, 'binary').toString('base64')}`
}

function parseJSONContent<T>(content: string): T {
  const normalized = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return JSON.parse(normalized) as T
  } catch (error) {
    throw new Error('LLM returned invalid JSON', { cause: error })
  }
}

/**
 * 调用配置的 OpenAI 兼容接口识别 PDF 前几页。
 * 配置缺失时抛出带明确原因的异常（不发起请求）。
 */
export async function recognizePdfWithAi(
  bytes: Uint8Array,
  config: AiProviderConfig,
  options: { maxPages?: number; signal?: AbortSignal } = {}
): Promise<AiRecognitionResult> {
  const baseURL = config.baseURL.trim().replace(/\/+$/, '')
  const apiKey = config.apiKey.trim()
  const model = config.model.trim()
  const cliRuntime = config.runtime === 'codex' || config.runtime === 'claude' ? config.runtime : undefined
  if (!cliRuntime && (!baseURL || !apiKey || !model)) {
    throw new Error('AI 识别未配置（需要 baseURL / apiKey / model）')
  }

  const images = await renderPdfPagesAsPng(bytes, options.maxPages ?? 2)
  const systemPrompt = `${PDF_PAGE_RECOGNITION_SYSTEM_PROMPT}\nReturn only a JSON object conforming to this JSON Schema. Do not invent missing information.\n${JSON.stringify(PDF_RECOGNITION_SCHEMA)}`
  const userContent = [
    { type: 'text', text: '依次查看这些 PDF 页面截图，提取书目元数据并输出 JSON。' },
    ...images.map((image) => ({
      type: 'image_url',
      image_url: { url: bytesToDataURL(image.bytes, image.mimeType), detail: 'high' }
    }))
  ]

  let content: string | null = null
  if (cliRuntime) {
    content = await runCliCompletion({
      runtime: cliRuntime,
      model,
      system: systemPrompt,
      prompt: '依次查看附带的 PDF 页面截图，提取书目元数据并只输出符合 Schema 的 JSON 对象。',
      images: images.map((image) => ({ bytes: image.bytes, mimeType: image.mimeType })),
      timeoutMs: 180000,
      ...(options.signal ? { signal: options.signal } : {})
    })
  } else {
    let response: Response
    try {
      response = await fetch(`${baseURL}/chat/completions`, {
        method: 'POST',
        signal: options.signal,
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent }
          ],
          response_format: { type: 'json_object' }
        })
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new Error(`AI 识别请求失败：${message}`)
    }
    if (!response.ok) {
      const error = new Error(`AI 识别接口 HTTP ${response.status}`)
      ;(error as Error & { httpStatus?: number }).httpStatus = response.status
      throw error
    }
    const body = (await response.json()) as { choices?: Array<{ message?: { content?: string | null } }> }
    content = body.choices?.[0]?.message?.content ?? null
  }
  if (!content) throw new Error('LLM response does not contain message content')
  const parsed = parseJSONContent<{ metadata: Record<string, unknown>; evidence: AiRecognitionResult['evidence'] }>(content)
  validateJSON(parsed, PDF_RECOGNITION_SCHEMA)

  const raw = parsed.metadata as Record<string, unknown>
  const asString = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const authors = Array.isArray(raw.authors) ? raw.authors.map((v) => String(v).trim()).filter(Boolean) : []
  return {
    metadata: {
      itemType: asString(raw.itemType) || 'unknown',
      title: asString(raw.title),
      authors,
      abstract: asString(raw.abstract) || undefined,
      date: asString(raw.date) || undefined,
      language: asString(raw.language) || undefined,
      doi: asString(raw.doi) || undefined,
      url: asString(raw.url) || undefined,
      journal: asString(raw.journal) || undefined,
      volume: asString(raw.volume) || undefined,
      issue: asString(raw.issue) || undefined,
      pages: asString(raw.pages) || undefined,
      publisher: asString(raw.publisher) || undefined,
      conferenceName: asString(raw.conferenceName) || undefined,
      university: asString(raw.university) || undefined,
      thesisType: asString(raw.thesisType) || undefined
    },
    evidence: Array.isArray(parsed.evidence) ? parsed.evidence : []
  }
}
