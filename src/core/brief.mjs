// 按需提炼的**极简知识图谱注入**（`wb_brief`）—— 2026-11-27 用户点名要的那件事。
//
// 背景（来自那份分享链接的分析）：把整本设定灌进上下文既贵又降智；纯"关系 + UID"又不给简介，
// 模型会张冠李戴、不知道该不该查库。可行形态是**三段式**：
//
//   [UID] 名称｜一句话简介          ← 语义锚点（知道这是谁、什么状态）
//   A --[关系]--> B                ← 关系（只保留两端都在本次范围内的边）
//   需要细节 → agent 拿 UID 去 wb_read  ← 按需拉取，不常驻
//
// 并且必须**按预算裁剪**：先砍关系，再砍简介，最后砍节点 —— 保证注入块永远塞得进剩余上下文。
import * as dao from '../store/dao.mjs'
import { estimateTokens } from '../estimate.mjs'
import { wbError, CODES } from './envelope.mjs'
import { displayId } from './identity.mjs'
import { searchEntries } from './search.mjs'

const DEFAULT_BUDGET = 800
const MAX_NODES = 40

/** 从条目行里取"一句话简介"：优先 brief 字段，其次 简介：行，最后正文首句。 */
function briefOf(row) {
  const fromField = String(row.brief ?? '').trim()
  if (fromField) return clip(fromField, 60)
  const text = String(row.body ?? row.markdown ?? '')
  const line = text
    .split('\n')
    .map((item) => item.trim())
    .find((item) => item.startsWith('简介：'))
  if (line) return clip(line.replace(/^简介：/, ''), 60)
  return clip(text.replace(/^#.*\n?/, '').trim(), 60)
}

function clip(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

/**
 * @param {object} context
 * @param {{scene?:string, names?:string[], sids?:string[], budgetTokens?:number, withRelations?:boolean, limit?:number}} args
 */
export function buildBrief(context, args = {}) {
  const db = context.db
  if (!db) throw wbError(CODES.INTERNAL_ERROR, '极简注入需要库：请以读写模式打开工作区。')
  const groupId = context.groupId
  const budget = Math.max(20, Math.min(8000, Number(args.budgetTokens) || DEFAULT_BUDGET))
  const limit = Math.max(1, Math.min(MAX_NODES, Number(args.limit) || 24))
  const withRelations = args.withRelations !== false

  /* ① 选节点：sids > names > scene 关键词检索 */
  const picked = []
  const seen = new Set()
  const add = (row, why) => {
    if (!row || seen.has(row.sid)) return
    seen.add(row.sid)
    picked.push({ row, why })
  }

  for (const sid of Array.isArray(args.sids) ? args.sids : []) {
    const row = dao.getEntryBySidInGroup(db, String(sid), groupId)
    if (row && !row.deleted_at) add(row, 'sid')
  }
  for (const name of Array.isArray(args.names) ? args.names : []) {
    const rows = dao.listEntries(db, { groupId })
    const hit = rows.find((row) => row.name === String(name).trim() || displayId(row) === String(name).trim())
    if (hit) add(hit, 'name')
  }
  if (picked.length === 0 && args.scene) {
    /**
     * 场景是一句话（"李四求药救师傅"）：中文没有空格，**整串搜不到、按空格拆也拆不开**。
     * 所以用**二元组（bigram）重合度**打分：把场景切成相邻两字，看每个条目的
     * 「名称 + 一句话简介」里命中了几个 —— 这是无分词器条件下最稳的相关性估计。
     */
    const scene = String(args.scene).trim()
    const bigrams = new Set()
    for (let index = 0; index + 2 <= scene.length; index += 1) {
      const gram = scene.slice(index, index + 2)
      if (!/[\s,，。;；、/|]/.test(gram)) bigrams.add(gram)
    }
    const terms = scene
      .split(/[\s,，。;；、/|]+/)
      .map((term) => term.trim())
      .filter((term) => term.length >= 2)
    const rows = dao.listEntries(db, { groupId })
    const scored = rows
      .map((row) => {
        const hay = `${row.name} ${row.brief ?? ''}`.toLowerCase()
        let hits = terms.filter((term) => hay.includes(term.toLowerCase())).length * 2
        for (const gram of bigrams) if (hay.includes(gram.toLowerCase())) hits += 1
        // 名称里出现场景的完整片段，权重更高（"李四求药" 里直接含 "李四"）
        if (row.name && scene.includes(row.name)) hits += 4
        return { row, hits }
      })
      .filter((item) => item.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, limit)
    for (const item of scored) add(item.row, 'scene')
  }

  if (picked.length === 0) {
    const rows = dao.listEntries(db, { groupId })
    throw wbError(CODES.NOT_FOUND, '没有可注入的设定：给 scene 关键词，或直接给 names / sids。', {
      hint: rows.length ? '先用 wb_list 看有哪些条目，再把本章相关的几个名字传进来。' : '这一组还没有条目。',
      data: { candidates: rows.slice(0, 20).map((row) => ({ sid: row.sid, name: row.name, displayId: displayId(row) })) },
    })
  }

  /**
   * ①′ 一跳邻居（默认 depth=1）：场景只点了「李四」，但真正要写的是"李四求药救师傅"——
   * 师傅「张三」是通过**关系**带进来的。只注入被点名的节点，等于把知识图谱当摆设。
   * 邻居受 limit 与预算约束，且标出来源（seed / neighbor），agent 知道哪个是"被提到"、哪个是"拉进来的"。
   */
  const depth = Math.max(0, Math.min(2, Number(args.depth ?? 1)))
  if (depth >= 1 && picked.length > 0) {
    const seeds = picked.map((item) => item.row.sid)
    for (const sid of seeds) {
      if (picked.length >= limit) break
      for (const relation of dao.listRelations(db, { groupId, sid, limit: 40 })) {
        if (picked.length >= limit) break
        const otherSid = relation.source_sid === sid ? relation.target_sid : relation.source_sid
        if (seen.has(otherSid)) continue
        const row = dao.getEntryBySidInGroup(db, otherSid, groupId)
        if (row && !row.deleted_at) add(row, 'neighbor')
      }
    }
  }


  const edges = []
  if (withRelations) {
    for (const item of picked) {
      for (const relation of dao.listRelations(db, { groupId, sid: item.row.sid, limit: 60 })) {
        const otherSid = relation.source_sid === item.row.sid ? relation.target_sid : relation.source_sid
        if (!seen.has(otherSid)) continue
        const key = `${relation.source_sid}|${relation.core}|${relation.target_sid}`
        if (edges.some((edge) => edge.key === key)) continue
        edges.push({ key, ...relation })
      }
    }
  }

  /* ③ 组装 + 按预算裁剪：先砍关系 → 再砍简介 → 最后砍节点 */
  const nameOf = (sid) => {
    const row = picked.find((item) => item.row.sid === sid)?.row
    return row ? row.name : sid
  }
  const render = (nodes, withEdge, briefMax) => {
    const lines = []
    for (const item of nodes) {
      const row = item.row
      lines.push(`[${displayId(row)}] ${row.name}｜${clip(briefOf(row), briefMax)}`)
    }
    if (withEdge && edges.length) {
      lines.push('')
      for (const edge of edges) {
        lines.push(`${nameOf(edge.source_sid)} --[${edge.core}${edge.label ? `:${edge.label}` : ''}]--> ${nameOf(edge.target_sid)}`)
      }
    }
    return lines.join('\n')
  }

  let nodes = picked.slice(0, limit)
  let withEdge = withRelations
  let briefMax = 60
  let text = render(nodes, withEdge, briefMax)
  let tokens = estimateTokens(text)
  const dropped = { edges: 0, nodes: 0, briefs: 0 }

  // 砍关系
  if (tokens > budget && edges.length) {
    dropped.edges = edges.length
    withEdge = false
    text = render(nodes, withEdge, briefMax)
    tokens = estimateTokens(text)
  }
  // 砍简介长度
  while (tokens > budget && briefMax > 16) {
    briefMax = Math.max(16, Math.floor(briefMax / 2))
    dropped.briefs += 1
    text = render(nodes, withEdge, briefMax)
    tokens = estimateTokens(text)
  }
  // 砍节点
  while (tokens > budget && nodes.length > 1) {
    nodes = nodes.slice(0, Math.max(1, Math.floor(nodes.length / 2)))
    dropped.nodes += picked.length - nodes.length
    text = render(nodes, withEdge, briefMax)
    tokens = estimateTokens(text)
  }

  return {
    text,
    tokens,
    budgetTokens: budget,
    nodes: nodes.map((item) => {
      const row = item.row
      return { sid: row.sid, displayId: displayId(row), name: row.name, brief: clip(briefOf(row), briefMax), why: item.why }
    }),
    edges: withEdge ? edges.map((edge) => ({ from: nameOf(edge.source_sid), to: nameOf(edge.target_sid), core: edge.core, label: edge.label ?? null })) : [],
    dropped,
    rules: [
      '这份注入只是"语义锚点"：描写具体细节前，必须用 wb_read 拿 UID 对应的正文，禁止凭空补设定。',
      '摘要里没有的内容一律视为未知；不确定就查，查不到就用模糊语言带过，不要编。',
    ],
    hint:
      tokens > budget
        ? '即便砍到最小仍超出预算：减少 names 数量，或调低 limit。'
        : '把 text 直接贴进任务书/章节指令开头；agent 需要细节时再按 displayId 调 wb_read。',
  }
}
