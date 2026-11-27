// 只读「查看工作区」（2026-11-27 用户需求）：面板能看别的工作区的成品/条目，
// 但**写入落点绝不受影响**。这套盯三件事：
//   ① GET 快照带 viewCwd → 读的是被查看的那个工作区；
//   ② 不带 viewCwd → 读会话自己的工作区；
//   ③ 写动作带 viewCwd → 仍然写会话工作区（服务端只对只读动作认它）。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText } from '../support/workspace.mjs'

export const suite = {
  name: 'r15/只读查看工作区（viewCwd 不影响写入落点）',
  layer: 'panel',
  kind: 'new',
  batch: 'R15',
  async run(t) {
    const primary = await makeWorkspace({ name: 'view-primary' })
    const other = await makeWorkspace({ name: 'view-other' })
    try {
      const { contextForExec } = await import('../../src/core/context.mjs')
      const { commitEntry } = await import('../../src/core/write.mjs')
      const { handlePanelRequest } = await import('../../src/server/index.mjs')

      // 主工作区写「主条目」，被查看的工作区写「被查看条目」
      const primaryCtx = contextForExec(
        { agent: { session: { header: { id: primary.sessionId, cwd: primary.cwd } } } },
        { dataDir: primary.dataDir, cwd: primary.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' },
        { mode: 'rw' },
      )
      commitEntry(primaryCtx, { action: 'create', target: { category: 'species', name: '主世界条目' }, markdown: docText({ title: '主世界条目', detail: '主工作区的设定。' }), reason: '建' })

      const otherCtx = contextForExec(
        { agent: { session: { header: { id: other.sessionId, cwd: other.cwd } } } },
        { dataDir: other.dataDir, cwd: other.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' },
        { mode: 'rw' },
      )
      commitEntry(otherCtx, { action: 'create', target: { category: 'world', name: '被查看条目' }, markdown: docText({ title: '被查看条目', detail: '另一个工作区的设定。' }), reason: '建' })

      const config = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: primary.dataDir, title: '世界观设定书' }
      const sessions = { async get() { return { header: { id: primary.sessionId, cwd: primary.cwd } } } }
      const namesOf = (body) => (body?.worldbook?.sections ?? []).flatMap((s) => (s.entries ?? []).map((e) => e.title))

      // ① 带 viewCwd：读的是别的工作区
      const viewed = await handlePanelRequest({ method: 'GET', body: { sessionId: primary.sessionId, viewCwd: other.cwd }, config, sessions })
      t.eq(viewed.body.workspaceSource, 'view-override', 'GET + viewCwd → 来源标记 view-override')
      t.includes(namesOf(viewed.body), '被查看条目', '读到的是被查看工作区的条目')
      t.eq(namesOf(viewed.body).includes('主世界条目'), false, '不会混进会话工作区的条目')
      t.eq(Array.isArray(viewed.body.viewCandidates), true, '回执带候选工作区列表（给下拉用）')

      // ② 不带 viewCwd：还是会话自己的工作区
      const normal = await handlePanelRequest({ method: 'GET', body: { sessionId: primary.sessionId }, config, sessions })
      t.eq(normal.body.workspaceSource, 'session', '不带 viewCwd → 跟会话走')
      t.includes(namesOf(normal.body), '主世界条目', '读到的是会话工作区的条目')

      // ③ 写入不受 viewCwd 影响：status 与真实写都落在会话工作区
      const status = await handlePanelRequest({ method: 'POST', body: { action: 'status', sessionId: primary.sessionId, viewCwd: other.cwd }, config, sessions })
      t.eq(status.body.workspace ?? status.body.data?.workspace, primary.cwd, 'POST status 忽略 viewCwd（写路径仍按会话）')

      const tool = await import('../../src/tools/impl.mjs')
      tool.invokeTool(primaryCtx, 'wb_write', {
        action: 'create',
        target: { category: 'artifact', name: '写入落点验证' },
        markdown: docText({ title: '写入落点验证', detail: '应当只落在会话工作区。' }),
        reason: '验证 viewCwd 不影响写入',
      })
      t.eq(fs.existsSync(path.join(primary.cwd, '大肥鱼工作室', '工作区', '设定条目')), true, '会话工作区有设定条目目录')
      const primaryFiles = fs.readdirSync(path.join(primary.cwd, '大肥鱼工作室', '工作区', '设定条目')).join('|')
      t.includes(primaryFiles, '写入落点验证', '新条目落在会话工作区')
      const otherFiles = fs.readdirSync(path.join(other.cwd, '大肥鱼工作室', '工作区', '设定条目')).join('|')
      t.eq(otherFiles.includes('写入落点验证'), false, '被查看的工作区没有被写入')
    } finally {
      primary.cleanup()
      other.cleanup()
    }
  },
}
