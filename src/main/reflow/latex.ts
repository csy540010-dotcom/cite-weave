/**
 * 公式纯文本 → LaTeX（启发式，不依赖大模型）：
 * - 把 Unicode 数学符号、上下标字符、希腊字母等转成 LaTeX 命令；
 * - 普通单词用 \mathrm{}，函数名用 \sin 等，中文用 \text{}；
 * - 结果交给 KaTeX 预渲染为 HTML（formulaHtml），安卓端直接用中继提供的 katex.min.css 展示。
 */
import katex from 'katex'

const SYMBOL_MAP: Record<string, string> = {
  '×': '\\times',
  '÷': '\\div',
  '±': '\\pm',
  '∓': '\\mp',
  '·': '\\cdot',
  '⋅': '\\cdot',
  '∑': '\\sum',
  '∏': '\\prod',
  '∫': '\\int',
  '∮': '\\oint',
  '≤': '\\leq',
  '≥': '\\geq',
  '≠': '\\neq',
  '≈': '\\approx',
  '≃': '\\simeq',
  '≡': '\\equiv',
  '∼': '\\sim',
  '∝': '\\propto',
  '∞': '\\infty',
  '∂': '\\partial',
  '∇': '\\nabla',
  '∈': '\\in',
  '∉': '\\notin',
  '⊂': '\\subset',
  '⊆': '\\subseteq',
  '⊃': '\\supset',
  '⊇': '\\supseteq',
  '∪': '\\cup',
  '∩': '\\cap',
  '∀': '\\forall',
  '∃': '\\exists',
  '→': '\\to',
  '←': '\\leftarrow',
  '↔': '\\leftrightarrow',
  '⇒': '\\Rightarrow',
  '⇐': '\\Leftarrow',
  '⇔': '\\Leftrightarrow',
  '∘': '\\circ',
  '⊗': '\\otimes',
  '⊕': '\\oplus',
  '⊥': '\\perp',
  '∥': '\\parallel',
  '∠': '\\angle',
  '∆': '\\Delta',
  '−': '-',
  '–': '-',
  '—': '-',
  '‐': '-',
  '′': "'",
  '″': "''",
  '…': '\\ldots',
  '⋯': '\\cdots',
  '℃': '^\\circ\\mathrm{C}',
  '°': '^\\circ',
  'α': '\\alpha',
  'β': '\\beta',
  'γ': '\\gamma',
  'δ': '\\delta',
  'ε': '\\epsilon',
  'ϵ': '\\varepsilon',
  'ζ': '\\zeta',
  'η': '\\eta',
  'θ': '\\theta',
  'ϑ': '\\vartheta',
  'ι': '\\iota',
  'κ': '\\kappa',
  'λ': '\\lambda',
  'μ': '\\mu',
  'ν': '\\nu',
  'ξ': '\\xi',
  'π': '\\pi',
  'ρ': '\\rho',
  'σ': '\\sigma',
  'ς': '\\varsigma',
  'τ': '\\tau',
  'υ': '\\upsilon',
  'φ': '\\phi',
  'ϕ': '\\varphi',
  'χ': '\\chi',
  'ψ': '\\psi',
  'ω': '\\omega',
  'Γ': '\\Gamma',
  'Δ': '\\Delta',
  'Θ': '\\Theta',
  'Λ': '\\Lambda',
  'Ξ': '\\Xi',
  'Π': '\\Pi',
  'Σ': '\\Sigma',
  'Φ': '\\Phi',
  'Ψ': '\\Psi',
  'Ω': '\\Omega'
}

const SUPERSCRIPTS: Record<string, string> = {
  '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9',
  '⁺': '+', '⁻': '-', '⁼': '=', '⁽': '(', '⁾': ')', 'ⁿ': 'n', 'ⁱ': 'i'
}
const SUBSCRIPTS: Record<string, string> = {
  '₀': '0', '₁': '1', '₂': '2', '₃': '3', '₄': '4', '₅': '5', '₆': '6', '₇': '7', '₈': '8', '₉': '9',
  '₊': '+', '₋': '-', '₌': '=', '₍': '(', '₎': ')', 'ₐ': 'a', 'ₑ': 'e', 'ₒ': 'o', 'ₓ': 'x', 'ₕ': 'h',
  'ₖ': 'k', 'ₗ': 'l', 'ₘ': 'm', 'ₙ': 'n', 'ₚ': 'p', 'ₛ': 's', 'ₜ': 't', 'ᵢ': 'i'
}

