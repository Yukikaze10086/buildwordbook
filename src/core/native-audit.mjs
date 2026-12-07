// 原生访问统计（2026-12-02）：数 agent 用**宿主原生工具**直接碰受管目录的次数。
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readTextAuto } from '../util/index.mjs'

export const NATIVE_ACCESS_WARN_THRESHOLD = 20

const NATIVE_TOOLS = new Set(['read', 'grep', 'glob', 'write', 'edit', 'apply_patch', 'pwsh', 'bash', 'shell'])

const NATIVE_WRITE_TOOLS = new Set(['write', 'edit', 'apply_patch'])

const SHELL_WRITE_RE = /(?:^|[\s;&|])(?:Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|Clear-Content|del|erase|rm|rmdir|mv|cp|touch)\b|>>?\s*\S|Tee-Object/i

const MANAGED_MARKERS = ['设定条目', '/设定/', '\\设定\\', '/设定.db', '\\设定.db', '成品库', '成品', '/成品/', '\\成品\\', '创作台', '/工作区/', '\\工作区\\', '回收站', '草稿', '工作日志', '设定条目.db']

function managedIn(text) {
  return MANAGED_MARKERS.some((marker) => String(text).includes(marker))
}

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

export function auditSessionFile(file) {
  const { text } = readTextAuto(file)
  return auditSessionText(text)
}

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

const CACHE = new Map()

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

    if (CACHE.size > 8) CACHE.delete([...CACHE.keys()][0])
  }
  return {
    available: true,
    file,
    counts,
    cached,
    threshold: NATIVE_ACCESS_WARN_THRESHOLD,
    high: counts.managed >= NATIVE_ACCESS_WARN_THRESHOLD,

    writeHigh: Number(counts.writeManaged ?? 0) > 0,
  }
}
