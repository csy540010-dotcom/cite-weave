/**
 * 顶刊 / 顶会名单（按学科划分）。
 * - issns：给 OpenAlex 的 ISSN 预过滤用，尽量列全各学科代表性期刊；
 * - patterns：给各数据源返回的期刊/会议名做最终判定与学科归属（会议没有 ISSN，只能靠名字）。
 */
import { TOP_FIELD_LABELS, TOP_FIELD_ORDER, type TopField } from '../../shared/topFields'

type TopFieldDef = {
  id: TopField
  issns: string[]
  patterns: RegExp[]
}

const TOP_FIELD_DEFS: TopFieldDef[] = [
  {
    id: 'general',
    issns: [
      '0028-0836', '1476-4687', // Nature
      '0036-8075', '1095-9203', // Science
      '2041-1723', // Nature Communications
      '2375-2548', // Science Advances
      '1001-6538', '2053-714X', // Science Bulletin / National Science Review
      '2095-5138', // National Science Review
      '0027-8424', '1091-6490', // PNAS
      '0092-8674', '1097-4172', // Cell
      '2050-084X' // eLife
    ],
    patterns: [
      /^nature$/i,
      /^nature\s+communications$/i,
      /^science$/i,
      /^science\s+advances$/i,
      /^science\s+bulletin$/i,
      /^cell$/i,
      /^proceedings\s+of\s+the\s+national\s+academy\s+of\s+sciences/i,
      /^elife$/i,
      /^national\s+science\s+review$/i
    ]
  },
  {
    id: 'medicine',
    issns: [
      '0028-4793', '1533-4406', // NEJM
      '0140-6736', '1474-547X', // The Lancet
      '1470-2045', '1474-5488', // Lancet Oncology
      '1473-3099', '1474-4457', // Lancet Infectious Diseases
      '0098-7484', '1538-3598', // JAMA
      '0959-8138', '1756-1833', // BMJ
      '1078-8956', '1546-170X', // Nature Medicine
      '0003-4819', '1539-3704', // Annals of Internal Medicine
      '0009-7322', '1524-4539', // Circulation
      '0195-668X', '1522-9645', // European Heart Journal
      '0735-1097', '1558-3597', // JACC
      '0017-5749', '1468-3288', // Gut
      '0270-9139', '1527-3350', // Hepatology
      '0016-5085', '1528-0012', // Gastroenterology
      '0006-4971', '1528-0020', // Blood
      '0732-183X', '1527-7755', // Journal of Clinical Oncology
      '1535-6108', '1878-3686', // Cancer Cell
      '1074-7613', '1097-4180', // Immunity
      '1550-4131', '1932-7420', // Cell Metabolism
      '1934-5909', '1875-9777', // Cell Stem Cell
      '2666-3791', // Cell Reports Medicine
      '1946-6234', '1946-6242' // Science Translational Medicine
    ],
    patterns: [
      /^(the\s+)?new\s+england\s+journal\s+of\s+medicine$/i,
      /^(the\s+)?lancet(\b.*)?$/i,
      /^lancet(\b.*)?$/i,
      /^jama(\b.*)?$/i,
      /^bmj(\b.*)?$/i,
      /^nature\s+medicine$/i,
      /^science\s+translational\s+medicine$/i,
      /^annals\s+of\s+internal\s+medicine$/i,
      /^circulation$/i,
      /^european\s+heart\s+journal$/i,
      /^journal\s+of\s+the\s+american\s+college\s+of\s+cardiology$/i,
      /^jacc(\b.*)?$/i,
      /^gut$/i,
      /^hepatology$/i,
      /^gastroenterology$/i,
      /^blood$/i,
      /^journal\s+of\s+clinical\s+oncology$/i,
      /^cancer\s+cell$/i,
      /^immunity$/i,
      /^cell\s+metabolism$/i,
      /^cell\s+stem\s+cell$/i,
      /^cell\s+reports\s+medicine$/i,
      /^clinical\s+infectious\s+diseases$/i
    ]
  },
  {
    id: 'life',
    issns: [
      '1548-7091', '1548-7105', // Nature Methods
      '1087-0156', '1546-1696', // Nature Biotechnology
      '1061-4036', '1546-1718', // Nature Genetics
      '1097-6256', '1546-1726', // Nature Neuroscience
      '1529-2908', '1529-2916', // Nature Immunology
      '1465-7392', '1476-4679', // Nature Cell Biology
      '2055-0278', // Nature Plants
      '2058-5276', // Nature Microbiology
      '2522-5812', // Nature Metabolism
      '1545-9993', '1545-9985', // Nature Structural & Molecular Biology
      '2397-334X', // Nature Ecology & Evolution
      '1097-2765', '1097-4164', // Molecular Cell
      '0896-6273', '1097-4199', // Neuron
      '2211-1247', // Cell Reports
      '1931-3128', '1934-6069', // Cell Host & Microbe
      '2056-5968', // Cell Discovery
      '2470-9468' // Science Immunology
    ],
    patterns: [
      /^cell(\b.*)?$/i,
      /^molecular\s+cell$/i,
      /^neuron$/i,
      /^cell\s+host\s*&\s*microbe$/i,
      /^science\s+immunology$/i,
      /^science\s+signaling$/i,
      /^nature\s+(methods|biotechnology|genetics|neuroscience|immunology|cell\s+biology|structural\s*&\s*molecular\s+biology|ecology\s*&\s*evolution|plants|microbiology|metabolism|chemical\s+biology|aging|cancer|ecology|evolution|human\s+behaviour)$/i,
      /^nature\s+ecology\s*(&|and)\s*evolution$/i,
      /^cell\s+reports$/i,
      /^cell\s+discovery$/i,
      /^plos\s+biology$/i,
      /^genome\s+biology$/i,
      /^current\s+biology$/i,
      /^trends\s+in\s+(cell\s+biology|neurosciences|immunology|ecology\s*&\s*evolution)$/i
    ]
  },
  {
    id: 'chemistry',
    issns: [
      '0002-7863', '1520-5126', // JACS
      '1433-7851', '1521-3773', // Angewandte Chemie International Edition
      '1755-4330', '1755-4349', // Nature Chemistry
      '2520-1158', // Nature Catalysis
      '1478-6524', '1878-7398', // Nature Chemical Biology
      '2041-6520', '2041-6539', // Chemical Science
      '2451-9294', // Chem
      '0009-2665', '1520-6890', // Chemical Reviews
      '0001-4842', '1520-4898', // Accounts of Chemical Research
      '2155-5435' // ACS Catalysis
    ],
    patterns: [
      /^journal\s+of\s+the\s+american\s+chemical\s+society$/i,
      /^angewandte\s+chemie/i,
      /^nature\s+chemistry$/i,
      /^nature\s+catalysis$/i,
      /^nature\s+chemical\s+biology$/i,
      /^chemical\s+science$/i,
      /^chem$/i,
      /^chemsuschem$/i,
      /^chemical\s+reviews$/i,
      /^accounts\s+of\s+chemical\s+research$/i,
      /^acs\s+catalysis$/i,
      /^acs\s+central\s+science$/i,
      /^chemical\s+communications$/i
    ]
  },
  {
    id: 'physics',
    issns: [
      '0031-9007', '1079-7114', // Physical Review Letters
      '2160-3308', // Physical Review X
      '0034-6861', '1539-0756', // Reviews of Modern Physics
      '1745-2473', '1745-2481', // Nature Physics
      '1749-4885', '1749-4893', // Nature Photonics
      '2397-3366', // Nature Astronomy
      '2522-5909' // PRX Quantum
    ],
    patterns: [
      /^physical\s+review\s+letters$/i,
      /^physical\s+review\s+x$/i,
      /^prx\s+quantum$/i,
      /^reviews\s+of\s+modern\s+physics$/i,
      /^nature\s+physics$/i,
      /^nature\s+photonics$/i,
      /^nature\s+astronomy$/i,
      /^nature\s+quantum\s+information$/i,
      /^npj\s+quantum\s+information$/i,
      /^quantum$/i,
      /^communications\s+physics$/i
    ]
  },
  {
    id: 'materials',
    issns: [
      '0935-9648', '1521-4095', // Advanced Materials
      '1476-1122', '1476-4660', // Nature Materials
      '1748-3387', '1748-3395', // Nature Nanotechnology
      '2058-7546', // Nature Energy
      '2520-1131', // Nature Electronics
      '2398-9629', // Nature Sustainability
      '1616-301X', '1616-3028', // Advanced Functional Materials
      '1614-6832', '1614-6840', // Advanced Energy Materials
      '1754-5692', '1754-5706', // Energy & Environmental Science
      '2542-4351', // Joule
      '1936-0851', '1936-086X', // ACS Nano
      '1530-6984', '1530-6992', // Nano Letters
      '1748-6954', '1748-6962' // Nature Nanotechnology (alt)
    ],
    patterns: [
      /^advanced\s+materials$/i,
      /^advanced\s+energy\s+materials$/i,
      /^advanced\s+functional\s+materials$/i,
      /^nature\s+materials$/i,
      /^nature\s+nanotechnology$/i,
      /^nature\s+energy$/i,
      /^nature\s+electronics$/i,
      /^nature\s+sustainability$/i,
      /^nature\s+reviews\s+materials$/i,
      /^joule$/i,
      /^energy\s*&\s*environmental\s+science$/i,
      /^acs\s+nano$/i,
      /^nano\s+letters$/i,
      /^matter$/i,
      /^nano\s+today$/i,
      /^materials\s+today$/i
    ]
  },
  {
    id: 'computer',
    issns: [
      '0162-8828', '1939-3539', // IEEE TPAMI
      '0730-0301', '1557-7368', // ACM Transactions on Graphics
      '1532-4435', '1533-7928', // Journal of Machine Learning Research
      '0004-3702', '1872-7921', // Artificial Intelligence
      '1041-4347', '1558-2191', // IEEE TKDE
      '0098-5589', '1939-3520', // IEEE Transactions on Software Engineering
      '1049-331X', '1557-7392', // ACM TOSEM
      '1066-8888', '0949-877X', // The VLDB Journal
      '2162-237X', '2162-2388', // IEEE TNNLS
      '2522-5839', // Nature Machine Intelligence
      '0360-0300', '1557-7341', // ACM Computing Surveys
      '1077-2626', '1941-0506', // IEEE TVCG
      '0001-0782', '1557-7317', // Communications of the ACM
      '1471-9002' // Nature Machine Intelligence (alt)
    ],
    patterns: [
      /^ieee\s+transactions\s+on\s+pattern\s+analysis\s+and\s+machine\s+intelligence$/i,
      /^acm\s+transactions\s+on\s+graphics$/i,
      /^journal\s+of\s+machine\s+learning\s+research$/i,
      /^artificial\s+intelligence$/i,
      /^ieee\s+transactions\s+on\s+knowledge\s+and\s+data\s+engineering$/i,
      /^ieee\s+transactions\s+on\s+software\s+engineering$/i,
      /^acm\s+transactions\s+on\s+software\s+engineering\s+and\s+methodology$/i,
      /^(the\s+)?vldb\s+journal$/i,
      /^ieee\s+transactions\s+on\s+neural\s+networks\s+and\s+learning\s+systems$/i,
      /^nature\s+machine\s+intelligence$/i,
      /^acm\s+computing\s+surveys$/i,
      /^ieee\s+transactions\s+on\s+visualization\s+and\s+computer\s+graphics$/i,
      /^communications\s+of\s+the\s+acm$/i,
      // 顶会（会议名全文或缩写）
      /\bcvpr\b|conference\s+on\s+computer\s+vision\s+and\s+pattern\s+recognition/i,
      /\biccv\b|international\s+conference\s+on\s+computer\s+vision/i,
      /\beccv\b|european\s+conference\s+on\s+computer\s+vision/i,
      /\bneurips\b|\bnips\b|neural\s+information\s+processing\s+systems/i,
      /\bicml\b|international\s+conference\s+on\s+machine\s+learning/i,
      /\biclr\b|international\s+conference\s+on\s+learning\s+representations/i,
      /\bacl\b|annual\s+meeting\s+of\s+the\s+association\s+for\s+computational\s+linguistics/i,
      /\bemnlp\b|empirical\s+methods\s+in\s+natural\s+language\s+processing/i,
      /\bnaacl\b|north\s+american\s+chapter\s+of\s+the\s+association\s+for\s+computational\s+linguistics/i,
      /\baaai\b|aaai\s+conference\s+on\s+artificial\s+intelligence/i,
      /\bijcai\b|international\s+joint\s+conference\s+on\s+artificial\s+intelligence/i,
      /\bkdd\b|knowledge\s+discovery\s+and\s+data\s+mining/i,
      /\bwww\b|the\s+web\s+conference|world\s+wide\s+web\s+conference/i,
      /^world\s+wide\s+web$/i,
      /\bsigir\b|international\s+acm\s+sigir\s+conference/i,
      /\bsiggraph\b/i,
      /\bosdi\b|operating\s+systems\s+design\s+and\s+implementation/i,
      /\bsosp\b|symposium\s+on\s+operating\s+systems\s+principles/i,
      /\bnsdi\b|networked\s+systems\s+design\s+and\s+implementation/i,
      /\bisca\b|international\s+symposium\s+on\s+computer\s+architecture/i,
      /\bmicro\b|ieee\/acm\s+international\s+symposium\s+on\s+microarchitecture/i,
      /\basplos\b|architectural\s+support\s+for\s+programming\s+languages\s+and\s+operating\s+systems/i,
      /\bhcpa\b|high-performance\s+computer\s+architecture/i,
      /\bpldi\b|programming\s+language\s+design\s+and\s+implementation/i,
      /\bpopl\b|principles\s+of\s+programming\s+languages/i,
      /\boopsla\b|object-oriented\s+programming/i,
      /\bstoc\b|symposium\s+on\s+theory\s+of\s+computing/i,
      /\bfocs\b|foundations\s+of\s+computer\s+science/i,
      /\bsoda\b|symposium\s+on\s+discrete\s+algorithms/i,
      /\bvldb\b|very\s+large\s+data\s+bases/i,
      /\bsigmod\b|management\s+of\s+data/i,
      /\bicde\b|international\s+conference\s+on\s+data\s+engineering/i,
      /\bicse\b|international\s+conference\s+on\s+software\s+engineering/i,
      /\bfse\b|foundations\s+of\s+software\s+engineering/i,
      /\base\b|automated\s+software\s+engineering/i,
      /\bccs\b|computer\s+and\s+communications\s+security/i,
      /usenix\s+security|ieee\s+symposium\s+on\s+security\s+and\s+privacy/i,
      /\bndss\b|network\s+and\s+distributed\s+system\s+security/i,
      /\bchi\b|conference\s+on\s+human\s+factors\s+in\s+computing\s+systems/i
    ]
  },
  {
    id: 'economics',
    issns: [
      '0002-8282', '1944-7981', // American Economic Review
      '0033-5533', '1531-4650', // Quarterly Journal of Economics
      '0022-3808', '1537-534X', // Journal of Political Economy
      '0012-9682', '1468-0262', // Econometrica
      '0034-6527', '1467-937X', // Review of Economic Studies
      '0022-1082', '1540-6261', // Journal of Finance
      '0893-9454', '1465-7368', // Review of Financial Studies
      '0304-405X', '1879-2774', // Journal of Financial Economics
      '0025-1909', '1526-5501', // Management Science
      '0732-2399', '1526-548X', // Marketing Science
      '0001-4826', '1558-7967', // The Accounting Review
      '0165-4101', '1879-1986', // Journal of Accounting and Economics
      '0021-8456', '1475-679X', // Journal of Accounting Research
      '0093-5301', '1537-5277', // Journal of Consumer Research
      '0034-6535', '1530-9142', // Review of Economics and Statistics
      '0741-6261', '1756-2171' // RAND Journal of Economics
    ],
    patterns: [
      /^american\s+economic\s+review$/i,
      /^quarterly\s+journal\s+of\s+economics$/i,
      /^journal\s+of\s+political\s+economy$/i,
      /^econometrica$/i,
      /^review\s+of\s+economic\s+studies$/i,
      /^journal\s+of\s+finance$/i,
      /^review\s+of\s+financial\s+studies$/i,
      /^journal\s+of\s+financial\s+economics$/i,
      /^management\s+science$/i,
      /^marketing\s+science$/i,
      /^the\s+accounting\s+review$/i,
      /^journal\s+of\s+accounting\s+(and\s+economics|research)$/i,
      /^journal\s+of\s+consumer\s+research$/i,
      /^review\s+of\s+economics\s+and\s+statistics$/i,
      /^rand\s+journal\s+of\s+economics$/i,
      /^journal\s+of\s+economic\s+perspectives$/i,
      /^经济研究$/,
      /^管理世界$/,
      /^中国社会科学$/,
      /^金融研究$/
    ]
  },
  {
    id: 'mathematics',
    issns: [
      '0003-486X', '1939-8980', // Annals of Mathematics
      '0020-9910', '1432-1297', // Inventiones Mathematicae
      '0001-5962', '1871-2509', // Acta Mathematica
      '0894-0347', '1088-6834', // Journal of the American Mathematical Society
      '0012-7094', '1547-7398', // Duke Mathematical Journal
      '0010-3640', '1097-0312', // Communications on Pure and Applied Mathematics
      '0022-040X', // Journal of Differential Geometry
      '0091-1798', '0091-1798', // Annals of Probability
      '0090-5364', '2168-8966' // Annals of Statistics
    ],
    patterns: [
      /^annals\s+of\s+mathematics$/i,
      /^inventiones\s+mathematicae$/i,
      /^acta\s+mathematica$/i,
      /^journal\s+of\s+the\s+american\s+mathematical\s+society$/i,
      /^duke\s+mathematical\s+journal$/i,
      /^communications\s+on\s+pure\s+and\s+applied\s+mathematics$/i,
      /^journal\s+of\s+differential\s+geometry$/i,
      /^annals\s+of\s+probability$/i,
      /^annals\s+of\s+statistics$/i,
      /^publications\s+math[ée]matiques\s+de\s+l['’]?ih[ée]s$/i,
      /^journal\s+of\s+mathematical\s+analysis/i
    ]
  },
  {
    id: 'geoscience',
    issns: [
      '1752-0894', '1752-0908', // Nature Geoscience
      '1758-678X', '1758-6798', // Nature Climate Change
      '8755-1209', '1944-9208', // Reviews of Geophysics
      '0094-8276', '1944-8007', // Geophysical Research Letters
      '0012-8252', '1872-6828', // Earth-Science Reviews
      '0034-4257', '1879-0704', // Remote Sensing of Environment
      '0013-936X', '1520-5851', // Environmental Science & Technology
      '1680-7316', '1680-7324', // Atmospheric Chemistry and Physics
      '2328-4277' // Earth's Future
    ],
    patterns: [
      /^nature\s+geoscience$/i,
      /^nature\s+climate\s+change$/i,
      /^reviews\s+of\s+geophysics$/i,
      /^geophysical\s+research\s+letters$/i,
      /^earth-science\s+reviews$/i,
      /^earth'?s\s+future$/i,
      /^remote\s+sensing\s+of\s+environment$/i,
      /^environmental\s+science\s*&\s*technology$/i,
      /^atmospheric\s+chemistry\s+and\s+physics$/i,
      /^journal\s+of\s+geophysical\s+research/i,
      /^science\s+of\s+the\s+total\s+environment$/i,
      /^global\s+change\s+biology$/i,
      /^water\s+research$/i,
      /^limnology\s+and\s+oceanography$/i,
      /^wiley\s+interdisciplinary\s+reviews:\s*climate\s+change$/i
    ]
  }
]

function normalizeVenue(venue?: string): string {
  return String(venue || '')
    .replace(/&amp;/gi, '&')
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_match, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/\s+/g, ' ')
    .replace(/[.\s]+$/g, '')
    .trim()
}

