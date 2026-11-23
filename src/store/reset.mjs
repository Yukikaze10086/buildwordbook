// reset：**只删索引与关系**，永不删台账（禁止事项 5 / D-2）。
//
// 验收 12 就是抓这个：`reset` 之后台账 / 变体 / 来源事件 / import_issues 的条数必须**一条不变**。
// 所以这个文件里出现 `DELETE FROM revisions` 就是 bug——测试里有一条正则守着。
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
