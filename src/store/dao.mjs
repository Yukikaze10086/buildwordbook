// 纯 DAO：**所有 SQL 只在这里**（禁止事项 14：一律 prepare + bind，禁止拼 SQL）。
//
// 签名约定：凡是有组概念的读，第一个参数里都显式带 `groupId`。
// 这不是风格问题——P0-4 的越组读取就是从这里堵的。
import { wbError, CODES } from '../core/envelope.mjs'

const nowOf = (db) => {
  const row = db.prepare('SELECT value FROM meta WHERE key=?').get('last_touch')
  return row?.value ?? null
}

/* ------------------------------ meta ------------------------------ */

export function getMeta(db, key) {
  return db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value))
  return value
}

/** 单调计数器：码必须全库唯一（P0-7），所以用 meta 的计数器而不是"取最大值+1"。 */
export function bumpCounter(db, key) {
  const current = Number(getMeta(db, key) ?? 0)
  const next = current + 1
  setMeta(db, key, next)
  return next
}

/* ------------------------------ groups ------------------------------ */

export function getGroup(db, gid) {
  return db.prepare('SELECT * FROM groups WHERE gid=?').get(gid) ?? null
}

export function getGroupByName(db, name) {
  return db.prepare('SELECT * FROM groups WHERE name=?').get(name) ?? null
}

export function listGroups(db, { includeArchived = true } = {}) {
  const sql = includeArchived
    ? 'SELECT * FROM groups ORDER BY gid'
    : 'SELECT * FROM groups WHERE archived_at IS NULL ORDER BY gid'
  return db.prepare(sql).all()
}

export function insertGroup(db, { gid, name, dir = '', createdAt }) {
  db.prepare('INSERT INTO groups(gid,name,dir,created_at) VALUES (?,?,?,?)').run(gid, name, dir, createdAt)
  return getGroup(db, gid)
}

export function renameGroup(db, gid, name) {
  db.prepare('UPDATE groups SET name=? WHERE gid=?').run(name, gid)
}

export function archiveGroup(db, gid, at) {
  db.prepare('UPDATE groups SET archived_at=? WHERE gid=?').run(at, gid)
}

export function nextGroupGid(db) {
  const rows = db.prepare("SELECT gid FROM groups ORDER BY gid").all()
  const used = new Set(rows.map((r) => r.gid))
  for (let i = 1; i <= 99; i += 1) {
    const gid = String(i).padStart(2, '0')
    if (!used.has(gid)) return gid
  }
  throw wbError(CODES.INTERNAL_ERROR, '组码耗尽（最多 99 个组）。', { hint: '归档不用的组后再建；DDL 不会扩位。' })
}

/* ------------------------------ codebook ------------------------------ */

export function getCode(db, scope, key) {
  return db.prepare('SELECT code FROM codebook WHERE scope=? AND key=?').get(scope, key)?.code ?? null
}

export function putCode(db, { scope, key, code, createdAt }) {
  db.prepare('INSERT INTO codebook(scope,key,code,created_at) VALUES (?,?,?,?)').run(scope, key, code, createdAt)
  return code
}

export function listCodes(db, scope) {
  return db.prepare('SELECT * FROM codebook WHERE scope=? ORDER BY code').all(scope)
}

/* ------------------------------ entries ------------------------------ */

const ENTRY_FIELDS = Object.freeze([
  'entry_key',
  'group_id',
  'category_code',
  'file_code',
  'name',
  'category_id',
  'section_path',
  'parent_sid',
  'level',
  'ord',
  'file',
  'start_line',
  'end_line',
  'brief',
  'mtime_ms',
  'size',
  'hash',
  'created_at',
  'updated_at',
  'deleted_at',
  'current_rev',
])

