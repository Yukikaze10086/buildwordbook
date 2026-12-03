// 回执与错误码：施工 §8 那张表的唯一落点。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-envelope

export const CODES = Object.freeze({
  INVALID_NAME: 'INVALID_NAME',
  INVALID_CONTENT: 'INVALID_CONTENT',
  AMBIGUOUS: 'AMBIGUOUS',
  DUPLICATE_NAME: 'DUPLICATE_NAME',
  NOT_FOUND: 'NOT_FOUND',
  NEEDS_DRAFT: 'NEEDS_DRAFT',
  /** 绕过传参直接读本地文件，且本会话还没有钥匙（连续 2 次传参查询失败后会发）。 */
  NEEDS_KEY: 'NEEDS_KEY',
  FIDELITY_LOSS: 'FIDELITY_LOSS',
  REV_CONFLICT: 'REV_CONFLICT',
  UNPARSABLE_TXT: 'UNPARSABLE_TXT',
  TOO_LARGE: 'TOO_LARGE',
  LOCKED: 'LOCKED',
  /** 这个文件的工作票被另一个会话持有（排队中；票按**文件**发，不按工作区整把锁）。 */
  TICKET_HELD: 'TICKET_HELD',
  /**
   * 控制面文件（票簿/钥匙/绑定/面板设置）没有安全位置：缺 dataDir，或 dataDir 落在工作区内。
   * 2026-12-03：不回退到工作区 —— 工作区是 workspace-write，agent 能改票伪造写入权。
   */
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
  /** 库来自更新的插件版本：必须拒绝，不能半读半写（I8，2026-12-03）。 */
  SCHEMA_TOO_NEW: 'SCHEMA_TOO_NEW',
  /** 别名与别的条目名/别名撞了（I1，2026-12-03）。 */
  ALIAS_CONFLICT: 'ALIAS_CONFLICT',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
})

/**
 * 警告码表：`warnings[]` 里**允许**出现的 code。
 *
 * 为什么单独列一张表：警告是"附注"不是契约，散在各处写字符串，改一个字母调用方就认不出；
 * 有了这张表，`warn()` 才能对没登记的码打 `unknown:true`（P1-12）。
 *
 * 注意 `INDEX_STALE` 既是错误码 `CODES.INDEX_STALE` 也是警告码 —— 历史遗留：
 * 它早期只当错误码用，后来"索引落后但仍能读"改成了非阻断的警告。两边都保留，
 * 不要因为"看起来重复"删掉其中一个。
 */
