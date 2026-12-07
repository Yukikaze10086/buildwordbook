// 校验（施工 §7 `wb_validate`）：确定性半边 + 语义工单。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-validate
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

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

function consistencyOf(context) {
  let scanned
  try {
    scanned = scanDrift(context)
  } catch (error) {
    return { supported: false, drift: 0, changed: [], missing: [], errors: [String(error?.message ?? error)], leftovers: [] }
  }
  const changed = (scanned.drift ?? []).map((item) => item.file)
  const missing = scanned.missing ?? []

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
 * 主语纪律检查（2026-12-04 用户裁决：一个条目文件只用一个主语，别名只服务检索与小说话境）。
 *
 * 两种病：
 *  ① 时间自己：条目名之外还拿别名当正文的第二种写法（同一段里「天使 / 炽天使 / Seraph」混用）；
 *  ② 写串了：正文里出现**别的条目**的名字/别名 —— 这种多半是两个实体挤进了一篇。
 * 都是 warning（不阻断导出），但会进 workOrder，让 agent 自己改。
 */
function subjectHealth(context) {
  const db = context.db
  const conflicts = []
  const workOrder = []
  if (!db) return { conflicts, workOrder }
  const groupId = context.groupId
  let entries = []
  try {
    entries = dao.listEntries(db, { groupId })
  } catch {
    return { conflicts, workOrder }
  }
  const aliasOwner = new Map()
  const aliasesBySid = new Map()
  for (const entry of entries) {
    let aliases = []
    try {
      aliases = dao.listAliases(db, { groupId, sid: entry.sid })
    } catch {
      aliases = []
    }
    aliasesBySid.set(entry.sid, aliases)
    for (const alias of aliases) aliasOwner.set(alias, entry.name)
  }
  if (aliasOwner.size === 0) return { conflicts, workOrder }

  const countOf = (text, needle) => {
    if (!text || !needle) return 0
    let hits = 0
    let from = 0
    for (;;) {
      const at = text.indexOf(needle, from)
      if (at < 0) return hits
      hits += 1
      from = at + needle.length
    }
  }

  // 直接读盘：不走 parse 结果 —— 结构有错（如缺「用户原文」）的条目也要能查主语纪律
  const files = []
  const walk = (dir) => {
    let list = []
    try {
      list = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const item of list) {
      const abs = path.join(dir, item.name)
      if (item.isDirectory()) walk(abs)
      else if (/\.txt$/i.test(item.name)) files.push(abs)
    }
  }
  walk(context.dirs.docs)

  for (const file of files) {
    let text = ''
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const titleLine = text.split(/\r?\n/).find((line) => /^#\s+/.test(line)) ?? ''
    const title = titleLine.replace(/^#\s+/, '').trim()
    if (!title) continue
    const body = text.replace(titleLine, '')
    if (!body.trim()) continue
    const entry = entries.find((item) => item.name === title) ?? null

    // ① 自己的别名混进正文
    if (entry) {
      for (const alias of aliasesBySid.get(entry.sid) ?? []) {
        const hits = countOf(body, alias)
        if (hits === 0) continue
        const declared = body.includes(`（别名：${alias}）`) || body.includes(`(别名：${alias})`)
        if (hits > 1 || !declared) {
          conflicts.push({
            code: 'ALIAS_IN_BODY',
            name: title,
            alias,
            file: path.basename(file),
            message: `「${title}」正文里用了自己的别名「${alias}」（${hits} 次）—— 正文只用一个主语，别名留给检索与对话语境`,
          })
          workOrder.push({ name: title, action: 'single-subject', detail: `把正文里的「${alias}」改回条目名；需要交代俗称就写一次「${title}（别名：${alias}）」` })
        }
      }
    }

    // ② 正文里出现别的条目的别名
    for (const [alias, owner] of aliasOwner) {
      if (owner === title) continue
      if (countOf(body, alias) === 0) continue
      conflicts.push({
        code: 'ALIAS_CROSS_BODY',
        name: title,
        alias,
        owner,
        file: path.basename(file),
        message: `「${title}」正文里出现「${alias}」—— 那是「${owner}」的别名，确认是不是写串了，或拆成两条设定`,
      })
      workOrder.push({ name: title, action: 'split-or-fix', detail: `「${alias}」属于「${owner}」：要么改成条目名，要么把这段拆到「${owner}」` })
    }
  }
  return { conflicts, workOrder }
}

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

  const nameCache = new Map()
  const nameFor = (sid) => {
    if (nameCache.has(sid)) return nameCache.get(sid)
    const name = dao.getEntryBySid(db, sid)?.name ?? '（已不存在的条目）'
    nameCache.set(sid, name)
    return name
  }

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
    if (SYMMETRIC.includes(row.core)) continue
    if (!present.has(keyOf(row.target_sid, row.source_sid, row.core))) continue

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

  const crossGroup = crossGroupSameName(context)
  for (const item of crossGroup) {
    conflicts.push({ code: 'CROSS_GROUP_DUPLICATE', name: item.name, category: item.category, groups: item.groups })
    workOrder.push({
      name: item.name,
      action: 'merge-or-rename',
      detail: `这条设定在多个组里同名（${item.groups.join('、')}）：产物已按组各自落库，但交给别人或跨组比对时会混`,
    })
  }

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

  const graphHealth = relationsHealth(context)
  conflicts.push(...graphHealth.conflicts)
  workOrder.push(...graphHealth.workOrder)

  const aliasChecks = aliasHealth(context)
  conflicts.push(...aliasChecks.conflicts)
  workOrder.push(...aliasChecks.workOrder)

  const subjectChecks = subjectHealth(context)
  conflicts.push(...subjectChecks.conflicts)
  workOrder.push(...subjectChecks.workOrder)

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

