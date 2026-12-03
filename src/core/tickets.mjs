// 工作票与并发锁（2026-12-02，第四维）。
//
// 第三维（写租约）是**全局**的：`acquireLock('.write.lock')` 同一时刻只允许一个写者，
// 粒度是"整个工作区"。多 agent 并行时它有两个毛病：
//   ① 一个 agent 写 A 文件，另一个想写毫不相干的 B 文件，也只能干等；
//   ② 抢不到时只有一句 LOCKED，agent 不知道"是谁在写、我要等多久、我还能先干点什么"。
//
// 第四维把锁细化到**具体文件**，并给等待者一个可解释的位置。
//
// **票簿放在插件侧**（`<dataDir>/写票.json`，与 bindings.json / unlock.json 同层），
// 不在工作区里 —— 于是它天然跨工作区共享，所以每张票都显式记 **cwd**，
// 键用「文档绝对路径」（= cwd + 组目录 + 文件名）就自动区分了工作区与组：
//
//   · 领票（claim）：空闲就发；被占就排队，并告诉它是第 N 位、谁占着、还要等哪一次写完；
//   · 核销（release）：放票 + 记一笔历史（**checkedIn: true**），队首自动标"预备"；
//   · 热冲突（30 分钟窗口）：同一设定名在 30 分钟内被别人改过 → 把那次**改了什么**
//     （diff 摘要 + reason + 人 + 时间）附回去；内容一模一样就只提示"可能重复"；
//     超过 30 分钟一律不提示（窗口外就是正常改稿，不制造噪音）；
//   · 每个文件保留最近 **10 次**写入（设定名 + 时间 + hash + reason + diff 摘要）。
//
// 边界：票只作用于 `wb_write` 这类"写条目文件"的入口；宿主原生 read/pwsh 不经过这里
// （那部分由 core/native-audit.mjs 计数）。票管**准入与排队**，实际落盘仍走全局写租约。

import fs from 'node:fs'
import path from 'node:path'
import { acquireLock } from './lock.mjs'
import { CODES, wbError } from './envelope.mjs'
import { safeControlFile } from './control-plane.mjs'

export const TICKETS_FILE = '写票.json'
/** 票的有效期：持有者崩了也不能把文件永久锁死。一次写入远小于这个时间。 */
export const HOLDER_TTL_MS = 5 * 60 * 1000
/** 热冲突窗口：30 分钟内的同一设定名改写才提示；更久一律不提示。 */
export const CONFLICT_WINDOW_MS = 30 * 60 * 1000
/** 每个文件保留最近几次写入（够做长期对比，又不至于把 json 撑大）。 */
export const HISTORY_KEEP = 10
/**
 * 排队项的有效期（2026-12-03，C6）。
 *
 * 持有者有 TTL，排队者却没有：会话崩了/换了工作区，它的排队行会**永远**留在票簿里，
 * 后来者的「你排第 N 位」就越排越离谱，json 也只增不减。这里给排队项同等的过期时间。
 */
export const WAITING_TTL_MS = 10 * 60 * 1000

/** 剔掉过期排队项（当前会话自己的保留，免得刚排上就被清）。 */
function pruneWaiting(entry, { now, sessionId = null } = {}) {
  if (!Array.isArray(entry?.waiting)) return 0
  const before = entry.waiting.length
  entry.waiting = entry.waiting.filter(
    (row) => String(row.sessionId) === String(sessionId ?? '') || now - (Date.parse(row.at ?? '') || 0) <= WAITING_TTL_MS,
  )
  return before - entry.waiting.length
}

/**
 * 票簿路径：**插件数据目录**（工作区之外）。
 * 2026-12-03 用户决断：删掉 `?? paths.logs` 的回退 —— 票一旦能落到工作区，
 * agent 就能直接改 JSON 伪造"我持有票"，插件层再校验 wb_* 参数也没用。
 * 拿不到安全目录 → 返回 null，领票时直接拒（见 claimTicket）。
 */
export function ticketsFileOf(context) {
  return safeControlFile(context, TICKETS_FILE)
}

/** 票簿必须可写；不可写就拒（fail closed），绝不降级到工作区。 */
function requireTicketsFile(context) {
  const file = ticketsFileOf(context)
  if (!file) {
    throw wbError(CODES.CONTROL_DIR_UNSAFE, '领票失败：插件数据目录不安全（缺失或落在工作区内）。', {
      hint: '票簿必须在工作区之外（<dataDir>/写票.json）。请检查 profile 里插件的 dataDir。',
    })
  }
  return file
}

/** 票的键：文档**绝对**路径 —— 自带 cwd 与组目录，跨工作区不会撞。 */
export function ticketKeyOf(context, fileRel) {
  const docs = context?.paths?.docs ?? context?.dirs?.docs ?? ''
  return path.resolve(docs, String(fileRel ?? '')).split(path.sep).join('/')
}

