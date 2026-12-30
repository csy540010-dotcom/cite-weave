import { useEffect, useRef, useState } from 'react'
import AnnotationColorWheel from './AnnotationColorWheel'
import { ANNOTATION_COLORS, DEFAULT_ANNOTATION_COLOR } from './readerAnnotations'

export default function TextAnnotationTools({
  annotationColor, setAnnotationColor, selectionInfo, handleCreateAnnotation
}: {
  annotationColor: string
  setAnnotationColor: (value: string) => void
  selectionInfo: boolean
  handleCreateAnnotation: (kind: 'highlight' | 'underline', colorOverride?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const currentColor = annotationColor || DEFAULT_ANNOTATION_COLOR

  useEffect(() => {
    if (!open) return
    const onDown = (event: globalThis.MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [open])

  const pickHighlightColor = (color: string) => {
    setAnnotationColor(color)
    handleCreateAnnotation('highlight', color)
    setOpen(false)
  }

  return (
    <>
      <div className={`cw-reader-color-picker${open ? ' active' : ''}`} ref={wrapRef}>
        <button
          type="button"
          data-annotation-action="highlight"
          disabled={!selectionInfo}
          aria-haspopup="dialog"
          aria-expanded={open}
          title="高亮选中文字并选择颜色"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen((value) => !value)}
        >
          高亮
        </button>
        {open && (
          <div className="cw-reader-color-pop" role="dialog" aria-label="选择高亮颜色">
            <div className="cw-reader-color-dots" role="group" aria-label="高亮颜色">
              {ANNOTATION_COLORS.map((color) => (
                <button
                  key={color.id}
                  type="button"
                  className={`cw-reader-color-dot ${annotationColor === color.value ? 'active' : ''}`}
                  style={{ background: color.value }}
                  title={`用${color.label}高亮选中文字`}
                  aria-label={`用${color.label}高亮选中文字`}
                  aria-pressed={annotationColor === color.value}
                  data-color={color.id}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => pickHighlightColor(color.value)}
                />
              ))}
              <AnnotationColorWheel
                color={currentColor}
                placement="left"
                onPick={pickHighlightColor}
              />
            </div>
          </div>
        )}
      </div>
      <button
        type="button"
        data-annotation-action="highlight"
        disabled={!selectionInfo}
        title="高亮选中的文字"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => handleCreateAnnotation('highlight')}
      >
        高亮
      </button>
      <button
        type="button"
        data-annotation-action="underline"
        disabled={!selectionInfo}
        title="给选中的文字加下划线"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => handleCreateAnnotation('underline')}
      >
        下划线
      </button>
    </>
  )
}