export function insertEntry(db, row) {
  const cols = ['sid']
  const values = [row.sid]
  for (const field of ENTRY_FIELDS) {
    if (row[field] === undefined) continue
    cols.push(field)
    values.push(row[field] ?? null)
  }
  const sql = `INSERT INTO entries(${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`
  db.prepare(sql).run(...values)
  return getEntryBySid(db, row.sid)
}

const PATCHABLE = new Set([
  'name',
  'category_id',
  'category_code',
  'file_code',
  'section_path',
  'parent_sid',
  'level',
  'ord',
  'file',
  'start_line',
  'end_line',
  'brief',
  'mtime_ms',
  'size',
  'hash',
  'updated_at',
  'deleted_at',
  'current_rev',
  'entry_key',
])

/** 只允许白名单列（禁止把入参名字直接拼进 SET）。 */
export function updateEntry(db, sid, patch) {
  const keys = Object.keys(patch).filter((k) => PATCHABLE.has(k))
  if (keys.length === 0) return getEntryBySid(db, sid)
  const sql = `UPDATE entries SET ${keys.map((k) => `${k}=?`).join(',')} WHERE sid=?`
  db.prepare(sql).run(...keys.map((k) => patch[k] ?? null), sid)
  return getEntryBySid(db, sid)
}

export function getEntryBySid(db, sid) {
  return db.prepare('SELECT * FROM entries WHERE sid=?').get(sid) ?? null
}

export function getEntryBySidInGroup(db, sid, groupId) {
  return db.prepare('SELECT * FROM entries WHERE sid=? AND group_id=?').get(sid, groupId) ?? null
}

export function getEntryByKey(db, entryKey) {
  return db.prepare('SELECT * FROM entries WHERE entry_key=?').get(entryKey) ?? null
}

export function findTopEntry(db, { groupId, categoryId, sectionPath, name, includeDeleted = false }) {
  const sql = includeDeleted
    ? 'SELECT * FROM entries WHERE group_id=? AND category_id=? AND section_path=? AND name=? AND parent_sid IS NULL'
    : 'SELECT * FROM entries WHERE group_id=? AND category_id=? AND section_path=? AND name=? AND parent_sid IS NULL AND deleted_at IS NULL'
  return db.prepare(sql).get(groupId, categoryId, sectionPath, name) ?? null
}

export function findChildEntry(db, { groupId, parentSid, name, includeDeleted = false }) {
  const sql = includeDeleted
    ? 'SELECT * FROM entries WHERE group_id=? AND parent_sid=? AND name=?'
    : 'SELECT * FROM entries WHERE group_id=? AND parent_sid=? AND name=? AND deleted_at IS NULL'
  return db.prepare(sql).get(groupId, parentSid, name) ?? null
}

export function listEntriesByFile(db, { groupId, file, includeDeleted = false }) {
  const sql = includeDeleted
    ? 'SELECT * FROM entries WHERE group_id=? AND file=? ORDER BY level, ord, start_line'
    : 'SELECT * FROM entries WHERE group_id=? AND file=? AND deleted_at IS NULL ORDER BY level, ord, start_line'
  return db.prepare(sql).all(groupId, file)
}

export function listChildren(db, parentSid) {
  return db.prepare('SELECT * FROM entries WHERE parent_sid=? AND deleted_at IS NULL ORDER BY ord, name').all(parentSid)
}

export function listEntries(db, { groupId, categoryId = null, includeDeleted = false }) {
  const clauses = ['group_id=?']
  const params = [groupId]
  if (categoryId) {
    clauses.push('category_id=?')
    params.push(categoryId)
  }
  if (!includeDeleted) clauses.push('deleted_at IS NULL')
  return db.prepare(`SELECT * FROM entries WHERE ${clauses.join(' AND ')} ORDER BY category_id, section_path, level, name`).all(...params)
}

