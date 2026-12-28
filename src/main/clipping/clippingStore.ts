/**
 * 剪藏记录持久化（笔记库数据源）。
 *
 * - 记录保存在 userData/clippings/clippings.json；
 * - 图片文件通过附件模块保存在 userData/attachments 下，记录只存相对元数据与路径；
 * - 渲染层存入「文献库」时会在 localStorage 建立对应 ImportRecord，这里保存同一份剪藏原文。
 */
import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type {
  ClipDestination,
  ClipImageRef,
  ClipRecord,
  ClipSaveInput,
  ClipSnapshotRef,
  ClipUpdatePatch,
  ClipSite,
  ClipVideoInfo
} from '../../shared/clippingTypes'
import { deleteAttachments, isAttachmentPath } from '../attachments/attachmentStore'

type ClipStateFile = { version: 1; clippings: ClipRecord[] }

const MAX_RECORDS = 500
const MAX_TEXT_CHARS = 500_000
const MAX_SUMMARY_CHARS = 30_000
const MAX_IMAGES = 80

function clipsDir(): string {
  return join(app.getPath('userData'), 'clippings')
}

function clipsFile(): string {
  return join(clipsDir(), 'clippings.json')
}

function clipText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.slice(0, max) : ''
}

function clipOptional(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : undefined
}

function clipStringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const cleaned = item.trim().slice(0, maxLength)
    if (!cleaned) continue
    const key = cleaned.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(cleaned)
    if (out.length >= maxItems) break
  }
  return out
}

function normalizeImages(value: unknown): ClipImageRef[] {
  if (!Array.isArray(value)) return []
  const out: ClipImageRef[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue
    const item = raw as Record<string, unknown>
    const path = typeof item.path === 'string' ? item.path : ''
    if (!path || !isAttachmentPath(path) || !existsSync(path)) continue
    if (seen.has(path)) continue
    seen.add(path)
    out.push({
      id: clipText(item.id, 120) || `img-${out.length + 1}`,
      fileName: clipText(item.fileName, 160) || `image-${out.length + 1}.jpg`,
      path,
      sha256: clipText(item.sha256, 80),
      size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0,
      addedAt: typeof item.addedAt === 'number' && Number.isFinite(item.addedAt) ? item.addedAt : Date.now(),
      sourceUrl: clipText(item.sourceUrl, 2000)
    })
    if (out.length >= MAX_IMAGES) break
  }
  return out
}

/** 整页快照（长截图）：只保留一张，文件必须位于附件目录内。 */
function normalizeSnapshot(value: unknown): ClipSnapshotRef | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Record<string, unknown>
  const path = typeof item.path === 'string' ? item.path : ''
  if (!path || !isAttachmentPath(path) || !existsSync(path)) return undefined
  const num = (raw: unknown, fallback: number): number =>
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : fallback
  return {
    id: clipText(item.id, 120) || 'snapshot',
    fileName: clipText(item.fileName, 160) || 'page-snapshot.jpg',
    path,
    sha256: clipText(item.sha256, 80),
    size: typeof item.size === 'number' && Number.isFinite(item.size) ? item.size : 0,
    addedAt: typeof item.addedAt === 'number' && Number.isFinite(item.addedAt) ? item.addedAt : Date.now(),
    width: num(item.width, 0),
    height: num(item.height, 0)
  }
}

/** 视频笔记只记录元数据（不保存视频文件）；兼容旧记录从 videos[0] 取时长/分辨率。 */
function normalizeVideoInfo(value: unknown): ClipVideoInfo | undefined {
  if (!value || typeof value !== 'object') return undefined
  const item = value as Record<string, unknown>
  const num = (raw: unknown): number | undefined =>
    typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.round(raw) : undefined
  const durationSec = num(item.durationSec)
  const width = num(item.width)
  const height = num(item.height)
  if (!durationSec && !width && !height) return undefined
  return { durationSec, width, height }
}

function normalizeFailedCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0
}

function normalizeRecord(raw: unknown): ClipRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const item = raw as Record<string, unknown>
  const id = clipText(item.id, 120)
  const url = clipText(item.url, 4000)
  if (!id || !url) return null
  const site: ClipSite = item.site === 'xiaohongshu' ? 'xiaohongshu' : 'web'
  const destination: ClipDestination = item.destination === 'library' ? 'library' : 'notes'
  const images = normalizeImages(item.images)
  const legacyVideos = Array.isArray(item.videos) ? item.videos[0] : undefined
  return {
    draftId: id,
    id,
    title: clipText(item.title, 500) || url,
    url,
    site,
    author: clipOptional(item.author, 200),
    publishedAt: clipOptional(item.publishedAt, 120),
    description: clipOptional(item.description, 2000),
    text: clipText(item.text, MAX_TEXT_CHARS),
    selection: clipOptional(item.selection, 100_000),
    tags: clipStringList(item.tags, 40, 60),
    images,
    failedImages: normalizeFailedCount(item.failedImages),
    snapshot: normalizeSnapshot(item.snapshot),
    video: normalizeVideoInfo(item.video) ?? normalizeVideoInfo(legacyVideos),
    capturedAt: clipText(item.capturedAt, 60) || new Date().toISOString(),
    summary: clipText(item.summary, MAX_SUMMARY_CHARS),
    summaryGeneratedAt: clipOptional(item.summaryGeneratedAt, 60),
    summaryError: clipOptional(item.summaryError, 500),
    destination,
    savedAt: clipText(item.savedAt, 60) || new Date().toISOString(),
    libraryRecordId: clipOptional(item.libraryRecordId, 160)
  }
}

