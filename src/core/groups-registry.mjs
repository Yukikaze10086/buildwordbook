// 组注册表 v2：`大肥鱼工作室/.wb/groups.json`。
//
// 为什么需要它：每组分库后，组名/目录在各组自己的 `设定.db` 里；而 context 必须
// **在打开组库之前**知道"这个会话绑的是哪个组、目录叫什么"。注册表就是这只"先有鸡"。
//
// 纪律：
//   · 注册表只是索引，不是第二真相：每个组库仍有自己的 `groups` 行（自包含）；
//   · 建组/改名/归档时两处同事务写（注册表 + 组库）；读时以组库行为准校验；
//   · 默认组 gid=00、dir=`未分组`，固定不可改目录名；
//   · 目录名拒绝保留字与 `..`。

import fs from 'node:fs'
import path from 'node:path'
import { wbError, CODES } from './envelope.mjs'
import { DEFAULT_GROUP_DIR, RESERVED_GROUP_DIRS } from '../workspace-layout-v2.mjs'

export const REGISTRY_FILE = 'groups.json'
export const DEFAULT_GROUP_GID = '00'

export function registryFileOf(paths) {
  if (!paths?.wb) throw wbError(CODES.INTERNAL_ERROR, '注册表需要工作区 .wb 目录（layout v2）')
  return path.join(paths.wb, REGISTRY_FILE)
}

export function emptyRegistry() {
  return {
    version: 1,
    groups: {
      '00': { gid: '00', name: '未分组', dir: DEFAULT_GROUP_DIR, order: 0, archivedAt: null },
    },
  }
}

function normalizeRow(row) {
  return {
    gid: String(row.gid),
    name: String(row.name ?? '').trim(),
    dir: String(row.dir ?? '').trim(),
    order: Number(row.order ?? 0),
    archivedAt: row.archivedAt ?? null,
  }
}

export function readRegistry(paths) {
  const file = registryFileOf(paths)
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || !parsed.groups || typeof parsed.groups !== 'object') {
      throw new Error('bad shape')
    }
    const groups = {}
    for (const [gid, row] of Object.entries(parsed.groups)) groups[gid] = normalizeRow({ ...row, gid })
    if (!groups[DEFAULT_GROUP_GID]) groups[DEFAULT_GROUP_GID] = emptyRegistry().groups[DEFAULT_GROUP_GID]
    return { version: Number(parsed.version ?? 1), groups }
  } catch {
    return emptyRegistry()
  }
}

export function writeRegistry(paths, registry) {
  const file = registryFileOf(paths)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`
  const text = JSON.stringify({ version: 1, groups: registry.groups }, null, 2) + '\n'
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
  return file
}

export function ensureRegistry(paths) {
  const file = registryFileOf(paths)
  if (!fs.existsSync(file)) {
    const reg = emptyRegistry()
    writeRegistry(paths, reg)
    return reg
  }
  return readRegistry(paths)
}

export function registryList(registry, { includeArchived = false } = {}) {
  return Object.values(registry.groups)
    .filter((row) => includeArchived || !row.archivedAt)
    .sort((a, b) => a.order - b.order || a.gid.localeCompare(b.gid))
}

export function registryGet(registry, gid) {
  return registry.groups[String(gid)] ?? null
}

export function registryByDir(registry, dir) {
  const name = String(dir ?? '').trim()
  return Object.values(registry.groups).find((row) => row.dir === name) ?? null
}

function assertDir(dir, { allowDefault = false } = {}) {
  const name = String(dir ?? '').trim()
  if (!name) throw wbError(CODES.INVALID_NAME, '组目录名不能为空。')
  if (!(allowDefault && name === DEFAULT_GROUP_DIR) && RESERVED_GROUP_DIRS.includes(name)) {
    throw wbError(CODES.INVALID_NAME, `组目录名是保留字：${name}`, { hint: `避开：${RESERVED_GROUP_DIRS.join(' / ')}` })
  }
  if (/[\\/:*?"<>|]/.test(name) || name === '.' || name === '..' || /[. ]$/.test(name)) {
    throw wbError(CODES.INVALID_NAME, `组目录名不合法：${name}`)
  }
  return name
}

function nextGid(registry) {
  for (let i = 1; i < 100; i += 1) {
    const gid = String(i).padStart(2, '0')
    if (!registry.groups[gid]) return gid
  }
  throw wbError(CODES.INVALID_NAME, '组号用完了（01–99）。')
}

function nextOrder(registry) {
  return Math.max(0, ...Object.values(registry.groups).map((row) => Number(row.order) || 0)) + 1
}

/**
 * 建组：只写注册表（组库与目录由调用方在同一批里建）。
 * @returns {{gid,name,dir}}
 */
export function addGroupToRegistry(paths, { name, dir = null, now = () => new Date().toISOString() } = {}) {
  const registry = ensureRegistry(paths)
  const cleanName = String(name ?? '').trim() || `第 ${nextOrder(registry)} 组`
  if (Object.values(registry.groups).some((row) => row.name === cleanName)) {
    throw wbError(CODES.DUPLICATE_NAME, `组名「${cleanName}」已存在。`, { hint: '换一个名字；组名唯一。' })
  }
  const cleanDir = assertDir(dir === null ? cleanName : dir)
  if (registryByDir(registry, cleanDir)) {
    throw wbError(CODES.INVALID_NAME, `组目录「${cleanDir}」已被占用。`, { hint: '换一个目录名。' })
  }
  const gid = nextGid(registry)
  const row = { gid, name: cleanName, dir: cleanDir, order: nextOrder(registry), archivedAt: null }
  registry.groups[gid] = row
  writeRegistry(paths, registry)
  return { gid: row.gid, name: row.name, dir: row.dir }
}

export function renameGroupInRegistry(paths, gid, name) {
  const registry = ensureRegistry(paths)
  const row = registryGet(registry, gid)
  if (!row) throw wbError(CODES.NOT_FOUND, `注册表里没有组 ${gid}。`)
  const clean = String(name ?? '').trim()
  if (!clean) throw wbError(CODES.INVALID_NAME, '组名不能为空。')
  if (Object.values(registry.groups).some((item) => item.gid !== String(gid) && item.name === clean)) {
    throw wbError(CODES.DUPLICATE_NAME, `组名「${clean}」已存在。`)
  }
  row.name = clean
  writeRegistry(paths, registry)
  return { gid: row.gid, name: row.name, dir: row.dir }
}

export function archiveGroupInRegistry(paths, gid, at = new Date().toISOString()) {
  const registry = ensureRegistry(paths)
  const row = registryGet(registry, gid)
  if (!row) throw wbError(CODES.NOT_FOUND, `注册表里没有组 ${gid}。`)
  if (row.gid === DEFAULT_GROUP_GID) throw wbError(CODES.INVALID_CONTENT, '默认组 00 不能归档。')
  row.archivedAt = at
  writeRegistry(paths, registry)
  return { gid: row.gid, archivedAt: at }
}

/** 建组失败时回滚注册表（组库/目录尚未提交）。 */
export function removeGroupFromRegistry(paths, gid) {
  const registry = ensureRegistry(paths)
  if (String(gid) === DEFAULT_GROUP_GID) return false
  if (!registry.groups[String(gid)]) return false
  delete registry.groups[String(gid)]
  writeRegistry(paths, registry)
  return true
}
