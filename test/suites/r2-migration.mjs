// 验收 44 / M-06：迁移脚本。
//
// 用**夹具**（现造一个 2.0 库 + NDJSON 台账）跑，不依赖本机的测试沙箱；
// 如果设置了 `WB_SAMPLE_WORKSPACE`，额外对真实样本跑一遍（本机是 测试沙箱/501）。
//
// 注意：这里**不 spawn 子进程**——沙箱禁掉了 piped stdio 的子进程。
// 迁移脚本因此导出 `migrate(argv, {log})`，测试直接调用它并接住日志。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const { migrate } = await import(new URL('../../scripts/migrate-2.1.0.mjs', import.meta.url).href)
const SEP = '\uFF5C'

function run(args) {
  const lines = []
  let code = 1
  try {
    code = migrate(args, { log: (...parts) => lines.push(parts.join(' ')) })
  } catch (error) {
    lines.push(`THREW ${error?.stack ?? error}`)
    code = 1
  }
  return { code, stdout: lines.join('\n') }
}

function makeLegacyWorkspace(root) {
  const docs = path.join(root, '大肥鱼工作室', '工作区', '设定条目')
  fs.mkdirSync(docs, { recursive: true })
  fs.mkdirSync(path.join(root, '大肥鱼仓库', '投递'), { recursive: true })
  fs.writeFileSync(path.join(root, '大肥鱼仓库', '投递', '稿子.txt'), '用户写的原始设定。\n', 'utf8')

  const files = {
    [`种族与生命${SEP}天使.txt`]: [
      '# 天使',
      '简介：情绪驱动显形的羽翼种族。',
      '详情：羽翼在情绪激动时展开。',
      '用户原文：',
      '大肥鱼仓库/投递/稿子.txt',
      '> 羽翼会展开。',
      '',
      '## 生理结构',
      '简介：肩胛浅窝。',
      '详情：羽轴中空。',
      '用户原文：',
      '大肥鱼仓库/投递/稿子.txt',
    ].join('\n') + '\n',
    [`世界地理${SEP}东境.txt`]: ['# 东境', '简介：灵潮最稠密的大陆。', '详情：低处的岩石缓慢结晶。', '用户原文：', '大肥鱼仓库/投递/稿子.txt'].join('\n') + '\n',
  }
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(docs, name), text, 'utf8')

  // 造一个 2.0 的库（nodes / revisions / import_issues / meta）
  const dbFile = path.join(root, '大肥鱼工作室', '工作区', '设定条目.db')
  const legacy = new DatabaseSync(dbFile)
  legacy.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE nodes (id TEXT PRIMARY KEY, parent_id TEXT, ord INTEGER, name TEXT, category_id TEXT, section_path TEXT, file TEXT, start_line INTEGER, end_line INTEGER, brief TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT, current_rev INTEGER);
    CREATE TABLE revisions (rev INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, actor TEXT, session_id TEXT, batch_id TEXT, action TEXT, node_id TEXT, entry_key TEXT, field TEXT, reason TEXT, before TEXT, after TEXT, before_hash TEXT, after_hash TEXT);
    CREATE TABLE import_issues (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, fileName TEXT, kind TEXT, message TEXT);
    INSERT INTO meta(key,value) VALUES ('schema_version','3');
  `)
  const now = '2026-10-01T00:00:00.000Z'
  const insertNode = legacy.prepare(
    'INSERT INTO nodes(id,parent_id,ord,name,category_id,section_path,file,start_line,end_line,brief,created_at,updated_at,current_rev) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
  )
  insertNode.run('n1', null, 0, '天使', 'species', '', `种族与生命${SEP}天使.txt`, 1, 13, '情绪驱动显形', now, now, 3)
  insertNode.run('n2', 'n1', 0, '生理结构', 'species', '', `种族与生命${SEP}天使.txt`, 8, 13, '肩胛浅窝', now, now, 3)
  insertNode.run('n3', null, 0, '东境', 'geography', '', `世界地理${SEP}东境.txt`, 1, 5, '灵潮最稠密', now, now, 1)
  const insertRev = legacy.prepare('INSERT INTO revisions(at,actor,action,node_id,entry_key,field,reason,before,after) VALUES (?,?,?,?,?,?,?,?,?)')
  insertRev.run(now, 'agent', 'write', 'n1', `种族与生命${SEP}天使`, '详情', '初版', 'a', 'b')
  insertRev.run(now, 'agent', 'write', 'n2', `种族与生命${SEP}天使`, '简介', '补子条目', 'c', 'd')
  insertRev.run(now, 'user', 'write', 'n9', `世界观${SEP}灵潮`, '详情', 'node 已不在（要能按 entry_key 反推）', 'e', 'f')
  legacy.prepare('INSERT INTO import_issues(at,fileName,kind,message) VALUES (?,?,?,?)').run(now, '旧文件.txt', 'parse', '2.0 时期的一处解析问题')
  legacy.close()

  // NDJSON 台账
  fs.mkdirSync(path.join(root, '大肥鱼工作室', '工作区', '工作日志'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '大肥鱼工作室', '工作区', '工作日志', '台账.ndjson'),
    `${JSON.stringify({ rev: 10, at: now, actor: 'agent', action: 'write', node_id: 'n3', entry_key: `世界地理${SEP}东境`, reason: 'NDJSON 里的这一条' })}\n`,
    'utf8',
  )
  return { docs, dbFile }
}

export const suite = {
  name: 'r2/验收44-迁移脚本',
  layer: 'store',
  kind: 'new',
  batch: 'R2',
  async run(t) {
    /* ── M-06：空工作区退出 4 ─────────────────────────── */
    {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-mig-empty-'))
      try {
        fs.mkdirSync(path.join(root, '大肥鱼工作室', '工作区', '设定条目'), { recursive: true })
        const result = run(['--workspace', root, '--dry-run'])
        t.eq(result.code, 4, 'M-06 空工作区 dry-run 退出 4')
        t.includes(result.stdout, '空工作区', 'M-06 有明确提示')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    }

    /* ── 夹具：dry-run 两次 → 正式迁移 → 再跑退出 2 ───── */
    {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-mig-'))
      try {
        const { dbFile } = makeLegacyWorkspace(root)
        const beforeBytes = fs.readFileSync(dbFile)
        const dry1 = run(['--workspace', root, '--dry-run'])
        t.eq(dry1.code, 0, '验收44 ①dry-run 第一次退出 0')
        t.includes(dry1.stdout, '✓ 顶层条目数 == txt 篇数', '验收44 dry-run 影子校验通过')
        const dry2 = run(['--workspace', root, '--dry-run'])
        t.eq(dry2.code, 0, '验收44 ①dry-run 可复跑（第二次也退出 0）')
        const leftovers = fs.readdirSync(path.join(root, '大肥鱼工作室', '工作区')).filter((name) => name.includes('dryrun'))
        t.eq(leftovers, [], '验收44 ①dry-run 无残留')

        const real = run(['--workspace', root])
        t.eq(real.code, 0, '验收44 ②正式迁移退出 0')
        t.includes(real.stdout, '✓ revisions.entry_key 16hex 覆盖率', '验收44 ②台账 key 覆盖率检查通过')

        const workbench = path.join(root, '大肥鱼工作室', '工作区')
        const names = fs.readdirSync(workbench)
        t.includes(names.join(','), '设定条目.db', '验收44 新库已切换到位')
        t.eq(names.some((name) => name === '设定条目.db-wal'), false, '验收44 -wal 不残留')
        t.eq(names.some((name) => name === '设定条目.db-shm'), false, '验收44 -shm 不残留')
        t.eq(names.some((name) => name.startsWith('设定条目.db.bak-')), true, '验收44 旧库改名为 .bak 保留')

        const oldCopy = names.find((name) => name.startsWith('设定条目.db.bak-'))
        const afterBytes = fs.readFileSync(path.join(workbench, oldCopy))
        t.eq(Buffer.compare(beforeBytes, afterBytes), 0, '验收44 ③旧库字节不变')

        const db = new DatabaseSync(path.join(workbench, '设定条目.db'), { readOnly: true })
        const totals = {
          entries: db.prepare('SELECT COUNT(*) AS n FROM entries').get().n,
          revisions: db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n,
          hex: db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE entry_key IS NOT NULL AND length(entry_key)=16').get().n,
          emptyGroup: db.prepare("SELECT COUNT(*) AS n FROM entries WHERE group_id IS NULL OR group_id=''").get().n,
          issues: db.prepare("SELECT COUNT(*) AS n FROM import_issues WHERE origin='legacy'").get().n,
        }
        const schema = db.prepare("SELECT value FROM meta WHERE key='schema_version'").get().value
        const sample = db.prepare('SELECT name, start_line, end_line FROM entries WHERE deleted_at IS NULL ORDER BY name').all()
        db.close()
        t.eq(schema, '4', '验收44 新库是 schema v4')
        t.eq(totals.entries, 3, '验收44 条目 = 2 顶层 + 1 子条目（1:N 基数）')
        t.eq(totals.revisions, 4, '验收44 台账 = 旧库 3 条 + NDJSON 1 条')
        t.eq(totals.hex, 4, '验收44 revisions.entry_key 100% 是 16hex')
        t.eq(totals.emptyGroup, 0, '验收44 group_id 非空 100%')
        t.eq(totals.issues, 1, '验收44 旧 import_issues 搬过来了')
        t.eq(sample.find((row) => row.name === '生理结构')?.start_line, 8, '验收44 子条目行区间按 txt 现算')

        const again = run(['--workspace', root])
        t.eq(again.code, 2, '验收44 已经 v4 的库再迁移 → 退出 2（不重复迁移）')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    }

    /* ── 真实样本（可选）：WB_SAMPLE_WORKSPACE ─────────── */
    {
      const sample = process.env.WB_SAMPLE_WORKSPACE
      if (!sample || !fs.existsSync(sample)) {
        t.skip('真实样本迁移', '设置 WB_SAMPLE_WORKSPACE 指向一个 2.0 工作区（本机：测试沙箱/501）才跑')
        return
      }
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-mig-sample-'))
      try {
        fs.cpSync(sample, root, { recursive: true })
        const dry = run(['--workspace', root, '--dry-run'])
        t.eq(dry.code, 0, '验收44 样本 dry-run 退出 0')
        const real = run(['--workspace', root])
        t.eq(real.code, 0, '验收44 样本正式迁移退出 0')
        t.includes(real.stdout, 'entry_key 重算失败：0', '验收44 样本 entry_key 100% 重算成功')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    }
  },
}
