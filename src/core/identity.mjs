// 身份层：名字校验、文件名投影、sid、码、display_id。
//
// 这里是 P0-8 / P0-9 的落点：2.0 的 `fileNameOf` **零净化**，
// 一个含 `..\` 的名字能一路 join 到工作区外面去写文件。2.1 的规则：
//   · 每**一段**都过 safeSegment（分类名、每级子路径、条目名）；
//   · 拒收的文件名用哈希，绝不用未通过校验的 name；
//   · 写盘前做 `path.resolve` 前缀断言（assertInside）。
import crypto from 'node:crypto'
import path from 'node:path'
import { CATEGORIES, categoryById } from '../categories.mjs'
import { SEPARATOR } from '../shortdoc.mjs'
import { wbError, CODES } from './envelope.mjs'

const ILLEGAL = /[\\/:*?"<>|\uFF5C]/
const CONTROL = /[\u0000-\u001F\u007F]/
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i
const MAX_SEGMENT = 64

/** 校验一段名字。返回 {ok} 或 {ok:false, reason, example}。 */
export function validateName(raw, { label = '名称' } = {}) {
  const text = String(raw ?? '')
  if (!text.trim()) {
    return { ok: false, code: CODES.INVALID_NAME, reason: `${label}是空的。`, example: '天使' }
  }
  if (text.trim().length > MAX_SEGMENT) {
    return { ok: false, code: CODES.INVALID_NAME, reason: `${label}超过 ${MAX_SEGMENT} 字：${text.trim().length} 字。`, example: '天使' }
  }
  if (ILLEGAL.test(text)) {
    const bad = text.match(ILLEGAL)[0]
    const readable = bad === '\uFF5C' ? '全角竖线 ｜（U+FF5C，它是文件名分隔符）' : bad
    return {
      ok: false,
      code: CODES.INVALID_NAME,
      reason: `${label}含非法字符 ${readable}。`,
      example: '把「A｜B」改成「A 与 B」或「A·B」；半角/全角竖线都不能进名字。',
    }
  }
  if (CONTROL.test(text)) {
    return { ok: false, code: CODES.INVALID_NAME, reason: `${label}含控制字符（含 NUL）。`, example: '删掉不可见字符。' }
  }
  const trimmed = text.replace(/[.\s]+$/u, '').trim()
  if (trimmed !== text.trim()) {
    return {
      ok: false,
      code: CODES.INVALID_NAME,
      reason: `${label}的开头/结尾有多余的点或空格（Windows 会静默吃掉，导致"写进去的读不回来"）。`,
      example: '「天使.」改成「天使」。',
    }
  }
  if (trimmed === '.' || trimmed === '..') {
    return { ok: false, code: CODES.INVALID_NAME, reason: `${label}不能是 . 或 ..`, example: '天使' }
  }
  if (RESERVED.test(trimmed)) {
    return { ok: false, code: CODES.INVALID_NAME, reason: `${label}是 Windows 保留名（CON/PRN/AUX/NUL/COM1-9/LPT1-9）。`, example: '「CON」改成「大祭司 Con」。' }
  }
  return { ok: true, value: trimmed }
}

/** 通过即返回规范值；不通过就抛 INVALID_NAME。 */
export function safeSegment(raw, options = {}) {
  const result = validateName(raw, options)
  if (!result.ok) throw wbError(result.code, result.reason, { hint: result.example, data: { value: String(raw ?? '') } })
  return result.value
}

/** 文件名 = 分类名｜子路径…｜条目名 .txt（分隔符是全角竖线）。 */
export function fileNameOf({ categoryId, subPath = [], name }) {
  const category = categoryById(categoryId)
  if (!category) {
    throw wbError(CODES.INVALID_NAME, `未知分类：${categoryId}`, { hint: `合法分类：${CATEGORIES.map((c) => `${c.id}(${c.name})`).join(' / ')}` })
  }
  const segments = [safeSegment(category.name, { label: '分类名' })]
  for (const [index, part] of (subPath ?? []).entries()) segments.push(safeSegment(part, { label: `子分类第 ${index + 1} 段` }))
  segments.push(safeSegment(name, { label: '条目名' }))
  return segments.join(SEPARATOR) + '.txt'
}

/** 子条目的 key 里要带父名（P0-1：祖先名路径从 txt 就能推，不依赖 parent_sid）。 */
export function entryKeyOf({ groupId, categoryId, sectionPath = '', ancestorPath = '', name }) {
  const material = [groupId, categoryId, sectionPath, ancestorPath, name].join('|')
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 16)
}

/** 写盘前的前缀断言：任何 rel 解析后必须仍在 root 里。 */
export function assertInside(root, rel) {
  const base = path.resolve(root)
  const abs = path.resolve(base, rel)
  if (abs !== base && !abs.startsWith(base + path.sep)) {
    throw wbError(CODES.INVALID_NAME, `路径越界：${rel}`, { hint: '名字里出现 .. 或绝对路径；改名字重试。', data: { root: base, resolved: abs } })
  }
  return abs
}

