// 工具实现（**单一出口**）：wb_* 工具与面板通道都从这里进。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-tools-impl

import { readEntry } from '../core/read.mjs'
import { searchEntries, escalationFor, resetEscalation } from '../core/search.mjs'
import { commitEntry, moveEntry, moveEntries, mergeEntries, removeAliases } from '../core/write.mjs'
import { appendText } from '../core/append.mjs'
import { deleteEntry, restoreEntry } from '../core/remove.mjs'
import { exportWorldbook, exportMindmap, exportGraphHtml } from '../core/export.mjs'
import { queryGraph, linkRelation, unlinkRelation, graphStats, recomputeMentions } from '../core/graph.mjs'
import { evolutionTimeline, revisionHistory, revisionDetail, exportEvolutionMarkdown } from '../core/evolution.mjs'
import { validateWorldbook } from '../core/validate.mjs'
import { groupOptions, createGroup, renameGroup, archiveGroupWithEntries, ensureGroupDirsFor, DEFAULT_GROUP } from '../core/groups.mjs'
import { listGroupRowsV2, createGroupV2, renameGroupV2, archiveGroupV2 } from '../core/groups-v2.mjs'
import { listSources, checkSource, sourceText } from '../core/sources.mjs'
import { listCatalog } from '../core/list.mjs'
import { buildBrief } from '../core/brief.mjs'
import { workspaceStatus } from '../core/status.mjs'
import { draftWrite, draftRead } from '../core/drafts.mjs'
import { wbError, CODES } from '../core/envelope.mjs'
import { admit } from '../core/guard-hub.mjs'
import { noteLookupFailure, noteStructuredSuccess } from '../core/unlock.mjs'
import { assertFeature } from '../core/features.mjs'
import { resolveOrThrow } from '../core/resolve.mjs'
import { displayId } from '../core/identity.mjs'
import * as dao from '../store/dao.mjs'

/* ───────────────────────── 读 ───────────────────────── */

