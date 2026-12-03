// 「清单条目 → 来源清单 sources[]」的唯一映射规则（2026-12-02）。
//
// 为什么单独成模块：面板的 `confirmSelection` 与 `检测工具/repair-manifest.mjs` 都要做同一件事 ——
// 把 `清单.json` 里的条目翻成 `来源清单.json` 的 `sources[]`。两处各写一份映射，迟早走形
// （2.3 交接 §6.2 的 golden 与重生成脚本就是被"两份 build()"坑过一次）。
//
// 这里只放纯函数：不读盘、不碰库、不认识 context —— 谁都能 import，包括仓库外的运维脚本。

import path from 'node:path'
import { SOURCE_ROLES } from '../source-roles.mjs'

/**
 * 合法的投料角色（"能不能写进来源清单"的白名单）。
 *
 * 2026-12-03：这里原来手抄了一份与 `src/source-roles.mjs` 完全相同的数组（注释自己也写着
 * "同一张表"）。抄一份的代价是加角色要改两处、漏一处就出现"词表里有、白名单没放行"。
 * 现在**唯一事实源**在 `source-roles.mjs`，这里派生。
 */
export const VALID_ROLES = Object.freeze(Object.values(SOURCE_ROLES))

const VALID_ROLE_SET = new Set(VALID_ROLES)

/**
 * 「来源清单条目」的身份键：文件按**绝对路径**归一，链接按小写 URL。
 *
 * 为什么不用别的路径工具：`path.resolve()` 会把 `https://…` 揉成 `https:/…`，
 * 而有些既有 helper 走的是**宿主进程 cwd** —— 两个坑都会让"并集"把同一条来源认成两条。
 * 这里显式接收 cwd，谁调用谁负责给对。
 */
export function sourceKeyOf(cwd, item) {
  const raw = String(item?.url ?? item?.relPath ?? item?.path ?? '').trim()
  if (!raw) return ''
  if (/^https?:\/\//i.test(raw)) return `url:${raw.toLowerCase()}`
  const abs = path.isAbsolute(raw) ? raw : path.resolve(String(cwd ?? ''), raw)
  return `file:${abs.replace(/\\/g, '/').toLowerCase()}`
}

/**
 * 定一条来源的角色，并**如实报告有没有兜底**。
 *
 * 为什么要分两步（2026-12-02）：兜底成 `user-material` 意味着这条来源的引用会被判成
 * 「用户原文」层 —— 把 AI 转述/来源不明的文本静默升成用户亲口所述，是权威性问题。
 * 兜底可以保留（否则判层没有结论），但**必须能被说出口**：回执里报数量、核对表里打标记。
 */
export function roleOf(entry, roles = {}) {
  const chosen = roles?.[entry?.id]
  if (VALID_ROLE_SET.has(chosen)) return { role: chosen, coerced: false, original: chosen }
  const own = entry?.role
  if (VALID_ROLE_SET.has(own)) return { role: own, coerced: false, original: own }
  return { role: 'user-material', coerced: true, original: own ?? null }
}

/** 清单条目 → sources[]（字段与顺序就是来源清单的契约，改这里等于改契约）。 */
export function sourcesFromEntries(entries, { roles = {}, groupId = null } = {}) {
  return (Array.isArray(entries) ? entries : []).map((entry) => {
    const { role } = roleOf(entry, roles)
    return {
      path: entry.relPath ?? entry.path ?? entry.url,
      // 疑似角色（unknown / share / web-page）不是合法 role —— 兜底成 user-material，判层才有结论
      role,
      confirmed: true,
      group: entry.gid ?? groupId,
      kind: entry.kind,
      fingerprint: entry.fingerprint ?? null,
      label: entry.label,
      url: entry.url ?? null,
    }
  })
}

/** 兜底过的条目（给回执与核对表用：让"角色未定"这件事可见）。 */
export function coercedRoleEntries(entries, roles = {}) {
  return (Array.isArray(entries) ? entries : [])
    .map((entry) => ({ entry, info: roleOf(entry, roles) }))
    .filter((item) => item.info.coerced)
    .map(({ entry, info }) => ({
      id: entry.id ?? null,
      label: entry.label ?? entry.relPath ?? entry.path ?? null,
      original: info.original,
      role: info.role,
    }))
}
