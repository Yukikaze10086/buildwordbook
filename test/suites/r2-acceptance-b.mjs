// 验收 B 组（中间层与并发）+ M-05 / M-12 / M-13 / M-14 / M-15。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText, fileName } from '../support/workspace.mjs'

const ROOT = new URL('../../', import.meta.url)
const load = (rel) => import(new URL(rel, ROOT).href)

const { commitEntry } = await load('src/core/write.mjs')
const { readEntry } = await load('src/core/read.mjs')
const { reconcile } = await load('src/core/reconcile.mjs')
const { acquireLock } = await load('src/core/lock.mjs')
const dao = await load('src/store/dao.mjs')

const CAT = '种族与生命'

async function create(ws, name, extra = {}) {
  return commitEntry(ws.context, {
    action: 'create',
    target: { category: 'species', name },
    markdown: docText({ title: name, ...extra }),
    reason: '测试写入',
    actor: { actor: 'agent', sessionId: ws.sessionId },
  })
}

function withFault(flag, fn) {
  const before = process.env.WB_FAULT
  process.env.WB_FAULT = flag
  try {
    return fn()
  } finally {
    if (before === undefined) delete process.env.WB_FAULT
    else process.env.WB_FAULT = before
  }
}

export const suite = {
  name: 'r2/验收B-中间层与并发',
  layer: 'core',
  kind: 'rewritten',
  batch: 'R2',
  async run(t) {
    /* ── 验收 16 / M-12：崩在 ④⑤ 之间 ─────────────────── */
    {
      const ws = await makeWorkspace({ name: 'crash' })
      try {
        const row = await create(ws, '天使')
        const abs = path.join(ws.paths.docs, fileName(CAT, '天使'))
        process.env.WB_FAULT = 'txt-write'
        let threw = null
        try {
          await commitEntry(ws.context, {
            action: 'update',
            target: { sid: row.sid },
            baseRev: row.rev,
            markdown: docText({ title: '天使', detail: '崩在④⑤之间的新正文。' }),
            reason: '模拟崩溃',
          })
        } catch (error) {
          threw = error
        } finally {
          delete process.env.WB_FAULT
        }
        t.ok(threw, '验收16 ④⑤ 之间注入了故障')
        const disk = fs.readFileSync(abs, 'utf8')
        t.includes(disk, '崩在④⑤之间的新正文', '验收16 txt 已是新内容（真相先更新）')
        t.eq(fs.readdirSync(ws.paths.docs).filter((n) => n.includes('.tmp-')).length, 0, 'M-12 没有残留 .tmp')

        const after = readEntry(ws.context, { sid: row.sid })
        t.includes(after.markdown, '崩在④⑤之间的新正文', '验收16 下次读见新内容')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 1, '验收16 没有重复条目')
        t.eq(after.rev, row.rev, '验收16 库里的 rev 没被这次崩溃改动（由对账修）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── M-12：库失败不回滚 txt ─────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'dbfail' })
      try {
        const row = await create(ws, '天使')
        const result = withFault('db-fail', () =>
          commitEntry(ws.context, {
            action: 'update',
            target: { sid: row.sid },
            baseRev: row.rev,
            markdown: docText({ title: '天使', detail: '库失败但 txt 要保住。' }),
            reason: '库失败演练',
          }),
        )
        t.eq(result.indexStale, true, 'M-12 回 indexStale（调用方翻成 ok:true + INDEX_STALE）')
        t.ok(result.warnings.some((w) => w.code === 'INDEX_STALE'), 'M-12 warnings 里有 INDEX_STALE')
        const disk = fs.readFileSync(path.join(ws.paths.docs, fileName(CAT, '天使')), 'utf8')
        t.includes(disk, '库失败但 txt 要保住', 'M-12 txt 已是新内容（不回滚）')
        t.eq(fs.readdirSync(ws.paths.docs).filter((n) => n.includes('.tmp-')).length, 0, 'M-12 没有残留 .tmp')
      } finally {
        ws.cleanup()
      }
    }

    /* ── M-13：写租约 ───────────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'lock' })
      try {
        const row = await create(ws, '天使')
        const held = acquireLock({ lockFile: path.join(ws.paths.logs, '.write.lock') })
        let code = null
        let data = null
        try {
          await commitEntry(ws.context, { action: 'update', target: { sid: row.sid }, baseRev: row.rev, markdown: docText({ title: '天使' }), reason: '撞锁' })
        } catch (error) {
          code = error.code
          data = error.data
        }
        t.eq(code, 'LOCKED', 'M-13 二次写回 LOCKED')
        t.ok(data?.pid, 'M-13 带 pid')
        t.ok(data?.at, 'M-13 带 at')
        t.eq(data?.ttl, 30000, 'M-13 带 TTL')
        held.release()
        const after = await commitEntry(ws.context, { action: 'update', target: { sid: row.sid }, baseRev: row.rev, markdown: docText({ title: '天使', detail: '释放后能写。' }), reason: '释放后写' })
        t.eq(after.rev, 2, 'M-13 释放锁后可写')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 脏锁回收：持锁进程已死 ─────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'stale' })
      try {
        const lockFile = path.join(ws.paths.logs, '.write.lock')
        fs.mkdirSync(path.dirname(lockFile), { recursive: true })
        fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, host: 'x', token: 'dead', at: new Date().toISOString(), ttl: 30000 }), 'utf8')
        const row = await create(ws, '天使')
        t.ok(row.sid, 'M-13 死进程的锁被回收（≤2s）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── M-15：写一篇不动别人 mtime ─────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'mtime' })
      try {
        const a = await create(ws, '天使')
        const b = await create(ws, '蛛女')
        const bAbs = path.join(ws.paths.docs, fileName(CAT, '蛛女'))
        const before = fs.statSync(bAbs).mtimeMs
        await new Promise((resolve) => setTimeout(resolve, 30))
        await commitEntry(ws.context, { action: 'update', target: { sid: a.sid }, baseRev: a.rev, markdown: docText({ title: '天使', detail: '只改这一篇。' }), reason: 'M-15' })
        t.eq(fs.statSync(bAbs).mtimeMs, before, 'M-15 其它 txt 的 mtime 不变')
        t.ok(b.sid, 'M-15 对照条目存在')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 17：两个写者同 baseRev ────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'writetwo' })
      try {
        const row = await create(ws, '天使')
        const first = await commitEntry(ws.context, { action: 'update', target: { sid: row.sid }, baseRev: row.rev, markdown: docText({ title: '天使', detail: '写者 A。' }), reason: 'A 写' })
        let second = null
        let conflict = null
        try {
          await commitEntry(ws.context, { action: 'update', target: { sid: row.sid }, baseRev: row.rev, markdown: docText({ title: '天使', detail: '写者 B。' }), reason: 'B 写' })
        } catch (error) {
          conflict = error
        }
        t.eq(first.rev, 2, '验收17 第一个写者成功')
        t.eq(conflict?.code, 'REV_CONFLICT', '验收17 第二个写者 REV_CONFLICT')
        t.ok(conflict?.data?.conflictFile, '验收17 给了三方 diff 路径')
        t.ok(fs.existsSync(path.join(ws.cwd, conflict.data.conflictFile)), '验收17 diff 文件真实存在')
      } finally {
        ws.cleanup()
      }
    }

    /* ── M-05：新建免 baseRev / 既有必须带 ──────────────── */
    {
      const ws = await makeWorkspace({ name: 'm05' })
      try {
        const created = await create(ws, '天使')
        t.eq(created.rev, 1, 'M-05 新建不传 baseRev 成功（rev=1）')
        let missing = null
        try {
          await commitEntry(ws.context, { action: 'update', target: { sid: created.sid }, markdown: docText({ title: '天使' }), reason: 'M-05' })
        } catch (error) {
          missing = error.code
        }
        t.eq(missing, 'REV_CONFLICT', 'M-05 既有不传 → REV_CONFLICT')
      } finally {
        ws.cleanup()
      }
    }

    /* ── M-14：并发写不报未捕获 BUSY ────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'busy' })
      try {
        const row = await create(ws, '天使')
        let rev = row.rev
        let errors = []
        for (let i = 0; i < 20; i += 1) {
          try {
            const result = await commitEntry(ws.context, {
              action: 'update',
              target: { sid: row.sid },
              baseRev: rev,
              markdown: docText({ title: '天使', detail: `第 ${i} 次写。` }),
              reason: `M-14 第 ${i} 次`,
            })
            rev = result.rev
          } catch (error) {
            errors.push(error.code ?? error.message)
          }
        }
        t.eq(errors, [], 'M-14 20 次连续写没有未捕获 BUSY')
        t.eq(rev, 21, 'M-14 rev 单调递增到 21')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 只读级对账永不写库 ─────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'ro-reconcile' })
      try {
        await create(ws, '天使')
        fs.writeFileSync(path.join(ws.paths.docs, fileName(CAT, '手写新篇')), docText({ title: '手写新篇' }), 'utf8')
        const before = dao.countEntries(ws.context.db, { groupId: '00' })
        const scan = reconcile(ws.context, { level: 'read' })
        t.eq(scan.drift >= 1, true, 'P0-3 只读级对账数出漂移')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), before, 'P0-3 只读级对账不写库')
      } finally {
        ws.cleanup()
      }
    }
  },
}
