// 读（施工 §6.3）：**数据源是 txt**，按行区间现读切片。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-read

import fs from 'node:fs'
import path from 'node:path'
import { parseBody } from '../shortdoc.mjs'
import { categoryById, normalizeCategory } from '../shortdoc.mjs'
import { outlineOf, sliceLines } from './outline.mjs'
import { displayId, assertInside } from './identity.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { prepareForRead, findEntryByFileScan } from './reconcile.mjs'
import { readFeatures } from './features.mjs'
import * as dao from '../store/dao.mjs'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'

export const DEFAULT_MAX_CHARS = 6000
export const ALLOWED_FIELDS = Object.freeze(['简介', '详情', '用户原文', '来源', 'AI 补充'])

/**
 * 字段名归一：「来源」就是「用户原文」，「AI补充」就是「AI 补充」。
 * **建 map 与查字段必须走同一个函数**——以前 map 用文档里的原始字段名，
 * 于是 fields:["来源"] 能通过白名单校验、却永远 get 不到（P1-4）。
 * 导出给 replaceField 一类按字段名定位的写路径复用，保证读写的名字口径一致。
 */
export function normalizeFieldName(raw) {
  const text = String(raw ?? '').replace(/\s/g, '')
  if (text === 'AI补充') return 'AI 补充'
  if (text === '来源') return '用户原文'
  return text
}

function blockFields(text, block) {
  const map = new Map()
  for (const field of block.fields ?? []) {
    map.set(normalizeFieldName(field.name), sliceLines(text, field.startLine, field.endLine))
  }
  return map
}

function watermarkOf({ row, file, lines, rev, shown, total }) {
  return `<!-- ${row.name} · ${file}:${lines[0]}-${lines[1]} · rev ${rev} · ${shown}/${total} 字 -->`
}

/**
 * @returns {{markdown, watermark?, ref, rev, provenance, warnings}} markdown 只有正文，水印单独放在 watermark（brief 模式下没有）
 */