const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ'

function toBase36(n, width) {
  let out = ''
  let value = n
  while (value > 0) {
    out = BASE36[value % 36] + out
    value = Math.floor(value / 36)
  }
  return out.padStart(width, '0')
}

/**
 * 6 位 base36 冻结码。碰撞就重取。
 * `sid` 要跨表唯一可追踪：entries（含软删）+ revisions 都查一遍，
 * 免得 reset 之后复用了一个旧 sid、让台账指到新条目上。
 */
export function newSid(db, { attempts = 32 } = {}) {
  const existsEntry = db.prepare('SELECT 1 FROM entries WHERE sid=? LIMIT 1')
  const existsRev = db.prepare('SELECT 1 FROM revisions WHERE sid=? LIMIT 1')
  for (let i = 0; i < attempts; i += 1) {
    let sid = ''
    for (let c = 0; c < 6; c += 1) sid += BASE36[crypto.randomInt(0, 36)]
    if (existsEntry.get(sid) || existsRev.get(sid)) continue
    return sid
  }
  throw wbError(CODES.INTERNAL_ERROR, '分配 sid 失败：连续 32 次撞码。', { hint: '库太大或随机源异常；重试一次，仍失败就报告。' })
}

/** 组码就是 groups.gid，不进 codebook（P0-7）。 */
export function ensureGroupCode(db, gid) {
  return String(gid)
}

/**
 * 分类码：2 位十进制。**全库单调**（P0-7）：
 * 两个组各自的第 1 个分类不能都拿 01，否则 UNIQUE(scope,code) 直接炸。
 */
export function ensureCategoryCode(db, groupId, categoryId, { now = () => new Date().toISOString() } = {}) {
  const key = `${groupId}|${categoryId}`
  const hit = db.prepare("SELECT code FROM codebook WHERE scope='category' AND key=?").get(key)
  if (hit) return hit.code
  const current = Number(db.prepare("SELECT value FROM meta WHERE key='next_code_category'").get()?.value ?? 0)
  const next = current + 1
  if (next > 99) throw wbError(CODES.INTERNAL_ERROR, '分类码耗尽（上限 99）。', { hint: '不扩位：合并分类或归档不用的组。' })
  const code = String(next).padStart(2, '0')
  db.prepare("UPDATE meta SET value=? WHERE key='next_code_category'").run(String(next))
  db.prepare("INSERT INTO codebook(scope,key,code,created_at) VALUES ('category',?,?,?)").run(key, code, now())
  return code
}

/**
 * 文件码：3 位 base36（上限 46655）。
 * key 是**文件相对路径**，不是 entry_key——一篇 txt 里的父条目与子条目共用同一个文件码（§4.1 / P0-2）。
 */
export function ensureFileCode(db, file, { now = () => new Date().toISOString() } = {}) {
  const hit = db.prepare("SELECT code FROM codebook WHERE scope='file' AND key=?").get(file)
  if (hit) return hit.code
  const current = Number(db.prepare("SELECT value FROM meta WHERE key='next_code_file'").get()?.value ?? 0)
  const next = current + 1
  if (next > 46655) throw wbError(CODES.INTERNAL_ERROR, '文件码耗尽（上限 46655）。', { hint: '不扩位：归档不用的组。' })
  const code = toBase36(next, 3)
  db.prepare("UPDATE meta SET value=? WHERE key='next_code_file'").run(String(next))
  db.prepare("INSERT INTO codebook(scope,key,code,created_at) VALUES ('file',?,?,?)").run(file, code, now())
  return code
}

/** `组码-分类码-文件码-sid`。 */
export function displayId(row) {
  return [row.group_id, row.category_code, row.file_code, row.sid].join('-')
}

/** 从右往左切：末 6 = sid，前 3 = file，前 2 = category，剩下 = gid。 */
export function parseDisplayId(text) {
  const raw = String(text ?? '').trim()
  const m = /^([0-9A-Za-z]{2})-([0-9A-Za-z]{2})-([0-9A-Za-z]{3})-([0-9A-Za-z]{6})$/.exec(raw)
  if (!m) return null
  return { gid: m[1], categoryCode: m[2], fileCode: m[3], sid: m[4] }
}

/** 内容指纹：读回来的 hash 与库里比，抓"外部改过 txt 但 rev 没变"。 */
export function contentHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

/** 拒收/抢救文件名的安全写法：`{ts}-{sha256(name)[:8]}.md`（绝不用未通过校验的 name）。 */
export function safeDumpName(name, { stamp = new Date().toISOString().replace(/[:.]/g, '-') } = {}) {
  const digest = crypto.createHash('sha256').update(String(name ?? ''), 'utf8').digest('hex').slice(0, 8)
  return `${stamp}-${digest}.md`
}
