// r44：v2 面板路由（status/groups/scan/confirm/task）全部落 未分组/工作区。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureWorkspaceV2 } from '../../src/workspace-layout-v2.mjs'
import { bootPlugin } from '../support/plugin.mjs'
import { closeAllStores } from '../../src/store/index.mjs'

export const suite = {
  name: 'r44/v2 面板路由（建组 · 扫描 · 确认 · 任务书）',
  layer: 'panel',
  kind: 'new',
  batch: 'R44',
  async run(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-v2-panel-'))
    try {
      const cwd = path.join(tmp, '会话工作区')
      const dataDir = path.join(tmp, '插件数据')
      fs.mkdirSync(cwd, { recursive: true })
      fs.mkdirSync(dataDir, { recursive: true })
      ensureWorkspaceV2({ cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })
      const plugin = await bootPlugin({
        dataDir,
        withConnection: true,
        config: { layout: 'v2' },
        sessions: { async get(id) { return { header: { id, cwd } } } },
      })
      const route = plugin.panelRoutes[0]
      t.ok(Boolean(route), '面板路由已注册')
      if (!route) return
      const post = async (body) => {
        const response = await route.fetch({ method: 'POST', body: { sessionId: 'session-v2-panel', ...body }, headers: {} })
        const json = await response.json()
        return { status: response.status, body: json, data: json?.result ?? json }
      }

      const status1 = await post({ action: 'status' })
      t.eq(status1.body.ok, true, 'status 成功')
      t.eq(status1.data.groups?.length, 1, '初始只有未分组')
      t.eq(status1.data.groups?.[0]?.gid, '00', '默认组 00')

      const created = await post({ action: 'groups', create: '天使卷' })
      t.eq(created.body.ok, true, '面板建组成功')
      t.eq(created.data.created?.gid, '01', '建出 01')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼仓库/天使卷/投递')), true, '建出 天使卷/投递')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室/天使卷/设定')), true, '建出 天使卷/设定')

      const inbox = path.join(cwd, '大肥鱼仓库', '未分组', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      fs.writeFileSync(path.join(inbox, '稿.txt'), '一\n二\n三\n四\n五\n', 'utf8')

      const scan = await post({ action: 'scan' })
      t.eq(scan.body.ok, true, 'scan 成功')
      const entries = scan.data.inventory?.entries ?? []
      t.eq(entries.length >= 1, true, `扫到 ${entries.length} 份`)
      const work = path.join(cwd, '大肥鱼工作室', '未分组', '工作区')
      t.eq(fs.existsSync(path.join(work, '清单.json')), true, '清单在 未分组/工作区')

      const selected = entries.filter((entry) => entry.selectable !== false).map((entry) => entry.id)
      const confirm = await post({ action: 'confirm', selected })
      t.eq(confirm.body.ok, true, 'confirm 成功')
      t.eq(fs.existsSync(path.join(work, '来源清单.json')), true, '来源清单在 未分组/工作区')

      const task = await post({ action: 'task', mode: 'full' })
      t.eq(task.body.ok, true, 'task 成功')
      t.eq(fs.existsSync(path.join(work, '任务书.md')), true, '任务书在 未分组/工作区')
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
