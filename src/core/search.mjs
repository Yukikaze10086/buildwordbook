// 搜索（施工 §7 `wb_search`）：两种模式。
//   content —— 搜正文（txt 现读，命中的是行区间与片段）
//   index   —— 主表浏览（库里的条目清单，**没有行号**，是"没命中时看一眼全局"的入口）
import fs from 'node:fs'
import path from 'node:path'
import { parseBody, parseFileName } from '../shortdoc.mjs'
import { displayId } from './identity.mjs'
import { outlineOf } from './outline.mjs'
import { listDocFiles, prepareForRead, findEntryByFileScan } from './reconcile.mjs'
import * as dao from '../store/dao.mjs'
import { wbError, CODES } from './envelope.mjs'

const INDEX_LIMIT_MAX = 200
const CONTENT_LIMIT_MAX = 50

function hitOf({ text, q, fileName, block, fieldName, fieldText, lineStart, snippetChars }) {
  const idx = fieldText.toLowerCase().indexOf(q.toLowerCase())
  if (idx < 0) {
    if (!String(block?.title ?? '').toLowerCase().includes(q.toLowerCase())) return null
  }
  const at = Math.max(0, idx)
  const from = Math.max(0, at - Math.floor(snippetChars / 3))
  const snippet = fieldText.slice(from, from + snippetChars).replace(/\s+/g, ' ').trim()
  return {
    file: fileName,
    name: block.title,
    field: fieldName,
    lines: [block.startLine, block.endLine],
    focusLine: lineStart + (fieldText.slice(0, at).split('\n').length - 1),
    snippet,
    ...(idx >= 0 ? {} : { matchedIn: 'name' }),
    ...(typeof text === 'number' ? {} : {}),
  }
}

