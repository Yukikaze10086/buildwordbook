// schema v4 —— 施工文件 §5 的 DDL，**原样**。这里不发明任何一张表。
//
// 三条不许改的写法（都是实测踩出来的）：
//   1. `revisions.sid` 不加外键（加了之后 DELETE FROM entries 直接失败）；
//   2. 父子**分开**的部分唯一索引，顶层必须含 `section_path`；
//   3. `schema_version` 必须是 4（2.0 也是 3 但结构不同，同号会静默跳过迁移）。
import { wbError, CODES } from '../core/envelope.mjs'

export const SCHEMA_VERSION = 5

export const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS groups (
  gid        TEXT PRIMARY KEY,
  name       TEXT NOT NULL UNIQUE,
  dir        TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS codebook (
  scope      TEXT NOT NULL,
  key        TEXT NOT NULL,
  code       TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, key),
  UNIQUE (scope, code)
);

CREATE TABLE IF NOT EXISTS entries (
  sid           TEXT PRIMARY KEY,
  entry_key     TEXT NOT NULL UNIQUE,
  group_id      TEXT NOT NULL REFERENCES groups(gid),
  category_code TEXT NOT NULL,
  file_code     TEXT NOT NULL,
  name          TEXT NOT NULL,
  category_id   TEXT NOT NULL,
  section_path  TEXT NOT NULL DEFAULT '',
  parent_sid    TEXT REFERENCES entries(sid) ON DELETE CASCADE,
  level         INTEGER NOT NULL DEFAULT 1,
  ord           INTEGER NOT NULL DEFAULT 0,
  file          TEXT,
  start_line    INTEGER, end_line INTEGER,
  brief         TEXT,
  mtime_ms      INTEGER, size INTEGER, hash TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT,
  current_rev   INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_entries_top
  ON entries(group_id, category_id, section_path, name)
  WHERE parent_sid IS NULL AND deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_entries_child
  ON entries(group_id, parent_sid, name)
  WHERE parent_sid IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_entries_parent ON entries(parent_sid);
CREATE INDEX IF NOT EXISTS idx_entries_cat    ON entries(group_id, category_id, section_path);
CREATE INDEX IF NOT EXISTS idx_entries_file   ON entries(file);

CREATE TABLE IF NOT EXISTS relations (
  group_id   TEXT NOT NULL,
  source_sid TEXT NOT NULL REFERENCES entries(sid) ON DELETE CASCADE,
  target_sid TEXT NOT NULL REFERENCES entries(sid) ON DELETE CASCADE,
  core       TEXT NOT NULL,
  label      TEXT NOT NULL DEFAULT '',
  reason     TEXT NOT NULL DEFAULT '',
  origin     TEXT NOT NULL DEFAULT 'agent' CHECK (origin IN ('agent','script','user')),
  confidence REAL NOT NULL DEFAULT 1.0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (source_sid, target_sid, core, label),
  CHECK (source_sid <> target_sid)
);
CREATE INDEX IF NOT EXISTS idx_rel_source ON relations(source_sid);
CREATE INDEX IF NOT EXISTS idx_rel_target ON relations(target_sid);
CREATE INDEX IF NOT EXISTS idx_rel_core   ON relations(core, label);
CREATE INDEX IF NOT EXISTS idx_rel_grp    ON relations(group_id, core);

CREATE TABLE IF NOT EXISTS revisions (
  -- rev 是「每条条目自己的版本号」（1,2,3…），不是全库自增序号（2026-11-27 修正）。
  -- 旧结构把 rev 当 AUTOINCREMENT 主键，导致"新建条目"的回执是全库第 N 号、而 entries.current_rev 是 1，
  -- baseRev 校验 / wb_read 水印 / revisionDetail 三处对"第几版"理解互相打架。
  -- 现在用自增 id 作主键，(entry_key, rev) 唯一。
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  rev         INTEGER NOT NULL,
  at          TEXT NOT NULL,
  actor       TEXT NOT NULL,
  session_id  TEXT, batch_id TEXT,
  action      TEXT NOT NULL,
  sid         TEXT,
  entry_key   TEXT, group_id TEXT,
  field       TEXT, before TEXT, after TEXT,
  reason      TEXT NOT NULL,
  parent_rev  INTEGER,
  origin      TEXT NOT NULL DEFAULT 'refine',
  UNIQUE(entry_key, rev)
);
CREATE INDEX IF NOT EXISTS idx_rev_sid ON revisions(sid, rev);
CREATE INDEX IF NOT EXISTS idx_rev_key ON revisions(entry_key, rev);
CREATE INDEX IF NOT EXISTS idx_rev_grp ON revisions(group_id, rev);

CREATE TABLE IF NOT EXISTS variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_key TEXT NOT NULL, group_id TEXT,
  label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',
  rationale TEXT NOT NULL DEFAULT '',
  body_path TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_var_key ON variants(entry_key);

CREATE TABLE IF NOT EXISTS source_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entry_key TEXT NOT NULL, group_id TEXT,
  at TEXT NOT NULL,
  kind TEXT NOT NULL,
  ref TEXT, quote TEXT,
  confidence TEXT NOT NULL DEFAULT 'exact',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_evt_key ON source_events(entry_key, at);

CREATE TABLE IF NOT EXISTS import_issues (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('error','warning','info')),
  code TEXT NOT NULL, message TEXT NOT NULL, line INTEGER,
  origin TEXT NOT NULL DEFAULT 'build',
  created_at TEXT NOT NULL
);

