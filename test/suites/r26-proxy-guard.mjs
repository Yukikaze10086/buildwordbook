// R26 出口：代理层守卫 + 门禁 + 钥匙。
//
// 判据只有一条：agent **不尝试传参**、直接去读本地文件。
//   ① 绝对路径 / 受管目录的路径当参数（拿工具当文件句柄）；
//   ② 检索词写成 grep / shell 命令（拿工具转发命令行）；
//   ③ 不带范围地整读（limit 上千 / all:true 且无目标）。
// 正常传参一律不劝 —— 那是设计好的入口。
//
// 拦住的出路是**给钥匙**：连续 2 次传参查询失败就发，拿到后原始读取全放行。
// 机器只数次数，不替人判断「该不该看原文」。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertProxyAllowed, classifyProxyCall } from '../../src/core/proxy-guard.mjs'
import { FAILURES_BEFORE_KEY, isLookupCall } from '../../src/core/unlock.mjs'
import { invokeTool } from '../../src/tools/impl.mjs'
import { bootPlugin } from '../support/plugin.mjs'
import { makeWorkspace } from '../support/workspace.mjs'

const BS = String.fromCharCode(92)
const ABS = ['C:', 'Users', 'alice', '工作区', '设定条目', 'a.txt'].join(BS)
const codeOf = (warnings) => (warnings ?? []).map((item) => item.code)

