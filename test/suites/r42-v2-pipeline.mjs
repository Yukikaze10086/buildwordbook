// r42：v2 面板流水线（扫描 → 确认 → 任务书 → 写条目 → 导出），全部落在 未分组/工作区。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureWorkspaceV2 } from '../../src/workspace-layout-v2.mjs'
import { contextForExec } from '../../src/core/context.mjs'
import { scanSources, pipelineStatus, confirmSelection, buildTask } from '../../src/panel/pipeline.mjs'
import { commitEntry } from '../../src/core/write.mjs'
import { exportWorldbook } from '../../src/core/export.mjs'
import { docText } from '../support/workspace.mjs'
import { closeAllStores } from '../../src/store/index.mjs'

export const suite = {
  name: 'r42/v2 面板流水线（扫描/确认/任务书/写/导出 · 未分组/工作区）',
  layer: 'panel',
  kind: 'new',
  batch: 'R42',
  async run(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-v2-pipeline-'))
    try {
      const cwd = path.join(tmp, '会话工作区')
      const dataDir = path.join(tmp, '插件数据')
      fs.mkdirSync(cwd, { recursive: true })
      fs.mkdirSync(dataDir, { recursive: true })
      ensureWorkspaceV2({ cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })

      const inbox = path.join(cwd, '大肥鱼仓库', '未分组', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      fs.writeFileSync(path.join(inbox, '示例稿.txt'), '第一行\n第二行\n第三行\n第四行\n第五行\n', 'utf8')
      const wb = path.join(cwd, '大肥鱼工作室', '.wb')
      fs.mkdirSync(wb, { recursive: true })
      fs.writeFileSync(
        path.join(wb, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: true, evolution: true, validate: true }),
        'utf8',
      )

      const context = contextForExec(
        { agent: { session: { header: { id: 'session-v2-pipeline', cwd } } } },
        { dataDir, cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书', layout: 'v2', twoPhase: 'warn' },
        { mode: 'rw' },
      )
      t.eq(context.layout, 'v2', 'context 走 v2')

      scanSources(context, {})
      const status1 = pipelineStatus(context)
      const entries = status1.inventory?.entries ?? []
      t.eq(entries.length >= 1, true, `扫描到来源 ${entries.length} 份`)
      const work = path.join(cwd, '大肥鱼工作室', '未分组', '工作区')
      t.eq(fs.existsSync(path.join(work, '清单.json')), true, '清单.json 落在 未分组/工作区')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室', '创作台', '工作日志', '清单.json')), false, '不再写旧 创作台/工作日志')

      const selected = entries.filter((entry) => entry.selectable !== false).map((entry) => entry.id)
      confirmSelection(context, { selected, roles: {} })
      const status2 = pipelineStatus(context)
      t.eq(status2.hasManifest, true, '确认后产出 来源清单.json')
      t.eq(fs.existsSync(path.join(work, '来源清单.json')), true, '来源清单落在 未分组/工作区')

      buildTask(context, { mode: 'full' })
      t.eq(fs.existsSync(path.join(work, '任务书.md')), true, '任务书写在 未分组/工作区/任务书.md')

      const written = commitEntry(context, {
        action: 'create',
        target: { category: 'species', name: '示例族' },
        markdown: docText({ title: '示例族', sources: ['大肥鱼仓库/未分组/投递/示例稿.txt#1-5'] }),
        reason: 'r42 夹具',
      })
      t.eq(written.ok !== false, true, '写条目成功')
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室', '未分组', '设定')), true, '设定目录在 未分组')

      const exported = exportWorldbook(context, { format: 'json', outDir: '大肥鱼工作室/未分组/成品' })
      t.eq(String(exported.path ?? '').endsWith('世界书.json'), true, `导出路径：${exported.path}`)
      t.eq(fs.existsSync(path.join(cwd, '大肥鱼工作室', '未分组', '成品', '世界书.json')), true, '成品在 未分组/成品')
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
