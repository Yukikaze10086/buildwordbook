// 验收 C 组（工具面 19–25）+ 46/47 + 导出与错误码形状。
// 全部**从工具入口**跑（apply → register → execute），不走 core 直调。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText, fileName } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

const CAT = '种族与生命'
const WORLD = '世界观'

export const suite = {
  name: 'r3/验收C-工具面',
  layer: 'tools',
  kind: 'rewritten',
  batch: 'R3',
  async run(t) {
    /* ── 注册面：10 个工具、名字与技能 provider ───────────── */
    {
      const ws = await makeWorkspace({ name: 'boot' })
      try {
        // 假 ctx 故意让 ctx.dataDir / ctx.skills 裸读即抛（Cordis 语义）；
        // 这里能 boot 成功，本身就是“没有裸读未声明服务”的回归保护。
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        /**
       * 2026-11-30：旧名别名已摘除，只剩 19 个主名。
       * 断言"新名一个不少、旧名仍在（迁移期不断人）"。
       */
      const registered = plugin.order.slice().sort()
      const PRIMARY = [
        'wb_list', 'wb_search', 'wb_read', 'wb_brief', 'wb_sources', 'wb_lineage',
        'wb_draft_write', 'wb_draft_read', 'wb_write',
        'wb_move', 'wb_delete', 'wb_restore', 'wb_groups', 'wb_graph_link',
        'wb_export_book', 'wb_export_mindmap', 'wb_export_graph', 'wb_status', 'wb_validate',
      ].sort()
      for (const name of PRIMARY) t.includes(registered, name, `新名注册：${name}`)
      // 2.0 的旧名（wb_append / wb_export / wb_mindmap / wb_graph / wb_evolution）已在 2.2 摘除
      for (const legacy of ['wb_append', 'wb_export', 'wb_mindmap', 'wb_evolution']) {
        t.ok(!registered.includes(legacy), `旧名已摘除：${legacy}`)
      }
      t.eq(registered.length, 19, `共 19 个工具（全部主名；实际 ${registered.length}）`)
        t.eq(plugin.factories.length, 1, '技能 provider 注册了 1 次')
        t.eq(typeof plugin.factories[0], 'function', 'registerProvider 收到的是**工厂函数**（宿主契约）')
        t.eq(plugin.providers.length, 1, '工厂被调用后产出了 provider')
        const candidates = await plugin.providers[0].list()
        t.eq(candidates.candidates.map((c) => c.name), ['worldbook'], 'bundle 自带技能被 provider 发现')
        const definition = await plugin.providers[0].get(candidates.candidates[0])
        t.eq(definition.invocation, { modelInvocable: true, userInvocable: true }, '技能 invocation 必填且形状正确（2.0 踩过这个坑）')
        t.ok(definition.content.includes('wb_read'), '技能正文非空且提到工具名')
        for (const [name, definition2] of plugin.tools) {
          t.eq(definition2.parameters.type, 'object', `${name} 的 parameters 是标准 JSON Schema`)
          t.ok(definition2.output?.schema && typeof definition2.output.render === 'function', `${name} 有 output.schema 与 render`)
        }

        // skills 服务缺席时插件仍须激活（工具照旧），这是可选服务该有的降级
        const withoutSkills = await bootPlugin({ dataDir: ws.dataDir, withSkills: false })
        t.eq(withoutSkills.tools.size, 19, 'skills 服务缺席时 19 个工具照样注册（可选服务降级）')
        t.eq(withoutSkills.factories.length, 0, 'skills 缺席时不会尝试注册 provider')

        // 宿主提供 dataDir 服务（通过 inject 正常拿到）时也不炸
        const withService = await bootPlugin({ dataDir: ws.dataDir, withDataDirService: true })
        t.eq(withService.tools.size, 19, 'ctx.dataDir 通过 inject 提供时也能正常激活')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 19 / 20：读与续读 ──────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'read' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const longDetail = Array.from({ length: 500 }, (_, i) => `第 ${i + 1} 段：这是一段用来撑字数并验证续读的详情文字，长度大约三十个汉字。`).join('\n')
        const create = await plugin.call('wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', detail: longDetail }),
          reason: '长条目',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(create.ok, true, 'wb_write 成功')
        t.ok(create.data.sid, '回执带 sid')
        t.match(create.data.displayId, /^00-\d{2}-[0-9A-Z]{3}-[0-9A-Z]{6}$/, 'display_id 形状 组码-分类码-文件码-sid')

        const txt = fs.readFileSync(path.join(ws.paths.docs, fileName(CAT, '天使')), 'utf8').split('\n')
        const read = await plugin.call('wb_read', { detail: 'full', sid: create.data.sid, maxChars: 100000 }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(read.ok, true, 'wb_read ok')
        // 2026-11-27：markdown 只含正文，水印单独回 watermark 字段（以前水印拼在第一行，按行切片会吃掉标题）
        const body = read.data.markdown
        const lines = read.data.provenance.lines
        t.eq(body, txt.slice(lines[0] - 1, lines[1]).join('\n'), '验收19 wb_read 与 txt 区间逐字节一致')
        t.ok(read.data.markdown.startsWith('# '), 'markdown 第一行就是「# 条目名」（不再被水印占位）')
        t.match(read.data.watermark, /^<!-- 天使 · .* · rev \d+ · \d+\/\d+ 字 -->$/, '水印改由 watermark 字段给出')

        const big = await plugin.call('wb_read', { detail: 'full', sid: create.data.sid, maxChars: 6000 }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(big.data.provenance.truncated, true, '验收20 超 6000 字被截断')
        t.ok(big.data.provenance.nextRange?.start_line, '验收20 给了 nextRange')
        const rest = await plugin.call('wb_read', { detail: 'full', sid: create.data.sid, range: `${big.data.provenance.nextRange.start_line}-${lines[1]}` }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.ok(rest.data.markdown.length > 0, '验收20 第二次能续读')

        const children = await plugin.call('wb_read', { detail: 'children', sid: create.data.sid }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(children.data.has_children, false, 'detail:children 现算 has_children')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 21：同名两个子路径 → 候选，不猜 ────────────────── */
    {
      const ws = await makeWorkspace({ name: 'ambig' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        for (const subPath of [['世界法则'], ['世界起源']]) {
          const result = await plugin.call('wb_write', {
            action: 'create',
            target: { category: 'world', name: '天使', subPath },
            markdown: docText({ title: '天使' }),
            reason: '同名不同子路径',
          }, { cwd: ws.cwd, sessionId: ws.sessionId })
          t.eq(result.ok, true, `写入 ${subPath.join('｜')} 成功`)
        }
        const read = await plugin.call('wb_read', { detail: 'brief', category: 'world', name: '天使' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(read.ok, false, '验收21 同名多义不自动猜')
        t.eq(read.code, 'AMBIGUOUS', '验收21 回 AMBIGUOUS')
        t.eq(read.data.candidates.length, 2, '验收21 给 2 个候选')
        t.ok(read.data.candidates.every((candidate) => candidate.displayId && candidate.sid), '候选带 displayId 与 sid')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 22 / 23 / 24 / 25：图谱 ────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'graph', features: { graph: true, read: true, write: true, search: true, mindmap: false } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const ids = {}
        for (const name of ['天使', '东境', '示例']) {
          const result = await plugin.call('wb_write', {
            action: 'create',
            target: { category: 'species', name },
            markdown: docText({ title: name, detail: `${name} 与天使有关。` }),
            reason: '建三条',
          }, { cwd: ws.cwd, sessionId: ws.sessionId })
          ids[name] = result.data.sid
        }
        const bad = await plugin.call('wb_graph_link', { action: 'link', source: { sid: ids['天使'] }, target: { sid: ids['东境'] }, relation: { core: '不是关系' }, reason: '试错' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(bad.ok, false, '验收22 非法 core 被拒')
        t.eq(bad.code, 'INVALID_RELATION', '验收22 回 INVALID_RELATION')
        t.eq(bad.data.legal.length, 16, '验收22 给合法清单（16 条）')

        const linked = await plugin.call('wb_graph_link', { action: 'link', source: { sid: ids['天使'] }, target: { sid: ids['东境'] }, relation: { core: 'locates', label: '活动范围' }, reason: '天使在东境活动' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(linked.ok, true, '建边成功')
        const rebuilt = await plugin.call('wb_graph_link', { action: 'rebuild-mentions' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.ok(rebuilt.ok, '提及边重算成功')

        const without = await plugin.call('wb_export_graph', { action: 'query', sid: ids['天使'] }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(without.ok, true, '验收23 查询成功')
        t.eq(without.data.edges.some((edge) => edge.core === 'mentions'), false, '验收23 默认不含 mentions')
        const withMention = await plugin.call('wb_export_graph', { action: 'query', sid: ids['天使'], includeMention: true }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(withMention.data.edges.some((edge) => edge.core === 'mentions'), true, '验收23 includeMention:true 才带 mentions')

        // 删掉被提及的条目 → 重算后 script 边被清掉
        const readAngel = await plugin.call('wb_read', { detail: 'brief', sid: ids['天使'] }, { cwd: ws.cwd, sessionId: ws.sessionId })
        await plugin.call('wb_delete', { sid: ids['示例'], baseRev: 1, reason: '验收24 先删掉' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        const rebuilt2 = await plugin.call('wb_graph_link', { action: 'rebuild-mentions' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.ok(rebuilt2.ok, '验收24 重建图谱成功')
        const after = await plugin.call('wb_export_graph', { action: 'query', sid: ids['天使'], includeMention: true }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(after.data.edges.every((edge) => edge.core !== 'mentions' || edge.target !== ids['示例']), true, '验收24 已删条目的 script 边被清掉')
        t.ok(readAngel.ok, '验收23 读取正常')

        // 25：关掉某个能力 → FEATURE_DISABLED + hint 指向那个能力
        const featuresFile = ws.paths.features
        fs.writeFileSync(featuresFile, JSON.stringify({ graph: false, read: true, write: true, search: true, mindmap: false }, null, 2), 'utf8')
        const disabled = await plugin.call('wb_export_graph', { action: 'stats' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(disabled.code, 'FEATURE_DISABLED', '验收25 关掉 graph 后调用 → FEATURE_DISABLED')
        t.includes(disabled.hint, 'graph', '验收25 hint 指向被关的能力')
        const mindmap = await plugin.call('wb_export_mindmap', { format: 'html' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(mindmap.code, 'FEATURE_DISABLED', '验收37 关掉 mindmap → 不产出文件')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 46 / 47：变体与 @ts ────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'variant', features: { evolution: true, read: true, write: true, export: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const created = await plugin.call('wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', ts: '2026-01-02' }),
          reason: '带时间戳的引用',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(created.ok, true, '写入带 @ts 的条目')

        const db = await import(new URL('../../src/store/index.mjs', import.meta.url).href)
        void db
        const variant = await plugin.call('wb_write', {
          action: 'variant',
          target: { sid: created.data.sid },
          variant: { label: '另一种羽翼设定', rationale: '想对比情绪驱动与血统驱动', status: 'draft' },
          reason: '记一条并行想法',
        }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(variant.ok, true, '验收46 写 variant 成功')
        t.ok(variant.data.variantId, '验收46 回 variantId')

        const timeline = await plugin.call('wb_lineage', { sid: created.data.sid }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(timeline.ok, true, '验收46 时间线可读')
        t.eq(timeline.data.timeline.some((item) => item.source.startsWith('变体')), true, '验收46 时间线里能看到变体')
        t.eq(timeline.data.basis.sourceEvents >= 1, true, '验收47 source_events 有记录')
        t.eq(timeline.data.timeline.some((item) => String(item.at).startsWith('2026-01-02')), true, '验收47 事件时间取自 @ts（不是写入时刻）')
        t.eq(timeline.data.timeline[0].stage, '萌发', '阶段序列从「萌发」开始')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 导出：路径约束与"不动成品" ─────────────────────── */
    {
      // mindmap 自 2026-11-25 起属「高级功能，默认关」——这块要验导出，所以显式打开它。
      const ws = await makeWorkspace({ name: 'export', features: { read: true, search: true, write: true, export: true, mindmap: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '天使' }, markdown: docText({ title: '天使' }), reason: '导出用' }, { cwd: ws.cwd, sessionId: ws.sessionId })

        const noDir = await plugin.call('wb_export_book', { format: 'html' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(noDir.code, 'INVALID_CONTENT', '禁止默认 out/：不给 outDir 就报错')

        const outside = await plugin.call('wb_export_book', { format: 'html', outDir: '../外面' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(outside.code, 'INVALID_NAME', '禁止事项 16：outDir 必须在 成品/ 之内')

        const okExport = await plugin.call('wb_export_book', { format: 'html', outDir: '大肥鱼工作室/成品' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(okExport.ok, true, '导出成功')
        t.eq(okExport.data.path, '大肥鱼工作室/成品库/世界书.html', '回执只给路径')
        t.eq(okExport.data.entries, 1, '回条数')
        t.ok(!('html' in okExport.data), '回执里没有正文')

        const before = fs.statSync(path.join(ws.paths.results, '世界书.html'))
        const brokenPath = path.join(ws.paths.docs, fileName(CAT, '坏篇'))
        fs.writeFileSync(brokenPath, '这不是条目文档\n', 'utf8')
        const blocked = await plugin.call('wb_export_book', { format: 'html', outDir: '大肥鱼工作室/成品' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(blocked.code, 'INVALID_CONTENT', '校验不过 → INVALID_CONTENT')
        const after = fs.statSync(path.join(ws.paths.results, '世界书.html'))
        t.eq(after.mtimeMs, before.mtimeMs, '校验不过时已有成品的 mtime 不动')
        t.eq(after.size, before.size, '校验不过时已有成品的字节不动')

        fs.unlinkSync(brokenPath)
        for (const format of ['json', 'markdown']) {
          const result = await plugin.call('wb_export_book', { format, outDir: '大肥鱼工作室/成品' }, { cwd: ws.cwd, sessionId: ws.sessionId })
          t.eq(result.ok, true, `导出 ${format} 成功`)
        }
        const mindmap = await plugin.call('wb_export_mindmap', { format: 'html' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(mindmap.ok, true, '导图导出成功')
        t.ok(mindmap.data.nodes >= 2, '导图回节点数')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 统一回执形状与"禁止静默忽略入参" ───────────────── */
    {
      const ws = await makeWorkspace({ name: 'receipt' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const notFound = await plugin.call('wb_read', { detail: 'full', category: 'species', name: '不存在' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(notFound.ok, false, 'NOT_FOUND 是失败回执')
        t.eq(notFound.code, 'NOT_FOUND', '回 NOT_FOUND')
        t.ok(notFound.data.provenance, '带 provenance')
        t.ok(notFound.hint, '带 hint（下一步）')
        t.ok(Array.isArray(notFound.warnings), 'warnings 永远是数组')

        const badFields = await plugin.call('wb_read', { detail: 'full', category: 'species', name: '天使', fields: { 简介: true } }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(badFields.code, 'INVALID_CONTENT', '§8 禁止静默忽略入参：fields 传对象被显式拒绝')

        const badCategory = await plugin.call('wb_write', { action: 'create', target: { category: '不存在', name: 'x' }, markdown: '# x\n简介：y', reason: '试错' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(badCategory.code, 'INVALID_NAME', '非法分类被拒')

        const noReason = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: 'x' }, markdown: '# x\n简介：y' }, { cwd: ws.cwd, sessionId: ws.sessionId })
        t.eq(noReason.code, 'INVALID_CONTENT', '缺 reason 被拒')
      } finally {
        ws.cleanup()
      }
    }
  },
}
