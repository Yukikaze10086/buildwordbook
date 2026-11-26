// 库结构 v4 → v5 迁移（2026-11-27）：revisions.rev 从"全库自增"改成"每条目独立"。
//
// 这条是给**已有工作区**的保证：用户手上的 设定条目.db 是 v4，升级插件后必须能就地升到 v5，
// 数据一条不丢、rev 按条目重编、entries.current_rev 对齐。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ensureSchema, SCHEMA_VERSION } from '../../src/store/schema.mjs'

export const suite = {
  name: 'r9/库结构 v4 → v5 迁移（rev 改成每条目独立）',
  layer: 'store',
  kind: 'new',
  batch: 'R9',
  async run(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-v5-'))
    const file = path.join(dir, 'legacy-v4.db')
    try {
      // ① 手工造一个 v4 结构的库（revisions.rev 是 AUTOINCREMENT 主键）
      const db = new DatabaseSync(file)
      db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE groups (gid TEXT PRIMARY KEY, name TEXT NOT NULL, dir TEXT, created_at TEXT, archived_at TEXT);
        CREATE TABLE entries (
          sid TEXT PRIMARY KEY, entry_key TEXT NOT NULL, group_id TEXT NOT NULL,
          category_code INTEGER, file_code INTEGER, name TEXT, category_id TEXT, section_path TEXT,
          parent_sid TEXT, level INTEGER, ord INTEGER, file TEXT, start_line INTEGER, end_line INTEGER,
          brief TEXT, mtime_ms INTEGER, size INTEGER, hash TEXT,
          created_at TEXT, updated_at TEXT, current_rev INTEGER DEFAULT 0, deleted_at TEXT
        );
        CREATE TABLE revisions (
          rev INTEGER PRIMARY KEY AUTOINCREMENT,
          at TEXT NOT NULL, actor TEXT NOT NULL, session_id TEXT, batch_id TEXT,
          action TEXT NOT NULL, sid TEXT, entry_key TEXT, group_id TEXT,
          field TEXT, before TEXT, after TEXT, reason TEXT NOT NULL,
          parent_rev INTEGER, origin TEXT NOT NULL DEFAULT 'refine'
        );
      `)
      db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('schema_version', '4')
      db.prepare('INSERT INTO groups(gid,name,dir,created_at) VALUES(?,?,?,?)').run('00', '未分组', '', new Date().toISOString())
      const now = new Date().toISOString()
      for (const [sid, key, name, rev] of [
        ['SIDAAAAAA1', 'aaaaaaaaaaaaaaaa', '甲', 3],
        ['SIDBBBBBB2', 'bbbbbbbbbbbbbbbb', '乙', 1],
      ]) {
        db.prepare(
          `INSERT INTO entries(sid,entry_key,group_id,name,category_id,parent_sid,level,ord,file,start_line,end_line,created_at,updated_at,current_rev)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(sid, key, '00', name, 'species', null, 1, 0, `${name}.txt`, 1, 3, now, now, rev)
      }
      // 全局编号：甲的 1,2,3；乙的 4（→ 迁移后应为 1）
      const ins = db.prepare('INSERT INTO revisions(rev,at,actor,action,entry_key,group_id,reason,parent_rev) VALUES(?,?,?,?,?,?,?,?)')
      ins.run(1, now, 'agent', 'write', 'aaaaaaaaaaaaaaaa', '00', '甲第一版', null)
      ins.run(2, now, 'agent', 'write', 'aaaaaaaaaaaaaaaa', '00', '甲第二版', 1)
      ins.run(3, now, 'agent', 'write', 'aaaaaaaaaaaaaaaa', '00', '甲第三版', 2)
      ins.run(4, now, 'agent', 'write', 'bbbbbbbbbbbbbbbb', '00', '乙第一版', null)
      db.close()

      // ② 打开即迁移（ensureSchema 内部走 migrateV4toV5）
      const upgraded = new DatabaseSync(file)
      ensureSchema(upgraded)

      const version = upgraded.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value
      t.eq(version, String(SCHEMA_VERSION), `迁移后 schema_version = ${SCHEMA_VERSION}`)

      const revsA = upgraded.prepare('SELECT rev, reason FROM revisions WHERE entry_key=? ORDER BY rev').all('aaaaaaaaaaaaaaaa')
      const revsB = upgraded.prepare('SELECT rev, reason FROM revisions WHERE entry_key=? ORDER BY rev').all('bbbbbbbbbbbbbbbb')
      t.eq(revsA.map((row) => row.rev), [1, 2, 3], '甲的三版重编为 1,2,3')
      t.eq(revsB.map((row) => row.rev), [1], '乙的全局第 4 版重编为该条目的第 1 版')
      t.eq(revsA.map((row) => row.reason), ['甲第一版', '甲第二版', '甲第三版'], '台账内容与顺序不变')

      // parent_rev 也要跟着映射（甲的第三版 parent 是第二版 = 2）
      const third = revsA.find((row) => row.rev === 3)
      const parent = upgraded.prepare('SELECT parent_rev FROM revisions WHERE entry_key=? AND rev=3').get('aaaaaaaaaaaaaaaa')
      t.eq(parent.parent_rev, 2, 'parent_rev 跟着重编映射')
      t.ok(Boolean(third), '第三版仍在')

      // entries.current_rev 与各自最大 rev 对齐
      const entryA = upgraded.prepare('SELECT current_rev FROM entries WHERE sid=?').get('SIDAAAAAA1')
      const entryB = upgraded.prepare('SELECT current_rev FROM entries WHERE sid=?').get('SIDBBBBBB2')
      t.eq(entryA.current_rev, 3, '甲 current_rev 对齐到 3')
      t.eq(entryB.current_rev, 1, '乙 current_rev 对齐到 1（原来错记成 4）')

      // ③ 幂等：再跑一次不变
      ensureSchema(upgraded)
      const againVersion = upgraded.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value
      const againCount = upgraded.prepare('SELECT COUNT(*) AS n FROM revisions').get()?.n
      t.eq(againVersion, String(SCHEMA_VERSION), '再次 ensureSchema 仍是当前版本')
      t.eq(againCount, 4, '再次 ensureSchema 不重复迁移（台账 4 条不变）')
      upgraded.close()
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  },
}
