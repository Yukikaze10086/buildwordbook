// S1 能力补回（W-05 ~ W-10）。
//
//   W-05 分享链接 → 两个 txt（用户轮 / -附件），并出现在清单里
//   W-06 merge：重复条目合并成一条（sources 软删 + 台账 action='merge'）
//   W-07 move-batch：批量搬家共用一个 batch_id，单条失败不中断
//   W-08 history / revision：看得到修订清单与某一版全文
//   W-09 勾选状态落盘（刷新回灌、确认后清空）
//   W-10 草稿台账：字节/token/超 50KB/分批建议
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

const ROOT = new URL('../../', import.meta.url)
const load = (rel) => import(new URL(rel, ROOT).href)

const { openStoreCached, closeAllStores } = await load('src/store/open.mjs')
const { createContext } = await load('src/core/context.mjs')
const dao = await load('src/store/dao.mjs')
const { writeShareSession, findSplitFiles } = await load('src/share-split.mjs')
const { checkedKeyOf, saveChecked, scanSources } = await load('src/panel/pipeline.mjs')
const { scanDrafts, draftAdviceLine, OVERSIZE_BYTES } = await load('src/panel/drafts.mjs')

const call = (plugin, ws, name, args) => plugin.call(name, args, { cwd: ws.cwd, sessionId: ws.sessionId })
const NOW = () => new Date().toISOString()

function panelContext(ws) {
  return createContext({ cwd: ws.cwd, mode: 'rw' })
}

