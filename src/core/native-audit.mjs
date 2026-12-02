// 原生访问统计（2026-12-02）：数 agent 用**宿主原生工具**直接碰受管目录的次数。
//
// 为什么需要它：代理层门禁（NEEDS_KEY）只看 `wb_*` 的参数，看不见宿主原生的
// `read` / `grep` / `pwsh`。会话 e078a55a 里就是 23 次原生 read + 7 次 shell 直接读
// `草稿/拆解/*`、`工作日志/*`，还有两次 shell 动了 `成品/知识图谱.html` 和它的 .tmp ——
// 一次都没被拦，`unlock.json` 里也查不到。插件拦不住，但**至少要让这件事可见**。
//
// 数据源：`~/.dsh/sessions/*/<sessionId>/session.v4.jsonl.zstd`（与 2.3 交接 §8 同一份日志）。
// 只读；按 (文件, mtime, size) 缓存，避免每次 status 都解一遍 zstd。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readTextAuto } from '../util/zstd-jsonl.mjs'

/**
 * 超过这么多次「原生工具命中受管目录」就告警。
 *
 * 定 20 而不是 5/10：这是**信号**不是判罪 —— 人在 shell 里做运维（改名、体检、迁移）
 * 同样会被数进去，阈值太低会天天喊狼来了（会话 e078a55a 是 30 次，确实该看一眼；
 * 一次普通的"读几个文件"只会有 1–3 次）。真要收紧，改这一个常量即可。
 */
export const NATIVE_ACCESS_WARN_THRESHOLD = 20

/** 会被计入的原生工具（能读能写本地文件的那几个）。 */
const NATIVE_TOOLS = new Set(['read', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'pwsh', 'bash', 'shell'])

/** 明确是"写"的原生工具（缺口 1：原生写要单独计数，不能和只读混在一起）。 */
const NATIVE_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch'])

/** shell 里的写动作（重定向、文件写入、删除、移动、复制）。 */
const SHELL_WRITE_RE = /(?:^|[\s;&|])(?:Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|Clear-Content|del|erase|rm|rmdir|mv|cp|touch)\b|>>?\s*\S|Tee-Object/i

/**
 * 受管目录标记：新名与旧名都算（改名过渡期两边都可能出现）。
 * 与 core/proxy-guard.mjs 的 MANAGED_MARKERS 保持同一份语义。
 */
const MANAGED_MARKERS = ['设定条目', '成品库', '成品', '创作台', '工作区', '回收站', '草稿', '工作日志', '设定条目.db']

function managedIn(text) {
  return MANAGED_MARKERS.some((marker) => String(text).includes(marker))
}

/** 一次调用的参数里，哪些字段在描述路径/命令（其余字段里出现目录名不算绕读，例如 reason 文案）。 */
function targetTextOf(args) {
  const picked = []
  for (const key of ['file_path', 'path', 'pattern', 'command', 'cmd', 'args', 'dir']) {
    const value = args?.[key]
    if (typeof value === 'string' && value.trim()) picked.push(value)
  }
  return picked.join('\n')
}

