// R33：2026-12-05 用户裁决的三件事
//
//   ① 设置由**服务侧统一保存**（不再 localStorage），保存时联动 features.json，
//      否则 agent 读到陈旧开关、"面板明明开着却说没开"；
//   ② 任务书**按组落盘**（任务书-<gid>-<组目录>.md），多组任务书互不覆盖，并印上生效能力 + 清单指纹；
//   ③ 链接与文件**同组**：url 条目带 gid，导入到新组时从旧组摘掉。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

export const suite = {
  name: 'r33/设置服务侧统一 · 任务书按组落盘 · 链接与文件同组',
  layer: 'panel',
  kind: 'new',
  batch: 'R33',
  async run(t) {
    const ws = await makeWorkspace({ name: 'settings-taskbook' })
    try {
      const pipeline = await load('src/panel/pipeline.mjs')
      const groups = await load('src/core/groups.mjs')
      const { handlePanelRequest } = await load('src/server/index.mjs')
      const b64 = (text) => Buffer.from(text, 'utf8').toString('base64')
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
      // dataDir 用一个临时目录，验证镜像也写出来
      const dataDir = path.join(ws.cwd, '.plugin-data')
      const config = { ...ws.config, dataDir, packageDir: ROOT, version: '2.1.0', title: '世界观设定书' }
      const post = (body) => handlePanelRequest({ method: 'POST', body: { ...body, cwd: ws.cwd, sessionId: ws.sessionId }, config })

      /* ① 设置：服务侧保存 + 联动 features.json + 数据目录镜像 */
      const saved = await post({ action: 'settings', patch: { mindmap: true, graph: true, strictValidate: true, evolution: true } })
      t.eq(saved.body?.ok, true, '设置保存成功')
      const settingsFile = path.join(logs, 'settings.json')
      t.eq(fs.existsSync(settingsFile), true, 'settings.json 写进工作区（服务侧主存）')
      const features = JSON.parse(fs.readFileSync(path.join(logs, 'features.json'), 'utf8'))
      t.eq(features.mindmap, true, 'features.mindmap 跟着开')
      t.eq(features.graph, true, 'features.graph 跟着开')
      t.eq(features.validate, true, 'strictValidate → features.validate 跟着开')
      t.eq(features.evolution, true, 'features.evolution 跟着开')
      t.eq(fs.existsSync(path.join(dataDir, 'panel-settings.json')), true, '数据目录留了镜像（agent 读的那份不再陈旧）')
      const reread = await post({ action: 'settings' })
      t.eq(reread.body?.result?.settings?.mindmap ?? reread.body?.mindmap, true, '再次读取拿到的是服务侧那份')

      /* ② 链接与文件同组：导入到 01 → 扫描 gid=01 → 再导入到 02 → 从 01 摘掉 */
      const g1 = groups.createGroup({ db: ws.context.db, name: '第二组' })
      const g2 = groups.createGroup({ db: ws.context.db, name: '第三组' })
      const url = 'https://example.com/share/abc123'
      await pipeline.importSources(ws.context, { links: [{ url, name: '示例链接', group: '第二组' }] })
      const scan1 = pipeline.scanSources(ws.context, {})
      const urlEntry1 = (scan1.inventory.entries ?? []).find((entry) => entry.kind === 'url' && entry.url === url)
      t.eq(urlEntry1?.gid, g1.gid, '链接扫描归属 = 它被导入的组（01）')

      await pipeline.importSources(ws.context, { links: [{ url, name: '示例链接', group: '第三组' }] })
      const map = JSON.parse(fs.readFileSync(path.join(logs, '来源分组.json'), 'utf8'))
      t.eq((map.groups?.[g1.gid]?.urls ?? []).includes(url), false, '导入到新组后，旧组不再持有这条链接')
      t.eq((map.groups?.[g2.gid]?.urls ?? []).includes(url), true, '新组持有这条链接')
      const scan2 = pipeline.scanSources(ws.context, {})
      const urlEntry2 = (scan2.inventory.entries ?? []).find((entry) => entry.kind === 'url' && entry.url === url)
      t.eq(urlEntry2?.gid, g2.gid, '重新扫描后链接归属已跟着到 02')

      /* ③ 任务书按组落盘 + 印生效能力/清单指纹 */
      fs.mkdirSync(path.join(ws.cwd, '大肥鱼仓库', '投递', '第三组'), { recursive: true })
      fs.writeFileSync(path.join(ws.cwd, '大肥鱼仓库', '投递', '第三组', '稿子.txt'), '霜城的设定：北方有霜城，城主姓白。\n', 'utf8')
      fs.mkdirSync(path.join(ws.cwd, '大肥鱼仓库', '投递', '第二组'), { recursive: true })
      fs.writeFileSync(path.join(ws.cwd, '大肥鱼仓库', '投递', '第二组', '北境.txt'), '北境有长夜，长夜里有狼。\n', 'utf8')
      const scan3 = pipeline.scanSources(ws.context, {})
      const fileEntries = (scan3.inventory.entries ?? []).filter((entry) => entry.kind === 'file')
      t.eq(fileEntries.length, 2, '两份文件各归一个组')
      pipeline.confirmSelection(ws.context, { selected: fileEntries.map((entry) => entry.id) })

      const task = pipeline.buildTask(ws.context, { mode: 'full', group: g2.gid })
      t.eq(task.ok, true, '按第三组生成任务书成功')
      t.ok(task.taskPath.includes(`任务书-${g2.gid}-`), `任务书名带组前缀（${task.taskPath}）`)
      const taskAbs = path.join(ws.cwd, task.taskPath)
      t.eq(fs.existsSync(taskAbs), true, '任务书文件真的在盘上')
      const body = fs.readFileSync(taskAbs, 'utf8')
      t.includes(body, '生效能力：', '任务书印出生效能力')
      t.includes(body, '清单指纹：', '任务书印出清单指纹')
      t.includes(body, 'mindmap=开', '生效能力反映刚保存的设置（不再说"全关"）')

      // 另一个组再生成一次，前一份不能被覆盖
      const before = fs.readFileSync(taskAbs, 'utf8')
      const taskOther = pipeline.buildTask(ws.context, { mode: 'full', group: g1.gid })
      t.ok(taskOther.taskPath !== task.taskPath, '两个组的任务书是不同文件')
      t.eq(fs.readFileSync(taskAbs, 'utf8'), before, '给别的组生成任务书不会覆盖这一组那份')
    } finally {
      ws.cleanup()
    }
  },
}
