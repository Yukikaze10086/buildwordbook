// 动作矩阵（2026-11-27 目标第 4 轮）：把**每个工具的每个公开动作**都真跑一遍。
//
// 为什么需要：r12 只保证"工具被调用过一次"，而多数工具是多动作的（wb_write 5 个、
// wb_move 3 个、wb_groups 4 个、导出 3 个格式、lineage 4 个动作…）。动作级坏掉时
// 工具级覆盖率完全看不出来 —— 这套就是逐动作点灯。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

export const suite = {
  name: 'r13/动作矩阵（每个工具的每个动作都可用）',
  layer: 'tools',
  kind: 'new',
  batch: 'R13',
  async run(t) {
    const ws = await makeWorkspace({ name: 'action-matrix' })
    try {
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: true, evolution: true, validate: true }),
        'utf8',
      )

      const plugin = await bootPlugin({ dataDir: ws.dataDir })
      const at = { cwd: ws.cwd, sessionId: ws.sessionId }
      const call = (tool, args) => plugin.call(tool, args, at)
      const ok = async (label, tool, args) => {
        const res = await call(tool, args)
        t.eq(res?.ok, true, label)
        return res
      }
      const expectCode = async (label, tool, args, code) => {
        const res = await call(tool, args)
        t.eq(res?.code, code, label)
        return res
      }

      /* ── wb_status / wb_list / wb_search ── */
      await ok('wb_status', 'wb_status', {})
      await ok('wb_list', 'wb_list', {})
      await ok('wb_search{content}', 'wb_search', { q: '矩阵', mode: 'content' })
      await ok('wb_search{index}', 'wb_search', { mode: 'index' })

      /* ── wb_draft_write 三个模式 + wb_draft_read ── */
      await ok('wb_draft_write{create}', 'wb_draft_write', { name: '矩阵草稿', text: '# 草稿\n- 一' })
      await ok('wb_draft_write{append}', 'wb_draft_write', { name: '矩阵草稿', mode: 'append', text: '\n- 二' })
      await ok('wb_draft_write{replace}', 'wb_draft_write', { name: '矩阵草稿', mode: 'replace', text: '# 草稿（重写）\n- 三' })
      await ok('wb_draft_read{list}', 'wb_draft_read', {})
      await ok('wb_draft_read{one}', 'wb_draft_read', { name: '矩阵草稿' })

      /* ── wb_write 五个动作 ── */
      const a = await ok('wb_write{create}', 'wb_write', {
        action: 'create',
        target: { category: 'species', name: '矩阵甲' },
        markdown: docText({ title: '矩阵甲', detail: '甲的说明。' }),
        reason: '建甲',
      })
      const b = await ok('wb_write{create 第二条}', 'wb_write', {
        action: 'create',
        target: { category: 'species', name: '矩阵乙' },
        markdown: docText({ title: '矩阵乙', detail: '乙的说明。' }),
        reason: '建乙',
      })
      const readA = await call('wb_read', { detail: 'brief', sid: a.data.sid })
      await ok('wb_write{update 顶层 sid}', 'wb_write', {
        action: 'update',
        sid: a.data.sid,
        baseRev: readA.data.rev,
        markdown: docText({ title: '矩阵甲', detail: '甲改过了。' }),
        reason: '改甲',
      })
      const beforeSection = await call('wb_read', { detail: 'brief', sid: a.data.sid })
      await ok('wb_write{section 顶层 sid}', 'wb_write', {
        action: 'section',
        sid: a.data.sid,
        baseRev: beforeSection.data.rev,
        anchor: '详情',
        markdown: '甲的分节补充。',
        reason: '补分节',
      })
      // 不带 baseRev 的 section 必须被 rev 纪律挡住（防止"悄悄覆盖别人刚写的内容"）
      const sectionNoRev = await call('wb_write', { action: 'section', sid: a.data.sid, anchor: '详情', markdown: '故意不带宽', reason: '试' })
      t.eq(sectionNoRev.code, 'REV_CONFLICT', 'section 不带 baseRev → REV_CONFLICT')
      await ok('wb_write{append}', 'wb_write', { action: 'append', sid: a.data.sid, markdown_text: '追加一句。', reason: '追加' })
      const variant = await ok('wb_write{variant 新建}', 'wb_write', {
        action: 'variant',
        target: { sid: a.data.sid },
        variant: { label: '另一种设定', rationale: '备选' },
      })
      await ok('wb_write{variant 推进}', 'wb_write', {
        action: 'variant',
        variantId: variant.data.variantId,
        variant: { status: 'adopted' },
        reason: '采纳',
      })

      /* ── wb_read / wb_brief ── */
      await ok('wb_read{full}', 'wb_read', { detail: 'full', sid: a.data.sid })
      await ok('wb_brief{names}', 'wb_brief', { names: ['矩阵甲', '矩阵乙'] })
      await ok('wb_brief{scene}', 'wb_brief', { scene: '矩阵甲与矩阵乙', depth: 0, budgetTokens: 200 })

      /* ── wb_move 三个动作 ── */
      const briefA = await call('wb_read', { detail: 'brief', sid: a.data.sid })
      await ok('wb_move{move 改名}', 'wb_move', { action: 'move', sid: a.data.sid, baseRev: briefA.data.rev, newName: '矩阵甲改', reason: '改名' })
      const c = await ok('建一条待搬', 'wb_write', {
        action: 'create',
        target: { category: 'artifact', name: '矩阵丙' },
        markdown: docText({ title: '矩阵丙', detail: '丙。' }),
        reason: '建丙',
      })
      await ok('wb_move{move-batch}', 'wb_move', {
        action: 'move-batch',
        targets: [{ sid: c.data.sid, baseRev: c.data.rev, category: 'world' }],
        reason: '批量改分类',
      })
      /**
       * 2026-12-07 P0：文档/schema 一直写 newCategory，实现曾只读 category，
       * 传旧名会 `NO_CHANGE + ok:true`（文件不动）。这里钉住"旧名真的能换分类 + 有 LEGACY_ARG 警告"。
       */
      const legacyOne = await ok('建一条待旧名换分类', 'wb_write', {
        action: 'create',
        target: { category: 'artifact', name: '矩阵戊' },
        markdown: docText({ title: '矩阵戊', detail: '戊。' }),
        reason: '建戊',
      })
      const legacyOneBrief = await call('wb_read', { detail: 'brief', sid: legacyOne.data.sid })
      const legacyMoved = await ok('wb_move{move + newCategory}', 'wb_move', {
        action: 'move',
        sid: legacyOne.data.sid,
        baseRev: legacyOneBrief.data.rev,
        newCategory: 'world',
        reason: '旧名换分类',
      })
      t.eq(legacyMoved.data.file.includes('世界观'), true, `newCategory 真的换到世界观分类（file=${legacyMoved.data.file}）`)
      t.eq(
        (legacyMoved.data.warnings ?? []).some((warning) => warning.code === 'LEGACY_ARG'),
        true,
        'newCategory 给出 LEGACY_ARG 警告（不再静默）',
      )
      const legacyBatch = await ok('建一条待批量旧名', 'wb_write', {
        action: 'create',
        target: { category: 'artifact', name: '矩阵己' },
        markdown: docText({ title: '矩阵己', detail: '己。' }),
        reason: '建己',
      })
      const legacyBatchBrief = await call('wb_read', { detail: 'brief', sid: legacyBatch.data.sid })
      await ok('wb_move{move-batch + newCategory}', 'wb_move', {
        action: 'move-batch',
        targets: [{ sid: legacyBatch.data.sid, baseRev: legacyBatchBrief.data.rev, newCategory: 'history' }],
        reason: '批量旧名换分类',
      })
      const dup = await ok('建一条待合并', 'wb_write', {
        action: 'create',
        target: { category: 'species', name: '矩阵丁' },
        markdown: docText({ title: '矩阵丁', detail: '丁的标准说明。' }),
        reason: '建丁',
      })
      const src = await ok('建一条重复', 'wb_write', {
        action: 'create',
        target: { category: 'species', name: '矩阵丁重复' },
        markdown: docText({ title: '矩阵丁重复', detail: '丁的重复说明。' }),
        reason: '建重复',
      })
      const dupBrief = await call('wb_read', { detail: 'brief', sid: dup.data.sid })
      await ok('wb_move{merge}', 'wb_move', {
        action: 'merge',
        target: { sid: dup.data.sid },
        sources: [{ sid: src.data.sid }],
        baseRev: dupBrief.data.rev,
        reason: '合并重复',
      })

      /* ── wb_graph_link 三个动作 ── */
      await ok('wb_graph_link{link}', 'wb_graph_link', {
        action: 'link',
        source: { sid: a.data.sid },
        target: { sid: b.data.sid },
        relation: { core: 'part-of', label: '上位' },
        reason: '建边',
      })
      await ok('wb_graph_link{unlink}', 'wb_graph_link', {
        action: 'unlink',
        source: { sid: a.data.sid },
        target: { sid: b.data.sid },
        relation: { core: 'part-of', label: '上位' },
      })
      await ok('wb_graph_link{rebuild-mentions}', 'wb_graph_link', { action: 'rebuild-mentions' })

      /* ── wb_groups 四个动作 ── */
      await ok('wb_groups{list}', 'wb_groups', { action: 'list' })
      const group = await ok('wb_groups{create}', 'wb_groups', { action: 'create', name: '矩阵卷' })
      const gid = group.data?.created?.gid ?? group.data?.gid
      t.eq(typeof gid, 'string', 'create 回执里有新组 gid')
      await ok('wb_groups{rename}', 'wb_groups', { action: 'rename', gid, name: '矩阵卷改' })
      await ok('wb_groups{archive}', 'wb_groups', { action: 'archive', gid, reason: '收起来' })

      /* ── wb_delete 软删 + 强制级联 + wb_restore ── */
      const victim = await ok('建待删', 'wb_write', {
        action: 'create',
        target: { category: 'history', name: '矩阵待删' },
        markdown: docText({ title: '矩阵待删', detail: 'x' }),
        reason: '建待删',
      })
      await ok('wb_delete{soft}', 'wb_delete', { sid: victim.data.sid, baseRev: victim.data.rev, reason: '软删' })
      await ok('wb_restore', 'wb_restore', { sid: victim.data.sid, reason: '恢复' })
      await expectCode('wb_restore{没删过} 被拒', 'wb_restore', { sid: victim.data.sid, reason: '再恢复一次' }, 'INVALID_CONTENT')

      const parent = await ok('建带子条目', 'wb_write', {
        action: 'create',
        target: { category: 'world', name: '矩阵父' },
        markdown: docText({ title: '矩阵父', detail: '父。', children: [{ title: '子节', detail: '子的内容。' }] }),
        reason: '建父',
      })
      const parentBrief = await call('wb_read', { detail: 'brief', sid: parent.data.sid })
      await expectCode('wb_delete{cascade 需 force}', 'wb_delete', { sid: parent.data.sid, baseRev: parentBrief.data.rev, reason: '删父' }, 'HAS_CHILDREN')
      await ok('wb_delete{force}', 'wb_delete', { sid: parent.data.sid, baseRev: parentBrief.data.rev, force: true, reason: '级联删' })

      /* ── 导出：三种格式 ── */
      for (const format of ['html', 'json', 'markdown']) {
        await ok(`wb_export_book{${format}}`, 'wb_export_book', { format, outDir: '大肥鱼工作室/成品' })
      }
      for (const format of ['html', 'md', 'json']) {
        await ok(`wb_export_mindmap{${format}}`, 'wb_export_mindmap', { format })
      }
      await ok('wb_export_graph{export}', 'wb_export_graph', { action: 'export' })
      await ok('wb_export_graph{query}', 'wb_export_graph', { action: 'query', sid: a.data.sid, depth: 1 })
      await ok('wb_export_graph{stats}', 'wb_export_graph', { action: 'stats' })

      /* ── wb_lineage 四个动作 ── */
      await ok('wb_lineage{timeline}', 'wb_lineage', { sid: a.data.sid })
      await ok('wb_lineage{history}', 'wb_lineage', { sid: a.data.sid, action: 'history' })
      await ok('wb_lineage{revision}', 'wb_lineage', { sid: a.data.sid, action: 'revision', rev: 1 })
      /**
       * wb_lineage{all}（**不带 out**）= 把整库台账倒进上下文。
       * 2026-12-01 起这一形态归代理层门禁：agent 没有钥匙时回 NEEDS_KEY，
       * 提示它改用结构化入口，或带 out 落文件（下一行就是那条路）。
       * 动作本身仍然可用 —— 这里两种形态都点灯，覆盖不减。
       */
      await expectCode('wb_lineage{all} 整读台账被门禁拦', 'wb_lineage', { action: 'all' }, 'NEEDS_KEY')
      await ok('wb_lineage{导出}', 'wb_lineage', { out: '大肥鱼工作室/成品库/演变时间线.md', all: true })

      /* ── wb_validate 三种用法 ── */
      await ok('wb_validate{chapter}', 'wb_validate', { scope: 'chapter' })
      await ok('wb_validate{entry}', 'wb_validate', { scope: 'entry', sid: a.data.sid })
      await ok('wb_validate{text 预检}', 'wb_validate', { scope: 'chapter', text: docText({ title: '预检条目', detail: '预检内容。' }) })

      /* ── wb_sources ── */
      await ok('wb_sources{list}', 'wb_sources', { action: 'list' })
      await ok('wb_sources{check}', 'wb_sources', { action: 'check', path: '大肥鱼仓库/投递/不存在.txt' })
    } finally {
      ws.cleanup()
    }
  },
}
