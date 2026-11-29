// 验收 A 组（存储与 ID）+ 38–42 / 45。
// 每条断言对应施工文件 §12 / §18 的一个编号，label 里写编号，失败时能直接对上。
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText, fileName } from '../support/workspace.mjs'
import { pathToFileURL } from 'node:url'

const ROOT = new URL('../../', import.meta.url)
const load = (rel) => import(new URL(rel, ROOT).href)

const { commitEntry, moveEntry } = await load('src/core/write.mjs')
const { readEntry } = await load('src/core/read.mjs')
const { deleteEntry } = await load('src/core/remove.mjs')
const { displayId, parseDisplayId, validateName, fileNameOf } = await load('src/core/identity.mjs')
const { reconcile, prepareForRead } = await load('src/core/reconcile.mjs')
const { resetStore } = await load('src/store/reset.mjs')
const { appendRevision } = await load('src/store/ledger.mjs')
const dao = await load('src/store/dao.mjs')

void pathToFileURL

const CAT = { world: '世界观', geography: '世界地理', species: '种族与生命', organization: '组织与势力', artifact: '器物与技术', history: '历史与事件', other: '其他' }

function txtFiles(ws) {
  return fs.readdirSync(ws.paths.docs).filter((name) => name.endsWith('.txt'))
}

async function create(ws, { category, name, subPath = [], text, reason = '测试写入' }) {
  return commitEntry(ws.context, {
    action: 'create',
    target: { category, name, subPath },
    markdown: text ?? docText({ title: name }),
    reason,
    actor: { actor: 'agent', sessionId: ws.sessionId },
  })
}

async function createExpectingError(ws, args) {
  try {
    await create(ws, args)
    return null
  } catch (error) {
    return error
  }
}

