// R27：两件"看不见的事"变成看得见的信号（2026-12-02）。
//
//   ① **reason 质量**：台账里只写「更新 / 修改 / 修一下」等于没有理由。
//      做法是警告（REASON_THIN）而不是拒绝 —— 拒绝会把既有调用全打红，而机器判"有没有信息量"
//      一定会错；这里只抓最容易抓的那类空话。
//   ② **原生访问统计**：代理层门禁只看得见 wb_* 的参数，看不见宿主原生 read/grep/pwsh。
//      会话 e078a55a 里就有 23 次原生 read + 7 次 shell 直接碰受管目录，一次都没被拦。
//      插件拦不住，但可以把这件事**数出来**：wb_status.data.nativeAccess + 超阈值警告
//      + 面板诊断里每 5 分钟最多一条 native-audit。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(`file:///${path.join(ROOT, rel).replace(/\\/g, '/')}`)

export const suite = {
  name: 'r27/reason 质量与原生访问统计（REASON_THIN · NATIVE_ACCESS_HIGH）',
  layer: 'core',
  kind: 'new',
  batch: 'R27',
  async run(t) {
    const { reasonQuality } = await load('src/core/reason.mjs')
    const { auditSessionText, auditSessionFile, sessionLogPath, auditForContext, NATIVE_ACCESS_WARN_THRESHOLD } = await load('src/core/native-audit.mjs')

    /* ── ① reason 质量 ─────────────────────────────────────────── */
    t.eq(reasonQuality('').thin, true, '空 reason 判薄')
    t.eq(reasonQuality('更新').thin, true, '「更新」判薄（只说了做了什么）')
    t.eq(reasonQuality('修改一下。').thin, true, '带标点的空话同样判薄')
    t.eq(reasonQuality('update').thin, true, '英文空话也判薄')
    t.eq(reasonQuality('改').thin, true, '一个字的 reason 判薄')
    t.eq(reasonQuality('从天使.txt 21-30 提炼出换羽周期').thin, false, '有来源有内容的 reason 不算薄')
    t.eq(reasonQuality('补一句').thin, false, '短但有指向的 reason 不算薄')

    const { makeWorkspace } = await import('../support/workspace.mjs')
    const ws = await makeWorkspace({
      name: 'r27',
      docs: [{ file: '条目.txt', text: '# 条目\n简介：x。\n详情：y。\n' }],
      features: { read: true, search: true, write: true, delete: true, append: true, export: true },
    })
    try {
      const { contextForExec } = await load('src/core/context.mjs')
      const { commitEntry } = await load('src/core/write.mjs')
      const { deleteEntry } = await load('src/core/remove.mjs')
      const ctx = contextForExec(
        { agent: { session: { header: { id: ws.sessionId, cwd: ws.cwd } } } },
        { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: 'x' },
        { mode: 'rw' },
      )

      const thin = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '薄理由' }, markdown: '# 薄理由\n简介：a。\n详情：b。\n', reason: '更新' })
      t.eq((thin.warnings ?? []).some((w) => w.code === 'REASON_THIN'), true, 'reason 太空 → 回执带 REASON_THIN')
      t.eq(thin.sid ? true : false, true, '薄理由**不阻断**写入（仍然建成）')

      const good = commitEntry(ctx, { action: 'create', target: { category: 'species', name: '好理由' }, markdown: '# 好理由\n简介：a。\n详情：b。\n', reason: '从来源 12-20 行提炼，补上换羽周期' })
      t.eq((good.warnings ?? []).some((w) => w.code === 'REASON_THIN'), false, '有信息量的 reason 不告警')

      const removed = deleteEntry(ctx, { sid: good.sid, baseRev: good.rev, reason: '修改' })
      t.eq((removed.warnings ?? []).some((w) => w.code === 'REASON_THIN'), true, '删除时 reason 太空同样告警')

      /* ── ② 原生访问：纯函数 ──────────────────────────────────── */
      const events = [
        { type: 'tool/call', time: 1, data: { name: 'read', arguments: JSON.stringify({ file_path: '大肥鱼工作室/创作台/草稿/拆解/拆解-天使.md' }) } },
        { type: 'tool/call', time: 2, data: { name: 'pwsh', arguments: JSON.stringify({ command: "Get-Content '大肥鱼工作室/成品库/世界书.html'" }) } },
        { type: 'tool/call', time: 3, data: { name: 'read', arguments: JSON.stringify({ file_path: 'D:/项目/README.md' }) } },
        { type: 'tool/call', time: 4, data: { name: 'wb_read', arguments: JSON.stringify({ sid: 'ABC123' }) } },
        // 只在 reason 文案里出现"成品库"：不是读文件，不能算
        { type: 'tool/call', time: 5, data: { name: 'write', arguments: JSON.stringify({ file_path: 'D:/tmp/x.txt', content: '这里提到成品库' }) } },
      ]
      const lines = events.map((e) => JSON.stringify(e)).join('\n')
      const audit = auditSessionText(lines)
      t.eq(audit.calls, 5, '统计扫到 5 次 tool/call')
      t.eq(audit.nativeCalls, 4, '其中原生工具 4 次（wb_read 不算）')
      t.eq(audit.managed, 2, '命中受管目录的只有 2 次（read 草稿 + pwsh 成品库）')
      t.eq(audit.readManaged, 1, 'read 命中 1 次')
      t.eq(audit.shellManaged, 1, 'shell 命中 1 次')
      t.eq(audit.managed >= NATIVE_ACCESS_WARN_THRESHOLD, false, `2 < 阈值 ${NATIVE_ACCESS_WARN_THRESHOLD}`)

      /* 原生**写**单独计数（缺口 1，2026-12-02）：改受管目录一次就算越权 */
      const writeEvents = [
        { type: 'tool/call', time: 10, data: { name: 'write', arguments: JSON.stringify({ file_path: '大肥鱼工作室/创作台/设定条目/甲.txt', content: 'x' }) } },
        { type: 'tool/call', time: 11, data: { name: 'pwsh', arguments: JSON.stringify({ command: "Set-Content '大肥鱼工作室/创作台/设定条目/乙.txt' 'y'" }) } },
        { type: 'tool/call', time: 12, data: { name: 'read', arguments: JSON.stringify({ file_path: '大肥鱼工作室/创作台/设定条目/丙.txt' }) } },
      ]
      const writeAudit = auditSessionText(writeEvents.map((e) => JSON.stringify(e)).join('\n'))
      t.eq(writeAudit.managed, 3, '三次都命中受管目录')
      t.eq(writeAudit.writeManaged, 2, 'write 工具 + shell 写动作各算一次原生写')
      t.eq(writeAudit.readManaged, 1, 'read 仍只算只读')
      t.eq(writeAudit.writeSamples.length, 2, '原生写有样例可看（诊断里能指到具体文件）')

      /* 真文件（多帧 zstd）：走 auditSessionFile */
      const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-r27-'))
      const logFile = path.join(temp, 'session.v4.jsonl.zstd')
      fs.writeFileSync(logFile, zlib.zstdCompressSync(Buffer.from(lines + '\n', 'utf8')))
      const fromFile = auditSessionFile(logFile)
      t.eq(fromFile.managed, 2, 'zstd 会话日志也能解出来')

      /* sessionLogPath + 阈值 + 缓存：伪造一个 DSH_HOME */
      const fakeHome = path.join(temp, 'dsh')
      const sessDir = path.join(fakeHome, 'sessions', '--fake--', 'sess-1')
      fs.mkdirSync(sessDir, { recursive: true })
      const many = Array.from({ length: NATIVE_ACCESS_WARN_THRESHOLD + 2 }, (_, i) =>
        JSON.stringify({ type: 'tool/call', time: i, data: { name: 'read', arguments: JSON.stringify({ file_path: `大肥鱼工作室/创作台/草稿/拆解/${i}.md` }) } }),
      ).join('\n')
      fs.writeFileSync(path.join(sessDir, 'session.v4.jsonl.zstd'), zlib.zstdCompressSync(Buffer.from(many + '\n', 'utf8')))

      t.eq(sessionLogPath('sess-1', fakeHome)?.endsWith('session.v4.jsonl.zstd'), true, 'sessionLogPath 按 sessionId 找到日志')

      const prevHome = process.env.DSH_HOME
      process.env.DSH_HOME = fakeHome
      try {
        const hot = auditForContext({ sessionId: 'sess-1' })
        t.eq(hot.high, true, `命中 ${NATIVE_ACCESS_WARN_THRESHOLD + 2} 次 → 超阈值 high=true`)
        t.eq(hot.threshold, NATIVE_ACCESS_WARN_THRESHOLD, '阈值随结果回传（面板/工具都不用再写一份）')
        const again = auditForContext({ sessionId: 'sess-1' })
        t.eq(again.cached, true, '同一份日志第二次走缓存（不重复解压）')
        t.eq(auditForContext({}).available, false, '没有会话 id → available:false（不是报错）')
      } finally {
        if (prevHome === undefined) delete process.env.DSH_HOME
        else process.env.DSH_HOME = prevHome
      }

      /* wb_status 带上计数：没超阈值时也要有 nativeAccess 字段（agent 不用猜有没有这项） */
      const { workspaceStatus } = await load('src/core/status.mjs')
      const status = workspaceStatus(ctx)
      t.eq(typeof status.nativeAccess, 'object', 'wb_status 带 nativeAccess')
      t.eq(Array.isArray(status.warnings), true, 'wb_status 带 warnings 数组')
      fs.rmSync(temp, { recursive: true, force: true })
    } finally {
      ws.cleanup()
    }
  },
}
