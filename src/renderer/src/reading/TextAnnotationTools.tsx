import { useEffect, useRef, useState } from 'react'
import AnnotationColorWheel from './AnnotationColorWheel'
import { ANNOTATION_COLORS, DEFAULT_ANNOTATION_COLOR } from './readerAnnotations'

export default function TextAnnotationTools({
  annotationColor, setAnnotationColor, selectionInfo, handleCreateAnnotation
}: {
  annotationColor: string
  setAnnotationColor: (value: string) => void
  selectionInfo: boolean
  handleCreateAnnotation: (kind: 'highlight' | 'underline') => void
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

  return (
    <>
      <div className="cw-reader-color-picker" ref={wrapRef}>
        <button
          type="button"
          className="cw-reader-color-trigger"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label="批注颜色"
          title="批注颜色"
          data-annotation-action="color"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setOpen((value) => !value)}
        >
          <span className="cw-reader-color-trigger-dot" style={{ background: currentColor }} />
          <span className="cw-reader-color-trigger-caret" aria-hidden="true" />
        </button>
        {open && (
          <div className="cw-reader-color-pop" role="dialog" aria-label="选择批注颜色">
            <div className="cw-reader-color-dots" role="group" aria-label="批注颜色">
              {ANNOTATION_COLORS.map((color) => {
                const active = annotationColor === color.value
                return (
                  <button
                    key={color.id}
                    type="button"
                    className={`cw-reader-color-dot ${active ? 'active' : ''}`}
                    style={{ background: color.value }}
                    title={active ? `取消${color.label}（恢复默认颜色）` : `批注颜色：${color.label}`}
                    aria-label={active ? `取消${color.label}（恢复默认颜色）` : `批注颜色：${color.label}`}
                    aria-pressed={active}
                    data-color={color.id}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      setAnnotationColor(active ? '' : color.value)
                      setOpen(false)
                    }}
                  />
                )
              })}
              <AnnotationColorWheel
                color={currentColor}
                placement="left"
                onPick={(hex) => {
                  setAnnotationColor(hex)
                  setOpen(false)
                }}
              />
            </div>
          </div>
        )}
      </div>
      <span className="cw-reader-pill-sep" aria-hidden="true" />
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
