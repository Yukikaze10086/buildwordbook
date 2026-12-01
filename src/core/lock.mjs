// 写租约（施工 §6.4 ① / RC-9）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-lock

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { wbError, CODES } from './envelope.mjs'
import { nowIso } from './fault.mjs'

export const DEFAULT_TTL_MS = 30_000
const HEARTBEAT_MS = 10_000

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function readLock(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

function staleReason(lock, ttlMs) {
  if (!lock) return '锁文件不可读（内容损坏）'
  if (!pidAlive(lock.pid)) return `持锁进程 ${lock.pid} 已不存在`
  const at = Date.parse(lock.at ?? '') || 0
  const age = Date.now() - at
  if (age > (Number(lock.ttl) || ttlMs)) return `锁已 ${Math.round(age / 1000)}s 未刷新（TTL ${Math.round((lock.ttl || ttlMs) / 1000)}s）`
  return null
}

/**
 * 本进程已持有的租约：`lockFile → state`。
 *
 * 为什么要这张表（2026-12-01）：`mergeEntries` 要先改目标、再删来源。它自己原先**不持锁**，
 * 而中间的 `commitEntry` 会抢一次、放一次，`deleteEntry` 则根本不抢锁 —— 于是「合并完目标、
 * 还没删来源」这段时间没有任何租约保护，中间崩掉就留下「目标已合并、来源还在」的半成品。
 * 现在 `mergeEntries` 在外层持一把，重入让它内部的 `commitEntry` / `reconcile` 不必再抢文件。
 *
 * 这里做**作用域内重入**：只有在一段 `withWriteLease()` 里，第二次拿同一片工作区才
 * 只加计数、不碰锁文件；锁文件的创建/删除仍只由最外层负责，**跨进程语义一点没松**。
 *
 * 为什么不是「同进程一律重入」：验收 42 与 M-13 用「同一个进程先攥住锁」来模拟另一个写者，
 * 那个前提下必须仍然回 LOCKED。所以重入只在显式作用域里生效 —— 谁真的在做一件多步写，谁开口。
 */
/** 当前是否处在 `withWriteLease()` 的作用域里（>0 时 acquireLock 才允许 join）。 */
let LEASE_SCOPE = 0

const HELD = new Map()

/** 造一个租约句柄；`release` 对同一个句柄幂等（重复调用只算一次）。 */
function makeLease(lockFile, state) {
  let released = false
  return {
    token: state.token,
    file: lockFile,
    /** 当前重入深度（1 = 只有最外层持有）。排障时看得出有没有嵌套。 */
    get depth() {
      return state.depth
    },
    refresh() {
      if (released) return
      state.payload.at = nowIso()
      try {
        fs.writeFileSync(lockFile, JSON.stringify(state.payload), 'utf8')
      } catch {
        /* 同上：刷新失败不致命，TTL 到期后别人会回收 */
      }
    },
    release() {
      if (released) return
      released = true
      state.depth -= 1
      if (state.depth > 0) return
      HELD.delete(lockFile)
      clearInterval(state.heartbeat)
      try {
        const current = readLock(lockFile)
        if (current && current.token !== state.token) return
        fs.unlinkSync(lockFile)
      } catch {
        /* 已经不在了 */
      }
    },
  }
}

/**
 * 在一段「同一次逻辑写」的范围里持锁：范围内再调 `acquireLock(sameFile)` 会 join 而不是回 LOCKED。
 *
 * 用法（合并是唯一需要的人）：改目标 + 删来源之间不能丢租约，两步内部又各自会抢锁。
 * @template T
 * @param {string} lockFile
 * @param {() => T} fn
 * @returns {T}
 */
export function withWriteLease(lockFile, fn) {
  if (!lockFile) throw wbError(CODES.INTERNAL_ERROR, 'withWriteLease 需要 lockFile')
  const lease = acquireLock({ lockFile })
  LEASE_SCOPE += 1
  try {
    return fn()
  } finally {
    LEASE_SCOPE -= 1
    lease.release()
  }
}

/**
 * 抢写租约。作用域内可重入（见 `withWriteLease` 与 `HELD`）；跨进程仍然只有一个赢家。
 * @returns {{token: string, file: string, depth: number, refresh: Function, release: Function}}
 */
export function acquireLock({ lockFile, ttlMs = DEFAULT_TTL_MS, ownerPid = process.pid } = {}) {
  if (!lockFile) throw wbError(CODES.INTERNAL_ERROR, 'acquireLock 需要 lockFile')

  const held = LEASE_SCOPE > 0 ? HELD.get(lockFile) : null
  if (held) {
    held.depth += 1
    return makeLease(lockFile, held)
  }

  fs.mkdirSync(path.dirname(lockFile), { recursive: true })
  const token = crypto.randomBytes(12).toString('hex')

  const payload = { pid: ownerPid, host: process.env.COMPUTERNAME || process.env.HOSTNAME || 'local', token, at: nowIso(), ttl: ttlMs }

  const tryCreate = () => {
    try {
      const fd = fs.openSync(lockFile, 'wx')
      fs.writeFileSync(fd, JSON.stringify(payload), 'utf8')
      fs.fsyncSync(fd)
      fs.closeSync(fd)
      return true
    } catch (error) {
      if (error.code === 'EEXIST') return false
      throw error
    }
  }

  if (!tryCreate()) {
    const existing = readLock(lockFile)
    const reason = staleReason(existing, ttlMs)
    if (!reason) {
      throw wbError(CODES.LOCKED, `有人在写这一片工作区（pid ${existing?.pid ?? '?'}，${existing?.at ?? '?'} 取的锁）。`, {
        hint: `等 ${Math.round((existing?.ttl ?? ttlMs) / 1000)} 秒后重试；如果那个进程已经异常退出，锁会在 TTL 到期后被回收。`,
        data: { pid: existing?.pid ?? null, at: existing?.at ?? null, ttl: existing?.ttl ?? ttlMs, host: existing?.host ?? null, reason },
      })
    }
    // 脏锁：**比对 token 后**再删
    const again = readLock(lockFile)
    if (again && again.token !== existing?.token) {
      throw wbError(CODES.LOCKED, '回收脏锁时发现别人刚重建了锁。', { hint: '重试一次。', data: { reason } })
    }
    try {
      fs.unlinkSync(lockFile)
    } catch {
      /* 已被别人回收 */
    }
    if (!tryCreate()) {
      throw wbError(CODES.LOCKED, '回收脏锁后仍然抢不到。', { hint: '重试一次；仍失败就检查是否有另一个 DSH 会话在写同一工作区。' })
    }
  }

  const state = { token, payload, depth: 1, heartbeat: null }
  state.heartbeat = setInterval(() => {
    try {
      const current = readLock(lockFile)
      if (current?.token !== token) {
        clearInterval(state.heartbeat)
        return
      }
      payload.at = nowIso()
      fs.writeFileSync(lockFile, JSON.stringify(payload), 'utf8')
    } catch {
      /* 长写期间刷新失败不致命：TTL 到期后别的写者会回收 */
    }
  }, HEARTBEAT_MS)
  if (typeof state.heartbeat.unref === 'function') state.heartbeat.unref()

  HELD.set(lockFile, state)
  return makeLease(lockFile, state)
}
