// 草稿流转（`wb_draft_write` / `wb_draft_read`）：工作流 B 的"细碎临时文件"。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-drafts

import fs from 'node:fs'
import path from 'node:path'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'
import { assertInside } from './identity.mjs'
import { extractSpans, recordDraft, draftIndex } from './two-phase.mjs'

const DRAFT_DIR = '拆解'
const MAX_DRAFT_BYTES = 512 * 1024

function draftRoot(context) {
  return path.join(context.dirs.tempDocs, DRAFT_DIR, context.group.dir || '')
}

/** 把用户给的名字变成一个安全的 .md 文件名（拒绝越界、拒绝奇怪后缀）。 */
function safeDraftName(raw) {
  const text = String(raw ?? '').trim()
  if (!text) throw wbError(CODES.INVALID_CONTENT, '草稿要带 name。', { hint: '例如 {"name":"世界泡1-人物"}' })
  const base = text
    .replace(/[\\/]+/g, '-')
    .replace(/[:*?"<>|]+/g, '-')
    .replace(/\.+/g, '.')
    .replace(/^\.+/, '')
    .slice(0, 80)
  if (!base) throw wbError(CODES.INVALID_NAME, '草稿名不合法。', { hint: '不要用纯符号/纯点号做名字。' })
  return base.toLowerCase().endsWith('.md') ? base : `${base}.md`
}

/**
 * 写一份草稿。
 * `mode: 'create'`（默认，已存在就报错）/ `'append'`（续写）/ `'replace'`（整篇覆盖）。
 */
export function draftWrite(context, { name = null, text = '', mode = 'create', reason = '' } = {}) {
  const content = String(text ?? '')
  if (!content.trim()) throw wbError(CODES.INVALID_CONTENT, '草稿内容不能为空。')
  const bytes = Buffer.byteLength(content, 'utf8')
  if (bytes > MAX_DRAFT_BYTES) {
    throw wbError(CODES.INVALID_CONTENT, `单份草稿超过 ${Math.round(MAX_DRAFT_BYTES / 1024)}KB，请拆成几份。`, {
      hint: '草稿是"细碎临时文件"：一条/一段一份最好，太大反而失去拆解的意义。',
      data: { bytes, limit: MAX_DRAFT_BYTES },
    })
  }
  const root = draftRoot(context)
  const fileName = safeDraftName(name)
  const abs = assertInside(root, fileName)
  const existed = fs.existsSync(abs)
  fs.mkdirSync(root, { recursive: true })
  if (existed && mode === 'create') {
    throw wbError(CODES.INVALID_CONTENT, `草稿已存在：${fileName}`, {
      hint: '换一个名字，或用 mode:"append" 续写、mode:"replace" 覆盖。',
      data: { file: relPath(context, abs) },
    })
  }
  if (mode === 'append' && existed) fs.appendFileSync(abs, `\n${content}`, 'utf8')
  else fs.writeFileSync(abs, content, 'utf8')

  // ── 台账：这份草稿覆盖了哪些来源区间 ─────────────────────────
  // 写条目时的两段式闸门（core/two-phase.mjs）就靠这份台账对账：
  // 条目声明「用户原文：路径#行区间」，必须能追到覆盖同段区间的草稿。
  const spans = extractSpans(fs.readFileSync(abs, 'utf8'), { mode: 'draft' })
  recordDraft(context, { name: path.basename(fileName, '.md'), file: relPath(context, abs), chars: bytes, spans })

  return {
    file: relPath(context, abs),
    name: path.basename(fileName, '.md'),
    bytes,
    mode: existed ? mode : 'create',
    existed,
    spans: spans.length,
    reason: String(reason ?? '') || null,
    next:
      spans.length === 0
        ? '草稿里没认出「来源路径#行区间」。写条目时这段来源会被判成"没拆过"而拒写——补上形如 大肥鱼仓库/投递/xxx.txt#12-40 的行。'
        : `覆盖 ${spans.length} 段来源；聚合阶段用 wb_draft_read{entity:"…"} 只读该实体碎片。`,
  }
}

/** 读草稿：不带 name = 列目录；带 name = 读那一份（超长给 nextRange）。 */
export function draftRead(context, { name = null, entity = null, maxChars = 6000, range = null } = {}) {
  const root = draftRoot(context)

  /**
   * 按实体取碎片：聚合阶段**只面对单一实体的草稿**，不重喂整份语料。
   * 这是两段式省钱的那一半——拆解时把语料嚼碎，聚合时按实体取。
   */
  if (entity && !name) {
    const keyword = String(entity).trim()
    if (!keyword) throw wbError(CODES.INVALID_CONTENT, 'entity 不能为空。')
    const { drafts } = draftIndex(context)
    const hits = drafts.filter((draft) => draft.name.includes(keyword) || draft.file.includes(keyword))
    if (hits.length === 0) {
      throw wbError(CODES.NOT_FOUND, `没有和「${keyword}」相关的拆解草稿。`, {
        hint: '先 wb_draft_write 把该实体的来源拆开；或 wb_draft_read（不带 name/entity）看现有草稿名。',
        data: { drafts: drafts.map((d) => d.name).slice(0, 30) },
      })
    }
    const limit = Math.max(200, Math.min(60000, Number(maxChars) || 6000))
    let budget = limit
    const parts = []
    for (const draft of hits) {
      const abs = path.join(context.cwd, draft.file.split('/').join(path.sep))
      let text = ''
      try {
        text = fs.readFileSync(abs, 'utf8')
      } catch {
        continue
      }
      const slice = text.length > budget ? text.slice(0, Math.max(0, budget)) : text
      budget -= slice.length
      parts.push({
        name: draft.name,
        file: draft.file,
        chars: text.length,
        spans: draft.spans.length,
        text: slice,
        truncated: slice.length < text.length,
      })
      if (budget <= 0) break
    }
    const totalChars = parts.reduce((sum, p) => sum + p.chars, 0)
    return {
      entity: keyword,
      drafts: parts,
      total: parts.length,
      totalChars,
      truncated: parts.some((p) => p.truncated),
      next: `这就是「${keyword}」的全部拆解碎片（${parts.length} 份 / ${totalChars} 字）；照着它聚合写条目，不必再读原始语料。`,
    }
  }
  const listOf = () => {
    if (!fs.existsSync(root)) return []
    return fs
      .readdirSync(root)
      .filter((file) => file.toLowerCase().endsWith('.md'))
      .map((file) => {
        const abs = path.join(root, file)
        const stat = fs.statSync(abs)
        return {
          name: path.basename(file, '.md'),
          file: relPath(context, abs),
          bytes: stat.size,
          at: new Date(stat.mtimeMs).toISOString(),
        }
      })
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
  }

  if (!name) {
    const files = listOf()
    return {
      files,
      total: files.length,
      next: files.length === 0 ? '还没有拆解草稿：先用 wb_draft_write 把语料拆成一份份草稿。' : '按 name 读其中一份：wb_draft_read{name:"…"}',
    }
  }

  const fileName = safeDraftName(name)
  const abs = assertInside(root, fileName)
  if (!fs.existsSync(abs)) {
    throw wbError(CODES.NOT_FOUND, `找不到这份草稿：${fileName}`, {
      hint: '先 wb_draft_read（不带 name）看有哪些。',
      data: { candidates: listOf().map((item) => item.name).slice(0, 20) },
    })
  }
  const raw = fs.readFileSync(abs, 'utf8')
  const lines = raw.split('\n')
  let startLine = 1
  let endLine = lines.length
  if (range && /^\d+\s*-\s*\d+$/.test(String(range))) {
    const [from, to] = String(range).split('-').map((n) => Number(n.trim()))
    startLine = Math.max(1, from)
    endLine = Math.min(lines.length, Math.max(startLine, to))
  }
  const slice = lines.slice(startLine - 1, endLine).join('\n')
  const limit = Math.max(200, Math.min(60000, Number(maxChars) || 6000))
  const clipped = slice.length > limit
  return {
    name: path.basename(fileName, '.md'),
    file: relPath(context, abs),
    chars: raw.length,
    bytes: Buffer.byteLength(raw, 'utf8'),
    range: `${startLine}-${endLine}`,
    text: clipped ? slice.slice(0, limit) : slice,
    truncated: clipped,
    nextRange: clipped ? `${startLine + slice.slice(0, limit).split('\n').length - 1}-${endLine}` : null,
  }
}
