// R4：工具面补全（2026-11-26）—— 恢复软删 / 卷（组）管理 / 来源台账 / 候选正文预检
//
// 背景：`wb_delete` 一直说"可恢复"，但工具面没有恢复入口；多卷写作时 agent 无法自己开卷；
// agent 写「用户原文：」只能猜路径。这三件事都在这里补齐，并钉住行为。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

export const suite = {
  name: 'r4/工具面补全（恢复·卷·来源·预检）',
  layer: 'tools',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── 注册面：13 个工具 ── */
    {
      const ws = await makeWorkspace({ name: 'tools-extra-boot' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const names = plugin.order.slice().sort()
        // 矩阵 v2：18 主名 + 5 别名
        t.eq(names.length, 24, `24 个 wb_* 工具（19 主名 + 5 别名；实际 ${names.length}）`)
        for (const added of ['wb_list', 'wb_lineage', 'wb_draft_write', 'wb_draft_read', 'wb_move', 'wb_graph_link', 'wb_export_book', 'wb_export_mindmap', 'wb_export_graph', 'wb_status']) {
          t.includes(names, added, `${added} 已注册`)
        }
        for (const [, definition] of plugin.tools) {
          t.eq(definition.parameters.type, 'object', `${definition.name} 的 parameters 是 JSON Schema`)
        }
      } finally {
        ws.cleanup()
      }
    }

    /* ── 恢复软删：删 → 恢复 → 文件回原位、rev+1、台账有 restore ── */
    {
      const ws = await makeWorkspace({ name: 'tools-restore' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const at = { cwd: ws.cwd, sessionId: ws.sessionId }
        const created = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '霜民' }, markdown: docText({ title: '霜民', detail: '住在北境。' }), reason: '建一条' }, at)
        t.eq(created.ok, true, '先建一条')
        const sid = created.data.sid
        const fileRel = created.data.file ?? null

        const deleted = await plugin.call('wb_delete', { sid, baseRev: created.data.rev, reason: '误删' }, at)
        t.eq(deleted.ok, true, '软删成功')

        const restored = await plugin.call('wb_restore', { sid, reason: '误删，恢复' }, at)
        t.eq(restored.ok, true, `恢复成功${restored.ok ? '' : `：${restored.message}`}`)
        t.eq(restored.data.sid, sid, 'sid 不变')
        t.eq(Number(restored.data.rev), Number(deleted.data.rev) + 1, '恢复后 rev 继续往前走')

        const read = await plugin.call('wb_read', { detail: 'full', sid }, at)
        t.eq(read.ok, true, '恢复后读得到正文')
        t.includes(read.data.markdown, '住在北境', '正文内容没丢')
        if (fileRel) t.ok(fs.existsSync(path.join(ws.cwd, fileRel)), '文件回到 设定条目/ 原位')

        // 再恢复一次必须被拒（它没被删）
        const again = await plugin.call('wb_restore', { sid, reason: '再来一次' }, at)
        t.eq(again.ok, false, '没删过的条目不能"恢复"')
        // 缺 reason 必被拒
        const noReason = await plugin.call('wb_restore', { sid }, at)
        t.eq(noReason.code, 'INVALID_CONTENT', '恢复也必须带 reason')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 卷（组）管理：建组 / 列组 / 改名 / 存档的边界 ── */
    {
      const ws = await makeWorkspace({ name: 'tools-groups' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const at = { cwd: ws.cwd, sessionId: ws.sessionId }

        const before = await plugin.call('wb_groups', { action: 'list' }, at)
        t.eq(before.ok, true, 'list 可用')
        t.ok(before.data.groups.some((g) => g.gid === '00'), '默认组 00 一定在')

        const created = await plugin.call('wb_groups', { action: 'create', name: '第二卷' }, at)
        t.eq(created.ok, true, '建组成功')
        const gid = created.data.created?.gid
        t.ok(gid && gid !== '00', `新组 gid 正常（${gid}）`)
        t.ok(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '工作区', '设定条目')), '组目录骨架已建（设定条目）')

        const listed = await plugin.call('wb_groups', { action: 'list' }, at)
        t.ok(listed.data.groups.some((g) => g.gid === gid && g.name === '第二卷'), '新组能被列出')

        const renamed = await plugin.call('wb_groups', { action: 'rename', gid, name: '北境卷' }, at)
        t.eq(renamed.ok, true, '改名成功')

        const archive00 = await plugin.call('wb_groups', { action: 'archive', gid: '00', reason: '试试' }, at)
        t.eq(archive00.ok, false, '默认组 00 不能归档')

        const archiveNoReason = await plugin.call('wb_groups', { action: 'archive', gid }, at)
        t.eq(archiveNoReason.code, 'INVALID_CONTENT', '归档必须带 reason')

        const archived = await plugin.call('wb_groups', { action: 'archive', gid, reason: '这一卷不写了' }, at)
        t.eq(archived.ok, true, '归档成功')
        t.includes(archived.data.note ?? '', '软删', '归档只软删条目，不物理删文件')

        const bad = await plugin.call('wb_groups', { action: 'nope' }, at)
        t.eq(bad.code, 'INVALID_CONTENT', '未知动作被拒并列可用动作')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 来源台账（只读）：没有确认过时要说明白；确认后能查 ── */
    {
      const ws = await makeWorkspace({ name: 'tools-sources' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const at = { cwd: ws.cwd, sessionId: ws.sessionId }

        const empty = await plugin.call('wb_sources', { action: 'list' }, at)
        t.eq(empty.ok, true, 'list 在没确认来源时也能回')
        t.eq(empty.data.total, 0, '没有来源时 total=0')
        t.includes(empty.data.hint ?? '', '生成清单', '没有来源时指路到面板')

        const checkMissing = await plugin.call('wb_sources', { action: 'check', path: '大肥鱼仓库/投递/不存在.txt' }, at)
        t.eq(checkMissing.ok, true, 'check 不报错')
        t.eq(checkMissing.data.found, false, '没确认过的路径 found=false')

        const noPath = await plugin.call('wb_sources', { action: 'check' }, at)
        t.eq(noPath.code, 'INVALID_CONTENT', 'check 缺 path 被拒')
      } finally {
        ws.cleanup()
      }
    }
    /* ── 四类划分 v2（2026-11-27）：18 个新名 + 5 个旧名别名，面板与工具同一出口 ── */
    {
      const ws = await makeWorkspace({ name: 'tools-catalog' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const catalogMod = await import('../../src/tool-catalog.mjs')
        const { CATEGORIES: cats, TOOL_CATALOG: catalog, catalogByCategory, PANEL_TOOL, ALIASES } = catalogMod

        t.eq(cats.map((c) => c.id), ['read', 'write', 'maintain', 'generate'], '四类顺序：读 → 写 → 维护 → 生成')
        t.eq(cats.map((c) => c.label), ['认知与探索', '创作', '维护', '输出与体检'], '四类中文名与用户定版一致')

        const registered = plugin.order.slice().sort()
        const primary = catalog.map((entry) => entry.tool)
        t.eq(primary.length, 19, `主名工具 19 个（实际 ${primary.length}）`)
        for (const name of primary) t.includes(registered, name, `主名已注册：${name}`)
        t.eq(registered.length, 24, `共 24 个（19 主名 + 5 别名；实际 ${registered.length}）`)

        // 分组计数：读 5 / 写 3 / 维护 5 / 生成 5
        const grouped = catalogByCategory()
        t.eq(grouped.map((g) => g.tools.length), [6, 3, 5, 5], '四类数量：读 6 / 写 3 / 维护 5 / 生成 5')

        // 归类硬标准：wb_write 只写内容（含 append），结构操作在 wb_move
        const writeEntry = catalog.find((entry) => entry.tool === 'wb_write')
        const moveEntry = catalog.find((entry) => entry.tool === 'wb_move')
        t.eq(writeEntry.category, 'write', 'wb_write 归"创作"')
        t.eq(writeEntry.actions, ['create', 'update', 'section', 'append', 'variant'], '写的动作：create/update/section/append/variant')
        t.eq(moveEntry.category, 'maintain', 'wb_move 归"维护"')
        t.eq(moveEntry.actions, ['move', 'move-batch', 'merge'], '维护的动作：move/move-batch/merge')
        t.eq(writeEntry.actions.filter((a) => moveEntry.actions.includes(a)), [], '两类 action 不重叠（写不碰结构）')

        // 旧名别名必须指向真实主名
        const aliasNames = Object.keys(ALIASES)
        t.eq(aliasNames.sort(), ['wb_append', 'wb_evolution', 'wb_export', 'wb_graph', 'wb_mindmap'], '五个旧名别名')
        for (const legacy of aliasNames) {
          t.includes(primary, ALIASES[legacy].tool, `别名 ${legacy} → ${ALIASES[legacy].tool} 是主名`)
          t.includes(registered, legacy, `别名 ${legacy} 仍注册（迁移期不断人）`)
        }

        // 元信息带分类（面板据此分组）
        for (const [name, definition] of plugin.tools) {
          t.includes(['read', 'write', 'maintain', 'generate'], definition.category, `${name} 带 category`)
        }

        // 面板 → 工具映射：只许指向真实主名
        const panelKeys = Object.keys(PANEL_TOOL)
        t.ok(panelKeys.length >= 10, `面板→工具映射 ${panelKeys.length} 条`)
        for (const key of panelKeys) t.includes(primary, PANEL_TOOL[key], `面板 ${key} → ${PANEL_TOOL[key]} 是主名`)

        /**
         * 复用不是嘴上说：面板通道里必须**真的调** wb 工具（invokeTool + PANEL_TOOL），
         * 而不是各自再调一遍 core。
         */
        const apiSrc = fs.readFileSync(new URL('../../src/server/panel-api.mjs', import.meta.url), 'utf8')
        t.includes(apiSrc, 'invokeTool(context, PANEL_TOOL.', '面板动作通过 invokeTool 调工具')
        for (const key of ['read', 'write', 'delete', 'export', 'validate']) {
          t.includes(apiSrc, `PANEL_TOOL.${key}`, `面板 ${key} 走工具映射（PANEL_TOOL.${key}）`)
        }

        // 面板 catalog 动作回同一份表
        const { handlePanelRequest } = await import('../../src/server/panel-api.mjs')
        const config = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir }
        const res = await handlePanelRequest({ method: 'POST', body: { action: 'catalog', cwd: ws.cwd, sessionId: ws.sessionId }, config })
        const data = res.body.result ?? res.body.data ?? {}
        t.eq(res.body.ok, true, '面板 catalog 动作可用')
        t.eq(data.categories?.map((g) => g.tools.length), [6, 3, 5, 5], '面板拿到的分组与分类表一致')
        t.eq(Object.keys(data.panelTool ?? {}).length, panelKeys.length, '面板拿到的工具映射与表一致')
        t.eq(data.tools?.length, 19, '面板拿到的工具清单是 19 个主名')
      } finally {
        ws.cleanup()
      }
    }



    /* ── 按需提炼的极简知识图谱注入（wb_brief，2026-11-27） ── */
    {
      const ws = await makeWorkspace({ name: 'tools-brief' })
      try {
        // wb_graph_link 走能力开关 graph（默认关）：不打开就建不了边，也就测不到"关系行"
        const logs = path.join(ws.cwd, '大肥鱼工作室', '工作区', '工作日志')
        fs.mkdirSync(logs, { recursive: true })
        fs.writeFileSync(path.join(logs, 'features.json'), JSON.stringify({ read: true, write: true, graph: true }), 'utf8')
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const at = { cwd: ws.cwd, sessionId: ws.sessionId }
        const a = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '李四' }, markdown: docText({ title: '李四', detail: '张三唯一的徒弟，正在寻找治伤灵药。' }), reason: '建' }, at)
        const b = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '张三' }, markdown: docText({ title: '张三', detail: '退役剑客，带着一把拔不出的黑铁断剑。' }), reason: '建' }, at)
        await plugin.call('wb_graph_link', { action: 'link', source: { sid: b.data.sid }, target: { sid: a.data.sid }, relation: { core: 'part-of', label: '师徒' }, reason: '关系' }, at)

        // ① 场景 → 只点名了李四，但一跳邻居把师徒关系里的张三带进来
        const brief = await plugin.call('wb_brief', { scene: '李四求药救师傅', budgetTokens: 400 }, at)
        t.eq(brief.ok, true, `wb_brief 可用${brief.ok ? '' : `：${brief.message}`}`)
        t.includes(brief.data.text, '李四', '注入块含被点名的节点')
        t.includes(brief.data.text, '张三', '注入块含一跳邻居（关系带进来的）')
        t.includes(brief.data.text, '--[part-of:师徒]-->', '注入块含关系行（关系 + 标签）')
        t.match(brief.data.text, /\[00-01-\d+-[A-Z0-9]{6}\]/, '每行带可回收的 UID（displayId）')
        t.ok(brief.data.tokens > 0 && brief.data.tokens <= brief.data.budgetTokens, `token 在预算内（${brief.data.tokens}/${brief.data.budgetTokens}）`)
        t.eq(Array.isArray(brief.data.rules) && brief.data.rules.length >= 2, true, '回执带"细节必须 wb_read"的强制规则')

        // ② depth=0 → 只给点名的，不带邻居
        const seedOnly = await plugin.call('wb_brief', { names: ['李四'], depth: 0 }, at)
        t.eq(seedOnly.data.nodes.length, 1, 'depth=0 只注入点名的节点')
        t.ok(!seedOnly.data.text.includes('张三'), 'depth=0 不带邻居')

        // ③ 紧预算 → 必须真的裁剪（先砍关系）
        const tight = await plugin.call('wb_brief', { names: ['李四', '张三'], budgetTokens: 20 }, at)
        const droppedAny = tight.data.dropped.edges + tight.data.dropped.briefs + tight.data.dropped.nodes
        t.ok(droppedAny > 0, `紧预算必须裁剪（dropped=${JSON.stringify(tight.data.dropped)}）`)
        t.ok(tight.data.tokens <= 20, `裁剪后落在预算内（${tight.data.tokens}）`)

        // ④ 找不到 → NOT_FOUND 并给候选，而不是给一段空注入
        const miss = await plugin.call('wb_brief', { scene: '完全无关的词组xyz' }, at)
        t.eq(miss.code, 'NOT_FOUND', '找不到相关设定时明确报错（不给空注入）')
        t.ok(Array.isArray(miss.data?.candidates) && miss.data.candidates.length >= 2, 'NOT_FOUND 带候选清单')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 面板 = 工具（同一出口）与旧名别名等价（2026-11-27 用户要求） ── */
    {
      const ws = await makeWorkspace({ name: 'tools-equivalence' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const at = { cwd: ws.cwd, sessionId: ws.sessionId }
        const { handlePanelRequest } = await import('../../src/server/panel-api.mjs')
        const config = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', dataDir: ws.dataDir }
        const panel = (body) => handlePanelRequest({ method: 'POST', body: { ...body, cwd: ws.cwd, sessionId: ws.sessionId }, config })

        // 先建一条（工具侧）
        const created = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '等价民' }, markdown: docText({ title: '等价民', detail: '用来比对。' }), reason: '建一条' }, at)
        t.eq(created.ok, true, '建条目成功')
        const sid = created.data.sid

        /* ① read：面板 read 与工具 wb_read 结果一致（同一出口） */
        const toolRead = await plugin.call('wb_read', { detail: 'full', sid, maxChars: 100000 }, at)
        const panelRead = await panel({ action: 'read', sid, detail: 'full', maxChars: 100000 })
        const panelReadData = panelRead.body.result ?? panelRead.body.data ?? {}
        t.eq(panelRead.body.ok, true, '面板 read 可用')
        t.eq(panelReadData.markdown, toolRead.data.markdown, '面板 read 与 wb_read 回同一份正文')
        t.eq(panelReadData.rev ?? panelReadData.provenance?.rev, toolRead.data.rev ?? toolRead.data.provenance?.rev, '面板与工具拿到同一个 rev')

        /* ② 别名：wb_export（旧名）与 wb_export_book（新名）指向同一实现 */
        const byNew = await plugin.call('wb_export_book', { format: 'json', outDir: '大肥鱼工作室/成品' }, at)
        const byOld = await plugin.call('wb_export', { format: 'json', outDir: '大肥鱼工作室/成品' }, at)
        t.eq(byNew.ok, true, 'wb_export_book 可用')
        t.eq(byOld.ok, true, '旧名 wb_export 仍可用（别名）')
        t.eq(byOld.data.path ?? byOld.data.file, byNew.data.path ?? byNew.data.file, '新旧名落到同一个产物路径')

        /* ③ 别名：wb_append 等价于 wb_write{action:"append"} */
        const viaOld = await plugin.call('wb_append', { sid, markdown_text: '旧名追加的一段。', reason: '别名追加' }, at)
        const viaNew = await plugin.call('wb_write', { action: 'append', sid, markdown_text: '新名追加的一段。', reason: '新名追加' }, at)
        t.eq(viaOld.ok, true, 'wb_append（旧名）可用')
        t.eq(viaNew.ok, true, 'wb_write{action:"append"}（新名）可用')

        /* ④ 归类硬标准：wb_write 不再接受 move（库操作归维护） */
        const wrong = await plugin.call('wb_write', { action: 'move', sid, newName: '改个名', reason: '试试' }, at)
        t.eq(wrong.code, 'INVALID_CONTENT', 'wb_write 拒绝 move（结构操作不归写）')
        t.includes(wrong.hint ?? '', 'wb_move', '并指明该用 wb_move')

        // move 走同一套 rev 纪律：先读一次拿当前 rev，再带 baseRev 改名
        const beforeMove = await plugin.call('wb_read', { detail: 'brief', sid }, at)
        const moveRev = beforeMove.data.rev ?? beforeMove.data.provenance?.rev
        const noRevMove = await plugin.call('wb_move', { action: 'move', sid, newName: '等价民改', reason: '没带 rev' }, at)
        t.eq(noRevMove.code, 'REV_CONFLICT', 'wb_move 不改 rev 纪律（缺 baseRev 必拒）')
        const moved = await plugin.call('wb_move', { action: 'move', sid, baseRev: moveRev, newName: '等价民改', reason: '改名' }, at)
        t.eq(moved.ok, true, `wb_move 改名成功${moved.ok ? '' : `：${moved.message}`}`)

        /* ⑤ 面板 write 与工具写同一条：都要求 baseRev（同一套纪律） */
        const panelNoRev = await panel({ action: 'write', mode: 'update', sid, markdown: docText({ title: '等价民改', detail: '面板写' }), reason: '面板改' })
        t.eq(panelNoRev.body.code, 'REV_CONFLICT', '面板 write 也强制 baseRev（与工具同源）')

        /* ⑥ status：面板 status 与 wb_status 报同一个组/条目数 */
        const toolStatus = await plugin.call('wb_status', {}, at)
        t.eq(toolStatus.ok, true, 'wb_status 可用')
        t.eq(toolStatus.data.group, '00', 'wb_status 报当前组')
        t.ok(toolStatus.data.pipeline && typeof toolStatus.data.pipeline.hasManifest === 'boolean', 'wb_status 报清单状态（全自动托管的判断依据）')

        /* ⑦ draft：写/读/列 三个动作闭环，且落在 草稿/拆解/ 下 */
        const draftWrite = await plugin.call('wb_draft_write', { name: '等价-拆解', text: '# 拆解\n- 甲\n- 乙' }, at)
        t.eq(draftWrite.ok, true, 'wb_draft_write 可用')
        t.includes(draftWrite.data.file, '草稿/拆解/', '草稿落在 草稿/拆解/ 下')
        const draftList = await plugin.call('wb_draft_read', {}, at)
        t.eq(draftList.data.total, 1, '草稿清单有 1 份')
        const draftRead = await plugin.call('wb_draft_read', { name: '等价-拆解' }, at)
        t.includes(draftRead.data.text, '拆解', '读回草稿正文')

        /* ⑧ list：目录视图能列出刚建的那条 */
        const listed = await plugin.call('wb_list', {}, at)
        t.eq(listed.ok, true, 'wb_list 可用')
        t.ok(listed.data.total >= 1, '目录里有条目')
        t.ok(listed.data.categories.some((cat) => cat.entries.some((entry) => entry.sid === sid)), '列出的条目里能找到刚建的那条')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 候选正文预检：坏结构报错但**不落盘** ── */
    {
      const ws = await makeWorkspace({ name: 'tools-precheck' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const at = { cwd: ws.cwd, sessionId: ws.sessionId }
        const created = await plugin.call('wb_write', { action: 'create', target: { category: 'species', name: '风民' }, markdown: docText({ title: '风民', detail: '住在西边。' }), reason: '建一条' }, at)
        t.eq(created.ok, true, '先建一条做锚点')

        /**
         * `wb_validate` 走能力开关 validate（默认关）：先把开关打开，
         * 否则测的是 FEATURE_DISABLED，而不是"候选正文预检"。
         */
        const logsDir = path.join(ws.cwd, '大肥鱼工作室', '工作区', '工作日志')
        fs.mkdirSync(logsDir, { recursive: true })
        fs.writeFileSync(path.join(logsDir, 'features.json'), JSON.stringify({ validate: true }), 'utf8')

        const docsDir = path.join(ws.cwd, '大肥鱼工作室', '工作区', '设定条目')
        const countFiles = () => (fs.existsSync(docsDir) ? fs.readdirSync(docsDir, { recursive: true }).filter((n) => String(n).endsWith('.txt')).length : 0)
        const beforeCount = countFiles()

        const bad = await plugin.call('wb_validate', { scope: 'entry', sid: created.data.sid, text: '没有首行标题的一段正文' }, at)
        t.eq(bad.ok, true, '预检本身能跑完')
        t.eq(bad.data.candidate?.ok, false, '坏结构被判定不合格')
        t.ok(Array.isArray(bad.data.candidate?.errors) && bad.data.candidate.errors.length > 0, '给出具体错误')
        t.eq(countFiles(), beforeCount, '预检**不写盘**（文件数不变）')

        const good = await plugin.call('wb_validate', { scope: 'entry', sid: created.data.sid, text: docText({ title: '风民', detail: '重写后的正文。' }) }, at)
        t.eq(good.data.candidate?.ok, true, '规整正文判定合格')
      } finally {
        ws.cleanup()
      }
    }
  },
}