function readState(): ClipStateFile {
  const file = clipsFile()
  if (!existsSync(file)) return { version: 1, clippings: [] }
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { clippings?: unknown } | null
    const list = Array.isArray(parsed?.clippings) ? parsed!.clippings : []
    const clippings: ClipRecord[] = []
    for (const raw of list) {
      const normalized = normalizeRecord(raw)
      if (normalized) clippings.push(normalized)
    }
    return { version: 1, clippings }
  } catch {
    return { version: 1, clippings: [] }
  }
}

function writeState(state: ClipStateFile): void {
  mkdirSync(clipsDir(), { recursive: true })
  const tmp = `${clipsFile()}.tmp`
  writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
  renameSync(tmp, clipsFile())
}

export function listClips(): ClipRecord[] {
  return readState().clippings
    .slice()
    .sort((a, b) => (a.savedAt < b.savedAt ? 1 : a.savedAt > b.savedAt ? -1 : 0))
}

export function getClip(id: string): ClipRecord | undefined {
  return readState().clippings.find((item) => item.draftId === id)
}

export function saveClip(input: ClipSaveInput): ClipRecord {
  if (!input || typeof input !== 'object') throw new Error('剪藏数据无效。')
  const draftId = clipText(input.draftId, 120).replace(/[^a-zA-Z0-9_-]/g, '')
  if (!draftId) throw new Error('剪藏草稿 ID 无效。')
  const url = typeof input.url === 'string' ? input.url.trim() : ''
  if (!/^https?:\/\//i.test(url)) throw new Error('剪藏链接无效。')
  const destination: ClipDestination = input.destination === 'library' ? 'library' : 'notes'
  const images = normalizeImages(input.images)
  const now = new Date().toISOString()
  const record: ClipRecord = {
    draftId,
    id: draftId,
    title: clipText(input.title, 500).trim() || url,
    url: url.slice(0, 4000),
    site: input.site === 'xiaohongshu' ? 'xiaohongshu' : 'web',
    author: clipOptional(input.author, 200),
    publishedAt: clipOptional(input.publishedAt, 120),
    description: clipOptional(input.description, 2000),
    text: clipText(input.text, MAX_TEXT_CHARS),
    selection: clipOptional(input.selection, 100_000),
    tags: clipStringList(input.tags, 40, 60),
    images,
    failedImages: normalizeFailedCount(input.failedImages),
    snapshot: normalizeSnapshot(input.snapshot),
    video: normalizeVideoInfo(input.video),
    capturedAt: now,
    summary: clipText(input.summary, MAX_SUMMARY_CHARS).trim(),
    summaryGeneratedAt: clipOptional(input.summaryGeneratedAt, 60),
    summaryError: clipOptional(input.summaryError, 500),
    destination,
    savedAt: now,
    libraryRecordId: clipOptional(input.libraryRecordId, 160)
  }
  const state = readState()
  state.clippings = [record, ...state.clippings.filter((item) => item.draftId !== draftId)].slice(0, MAX_RECORDS)
  writeState(state)
  return record
}

export function updateClip(id: string, patch: ClipUpdatePatch): ClipRecord {
  const state = readState()
  const index = state.clippings.findIndex((item) => item.draftId === id)
  if (index < 0) throw new Error('剪藏记录不存在。')
  if (!patch || typeof patch !== 'object') throw new Error('更新内容无效。')
  const current = state.clippings[index]
  const next: ClipRecord = { ...current }
  if (typeof patch.title === 'string') next.title = patch.title.trim().slice(0, 500) || current.title
  if (typeof patch.summary === 'string') next.summary = patch.summary.slice(0, MAX_SUMMARY_CHARS)
  if (typeof patch.text === 'string') next.text = patch.text.slice(0, MAX_TEXT_CHARS)
  if (Array.isArray(patch.tags)) next.tags = clipStringList(patch.tags, 40, 60)
  if (patch.destination === 'notes' || patch.destination === 'library') next.destination = patch.destination
  state.clippings[index] = next
  writeState(state)
  return next
}

export function deleteClip(id: string): { ok: boolean; removedImages: number } {
  const state = readState()
  const target = state.clippings.find((item) => item.draftId === id)
  if (!target) return { ok: false, removedImages: 0 }
  state.clippings = state.clippings.filter((item) => item.draftId !== id)
  writeState(state)
  const referenced = new Set<string>()
  for (const clip of state.clippings) {
    for (const image of clip.images) referenced.add(image.path)
  }
  const paths = target.images.map((image) => image.path).filter((path) => !referenced.has(path))
  const removedImages = paths.length > 0 ? deleteAttachments(paths) : 0
  return { ok: true, removedImages }
}

/** 取消抓取或保存失败时清理草稿图片；已被其他剪藏引用的文件不会被删除。 */
export function discardClipImages(paths: unknown): number {
  if (!Array.isArray(paths)) return 0
  const state = readState()
  const referenced = new Set<string>()
  for (const clip of state.clippings) {
    for (const image of clip.images) referenced.add(image.path)
  }
  const targets = paths
    .filter((path): path is string => typeof path === 'string')
    .filter((path) => !referenced.has(path) && isAttachmentPath(path))
  return targets.length > 0 ? deleteAttachments(targets) : 0
}
