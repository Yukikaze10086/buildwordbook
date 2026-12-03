// 校验（施工 §7 `wb_validate`）：确定性半边 + 语义工单。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-validate

import fs from 'node:fs'
import path from 'node:path'
import { scanShortdocs, renderScanReport, validateShortdoc, MAX_CHILDREN, MAX_SUB_DEPTH } from '../shortdoc.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { displayId } from './identity.mjs'
import { prepareForRead, scanDrift } from './reconcile.mjs'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'
import { roleResolverFor } from './sources.mjs'
import { checkFidelity, describeGaps, omissionNote } from './fidelity.mjs'
import { CORE_RELATIONS, SYMMETRIC, planMentions } from './graph.mjs'
import * as dao from '../store/dao.mjs'

/**
 * 「库与 txt 是不是同一份」的证据（W-11）——
 * 2.0 的 `verify_store` 有 L0/L1/L2 + `changes`/`scanErrors`，2.1 把它压缩成这一块，
 * 至少让"有没有漂移、差在哪几篇"能一次问清楚，而不是只回一条 INDEX_STALE。
 */
function consistencyOf(context) {
  let scanned
  try {
    scanned = scanDrift(context)
  } catch (error) {
    return { supported: false, drift: 0, changed: [], missing: [], errors: [String(error?.message ?? error)], leftovers: [] }
  }
  const changed = (scanned.drift ?? []).map((item) => item.file)
  const missing = scanned.missing ?? []
  // 未回收的旧库/旁路库（迁移没走完、或 --keep 留下的）：证明「你看到的不是全部」
  const leftovers = []
  try {
    const dir = path.dirname(context.paths.store)
    const base = path.basename(context.paths.store)
    if (fs.existsSync(dir)) {
      for (const fileName of fs.readdirSync(dir)) {
        if (fileName === base) continue
        if (fileName.startsWith(`${base}.bak-`)) leftovers.push(fileName)
        else if (fileName === '设定条目.v4.db' || fileName.endsWith('.v4.db')) leftovers.push(fileName)
      }
    }
  } catch {
    /* 尽力而为 */
  }
  return {
    supported: scanned.supported !== false,
    drift: changed.length + missing.length,
    changed,
    missing,
    errors: [],
    details: (scanned.drift ?? []).map((item) => `${item.file}（${item.reason ?? 'changed'}）`),
    leftovers,
  }
}

/**
 * 跨组同名（2026-11-25 用户指出的设计风险）。
 *
 * 库里 `group_id` 已经把两条同名设定分开了，`resolveOrThrow` 也按会话绑定组解析，
 * 所以**按名字读不会串组**；但一旦产物/人工核对离开"绑定组"这个上下文（导出的库、给人看的清单、
 * 接手的人），同名不同组就很容易被当成同一件事。这里只**如实提示**，不阻止（各组的产物已按组分开）。
 */
function crossGroupSameName(context) {
  const db = context.db
  if (!db) return []
  try {
    const rows = db
      .prepare(
        "SELECT group_id, category_id, name FROM entries WHERE deleted_at IS NULL AND parent_sid IS NULL AND group_id IS NOT NULL GROUP BY group_id, category_id, name",
      )
      .all()
    const map = new Map()
    for (const row of rows) {
      const key = `${row.category_id}\u0001${row.name}`
      const item = map.get(key) ?? { name: row.name, category: row.category_id, groups: [] }
      if (!item.groups.includes(row.group_id)) item.groups.push(row.group_id)
      map.set(key, item)
    }
    return [...map.values()].filter((item) => item.groups.length > 1)
  } catch {
    return []
  }
}

/**
 * 图谱体检（P1-24）。
 *
 * 为什么放在校验里：关系是**唯一一种没有任何 DDL 兜底**的写入 —— 老库没有 core 的 CHECK，
 * 端点被软删、边还留着，也都不会报错。于是"图看起来有条边"和"这条边现在还有意义"是两件事，
 * 只有体检能把它们分开。
 *
 * 四类问题，都只**如实报告**、不改库（校验不该顺手修数据）：
 *   ① 非法 core（不在 16 条里，`mentions` 合法）；
 *   ② 自环 / 反向成环（`A part-of B` 且 `B part-of A`）；
 *   ③ 端点已软删或不存在（`dao.danglingEdges`）；
 *   ④ `mentions` 过期：库里条数 ≠ 按盘上正文现算的条数 —— **只给计数与建议**，
 *      真重算要走 `wb_graph{action:'rebuild-mentions'}`（它会先删本组 script 边再重建）。
 *
 * 结果并进现有 `conflicts`/`workOrder`，不新增顶层字段（`wb_validate` 的返回结构不动）。
 */

