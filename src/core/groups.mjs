// 组：**任务批次**（D-22）。单库 + `group_id`（D-24）。
//
//   · 组码 = `groups.gid`（'00' 默认组 … '99'），不进 codebook（P0-7）；
//   · 默认组 `dir=''` = 各层根目录，**永不新建目录**；
//   · 其它组的目录**惰性创建**（第一次投料/导出时才 mkdir，验收 31）；
//   · 删组 = `archived_at` 置位 + 组内条目递归软删 + 目录保留（验收 34，硬删会被 FK 挡住）。
import { wbError, CODES } from './envelope.mjs'
import { groupDirs, ensureGroupDirs } from '../workspace-layout.mjs'
import * as dao from '../store/dao.mjs'

export const DEFAULT_GROUP = '00'

export function groupOptions(db, { includeArchived = false } = {}) {
  return dao.listGroups(db, { includeArchived }).map((row) => ({ gid: row.gid, name: row.name, dir: row.dir, archived: Boolean(row.archived_at) }))
}

/** 解析当前组：绑定为准（D-25 混合 C）。没绑定 → GROUP_REQUIRED + 可选组。 */
export function resolveGroup({ subject, db, group, autoBindDefault = false } = {}) {
  const options = groupOptions(db, { includeArchived: false })
  let autoBound = false
  if (!subject.boundGid && autoBindDefault && options.length === 1 && options[0].gid === DEFAULT_GROUP) {
    // 单组世界里没必要逼用户先做一次绑定动作；多组时仍然必须由人选择。
    subject.bind(DEFAULT_GROUP)
    autoBound = true
  }
  const gid = subject.assertGroup(group, { options })
  const row = dao.getGroup(db, gid)
  if (!row) throw wbError(CODES.GROUP_REQUIRED, `组 ${gid} 不存在。`, { data: { options } })
  if (row.archived_at) {
    throw wbError(CODES.GROUP_FORBIDDEN, `组 ${gid} 已归档，不能再读写。`, { hint: '换绑到一个没归档的组。', data: { gid } })
  }
  return { gid: row.gid, name: row.name, dir: row.dir, row, autoBound }
}

export function groupDirsOf(paths, group) {
  return groupDirs(paths, group ?? { gid: DEFAULT_GROUP, dir: '' })
}

export function ensureGroupDirsFor(paths, group) {
  return ensureGroupDirs(paths, group ?? { gid: DEFAULT_GROUP, dir: '' })
}

/**
 * 建组。`dir` 建组时固定（可改 name，不动磁盘，D-26）。
 * 目录**此刻不建**——等第一次投料/导出（验收 30/31）。
 */
export function createGroup({ db, name, dir = null, now = () => new Date().toISOString() }) {
  const cleanName = String(name ?? '').trim()
  if (!cleanName) throw wbError(CODES.INVALID_NAME, '组名不能为空。', { hint: '例如「第二卷」「外传」。' })
  if (db.prepare('SELECT 1 FROM groups WHERE name=?').get(cleanName)) {
    throw wbError(CODES.DUPLICATE_NAME, `组名「${cleanName}」已存在。`, { hint: '换一个名字；组名唯一。' })
  }
  const gid = dao.nextGroupGid(db)
  const groupDir = dir === null ? cleanName : String(dir).trim()
  if (groupDir && !/^[^\\/:*?"<>|]+$/.test(groupDir)) {
    throw wbError(CODES.INVALID_NAME, `组目录名含非法字符：${groupDir}`, { hint: '目录名只需是一个普通文件夹名。' })
  }
  const row = dao.insertGroup(db, { gid, name: cleanName, dir: groupDir, createdAt: now() })
  return { gid: row.gid, name: row.name, dir: row.dir }
}

export function renameGroup({ db, gid, name }) {
  const clean = String(name ?? '').trim()
  if (!clean) throw wbError(CODES.INVALID_NAME, '组名不能为空。')
  if (db.prepare('SELECT 1 FROM groups WHERE name=? AND gid<>?').get(clean, gid)) {
    throw wbError(CODES.DUPLICATE_NAME, `组名「${clean}」已存在。`)
  }
  dao.renameGroup(db, gid, clean)
  return { gid, name: clean }
}

/** 归档组：不硬删（FK 会挡），条目递归软删，目录保留。 */
export function archiveGroupWithEntries({ db, gid, now = () => new Date().toISOString() }) {
  const at = now()
  const rows = db.prepare('SELECT sid FROM entries WHERE group_id=? AND deleted_at IS NULL').all(gid)
  for (const row of rows) dao.softDeleteEntry(db, row.sid, at)
  dao.archiveGroup(db, gid, at)
  return { gid, softDeleted: rows.length, at }
}
