// 工具实现（**单一出口**）：wb_* 工具与面板通道都从这里进。
//
// 为什么要有这一层：
//   · 用户要求"面板需要的操作直接调 wb 工具，而不是另写一个方法" —— 那就必须有一个
//     与宿主无关的调用点：面板拿到 context 后调 `invokeTool(context, 'wb_read', args)`，
//     工具注册也用同一张表；两边不可能再各写一份。
//   • 旧工具名（wb_export / wb_mindmap / wb_graph / wb_evolution / wb_append）保留为**别名**，
//     由 `resolveToolName()` 归一到新名字 —— 迁移期不断人，但只有一个实现。
import { readEntry } from '../core/read.mjs'
import { searchEntries } from '../core/search.mjs'
import { commitEntry, moveEntry, moveEntries, mergeEntries } from '../core/write.mjs'
import { appendText } from '../core/append.mjs'
import { deleteEntry, restoreEntry } from '../core/remove.mjs'
import { exportWorldbook, exportMindmap, exportGraphHtml } from '../core/export.mjs'
import { queryGraph, linkRelation, unlinkRelation, graphStats, recomputeMentions } from '../core/graph.mjs'
import { evolutionTimeline, revisionHistory, revisionDetail } from '../core/evolution.mjs'
import { validateWorldbook } from '../core/validate.mjs'
import { groupOptions, createGroup, renameGroup, archiveGroupWithEntries, ensureGroupDirsFor, DEFAULT_GROUP } from '../core/groups.mjs'
import { listSources, checkSource } from '../core/sources.mjs'
import { listCatalog } from '../core/list.mjs'
import { buildBrief } from '../core/brief.mjs'
import { workspaceStatus } from '../core/status.mjs'
import { draftWrite, draftRead } from '../core/drafts.mjs'
import { wbError, CODES } from '../core/envelope.mjs'
import { resolveOrThrow } from '../core/resolve.mjs'
import * as dao from '../store/dao.mjs'

/* ───────────────────────── 读 ───────────────────────── */

const read = (context, args) => readEntry(context, args)
const search = (context, args) => searchEntries(context, args)
const list = (context, args) => listCatalog(context, args)
const sources = (context, args) => (String(args?.action ?? 'list') === 'check' ? checkSource(context, { path: args?.path ?? null }) : listSources(context, { limit: args?.limit }))
const lineage = (context, args) => {
  const action = String(args?.action ?? (args?.rev ? 'revision' : args?.sid || args?.name ? 'history' : 'all'))
  if (action === 'revision' || (args?.rev !== undefined && args?.rev !== null && args?.sid)) return revisionDetail(context, { sid: args?.sid, fileName: args?.fileName, rev: args?.rev })
  if (action === 'history') return revisionHistory(context, { sid: args?.sid, fileName: args?.fileName, limit: args?.limit })
  return evolutionTimeline(context, args)
}

/* ───────────────────────── 写（只写 txt 内容） ───────────────────────── */

/**
 * 并行想法（`wb_write{action:"variant"}`）：
 *   · 带 `variantId` → 推进已有变体状态（draft / adopted / rejected）；
 *   · 不带 → 记一条新变体（不改正文，不动 rev —— 它不是"写终稿"，是"留一个候选"）。
 * 这条分支以前长在 index.js 的 toolWrite 里，矩阵 v2 收进 impl 后必须一起搬过来。
 */
function writeVariant(context, args) {
  const status = String(args?.variant?.status ?? args?.status ?? '').trim()
  const legal = ['draft', 'adopted', 'rejected']
  if (args?.variantId) {
    if (!legal.includes(status)) {
      throw wbError(CODES.INVALID_CONTENT, `变体状态只能是 ${legal.join(' / ')}，收到：${status || '(空)'}`, {
        hint: 'draft=候选，adopted=已采纳进正文，rejected=已否决。',
      })
    }
    const updated = dao.setVariantStatus(context.db, String(args.variantId), status)
    if (!updated) throw wbError(CODES.NOT_FOUND, `找不到变体 ${args.variantId}。`, { hint: '用 wb_lineage 看这条条目的变体。' })
    return { variantId: updated.id, status: updated.status, entryKey: updated.entry_key }
  }
  const row = resolveOrThrow(context, { sid: args?.target?.sid ?? args?.sid ?? null, name: args?.target?.name ?? args?.name ?? null, category: args?.target?.category ?? args?.category ?? null, subPath: args?.target?.subPath ?? args?.subPath ?? null })
  const label = String(args?.variant?.label ?? args?.label ?? '').trim()
  const rationale = String(args?.variant?.rationale ?? args?.rationale ?? '').trim()
  if (!label && !rationale) {
    throw wbError(CODES.INVALID_CONTENT, '记变体至少要有 label 或 rationale。', { hint: '例如 {action:"variant", variant:{label:"另一种设定", rationale:"为什么"}}' })
  }
  const at = new Date().toISOString()
  const inserted = dao.insertVariant(context.db, {
    entry_key: row.entry_key,
    group_id: context.groupId,
    label: label || '（未命名想法）',
    rationale,
    status: 'draft',
    created_at: at,
  })
  return { variantId: inserted.id, entryKey: row.entry_key, label: inserted.label, status: inserted.status, note: '变体只是候选：采纳时把它写进正文，再 {action:"variant", variantId, variant:{status:"adopted"}}。' }
}

