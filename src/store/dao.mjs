// 纯 DAO：**所有 SQL 只在这里**（禁止事项 14：一律 prepare + bind，禁止拼 SQL）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-store-dao

import { wbError, CODES } from '../core/envelope.mjs'

/* ------------------------------ meta ------------------------------ */

export function getMeta(db, key) {
  return db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null
}

export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value))
  return value
}

/* ------------------------------ groups ------------------------------ */

export function getGroup(db, gid) {
  return db.prepare('SELECT * FROM groups WHERE gid=?').get(gid) ?? null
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

/**
 * 本组计数（2026-12-01）：面板「刷新」与 `wb_status` 曾经各写一份裸 SQL 数条目，
 * 于是同一个键名 `entries` 在两个出口给出两个数（注释里还留着那次吵架的记录：
 * 「面板说 3 篇、工具说 7 篇，用户没法判断哪个是真的」）。
 * 现在只有一个口径，两处都从这里取。
 */
export function groupCounts(db, groupId) {
  const one = (sql, ...params) => Number(db.prepare(sql).get(...params)?.n ?? 0)
  return {
    entries: one('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL', groupId),
    topEntries: one('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL AND parent_sid IS NULL', groupId),
    children: one('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL AND parent_sid IS NOT NULL', groupId),
    deleted: one('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NOT NULL', groupId),
    revisions: one('SELECT COUNT(*) AS n FROM revisions WHERE group_id=?', groupId),
    relations: one('SELECT COUNT(*) AS n FROM relations WHERE group_id=?', groupId),
  }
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

/**
 * 一次 GROUP BY 拿回本组全部 core 的边数（P2-7）。
 *
 * 为什么单独开一条：`graphStats` 原来按 core 逐个 `countRelations`，16 条关系就是 16 次
 * 走视图 + JOIN 的全表扫描，图一大就很贵。这里只扫一遍，缺的 core 由调用方补 0。
 *
 * @returns {Record<string, number>} core → 边数（没边的 core 不在结果里）
 */
export function countRelationsByCore(db, { groupId }) {
  const rows = db.prepare('SELECT core, COUNT(*) AS n FROM v_graph_edges WHERE group_id=? GROUP BY core').all(groupId)
  const out = {}
  for (const row of rows) out[row.core] = Number(row.n)
  return out
}

/**
 * 本组关系里出现过的 core 及条数（含 **v_graph_edges 看不见的**死边）。
 *
 * 为什么不用 `listRelations`：它 JOIN 活条目，端点软删的行会被过滤掉；
 * 而"库里躺着一个非法 core"这种体检恰恰要看得见全部行，否则脏数据永远隐身。
 */
export function listDistinctCores(db, { groupId }) {
  return db.prepare('SELECT core, COUNT(*) AS n FROM relations WHERE group_id=? GROUP BY core ORDER BY core').all(groupId)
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

/* ------------------------------ aliases（2026-12-03，I1） ------------------------------ */

/** 组内别名 → 存活的条目（软删的不返回：删了条目，别名就不该再命中）。 */
export function listEntriesByAlias(db, { groupId, alias }) {
  return db
    .prepare(
      `SELECT e.* FROM aliases a
       JOIN entries e ON e.sid=a.sid AND e.deleted_at IS NULL
       WHERE a.group_id=? AND a.alias=?`,
    )
    .all(groupId, alias)
}

/** 某条目的别名清单（读回执与校验共用）。 */
export function listAliases(db, { groupId, sid = null }) {
  const rows = sid
    ? db.prepare('SELECT alias FROM aliases WHERE group_id=? AND sid=? ORDER BY alias').all(groupId, sid)
    : db.prepare('SELECT alias FROM aliases WHERE group_id=? ORDER BY alias').all(groupId)
  return rows.map((row) => row.alias)
}

export function insertAlias(db, { alias, groupId, sid, createdAt }) {
  db.prepare('INSERT OR IGNORE INTO aliases(alias,group_id,sid,created_at) VALUES (?,?,?,?)').run(alias, groupId, sid, createdAt)
  return alias
}

export function deleteAlias(db, { groupId, sid, alias }) {
  return db.prepare('DELETE FROM aliases WHERE group_id=? AND sid=? AND alias=?').run(groupId, sid, alias).changes
}

/** 别名被谁占着（排除自己，供"只加不删"的增量写用）。 */
export function findAliasOwner(db, { groupId, alias, excludeSid = null }) {
  const row = excludeSid
    ? db.prepare('SELECT * FROM aliases WHERE group_id=? AND alias=? AND sid<>?').get(groupId, alias, excludeSid)
    : db.prepare('SELECT * FROM aliases WHERE group_id=? AND alias=?').get(groupId, alias)
  return row ?? null
}

/** 组内**顶层存活条目**按名字（不分类别），用于"别名不能撞别人的名字"。 */
export function findLiveTopByName(db, { groupId, name }) {
  return db
    .prepare('SELECT * FROM entries WHERE group_id=? AND name=? AND parent_sid IS NULL AND deleted_at IS NULL LIMIT 1')
    .get(groupId, name) ?? null
}

/** 别名体检：悬空（条目没了）+ 与他人重名（供 wb_validate）。 */
export function aliasIssues(db, { groupId }) {
  return db
    .prepare(
      `SELECT a.alias AS alias, a.sid AS sid,
              e.sid AS live_sid, e.name AS entry_name,
              (SELECT x.sid FROM entries x WHERE x.group_id=a.group_id AND x.name=a.alias AND x.deleted_at IS NULL AND x.parent_sid IS NULL AND x.sid<>a.sid LIMIT 1) AS name_owner
       FROM aliases a LEFT JOIN entries e ON e.sid=a.sid AND e.deleted_at IS NULL
       WHERE a.group_id=?`,
    )
    .all(groupId)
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


/* --------------- 2026-12-01：把散在 core / panel 的裸 SQL 收回来 --------------- */

/** 本组「顶层条目」数（不含子条目）。面板执行区与动作层都要这个数。 */
export function countTopEntries(db, { groupId }) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL AND parent_sid IS NULL').get(groupId)?.n ?? 0)
}

/**
 * sid 是否已被占用（entries 含软删 + revisions 都查）。
 *
 * 为什么要跨表：reset 之后重建条目时，旧台账里可能还留着这个 sid ——
 * 只查 entries 会复用旧 sid，让台账指到新条目上。
 */
export function sidTaken(db, sid) {
  const inEntries = db.prepare('SELECT 1 FROM entries WHERE sid=? LIMIT 1').get(sid)
  if (inEntries) return true
  return Boolean(db.prepare('SELECT 1 FROM revisions WHERE sid=? LIMIT 1').get(sid))
}

/** 代码本：`scope` 为 category / file，`key` 是分类键或文件相对路径。 */
export function getCodebookCode(db, { scope, key }) {
  return db.prepare('SELECT code FROM codebook WHERE scope=? AND key=?').get(scope, key)?.code ?? null
}

export function insertCodebookEntry(db, { scope, key, code, createdAt }) {
  db.prepare('INSERT INTO codebook(scope,key,code,created_at) VALUES (?,?,?,?)').run(scope, key, code, createdAt)
  return code
}

/**
 * 某 entry_key 在台账里最后一任 sid。
 *
 * 同一段逻辑原先在 `core/write.mjs` 与 `core/reconcile.mjs` 各写了一遍 ——
 * 两份「reset 之后重建要不要沿用旧 sid」的判定，改一处忘一处就会分叉。
 */
export function latestSidByEntryKey(db, entryKey) {
  return db.prepare('SELECT sid FROM revisions WHERE entry_key=? AND sid IS NOT NULL ORDER BY rev DESC LIMIT 1').get(entryKey)?.sid ?? null
}

/** 父条目改名/换分类后，把子条目的 file 列一起搬到新文件名。 */
export function reassignChildrenFile(db, { parentSid, file }) {
  return db.prepare('UPDATE entries SET file=? WHERE parent_sid=?').run(file, parentSid).changes
}

/** 组名是否已被占用（可排除自己，供改名用）。 */
export function groupNameTaken(db, { name, excludeGid = null } = {}) {
  const row = excludeGid
    ? db.prepare('SELECT 1 FROM groups WHERE name=? AND gid<>?').get(name, excludeGid)
    : db.prepare('SELECT 1 FROM groups WHERE name=?').get(name)
  return Boolean(row)
}

/** 本组存活条目的 sid 列表（归档时按 sid 逐个软删）。 */
export function listLiveSids(db, { groupId }) {
  return db.prepare('SELECT sid FROM entries WHERE group_id=? AND deleted_at IS NULL').all(groupId).map((row) => row.sid)
}

/** 台账概况：条数 + 最后一次修订时间（面板进度用）。 */
export function revisionStats(db, { groupId }) {
  const row = db.prepare('SELECT COUNT(*) AS n, MAX(at) AS at FROM revisions WHERE group_id=?').get(groupId)
  return { count: Number(row?.n ?? 0), latestAt: row?.at ?? null }
}

/** 导出一组时把库裁成「只有这一组」：先清其它组，再回收空间并自检。 */
export function purgeOtherGroups(db, { groupId }) {
  db.exec('PRAGMA foreign_keys = ON')
  db.prepare('DELETE FROM entries WHERE group_id <> ?').run(groupId)
  db.prepare('DELETE FROM revisions WHERE group_id IS NOT NULL AND group_id <> ?').run(groupId)
  db.prepare('DELETE FROM relations WHERE group_id <> ?').run(groupId)
  db.prepare('DELETE FROM groups WHERE gid <> ?').run(groupId)
  db.exec('VACUUM')
  return db.prepare('PRAGMA integrity_check').get()
}

/** 存活条目总数（导出后核对用）。 */
export function countLiveEntries(db) {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM entries WHERE deleted_at IS NULL').get()?.n ?? 0)
}
