/**
 * 条目文档 → worldbook.json（条目文档方案 §6 / §13 / §14）。
 *
 * 这一层是**零 token 的机械兜底 + 派生**，不做语义融合：
 *   · 同名多篇 → 脚本**检出**并按完善度选主体，其余并列（真正的融合由 agent 在阶段②写）
 *   · 别名表 `别名.json` → 异名同一**只读表，不猜**
 *   · 全库提词 → 某条目名在其他条目文档正文里被提到，原样收进来
 *   · 来源去重、跨文件 key 冲突消解
 *
 * 产出直接喂给 `src/render/html.mjs`（与四段式共用同一份渲染器与同一个模板）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { CATEGORIES, CATEGORY_IDS, SEPARATOR, categoryById } from './shortdoc.mjs'

/** 别名表文件名（放在工作室里，可手写也可由 agent 顺便产出）。 */
export const ALIAS_FILE = '别名.json'

/** 条目文档派生出的世界书的权威性规则（写进页面页脚）。 */
export function shortdocPolicy() {
  return {
    entry: '每条设定在「设定条目/」里是一个独立文件，文件名即分类：{大分类}｜{子分类}｜{条目名}.txt',
    authority:
      '「详情」以用户原文为骨架、由 AI 整理润色；「用户原文」必须是用户侧来源（脚本按来源清单的 role 强制校验），AI 引入的新内容只能进「AI 补充」',
    sources: '定位符写到「哪个文件的哪一段」，可人工核对；匹配不到已确认来源即报错，不许凭空引用',
    quotes: '「用户原文」里紧跟定位符的 `>` 行是原文片段，读者可据此回查',
    aiSupplement: '「AI 补充」按 整理（candidate）/ 扩写（supplement）/ 推理（note）标明口径',
    fusion: '同名条目由脚本机械合并来源并按完善度定主体；语义融合由 agent 在阶段②完成',
  }
}

/** 读别名表：`{ "北境雪山": "霜牙山脉" }`。读不到就返回空表（不猜）。 */
export function loadAliases(studioDir) {
  const file = path.join(studioDir, ALIAS_FILE)
  if (!fs.existsSync(file)) return { file, aliases: {}, exists: false }
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { file, aliases: {}, exists: true }
    const aliases = {}
    for (const [from, to] of Object.entries(parsed)) {
      if (typeof from === 'string' && typeof to === 'string' && from.trim() && to.trim()) aliases[from.trim()] = to.trim()
    }
    return { file, aliases, exists: true }
  } catch {
    return { file, aliases: {}, exists: true, broken: true }
  }
}

/** 完善度打分：详情字数 / 子条目数 / 来源数（§14 的「按完善度定主体」）。 */
export function completeness(doc) {
  const detail = (doc.detail ?? '').length
  const children = (doc.children ?? []).length
  const sources = (doc.sources ?? []).length
  const quotes = (doc.quotes ?? []).length
  return detail + children * 120 + sources * 60 + quotes * 30
}

function uniqSources(list) {
  const seen = new Map()
  for (const s of list) {
    const id = `${s.path ?? ''}|${s.url ?? ''}|${s.title ?? ''}`
    if (!seen.has(id)) seen.set(id, s)
  }
  return [...seen.values()]
}

