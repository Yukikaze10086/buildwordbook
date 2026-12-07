// 身份层：名字校验、文件名投影、sid、码、display_id。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-identity
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import crypto from 'node:crypto'
import path from 'node:path'
import { CATEGORIES, categoryById } from '../shortdoc.mjs'
import { SEPARATOR } from '../shortdoc.mjs'
import { wbError, CODES } from './envelope.mjs'
import * as dao from '../store/dao.mjs'

const ILLEGAL = /[\\/:*?"<>|\uFF5C]/
const CONTROL = /[\u0000-\u001F\u007F]/
const RESERVED = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i
const MAX_SEGMENT = 64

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

export function safeSegment(raw, options = {}) {
  const result = validateName(raw, options)
  if (!result.ok) throw wbError(result.code, result.reason, { hint: result.example, data: { value: String(raw ?? '') } })
  return result.value
}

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

export function entryKeyOf({ groupId, categoryId, sectionPath = '', ancestorPath = '', name }) {
  const material = [groupId, categoryId, sectionPath, ancestorPath, name].join('|')
  return crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 16)
}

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

export function newSid(db, { attempts = 32 } = {}) {
  for (let i = 0; i < attempts; i += 1) {
    let sid = ''
    for (let c = 0; c < 6; c += 1) sid += BASE36[crypto.randomInt(0, 36)]

    if (dao.sidTaken(db, sid)) continue
    return sid
  }
  throw wbError(CODES.INTERNAL_ERROR, '分配 sid 失败：连续 32 次撞码。', { hint: '库太大或随机源异常；重试一次，仍失败就报告。' })
}

export function ensureCategoryCode(db, groupId, categoryId, { now = () => new Date().toISOString() } = {}) {
  const key = `${groupId}|${categoryId}`
  const hit = dao.getCodebookCode(db, { scope: 'category', key })
  if (hit) return hit
  const current = Number(dao.getMeta(db, 'next_code_category') ?? 0)
  const next = current + 1
  if (next > 99) throw wbError(CODES.INTERNAL_ERROR, '分类码耗尽（上限 99）。', { hint: '不扩位：合并分类或归档不用的组。' })
  const code = String(next).padStart(2, '0')
  dao.setMeta(db, 'next_code_category', next)
  return dao.insertCodebookEntry(db, { scope: 'category', key, code, createdAt: now() })
}

export function ensureFileCode(db, file, { now = () => new Date().toISOString() } = {}) {
  const hit = dao.getCodebookCode(db, { scope: 'file', key: file })
  if (hit) return hit
  const current = Number(dao.getMeta(db, 'next_code_file') ?? 0)
  const next = current + 1
  if (next > 46655) throw wbError(CODES.INTERNAL_ERROR, '文件码耗尽（上限 46655）。', { hint: '不扩位：归档不用的组。' })
  const code = toBase36(next, 3)
  dao.setMeta(db, 'next_code_file', next)
  return dao.insertCodebookEntry(db, { scope: 'file', key: file, code, createdAt: now() })
}

export function displayId(row) {
  return [row.group_id, row.category_code, row.file_code, row.sid].join('-')
}

export function parseDisplayId(text) {
  const raw = String(text ?? '').trim()
  const m = /^([0-9A-Za-z]{2})-([0-9A-Za-z]{2})-([0-9A-Za-z]{3})-([0-9A-Za-z]{6})$/.exec(raw)
  if (!m) return null
  return { gid: m[1], categoryCode: m[2], fileCode: m[3], sid: m[4] }
}

export function contentHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

export function safeDumpName(name, { stamp = new Date().toISOString().replace(/[:.]/g, '-') } = {}) {
  const digest = crypto.createHash('sha256').update(String(name ?? ''), 'utf8').digest('hex').slice(0, 8)
  return `${stamp}-${digest}.md`
}
