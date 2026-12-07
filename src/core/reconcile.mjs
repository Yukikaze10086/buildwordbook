// 廉价对账（施工 §9.3 / P0-3 / P0-12）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-reconcile

import fs from 'node:fs'
import path from 'node:path'
import { parseBody, parseFileName } from '../shortdoc.mjs'
import { outlineOf } from './outline.mjs'
import { entryKeyOf, newSid, ensureCategoryCode, ensureFileCode, contentHash } from './identity.mjs'
import { acquireLock } from './lock.mjs'
import * as dao from '../store/dao.mjs'
import { withWriteTx } from '../store/index.mjs'
import { wbError, CODES, warn, nowIso } from './envelope.mjs'

const DOC_EXT = /\.(txt|md|markdown)$/i

function fileRelFor(context, fileName) {
  if (context.layout === 'v2') return String(fileName).replace(/\\/g, '/')
  return context.group.dir ? `${context.group.dir}/${fileName}`.replace(/\\/g, '/') : fileName
}

export function listDocFiles(context) {
  const dir = context.dirs.docs
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.') && !entry.name.startsWith('~$') && DOC_EXT.test(entry.name))
    .map((entry) => entry.name)
    .sort()
}

/** 一篇 txt → 顶层条目 + 子条目写入索引。返回 {sid, created, errors} */
export function indexFile(context, { fileRel, text, stat, actor = 'external', reason = '对账：盘上文件变化' }) {
  const db = context.db
  const groupId = context.groupId
  const fileName = path.basename(fileRel)
  const parsedName = parseFileName(fileName)
  const errors = []
  if (!parsedName.ok) return { sid: null, created: false, errors: parsedName.errors }

  const body = parseBody(text, { fileName })
  if (!body.ok || !body.head) return { sid: null, created: false, errors: body.errors }

  const outline = outlineOf(text)
  if (!outline.ok) return { sid: null, created: false, errors: ['没有「# 条目名」行'] }

  const categoryId = parsedName.categoryId
  const sectionPath = (parsedName.subPath ?? []).join('｜')
  const name = parsedName.entryName
  const key = entryKeyOf({ groupId, categoryId, sectionPath, ancestorPath: '', name })
  const hash = contentHash(Buffer.from(text, 'utf8'))
  const mtimeMs = Math.round(stat.mtimeMs)
  const at = nowIso()

  const result = withWriteTx(db, () => {
    let row = dao.findTopEntry(db, { groupId, categoryId, sectionPath, name, includeDeleted: true })
    let created = false
    if (!row) {
      // reset 之后重建索引：台账里还留着这个 entry_key 的 sid，优先沿用（验收 45）
      // 「reset 之后重建要不要沿用旧 sid」的判定只有一份（dao.latestSidByEntryKey），别在这里再写一遍
    const fromLedger = dao.latestSidByEntryKey(db, key)
      const sid = fromLedger && !dao.getEntryBySid(db, fromLedger) ? fromLedger : newSid(db)
      dao.insertEntry(db, {
        sid,
        entry_key: key,
        group_id: groupId,
        category_code: ensureCategoryCode(db, groupId, categoryId, { now: () => nowIso() }),
        file_code: ensureFileCode(db, `sid:${sid}`, { now: () => nowIso() }),
        name,
        category_id: categoryId,
        section_path: sectionPath,
        parent_sid: null,
        level: 1,
        ord: 0,
        file: fileRel,
        start_line: outline.head.startLine,
        end_line: outline.head.endLine,
        brief: (body.head.summary ?? '').slice(0, 400),
        mtime_ms: mtimeMs,
        size: stat.size,
        hash,
        created_at: at,
        updated_at: at,
        current_rev: 0,
      })
      row = dao.getEntryBySid(db, sid)
      created = true
    } else {
      dao.updateEntry(db, row.sid, {
        deleted_at: null,
        file: fileRel,
        category_code: ensureCategoryCode(db, groupId, categoryId, { now: () => nowIso() }),
        mtime_ms: mtimeMs,
        size: stat.size,
        hash,
        start_line: outline.head.startLine,
        end_line: outline.head.endLine,
        brief: (body.head.summary ?? '').slice(0, 400),
        updated_at: at,
      })
    }

    const keep = new Set()
    for (const [index, child] of outline.children.entries()) {
      const childKey = entryKeyOf({ groupId, categoryId, sectionPath, ancestorPath: name, name: child.title })
      let childRow = dao.findChildEntry(db, { groupId, parentSid: row.sid, name: child.title, includeDeleted: true })
      if (!childRow) {
        const existingKey = dao.getEntryByKey(db, childKey)
        childRow = dao.insertEntry(db, {
          sid: existingKey && existingKey.deleted_at ? existingKey.sid : newSid(db),
          entry_key: childKey,
          group_id: groupId,
          category_code: row.category_code,
          file_code: row.file_code,
          name: child.title,
          category_id: categoryId,
          section_path: sectionPath,
          parent_sid: row.sid,
          level: 2,
          ord: index,
          file: fileRel,
          start_line: child.startLine,
          end_line: child.endLine,
          brief: (body.children?.[index]?.summary ?? '').slice(0, 400),
          mtime_ms: mtimeMs,
          size: stat.size,
          hash,
          created_at: at,
          updated_at: at,
          current_rev: Number(row.current_rev ?? 0),
        })
      } else {
        dao.updateEntry(db, childRow.sid, {
          deleted_at: null,
          file: fileRel,
          start_line: child.startLine,
          end_line: child.endLine,
          brief: (body.children?.[index]?.summary ?? '').slice(0, 400),
          mtime_ms: mtimeMs,
          size: stat.size,
          hash,
          updated_at: at,
        })
      }
      keep.add(childRow.sid)
    }
    for (const child of dao.listChildren(db, row.sid)) {
      if (!keep.has(child.sid)) dao.softDeleteEntry(db, child.sid, at)
    }
    return { sid: row.sid, created }
  })

  return { ...result, errors }
}