const FUNCTIONS = new Set([
  'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh',
  'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker', 'deg', 'gcd', 'arg', 'mod', 'Pr'
])

const CJK_RE = /[\u3400-\u9fff]/
const SUPER_CLASS = '[⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ]'
const SUB_CLASS = '[₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎ₐₑₒₓₕₖₗₘₙₚₛₜᵢ]'

/** 把一行公式文本转成 LaTeX（行内，不含 $ 包裹） */
export function textToLatex(input: string): string {
  let s = input.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  // 全角标点统一成半角，避免公式里出现全角括号/逗号
  s = s
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',')
    .replace(/；/g, ';')
    .replace(/：/g, ':')
    .replace(/。/g, '.')
  // 根号：√(x+1) / √x
  s = s.replace(/√\s*\(([^()]+)\)/g, '\\sqrt{$1}').replace(/√\s*([A-Za-z0-9]+)/g, '\\sqrt{$1}')
  // Unicode 上下标
  s = s.replace(new RegExp(`${SUPER_CLASS}+`, 'g'), (m) => `^{${[...m].map((c) => SUPERSCRIPTS[c] ?? c).join('')}}`)
  s = s.replace(new RegExp(`${SUB_CLASS}+`, 'g'), (m) => `_{${[...m].map((c) => SUBSCRIPTS[c] ?? c).join('')}}`)

  let out = ''
  let i = 0
  while (i < s.length) {
    const ch = s[i]
    if (ch === '√') {
      // 单独的根号（后面不是字母/括号）
      out += '\\sqrt{}'
      i += 1
      continue
    }
    const mapped = SYMBOL_MAP[ch]
    if (mapped) {
      out += `${mapped} `
      i += 1
      continue
    }
    if (/[A-Za-z]/.test(ch)) {
      let j = i
      while (j < s.length && /[A-Za-z]/.test(s[j])) j += 1
      const word = s.slice(i, j)
      if (word.length === 1) out += word
      else if (FUNCTIONS.has(word)) out += `\\${word} `
      else if (FUNCTIONS.has(word.toLowerCase())) out += `\\${word.toLowerCase()} `
      else out += `\\mathrm{${word}}`
      i = j
      continue
    }
    if (CJK_RE.test(ch)) {
      let j = i
      while (j < s.length && CJK_RE.test(s[j])) j += 1
      out += `\\text{${s.slice(i, j)}}`
      i = j
      continue
    }
    if (ch === '%' || ch === '&' || ch === '#' || ch === '$') {
      out += `\\${ch}`
      i += 1
      continue
    }
    out += ch
    i += 1
  }
  return out
    .replace(/\s+/g, ' ')
    .replace(/\s*([_^])\s*\{/g, '$1{')
    .replace(/\s+([,.;:)])/g, '$1')
    .replace(/\(\s+/g, '(')
    .trim()
}

/** 多行公式转 LaTeX（行间用 \\ 分隔） */
export function formulaLinesToLatex(text: string): string {
  const lines = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
  if (!lines.length) return ''
  return lines.map((line) => textToLatex(line)).join(' \\\\ ')
}


/** 校验 LaTeX 能否被 KaTeX 正常编译（如连续上标等语法错误会被拒绝，改用原页截图） */
export function latexCompiles(latex: string): boolean {
  if (!latex) return false
  try {
    katex.renderToString(latex, { throwOnError: true, strict: 'ignore', output: 'html', displayMode: false })
    return true
  } catch {
    return false
  }
}

/** KaTeX 预渲染为 HTML；失败返回 undefined（安卓端回退显示纯文本） */
export function latexToHtml(latex: string): string | undefined {
  if (!latex) return undefined
  try {
    return katex.renderToString(latex, {
      throwOnError: false,
      strict: 'ignore',
      output: 'html',
      displayMode: false
    })
  } catch {
    return undefined
  }
}
