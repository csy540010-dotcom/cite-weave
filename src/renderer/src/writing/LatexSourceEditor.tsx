/**
 * 排版工作室源码编辑器（CodeMirror 6）：
 * - LaTeX / Typst 语法高亮、行号、折叠、括号匹配、撤销历史与快捷键；
 * - 章节 / 环境 / 引用键补全，降低手写源码门槛；
 * - 受控组件：外部 value 变化会同步到编辑器，用户编辑会回调 onChange。
 */
import { useEffect, useRef, type JSX } from 'react'
import { EditorState } from '@codemirror/state'
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers
} from '@codemirror/view'
import {
  HighlightStyle,
  StreamLanguage,
  bracketMatching,
  foldGutter,
  indentOnInput,
  syntaxHighlighting
} from '@codemirror/language'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { searchKeymap } from '@codemirror/search'
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
  type CompletionContext,
  type CompletionResult
} from '@codemirror/autocomplete'
import { tags } from '@lezer/highlight'
import type { TypesetEngine } from '../../../shared/typesetTypes'

type Props = {
  value: string
  engine: TypesetEngine
  citeKeys?: string[]
  onChange: (next: string) => void
}

const latexLanguage = StreamLanguage.define({
  startState: () => ({ inMath: false }),
  token(stream, state) {
    if (stream.eatSpace()) return null
    if (stream.match('%')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.peek() === '$') {
      stream.next()
      state.inMath = !state.inMath
      return 'keyword'
    }
    if (state.inMath) {
      while (stream.next() && stream.peek() !== '$') {
        if (stream.peek() === '\\') stream.next()
      }
      return 'string'
    }
    if (stream.match(/\\(?:begin|end)\{[^}]*\}/)) return 'keyword'
    if (stream.match(/\\[a-zA-Z@]+\*?/)) return 'keyword'
    if (stream.match(/[{}[\]]/)) return 'bracket'
    if (stream.match(/&/)) return 'operator'
    stream.next()
    return null
  }
})