const write = (context, args) => {
  const action = String(args?.action ?? 'create')
  if (action === 'append') return appendText(context, args)
  if (action === 'variant') return writeVariant(context, args)
  if (action === 'move' || action === 'move-batch' || action === 'merge') {
    throw wbError(CODES.INVALID_CONTENT, `「${action}」不是写内容的动作：它改的是库里的结构。`, {
      hint: '用 wb_move{action:"move"|"move-batch"|"merge"}（维护动作）。',
      data: { movedTo: 'wb_move' },
    })
  }
  return commitEntry(context, { ...args, action })
}
const draft_write = (context, args) => draftWrite(context, args)
const draft_read = (context, args) => draftRead(context, args)

/* ───────────────────────── 维护（库与 txt 的增删改查/复原） ───────────────────────── */

const move = (context, args) => {
  const action = String(args?.action ?? 'move')
  if (action === 'merge') return mergeEntries(context, args)
  if (action === 'move-batch') return moveEntries(context, args)
  if (action === 'move') return moveEntry(context, args)
  throw wbError(CODES.INVALID_CONTENT, '未知的 move 动作：' + action, { hint: '可用：move / move-batch / merge' })
}
const remove = (context, args) => deleteEntry(context, args)
const restore = (context, args) => restoreEntry(context, args)
const groups = (context, args) => {
  const db = context.db
  const action = String(args?.action ?? 'list').trim()
  const countOf = (gid) => db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL').get(gid)?.n ?? 0
  const snapshot = () => groupOptions(db, { includeArchived: true }).map((row) => ({ ...row, entries: countOf(row.gid) }))
  if (action === 'list') return { groups: snapshot(), total: snapshot().length, current: context.groupId }
  if (action === 'create') {
    const name = String(args?.name ?? '').trim()
    if (!name) throw wbError(CODES.INVALID_CONTENT, '建组要带 name。', { hint: '例如 {"action":"create","name":"第二卷"}。' })
    const created = createGroup({ db, name, dir: args?.dir ?? null })
    ensureGroupDirsFor(context.paths, created)
    return { created, groups: snapshot(), note: '组已建好，目录骨架也建了；要写这一组，请在面板里把会话绑过去（工具不改绑定）。' }
  }
  if (action === 'rename') {
    const gid = String(args?.gid ?? '').trim()
    const name = String(args?.name ?? '').trim()
    if (!gid || !name) throw wbError(CODES.INVALID_CONTENT, '改名要带 gid 与 name。')
    renameGroup({ db, gid, name })
    return { groups: snapshot() }
  }
  if (action === 'archive') {
    const gid = String(args?.gid ?? '').trim()
    const reason = String(args?.reason ?? '').trim()
    if (!gid) throw wbError(CODES.INVALID_CONTENT, '归档要带 gid。')
    if (gid === DEFAULT_GROUP) throw wbError(CODES.INVALID_CONTENT, '默认组 00 不能归档。', { hint: '它承载未分组的条目。' })
    if (!reason) throw wbError(CODES.INVALID_CONTENT, '归档必须带 reason。')
    return { archived: archiveGroupWithEntries({ db, gid }), groups: snapshot(), note: '条目软删（可 wb_restore 恢复），文件没物理删除。' }
  }
  throw wbError(CODES.INVALID_CONTENT, '未知的 groups 动作：' + action, { hint: '可用：list / create / rename / archive' })
}
const graph_link = (context, args) => {
  const action = String(args?.action ?? 'link')
  if (action === 'link') return linkRelation(context, args)
  if (action === 'unlink') return unlinkRelation(context, args)
  if (action === 'rebuild-mentions') return recomputeMentions(context, args)
  // 查看（query / stats）不在这里：那是"输出与体检"的一环，统一走 wb_export_graph
  throw wbError(CODES.INVALID_CONTENT, '未知的连线动作：' + action, { hint: '可用：link / unlink / rebuild-mentions。查邻居与统计请用 wb_export_graph{action:"query"|"stats"}。' })
}

