// 工作区状态（`wb_status`）：一眼回答"现在有几条、哪些组、产物出没出、下一步该干什么"。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-status
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import * as dao from '../store/dao.mjs'
import { groupOptions } from './groups.mjs'
import { groupCountsV2 } from './groups-v2.mjs'
import { readFeatures } from './features.mjs'
import { warn } from './envelope.mjs'
import { auditForContext } from './native-audit.mjs'
import { ticketStatus } from './tickets.mjs'

export function workspaceStatus(context) {
  const db = context.db
  const gid = context.groupId

  let counts = null
  let groups = []
  if (context.layout === 'v2') {
    const stats = groupCountsV2(context)
    counts = { entries: stats.current, all: stats.all }
    groups = stats.rows.map(({ gid, name, dir, archived, entries }) => ({ gid, name, dir, archived, entries }))
  } else {
    counts = db ? { entries: dao.groupCounts(db, gid).entries, all: dao.countEntries(db, { groupId: null }) } : null
    groups = db
      ? groupOptions(db, { includeArchived: true }).map((row) => ({
          ...row,
          entries: dao.countEntries(db, { groupId: row.gid }),
        }))
      : []
  }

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

  const structureLostAt = db ? dao.getMeta(db, 'structure_lost_at') : null

  const nativeAccess = auditForContext(context)
  const warnings = []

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

  let next = null
  if (!pipeline.hasManifest) next = '还没有确认过的来源：请用户在面板「载入」里生成清单并提交确认（工具面不替人挑选来源）。'
  else if (!counts || Number(counts.entries) === 0) next = '来源已确认但还没有条目：wb_list 看空目录 → wb_write{action:"create"} 建第一条。'
  else if (!products.book) next = '条目有了、成品还没出：wb_validate{scope:"chapter"} 过一遍，再 wb_export_book{format:"html"}。'

  else next = '成品已出：继续增量（wb_search{mode:"index"} 看目录，再对着清单里还没落成条目的来源补写）或 wb_export_book 重新导出。'

  return {
    cwd: context.cwd,
    group: gid,
    counts,
    groups,
    products,
    pipeline,
    features,

    structure: { state: structureLostAt ? 'lost' : 'ok', lostAt: structureLostAt },

    allowed: Object.entries(features).filter(([, on]) => on === true).map(([key]) => key),

    panel: context.config?.panelRoute ?? null,

    nativeAccess,

    tickets: ticketStatus({ context, sessionId: context.sessionId ?? null }),
    warnings,
    next,
  }
}
