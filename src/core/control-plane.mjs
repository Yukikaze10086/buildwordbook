// 控制面文件的位置守卫（2026-12-03，用户决断）。
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import path from 'node:path'
import { CODES, wbError } from './envelope.mjs'

export const CONTROL_FILES = Object.freeze(['写票.json', 'unlock.json', 'bindings.json', 'panel-settings.json'])

function workspaceRootsOf(context) {
  const roots = new Set()
  for (const value of Object.values(context?.paths ?? {})) {
    if (typeof value === 'string' && path.isAbsolute(value)) roots.add(path.resolve(value))
  }
  if (typeof context?.cwd === 'string' && path.isAbsolute(context.cwd)) roots.add(path.resolve(context.cwd))
  return [...roots]
}

function isInsideWorkspace(context, file) {
  if (!file) return false
  const target = path.resolve(String(file))
  for (const root of workspaceRootsOf(context)) {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep
    if (target === root || target.startsWith(prefix)) return true
  }
  return false
}

export function controlDirOf(context) {
  const dir = context?.config?.dataDir
  if (!dir) {
    throw wbError(
      CODES.CONTROL_DIR_UNSAFE,
      '控制面文件（票簿 / 钥匙 / 绑定）必须有插件数据目录：缺少 config.dataDir。',
      { hint: '不允许回退到用户工作区——工作区是 workspace-write，agent 能改票伪造写入权。请在 profile 里给插件配置 dataDir。' },
    )
  }
  const abs = path.resolve(String(dir))
  if (isInsideWorkspace(context, abs)) {
    throw wbError(CODES.CONTROL_DIR_UNSAFE, `插件数据目录落在工作区内：${abs}`, {
      hint: '把它移到工作区之外（profile 的插件数据目录）。放在工作区里的票/钥匙等于没有。',
      data: { dataDir: abs, roots: workspaceRootsOf(context) },
    })
  }
  return abs
}

export function assertDataDirSafe({ dataDir, roots = [], label = '控制面文件' } = {}) {
  if (!dataDir) {
    throw wbError(CODES.CONTROL_DIR_UNSAFE, `${label}必须有插件数据目录：缺少 dataDir。`, {
      hint: '不允许回退到用户工作区：工作区是 workspace-write，agent 能改它。',
    })
  }
  const abs = path.resolve(String(dataDir))
  for (const root of roots) {
    if (!root) continue
    const base = path.resolve(String(root))
    const prefix = base.endsWith(path.sep) ? base : base + path.sep
    if (abs === base || abs.startsWith(prefix)) {
      throw wbError(CODES.CONTROL_DIR_UNSAFE, `${label}的数据目录落在工作区内：${abs}`, {
        hint: '把它移到工作区之外（profile 的插件数据目录）。',
        data: { dataDir: abs, root: base },
      })
    }
  }
  return abs
}

export function safeControlFile(context, name) {
  try {
    return path.join(controlDirOf(context), String(name))
  } catch {
    return null
  }
}

function assertControlFileSafe(context, file) {
  if (isInsideWorkspace(context, file)) {
    throw wbError(CODES.CONTROL_DIR_UNSAFE, `控制面文件落进了工作区：${file}`, {
      hint: '票 / 钥匙 / 绑定必须在插件数据目录（<dataDir>），不能在工作区里。',
    })
  }
  return true
}
