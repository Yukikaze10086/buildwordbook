// 工作票与并发锁（2026-12-02，第四维）。
//
// 第三维（写租约）是**全局**的：`acquireLock('.write.lock')` 同一时刻只允许一个写者，
// 粒度是"整个工作区"。多 agent 并行时它有两个毛病：
//   ① 一个 agent 写 A 文件，另一个想写毫不相干的 B 文件，也只能干等；
//   ② 抢不到时只有一句 LOCKED，agent 不知道"是谁在写、我要等多久、我还能先干点什么"。
//
// 第四维把锁细化到**具体文件**，并给等待者一个可解释的位置：
//
//   · 领票（claim）：`<组目录>/<文件名>` 一把票；空闲就发，被占就排队并告诉你是第 N 位；
//   · 核销（release）：写完立刻放票，**顺手把队首那一张发出去**（下次它来写就不用再排队）；
//   · 热冲突（30 分钟窗口）：同一设定名在 30 分钟内被别人改过 → 把上一次的意图（人、时间、
//     reason、摘要）附在回执里，让后来者先读再合并；内容一模一样就只提示"可能重复"；
//     **超过 30 分钟一律不提示** —— 这个窗口足够覆盖绝大多数"读到的是旧内容"的情况，
//     再长的间隔一律当成正常改稿，不制造噪音。
//
// 会话/工作区定位：票存在 `<工作日志>/写票.json`（跟着工作区走）；持有者按 **sessionId** 记，
// 所以同一工作区里两个会话互斥，不同工作区天然不共享（fileRel 里带组目录）。
//
// 边界：票只作用于 `wb_write` 这一类"写条目文件"的动作。宿主原生工具（read/pwsh）不经过这里，
// 那部分由 native-audit 计数。

import fs from 'node:fs'
import path from 'node:path'
import { acquireLock } from './lock.mjs'

export const TICKETS_FILE = '写票.json'
/** 票的有效期：持有者崩了也不能把文件永久锁死。一次写入远小于这个时间。 */
export const HOLDER_TTL_MS = 5 * 60 * 1000
/** 热冲突窗口：30 分钟内的同一设定名改写才提示；更久一律不提示。 */
export const CONFLICT_WINDOW_MS = 30 * 60 * 1000
/** 每个文件保留最近几次写入（够对比，又不至于把 json 撑大）。 */
export const HISTORY_KEEP = 4

function storeFile(paths) {
  return path.join(paths.logs, TICKETS_FILE)
}

function readStore(paths) {
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFile(paths), 'utf8'))
    if (!parsed || typeof parsed !== 'object' || typeof parsed.files !== 'object' || !parsed.files) return { version: 1, files: {} }
    return { version: 1, files: parsed.files }
  } catch {
    return { version: 1, files: {} }
  }
}

function writeStore(paths, store) {
  const file = storeFile(paths)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
}

/** 在票锁里做一次读-改-写（跨进程安全）。 */
function withTicketLock(paths, fn) {
  const lock = acquireLock({ lockFile: path.join(paths.logs, '.ticket.lock') })
  try {
    const store = readStore(paths)
    const result = fn(store)
    writeStore(paths, store)
    return result
  } finally {
    lock.release()
  }
}

function entryOf(store, fileRel) {
  const key = String(fileRel ?? '')
  if (!key) return null
  if (!store.files[key]) store.files[key] = { holder: null, waiting: [], history: [] }
  const entry = store.files[key]
  if (!Array.isArray(entry.waiting)) entry.waiting = []
  if (!Array.isArray(entry.history)) entry.history = []
  return entry
}

function holderAlive(entry, now) {
  if (!entry?.holder) return false
  const at = Date.parse(entry.holder.at ?? '') || 0
  return now - at <= (Number(entry.holder.ttl) || HOLDER_TTL_MS)
}

/** 同文件 + 同设定名 + 窗口内 + 别人写的 → 最近一条（新的在前）。 */
function recentConflict(entry, { targetName, sessionId, now, contentHash = null }) {
  const name = String(targetName ?? '').trim()
  if (!name) return null
  const rows = (entry?.history ?? [])
    .filter((row) => String(row.targetName ?? '').trim() === name)
    .filter((row) => (Date.parse(row.at ?? '') || 0) >= now - CONFLICT_WINDOW_MS)
    .filter((row) => String(row.sessionId ?? '') !== String(sessionId ?? ''))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)))
  const row = rows[0] ?? null
  if (!row) return null
  return {
    at: row.at,
    sessionId: row.sessionId,
    reason: row.reason,
    excerpt: row.excerpt,
    contentHash: row.contentHash ?? null,
    sameContent: Boolean(contentHash) && Boolean(row.contentHash) && String(contentHash) === String(row.contentHash),
  }
}

/**
 * 领票。空闲（或持有者自己/已过期）→ granted；被占 → 排队并回位置。
 * @returns {{granted:boolean, ticketId:string|null, queuePosition:number, holder:object|null, recent:object|null, expired?:boolean}}
 */