/** 读前对账：有漂移才动库，且一定拿租约（拿不到就只报 INDEX_STALE）。 */
/**
 * 读之前先把漂移收进索引。
 *
 * `level`：默认 `'write'`（真的修索引）；面板的只读请求传 `'read'`
 * —— 它只回报"索引落后 N 处"，**一行都不写**（GET 不该改盘）。
 */
export function prepareForRead(context, { level = 'write' } = {}) {
  const db = context.db
  if (!db) return { reconciled: false, drift: 0, warnings: [] }
  const scanned = scanDrift(context)
  const total = (scanned.drift?.length ?? 0) + (scanned.missing?.length ?? 0)
  if (total === 0) return { reconciled: false, drift: 0, warnings: [] }
  const result = reconcile(context, { level })
  return { reconciled: level === 'write' && !result.skipped, drift: total, warnings: result.warnings ?? [] }
}

/**
 * 纯 txt 兜底：库里没有这条（或压根没有库）时，直接按文件名在盘上找。
 * 这让 wb_read 在没有索引的情况下也能答——真相本来就是 txt。
 */
export function findEntryByFileScan(context, { categoryId, name, sectionPath = '', throwOnBroken = false }) {
  const subPath = sectionPath ? sectionPath.split('｜') : []
  for (const fileName of listDocFiles(context)) {
    const parsed = parseFileName(fileName)
    if (!parsed.ok) continue
    if (parsed.categoryId !== categoryId) continue
    if (parsed.entryName !== name) continue
    if ((parsed.subPath ?? []).join('｜') !== sectionPath) continue
    const abs = path.join(context.dirs.docs, fileName)
    const text = fs.readFileSync(abs, 'utf8')
    const outline = outlineOf(text)
    if (!outline.ok) {
      if (throwOnBroken) {
        throw wbError(CODES.UNPARSABLE_TXT, `「${fileName}」解析失败：第一行必须是「# 条目名」。`, {
          hint: '修好这个文件再读；这期间写入也会被拒（不会覆盖坏文件）。',
          data: { file: fileName, snippet: text.split('\n').slice(0, 3).join('\n') },
        })
      }
      return null
    }
    const body = parseBody(text, { fileName })
    return {
      sid: null,
      entry_key: null,
      group_id: context.groupId,
      category_id: categoryId,
      section_path: sectionPath,
      name,
      file: fileRelFor(context, fileName),
      start_line: outline.head.startLine,
      end_line: outline.head.endLine,
      brief: (body.head?.summary ?? '').slice(0, 400),
      current_rev: 0,
      scanned: true,
    }
  }
  return null
}
export function scanDrift(context) {
  const db = context.db
  const files = listDocFiles(context)
  const drift = []
  if (!db) return { supported: false, files: files.length, drift: files, missing: [] }

  for (const fileName of files) {
    const fileRel = fileRelFor(context, fileName)
    const stat = fs.statSync(path.join(context.dirs.docs, fileName))
    const rows = dao.listEntriesByFile(db, { groupId: context.groupId, file: fileRel })
    const parent = rows.find((r) => r.parent_sid === null)
    if (!parent) {
      drift.push({ file: fileRel, reason: 'new' })
      continue
    }
    if (Math.round(stat.mtimeMs) !== parent.mtime_ms || stat.size !== parent.size) {
      drift.push({ file: fileRel, reason: 'changed' })
    }
  }

  const known = new Set(files.map((name) => fileRelFor(context, name)))
  const missing = dao
    .listEntries(db, { groupId: context.groupId })
    .filter((row) => row.file && !known.has(row.file))
    .map((row) => row.file)
  return { supported: true, files: files.length, drift, missing: [...new Set(missing)] }
}

