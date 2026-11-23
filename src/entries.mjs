/**
 * 条目梳理规则（四段式契约）。
 *
 * 一个条目只有四样东西，agent 只需按这个形状整理，剩下的交给脚本：
 *
 *   1. 条目名称 —— 这条设定叫什么
 *   2. 条目简介 —— 一句话说清它是什么
 *   3. 条目详情 —— 设定本身（可多段）
 *   4. 条目的来源、引用、AI 补充 —— 它从哪来、原文怎么说、AI 添了什么
 *
 * 本模块把作者写的东西（中英文键名都认）规范化成渲染器要的结构，
 * 并做**结构性校验**：名称、详情、来源一样都不能少，AI 内容必须待在 AI 补充里。
 *
 * 与四层式（canonical / candidates / supplements / notes + 引用索引）的关系：
 * 两者并存，可以做进同一份世界书；四段式不依赖引用索引，所以能脱离采集流程单独渲染。
 */

/**
 * 六个内容类 + 其他（与 src/shortdoc.mjs 的 CATEGORIES 单一真相保持一致）。
 *
 * aliases 里保留旧分类的写法：`细节设定` 是 v2.2 的兜底类，现在**只允许读**，
 * 一律映射到「其他」（认知状态，列出来等用户归类）。旧世界书因此不会崩。
 */
export const ENTRY_CATEGORIES = Object.freeze([
  { id: 'world', name: '世界观', aliases: ['世界观', '世界设定', 'world', '世界', '设定'] },
  { id: 'geography', name: '世界地理', aliases: ['世界地理', '地理', 'geography', '地点'] },
  { id: 'species', name: '种族与生命', aliases: ['种族与生命', '种族', '生命', 'species', '种族设定'] },
  { id: 'organization', name: '组织与势力', aliases: ['组织与势力', '组织设定', 'organization', 'organisation', '组织', '势力'] },
  { id: 'artifact', name: '器物与技术', aliases: ['器物与技术', '器物', '造物', 'artifact', '道具'] },
  { id: 'history', name: '历史与事件', aliases: ['历史与事件', '历史', '事件', 'history', '时间线'] },
  {
    id: 'other',
    name: '其他',
    aliases: ['其他', 'other', '待分类', '细节设定', '细节', 'detail', '条目'],
  },
])

export const ENTRY_CATEGORY_IDS = Object.freeze(ENTRY_CATEGORIES.map((c) => c.id))

/** 旧分类 id：只允许读，不允许新写（条目文档校验根本不接受）。 */
export const LEGACY_ENTRY_CATEGORY_IDS = Object.freeze(['detail'])

/** 四段式条目的默认落点（工作室里），以及依次尝试的候选文件名。 */
export const ENTRY_FILE = '条目.json'
export const ENTRY_FILE_CANDIDATES = Object.freeze([ENTRY_FILE, 'entries.json', 'worldbook.entries.json'])

/** 四段式来源的层级取值。 */
export const SOURCE_KINDS = Object.freeze(['user', 'ai', 'unknown'])

const AI_KINDS = Object.freeze(['supplement', 'candidate', 'note'])

/**
 * 字段别名表：中文是这套规则的正式写法，英文留给脚本与历史产物。
 * 比对时对 ASCII 部分大小写不敏感。
 */
const ALIASES = {
  title: ['title', 'name', '名称', '条目名称', '标题', '条目标题'],
  key: ['key', 'id', '标识', '条目标识'],
  summary: ['summary', 'intro', 'abstract', '简介', '条目简介', '摘要'],
  detail: ['detail', 'details', 'body', 'content', 'text', '详情', '条目详情', '正文', '内容'],
  // 引用 / AI 补充这类子项里的正文（条目详情之外的另一套说法）
  itemText: ['text', 'quote', 'content', '原文', '文本', '引文', '片段', '内容', '正文', '详情'],
  sources: ['sources', 'source', '来源', '条目的来源', '出处'],
  quotes: ['quotes', 'quote', 'citations', 'citation', '引用', '条目的引用', '原文'],
  aiSupplement: ['aiSupplement', 'aiSupplements', 'ai', 'ai补充', 'AI补充', '补充', 'ai_extras'],
  children: ['children', 'child', 'subEntries', 'subentries', 'sub', '子条目', '子项', '下级条目'],
  entries: ['entries', 'items', '条目', '条目列表'],
  sections: ['sections', '分区', '设定域', '设定域列表'],
  sectionName: ['name', 'title', '名称', '分区名称', '设定域'],
  category: ['category', '分类', '分区', '归属'],
  note: ['note', 'notes', '备注', '说明'],
  url: ['url', 'link', '链接', '地址'],
  path: ['path', 'file', '文件', '路径'],
  kind: ['kind', 'type', 'layer', '层级', '类型'],
  time: ['time', 'date', '时间', '日期'],
  sourceOfQuote: ['source', 'from', '来源', '出处'],
  ref: ['ref', 'refId', 'reference', '引用id', '出处', '出处id', '引用', '来源id'],
}

