// 知识图谱（施工 §9.7）：16 条上位关系 + 自由标签。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-graph

import fs from 'node:fs'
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

/**
 * **可以手写**的关系（P2-6）。
 *
 * `CORE_RELATIONS` 仍是 16 条 —— `assertRelationInput` 的报错文案与 `data.legal`
 * 都指着它，删掉 `mentions` 会让"合法关系（16 条）"这句话变成谎话。
 * 但 `mentions` 是脚本产物（origin='script'，每次重算被整组清空重建），
 * 把它和手写关系摆在同一张统计表里会让人以为"这条边归我管"。
 * 所以"遍历/统计手写关系"一律用这张表，`mentions` 单独汇报。
 */
export const MANUAL_CORES = Object.freeze(CORE_RELATIONS.filter((core) => core !== 'mentions'))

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

  /**
   * 反向边 = 环（P1-22a）。
   *
   * 不查这一步，`A part-of B` 之后还能再写 `B part-of A`，图上就是一对互相指认的节点：
   * 没有额外的信息量，却让"多跳查询"在两个节点之间来回震荡（depth:2 反复命中自己）。
   * 查询时再兜已经晚了 —— 脏边已经落库。所以在**写之前**就拒。
   *
   * 对称关系不查：`opposes/aligns/equivalent/similar-to` 只存一条、查询双向命中，
   * 它的"反向"本来就是同一条边（见 SYMMETRIC 的归一化）。
   */
  if (!SYMMETRIC.includes(core)) {
    const existing = dao
      .listRelations(db, { groupId: context.groupId, sid: from.sid, core, limit: 50 })
      .find((row) => row.source_sid === to.sid && row.target_sid === from.sid)
    if (existing) {
      throw wbError(CODES.INVALID_RELATION, `会形成环：${displayId(to)} --${core}--> ${displayId(from)} 已经存在。`, {
        hint: '环形关系没有信息量：要么删掉反向那条（unlink），要么把这条换成另一个 core。',
        data: {
          existing: {
            source: displayId(to),
            target: displayId(from),
            core,
            label: existing.label ?? '',
            reason: existing.reason ?? '',
          },
        },
      })
    }
  }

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
  // 一条 GROUP BY 代替 16 次 countRelations（P2-7）：图大时这是同一份数据扫 16 遍 vs 扫 1 遍
  const counts = dao.countRelationsByCore(db, { groupId: context.groupId })
  const byCore = {}
  for (const core of MANUAL_CORES) byCore[core] = Number(counts[core] ?? 0)
  // mentions 照旧有这个键（调用方/面板按固定键取值），只是它不进 MANUAL_CORES 的循环
  byCore.mentions = Number(counts.mentions ?? 0)
  return { nodes: dao.countEntries(db, { groupId: context.groupId }), edges: dao.countRelations(db, { groupId: context.groupId }), byCore }
}

/**
 * 提及边的**只读计划**：不写库，只回答"现在按盘上正文应该有哪些 mentions 边"。
 *
 * 抽出来的理由有两个，缺一个都会出问题：
 *   1. `wb_validate` 要做"库里 mentions 条数 vs 现算条数"的体检（P1-24），
 *      但它**不能**顺手重算落库（只读校验不该改库），只能读同一份判定；
 *   2. 两处各写一遍匹配逻辑一定会漂移 —— 那是"校验说没问题、重算却变样"的经典来源。
 *
 * 判定（P1-23）：
 *   · 先 `reconcile`：把"盘上改过、索引还没跟上"的漂移收掉，
 *     别拿库里过期的 name 去配盘上的新正文。`level` 默认 `'read'`（只记漂移、不写库），
 *     因为校验侧不该改库；**真正重算的那条路传 `'write'`** —— 只有 write 级才会把
 *     改名后的 name 写回索引，read 级只是知道"有漂移"而已；
 *   · **最长匹配优先**：目标名按长度降序试，命中后把那段文字替换成占位符"吃掉"，
 *     否则 `乙二纪事` 被算作命中之后，`乙二` 会在同一处再命中一次（一条正文两条噪声边）；
 *   · 单字名跳过（性能与噪声：一个字的名字几乎必然在正文里出现），跳过几个要在回执里说清楚。
 */
export function planMentions(context, { level = 'read' } = {}) {
  const db = context.db
  const groupId = context.groupId
  reconcile(context, { level })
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
  // 长度降序：长名先吃，短名后吃；同长度保持 listEntries 的顺序（sort 稳定），结果可复现
  const targets = tops
    .filter((row) => String(row.name ?? '').length >= 2)
    .sort((a, b) => String(b.name ?? '').length - String(a.name ?? '').length)
  const skippedShortNames = tops.length - targets.length
  const edges = []
  for (const source of tops) {
    let text = texts.get(source.sid) ?? ''
    if (!text) continue
    for (const target of targets) {
      if (target.sid === source.sid) continue
      const name = String(target.name ?? '')
      if (!text.includes(name)) continue
      edges.push({ source_sid: source.sid, target_sid: target.sid, name })
      // 吃掉已命中的文字：用正文里不可能出现的 NUL 占位，避免短名在同一处重复命中
      text = text.split(name).join('\u0000')
    }
  }
  return { entries: tops.length, edges, skippedShortNames }
}