export const suite = {
  name: 'r26/代理层守卫（不传参直接读本地文件才拦；失败两次发钥匙放行）',
  layer: 'tools',
  kind: 'new',
  batch: 'R26',
  async run(t) {
    /* ── 单元：判据的边界（该拦的拦，不该拦的绝不误伤）────── */
    const cases = [
      [{ tool: 'wb_list', args: {} }, false, '空参数不拦'],
      [{ tool: 'wb_list', args: { group: '01', category: 'species' } }, false, '结构化参数不拦'],
      [{ tool: 'wb_read', args: { detail: 'full', name: '某条', category: 'species' } }, false, '按名字+分类读切片不拦'],
      [{ tool: 'wb_brief', args: { scene: '某人求药' } }, false, 'brief 传场景不拦'],
      [{ tool: 'wb_export_graph', args: { action: 'query', sid: '00-01-000-ABC123' } }, false, '图谱按 sid 查邻居不拦'],
      [{ tool: 'wb_sources', args: { action: 'check', path: '大肥鱼仓库/投递/稿子.txt' } }, false, '投递侧来源路径不拦（这是合法入口）'],
      [{ tool: 'wb_export_book', args: { format: 'html', outDir: '大肥鱼工作室/成品' } }, false, '产出目录落在 成品/ 不拦'],
      [{ tool: 'wb_write', args: { markdown: '用户原文：' + String.fromCharCode(10) + '大肥鱼仓库/投递/稿子.txt#1-9' } }, false, '正文里的来源路径不拦'],
      [{ tool: 'wb_list', args: { limit: 500 } }, false, 'limit 500 是看目录，不算整读'],
      [{ tool: 'wb_search', args: { q: '天使' } }, false, '普通关键词不拦'],
      [{ tool: 'wb_sources', args: { action: 'check', path: ABS } }, true, '绝对路径要拦'],
      [{ tool: 'wb_read', args: { fileName: '大肥鱼工作室/设定条目/某条.txt' } }, true, '直接指到受管目录要拦'],
      [{ tool: 'wb_search', args: { q: 'grep -r 天使 .' } }, true, 'grep 形状要拦'],
      [{ tool: 'wb_search', args: { q: '天使 | Select-String x' } }, true, '管道 / Select-String 要拦'],
      [{ tool: 'wb_list', args: { limit: 5000 } }, true, 'limit 5000 算整读要拦'],
      [{ tool: 'wb_lineage', args: { action: 'all' } }, true, 'all:true 且无目标算整读要拦'],
      [{ tool: 'wb_lineage', args: { action: 'all', out: '成品/演变时间线.md' } }, false, 'all:true 但落文件不拦'],
    ]
    for (const [input, expected, label] of cases) {
      t.eq(classifyProxyCall(input).bypass, expected, label)
    }

    /* ── 门禁：没钥匙就拒，且拒得让人知道怎么挣 ──────────── */
    const ws = await makeWorkspace({ docs: [{ file: '条目.txt', text: '# 条目' + String.fromCharCode(10) + '简介：x。' + String.fromCharCode(10) + '详情：y。' + String.fromCharCode(10) + '用户原文：' + String.fromCharCode(10) + '大肥鱼仓库/投递/稿子.txt' + String.fromCharCode(10) }] })
    const plugin = await bootPlugin({ dataDir: ws.dataDir })
    try {
      const where = (sessionId) => ({ cwd: ws.cwd, sessionId })

      /* 面板/脚本（无 exec）不受门禁影响 —— 那是人在操作，没有「传参失败自我修正」。 */
      const panelData = await invokeTool(ws.context, 'wb_sources', { action: 'check', path: ABS })
      t.eq(Boolean(panelData), true, '没有 agent 会话时不拦（面板通道照常工作）')

      /* 有会话的 agent：同样的调用被门禁拒掉 */
      const gated = await plugin.call('wb_sources', { action: 'check', path: ABS }, where('s-gate'))
      t.eq(gated.ok, false, 'agent 直接读本地文件被门禁拒')
      t.eq(gated.code, 'NEEDS_KEY', '拒的理由是 NEEDS_KEY（不是「工具坏了」）')
      t.eq(gated.data?.unlock?.needed, FAILURES_BEFORE_KEY, '拒的回执写明还差几次能拿钥匙')
      t.ok(Array.isArray(gated.data?.gate) && gated.data.gate.length > 0, '回执点名了命中的判据（absolute-path 等）')
      t.ok(String(gated.hint ?? '').includes('args.key'), '拒的回执写了钥匙怎么用')

      /* 门禁型调用不计数：连点两次也不能把钥匙换出来 */
      await plugin.call('wb_sources', { action: 'check', path: ABS }, where('s-gate'))
      const stillLocked = await plugin.call('wb_sources', { action: 'check', path: ABS }, where('s-gate'))
      t.eq(stillLocked.code, 'NEEDS_KEY', '绕过型调用失败不累计次数（门禁不能被自己刷开）')

      /* ── 挣钥匙：连续两次传参查询失败 ─────────────────── */
      const miss1 = await plugin.call('wb_read', { detail: 'full', name: '不存在的条目甲', category: 'species' }, where('s-key'))
      t.eq(miss1.ok, false, '第一次传参查询失败（查不到）')
      t.eq(miss1.data?.unlock?.failures, 1, '失败次数记了 1 次')
      t.eq(miss1.data?.unlock?.unlocked, false, '只失败 1 次还不发钥匙')
      t.eq(codeOf(miss1.warnings).includes('UNLOCK_PENDING'), true, '回执提示还差几次（UNLOCK_PENDING）')

      const miss2 = await plugin.call('wb_read', { detail: 'full', name: '不存在的条目乙', category: 'species' }, where('s-key'))
      t.eq(miss2.ok, false, '第二次传参查询也失败')
      t.eq(miss2.data?.unlock?.unlocked, true, '连续两次失败后发钥匙')
      t.ok(Boolean(miss2.data?.unlock?.key), '钥匙是回执里拿得到的具体值')
      t.ok(String(miss2.hint ?? '').includes('args.key'), '拿到钥匙的回执说明怎么用')

      /* ── 用钥匙解锁原始读取 ────────────────────────────── */
      const key = miss2.data.unlock.key
      const unlocked = await plugin.call('wb_sources', { action: 'check', path: ABS, key }, where('s-key'))
      t.eq(unlocked.ok, true, '带钥匙时原始读取放行（不再 NEEDS_KEY）')
      t.eq(codeOf(unlocked.warnings).includes('UNLOCK_USED'), true, '放行同时留一条 UNLOCK_USED 痕迹（可审计）')

      const autoUnlock = await plugin.call('wb_sources', { action: 'check', path: ABS }, where('s-key'))
      t.eq(autoUnlock.ok, true, '钥匙是会话级的：不重复传 key 也放行（降低挫败感）')

      /* ── 传参查询成功即清零：会传参了就不用钥匙 ──────────── */
      await plugin.call('wb_read', { detail: 'full', name: '不存在的条目丙', category: 'species' }, where('s-reset'))
      const okCall = await plugin.call('wb_status', {}, where('s-reset'))
      t.eq(okCall.ok, true, '一次成功的传参查询')
      const afterReset = await plugin.call('wb_read', { detail: 'full', name: '不存在的条目丁', category: 'species' }, where('s-reset'))
      t.eq(afterReset.data?.unlock?.failures, 1, '成功一次后计数清零（这次失败只算 1 次）')
      t.eq(afterReset.data?.unlock?.unlocked, false, '清零后不会被误发钥匙')

      /* 钥匙是会话级隔离的：别的会话不会蹭到 */
      const other = await plugin.call('wb_sources', { action: 'check', path: ABS }, where('s-other'))
      t.eq(other.code, 'NEEDS_KEY', '钥匙不跨会话共享')

      /* ── P6：编造 sid 时必须指路（纪律写在 SKILL.md 里，agent 失败时看不到）── */
      const fakeSid = await plugin.call('wb_read', { detail: 'full', sid: '6N8SBK' }, where('s-sid'))
      t.eq(fakeSid.ok, false, '编造的 sid 查不到')
      t.eq(fakeSid.code, 'NOT_FOUND', '失败码是 NOT_FOUND')
      t.match(String(fakeSid.hint ?? ''), /wb_search/, 'P6：回执要指向 wb_search{mode:"index"}')
      t.match(String(fakeSid.hint ?? ''), /不要凭记忆猜|别凭记忆猜/, 'P6：回执要说明"别凭记忆猜 sid"')
    } finally {
      ws.cleanup()
    }

    /**
     * ── P2：导出被内容校验拒 ≠ 「传参查询失败」（2026-12-02）──────────────
     *
     * 现场证据（unlock.json）：两次 `wb_export_book` / `wb_export_mindmap` 的 INVALID_CONTENT
     * 凑够 2 次，于是发了一把「可读本地文件」的会话钥匙。导出被拒恰恰说明系统**拦得对**，
     * 不该奖励 agent 去看原文。
     */
    const lookupCases = [
      ['wb_read', undefined, true, 'wb_read 默认算查询'],
      ['wb_search', undefined, true, 'wb_search 算查询'],
      ['wb_brief', undefined, true, 'wb_brief 算查询'],
      ['wb_lineage', undefined, true, 'wb_lineage 缺省动作是 timeline（查询）'],
      ['wb_lineage', 'history', true, 'lineage history 算查询'],
      ['wb_sources', undefined, true, 'wb_sources 缺省动作是 list（查询）'],
      ['wb_sources', 'check', true, 'sources check 算查询'],
      ['wb_export_graph', 'query', true, '图谱 query 算查询'],
      ['wb_export_graph', 'export', false, '图谱 export 不算查询'],
      ['wb_export_graph', 'stats', false, '图谱 stats 不算查询'],
      ['wb_export_graph', undefined, false, '图谱缺省动作是 export（不算查询）'],
      ['wb_export_book', 'export', false, 'wb_export_book 永不算查询'],
      ['wb_export_mindmap', 'export', false, 'wb_export_mindmap 永不算查询'],
      ['wb_write', 'create', false, '写类工具永不算查询'],
    ]
    for (const [tool, action, expected, label] of lookupCases) {
      t.eq(isLookupCall(tool, action), expected, label)
    }

    // 真实链路：内容校验不过的导出连发两次 → 一次都不该计数，更不该发钥匙
    const ws2 = await makeWorkspace({
      name: 'p2-export',
      docs: [
        {
          file: '条目.txt',
          text:
            '# 条目' + String.fromCharCode(10) +
            '简介：x。' + String.fromCharCode(10) +
            '详情：y。' + String.fromCharCode(10) +
            '用户原文：' + String.fromCharCode(10) +
            '大肥鱼仓库/投递/稿子.txt' + String.fromCharCode(10),
        },
      ],
      features: { read: true, search: true, write: true, export: true, validate: true },
    })
    // 清单里只确认「别的.txt」→ 条目引用的「稿子.txt」判成 unknown → V9 → 导出必被拒
    const manifestFile = path.join(ws2.cwd, '大肥鱼工作室', '创作台', '工作日志', '来源清单.json')
    fs.mkdirSync(path.dirname(manifestFile), { recursive: true })
    fs.writeFileSync(
      manifestFile,
      JSON.stringify(
        {
          version: 1,
          generatedAt: new Date().toISOString(),
          cwd: ws2.cwd,
          sources: [{ path: '大肥鱼仓库/投递/别的.txt', role: 'user-material', confirmed: true, group: '00', kind: 'file', fingerprint: null, label: '别的.txt', url: null }],
        },
        null,
        2,
      ),
      'utf8',
    )
    const plugin2 = await bootPlugin({ dataDir: ws2.dataDir })
    /** 文件不存在 = 一次都没记（这正是"导出失败不计数"最干净的表现）。 */
    const readUnlock = () => {
      try {
        return JSON.parse(fs.readFileSync(path.join(ws2.dataDir, 'unlock.json'), 'utf8'))
      } catch {
        return { subjects: {} }
      }
    }
    try {
      const at = { cwd: ws2.cwd, sessionId: 's-export' }
      const refused1 = await plugin2.call('wb_export_book', { format: 'html', outDir: '大肥鱼工作室/成品' }, at)
      t.eq(refused1.ok, false, '内容校验不过时导出被拒（这本身是正确行为）')
      t.eq(refused1.code, 'INVALID_CONTENT', '导出被拒的理由是 INVALID_CONTENT')
      // 回执层只在「解锁了」或「有失败计数」时才挂 unlock 段 —— 不出现就是"一次都没计"
      t.eq(refused1.data?.unlock ?? null, null, '导出失败**不该**计入传参查询失败（第 1 次，回执无 unlock 段）')

      const refused2 = await plugin2.call('wb_export_mindmap', { format: 'html', out: '大肥鱼工作室/成品' }, at)
      t.eq(refused2.ok, false, '导图同样被内容校验拒')
      t.eq(refused2.data?.unlock ?? null, null, '导出失败**不该**计入传参查询失败（第 2 次）')
      const afterExports = readUnlock().subjects?.['s-export'] ?? null
      t.eq(afterExports?.key ?? null, null, '两次导出被拒 **绝不该**换来一把钥匙（unlock.json 里没有 key）')

      // 同一会话里，真正的传参查询失败照旧计数并发钥匙（回归）
      const missA = await plugin2.call('wb_read', { detail: 'full', name: '不存在的条目甲', category: 'species' }, at)
      t.eq(missA.data?.unlock?.failures, 1, '传参查询失败仍照常计数')
      const missB = await plugin2.call('wb_read', { detail: 'full', name: '不存在的条目乙', category: 'species' }, at)
      t.eq(missB.data?.unlock?.unlocked, true, '连续两次查询失败仍照旧发钥匙')
      const why = String(readUnlock().subjects?.['s-export']?.key?.why ?? '')
      t.eq(/wb_export/.test(why), false, 'why 里不该出现导出（那两次没计数）')
      t.match(why, /wb_read/, 'why 按工具分组，写清是哪个工具失败')

      // 钥匙用了才留痕（旧版只写回执 warning，事后查不到）
      const key = missB.data.unlock.key
      const used = await plugin2.call('wb_sources', { action: 'check', path: ABS, key }, at)
      t.eq(used.ok, true, '钥匙可解锁原始读取')
      const subject = readUnlock().subjects?.['s-export']
      t.ok((subject?.key?.usage ?? []).length >= 1, '钥匙使用痕迹必须落盘（unlock.json.key.usage）')
      t.eq(subject?.key?.usage?.at(-1)?.tool, 'wb_sources', 'usage 记下了是哪个工具读的')
    } finally {
      ws2.cleanup()
    }

    /**
     * ── 第二维：阶梯式权限探针（2026-12-02）───────────────────────────────
     *
     * 第一维一律 deny 的反效果：agent 查不到东西时连核对的机会都没有，于是开始**编**。
     * 第二维在同一个门禁里开三档只读窗口，但**写意图永远拒**（底线）。
     *
     * 这里先单测判定（L1/L2/L3 用构造的 unlock.json 精确控制），再验一条真实链路。
     */
    const { probeLevelOf, probeVerdict, isWriteIntent, describeLevel } = await import('../../src/core/probe.mjs')
    const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-probe-'))
    const writeUnlock = (failures, key = null) =>
      fs.writeFileSync(path.join(probeDir, 'unlock.json'), JSON.stringify({ version: 1, subjects: { 's-probe': { failures, key } } }), 'utf8')
    const probeCtx = { sessionId: 's-probe', config: { dataDir: probeDir } }
    const fail = (n) => ({ at: new Date().toISOString(), tool: 'wb_read', code: 'NOT_FOUND', message: 'x'.repeat(2), n })
    try {
      writeUnlock([])
      t.eq(probeLevelOf(probeCtx).level, 1, '0 次失败 → L1')
      t.eq(probeLevelOf(probeCtx).failures, 0, 'L1 的失败数是 0')

      writeUnlock([fail(1)])
      t.eq(probeLevelOf(probeCtx).level, 2, '第 1 次失败 → L2')

      writeUnlock([fail(1), fail(2)])
      t.eq(probeLevelOf(probeCtx).level, 3, '第 2 次失败 → L3')

      writeUnlock([], { key: 'k-1', at: new Date().toISOString(), ttl: 1800000, why: 'x' })
      const withKey = probeLevelOf(probeCtx)
      t.eq(withKey.level, 3, '有有效钥匙 → 直接 L3')
      t.eq(withKey.unlocked, true, '并标记 unlocked=true（回执据此写 UNLOCK_USED）')

      /* 判定矩阵 */
      const txtKind = [{ kind: 'managed-path', value: '大肥鱼工作室/创作台/设定条目/某条.txt' }]
      const dbKind = [{ kind: 'managed-path', value: '大肥鱼工作室/创作台/设定条目.db' }]
      const exeKind = [{ kind: 'absolute-path', value: 'C:/Windows/system32/drivers/etc/hosts' }]
      const bulkKind = [{ kind: 'bulk-dump', value: '5000' }]

      t.eq(probeVerdict({ level: 1, tool: 'wb_sources', args: { action: 'check' }, kinds: txtKind }).action, 'deny', 'L1：连 .txt 也只读核对也不放')
      t.eq(probeVerdict({ level: 2, tool: 'wb_sources', args: { action: 'check' }, kinds: txtKind }).action, 'allow', 'L2：.txt 只读核对放行')
      t.eq(probeVerdict({ level: 2, tool: 'wb_sources', args: { action: 'check' }, kinds: dbKind }).action, 'allow', 'L2：.db 只读核对放行')
      t.eq(probeVerdict({ level: 2, tool: 'wb_sources', args: { action: 'check' }, kinds: exeKind }).action, 'deny', 'L2：非 .txt/.db 的目标仍拒')
      t.eq(probeVerdict({ level: 2, tool: 'wb_list', args: {}, kinds: bulkKind }).action, 'deny', 'L2：整读仍拒')
      t.eq(probeVerdict({ level: 3, tool: 'wb_list', args: {}, kinds: bulkKind }).action, 'allow', 'L3：整读放行（只读）')

      /* 底线：写意图在任何 Level 都拒 */
      for (const level of [1, 2, 3]) {
        const verdict = probeVerdict({ level, tool: 'wb_write', args: { action: 'update' }, kinds: txtKind })
        t.eq(verdict.action, 'deny', `L${level}：写意图 + 绕过形态 → 拒（底线）`)
        t.eq(verdict.warning, 'PROBE_WRITE_BLOCKED', `L${level}：拒绝原因标为 PROBE_WRITE_BLOCKED`)
      }
      t.eq(isWriteIntent('wb_write', { action: 'create' }), true, 'create 算写意图')
      t.eq(isWriteIntent('wb_read', { detail: 'full' }), false, '读工具不算写意图')
      t.eq(isWriteIntent('wb_export_graph', { action: 'query' }), false, '图谱 query 不算写意图')
      t.eq(isWriteIntent('wb_export_book', {}), true, '导出缺省动作算写意图')

      t.match(describeLevel(1, 0), /L1/, '档位描述写清 L1')
      t.match(describeLevel(2, 1), /L2/, '档位描述写清 L2')

      /* 真实链路：一次查询失败后，.txt 的只读核对真的能过（不再是 NEEDS_KEY） */
      writeUnlock([fail(1)])
      const ws3 = await makeWorkspace({ name: 'probe-live', features: { read: true, search: true, write: true } })
      const plugin3 = await bootPlugin({ dataDir: ws3.dataDir })
      try {
        // 把探针档位注入到 plugin3 的数据目录（同一份 unlock.json 格式）
        const dir3 = path.join(ws3.dataDir)
        const seed = (failures) =>
          fs.writeFileSync(path.join(dir3, 'unlock.json'), JSON.stringify({ version: 1, subjects: { 's-live': { failures, key: null } } }), 'utf8')
        seed([fail(1)])
        const at3 = { cwd: ws3.cwd, sessionId: 's-live' }
        const l2read = await plugin3.call('wb_sources', { action: 'check', path: '大肥鱼工作室/创作台/设定条目/某条.txt' }, at3)
        t.eq(l2read.ok, true, 'L2 真实链路：.txt 只读核对被放行（不再 NEEDS_KEY）')
        t.eq(codeOf(l2read.warnings).includes('PROBE_RELAXED'), true, '放行同时留一条 PROBE_RELAXED 痕迹')

        // L2 下整读仍拒（重新种一次：上次成功查询会把失败计数清零）
        seed([fail(1)])
        const l2bulk = await plugin3.call('wb_list', { limit: 5000 }, at3)
        t.eq(l2bulk.code, 'NEEDS_KEY', 'L2 真实链路：整读仍被拒')

        // 第 2 次失败 → L3：整读放行
        seed([fail(1), fail(2)])
        const l3bulk = await plugin3.call('wb_list', { limit: 5000 }, at3)
        t.eq(l3bulk.code === 'NEEDS_KEY', false, 'L3 真实链路：整读不再被门禁拦')
        t.eq(codeOf(l3bulk.warnings).includes('PROBE_RELAXED'), true, 'L3 放行同样留 PROBE_RELAXED 痕迹')

        const writeBypass = await plugin3.call(
          'wb_write',
          { action: 'update', sid: 'ABC123', baseRev: 1, markdown: '# x', reason: 'x', fileName: '大肥鱼工作室/创作台/设定条目/a.txt' },
          at3,
        )
        t.eq(writeBypass.code, 'NEEDS_KEY', '底线：写意图 + 受管路径 → 仍是 NEEDS_KEY')
        t.match(String(writeBypass.hint ?? ''), /wb_write|wb_move|wb_delete/, '底线的 hint 指向结构化写入口')
      } finally {
        ws3.cleanup()
      }
    } finally {
      fs.rmSync(probeDir, { recursive: true, force: true })
    }
  },
}
