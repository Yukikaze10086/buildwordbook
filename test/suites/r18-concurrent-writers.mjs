// R18：真并发写（多线程 + 多连接）。
//
// 为什么要有这一套：r11 的"并发"其实是同步函数交替调用，**一个线程一条连接**。
// 真实风险在别处 —— 两个 DSH 窗口 / 面板与工具同时写同一个工作区，各自一条 SQLite 连接。
// 这里用 worker_threads 起 4 条独立连接，各写 15 次，断言：
//   ① 一条都不丢（80 次全部提交）；
//   ② 没有 BUSY/LOCKED 漏出来（busy_timeout=5000 应该扛住）；
//   ③ 库仍然完整（PRAGMA integrity_check）；
//   ④ 主连接能看到所有 worker 写进去的行（WAL 的读可见性）。
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const WORKER = path.join(ROOT, 'test', 'support', 'worker-writer.mjs')

const WORKERS = 4
const ROUNDS = 15

function runWorker(file, workerId) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, { workerData: { file, rounds: ROUNDS, workerId } })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (code !== 0) reject(new Error(`worker ${workerId} 退出码 ${code}`))
    })
  })
}

export const suite = {
  name: 'r18/真并发写（4 线程 × 15 次 · 一写不丢 · 库仍完整）',
  layer: 'store',
  kind: 'new',
  batch: 'R18',
  async run(t) {
    const { makeWorkspace } = await import('../support/workspace.mjs')
    const { openStore } = await import('../../src/store/index.mjs')

    const ws = await makeWorkspace({ name: 'concurrent-writers' })
    try {
      const file = path.join(ws.cwd, '大肥鱼工作室', '创作台', '设定条目.db')
      const owner = openStore({ file, create: true })
      t.ok(owner, '主连接建库成功')

      const results = await Promise.all(Array.from({ length: WORKERS }, (_, index) => runWorker(file, index)))
      const okTotal = results.reduce((sum, item) => sum + item.ok, 0)
      const failures = results.flatMap((item) => item.failed)
      const expected = WORKERS * ROUNDS

      t.eq(okTotal, expected, `4×${ROUNDS} 次写全部提交（实际 ${okTotal}）`)
      t.eq(failures.length, 0, failures.length === 0 ? '没有 BUSY/LOCKED 漏出来' : `并发写失败：${failures.slice(0, 5).join(', ')}`)

      const rows = owner.prepare("SELECT COUNT(*) AS n FROM meta WHERE key LIKE 'w%'").get().n
      t.eq(rows, expected, `主连接读到全部 ${expected} 行（WAL 可见性）`)

      const integrity = owner.prepare('PRAGMA integrity_check').get()
      t.eq(Object.values(integrity)[0], 'ok', '库完整性检查通过')

      // 同一条 key 不该被并发写坏（主键冲突应该是明确的错误，而不是静默覆盖）
      let duplicateRejected = false
      try {
        owner.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('w0-0', 'again')
      } catch {
        duplicateRejected = true
      }
      t.eq(duplicateRejected, true, '重复主键被拒（并发写没有绕过约束）')
      owner.close()
    } finally {
      ws.cleanup()
    }
  },
}
