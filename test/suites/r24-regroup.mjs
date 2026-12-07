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
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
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
      // P1 客户端契约：取消勾选一条「原本就勾着的」= 撤销，必须真的发出去
      t.includes(clientSrc, 'const revoke = invEntries', '客户端提交确认要算 revoke 列表')
      t.includes(clientSrc, 'e.checked === true && checked[e.id] !== true', 'revoke 只认"原本勾着、现在取消"的行')
      t.includes(clientSrc, "run('confirm', { selected: ids, revoke, roles })", 'confirm 请求要带 revoke')
      t.includes(clientSrc, '取消勾选 = 撤销', '清单头上要把"取消勾选 = 撤销"讲明白')

      /**
       * ⑧ P1 并集语义（2026-12-02 实机事故复刻）
       *
       * 事故链：增量运行时用户只勾「本次新增」→ 旧实现把 39 条历史来源整条抹掉 →
       * `来源清单.json` 只剩 3 条 → 168 处 V9 → 导出被拒。这条断言就是那个现场。
       */
      fs.writeFileSync(path.join(inbox, '丙.txt'), '丙的开场白。\n', 'utf8')
      fs.writeFileSync(path.join(ws.cwd, '大肥鱼仓库', '链接清单.txt'), 'https://example.com/share/abc\n', 'utf8')
      pipeline.scanSources(ctx, {})
      const inv2 = pipeline.pipelineStatus(ctx).inventory
      const before = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.ok(before.sources.length >= 2, `并集前清单已有 ${before.sources.length} 条`)

      const freshRows = (inv2.entries ?? []).filter(
        (e) => e.selectable !== false && (String(e.relPath ?? '').endsWith('丙.txt') || e.id === 'url:https://example.com/share/abc'),
      )
      t.eq(freshRows.length, 2, '扫描应发现 1 个新文件 + 1 个新链接')

      const afterUnion = pipeline.confirmSelection(ctx, { selected: freshRows.map((e) => e.id), roles: {} })
      const manifest2 = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq(manifest2.sources.length, before.sources.length + 2, '只勾新增 → 清单应变成并集（旧条目 + 本次 2 条）')
      t.ok(
        manifest2.sources.some((s) => String(s.path).endsWith('甲.txt')),
        '历史来源「甲」必须还在 —— 它被抹掉就是 168 处 V9 的根因',
      )
      t.eq(afterUnion.added, 2, '回执应报本次新增 2 条')
      t.eq(afterUnion.total, manifest2.sources.length, '回执 total 与清单条数一致')
      t.ok(
        manifest2.sources.some((s) => s.kind === 'url') && manifest2.sources.some((s) => s.kind === 'file'),
        '文件与链接并存时身份键不能互相顶掉',
      )
      // §7.2：share 角色不是合法 role → 兜底成 user-material，但必须"说出口"
      t.ok((afterUnion.coercedRoles ?? []).length >= 1, '角色兜底应被回执报出来（share → user-material）')

      // ⑨ W-09 反转：确认后写回"已确认集合"，下次扫描历史项仍是勾着的
      const checkedFile = JSON.parse(fs.readFileSync(path.join(logs, '清单勾选.json'), 'utf8'))
      t.ok(Object.keys(checkedFile).length >= 3, `确认后勾选快照应有已确认项（实际 ${Object.keys(checkedFile).length}）`)
      pipeline.scanSources(ctx, {})
      const rescanned = pipeline.pipelineStatus(ctx).inventory
      const jiaAfterScan = (rescanned.entries ?? []).find((e) => String(e.relPath ?? '').endsWith('甲.txt'))
      t.eq(jiaAfterScan?.checked, true, '再扫描时历史项应仍是勾着的（旧行为：全 false，用户于是只勾新增）')

      /**
       * ⑨-b 判层闭环（这才是 168 处 V9 的直接开关）：
       * 并集之后，`roleResolverFor()` 仍必须把历史来源判成 user 层 ——
       * 只要这里返回 unknown，`wb_export_book` 就会整本拒收。
       */
      const { roleResolverFor } = await load('src/core/sources.mjs')
      const resolver = roleResolverFor(ctx)
      const jiaLayer = resolver.resolve(jiaAfterScan?.path ?? '大肥鱼仓库/投递/甲.txt')
      t.eq(jiaLayer.matched, true, '并集之后历史来源仍要「匹配到」')
      t.eq(jiaLayer.layer, 'user', '并集之后历史来源仍须判出 user 层（V9 的直接开关）')

      // ⑩ 来源分组.json 也不能被"本次"覆盖
      const gm2 = JSON.parse(fs.readFileSync(path.join(logs, '来源分组.json'), 'utf8'))
      const allFiles = Object.values(gm2.groups ?? {}).flatMap((g) => Array.isArray(g.files) ? g.files : [])
      t.ok(
        allFiles.some((f) => String(f).endsWith('甲.txt')) && allFiles.some((f) => String(f).endsWith('丙.txt')),
        '来源分组.json 应同时保留历史与新增文件',
      )

      // ⑪ 显式撤销：取消勾选 ≠ 空操作
      const bing = (rescanned.entries ?? []).find((e) => String(e.relPath ?? '').endsWith('丙.txt'))
      t.ok(Boolean(bing?.id), '清单里应能找到丙的 id')
      const afterRevoke = pipeline.confirmSelection(ctx, { selected: [], revoke: [bing.id] })
      const manifest3 = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq(manifest3.sources.some((s) => String(s.path).endsWith('丙.txt')), false, 'revoke 应真的撤掉丙')
      t.eq(afterRevoke.removed, 1, '回执应报撤销 1 条')
      t.ok(manifest3.sources.some((s) => String(s.path).endsWith('甲.txt')), '撤销不该动到别的来源')

      // ⑫ replace:true 才是整体替换（"我确实要清空历史"）
      // 2026-12-05：replace 会丢掉"正被条目引用"的来源时默认拒绝，要显式 force:true（见 r34）
      const afterReplace = pipeline.confirmSelection(ctx, { selected: freshRows.map((e) => e.id), replace: true, force: true })
      const manifest4 = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq(manifest4.sources.length, 2, 'replace:true 只留本次勾选（文件 + 链接）')
      t.eq(afterReplace.total, 2, 'replace 回执 total 应为本次条数')

      // ⑬ 重复确认幂等：并集之后再来一次，条数不变、台账 times 不被推高
      const beforeTimes = JSON.parse(fs.readFileSync(path.join(logs, '引用历史.json'), 'utf8')).entries
      const jiaKey = beforeTimes.find((e) => String(e.path ?? '').endsWith('甲.txt'))?.key
      const jiaTimesBefore = jiaKey ? beforeTimes.find((e) => e.key === jiaKey)?.times : null
      pipeline.confirmSelection(ctx, { selected: freshRows.map((e) => e.id) })
      const manifest5 = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq(manifest5.sources.length, 2, '重复确认应幂等（条数不变）')
      if (jiaKey) {
        const jiaTimesAfter = JSON.parse(fs.readFileSync(path.join(logs, '引用历史.json'), 'utf8')).entries.find((e) => e.key === jiaKey)?.times
        t.eq(jiaTimesAfter, jiaTimesBefore, '重复确认不该把历史来源的 times 推高')
      }

      /**
       * ⑭ 自动组名（2026-12-02）：不填名字 = `第 N 组`，跳过已占用的。
       * 智能导入的「一键创建」就靠它 —— 面板不再自己拼默认名。
       */
      const { createGroup, nextGroupName } = await load('src/core/groups.mjs')
      const auto1 = createGroup({ db: ctx.db, name: '' })
      t.eq(auto1.name, '第 1 组', '不填组名 → 自动命名「第 1 组」')
      const auto2 = createGroup({ db: ctx.db, name: '   ' })
      t.eq(auto2.name, '第 2 组', '只有空白也走自动命名，且自增到「第 2 组」')
      t.eq(createGroup({ db: ctx.db, name: '第一卷' }).name, '第一卷', '给了名字就用名字（自动命名不抢）')
      t.eq(nextGroupName(ctx.db), '第 3 组', '自动名会跳过已占用的编号')

      /* 面板通道：create:true = 留空自动命名（智能导出的「一键创建」走这条） */
      const panelCfg = { ...ws.config, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir }
      const madeAuto = await handlePanelRequest({
        method: 'POST',
        body: { action: 'groups', cwd: ws.cwd, sessionId: ws.sessionId, create: true },
        config: panelCfg,
      })
      const madeGroup = madeAuto.body?.data?.created ?? madeAuto.body?.result?.created ?? null
      t.eq(madeAuto.body?.ok, true, '面板 groups{create:true} 可用：' + JSON.stringify(madeAuto.body ?? {}).slice(0, 260))
      t.eq(madeGroup?.name, '第 3 组', '面板留空建组 → 自动命名「第 3 组」（接着自增）')

      /* 客户端契约：组选择是自绘下拉 + 一键创建（不新建原生 select） */
      t.includes(clientSrc, '一键创建', '导入组块要有「一键创建」按钮')
      t.includes(clientSrc, "mode: 'create'", '导入组块要有 pick/create 两态')
      t.includes(clientSrc, '默认组（未分组）', '组选择里「默认组」排第一')
      t.includes(clientSrc, '选一个已有组', '组选择要说明"可以选已有组"')
      t.eq(/h\('select',/.test(clientSrc), false, '不新建原生 select（与面板其他下拉一致）')
    } finally {
      ws.cleanup()
    }
  },
}