export const WARNING_CODES = Object.freeze({
  // 索引 / 条目文档
  INDEX_STALE: 'INDEX_STALE',
  UNINDEXED: 'UNINDEXED',
  READ_FAIL: 'READ_FAIL',
  NO_REVISION: 'NO_REVISION',
  SCAN_WARNINGS: 'SCAN_WARNINGS',
  // 写入 / 追加 / 删除 / 恢复
  BASE_REV_IGNORED: 'BASE_REV_IGNORED',
  REVIVED: 'REVIVED',
  STALE_FILE: 'STALE_FILE',
  NO_CHANGE: 'NO_CHANGE',
  EMPTY_APPEND: 'EMPTY_APPEND',
  CASCADE_DELETED: 'CASCADE_DELETED',
  RELATIONS_LOST: 'RELATIONS_LOST',
  /** 2026-12-02：`reason` 只有「更新 / 修改 / 修一下」这类空话 —— 警告，不拦。 */
  REASON_THIN: 'REASON_THIN',
  // 工作区 / 会话 / 组
  WORKSPACE_INFERRED: 'WORKSPACE_INFERRED',
  WORKSPACE_FROM_CACHE: 'WORKSPACE_FROM_CACHE',
  BINDING_UNAVAILABLE: 'BINDING_UNAVAILABLE',
  GROUP_AUTO_BOUND: 'GROUP_AUTO_BOUND',
  FEATURES_BROKEN: 'FEATURES_BROKEN',
  // 扫描范围
  PARTIAL_SCOPE: 'PARTIAL_SCOPE',
  /**
   * 2026-12-03（I6）：库是**新建的**、而盘上本来就有条目 —— 说明结构（别名/关系/时间线/台账）丢过。
   * 「删库不丢条目」改为「正文可重建，结构丢失必须可见」。
   */
  STRUCTURE_LOST: 'STRUCTURE_LOST',
  /** 别名指向的条目不存在/已删（I1）。 */
  ALIAS_DANGLING: 'ALIAS_DANGLING',
  // 代理层守卫（2026-12-01）：agent 绕过 wb_* 直接动本地文件时劝回结构化传参
  /** 这次原始读取是拿钥匙放行的（留痕，但不拦）。 */
  UNLOCK_USED: 'UNLOCK_USED',
  /** 传参查询失败次数已累计，回执里提示还差几次就能拿钥匙。 */
  UNLOCK_PENDING: 'UNLOCK_PENDING',
  /**
   * 2026-12-02：会话日志里数到 agent 用**原生 read / pwsh** 动受管目录的次数超阈值。
   * 插件层拦不住宿主工具，但至少要让它"看得见"（wb_status.data.nativeAccess + 诊断流水）。
   */
  NATIVE_ACCESS_HIGH: 'NATIVE_ACCESS_HIGH',
  /** 2026-12-02（缺口 1）：原生工具**写**受管目录（write/edit/pwsh 写动作）—— 一次即告警。 */
  NATIVE_WRITE_HIGH: 'NATIVE_WRITE_HIGH',
  /**
   * 2026-12-02：阶梯式权限探针放宽了（L2 只放 .txt/.db 只读核对，L3 放任意只读）。
   * 留痕用：这次绕过没被拒，但它是"只读查错"窗口，不是通行证。
   */
  PROBE_RELAXED: 'PROBE_RELAXED',
  /** 写意图 + 绕过形态：任何 Level 都拒（底线）。 */
  PROBE_WRITE_BLOCKED: 'PROBE_WRITE_BLOCKED',
  /** 同一设定名 30 分钟内被别人改过，且内容不同 → 先读再合并。 */
  TICKET_CONFLICT: 'TICKET_CONFLICT',
  /** 同一设定名 30 分钟内被别人写过，但内容相同 → 只提示"可能重复"。 */
  TICKET_DUPLICATE: 'TICKET_DUPLICATE',
  // 两段式（先拆解后聚合）
  TWO_PHASE_OK: 'TWO_PHASE_OK',
  FIDELITY_GAP: 'FIDELITY_GAP',
  NO_OMISSION_NOTE: 'NO_OMISSION_NOTE',
  TWO_PHASE_GAP: 'TWO_PHASE_GAP',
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
  /**
   * 「下一步」统一到 `data.next`（2026-11-27）。
   *
   * 历史上这个语义散在四个键位：顶层 `hint`（怎么重试）、`data.hint`、
   * `data.next`、`data.note` —— 模型要试四个键才找得到。这里**不动原来的键**
   * （已有调用方在读），只补一个 `next` 别名，新写的工具一律指 `next`。
   */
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
  // 没登记的码**只标记不抛错**：warning 是附注，抛错会把本来能跑通的读/写整条炸掉
  if (!Object.prototype.hasOwnProperty.call(WARNING_CODES, code)) w.unknown = true
  return w
}

/** 把任意异常翻成回执。INTERNAL_ERROR 只给摘要，**不给 agent 堆栈**。 */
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

// 钉住时钟：只影响台账/事件时间，不影响文件 mtime。
export function nowIso() {
  const raw = String(process.env.WB_FAULT ?? '')
  const match = /^clock=(.+)$/.exec(raw)
  if (match) {
    const pinned = new Date(match[1])
    if (!Number.isNaN(pinned.getTime())) return pinned.toISOString()
  }
  return new Date().toISOString()
}


