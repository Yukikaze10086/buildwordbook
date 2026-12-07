// r43：v2 多组流水线（绑定 01 后 扫描/确认/任务书/写/导出 全落 天使卷，不串未分组）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureWorkspaceV2 } from '../../src/workspace-layout-v2.mjs'
import { createContext, withSubject } from '../../src/core/context.mjs'
import { bootPlugin } from '../support/plugin.mjs'
import { scanSources, pipelineStatus, confirmSelection, buildTask } from '../../src/panel/pipeline.mjs'
import { commitEntry } from '../../src/core/write.mjs'
import { exportWorldbook } from '../../src/core/export.mjs'
import { docText } from '../support/workspace.mjs'
import { closeAllStores } from '../../src/store/index.mjs'

export const suite = {
  name: 'r43/v2 多组流水线（天使卷独立库/目录/成品，不串未分组）',
  layer: 'panel',
  kind: 'new',
  batch: 'R43',
  async run(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-v2-multigroup-'))
    try {
      const cwd = path.join(tmp, '会话工作区')
      const dataDir = path.join(tmp, '插件数据')
      fs.mkdirSync(cwd, { recursive: true })
      fs.mkdirSync(dataDir, { recursive: true })
      ensureWorkspaceV2({ cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })

      const plugin = await bootPlugin({ dataDir, config: { layout: 'v2' } })
      const at = { cwd, sessionId: 'session-v2-multi' }
      const made = await plugin.call('wb_groups', { action: 'create', name: '天使卷' }, at)
      t.eq(made.data.created.gid, '01', '建出天使卷 01')

      const inbox = path.join(cwd, '大肥鱼仓库', '天使卷', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      fs.writeFileSync(path.join(inbox, '天使稿.txt'), '一\n二\n三\n四\n五\n', 'utf8')
      const wb = path.join(cwd, '大肥鱼工作室', '.wb')
      fs.mkdirSync(wb, { recursive: true })
      fs.writeFileSync(
        path.join(wb, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: true, evolution: true, validate: true }),
        'utf8',
      )

      const subject = withSubject({ sessionId: 'session-v2-multi', dataDir, cwd })
      subject.bind('01')
      const context = createContext({
        cwd,
        config: { layout: 'v2', repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir, twoPhase: 'warn' },
        subject,
        mode: 'rw',
      })
      t.eq(context.groupId, '01', '当前组 01')
      t.eq(context.paths.docs.replace(/\\/g, '/').endsWith('/大肥鱼工作室/天使卷/设定'), true, '设定目录 天使卷/设定')

      scanSources(context, {})
      const status1 = pipelineStatus(context)
      const entries = status1.inventory?.entries ?? []
      t.eq(entries.length >= 1, true, `扫描到天使卷来源 ${entries.length} 份`)
      const work = path.join(cwd, '大肥鱼工作室', '天使卷', '工作区')
      t.eq(fs.existsSync(path.join(work, '清单.json')), true, '清单落在 天使卷/工作区')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室', '未分组', '工作区', '清单.json')), false, '未分组没有被写')

      const selected = entries.filter((entry) => entry.selectable !== false).map((entry) => entry.id)
      confirmSelection(context, { selected, roles: {} })
      t.eq(pipelineStatus(context).hasManifest, true, '天使卷来源清单已确认')
      t.eq(fs.existsSync(path.join(work, '来源清单.json')), true, '来源清单在 天使卷/工作区')

      buildTask(context, { mode: 'full' })
      t.eq(fs.existsSync(path.join(work, '任务书.md')), true, '任务书在 天使卷/工作区')

      const written = commitEntry(context, {
        action: 'create',
        target: { category: 'species', name: '天使族' },
        markdown: docText({ title: '天使族', sources: ['大肥鱼仓库/天使卷/投递/天使稿.txt#1-5'] }),
        reason: 'r43 夹具',
      })
      t.eq(written.ok !== false, true, '写天使卷条目成功')
      t.eq(fs.readdirSync(path.join(cwd, '大肥鱼工作室', '天使卷', '设定')).length, 1, '天使卷/设定 有 1 篇')
      t.eq(fs.readdirSync(path.join(cwd, '大肥鱼工作室', '未分组', '设定')).length, 0, '未分组/设定 仍为空')

      const exported = exportWorldbook(context, { format: 'json', outDir: '大肥鱼工作室/天使卷/成品' })
      t.eq(String(exported.path ?? '').endsWith('世界书.json'), true, `导出：${exported.path}`)
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室', '天使卷', '成品', '世界书.json')), true, '成品在 天使卷/成品')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室', '未分组', '成品', '世界书.json')), false, '未分组没有成品')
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
