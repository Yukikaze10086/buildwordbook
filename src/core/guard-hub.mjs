// 工具面准入（原「准入中枢」，2026-12-03 收缩）。
//
// 只回答一件事：**这次 agent 调用准不准** —— 代理层门禁 / 阶梯探针 / 写底线。
// 写路径的票与锁**不在这里**：它们是资源的生命周期（claimTicket / releaseTicket 在
// core/tickets.mjs），必须在写入口里成对调用；做成"中枢导出"只会多一层名字。
// 2026-12-03 用户裁决：删掉 claimEntry / settleEntry / inspectReason / snapshot 四个空壳。
import { assertProxyAllowed, rememberProxyWarnings } from './proxy-guard.mjs'
import { noteUnlockUsed } from './unlock.mjs'

/**
 * 工具调用准入（**只对 agent 会话生效**；面板/脚本没有"传参失败自我修正"这回事）。
 *
 * @param {object} context
 * @param {{tool?:string, args?:object, sessionId?:string|null}} input
 *   sessionId 必须由调用方从 **exec** 里取（exec.agent.session.header.id），不能用 context.sessionId。
 * @returns {{verdict:object, unlocked:object|null, warnings:object[]}|null} null = 不受门禁约束
 */
export function admit(context, { tool = '', args = {}, sessionId = null } = {}) {
  if (!sessionId) return null
  const bypass = assertProxyAllowed(context, { tool, args })
  rememberProxyWarnings(context, bypass.warnings ?? [])
  if (bypass.unlocked) noteUnlockUsed(context, { tool })
  return bypass
}
