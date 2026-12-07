// 条目文档 → worldbook.json（条目文档方案 §6 / §13 / §14）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-docs-to-worldbook
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import { CATEGORIES, CATEGORY_IDS, SEPARATOR, categoryById } from './shortdoc.mjs'

const ALIAS_FILE = '别名.json'

function shortdocPolicy() {
  return {
    entry: '每条设定在「设定/」里是一个独立文件，文件名即分类：{大分类}｜{子分类}｜{条目名}.txt',
    authority:
      '「详情」以用户原文为骨架、由 AI 整理润色；「用户原文」必须是用户侧来源（脚本按来源清单的 role 强制校验），AI 引入的新内容只能进「AI 补充」',
    sources: '定位符写到「哪个文件的哪一段」，可人工核对；匹配不到已确认来源即报错，不许凭空引用',
    quotes: '「用户原文」里紧跟定位符的 `>` 行是原文片段，读者可据此回查',
    aiSupplement: '「AI 补充」按 整理（candidate）/ 扩写（supplement）/ 推理（note）标明口径',
    fusion: '同名条目由脚本机械合并来源并按完善度定主体；语义融合由 agent 在阶段②完成',
  }
}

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

function completeness(doc) {
  const detail = (doc.detail ?? '').length
  const children = (doc.children ?? []).length
  const sources = (doc.sources ?? []).length
  const quotes = (doc.quotes ?? []).length
  return detail + children * 120 + sources * 60 + quotes * 30
}

function uniqBy(list, keyOf) {
  const seen = new Set()
  const out = []
  for (const item of list) {
    const id = keyOf(item)
    if (seen.has(id)) continue
    seen.add(id)
    out.push(item)
  }
  return out
}

const uniqSources = (list) => uniqBy(list, (s) => `${s.path ?? ''}|${s.url ?? ''}|${s.title ?? ''}`)
const uniqQuotes = (list) => uniqBy(list, (q) => `${q.source ?? ''}|${q.text ?? ''}`)
const uniqAi = (list) => uniqBy(list, (a) => `${a.kind ?? ''}|${a.text ?? ''}|${a.quote ?? ''}`)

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

  const omissionText = sorted.map((d) => String(d.omission ?? '').trim()).filter(Boolean).join(' | ')
  if (omissionText) entry.omission = omissionText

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

export function buildWorldbookFromDocs({ docs, scan = null } = {}, { title = '世界观设定书', aliases = {}, mentionIndex = null } = {}) {
  const warnings = []
  const aliasOf = (key) => aliases[key] ?? key

  const byKey = new Map()
  for (const d of docs) {
    const canonical = aliasOf(d.key)
    if (canonical !== d.key) {
      warnings.push(`「${d.key}」按别名表并入「${canonical}」（${d.fileName}）。`)
    }
    if (!byKey.has(canonical)) byKey.set(canonical, { key: canonical, list: [] })
    byKey.get(canonical).list.push(d)
  }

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

