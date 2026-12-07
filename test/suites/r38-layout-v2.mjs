// r38：布局 v2 路径模型（组优先，默认组也建文件夹）。
// 只验路径与建目录，不启动插件/不碰库；用于在接线前钉死"没有 dir=='' 特判"。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  DEFAULT_GROUP_DIR,
  RESERVED_GROUP_DIRS,
  ensureGroupDirsV2,
  ensureWorkspaceV2,
  groupDirsV2,
  isReservedGroupDir,
} from '../../src/workspace-layout-v2.mjs'

export const suite = {
  name: 'r38/布局 v2（默认组也建文件夹 · 输入输出同构）',
  layer: 'infra',
  kind: 'new',
  batch: 'R38',
  async run(t) {
    const base = { repo: 'C:/ws/大肥鱼仓库', studio: 'C:/ws/大肥鱼工作室' }

    const def = groupDirsV2(base, { gid: '00', dir: DEFAULT_GROUP_DIR })
    t.eq(def.dir, '未分组', '默认组目录名是「未分组」')
    t.eq(def.inbox.replace(/\\/g, '/'), 'C:/ws/大肥鱼仓库/未分组/投递', '默认组输入：仓库/未分组/投递')
    t.eq(def.linksFile.replace(/\\/g, '/'), 'C:/ws/大肥鱼仓库/未分组/分享链接/链接清单.txt', '默认组链接清单在组内')
    t.eq(def.docs.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/未分组/设定', '默认组设定：工作室/未分组/设定')
    t.eq(def.store.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/未分组/设定.db', '默认组库在组根')
    t.eq(def.results.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/未分组/成品', '默认组成品在组内')
    t.eq(def.task.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/未分组/工作区/任务书.md', '任务书在工作区')
    t.eq(def.trash.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/未分组/工作区/回收站', '回收站在工作区')
    t.eq(def.tempDocs.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/未分组/工作区/草稿', '草稿在工作区')

    const g = groupDirsV2(base, { gid: '01', dir: '天使卷' })
    t.eq(g.inbox.replace(/\\/g, '/'), 'C:/ws/大肥鱼仓库/天使卷/投递', '新组输入：仓库/天使卷/投递')
    t.eq(g.docs.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/天使卷/设定', '新组设定：工作室/天使卷/设定')
    t.eq(g.store.replace(/\\/g, '/'), 'C:/ws/大肥鱼工作室/天使卷/设定.db', '新组库在组根')

    for (const reserved of RESERVED_GROUP_DIRS) {
      t.eq(isReservedGroupDir(reserved), true, `保留名拒绝：${reserved}`)
    }
    t.eq(isReservedGroupDir('天使卷'), false, '普通组名放行')
    let threw = false
    try {
      groupDirsV2(base, { gid: '02', dir: '..' })
    } catch {
      threw = true
    }
    t.eq(threw, true, '组目录拒绝 ..')

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-layout-v2-'))
    try {
      const ws = ensureWorkspaceV2({ cwd: tmp, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })
      t.eq(fs.existsSync(ws.group.inbox), true, '新工作区建出 未分组/投递')
      t.eq(fs.existsSync(ws.group.docs), true, '新工作区建出 未分组/设定')
      t.eq(fs.existsSync(ws.group.store.replace(/设定\.db$/, '')), true, '新工作区建出 未分组 组根')
      t.eq(fs.existsSync(path.join(ws.studio, '.wb', 'layout.json')), true, '写 layout.json')
      t.eq(fs.existsSync(path.join(ws.repo, '天使卷')), false, '不预建命名组')

      const made = ensureGroupDirsV2({ repo: ws.repo, studio: ws.studio }, { gid: '01', dir: '天使卷' })
      t.eq(fs.existsSync(made.inbox), true, '建组时建出 天使卷/投递')
      t.eq(fs.existsSync(made.docs), true, '建组时建出 天使卷/设定')
      t.eq(fs.existsSync(made.linksFile), true, '建组时建出组内链接清单')
      t.eq(fs.existsSync(made.trash), true, '建组时建出 工作区/回收站')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  },
}
