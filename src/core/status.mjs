// 工作区状态（`wb_status`）：一眼回答"现在有几条、哪些组、产物出没出、下一步该干什么"。
//
// 为什么让 agent 也需要它：全自动托管的场景里，agent 没有面板可看；它必须能自己判断
// "清单确认了没有 / 该写还是该导出 / 哪个能力是关的"。这些都是**事实**，不该靠猜。
import fs from 'node:fs'
import path from 'node:path'
import * as dao from '../store/dao.mjs'
import { groupOptions } from './groups.mjs'
import { readFeatures } from './features.mjs'

export function workspaceStatus(context) {
  const db = context.db
  const gid = context.groupId
  const counts = db
    ? {
        entries: dao.countEntries(db, { groupId: gid }).total ?? dao.countEntries(db, { groupId: gid }),
        all: dao.countEntries(db, { groupId: null }),
      }
    : null
  const groups = db
    ? groupOptions(db, { includeArchived: true }).map((row) => ({
        ...row,
        entries: db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL').get(row.gid)?.n ?? 0,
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
  else next = '成品已出：继续增量（wb_search{status:"new"} 找新增来源）或 wb_export_book 重新导出。'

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