function matchVenueField(name: string): TopField | null {
  if (!name) return null
  if (/^nature\s+(and|&)\s+science/i.test(name)) return null
  for (const def of TOP_FIELD_DEFS) {
    if (def.patterns.some((pattern) => pattern.test(name))) return def.id
  }
  return null
}

/** 判断期刊/会议名是否属于顶刊或顶会（不区分学科）。 */
export function isTopJournalVenue(venue?: string): boolean {
  return matchVenueField(normalizeVenue(venue)) !== null
}

/** 判断期刊/会议名属于哪个学科的顶刊列表（用于候选打标）。 */
export function classifyTopVenue(venue?: string): TopField | null {
  return matchVenueField(normalizeVenue(venue))
}

/** 判断期刊/会议名是否在指定学科的顶刊名单内。 */
export function matchesTopField(venue: string | undefined, field: TopField | null): boolean {
  if (!field) return isTopJournalVenue(venue)
  const name = normalizeVenue(venue)
  const def = TOP_FIELD_DEFS.find((item) => item.id === field)
  return Boolean(def?.patterns.some((pattern) => pattern.test(name)))
}

/**
 * OpenAlex ISSN 预过滤：指定学科时只查该学科的 ISSN；
 * 未指定学科时合并全部名单，保持原来的「顶刊」检索范围。
 */
export function getTopJournalIssns(field: TopField | null = null): string[] {
  const issns = field
    ? TOP_FIELD_DEFS.filter((item) => item.id === field).flatMap((item) => item.issns)
    : TOP_FIELD_DEFS.flatMap((item) => item.issns)
  return [...new Set(issns)]
}

/** 学科的展示名（顶刊徽标使用）。 */
export function topFieldLabel(field: TopField | null): string {
  return TOP_FIELD_LABELS[field || 'general'] || '综合'
}

export function isTopField(value: unknown): value is TopField {
  return typeof value === 'string' && (TOP_FIELD_ORDER as string[]).includes(value)
}