export const suite = {
  name: 'r4/条目能力补回',
  layer: 'tools',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── W-06：merge ────────────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'merge' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const target = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', detail: '目标是这一条。', children: [{ title: '翅膀', detail: '羽翼结构。' }] }),
          reason: '目标条目',
        })
        const source = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '炽天使' },
          markdown: docText({ title: '炽天使', detail: '被合并的那一条。', children: [{ title: '光晕', detail: '头顶光环。' }] }),
          reason: '重复条目',
        })
        t.eq(target.ok, true, 'W-06 目标条目建好')
        t.eq(source.ok, true, 'W-06 待合并条目建好')

        const missingReason = await call(plugin, ws, 'wb_write', {
          action: 'merge',
          target: { sid: target.data.sid },
          sources: [{ sid: source.data.sid }],
        })
        t.eq(missingReason.code, 'INVALID_CONTENT', 'W-06 缺 reason 被拒')

        // target 的 baseRev 必填（2026-11-26 自查修正：以前省略就偷偷用当前 rev，冲突检测形同虚设）
        const mergeDb = openStoreCached({ file: ws.paths.store })
        const targetRev = Number(dao.getEntryBySid(mergeDb, target.data.sid).current_rev)
        const noBaseRev = await call(plugin, ws, 'wb_write', {
          action: 'merge',
          target: { sid: target.data.sid },
          sources: [{ sid: source.data.sid }],
          reason: '没带 baseRev',
        })
        t.eq(noBaseRev.code, 'REV_CONFLICT', 'W-06 合并不带 baseRev → REV_CONFLICT')

        const merged = await call(plugin, ws, 'wb_write', {
          action: 'merge',
          target: { sid: target.data.sid },
          sources: [{ sid: source.data.sid }],
          baseRev: targetRev,
          reason: '两条重复，合并进「天使」',
        })
        t.eq(merged.ok, true, 'W-06 合并成功')
        t.eq(merged.data.merged, 1, 'W-06 合并了 1 条')

        const db = openStoreCached({ file: ws.paths.store })
        const targetRow = dao.getEntryBySid(db, target.data.sid)
        const mergedText = fs.readFileSync(path.join(ws.paths.docs, targetRow.file), 'utf8')
        t.includes(mergedText, '目标是这一条。', 'W-06 目标正文还在')
        t.includes(mergedText, '被合并的那一条。', 'W-06 被合并条目的正文并进来了')
        t.includes(mergedText, '## 光晕', 'W-06 被合并条目的子条目也带过来了')
        t.includes(mergedText, '## 翅膀', 'W-06 目标自己的子条目还在')
        const gone = dao.getEntryBySid(db, source.data.sid)
        t.ok(gone?.deleted_at, 'W-06 被合并的条目已软删（deleted_at 非空）')
        const revisions = dao.listRevisions(db, { groupId: '00', limit: 100 })
        t.eq(revisions.filter((rev) => rev.action === 'merge').length, 1, 'W-06 台账有且只有 1 条 action=merge')

        const onlyOne = await call(plugin, ws, 'wb_search', { mode: 'index' })
        t.eq(onlyOne.data.rows.filter((row) => row.name === '天使').length, 1, 'W-06 合并后只剩一条存活')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-07：move-batch ───────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'bulk-move' })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const created = []
        for (const name of ['甲一', '乙二', '丙三']) {
          const result = await call(plugin, ws, 'wb_write', {
            action: 'create',
            target: { category: 'species', name },
            markdown: docText({ title: name }),
            reason: `建 ${name}`,
          })
          created.push(result)
        }
        const bulkDb = openStoreCached({ file: ws.paths.store })
        const revOf = (sid) => Number(dao.getEntryBySid(bulkDb, sid).current_rev)
        const bulk = await call(plugin, ws, 'wb_write', {
          action: 'move-batch',
          targets: [
            { sid: created[0].data.sid, baseRev: revOf(created[0].data.sid) },
            { sid: created[1].data.sid, baseRev: revOf(created[1].data.sid) },
            // 故意给错 rev：这条必须进 failed，不打断其余
            { sid: created[2].data.sid, baseRev: 999 },
          ],
          category: 'world',
          reason: '整批换到大类「世界观」',
        })
        t.eq(bulk.ok, true, 'W-07 批量搬家成功')
        t.eq(bulk.data.moved.length, 2, 'W-07 两条成功')
        t.eq(bulk.data.failed.length, 1, 'W-07 一条失败但不中断其余')
        t.eq(bulk.data.failed[0].code, 'REV_CONFLICT', 'W-07 失败原因是 REV_CONFLICT')
        t.match(bulk.data.batchId, /^bulk-/, 'W-07 回执带 batchId')

        const rows = dao.listRevisions(bulkDb, { groupId: '00', limit: 100 }).filter((rev) => rev.action === 'move')
        t.eq(rows.length, 2, 'W-07 台账有 2 条 move')
        t.eq(new Set(rows.map((rev) => rev.batch_id)).size, 1, 'W-07 两条共用同一个 batch_id')
        t.eq(rows[0].batch_id, bulk.data.batchId, 'W-07 台账的 batch_id 与回执一致')
        t.ok(rows[0].batch_id, 'W-07 batch_id 不再恒为 NULL')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-08：history / revision ───────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'history', features: { evolution: true, read: true, write: true, search: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const created = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使', detail: '第一版。' }),
          reason: '第一版',
        })
        const updated = await call(plugin, ws, 'wb_write', {
          action: 'update',
          target: { sid: created.data.sid },
          baseRev: created.data.rev,
          markdown: docText({ title: '天使', detail: '第二版。' }),
          reason: '第二版扩写',
        })
        t.eq(updated.ok, true, 'W-08 写了两版')

        const history = await call(plugin, ws, 'wb_evolution', { action: 'history', sid: created.data.sid })
        t.eq(history.ok, true, 'W-08 history 可读')
        t.ok(history.data.total >= 2, 'W-08 列出至少 2 条修订')
        t.eq(history.data.revisions[0].reason !== undefined, true, 'W-08 每条带 reason')
        t.ok(history.data.revisions.every((rev) => rev.rev && rev.at), 'W-08 每条带 rev 与 at')

        const firstRev = history.data.revisions.at(-1).rev
        const detail = await call(plugin, ws, 'wb_evolution', { action: 'revision', sid: created.data.sid, rev: firstRev })
        t.eq(detail.ok, true, 'W-08 revision 可读')
        t.includes(detail.data.revision.after, '第一版。', 'W-08 拿到那一版全文')
        t.eq(detail.data.revision.reason, '第一版', 'W-08 带原因')

        const noRev = await call(plugin, ws, 'wb_evolution', { action: 'revision', sid: created.data.sid })
        t.eq(noRev.code, 'INVALID_CONTENT', 'W-08 不给 rev 时明确报错')
        const badRev = await call(plugin, ws, 'wb_evolution', { action: 'revision', sid: created.data.sid, rev: 99999 })
        t.eq(badRev.code, 'NOT_FOUND', 'W-08 不存在的 rev → NOT_FOUND')

        // 时间线本身仍然可用（action 不传时走老路径）
        const timeline = await call(plugin, ws, 'wb_evolution', { sid: created.data.sid })
        t.eq(timeline.ok, true, 'W-08 不传 action 仍出时间线')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-09：勾选状态落盘 ─────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'checked' })
      try {
        fs.writeFileSync(path.join(ws.paths.repoInbox, '第二份.txt'), '第二份语料的内容。\n', 'utf8')
        fs.writeFileSync(path.join(ws.paths.repoInbox, '第三份.txt'), '第三份语料的内容。\n', 'utf8')
        const context = panelContext(ws)
        const first = scanSources(context)
        const files = first.inventory.entries.filter((entry) => entry.kind === 'file')
        t.ok(files.length >= 2, 'W-09 清单里有 2 份文件')
        t.eq(files.every((entry) => entry.checked === false), true, 'W-09 默认全不勾')

        const key = checkedKeyOf(files[0])
        t.ok(key?.startsWith('file:'), 'W-09 勾选键是 file:相对路径')
        saveChecked(context, { checked: [key] })

        // 模拟「刷新页面」：重新扫一遍，勾选必须还在
        const second = scanSources(panelContext(ws))
        const again = second.inventory.entries.filter((entry) => entry.kind === 'file')
        t.eq(again.filter((entry) => entry.checked).length, 1, 'W-09 刷新后勾选还在')
        t.eq(again.find((entry) => checkedKeyOf(entry) === key)?.checked, true, 'W-09 勾的就是那一份')

        // 勾选文件坏掉时静默回默认值（不抛）
        fs.writeFileSync(path.join(ws.paths.logs, '清单勾选.json'), '{ 坏掉的 json', 'utf8')
        const broken = scanSources(panelContext(ws))
        t.eq(broken.inventory.entries.filter((entry) => entry.kind === 'file').every((entry) => entry.checked === false), true, 'W-09 勾选文件损坏时静默回默认值')

        // 客户端接线（静态守门）：勾一下就落盘，键的格式必须与服务端 checkedKeyOf 一致
        const client = fs.readFileSync(new URL('../../client.js', import.meta.url), 'utf8')
        t.includes(client, 'const syncChecked = (next) =>', 'W-09 客户端有 syncChecked 接线')
        t.includes(client, "send('check'", 'W-09 勾选会 POST check')
        t.includes(client, "send('settings', { patch })", '设置保存也走统一出口（带工作区）')
        t.includes(client, 'const send = (action, extra = {}) =>', '每个请求都经 send() 带工作区')
        t.includes(client, 'file:${entry.relPath ?? entry.path}', 'W-09 文件键用相对路径（与服务端一致）')
        t.includes(client, 'url:${entry.url}', 'W-09 链接键用 URL（与服务端一致）')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-10：草稿台账最小版 ───────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'drafts' })
      try {
        const context = panelContext(ws)
        const draftsDir = context.paths.tempDocs
        fs.mkdirSync(draftsDir, { recursive: true })
        fs.writeFileSync(path.join(draftsDir, '天使-长稿.txt'), `# 天使\n${'长'.repeat(OVERSIZE_BYTES)}\n`, 'utf8')
        fs.writeFileSync(path.join(draftsDir, '东境-短稿.txt'), '# 东境\n一句话的草稿。\n', 'utf8')

        const ledger = scanDrafts(context)
        t.eq(ledger.total, 2, 'W-10 台账记了 2 份草稿')
        t.ok(ledger.totalTokens > 0, 'W-10 算了 token')
        t.eq(ledger.files.every((file) => file.entity), true, 'W-10 每份草稿有实体名')
        t.eq(ledger.oversized.length, 1, 'W-10 超 50KB 的被标出来')
        t.includes(ledger.oversized[0], '天使-长稿', 'W-10 oversized 指的是长稿')
        t.ok(['fast', 'suggest-two-phase', 'strongly-two-phase'].includes(ledger.advice), 'W-10 给了分批建议')
        t.eq(fs.existsSync(path.join(draftsDir, '台账.json')), true, 'W-10 台账落盘')

        const line = draftAdviceLine(ledger)
        t.includes(line, '草稿台账：2 份', 'W-10 任务书那行有总量')
        t.includes(line, '超 50KB', 'W-10 任务书那行点名超限的')

        t.eq(draftAdviceLine({ total: 0 }), '', 'W-10 没有草稿时不写这一行')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-05：链接 → 两个 txt ──────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'share-split' })
      try {
        const context = panelContext(ws)
        const outDir = context.paths.repoInbox
        const url = 'https://chat.deepseek.com/share/abc123def'
        const session = {
          id: 'share:abc123def',
          title: '一段关于天使的对话',
          sourceUrl: url,
          messages: [
            { kind: 'user-input', text: '用户：天使应该有翅膀。', turn: 1 },
            { kind: 'assistant-text', text: 'AI：那就写羽翼在情绪激动时展开。', turn: 2 },
            { kind: 'assistant-reasoning', text: 'AI 推理：这样能解释显形。', turn: 3 },
          ],
        }
        const written = writeShareSession({ session, outDir, sourceLabel: url })
        t.eq(written.written.length, 2, 'W-05 一条链接产出 2 个 txt')
        const names = written.written.map((item) => path.basename(item.path))
        t.eq(names.some((name) => name.endsWith('-附件.txt')), true, 'W-05 有 -附件.txt')
        t.eq(names.some((name) => name.endsWith('.txt') && !name.endsWith('-附件.txt')), true, 'W-05 有用户轮文件')

        const userFile = written.written.find((item) => !path.basename(item.path).endsWith('-附件.txt'))
        const userText = fs.readFileSync(userFile.path, 'utf8')
        t.includes(userText, '天使应该有翅膀', 'W-05 用户轮进了用户文件')
        t.includes(userText, url, 'W-05 文件头带来源链接')

        const found = findSplitFiles({ outDir, url })
        t.eq(Object.values(found ?? {}).filter(Boolean).length, 2, 'W-05 二次扫描能认出"已经拆过"（不重复抓）')

        // 清单里要出现这两个文件（可勾选、可判层）
        const scanned = scanSources(context)
        const files = scanned.inventory.entries.filter((entry) => entry.kind === 'file').map((entry) => entry.label)
        t.eq(files.some((label) => String(label).includes('附件')), true, 'W-05 拆出的附件出现在清单里')
        const shareEntry = scanned.inventory.entries.find((entry) => entry.kind === 'file' && String(entry.label).includes('对话'))
        t.ok(shareEntry?.path, 'W-05 清单条目带真实路径（selection.files 可用）')
        t.ok(['user-material', 'assistant-output', 'assistant-restate', 'assistant-reasoning', 'conversation'].includes(shareEntry?.role), 'W-05 拆出的文件有可判层的 role')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }
  },
}
