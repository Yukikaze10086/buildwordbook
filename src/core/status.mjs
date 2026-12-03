// 工作区状态（`wb_status`）：一眼回答"现在有几条、哪些组、产物出没出、下一步该干什么"。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-status

import fs from 'node:fs'
import path from 'node:path'
import * as dao from '../store/dao.mjs'
import { groupOptions } from './groups.mjs'
import { readFeatures } from './features.mjs'
import { warn } from './envelope.mjs'
import { auditForContext } from './native-audit.mjs'
import { ticketStatus } from './tickets.mjs'

export function workspaceStatus(context) {
  const db = context.db
  const gid = context.groupId
  /**
   * 计数一律走 dao（2026-12-01）。
   *
   * 这里原来有两处裸 SQL，还有一处 `countEntries(...).total ?? countEntries(...)` ——
   * countEntries 返回的是 number，`.total` 永远是 undefined，于是**每次都多查一次库**，
   * 纯属历史残留。现在同一口径只在 dao.groupCounts / dao.countEntries 里。
   */
  const counts = db ? { entries: dao.groupCounts(db, gid).entries, all: dao.countEntries(db, { groupId: null }) } : null
  const groups = db
    ? groupOptions(db, { includeArchived: true }).map((row) => ({
        ...row,
        entries: dao.countEntries(db, { groupId: row.gid }),
      }))
    : []

  const products = {
    book: ['世界书.html', '世界书.json'].some((name) => fs.existsSync(path.join(context.dirs.results, name))),
    mindmap: fs.existsSync(path.join(context.dirs.results, '世界书思维导图.html')),
    graph: fs.existsSync(path.join(context.dirs.results, '知识图谱.html')),
  }
  const inventoryFile = path.join(context.paths.logs, '清单.json')
  const manifestFile = path.join(context.paths.logs, '来源清单.json')
  const pipeline = {
    hasInventory: fs.existsSync(inventoryFile),
    hasManifest: fs.existsSync(manifestFile),
  }
  const { features } = readFeatures(context.paths.features)
  /** I6（2026-12-03）：结构是否丢过 —— reconcile 在首次重建时把时间写进 meta。 */
  const structureLostAt = db ? dao.getMeta(db, 'structure_lost_at') : null

  /**
   * 原生访问统计（2026-12-02，E1）：数 agent 用宿主原生 read/grep/pwsh 碰受管目录的次数。
   *
   * 代理层门禁只看得见 `wb_*` 的参数，看不见原生工具；这里把"绕过"变成**可见的计数**：
   * 起过阈值就带一条 NATIVE_ACCESS_HIGH 警告（不拦），并附最近几条样本供人判断。
   */
  const nativeAccess = auditForContext(context)
  const warnings = []
  /**
   * 缺口 1（2026-12-02）：**原生写**受管目录 —— 一次就是越权。
   * 插件拦不住宿主工具，但必须让"有人绕过台账改了 txt"这件事立刻可见。
   */
  if (nativeAccess?.writeHigh) {
    const counts = nativeAccess.counts ?? {}
    warnings.push(
      warn(
        'NATIVE_WRITE_HIGH',
        `本次会话有 ${counts.writeManaged} 次原生工具（write/edit/pwsh 写动作）直接改受管目录，` +
          '这些写入没有台账、没有 rev、没有保真校验 —— 删改在台账里是不可见的。' +
          (counts.writeSamples?.length ? `样例：${counts.writeSamples.slice(0, 2).join('；')}` : ''),
      ),
    )
  }
  if (nativeAccess?.high) {
    const counts = nativeAccess.counts ?? {}
    warnings.push(
      warn(
        'NATIVE_ACCESS_HIGH',
        `本次会话有 ${counts.managed} 次原生工具（read ${counts.readManaged} / shell ${counts.shellManaged}）直接碰到受管目录，` +
          `超过阈值 ${nativeAccess.threshold}。这些调用没有锁、没有台账、rev 不参与三判 —— 删减会不可见。` +
          (counts.samples?.length ? `最近样本：${counts.samples.slice(0, 2).join('；')}` : ''),
      ),
    )
  }

  /** 下一步建议：按"最卡住人的那一环"给一条，而不是列一堆 */
  let next = null
  if (!pipeline.hasManifest) next = '还没有确认过的来源：请用户在面板「载入」里生成清单并提交确认（工具面不替人挑选来源）。'
  else if (!counts || Number(counts.entries) === 0) next = '来源已确认但还没有条目：wb_list 看空目录 → wb_write{action:"create"} 建第一条。'
  else if (!products.book) next = '条目有了、成品还没出：wb_validate{scope:"chapter"} 过一遍，再 wb_export_book{format:"html"}。'
  // 指路必须是**能直接跑通**的调用：`wb_search` 的 schema 里没有 `status` 参数
  // （`new`/`history` 是清单里的字段，不是搜索参数），写 `wb_search{status:"new"}`
  // 只会回 INVALID_CONTENT，把 agent 带进死胡同。看目录用 `mode:"index"`。
  else next = '成品已出：继续增量（wb_search{mode:"index"} 看目录，再对着清单里还没落成条目的来源补写）或 wb_export_book 重新导出。'

  return {
    cwd: context.cwd,
    group: gid,
    counts,
    groups,
    products,
    pipeline,
    features,
    /** 正文可重建，结构不可：如实说结构状态（I6，2026-12-03） */
    structure: { state: structureLostAt ? 'lost' : 'ok', lostAt: structureLostAt },
    /** 本次会话能做什么，取决于能力开关 —— 明确列出来，agent 不必试探性调用 */
    allowed: Object.entries(features).filter(([, on]) => on === true).map(([key]) => key),
    /**
     * 面板通道的自我报告（2026-11-27）。
     * 面板打不开时，用户只能看到"数据没加载到"；这里把"路由注册成功/失败原因"直接摆进 wb_status，
     * 一条工具调用就能判断是路由没挂上（宿主 200 回 HTML）还是别的问题。
     */
    panel: context.config?.panelRoute ?? null,
    /** 原生访问计数（agent 用 read/pwsh 绕过代理层的次数；插件拦不住，但让人看得见） */
    nativeAccess,
    /**
     * 工作票快照（2026-12-02）：我持有的票 / 我排的队 / 全局持有者（含 cwd）。
     * 这样 B 不用猜"我到底还要不要等"——一条 wb_status 就能看到自己的位置。
     */
    tickets: ticketStatus({ context, sessionId: context.sessionId ?? null }),
    warnings,
    next,
  }
}
