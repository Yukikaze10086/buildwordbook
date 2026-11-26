// 目录视图（`wb_list`）：把"有哪些条目"一次列清楚 —— 比 search 的 index 模式更适合"先看全景"。
//
// 为什么要单独的 list 而不是让 search 兼着做：
//   · search 的心智是"找某个东西"，它的返回里带片段/行区间，对"看清结构"是噪音；
//   · list 只回**结构**：组 → 分类 → 小节 → 条目（带 rev/字数），一次就能看清整本书的形状。
// 只读，不碰盘、不改库。
import * as dao from '../store/dao.mjs'
import { wbError, CODES } from './envelope.mjs'
import { displayId } from './identity.mjs'

export function listCatalog(context, { group = null, category = null, includeDeleted = false, limit = 500 } = {}) {
  const db = context.db
  if (!db) throw wbError(CODES.INTERNAL_ERROR, '列目录需要库：请以读写模式打开工作区。')
  const gid = group ? String(group) : context.groupId
  const rows = dao.listEntries(db, { groupId: gid, includeDeleted: Boolean(includeDeleted) })
  const filtered = category ? rows.filter((row) => row.category_code === category || row.category_id === category) : rows

  /** 组 → 分类 → 小节 → 条目；层级用缩进表达，agent 一眼能看出结构 */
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
  // 空书是最常见的"下一步不知道干嘛"：直接给一句能做的事，而不是空数组
  if (total === 0) data.next = '这个组还没有条目：先 wb_sources{action:"list"} 看来源，再 wb_write{action:"create"} 建第一条。'
  return data
}
