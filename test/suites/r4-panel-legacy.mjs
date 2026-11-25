// R4-2：2.0 面板兼容层（`src/server/panel-legacy.mjs`）。
//
// 面板 UI 是 2.0 面板的逐字副本：它 POST 2.0 的 25 个动作名、并按 2.0 的载荷形状取值
// （`result.tree`、`result.text`、`result.next`、`result.changed`…）。这一层只做**形状翻译**，
// 能力仍然全部来自 core —— 所以这套验的是「翻译对不对」，不是再验一遍能力：
//   · 9 个不再提供的动作：必须回 `ACTION_RETIRED` + 一句 hint，而不是"未知动作"的 400；
//   · 14 个可对齐的动作（11 条 LEGACY_TO_CORE + 3 条投料流水线）：旧名落到哪个 2.1 动作、
//     `result` 是不是面板读得懂的形状；
//   · GET 快照（面板 `loadBook()`，不带 action）与错误回执的 `result`；
//   · 多组未绑组时 GET 不该整块空白（容错上下文退回默认组 00）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeWorkspace, docText } from '../support/workspace.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = (rel) => import(new URL(rel, new URL('../../', import.meta.url)).href)

const { handlePanelRequest } = await load('src/server/panel-api.mjs')
const { RETIRED_ACTIONS, LEGACY_TO_CORE, PIPELINE_ALIASES, coreActionOf } = await load('src/server/panel-legacy.mjs')

const RESULTS_HTML = path.join('大肥鱼工作室', '成品', '世界书.html')
const RESULTS_JSON = path.join('大肥鱼工作室', '成品', '世界书.json')
const RESULTS_MINDMAP = path.join('大肥鱼工作室', '成品', '世界书思维导图.html')

function panelConfig(ws) {
  return {
    repoDir: '大肥鱼仓库',
    studioDir: '大肥鱼工作室',
    title: '世界观设定书',
    dataDir: ws.dataDir,
    packageDir: ROOT,
    version: '2.1.0',
  }
}