/**
 * 别名体检（I1，2026-12-03）：只查两件机器能确定的事。
 *   ① 悬空：别名指向的条目已不存在/已软删（组隔离下多组共用一份票簿时容易出这种脏行）；
 *   ② 撞名：别名与组内另一条条目的**名字**相同 —— 定位时就成了两义。
 * 不判"这个别名起得好不好"，那是人的事。
 */
function aliasHealth(context) {
  const db = context.db
  const conflicts = []
  const workOrder = []
  if (!db) return { conflicts, workOrder }
  for (const row of dao.aliasIssues(db, { groupId: context.groupId })) {
    if (!row.live_sid) {
      conflicts.push({ code: 'ALIAS_DANGLING', alias: row.alias, sid: row.sid, message: `别名「${row.alias}」指向的条目已不存在（软删或旧库）` })
      workOrder.push({ action: 'alias-cleanup', detail: `删掉悬空别名「${row.alias}」，或恢复它指向的条目` })
      continue
    }
    if (row.name_owner) {
      conflicts.push({ code: 'ALIAS_CONFLICT', alias: row.alias, name: row.entry_name, message: `别名「${row.alias}」与另一条条目的名字相同，按名定位会有歧义` })
      workOrder.push({ action: 'alias-rename', detail: `给「${row.entry_name}」的别名「${row.alias}」换一个叫法，或合并两条` })
    }
  }
  return { conflicts, workOrder }
}

