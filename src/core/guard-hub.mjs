// 准入中枢（Guard Hub，2026-12-02）：所有守卫结论的唯一汇总点。
//
// **为什么叫"准入中枢"而不是"路由"**：路由要做的事是"选一个处理器然后分发"；
// 这一层不做分发，它只回答三件事 ——
//   ① 这次调用**准不准**（代理层门禁 / 阶梯探针 / 写底线）；
//   ② 要等的话**排第几**（按文件的工作票）；
//   ③ 这次被哪些守卫看过、留下了什么**结论**（警告、档位、计数）。
//
// 因此这里是"闸口"而不是"路由"：它不改调用目标，只决定放行方式。
//
// 12 族守卫分布在各自模块里（proxy-guard / probe / tickets / reason / native-audit …），
// 但**调用方只认识这一个入口**：工具面走 `admit()` / `settle()`，写路径走 `claimEntry()` /
// `settleEntry()`，状态面走 `snapshot()`。这样"守卫有几族"对上层是隐藏的 —— 加一族不用改 5 个调用点。

import { assertProxyAllowed, rememberProxyWarnings } from './proxy-guard.mjs'
import { noteUnlockUsed } from './unlock.mjs'
import { claimTicket, releaseTicket, ticketStatus } from './tickets.mjs'
import { reasonQuality } from './reason.mjs'
import { auditForContext } from './native-audit.mjs'

/**
 * 工具调用准入（**只对 agent 会话生效**；面板/脚本没有"传参失败自我修正"这回事）。
 *
 * `sessionId` 必须由调用方从 **exec** 里取（`exec.agent.session.header.id`），
 * 不能用 `context.sessionId`：面板请求也带着工作区会话，但它是人在操作，不该被门禁拦。
 * @returns {{verdict:object, unlocked:object|null, warnings:object[]}|null} null = 不受门禁约束
 */
export function admit(context, { tool = '', args = {}, sessionId = null } = {}) {
  if (!sessionId) return null
  const bypass = assertProxyAllowed(context, { tool, args })
  rememberProxyWarnings(context, bypass.warnings ?? [])
  // 钥匙被用来读原始文件 → 落盘留痕（只进回执的话事后查不到）
  if (bypass.unlocked) noteUnlockUsed(context, { tool })
  return bypass
}

/**
 * 写入口的票：领票 / 核销。把"票"从写模块里挪出来，是为了让"等多久、排第几"只有一个出口。
 * @returns {{granted:boolean, ticketId:string|null, queuePosition:number, holder:object|null, recent:object|null}}
 */
export function claimEntry(context, { fileRel, sessionId = null, targetName = null } = {}) {
  return claimTicket({ context, fileRel, sessionId: String(sessionId ?? context?.sessionId ?? 'default'), targetName })
}

export function settleEntry(context, options = {}) {
  return releaseTicket({ context, ...options })
}

/** 理由质量（只警告不拦）：上层不必知道判定规则。 */
export function inspectReason(reason) {
  return reasonQuality(reason)
}

/**
 * 状态快照：当前票与人（我持有/我排队/全局持有者，含 cwd）+ 原生访问计数。
 * `wb_status` 与面板诊断都从这里取，避免两处各算一遍。
 */
export function snapshot(context) {
  return {
    tickets: ticketStatus({ context, sessionId: context?.sessionId ?? null }),
    nativeAccess: auditForContext(context),
  }
}