/** content 模式：逐篇扫，命中字段 + 片段 + 行区间。 */
function searchContent(context, { q, category, limit, snippetChars }) {
  const prepared = prepareForRead(context)
  const files = listDocFiles(context)
  const hits = []
  let total = 0
  const needle = String(q)
  for (const fileName of files) {
    const parsed = parseFileName(fileName)
    if (category && parsed.categoryId !== category) continue
    const abs = path.join(context.dirs.docs, fileName)
    let text = ''
    try {
      text = fs.readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const outline = outlineOf(text)
    if (!outline.ok) continue
    const body = parseBody(text, { fileName })
    const blocks = [outline.head, ...outline.children]
    const parsedBlocks = [body.head, ...(body.head?.children ?? [])]
    for (const [index, block] of blocks.entries()) {
      const parsedBlock = parsedBlocks[index]
      const fields = {
        /**
         * **名称**也必须参与正文检索（2026-11-27 修）：以前只搜四个字段，
         * 于是 `wb_search{q:"张三"}` 搜不到「张三」这条 —— 名字明明就在第一行。
         * 用户与 agent 的第一直觉都是"按名字搜"，这条必须成立。
         */
        名称: block.title ?? '',
        简介: parsedBlock?.summary ?? '',
        详情: parsedBlock?.detail ?? '',
        用户原文: parsedBlock?.sourceBlock ?? '',
        'AI 补充': parsedBlock?.aiBlock ?? '',
      }
      for (const [fieldName, fieldText] of Object.entries(fields)) {
        if (!fieldText) continue
        if (!fieldText.toLowerCase().includes(needle.toLowerCase())) continue
        total += 1
        const row = index === 0 ? { sid: null, name: block.title } : { sid: null, name: block.title }
        void row
        const lineStart = block.fields?.find((f) => f.name === fieldName)?.startLine ?? block.startLine
        if (hits.length < limit) {
          hits.push({
            ...hitOf({ text: 0, q: needle, fileName, block, fieldName, fieldText, lineStart, snippetChars }),
            category: parsed.categoryId,
            sectionPath: (parsed.subPath ?? []).join('｜'),
          })
        }
      }
    }
  }
  return {
    mode: 'content',
    total,
    returned: hits.length,
    truncated: total > hits.length,
    hits,
    warnings: prepared.warnings ?? [],
    scanned: files.length,
  }
}

/** index 模式：主表浏览（库里有就用库，没有就扫文件名 —— 真相是 txt）。 */
function searchIndex(context, { q, category, limit }) {
  const db = context.db
  const needle = q ? String(q).toLowerCase() : null
  const rows = []
  if (db) {
    for (const row of dao.listEntries(db, { groupId: context.groupId, categoryId: category })) {
      if (row.parent_sid !== null) continue
      if (needle && !(`${row.name} ${row.brief ?? ''}`.toLowerCase().includes(needle))) continue
      rows.push({
        sid: row.sid,
        displayId: displayId(row),
        name: row.name,
        category: row.category_id,
        sectionPath: row.section_path,
        brief: row.brief ?? '',
        rev: row.current_rev,
        hasChildren: dao.hasChildren(db, row.sid),
        _file: row.file,
      })
    }
    return { mode: 'index', total: rows.length, returned: Math.min(rows.length, limit), truncated: rows.length > limit, rows: rows.slice(0, limit) }
  }
  // 没有库：按文件名浏览
  for (const fileName of listDocFiles(context)) {
    const parsed = parseFileName(fileName)
    if (!parsed.ok) continue
    if (category && parsed.categoryId !== category) continue
    if (needle && !parsed.entryName.toLowerCase().includes(needle)) continue
    rows.push({
      sid: null,
      displayId: null,
      name: parsed.entryName,
      category: parsed.categoryId,
      sectionPath: (parsed.subPath ?? []).join('｜'),
      brief: '',
      rev: 0,
      hasChildren: null,
      _file: fileName,
    })
  }
  return { mode: 'index', total: rows.length, returned: Math.min(rows.length, limit), truncated: rows.length > limit, rows: rows.slice(0, limit), warnings: [{ code: 'UNINDEXED', message: '还没有库：这一页按文件名列出，写之前会先建索引。' }] }
}

export function searchEntries(context, { q = null, category = null, mode = 'content', limit = 20, snippetChars = 200 } = {}) {
  if (!['content', 'index'].includes(mode)) {
    throw wbError(CODES.INVALID_CONTENT, `mode 只能是 content / index，收到：${mode}`, { hint: 'content 搜正文；index 是主表浏览。' })
  }
  const maxLimit = mode === 'index' ? INDEX_LIMIT_MAX : CONTENT_LIMIT_MAX
  const safeLimit = Math.max(1, Math.min(maxLimit, Number(limit) || 20))
  const safeSnippet = Math.max(40, Math.min(1000, Number(snippetChars) || 200))
  if (mode === 'content') {
    if (!q) throw wbError(CODES.INVALID_CONTENT, 'content 模式需要 q。', { hint: '要浏览全部条目请用 mode:"index"。' })
    return searchContent(context, { q, category, limit: safeLimit, snippetChars: safeSnippet })
  }
  return searchIndex(context, { q, category, limit: safeLimit })
}

/** 未命中时的三级阶梯（§9.5）：同会话、同查询键、30 分钟窗口。 */
const escalationWindow = new Map()

export function escalationFor({ sessionId, query, scope = 'entry' }) {
  const key = `${sessionId}:${query}`
  const now = Date.now()
  const hit = escalationWindow.get(key)
  const state = hit && now - hit.at < 30 * 60 * 1000 ? hit : { count: 0, at: now }
  state.count += 1
  state.at = now
  escalationWindow.set(key, state)
  if (state.count === 1) return { level: 1, allowed: false, hint: '改写名字/换个说法再试一次（同一次会话里第二次会给你主表浏览）。' }
  if (state.count === 2) return { level: 2, allowed: true, tool: 'wb_search', params: { mode: 'index', q: query } }
  return { level: 3, allowed: true, scope: 'files', readonly: true, hint: '主表里也没有：确认盘上确实没有这篇 txt 之后，再考虑自建条目。' }
}

export function resetEscalation(sessionId, query = null) {
  /**
   * 命中一次就**清零这一条查询的阶梯**（W-13）：不然上次没搜到攒到 level 3，
   * 用户改对名字之后再没搜到，会直接跳到"去盘上找文件"，而不是从"改写重试"开始。
   * 传 query 只清这一条；不传则清整个会话（切工作区、重置面板时用）。
   */
  if (query !== null && query !== undefined) {
    escalationWindow.delete(`${sessionId}:${query}`)
    return
  }
  for (const key of escalationWindow.keys()) if (!sessionId || key.startsWith(`${sessionId}:`)) escalationWindow.delete(key)
}

export { findEntryByFileScan }
