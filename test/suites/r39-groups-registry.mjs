// r39：组注册表 v2（`.wb/groups.json`）。
// 只验注册表读写/校验，不建组库、不启动插件。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { layoutBase } from '../../src/workspace-layout-v2.mjs'
import {
  addGroupToRegistry,
  archiveGroupInRegistry,
  ensureRegistry,
  readRegistry,
  registryByDir,
  registryGet,
  registryList,
  renameGroupInRegistry,
  writeRegistry,
} from '../../src/core/groups-registry.mjs'

export const suite = {
  name: 'r39/组注册表 v2（默认组 · 建组 · 保留名 · 改名/归档）',
  layer: 'core',
  kind: 'new',
  batch: 'R39',
  async run(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-registry-'))
    try {
      const base = layoutBase({ cwd: tmp, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })
      const reg0 = ensureRegistry(base)
      t.eq(registryList(reg0).length, 1, '初始只有默认组')
      t.eq(registryGet(reg0, '00').dir, '未分组', '默认组目录是未分组')
      t.eq(fs.existsSync(path.join(base.wb, 'groups.json')), true, '写下 groups.json')

      const made = addGroupToRegistry(base, { name: '天使卷' })
      t.eq(made.gid, '01', '新组 gid 01')
      t.eq(made.dir, '天使卷', '目录默认等于组名')
      t.eq(registryList(readRegistry(base)).length, 2, '读回两组')
      t.eq(registryByDir(readRegistry(base), '天使卷').gid, '01', '按目录找到组')

      let dup = false
      try {
        addGroupToRegistry(base, { name: '天使卷' })
      } catch {
        dup = true
      }
      t.eq(dup, true, '同名组拒绝')

      let reserved = false
      try {
        addGroupToRegistry(base, { name: '投递2', dir: '投递' })
      } catch {
        reserved = true
      }
      t.eq(reserved, true, '保留目录名拒绝')

      let dotdot = false
      try {
        addGroupToRegistry(base, { name: '坏目录', dir: '..' })
      } catch {
        dotdot = true
      }
      t.eq(dotdot, true, '.. 目录拒绝')

      const renamed = renameGroupInRegistry(base, '01', '炽天使卷')
      t.eq(renamed.name, '炽天使卷', '改名成功')
      t.eq(renamed.dir, '天使卷', '改名不动目录')

      archiveGroupInRegistry(base, '01')
      t.eq(registryList(readRegistry(base)).length, 1, '归档组默认不列')
      t.eq(registryList(readRegistry(base), { includeArchived: true }).length, 2, '含归档能列')

      let defaultArchive = false
      try {
        archiveGroupInRegistry(base, '00')
      } catch {
        defaultArchive = true
      }
      t.eq(defaultArchive, true, '默认组不可归档')

      const reg = readRegistry(base)
      writeRegistry(base, reg)
      t.eq(registryGet(readRegistry(base), '00').name, '未分组', '写回后默认组仍是未分组')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  },
}
