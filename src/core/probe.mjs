// 阶梯式权限探针（2026-12-02，第二维）。
//
// 第一维（proxy-guard）是"一律 deny"：agent 拿本地路径/grep 形状的检索词当参数 → NEEDS_KEY。
// 但"一律 deny"有个反效果：agent 查不到东西（名字记错了）时，连核对的机会都没有，
// 于是它开始**编**。第二维就是在同一个门禁里开出三档"只读查错"的窗：
//
//   L1（默认，0 次连续查询失败）：所有绕过形态一律拒。
//   L2（第 1 次失败后）：只放开 .txt / .db 这两种**只读目标**的路径与 grep 形状；整读仍拒。
//   L3（第 2 次失败后）：放开任意只读形态（含整读）。
//
// **底线（任何 Level 都不放）**：写意图 + 绕过形态 → 直接拒。写操作永远走结构化入口，
// 因为"绕过写"会断台账、绕开闸门、让 rev 失效 —— 这正是第一维存在的理由。
//
// **新设定豁免**：`create`（没有 sid）失败**不计数**，因此不降级、不触发放宽 ——
// 新建时名字里有错，该修的是它的 markdown，不是去翻库。这条由 unlock.mjs 的工具白名单
// 天然保证（write 类工具根本不在计数表里），probe 只在测试里显式钉一下。
//
// 插件层的边界（必须说清，别假装）：探针只能看**经过 wb_* 的参数**。宿主原生的
// `read_file` / `grep` / `pwsh` 不经过这里 —— 那些由 core/native-audit.mjs 计数（可见，不拦）。

import { unlockStatus, isUnlocked } from './unlock.mjs'

/** 写意图的动作名：只要命中，任何 Level 都按"底线"拒。 */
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

/** 工具缺省动作（`args.action` 没给时按工具自己的默认算）。 */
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

/** 这次调用是不是"想写"。 */
export function isWriteIntent(tool, args = {}) {
  const name = String(tool ?? '')
  const action = String(args?.action ?? DEFAULT_ACTION[name] ?? '').toLowerCase()
  return WRITE_ACTIONS.has(action)
}

/**
 * 当前会话的探针档位。
 * @param {object} context
 * @returns {{level: 1|2|3, failures: number, unlocked: boolean}}
 */
export function probeLevelOf(context) {
  const status = unlockStatus(context)
  const failures = Number(status.failures ?? 0)
  if (status.unlocked) return { level: 3, failures, unlocked: true }
  if (failures >= 2) return { level: 3, failures, unlocked: false }
  if (failures === 1) return { level: 2, failures, unlocked: false }
  return { level: 1, failures, unlocked: false }
}

/** L2 允许的目标：只有只读后缀（.txt / .db）与 grep 形状。 */
const READABLE_TARGET = /\.(txt|db)$/i

function readableAtL2(kind) {
  if (kind.kind === 'grep-command') return true
  if (kind.kind === 'bulk-dump') return false
  return READABLE_TARGET.test(String(kind.value ?? '').trim())
}

/**
 * 给一次「被判定为绕过」的调用定夺。
 * @param {{level:number, tool:string, args:object, kinds:Array, hasKey:boolean}} input
 * @returns {{action:'allow'|'deny', reason:string, level:number, warning?:string}}
 */
export function probeVerdict({ level, tool, args = {}, kinds = [], hasKey = false } = {}) {
  // 底线：写意图 + 绕过形态，任何 Level 都拒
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

/**
 * 人话解释当前档位（回执与 hint 共用一份，别两处各写）。
 */
export function describeLevel(level, failures, threshold = 2) {
  const need = Math.max(0, threshold - failures)
  if (level === 3) return '探针已在 L3：只读查错全放开（写操作仍然拒）。'
  if (level === 2) return `探针在 L2：只放开 .txt / .db 的只读核对；再失败 ${need} 次到 L3。`
  return `探针在 L1：绕过传参的调用一律拒；再失败 ${need} 次会放宽到 L2。`
}

export { isUnlocked }
