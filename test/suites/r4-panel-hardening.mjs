// S3 面板收尾（W-16 ~ W-18）：面板层的三个"看起来对、其实在骗人"的地方。
//
//   W-16 phase 死分支：只留真实会出现的阶段（workspace_ready / inventory_ready / confirmed / task_ready）
//   W-17 跨组错误不再吞成空：指定了组但越权/不存在 → 必须报错，不能显示 00 的数据
//   W-18 删组入口：条目软删、目录保留、status.groups 不再列出
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const load = (rel) => import(new URL(rel, new URL('../../', import.meta.url)).href)

const { handlePanelRequest } = await load('src/server/index.mjs')
const { phaseOf, REAL_PHASES } = await load('src/server/index.mjs')
const { createContext } = await load('src/core/context.mjs')
const { openStoreCached, closeAllStores } = await load('src/store/index.mjs')
const dao = await load('src/store/dao.mjs')

function configFor(ws) {
  return { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书', dataDir: ws.dataDir, packageDir: ROOT, version: '2.1.0' }
}

export const suite = {
  name: 'r4/面板收尾',
  layer: 'panel',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── W-16：phase 只按盘上文件判，且只回真实值 ────────── */
    {
      const ws = await makeWorkspace({ name: 'phase' })
      try {
        const config = configFor(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { cwd: ws.cwd, sessionId: ws.sessionId, ...body }, config })
        const context = createContext({ cwd: ws.cwd, mode: 'rw' })

        t.eq(REAL_PHASES.length, 4, 'W-16 只有 4 个真实阶段')
        t.eq(['cost_ready', 'offpeak_decided', 'running', 'deferred', 'done', 'ready_for_agent'].filter((name) => REAL_PHASES.includes(name)), [], 'W-16 永久不出现的阶段名不在表里')

        t.eq(phaseOf(context), 'workspace_ready', 'W-16 空工作区 → workspace_ready')
        const fresh = await post({ action: 'status' })
        t.eq(fresh.body.result.phase, 'workspace_ready', 'W-16 status 回真实阶段')

        fs.writeFileSync(path.join(context.paths.logs, '清单.json'), '{}', 'utf8')
        t.eq(phaseOf(context), 'inventory_ready', 'W-16 有清单 → inventory_ready')

        fs.writeFileSync(path.join(context.paths.logs, '来源清单.json'), JSON.stringify({ sources: [] }), 'utf8')
        t.eq(phaseOf(context), 'confirmed', 'W-16 有来源清单 → confirmed')

        fs.writeFileSync(context.paths.task, '# 任务书\n', 'utf8')
        t.eq(phaseOf(context), 'task_ready', 'W-16 有任务书 → task_ready')
        const later = await post({ action: 'status' })
        t.eq(later.body.result.phase, 'task_ready', 'W-16 status 跟着盘上文件走（不再是恒 workspace_ready）')

        // 静态守门：客户端 PHASE_LABEL 不许再有这些永不出现的名字
        const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
        const block = /const PHASE_LABEL = \{([\s\S]*?)\n    \}/.exec(client)?.[1] ?? ''
        t.ok(block.length > 0, 'W-16 找得到客户端的 PHASE_LABEL')
        for (const dead of ['cost_ready', 'offpeak_decided', 'deferred', 'ready_for_agent', 'workspace_checked']) {
          t.eq(block.includes(dead), false, `W-16 PHASE_LABEL 不再有 ${dead}（死分支）`)
        }
        /**
         * 2026-12-04：原断言钉的是 `confirmedReady` —— 那是个**零引用死变量**（客户端已不再用它判就绪），
         * 随死代码一并删除。这里换成真正会漂的跨层契约：客户端阶段表必须与 REAL_PHASES 一一对应，
         * 服务端加/改阶段而客户端忘同步时这条会红。
         */
        const labels = [...block.matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]).sort()
        t.eq(labels.join(','), ['idle', ...REAL_PHASES].sort().join(','), 'W-16 客户端阶段表与 REAL_PHASES 一一对应')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-17：指定了组但越权 → 报错，不显示 00 的数据 ───── */
    {
      const ws = await makeWorkspace({ name: 'cross-group' })
      try {
        const config = configFor(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { cwd: ws.cwd, sessionId: ws.sessionId, ...body }, config })

        const made = await post({ action: 'groups', create: '第二组' })
        const gid = made.body.data?.created?.gid ?? made.body.data?.created?.gid
        t.ok(gid && gid !== '00', 'W-17 建了第二个组')
        await post({ action: 'groups', bind: gid })

        // 页面选了一个不存在的组：必须报错，而不是安静地给 00 的世界书
        const wrong = await handlePanelRequest({ method: 'GET', body: { cwd: ws.cwd, sessionId: ws.sessionId, group: '99' }, config })
        t.eq(wrong.body.ok, false, 'W-17 不存在的组 → 快照报错')
        t.ok(['GROUP_FORBIDDEN', 'NOT_FOUND', 'GROUP_REQUIRED'].includes(wrong.body.code), 'W-17 给的是明确错误码（不是空数据）')
        t.eq(wrong.status === 403 || wrong.status === 200, true, 'W-17 状态码是 403/200 之一（有明确回执）')

        // 正常绑定的组仍然能看
        const okGet = await handlePanelRequest({ method: 'GET', body: { cwd: ws.cwd, sessionId: ws.sessionId, group: gid }, config })
        t.eq(okGet.body.ok, true, 'W-17 自己的组照常能看')
        t.eq(okGet.body.products?.cwd, ws.cwd, 'W-17 快照带工作区')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-18：删组入口 ─────────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'archive-group' })
      try {
        const config = configFor(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { cwd: ws.cwd, sessionId: ws.sessionId, ...body }, config })
        const plugin = await bootPlugin({ dataDir: ws.dataDir })

        const made = await post({ action: 'groups', create: '待删组' })
        const gid = made.body.data?.created?.gid
        t.ok(gid && gid !== '00', 'W-18 组建好了')
        await post({ action: 'groups', bind: gid })

        const written = await plugin.call('wb_write', {
          action: 'create',
          target: { category: 'species', name: '将被删' },
          markdown: docText({ title: '将被删' }),
          reason: 'W-18 夹具',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(written.ok, true, 'W-18 组里先写一条条目')

        const bad = await post({ action: 'groups', archive: '00' })
        t.eq(bad.body.ok, false, 'W-18 默认组 00 不能删')

        const archived = await post({ action: 'groups', archive: gid })
        t.eq(archived.body.ok, true, 'W-18 删组成功')
        t.eq(archived.body.data.groups.some((row) => row.gid === gid), false, 'W-18 status.groups 不再列出它')
        t.eq(archived.body.data.archivedGroups.some((row) => row.gid === gid && row.archived === true), true, 'W-18 归档组带 archived 标记（可审计）')

        const db = openStoreCached({ file: ws.paths.store })
        const rows = dao.listEntries(db, { groupId: gid, includeDeleted: true })
        t.ok(rows.length > 0 && rows.every((row) => row.deleted_at), 'W-18 组内条目软删（deleted_at 非空）')
        t.eq(rows.every((row) => row.file && !String(row.file).includes('..')), true, 'W-18 条目记录还在（可恢复）')

        // 客户端入口（静态守门）：按钮 + 二次确认 + 默认组禁用
        const client = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
        t.includes(client, "'删除组'", 'W-18 面板上有「删除组」按钮')
        t.includes(client, 'const archiveGroup = async (gid) =>', 'W-18 有 archiveGroup 的接线')
        t.includes(client, '回收站/', 'W-18 二次确认里说清"软删可恢复"')
        t.includes(client, "target === '00'", 'W-18 默认组 00 在客户端也被拦住')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }
    /* ── W-16 补：check_workspace 的 ready 是**真判据**（不是硬编码 true）── */
    {
      const ws = await makeWorkspace({ name: 'layout-ready' })
      try {
        const config = configFor(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { cwd: ws.cwd, sessionId: ws.sessionId, ...body }, config })
        const ready = await post({ action: 'status', init: true })
        t.eq(ready.body.ok, true, 'check_workspace 走通')
        t.eq(ready.body.result.ready, true, '目录齐备时 ready=true')
        t.ok(ready.body.result.layout?.total >= 8, '回执带目录骨架总数（不是一句"已就绪"）')

        // 删掉一项目录：**只读的 status 不会替你补**，但 ready 必须如实变 false
        // （以前这里恒 true，把"目录残缺"这件事完全盖住）
        fs.rmSync(ws.paths.results, { recursive: true, force: true })
        const broken = await post({ action: 'status', init: false })
        t.eq(broken.body.result.ready, false, '缺目录时 ready=false（不再恒 true）')
        t.includes(broken.body.result.layout.missingLabels.join('、'), '成品', '指出缺的是「成品」')

        // 2.0 的 check_workspace / prepare_workspace 语义 = **建齐目录**（幂等），所以要真的补回来
        const prepared = await post({ action: 'status', init: true })
        t.eq(prepared.body.result.ready, true, 'prepare_workspace 补建后 ready 回到 true')
        t.eq(fs.existsSync(ws.paths.results), true, '成品目录真的补回来了')
        t.ok((prepared.body.result.created ?? []).length >= 1, '回执说明本次补建了哪几项')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-08（面板面）：修订时间线是只读动作 ────────────── */
    {
      const ws = await makeWorkspace({ name: 'panel-revisions' })
      try {
        const config = configFor(ws)
        const post = (body) => handlePanelRequest({ method: 'POST', body: { cwd: ws.cwd, sessionId: ws.sessionId, ...body }, config })
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const created = await plugin.call('wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', detail: '第一版。' }),
          reason: '第一版',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        const firstRev = await plugin.call('wb_read', { detail: 'brief', sid: created.data.sid }, { cwd: ws.cwd, sessionId: ws.sessionId })
        void firstRev
        await plugin.call('wb_write', {
          action: 'update',
          target: { sid: created.data.sid },
          baseRev: dao.getEntryBySid(openStoreCached({ file: ws.paths.store }), created.data.sid).current_rev,
          markdown: docText({ title: '天使', detail: '第二版。' }),
          reason: '第二版',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })

        // 面板通道里 fileName 就是 sid（与 read_shortdoc 同一套约定）
        const revs = await post({ action: 'revisions', fileName: created.data.sid })
        t.eq(revs.body.ok, true, 'W-08 revisions 动作走通')
        t.ok((revs.body.data?.total ?? 0) >= 2, 'W-08 面板拿得到至少 2 条修订')
        t.ok((revs.body.data?.revisions ?? []).every((item) => item.rev && item.at), 'W-08 每条带 rev / at')

        // 只读动作：GET 也允许（面板 3 秒心跳与首屏都是 GET）
        const viaGet = await handlePanelRequest({ method: 'GET', body: { cwd: ws.cwd, sessionId: ws.sessionId, action: 'revisions', fileName: created.data.sid }, config })
        t.eq(viaGet.body.ok, true, 'W-08 revisions 在 GET 通道也可用（只读）')
        t.eq(viaGet.body.data?.readonly, true, 'W-08 GET 通道明确标 readonly（不会出现写口）')

        // 带 rev → 读某一版全文
        const one = await post({ action: 'revisions', fileName: created.data.sid, rev: revs.body.data.revisions.at(-1).rev })
        t.eq(one.body.ok, true, 'W-08 带 rev 读某一版')
        t.ok(String(one.body.data?.revision?.after ?? '').includes('# 天使'), 'W-08 那一版的正文在 after 里')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }
  },
}