export function claimTicket({ paths, fileRel, sessionId, targetName = null, now = Date.now(), contentHash = null } = {}) {
  return withTicketLock(paths, (store) => {
    const entry = entryOf(store, fileRel)
    if (!entry) return { granted: false, ticketId: null, queuePosition: 0, holder: null, recent: null }

    let expired = false
    if (entry.holder && !holderAlive(entry, now)) {
      entry.holder = null
      expired = true
    }

    const mine = entry.waiting.find((row) => String(row.sessionId) === String(sessionId) && row.ready === true)
    if (!entry.holder || String(entry.holder.sessionId) === String(sessionId)) {
      entry.holder = {
        ticketId: `t-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        sessionId: String(sessionId ?? 'default'),
        at: new Date(now).toISOString(),
        ttl: HOLDER_TTL_MS,
        targetName,
      }
      entry.waiting = entry.waiting.filter((row) => String(row.sessionId) !== String(sessionId))
      return { granted: true, ticketId: entry.holder.ticketId, queuePosition: 0, holder: null, recent: recentConflict(entry, { targetName, sessionId, now, contentHash }), expired }
    }

    // 被占：排队（同会话不重复排队），并告诉它排第几
    if (!entry.waiting.some((row) => String(row.sessionId) === String(sessionId))) {
      entry.waiting.push({ sessionId: String(sessionId ?? 'default'), at: new Date(now).toISOString(), targetName, ready: false })
    }
    const position = entry.waiting.findIndex((row) => String(row.sessionId) === String(sessionId)) + 1
    const recent = recentConflict(entry, { targetName, sessionId, now })
    return { granted: false, ticketId: null, queuePosition: position || entry.waiting.length, holder: entry.holder, recent, expired }
  })
}

/**
 * 核销：放票 + 记一笔历史（只在真的写成功时调用）+ 把队首那一张"预备"给它。
 * @returns {{released:boolean, promoted:string|null, waiting:number}}
 */
export function releaseTicket({ paths, fileRel, sessionId, committed = false, targetName = null, contentHash = null, reason = '', excerpt = '', now = Date.now() } = {}) {
  return withTicketLock(paths, (store) => {
    const entry = entryOf(store, fileRel)
    if (!entry) return { released: false, promoted: null, waiting: 0 }

    if (committed) {
      entry.history.unshift({
        at: new Date(now).toISOString(),
        sessionId: String(sessionId ?? 'default'),
        targetName: targetName ?? null,
        contentHash: contentHash ?? null,
        reason: String(reason ?? '').slice(0, 200),
        excerpt: String(excerpt ?? '').slice(0, 300),
      })
      entry.history = entry.history.slice(0, HISTORY_KEEP)
    }

    if (entry.holder && String(entry.holder.sessionId) === String(sessionId)) entry.holder = null
    // 队首：标记 ready（下次它来写就直接发，不用再排）
    const next = entry.waiting.find((row) => row.ready !== true) ?? null
    if (next) next.ready = true
    return { released: true, promoted: next?.sessionId ?? null, waiting: entry.waiting.length }
  })
}

/** 只读快照：给 wb_status / 回执用。 */
export function ticketStatus({ paths, sessionId = null, now = Date.now() } = {}) {
  const store = readStore(paths)
  const mine = []
  const waiting = []
  const holders = []
  for (const [fileRel, entry] of Object.entries(store.files ?? {})) {
    const alive = holderAlive(entry, now)
    if (alive && entry.holder) {
      holders.push({ file: fileRel, sessionId: entry.holder.sessionId, at: entry.holder.at, targetName: entry.holder.targetName ?? null })
      if (sessionId && String(entry.holder.sessionId) === String(sessionId)) mine.push({ file: fileRel, role: 'holder', at: entry.holder.at })
    }
    for (const row of entry.waiting ?? []) {
      if (sessionId && String(row.sessionId) === String(sessionId)) mine.push({ file: fileRel, role: row.ready ? 'ready' : 'waiting', position: null, targetName: row.targetName ?? null })
      else waiting.push({ file: fileRel, sessionId: row.sessionId, ready: row.ready === true })
    }
  }
  return { holders, waiting, mine }
}

/** 热冲突判决：同一设定名、窗口内、别人写的。 */
export function conflictOf({ paths, fileRel, sessionId, targetName, contentHash = null, now = Date.now() } = {}) {
  const entry = readStore(paths).files?.[String(fileRel ?? '')] ?? null
  const row = recentConflict(entry, { targetName, sessionId, now })
  if (!row) return null
  const sameContent = Boolean(contentHash) && Boolean(row.contentHash) && String(contentHash) === String(row.contentHash)
  return {
    at: row.at,
    sessionId: row.sessionId,
    reason: row.reason,
    excerpt: row.excerpt,
    sameContent,
    withinMinutes: Math.max(1, Math.round((now - (Date.parse(row.at) || now)) / 60000)),
  }
}
