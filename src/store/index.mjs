// 存储层入口：连接 / 事务 / 台账（2026-12-03 由 store/{open,tx,ledger}.mjs 合并）。
// 原设计说明见 docs/代码解析.md#src-store-open / #src-store-tx / #src-store-ledger。
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema, schemaVersionOf, SCHEMA_VERSION } from './schema.mjs'
import { wbError, CODES, nowIso } from '../core/envelope.mjs'
import { insertRevision, listRevisions, countRevisions, getRevision, nextRevOf } from './dao.mjs'

/* ══════════ src/store/open.mjs ══════════ */
// **唯一**允许 `new DatabaseSync` 的地方（禁止事项 18）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-store-open

const BUSY_TIMEOUT_MS = 5000

function configure(db) {
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`)
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA recursive_triggers = ON')
}

export function openStore({ file, readOnly = false, create = true, now } = {}) {
  if (!file) throw wbError(CODES.INTERNAL_ERROR, 'openStore 需要库路径')
  const exists = fs.existsSync(file)
  if (readOnly && !exists) throw wbError(CODES.NOT_FOUND, `库不存在：${file}`)
  if (create && !readOnly) fs.mkdirSync(path.dirname(file), { recursive: true })

  const db = new DatabaseSync(file, { readOnly })
  configure(db)

  if (!readOnly && create && !exists) {
    ensureSchema(db, { now })
    return db
  }
  if (readOnly) {
    const version = schemaVersionOf(db)
    if (version !== SCHEMA_VERSION) {
      db.close()
      throw wbError(CODES.SCHEMA_TOO_OLD, `库版本是 ${version || '未知'}，只读打开也要求 ${SCHEMA_VERSION}。`, {
        hint: '跑迁移脚本生成新库后再读。',
      })
    }
    return db
  }

  ensureSchema(db, { now })
  return db
}

export function closeStore(db) {
  if (!db) return
  try {

    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } catch {

  }
  try {
    db.close()
  } catch {

  }
}

const CACHE = new Map()

export function openStoreCached({ file, readOnly = false, now } = {}) {
  const key = `${file}|${readOnly ? 'ro' : 'rw'}`
  const hit = CACHE.get(key)
  if (hit && hit.open) return hit.db
  const db = openStore({ file, readOnly, now })
  CACHE.set(key, { db, open: true })
  return db
}

export function closeAllStores() {
  for (const [, entry] of CACHE) {
    if (entry.open) {
      closeStore(entry.db)
      entry.open = false
    }
  }
  CACHE.clear()
}

/* ══════════ src/store/tx.mjs ══════════ */
// 写事务：`BEGIN IMMEDIATE` / `COMMIT` / 失败 `ROLLBACK`。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-store-tx

const IN_TX = new WeakSet()

function assertSync(result, api) {
  if (result && typeof result.then === 'function') {
    throw new Error(`${api} 不接受 async 闭包：COMMIT 会在 await 之前执行，事务会失去原子性。`)
  }
}

export function withWriteTx(db, fn) {
  if (IN_TX.has(db)) {
    const joined = fn()
    assertSync(joined, 'withWriteTx')
    return joined
  }
  db.exec('BEGIN IMMEDIATE')
  IN_TX.add(db)
  try {
    const result = fn()
    assertSync(result, 'withWriteTx')
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {

    }
    throw error
  } finally {
    IN_TX.delete(db)
  }
}

/* ══════════ src/store/ledger.mjs ══════════ */
// 台账读写。2.1 的台账**在库里**（D-2）：`revisions` 是唯一载体，NDJSON 降级为导出物。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-store-ledger

const ACTIONS = new Set(['write', 'append', 'delete', 'restore', 'move', 'merge', 'import', 'repair', 'relink', 'variant', 'alias'])
const ACTORS = new Set(['agent', 'user', 'import', 'external', 'repair', 'merge'])

export function appendRevision(db, rev) {
  const reason = String(rev.reason ?? '').trim()
  if (!reason) throw wbError(CODES.INVALID_CONTENT, 'revisions.reason 不能为空。', { hint: '写一句"为什么改"，例如「补上换羽假的社会后果」。' })
  const action = String(rev.action ?? '')
  if (!ACTIONS.has(action)) throw wbError(CODES.INVALID_CONTENT, `未知的台账动作：${action || '(空)'}`, { hint: `合法动作：${[...ACTIONS].join(' / ')}` })
  const actor = String(rev.actor ?? 'agent')
  if (!ACTORS.has(actor)) throw wbError(CODES.INVALID_CONTENT, `未知的台账 actor：${actor}`)

  return insertRevision(db, {

    rev: nextRevOf(db, rev.entry_key ?? null),
    at: rev.at ?? nowIso(),
    actor,
    session_id: rev.session_id ?? null,
    batch_id: rev.batch_id ?? null,
    action,
    sid: rev.sid ?? null,
    entry_key: rev.entry_key ?? null,
    group_id: rev.group_id ?? null,
    field: rev.field ?? null,
    before: rev.before ?? null,
    after: rev.after ?? null,
    reason,
    parent_rev: rev.parent_rev ?? null,
    origin: rev.origin ?? 'refine',
  })
}

export { listRevisions, countRevisions, getRevision }