function relationsHealth(context) {
  const db = context.db
  const conflicts = []
  const workOrder = []
  if (!db) return { conflicts, workOrder }
  const groupId = context.groupId

  // 名字缓存：软删的条目也还在 entries 里，报"已删除的甲"比报裸 sid 有用
  const nameCache = new Map()
  const nameFor = (sid) => {
    if (nameCache.has(sid)) return nameCache.get(sid)
    const name = dao.getEntryBySid(db, sid)?.name ?? '（已不存在的条目）'
    nameCache.set(sid, name)
    return name
  }

  // ① 非法 core：查 relations 全表（不用 v_graph_edges，否则端点死掉的脏行会隐身）
  for (const row of dao.listDistinctCores(db, { groupId })) {
    const core = String(row.core ?? '')
    if (CORE_RELATIONS.includes(core)) continue
    conflicts.push({
      code: 'RELATION_ILLEGAL_CORE',
      core,
      count: Number(row.n ?? 0),
      message: `关系 core「${core || '(空)'}」不在 16 条合法关系里（${row.n} 条边）`,
    })
    workOrder.push({
      action: 'relink-relation',
      core,
      detail: `把这些边改成合法 core 或删掉；合法值：${CORE_RELATIONS.join(' / ')}`,
    })
  }

  /**
   * ② 自环 / 反向成环。
   * 只看**手写关系**：`mentions` 天然可以双向（甲的正文提到乙、乙也提到甲），那不是环。
   * 单次最多扫 5000 条 —— 超出的部分这次不判，与导出图谱同一个上限，不假装全知。
   */
  const edges = dao.listRelations(db, { groupId, includeMention: false, limit: 5000 })
  const keyOf = (source, target, core) => `${source}\u0001${target}\u0001${core}`
  const present = new Set(edges.map((row) => keyOf(row.source_sid, row.target_sid, row.core)))
  const reported = new Set()
  for (const row of edges) {
    const from = nameFor(row.source_sid)
    if (row.source_sid === row.target_sid) {
      if (reported.has(`self\u0001${row.source_sid}\u0001${row.core}`)) continue
      reported.add(`self\u0001${row.source_sid}\u0001${row.core}`)
      conflicts.push({ code: 'RELATION_SELF_LOOP', name: from, core: row.core, message: `「${from}」自己连自己（${row.core}）` })
      workOrder.push({ action: 'unlink-relation', name: from, detail: `删掉这条自环（${row.core}）` })
      continue
    }
    if (SYMMETRIC.includes(row.core)) continue // 对称关系只存一条，没有"反向"
    if (!present.has(keyOf(row.target_sid, row.source_sid, row.core))) continue
    // 一对反向边会各命中一次：按"无序对 + core"去重，只报一条
    const pair = [row.source_sid, row.target_sid].sort().join('\u0001')
    const dedupe = `${pair}\u0001${row.core}`
    if (reported.has(dedupe)) continue
    reported.add(dedupe)
    const to = nameFor(row.target_sid)
    conflicts.push({
      code: 'RELATION_CYCLE',
      name: from,
      other: to,
      core: row.core,
      message: `「${from}」与「${to}」互相指向（${row.core} 两个方向都有边），环里没有新信息`,
    })
    workOrder.push({ action: 'unlink-relation', name: from, detail: `「${from}」↔「${to}」的 ${row.core} 只留一条` })
  }

  // ③ 端点已软删或不存在：软删触发器本该连带删边，但老库/手工改的库不一定
  for (const row of dao.danglingEdges(db)) {
    if (row.group_id !== groupId) continue
    const from = nameFor(row.source_sid)
    const to = nameFor(row.target_sid)
    conflicts.push({
      code: 'RELATION_DANGLING',
      name: from,
      other: to,
      core: row.core,
      message: `「${from}」→「${to}」的 ${row.core} 边端点已软删或不存在（死边）`,
    })
    workOrder.push({ action: 'unlink-relation', name: from, detail: `删掉指向「${to}」的死边（${row.core}）` })
  }

  // ④ mentions 过期：只比计数，绝不落库（现算走 planMentions，与 rebuild 同一套判定）
  try {
    const stored = Number(dao.countRelations(db, { groupId, core: 'mentions' }) ?? 0)
    const plan = planMentions(context)
    const expected = plan.edges.length
    if (stored !== expected) {
      conflicts.push({
        code: 'MENTIONS_STALE',
        stored,
        expected,
        skippedShortNames: plan.skippedShortNames,
        message: `提及边过期：库里 ${stored} 条，按盘上正文现算应为 ${expected} 条${plan.skippedShortNames > 0 ? `（另有 ${plan.skippedShortNames} 个单字名按规则跳过）` : ''}`,
      })
      workOrder.push({
        action: 'rebuild-mentions',
        detail: `正文改过但提及边没重算：跑 wb_graph{action:'rebuild-mentions'}（只重建本组 script 边，手写关系不受影响）`,
      })
    }
  } catch (error) {
    conflicts.push({ code: 'MENTIONS_UNCHECKED', message: `提及边没法核对：${String(error?.message ?? error)}` })
  }

  return { conflicts, workOrder }
}

