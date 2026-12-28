/**
 * CSL 样式的正文角标（引用标注）约定解析。
 *
 * 各期刊样式在 XML 的 `<citation><layout>` 里写清楚了自己的角标规则：
 * - Nature / Cell / Lancet / NEJM / AMA / ACS / RSC：上标、无括号（`vertical-align="sup"`）；
 * - GB/T 7714 顺序编码制 / 物理学报 / Advanced Materials：上标 + 方括号 `[1]`；
 * - IEEE / PLOS / Springer Basic：基线 + 方括号 `[1]`；
 * - Science / PNAS / Vancouver：基线 + 圆括号 `(1)`（Science 为斜体）。
 *
 * 这里把这些约定解析成结构化描述，供引用引擎按期刊样式渲染角标，并在样式库里展示。
 */
import type { CitationMarkerSpec, CitationStyleFormat } from '../../shared/citationTypes'

function decodeEntities(value: string): string {
  return (value ?? '')
    .replace(/&nbsp;|&#160;|&#xa0;/gi, '\u00a0')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&')
}

function readAttr(tag: string, name: string): string {
  const match = (tag ?? '').match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'))
  if (!match) return ''
  return decodeEntities(match[1] ?? match[2] ?? '')
}

/** 把属性里的前缀/后缀规范成可读文本（去掉不换行空格）。 */
function normalizeAffix(value: string): string {
  return decodeEntities(value).replace(/\u00a0/g, ' ').trim()
}

/** 非数字型样式的角标说明。 */
function nonNumericMarker(format: CitationStyleFormat): CitationMarkerSpec {
  const label =
    format === 'note'
      ? '注释制（脚注）'
      : format === 'label'
        ? '标签制（正文不编号）'
        : '著者-年份（正文不编号）'
  return {
    superscript: false,
    prefix: '',
    suffix: '',
    delimiter: '',
    collapse: '',
    italic: false,
    perItem: false,
    sample: '',
    label
  }
}

/**
 * 从 CSL 样式 XML 解析正文引文的角标约定。
 * 解析失败（XML 残缺）时退回「基线 · 无括号」，不抛错。
 */
export function parseCitationMarkerSpec(
  xml: string,
  format: CitationStyleFormat
): CitationMarkerSpec {
  if (format !== 'numeric') return nonNumericMarker(format)

  const citation = xml.match(/<citation\b[^>]*>[\s\S]*?<\/citation>/i)
  if (!citation) {
    // 少数样式把 citation 写成自闭合或结构异常：按数字顺序制的默认约定处理。
    return {
      superscript: false,
      prefix: '',
      suffix: '',
      delimiter: ',',
      collapse: '',
      italic: false,
      perItem: false,
      sample: '1,2',
      label: '基线 · 无括号'
    }
  }
  const citationBlock = citation[0]
  const citationOpen = citationBlock.match(/<citation\b[^>]*>/i)?.[0] ?? ''
  const layoutOpen = citationBlock.match(/<layout\b[^>]*>/i)?.[0] ?? ''
  const layoutBody = layoutOpen
    ? citationBlock.slice(citationBlock.indexOf(layoutOpen) + layoutOpen.length)
    : ''

  const collapse = readAttr(citationOpen, 'collapse').trim()
  const delimiter = decodeEntities(readAttr(layoutOpen, 'delimiter') || ',')

  // 上标：layout 自身或内部任一元素带 vertical-align="sup"。
  const superscript = /\bvertical-align\s*=\s*["']sup(?:er)?["']/i.test(
    layoutOpen + layoutBody
  )

  // 斜体：引用编号所在元素 / layout 带 font-style="italic"。
  let italic = /\bfont-style\s*=\s*["']italic["']/i.test(layoutOpen)
  if (!italic) {
    const numberTag = layoutBody.match(
      /<(?:text|number)\b[^>]*variable\s*=\s*["']citation-number["'][^>]*>/i
    )?.[0]
    if (numberTag && /\bfont-style\s*=\s*["']italic["']/i.test(numberTag)) italic = true
  }

  let prefix = normalizeAffix(readAttr(layoutOpen, 'prefix'))
  let suffix = normalizeAffix(readAttr(layoutOpen, 'suffix'))
  let perItem = false

  // 有些样式（如 IEEE）把方括号写在 layout 里的 group 上，且每个编号各带一组括号。
  // 只认「layout 的第一个元素就是包住 citation-number 的 group」，
  // 避免把 AMA / JAMA 里只修饰 locator 的 group（(p. 3)）误当成引文括号。
  if (!prefix && !suffix) {
    const trimmedBody = layoutBody.replace(/^\s+/, '')
    const groupMatch = trimmedBody.match(/^<group\b[^>]*>([\s\S]*)/i)
    if (groupMatch) {
      const groupTag = groupMatch[0].match(/^<group\b[^>]*>/i)?.[0] ?? ''
      const inner = groupMatch[1]
      const numberIndex = inner.search(/variable\s*=\s*["']citation-number["']/i)
      // citation-number 必须是该 group 的直接内容（前面没有子 group / 宏）。
      const before = numberIndex >= 0 ? inner.slice(0, numberIndex) : ''
      const nestedBefore = numberIndex >= 0 && !/<(?:group|macro)\b/i.test(before)
      if (nestedBefore) {
        const groupPrefix = normalizeAffix(readAttr(groupTag, 'prefix'))
        const groupSuffix = normalizeAffix(readAttr(groupTag, 'suffix'))
        if (groupPrefix || groupSuffix) {
          prefix = groupPrefix
          suffix = groupSuffix
          perItem = true
        }
      }
    }
  }

  const shape = prefix === '[' && suffix === ']'
    ? '方括号'
    : prefix === '(' && suffix === ')'
      ? '圆括号'
      : !prefix && !suffix
        ? '无括号'
        : `${prefix}${suffix}`
  const label = `${superscript ? '上标' : '基线'} · ${shape}`

  const pair = perItem
    ? `${prefix}1${suffix}${delimiter.trim() === ',' ? ', ' : delimiter || ', '}${prefix}2${suffix}`
    : `${prefix}1${delimiter.trim() === ',' ? ',' : delimiter || ','}2${suffix}`

  return {
    superscript,
    prefix,
    suffix,
    delimiter,
    collapse,
    italic,
    perItem,
    sample: pair,
    label
  }
}

/**
 * 把依赖样式（dependent style，如 JAMA / Nature Medicine / PLOS ONE / JACS 等）
 * 与其父样式（independent-parent）拍平成一个可被 citeproc 直接渲染的独立样式：
 * - 保留父样式的 citation / bibliography / macro 定义；
 * - 用子样式的 info（标题、ID、期刊信息、链接）替换父样式 info；
 * - 去掉 independent-parent 链接，避免再次被当作依赖样式。
 */
export function flattenDependentStyle(dependentXml: string, parentXml: string): string {
  const depInfo = dependentXml.match(/<info\b[^>]*>[\s\S]*?<\/info>/i)
  const parentInfo = parentXml.match(/<info\b[^>]*>[\s\S]*?<\/info>/i)
  if (!depInfo || !parentInfo) throw new Error('样式文件缺少 <info> 节点，无法合并依赖样式。')
  const cleanedInfo = depInfo[0].replace(
    /\s*<link\b[^>]*rel\s*=\s*["']independent-parent["'][^>]*\/?>/gi,
    ''
  )
  let merged = parentXml.replace(parentInfo[0], cleanedInfo)
  // 子样式声明的默认语言优先（如中文期刊依赖英文父样式）。
  const depRoot = dependentXml.match(/<style\b[^>]*>/i)?.[0] ?? ''
  const depLocale = readAttr(depRoot, 'default-locale')
  if (depLocale) {
    merged = merged.replace(/<style\b[^>]*>/i, (root) =>
      /\bdefault-locale\s*=\s*["'][^"']*["']/i.test(root)
        ? root.replace(/\bdefault-locale\s*=\s*["'][^"']*["']/i, `default-locale="${depLocale}"`)
        : root.replace(/^<style\b/i, `<style default-locale="${depLocale}"`)
    )
  }
  return merged
}

/** 从依赖样式里取出父样式 ID（如 http://www.zotero.org/styles/nature → nature）。 */
export function parentStyleId(dependentXml: string): string {
  const tag = dependentXml.match(
    /<link\b[^>]*rel\s*=\s*["']independent-parent["'][^>]*>/i
  )?.[0]
  if (!tag) return ''
  const href = readAttr(tag, 'href')
  if (!href) return ''
  const cleaned = href.replace(/[?#].*$/, '').replace(/\/+$/, '')
  const parts = cleaned.split('/')
  return parts[parts.length - 1] ?? ''
}
