// 写租约（施工 §6.4 ① / RC-9）。
//
// 原子性靠 `fs.openSync(file,'wx')`：要么创建成功（我拿到锁），要么 EEXIST。
// 回收脏锁的判据只有两条：**持锁进程已死**，或**超过 TTL 没刷新**。
// 回收前必须再读一次 token 并比对——否则会误删别人刚重建的新锁。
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
 * 抢写租约。
 * @returns {{token: string, file: string, refresh: Function, release: Function}}
 */
export function acquireLock({ lockFile, ttlMs = DEFAULT_TTL_MS, ownerPid = process.pid } = {}) {
  if (!lockFile) throw wbError(CODES.INTERNAL_ERROR, 'acquireLock 需要 lockFile')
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

  const heartbeat = setInterval(() => {
    try {
      const current = readLock(lockFile)
      if (current?.token !== token) {
        clearInterval(heartbeat)
        return
      }
      payload.at = nowIso()
      fs.writeFileSync(lockFile, JSON.stringify(payload), 'utf8')
    } catch {
      /* 长写期间刷新失败不致命：TTL 到期后别的写者会回收 */
    }
  }, HEARTBEAT_MS)
  if (typeof heartbeat.unref === 'function') heartbeat.unref()

  return {
    token,
    file: lockFile,
    refresh() {
      payload.at = nowIso()
      try {
        fs.writeFileSync(lockFile, JSON.stringify(payload), 'utf8')
      } catch {
        /* 同上 */
      }
    },
    release() {
      clearInterval(heartbeat)
      try {
        const current = readLock(lockFile)
        if (current && current.token !== token) return
        fs.unlinkSync(lockFile)
      } catch {
        /* 已经不在了 */
      }
    },
  }
}

export function lockStatus(lockFile) {
  const lock = readLock(lockFile)
  if (!lock) return { locked: false }
  return { locked: true, ...lock, stale: Boolean(staleReason(lock, DEFAULT_TTL_MS)) }
}
