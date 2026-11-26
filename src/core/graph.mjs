// 知识图谱（施工 §9.7）：16 条上位关系 + 自由标签。
//
// 三条不许忘的规则：
//   · 对称关系（opposes/aligns/equivalent/similar-to）**只存一条**，查询双向命中，出参带 direction；
//   · 传递关系在 depth:2 时算二层，标 indirect:true，**不落库**；
//   · `mentions` 只能由脚本写（origin='script'），每次重算先删**本组**的 script 边（P0-11）。
import fs from 'node:fs'
import path from 'node:path'
import * as dao from '../store/dao.mjs'
import { withWriteTx } from '../store/tx.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { displayId, assertInside } from './identity.mjs'
import { wbError, CODES } from './envelope.mjs'
import { nowIso } from './fault.mjs'
import { reconcile } from './reconcile.mjs'

export const CORE_RELATIONS = Object.freeze([
  'part-of',
  'kind-of',
  'instance-of',
  'derives-from',
  'depends-on',
  'causes',
  'influences',
  'opposes',
  'aligns',
  'locates',
  'precedes',
  'equivalent',
  'similar-to',
  'used-for',
  'capable-of',
  'mentions',
])

export const SYMMETRIC = Object.freeze(['opposes', 'aligns', 'equivalent', 'similar-to'])
export const TRANSITIVE = Object.freeze(['part-of', 'kind-of', 'derives-from', 'locates', 'precedes', 'equivalent'])

export function assertRelationInput({ core, label = '', reason = '' }) {
  const relation = String(core ?? '').trim()
  if (!CORE_RELATIONS.includes(relation)) {
    throw wbError(CODES.INVALID_RELATION, `未知关系：${relation || '(空)'}`, {
      hint: `合法关系（16 条）：${CORE_RELATIONS.join(' / ')}`,
      data: { legal: CORE_RELATIONS },
    })
  }
  const tag = String(label ?? '').trim()
  if (tag.length > 20) throw wbError(CODES.INVALID_RELATION, `label 最多 20 字，收到 ${tag.length} 字。`, { hint: '领域词写短一点：信仰 / 结盟 / 父级。' })
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_RELATION, '建边必须写 reason（为什么它们有关系）。')
  return { core: relation, label: tag }
}

export function linkRelation(context, { source, target, relation = {}, reason } = {}) {
  const db = context.db
  reconcile(context, { level: 'write' })
  const from = resolveOrThrow(context, source ?? {})
  const to = resolveOrThrow(context, target ?? {})
  if (from.group_id !== to.group_id) {
    throw wbError(CODES.CROSS_GROUP_RELATION, `不能跨组建边：${from.group_id} → ${to.group_id}`, {
      hint: '关系是组内图（D-24）：同一批语料才建边。',
      data: { sourceGroup: from.group_id, targetGroup: to.group_id },
    })
  }
  if (from.group_id !== context.groupId) {
    throw wbError(CODES.GROUP_FORBIDDEN, '端点不在本会话绑定的组里。', { data: { bound: context.groupId, target: from.group_id } })
  }
  if (from.sid === to.sid) throw wbError(CODES.INVALID_RELATION, '不能自己连自己。', { hint: '换一个目标条目。' })

  const { core, label } = assertRelationInput({ core: relation.core ?? relation, label: relation.label, reason })
  if (core === 'mentions') throw wbError(CODES.INVALID_RELATION, 'mentions 由脚本重算，不能手写。', { hint: '它在每次重算时自动生成（只清本组）。' })

  const [a, b] = SYMMETRIC.includes(core) && from.sid > to.sid ? [to, from] : [from, to]
  withWriteTx(db, () => {
    dao.insertRelation(db, { group_id: context.groupId, source_sid: a.sid, target_sid: b.sid, core, label, reason, origin: 'agent', confidence: 1.0, created_at: nowIso() })
  })
  return { source: displayId(a), target: displayId(b), core, label, symmetric: SYMMETRIC.includes(core) }
}

