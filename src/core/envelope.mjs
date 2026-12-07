// 回执与错误码：施工 §8 那张表的唯一落点。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-envelope
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

export const CODES = Object.freeze({
  INVALID_NAME: 'INVALID_NAME',
  INVALID_CONTENT: 'INVALID_CONTENT',
  AMBIGUOUS: 'AMBIGUOUS',
  DUPLICATE_NAME: 'DUPLICATE_NAME',
  NOT_FOUND: 'NOT_FOUND',
  NEEDS_DRAFT: 'NEEDS_DRAFT',

  NEEDS_KEY: 'NEEDS_KEY',
  FIDELITY_LOSS: 'FIDELITY_LOSS',
  REV_CONFLICT: 'REV_CONFLICT',
  UNPARSABLE_TXT: 'UNPARSABLE_TXT',
  TOO_LARGE: 'TOO_LARGE',
  LOCKED: 'LOCKED',

  TICKET_HELD: 'TICKET_HELD',

  CONTROL_DIR_UNSAFE: 'CONTROL_DIR_UNSAFE',
  INDEX_STALE: 'INDEX_STALE',
  FEATURE_DISABLED: 'FEATURE_DISABLED',
  WORKSPACE_UNRESOLVED: 'WORKSPACE_UNRESOLVED',
  GROUP_REQUIRED: 'GROUP_REQUIRED',
  GROUP_FORBIDDEN: 'GROUP_FORBIDDEN',
  HAS_CHILDREN: 'HAS_CHILDREN',
  INVALID_RELATION: 'INVALID_RELATION',
  CROSS_GROUP_RELATION: 'CROSS_GROUP_RELATION',
  NO_TIMESTAMP_SOURCE: 'NO_TIMESTAMP_SOURCE',
  PARTIAL_SCOPE: 'PARTIAL_SCOPE',
  SCHEMA_TOO_OLD: 'SCHEMA_TOO_OLD',

  SCHEMA_TOO_NEW: 'SCHEMA_TOO_NEW',

  ALIAS_CONFLICT: 'ALIAS_CONFLICT',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
})

export const WARNING_CODES = Object.freeze({

  INDEX_STALE: 'INDEX_STALE',
  UNINDEXED: 'UNINDEXED',
  READ_FAIL: 'READ_FAIL',
  NO_REVISION: 'NO_REVISION',
  SCAN_WARNINGS: 'SCAN_WARNINGS',

  BASE_REV_IGNORED: 'BASE_REV_IGNORED',
  LEGACY_ARG: 'LEGACY_ARG',
  REVIVED: 'REVIVED',
  STALE_FILE: 'STALE_FILE',
  NO_CHANGE: 'NO_CHANGE',
  EMPTY_APPEND: 'EMPTY_APPEND',
  CASCADE_DELETED: 'CASCADE_DELETED',
  RELATIONS_LOST: 'RELATIONS_LOST',

  REASON_THIN: 'REASON_THIN',

  WORKSPACE_INFERRED: 'WORKSPACE_INFERRED',
  WORKSPACE_FROM_CACHE: 'WORKSPACE_FROM_CACHE',
  BINDING_UNAVAILABLE: 'BINDING_UNAVAILABLE',
  GROUP_AUTO_BOUND: 'GROUP_AUTO_BOUND',
  FEATURES_BROKEN: 'FEATURES_BROKEN',

  PARTIAL_SCOPE: 'PARTIAL_SCOPE',

  STRUCTURE_LOST: 'STRUCTURE_LOST',

  ALIAS_DANGLING: 'ALIAS_DANGLING',

  UNLOCK_USED: 'UNLOCK_USED',

  UNLOCK_PENDING: 'UNLOCK_PENDING',

  NATIVE_ACCESS_HIGH: 'NATIVE_ACCESS_HIGH',

  NATIVE_WRITE_HIGH: 'NATIVE_WRITE_HIGH',

  PROBE_RELAXED: 'PROBE_RELAXED',

  PROBE_WRITE_BLOCKED: 'PROBE_WRITE_BLOCKED',

  TICKET_CONFLICT: 'TICKET_CONFLICT',

  TICKET_DUPLICATE: 'TICKET_DUPLICATE',

  TWO_PHASE_OK: 'TWO_PHASE_OK',
  FIDELITY_GAP: 'FIDELITY_GAP',
  NO_OMISSION_NOTE: 'NO_OMISSION_NOTE',
  TWO_PHASE_GAP: 'TWO_PHASE_GAP',
})

