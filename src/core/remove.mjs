// 软删（wb_delete）：进 `工作区/草稿/.已删/{组}/`，可恢复。
//
// A-21 的坑：回收站**绝不能**放在 `设定条目/` 里——下次对账会把它当新条目复活。
// 所以固定落在 `草稿/.已删/`（扫描根之外）。
import fs from 'node:fs'
import path from 'node:path'
import * as dao from '../store/dao.mjs'
import { withWriteTx } from '../store/tx.mjs'
import { appendRevision } from '../store/ledger.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { displayId, assertInside } from './identity.mjs'
import { wbError, CODES, warn } from './envelope.mjs'
import { nowIso } from './fault.mjs'
import { relPath } from './context.mjs'

export function deleteEntry(context, { sid = null, name = null, category = null, subPath = null, baseRev = null, hard = false, force = false, reason, actor = {} } = {}) {
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_CONTENT, '删除必须带 reason。', { hint: '例如「这条与东境重复，合并后删掉」。' })
  const db = context.db
  if (!db) throw wbError(CODES.INTERNAL_ERROR, '删除需要库：请以读写模式打开工作区。')
  const groupId = context.groupId

  const row = resolveOrThrow(context, { sid, name, category, subPath })
  if (row.parent_sid) throw wbError(CODES.INVALID_CONTENT, '这是子条目：删子条目请直接改父条目的正文（去掉那一段），或在父条目上操作。')

  const currentRev = Number(row.current_rev ?? 0)
  if (Number(baseRev) !== currentRev) {
    throw wbError(CODES.REV_CONFLICT, `baseRev 与当前 rev 不符：你给 ${baseRev ?? '(未给)'}，现在是 ${currentRev}。`, {
      hint: '先 wb_read 拿最新 rev；删除也要防止覆盖别人的改动。',
      data: { currentRev, sid: row.sid },
    })
  }

  const children = dao.listChildren(db, row.sid)
  if (children.length > 0 && !hard && !force) {
    throw wbError(CODES.HAS_CHILDREN, `「${row.name}」还有 ${children.length} 个子条目。`, {
      hint: '删除会连带软删整棵子树；确认要这样就用 force:true 重来。',
      data: { children: children.length, childNames: children.slice(0, 10).map((c) => c.name) },
    })
  }

  const abs = assertInside(context.paths.docs, row.file)
  const trashDir = path.join(context.dirs.tempDocs, '.已删', context.group.dir || '')
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  let movedTo = null
  if (fs.existsSync(abs)) {
    fs.mkdirSync(trashDir, { recursive: true })
    const target = path.join(trashDir, `${stamp}-${path.basename(abs)}`)
    if (hard) {
      fs.unlinkSync(abs)
      movedTo = null
    } else {
      fs.renameSync(abs, target)
      movedTo = relPath(context, target)
    }
  }

  const at = nowIso()
  const result = withWriteTx(db, () => {
    if (hard) {
      // 硬删：先删关系（FK CASCADE 也会删），再删行
      db.prepare('DELETE FROM entries WHERE sid=?').run(row.sid)
    } else {
      dao.softDeleteEntry(db, row.sid, at)
    }
    const revision = appendRevision(db, {
      action: 'delete',
      sid: row.sid,
      entry_key: row.entry_key,
      group_id: groupId,
      field: hard ? 'hard' : 'deleted_at',
      before: row.file,
      after: hard ? '(硬删)' : movedTo,
      reason,
      actor: actor.actor ?? 'agent',
      session_id: actor.sessionId ?? null,
      at,
    })
    return { rev: Number(revision.rev ?? currentRev + 1) }
  })

  const warnings = []
  if (children.length > 0 && (hard || force)) {
    warnings.push(warn('CASCADE_DELETED', `连带软删了 ${children.length} 个子条目。`))
  }
  return { sid: row.sid, displayId: displayId(row), rev: result.rev, movedTo, hard, warnings }
}

