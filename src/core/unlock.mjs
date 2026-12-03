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
import { acquireLock } from './lock.mjs'
import { safeControlFile } from './control-plane.mjs'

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

/**
 * 只有**传参查询类**工具的失败才计数（2026-12-02，P2）。
 *
 * 为什么必须按工具分：`INVALID_CONTENT` 在这套系统里是**过载**的 ——
 *   · `wb_read` 参数形状不对 → 「你不会传参」，值得发钥匙；
 *   · `wb_export_book` 内容校验不过 → 「系统正确拦住了坏数据」，发钥匙等于奖励坏数据。
 * 2026-12-01 那次就是两次导出被拒 → 发了一把可读原始文件的会话钥匙（unlock.json 有据）。
 *
 * 多动作工具用 `{default, allow}` 描述：`action` 缺省时按工具自己的默认动作算。
 * 注意 `wb_export_graph` 的默认动作是 `export`（不是查询）；`wb_lineage` 的默认是 `timeline`。
 */
const LOOKUP_TOOLS = new Map([
  ['wb_read', null],
  ['wb_search', null],
  ['wb_list', null],
  ['wb_brief', null],
  ['wb_sources', { default: 'list', allow: ['list', 'check', 'text'] }],
  ['wb_lineage', { default: 'timeline', allow: ['history', 'revision', 'timeline'] }],
  ['wb_export_graph', { default: 'export', allow: ['query'] }],
])

/** 这次失败算不算「传参查询失败」。（导出 / 统计 / 写类工具恒为 false。） */
export function isLookupCall(tool, action = null) {
  const key = String(tool ?? '')
  if (!LOOKUP_TOOLS.has(key)) return false
  const rule = LOOKUP_TOOLS.get(key)
  if (!rule) return true
  return rule.allow.includes(String(action ?? rule.default ?? ''))
}

/** 钥匙使用痕迹的上限（防止 unlock.json 无限长）。 */
const USAGE_CAP = 20

/**
 * 钥匙落在**插件数据目录**（与 bindings.json / 写票.json 同层），且**不回退到工作区**：
 * 2026-12-03 用户决断 —— 工作区是 workspace-write，agent 能直接改写 unlock.json 给自己
 * 发一把钥匙，那门禁就形同虚设。拿不到安全目录时返回 null = 视为没有钥匙（fail closed）。
 */
function storeFile(context) {
  return safeControlFile(context, UNLOCK_FILE)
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

/**
 * 钥匙簿的读-改-写也要跨进程互斥（2026-12-03，C6）。
 *
 * 票簿一直有锁，钥匙簿以前没有：两个会话同时失败/解锁时，后写的会覆盖先写的计数，
 * 「连续 2 次失败」就可能永远到不了。锁文件与 unlock.json 同目录。
 */
function mutateStore(context, fn) {
  const file = storeFile(context)
  if (!file) return fn({ version: 1, subjects: {} })
  const lock = acquireLock({ lockFile: `${file}.lock` })
  try {
    const store = readStore(context)
    const result = fn(store)
    writeStore(context, store)
    return result
  } finally {
    lock.release()
  }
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

/** 把失败清单按工具分组，让 `why` 读得通（旧版把两个导出并列写成「传参查询失败」）。 */
function describeFailures(failures) {
  const byTool = new Map()
  for (const item of failures) {
    const tool = String(item?.tool ?? '(未知工具)')
    const list = byTool.get(tool) ?? []
    list.push(String(item?.code ?? ''))
    byTool.set(tool, list)
  }
  return [...byTool.entries()].map(([tool, codes]) => `${tool}(${codes.join('/')})`).join('、')
}

/** 记一次传参查询失败；够次数就发钥匙。 */
export function noteLookupFailure(context, { tool = '', action = null, error = null } = {}) {
  // P2：导出被内容校验拒掉不是"查不到"，不该拿钥匙（那等于奖励坏数据）
  if (!isLookupCall(tool, action)) return { counted: false, count: 0, issued: null }
  const code = String(error?.code ?? error?.name ?? '')
  if (!LOOKUP_FAILURE_CODES.has(code)) return { counted: false, count: 0, issued: null }
  return mutateStore(context, (store) => {
    const subject = subjectKeyOf(context)
    const { failures, key } = counterOf(store, subject)
    const next = [...failures, { at: new Date().toISOString(), tool, code, message: String(error?.message ?? '').slice(0, 200) }].slice(-5)
    let issued = key
    if (next.length >= FAILURES_BEFORE_KEY && !activeUnlock(context)) {
      issued = {
        key: crypto.randomBytes(9).toString('hex'),
        at: new Date().toISOString(),
        ttl: KEY_TTL_MS,
        why: `连续 ${next.length} 次传参查询失败：${describeFailures(next)}`,
        usage: [],
      }
    }
    store.subjects[subject] = { failures: next, key: issued }
    return { counted: true, count: next.length, issued: issued && issued.key !== key?.key ? issued : null }
  })
}

/**
 * 记一次「钥匙被用于原始读取」（2026-12-02）。
 *
 * 旧版只把 `UNLOCK_USED` 写进回执 warning —— 回执看完就没了，事后无法回答
 * 「这把钥匙发出去之后，agent 到底读了什么」。留痕要留在盘上。
 */
export function noteUnlockUsed(context, { tool = '' } = {}) {
  return mutateStore(context, (store) => {
    const subject = subjectKeyOf(context)
    const current = store.subjects[subject]
    if (!current || !current.key) return { recorded: false, count: 0 }
    const usage = [...(Array.isArray(current.key.usage) ? current.key.usage : []), { at: new Date().toISOString(), tool: String(tool ?? '') }].slice(-USAGE_CAP)
    store.subjects[subject] = { failures: current.failures ?? [], key: { ...current.key, usage } }
    return { recorded: true, count: usage.length }
  })
}

/** 传参查询成功 → 清零（它已经会用结构化入口了）。 */
export function noteStructuredSuccess(context) {
  // 快路径：没有失败记录就什么都不做 —— 这是**每次成功调用**都会走的路，不能每次都开锁
  const quick = readStore(context).subjects?.[subjectKeyOf(context)]
  if (!quick || !Array.isArray(quick.failures) || quick.failures.length === 0) return undefined
  return mutateStore(context, (store) => {
    const subject = subjectKeyOf(context)
    const current = store.subjects[subject]
    if (!current) return undefined
    if (!Array.isArray(current.failures) || current.failures.length === 0) return undefined
    store.subjects[subject] = { failures: [], key: current.key ?? null }
    return { cleared: true }
  })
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
    /** 这把钥匙被用于原始读取的次数（审计用：只记"发过"不够） */
    usageCount: Array.isArray(key?.usage) ? key.usage.length : 0,
    lastUsedAt: Array.isArray(key?.usage) && key.usage.length > 0 ? key.usage.at(-1)?.at ?? null : null,
  }
}
