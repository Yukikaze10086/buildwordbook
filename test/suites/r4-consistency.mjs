// S2 一致性闸门（W-11 ~ W-15）：全部**从工具入口**跑。
//
//   W-11 `wb_validate` 接回 reconcile 的差异明细 + PARTIAL_SCOPE
//   W-12 `wb_validate` 的 text 入参真的被校验（不再静默忽略）
//   W-13 未命中阶梯「命中即清零」
//   W-14 变体状态推进 draft → adopted / rejected
//   W-15 source_events 去重 + 第二种时间来源（mtime → inferred）
import fs from 'node:fs'
import path from 'node:path'
import { makeWorkspace, docText, fileName } from '../support/workspace.mjs'
import { bootPlugin } from '../support/plugin.mjs'

const ROOT = new URL('../../', import.meta.url)
const load = (rel) => import(new URL(rel, ROOT).href)

const { openStoreCached, closeAllStores } = await load('src/store/open.mjs')
const dao = await load('src/store/dao.mjs')

const CAT = '种族与生命'
const PITCH = '大肥鱼仓库/投递/稿子.txt'

const call = (plugin, ws, name, args) => plugin.call(name, args, { cwd: ws.cwd, sessionId: ws.sessionId })

const noTsDoc = (title) => ['# ' + title, '简介：没有任何 @ts。', '详情：只能靠文件时间推断。', '用户原文：', PITCH].join('\n') + '\n'

