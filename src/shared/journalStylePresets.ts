/**
 * 常用期刊 / 出版社的 CSL 样式预设。
 *
 * 样式本体全部来自 Zotero 官方样式库（citation-style-language/styles），
 * 这里只维护「分组 + 展示名 + 样式 ID」，方便用户在样式库里一键安装；
 * 每个样式对应的正文角标约定（上标 / 方括号 / 圆括号等）由解析 CSL XML 自动得出。
 */
export type JournalStylePreset = {
  /** Zotero 样式 ID（即 https://www.zotero.org/styles/<id>）。 */
  id: string
  /** 界面展示名（尽量用期刊/机构常用简称）。 */
  label: string
  /** 可选备注（如出版社、学科）。 */
  note?: string
}

export type JournalStyleGroup = {
  group: string
  items: JournalStylePreset[]
}

export const JOURNAL_STYLE_PRESETS: JournalStyleGroup[] = [
  {
    group: '综合与生物医学顶刊',
    items: [
      { id: 'nature', label: 'Nature', note: '自然科研系列父样式' },
      { id: 'science', label: 'Science' },
      { id: 'cell', label: 'Cell', note: 'Cell Press 系列父样式' },
      { id: 'pnas', label: 'PNAS' },
      { id: 'the-lancet', label: 'The Lancet' },
      { id: 'the-new-england-journal-of-medicine', label: 'NEJM' },
      { id: 'jama', label: 'JAMA' },
      { id: 'bmj', label: 'BMJ' },
      { id: 'plos-one', label: 'PLOS ONE' },
      { id: 'elife', label: 'eLife' },
      { id: 'science-advances', label: 'Science Advances' },
      { id: 'science-translational-medicine', label: 'Science Translational Medicine' },
      { id: 'nature-medicine', label: 'Nature Medicine' },
      { id: 'nature-communications', label: 'Nature Communications' },
      { id: 'nature-biotechnology', label: 'Nature Biotechnology' },
      { id: 'nature-methods', label: 'Nature Methods' },
      { id: 'nature-genetics', label: 'Nature Genetics' },
      { id: 'nature-materials', label: 'Nature Materials' },
      { id: 'nature-photonics', label: 'Nature Photonics' },
      { id: 'nature-nanotechnology', label: 'Nature Nanotechnology' },
      { id: 'cell-metabolism', label: 'Cell Metabolism' },
      { id: 'cell-reports', label: 'Cell Reports' },
      { id: 'immunity', label: 'Immunity' },
      { id: 'neuron', label: 'Neuron' },
      { id: 'molecular-cell', label: 'Molecular Cell' },
      { id: 'cancer-cell', label: 'Cancer Cell' },
      { id: 'cell-stem-cell', label: 'Cell Stem Cell' }
    ]
  },
  {
    group: '化学与材料',
    items: [
      { id: 'journal-of-the-american-chemical-society', label: 'JACS' },
      { id: 'american-chemical-society', label: 'ACS（通用）' },
      { id: 'acs-nano', label: 'ACS Nano' },
      { id: 'accounts-of-chemical-research', label: 'Accounts of Chemical Research' },
      { id: 'chemical-reviews', label: 'Chemical Reviews' },
      { id: 'inorganic-chemistry', label: 'Inorganic Chemistry' },
      { id: 'organic-letters', label: 'Organic Letters' },
      { id: 'macromolecules', label: 'Macromolecules' },
      { id: 'biomacromolecules', label: 'Biomacromolecules' },
      { id: 'acs-catalysis', label: 'ACS Catalysis' },
      { id: 'acs-applied-materials-and-interfaces', label: 'ACS Applied Materials & Interfaces' },
      { id: 'royal-society-of-chemistry', label: 'RSC（通用）' },
      { id: 'chemical-science', label: 'Chemical Science' },
      { id: 'nanoscale', label: 'Nanoscale' },
      { id: 'journal-of-materials-chemistry-a', label: 'Journal of Materials Chemistry A' },
      { id: 'journal-of-materials-chemistry-b', label: 'Journal of Materials Chemistry B' },
      { id: 'advanced-materials', label: 'Advanced Materials' },
      { id: 'angewandte-chemie', label: 'Angewandte Chemie' }
    ]
  },
  {
    group: '物理、工程与计算机',
    items: [
      { id: 'ieee', label: 'IEEE（通用）' },
      { id: 'ieee-access', label: 'IEEE Access' },
      { id: 'physical-review-letters', label: 'Physical Review Letters' },
      { id: 'physical-review-b', label: 'Physical Review B' },
      { id: 'american-physics-society', label: 'APS（通用）' }
    ]
  },
  {
    group: '医学与通用',
    items: [
      { id: 'american-medical-association', label: 'AMA Manual of Style' },
      { id: 'elsevier-vancouver', label: 'Elsevier Vancouver' },
      { id: 'springer-basic-brackets', label: 'Springer Basic（数字方括号）' },
      { id: 'springer-basic-author-date', label: 'Springer Basic（著者-年份）' },
      { id: 'apa', label: 'APA 7th' },
      { id: 'chicago-author-date', label: 'Chicago 作者-日期' },
      { id: 'harvard-cite-them-right', label: 'Harvard (Cite Them Right)' },
      { id: 'modern-language-association', label: 'MLA 9th' }
    ]
  },
  {
    group: '中文期刊与国家标准',
    items: [
      { id: 'china-national-standard-gb-t-7714-2015-numeric', label: 'GB/T 7714-2015 顺序编码' },
      { id: 'china-national-standard-gb-t-7714-2015-author-date', label: 'GB/T 7714-2015 著者-年份' },
      { id: 'china-national-standard-gb-t-7714-2025-numeric', label: 'GB/T 7714-2025 顺序编码' },
      { id: 'chinese-gb7714-2005-numeric', label: 'GB/T 7714-2005 顺序编码' },
      { id: 'acta-physica-sinica', label: '物理学报' },
      { id: 'chinese-science-bulletin', label: '科学通报（Chinese Science Bulletin）' },
      { id: 'national-natural-science-foundation-of-china', label: '国家自然科学基金（中文）' }
    ]
  }
]

/** 扁平化的全部预设 ID（供校验 / 统计）。 */
export function journalStylePresetIds(): string[] {
  return JOURNAL_STYLE_PRESETS.flatMap((group) => group.items.map((item) => item.id))
}
