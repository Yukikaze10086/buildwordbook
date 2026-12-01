// 存储门禁：事务原子性 / 双上下文并发写 / 删除后重建 / 写失败不留残迹（2026-11-27 目标第 3 轮）。
//
// 目标里点名的"多读多写、数据表结构与存储读取门禁"，前几轮覆盖了并发与 rev 冲突；
// 这一套补三件更硬的事：
//   ① 事务失败必须**整体回滚**（关系删除 + 抛出 → 边还在）；
//   ② 两个上下文（两个会话）同时写同一工作区：互不踩、rev 各自独立；
//   ③ 写失败（空 reason / 结构不合法）**不落文件、不入库**，且删除后同名重建是新 sid。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace } from '../support/workspace.mjs'

const doc = (name, detail) => `# ${name}\n\n简介：${detail}\n\n详情：${detail}\n`

export const suite = {
  name: 'r11/存储门禁（事务回滚 · 双上下文并发 · 失败不留残迹）',
  layer: 'store',
  kind: 'new',
  batch: 'R11',
  async run(t) {
    const ws = await makeWorkspace({ name: 'storage-gates' })
    let dbB = null
    try {
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, graph: true, evolution: true }),
        'utf8',
      )

      const { contextForExec } = await import('../../src/core/context.mjs')
      const { commitEntry } = await import('../../src/core/write.mjs')
      const { deleteEntry } = await import('../../src/core/remove.mjs')
      const { linkRelation, graphStats } = await import('../../src/core/graph.mjs')
      const { withWriteTx } = await import('../../src/store/tx.mjs')
      const { openStore } = await import('../../src/store/open.mjs')

      const ctxOf = (sessionId) =>
        contextForExec(
          { agent: { session: { header: { id: sessionId, cwd: ws.cwd } } } },
          { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' },
          { mode: 'rw' },
        )
      const a = ctxOf('session-a')
      /**
       * 两个会话在进程内拿到的其实是**同一条**缓存连接（openStoreCached），
       * 所以"双上下文"以前根本没测到双连接。这里显式再开一条连接，
       * 让 ② 测的是"两连接写同一库"，而不是"同一个 db 对象被调用两次"。
       */
      dbB = openStore({ file: a.paths.store, create: false })
      t.ok(dbB && dbB !== a.db, '第二条连接确实独立于 A 的缓存连接')
      const b = { ...a, db: dbB, sessionId: 'session-b' }

      /* ── ① 事务回滚：关系删到一半抛错 → 一条都不该少 ── */
      const x = commitEntry(a, { action: 'create', target: { category: 'species', name: '事务甲' }, markdown: doc('事务甲', 'x'), reason: '建' })
      const y = commitEntry(a, { action: 'create', target: { category: 'species', name: '事务乙' }, markdown: doc('事务乙', 'y'), reason: '建' })
      linkRelation(a, { source: { sid: x.sid }, target: { sid: y.sid }, relation: { core: 'part-of', label: '上位' }, reason: '建边' })
      const before = graphStats(a).byCore?.['part-of'] ?? 0

      let rolledBack = null
      try {
        withWriteTx(a.db, () => {
          a.db.prepare("DELETE FROM relations WHERE group_id=? AND core='part-of'").run(a.groupId)
          throw new Error('故意在事务里失败')
        })
      } catch (error) {
        rolledBack = error
      }
      t.eq(rolledBack?.message, '故意在事务里失败', '事务里的异常向上抛')
      t.eq(graphStats(a).byCore?.['part-of'] ?? 0, before, `回滚后边数不变（${before}）`)

      /* ── ② 双连接交替写：A 走缓存连接，B 走独立连接 ── */
      const parallel = await Promise.all([
        Promise.resolve().then(() => commitEntry(a, { action: 'create', target: { category: 'artifact', name: '并发甲' }, markdown: doc('并发甲', 'a'), reason: '会话 A 写' })),
        Promise.resolve().then(() => commitEntry(b, { action: 'create', target: { category: 'artifact', name: '并发乙' }, markdown: doc('并发乙', 'b'), reason: '会话 B 写' })),
        Promise.resolve().then(() => commitEntry(a, { action: 'create', target: { category: 'artifact', name: '并发丙' }, markdown: doc('并发丙', 'c'), reason: '会话 A 再写' })),
        Promise.resolve().then(() => commitEntry(b, { action: 'create', target: { category: 'artifact', name: '并发丁' }, markdown: doc('并发丁', 'd'), reason: '会话 B 再写' })),
      ])
      t.eq(parallel.every((item) => typeof item.sid === 'string'), true, '四个交替写全部成功')
      t.eq(new Set(parallel.map((item) => item.sid)).size, 4, '得到四个不同 sid')
      t.eq(parallel.every((item) => item.rev === 1), true, '每个新条目的 rev 都从 1 开始（不受另一条连接影响）')

      // 跨上下文读：B 立即能读到 A 刚写的那条
      const names = b.db.prepare('SELECT name FROM entries WHERE group_id=? AND deleted_at IS NULL ORDER BY name').all(b.groupId).map((row) => row.name)
      t.includes(names, '并发甲', '另一会话能读到刚写入的条目')

      /* ── ③ 写失败不留残迹 ── */
      const docsDir = path.join(ws.cwd, '大肥鱼工作室', '创作台', '设定条目')
      const filesBefore = fs.readdirSync(docsDir).length
      const rowsBefore = a.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n
      const freshBefore = a.db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n

      let badReason = null
      try {
        commitEntry(a, { action: 'create', target: { category: 'world', name: '无原因条目' }, markdown: doc('无原因条目', 'x'), reason: '   ' })
      } catch (error) {
        badReason = error
      }
      t.eq(badReason?.code, 'INVALID_CONTENT', '空 reason 被拒绝')
      t.eq(fs.readdirSync(docsDir).length, filesBefore, '被拒绝的写没有留下 txt')
      t.eq(a.db.prepare('SELECT COUNT(*) AS n FROM entries').get().n, rowsBefore, '被拒绝的写没有留下索引行')
      t.eq(a.db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n, freshBefore, '被拒绝的写没有留下台账')

      /* ── ④ 删除后同名重建：新 sid + 台账两条都留 ── */
      const victim = commitEntry(a, { action: 'create', target: { category: 'world', name: '重建测试' }, markdown: doc('重建测试', '初版'), reason: '建' })
      deleteEntry(a, { sid: victim.sid, baseRev: victim.rev, reason: '删掉重来' })
      const recreated = commitEntry(a, { action: 'create', target: { category: 'world', name: '重建测试' }, markdown: doc('重建测试', '重来'), reason: '重建' })
      t.eq(recreated.sid, victim.sid, '同名重建复活原条目（沿用 sid，台账不断）')
      t.eq(
        (recreated.warnings ?? []).some((item) => String(item.code ?? item).includes('REVIVED')),
        true,
        '回执带 REVIVED 警告（用户知道这是复活不是新建）',
      )
      const oldRows = a.db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE sid=?').get(victim.sid).n
      t.ok(oldRows >= 3, `台账连续：写入 + 删除 + 复活后再写（${oldRows} 条）`)
      t.eq(recreated.rev > victim.rev, true, `复活后 rev 接着涨（${victim.rev} → ${recreated.rev}）`)
      /* ── ⑤ 写租约：作用域内可重入，作用域外仍只有一个赢家（2026-12-01）── */
      {
        const { acquireLock, withWriteLease } = await import('../../src/core/lock.mjs')
        const { mergeEntries } = await import('../../src/core/write.mjs')
        const lockFile = path.join(a.paths.logs, '.write.lock')

        // 作用域外：第二个写者仍然被挡住（验收 42 / M-13 依赖的就是这条）
        const solo = acquireLock({ lockFile })
        let blocked = null
        try {
          acquireLock({ lockFile })
        } catch (error) {
          blocked = error
        }
        t.eq(blocked?.code, 'LOCKED', '作用域外再抢同一片工作区仍然回 LOCKED（跨写者语义没松）')
        solo.release()
        t.eq(fs.existsSync(lockFile), false, '释放后锁文件消失')

        // 作用域内：同一次逻辑写里的第二、三次 acquire 应当 join
        let innerToken = null
        let innerDepth = 0
        let fileExistsInside = null
        withWriteLease(lockFile, () => {
          const inner = acquireLock({ lockFile })
          innerToken = inner.token
          innerDepth = inner.depth
          fileExistsInside = fs.existsSync(lockFile)
          inner.release()
        })
        t.eq(typeof innerToken, 'string', '作用域内第二次 acquire 成功 join（不是第二把锁）')
        t.eq(innerDepth, 2, 'join 后深度是 2')
        t.eq(fileExistsInside, true, '作用域内锁文件始终在')
        t.eq(fs.existsSync(lockFile), false, '作用域结束后锁被释放（没有漏锁）')

        // 合并要「改目标 + 删来源」两步；有作用域才可能在第二步前不丢租约
        const keep = commitEntry(a, { action: 'create', target: { category: 'world', name: '合并目标' }, markdown: doc('合并目标', '目标正文。'), reason: '建目标' })
        const drop = commitEntry(a, { action: 'create', target: { category: 'world', name: '合并来源' }, markdown: doc('合并来源', '来源正文。'), reason: '建来源' })
        const merged = mergeEntries(a, { target: { sid: keep.sid }, sources: [{ sid: drop.sid }], baseRev: keep.rev, reason: '两条重复，合起来' })
        t.eq(merged.merged, 1, '合并成功合并 1 条')
        t.eq(fs.existsSync(lockFile), false, '合并结束后租约已释放（没有漏锁）')
        const dropped = a.db.prepare('SELECT deleted_at FROM entries WHERE sid=?').get(drop.sid)
        t.ok(Boolean(dropped?.deleted_at), '被合并的来源条目已软删')
      }
    } finally {
      try {
        dbB?.close()
      } catch {
        /* 已关 */
      }
      ws.cleanup()
    }
  },
}