function parseArgs(raw) {
  if (typeof raw === 'object' && raw) return raw
  if (typeof raw !== 'string') return {}
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

/**
 * 纯函数：从会话事件文本里数「原生工具命中受管目录」。
 * @param {string} text JSONL 文本
 * @returns {{calls:number, nativeCalls:number, managed:number, readManaged:number, shellManaged:number, samples:string[], lastAt:string|null}}
 */
export function auditSessionText(text) {
  const result = { calls: 0, nativeCalls: 0, managed: 0, readManaged: 0, shellManaged: 0, writeManaged: 0, samples: [], writeSamples: [], lastAt: null }
  for (const line of String(text ?? '').split(/\r?\n/)) {
    if (!line.trim()) continue
    let event
    try {
      event = JSON.parse(line)
    } catch {
      continue
    }
    if (event?.type !== 'tool/call') continue
    result.calls += 1
    const name = String(event?.data?.name ?? '')
    if (!NATIVE_TOOLS.has(name)) continue
    result.nativeCalls += 1
    const args = parseArgs(event?.data?.arguments)
    const target = targetTextOf(args)
    if (!target || !managedIn(target)) continue
    result.managed += 1
    // 缺口 1：原生**写**单独计数（read/grep/glob 与 shell 里的写动作分开）
    const writesViaTool = NATIVE_WRITE_TOOLS.has(name)
    const writesViaShell = (name === 'pwsh' || name === 'bash' || name === 'shell') && SHELL_WRITE_RE.test(target)
    if (writesViaTool || writesViaShell) {
      result.writeManaged += 1
      if (result.writeSamples.length < 3) result.writeSamples.push(`${name}: ${target.replace(/\s+/g, ' ').slice(0, 100)}`)
    } else if (name === 'read' || name === 'grep' || name === 'glob') result.readManaged += 1
    else result.shellManaged += 1
    if (result.samples.length < 5) result.samples.push(`${name}: ${target.replace(/\s+/g, ' ').slice(0, 120)}`)
    const at = event?.time ? new Date(Number(event.time)).toISOString() : null
    if (at) result.lastAt = at
  }
  return result
}

/** 读一条会话日志（.zstd 或纯 JSONL）。 */
export function auditSessionFile(file) {
  const { text } = readTextAuto(file)
  return auditSessionText(text)
}

/**
 * 找某个会话的日志文件：`<home>/sessions/<workspace-key>/<sessionId>/session.v4.jsonl.zstd`。
 * 目录名是工作区路径的编码形式，所以这里只按 sessionId 扫一层，不猜编码。
 */
export function sessionLogPath(sessionId, home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {
  if (!sessionId) return null
  const root = path.join(home, 'sessions')
  let dirs = []
  try {
    dirs = fs.readdirSync(root, { withFileTypes: true })
  } catch {
    return null
  }
  for (const entry of dirs) {
    if (!entry.isDirectory()) continue
    const candidate = path.join(root, entry.name, sessionId, 'session.v4.jsonl.zstd')
    if (fs.existsSync(candidate)) return candidate
  }
  return null
}

/** 缓存：同一份日志（mtime + size 不变）只解析一次。 */
const CACHE = new Map()

/**
 * 给上下文用：有会话 id 才查；查不到就返回 `{ available: false }`（不是错误）。
 * @param {object} context
 * @returns {{available:boolean, file?:string, counts?:object, high?:boolean, threshold?:number, cached?:boolean}}
 */
export function auditForContext(context) {
  const sessionId = context?.sessionId ?? null
  if (!sessionId) return { available: false, reason: '没有会话 id' }
  const file = sessionLogPath(sessionId) ?? null
  if (!file) return { available: false, reason: '找不到会话日志（可能不是 Desktop/本地会话）' }
  let stat
  try {
    stat = fs.statSync(file)
  } catch {
    return { available: false, reason: '会话日志不可读' }
  }
  const key = `${file}|${stat.size}|${stat.mtimeMs}`
  let counts = CACHE.get(key)
  let cached = true
  if (!counts) {
    try {
      counts = auditSessionFile(file)
    } catch (error) {
      return { available: false, reason: '会话日志解析失败：' + (error?.message ?? String(error)) }
    }
    cached = false
    CACHE.set(key, counts)
    // 只留最近 8 份，别让长跑进程把内存撑起来
    if (CACHE.size > 8) CACHE.delete([...CACHE.keys()][0])
  }
  return {
    available: true,
    file,
    counts,
    cached,
    threshold: NATIVE_ACCESS_WARN_THRESHOLD,
    high: counts.managed >= NATIVE_ACCESS_WARN_THRESHOLD,
    /** 缺口 1：原生**写**受管目录一次就算越权（阈值 1），与只读计数分开 */
    writeHigh: Number(counts.writeManaged ?? 0) > 0,
  }
}
