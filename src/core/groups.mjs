// 组：**任务批次**（D-22）。单库 + `group_id`（D-24）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-groups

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
 * 自动组名：`第 N 组`（N 从 1 起，跳过已被占用的名字，包含已归档的）。
 *
 * 为什么放在 core 而不是面板：面板、`wb_groups` 工具、脚本三条路都要"不填名字时给个默认"，
 * 命名规则只能有一份（2.3 交接 §6.2 的教训：两处各写一份 build() 必然走形）。
 */
export function nextGroupName(db) {
  const taken = new Set(dao.listGroups(db, { includeArchived: true }).map((row) => String(row.name)))
  for (let i = 1; i < 10000; i += 1) {
    const name = `第 ${i} 组`
    if (!taken.has(name)) return name
  }
  throw wbError(CODES.INVALID_NAME, '自动组名用完了：请自己起一个名字。')
}

/**
 * 建组。`dir` 建组时固定（可改 name，不动磁盘，D-26）。
 * 目录**此刻不建**——等第一次投料/导出（验收 30/31）。
 *
 * 2026-12-02：`name` 留空 = 自动命名（`第 N 组`）。以前留空直接报 INVALID_NAME，
 * 于是面板只能自己编一个默认名，和工具侧分成两套。
 */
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

/** 归档组：不硬删（FK 会挡），条目递归软删，目录保留。 */
export function archiveGroupWithEntries({ db, gid, now = () => new Date().toISOString() }) {
  const at = now()
  const sids = dao.listLiveSids(db, { groupId: gid })
  for (const sid of sids) dao.softDeleteEntry(db, sid, at)
  dao.archiveGroup(db, gid, at)
  return { gid, softDeleted: sids.length, at }
}
