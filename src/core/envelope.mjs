// 回执与错误码：施工 §8 那张表的唯一落点。
//
// 统一形状：{ ok, action, code?, message?, hint?, data?, warnings[], provenance? }
// 硬规则：错误必须带"下一步"，不能只骂人。每个码的 `hint` 由调用点补，这里只保证字段齐全。
export const CODES = Object.freeze({
  INVALID_NAME: 'INVALID_NAME',
  INVALID_CONTENT: 'INVALID_CONTENT',
  AMBIGUOUS: 'AMBIGUOUS',
  DUPLICATE_NAME: 'DUPLICATE_NAME',
  NOT_FOUND: 'NOT_FOUND',
  NEEDS_DRAFT: 'NEEDS_DRAFT',
  REV_CONFLICT: 'REV_CONFLICT',
  UNPARSABLE_TXT: 'UNPARSABLE_TXT',
  TOO_LARGE: 'TOO_LARGE',
  LOCKED: 'LOCKED',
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
  INTERNAL_ERROR: 'INTERNAL_ERROR',
})

/** 带 code 的异常：core 内部用 throw，工具层再翻成回执。 */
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
  return w
}

/** 把任意异常翻成回执。INTERNAL_ERROR 只给摘要，**不给 agent 堆栈**。 */
export function toReceipt(action, error) {
  if (error instanceof WbError) return error.toReceipt(action)
  return fail(action, CODES.INTERNAL_ERROR, String(error?.message ?? error).slice(0, 500), {
    hint: '这是兜底错误：先看 warnings 与 hints；仍不行就把这条 message 原样反馈给插件维护者。',
  })
}
