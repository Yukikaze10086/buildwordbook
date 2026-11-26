// 演变时间线（施工 §9.8）：revisions + variants + source_events 三表。
//
// 四级来源：① 会话日志 at ② 拆件元信息 ③ 正文显式 [YYYY-MM-DD] ④ 文件 mtime（confidence='inferred'）
// 阶段：萌发（首现）/ 扩充（每次变化，带 reason）/ 定型（最后一次确认）
// 排序与切片全部由脚本做，agent 只写叙事。
// 若没有任何 exact 时间戳 → 拒绝生成（NO_TIMESTAMP_SOURCE + 三条出路），绝不产假时间线。
import fs from 'node:fs'
import path from 'node:path'
import * as dao from '../store/dao.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { displayId } from './identity.mjs'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'
import { assertOutDir } from './export.mjs'

const KIND_LABEL = { user: '用户输入', ai: 'AI 输出', file: '文件', session: '会话' }

function stageOf(index, total) {
  if (index === 0) return '萌发'
  if (index === total - 1) return '定型'
  return '扩充'
}

/**
 * @returns {{timeline: Array<{at, stage, source, text, confidence, rev?}>, basis}}
 */
export function evolutionTimeline(context, { sid = null, name = null, category = null, subPath = null, all = false } = {}) {
  const db = context.db
  if (!db) throw wbError(CODES.NOT_FOUND, '还没有索引：先写一条条目（或跑一次对账）再来。')

  const entryKeys = []
  let rows = []
  if (all) {
    rows = dao.listEntries(db, { groupId: context.groupId }).filter((row) => row.parent_sid === null)
    for (const row of rows) if (row.entry_key) entryKeys.push(row.entry_key)
  } else {
    const row = resolveOrThrow(context, { sid, name, category, subPath })
    const top = row.parent_sid ? dao.getEntryBySid(db, row.parent_sid) : row
    rows = [top]
    if (top.entry_key) entryKeys.push(top.entry_key)
  }
  if (entryKeys.length === 0) throw wbError(CODES.NOT_FOUND, '这些条目还没有 entry_key（不在索引里）。')

  /**
   * 事件归属（2026-11-27）：全库时间线（all:true）以前只有 at / source / text，
   * 多个条目混在一起时分不清"这件事是谁的" —— 等于不能用。现在每条事件都带 entry。
   */
  const entryOf = new Map()
  for (const row of rows) if (row.entry_key) entryOf.set(row.entry_key, { sid: row.sid, name: row.name })

  const events = []
  for (const entryKey of entryKeys) {
    const owner = entryOf.get(entryKey) ?? null
    for (const rev of dao.listRevisions(db, { entryKey, limit: 500 })) {
      events.push({
        entry: owner,
        at: rev.at,
        stage: null,
        source: `台账 rev ${rev.rev}（${rev.actor}/${rev.action}）`,
        text: rev.reason ?? '',
        confidence: 'exact',
        field: rev.field ?? null,
      })
    }
    for (const event of dao.listSourceEvents(db, { entryKey, limit: 500 })) {
      events.push({
        entry: owner,
        at: event.at,
        stage: null,
        source: `来源引用（${KIND_LABEL[event.kind] ?? event.kind}${event.ref ? ` · ${event.ref}` : ''}）`,
        text: event.quote ?? '',
        confidence: event.confidence ?? 'exact',
      })
    }
    for (const variant of dao.listVariants(db, { entryKey, limit: 100 })) {
      events.push({
        at: variant.created_at,
        stage: null,
        source: `变体「${variant.label || variant.id}」（${variant.status}）`,
        text: variant.rationale ?? '',
        confidence: 'exact',
      })
    }
  }

  const exact = events.filter((event) => event.confidence === 'exact' && event.at)
  const inferred = events.filter((event) => event.confidence !== 'exact' && event.at)
  // W-15：只有「精确时间戳与 mtime 推断都没有」才拒绝 —— 有 inferred 就出时间线并标明置信
  if (exact.length === 0 && inferred.length === 0) {
    throw wbError(CODES.NO_TIMESTAMP_SOURCE, '没有任何可用的精确时间戳，拒绝生成假时间线。', {
      hint: '三条出路：① 在「用户原文」行里加 @ts=2026-01-02（JS 会当成精确时间）；② 让这个条目再被写一次（台账会记 at）；③ 只导出「无时间戳的变化清单」（all:false + 不要求时间排序的做法见文档）。',
      data: {
        files: rows.map((row) => row.file),
        options: ['在引用行加 @ts', '再写一次以产生台账时间', '先补来源事件'],
      },
    })
  }

  const sorted = events
    .filter((event) => event.at)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)) || String(a.source).localeCompare(String(b.source)))
  const timeline = sorted.map((event, index) => ({ ...event, stage: event.stage ?? stageOf(index, sorted.length) }))

  return {
    timeline,
    basis: {
      entries: rows.length,
      revisions: timeline.filter((item) => item.source.startsWith('台账')).length,
      sourceEvents: timeline.filter((item) => item.source.startsWith('来源引用')).length,
      variants: timeline.filter((item) => item.source.startsWith('变体')).length,
      inferred: timeline.filter((item) => item.confidence !== 'exact').length,
    },
    ref: all ? null : { sid: rows[0].sid, displayId: displayId(rows[0]) },
  }
}