function uniqQuotes(list) {
  const seen = new Set()
  const out = []
  for (const q of list) {
    const id = `${q.source ?? ''}|${q.text ?? ''}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push(q)
  }
  return out
}

function uniqAi(list) {
  const seen = new Set()
  const out = []
  for (const a of list) {
    const id = `${a.kind ?? ''}|${a.text ?? ''}|${a.quote ?? ''}`
    if (seen.has(id)) continue
    seen.add(id)
    out.push(a)
  }
  return out
}

/**
 * 全库提词：某条目名在其他条目文档的正文里被提到 → 收集那些片段（零 token）。
 * @returns {Map<string, Array<{file: string, snippet: string}>>}
 */
export function buildMentionIndex(docs) {
  const index = new Map()
  const haystack = docs.map((d) => ({
    file: d.fileName,
    text: [d.summary, d.detail, ...(d.children ?? []).flatMap((c) => [c.summary, c.detail])]
      .filter(Boolean)
      .join('\n'),
  }))
  for (const d of docs) {
    const needle = d.key
    if (!needle || needle.length < 2) continue
    const hits = []
    for (const h of haystack) {
      if (h.file === d.fileName) continue
      let at = h.text.indexOf(needle)
      while (at !== -1 && hits.length < 6) {
        const from = Math.max(0, at - 30)
        const to = Math.min(h.text.length, at + needle.length + 40)
        hits.push({ file: h.file, snippet: `${from > 0 ? '…' : ''}${h.text.slice(from, to).replace(/\s+/g, ' ')}${to < h.text.length ? '…' : ''}` })
        at = h.text.indexOf(needle, at + needle.length)
      }
    }
    if (hits.length > 0) index.set(d.key, hits)
  }
  return index
}

/**
 * 把若干（同名或已别名的）条目文档合成一条 worldbook 条目。
 * 主体 = 完善度最高的一版；其余版本的材料**并列附上**，绝不静默丢弃。
 */
function fuseDocs(list, { mentions = [] } = {}) {
  const sorted = [...list].sort((a, b) => completeness(b) - completeness(a))
  const primary = sorted[0]
  const others = sorted.slice(1)

  const childrenByTitle = new Map()
  for (const d of sorted) {
    for (const c of d.children ?? []) {
      if (!childrenByTitle.has(c.title)) childrenByTitle.set(c.title, c)
      else if (completeness({ detail: c.detail, children: [], sources: c.sources }) > completeness({ detail: childrenByTitle.get(c.title).detail, children: [], sources: childrenByTitle.get(c.title).sources })) {
        childrenByTitle.set(c.title, c)
      }
    }
  }

  const entry = {
    key: primary.key,
    title: primary.title,
    summary: primary.summary || others.map((o) => o.summary).find(Boolean) || '',
    detail: primary.detail,
    sources: uniqSources(sorted.flatMap((d) => d.sources ?? [])),
    quotes: uniqQuotes(sorted.flatMap((d) => d.quotes ?? [])),
    aiSupplement: uniqAi(sorted.flatMap((d) => d.aiSupplement ?? [])),
    children: [...childrenByTitle.values()],
  }

  if (others.length > 0) {
    entry.fusion = {
      versions: sorted.length,
      files: sorted.map((d) => d.fileName),
      primaryFile: primary.fileName,
      others: others.map((d) => ({ file: d.fileName, categoryName: d.categoryName, detail: d.detail, summary: d.summary })),
    }
  }
  if (mentions.length > 0) entry.mentions = mentions
  return entry
}

/**
 * 条目文档集合 → worldbook（render/html.mjs 直接可渲染）。
 *
 * @param {{docs: object[], scan?: object}} args
 * @param {{title?: string, aliases?: Record<string,string>, mentionIndex?: Map<string, any[]>}} opts
 */
export function buildWorldbookFromDocs({ docs, scan = null } = {}, { title = '世界观设定书', aliases = {}, mentionIndex = null } = {}) {
  const warnings = []
  const aliasOf = (key) => aliases[key] ?? key

  // 1. 按别名归并 → 再按条目名分组。
  //
  // **先按名字归拢，再定分类**：同名两篇可能落在不同大类里（`世界地理｜霜牙山脉.txt`
  // 与 `历史与事件｜霜牙山脉.txt`），§13/§14 要求它们合成一条，
  // 分类取主体那一版的（跨大类时 scan_docs 已经给过告警）。
  const byKey = new Map()
  for (const d of docs) {
    const canonical = aliasOf(d.key)
    if (canonical !== d.key) {
      warnings.push(`「${d.key}」按别名表并入「${canonical}」（${d.fileName}）。`)
    }
    if (!byKey.has(canonical)) byKey.set(canonical, { key: canonical, list: [] })
    byKey.get(canonical).list.push(d)
  }

  // 2. 每个 key 定主体 → 落到「大类 + 子分类路径」的格子里
  const byCategory = new Map()
  const fused = []
  for (const [key, { list }] of byKey) {
    const sorted = [...list].sort((a, b) => completeness(b) - completeness(a))
    const primary = sorted[0]
    const cat = categoryById(primary.categoryId) ?? CATEGORIES[CATEGORIES.length - 1]
    const sectionName = primary.subPath.length > 0 ? primary.subPath.join(SEPARATOR) : cat.name
    const entry = fuseDocs(sorted, { mentions: mentionIndex?.get(key) ?? [] })
    entry.key = key
    if (list.length > 1) {
      warnings.push(
        `条目「${key}」有 ${list.length} 篇同名条目文档，已机械合并（主体：${primary.fileName}）。语义融合请让 agent 在阶段②完成。`,
      )
    }
    fused.push({ cat, sectionName, entry })
  }

  // 3. 按 CATEGORIES 的固定顺序铺开
  const sections = []
  for (const cat of CATEGORIES) {
    const mine = fused.filter((f) => f.cat.id === cat.id)
    if (mine.length === 0) continue
    const names = []
    for (const f of mine) if (!names.includes(f.sectionName)) names.push(f.sectionName)
    for (const sectionName of names) {
      sections.push({
        name: sectionName,
        category: cat.id,
        entries: mine.filter((f) => f.sectionName === sectionName).map((f) => f.entry),
      })
    }
  }

  // 3. 世界书级来源汇总
  const seen = new Map()
  for (const sec of sections) {
    for (const e of sec.entries) {
      for (const s of e.sources ?? []) {
        const id = s.path || s.url || s.title
        if (!id || seen.has(id)) continue
        seen.set(id, { id, title: s.title, path: s.path || undefined, url: s.url || undefined, kind: s.kind })
      }
    }
  }

  const worldbook = {
    title,
    generatedAt: new Date().toISOString(),
    policy: shortdocPolicy(),
    sources: [...seen.values()],
    sections,
  }

  const stats = {
    sections: sections.length,
    entries: sections.reduce((n, s) => n + s.entries.length, 0),
    children: sections.reduce((n, s) => n + s.entries.reduce((m, e) => m + (e.children?.length ?? 0), 0), 0),
    sources: worldbook.sources.length,
    quotes: sections.reduce((n, s) => n + s.entries.reduce((m, e) => m + (e.quotes?.length ?? 0), 0), 0),
    byCategory: Object.fromEntries(CATEGORY_IDS.map((id) => [id, sections.filter((s) => s.category === id).reduce((n, s) => n + s.entries.length, 0)])),
  }

  return { worldbook, warnings, stats }
}

/**
 * 写一份条目文档样例（给 agent / 用户当模板抄）。
 * 内容是**格式示范**，不是任何真实设定。
 */
export function shortdocSample() {
  return [
    `# 天使`,
    ``,
    `简介：以光为介质、以羽翼与光环为显形特征的血统。`,
    ``,
    `详情：天使的显形不完全由意志控制，情绪状态会直接改变显形程度。`,
    ``,
    `用户原文：`,
    `大肥鱼仓库/投递/天使.txt`,
    `> 天使族的羽翼在情绪激动时才会完全展开。`,
    ``,
    `AI 补充：`,
    `整理：把用户散落的描述统一成「显形程度随情绪变化」，未引入新机制。`,
    ``,
    `## 生理结构`,
    ``,
    `简介：身体构造与生殖周期。`,
    ``,
    `详情：排卵周期与情绪状态耦合，因此周期长度因人而异。`,
    ``,
    `用户原文：`,
    `大肥鱼仓库/投递/天使-附件.txt #435-582`,
    ``,
  ].join('\n')
}

/** 条目文档样例的合法文件名。 */
export function shortdocSampleName() {
  return `世界观${SEPARATOR}种族${SEPARATOR}天使.txt`
}
