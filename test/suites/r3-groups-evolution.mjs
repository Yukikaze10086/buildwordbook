// 验收 E 组（分组 29–34）+ F 组（时间戳 35–37）。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

const ROOT = new URL('../../', import.meta.url)
const load = (rel) => import(new URL(rel, ROOT).href)

const { createGroup, archiveGroupWithEntries } = await load('src/core/groups.mjs')
const { bindSession } = await load('src/core/context.mjs')
const { openStoreCached, closeAllStores } = await load('src/store/index.mjs')
const { ensureWorkspaceLayout } = await load('src/workspace-layout.mjs')
const dao = await load('src/store/dao.mjs')

function listDirs(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
}

export const suite = {
  name: 'r3/验收E-分组+F-时间戳',
  layer: 'tools',
  kind: 'new',
  batch: 'R3',
  async run(t) {
    /* ── 30 / 31：分组目录惰性 ──────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'groups-lazy' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        t.eq(listDirs(ws.paths.docs), [], '验收30 未启用分组 → 设定条目/ 下没有任何组子目录')
        t.ok(fs.existsSync(ws.paths.workbench), '验收30 默认组该建的根目录还建（工作区/）')
        t.ok(fs.existsSync(ws.paths.repoInbox), '验收30 投递/ 也存在（2.0 行为）')

        const db = openStoreCached({ file: ws.paths.store })
        const g1 = createGroup({ db, name: '第一卷' })
        t.eq(g1.gid, '01', '建组拿到组码 01')
        t.eq(listDirs(ws.paths.docs), [], '验收31 建组后目录还没建（惰性）')

        bindSession(ws.dataDir, ws.sessionId, g1.gid)
        const written = await plugin.call('wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使' }),
          reason: '第一卷首投',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(written.ok, true, '验收31 首次投料写入成功')
        t.eq(listDirs(ws.paths.docs), [g1.dir], '验收31 首次投料才建组目录')
        t.ok(fs.existsSync(path.join(ws.paths.docs, g1.dir, '种族与生命｜天使.txt')), '验收31 文件落在组子目录里')

        /* 验收 32：导出到 成品/<dir>/，且只含该组 */
        const exported = await plugin.call('wb_export_book', { format: 'html', outDir: '大肥鱼工作室/成品' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(exported.ok, true, '验收32 组内导出成功')
        t.eq(exported.data.path, `大肥鱼工作室/成品库/${g1.dir}/世界书.html`, '验收32 落到 成品/<组目录>/')
        const html = fs.readFileSync(path.join(ws.paths.results, g1.dir, '世界书.html'), 'utf8')
        t.includes(html, '天使', '验收32 组内成品含该组条目')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── 29 / 33：清单按组分列 + 跨组一律 FORBIDDEN ────── */
    {
      const ws = await makeWorkspace({ name: 'groups-iso' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const db = openStoreCached({ file: ws.paths.store })
        const g1 = createGroup({ db, name: '第一卷' })
        const g2 = createGroup({ db, name: '第二卷' })
        const session1 = `${ws.sessionId}-g1`
        const session2 = `${ws.sessionId}-g2`
        bindSession(ws.dataDir, session1, g1.gid)
        bindSession(ws.dataDir, session2, g2.gid)

        const one = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '天使' }, markdown: docText({ title: '天使' }), reason: '第一卷' }, { cwd: ws.cwd, sessionId: session1 })
        const two = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '蛛女' }, markdown: docText({ title: '蛛女' }), reason: '第二卷' }, { cwd: ws.cwd, sessionId: session2 })
        t.eq(one.ok && two.ok, true, '两个组各写一条都成功（P0-7 码不撞）')

        const index1 = await plugin.call('wb_search', { mode: 'index', limit: 50 }, { cwd: ws.cwd, sessionId: session1 })
        const index2 = await plugin.call('wb_search', { mode: 'index', limit: 50 }, { cwd: ws.cwd, sessionId: session2 })
        t.eq(index1.data.rows.map((row) => row.name), ['天使'], '验收29 组 01 的清单只有自己那一条')
        t.eq(index2.data.rows.map((row) => row.name), ['蛛女'], '验收29 组 02 的清单只有自己那一条')
        t.neq(index1.data.rows[0].displayId.slice(0, 2), index2.data.rows[0].displayId.slice(0, 2), '两组的组码不同')

        const cross = await plugin.call('wb_read', { detail: 'full', sid: two.data.sid }, { cwd: ws.cwd, sessionId: session1 })
        t.eq(cross.ok, false, '验收33 跨组读被拒')
        t.eq(cross.code, 'GROUP_FORBIDDEN', '验收33 回 GROUP_FORBIDDEN（不是空）')
        t.eq(cross.data.bound, g1.gid, '验收33 带 bound')
        t.eq(cross.data.target, g2.gid, '验收33 带 target')

        /* 34：删组 = 归档 + 组内递归软删 + 目录保留 */
        const beforeDir = path.join(ws.paths.docs, g2.dir)
        t.ok(fs.existsSync(beforeDir), '验收34 删组前目录在')
        const archived = archiveGroupWithEntries({ db, gid: g2.gid })
        t.ok(archived.softDeleted >= 1, '验收34 组内条目递归软删')
        t.ok(fs.existsSync(beforeDir), '验收34 目录保留（不删用户文件）')
        t.eq(dao.countEntries(db, { groupId: g2.gid }), 0, '验收34 归档后组内不可见')
        const stillBound = await plugin.call('wb_read', { detail: 'full', sid: two.data.sid }, { cwd: ws.cwd, sessionId: session2 })
        t.eq(stillBound.ok, false, '验收34 归档组不能再读')
        t.ok(['GROUP_FORBIDDEN', 'NOT_FOUND'].includes(stillBound.code), '验收34 归档组给的是明确错误码')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── 35 / 36：时间戳三源与"拒绝假时间线" ────────────── */
    {
      const ws = await makeWorkspace({ name: 'timeline', features: { evolution: true, read: true, write: true, export: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        // 来源①：正文里的 @ts（最精确）；来源②：写入产生的台账 at；来源③：变体 created_at
        const created = await plugin.call('wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', ts: '2025-12-01' }),
          reason: '第一版',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        await plugin.call('wb_write', {
          action: 'update',
          target: { sid: created.data.sid },
          baseRev: 1,
          markdown: docText({ title: '天使', detail: '第二版。', ts: '2026-02-01' }),
          reason: '第二版扩写',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        await plugin.call('wb_write', {
          action: 'variant',
          target: { sid: created.data.sid },
          variant: { label: '另一种', rationale: '备选方向', status: 'draft' },
          reason: '记变体',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })

        const timeline = await plugin.call('wb_lineage', { sid: created.data.sid }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(timeline.ok, true, '验收35 时间线生成成功')
        const ats = timeline.data.timeline.map((item) => String(item.at))
        t.eq(ats.slice().sort((a, b) => a.localeCompare(b)), ats, '验收35 时间线按 at 升序')
        t.eq(ats.some((at) => at.startsWith('2025-12-01')), true, '验收35 含第一个 @ts')
        t.eq(ats.some((at) => at.startsWith('2026-02-01')), true, '验收35 含第二个 @ts')
        t.eq(timeline.data.timeline[0].stage, '萌发', '验收35 首条是「萌发」')
        t.eq(timeline.data.timeline.at(-1).stage, '定型', '验收35 末条是「定型」')

        /* 36：没有精确时间戳 → 拒绝 */
        const bare = await plugin.call('wb_write', {
          action: 'create',
          target: { category: 'species', name: '无时间戳' },
          markdown: ['# 无时间戳', '简介：没有任何 @ts。', '详情：也没有来源事件。', '用户原文：', '大肥鱼仓库/投递/稿子.txt'].join('\n') + '\n',
          reason: '刻意不给时间戳',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        const db = openStoreCached({ file: ws.paths.store })
        db.prepare('DELETE FROM revisions WHERE sid=?').run(bare.data.sid)
        db.prepare('DELETE FROM source_events WHERE entry_key=?').run(dao.getEntryBySid(db, bare.data.sid).entry_key)
        const noSource = await plugin.call('wb_lineage', { sid: bare.data.sid }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(noSource.ok, false, '验收36 无时间戳 → 失败')
        t.eq(noSource.code, 'NO_TIMESTAMP_SOURCE', '验收36 回 NO_TIMESTAMP_SOURCE')
        t.ok(Array.isArray(noSource.data?.options) && noSource.data.options.length === 3, '验收36 给三条出路')

        /* 37：关开关 → 不产出文件 */
        fs.writeFileSync(ws.paths.features, JSON.stringify({ evolution: false, read: true, write: true, export: true }, null, 2), 'utf8')
        const off = await plugin.call('wb_lineage', { sid: created.data.sid, out: '大肥鱼工作室/成品库/演变时间线.md' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(off.code, 'FEATURE_DISABLED', '验收37 关掉 evolution → FEATURE_DISABLED')
        t.eq(fs.existsSync(path.join(ws.paths.results, '演变时间线.md')), false, '验收37 没有产出文件')
        fs.writeFileSync(ws.paths.features, JSON.stringify({ evolution: true, read: true, write: true, export: true }, null, 2), 'utf8')
        const written = await plugin.call('wb_lineage', { sid: created.data.sid, out: '大肥鱼工作室/成品库/演变时间线.md' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(written.ok, true, '验收37 打开后能导出')
        t.ok(fs.existsSync(path.join(ws.paths.results, '演变时间线.md')), '验收37 文件已落地')
        const exported = await plugin.call('wb_export_book', { format: 'html', outDir: '大肥鱼工作室/成品' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(exported.ok, true, '验收37 关过 evolution 不影响其它导出')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── 默认组行为：不启用分组时一切落在根 ─────────────── */
    {
      const ws = await makeWorkspace({ name: 'default-group' })
      try {
        ensureWorkspaceLayout({ cwd: ws.cwd })
        // 解除绑定：模拟"面板还没选组"的第一次调用
        ws.subject.unbind()
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const written = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '天使' }, markdown: docText({ title: '天使' }), reason: '默认组' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(written.ok, true, '默认组写入成功（自动绑定 00）')
        t.ok(written.warnings.some((warning) => warning.code === 'GROUP_AUTO_BOUND'), '单组环境下自动绑定并给告警')
        t.eq(listDirs(ws.paths.docs), [], '默认组不新建任何组子目录')
        t.ok(fs.existsSync(path.join(ws.paths.docs, '种族与生命｜天使.txt')), '文件落在 设定条目/ 根')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }
  },
}