/** W-08：某条目的修订清单（2.0 `history_of` 的入口）。 */
export function revisionHistory(context, { sid = null, name = null, category = null, subPath = null, limit = 200 } = {}) {
  const db = context.db
  if (!db) throw wbError(CODES.NOT_FOUND, '还没有索引：先写一条条目（或跑一次对账）再来。')
  const row = resolveOrThrow(context, { sid, name, category, subPath })
  const top = row.parent_sid ? dao.getEntryBySid(db, row.parent_sid) : row
  const rows = dao.listRevisions(db, { entryKey: top.entry_key, limit })
  return {
    entry: { sid: top.sid, displayId: displayId(top), name: top.name },
    total: rows.length,
    revisions: rows.map((rev) => ({
      rev: rev.rev,
      at: rev.at,
      actor: rev.actor,
      action: rev.action,
      field: rev.field ?? null,
      reason: rev.reason ?? '',
      beforeChars: String(rev.before ?? '').length,
      afterChars: String(rev.after ?? '').length,
    })),
    warnings: rows.length === 0 ? [{ code: 'NO_REVISION', message: '这条还没有修订记录（第一次写入之后才会有）。' }] : [],
  }
}

/** W-08：某一版的 before/after 全文（2.0 `revision` 的入口）。 */
export function revisionDetail(context, { sid = null, name = null, category = null, subPath = null, rev = null } = {}) {
  const db = context.db
  if (!db) throw wbError(CODES.NOT_FOUND, '还没有索引：先写一条条目（或跑一次对账）再来。')
  if (rev === null || rev === undefined || rev === '') {
    throw wbError(CODES.INVALID_CONTENT, 'revision 需要 rev（第几版）。', { hint: '先 wb_evolution{action:"history"} 拿 rev 列表。' })
  }
  const row = resolveOrThrow(context, { sid, name, category, subPath })
  const top = row.parent_sid ? dao.getEntryBySid(db, row.parent_sid) : row
  const record = dao.getRevision(db, Number(rev), { entryKey: top.entry_key })
  if (!record) throw wbError(CODES.NOT_FOUND, `找不到 rev ${rev}。`, { hint: '先 wb_evolution{action:"history"} 看有哪些版本。' })
  if (record.entry_key && top.entry_key && record.entry_key !== top.entry_key) {
    throw wbError(CODES.INVALID_CONTENT, `rev ${rev} 不属于「${top.name}」。`, { hint: '用这条条目自己的 rev。' })
  }
  return {
    entry: { sid: top.sid, displayId: displayId(top), name: top.name },
    revision: {
      rev: record.rev,
      at: record.at,
      actor: record.actor,
      action: record.action,
      field: record.field ?? null,
      reason: record.reason ?? '',
      before: record.before ?? '',
      after: record.after ?? '',
    },
  }
}

/** 写成一页 markdown（排序与切片全在这里做完）。 */
export function exportEvolutionMarkdown(context, { out = null, ...rest } = {}) {
  const { timeline, basis } = evolutionTimeline(context, rest)
  const lines = ['# 演变时间线', '', `- 条目数：${basis.entries}`, `- 事件数：${timeline.length}（台账 ${basis.revisions} / 来源 ${basis.sourceEvents} / 变体 ${basis.variants}）`, '']
  for (const item of timeline) {
    lines.push(`## ${item.entry?.name ? `${item.entry.name} · ` : ''}${item.stage} · ${item.at}`)
    lines.push(`- 来源：${item.source}`)
    if (item.field) lines.push(`- 字段：${item.field}`)
    if (item.text) lines.push(`- 说明：${item.text}`)
    if (item.confidence !== 'exact') lines.push(`- 置信：${item.confidence}（由文件时间推断，不是精确时间）`)
    lines.push('')
  }
  const markdown = lines.join('\n')
  if (!out) return { markdown, timeline, basis }
  const abs = assertOutDir(context, out)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  const tmp = `${abs}.tmp-${process.pid}`
  fs.writeFileSync(tmp, markdown, 'utf8')
  fs.renameSync(tmp, abs)
  return { path: relPath(context, abs), bytes: fs.statSync(abs).size, timeline, basis }
}
