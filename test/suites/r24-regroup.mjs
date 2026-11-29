// 待确认清单里的重组（2026-11-29）：组全选 / 清单内建组 / 拖动条目改归类。
//
// 覆盖：
//   ① 清单内建组：`regroup{createGroup}` 真建出组，且**空组也出现在清单里**（否则没有拖拽落点）；
//   ② 拖动 = `regroup{moves}`：条目的 gid 改掉，组的条目数跟着变；
//   ③ 建组不会碰仓库里的文件（只改工作日志里的三份账）；
//   ④ 确认之后 `来源清单.json` 的 group 与 `来源分组.json` 都跟上；
//   ⑤ 面板动作名 `regroup` 真的接在流水线上（不是只写了函数没人调）；
//   ⑥ 客户端里三件套还在（组全选 / 新建组输入框 / 拖拽事件），防止以后被顺手删掉。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

export const suite = {
  name: 'r24/待确认清单重组（组全选 · 清单内建组 · 拖动归类）',
  layer: 'panel',
  kind: 'new',
  batch: 'R24',
  async run(t) {
    const ws = await makeWorkspace({ name: 'regroup' })
    try {
      const inbox = path.join(ws.cwd, '大肥鱼仓库', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      fs.writeFileSync(path.join(inbox, '甲.txt'), '甲的开场白。\n', 'utf8')
      fs.writeFileSync(path.join(inbox, '乙.txt'), '乙的开场白。\n', 'utf8')
      const logs = path.join(ws.cwd, '大肥鱼工作室', '工作区', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, export: true }),
        'utf8',
      )

      const { contextForExec } = await load('src/core/context.mjs')
      const pipeline = await load('src/panel/pipeline.mjs')
      const ctx = contextForExec(
        { agent: { session: { header: { id: ws.sessionId, cwd: ws.cwd } } } },
        { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书' },
        { mode: 'rw' },
      )

      pipeline.scanSources(ctx, {})
      const scanned = pipeline.pipelineStatus(ctx).inventory
      const entries = (scanned?.entries ?? []).filter((e) => e.selectable !== false)
      t.ok(entries.length >= 2, `扫描出可勾选来源（${entries.length}）`)

      // ① 清单内建组：空组也要在清单里（拖拽落点）
      const created = pipeline.regroupSources(ctx, { createGroup: '第二卷' })
      const gid = created.created?.[0]?.gid
      t.ok(Boolean(gid), '应建出新组并回 gid')
      t.eq(created.created[0].name, '第二卷', '组名原样落库')
      t.ok(
        (created.inventory.groups ?? []).some((s) => s.gid === gid && (s.entries ?? []).length === 0),
        '新建的空组必须出现在待确认清单里，否则没有拖拽落点',
      )

      // ③ 建组不碰仓库文件
      t.eq(fs.existsSync(path.join(inbox, '甲.txt')), true, '建组不应动仓库里的文件')

      // ② 拖动 = 改 gid
      const target = entries[0]
      const moved = pipeline.regroupSources(ctx, { moves: [{ id: target.id, gid }] })
      t.eq(moved.moved, 1, '拖一条应只算 1 条改动')
      const section = (moved.inventory.groups ?? []).find((s) => s.gid === gid)
      t.eq(section?.entries?.length, 1, '新组里应有这 1 条')
      t.eq(section?.entries?.[0]?.gid, gid, '条目自己的 gid 也要改')
      const oldSection = (moved.inventory.groups ?? []).find((s) => s.gid === target.gid)
      t.eq(oldSection?.entries?.some((e) => e.id === target.id), false, '原组里不该还留着它')

      // 重复拖同一条到同一组 = 0 改动
      const again = pipeline.regroupSources(ctx, { moves: [{ id: target.id, gid }] })
      t.eq(again.moved, 0, '拖到同一个组不该记成改动')

      // ④ 确认之后两本账都跟上
      pipeline.confirmSelection(ctx, { selected: entries.map((e) => e.id), roles: {} })
      const manifest = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      const row = manifest.sources.find((s) => s.path.endsWith('甲.txt') || s.path.endsWith('乙.txt'))
      t.eq(row.group, gid, '来源清单里的 group 应跟着重组走')
      const groupMap = JSON.parse(fs.readFileSync(path.join(logs, '来源分组.json'), 'utf8'))
      t.ok(
        (groupMap.groups?.[gid]?.files ?? []).some((f) => f.endsWith(path.basename(target.relPath ?? target.path ?? ''))),
        '来源分组.json 里应能查到这条文件归到新组',
      )

      // ⑤ 面板动作真的接上了（既有别名表，也有人真的调得通）
      const { PIPELINE_ALIASES } = await load('src/server/panel-legacy.mjs')
      t.eq(PIPELINE_ALIASES.regroup, 'regroup', '面板动作表应登记 regroup')
      const { handlePanelRequest } = await load('src/server/index.mjs')
      const panelConfig = { ...ws.config, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir }
      const panelRes = await handlePanelRequest({
        method: 'POST',
        body: { action: 'regroup', cwd: ws.cwd, sessionId: ws.sessionId, createGroup: '第三卷' },
        config: panelConfig,
      })
      t.eq(panelRes.body?.ok, true, '面板 regroup 动作可用')
      const made = panelRes.body?.result?.created?.[0] ?? panelRes.body?.data?.created?.[0]
      t.eq(made?.name, '第三卷', '面板动作应回新建的组')

      // ⑥ 客户端三件套
      const clientSrc = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
      t.includes(clientSrc, '全选本组', '客户端应有组全选控件')
      t.includes(clientSrc, '＋ 新建组', '客户端应有清单内新建组按钮')
      t.includes(clientSrc, 'text/wb-entry', '客户端拖拽应带自定义 MIME')
      t.includes(clientSrc, "send('regroup'", '客户端应调用 regroup 动作')

      /**
       * ⑦ 版本错位自解释（2026-11-29 实机踩到）：
       * 面板读盘即新、插件服务端是宿主启动时加载的旧模块 → 新动作在旧服务端上必然"未知"。
       * 两边都要把"重启"写进提示，否则用户只会看到一句无从下手的「未知的面板动作」。
       */
      const { handlePanelRequest: panelCall } = await load('src/server/index.mjs')
      const unknown = await panelCall({
        method: 'POST',
        body: { action: 'no-such-action-xyz', cwd: ws.cwd, sessionId: ws.sessionId },
        config: panelConfig,
      })
      t.eq(unknown.body?.ok, false, '未知动作应被拒')
      t.match(String(unknown.body?.hint ?? ''), /重启|重载/, '未知动作的提示里要写清"重启/重载插件"')
      t.includes(clientSrc, 'explainStaleAction', '客户端要把这类错误翻译成"需要重启"')
      t.match(clientSrc, /重启 DSH（或重载插件）/, '客户端提示里要出现重启二字')
    } finally {
      ws.cleanup()
    }
  },
}
