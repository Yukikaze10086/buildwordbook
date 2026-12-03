// 控制面文件的位置守卫（2026-12-03，用户决断）。
//
// **控制面**指这几份"决定谁能干什么"的文件：
//   写票.json（并发写权的票）· unlock.json（绕过门禁的钥匙）
//   bindings.json（会话绑哪个组）· panel-settings.json（面板设置）
//
// 它们必须放在**插件数据目录**（`<dataDir>`，工作区之外）。理由不是整洁，是安全：
// agent 的工作区是 workspace-write —— 它**能写自己工作区里的文件**。票簿一旦落在工作区，
// agent 就可以直接改 JSON 伪造"我持有票"、清掉别人的队、甚至改写钥匙；插件层再怎么校验
// wb_* 的参数也没用，因为攻击面根本不在参数上。
//
// 以前的实现有 `?? context.paths.logs` 的回退：配置缺 dataDir 时票簿/钥匙会**静默落到
// 工作区工作日志目录**。这条回退等于把安全边界变成了"配置恰好正确"。现在删掉回退：
// 拿不到安全目录就**拒**（票：拒领，写不进去；钥匙：视为没有钥匙，门禁照旧拦）。

import path from 'node:path'
import { CODES, wbError } from './envelope.mjs'

/** 受保护的控制面文件（文档与测试共用一份清单）。 */
export const CONTROL_FILES = Object.freeze(['写票.json', 'unlock.json', 'bindings.json', 'panel-settings.json'])

/** 工作区里所有绝对路径根（含 cwd）：用于判断"某个路径是不是在用户区里"。 */
export function workspaceRootsOf(context) {
  const roots = new Set()
  for (const value of Object.values(context?.paths ?? {})) {
    if (typeof value === 'string' && path.isAbsolute(value)) roots.add(path.resolve(value))
  }
  if (typeof context?.cwd === 'string' && path.isAbsolute(context.cwd)) roots.add(path.resolve(context.cwd))
  return [...roots]
}

/** `file` 是否落在工作区内（含相等）。 */
export function isInsideWorkspace(context, file) {
  if (!file) return false
  const target = path.resolve(String(file))
  for (const root of workspaceRootsOf(context)) {
    const prefix = root.endsWith(path.sep) ? root : root + path.sep
    if (target === root || target.startsWith(prefix)) return true
  }
  return false
}

/**
 * 取控制面目录；不安全就抛（不回退到工作区）。
 * @returns {string} 绝对路径
 */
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

/**
 * 纯函数版：给**拿不到 context** 的调用方用（会话绑定、面板设置）。
 *
 * 2026-12-03（C7）：`bindings.json` 与 `panel-settings.json` 原来只判"有没有 dataDir"，
 * 不判位置 —— dataDir 落在工作区里时，agent 能改自己的组绑定/开关，组隔离形同虚设。
 */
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

/** 安全版：拿不到安全目录时返回 null（调用方决定"拒绝"还是"视为没有"）。 */
export function safeControlFile(context, name) {
  try {
    return path.join(controlDirOf(context), String(name))
  } catch {
    return null
  }
}

/** 断言某个控制面文件路径是安全的（供测试/诊断直接调用）。 */
export function assertControlFileSafe(context, file) {
  if (isInsideWorkspace(context, file)) {
    throw wbError(CODES.CONTROL_DIR_UNSAFE, `控制面文件落进了工作区：${file}`, {
      hint: '票 / 钥匙 / 绑定必须在插件数据目录（<dataDir>），不能在工作区里。',
    })
  }
  return true
}
