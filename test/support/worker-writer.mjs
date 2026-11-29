// 并发写手（r18 用）：独立连接 + 自己的事务，验证多线程/多连接下 WAL + busy_timeout 是否真的不丢写。
import { parentPort, workerData } from 'node:worker_threads'
import { DatabaseSync } from 'node:sqlite'

const { file, rounds, workerId } = workerData
const db = new DatabaseSync(file)
db.exec('PRAGMA busy_timeout = 5000')
db.exec('PRAGMA journal_mode = WAL')
db.exec('PRAGMA foreign_keys = ON')

let ok = 0
const failed = []
for (let i = 0; i < rounds; i += 1) {
  try {
    db.exec('BEGIN IMMEDIATE')
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(`w${workerId}-${i}`, `v${workerId}-${i}`)
    db.exec('COMMIT')
    ok += 1
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 可能已被自动回滚 */
    }
    failed.push(error?.code ?? String(error?.message ?? error))
  }
}
db.close()
parentPort.postMessage({ workerId, ok, failed })
