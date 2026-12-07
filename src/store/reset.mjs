// reset：**只删索引与关系**，永不删台账（禁止事项 5 / D-2）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-store-reset
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import { storeCounts } from './dao.mjs'

export function resetStore(db, { groupId = null } = {}) {
  const before = storeCounts(db)
  if (groupId) {
    db.prepare('DELETE FROM relations WHERE group_id=?').run(groupId)
    db.prepare('DELETE FROM entries WHERE group_id=?').run(groupId)
  } else {
    db.prepare('DELETE FROM relations').run()
    db.prepare('DELETE FROM entries').run()
  }
  const after = storeCounts(db)
  return {
    before,
    after,
    kept: {
      revisions: after.revisions,
      variants: after.variants,
      sourceEvents: after.sourceEvents,
      issues: after.issues,
    },
    cleaned: {
      entries: before.entries - after.entries,
      relations: before.relations - after.relations,
    },
  }
}
