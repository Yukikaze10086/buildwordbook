// 代理层钥匙（2026-12-01）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-unlock
//
// 问题：agent 正常该**传参查询**（sid / name+category / scene / graph query），
// 但它偶尔会遇到"查不到"——可能是查询本身是幻觉（记错了名字/分类），
// 也可能真是记录错了。这时如果还硬拦着不让它看原始数据，用户只会感到工具坏了。
//
// 规则（人定的，不是模型自定的）：
//   · 连续 **2 次**传参查询失败 → 自动发一把**钥匙**；
//   · 有钥匙时，原始读取（直接读 txt / 受管路径 / 整读图谱）全部放行；
//   · 成功完成一次传参查询 → 计数清零（说明它已经会用结构化入口了）；
//   · 钥匙是**会话级 + 30 分钟 TTL**，过期回到门禁态。
//
// 为什么按失败次数而不是按"我觉得它想明白了"：机器只能数次数，
// 而次数是可解释、可复现、可在回执里写清楚的。判断"该不该看原文"这件事，
// 交给次数，不交给模型的自我评估。

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

export const UNLOCK_FILE = 'unlock.json'
/** 连续多少次传参查询失败后发钥匙。 */
export const FAILURES_BEFORE_KEY = 2
/** 钥匙有效期。 */
export const KEY_TTL_MS = 30 * 60 * 1000

/** 算作"查询失败"的错误码：定位不到、多条命中、结构不合格。 */
const LOOKUP_FAILURE_CODES = new Set([
  'NOT_FOUND',
  'AMBIGUOUS',
  'DUPLICATE_NAME',
  'INVALID_CONTENT',
  'GROUP_REQUIRED',
  'NO_TIMESTAMP_SOURCE',
])

/** 钥匙落在插件数据目录（与 bindings.json 同层）；没有数据目录就退到工作区日志目录。 */
function storeFile(context) {
  const dir = context?.config?.dataDir ?? context?.paths?.logs ?? null
  return dir ? path.join(dir, UNLOCK_FILE) : null
}

/** 一个会话一份记录。没有会话 id（面板/脚本）时按组算。 */
export function subjectKeyOf(context) {
  return String(context?.sessionId ?? context?.groupId ?? 'default')
}

function readStore(context) {
  const file = storeFile(context)
  const empty = { version: 1, subjects: {} }
  if (!file) return empty
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || typeof parsed.subjects !== 'object') return empty
    return { version: 1, subjects: parsed.subjects ?? {} }
  } catch {
    return empty
  }
}

function writeStore(context, store) {
  const file = storeFile(context)
  if (!file) return
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

function counterOf(store, subject) {
  const current = store.subjects[subject]
  if (!current || typeof current !== 'object') return { failures: [], key: null }
  return { failures: Array.isArray(current.failures) ? current.failures : [], key: current.key ?? null }
}

/** 当前会话的钥匙（过期返回 null）。 */
export function activeUnlock(context) {
  const store = readStore(context)
  const { key } = counterOf(store, subjectKeyOf(context))
  if (!key) return null
  const at = Date.parse(key.at ?? '') || 0
  if (Date.now() - at > (Number(key.ttl) || KEY_TTL_MS)) return null
  return key
}

/** 传进去了钥匙，或本会话已经有有效钥匙 → 放行。 */
export function isUnlocked(context, providedKey = null) {
  const active = activeUnlock(context)
  if (!active) return null
  if (providedKey && String(providedKey) !== String(active.key)) {
    // 带了钥匙但对不上：不是放行，也不是"没钥匙"——按没钥匙处理，回执里会提示
    return null
  }
  return active
}

/** 记一次传参查询失败；够次数就发钥匙。 */
export function noteLookupFailure(context, { tool = '', error = null } = {}) {
  const code = String(error?.code ?? error?.name ?? '')
  if (!LOOKUP_FAILURE_CODES.has(code)) return { counted: false, count: 0, issued: null }
  const subject = subjectKeyOf(context)
  const store = readStore(context)
  const { failures, key } = counterOf(store, subject)
  const next = [...failures, { at: new Date().toISOString(), tool, code, message: String(error?.message ?? '').slice(0, 200) }].slice(-5)
  let issued = key
  if (next.length >= FAILURES_BEFORE_KEY && !activeUnlock(context)) {
    issued = {
      key: crypto.randomBytes(9).toString('hex'),
      at: new Date().toISOString(),
      ttl: KEY_TTL_MS,
      why: `连续 ${next.length} 次传参查询失败：${next.map((item) => `${item.tool}(${item.code})`).join('、')}`,
    }
  }
  store.subjects[subject] = { failures: next, key: issued }
  writeStore(context, store)
  return { counted: true, count: next.length, issued: issued && issued.key !== key?.key ? issued : null }
}

/** 传参查询成功 → 清零（它已经会用结构化入口了）。 */
export function noteStructuredSuccess(context) {
  const subject = subjectKeyOf(context)
  const store = readStore(context)
  const current = store.subjects[subject]
  if (!current) return
  if (!Array.isArray(current.failures) || current.failures.length === 0) return
  store.subjects[subject] = { failures: [], key: current.key ?? null }
  writeStore(context, store)
}

/** 给回执用的状态摘要（不含密钥原文以外的任何东西）。 */
export function unlockStatus(context) {
  const subject = subjectKeyOf(context)
  const { failures, key } = counterOf(readStore(context), subject)
  const active = activeUnlock(context)
  return {
    failures: failures.length,
    needed: Math.max(0, FAILURES_BEFORE_KEY - failures.length),
    unlocked: Boolean(active),
    key: active?.key ?? null,
    expiresAt: active ? new Date((Date.parse(active.at) || 0) + (Number(active.ttl) || KEY_TTL_MS)).toISOString() : null,
    lastFailure: failures.at(-1) ?? null,
    hasIssuedKey: Boolean(key),
  }
}
