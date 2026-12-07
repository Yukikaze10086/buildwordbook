// r41：布局 v2 的组工具 + status（建组 → 注册表/目录/组库 → 列表/状态 → 绑定切库）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureWorkspaceV2 } from '../../src/workspace-layout-v2.mjs'
import { createContext, withSubject } from '../../src/core/context.mjs'
import { bootPlugin } from '../support/plugin.mjs'
import { closeAllStores } from '../../src/store/index.mjs'

export const suite = {
  name: 'r41/v2 组工具与状态（建组 · 注册表 · 每组件库 · 绑定切库）',
  layer: 'tools',
  kind: 'new',
  batch: 'R41',
  async run(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-v2-groups-'))
    try {
      const cwd = path.join(tmp, '会话工作区')
      const dataDir = path.join(tmp, '插件数据')
      fs.mkdirSync(cwd, { recursive: true })
      fs.mkdirSync(dataDir, { recursive: true })
      ensureWorkspaceV2({ cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })

      const plugin = await bootPlugin({ dataDir, config: { layout: 'v2' } })
      const at = { cwd, sessionId: 'session-v2-groups' }

      const created = await plugin.call('wb_groups', { action: 'create', name: '天使卷' }, at)
      t.eq(created.ok, true, '建组成功')
      t.eq(created.data.created.gid, '01', '新组 gid 01')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼仓库/天使卷/投递')), true, '建出 天使卷/投递')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼仓库/天使卷/分享链接')), true, '建出 天使卷/分享链接')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室/天使卷/设定')), true, '建出 天使卷/设定')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室/天使卷/设定.db')), true, '建出 天使卷/设定.db')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室/.wb/groups.json')), true, '注册表存在')

      const listed = await plugin.call('wb_groups', { action: 'list' }, at)
      t.eq(listed.ok, true, '列组成功')
      t.eq(listed.data.groups.length, 2, '列表含默认组 + 天使卷')
      t.eq(listed.data.groups.find((row) => row.gid === '01').entries, 0, '新组条目数 0')

      const status = await plugin.call('wb_status', {}, at)
      t.eq(status.ok, true, 'status 成功')
      t.eq(status.data.groups.length, 2, 'status 列出两组')
      t.eq(status.data.counts.all, 0, '全工作区条目 0')

      const subject = withSubject({ sessionId: 'session-v2-groups', dataDir, cwd })
      subject.bind('01')
      const ctx = createContext({
        cwd,
        config: { layout: 'v2', repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir, twoPhase: 'warn' },
        subject,
        mode: 'rw',
      })
      t.eq(ctx.groupId, '01', '绑定后 context 组 01')
      t.eq(ctx.paths.store.replace(/\\/g, '/').endsWith('/大肥鱼工作室/天使卷/设定.db'), true, '打开的是天使卷的库')
      t.eq(ctx.paths.docs.replace(/\\/g, '/').endsWith('/大肥鱼工作室/天使卷/设定'), true, '读写天使卷的设定目录')
    } finally {
      try {
        closeAllStores()
      } catch {
        /* ignore */
      }
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
    }
  },
}
