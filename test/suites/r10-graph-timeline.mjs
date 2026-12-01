// 图谱与时间线的边界（2026-11-27 目标第 3 轮）：
//   多跳（depth 1 vs 2）、提及边（默认不进视图、可显式包含）、对称关系（两侧都能解）、
//   多条目混排时间线、@ts 事件时间、修订取版与越界、演变 Markdown 导出。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace } from '../support/workspace.mjs'

const doc = (name, detail, extra = '') => `# ${name}\n\n简介：${detail}\n\n详情：${detail}\n${extra}`

export const suite = {
  name: 'r10/图谱与时间线边界（多跳 · 提及 · 对称 · 多条目 · 取版）',
  layer: 'panel',
  kind: 'new',
  batch: 'R10',
  async run(t) {
    const ws = await makeWorkspace({ name: 'graph-timeline-edges' })
    try {
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: true, evolution: true, validate: true }),
        'utf8',
      )

      const { contextForExec } = await import('../../src/core/context.mjs')
      const { commitEntry } = await import('../../src/core/write.mjs')
      const { linkRelation, unlinkRelation, queryGraph, graphStats, recomputeMentions } = await import('../../src/core/graph.mjs')
      const { revisionHistory, revisionDetail, evolutionTimeline, exportEvolutionMarkdown } = await import('../../src/core/evolution.mjs')

      const ctx = contextForExec(
        { agent: { session: { header: { id: ws.sessionId, cwd: ws.cwd } } } },
        { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' },
        { mode: 'rw' },
      )

      // 甲 → 乙 → 丙（链），甲 与 丁 对称关系
      const a = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '甲一' }, markdown: doc('甲一', '甲一提到丙三。', '\n@ts=2026-01-05 甲一的第一件事\n'), reason: '建甲' })
      const b = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '乙二' }, markdown: doc('乙二', '乙二是中间人。'), reason: '建乙' })
      const c = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '丙三' }, markdown: doc('丙三', '丙三在链尾。'), reason: '建丙' })
      const d = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '丁四' }, markdown: doc('丁四', '丁四与甲一对称。'), reason: '建丁' })

      linkRelation(ctx, { source: { sid: a.sid }, target: { sid: b.sid }, relation: { core: 'part-of', label: '上位' }, reason: '甲→乙' })
      linkRelation(ctx, { source: { sid: b.sid }, target: { sid: c.sid }, relation: { core: 'part-of', label: '上位' }, reason: '乙→丙' })
      linkRelation(ctx, { source: { sid: a.sid }, target: { sid: d.sid }, relation: { core: 'aligns', label: '同盟' }, reason: '甲↔丁' })

      /* ── 多跳 ── */
      const oneHop = queryGraph(ctx, { sid: a.sid, depth: 1 })
      const oneHopNames = (oneHop.nodes ?? []).map((node) => node.name)
      t.includes(oneHopNames, '乙二', '一跳能到乙二')
      t.eq(oneHopNames.includes('丙三'), false, '一跳不到丙三')

      const twoHop = queryGraph(ctx, { sid: a.sid, depth: 2 })
      const twoHopNames = (twoHop.nodes ?? []).map((node) => node.name)
      t.includes(twoHopNames, '丙三', '两跳能到丙三')
      t.ok((twoHop.edges ?? []).length >= 2, `两跳带回 ≥2 条边（实际 ${(twoHop.edges ?? []).length}）`)

      /* ── 提及边：默认不进视图，显式可包含 ── */
      recomputeMentions(ctx)
      const stats = graphStats(ctx)
      t.eq(stats.byCore?.mentions >= 1, true, `重算提及后 mentions ≥1（实际 ${stats.byCore?.mentions}）`)
      const noMention = queryGraph(ctx, { sid: a.sid, depth: 1 })
      t.eq((noMention.edges ?? []).some((edge) => edge.core === 'mentions'), false, '默认视图不含提及边')
      const withMention = queryGraph(ctx, { sid: a.sid, depth: 1, includeMention: true })
      t.eq((withMention.edges ?? []).some((edge) => edge.core === 'mentions'), true, 'includeMention 时带提及边')

      /* ── 对称关系：从任意一侧解除都生效 ── */
      const alignsBefore = graphStats(ctx).byCore?.aligns ?? 0
      unlinkRelation(ctx, { source: { sid: d.sid }, target: { sid: a.sid }, relation: { core: 'aligns', label: '同盟' } })
      const alignsAfter = graphStats(ctx).byCore?.aligns ?? 0
      t.eq(alignsAfter, alignsBefore - 1, `对称关系从丁一侧解除也生效（${alignsBefore} → ${alignsAfter}）`)

      /* ── 多条目时间线 + @ts 事件 ── */
      const e = commitEntry(ctx, { action: 'create', target: { category: 'history', name: '乙二纪事' }, markdown: doc('乙二纪事', '乙二的纪事。', '\n@ts=2026-02-10 乙二的第二件事\n'), reason: '建乙纪事' })
      const allTimeline = evolutionTimeline(ctx, { all: true })
      const mentionNames = JSON.stringify(allTimeline).match(/甲一|乙二纪事/g) ?? []
      t.ok(mentionNames.length >= 2, '全库时间线里出现多个条目的事件')
      const ats = (allTimeline.timeline ?? []).map((item) => String(item.at))
      t.eq(ats.slice().sort((x, y) => x.localeCompare(y)), ats, '全库时间线按 at 升序')
      t.eq(ats.some((at) => at.startsWith('2026-01-05')), true, '@ts 事件时间被采用（甲）')
      t.eq(ats.some((at) => at.startsWith('2026-02-10')), true, '@ts 事件时间被采用（乙纪事）')

      /* ── 修订取版 / 越界 ── */
      const rev1 = commitEntry(ctx, { action: 'create', target: { category: 'history', name: '取版测试' }, markdown: doc('取版测试', '第一版。'), reason: '建' })
      const row = ctx.db.prepare('SELECT current_rev FROM entries WHERE sid=?').get(rev1.sid)
      commitEntry(ctx, { action: 'update', target: { sid: rev1.sid }, baseRev: row.current_rev, markdown: doc('取版测试', '第二版。'), reason: '二版' })
      const history = revisionHistory(ctx, { sid: rev1.sid })
      t.ok((history.total ?? history.list?.length ?? 0) >= 2, '取版测试有 ≥2 版')
      const first = revisionDetail(ctx, { sid: rev1.sid, rev: 1 })
      t.includes(JSON.stringify(first), '第一版', '能取回第 1 版')
      let outOfRange = null
      try {
        revisionDetail(ctx, { sid: rev1.sid, rev: 99 })
      } catch (error) {
        outOfRange = error
      }
      t.eq(outOfRange?.code, 'NOT_FOUND', '不存在的版本号回 NOT_FOUND（不静默返回第一版）')

      /* ── 演变 Markdown 导出 ── */
      const exported = exportEvolutionMarkdown(ctx, { out: '大肥鱼工作室/成品库/演变时间线.md', all: true })
      const exportPath = path.join(ws.cwd, exported.path ?? '大肥鱼工作室/成品库/演变时间线.md')
      t.eq(fs.existsSync(exportPath), true, '演变时间线 Markdown 已导出')
      const text = fs.readFileSync(exportPath, 'utf8')
      t.includes(text, '演变时间线', '导出内容带标题')
      t.includes(text, '甲一', '导出内容含条目甲一的事件')
      void e
    } finally {
      ws.cleanup()
    }
  },
}
