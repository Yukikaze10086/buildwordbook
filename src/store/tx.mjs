// 写事务：`BEGIN IMMEDIATE` / `COMMIT` / 失败 `ROLLBACK`。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-store-tx

const IN_TX = new WeakSet()

function assertSync(result, api) {
  if (result && typeof result.then === 'function') {
    throw new Error(`${api} 不接受 async 闭包：COMMIT 会在 await 之前执行，事务会失去原子性。`)
  }
}

export function withWriteTx(db, fn) {
  if (IN_TX.has(db)) {
    const joined = fn()
    assertSync(joined, 'withWriteTx')
    return joined
  }
  db.exec('BEGIN IMMEDIATE')
  IN_TX.add(db)
  try {
    const result = fn()
    assertSync(result, 'withWriteTx')
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 事务可能已被 SQLite 自动回滚 */
    }
    throw error
  } finally {
    IN_TX.delete(db)
  }
}