export const suite = {
  name: 'r4/一致性闸门',
  layer: 'tools',
  kind: 'new',
  batch: 'R4',
  async run(t) {
    /* ── W-11：库↔txt 漂移明细 + PARTIAL_SCOPE ─────────── */
    {
      const ws = await makeWorkspace({ name: 'consistency', features: { validate: true, read: true, write: true, search: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使' }),
          reason: '基线',
        })

        const clean = await call(plugin, ws, 'wb_validate', { scope: 'chapter' })
        t.eq(clean.ok, true, 'W-11 校验可跑')
        t.eq(clean.data.consistency.drift, 0, 'W-11 刚写完没有漂移')
        t.eq(clean.warnings.some((w) => w.code === 'PARTIAL_SCOPE'), false, 'W-11 无漂移时不给 PARTIAL_SCOPE')

        // 手改 txt（不动库）：库落后 1 篇
        fs.writeFileSync(path.join(ws.paths.docs, fileName(CAT, '天使')), docText({ title: '天使', detail: '手改过的详情，库还不知道。' }), 'utf8')
        const drifted = await call(plugin, ws, 'wb_validate', { scope: 'chapter' })
        t.eq(drifted.ok, true, 'W-11 有漂移时校验仍然给结果')
        t.ok(drifted.data.consistency.drift >= 1, 'W-11 回 consistency.drift >= 1')
        t.ok(
          drifted.data.consistency.changed.some((file) => String(file).includes('天使')),
          'W-11 changed 指明具体是哪一篇',
        )
        t.ok(drifted.warnings.some((w) => w.code === 'PARTIAL_SCOPE'), 'W-11 回执带 PARTIAL_SCOPE')

        const repaired = await call(plugin, ws, 'wb_validate', { scope: 'chapter' })
        t.eq(repaired.data.consistency.drift, 0, 'W-11 对账后漂移消失')
        t.eq(repaired.warnings.some((w) => w.code === 'PARTIAL_SCOPE'), false, 'W-11 修好后不再报 PARTIAL_SCOPE')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-12：候选正文（text）真的被校验 ───────────────── */
    {
      const ws = await makeWorkspace({ name: 'candidate-text', features: { validate: true, read: true, write: true, search: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const created = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使' }),
          reason: '基线',
        })
        const sid = created.data.sid

        const bad = await call(plugin, ws, 'wb_validate', {
          scope: 'entry',
          sid,
          text: ['简介：缺了首行标题。', '详情：随便写。'].join('\n') + '\n',
        })
        t.eq(bad.data.candidate.ok, false, 'W-12 缺「# 条目名」的候选正文被判不合格')
        t.ok(bad.data.conflicts.some((c) => c.code === 'CANDIDATE_TEXT'), 'W-12 结构错进 conflicts（不是静默忽略）')
        t.eq(bad.data.deterministic.ok, false, 'W-12 deterministic.ok 跟着变 false')

        const good = await call(plugin, ws, 'wb_validate', { scope: 'entry', sid, text: docText({ title: '天使', detail: '改过的正文。' }) })
        t.eq(good.data.candidate.ok, true, 'W-12 合法候选正文通过')
        t.eq(good.data.conflicts.some((c) => c.code === 'CANDIDATE_TEXT'), false, 'W-12 合法正文没有 CANDIDATE_TEXT')

        const none = await call(plugin, ws, 'wb_validate', { scope: 'entry', sid })
        t.eq(none.data.candidate, null, 'W-12 不传 text 时不假装校验过')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-13：未命中阶梯命中即清零 ─────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'escalation-reset', features: { search: true, read: true, write: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使' }),
          reason: '基线',
        })
        const miss = (q) => call(plugin, ws, 'wb_search', { q, mode: 'content' })
        const m1 = await miss('不存在的条目名')
        t.eq(m1.data.escalation.level, 1, 'W-13 第 1 次未命中 → level 1')
        const m2 = await miss('不存在的条目名')
        t.eq(m2.data.escalation.level, 2, 'W-13 第 2 次未命中 → level 2（给主表浏览）')
        const m3 = await miss('不存在的条目名')
        t.eq(m3.data.escalation.level, 3, 'W-13 第 3 次未命中 → level 3')

        const hit = await call(plugin, ws, 'wb_search', { q: '一段详情', mode: 'content' })
        t.ok(hit.data.total >= 1, 'W-13 命中一次')
        t.eq(hit.data.escalation, undefined, 'W-13 命中不给阶梯')

        const m4 = await miss('不存在的条目名')
        t.eq(m4.data.escalation.level, 1, 'W-13 命中即清零：再未命中从 level 1 重新算')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-14：变体状态推进 ─────────────────────────────── */
    {
      const ws = await makeWorkspace({ name: 'variant-status', features: { evolution: true, read: true, write: true, search: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const created = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '天使' },
          markdown: docText({ title: '天使' }),
          reason: '基线',
        })
        const sid = created.data.sid
        const variant = await call(plugin, ws, 'wb_write', {
          action: 'variant',
          target: { sid },
          variant: { label: '血统驱动', rationale: '另一种羽翼设定', status: 'draft' },
          reason: '记一条并行想法',
        })
        t.ok(variant.data.variantId, 'W-14 变体建出来了（draft）')
        t.eq(variant.data.status, 'draft', 'W-14 初始状态 draft')

        const adopted = await call(plugin, ws, 'wb_write', {
          action: 'variant',
          variantId: variant.data.variantId,
          variant: { status: 'adopted' },
          reason: '采纳这一版',
        })
        t.eq(adopted.data.status, 'adopted', 'W-14 draft → adopted')
        t.eq(adopted.data.updated, true, 'W-14 回执标明是状态推进')

        const rejected = await call(plugin, ws, 'wb_write', {
          action: 'variant',
          variantId: variant.data.variantId,
          variant: { status: 'rejected' },
          reason: '又不要了',
        })
        t.eq(rejected.data.status, 'rejected', 'W-14 adopted → rejected')

        const illegal = await call(plugin, ws, 'wb_write', {
          action: 'variant',
          variantId: variant.data.variantId,
          variant: { status: 'maybe' },
          reason: '非法状态',
        })
        t.eq(illegal.code, 'INVALID_CONTENT', 'W-14 非法状态被拒')
        t.includes(illegal.message, 'draft', 'W-14 报错里列出三个合法值')

        const missing = await call(plugin, ws, 'wb_write', {
          action: 'variant',
          variantId: 'no-such-variant',
          variant: { status: 'adopted' },
          reason: '找不到',
        })
        t.eq(missing.code, 'NOT_FOUND', 'W-14 变体不存在 → NOT_FOUND')

        const evo = await call(plugin, ws, 'wb_evolution', { sid })
        t.eq(evo.ok, true, 'W-14 时间线可生成')
        t.ok(
          evo.data.timeline.some((item) => String(item.source).includes('rejected')),
          'W-14 时间线读到推进后的状态',
        )
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }

    /* ── W-15：source_events 去重 + mtime 推断 ──────────── */
    {
      const ws = await makeWorkspace({ name: 'source-events', features: { read: true, write: true, search: true } })
      try {
        const plugin = await bootPlugin({ dataDir: ws.dataDir })
        const created = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '双写' },
          markdown: docText({ title: '双写', ts: '2026-03-01' }),
          reason: '第一遍',
        })
        await call(plugin, ws, 'wb_write', {
          action: 'update',
          target: { sid: created.data.sid },
          baseRev: created.data.rev,
          markdown: docText({ title: '双写', ts: '2026-03-01' }),
          reason: '第二遍（内容一模一样）',
        })

        const db = openStoreCached({ file: ws.paths.store })
        const key = dao.getEntryBySid(db, created.data.sid).entry_key
        const events = dao.listSourceEvents(db, { entryKey: key })
        const exact = events.filter((event) => event.confidence === 'exact')
        t.eq(exact.length, 1, 'W-15 同一段正文写两遍，@ts 事件仍只有 1 行')
        t.eq(exact[0].at, '2026-03-01', 'W-15 去重后留的是那个 @ts')

        const inferredEntry = await call(plugin, ws, 'wb_write', {
          action: 'create',
          target: { category: 'species', name: '靠 mtime' },
          markdown: noTsDoc('靠 mtime'),
          reason: '刻意不给时间戳',
        })
        const inferredKey = dao.getEntryBySid(db, inferredEntry.data.sid).entry_key
        const inferred = dao.listSourceEvents(db, { entryKey: inferredKey }).filter((event) => event.confidence === 'inferred')
        t.eq(inferred.length, 1, 'W-15 没有 @ts 时有一条 inferred 事件')
        t.eq(inferred[0].kind, 'file', 'W-15 inferred 事件的 kind 是 file（来自 mtime）')
        t.ok(inferred[0].at, 'W-15 inferred 事件带 at（文件时间）')

        // 再写一次 → inferred 仍是一条（不随写入次数增长）
        await call(plugin, ws, 'wb_write', {
          action: 'update',
          target: { sid: inferredEntry.data.sid },
          baseRev: inferredEntry.data.rev,
          markdown: noTsDoc('靠 mtime'),
          reason: '再写一遍',
        })
        const again = dao.listSourceEvents(db, { entryKey: inferredKey }).filter((event) => event.confidence === 'inferred')
        t.eq(again.length, 1, 'W-15 inferred 事件不随重复写入增长')
        t.eq(dao.listSourceEvents(db, { entryKey: key }).filter((event) => event.confidence === 'exact').length, 1, 'W-15 另一条条目的事件没被误删')
      } finally {
        closeAllStores()
        ws.cleanup()
      }
    }
  },
}
