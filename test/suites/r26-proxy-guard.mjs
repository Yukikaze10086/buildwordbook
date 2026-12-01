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
import { assertProxyAllowed, classifyProxyCall } from '../../src/core/proxy-guard.mjs'
import { FAILURES_BEFORE_KEY } from '../../src/core/unlock.mjs'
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
    } finally {
      ws.cleanup()
    }
  },
}