function readStore(context) {
  const file = ticketsFileOf(context)
  const empty = { version: 1, files: {} }
  if (!file) return empty
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || typeof parsed.files !== 'object' || !parsed.files) return empty
    return { version: 1, files: parsed.files }
  } catch {
    return empty
  }
}

function writeStore(context, store) {
  const file = ticketsFileOf(context)
  if (!file) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, `${JSON.stringify(store, null, 2)}\n`, 'utf8')
  fs.renameSync(tmp, file)
}

/** 在票锁里做一次读-改-写（跨进程安全）。 */
function withTicketLock(context, fn) {
  const lockFile = `${requireTicketsFile(context)}.lock`
  const lock = acquireLock({ lockFile })
  try {
    const store = readStore(context)
    const result = fn(store)
    writeStore(context, store)
    return result
  } finally {
    lock.release()
  }
}

function entryOf(store, key, meta = {}) {
  if (!key) return null
  if (!store.files[key]) store.files[key] = { holder: null, waiting: [], history: [] }
  const entry = store.files[key]
  if (!Array.isArray(entry.waiting)) entry.waiting = []
  if (!Array.isArray(entry.history)) entry.history = []
  // 票簿在插件侧：每条记录都带 cwd（人看诊断时要能知道这是哪个工作区的票）
  if (meta.cwd) entry.cwd = meta.cwd
  if (meta.fileRel) entry.file = meta.fileRel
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
    diff: row.diff ?? null,
    checkedIn: row.checkedIn !== false,
    targetName: row.targetName ?? null,
    contentHash: row.contentHash ?? null,
    sameContent: Boolean(contentHash) && Boolean(row.contentHash) && String(contentHash) === String(row.contentHash),
  }
}

/**
 * 领票。空闲（或持有者自己/已过期）→ granted；被占 → 排队并回位置。
 * @returns {{granted:boolean, ticketId:string|null, queuePosition:number, holder:object|null, recent:object|null, expired?:boolean}}
 */