/**
 * 提及边重算：**只删本组的 script 边**（P0-11 验收 43）。
 * 判定：A 的正文里出现了 B 的条目名（≥2 字，且不是 A 自己），最长匹配优先。
 */
export function recomputeMentions(context) {
  const db = context.db
  const groupId = context.groupId
  // 先算后写：计划阶段要读盘（事务里不许碰 fs，施工 §6.6）；
  // level:'write' 是这条路必须的 —— 改名/改稿后的 name 要先落回索引，否则会拿旧名去配新正文
  const plan = planMentions(context, { level: 'write' })
  const { removed } = withWriteTx(db, () => {
    const deleted = dao.deleteScriptMentions(db, groupId)
    for (const edge of plan.edges) {
      dao.insertRelation(db, {
        group_id: groupId,
        source_sid: edge.source_sid,
        target_sid: edge.target_sid,
        core: 'mentions',
        label: '',
        reason: `正文里出现了「${edge.name}」`,
        origin: 'script',
        confidence: 1.0,
        created_at: nowIso(),
      })
    }
    return { removed: deleted }
  })
  return { inserted: plan.edges.length, entries: plan.entries, skippedShortNames: plan.skippedShortNames, removed }
}

/**
 * 导出图谱 HTML（自包含）。
 *
 * 只回 `{ html, nodes, edges, truncated }` —— **这里不写盘**（P2-5）。
 * 原来那个 `outFile` 分支没有任何调用方传过，却绕过了 `assertOutDir`（成品目录白名单）
 * 与原子写（`atomicWriteFile`）：留着它就是一条"绕过门禁直接落盘"的后门。
 * 落盘由 `exportGraphHtml` 统一负责。
 *
 * 三个"更可信"的口径：
 *   · **来源列**：`origin` 原样给出（agent 手写 / script 机器猜 / user），
 *     script 边整行浅灰 —— 机器猜出来的提及边不该和手写关系长得一样（P2-8）；
 *   · **名字查不到就说查不到**：显示「（未收录条目）」，不再把裸 sid 摆进给人看的表；
 *   · **索引走 Map**：5000 条边 × N 个节点，线性 find 是 O(边×节点)。
 */
export function renderGraphHtml(context) {
  const db = context.db
  if (!db) throw wbError(CODES.NOT_FOUND, '还没有索引，无法导出图谱。')
  const all = dao.listEntries(db, { groupId: context.groupId })
  // "N 个条目"数的是**顶层条目**（与面板/侧栏口径一致）；子条目跟着父条目算
  const nodes = all.filter((row) => row.parent_sid === null)
  /**
   * 名字索引取**全部条目**（含子条目）：边可以连到子条目，若索引只放顶层，
   * 所有"父 → 子"的边都会退化成「（未收录条目）」——那不是"查不到"，是我们自己没建索引。
   */
  const nameOf = new Map(all.map((row) => [row.sid, row.name]))
  const EDGE_LIMIT = 5000
  // 多取一条：能判断"是刚好 5000 还是被截断了"，SQL 侧不用再写一条 COUNT
  const fetched = dao.listRelations(db, { groupId: context.groupId, includeMention: true, limit: EDGE_LIMIT + 1 })
  const truncated = fetched.length > EDGE_LIMIT
  const edges = truncated ? fetched.slice(0, EDGE_LIMIT) : fetched
  const escape = (text) => String(text ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
  const nameFor = (sid) => {
    const name = nameOf.get(sid)
    return name === undefined || name === null || name === '' ? '（未收录条目）' : name
  }
  const rows = edges
    .map((edge) => {
      const scripted = edge.origin === 'script'
      return `<tr${scripted ? ' class="scripted"' : ''}><td>${escape(nameFor(edge.source_sid))}</td><td><code>${escape(edge.core)}</code>${edge.label ? ` · ${escape(edge.label)}` : ''}</td><td>${escape(nameFor(edge.target_sid))}</td><td>${escape(edge.origin ?? 'agent')}</td><td>${escape(edge.reason)}</td></tr>`
    })
    .join('\n')
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>知识图谱</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem;line-height:1.6;color:#1b1b1b}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #e5e5e5;padding:.4rem .6rem;text-align:left;font-size:14px}code{background:#f4f4f4;padding:.1rem .3rem;border-radius:4px}h1{font-size:20px}tr.scripted td{color:#9aa0a6}</style>
</head><body><h1>知识图谱 · ${nodes.length} 个条目 / ${edges.length} 条关系${truncated ? '（已截断）' : ''}</h1>
<p>来源列：agent = 对话里手写的关系；script = 脚本重算的提及边（浅灰）；user = 用户直接指定。${truncated ? `超过 ${EDGE_LIMIT} 条，只导出前 ${EDGE_LIMIT} 条。` : ''}</p>
<table><thead><tr><th>起点</th><th>关系</th><th>终点</th><th>来源</th><th>依据</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>`
  return { html, nodes: nodes.length, edges: edges.length, truncated }
}