export function unlinkRelation(context, { source, target, relation = {} } = {}) {
  const db = context.db
  const from = resolveOrThrow(context, source ?? {})
  const to = resolveOrThrow(context, target ?? {})
  const { core, label } = assertRelationInput({ core: relation.core ?? relation, label: relation.label, reason: relation.reason ?? '删除关系' })
  const pairs = SYMMETRIC.includes(core) ? [[from.sid, to.sid], [to.sid, from.sid]] : [[from.sid, to.sid]]
  let removed = 0
  withWriteTx(db, () => {
    for (const [a, b] of pairs) {
      if (dao.deleteRelation(db, { sourceSid: a, targetSid: b, core, label })) removed += 1
    }
  })
  if (removed === 0) {
    /**
     * 一次都没删掉时**必须说明原因**（2026-11-27）：最常见的是 label 不同
     * （关系存在、但带了自己的标签），旧实现只回 removed:0，用户以为"解除没生效"。
     */
    const existing = dao
      .listRelations(db, { groupId: context.groupId, sid: from.sid, limit: 200 })
      .filter(
        (row) =>
          row.core === core &&
          ((row.source_sid === from.sid && row.target_sid === to.sid) || (row.source_sid === to.sid && row.target_sid === from.sid)),
      )
    if (existing.length > 0) {
      return {
        removed: 0,
        hint: `这条关系存在，但 label 不同（现有：${existing.map((row) => row.label || '(无)').join('、')}）。带上 label 再删。`,
        existing: existing.map((row) => ({ core: row.core, label: row.label ?? null })),
      }
    }
    return { removed: 0, hint: '这条关系本来就不存在（可能已删过，或两点之间没有这条边）。' }
  }
  return { removed }
}

function edgeOut(row, visitedSid, { direct = true } = {}) {
  const direction = row.target_sid === visitedSid ? 'in' : 'out'
  return {
    source: row.source_sid,
    target: row.target_sid,
    core: row.core,
    label: row.label,
    reason: row.reason,
    origin: row.origin,
    direction: SYMMETRIC.includes(row.core) ? (direction === 'in' ? 'both' : 'both') : direction,
    ...(direct ? {} : { indirect: true }),
  }
}

/** 图查询：只回 ID / 名 / 分类 / 摘要，**物理上没有行号**（走 v_graph_nodes）。 */
export function queryGraph(context, { sid = null, name = null, category = null, subPath = null, depth = 1, core = null, includeMention = false, limit = 50 } = {}) {
  const db = context.db
  reconcile(context, { level: 'read' })
  const row = resolveOrThrow(context, { sid, name, category, subPath })
  const maxDepth = Math.max(1, Math.min(2, Number(depth) || 1))
  const nodes = new Map()
  const edges = []
  const remember = (entry) => {
    if (!nodes.has(entry.sid)) nodes.set(entry.sid, { sid: entry.sid, displayId: displayId(entry), name: entry.name, category: entry.category_id, brief: entry.brief ?? '' })
  }
  remember(row)

  let frontier = [row.sid]
  const visited = new Set(frontier)
  for (let level = 1; level <= maxDepth; level += 1) {
    const next = []
    for (const sourceSid of frontier) {
      const rows = dao.listRelations(db, { groupId: context.groupId, sid: sourceSid, core, includeMention, limit })
      for (const rel of rows) {
        const otherSid = rel.source_sid === sourceSid ? rel.target_sid : rel.source_sid
        const other = dao.getEntryBySid(db, otherSid)
        if (!other || other.deleted_at) continue
        remember(other)
        if (level === 1 || !edges.some((e) => e.source === rel.source_sid && e.target === rel.target_sid && e.core === rel.core && e.label === rel.label)) {
          edges.push(edgeOut(rel, sourceSid, { direct: level === 1 }))
        }
        if (level === maxDepth && TRANSITIVE.includes(rel.core) && !visited.has(otherSid)) next.push(otherSid)
        if (level < maxDepth && !visited.has(otherSid)) next.push(otherSid)
      }
    }
    for (const sid2 of next) visited.add(sid2)
    frontier = next
    if (frontier.length === 0) break
  }

  return {
    root: { sid: row.sid, displayId: displayId(row), name: row.name },
    nodes: [...nodes.values()],
    edges: edges.slice(0, limit * 2),
    truncated: edges.length > limit * 2,
    depth: maxDepth,
  }
}

