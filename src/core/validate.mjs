// 校验（施工 §7 `wb_validate`）：确定性半边 + 语义工单。
//
// 分工：库能把"结构对不对、有没有来源、有没有同名"判死；**语义判断归 agent**。
// 所以这里输出两块：`deterministic`（可自动判定的结论）与 `workOrder`（给人/agent 的待办）。
import { scanShortdocs, renderScanReport, parseFileName, MAX_CHILDREN, MAX_SUB_DEPTH } from '../shortdoc.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { displayId } from './identity.mjs'
import { prepareForRead } from './reconcile.mjs'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'
import { roleResolverFor } from './sources.mjs'

export function validateWorldbook(context, { scope = 'chapter', sid = null, name = null, category = null, subPath = null, text = null, strictness = 'normal' } = {}) {
  if (!['entry', 'chapter'].includes(scope)) {
    throw wbError(CODES.INVALID_CONTENT, `scope 只能是 entry / chapter，收到：${scope}`, { hint: 'entry 校验一条；chapter 校验整个组。' })
  }
  if (!['normal', 'strict'].includes(strictness)) {
    throw wbError(CODES.INVALID_CONTENT, `strictness 只能是 normal / strict，收到：${strictness}`)
  }
  const strict = strictness === 'strict'
  prepareForRead(context)

  if (scope === 'entry') {
    const row = resolveOrThrow(context, { sid, name, category, subPath })
    const scan = scanShortdocs({ docsDir: context.dirs.docs, resolver: roleResolverFor(context) })
    const targetFile = row.file
    const errors = scan.errors.filter((line) => String(line).includes(targetFile.split('/').pop() ?? targetFile))
    const warnings = scan.warnings.filter((line) => String(line).includes(targetFile.split('/').pop() ?? targetFile))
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
    if (text !== null && text !== undefined) {
      const parsedName = parseFileName(`${row.file.split('/').pop()}`)
      if (!parsedName.ok) conflicts.push({ code: 'FILE_NAME', entry: row.name, message: parsedName.errors.join('；') })
    }
    return {
      scope,
      ref: { sid: row.sid, displayId: displayId(row), name: row.name, file: relPath(context, context.dirs.docs + '/' + row.file.split('/').pop()) },
      deterministic: { ok: errors.length === 0, errors: errors.length, warnings: warnings.length },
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
    conflicts,
    workOrder,
    report: renderScanReport(scan),
  }
}
