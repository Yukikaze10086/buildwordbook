// R28：工作票与并发锁（第四维，2026-12-02）。
//
// 第三维是"整个工作区一把写租约"：A 写甲、B 写乙也得干等，B 只知道 LOCKED。
// 第四维把票按**具体文件**发，并给等待者一个可解释的位置与"以后怎么办"：
//   · 同文件 → 排队（第 N 位），提示先去写别的文件；
//   · 别的文件 → 立刻发（票是文件粒度，不是工作区粒度）；
//   · 核销时把队首那张标成"预备"，下次它来写直接发；
//   · 30 分钟内同一设定名被别人改过 → 附上次意图摘要（内容相同只提示重复）；
//     **超过 30 分钟一律不提示**（窗口外就是正常改稿，不制造噪音）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(`file:///${path.join(ROOT, rel).replace(/\\/g, '/')}`)

export const suite = {
  name: 'r28/工作票与并发锁（按文件互斥 · 排队 · 30 分钟热冲突）',
  layer: 'core',
  kind: 'new',
  batch: 'R28',
  async run(t) {
    const { claimTicket, releaseTicket, ticketStatus, conflictOf, HISTORY_KEEP, CONFLICT_WINDOW_MS } = await load('src/core/tickets.mjs')

    /* ── ① 票的语义（直接对 store 操作，不掺条目写入）──────────── */
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-tickets-'))
    const paths = { logs: tmp }
    try {
      const a = claimTicket({ paths, fileRel: '种族与生命｜甲.txt', sessionId: 'sess-A', targetName: '甲' })
      t.eq(a.granted, true, 'A 领票成功')
      t.ok(typeof a.ticketId === 'string' && a.ticketId.length > 0, '票有 id')

      const b = claimTicket({ paths, fileRel: '种族与生命｜甲.txt', sessionId: 'sess-B', targetName: '甲' })
      t.eq(b.granted, false, 'B 领同一文件 → 拒')
      t.eq(b.queuePosition, 1, 'B 被告知排第 1 位')
      t.eq(b.holder?.sessionId, 'sess-A', '拒的回执说清是谁占着')

      const b2 = claimTicket({ paths, fileRel: '种族与生命｜乙.txt', sessionId: 'sess-B', targetName: '乙' })
      t.eq(b2.granted, true, '票是**按文件**的：B 写另一个文件立刻拿到票（不必干等）')

      const again = claimTicket({ paths, fileRel: '种族与生命｜甲.txt', sessionId: 'sess-A', targetName: '甲' })
      t.eq(again.granted, true, '持有者自己重复领同一文件 → 仍拿到（幂等，不给自己排队）')

      const released = releaseTicket({ paths, fileRel: '种族与生命｜甲.txt', sessionId: 'sess-A', committed: true, targetName: '甲', contentHash: 'h1', reason: '补写', excerpt: '甲的第一版正文' })
      t.eq(released.released, true, 'A 核销成功')
      t.eq(released.promoted, 'sess-B', '核销时把队首（B）标成预备')

      const b3 = claimTicket({ paths, fileRel: '种族与生命｜甲.txt', sessionId: 'sess-B', targetName: '甲' })
      t.eq(b3.granted, true, 'B 重试拿到票（不用再排）')
      t.eq(b3.recent?.sessionId, 'sess-A', 'B 拿到票的同时看到"上一次是谁写的"')
      t.eq(b3.recent?.excerpt, '甲的第一版正文', '附带上一次写入的摘要（B 不用自己去猜）')

      const status = ticketStatus({ paths, sessionId: 'sess-B' })
      t.eq(status.mine.some((row) => row.role === 'holder'), true, 'status 能列出"我持有的票"')
      t.eq(status.holders.length >= 1, true, 'status 能列出全局持有者（诊断用）')

      /* TTL：持有者崩了不能永久锁死 */
      const stale = claimTicket({ paths, fileRel: '种族与生命｜丙.txt', sessionId: 'sess-A', now: Date.now() - 30 * 60 * 1000 })
      t.eq(stale.granted, true, '（先造一张老票）')
      const takeover = claimTicket({ paths, fileRel: '种族与生命｜丙.txt', sessionId: 'sess-C' })
      t.eq(takeover.granted, true, '持有者超过 TTL 未核销 → 别人可以接手')
      t.eq(takeover.expired, true, '接手时明确标记"上一张已过期"')

      /* ── ② 30 分钟热冲突窗口 ──────────────────────────────── */
      const now = Date.now()
      const entryFile = '种族与生命｜丁.txt'
      const c1 = claimTicket({ paths, fileRel: entryFile, sessionId: 'sess-A', targetName: '丁' })
      t.eq(c1.granted, true, 'A 拿到丁的票')
      releaseTicket({ paths, fileRel: entryFile, sessionId: 'sess-A', committed: true, targetName: '丁', contentHash: 'same', reason: '首次建立', excerpt: '丁的正文', now: now - 10 * 60 * 1000 })

      const inWindow = claimTicket({ paths, fileRel: entryFile, sessionId: 'sess-B', targetName: '丁', now })
      t.eq(Boolean(inWindow.recent), true, '10 分钟内同一设定名 → 有"最近一次"可对比')
      t.eq(inWindow.recent.sameContent, false, '内容不同 → 标记为冲突（不是重复）')

      const dup = conflictOf({ paths, fileRel: entryFile, sessionId: 'sess-C', targetName: '丁', contentHash: 'same', now })
      t.eq(dup?.sameContent, true, '内容相同 → 标记为重复（只提示，不拦）')

      const old = conflictOf({ paths, fileRel: entryFile, sessionId: 'sess-C', targetName: '丁', contentHash: 'x', now: now + 31 * 60 * 1000 })
      t.eq(old, null, `超过 30 分钟（${CONFLICT_WINDOW_MS / 60000} 分钟）→ 一律不提示`)

      /* 历史只留最近 4 次 */
      for (let i = 0; i < 6; i += 1) {
        claimTicket({ paths, fileRel: '种族与生命｜戊.txt', sessionId: 'sess-A', targetName: '戊' })
        releaseTicket({ paths, fileRel: '种族与生命｜戊.txt', sessionId: 'sess-A', committed: true, targetName: '戊', contentHash: `h${i}`, reason: `第${i}次`, excerpt: 'x', now: now + i })
      }
      const store = JSON.parse(fs.readFileSync(path.join(tmp, '写票.json'), 'utf8'))
      t.eq(store.files['种族与生命｜戊.txt'].history.length, HISTORY_KEEP, `每个文件只留最近 ${HISTORY_KEEP} 次写入`)

      /* ── ③ 真链路：占票期间的 wb_write 被拒，并给出排队位次 ────── */
      const { makeWorkspace } = await import('../support/workspace.mjs')
      const ws = await makeWorkspace({
        name: 'r28-live',
        docs: [],
        features: { read: true, search: true, write: true, delete: true, append: true, export: true },
      })
      try {
        const { contextForExec } = await load('src/core/context.mjs')
        const { commitEntry } = await load('src/core/write.mjs')
        const ctxOf = (sid) =>
          contextForExec(
            { agent: { session: { header: { id: sid, cwd: ws.cwd } } } },
            { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: 'x' },
            { mode: 'rw' },
          )
        const ctxA = ctxOf('agent-A')
        const ctxB = ctxOf('agent-B')

        // A 先建条目（一次完整"领票 → 写 → 核销"）
        const made = commitEntry(ctxA, { action: 'create', target: { category: 'species', name: '甲乙丙' }, markdown: '# 甲乙丙\n简介：A 写的第一版。\n详情：x。\n', reason: '首次建立条目' })
        t.ok(Boolean(made.sid), 'A 建条目成功（票自动领/核销）')

        // A 手动占住这张票，模拟"正在写"
        // 票的键是**文档相对**路径（commitEntry 内部就是这么算的），不是工作区相对路径
        const fileRel = String(made.file).split('设定条目/').pop()
        const hold = claimTicket({ paths: ctxA.paths, fileRel, sessionId: 'agent-A', targetName: '甲乙丙' })
        t.eq(hold.granted, true, 'A 占住该文件的票')

        let denied = null
        try {
          commitEntry(ctxB, { action: 'update', target: { sid: made.sid }, baseRev: made.rev, markdown: '# 甲乙丙\n简介：B 想改。\n详情：y。\n', reason: 'B 的修改意图' })
        } catch (error) {
          denied = error
        }
        t.eq(denied?.code, 'TICKET_HELD', 'B 写同一文件 → TICKET_HELD（不是笼统的 LOCKED）')
        t.match(String(denied?.message ?? ''), /正在被另一个 agent 写入/, '拒的理由说清"是谁在写"')
        t.match(String(denied?.hint ?? ''), /排队，第 1 位/, '拒的提示给出排队位次')
        t.match(String(denied?.hint ?? ''), /先去写别的文件/, '拒的提示告诉它"先干点别的"（票按文件发）')
        t.eq(denied?.data?.ticket?.queuePosition, 1, '回执 data 里带队列位次（机器可读）')

        // A 核销 → B 重试成功，并带上"A 上次写了什么"
        releaseTicket({ paths: ctxA.paths, fileRel, sessionId: 'agent-A', committed: false })
        const bWrite = commitEntry(ctxB, { action: 'update', target: { sid: made.sid }, baseRev: made.rev, markdown: '# 甲乙丙\n简介：B 想改。\n详情：y。\n', reason: 'B 的修改意图' })
        t.eq(bWrite.rev > made.rev, true, 'A 核销后 B 的写成功')
        t.eq((bWrite.warnings ?? []).some((w) => w.code === 'TICKET_CONFLICT' || w.code === 'TICKET_DUPLICATE'), true, '30 分钟内的同设定名改写 → 回执带冲突/重复提示')
      } finally {
        ws.cleanup()
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  },
}