export function graphStats(context) {
  const db = context.db
  if (!db) return { nodes: 0, edges: 0, byCore: {} }
  const byCore = {}
  for (const core of CORE_RELATIONS) byCore[core] = dao.countRelations(db, { groupId: context.groupId, core })
  return { nodes: dao.countEntries(db, { groupId: context.groupId }), edges: dao.countRelations(db, { groupId: context.groupId }), byCore }
}

/**
 * 提及边重算：**只删本组的 script 边**（P0-11 验收 43）。
 * 判定：A 的正文里出现了 B 的条目名（≥2 字，且不是 A 自己）。
 */
export function recomputeMentions(context) {
  const db = context.db
  const groupId = context.groupId
  const rows = dao.listEntries(db, { groupId })
  const tops = rows.filter((row) => row.parent_sid === null && row.file)
  const texts = new Map()
  for (const row of tops) {
    try {
      texts.set(row.sid, fs.readFileSync(assertInside(context.paths.docs, row.file), 'utf8'))
    } catch {
      texts.set(row.sid, '')
    }
  }
  let inserted = 0
  withWriteTx(db, () => {
    const removed = dao.deleteScriptMentions(db, groupId)
    for (const source of tops) {
      const text = texts.get(source.sid) ?? ''
      if (!text) continue
      for (const target of tops) {
        if (target.sid === source.sid) continue
        if (String(target.name ?? '').length < 2) continue
        if (!text.includes(target.name)) continue
        dao.insertRelation(db, {
          group_id: groupId,
          source_sid: source.sid,
          target_sid: target.sid,
          core: 'mentions',
          label: '',
          reason: `正文里出现了「${target.name}」`,
          origin: 'script',
          confidence: 1.0,
          created_at: nowIso(),
        })
        inserted += 1
      }
    }
    return { removed, inserted }
  })
  return { inserted, entries: tops.length }
}

/** 导出图谱 HTML（自包含，只回路径）。 */
export function renderGraphHtml(context, { outFile } = {}) {
  const db = context.db
  if (!db) throw wbError(CODES.NOT_FOUND, '还没有索引，无法导出图谱。')
  const nodes = dao.listEntries(db, { groupId: context.groupId }).filter((row) => row.parent_sid === null)
  const edges = dao.listRelations(db, { groupId: context.groupId, includeMention: true, limit: 5000 })
  const escape = (text) => String(text ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
  const rows = edges
    .map((edge) => {
      const from = nodes.find((row) => row.sid === edge.source_sid)
      const to = nodes.find((row) => row.sid === edge.target_sid)
      return `<tr><td>${escape(from?.name ?? edge.source_sid)}</td><td><code>${escape(edge.core)}</code>${edge.label ? ` · ${escape(edge.label)}` : ''}</td><td>${escape(to?.name ?? edge.target_sid)}</td><td>${escape(edge.reason)}</td></tr>`
    })
    .join('\n')
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>知识图谱</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.6;color:#1b1b1b}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #e5e5e5;padding:.4rem .6rem;text-align:left;font-size:14px}code{background:#f4f4f4;padding:.1rem .3rem;border-radius:4px}h1{font-size:20px}</style>
</head><body><h1>知识图谱 · ${nodes.length} 个条目 / ${edges.length} 条关系</h1>
<table><thead><tr><th>起点</th><th>关系</th><th>终点</th><th>依据</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>`
  if (outFile) {
    fs.mkdirSync(path.dirname(outFile), { recursive: true })
    fs.writeFileSync(outFile, html, 'utf8')
    return { path: outFile, bytes: fs.statSync(outFile).size, nodes: nodes.length, edges: edges.length }
  }
  return { html, nodes: nodes.length, edges: edges.length }
}