/* ───────────────────────── 生成 ───────────────────────── */

const export_book = (context, args) => exportWorldbook(context, args)
const export_mindmap = (context, args) => exportMindmap(context, args)
const export_graph = (context, args) => {
  const action = String(args?.action ?? 'export')
  if (action === 'query') return queryGraph(context, args)
  if (action === 'stats') return graphStats(context, args)
  if (action === 'export') return exportGraphHtml(context, args)
  throw wbError(CODES.INVALID_CONTENT, '未知的图谱动作：' + action, { hint: '可用：query / stats / export（建边用 wb_graph_link）。' })
}
const status = (context, args) => workspaceStatus(context)
const brief = (context, args) => buildBrief(context, args)
const validate = (context, args) => validateWorldbook(context, args)

/* ───────────────────────── 表 ───────────────────────── */

/** 新名字 → 实现。**顺序即注册顺序**（读 → 写 → 维护 → 生成）。 */
export const TOOL_IMPL = Object.freeze({
  wb_list: list,
  wb_search: search,
  wb_read: read,
  wb_sources: sources,
  wb_lineage: lineage,

  wb_draft_write: draft_write,
  wb_draft_read: draft_read,
  wb_write: write,

  wb_move: move,
  wb_delete: remove,
  wb_restore: restore,
  wb_groups: groups,
  wb_graph_link: graph_link,

  wb_export_book: export_book,
  wb_export_mindmap: export_mindmap,
  wb_export_graph: export_graph,
  wb_brief: brief,
  wb_status: status,
  wb_validate: validate,
})

/**
 * 旧名 → 新名（迁移期兼容）。
 * `wb_graph` 一个旧名拆成两个新工具，所以要按 action 分流。
 */
export const ALIASES = Object.freeze({
  wb_append: 'wb_write',
  wb_export: 'wb_export_book',
  wb_mindmap: 'wb_export_mindmap',
  wb_evolution: 'wb_lineage',
  wb_graph: 'wb_export_graph',
})

/** 把旧名 + 旧 action 归一到新名字（必要时补 action）。 */
export function resolveToolCall(tool, args = {}) {
  const name = String(tool ?? '')
  if (Object.prototype.hasOwnProperty.call(TOOL_IMPL, name)) return { tool: name, args }
  if (name === 'wb_graph') {
    const action = String(args?.action ?? 'export')
    if (action === 'link' || action === 'unlink' || action === 'rebuild-mentions') return { tool: 'wb_graph_link', args }
    return { tool: 'wb_export_graph', args: { ...args, action: action === 'query' || action === 'stats' ? action : 'export' } }
  }
  if (name === 'wb_append') return { tool: 'wb_write', args: { ...args, action: 'append' } }
  if (name === 'wb_evolution' && !args?.action) return { tool: 'wb_lineage', args }
  if (Object.prototype.hasOwnProperty.call(ALIASES, name)) return { tool: ALIASES[name], args }
  throw wbError(CODES.INVALID_CONTENT, `未知工具：${name || '(空)'}`, {
    hint: `可用：${Object.keys(TOOL_IMPL).join(' / ')}`,
    data: { tools: Object.keys(TOOL_IMPL), aliases: ALIASES },
  })
}

/**
 * **唯一调用点**：工具注册（index.js）与面板通道都走这里。
 * `exec` 存在时把 actor / sessionId 注入（禁止事项 15：不许来自入参）。
 */
export async function invokeTool(context, tool, args = {}, exec = null) {
  const resolved = resolveToolCall(tool, args)
  const handler = TOOL_IMPL[resolved.tool]
  const actor = exec?.agent?.session?.header?.id ? { actor: 'agent', sessionId: exec.agent.session.header.id } : {}
  const payload = actor.actor ? { ...resolved.args, actor: { ...(resolved.args.actor ?? {}), ...actor } } : resolved.args
  return handler(context, payload)
}