/**
 * 恢复软删（`wb_restore`）—— `deleteEntry` 的逆操作。
 *
 * 为什么必须有：2.1 一直说"软删可恢复"，但工具面只有删、没有恢复，误删一次就得
 * 人工去 `草稿/.已删/` 搬文件 + 改库。这里把它做成一个动作：
 *   · 文件：`.已删/<组>/<时间戳>-<原文件名>` → 搬回 `设定条目/<原路径>`（同名多份取最新）；
 *   · 库：`deleted_at` 清空、`current_rev + 1`；
 *   · 台账：`action: "restore"`，before/after 写清从哪搬回哪。
 * 安全边界：只在当前组找；目标文件已存在就报错，**绝不覆盖**别人的文件。
 */
export function restoreEntry(context, { sid = null, name = null, category = null, subPath = null, trashFile = null, reason, actor = {} } = {}) {
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_CONTENT, '恢复也必须带 reason。', { hint: '例如「误删，按台账 rev 7 恢复」。' })
  const db = context.db
  if (!db) throw wbError(CODES.INTERNAL_ERROR, '恢复需要库：请以读写模式打开工作区。')
  const groupId = context.groupId

  let row = null
  if (sid) row = dao.getEntryBySid(db, sid)
  if (!row && name) {
    const rows = dao.listEntries(db, { groupId, includeDeleted: true })
    row = rows.find((item) => item.deleted_at && item.name === String(name).trim() && (!category || item.category_code === category)) ?? null
  }
  if (!row) {
    const deleted = dao.listEntries(db, { groupId, includeDeleted: true }).filter((item) => item.deleted_at)
    throw wbError(CODES.NOT_FOUND, `回收站里没有这条：${sid ?? name ?? '(未指定)'}`, {
      hint: '用 wb_delete 删过的条目才在回收站；硬删(id)不可恢复。',
      data: { candidates: deleted.slice(0, 20).map((item) => ({ sid: item.sid, name: item.name, deletedAt: item.deleted_at })) },
    })
  }
  if (row.group_id !== groupId) {
    throw wbError(CODES.GROUP_FORBIDDEN, `「${row.name}」属于组 ${row.group_id}，当前组是 ${groupId}。`, { hint: '恢复要在它所属的组里做。' })
  }
  if (!row.deleted_at) {
    throw wbError(CODES.INVALID_CONTENT, `「${row.name}」没被删过，不需要恢复。`, { hint: '它现在就在设定条目里。' })
  }

  const abs = assertInside(context.paths.docs, row.file)
  if (fs.existsSync(abs)) {
    throw wbError(CODES.INVALID_CONTENT, `目标位置已经有文件：${row.file}`, {
      hint: '不覆盖别人的文件。要么先挪开它，要么用 wb_read 看现在的正文再决定。',
    })
  }

  const trashDir = path.join(context.dirs.tempDocs, '.已删', context.group.dir || '')
  const baseName = path.basename(row.file)
  const pool = []
  if (trashFile) pool.push(assertInside(context.dirs.tempDocs, trashFile))
  if (fs.existsSync(trashDir)) {
    for (const entry of fs.readdirSync(trashDir)) {
      if (entry === baseName || entry.endsWith(`-${baseName}`)) pool.push(path.join(trashDir, entry))
    }
  }
  const found = pool.filter((file) => fs.existsSync(file)).sort().pop() ?? null
  if (!found) {
    throw wbError(CODES.NOT_FOUND, `回收站里找不到「${row.name}」的文件。`, {
      hint: `去 ${path.join(context.dirs.tempDocs, '.已删', context.group.dir || '')} 看一眼：可能被手工清理过，那就只能按台账重建。`,
    })
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.renameSync(found, abs)

  const at = nowIso()
  const currentRev = Number(row.current_rev ?? 0)
  const result = withWriteTx(db, () => {
    dao.updateEntry(db, row.sid, { deleted_at: null, current_rev: currentRev + 1, updated_at: at })
    const revision = appendRevision(db, {
      action: 'restore',
      sid: row.sid,
      entry_key: row.entry_key,
      group_id: groupId,
      field: 'deleted_at',
      before: relPath(context, found),
      after: row.file,
      reason,
      actor: actor.actor ?? 'agent',
      session_id: actor.sessionId ?? null,
      at,
    })
    return { rev: Number(revision.rev ?? currentRev + 1) }
  })

  return {
    sid: row.sid,
    displayId: displayId(row),
    rev: result.rev,
    restoredFrom: relPath(context, found),
    file: row.file,
    warnings: [],
  }
}