export const suite = {
  name: 'r4/面板兼容层（2.0 动作与 result 形状）',
  layer: 'panel',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── 动作表本身：可对齐的旧名 + 12 条退役，互不重叠 ─────────────
     * 对齐表不写死"共几条"：`reveal` / `open` 在 panel-legacy 顶部的注释里明确说
     * 「纯前端动作，不该到这条通道」，所以它们刻意不在 LEGACY_TO_CORE 里。
     * 这里逐条验**文档 §二 列出的对齐项**落到哪个 2.1 动作，多一条少一条都跑不掉。 */
    const ALIGNED = {
      status: 'status',
      check_workspace: 'status',
      prepare_workspace: 'status',
      store_init: 'status',
      merge_docs: 'export',
      export_docs: 'export',
      mindmap: 'export',
      verify_store: 'validate',
      set_settings: 'features',
      list_shortdocs: 'list',
      read_shortdoc: 'read',
    }
    for (const [name, core] of Object.entries(ALIGNED)) {
      t.eq(coreActionOf(name), core, `${name} → ${core}`)
    }
    t.eq(Object.keys(RETIRED_ACTIONS).length, 9, '不再提供的旧动作 9 条')
    // 用户 2026-11-25：把「检查工作区 → 生成清单 → 提交确认」接回来 → 这三条必须**不在**退役表里
    t.eq(['scan_sources', 'confirm', 'task'].filter((name) => name in RETIRED_ACTIONS), [], '扫描/确认/任务书已复活，不该再退役')
    t.eq(PIPELINE_ALIASES.scan_sources, 'scan', 'scan_sources → scan（投料流水线）')
    t.eq(PIPELINE_ALIASES.confirm, 'confirm', 'confirm → confirm')
    t.eq(PIPELINE_ALIASES.task, 'task', 'task → task（三种运行模式的任务书）')
    t.eq(coreActionOf('scan'), null, '投料动作不进核心动作表（只在面板通道里分派）')
    t.eq(
      Object.keys(RETIRED_ACTIONS).filter((name) => Object.prototype.hasOwnProperty.call(LEGACY_TO_CORE, name)),
      [],
      '两张表不重叠（一个动作不能既对齐又退役）',
    )

    {
      const ws = await makeWorkspace({ name: 'panel-legacy' })
      try {
        const config = panelConfig(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { ...body, cwd: ws.cwd, sessionId: ws.sessionId }, config })

        /* ⓪ 投料流水线（用户要求接回来的三步） */
        const scan = await post({ action: 'scan' })
        t.eq(scan.body.ok, true, 'scan 能跑（生成清单）')
        t.eq(scan.body.data?.core, 'scan', 'scan 落到面板的投料动作上')
        t.ok(Array.isArray(scan.body.result?.inventory?.groups), 'scan 按组回清单（可折叠分节的数据）')
        const scanAlias = await post({ action: 'scan_sources' })
        t.eq(scanAlias.body.ok, true, '旧名 scan_sources 也认（2.0 面板照样能用）')

        /* ① 9 个「不再提供」：说得出理由的回执，不是"未知动作"的 400 */
        for (const action of Object.keys(RETIRED_ACTIONS)) {
          const res = await post({ action })
          t.eq(res.body.code, 'ACTION_RETIRED', `${action} → ACTION_RETIRED（不是 INVALID_CONTENT）`)
          t.eq(res.body.result?.ok, false, `${action} → result.ok=false`)
          t.eq(res.body.result?.code, 'ACTION_RETIRED', `${action} → result.code 与 body.code 一致`)
          t.ok(typeof res.body.hint === 'string' && res.body.hint.trim().length > 0, `${action} → 带一句 hint（面板能解释为什么灰掉）`)
        }

        /* 先写入一条：兼容层读的必须是同一份 core 数据 */
        const taskNoManifest = await post({ action: 'task', mode: 'full' })
        t.eq(taskNoManifest.body.code, 'INVALID_CONTENT', '没有确认过的来源清单时，task 被拦下（不让 agent 凭空发挥）')
        const created = await post({
          action: 'write',
          mode: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', detail: '面板兼容层测试条目。' }),
          reason: '兼容层测试',
        })
        t.eq(created.body.ok, true, '先写入一条（2.1 原生 write，兼容层与它共用 core）')
        const sid = created.body.data?.sid
        t.match(String(sid), /^[0-9A-Za-z]{6}$/, 'sid 是 6 位 base36（tree.fileName 就是它）')

        /* ② list_shortdocs → list，面板按 2.0 的 tree 画目录 */
        const listed = await post({ action: 'list_shortdocs' })
        t.eq(listed.body.ok, true, 'list_shortdocs 走通')
        t.eq(listed.body.data.core, 'list', 'list_shortdocs 落到 2.1 的 list')
        const tree = listed.body.result.tree
        t.eq(tree.total, 1, 'result.tree.total = 条目数')
        const treeEntries = tree.categories.flatMap((cat) => cat.sections.flatMap((section) => section.entries))
        t.eq(treeEntries.map((entry) => entry.entryName), ['天使'], 'result.tree 能列出刚写入的条目')
        t.eq(treeEntries.map((entry) => entry.fileName), [sid], 'tree 的 fileName 就是 sid（面板拿它去 read_shortdoc）')
        t.ok(
          tree.categories.every((cat) => cat.categoryId && typeof cat.categoryName === 'string' && cat.count === cat.sections.reduce((n, section) => n + section.entries.length, 0)),
          'categories 的 count 与 sections 条目数自洽',
        )

        /* ③ 快照通道（导出之前）：没有 成品/世界书.json 时当场派生 */
        const snapDerived = await handlePanelRequest({ method: 'GET', body: { cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(snapDerived.body.ok, true, 'GET 快照（导出前）ok')
        t.eq(snapDerived.body.products.cwd, ws.cwd, 'products.cwd 就是工作区')
        t.eq(snapDerived.body.count, 1, 'count = 条目数')
        t.ok(snapDerived.body.worldbook, '没有 json 时 worldbook 当场派生（不空白）')
        t.eq(snapDerived.body.worldbookSource, 'derived', '导出前 worldbookSource=derived')

        /* ④ read_shortdoc → read，面板要的是无水印原文 */
        const read = await post({ action: 'read_shortdoc', fileName: sid })
        t.eq(read.body.ok, true, 'read_shortdoc 走通')
        t.eq(read.body.data.core, 'read', 'read_shortdoc 落到 2.1 的 read')
        t.match(String(read.body.result.text), /^# 天使\n/, 'result.text 以 "# 条目名" 开头')
        t.eq(String(read.body.result.text).includes('<!--'), false, 'result.text 里没有水印行（面板读的是正文）')
        t.eq(read.body.result.fileName, sid, 'result.fileName 回显 sid')
        t.eq(read.body.result.entryName, '天使', 'result.entryName 是条目名')

        /* ⑤ verify_store → validate */
        const verified = await post({ action: 'verify_store' })
        t.eq(verified.body.ok, true, 'verify_store 走通')
        t.eq(verified.body.data.core, 'validate', 'verify_store 落到 2.1 的 validate')
        t.eq(typeof verified.body.result.text, 'string', 'result.text 是字符串')
        t.ok(verified.body.result.text.trim().length > 0, 'result.text 非空')
        t.eq(Array.isArray(verified.body.result.errors), true, 'result.errors 是数组（面板按条列问题）')

        /* ⑥ 工作区三件套：check / prepare / store_init 都落到 status */
        for (const action of ['check_workspace', 'prepare_workspace', 'store_init']) {
          const res = await post({ action })
          t.eq(res.body.ok, true, `${action} 走通`)
          t.eq(res.body.data.core, 'status', `${action} 落到 2.1 的 status`)
          t.eq(res.body.result.ready, true, `${action} → result.ready=true`)
        }
        const checked = await post({ action: 'check_workspace' })
        // W-16 之后 phase 按盘上文件判：这个工作区此时已经有 清单.json（前面跑过 scan），
        // 所以真实值是 inventory_ready —— 关键断言是「只回真实值」，不是写死某一个。
        t.ok(['workspace_ready', 'inventory_ready', 'confirmed', 'task_ready'].includes(checked.body.result.phase), 'phase 只回真实值（不编 confirmed/done 这种死阶段）')

        /* ⑦ 旧 status 的 result 形状 */
        const legacyStatus = await post({ action: 'status' })
        const ls = legacyStatus.body.result
        t.eq(ls.ok, true, '旧 status 的 result.ok=true')
        t.ok(['workspace_ready', 'inventory_ready', 'confirmed', 'task_ready'].includes(ls.phase), '旧 status 的 result.phase 是真实阶段')
        t.eq(ls.docs.count, 1, 'result.docs.count = 条目数')
        t.eq(ls.group.gid, '00', 'result.group 回当前组')
        // 2026-11-26：「放开限制」新增为第 11 个能力开关
        t.eq(Array.isArray(ls.featureOrder) && ls.featureOrder.length, 11, 'result.featureOrder 是 11 个开关的顺序')
        t.eq(ls.outputs.book, false, '还没导出时 result.outputs.book=false（看盘，不编）')

        /* ⑧ set_settings → features：2.0 的键名有的认、有的如实 rejected */
        const settings = await post({ action: 'set_settings', settings: { graph: true } })
        t.eq(settings.body.result.changed, ['graph'], 'set_settings 认 graph → changed')
        t.eq(settings.body.result.rejected, [], '没有 rejected')
        t.eq(settings.body.result.features.graph, true, 'features.graph 真的打开了')
        const settingsLegacy = await post({ action: 'set_settings', settings: { showSize: false } })
        t.eq(settingsLegacy.body.result.rejected, ['showSize'], '2.0 的 showSize 在 2.1 不存在 → rejected（不假装存上了）')
        t.eq(settingsLegacy.body.result.changed, [], 'rejected 的项不算 changed')

        /* ⑨ 导出两条链：export_docs 出 HTML，merge_docs 出 JSON */
        const exported = await post({ action: 'export_docs' })
        t.eq(exported.body.ok, true, 'export_docs 走通')
        t.eq(exported.body.data.core, 'export', 'export_docs 落到 2.1 的 export')
        t.eq(exported.body.result.path, RESULTS_HTML.split(path.sep).join('/'), 'export_docs 写 成品/世界书.html')
        t.ok(fs.existsSync(path.join(ws.cwd, RESULTS_HTML)), '成品/世界书.html 真的在盘上')
        t.ok(String(exported.body.result.next).includes('大肥鱼工作室/成品/世界书.html'), 'result.next 里有路径（面板直接显示这句）')
        t.ok(Number(exported.body.result.bytes) > 0, 'result.bytes 是正数')

        const merged = await post({ action: 'merge_docs' })
        t.eq(merged.body.ok, true, 'merge_docs 走通')
        t.eq(merged.body.result.path, RESULTS_JSON.split(path.sep).join('/'), 'merge_docs 写 成品/世界书.json（面板整本视图读它）')
        t.ok(fs.existsSync(path.join(ws.cwd, RESULTS_JSON)), '成品/世界书.json 真的在盘上')

        const mindmap = await post({ action: 'mindmap' })
        t.eq(mindmap.body.ok, true, 'mindmap 走通')
        t.eq(mindmap.body.result.path, RESULTS_MINDMAP.split(path.sep).join('/'), 'mindmap 写 成品/世界书思维导图.html')
        t.ok(fs.existsSync(path.join(ws.cwd, RESULTS_MINDMAP)), '成品/世界书思维导图.html 真的在盘上')

        /* ⑩ 快照（导出之后）：这次读的是盘上的 成品/世界书.json */
        const snapFile = await handlePanelRequest({ method: 'GET', body: { cwd: ws.cwd, sessionId: ws.sessionId }, config })
        t.eq(snapFile.body.route, 'api/worldbook', 'GET 快照 route = api/worldbook')
        t.eq(snapFile.body.count, 1, '导出后 count 仍是条目数')
        t.eq(snapFile.body.worldbookSource, 'file', '导出后 worldbookSource=file（读盘上的 json）')
        t.ok(snapFile.body.worldbook, '导出后 worldbook 非空')
        t.ok(['file', 'derived'].includes(snapFile.body.worldbookSource), 'worldbookSource 只会是 file 或 derived')
        t.ok(snapFile.body.products.mindmap.tree !== null && typeof snapFile.body.products.mindmap.tree === 'object', 'products.mindmap.tree 有值（思维导图视图用）')

        /* ⑪ 错误形状：面板只认 result.ok / result.errors */
        const outside = await post({ action: 'export', kind: 'book', format: 'html', outDir: '../外面' })
        t.eq(outside.body.result?.ok, false, '越界导出 → result.ok=false')
        t.eq(outside.body.result?.code, 'INVALID_NAME', '结果里带错误码')
        t.ok(String(outside.body.result?.errors?.[0] ?? '').trim().length > 0, 'result.errors[0] 非空（面板能显示一句话）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 多组未绑组：GET 不该 500 / 整块空白（容错退回默认组 00）── */
    {
      const ws = await makeWorkspace({ name: 'panel-legacy-groups' })
      try {
        const config = panelConfig(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { ...body, cwd: ws.cwd, sessionId: ws.sessionId }, config })
        const created = await post({ action: 'groups', create: '第二卷' })
        t.eq(created.body.ok, true, '建出第二个组（未绑定它）')
        // 假会话没有绑定：多组工作区里 createContext 会抛 GROUP_REQUIRED，GET 通道必须容错
        const snap = await handlePanelRequest({ method: 'GET', body: { cwd: ws.cwd, sessionId: 'sess-unbound' }, config })
        t.eq(snap.status, 200, '未绑组 + 多组的 GET 仍是 200')
        t.eq(snap.body.ok, true, '未绑组 + 多组的 GET 仍 ok（不是 403 空白）')
        t.eq(snap.body.group.gid, '00', '容错上下文退回默认组 00')
        t.eq(snap.body.code, undefined, '没有错误码混进来')
      } finally {
        ws.cleanup()
      }
    }
  },
}
