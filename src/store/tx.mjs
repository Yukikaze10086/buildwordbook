// 写事务：`BEGIN IMMEDIATE` / `COMMIT` / 失败 `ROLLBACK`。
//
// 两条硬规则：
//   1. **事务里不许碰 fs**（施工 §6.6）。写文件的顺序是先 txt 后库（写序 ④⑤），
//      所以事务里的闭包只做 SQL。
//   2. 用 IMMEDIATE 而不是 DEFERRED：抢写锁在事务**开始**就发生，
//      否则两个写者会在 COMMIT 时才撞车，回执就成了 INTERNAL_ERROR 而不是 REV_CONFLICT。
export function withWriteTx(db, fn) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 事务可能已被 SQLite 自动回滚 */
    }
    throw error
  }
}

export function inTransaction(db) {
  try {
    return db.isTransaction === true
  } catch {
    return false
  }
}