CREATE TRIGGER IF NOT EXISTS trg_rev_reason_not_empty
BEFORE INSERT ON revisions
WHEN NEW.reason IS NULL OR TRIM(NEW.reason) = ''
BEGIN SELECT RAISE(ABORT, 'reason 不能为空'); END;

CREATE TRIGGER IF NOT EXISTS trg_entries_softdelete_cascade
AFTER UPDATE OF deleted_at ON entries
WHEN NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL
BEGIN
  DELETE FROM relations WHERE source_sid = NEW.sid OR target_sid = NEW.sid;
  UPDATE entries SET deleted_at = NEW.deleted_at
    WHERE parent_sid = NEW.sid AND deleted_at IS NULL;
END;

CREATE TRIGGER IF NOT EXISTS trg_rel_endpoints_alive
BEFORE INSERT ON relations
WHEN (SELECT deleted_at FROM entries WHERE sid = NEW.source_sid) IS NOT NULL
  OR (SELECT deleted_at FROM entries WHERE sid = NEW.target_sid) IS NOT NULL
BEGIN SELECT RAISE(ABORT, '关系端点已软删，不能建边'); END;

CREATE VIEW IF NOT EXISTS v_graph_nodes AS
  SELECT sid, name, category_id, section_path, brief, group_id
  FROM entries WHERE deleted_at IS NULL;

CREATE VIEW IF NOT EXISTS v_slice_targets AS
  SELECT sid, group_id, file, start_line, end_line, mtime_ms, size, hash, current_rev
  FROM entries WHERE deleted_at IS NULL;

CREATE VIEW IF NOT EXISTS v_graph_edges AS
  SELECT r.* FROM relations r
  JOIN entries s ON s.sid = r.source_sid AND s.deleted_at IS NULL
  JOIN entries t ON t.sid = r.target_sid AND t.deleted_at IS NULL;
`

const META_SEED = [
  ['schema_version', String(SCHEMA_VERSION)],
  ['store_kind', 'single'],
  ['id_scheme', 'g-cc-fff-sid'],
  ['app_version', '2.1.0'],
  ['next_code_category', '0'],
  ['next_code_file', '0'],
]

/**
 * 建表 + 灌初始值。**幂等**。
 * 注意：`INSERT OR IGNORE` 只用于 meta/默认组这类"没有身份"的行；
 * 条目永远不用 `INSERT OR REPLACE`（会让 sid 漂）。
 */
export function ensureSchema(db, { now = () => new Date().toISOString() } = {}) {
  db.exec(DDL)
  const insertMeta = db.prepare('INSERT OR IGNORE INTO meta(key,value) VALUES (?,?)')
  for (const [key, value] of META_SEED) insertMeta.run(key, value)
  db.prepare('INSERT OR IGNORE INTO groups(gid,name,dir,created_at) VALUES (?,?,?,?)').run('00', '未分组', '', now())
  // v4 → v5：revisions.rev 从"全库自增"改成"每条目独立"，就地迁移（幂等、单事务）
  const preRow = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()
  if (Number(preRow?.value ?? 0) === 4) migrateV4toV5(db, now)
  // 2.0 留下的库：schema_version 是 3，但结构不同 → 必须**拒绝继续**，不许自动迁移（§6.6）
  const row = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()
  const version = Number(row?.value ?? 0)
  if (version !== SCHEMA_VERSION) {
    throw wbError(
      CODES.SCHEMA_TOO_OLD,
      `库版本是 ${version || '未知'}，本版只认 ${SCHEMA_VERSION}。`,
      {
        hint:
          version < SCHEMA_VERSION
            ? `这是 2.0 的旧库：不要原地升级，运行 \`node scripts/migrate-2.1.0.mjs --workspace <工作区>\` 生成新库（旧库与 txt 全程只读）。`
            : '库来自更新的版本：升级插件，不要降级打开。',
        data: { found: version, expected: SCHEMA_VERSION },
      },
    )
  }
  return db
}

