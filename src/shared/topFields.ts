/**
 * 顶刊/顶会检索的学科划分：主进程做期刊名单匹配，渲染层做学科词识别与展示，两边共用这里的定义。
 */
export type TopField =
  | 'general'
  | 'medicine'
  | 'life'
  | 'chemistry'
  | 'physics'
  | 'materials'
  | 'computer'
  | 'economics'
  | 'mathematics'
  | 'geoscience'

export const TOP_FIELD_ORDER: TopField[] = [
  'general',
  'medicine',
  'life',
  'chemistry',
  'physics',
  'materials',
  'computer',
  'economics',
  'mathematics',
  'geoscience'
]

export const TOP_FIELD_LABELS: Record<TopField, string> = {
  general: '综合',
  medicine: '医学',
  life: '生命科学',
  chemistry: '化学',
  physics: '物理',
  materials: '材料',
  computer: '计算机',
  economics: '经管',
  mathematics: '数学',
  geoscience: '地学'
}

/** 学科关键词（用于从「计算机顶刊」「医学顶刊」这类说法里识别学科）。 */
export const TOP_FIELD_KEYWORDS: Record<Exclude<TopField, 'general'>, string[]> = {
  medicine: [
    '临床医学',
    '医学',
    '临床',
    '医药',
    '药学',
    '护理',
    '公共卫生',
    '流行病',
    '肿瘤',
    '癌症',
    '心血管',
    '口腔',
    '药物',
    'medicine',
    'medical',
    'clinical',
    'pharmacy',
    'oncology',
    'cardiology',
    'public health',
    'epidemiolog'
  ],
  life: [
    '生命科学',
    '生物学',
    '生物',
    '遗传',
    '基因组',
    '蛋白质',
    '细胞生物',
    '生态',
    '植物',
    '动物',
    '微生物',
    '神经科学',
    '免疫学',
    '生物化学',
    'biology',
    'biological',
    'genetic',
    'genomic',
    'plant',
    'microbiolog',
    'neuroscience',
    'biochemistry'
  ],
  chemistry: [
    '化学',
    '催化',
    '有机',
    '无机',
    '分析化学',
    '高分子',
    '电化学',
    'chemistry',
    'chemical',
    'catalysis',
    'catalytic',
    'organic',
    'inorganic',
    'electrochem'
  ],
  physics: [
    '物理学',
    '物理',
    '量子',
    '凝聚态',
    '光学',
    '光子',
    '天体物理',
    '粒子物理',
    '核物理',
    'physics',
    'quantum',
    'condensed matter',
    'optics',
    'photonics',
    'astrophysic',
    'astronomy'
  ],
  materials: [
    '材料科学',
    '材料',
    '纳米',
    '能源',
    '电池',
    '储能',
    '光伏',
    'materials',
    'nanomaterial',
    'nano',
    'battery',
    'energy',
    'solar',
    'photovoltaic'
  ],
  computer: [
    '计算机科学',
    '计算机',
    '人工智能',
    '机器学习',
    '深度学习',
    '计算机视觉',
    '自然语言处理',
    '大模型',
    '数据挖掘',
    '软件工程',
    '人机交互',
    '计算机图形学',
    'computer science',
    'computer vision',
    'machine learning',
    'deep learning',
    'artificial intelligence',
    'natural language processing',
    'data mining',
    'software engineering',
    'human-computer interaction'
  ],
  economics: [
    '经济管理',
    '经管',
    '经济',
    '金融',
    '管理',
    '商学',
    '会计',
    '营销',
    'econom',
    'finance',
    'financial',
    'management',
    'accounting',
    'marketing',
    'business'
  ],
  mathematics: [
    '数学',
    '统计学',
    '概率',
    '代数',
    '几何',
    '拓扑',
    '数论',
    'mathematics',
    'mathematical',
    'statistics',
    'probability',
    'algebra',
    'geometry',
    'topology',
    'number theory'
  ],
  geoscience: [
    '地球科学',
    '地学',
    '地球物理',
    '地质',
    '地理',
    '气象',
    '大气科学',
    '海洋',
    '环境科学',
    '气候变化',
    'geoscience',
    'geolog',
    'geophysic',
    'geograph',
    'climate',
    'atmospheric',
    'ocean',
    'meteorolog',
    'environmental science',
    'remote sensing'
  ]
}

const TOP_WORD_PATTERN =
  '(顶刊|顶级期刊|顶尖期刊|顶级刊物|高水平期刊|顶级论文|顶会|顶级会议|顶尖会议|顶级会议论文|\\bCNS\\b|\\bNSC\\b|top[\\s-]journals?|top[\\s-]conferences?)'

const escapeRegex = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** 所有学科关键词拼成的正则片段（长的优先），供移除「计算机顶刊」这类限定词时复用。 */
export const TOP_FIELD_WORD_PATTERN: string = Object.values(TOP_FIELD_KEYWORDS)
  .flat()
  .sort((a, b) => b.length - a.length)
  .map(escapeRegex)
  .join('|')

function fieldFromPhrase(phrase: string): TopField | null {
  const text = (phrase || '').toLowerCase()
  if (!text.trim()) return null
  let best: { field: TopField; end: number; length: number } | null = null
  for (const field of Object.keys(TOP_FIELD_KEYWORDS) as Array<Exclude<TopField, 'general'>>) {
    for (const keyword of TOP_FIELD_KEYWORDS[field]) {
      const index = text.lastIndexOf(keyword.toLowerCase())
      if (index < 0) continue
      const end = index + keyword.length
      // 同一前缀里出现多个学科词时，取离「顶刊」最近的那个
      if (!best || end > best.end || (end === best.end && keyword.length > best.length)) {
        best = { field, end, length: keyword.length }
      }
    }
  }
  return best?.field ?? null
}

/**
 * 从检索语句里识别「医学顶刊」「计算机顶会」「top journals in computer science」这类学科限定。
 * 只取紧挨在顶刊/顶会说法之前的短语，避免把主题里的「医学影像」误当成学科限定。
 */
export function detectTopFieldPhrase(text: string): TopField | null {
  const raw = (text || '').replace(/\s+/g, ' ').trim()
  if (!raw) return null

  const before = new RegExp(`([\\u4e00-\\u9fa5A-Za-z ]{1,14}?)\\s*(?:上的?|里的?|中的?)?\\s*${TOP_WORD_PATTERN}`, 'i')
  const beforeMatch = before.exec(raw)
  if (beforeMatch?.[1]) {
    const field = fieldFromPhrase(beforeMatch[1])
    if (field) return field
  }

  const after = new RegExp(`${TOP_WORD_PATTERN}\\s*(?:in|of|for)\\s+([A-Za-z\\- ]{2,32})`, 'i')
  const afterMatch = after.exec(raw)
  if (afterMatch?.[2]) {
    const field = fieldFromPhrase(afterMatch[2])
    if (field) return field
  }
  return null
}
