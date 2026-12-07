// R32：分组链路（2026-12-04 用户实测报障）
//
// 三个问题一次钉住：
//   ① 智能导入不校验重复 → 同一批文件反复拖，默认组/第二组堆满副本；
//   ② 扫描不认目录归属 → 第二组导进去的文件被记成组 00，提交确认的分组进不了执行区；
//   ③ 选别的组生成任务书 → 「本会话绑定的是组 00，不能访问组 01」（GROUP_FORBIDDEN）。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

export const suite = {
  name: 'r32/分组：导入去重 · 来源归属 · 换组出任务书',
  layer: 'panel',
  kind: 'new',
  batch: 'R32',
  async run(t) {
    const ws = await makeWorkspace({ name: 'group-target' })
    try {
      const pipeline = await load('src/panel/pipeline.mjs')
      const groups = await load('src/core/groups.mjs')
      const { handlePanelRequest } = await load('src/server/index.mjs')
      const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')

      // 建第二组（gid 01）
      const second = groups.createGroup({ db: ws.context.db, name: '第二组' })
      t.eq(second.gid !== '00', true, `建出第二组（gid ${second.gid}）`)

      /* ① 同内容导入两次：第二次必须被去重，而不是变成「甲-2.txt」 */
      const content = '霜城的设定：北方有霜城，城主姓白。'.repeat(20)
      const first = await pipeline.importSources(ws.context, {
        groups: [{ name: '第二组', files: [{ name: '甲.txt', data: b64(content) }] }],
      })
      const again = await pipeline.importSources(ws.context, {
        groups: [{ name: '第二组', files: [{ name: '甲-副本.txt', data: b64(content) }] }],
      })
      t.eq(first.counts.files, 1, '首次导入 1 个文件')
      t.eq(again.counts.files, 0, '同组同内容再导入 0 个（被去重）')
      t.eq(again.counts.duplicateFiles, 1, '回执带 duplicateFiles=1')
      t.includes(again.skipped?.[0]?.reason ?? '', '本组里已有', '跳过原因写清"本组里已有内容相同的文件"')

      /**
       * 2026-12-05 用户实测：建了三个组分别导入，第二/三组只进链接、文件全归默认组。
       * 根因是 v1 去重做成了**全局**的 —— 同一份语料放进另一个组也被当成重复挡掉。
       * 正确边界：同一组内挡重复；**跨组允许**（两批任务用同一份底稿是合法用法）。
       */
      const third = groups.createGroup({ db: ws.context.db, name: '第三组' })
      const cross = await pipeline.importSources(ws.context, {
        groups: [{ name: '第三组', files: [{ name: '甲.txt', data: b64(content) }] }],
      })
      t.eq(cross.counts.files, 1, '同一份内容导入另一个组：允许（不是重复）')
      t.eq(cross.imported?.[0]?.gid, third.gid, '落在第三组的 gid 上')

      /* ② 扫描按「投递/<组目录>」归属，而不是一律归到会话绑定组 00 */
      const scan = pipeline.scanSources(ws.context, {})
      const fileEntries = (scan.inventory.entries ?? []).filter((entry) => entry.kind === 'file')
      const secondEntry = fileEntries.find((entry) => entry.gid === second.gid)
      t.ok(Boolean(secondEntry), '扫描结果里有第二组的那条来源')
      t.eq(secondEntry?.gid, second.gid, '扫描把第二组目录下的文件归到 01')
      t.eq(fileEntries.length, 2, '两个组各一条来源（没有重复副本）')

      /* ③ 提交确认：来源清单记的是文件所属组 */
      pipeline.confirmSelection(ws.context, { selected: [secondEntry.id] })
      const manifest = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq(manifest.sources[0].group, second.gid, '来源清单记的是 01，不是会话绑定的 00')

      /* ④ 按第二组出任务书：buildTask 自己换绑，不再抛 GROUP_FORBIDDEN */
      const task = pipeline.buildTask(ws.context, { mode: 'full', group: second.gid })
      t.eq(task.ok, true, 'buildTask 按 01 出任务书成功')
      t.eq(task.group.gid, second.gid, '任务书目标组 = 01')
      t.eq(ws.subject.boundGid, second.gid, '会话已换绑到 01（后续动作才进得去）')

      /* ⑤ 面板动作层：task 带 group 不能再被 buildContext 拒掉 */
      const config = { ...ws.config, packageDir: ROOT, version: '2.1.0', title: '世界观设定书' }
      const panelTask = await handlePanelRequest({
        method: 'POST',
        body: { action: 'task', mode: 'full', group: second.gid, cwd: ws.cwd, sessionId: ws.sessionId },
        config,
      })
      t.eq(panelTask.body?.ok, true, '面板 task{group:01} 返回 ok（不再 GROUP_FORBIDDEN）')
      t.eq(panelTask.body?.code ?? null, null, '回执里没有 GROUP_FORBIDDEN')
    } finally {
      ws.cleanup()
    }
  },
}
