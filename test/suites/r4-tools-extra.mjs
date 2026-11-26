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
        t.eq(names.length, 13, `13 个 wb_* 工具（实际 ${names.length}）`)
        for (const added of ['wb_restore', 'wb_groups', 'wb_sources']) t.includes(names, added, `${added} 已注册`)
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