const typstLanguage = StreamLanguage.define({
  startState: () => ({ inMath: false }),
  token(stream, state) {
    if (stream.eatSpace()) return null
    if (stream.match('//')) {
      stream.skipToEnd()
      return 'comment'
    }
    if (stream.peek() === '$') {
      stream.next()
      state.inMath = !state.inMath
      return 'keyword'
    }
    if (state.inMath) {
      while (stream.next() && stream.peek() !== '$') {
        if (stream.peek() === '\\') stream.next()
      }
      return 'string'
    }
    if (stream.match(/={1,4}(?=\s)/)) return 'heading'
    if (stream.match(/#[a-zA-Z_][a-zA-Z0-9_.]*/)) return 'keyword'
    if (stream.match(/@[a-zA-Z0-9_:-]+/)) return 'variableName'
    if (stream.match(/"(?:[^"\\]|\\.)*"/)) return 'string'
    if (stream.match(/[()[\]{}]/)) return 'bracket'
    stream.next()
    return null
  }
})

const editorTheme = EditorView.theme(
  {
    '&': {
      height: '100%',
      backgroundColor: 'transparent',
      color: '#2f2d3a',
      fontSize: '13px'
    },
    '.cm-scroller': {
      fontFamily: '"Cascadia Code", Consolas, "Courier New", "Microsoft YaHei", monospace',
      lineHeight: '1.8',
      overflow: 'auto'
    },
    '.cm-content': {
      padding: '14px 18px 90px',
      caretColor: '#6b4fa0'
    },
    '.cm-gutters': {
      backgroundColor: 'transparent',
      borderRight: '1px solid #ece8f5',
      color: '#a49eb8',
      paddingRight: '4px'
    },
    '.cm-activeLine': { backgroundColor: 'rgba(107, 79, 160, 0.045)' },
    '.cm-activeLineGutter': { backgroundColor: 'rgba(107, 79, 160, 0.06)', color: '#6b4fa0' },
    '.cm-selectionBackground, ::selection': { backgroundColor: 'rgba(107, 79, 160, 0.16)' },
    '.cm-cursor': { borderLeftColor: '#6b4fa0' },
    '.cm-tooltip-autocomplete': {
      border: '1px solid #ddd6ee',
      borderRadius: '6px',
      backgroundColor: '#ffffff',
      boxShadow: '0 6px 18px rgba(30, 24, 60, 0.12)'
    },
    '.cm-tooltip-autocomplete ul li[aria-selected]': {
      backgroundColor: '#f1ecfc',
      color: '#5b3fa8'
    },
    '&.cm-focused': { outline: 'none' }
  },
  { dark: false }
)

const highlightStyle = HighlightStyle.define([
  { tag: tags.keyword, color: '#6b4fa0', fontWeight: '500' },
  { tag: tags.heading, color: '#3963a8', fontWeight: '600' },
  { tag: tags.comment, color: '#9b95ad', fontStyle: 'italic' },
  { tag: tags.string, color: '#2a7d63' },
  { tag: tags.variableName, color: '#b4546a' },
  { tag: tags.bracket, color: '#8d7fb3' },
  { tag: tags.operator, color: '#9c6b3b' }
])

function makeCompletion(engine: TypesetEngine, citeKeys: string[]) {
  const latexItems = [
    { label: '\\section', detail: '一级标题', apply: '\\section{标题}' },
    { label: '\\subsection', detail: '二级标题', apply: '\\subsection{标题}' },
    { label: '\\subsubsection', detail: '三级标题', apply: '\\subsubsection{标题}' },
    { label: '\\textbf', detail: '加粗', apply: '\\textbf{文本}' },
    { label: '\\emph', detail: '斜体', apply: '\\emph{文本}' },
    { label: '\\cite', detail: '引用文献', apply: '\\cite{' },
    { label: '\\begin{itemize}', detail: '无序列表', apply: '\\begin{itemize}\n\\item \n\\end{itemize}' },
    { label: '\\begin{enumerate}', detail: '有序列表', apply: '\\begin{enumerate}\n\\item \n\\end{enumerate}' },
    { label: '\\begin{tabular}', detail: '表格', apply: '\\begin{tabular}{ll}\n\\hline\nA & B \\\\\n\\hline\n\\end{tabular}' },
    { label: '\\begin{equation}', detail: '公式', apply: '\\begin{equation}\n\n\\end{equation}' },
    { label: '\\includegraphics', detail: '图片', apply: '\\includegraphics[width=0.8\\linewidth]{img1.png}' },
    { label: '\\begin{abstract}', detail: '摘要', apply: '\\begin{abstract}\n\n\\end{abstract}' },
    { label: '\\keywords', detail: '关键词', apply: '\\keywords{关键词}' }
  ]
  const typstItems = [
    { label: '= 标题', detail: '一级标题', apply: '\n= 标题\n' },
    { label: '== 小节', detail: '二级标题', apply: '\n== 小节\n' },
    { label: '#set page', detail: '页面设置', apply: '#set page(paper: "a4", margin: 25mm, columns: 1)' },
    { label: '#set text', detail: '字体字号', apply: '#set text(font: ("Microsoft YaHei", "New Computer Modern"), lang: "zh", size: 11pt)' },
    { label: '#figure', detail: '图片', apply: '#figure(image("img1.png"), caption: [图题])' },
    { label: '#align(center)', detail: '居中', apply: '#align(center)[内容]' },
    { label: '#bibliography', detail: '参考文献', apply: '#bibliography("refs.bib")' }
  ]
  const base = engine === 'typst' ? typstItems : latexItems
  return (context: CompletionContext): CompletionResult | null => {
    const before = context.state.doc.sliceString(Math.max(0, context.pos - 40), context.pos)
    const citeMatch = /(?:\\cite\{|@)([\w:-]*)$/.exec(before)
    if (citeMatch) {
      const options = citeKeys.map((key) => ({
        label: key,
        type: 'constant',
        detail: '文献引用键',
        apply: engine === 'typst' ? `@${key}` : `${key}}`
      }))
      return {
        from: context.pos - citeMatch[1].length,
        options,
        validFor: /^[\w:-]*$/
      }
    }
    const word = context.matchBefore(/[=#\\a-zA-Z]*/)
    if (!word || (word.from === word.to && !context.explicit)) return null
    return {
      from: word.from,
      options: base,
      validFor: engine === 'typst' ? /^[#=a-zA-Z\s]*$/ : /^\\[a-zA-Z]*$/
    }
  }
}

function createEditor(
  host: HTMLDivElement,
  doc: string,
  engine: TypesetEngine,
  citeKeys: string[],
  onChange: (next: string) => void
): EditorView {
  const state = EditorState.create({
    doc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      foldGutter(),
      drawSelection(),
      highlightActiveLine(),
      history(),
      indentOnInput(),
      bracketMatching(),
      closeBrackets(),
      autocompletion({ override: [makeCompletion(engine, citeKeys)] }),
      syntaxHighlighting(highlightStyle),
      engine === 'typst' ? typstLanguage : latexLanguage,
      editorTheme,
      EditorView.lineWrapping,
      keymap.of([
        ...closeBracketsKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        ...searchKeymap,
        ...completionKeymap,
        indentWithTab
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChange(update.state.doc.toString())
      })
    ]
  })
  const view = new EditorView({ state, parent: host })
  ;(host as HTMLDivElement & { cmView?: EditorView }).cmView = view
  return view
}

export default function LatexSourceEditor({ value, engine, citeKeys = [], onChange }: Props): JSX.Element {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewRef = useRef<EditorView | null>(null)
  const onChangeRef = useRef(onChange)
  onChangeRef.current = onChange
  const valueRef = useRef(value)
  valueRef.current = value

  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    const view = createEditor(host, valueRef.current, engine, citeKeys, (next) =>
      onChangeRef.current(next)
    )
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
    // 引擎或引用键变化时重建编辑器，保证语法高亮与补全一致。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, citeKeys.join(',')])

  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current !== value) {
      view.dispatch({ changes: { from: 0, to: current.length, insert: value } })
    }
  }, [value])

  return <div className="cw-typeset-cm" data-typeset-source ref={hostRef} />
}
