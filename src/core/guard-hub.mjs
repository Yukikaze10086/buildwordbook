// 工具面准入（原「准入中枢」，2026-12-03 收缩）。
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import { assertProxyAllowed, rememberProxyWarnings } from './proxy-guard.mjs'
import { noteUnlockUsed } from './unlock.mjs'

export function admit(context, { tool = '', args = {}, sessionId = null } = {}) {
  if (!sessionId) return null
  const bypass = assertProxyAllowed(context, { tool, args })
  rememberProxyWarnings(context, bypass.warnings ?? [])
  if (bypass.unlocked) noteUnlockUsed(context, { tool })
  return bypass
}