export function claimTicket({ context, fileRel, sessionId, targetName = null, now = Date.now(), contentHash = null } = {}) {
  return withTicketLock(context, (store) => {
    const key = ticketKeyOf(context, fileRel)
    const entry = entryOf(store, key, { cwd: context?.cwd ?? context?.paths?.cwd, fileRel })
    if (!entry) return { granted: false, ticketId: null, queuePosition: 0, holder: null, recent: null }

    // 2026-12-03（C6）：排队项也会过期，先清再算位置
    pruneWaiting(entry, { now, sessionId })

    let expired = false
    if (entry.holder && !holderAlive(entry, now)) {
      entry.holder = null
      expired = true
    }

    if (!entry.holder || String(entry.holder.sessionId) === String(sessionId)) {
      entry.holder = {
        ticketId: `t-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        sessionId: String(sessionId ?? 'default'),
        cwd: context?.cwd ?? context?.paths?.cwd ?? null,
        at: new Date(now).toISOString(),
        ttl: HOLDER_TTL_MS,
        targetName,
        checkedIn: false,
      }
      entry.waiting = entry.waiting.filter((row) => String(row.sessionId) !== String(sessionId))
      return { granted: true, ticketId: entry.holder.ticketId, queuePosition: 0, holder: null, recent: recentConflict(entry, { targetName, sessionId, now, contentHash }), expired }
    }

    // 被占：排队（同会话不重复排队），并告诉它排第几
    if (!entry.waiting.some((row) => String(row.sessionId) === String(sessionId))) {
      entry.waiting.push({ sessionId: String(sessionId ?? 'default'), cwd: context?.cwd ?? null, at: new Date(now).toISOString(), targetName, ready: false })
    }
    const position = entry.waiting.findIndex((row) => String(row.sessionId) === String(sessionId)) + 1
    const recent = recentConflict(entry, { targetName, sessionId, now, contentHash })
    return { granted: false, ticketId: null, queuePosition: position || entry.waiting.length, holder: entry.holder, recent, expired }
  })
}

/**
 * 核销：放票 + 记一笔历史（只在真的写成功时调用）+ 把队首那一张"预备"给它。
 * @returns {{released:boolean, promoted:string|null, waiting:number}}
 */
export function releaseTicket({
  context,
  fileRel,
  sessionId,
  committed = false,
  targetName = null,
  contentHash = null,
  reason = '',
  excerpt = '',
  diff = '',
  now = Date.now(),
} = {}) {
  // 核销在 finally 里调用：**不能抛**（否则会盖住原始错误），拿不到安全目录就静默跳过
  if (!ticketsFileOf(context)) return { released: false, promoted: null, waiting: 0, unsafe: true }
  return withTicketLock(context, (store) => {
    const key = ticketKeyOf(context, fileRel)
    const entry = entryOf(store, key)
    if (!entry) return { released: false, promoted: null, waiting: 0 }

    if (committed) {
      entry.history.unshift({
        at: new Date(now).toISOString(),
        sessionId: String(sessionId ?? 'default'),
        cwd: context?.cwd ?? context?.paths?.cwd ?? null,
        targetName: targetName ?? null,
        contentHash: contentHash ?? null,
        reason: String(reason ?? '').slice(0, 200),
        excerpt: String(excerpt ?? '').slice(0, 300),
        diff: String(diff ?? '').slice(0, 600),
        /** 是否核销：只有真写成功才记历史，所以这里是 true；留字段是给人看报表用的 */
        checkedIn: true,
      })
      entry.history = entry.history.slice(0, HISTORY_KEEP)
    }

    if (entry.holder && String(entry.holder.sessionId) === String(sessionId)) {
      entry.holder.checkedIn = Boolean(committed)
      entry.holder.releasedAt = new Date(now).toISOString()
      entry.holder = null
    }
    // 队首：标记 ready（下次它来写就直接发，不用再排）
    // 2026-12-03（C6）：先把过期的排队行剔掉，别把"预备"发给一个早就走了的会话
    pruneWaiting(entry, { now })
    const next = entry.waiting.find((row) => row.ready !== true) ?? null
    if (next) next.ready = true
    return { released: true, promoted: next?.sessionId ?? null, waiting: entry.waiting.length }
  })
}

/**
 * 「这次改了什么」的行级摘要（给后来者看的，不是严格 diff）。
 *
 * 为什么要有：两个会话各自**离线**写好了同一设定的修改方案，B 申请票时只看"内容摘要"
 * 不知道 A 到底改了哪几句；有了 +/- 行摘要，B 能在不整篇重读的前提下判断冲突面。
 * 取舍：只做行级集合差（不找最小编辑路径），够用且不会在长条目上算贵。
 */
export function changedSummary(oldText, nextText, maxChars = 600) {
  const before = String(oldText ?? '').split(/\r?\n/)
  const after = String(nextText ?? '').split(/\r?\n/)
  const beforeSet = new Set(before)
  const afterSet = new Set(after)
  const removed = before.filter((line) => line.trim() && !afterSet.has(line))
  const added = after.filter((line) => line.trim() && !beforeSet.has(line))
  if (removed.length === 0 && added.length === 0) return '（无行级差异：可能只改了顺序或空白）'
  const out = []
  for (const line of removed.slice(0, 6)) out.push('-' + line.trim().slice(0, 90))
  for (const line of added.slice(0, 8)) out.push('+' + line.trim().slice(0, 90))
  const more = removed.length + added.length - (Math.min(removed.length, 6) + Math.min(added.length, 8))
  return (out.join(' | ') + (more > 0 ? ` …（还有 ${more} 行）` : '')).slice(0, maxChars)
}

/** 只读快照：给 wb_status / 回执 / 诊断用（含 cwd、票据、是否核销、排队队列）。 */
export function ticketStatus({ context, sessionId = null, now = Date.now() } = {}) {
  // 状态是只读诊断：目录不安全时给空快照 + unsafe 标记，不抛（wb_status 不能因此挂掉）
  if (!ticketsFileOf(context)) return { holders: [], waiting: [], mine: [], unsafe: true }
  const store = readStore(context)
  const mine = []
  const waiting = []
  const holders = []
  for (const [key, entry] of Object.entries(store.files ?? {})) {
    // 2026-12-03（C6）：诊断里不展示已过期的排队项
    pruneWaiting(entry, { now })
    const alive = holderAlive(entry, now)
    if (alive && entry.holder) {
      holders.push({
        file: entry.file ?? key,
        cwd: entry.cwd ?? entry.holder.cwd ?? null,
        ticketId: entry.holder.ticketId ?? null,
        sessionId: entry.holder.sessionId,
        at: entry.holder.at,
        targetName: entry.holder.targetName ?? null,
      })
      if (sessionId && String(entry.holder.sessionId) === String(sessionId)) mine.push({ file: entry.file ?? key, role: 'holder', ticketId: entry.holder.ticketId ?? null, at: entry.holder.at })
    }
    for (const row of entry.waiting ?? []) {
      if (sessionId && String(row.sessionId) === String(sessionId)) {
        mine.push({ file: entry.file ?? key, role: row.ready ? 'ready' : 'waiting', targetName: row.targetName ?? null, at: row.at })
      } else {
        waiting.push({ file: entry.file ?? key, cwd: row.cwd ?? null, sessionId: row.sessionId, ready: row.ready === true })
      }
    }
  }
  return { holders, waiting, mine, unsafe: false }
}
