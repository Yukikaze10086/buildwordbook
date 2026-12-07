// 阶梯式权限探针（2026-12-02，第二维）。
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import { unlockStatus, isUnlocked } from './unlock.mjs'

const WRITE_ACTIONS = new Set([
  'create',
  'update',
  'section',
  'append',
  'variant',
  'move',
  'move-batch',
  'merge',
  'delete',
  'restore',
  'link',
  'unlink',
  'archive',
  'rename',
  'export',
  'rebuild-mentions',
])

const DEFAULT_ACTION = {
  wb_write: 'create',
  wb_move: 'move',
  wb_delete: 'delete',
  wb_restore: 'restore',
  wb_groups: 'list',
  wb_graph_link: 'link',
  wb_export_book: 'export',
  wb_export_mindmap: 'export',
  wb_export_graph: 'export',
}

export function isWriteIntent(tool, args = {}) {
  const name = String(tool ?? '')
  const action = String(args?.action ?? DEFAULT_ACTION[name] ?? '').toLowerCase()
  return WRITE_ACTIONS.has(action)
}

export function probeLevelOf(context) {
  const status = unlockStatus(context)
  const failures = Number(status.failures ?? 0)
  if (status.unlocked) return { level: 3, failures, unlocked: true }
  if (failures >= 2) return { level: 3, failures, unlocked: false }
  if (failures === 1) return { level: 2, failures, unlocked: false }
  return { level: 1, failures, unlocked: false }
}

const READABLE_TARGET = /\.(txt|db)$/i

function readableAtL2(kind) {
  if (kind.kind === 'grep-command') return true
  if (kind.kind === 'bulk-dump') return false
  return READABLE_TARGET.test(String(kind.value ?? '').trim())
}

export function probeVerdict({ level, tool, args = {}, kinds = [], hasKey = false } = {}) {

  if (isWriteIntent(tool, args)) {
    return { action: 'deny', reason: 'write-bypass', level, warning: 'PROBE_WRITE_BLOCKED' }
  }
  if (level >= 3) return { action: 'allow', reason: 'level-3-read', level, warning: 'PROBE_RELAXED' }
  if (level === 2) {
    const allowed = kinds.every((kind) => readableAtL2(kind))
    return allowed
      ? { action: 'allow', reason: 'level-2-readonly', level, warning: 'PROBE_RELAXED' }
      : { action: 'deny', reason: 'level-2-not-readonly', level }
  }
  return { action: 'deny', reason: 'level-1', level }
}

export function describeLevel(level, failures, threshold = 2) {
  const need = Math.max(0, threshold - failures)
  if (level === 3) return '探针已在 L3：只读查错全放开（写操作仍然拒）。'
  if (level === 2) return `探针在 L2：只放开 .txt / .db 的只读核对；再失败 ${need} 次到 L3。`
  return `探针在 L1：绕过传参的调用一律拒；再失败 ${need} 次会放宽到 L2。`
}

export { isUnlocked }
