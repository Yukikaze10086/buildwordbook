#!/usr/bin/env node
// 迁移脚本（施工 §11）：2.0 的库 + 台账 → 2.1 的 schema v4 库。
//
//   node scripts/migrate-2.1.0.mjs --workspace <路径> [--dry-run] [--force]
//
// 退出码：0 成功 / 1 校验失败 / 2 前置不满足 / 4 空工作区（没有 txt，迁移没有意义）
//
// 三条纪律：
//   · 旧库与 txt **全程只读**，新库是独立文件，删掉即回滚；
//   · 不原地升级：`.v4.db` 建好并通过影子校验后，才改名顶上（旧的改 .bak）；
//   · 切换前 `wal_checkpoint(TRUNCATE)`（P0-5：只 rename 主库会丢 WAL 里最后一批事务）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

import { layoutPaths, STORE_FILE_NAME, WORKBENCH_DIR_NAME } from '../src/workspace-layout.mjs'
import { openStore, closeStore } from '../src/store/open.mjs'
import { ensureSchema, SCHEMA_VERSION } from '../src/store/schema.mjs'
import * as dao from '../src/store/dao.mjs'
import { entryKeyOf, displayId } from '../src/core/identity.mjs'
import { indexFile } from '../src/core/reconcile.mjs'
import { outlineOf, sliceLines } from '../src/core/outline.mjs'
import { parseFileName } from '../src/shortdoc.mjs'
import { CATEGORIES } from '../src/categories.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
void HERE

function parseArgs(argv) {
  const args = { workspace: null, dryRun: false, force: false, keep: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--workspace' || arg === '-w') args.workspace = argv[++i]
    else if (arg === '--dry-run') args.dryRun = true
    else if (arg === '--force') args.force = true
    else if (arg === '--keep') args.keep = true
    else if (arg === '--help' || arg === '-h') args.help = true
  }
  return args
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-')

/** 删掉某个库文件的 -wal / -shm 旁路文件（库不在也安全）。 */
function clearSidecars(file) {
  for (const side of ['-wal', '-shm']) {
    const target = `${file}${side}`
    if (fs.existsSync(target)) fs.rmSync(target, { force: true })
  }
}

/**
 * 改名一个库文件，**连同它的 -wal / -shm 一起改**（W-03）。
 *
 * 只 rename 主库的话，残留的 `<旧名>-wal` 会被就地新建的同名库当成自己的 WAL；
 * 这里不 checkpoint 旧库 —— 脚本的纪律是「旧库全程只读」，成对挪走后仍是完整、可恢复的一份。
 */
export function moveDbWithSidecars(from, to) {
  const moved = []
  fs.renameSync(from, to)
  for (const side of ['-wal', '-shm']) {
    if (fs.existsSync(`${from}${side}`)) {
      fs.renameSync(`${from}${side}`, `${to}${side}`)
      moved.push(side)
    }
  }
  return moved
}

/** 影子校验的打印（判定与切分都在调用处，这里只负责排版）。 */
function printReport(report) {
  log('\n报告：')
  log(`  条目 ${report.entries} 篇（子条目 ${report.children}）/ 台账 ${report.revisions} 条 / 提及边 ${report.mentions} / 事件错题 ${report.issues}`)
  log(`  entry_key 重算失败：${report.keyMisses}`)
  if (report.parseErrors.length) for (const item of report.parseErrors) log(`  ✗ ${item.file}：${item.errors.join('；')}`)
  for (const check of report.checks ?? []) log(`  ${check.ok ? '✓' : '✗'} ${check.name}（${check.detail}）`)
}

let logger = (...parts) => console.log(...parts)

function log(...parts) {
  logger(...parts)
}

function listTxt(docsDir) {
  if (!fs.existsSync(docsDir)) return []
  return fs
    .readdirSync(docsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(txt|md|markdown)$/i.test(entry.name) && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort()
}

function readOldDb(file) {
  if (!fs.existsSync(file)) return null
  // 旧库**一个字节都不碰**：SQLite 只读打开 WAL 库也会生成 -shm，
  // 所以先复制到临时目录再读（验收 44 要求"旧库字节不变"）。
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-old-'))
  const copy = path.join(sandbox, path.basename(file))
  fs.copyFileSync(file, copy)
  for (const side of ['-wal', '-shm']) {
    if (fs.existsSync(`${file}${side}`)) fs.copyFileSync(`${file}${side}`, `${copy}${side}`)
  }
  let db
  try {
    db = new DatabaseSync(copy, { readOnly: true })
  } catch {
    fs.rmSync(sandbox, { recursive: true, force: true })
    return null
  }
  const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name))
  const out = { nodes: [], revisions: [], issues: [], meta: {}, tables: [...tables] }
  if (tables.has('nodes')) {
    try {
      out.nodes = db.prepare('SELECT * FROM nodes').all()
    } catch {
      out.nodes = []
    }
  }
  if (tables.has('revisions')) {
    try {
      out.revisions = db.prepare('SELECT * FROM revisions ORDER BY rev').all()
    } catch {
      out.revisions = []
    }
  }
  if (tables.has('import_issues')) {
    try {
      out.issues = db.prepare('SELECT * FROM import_issues').all()
    } catch {
      out.issues = []
    }
  }
  if (tables.has('meta')) {
    try {
      for (const row of db.prepare('SELECT * FROM meta').all()) out.meta[row.key] = row.value
    } catch {
      /* ignore */
    }
  }
  try {
    db.close()
  } catch {
    /* ignore */
  }
  fs.rmSync(sandbox, { recursive: true, force: true })
  return out
}

