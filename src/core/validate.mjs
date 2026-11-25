// 校验（施工 §7 `wb_validate`）：确定性半边 + 语义工单。
//
// 分工：库能把"结构对不对、有没有来源、有没有同名"判死；**语义判断归 agent**。
// 所以这里输出两块：`deterministic`（可自动判定的结论）与 `workOrder`（给人/agent 的待办）。
import fs from 'node:fs'
import path from 'node:path'
import { scanShortdocs, renderScanReport, validateShortdoc, MAX_CHILDREN, MAX_SUB_DEPTH } from '../shortdoc.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { displayId } from './identity.mjs'
import { prepareForRead, scanDrift } from './reconcile.mjs'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'
import { roleResolverFor } from './sources.mjs'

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
    warnings: receiptWarnings,
    conflicts,
    workOrder,
    report: renderScanReport(scan),
  }
}