export function validateWorldbook(context, { scope = 'chapter', sid = null, name = null, category = null, subPath = null, text = null, strictness = 'normal' } = {}) {
  if (!['entry', 'chapter'].includes(scope)) {
    throw wbError(CODES.INVALID_CONTENT, `scope 只能是 entry / chapter，收到：${scope}`, { hint: 'entry 校验一条；chapter 校验整个组。' })
  }
  if (!['normal', 'strict'].includes(strictness)) {
    throw wbError(CODES.INVALID_CONTENT, `strictness 只能是 normal / strict，收到：${strictness}`)
  }
  const strict = strictness === 'strict'

  // W-11：先记「漂移/盘上缺篇/旧库残留」的证据，再对账 —— 修完就看不到了
  const consistency = consistencyOf(context)
  const receiptWarnings = []
  const prepared = prepareForRead(context)
  for (const warning of prepared?.warnings ?? []) receiptWarnings.push(warning)
  if (consistency.drift > 0) {
    receiptWarnings.push({
      code: CODES.PARTIAL_SCOPE,
      message: `一致性未核对完：漂移 ${consistency.drift} 处（改动 ${consistency.changed.length} / 盘上缺 ${consistency.missing.length}），这次报的是「对账前」的范围。`,
      detail: consistency.details,
    })
  }
  if ((consistency.leftovers ?? []).length > 0) {
    receiptWarnings.push({
      code: CODES.PARTIAL_SCOPE,
      message: `工作区里还有未回收的旧库：${consistency.leftovers.join('、')} —— 看到的不一定是全部。`,
    })
  }

  if (scope === 'entry') {
    const row = resolveOrThrow(context, { sid, name, category, subPath })
    const scan = scanShortdocs({ docsDir: context.dirs.docs, resolver: roleResolverFor(context) })
    const targetFile = row.file
    // 目录可能是 `a/b.txt` 也可能被写成 `a\b.txt`（Windows 手改/旧库）——两种分隔符都要认
    const baseName = String(targetFile).split(/[\\/]/).pop() ?? targetFile
    const errors = scan.errors.filter((line) => String(line).includes(baseName))
    const warnings = scan.warnings.filter((line) => String(line).includes(baseName))
    const conflicts = []
    const workOrder = []
    for (const line of errors) {
      conflicts.push({ code: 'SCAN_ERROR', entry: row.name, message: line })
      workOrder.push({ entry: row.name, action: 'fix-structure', detail: line })
    }
    for (const line of warnings) {
      conflicts.push({ code: 'SCAN_WARNING', entry: row.name, message: line })
      if (strict) workOrder.push({ entry: row.name, action: 'review-warning', detail: line })
    }
    // W-12：候选正文真的被校验（结构、首行、四段、子条目层级），不再静默忽略
    let candidate = null
    if (text !== null && text !== undefined) {
      const fileName = baseName
      const result = validateShortdoc({ text: String(text), resolver: roleResolverFor(context), fileName })
      candidate = { ok: result.ok, errors: result.errors ?? [], warnings: result.warnings ?? [] }
      for (const line of candidate.errors) {
        conflicts.push({ code: 'CANDIDATE_TEXT', entry: row.name, message: line })
        workOrder.push({ entry: row.name, action: 'fix-structure', detail: line })
      }
      for (const line of candidate.warnings) {
        conflicts.push({ code: 'CANDIDATE_WARNING', entry: row.name, message: line })
        if (strict) workOrder.push({ entry: row.name, action: 'review-warning', detail: line })
      }
    }
    return {
      scope,
      ref: { sid: row.sid, displayId: displayId(row), name: row.name, file: relPath(context, context.dirs.docs + '/' + baseName) },
      deterministic: { ok: errors.length === 0 && (candidate?.ok ?? true), errors: errors.length, warnings: warnings.length },
      consistency,
      candidate,
      warnings: receiptWarnings,
      conflicts,
      workOrder,
      report: renderScanReport({ counts: scan.counts, errors, warnings }),
    }
  }

  const scan = scanShortdocs({ docsDir: context.dirs.docs, resolver: roleResolverFor(context) })
  const conflicts = []
  const workOrder = []
  for (const line of scan.errors) {
    conflicts.push({ code: 'SCAN_ERROR', message: line })
    workOrder.push({ action: 'fix-structure', detail: line })
  }
  for (const line of scan.warnings) {
    conflicts.push({ code: 'SCAN_WARNING', message: line })
    if (strict) workOrder.push({ action: 'review-warning', detail: line })
  }
  for (const dup of scan.duplicates ?? []) {
    conflicts.push({ code: 'DUPLICATE_NAME', name: dup.key, files: dup.files })
    workOrder.push({ action: 'merge-or-rename', name: dup.key, detail: `同名条目分散在：${dup.files.join('、')}` })
  }
  // 跨组同名：只在 chapter 范围提示一次（各组产物已按组分开，但人读时容易混）
  const crossGroup = crossGroupSameName(context)
  for (const item of crossGroup) {
    conflicts.push({ code: 'CROSS_GROUP_DUPLICATE', name: item.name, category: item.category, groups: item.groups })
    workOrder.push({
      name: item.name,
      action: 'merge-or-rename',
      detail: `这条设定在多个组里同名（${item.groups.join('、')}）：产物已按组各自落库，但交给别人或跨组比对时会混`,
    })
  }

  // 每篇的"结构完整性"（不判语义）
  for (const doc of scan.docs ?? []) {
    if (!doc.summary) {
      conflicts.push({ code: 'EMPTY_SUMMARY', name: doc.title, file: doc.fileName })
      workOrder.push({ name: doc.title, action: 'fill-summary', detail: '「简介：」是空的' })
    }
    if (!doc.detail) {
      conflicts.push({ code: 'EMPTY_DETAIL', name: doc.title, file: doc.fileName })
      workOrder.push({ name: doc.title, action: 'fill-detail', detail: '「详情：」是空的' })
    }
    if ((doc.sources ?? []).length === 0) {
      conflicts.push({ code: 'NO_SOURCE', name: doc.title, file: doc.fileName })
      workOrder.push({ name: doc.title, action: 'add-locator', detail: '「用户原文：」里没有定位符（V8）：每条设定都要能指回来源' })
    }
    if ((doc.children ?? []).length > MAX_CHILDREN) {
      conflicts.push({ code: 'MANY_CHILDREN', name: doc.title, file: doc.fileName, count: doc.children.length })
      workOrder.push({ name: doc.title, action: 'confirm-scope', detail: `子条目 ${doc.children.length} 个（>${MAX_CHILDREN}）：确认是不是两个实体挤在一篇里` })
    }
    if ((doc.subPath ?? []).length > MAX_SUB_DEPTH) {
      conflicts.push({ code: 'DEEP_SUBPATH', name: doc.title, file: doc.fileName, count: doc.subPath.length })
      if (strict) workOrder.push({ name: doc.title, action: 'flatten-subpath', detail: `子分类 ${doc.subPath.length} 段（>${MAX_SUB_DEPTH}）` })
    }
    if (doc.categoryId === 'other') {
      conflicts.push({ code: 'UNCLASSIFIED', name: doc.title, file: doc.fileName })
      workOrder.push({ name: doc.title, action: 'classify', detail: '放在「其他」里：这是认知状态，不是类别' })
    }
  }

  // 图谱体检（P1-24）：只往既有的 conflicts / workOrder 里加，不动返回结构
  const graphHealth = relationsHealth(context)
  conflicts.push(...graphHealth.conflicts)
  workOrder.push(...graphHealth.workOrder)

  // 别名体检（I1）：悬空 / 撞名
  const aliasChecks = aliasHealth(context)
  conflicts.push(...aliasChecks.conflicts)
  workOrder.push(...aliasChecks.workOrder)

  // 保真：被引用区间里的信息点有没有出现在正文（"临床化改写"唯一可自动检测的信号）
  const fidelityTotal = { entries: 0, points: 0, missing: 0 }
  for (const doc of scan.docs ?? []) {
    let text = ''
    try {
      text = fs.readFileSync(path.join(context.dirs.docs, doc.fileName), 'utf8')
    } catch {
      continue
    }
    const result = checkFidelity(context, { markdown: text })
    if (!result.checked) continue
    fidelityTotal.entries += 1
    fidelityTotal.points += result.points
    fidelityTotal.missing += result.missing.length
    if (result.missing.length === 0) continue
    conflicts.push({
      code: 'FIDELITY_GAP',
      name: doc.title,
      file: doc.fileName,
      ratio: Number(result.ratio.toFixed(3)),
      missing: result.missing.slice(0, 8),
    })
    if (!omissionNote(text)) conflicts.push({ code: 'NO_OMISSION_NOTE', name: doc.title, file: doc.fileName })
    workOrder.push({
      name: doc.title,
      action: 'restore-or-declare',
      detail: `原文有 ${result.missing.length} 个信息点没进正文：${describeGaps(result)}（覆盖率 ${(result.ratio * 100).toFixed(0)}%）。要么补回，要么加「未收录：…」写清删了什么`,
    })
  }

  const deterministic = {
    ok: (scan.errors ?? []).length === 0,
    files: scan.counts.files,
    entries: scan.counts.entries,
    children: scan.counts.children,
    structural: scan.counts.structural,
    reference: scan.counts.reference,
    unclassified: scan.unclassified?.length ?? 0,
    duplicates: scan.duplicates?.length ?? 0,
    byCategory: scan.counts.byCategory,
  }
  return {
    scope,
    deterministic,
    consistency,
    fidelity: fidelityTotal,
    warnings: receiptWarnings,
    conflicts,
    workOrder,
    report: renderScanReport(scan),
  }
}

