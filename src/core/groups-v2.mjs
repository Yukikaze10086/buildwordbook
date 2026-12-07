// 组操作 v2：注册表 + 每组件库。
//
// v1 的 groups 工具读写"当前库的 groups 表"；v2 没有中央库，必须：
//   · 列表/绑定校验 → `.wb/groups.json` + 逐组读 `设定.db` 计数；
//   · 建组 → 注册表 → 建目录 → 建组库并写入该组行；
//   · 改名 → 注册表 + 组库行；目录名不变（避免搬文件）；
//   · 归档 → 组库软删条目 + 注册表 archivedAt；目录与库保留。

import fs from 'node:fs'
import * as dao from '../store/dao.mjs'
import { openStoreCached } from '../store/index.mjs'
import { layoutBase, groupDirsV2, ensureGroupDirsV2 } from '../workspace-layout-v2.mjs'
import {
  addGroupToRegistry,
  archiveGroupInRegistry,
  ensureRegistry,
  readRegistry,
  registryGet,
  registryList,
  removeGroupFromRegistry,
  renameGroupInRegistry,
} from './groups-registry.mjs'
import { wbError, CODES } from './envelope.mjs'

export function baseOf(context) {
  return layoutBase({
    cwd: context.cwd,
    repoDir: context.config?.repoDir,
    studioDir: context.config?.studioDir,
  })
}

function rowOf(context, gid) {
  const row = registryGet(readRegistry(context.paths), gid)
  if (!row) {
    throw wbError(CODES.NOT_FOUND, `组 ${gid} 不在注册表里。`, {
      data: { options: registryList(readRegistry(context.paths), { includeArchived: true }) },
    })
  }
  return row
}

/** 注册表行 + 逐组计数。 */
export function listGroupRowsV2(context, { includeArchived = true } = {}) {
  const base = baseOf(context)
  const registry = readRegistry(context.paths)
  return registryList(registry, { includeArchived }).map((row) => {
    const dirs = groupDirsV2(base, row)
    let entries = 0
    let error = null
    try {
      if (fs.existsSync(dirs.store)) {
        const db = openStoreCached({ file: dirs.store, readOnly: true })
        entries = dao.countEntries(db, { groupId: row.gid })
      }
    } catch (cause) {
      error = String(cause?.message ?? cause)
    }
    return { gid: row.gid, name: row.name, dir: row.dir, archived: Boolean(row.archivedAt), entries, error }
  })
}

export function groupOptionsV2(context, { includeArchived = true } = {}) {
  return listGroupRowsV2(context, { includeArchived }).map(({ gid, name, dir, archived }) => ({ gid, name, dir, archived }))
}

export function createGroupV2(context, { name, dir = null, now = () => new Date().toISOString() } = {}) {
  const created = addGroupToRegistry(context.paths, { name, dir, now })
  try {
    const dirs = ensureGroupDirsV2(baseOf(context), created)
    const db = openStoreCached({ file: dirs.store, now })
    if (created.gid !== '00') db.prepare('DELETE FROM groups WHERE gid=?').run('00')
    db.prepare('INSERT OR REPLACE INTO groups(gid,name,dir,created_at) VALUES (?,?,?,?)').run(created.gid, created.name, created.dir, now())
    return created
  } catch (error) {
    removeGroupFromRegistry(context.paths, created.gid)
    throw error
  }
}

export function renameGroupV2(context, gid, name) {
  const renamed = renameGroupInRegistry(context.paths, gid, name)
  const row = rowOf(context, gid)
  const dirs = groupDirsV2(baseOf(context), row)
  if (fs.existsSync(dirs.store)) {
    const db = openStoreCached({ file: dirs.store, readOnly: false })
    dao.renameGroup(db, String(gid), renamed.name)
  }
  return renamed
}

export function archiveGroupV2(context, gid, { reason, now = () => new Date().toISOString() } = {}) {
  if (!String(reason ?? '').trim()) throw wbError(CODES.INVALID_CONTENT, '归档必须带 reason。')
  const row = rowOf(context, gid)
  if (row.gid === '00') throw wbError(CODES.INVALID_CONTENT, '默认组 00 不能归档。', { hint: '它承载未分组的条目。' })
  const dirs = groupDirsV2(baseOf(context), row)
  let softDeleted = 0
  if (fs.existsSync(dirs.store)) {
    const db = openStoreCached({ file: dirs.store, readOnly: false })
    const at = now()
    const sids = dao.listLiveSids(db, { groupId: row.gid })
    for (const sid of sids) dao.softDeleteEntry(db, sid, at)
    dao.archiveGroup(db, row.gid, at)
    softDeleted = sids.length
  }
  const archived = archiveGroupInRegistry(context.paths, gid)
  return { gid: row.gid, softDeleted, archivedAt: archived.archivedAt }
}

export function groupCountsV2(context) {
  const rows = listGroupRowsV2(context, { includeArchived: true })
  return {
    rows,
    current: rows.find((row) => row.gid === context.groupId)?.entries ?? 0,
    all: rows.reduce((sum, row) => sum + (Number(row.entries) || 0), 0),
  }
}
