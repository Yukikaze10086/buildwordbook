// C 组修复的守卫（2026-12-03）：C1 面板动作 / C2 只读快照 / C3 台账 session_id /
// C4 合并保字段 / C5 配置白名单 / C6 排队 TTL + 钥匙簿锁 / C7 控制面 4/4。
//
// 为什么单独一套：这七条都是"行为悄悄错、界面看不出来"的类型（按钮点不动、快照写盘、
// 台账缺字段、合并丢内容），必须用可执行的断言钉住，而不是靠人记得。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

export const suite = {
  name: 'r30/C 组修复守卫（面板动作 · 只读快照 · 台账身份 · 合并保字段 · 配置 · 票/锁 · 控制面）',
  layer: 'core',
  kind: 'new',
  batch: 'R30',
  async run(t) {
    /* ── C1：面板不能再发服务端不认识的动作 ─────────────────────────── */
    const client = read('client.js')
    t.eq(/run\('merge_docs'\)|produce\('merge_docs'\)|produce\('export_docs'\)/.test(client), false, 'C1 客户端不再发 2.0 的 merge_docs / export_docs')
    t.ok(client.includes("run('export', { kind: 'book'"), 'C1「刷新世界书」走 2.1 的 export(book)')
    /**
     * 2026-12-04 用户裁决：产出区只留「世界书」的重生成按钮；思维导图 / 知识图谱两行
     * 简化成「打开 + 一句说明」，面板里不再放重建入口（要重建就让 agent 跑 wb_export_*）。
     * 这条把「别再悄悄把按钮加回去」钉住；真要加，先改这条断言并说清理由。
     */
    t.eq(client.includes("produce('export', { kind: 'mindmap'"), false, 'C1 产出区不再有「重新生成思维导图」按钮（2026-12-04 简化）')
    t.eq(client.includes("produce('export', { kind: 'graph'"), false, 'C1 产出区不再有「重新生成知识图谱」按钮（2026-12-04 简化）')

    /* ── C2：GET 快照只读（只报漂移，不动库）─────────────────────────── */
    const exportSrc = read('src/core/export.mjs')
    t.ok(exportSrc.includes("prepareLevel = 'write'"), 'C2 buildForExport 支持只读对账级别')
    t.ok(exportSrc.includes('prepareForRead(context, { level: prepareLevel })'), 'C2 对账级别真的透传下去')
    t.ok(read('src/server/panel-legacy.mjs').includes("prepareLevel: 'read'"), 'C2 GET 快照用只读对账')

    const ws = await makeWorkspace({ name: 'c2', docs: [] })
    try {
      const docFile = path.join(ws.paths.docs, '种族与生命｜示例.txt')
      fs.writeFileSync(docFile, '# 示例\n简介：第一版。\n详情：第一版详情。\n用户原文：\n大肥鱼仓库/投递/稿子.txt\n> 原文。\n', 'utf8')
      const { readEntry } = await load('src/core/read.mjs')
      readEntry(ws.context, { name: '示例', category: 'species' })
      const dao = await load('src/store/dao.mjs')
      const before = dao.listEntries(ws.context.db, { groupId: '00' }).find((row) => row.name === '示例')
      fs.writeFileSync(docFile, '# 示例\n简介：盘上被手改了。\n详情：第一版详情。\n用户原文：\n大肥鱼仓库/投递/稿子.txt\n> 原文。\n', 'utf8')
      const { buildForExport } = await load('src/core/export.mjs')
      buildForExport(ws.context, { prepareLevel: 'read' })
      const after = dao.listEntries(ws.context.db, { groupId: '00' }).find((row) => row.name === '示例')
      t.eq(after?.hash, before?.hash, 'C2 只读快照不会把盘上改动吞进索引')
    } finally {
      ws.cleanup()
    }

    /* ── C3：append / move 的台账要带 session_id ────────────────────── */
    const ws3 = await makeWorkspace({ name: 'c3', docs: [] })
    try {
      fs.writeFileSync(path.join(ws3.paths.docs, '种族与生命｜甲.txt'), '# 甲\n简介：甲。\n详情：甲详情。\n用户原文：\n大肥鱼仓库/投递/稿子.txt\n> 原文。\n', 'utf8')
      const { readEntry } = await load('src/core/read.mjs')
      const { appendText } = await load('src/core/append.mjs')
      const { moveEntry } = await load('src/core/write.mjs')
      const dao = await load('src/store/dao.mjs')
      const first = readEntry(ws3.context, { name: '甲', category: 'species' })
      appendText(ws3.context, {
        sid: first.ref.sid,
        markdown: '补一句。',
        reason: '补一句设定',
        actor: { actor: 'agent', sessionId: ws3.sessionId },
      })
      const afterAppend = dao.listRevisions(ws3.context.db, { groupId: '00', limit: 1 })[0]
      t.eq(afterAppend?.session_id, ws3.sessionId, 'C3 append 的台账记下 session_id')
      const second = readEntry(ws3.context, { sid: first.ref.sid })
      moveEntry(ws3.context, {
        sid: first.ref.sid,
        baseRev: second.rev,
        newName: '甲二',
        reason: '名字统一',
        actor: { actor: 'agent', sessionId: ws3.sessionId },
      })
      const afterMove = dao.listRevisions(ws3.context.db, { groupId: '00', limit: 1 })[0]
      t.eq(afterMove?.action, 'move', 'C3 move 记了一条台账')
      t.eq(afterMove?.session_id, ws3.sessionId, 'C3 move 的台账记下 session_id')
    } finally {
      ws3.cleanup()
    }

    /* ── C4：合并保住子条目的「AI 补充」「未收录」───────────────────── */
    const ws4 = await makeWorkspace({ name: 'c4', docs: [] })
    try {
      const a = [
        '# 甲',
        '简介：甲简介。',
        '详情：甲详情。',
        '用户原文：',
        '大肥鱼仓库/投递/稿子.txt',
        '> 甲原文。',
        '## 子条',
        '简介：子简介。',
        '详情：子详情。',
        '用户原文：',
        '大肥鱼仓库/投递/稿子.txt',
        'AI 补充：',
        '整理：子条 AI 补充。',
        '未收录：删掉了半段传说。',
      ].join('\n')
      fs.writeFileSync(path.join(ws4.paths.docs, '种族与生命｜甲.txt'), `${a}\n`, 'utf8')
      fs.writeFileSync(path.join(ws4.paths.docs, '种族与生命｜乙.txt'), '# 乙\n简介：乙简介。\n详情：乙详情。\n用户原文：\n大肥鱼仓库/投递/稿子.txt\n> 乙原文。\n', 'utf8')
      const { readEntry } = await load('src/core/read.mjs')
      const { mergeEntries } = await load('src/core/write.mjs')
      const rowA = readEntry(ws4.context, { name: '甲', category: 'species' })
      const rowB = readEntry(ws4.context, { name: '乙', category: 'species' })
      mergeEntries(ws4.context, {
        target: { sid: rowA.ref.sid },
        sources: [{ sid: rowB.ref.sid }],
        baseRev: rowA.rev,
        reason: '两条重复',
        actor: { actor: 'agent', sessionId: ws4.sessionId },
      })
      const merged = fs.readFileSync(path.join(ws4.paths.docs, '种族与生命｜甲.txt'), 'utf8')
      t.includes(merged, '子条 AI 补充。', 'C4 合并保住子条目的 AI 补充')
      t.includes(merged, '删掉了半段传说。', 'C4 合并保住「未收录」')
    } finally {
      ws4.cleanup()
    }

    /* ── C5：twoPhase 是合法配置，不能报"不认识" ────────────────────── */
    const ws5 = await makeWorkspace({ name: 'c5', docs: [] })
    try {
      const plugin = await bootPlugin({ dataDir: ws5.dataDir, config: { twoPhase: 'warn' } })
      const logs = (plugin.logs ?? []).join('\n')
      t.eq(logs.includes('不认识的配置项'), false, 'C5 twoPhase 不再被当成未知配置')
    } finally {
      ws5.cleanup()
    }

    /* ── C6：排队项过期要清掉（否则位次永久漂移）─────────────────────── */
    const ws6 = await makeWorkspace({ name: 'c6', docs: [] })
    try {
      const { claimTicket, WAITING_TTL_MS } = await load('src/core/tickets.mjs')
      const ctx = { config: { dataDir: ws6.dataDir }, paths: { docs: ws6.paths.docs, logs: ws6.paths.logs }, cwd: ws6.cwd }
      const fileRel = '种族与生命｜排队.txt'
      claimTicket({ context: ctx, fileRel, sessionId: 's-a', targetName: '排队' })
      claimTicket({ context: ctx, fileRel, sessionId: 's-b', targetName: '排队' })
      const storeFile = path.join(ws6.dataDir, '写票.json')
      const store = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
      const key = Object.keys(store.files)[0]
      store.files[key].waiting[0].at = new Date(Date.now() - WAITING_TTL_MS - 60_000).toISOString()
      fs.writeFileSync(storeFile, JSON.stringify(store, null, 2), 'utf8')
      claimTicket({ context: ctx, fileRel, sessionId: 's-c', targetName: '排队' })
      const after = JSON.parse(fs.readFileSync(storeFile, 'utf8'))
      t.eq(after.files[key].waiting.some((row) => row.sessionId === 's-b'), false, 'C6 过期排队项被清理')
      t.ok(after.files[key].waiting.some((row) => row.sessionId === 's-c'), 'C6 新会话仍能排队')
    } finally {
      ws6.cleanup()
    }

    /* ── C7：控制面 4/4（绑定与面板设置也不能落在工作区）────────────── */
    const ws7 = await makeWorkspace({ name: 'c7', docs: [] })
    try {
      const { withSubject } = await load('src/core/context.mjs')
      let bindErr = null
      try {
        withSubject({ sessionId: 's-c7', dataDir: path.join(ws7.cwd, '偷放的数据目录'), cwd: ws7.cwd })
      } catch (error) {
        bindErr = error
      }
      t.eq(bindErr?.code, 'CONTROL_DIR_UNSAFE', 'C7 绑定表的数据目录不能落在工作区')

      const settings = await load('src/panel-settings.mjs')
      settings.setSettingsStore(path.join(ws7.cwd, 'panel-settings.json'))
      let setErr = null
      try {
        settings.savePanelSettings(ws7.context.paths, { warnings: true })
      } catch (error) {
        setErr = error
      } finally {
        settings.setSettingsStore(null)
      }
      t.eq(setErr?.code, 'CONTROL_DIR_UNSAFE', 'C7 面板设置不能落在工作区')
    } finally {
      ws7.cleanup()
    }
  },
}
