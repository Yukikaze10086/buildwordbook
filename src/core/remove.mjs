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