/**
 * 对账。
 * @param {'read'|'write'} level
 */
export function reconcile(context, { level = 'read', maxFiles = 400 } = {}) {
  const db = context.db
  if (!db) return { level, skipped: true, reason: '还没有库（纯 txt 模式）', drift: 0, files: 0, warnings: [] }

  const scanned = scanDrift(context)
  const total = scanned.drift.length + scanned.missing.length
  if (level === 'read') {
    return {
      level,
      skipped: false,
      files: scanned.files,
      drift: total,
      changed: scanned.drift.map((d) => d.file),
      // 统一的"这次被收编的文件"集合（write 级用来看自己的目标有没有被外部改过）
      driftedFiles: scanned.drift.map((d) => d.file),
      deletedFiles: scanned.missing.slice(),
      missing: scanned.missing,
      warnings: total > 0 ? [warn('INDEX_STALE', `索引落后 ${total} 处（下次读会自动修）。`)] : [],
    }
  }

  if (total === 0) return { level, skipped: false, files: scanned.files, drift: 0, changed: [], driftedFiles: [], deletedFiles: [], warnings: [] }

  // 落库级：必须抢租约；抢不到就跳过（P0-3）
  let lock
  try {
    lock = acquireLock({ lockFile: path.join(context.paths.logs, '.write.lock') })
  } catch (error) {
    return {
      level,
      skipped: true,
      files: scanned.files,
      drift: total,
      changed: [],
      driftedFiles: scanned.drift.map((d) => d.file),
      deletedFiles: scanned.missing.slice(),
      warnings: [warn('INDEX_STALE', `索引落后 ${total} 处；写租约在别人手里（${error.message}），本次不修。`)],
    }
  }

  const changed = []
  const warnings = []
  const errors = []
  let partial = false
  try {
    for (const item of scanned.drift.slice(0, maxFiles)) {
      const fileName = path.basename(item.file)
      const abs = path.join(context.dirs.docs, fileName)
      let text = ''
      let stat
      try {
        stat = fs.statSync(abs)
        text = fs.readFileSync(abs, 'utf8')
      } catch (error) {
        warnings.push(warn('READ_FAIL', `读不到 ${item.file}：${error.message}`))
        continue
      }
      const result = indexFile(context, { fileRel: item.file, text, stat, actor: 'external' })
      if (result.errors.length > 0) errors.push({ file: item.file, errors: result.errors })
      else changed.push({ file: item.file, reason: item.reason, created: result.created })
    }
    // 盘上消失的文件 → 软删（删除即删除；无关写入不复活）
    for (const fileRel of scanned.missing.slice(0, maxFiles)) {
      const rows = dao.listEntriesByFile(db, { groupId: context.groupId, file: fileRel })
      const at = nowIso()
      for (const row of rows) if (!row.deleted_at) dao.softDeleteEntry(db, row.sid, at)
      changed.push({ file: fileRel, reason: 'deleted' })
    }
    // 单次最多修 maxFiles 处：超出的必须**说出来**，否则"自愈入口"给了错误的安全感
    const processed = Math.min(scanned.drift.length, maxFiles) + Math.min(scanned.missing.length, maxFiles)
    partial = total > processed
    if (partial) {
      warnings.push(warn('PARTIAL_SCOPE', `这次只对账了 ${processed}/${total} 处（单次上限 ${maxFiles}），剩余 ${total - processed} 处下次读/写再补。`))
    }
    /**
     * I6（2026-12-03）：库是**这次刚建的**（`storeExists === false`）却收编到条目 —— 结构已经丢过。
     *
     * 正文可以重建，别名/关系/时间线/台账不能。这条记录必须落库：只放在当次回执里的话，
     * 用户刷新一次就再也看不见了。
     */
    if (context.storeExists === false && changed.some((item) => item.created)) {
      dao.setMeta(db, 'structure_lost_at', nowIso())
      warnings.push(
        warn(
          'STRUCTURE_LOST',
          '索引库是新建的：正文已从 txt 重建，但**别名 / 关系 / 时间线 / 台账已随旧库丢失**。' +
            '有结构快照时可从 大肥鱼工作室/<组>/成品/_store 恢复；没有就只能重建结构。',
        ),
      )
    }
    // 只有"全部对完"才记 last_reconcile —— 半截进度不能当成已对账
    if (changed.length > 0 && !partial) dao.setMeta(db, 'last_reconcile', nowIso())
  } finally {
    lock.release()
  }

  return {
    level,
    skipped: false,
    files: scanned.files,
    drift: total,
    changed,
    driftedFiles: scanned.drift.map((d) => d.file),
    deletedFiles: scanned.missing.slice(),
    partial,
    errors,
    warnings,
  }
}