export function countEntries(db, { groupId = null, includeDeleted = false } = {}) {
  const clauses = []
  const params = []
  if (groupId) {
    clauses.push('group_id=?')
    params.push(groupId)
  }
  if (!includeDeleted) clauses.push('deleted_at IS NULL')
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
  return db.prepare(`SELECT COUNT(*) AS n FROM entries${where}`).get(...params).n
}

export function hasChildren(db, sid) {
  return db.prepare('SELECT EXISTS(SELECT 1 FROM entries WHERE parent_sid=? AND deleted_at IS NULL) AS yes').get(sid).yes === 1
}

export function softDeleteEntry(db, sid, at) {
  db.prepare('UPDATE entries SET deleted_at=?, updated_at=? WHERE sid=? AND deleted_at IS NULL').run(at, at, sid)
}

export function hardDeleteEntry(db, sid) {
  db.prepare('DELETE FROM entries WHERE sid=?').run(sid)
}

export function allSidsEverUsed(db) {
  const rows = db.prepare('SELECT sid FROM entries WHERE sid IS NOT NULL').all()
  return new Set(rows.map((r) => r.sid))
}

/* ------------------------------ relations ------------------------------ */

export function insertRelation(db, rel) {
  db.prepare(
    `INSERT INTO relations(group_id,source_sid,target_sid,core,label,reason,origin,confidence,created_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(source_sid,target_sid,core,label) DO NOTHING`,
  ).run(rel.group_id, rel.source_sid, rel.target_sid, rel.core, rel.label ?? '', rel.reason ?? '', rel.origin ?? 'agent', rel.confidence ?? 1.0, rel.created_at)
}

export function deleteRelation(db, { sourceSid, targetSid, core, label }) {
  const row = db
    .prepare('DELETE FROM relations WHERE source_sid=? AND target_sid=? AND core=? AND label=?')
    .run(sourceSid, targetSid, core, label ?? '')
  return row.changes > 0
}

export function listRelations(db, { groupId, sid = null, core = null, includeMention = false, limit = 200 }) {
  const clauses = ['r.group_id=?']
  const params = [groupId]
  if (sid) {
    clauses.push('(r.source_sid=? OR r.target_sid=?)')
    params.push(sid, sid)
  }
  if (core) {
    clauses.push('r.core=?')
    params.push(core)
  }
  if (!includeMention) clauses.push("r.core <> 'mentions'")
  params.push(limit)
  return db
    .prepare(
      `SELECT r.* FROM relations r
       JOIN entries s ON s.sid=r.source_sid AND s.deleted_at IS NULL
       JOIN entries t ON t.sid=r.target_sid AND t.deleted_at IS NULL
       WHERE ${clauses.join(' AND ')}
       ORDER BY r.core, r.label LIMIT ?`,
    )
    .all(...params)
}

export function countRelations(db, { groupId, core = null }) {
  const sql = core
    ? 'SELECT COUNT(*) AS n FROM v_graph_edges WHERE group_id=? AND core=?'
    : 'SELECT COUNT(*) AS n FROM v_graph_edges WHERE group_id=?'
  return core ? db.prepare(sql).get(groupId, core).n : db.prepare(sql).get(groupId).n
}

/** 提及边重算：**只清本组**（P0-11）。 */
export function deleteScriptMentions(db, groupId) {
  return db.prepare("DELETE FROM relations WHERE group_id=? AND origin='script'").run(groupId).changes
}

export function danglingEdges(db) {
  return db
    .prepare(
      `SELECT r.* FROM relations r
       LEFT JOIN entries s ON s.sid=r.source_sid AND s.deleted_at IS NULL
       LEFT JOIN entries t ON t.sid=r.target_sid AND t.deleted_at IS NULL
       WHERE s.sid IS NULL OR t.sid IS NULL`,
    )
    .all()
}

/* ------------------------------ revisions（台账） ------------------------------ */

