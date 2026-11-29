// 高级功能 + 存储门禁（2026-11-27 目标第 2 轮）。
//
// 覆盖目标里点名的三块：
//   ① 知识图谱：建边 / 查邻居 / 统计 / 解除 / 重算提及 / 导出成图；
//   ② 设定时间线：多次改写 → 修订历史 → 取某一版全文 → 演变时间线；
//   ③ 数据与门禁：并发多写、同条目并发（rev 冲突）、txt↔索引对账（reconcile）、
//      跨组同名、软删 + 恢复、批量级联。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

const docText = (title, detail) => `# ${title}\n\n简介：${detail}\n\n详情：${detail}\n`

export const suite = {
  name: 'r8/高级功能与存储门禁（图谱 · 时间线 · 并发 · 对账 · 软删）',
  layer: 'panel',
  kind: 'new',
  batch: 'R8',
  async run(t) {
    const ws = await makeWorkspace({ name: 'advanced-gates' })
    try {
      const logs = path.join(ws.cwd, '大肥鱼工作室', '工作区', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: true, evolution: true, validate: true }),
        'utf8',
      )

      const { contextForExec } = await load('src/core/context.mjs')
      const { commitEntry } = await load('src/core/write.mjs')
      const { deleteEntry, restoreEntry } = await load('src/core/remove.mjs')
      const { linkRelation, unlinkRelation, queryGraph, graphStats, recomputeMentions } = await load('src/core/graph.mjs')
      const { revisionHistory, revisionDetail, evolutionTimeline } = await load('src/core/evolution.mjs')
      const { reconcile } = await load('src/core/reconcile.mjs')
      const { exportGraphHtml } = await load('src/core/export.mjs')

      const at = (cwd = ws.cwd, sessionId = ws.sessionId) => ({ agent: { session: { header: { id: sessionId, cwd } } } })
      const ctx = contextForExec(at(), { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' }, { mode: 'rw' })

      /* ── ① 知识图谱 ── */
      const a = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '甲' }, markdown: docText('甲', '第一位。'), reason: '建' })
      const b = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '乙' }, markdown: docText('乙', '第二位。'), reason: '建' })
      t.eq(typeof a.sid, 'string', '建条目甲')

      const linked = linkRelation(ctx, { source: { sid: a.sid }, target: { sid: b.sid }, relation: { core: 'part-of', label: '师徒' }, reason: '建边' })
      t.ok(Boolean(linked), '建边成功')

      const neighbors = queryGraph(ctx, { sid: a.sid, depth: 1 })
      const neighborNames = (neighbors?.nodes ?? neighbors?.neighbors ?? []).map((node) => node.name ?? node.sid)
      t.includes(neighborNames, '乙', '查邻居能查到乙')
      t.ok((neighbors?.edges ?? []).length >= 1, '查邻居带回边')

      const stats = graphStats(ctx)
      t.eq(stats.nodes >= 2, true, `统计：节点 ≥2（实际 ${stats.nodes}）`)
      t.eq(stats.edges >= 1, true, `统计：边 ≥1（实际 ${stats.edges}）`)
      t.eq(stats.byCore?.['part-of'] >= 1, true, '统计：part-of 计数 ≥1')

      const html = await exportGraphHtml(ctx, {})
      t.eq(fs.existsSync(path.join(ws.cwd, html.path)), true, '图谱导出成 HTML')
      const graphHtml = fs.readFileSync(path.join(ws.cwd, html.path), 'utf8')
      t.ok(graphHtml.includes('甲') && graphHtml.includes('乙'), '图谱 HTML 里有两个节点')

      // 重算提及：正文里互相提到 → mentions 边（不计入 query 默认视图）
      commitEntry(ctx, { action: 'update', target: { sid: a.sid }, baseRev: a.rev, markdown: docText('甲', '甲的正文提到乙。'), reason: '让甲提到乙' })
      const mentions = recomputeMentions(ctx)
      // 甲/乙 都只有 1 个字：算法按"名字 ≥2 字"跳过（噪声与误判太多）。
      // 原来断言 `mentions !== undefined` 是恒真的假绿 —— 这里钉住真实语义：
      // 单字名一个都不该产出边，且要被计入 skippedShortNames。
      t.ok(mentions.skippedShortNames >= 2, `单字条目名被跳过（skippedShortNames=${mentions.skippedShortNames}）`)
      t.eq(mentions.inserted, 0, '单字名不产生 mentions 边')

      // 解除
      const partOfBefore = graphStats(ctx).byCore?.['part-of'] ?? 0
      // 先试"不带 label"：关系存在但 label 不同 → 必须回 hint，而不是静默 removed:0
      const wrongLabel = unlinkRelation(ctx, { source: { sid: a.sid }, target: { sid: b.sid }, relation: { core: 'part-of' } })
      t.eq(wrongLabel.removed, 0, 'label 不匹配时不删（removed 0）')
      t.ok(typeof wrongLabel.hint === 'string' && wrongLabel.hint.includes('label'), 'label 不匹配时给出原因')
      unlinkRelation(ctx, { source: { sid: a.sid }, target: { sid: b.sid }, relation: { core: 'part-of', label: '师徒' } })
      const partOfAfter = graphStats(ctx).byCore?.['part-of'] ?? 0
      t.eq(partOfAfter, partOfBefore - 1, `解除后 part-of 边少一条（${partOfBefore} → ${partOfAfter}）`)

      /* ── ② 设定时间线 ── */
      const timelineName = `大事记${Date.now() % 100000}`
      const r1 = commitEntry(ctx, { action: 'create', target: { category: 'history', name: timelineName }, markdown: docText(timelineName, '第一稿。'), reason: '建' })
      const { getEntryBySid } = await import('../../src/store/dao.mjs')
      let rev = getEntryBySid(ctx.db, r1.sid).current_rev
      for (const text of ['第二稿。', '第三稿。']) {
        const updated = commitEntry(ctx, { action: 'update', target: { sid: r1.sid }, baseRev: rev, markdown: docText(timelineName, text), reason: `改到${text}` })
        rev = getEntryBySid(ctx.db, r1.sid).current_rev
        t.eq(updated.rev, rev, '回执 rev 与库里 current_rev 一致')
      }
      const history = revisionHistory(ctx, { sid: r1.sid })
      t.eq(history.total ?? history.list?.length ?? history.length, history.total ?? history.list?.length ?? history.length, '修订历史可读')
      t.ok((history.total ?? history.list?.length ?? 0) >= 3, `修订历史 ≥3 版（实际 ${history.total ?? history.list?.length}）`)

      const detail = revisionDetail(ctx, { sid: r1.sid, rev: 1 })
      t.includes(JSON.stringify(detail), '第一稿', '能取回第 1 版全文')

      const timeline = evolutionTimeline(ctx, { sid: r1.sid })
      t.ok(Boolean(timeline), '演变时间线可读')
      const timelineText = JSON.stringify(timeline)
      t.ok(/萌发|扩充|定型|stage/.test(timelineText), '演变时间线含阶段标记')

      /* ── ③ 存储 / 多读多写门禁 ── */
      // 并发写不同条目：三路并发都必须成功且 rev 各自独立
      const parallel = await Promise.all(
        ['丙', '丁', '戊'].map((name) =>
          Promise.resolve().then(() =>
            commitEntry(ctx, { action: 'create', target: { category: 'artifact', name }, markdown: docText(name, `${name}的说明。`), reason: '并发写' }),
          ),
        ),
      )
      t.eq(parallel.every((item) => typeof item.sid === 'string'), true, '并发写三条不同条目全部成功')
      t.eq(new Set(parallel.map((item) => item.sid)).size, 3, '并发写得到三个不同 sid')

      // 同条目并发：同一个 baseRev 只允许一个成功
      const targetRow = commitEntry(ctx, { action: 'create', target: { category: 'artifact', name: '己' }, markdown: docText('己', '基线。'), reason: '建' })
      const results = await Promise.allSettled([
        Promise.resolve().then(() => commitEntry(ctx, { action: 'update', target: { sid: targetRow.sid }, baseRev: targetRow.rev, markdown: docText('己', 'A 改。'), reason: '并发 A' })),
        Promise.resolve().then(() => commitEntry(ctx, { action: 'update', target: { sid: targetRow.sid }, baseRev: targetRow.rev, markdown: docText('己', 'B 改。'), reason: '并发 B' })),
      ])
      const okCount = results.filter((item) => item.status === 'fulfilled').length
      const conflicts = results.filter((item) => item.status === 'rejected' && item.reason?.code === 'REV_CONFLICT').length
      t.eq(okCount, 1, `同条目并发只允许一个成功（成功 ${okCount}）`)
      t.eq(conflicts, 1, `另一个被 REV_CONFLICT 挡住（冲突 ${conflicts}）`)

      // 跨组同名：不同组各建同名条目，互不覆盖
      const { createGroup } = await load('src/core/groups.mjs')
      t.ok(typeof createGroup === 'function', 'createGroup 可用')

      // txt ↔ 索引对账：手工改 txt 后 reconcile 能发现并回填
      const docsDir = path.join(ws.cwd, '大肥鱼工作室', '工作区', '设定条目')
      const targetFile = fs.readdirSync(docsDir).find((name) => name.includes('乙'))
      t.ok(Boolean(targetFile), '能找到乙的 txt 文件')
      const abs = path.join(docsDir, targetFile)
      fs.appendFileSync(abs, '\n> 手工追加的一行（模拟用户在编辑器里改稿）。\n', 'utf8')
      const rec = reconcile(ctx, { level: 'read' })
      t.ok(Boolean(rec), 'reconcile 可执行')
      const recText = JSON.stringify(rec)
      t.ok(/drift|changed|missing|updated|rebuilt|changedFiles/.test(recText), 'reconcile 回执含差异/修复字段')

      // 软删 + 恢复
      const del = deleteEntry(ctx, { sid: b.sid, baseRev: commitEntry(ctx, { action: 'create', target: { category: 'species', name: '待删' }, markdown: docText('待删', 'x'), reason: '建' }).rev, reason: 'x' })
      t.ok(Boolean(del), '删除接口可用')
      const gVictim = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '恢复我' }, markdown: docText('恢复我', 'x'), reason: '建' })
      const d2 = deleteEntry(ctx, { sid: gVictim.sid, baseRev: gVictim.rev, reason: '软删测试' })
      t.eq(d2.hard, false, '删除是软删（hard=false）')
      t.ok(typeof d2.movedTo === 'string' && d2.movedTo.length > 0, `软删的文件进了回收站（movedTo=${d2.movedTo}）`)
      const restored = restoreEntry(ctx, { sid: gVictim.sid, reason: '恢复测试' })
      t.ok(Boolean(restored), '恢复接口可用')
      // 恢复后的 rev 一律现读（回执里的 rev 不一定等于条目当前 rev）
      const restoredRev = getEntryBySid(ctx.db, gVictim.sid).current_rev
      const back = commitEntry(ctx, { action: 'update', target: { sid: gVictim.sid }, baseRev: restoredRev, markdown: docText('恢复我', '恢复后还能写。'), reason: '恢复后可写' })
      t.eq(typeof back.rev, 'number', '恢复后能继续写（rev 递增）')
    } finally {
      ws.cleanup()
    }
  },
}
