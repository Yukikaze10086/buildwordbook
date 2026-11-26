// 草稿流转（`wb_draft_write` / `wb_draft_read`）：工作流 B 的"细碎临时文件"。
//
// 为什么要独立工具：
//   · 拆解阶段的产物是**证据**（一段语料 → 一份草稿），不该混进 `设定条目/`，
//     否则对账会把草稿当新条目、导出会把它当设定；
//   · 也不该让 agent 自己 `fs.write`：路径越界、编码、命名冲突都没人兜。
// 落在 `工作区/草稿/拆解/<组目录>/`，与 `草稿/.已删/`、`拒收/`、`截断/` 同级但互不干扰。
import fs from 'node:fs'
import path from 'node:path'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'
import { assertInside } from './identity.mjs'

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
  return {
    file: relPath(context, abs),
    name: path.basename(fileName, '.md'),
    bytes,
    mode: existed ? mode : 'create',
    existed,
    reason: String(reason ?? '') || null,
  }
}

/** 读草稿：不带 name = 列目录；带 name = 读那一份（超长给 nextRange）。 */
export function draftRead(context, { name = null, maxChars = 6000, range = null } = {}) {
  const root = draftRoot(context)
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

/** 草稿清单（给 `wb_status` / 面板复用）。 */
export function listDraftFiles(context) {
  return draftRead(context, {})
}