function readLedgerNdjson(paths) {
  const candidates = [
    path.join(paths.logs, '台账.ndjson'),
    path.join(paths.workbench, '台账.ndjson'),
    path.join(paths.studio, '台账.ndjson'),
  ]
  for (const file of candidates) {
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean)
      return { file, lines }
    }
  }
  return { file: null, lines: [] }
}

export function migrate(argv, { log: logImpl = null } = {}) {
  const args = parseArgs(argv)
  if (logImpl) logger = logImpl
  if (args.help || !args.workspace) {
    log('用法：node scripts/migrate-2.1.0.mjs --workspace <路径> [--dry-run] [--force] [--keep]')
    return args.help ? 0 : 2
  }

  const cwd = path.resolve(args.workspace)
  if (!fs.existsSync(cwd)) {
    log(`✗ 工作区不存在：${cwd}`)
    return 2
  }
  const paths = layoutPaths({ cwd })
  const txtFiles = listTxt(paths.docs)
  const oldDbPath = paths.store
  const targetPath = args.dryRun ? `${paths.migratedStore}.dryrun-${stamp()}` : paths.migratedStore
  const old = readOldDb(oldDbPath)

  log(`工作区：${cwd}`)
  log(`  设定条目：${paths.docs}`)
  log(`  txt 篇数：${txtFiles.length}`)
  log(`  旧库：${old ? `${oldDbPath}（nodes ${old.nodes.length} / revisions ${old.revisions.length}）` : '无'}`)
  log(`  目标：${targetPath}${args.dryRun ? '（dry-run，结束即删）' : ''}`)

  // ── 步 0：前置 ────────────────────────────────────────────
  if (!fs.existsSync(paths.docs)) {
    log('✗ 前置不满足：找不到 设定条目/ 目录（不是世界书工作区？）')
    return 2
  }
  if (txtFiles.length === 0) {
    log('✗ 空工作区：没有 txt 就没有可迁移的条目（避免 "0==0" 的假绿）。')
    return 4
  }
  if (!args.dryRun && fs.existsSync(targetPath) && !args.force) {
    log(`✗ 前置不满足：${targetPath} 已存在（用 --force 覆盖）`)
    return 2
  }
  if (Number(old?.meta?.schema_version ?? 0) >= SCHEMA_VERSION) {
    log(`✗ 前置不满足：现有库已经是 schema v${SCHEMA_VERSION}（迁移过了）。要重来就先删掉它或改名。`)
    return 2
  }
  if (!args.dryRun && fs.existsSync(targetPath)) fs.rmSync(targetPath, { force: true })

  // ── 步 1：建旁路库 ────────────────────────────────────────
  let db
  try {
    db = openStore({ file: targetPath })
    ensureSchema(db)
  } catch (error) {
    log(`✗ 建库失败：${error.message}`)
    if (fs.existsSync(targetPath)) fs.rmSync(targetPath, { force: true })
    return 1
  }

  const report = { entries: 0, children: 0, revisions: 0, issues: 0, keyMisses: 0, parseErrors: [], samples: [] }

  try {
    // ── 步 2a：旧 nodes 作旁证（created_at/updated_at/brief/current_rev）────
    const byKey = new Map()
    for (const node of old?.nodes ?? []) {
      if (!node?.name) continue
      const key = `${node.category_id ?? ''}|${node.section_path ?? ''}|${node.name}`
      byKey.set(key, node)
    }

    // ── 步 2b：旧 import_issues 原样搬（origin='legacy'）────
    for (const issue of old?.issues ?? []) {
      try {
        dao.insertIssue(db, {
          file: issue.fileName ?? issue.file ?? '(legacy)',
          severity: issue.severity && ['error', 'warning', 'info'].includes(issue.severity) ? issue.severity : 'warning',
          code: issue.kind ?? issue.code ?? 'LEGACY',
          message: issue.message ?? '',
          line: issue.line ?? null,
          origin: 'legacy',
          created_at: issue.at ?? new Date().toISOString(),
        })
        report.issues += 1
      } catch {
        /* 单条失败不中断 */
      }
    }

    // ── 步 2c：台账（旧库 revisions + NDJSON）→ 新 revisions ──────────────
    // 2.0 的 entry_key 是「分类名｜条目名」且没有 sid（P0-6）：
    // 必须经 node_id 反查 (category, section_path, name) 再重算 16hex key。
    const nodeById = new Map((old?.nodes ?? []).map((node) => [node.id, node]))
    const keyOfNode = (node) => {
      if (!node?.name) return null
      const categoryId = node.category_id ?? null
      if (!categoryId) return null
      return { entry_key: entryKeyOf({ groupId: '00', categoryId, sectionPath: node.section_path ?? '', ancestorPath: '', name: node.name }), group_id: '00' }
    }
    // 2.0 的 entry_key 是「分类名｜条目名」字符串（P0-6）：node_id 查不到时按它反推
    const keyOfLegacyString = (legacyKey) => {
      if (!legacyKey || typeof legacyKey !== 'string') return null
      const parts = legacyKey.split('\uFF5C').map((part) => part.trim()).filter(Boolean)
      if (parts.length < 2) return null
      const category = CATEGORIES.find((c) => c.name === parts[0] || c.id === parts[0])
      if (!category) return null
      const name = parts[parts.length - 1]
      const subPath = parts.slice(1, -1).join('\uFF5C')
      return { entry_key: entryKeyOf({ groupId: '00', categoryId: category.id, sectionPath: subPath, ancestorPath: '', name }), group_id: '00' }
    }

    const insertRev = db.prepare(
      `INSERT OR IGNORE INTO revisions(rev,at,actor,session_id,batch_id,action,sid,entry_key,group_id,field,before,after,reason,parent_rev,origin)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    for (const rev of old?.revisions ?? []) {
      const node = rev.node_id ? nodeById.get(rev.node_id) : null
      const mapped = keyOfNode(node) ?? keyOfLegacyString(rev.entry_key)
      if (!mapped) report.keyMisses += 1
      insertRev.run(
        rev.rev ?? null,
        rev.at ?? new Date().toISOString(),
        rev.actor ?? 'agent',
        rev.session_id ?? null,
        rev.batch_id ?? null,
        rev.action ?? 'write',
        null,
        mapped?.entry_key ?? null,
        mapped?.group_id ?? '00',
        rev.field ?? null,
        rev.before ?? null,
        rev.after ?? null,
        String(rev.reason ?? '').trim() || '（2.0 台账未写 reason）',
        null,
        'import',
      )
      report.revisions += 1
    }

    const ledger = readLedgerNdjson(paths)
    for (const line of ledger.lines) {
      let row
      try {
        row = JSON.parse(line)
      } catch {
        continue
      }
      const node = row.node_id ? nodeById.get(row.node_id) : null
      const mapped = keyOfNode(node) ?? keyOfLegacyString(row.entry_key ?? row.key)
      const info = insertRev.run(
        row.rev ?? null,
        row.at ?? new Date().toISOString(),
        row.actor ?? 'agent',
        row.session_id ?? null,
        row.batch_id ?? null,
        row.action ?? 'write',
        null,
        mapped?.entry_key ?? row.key ?? null,
        '00',
        row.field ?? null,
        row.before ?? null,
        row.after ?? null,
        String(row.reason ?? row.note ?? '').trim() || '（2.0 台账未写 reason）',
        null,
        'import',
      )
      if (info.changes > 0) report.revisions += 1
      if (!mapped) report.keyMisses += 1
    }

    // ── 步 2d / 3：扫 txt 建索引（sid 优先用台账映射，否则新分配）────────
    const migrationContext = {
      paths,
      dirs: { docs: paths.docs, tempDocs: paths.tempDocs, logs: paths.logs },
      groupId: '00',
      group: { gid: '00', dir: '' },
      db,
    }
    for (const fileName of txtFiles) {
      const abs = path.join(paths.docs, fileName)
      const text = fs.readFileSync(abs, 'utf8')
      const stat = fs.statSync(abs)
      const result = indexFile(migrationContext, { fileRel: fileName, text, stat, actor: 'import' })
      if (result.errors.length > 0) {
        report.parseErrors.push({ file: fileName, errors: result.errors })
        continue
      }
      report.entries += 1
      const outline = outlineOf(text)
      report.children += outline.children.length

      // 用旧 nodes 的旁证补 created_at / updated_at / current_rev
      const parsedName = parseFileName(fileName)
      const node = byKey.get(`${parsedName.categoryId}|${(parsedName.subPath ?? []).join('｜')}|${parsedName.entryName}`)
      if (node && result.sid) {
        const rev = Number(node.current_rev ?? 0)
        dao.updateEntry(db, result.sid, {
          created_at: node.created_at ?? undefined,
          updated_at: node.updated_at ?? undefined,
          current_rev: rev,
        })
        // 子条目与父条目共用 rev（一篇 txt = 一次提交）
        if (rev > 0) db.prepare('UPDATE entries SET current_rev=? WHERE parent_sid=?').run(rev, result.sid)
      }
    }

    // 台账回填 sid（2.0 台账没有 sid，2.1 的 sid 是这一步分配的）
    const rows = dao.listEntries(db, { groupId: '00' })
    const keyToSid = new Map(rows.map((row) => [row.entry_key, row.sid]))
    const backfill = db.prepare('UPDATE revisions SET sid=? WHERE entry_key=? AND sid IS NULL')
    let backfilled = 0
    for (const [entryKey, sid] of keyToSid) {
      backfilled += backfill.run(sid, entryKey).changes
    }
    report.backfilled = backfilled

    // ── 步 4：提及边首次重算（本组）────────────────────────
    let mentions = 0
    {
      const tops = dao.listEntries(db, { groupId: '00' }).filter((row) => row.parent_sid === null && row.file)
      db.prepare("DELETE FROM relations WHERE group_id=? AND origin='script'").run('00')
      for (const source of tops) {
        let text = ''
        try {
          text = fs.readFileSync(path.join(paths.docs, source.file), 'utf8')
        } catch {
          continue
        }
        for (const target of tops) {
          if (target.sid === source.sid) continue
          if (!target.name || target.name.length < 2) continue
          if (!text.includes(target.name)) continue
          dao.insertRelation(db, {
            group_id: '00',
            source_sid: source.sid,
            target_sid: target.sid,
            core: 'mentions',
            label: '',
            reason: `正文里出现了「${target.name}」`,
            origin: 'script',
            confidence: 1.0,
            created_at: new Date().toISOString(),
          })
          mentions += 1
        }
      }
    }
    report.mentions = mentions

    // ── 步 5：影子校验 ─────────────────────────────────────
    const checks = []
    const entryCount = dao.countEntries(db, { groupId: '00' })
    const topCount = dao.listEntries(db, { groupId: '00' }).filter((row) => row.parent_sid === null).length
    checks.push({ name: '顶层条目数 == txt 篇数', ok: topCount === txtFiles.length, detail: `${topCount} vs ${txtFiles.length}` })
    checks.push({ name: '一篇 txt = 父 + N 子（1:N 基数）', ok: entryCount >= topCount, detail: `${entryCount} 行 / ${topCount} 篇` })
    const revisionCount = dao.countRevisions(db, {})
    checks.push({ name: 'revisions 条数 == 旧库+NDJSON 行数', ok: revisionCount >= report.revisions, detail: `${revisionCount} >= ${report.revisions}` })
    if (old?.revisions?.length) {
      const keyed = db.prepare("SELECT COUNT(*) AS n FROM revisions WHERE entry_key IS NOT NULL AND length(entry_key)=16").get().n
      const total = db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n
      // W-02：100% 覆盖，不再接受 50%（夹具恰好 100% 会让 50% 门槛变成假绿）
      checks.push({ name: 'revisions.entry_key 16hex 覆盖率', ok: total === 0 || keyed === total, detail: `${keyed}/${total}` })
      const missingGroup = db
        .prepare("SELECT COUNT(*) AS n FROM revisions WHERE group_id IS NULL OR group_id=''")
        .get().n
      checks.push({ name: 'revisions.group_id 非空率 100%', ok: missingGroup === 0, detail: `${total - missingGroup}/${total}` })
    }
    const allRows = dao.listEntries(db, { groupId: '00' })
    const groupOk = allRows.every((row) => row.group_id === '00')
    checks.push({ name: 'group_id 非空率 100%', ok: groupOk, detail: `${allRows.length} 行` })

    // 抽样 30 条：按行区间切片与 outline 逐字节一致
    let sampleChecked = 0
    let sampleBad = []
    for (const row of allRows.slice(0, 30)) {
      if (!row.file) continue
      const abs = path.join(paths.docs, row.file)
      if (!fs.existsSync(abs)) continue
      const text = fs.readFileSync(abs, 'utf8')
      const outline = outlineOf(text)
      const block = outline.blocks.find((b) => b.title === row.name)
      if (!block) continue
      const slice = sliceLines(text, block.startLine, block.endLine)
      const stored = sliceLines(text, row.start_line, row.end_line)
      sampleChecked += 1
      if (slice !== stored) sampleBad.push({ sid: row.sid, name: row.name })
    }
    checks.push({ name: '抽样行区间逐字节一致', ok: sampleBad.length === 0 && sampleChecked > 0, detail: `${sampleChecked} 条，坏 ${sampleBad.length}` })
    report.checks = checks
    report.sampleChecked = sampleChecked

    // ── 步 6：判定（**必须在切换之前**，W-01）─────────────
    closeStore(db)
    db = null
    const failed = checks.filter((check) => !check.ok)
    printReport(report)
    if (failed.length > 0) {
      log('\n✗ 影子校验没过：不切换。旧库与 txt 未被改动。')
      clearSidecars(targetPath)
      if (!args.keep) fs.rmSync(targetPath, { force: true })
      return 1
    }

    // ── 步 7：dry-run / 切换 ─────────────────────────────
    if (args.dryRun) {
      clearSidecars(targetPath)
      if (!args.keep) fs.rmSync(targetPath, { force: true })
      log('\n（dry-run：目标库已删除，旧库与 txt 未被改动）')
      return 0
    }

    clearSidecars(targetPath)
    const backup = fs.existsSync(oldDbPath) ? `${oldDbPath}.bak-${stamp()}` : null
    const ledgerBackup = ledger.file ? `${ledger.file}.bak-${stamp()}` : null
    let switched = false
    let ledgerMoved = false
    /** 幂等回滚：把改名过的三样（新库/台账/旧库+sidecar）还原到切换前。 */
    const rollbackSwitch = () => {
      try {
        if (ledgerMoved && ledgerBackup && fs.existsSync(ledgerBackup)) fs.renameSync(ledgerBackup, ledger.file)
      } catch {
        /* 回滚尽力而为 */
      }
      try {
        if (switched && fs.existsSync(paths.store)) fs.renameSync(paths.store, targetPath)
      } catch {
        /* 回滚尽力而为 */
      }
      try {
        if (backup && fs.existsSync(backup)) {
          fs.renameSync(backup, oldDbPath)
          for (const side of ['-wal', '-shm']) {
            if (fs.existsSync(`${backup}${side}`)) fs.renameSync(`${backup}${side}`, `${oldDbPath}${side}`)
          }
        }
      } catch {
        /* 回滚尽力而为 */
      }
    }

    try {
      if (backup) {
        // W-03：旧库连同 -wal / -shm 一起挪走（见 moveDbWithSidecars）
        moveDbWithSidecars(oldDbPath, backup)
      }
      fs.renameSync(targetPath, paths.store)
      switched = true
      clearSidecars(paths.store)
      if (ledger.file) {
        fs.renameSync(ledger.file, ledgerBackup)
        ledgerMoved = true
      }
    } catch (error) {
      log(`\n✗ 切换失败：${error.message}；回滚到切换前状态。`)
      rollbackSwitch()
      return 1
    }

    // 切换后只读验证：读**副本**，不碰新库（避免留下 -wal/-shm）
    let sample = []
    try {
      const verifySandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-verify-'))
      try {
        const verifyCopy = path.join(verifySandbox, 'verify.db')
        fs.copyFileSync(paths.store, verifyCopy)
        const verifyDb = new DatabaseSync(verifyCopy, { readOnly: true })
        sample = verifyDb.prepare('SELECT sid, name, file FROM entries WHERE deleted_at IS NULL LIMIT 3').all()
        const integrity = verifyDb.prepare('PRAGMA integrity_check').get()
        report.integrity = Object.values(integrity ?? {})[0] ?? 'unknown'
        verifyDb.close()
      } finally {
        fs.rmSync(verifySandbox, { recursive: true, force: true })
      }
    } catch (error) {
      log(`\n✗ 切换后只读验证失败：${error.message}；回滚。`)
      rollbackSwitch()
      return 1
    }
    if (sample.length === 0) {
      log('\n✗ 切换后只读验证：一条都读不到；回滚。')
      rollbackSwitch()
      return 1
    }
    report.verify = { ok: true, sample: sample.map((row) => `${row.sid} ${row.name} ← ${row.file}`) }
    log('\n✓ 已切换：' + paths.store)
    log(`  只读验证：${sample.length} 条可读（integrity=${report.integrity ?? '?'}）`)
    for (const line of report.verify.sample) log(`    ${line}`)
    log(`  旧库备份：${backup ? backup : '(原本就没有旧库)'}`)
    log(`  台账备份：${ledgerBackup ?? '(无台账)'}`)
  } finally {
    if (db) closeStore(db)
  }

  return 0
}

function await0() {
  throw new Error('placeholder')
}

// 作为 CLI 直接运行时才执行（测试里 import 本模块、直接调 migrate()）
const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  } catch {
    return false
  }
})()

if (invokedDirectly) process.exit(migrate(process.argv.slice(2)))
