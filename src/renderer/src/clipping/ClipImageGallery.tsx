/**
 * 抓取图片预览：从本地附件目录按需读取图片字节并展示全部图片，
 * 点击任意缩略图进入灯箱查看大图（支持左右切换/缩略图/键盘操作）。
 */
import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import './clipping.css'

export type ClipGalleryImage = {
  path: string
  fileName: string
}

function mimeFromName(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.png')) return 'image/png'
  if (lower.endsWith('.webp')) return 'image/webp'
  if (lower.endsWith('.gif')) return 'image/gif'
  if (lower.endsWith('.avif')) return 'image/avif'
  if (lower.endsWith('.svg')) return 'image/svg+xml'
  return 'image/jpeg'
}

const blobUrlCache = new Map<string, Promise<string>>()
/** 已解析好的图片 URL：组件卸载后重新挂载时直接同步拿到，不再闪一下占位文案。 */
const resolvedUrlCache = new Map<string, string>()
function imageCacheKey(path: string, fileName: string): string {
  return path + '\u0000' + fileName
}

export function loadAttachmentImage(path: string, fileName: string): Promise<string> {
  const cached = blobUrlCache.get(path)
  if (cached) return cached
  const pending = window.api
    .readAttachment({ path })
    .then((bytes) => {
      const bytesArray = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
      const copy = new Uint8Array(bytesArray.byteLength)
      copy.set(bytesArray)
      const blob = new Blob([copy.buffer as ArrayBuffer], { type: mimeFromName(fileName) })
      const url = URL.createObjectURL(blob)
      resolvedUrlCache.set(imageCacheKey(path, fileName), url)
      return url
    })
    .catch((error) => {
      blobUrlCache.delete(path)
      throw error
    })
  blobUrlCache.set(path, pending)
  return pending
}

export function useAttachmentImage(path: string, fileName: string): {
  src: string
  loading: boolean
  error: boolean
} {
  const key = imageCacheKey(path, fileName)
  const [state, setState] = useState<{ src: string; loading: boolean; error: boolean }>(() => {
    const cached = resolvedUrlCache.get(key)
    return cached ? { src: cached, loading: false, error: false } : { src: '', loading: true, error: false }
  })
  useEffect(() => {
    const cached = resolvedUrlCache.get(key)
    if (cached) {
      setState({ src: cached, loading: false, error: false })
      return
    }
    let cancelled = false
    setState({ src: '', loading: true, error: false })
    loadAttachmentImage(path, fileName)
      .then((src) => {
        if (!cancelled) setState({ src, loading: false, error: false })
      })
      .catch(() => {
        if (!cancelled) setState({ src: '', loading: false, error: true })
      })
    return () => {
      cancelled = true
    }
  }, [path, fileName, key])
  return state
}

function GalleryThumb({
  image,
  onOpen,
  index,
  doc
}: {
  image: ClipGalleryImage
  onOpen: (index: number) => void
  index: number
  doc: boolean
}) {
  const { src, loading, error } = useAttachmentImage(image.path, image.fileName)
  return (
    <button
      type="button"
      className={`cw-clip-thumb ${doc ? 'is-doc' : ''}`}
      title={`查看大图：${image.fileName}`}
      aria-label={`查看第 ${index + 1} 张图片 ${image.fileName}`}
      onClick={() => onOpen(index)}
    >
      {src ? (
        <img src={src} alt={image.fileName} loading="lazy" />
      ) : (
        <span className="cw-clip-thumb-placeholder">{error ? '图片读取失败' : loading ? '加载中…' : '无图片'}</span>
      )}
      <span className="cw-clip-thumb-index">{index + 1}</span>
    </button>
  )
}

function LightboxImage({ image }: { image: ClipGalleryImage }) {
  const { src, error } = useAttachmentImage(image.path, image.fileName)
  if (src) return <img className="cw-clip-lightbox-img" src={src} alt={image.fileName} />
  return <div className="cw-clip-lightbox-placeholder">{error ? '图片读取失败' : '正在加载图片…'}</div>
}