/**
 * v4 → v5：把 revisions 的 rev 从"全库自增"重编成"每条目 1..N"。
 *
 * 顺序按旧的 rev 升序（它就是写入顺序），parent_rev 也一并映射；
 * 迁完把 entries.current_rev 对齐到该条目的最大 rev。
 * 整个过程一个事务，失败回滚 —— 库要么是 v4，要么是完整的 v5。
 */
function migrateV4toV5(db, now) {
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='revisions'").get()
  if (!table) {
    db.prepare("UPDATE meta SET value=? WHERE key='schema_version'").run(String(SCHEMA_VERSION))
    return
  }
  db.exec('BEGIN')
  try {
    db.exec(`CREATE TABLE revisions_v5 (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      rev INTEGER NOT NULL,
      at TEXT NOT NULL,
      actor TEXT NOT NULL,
      session_id TEXT, batch_id TEXT,
      action TEXT NOT NULL,
      sid TEXT,
      entry_key TEXT, group_id TEXT,
      field TEXT, before TEXT, after TEXT,
      reason TEXT NOT NULL,
      parent_rev INTEGER,
      origin TEXT NOT NULL DEFAULT 'refine',
      UNIQUE(entry_key, rev)
    )`)
    // 旧 → 新 rev 映射（parent_rev 要跟着改）
    db.exec('CREATE TEMP TABLE rev_map(old_rev INTEGER PRIMARY KEY, new_rev INTEGER)')
    db.exec(`INSERT INTO rev_map(old_rev, new_rev)
      SELECT old_rev, ROW_NUMBER() OVER (PARTITION BY entry_key ORDER BY old_rev)
      FROM (SELECT rev AS old_rev, entry_key FROM revisions)`)
    db.exec(`INSERT INTO revisions_v5(rev, at, actor, session_id, batch_id, action, sid, entry_key, group_id, field, before, after, reason, parent_rev, origin)
      SELECT m.new_rev, r.at, r.actor, r.session_id, r.batch_id, r.action, r.sid, r.entry_key, r.group_id,
             r.field, r.before, r.after, r.reason, pm.new_rev, r.origin
      FROM revisions r
      JOIN rev_map m ON m.old_rev = r.rev
      LEFT JOIN rev_map pm ON pm.old_rev = r.parent_rev
      ORDER BY r.rev`)
    db.exec('DROP TABLE revisions')
    db.exec('ALTER TABLE revisions_v5 RENAME TO revisions')
    db.exec('CREATE INDEX IF NOT EXISTS idx_rev_sid ON revisions(sid, rev)')
    db.exec('CREATE INDEX IF NOT EXISTS idx_rev_key ON revisions(entry_key, rev)')
    db.exec('CREATE INDEX IF NOT EXISTS idx_rev_grp ON revisions(group_id, rev)')
    db.exec('UPDATE entries SET current_rev = COALESCE((SELECT MAX(rev) FROM revisions WHERE revisions.entry_key = entries.entry_key), 0)')
    db.prepare("UPDATE meta SET value=? WHERE key='schema_version'").run(String(SCHEMA_VERSION))
    db.exec('DROP TABLE rev_map')
    db.exec('COMMIT')
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      /* 回滚失败就让它抛原错误 */
    }
    throw wbError(CODES.SCHEMA_TOO_OLD, `库升级 v4 → v5 失败：${error.message}`, {
      hint: '先备份 设定条目.db；这是就地迁移，失败时库保持 v4 不变。',
    })
  }
  void now
}

/** 只读地用一下：库存在且版本对。 */
export function schemaVersionOf(db) {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()
    return Number(row?.value ?? 0)
  } catch {
    return 0
  }
}
