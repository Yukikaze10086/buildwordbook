// r40：布局 v2 运行时接线（ensureWorkspaceV2 + createContext + 每组件库）。
// 只验一条链：新工作区 → 注册表 → context → 默认组库/路径。不跑工具面（下一批）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ensureWorkspaceV2 } from '../../src/workspace-layout-v2.mjs'
import { createContext, withSubject } from '../../src/core/context.mjs'
import { closeAllStores } from '../../src/store/index.mjs'

export const suite = {
  name: 'r40/布局 v2 运行时（默认组未分组 · 每组件库 · context 接线）',
  layer: 'core',
  kind: 'new',
  batch: 'R40',
  async run(t) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-v2-runtime-'))
    try {
      const cwd = path.join(tmp, '会话工作区')
      const dataDir = path.join(tmp, '插件数据')
      fs.mkdirSync(cwd, { recursive: true })
      fs.mkdirSync(dataDir, { recursive: true })
      const ws = ensureWorkspaceV2({ cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })
      t.eq(fs.existsSync(path.join(ws.studio, '.wb', 'layout.json')), true, 'layout.json 已写')
      t.eq(fs.existsSync(path.join(ws.studio, '.wb', 'groups.json')), true, 'groups.json 已写')

      const subject = withSubject({ sessionId: 'session-v2', dataDir, cwd })
      subject.bind('00')
      const context = createContext({
        cwd,
        config: { layout: 'v2', repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir, twoPhase: 'warn' },
        subject,
        mode: 'rw',
      })
      t.eq(context.layout, 'v2', 'context 走 v2')
      t.eq(context.groupId, '00', '默认组 gid 00')
      t.eq(context.group.dir, '未分组', '默认组目录 未分组')
      t.eq(context.paths.docs.replace(/\\/g, '/').endsWith('/大肥鱼工作室/未分组/设定'), true, '设定路径 未分组/设定')
      t.eq(context.paths.store.replace(/\\/g, '/').endsWith('/大肥鱼工作室/未分组/设定.db'), true, '库路径 未分组/设定.db')
      t.eq(context.paths.results.replace(/\\/g, '/').endsWith('/大肥鱼工作室/未分组/成品'), true, '成品路径 未分组/成品')
      t.eq(context.paths.task.replace(/\\/g, '/').endsWith('/未分组/工作区/任务书.md'), true, '任务书 工作区')
      t.eq(context.paths.trash.replace(/\\/g, '/').endsWith('/未分组/工作区/回收站'), true, '回收站 工作区')
      t.eq(context.paths.features.replace(/\\/g, '/').endsWith('/大肥鱼工作室/.wb/features.json'), true, 'features 在 .wb')
      t.eq(fs.existsSync(context.paths.store), true, '默认组库已建')
      t.eq(context.db !== null, true, '默认组库已打开')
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