export function insertRevision(db, rev) {
  const columns = ['rev', 'at', 'actor', 'session_id', 'batch_id', 'action', 'sid', 'entry_key', 'group_id', 'field', 'before', 'after', 'reason', 'parent_rev', 'origin']
  const values = columns.map((c) => rev[c] ?? null)
  db.prepare(`INSERT INTO revisions(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...values)
  return db.prepare('SELECT * FROM revisions WHERE rowid=last_insert_rowid()').get()
}

export function listRevisions(db, { groupId = null, sid = null, entryKey = null, from = null, to = null, limit = 200, offset = 0 } = {}) {
  const clauses = []
  const params = []
  if (groupId) {
    clauses.push('group_id=?')
    params.push(groupId)
  }
  if (sid) {
    clauses.push('sid=?')
    params.push(sid)
  }
  if (entryKey) {
    clauses.push('entry_key=?')
    params.push(entryKey)
  }
  if (from !== null) {
    clauses.push('rev>=?')
    params.push(from)
  }
  if (to !== null) {
    clauses.push('rev<=?')
    params.push(to)
  }
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
  params.push(limit, offset)
  return db.prepare(`SELECT * FROM revisions${where} ORDER BY rev DESC LIMIT ? OFFSET ?`).all(...params)
}

export function countRevisions(db, { groupId = null } = {}) {
  const sql = groupId ? 'SELECT COUNT(*) AS n FROM revisions WHERE group_id=?' : 'SELECT COUNT(*) AS n FROM revisions'
  return groupId ? db.prepare(sql).get(groupId).n : db.prepare(sql).get().n
}

export function getRevision(db, rev, { entryKey = null } = {}) {
  // rev 现在是**每条目独立**的，所以取某一版必须带 entry_key（否则会拿到别的条目的第 N 版）
  if (entryKey) return db.prepare('SELECT * FROM revisions WHERE rev=? AND entry_key=?').get(rev, entryKey) ?? null
  return db.prepare('SELECT * FROM revisions WHERE rev=?').get(rev) ?? null
}

/** 某条条目下一个可用的 rev（1 起）。 */
export function nextRevOf(db, entryKey) {
  if (!entryKey) return 1
  const row = db.prepare('SELECT IFNULL(MAX(rev),0) AS n FROM revisions WHERE entry_key=?').get(entryKey)
  return Number(row?.n ?? 0) + 1
}

/* ------------------------------ variants ------------------------------ */

export function insertVariant(db, v) {
  db.prepare('INSERT INTO variants(entry_key,group_id,label,status,rationale,body_path,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)').run(
    v.entry_key,
    v.group_id ?? null,
    v.label ?? '',
    v.status ?? 'draft',
    v.rationale ?? '',
    v.body_path ?? null,
    v.created_at,
    v.updated_at ?? v.created_at,
  )
  return db.prepare('SELECT * FROM variants WHERE id=last_insert_rowid()').get()
}

export function listVariants(db, { entryKey = null, groupId = null, limit = 100 } = {}) {
  const clauses = []
  const params = []
  if (entryKey) {
    clauses.push('entry_key=?')
    params.push(entryKey)
  }
  if (groupId) {
    clauses.push('group_id=?')
    params.push(groupId)
  }
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
  params.push(limit)
  return db.prepare(`SELECT * FROM variants${where} ORDER BY created_at DESC LIMIT ?`).all(...params)
}

export function setVariantStatus(db, id, status) {
  db.prepare('UPDATE variants SET status=?, updated_at=? WHERE id=?').run(status, new Date().toISOString(), id)
  return db.prepare('SELECT * FROM variants WHERE id=?').get(id) ?? null
}

/* ------------------------------ source_events ------------------------------ */

export function insertSourceEvent(db, e) {
  db.prepare('INSERT INTO source_events(entry_key,group_id,at,kind,ref,quote,confidence,created_at) VALUES (?,?,?,?,?,?,?,?)').run(
    e.entry_key,
    e.group_id ?? null,
    e.at,
    e.kind ?? 'user',
    e.ref ?? null,
    e.quote ?? null,
    e.confidence ?? 'exact',
    e.created_at ?? e.at,
  )
  return db.prepare('SELECT * FROM source_events WHERE id=last_insert_rowid()').get()
}

/**
 * 删掉同键的来源事件（W-15 去重）。
 * 同一条目把同一段正文写两遍时，`@ts` 事件必须仍是一行。
 */
export function deleteSourceEvents(db, { entryKey = null, at = null, ref = null, kind = null, confidence = null } = {}) {
  const clauses = []
  const params = []
  if (entryKey !== null) {
    clauses.push('entry_key=?')
    params.push(entryKey)
  }
  if (at !== null) {
    clauses.push('at=?')
    params.push(at)
  }
  if (ref !== null) {
    clauses.push('ref IS ?')
    params.push(ref)
  }
  if (kind !== null) {
    clauses.push('kind=?')
    params.push(kind)
  }
  if (confidence !== null) {
    clauses.push('confidence=?')
    params.push(confidence)
  }
  if (clauses.length === 0) return 0
  return db.prepare(`DELETE FROM source_events WHERE ${clauses.join(' AND ')}`).run(...params).changes
}

export function listSourceEvents(db, { entryKey = null, groupId = null, limit = 500 } = {}) {
  const clauses = []
  const params = []
  if (entryKey) {
    clauses.push('entry_key=?')
    params.push(entryKey)
  }
  if (groupId) {
    clauses.push('group_id=?')
    params.push(groupId)
  }
  const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : ''
  params.push(limit)
  return db.prepare(`SELECT * FROM source_events${where} ORDER BY at, kind, ref LIMIT ?`).all(...params)
}

export function countSourceEvents(db, { groupId = null } = {}) {
  const sql = groupId ? 'SELECT COUNT(*) AS n FROM source_events WHERE group_id=?' : 'SELECT COUNT(*) AS n FROM source_events'
  return groupId ? db.prepare(sql).get(groupId).n : db.prepare(sql).get().n
}

/* ------------------------------ import_issues ------------------------------ */

export function insertIssue(db, issue) {
  db.prepare('INSERT INTO import_issues(file,severity,code,message,line,origin,created_at) VALUES (?,?,?,?,?,?,?)').run(
    issue.file,
    issue.severity ?? 'warning',
    issue.code ?? 'IMPORT',
    issue.message ?? '',
    issue.line ?? null,
    issue.origin ?? 'build',
    issue.created_at ?? new Date().toISOString(),
  )
}

export function listIssues(db, { origin = null, limit = 200 } = {}) {
  if (origin) return db.prepare('SELECT * FROM import_issues WHERE origin=? ORDER BY id DESC LIMIT ?').all(origin, limit)
  return db.prepare('SELECT * FROM import_issues ORDER BY id DESC LIMIT ?').all(limit)
}

export function clearIssues(db, origin) {
  return db.prepare('DELETE FROM import_issues WHERE origin=?').run(origin).changes
}

/* ------------------------------ 统计 ------------------------------ */

export function storeCounts(db) {
  const one = (sql) => db.prepare(sql).get().n
  return {
    entries: one('SELECT COUNT(*) AS n FROM entries WHERE deleted_at IS NULL'),
    entriesDeleted: one('SELECT COUNT(*) AS n FROM entries WHERE deleted_at IS NOT NULL'),
    relations: one('SELECT COUNT(*) AS n FROM relations'),
    revisions: one('SELECT COUNT(*) AS n FROM revisions'),
    variants: one('SELECT COUNT(*) AS n FROM variants'),
    sourceEvents: one('SELECT COUNT(*) AS n FROM source_events'),
    groups: one('SELECT COUNT(*) AS n FROM groups WHERE archived_at IS NULL'),
    issues: one('SELECT COUNT(*) AS n FROM import_issues'),
  }
}

export { nowOf }
