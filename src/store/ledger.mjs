// 台账读写。2.1 的台账**在库里**（D-2）：`revisions` 是唯一载体，NDJSON 降级为导出物。
//
// 两条不许动的语义：
//   · `reason` 必填（DDL 里还有触发器兜底）；
//   · `reset` 不删台账（见 reset.mjs）。
import fs from 'node:fs'
import path from 'node:path'
import { insertRevision, listRevisions, countRevisions, getRevision, nextRevOf } from './dao.mjs'
import { wbError, CODES } from '../core/envelope.mjs'
import { nowIso } from '../core/fault.mjs'

const ACTIONS = new Set(['write', 'append', 'delete', 'restore', 'move', 'merge', 'import', 'repair', 'relink', 'variant'])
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

/** 导出成 NDJSON（**导出物**，不是真相；删掉不影响库）。 */
export function exportLedger(db, { outFile, groupId = null, limit = 100000 } = {}) {
  if (!outFile) throw wbError(CODES.INTERNAL_ERROR, 'exportLedger 需要 outFile')
  fs.mkdirSync(path.dirname(outFile), { recursive: true })
  const rows = listRevisions(db, { groupId, limit })
  // 导出的顺序是**时间正序**（人读台账是从头看），所以再翻一次
  const lines = rows.slice().reverse().map((row) => JSON.stringify(row))
  const tmp = `${outFile}.tmp-${process.pid}`
  fs.writeFileSync(tmp, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8')
  fs.renameSync(tmp, outFile)
  return { path: outFile, rows: lines.length, bytes: fs.statSync(outFile).size }
}

/**
 * 迁移用：2.0 的 NDJSON 台账 → revisions。
 * `entry_key` 必须由调用方重算成 16hex（P0-6），这里只负责原样保留 `rev`。
 */
export function importLegacyLedger(db, { lines, mapKey }) {
  const result = { inserted: 0, skipped: 0, keyMisses: 0 }
  const stmt = db.prepare(
    `INSERT OR IGNORE INTO revisions(rev,at,actor,session_id,batch_id,action,sid,entry_key,group_id,field,before,after,reason,parent_rev,origin)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  )
  for (const line of lines) {
    const text = String(line ?? '').trim()
    if (!text) continue
    let row
    try {
      row = JSON.parse(text)
    } catch {
      result.skipped += 1
      continue
    }
    const mapped = mapKey ? mapKey(row) : null
    if (!mapped?.entry_key) result.keyMisses += 1
    try {
      // rev 现为每条目独立且 NOT NULL：导入按 entry_key 依次给号（保留原顺序，不保留原全局编号）
    const entryKey = mapped?.entry_key ?? null
    const assignedRev = entryKey
      ? Number(db.prepare('SELECT IFNULL(MAX(rev),0) AS n FROM revisions WHERE entry_key=?').get(entryKey)?.n ?? 0) + 1
      : Number(row.rev ?? 1)
    const info = stmt.run(
        assignedRev,
        row.at ?? row.atIso ?? new Date().toISOString(),
        row.actor ?? 'agent',
        row.session_id ?? null,
        row.batch_id ?? null,
        row.action ?? 'write',
        mapped?.sid ?? null,
        mapped?.entry_key ?? null,
        mapped?.group_id ?? null,
        row.field ?? null,
        row.before ?? null,
        row.after ?? null,
        String(row.reason ?? row.note ?? '导入 2.0 台账').trim() || '导入 2.0 台账',
        row.parent_rev ?? null,
        row.origin ?? 'import',
      )
      if (info.changes > 0) result.inserted += 1
      else result.skipped += 1
    } catch {
      result.skipped += 1
    }
  }
  return result
}
