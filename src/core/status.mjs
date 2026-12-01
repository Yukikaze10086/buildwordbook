// 工作区状态（`wb_status`）：一眼回答"现在有几条、哪些组、产物出没出、下一步该干什么"。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-status

import fs from 'node:fs'
import path from 'node:path'
import * as dao from '../store/dao.mjs'
import { groupOptions } from './groups.mjs'
import { readFeatures } from './features.mjs'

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
    /** 本次会话能做什么，取决于能力开关 —— 明确列出来，agent 不必试探性调用 */
    allowed: Object.entries(features).filter(([, on]) => on === true).map(([key]) => key),
    /**
     * 面板通道的自我报告（2026-11-27）。
     * 面板打不开时，用户只能看到"数据没加载到"；这里把"路由注册成功/失败原因"直接摆进 wb_status，
     * 一条工具调用就能判断是路由没挂上（宿主 200 回 HTML）还是别的问题。
     */
    panel: context.config?.panelRoute ?? null,
    next,
  }
}