export class WbError extends Error {
  constructor(code, message, { hint = '', data = null, warnings = [] } = {}) {
    super(message)
    this.name = 'WbError'
    this.code = code
    this.hint = hint
    this.data = data
    this.warnings = warnings
  }
  toReceipt(action) {
    return fail(action, this.code, this.message, { hint: this.hint, data: this.data, warnings: this.warnings })
  }
}

export function wbError(code, message, options) {
  return new WbError(code, message, options)
}

export function ok(action, data = null, { warnings = [], provenance, hint = '' } = {}) {
  const receipt = { ok: true, action }
  if (data !== null && data !== undefined) receipt.data = data
  if (hint) receipt.hint = hint
  receipt.warnings = warnings
  if (provenance) receipt.provenance = provenance

  if (receipt.data && typeof receipt.data === 'object' && receipt.data.next === undefined) {
    const next = receipt.data.note ?? receipt.data.hint
    if (typeof next === 'string' && next) receipt.data.next = next
  }
  return receipt
}

export function fail(action, code, message, { hint = '', data = null, warnings = [] } = {}) {
  const receipt = { ok: false, action, code, message }
  if (hint) receipt.hint = hint
  if (data !== null && data !== undefined) receipt.data = data
  receipt.warnings = warnings
  return receipt
}

export function warn(code, message, at = null) {
  const w = { code, message }
  if (at) w.at = at

  if (!Object.prototype.hasOwnProperty.call(WARNING_CODES, code)) w.unknown = true
  return w
}

export function toReceipt(action, error) {
  if (error instanceof WbError) return error.toReceipt(action)
  return fail(action, CODES.INTERNAL_ERROR, String(error?.message ?? error).slice(0, 500), {
    hint: '这是兜底错误：先看 warnings 与 hints；仍不行就把这条 message 原样反馈给插件维护者。',
  })
}

/* ────────────── 故障注入与时钟（2026-12-03 自 core/fault.mjs 并入） ──────────────
 *
 * 为什么并入这里：`nowIso()` 被 lock / ledger / reconcile / remove / write / graph 六处调用，
 * 而它们**全都已经 import 本文件**（错误码是必经之路）。单独一个 30 行的 fault.mjs 只多一跳。
 *
 * 用法不变（施工 R2 · M-12 / M-13 / M-16）：
 *   WB_FAULT=db-fail|fs-fail|txt-write|lock-hold   注入一次故障
 *   WB_FAULT=clock=2026-12-03T00:00:00Z            钉住台账/事件时间（不影响文件 mtime）
 */

const FLAGS = new Set(['db-fail', 'lock-hold', 'fs-fail', 'txt-write'])

export function faultOf() {
  const raw = String(process.env.WB_FAULT ?? '').trim()
  if (!raw) return null
  const [flag] = raw.split('=')
  return FLAGS.has(flag) ? flag : null
}

export function faulted(flag, message = 'fault injected') {
  if (faultOf() !== flag) return
  const error = new Error(`${message} (WB_FAULT=${flag})`)
  error.code = 'WB_FAULT'
  error.fault = flag
  throw error
}

export function nowIso() {
  const raw = String(process.env.WB_FAULT ?? '')
  const match = /^clock=(.+)$/.exec(raw)
  if (match) {
    const pinned = new Date(match[1])
    if (!Number.isNaN(pinned.getTime())) return pinned.toISOString()
  }
  return new Date().toISOString()
}