function normKey(k) {
  return String(k ?? '').trim().toLowerCase()
}

/**
 * 按别名取字段。中文键名精确匹配；ASCII 键名大小写不敏感。
 * @returns {{value: unknown, found: boolean}}
 */
function pick(obj, aliasKey) {
  if (!obj || typeof obj !== 'object') return { value: undefined, found: false }
  const aliases = ALIASES[aliasKey] ?? []
  const byLower = new Map()
  for (const k of Object.keys(obj)) byLower.set(normKey(k), k)
  for (const alias of aliases) {
    if (Object.prototype.hasOwnProperty.call(obj, alias)) return { value: obj[alias], found: true }
    const hit = byLower.get(normKey(alias))
    if (hit !== undefined) return { value: obj[hit], found: true }
  }
  return { value: undefined, found: false }
}

function asText(value) {
  if (value === undefined || value === null) return ''
  if (Array.isArray(value)) return value.map((v) => asText(v)).filter(Boolean).join('\n')
  if (typeof value === 'object') {
    const t = pick(value, 'detail').value ?? pick(value, 'title').value
    return t === undefined ? '' : asText(t)
  }
  return String(value).trim()
}

/** 数组字段：单个对象也接受（省得作者为一个来源包一层数组）。 */
function asArray(value) {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

/** 分类归一：中文名、英文 id、大小写都能认；认不出的一律进「其他」。 */
export function normalizeCategory(value) {
  const raw = normKey(value)
  if (!raw) return { id: 'other', known: false }
  for (const cat of ENTRY_CATEGORIES) {
    if (cat.id === raw) return { id: cat.id, known: true }
    if (cat.aliases.some((a) => normKey(a) === raw)) return { id: cat.id, known: true }
  }
  return { id: 'other', known: false }
}

function slugify(text, fallback) {
  const s = String(text ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s/\\]+/g, '-')
    .replace(/[^\w\u4e00-\u9fa5-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
  return s || fallback
}

/** 规范化单个来源。 */
function normalizeSource(raw, index) {
  if (typeof raw === 'string') {
    return { title: raw.trim(), url: '', path: '', kind: 'user', note: '', quotes: [] }
  }
  const o = raw && typeof raw === 'object' ? raw : {}
  const title = asText(pick(o, 'title').value) || asText(pick(o, 'path').value) || asText(pick(o, 'url').value)
  const kindRaw = normKey(pick(o, 'kind').value)
  const kind = SOURCE_KINDS.includes(kindRaw)
    ? kindRaw
    : kindRaw === ''
      ? 'user'
      : kindRaw === 'assistant' || kindRaw === 'ai-side'
        ? 'ai'
        : 'unknown'
  return {
    id: asText(pick(o, 'key').value) || `src-${index + 1}`,
    title: title || `来源 ${index + 1}`,
    url: asText(pick(o, 'url').value),
    path: asText(pick(o, 'path').value),
    kind,
    note: asText(pick(o, 'note').value),
    /** 来源里内嵌的引用会在 normalizeEntry 里提到顶层 */
    quotes: asArray(pick(o, 'quotes').value),
  }
}

/** 规范化一条引用。 */
function normalizeQuote(raw, fallbackSource) {
  if (typeof raw === 'string') {
    return { text: raw.trim(), ref: '', source: fallbackSource ?? '', time: '', note: '' }
  }
  const o = raw && typeof raw === 'object' ? raw : {}
  return {
    text: asText(pick(o, 'itemText').value),
    ref: asText(pick(o, 'ref').value),
    source: asText(pick(o, 'sourceOfQuote').value) || fallbackSource || '',
    time: asText(pick(o, 'time').value),
    note: asText(pick(o, 'note').value),
  }
}

/** 规范化一条 AI 补充。 */
function normalizeAiItem(raw) {
  if (typeof raw === 'string') return { text: raw.trim(), kind: 'supplement', ref: '', note: '' }
  const o = raw && typeof raw === 'object' ? raw : {}
  const kindRaw = normKey(pick(o, 'kind').value)
  const kind = AI_KINDS.includes(kindRaw)
    ? kindRaw
    : kindRaw === 'ai' || kindRaw === ''
      ? 'supplement'
      : AI_KINDS.includes(kindRaw.replace(/-/g, ''))
        ? kindRaw.replace(/-/g, '')
        : 'supplement'
  return {
    text: asText(pick(o, 'itemText').value),
    kind,
    ref: asText(pick(o, 'ref').value),
    source: asText(pick(o, 'sourceOfQuote').value),
    note: asText(pick(o, 'note').value),
  }
}

/** 规范化一个条目。 */
export function normalizeEntry(raw, index = 0) {
  const o = raw && typeof raw === 'object' ? raw : {}
  const title = asText(pick(o, 'title').value)
  const sources = asArray(pick(o, 'sources').value).map(normalizeSource)
  const quotes = asArray(pick(o, 'quotes').value).map((q) => normalizeQuote(q))
  // 来源里内嵌的引用提到顶层，渲染器只认一份引用列表
  for (const s of sources) {
    for (const q of s.quotes) quotes.push(normalizeQuote(q, s.title))
    s.quotes = []
  }
  const aiSupplement = asArray(pick(o, 'aiSupplement').value).map(normalizeAiItem)
  // 子条目：结构与父条目同构（条目文档的两级模型）。单层嵌套，再深说明归类失控。
  const children = asArray(pick(o, 'children').value).map((c, i) => normalizeEntry(c, i))

  return {
    key: asText(pick(o, 'key').value) || slugify(title, `entry-${index + 1}`),
    title,
    summary: asText(pick(o, 'summary').value),
    detail: asText(pick(o, 'detail').value),
    sources,
    quotes,
    aiSupplement,
    children,
  }
}

/**
 * 把作者写的文档规范化为世界书结构。
 *
 * 接受三种形状，都是「条目名称/简介/详情/来源·引用·AI补充」这一套规则：
 *   A. { title, sections: [{ name, category, entries: [...] }] }   —— 推荐
 *   B. { title, entries: [...] }                                   —— 平铺，按 entry.section 归组
 *   C. [ {...}, {...} ]                                            —— 纯条目数组
 */
export function normalizeEntriesDocument(doc, { title } = {}) {
  const warnings = []
  const isArray = Array.isArray(doc)
  const root = isArray ? {} : doc && typeof doc === 'object' ? doc : {}
  if (!isArray && (doc === null || typeof doc !== 'object')) {
    warnings.push('输入不是对象也不是数组，按空世界书处理。')
  }

  // 标题优先级：调用方显式指定 > 文档自己的 title > 兜底。
  // 注意调用方只有在**真的指定了**标题时才应该传，否则会把文档标题盖掉。
  const docTitle = asText(title) || asText(pick(root, 'title').value) || '世界观设定书'
  const generatedAt = new Date().toISOString()

  // —— 收集原始分区 ——
  let rawSections = []
  if (isArray) {
    rawSections = [{ name: '条目', category: 'other', entries: doc }]
  } else {
    const sectionsField = pick(root, 'sections')
    if (sectionsField.found) {
      rawSections = asArray(sectionsField.value).map((s, i) => {
        const so = s && typeof s === 'object' ? s : {}
        return {
          name: asText(pick(so, 'sectionName').value) || `第 ${i + 1} 节`,
          category: pick(so, 'category').value,
          entries: asArray(pick(so, 'entries').value),
        }
      })
    } else {
      const entriesField = pick(root, 'entries')
      const list = asArray(entriesField.value)
      // 平铺条目：按 entry.section / entry.category 归组
      const groups = new Map()
      for (const e of list) {
        const eo = e && typeof e === 'object' ? e : {}
        const secName = asText(pick(eo, 'sectionName').value) || '条目'
        if (!groups.has(secName)) groups.set(secName, { name: secName, category: pick(eo, 'category').value, entries: [] })
        groups.get(secName).entries.push(e)
      }
      rawSections = [...groups.values()]
      if (rawSections.length === 0) rawSections = [{ name: '条目', category: 'other', entries: [] }]
    }
  }

  // —— 规范化 ——
  const seenKeys = new Set()
  const sections = rawSections.map((sec) => {
    const cat = normalizeCategory(sec.category)
    if (!cat.known && sec.entries.length > 0) {
      warnings.push(
        `分区「${sec.name}」没有声明 category（或取值认不出），已归入「其他」；` +
          `要放进别的分区请写 ${ENTRY_CATEGORY_IDS.join(' / ')} 之一。`,
      )
    }
    const entries = sec.entries.map((raw, i) => {
      const entry = normalizeEntry(raw, i)
      let key = entry.key
      let n = 2
      while (seenKeys.has(key)) key = `${entry.key}-${n++}`
      seenKeys.add(key)
      return { ...entry, key }
    })
    return { name: sec.name, category: cat.id, entries }
  })

  const worldbook = {
    title: docTitle,
    generatedAt,
    policy: simplePolicy(),
    sources: collectSources(sections),
    sections,
  }
  return { worldbook, warnings }
}

/** 把所有条目的来源去重汇总，供页脚「语料来源」列表使用。 */
export function collectSources(sections) {
  const seen = new Map()
  for (const sec of sections) {
    for (const e of sec.entries ?? []) {
      for (const s of e.sources ?? []) {
        const id = s.url || s.path || s.title
        if (!id || seen.has(id)) continue
        seen.set(id, { id, title: s.title, url: s.url || undefined, path: s.path || undefined, kind: s.kind })
      }
    }
  }
  return [...seen.values()]
}

/** 四段式世界书的权威性规则（写进页面页脚，让读者一眼看到判据）。 */
export function simplePolicy() {
  return {
    entry: '每个条目由四部分组成：条目名称 / 条目简介 / 条目详情 / 来源·引用·AI 补充',
    authority: '条目详情只写用户侧材料支撑的设定；AI 的扩写、整理与推理一律进「AI 补充」',
    sources: '每个条目都要列出它用到的全部来源，不得只列第一条',
    quotes: '引用是原文片段，读者可据此回查；引用应指向具体来源',
    aiSupplement: 'AI 补充必须标明是扩写（supplement）/ 忠实整理（candidate）/ 推理（note）',
    children: '子条目与父条目同构（简介 / 详情 / 来源 / AI 补充），只嵌套一层',
  }
}

/**
 * 结构性校验。返回 { ok, errors, warnings, stats }。
 * 不抛错：CLI 与工具自行决定是否 fail。
 */
export function validateEntriesDocument(worldbook) {
  const errors = []
  const warnings = []
  const stats = { sections: 0, entries: 0, children: 0, withSummary: 0, sources: 0, quotes: 0, aiSupplement: 0 }

  if (!worldbook || typeof worldbook !== 'object') {
    return { ok: false, errors: ['世界书不是一个对象'], warnings, stats }
  }
  if (!worldbook.title) warnings.push('缺少 title（世界书标题）')
  if (!Array.isArray(worldbook.sections)) {
    errors.push('缺少 sections 数组')
    return { ok: false, errors, warnings, stats }
  }
  if (worldbook.sections.length === 0) warnings.push('世界书没有任何分区')

  worldbook.sections.forEach((section, si) => {
    stats.sections += 1
    const where = `sections[${si}](${section?.name ?? '未命名'})`
    if (!section?.name) errors.push(`${where}：缺少分区名称`)
    if (!ENTRY_CATEGORY_IDS.includes(section?.category)) {
      errors.push(`${where}：category 必须是 ${ENTRY_CATEGORY_IDS.join(' / ')} 之一`)
    }
    if (!Array.isArray(section?.entries)) {
      errors.push(`${where}：缺少 entries 数组`)
      return
    }
    if (section.entries.length === 0) warnings.push(`${where}：没有任何条目`)

    const validateEntry = (entry, at, depth = 0) => {
      stats.entries += 1
      if (depth > 0) stats.children += 1

      // 1. 条目名称
      if (!String(entry?.title ?? '').trim()) errors.push(`${at}：缺少条目名称`)
      if (depth === 0 && !String(entry?.key ?? '').trim()) {
        errors.push(`${at}：缺少 key（跨轮次合并的稳定标识）`)
      }

      // 2. 条目简介
      const hasSummary = String(entry?.summary ?? '').trim() !== ''
      if (hasSummary) stats.withSummary += 1
      else warnings.push(`${at}：缺少条目简介（一句话说清它是什么）`)

      // 3. 条目详情
      // 放宽（条目文档方案 §5 V11）：**父条目允许只有简介**，因为心智模型就是
      // 「简介 + 子条目展开」；旧的「详情必填」会把所有父条目判死。
      const hasDetail = String(entry?.detail ?? '').trim() !== ''
      const children = Array.isArray(entry?.children) ? entry.children : []
      if (!hasDetail) {
        if (hasSummary || children.length > 0) {
          warnings.push(`${at}：没有「条目详情」（只有简介${children.length ? '与子条目' : ''}）`)
        } else {
          errors.push(`${at}：缺少条目详情（设定本身）`)
        }
      }

      // 4. 来源 / 引用 / AI 补充
      const sources = Array.isArray(entry?.sources) ? entry.sources : []
      stats.sources += sources.length
      if (sources.length === 0) {
        errors.push(`${at}：没有任何来源——这条设定的出处是什么？请填「来源」`)
      }
      sources.forEach((s, i) => {
        const sAt = `${at}.sources[${i}]`
        if (!s.title && !s.url && !s.path) errors.push(`${sAt}：来源需要 名称/链接/路径 至少一项`)
        if (!SOURCE_KINDS.includes(s.kind)) errors.push(`${sAt}：kind 必须是 user / ai / unknown`)
      })

      const quotes = Array.isArray(entry?.quotes) ? entry.quotes : []
      stats.quotes += quotes.length
      if (quotes.length === 0) {
        warnings.push(`${at}：没有引用原文（有原文片段时请填「引用」，读者才能回查）`)
      }
      quotes.forEach((q, i) => {
        if (!String(q?.text ?? '').trim()) errors.push(`${at}.quotes[${i}]：引用缺少原文`)
      })

      const ai = Array.isArray(entry?.aiSupplement) ? entry.aiSupplement : []
      stats.aiSupplement += ai.length
      ai.forEach((a, i) => {
        const aAt = `${at}.aiSupplement[${i}]`
        if (!String(a?.text ?? '').trim()) errors.push(`${aAt}：缺少 text`)
        if (!AI_KINDS.includes(a.kind)) errors.push(`${aAt}：kind 必须是 supplement / candidate / note`)
      })

      // 5. 子条目（结构与父条目同构，最多一层）
      children.forEach((c, ci) => {
        if (depth >= 1) {
          errors.push(`${at}.children[${ci}]：子条目不再嵌套（只用两级）`)
          return
        }
        validateEntry(c, `${at}.children[${ci}](${c?.title ?? '未命名'})`, depth + 1)
      })
    }

    section.entries.forEach((entry, ei) => {
      validateEntry(entry, `${where}.entries[${ei}](${entry?.title || entry?.key || '未命名'})`)
    })
  })

  if (stats.entries === 0) warnings.push('世界书没有任何条目')
  return { ok: errors.length === 0, errors, warnings, stats }
}

/**
 * 一步到位：规范化 + 校验。
 * @returns {{worldbook: object, validation: object, warnings: string[]}}
 */
export function buildEntriesWorldbook(doc, { title } = {}) {
  const { worldbook, warnings } = normalizeEntriesDocument(doc, { title })
  const validation = validateEntriesDocument(worldbook)
  return { worldbook, validation, warnings }
}
