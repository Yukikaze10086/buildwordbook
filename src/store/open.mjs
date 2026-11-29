// **唯一**允许 `new DatabaseSync` 的地方（禁止事项 18）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-store-open

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema, schemaVersionOf, SCHEMA_VERSION } from './schema.mjs'
import { wbError, CODES } from '../core/envelope.mjs'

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