const read = (context, args) => readEntry(context, args)
const search = (context, args) => {
  const result = searchEntries(context, args)
  const sessionId = context?.sessionId ?? null
  /**
   * W-13 三级阶梯：content 模式一条都没搜到时，附上 escalation
   * （1 次 → 改写重试；2 次 → 给主表浏览；3 次 → 去看盘上有没有文件）。
   * `escalationFor` 早就写好了，但一直没被调用 —— 未命中只回空 hits，调用方不知道该干嘛。
   */
  if (String(args?.mode ?? 'content') === 'content') {
    if ((result?.total ?? 0) === 0) {
      return { ...result, escalation: escalationFor({ sessionId, query: String(args?.q ?? '') }) }
    }
    /**
     * 命中即清零 —— **清整个会话的阶梯**，不是只清这一条查询。
     * W-13 的语义是"能搜到东西说明词是对的"，所以哪怕这次命中的是另一个词，
     * 下一次真没搜到也该从 level 1（改写重试）重新开始，而不是接着上次的 level 3。
     */
    resetEscalation(sessionId)
  }
  return result
}
const list = (context, args) => listCatalog(context, args)
const sources = (context, args) => {
  const action = String(args?.action ?? 'list')
  if (action === 'check') return checkSource(context, { path: args?.path ?? null })
  if (action === 'text') return sourceText(context, { path: args?.path ?? null, from: args?.from ?? null, to: args?.to ?? null, maxChars: args?.maxChars })
  return listSources(context, { limit: args?.limit })
}
const lineage = (context, args) => {
  const hasTarget = Boolean(args?.sid || args?.name || args?.fileName)
  /**
   * 默认动作 = **时间线**（2.0 wb_evolution 的原始契约，验收 35/46/47 依赖它）：
   *   给 sid            → { entry, timeline, basis }（阶段：萌发 → 扩充 → 定型）
   *   action:"history"  → 修订列表
   *   action:"revision" → 某一版全文（或带 rev）
   *   什么都不给        → 全库时间线
   */
  const action = String(args?.action ?? (args?.rev !== undefined && args?.rev !== null ? 'revision' : hasTarget ? 'timeline' : 'all'))
  if (action === 'revision') return revisionDetail(context, { sid: args?.sid, fileName: args?.fileName, rev: args?.rev })
  if (action === 'history') return revisionHistory(context, { sid: args?.sid, fileName: args?.fileName, limit: args?.limit })
  /**
   * 带 `out` = 导出演变时间线 Markdown（2.0 的手感，验收 37 依赖它）。
   * 之前这条路径被"默认动作"吞掉了：调用方给了 out 却只拿到一份 JSON 时间线，文件没落地。
   */
  if (args?.out) {
    return exportEvolutionMarkdown(context, {
      out: args.out,
      sid: args?.sid ?? null,
      fileName: args?.fileName ?? null,
      all: args?.all === true || !hasTarget,
    })
  }
  if (action === 'timeline' && hasTarget) return evolutionTimeline(context, args)
  return evolutionTimeline(context, { ...args, all: true })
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
  /**
   * 回执必须带 `sid` / `rev`（2026-11-27）：写类工具的回执以前不同构 —— 正常写有 sid/rev，
   * 变体只回 `entryKey`，而没有任何工具吃 entryKey。模型写完变体想知道"这是哪条、现在第几版"
   * 只能再 read 一次，而 read 又要求 sid。这里统一成同一套字段。
   */
  const receiptOf = (entryKey, base) => {
    const entry = entryKey ? dao.getEntryByKey(context.db, entryKey) : null
    return {
      ...base,
      sid: entry?.sid ?? null,
      displayId: entry ? displayId(entry) : null,
      rev: Number(entry?.current_rev ?? 0),
    }
  }
  if (args?.variantId) {
    if (!legal.includes(status)) {
      throw wbError(CODES.INVALID_CONTENT, `变体状态只能是 ${legal.join(' / ')}，收到：${status || '(空)'}`, {
        hint: 'draft=候选，adopted=已采纳进正文，rejected=已否决。',
      })
    }
    const updated = dao.setVariantStatus(context.db, String(args.variantId), status)
    if (!updated) throw wbError(CODES.NOT_FOUND, `找不到变体 ${args.variantId}。`, { hint: '用 wb_lineage 看这条条目的变体。' })
    // `updated:true` 让调用方分得清"推进了已有变体"和"新建了一条候选"（W-14 契约）
    return receiptOf(updated.entry_key, { variantId: updated.id, status: updated.status, entryKey: updated.entry_key, updated: true })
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
  return receiptOf(row.entry_key, {
    variantId: inserted.id,
    entryKey: row.entry_key,
    label: inserted.label,
    status: inserted.status,
    note: '变体只是候选：采纳时把它写进正文，再 {action:"variant", variantId, variant:{status:"adopted"}}。',
  })
}

const write = (context, args) => {
  const action = String(args?.action ?? 'create')
  if (action === 'append') {
    /**
     * `append` 有独立的能力位（面板「能力开关」里就能关）。
     *
     * 为什么单独查一次：`wb_append` 已并入 `wb_write`，而工具级 `feature` 是 `write` ——
     * 只查 write 的话，关掉 append 开关是个**空动作**（用户会以为关了）。这里按 action 再查一次。
     */
    assertFeature(context.paths.features, 'append')
    return appendText(context, args)
  }
  if (action === 'variant') return writeVariant(context, args)
  if (action === 'move' || action === 'move-batch' || action === 'merge') {
    throw wbError(CODES.INVALID_CONTENT, `「${action}」不是写内容的动作：它改的是库里的结构。`, {
      hint: '用 wb_move{action:"move"|"move-batch"|"merge"}（维护动作）。',
      data: { movedTo: 'wb_move' },
    })
  }
  /**
   * 工具层的 action 必须映射到 commitEntry 的 mode（2026-11-27 修）：
   *   · action:"section" → mode:"section"（锚点 + 片段），以前没映射，
   *     片段被当成整篇替换，于是报「第一行必须是 # 条目名」——看起来像"分节功能坏了"；
   *   · action:"update"  → mode:"replace"。
   */
  const mode = action === 'section' ? 'section' : 'replace'
  /**
   * 顶层 `sid` / `name` / `category` / `fileName` 也接受（2026-11-27 修）：
   * 文档与回执都写着"带 sid"，但以前只认 `target:{sid}`，直接给顶层 sid 会回
   * 「找不到条目：(未给目标)」—— agent 照着文档调必然踩。
   * `fileName` 是面板通道里 sid 的别名（与 wb_lineage 同一套约定）：以前它只当"有目标"的
   * 哨兵、既不映射进 target 也不进回执，于是面板传来的 fileName 一样报「(未给目标)」（P1-8）。
   */
  const hasTopTarget = Boolean(args?.sid || args?.name || args?.fileName)
  const target = args?.target
    ? { ...args.target, ...(args?.fileName && args.target.fileName === undefined ? { fileName: args?.fileName } : {}) }
    : hasTopTarget
      ? {
          sid: args?.sid ?? args?.fileName ?? null,
          name: args?.name ?? null,
          category: args?.category ?? null,
          subPath: args?.subPath ?? null,
          fileName: args?.fileName ?? null,
        }
      : {}
  return commitEntry(context, { ...args, target, action, mode })
}
const draft_write = (context, args) => draftWrite(context, args)
const draft_read = (context, args) => draftRead(context, args)

/* ───────────────────────── 维护（库与 txt 的增删改查/复原） ───────────────────────── */

const move = (context, args) => {
  const action = String(args?.action ?? 'move')
  if (action === 'alias') return removeAliases(context, args)
  if (action === 'merge') return mergeEntries(context, args)
  if (action === 'move-batch') return moveEntries(context, args)
  if (action === 'move') return moveEntry(context, args)
  throw wbError(CODES.INVALID_CONTENT, '未知的 move 动作：' + action, { hint: '可用：move / move-batch / merge / alias（删别名）' })
}
const remove = (context, args) => deleteEntry(context, args)
const restore = (context, args) => restoreEntry(context, args)
const groups = (context, args) => {
  if (context.layout === 'v2') {
    const action = String(args?.action ?? 'list').trim()
    const rows = () => listGroupRowsV2(context, { includeArchived: true })
    if (action === 'list') return { groups: rows(), total: rows().length, current: context.groupId }
    if (action === 'create') {
      const name = String(args?.name ?? '').trim()
      const created = createGroupV2(context, { name, dir: args?.dir ?? null })
      return {
        created,
        groups: rows(),
        note: name
          ? '组已建好（注册表 + 目录 + 组库）；要写这一组，请在面板里把会话绑过去（工具不改绑定）。'
          : `没给名字，已自动命名「${created.name}」；注册表、目录与组库都建了。要写这一组，请在面板里绑定。`,
      }
    }
    if (action === 'rename') {
      const gid = String(args?.gid ?? '').trim()
      const name = String(args?.name ?? '').trim()
      if (!gid || !name) throw wbError(CODES.INVALID_CONTENT, '改名要带 gid 与 name。')
      renameGroupV2(context, gid, name)
      return { groups: rows() }
    }
    if (action === 'archive') {
      const gid = String(args?.gid ?? '').trim()
      const reason = String(args?.reason ?? '').trim()
      if (!gid) throw wbError(CODES.INVALID_CONTENT, '归档要带 gid。')
      const archived = archiveGroupV2(context, gid, { reason })
      return { archived, groups: rows(), note: '条目软删（可 wb_restore 恢复），目录与组库保留。' }
    }
    throw wbError(CODES.INVALID_CONTENT, '未知的 groups 动作：' + action, { hint: '可用：list / create / rename / archive' })
  }
  const db = context.db
  const action = String(args?.action ?? 'list').trim()
  const countOf = (gid) => dao.countEntries(db, { groupId: gid })
  const snapshot = () => groupOptions(db, { includeArchived: true }).map((row) => ({ ...row, entries: countOf(row.gid) }))
  if (action === 'list') return { groups: snapshot(), total: snapshot().length, current: context.groupId }
  if (action === 'create') {
    /**
     * 2026-12-02：`name` 可以留空 —— 由 core/groups.mjs#nextGroupName 自动命名（第 N 组）。
     * 面板「智能导入 → 一键创建」就靠这条：它只传 create:true，不拼默认名。
     */
    const name = String(args?.name ?? '').trim()
    const created = createGroup({ db, name, dir: args?.dir ?? null })
    ensureGroupDirsFor(context.paths, created)
    return {
      created,
      groups: snapshot(),
      note: name
        ? '组已建好，目录骨架也建了；要写这一组，请在面板里把会话绑过去（工具不改绑定）。'
        : `没给名字，已自动命名「${created.name}」；目录骨架也建了。要写这一组，请在面板里把会话绑过去（工具不改绑定）。`,
    }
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
const TOOL_IMPL = Object.freeze({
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
/** 工具名归一：2.0 的旧名（wb_append / wb_export / …）已在 2.2 摘除，只认主名。 */
function resolveToolCall(tool, args = {}) {
  const name = String(tool ?? '')
  if (Object.prototype.hasOwnProperty.call(TOOL_IMPL, name)) return { tool: name, args }
  throw wbError(CODES.INVALID_CONTENT, `未知工具：${name || '(空)'}`, {
    hint: `可用：${Object.keys(TOOL_IMPL).join(' / ')}`,
    data: { tools: Object.keys(TOOL_IMPL) },
  })
}

/**
 * 参数摊平守卫（P1-9）：有些宿主/模型会把参数包一层 `args` / `payload` / `params` 再递进来，
 * 这时每个字段都读不到，报出来的却是"缺 sid / 缺 reason"——看着像工具坏了。
 * 只在**顶层只有一个包装键、且值是对象**时拒，正常调用与空对象一律放行。
 */
const WRAPPER_KEYS = Object.freeze(['args', 'payload', 'params'])

function assertFlatArgs(args) {
  const keys = Object.keys(args ?? {})
  if (keys.length !== 1 || !WRAPPER_KEYS.includes(keys[0])) return
  const wrapped = args[keys[0]]
  if (!wrapped || typeof wrapped !== 'object' || Array.isArray(wrapped)) return
  throw wbError(CODES.INVALID_CONTENT, '工具参数要平铺在顶层，不要包一层 args/payload/params。', {
    hint: '例如 wb_read{sid:"00-01-ABC-XXXXXX", detail:"full"}：把包装里的字段直接放到顶层。',
    data: { received: keys },
  })
}

/**
 * **唯一调用点**：工具注册（index.js）与面板通道都走这里。
 * `exec` 存在时把 actor / sessionId 注入（禁止事项 15：不许来自入参）。
 */
export async function invokeTool(context, tool, args = {}, exec = null) {
  assertFlatArgs(args)
  const resolved = resolveToolCall(tool, args)
  const handler = TOOL_IMPL[resolved.tool]
  const sessionId = exec?.agent?.session?.header?.id ?? null
  const actor = sessionId ? { actor: 'agent', sessionId } : {}
  const payload = actor.actor ? { ...resolved.args, actor: { ...(resolved.args.actor ?? {}), ...actor } } : resolved.args

  /**
   * 代理层门禁（2026-12-01）。
   *
   * **只对 agent 生效**：面板与脚本是人在操作，没有"传参失败→自我修正"这回事，
   * 而且面板的 read 动作本来就按 fileName 走，一律拦会把面板打死。
   *
   * 判据只盯一件事：**不传参、直接读本地文件**（绝对路径 / 受管目录 / grep 形状 / 整读）。
   * 命中且本会话还没有钥匙 → NEEDS_KEY（回执里写明怎么挣钥匙）；
   * 命中但有钥匙 → 放行，并留一条 UNLOCK_USED 痕迹。
   *
   * 2026-12-02：具体判据与"留痕/记钥匙用量"都收进 **准入中枢**（guard-hub），
   * 这里只发一次 `admit()` —— 以后增加守卫族，不改这个调用点。
   */
  const bypass = admit(context, { tool: resolved.tool, args: resolved.args, sessionId })

  if (!sessionId) return handler(context, payload)

  /**
   * 失败计数只数**传参查询**（2026-12-01）：
   * 绕过型调用即使失败也不计数 —— 否则连点两次门禁就能自己把钥匙换出来，门禁等于没有。
   */
  try {
    const data = await handler(context, payload)
    if (!bypass.verdict.bypass) noteStructuredSuccess(context)
    return data
  } catch (error) {
    if (!bypass.verdict.bypass) noteLookupFailure(context, { tool: resolved.tool, action: resolved.args?.action ?? null, error })
    throw error
  }
}