/** 文章配图：按原文顺序整宽展示，点击进入灯箱看大图。 */
function GalleryFigure({
  image,
  index,
  onOpen
}: {
  image: ClipGalleryImage
  index: number
  onOpen: (index: number) => void
}) {
  const { src, loading, error } = useAttachmentImage(image.path, image.fileName)
  return (
    <button
      type="button"
      className="cw-clip-figure"
      title={`点击查看大图：${image.fileName}`}
      aria-label={`查看第 ${index + 1} 张配图 ${image.fileName}`}
      onClick={() => onOpen(index)}
    >
      {src ? (
        <img src={src} alt={`配图 ${index + 1}：${image.fileName}`} loading="lazy" draggable={false} />
      ) : (
        <span className="cw-clip-figure-placeholder">
          {error ? '图片读取失败' : loading ? '加载中…' : '无图片'}
        </span>
      )}
      <span className="cw-clip-figure-index">{index + 1}</span>
    </button>
  )
}

function ImageLightbox({
  images,
  initialIndex,
  onClose
}: {
  images: ClipGalleryImage[]
  initialIndex: number
  onClose: () => void
}) {
  const [index, setIndex] = useState(initialIndex)
  const total = images.length
  const current = images[Math.min(total - 1, Math.max(0, index))]

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        setIndex((value) => (value - 1 + total) % total)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        setIndex((value) => (value + 1) % total)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, total])

  if (!current) return null
  return createPortal(
    <div
      className="cw-clip-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="图片预览"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="cw-clip-lightbox-head">
        <span>
          图片 {index + 1} / {total} · {current.fileName}
        </span>
        <button type="button" className="cw-clip-lightbox-close" title="关闭预览" onClick={onClose}>×</button>
      </div>
      <div className="cw-clip-lightbox-stage">
        {total > 1 && (
          <button
            type="button"
            className="cw-clip-lightbox-nav prev"
            aria-label="上一张"
            onClick={() => setIndex((value) => (value - 1 + total) % total)}
          >‹</button>
        )}
        <div className="cw-clip-lightbox-image-wrap">
          <LightboxImage image={current} />
        </div>
        {total > 1 && (
          <button
            type="button"
            className="cw-clip-lightbox-nav next"
            aria-label="下一张"
            onClick={() => setIndex((value) => (value + 1) % total)}
          >›</button>
        )}
      </div>
      {total > 1 && (
        <div className="cw-clip-lightbox-strip">
          {images.map((image, itemIndex) => (
            <button
              key={`${image.path}-${itemIndex}`}
              type="button"
              className={`cw-clip-lightbox-dot ${itemIndex === index ? 'active' : ''}`}
              title={`第 ${itemIndex + 1} 张`}
              onClick={() => setIndex(itemIndex)}
            >
              {itemIndex + 1}
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body
  )
}

export default function ClipImageGallery({
  images,
  emptyText = '暂无图片附件',
  compact = false,
  variant = 'grid'
}: {
  images: ClipGalleryImage[]
  emptyText?: string
  compact?: boolean
  /** grid：默认缩略图网格；doc：文献库附件式缩略图卡片（148×190）；article：文章正文配图（整宽纵向排列，点击看大图）。 */
  variant?: 'grid' | 'doc' | 'article'
}) {
  const list = useMemo(
    () => images.filter((image) => image && typeof image.path === 'string' && image.path),
    [images]
  )
  const [openIndex, setOpenIndex] = useState<number | null>(null)
  if (list.length === 0) {
    return <div className="cw-clip-gallery-empty">{emptyText}</div>
  }
  const doc = variant === 'doc'
  const article = variant === 'article'
  if (article) {
    return (
      <>
        <div className="cw-clip-gallery is-article">
          {list.map((image, index) => (
            <GalleryFigure
              key={`${image.path}-${index}`}
              image={image}
              index={index}
              onOpen={setOpenIndex}
            />
          ))}
        </div>
        {openIndex !== null && (
          <ImageLightbox images={list} initialIndex={openIndex} onClose={() => setOpenIndex(null)} />
        )}
      </>
    )
  }
  return (
    <>
      <div className={`cw-clip-gallery ${compact ? 'is-compact' : ''} ${doc ? 'is-doc' : ''}`}>
        {list.map((image, index) => (
          <GalleryThumb key={`${image.path}-${index}`} image={image} index={index} onOpen={setOpenIndex} doc={doc} />
        ))}
      </div>
      {openIndex !== null && (
        <ImageLightbox images={list} initialIndex={openIndex} onClose={() => setOpenIndex(null)} />
      )}
    </>
  )
}