export const suite = {
  name: 'r2/验收A-存储与ID',
  layer: 'core',
  kind: 'rewritten',
  batch: 'R2',
  async run(t) {
    /* ── 验收 1 / 40：名字净化 ───────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'names' })
      try {
        const bad = ['..\\..\\逃逸', 'a*b', 'a:b', '天使｜混血', 'CON', '天使.', '天使\u0000x', '']
        for (const name of bad) {
          const error = await createExpectingError(ws, { category: 'species', name })
          t.eq(error?.code, 'INVALID_NAME', `验收1/40 名字 ${JSON.stringify(name)} 被拒`)
        }
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 0, '验收1 库内无新增行')
        t.eq(txtFiles(ws).length, 0, '验收40 设定条目/ 下无新文件')
        const good = await create(ws, { category: 'species', name: '天使' })
        t.ok(good.sid, '验收1 拒绝后正常写入不受影响')
        t.eq(parseDisplayId(good.displayId)?.sid, good.sid, 'M-01 display_id 可被 parseDisplayId 还原')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 2 / 3 / 4：手写、坏文件、删文件 ────────────── */
    {
      const ws = await makeWorkspace({ name: 'handwrite' })
      try {
        const file = fileName(CAT.species, '天使')
        fs.writeFileSync(path.join(ws.paths.docs, file), docText({ title: '天使' }), 'utf8')
        const read = readEntry(ws.context, { category: 'species', name: '天使' })
        t.match(read.watermark, /^<!-- 天使 · /, '验收2 手写 txt 下次 read 可见（水印移到 watermark 字段）')
        t.includes(read.markdown, '# 天使', '验收2 读到正文')
        t.ok(read.ref.sid, '验收2 读前对账已分配 sid')

        fs.writeFileSync(path.join(ws.paths.docs, fileName(CAT.species, '坏文件')), '这不是条目文档\n随便写点\n', 'utf8')
        let code = null
        try {
          readEntry(ws.context, { category: 'species', name: '坏文件' })
        } catch (error) {
          code = error.code
        }
        t.eq(code, 'UNPARSABLE_TXT', '验收3 坏 txt → UNPARSABLE_TXT')
        const overwrite = await createExpectingError(ws, { category: 'species', name: '坏文件', text: docText({ title: '坏文件' }) })
        t.eq(overwrite?.code, 'UNPARSABLE_TXT', '验收3 坏文件拒绝被覆盖')

        const keep = await create(ws, { category: 'species', name: '蛛女' })
        fs.unlinkSync(path.join(ws.paths.docs, fileName(CAT.species, '天使')))
        t.ok(prepareForRead(ws.context).drift > 0, '验收4 删文件产生漂移')
        let gone = null
        try {
          readEntry(ws.context, { category: 'species', name: '天使' })
        } catch (error) {
          gone = error.code
        }
        t.eq(gone, 'NOT_FOUND', '验收4 删 txt 后条目消失')
        const update = await commitEntry(ws.context, { action: 'update', target: { sid: keep.sid }, markdown: docText({ title: '蛛女', detail: '改过的详情。' }), baseRev: keep.rev, reason: '无关写入' })
        t.ok(update.rev > keep.rev, '验收4 无关写入正常')
        t.eq(dao.getEntryBySid(ws.context.db, keep.sid)?.deleted_at ?? null, null, '验收4 无关写入没被误删')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 1, '验收4 被删条目没有复活')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 5 / 14 / 38：同名与 entry_key ─────────────── */
    {
      const ws = await makeWorkspace({ name: 'dupes' })
      try {
        const a = await create(ws, { category: 'world', name: '天使' })
        const b = await create(ws, { category: 'species', name: '天使' })
        t.neq(a.sid, b.sid, '验收5 同名跨分类是两条条目')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 2, '验收5 两条都在库里')

        const dup = await createExpectingError(ws, { category: 'world', name: '天使' })
        t.eq(dup?.code, 'DUPLICATE_NAME', '验收14 同组同分类同名 → DUPLICATE_NAME')

        // 不同父下同名子条目 + 父子同名（P0-1）
        const father = await create(ws, {
          category: 'organization',
          name: '骑士团',
          text: docText({ title: '骑士团', children: [{ title: '骑士团' }, { title: '誓约' }] }),
        })
        const other = await create(ws, {
          category: 'organization',
          name: '佣兵团',
          text: docText({ title: '佣兵团', children: [{ title: '骑士团' }] }),
        })
        const all = dao.listEntries(ws.context.db, { groupId: '00' })
        const knights = all.filter((row) => row.name === '骑士团')
        t.eq(knights.length, 3, '验收38 同名 3 行（顶层 1 + 两个不同父下的子条目 2）共存')
        t.eq(new Set(all.map((row) => row.entry_key)).size, all.length, '验收38 entry_key 互不相同（无 UNIQUE 撞车）')
        t.eq(new Set(all.map((row) => row.sid)).size, all.length, '验收38 sid 互不相同')
        t.ok(father.sid && other.sid, '验收38 两条父条目写入成功')
        const read1 = readEntry(ws.context, { sid: knights[0].sid, detail: 'full', range: [knights[0].start_line, knights[0].end_line] })
        const read2 = readEntry(ws.context, { sid: knights[1].sid, detail: 'full', range: [knights[1].start_line, knights[1].end_line] })
        t.neq(read1.markdown.split('\n')[1], read2.markdown.split('\n')[1], '验收38 两条同名子条目各回各的正文')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 6：软删后重建同名沿用原 sid ───────────────── */
    {
      const ws = await makeWorkspace({ name: 'revive' })
      try {
        const first = await create(ws, { category: 'species', name: '天使' })
        const removed = deleteEntry(ws.context, { sid: first.sid, baseRev: 1, reason: '先删掉' })
        t.ok(removed.movedTo, '验收6 软删把文件移进 草稿/.已删')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 0, '验收6 软删后不可见')
        const again = await create(ws, { category: 'species', name: '天使' })
        t.eq(again.sid, first.sid, '验收6 重建同名沿用原 sid')
        t.eq(again.displayId, first.displayId, '验收6 display_id 也不变')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 7a / 7b / 41：改名与换分类 ────────────────── */
    {
      const ws = await makeWorkspace({ name: 'move' })
      try {
        const row = await create(ws, { category: 'species', name: '天使', subPath: ['种族'] })
        const before = dao.getEntryBySid(ws.context.db, row.sid)
        const renamed = moveEntry(ws.context, { sid: row.sid, baseRev: before.current_rev, newName: '羽族', reason: '改名' })
        const afterRename = dao.getEntryBySid(ws.context.db, row.sid)
        t.eq(afterRename.sid, row.sid, '验收7a 改名 sid 不变')
        t.eq(displayId(afterRename), row.displayId, '验收7a 改名 display_id 不变')
        t.eq(txtFiles(ws).includes(fileName(CAT.species, '天使', ['种族'])), false, '验收41 旧文件名消失')
        t.eq(txtFiles(ws).includes(fileName(CAT.species, '羽族', ['种族'])), true, '验收41 新文件名出现')
        t.ok(renamed.rev > 0, '验收41 改名成功')

        const moved = moveEntry(ws.context, { sid: row.sid, baseRev: afterRename.current_rev, category: 'geography', reason: '换分类' })
        const afterMove = dao.getEntryBySid(ws.context.db, row.sid)
        t.eq(afterMove.sid, row.sid, '验收7b 换分类 sid 不变')
        t.neq(afterMove.category_code, before.category_code, '验收7b 换分类后分类码变了')
        t.eq(afterMove.file_code, before.file_code, '验收7b 换分类 file_code 不变')
        t.eq(displayId(afterMove).slice(0, 5), `${afterMove.group_id}-${afterMove.category_code}`, '验收7b 前缀跟着分类变')
        t.ok(moved.file.includes('世界地理'), '验收41 落到新分类的文件名')
        const moves = dao.listRevisions(ws.context.db, { sid: row.sid, limit: 20 }).filter((rev) => rev.action === 'move')
        t.ok(moves.length >= 1, '验收41 台账有 action=move')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 8 / 45：重建索引与 reset 后 sid 稳定 ───────── */
    {
      const ws = await makeWorkspace({ name: 'stable' })
      try {
        const rows = []
        for (const name of ['甲', '乙', '丙']) rows.push(await create(ws, { category: 'species', name }))
        const before = new Map(rows.map((row) => [row.sid, name => name]))
        void before
        const snapshot = rows.map((row) => dao.getEntryBySid(ws.context.db, row.sid))
        const beforeIds = snapshot.map((row) => row.sid)
        const reset = resetStore(ws.context.db, {})
        t.eq(reset.kept.revisions, dao.countRevisions(ws.context.db), '验收12 reset 后台账条数不变')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 0, '验收12 reset 清掉了索引')
        // 从 txt 重建（文件还在）
        const result = reconcile(ws.context, { level: 'write' })
        t.ok(result.changed.length >= 3, '验收8 重建索引扫到 3 篇')
        const afterIds = beforeIds.map((sid) => dao.getEntryBySid(ws.context.db, sid)?.sid ?? null)
        t.eq(afterIds, beforeIds, '验收45 reset 后从台账恢复的 sid 与 reset 前一致')
        t.eq(dao.danglingEdges(ws.context.db).length, 0, '验收8 重建后没有悬挂边（原来断言的是 warnings.length >= 0，恒真）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── W-04：台账 before/after 存全文，不静默截断 ──────── */
    {
      const ws = await makeWorkspace({ name: 'revision-full' })
      try {
        const big = '长'.repeat(30000)
        const text = docText({ title: '长条目', detail: big })
        const created = await create(ws, { category: 'species', name: '长条目', text })
        const revRow = dao.getRevision(ws.context.db, created.rev)
        t.ok(revRow, 'W-04 创建产生台账')
        t.ok(revRow.after.length > 20000, 'W-04 after 没被砍到 20000 字')
        t.eq(revRow.after, text, 'W-04 after 与盘上正文逐字节一致')

        const updated = await commitEntry(ws.context, {
          action: 'update',
          target: { sid: created.sid },
          markdown: docText({ title: '长条目', detail: `${big}\n补一句。` }),
          baseRev: created.rev,
          reason: 'W-04 长条目改写',
        })
        const rev2 = dao.getRevision(ws.context.db, updated.rev)
        t.eq(rev2.before, text, 'W-04 before 是改前全文，逐字节一致')
        t.ok(rev2.after.length > 30000, 'W-04 改写后的 after 同样是全文')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 9 / 10：台账与关系约束 ─────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'constraints' })
      try {
        let code = null
        try {
          appendRevision(ws.context.db, { action: 'write', reason: '   ' })
        } catch (error) {
          code = error.code
        }
        t.eq(code, 'INVALID_CONTENT', '验收9 revisions 空 reason 被拒')

        const a = await create(ws, { category: 'species', name: '甲' })
        let relCode = null
        try {
          ws.context.db
            .prepare("INSERT INTO relations(group_id,source_sid,target_sid,core,label,reason,origin,confidence,created_at) VALUES ('00',?,?,'part-of','','r','agent',1.0,'x')")
            .run(a.sid, a.sid)
        } catch (error) {
          relCode = /CHECK/.test(String(error.message)) ? 'INVALID_RELATION' : 'OTHER'
        }
        t.eq(relCode, 'INVALID_RELATION', '验收10 source=sid=target 被拒')
        t.eq(JSON.stringify(parseDisplayId('bad')), 'null', 'M-01 非法 display_id 返回 null')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 11 / 15 / 13：子树、hasChildren、父身份 ────── */
    {
      const ws = await makeWorkspace({ name: 'tree' })
      try {
        const parent = await create(ws, {
          category: 'species',
          name: '四层',
          text: docText({ title: '四层', children: [{ title: '二层', children: [] }, { title: '二层B' }] }),
        })
        const parentRow = dao.getEntryBySid(ws.context.db, parent.sid)
        t.eq(dao.hasChildren(ws.context.db, parent.sid), true, '验收15 有子 → hasChildren true')
        const child = dao.listChildren(ws.context.db, parent.sid)[0]
        t.eq(dao.hasChildren(ws.context.db, child.sid), false, '验收15 无子 → hasChildren false')

        // 加子后父身份不变
        const updated = await commitEntry(ws.context, {
          action: 'update',
          target: { sid: parent.sid },
          baseRev: parentRow.current_rev,
          markdown: docText({ title: '四层', detail: '加了第三段子设定。', children: [{ title: '二层' }, { title: '二层B' }, { title: '三层' }] }),
          reason: '加子设定',
        })
        const afterAdd = dao.getEntryBySid(ws.context.db, parent.sid)
        t.eq(afterAdd.sid, parent.sid, '验收13 加子设定后父 sid 不变')
        t.eq(displayId(afterAdd), displayId(parentRow), '验收13 display_id 不变')
        t.eq(dao.listChildren(ws.context.db, parent.sid).length, 3, '验收13 子条目变成 3 个')

        // 软删父（多层链）→ 整棵子树消失、无悬挂边
        ws.context.db
          .prepare("INSERT INTO relations(group_id,source_sid,target_sid,core,label,reason,origin,confidence,created_at) VALUES ('00',?,?,'part-of','','r','agent',1.0,'x')")
          .run(parent.sid, dao.listChildren(ws.context.db, parent.sid)[0].sid)
        const removed = deleteEntry(ws.context, { sid: parent.sid, baseRev: afterAdd.current_rev, force: true, reason: '整棵删掉' })
        t.ok(removed.warnings.some((w) => w.code === 'CASCADE_DELETED'), '验收11 软删父连带子树')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 0, '验收11 整棵子树都不可见')
        t.eq(dao.danglingEdges(ws.context.db).length, 0, '验收11 无悬挂边')
        t.eq(updated.rev > 0, true, '验收39 父正文写入成功')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 39：写父正文后子条目行区间同步 ────────────── */
    {
      const ws = await makeWorkspace({ name: 'lines' })
      try {
        const parent = await create(ws, {
          category: 'species',
          name: '天使',
          text: docText({ title: '天使', children: [{ title: '生理结构', detail: '旧结构。' }, { title: '社会习俗', detail: '旧习俗。' }] }),
        })
        const parentRow = dao.getEntryBySid(ws.context.db, parent.sid)
        const children = dao.listChildren(ws.context.db, parent.sid)
        const before = children.map((row) => [row.name, row.start_line, row.end_line])
        const newText = docText({
          title: '天使',
          detail: ['第一段更长的详情。', '第二段。', '第三段。', '第四段。', '第五段。'].join('\n'),
          children: [
            { title: '生理结构', detail: ['新结构一。', '新结构二。', '新结构三。'].join('\n') },
            { title: '社会习俗', detail: ['新习俗一。', '新习俗二。', '新习俗三。'].join('\n') },
          ],
        })
        await commitEntry(ws.context, { action: 'update', target: { sid: parent.sid }, baseRev: parentRow.current_rev, markdown: newText, reason: '改父正文' })
        const after = dao.listChildren(ws.context.db, parent.sid).map((row) => [row.name, row.start_line, row.end_line])
        t.neq(after, before, '验收39 子条目行区间随文件重算')
        const listed = readEntry(ws.context, { sid: parent.sid, detail: 'children' })
        t.eq(listed.children.length, 2, '验收39 detail:children 回 2 个子条目')
        const lines = newText.split('\n')
        for (const child of listed.children) {
          const slice = lines.slice(child.lines[0] - 1, child.lines[1]).join('\n')
          t.eq(child.name, slice.split('\n')[0].replace(/^##\s+/, ''), `验收19 子条目「${child.name}」行区间与 txt 一致`)
        }
        const parentRead = readEntry(ws.context, { sid: parent.sid })
        const parentSlice = lines.slice(parentRead.provenance.lines[0] - 1, parentRead.provenance.lines[1]).join('\n')
        t.eq(parentRead.markdown, parentSlice, '验收19 wb_read 与 txt 区间逐字节一致（markdown 只含正文）')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 字段级替换（mode:'section'）+ 行区间 1-based 口径 ── */
    {
      const ws = await makeWorkspace({ name: 'section-mode' })
      try {
        const created = await create(ws, {
          category: 'species',
          name: '天使',
          text: docText({
            title: '天使',
            detail: '旧详情。',
            children: [{ title: '翅膀', detail: '旧翅膀详情。', sources: ['大肥鱼仓库/投递/子稿.txt'] }],
          }),
        })
        const row = dao.getEntryBySid(ws.context.db, created.sid)
        const abs = path.join(ws.paths.docs, row.file)

        // ① 单行字段：只换「详情」，不能把旧字段留在下面（lastNonBlank 曾回 0-based）
        await commitEntry(ws.context, {
          action: 'section',
          mode: 'section',
          anchor: '详情',
          target: { sid: created.sid },
          baseRev: row.current_rev,
          markdown: '新详情。',
          reason: '只改详情这一行',
        })
        let text = fs.readFileSync(abs, 'utf8')
        t.eq((text.match(/^详情：/gm) ?? []).length, 2, 'W-字段级 顶层与子条目各一个「详情：」，没有多出来的第三个')
        t.includes(text, '新详情。', '字段级：新值写进去了')
        t.eq(text.includes('旧详情。'), false, '字段级：旧值被替换掉（不是插在前面）')
        t.includes(text, '简介：一句话简介。', '字段级：没动别的字段')

        // ② 多行字段（用户原文）：整块换掉，不残留旧定位符/引用行
        const row2 = dao.getEntryBySid(ws.context.db, created.sid)
        await commitEntry(ws.context, {
          action: 'section',
          mode: 'section',
          anchor: '用户原文',
          target: { sid: created.sid },
          baseRev: row2.current_rev,
          markdown: ['大肥鱼仓库/投递/新稿.txt', '> 新的引用。'].join('\n'),
          reason: '换来源',
        })
        text = fs.readFileSync(abs, 'utf8')
        t.eq(text.includes('稿子.txt'), false, '字段级：多行字段的旧内容整块消失')
        t.includes(text, '新稿.txt', '字段级：多行字段写进了新内容')
        t.includes(text, '> 新的引用。', '字段级：引用行也写进去了')

        // ③ 子条目的字段：anchor 用「子条目名/字段」
        const row3 = dao.getEntryBySid(ws.context.db, created.sid)
        await commitEntry(ws.context, {
          action: 'section',
          mode: 'section',
          anchor: '翅膀/详情',
          target: { sid: created.sid },
          baseRev: row3.current_rev,
          markdown: '新翅膀详情。',
          reason: '只改子条目的详情',
        })
        text = fs.readFileSync(abs, 'utf8')
        t.includes(text, '新翅膀详情。', '字段级：子条目的字段改到了')
        t.eq(text.includes('旧翅膀详情。'), false, '字段级：子条目旧值被替换')

        // ④ 行区间口径：end_line 是 1-based 的最后一行，slice 出来的必须包含末行
        const row4 = dao.getEntryBySid(ws.context.db, created.sid)
        const allLines = text.split('\n')
        const slice = allLines.slice(row4.start_line - 1, row4.end_line).join('\n')
        t.includes(slice, '> 新的引用。', '行区间：按 start_line/end_line 切片包含块的最后一行')
        t.eq(row4.end_line > row4.start_line, true, '行区间：end_line 严格大于 start_line')

        // ⑤ wb_read 也不能丢最后一行
        const read = readEntry(ws.context, { sid: created.sid, detail: 'full' })
        t.includes(read.markdown, '> 新的引用。', 'wb_read：不再漏掉块的最后一行')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 42：④⑤ 之间的写者 + 并发读者 ─────────────── */
    {
      const ws = await makeWorkspace({ name: 'race' })
      try {
        const row = await create(ws, { category: 'species', name: '天使' })
        // 模拟写者 A 停在 ④⑤ 之间：txt 已改（mtime/size 变了），库还是旧的
        const abs = path.join(ws.paths.docs, fileName(CAT.species, '天使'))
        fs.writeFileSync(abs, docText({ title: '天使', detail: '写者 A 落盘但库没更新。' }), 'utf8')
        const future = new Date(Date.now() + 5000)
        fs.utimesSync(abs, future, future)
        // 读者 B：锁被别人占着 → 只能拿到 INDEX_STALE，且不写库
        const { acquireLock } = await load('src/core/lock.mjs')
        const held = acquireLock({ lockFile: path.join(ws.paths.logs, '.write.lock') })
        const result = reconcile(ws.context, { level: 'write' })
        t.eq(result.skipped, true, '验收42 拿不到租约就跳过落库')
        t.ok(result.warnings.some((w) => w.code === 'INDEX_STALE'), '验收42 回 INDEX_STALE')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 1, '验收42 没产生重复行')
        t.eq(dao.getEntryBySid(ws.context.db, row.sid).sid, row.sid, '验收42 没产生新 sid')
        held.release()
        // 锁释放后对账能修好
        const repaired = reconcile(ws.context, { level: 'write' })
        t.ok(repaired.changed.length >= 1, '验收42 锁释放后对账修复')
        t.eq(dao.countEntries(ws.context.db, { groupId: '00' }), 1, '验收16 对账没有产生重复条目')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 18a/b/c：baseRev 三态 ──────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'baserev' })
      try {
        const created = await create(ws, { category: 'species', name: '天使' })
        t.eq(created.rev, 1, '验收18a 新建条目不传 baseRev → 成功且 rev=1')

        let code = null
        try {
          await commitEntry(ws.context, { action: 'update', target: { sid: created.sid }, markdown: docText({ title: '天使', detail: 'x' }), reason: '缺 baseRev' })
        } catch (error) {
          code = error.code
        }
        t.eq(code, 'REV_CONFLICT', '验收18b 既有条目不传 baseRev → REV_CONFLICT')

        const updated = await commitEntry(ws.context, { action: 'update', target: { sid: created.sid }, baseRev: created.rev, markdown: docText({ title: '天使', detail: '第二次' }), reason: '正常改' })
        t.eq(updated.rev, 2, '验收18a/17 rev 递增到 2')

        let stale = null
        let conflictFile = null
        try {
          await commitEntry(ws.context, { action: 'update', target: { sid: created.sid }, baseRev: created.rev, markdown: docText({ title: '天使', detail: '用旧 rev 写' }), reason: '过期 baseRev' })
        } catch (error) {
          stale = error.code
          conflictFile = error.data?.conflictFile ?? null
        }
        t.eq(stale, 'REV_CONFLICT', '验收18c 传旧 baseRev → REV_CONFLICT')
        t.ok(conflictFile && fs.existsSync(path.join(ws.cwd, conflictFile)), '验收17 写了三方 diff 冲突包')
      } finally {
        ws.cleanup()
      }
    }

    /* ── 验收 1b：path 越界断言 ──────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'escape' })
      try {
        t.eq(validateName('../x').ok, false, '验收1b .. 被 safeSegment 拒绝')
        t.throws(() => fileNameOf({ categoryId: 'species', name: '../x' }), 'INVALID_NAME', '验收1b fileNameOf 每段都过净化')
        t.eq(validateName('正常名字').ok, true, '验收1b 正常名字通过')
        void ws
      } finally {
        ws.cleanup()
      }
    }
  },
}
