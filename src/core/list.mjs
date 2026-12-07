// 目录视图（`wb_list`）：把"有哪些条目"一次列清楚 —— 比 search 的 index 模式更适合"先看全景"。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-list
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import * as dao from '../store/dao.mjs'
import { wbError, CODES } from './envelope.mjs'
import { displayId } from './identity.mjs'

export function listCatalog(context, { group = null, category = null, includeDeleted = false, limit = 500 } = {}) {
  const db = context.db
  if (!db) throw wbError(CODES.INTERNAL_ERROR, '列目录需要库：请以读写模式打开工作区。')
  const gid = group ? String(group) : context.groupId
  const rows = dao.listEntries(db, { groupId: gid, includeDeleted: Boolean(includeDeleted) })
  const filtered = category ? rows.filter((row) => row.category_code === category || row.category_id === category) : rows

  const byCategory = new Map()
  for (const row of filtered) {
    const key = row.category_code ?? row.category_id ?? 'other'
    if (!byCategory.has(key)) byCategory.set(key, [])
    byCategory.get(key).push(row)
  }
  const categories = [...byCategory.entries()].map(([code, items]) => {
    const tops = items.filter((row) => !row.parent_sid)
    const children = items.filter((row) => row.parent_sid)
    return {
      category: code,
      count: tops.length,
      children: children.length,
      deleted: items.filter((row) => row.deleted_at).length,
      entries: tops.slice(0, Math.max(1, Math.min(500, Number(limit) || 500))).map((row) => ({
        sid: row.sid,
        displayId: displayId(row),
        name: row.name,
        file: row.file,
        rev: Number(row.current_rev ?? 0),
        children: children.filter((child) => child.parent_sid === row.sid).length,
        deleted: Boolean(row.deleted_at),
        brief: row.brief ?? null,
      })),
    }
  })

  const total = categories.reduce((sum, item) => sum + item.count, 0)
  const data = {
    group: gid,
    categories,
    total,
    children: categories.reduce((sum, item) => sum + item.children, 0),
    hasEntries: total > 0,
  }

  if (total === 0) data.next = '这个组还没有条目：先 wb_sources{action:"list"} 看来源，再 wb_write{action:"create"} 建第一条。'
  return data
}