export function readEntry(context, { sid = null, name = null, category = null, subPath = null, detail = 'full', fields = null, maxChars = DEFAULT_MAX_CHARS, range = null } = {}) {
  if (!['brief', 'full', 'children'].includes(detail)) {
    throw wbError(CODES.INVALID_CONTENT, `detail 只能是 brief / full / children，收到：${detail}`, { hint: '想要子条目清单用 detail:"children"。' })
  }
  let fieldFilter = null
  if (fields !== null && fields !== undefined) {
    if (!Array.isArray(fields)) {
      throw wbError(CODES.INVALID_CONTENT, 'fields 必须是数组（不要传对象）。', { hint: `例如 fields:["简介","详情"]；合法值：${ALLOWED_FIELDS.join(' / ')}` })
    }
    fieldFilter = fields.map(normalizeFieldName).filter(Boolean)
    const bad = fieldFilter.filter((f) => !ALLOWED_FIELDS.includes(f))
    if (bad.length > 0) {
      throw wbError(CODES.INVALID_CONTENT, `不认识的字段：${bad.join('、')}`, { hint: `合法字段：${ALLOWED_FIELDS.join(' / ')}` })
    }
  }

  const prepared = prepareForRead(context)
  let row
  try {
    row = resolveOrThrow(context, { sid, name, category, subPath })
  } catch (error) {
    if (error?.code !== CODES.NOT_FOUND || sid) throw error
    const scanned = findEntryByFileScan(context, {
      categoryId: normalizeCategory(category),
      name,
      sectionPath: (subPath ?? []).filter(Boolean).join('｜'),
      throwOnBroken: true,
    })
    if (!scanned) throw error
    row = scanned
  }
  const abs = assertInside(context.paths.docs, row.file)
  let text
  try {
    text = fs.readFileSync(abs, 'utf8')
  } catch (error) {
    throw wbError(CODES.NOT_FOUND, `条目「${row.name}」的 txt 读不到：${row.file}`, {
      hint: '对账会把"文件消失"判成软删；先让下一次读触发对账，或确认文件是否被移走。',
      data: { cause: error.message },
    })
  }

  const outline = outlineOf(text)
  if (!outline.ok) {
    throw wbError(CODES.UNPARSABLE_TXT, `「${row.file}」解析失败：第一行必须是「# 条目名」。`, {
      hint: '修好 txt 再读；这期间写入也会被拒（不会覆盖坏文件）。',
      data: { file: row.file, snippet: text.split('\n').slice(0, 3).join('\n') },
    })
  }
  const parsed = parseBody(text, { fileName: path.basename(row.file) })
  const hasChildren = outline.children.length > 0

  if (detail === 'children') {
    const children = outline.children.map((child, index) => ({
      name: child.title,
      sid: findChildSid(context, row.sid, child.title),
      lines: [child.startLine, child.endLine],
      brief: (parsed.children?.[index]?.summary ?? '').slice(0, 200),
      has_children: false,
    }))
    return {
      markdown: [
        watermarkOf({ row, file: relPath(context, abs), lines: [outline.head.startLine, outline.head.endLine], rev: row.current_rev, shown: 0, total: text.length }),
        `# ${row.name} · 子条目 ${children.length} 个`,
        ...children.map((c) => `- ${c.name}（行 ${c.lines[0]}-${c.lines[1]}）${c.brief ? ` — ${c.brief}` : ''}`),
      ].join('\n'),
      ref: { sid: row.sid, displayId: displayId(row) },
      rev: row.current_rev,
      has_children: hasChildren,
      children,
      provenance: { file: relPath(context, abs), lines: [outline.head.startLine, outline.head.endLine], truncated: false, total: text.length },
      warnings: [],
    }
  }

  // ── 取哪一段 ────────────────────────────────────────────
  let startLine = outline.head.startLine
  let endLine = outline.head.endLine
  if (range) {
    if (Array.isArray(range) && range.length === 2) {
      startLine = Number(range[0]) || startLine
      endLine = Number(range[1]) || endLine
    } else if (typeof range === 'object' && range.start_line) {
      startLine = Number(range.start_line) || startLine
      endLine = range.end_line ? Number(range.end_line) : endLine
    } else if (typeof range === 'string') {
      const m = /^(\d+)\s*[-:]\s*(\d+)$/.exec(range.trim())
      if (!m) throw wbError(CODES.INVALID_CONTENT, 'range 写法是 "12-40" 或 {start_line:12,end_line:40}。')
      startLine = Number(m[1])
      endLine = Number(m[2])
    }
  }

  // fields 过滤：只输出被点名的字段块（**显式支持，不静默忽略**）
  let body
  if (fieldFilter) {
    const head = outline.head
    const fieldsMap = blockFields(text, head)
    const parts = []
    for (const fieldName of fieldFilter) {
      const value = fieldsMap.get(fieldName)
      if (value === undefined) {
        parts.push(`${fieldName}：（本条目没有这个字段）`)
        continue
      }
      parts.push(value)
    }
    body = parts.join('\n')
  } else if (detail === 'brief') {
    const fieldsMap = blockFields(text, outline.head)
    body = fieldsMap.get('简介') ?? sliceLines(text, startLine, endLine)
  } else {
    body = sliceLines(text, startLine, endLine)
  }

  const total = body.length
  let truncated = false
  let nextRange = null
  let shown = body
  if (Number.isFinite(maxChars) && maxChars > 0 && body.length > maxChars) {
    truncated = true
    shown = body.slice(0, maxChars)
    // 算出续读起点：被截断处所在的行号
    const consumedLines = shown.split('\n').length
    nextRange = { start_line: startLine + consumedLines - 1 }
  }

  const watermark = watermarkOf({ row, file: relPath(context, abs), lines: [startLine, endLine], rev: row.current_rev, shown: shown.length, total })

  const warnings = [...prepared.warnings]
  if (context.featuresBroken) warnings.push({ code: 'FEATURES_BROKEN', message: 'features.json 解析失败，已按默认开关运行。' })
  if (!row.brief && parsed.head?.summary) warnings.push({ code: 'INDEX_STALE', message: '索引里的摘要是空的，下次对账会补上。' })
  if (row.scanned) warnings.push({ code: 'UNINDEXED', message: '这条还没有进索引（只按 txt 现读）：写它之前先让对账或 wb_write 建索引。' })

  return {
    markdown: shown,
    // brief 只回摘要、没有正文，水印对它没有意义；rev/lines/file 另有字段，不靠这串字面量
    ...(detail === 'brief' ? {} : { watermark }),
    ref: { sid: row.sid, displayId: displayId(row) },
    rev: row.current_rev,
    has_children: hasChildren,
    children_count: outline.children.length,
    /** 别名（I1）：读的时候一并给出，"这条还叫什么"不用再查一次 */
    aliases: context.db ? dao.listAliases(context.db, { groupId: context.groupId, sid: row.sid }) : [],
    category: { id: row.category_id, name: categoryById(row.category_id)?.name ?? row.category_id },
    provenance: {
      file: relPath(context, abs),
      lines: [startLine, endLine],
      truncated,
      total,
      nextRange,
      mtime_ms: row.mtime_ms,
      size: row.size,
    },
    warnings,
  }
}

function findChildSid(context, parentSid, name) {
  const db = context.db
  if (!db) return null
  return dao.findChildEntry(db, { groupId: context.groupId, parentSid, name })?.sid ?? null
}
