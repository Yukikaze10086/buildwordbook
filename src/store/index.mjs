// 存储层入口：连接 / 事务 / 台账（2026-12-03 由 store/{open,tx,ledger}.mjs 合并）。
//
// 为什么合成一个：三者是同一条写链的三段 —— 开连接（open）→ 包事务（tx）→ 记台账（ledger），
// 调用方（write / reconcile / remove / context / 面板通道）几乎总是同时用其中两三段。
// `dao.mjs` 仍独立：它是纯 SQL 的唯一落点，600 行，谁都要 import，合并只会让它更重。
// 原设计说明见 docs/代码解析.md#src-store-open / #src-store-tx / #src-store-ledger。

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

/**
 * 打开（或新建）库。
 * @param {{file: string, readOnly?: boolean, create?: boolean, now?: () => string}} options
 */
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
  // 已存在的库：校验版本（<4 → SCHEMA_TOO_OLD，不自动迁移）
  ensureSchema(db, { now })
  return db
}

export function closeStore(db) {
  if (!db) return
  try {
    // 把 WAL 收进主库，避免"只 rename 主库丢最后一批事务"（施工 P0-5）
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  } catch {
    /* 只读连接或已关闭时忽略 */
  }
  try {
    db.close()
  } catch {
    /* 已关闭 */
  }
}

/** 进程内缓存：同一工作区在一个进程里只开一条连接（面板与工具共用）。 */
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
      /* 事务可能已被 SQLite 自动回滚 */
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

/**
 * 记一笔。`actor` / `session_id` / `batch_id` / `origin` 由工具层从 exec 注入
 * （禁止事项 15：不许来自入参），这里只做兜底校验。
 */
export function appendRevision(db, rev) {
  const reason = String(rev.reason ?? '').trim()
  if (!reason) throw wbError(CODES.INVALID_CONTENT, 'revisions.reason 不能为空。', { hint: '写一句"为什么改"，例如「补上换羽假的社会后果」。' })
  const action = String(rev.action ?? '')
  if (!ACTIONS.has(action)) throw wbError(CODES.INVALID_CONTENT, `未知的台账动作：${action || '(空)'}`, { hint: `合法动作：${[...ACTIONS].join(' / ')}` })
  const actor = String(rev.actor ?? 'agent')
  if (!ACTORS.has(actor)) throw wbError(CODES.INVALID_CONTENT, `未知的台账 actor：${actor}`)

  return insertRevision(db, {
    /** rev 是**每条目独立**的：由台账自己算下一版（不信调用方传的值，避免全库序号混进来） */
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

