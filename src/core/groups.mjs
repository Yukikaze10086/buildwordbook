// 组：**任务批次**（D-22）。单库 + `group_id`（D-24）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-groups
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import { wbError, CODES } from './envelope.mjs'
import { groupDirs, ensureGroupDirs } from '../workspace-layout.mjs'
import { groupDirsV2, ensureGroupDirsV2 } from '../workspace-layout-v2.mjs'
import * as dao from '../store/dao.mjs'

export const DEFAULT_GROUP = '00'

export function groupOptions(db, { includeArchived = false } = {}) {
  return dao.listGroups(db, { includeArchived }).map((row) => ({ gid: row.gid, name: row.name, dir: row.dir, archived: Boolean(row.archived_at) }))
}

export function resolveGroup({ subject, db, group, autoBindDefault = false } = {}) {
  const options = groupOptions(db, { includeArchived: false })
  let autoBound = false
  if (!subject.boundGid && autoBindDefault && options.length === 1 && options[0].gid === DEFAULT_GROUP) {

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
  if (paths?.layout === 'v2') {
    return groupDirsV2({ repo: paths.repo, studio: paths.studio }, group ?? { gid: DEFAULT_GROUP, dir: '未分组' })
  }
  return groupDirs(paths, group ?? { gid: DEFAULT_GROUP, dir: '' })
}

export function ensureGroupDirsFor(paths, group) {
  if (paths?.layout === 'v2') {
    return ensureGroupDirsV2({ repo: paths.repo, studio: paths.studio }, group ?? { gid: DEFAULT_GROUP, dir: '未分组' })
  }
  return ensureGroupDirs(paths, group ?? { gid: DEFAULT_GROUP, dir: '' })
}

export function nextGroupName(db) {
  const taken = new Set(dao.listGroups(db, { includeArchived: true }).map((row) => String(row.name)))
  for (let i = 1; i < 10000; i += 1) {
    const name = `第 ${i} 组`
    if (!taken.has(name)) return name
  }
  throw wbError(CODES.INVALID_NAME, '自动组名用完了：请自己起一个名字。')
}

export function createGroup({ db, name, dir = null, now = () => new Date().toISOString() }) {
  const given = String(name ?? '').trim()
  const cleanName = given || nextGroupName(db)
  if (dao.groupNameTaken(db, { name: cleanName })) {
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
  if (dao.groupNameTaken(db, { name: clean, excludeGid: gid })) {
    throw wbError(CODES.DUPLICATE_NAME, `组名「${clean}」已存在。`)
  }
  dao.renameGroup(db, gid, clean)
  return { gid, name: clean }
}

export function archiveGroupWithEntries({ db, gid, now = () => new Date().toISOString() }) {
  const at = now()
  const sids = dao.listLiveSids(db, { groupId: gid })
  for (const sid of sids) dao.softDeleteEntry(db, sid, at)
  dao.archiveGroup(db, gid, at)
  return { gid, softDeleted: sids.length, at }
}
