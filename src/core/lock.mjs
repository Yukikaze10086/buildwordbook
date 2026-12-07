// 写租约（施工 §6.4 ① / RC-9）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-lock
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { wbError, CODES, nowIso } from './envelope.mjs'

const DEFAULT_TTL_MS = 30_000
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

let LEASE_SCOPE = 0

const HELD = new Map()

function makeLease(lockFile, state) {
  let released = false
  return {
    token: state.token,
    file: lockFile,

    get depth() {
      return state.depth
    },
    refresh() {
      if (released) return
      state.payload.at = nowIso()
      try {
        fs.writeFileSync(lockFile, JSON.stringify(state.payload), 'utf8')
      } catch {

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

      }
    },
  }
}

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

    const again = readLock(lockFile)
    if (again && again.token !== existing?.token) {
      throw wbError(CODES.LOCKED, '回收脏锁时发现别人刚重建了锁。', { hint: '重试一次。', data: { reason } })
    }
    try {
      fs.unlinkSync(lockFile)
    } catch {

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

    }
  }, HEARTBEAT_MS)
  if (typeof state.heartbeat.unref === 'function') state.heartbeat.unref()

  HELD.set(lockFile, state)
  return makeLease(lockFile, state)
}
