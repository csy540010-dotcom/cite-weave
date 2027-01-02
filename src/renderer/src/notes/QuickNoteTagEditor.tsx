/**
 * 随记「标签」编辑器（随记内页与浮窗共用）：
 * - 已有标签以胶囊展示，可单个移除；
 * - 输入后回车 / 逗号 / 点「＋ 添加」生成标签；
 * - 下方列出文献库里已用过的标签，点一下即可添加（不用手动敲）；
 * - 输入时按关键字过滤候选标签。
 */
import { useMemo, useState } from 'react'

type Props = {
  tags: string[]
  onChange: (next: string[]) => void
  /** 全部随记里已出现过的标签（点选候选）。 */
  suggestions?: string[]
  /** 测试属性前缀：quicknotes（内页）/ quicknote（浮窗）。 */
  testPrefix?: 'quicknotes' | 'quicknote'
}

function normalizeTag(raw: string): string {
  return raw.trim().replace(/^#+\s*/, '').slice(0, 30)
}

export default function QuickNoteTagEditor({
  tags,
  onChange,
  suggestions = [],
  testPrefix = 'quicknotes'
}: Props) {
  const [input, setInput] = useState('')
  const attr = (name: string, value?: string): Record<string, string> => ({
    [`data-${testPrefix}-${name}`]: value ?? 'true'
  })

  const addTags = (raw: string): void => {
    const parts = raw
      .split(/[,，;；]/)
      .map(normalizeTag)
      .filter(Boolean)
    if (parts.length === 0) {
      setInput('')
      return
    }
    const next = [...tags]
    for (const part of parts) {
      if (!next.includes(part)) next.push(part)
    }
    setInput('')
    onChange(next)
  }

  const removeTag = (tag: string): void => {
    onChange(tags.filter((item) => item !== tag))
  }

  const available = useMemo(() => {
    const keyword = normalizeTag(input).toLowerCase()
    const current = new Set(tags.map((tag) => tag.toLowerCase()))
    return suggestions
      .filter((tag) => !current.has(tag.toLowerCase()))
      .filter((tag) => !keyword || tag.toLowerCase().includes(keyword))
      .slice(0, 18)
  }, [suggestions, tags, input])

  return (
    <div className="cw-wnotes-tag-field">
      <div className="cw-wnotes-tag-editor">
        <div className="cw-wnotes-tag-list" {...attr('tag-list')}>
          {tags.map((tag) => (
            <span key={tag} className="cw-wnotes-tag-chip" {...attr('tag', tag)}>
              <span className="cw-wnotes-tag-text">{tag}</span>
              <button
                type="button"
                className="cw-wnotes-tag-remove"
                {...attr('tag-remove', tag)}
                title={`移除标签「${tag}」`}
                aria-label={`移除标签 ${tag}`}
                onClick={() => removeTag(tag)}
              >
                ×
              </button>
            </span>
          ))}
          <input
            type="text"
            className="cw-wnotes-tag-input"
            {...attr('tags')}
            value={input}
            placeholder={tags.length ? '继续添加标签…' : '输入标签，回车添加，或点选下方'}
            aria-label="新增随记标签"
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                addTags(input)
              } else if (event.key === 'Backspace' && !input && tags.length > 0) {
                removeTag(tags[tags.length - 1])
              }
            }}
          />
          <button
            type="button"
            className="cw-wnotes-tag-add"
            {...attr('tag-add')}
            disabled={!input.trim()}
            onClick={() => addTags(input)}
          >
            ＋ 添加
          </button>
        </div>
      </div>
      {available.length > 0 && (
        <div className="cw-wnotes-tag-suggest" {...attr('tag-suggest')}>
          <span className="cw-wnotes-tag-suggest-label">点选</span>
          {available.map((tag) => (
            <button
              key={tag}
              type="button"
              className="cw-wnotes-tag-suggest-chip"
              {...attr('tag-suggest-item', tag)}
              title={`添加标签「${tag}」`}
              onClick={() => addTags(tag)}
            >
              +{tag}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
