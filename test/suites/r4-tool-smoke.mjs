// 全工具冒烟（常驻）：18 个主名 + 5 个旧名别名，**逐个真调一次**。
//
// 为什么需要这个套件：矩阵 v2 之后工具数量翻倍，单元测试各自覆盖片段，
// 但"有没有哪个工具连调都调不通"需要一条总闸。这里不验语义细节（那些在各自套件里），
// 只验一件事：**每一个注册的工具都能被调用并返回成功**。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

export const suite = {
  name: 'r4/全工具冒烟（18 主名 + 5 别名）',
  layer: 'tools',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    const ws = await makeWorkspace({ name: 'smoke-matrix' })
    try {
      // 打开全部能力，否则测到的是 FEATURE_DISABLED
      const logs = path.join(ws.cwd, '大肥鱼工作室', '工作区', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: true, evolution: true, validate: true }),
        'utf8',
      )

      const plugin = await bootPlugin({ dataDir: ws.dataDir })
      const at = { cwd: ws.cwd, sessionId: ws.sessionId }
      const call = (tool, args) => plugin.call(tool, args, at)

      /* ── 读 ── */
      const status = await call('wb_status', {})
      t.eq(status.ok, true, 'wb_status 可调用')
      const listBefore = await call('wb_list', {})
      t.eq(listBefore.ok, true, 'wb_list 可调用（空书也回得出来）')

      /* ── 草稿 ── */
      const draftWrite = await call('wb_draft_write', { name: '冒烟-拆解', text: '# 拆解\n- 甲\n- 乙' })
      t.eq(draftWrite.ok, true, 'wb_draft_write 可调用')
      const draftList = await call('wb_draft_read', {})
      t.eq(draftList.ok, true, 'wb_draft_read 列清单')
      const draftOne = await call('wb_draft_read', { name: '冒烟-拆解' })
      t.includes(draftOne.data.text, '拆解', 'wb_draft_read 读正文')

      /* ── 写终稿 ── */
      const a = await call('wb_write', { action: 'create', target: { category: 'species', name: '甲' }, markdown: docText({ title: '甲', detail: '第一位。' }), reason: '建' })
      t.eq(a.ok, true, 'wb_write{create} 可调用')
      const b = await call('wb_write', { action: 'create', target: { category: 'species', name: '乙' }, markdown: docText({ title: '乙', detail: '第二位。' }), reason: '建' })
      t.eq(b.ok, true, 'wb_write 建第二条')
      const append = await call('wb_write', { action: 'append', sid: a.data.sid, markdown_text: '补一句。', reason: '追加' })
      t.eq(append.ok, true, 'wb_write{append} 可调用')
      const read = await call('wb_read', { detail: 'full', sid: a.data.sid })
      t.eq(read.ok, true, 'wb_read 可调用')
      const search = await call('wb_search', { q: '甲', mode: 'content' })
      t.eq(search.ok, true, 'wb_search 可调用')

      /* ── 维护 ── */
      const brief = await call('wb_read', { detail: 'brief', sid: a.data.sid })
      const move = await call('wb_move', { action: 'move', sid: a.data.sid, baseRev: brief.data.rev, newName: '甲改', reason: '改名' })
      t.eq(move.ok, true, 'wb_move 可调用')
      const link = await call('wb_graph_link', { action: 'link', source: { sid: a.data.sid }, target: { sid: b.data.sid }, relation: { core: 'aligns', label: '同族' }, reason: '冒烟' })
      t.eq(link.ok, true, 'wb_graph_link 可调用')
      // 查看不归连线工具（职责单一）：这条必须被拒并指路
      const wrongQuery = await call('wb_graph_link', { action: 'query', sid: a.data.sid })
      t.eq(wrongQuery.code, 'INVALID_CONTENT', 'wb_graph_link 不接受 query（查看归 wb_export_graph）')
      t.includes(wrongQuery.hint ?? '', 'wb_export_graph', '并指路到 wb_export_graph')
      const groupsList = await call('wb_groups', { action: 'list' })
      t.eq(groupsList.ok, true, 'wb_groups{list} 可调用')
      const groupsCreate = await call('wb_groups', { action: 'create', name: '冒烟卷' })
      t.eq(groupsCreate.ok, true, 'wb_groups{create} 可调用')
      const sourcesList = await call('wb_sources', { action: 'list' })
      t.eq(sourcesList.ok, true, 'wb_sources{list} 可调用')
      const sourcesCheck = await call('wb_sources', { action: 'check', path: '大肥鱼仓库/投递/不存在.txt' })
      t.eq(sourcesCheck.data.found, false, 'wb_sources{check} 对未知路径回 found:false')

      const bBrief = await call('wb_read', { detail: 'brief', sid: b.data.sid })
      const del = await call('wb_delete', { sid: b.data.sid, baseRev: bBrief.data.rev, reason: '冒烟删' })
      t.eq(del.ok, true, 'wb_delete 可调用')
      const restore = await call('wb_restore', { sid: b.data.sid, reason: '冒烟恢复' })
      t.eq(restore.ok, true, 'wb_restore 可调用')

      /* ── 生成 ── */
      const query = await call('wb_export_graph', { action: 'query', sid: a.data.sid, depth: 1 })
      t.eq(query.ok, true, 'wb_export_graph{query} 可调用')
      const stats = await call('wb_export_graph', { action: 'stats' })
      t.eq(stats.ok, true, 'wb_export_graph{stats} 可调用')
      const graphOut = await call('wb_export_graph', { action: 'export' })
      t.eq(graphOut.ok, true, 'wb_export_graph{export} 可调用')
      const mindmap = await call('wb_export_mindmap', { format: 'html' })
      t.eq(mindmap.ok, true, 'wb_export_mindmap 可调用')
      const book = await call('wb_export_book', { format: 'html', outDir: '大肥鱼工作室/成品' })
      t.eq(book.ok, true, 'wb_export_book 可调用')
      const validate = await call('wb_validate', { scope: 'chapter' })
      t.eq(validate.ok, true, 'wb_validate 可调用')
      const lineage = await call('wb_lineage', { sid: a.data.sid, action: 'history' })
      t.eq(lineage.ok, true, 'wb_lineage 可调用')

      /* ── 旧名别名（迁移期必须仍可调） ── */
      const legacyAppend = await call('wb_append', { sid: a.data.sid, markdown_text: '别名追加。', reason: '别名' })
      t.eq(legacyAppend.ok, true, '别名 wb_append 可调用')
      const legacyExport = await call('wb_export', { format: 'json', outDir: '大肥鱼工作室/成品' })
      t.eq(legacyExport.ok, true, '别名 wb_export 可调用')
      const legacyEvolution = await call('wb_evolution', { sid: a.data.sid, action: 'history' })
      t.eq(legacyEvolution.ok, true, '别名 wb_evolution 可调用')
      const legacyGraph = await call('wb_graph', { action: 'link', source: { sid: a.data.sid }, target: { sid: b.data.sid }, relation: { core: 'aligns', label: '别名边' }, reason: '别名' })
      t.eq(legacyGraph.ok, true, '别名 wb_graph{link} 路由到 wb_graph_link')
      const legacyMindmap = await call('wb_mindmap', { format: 'html' })
      t.eq(legacyMindmap.ok, true, '别名 wb_mindmap 可调用')
    } finally {
      ws.cleanup()
    }
  },
}
