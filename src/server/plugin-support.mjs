// index.js 的纯辅助函数（2026-12-05 拆分：把 Host 半边压回 ≤300 行）。
// 这里只放**不依赖注册流程**的东西：日志/配置归一/失败摘要/渲染文本。
// 可改：内部实现 —— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
import os from 'node:os'
import path from 'node:path'

export const PERMISSIVE = { type: 'object', additionalProperties: true }

const FAILURE_DATA_KEYS = ['currentRev', 'sid', 'candidates', 'suggest', 'conflictFile', 'draftId', 'existing', 'children', 'found', 'expected', 'legal']

export function describeRawBody(request) {
  const raw = request?.body
  if (raw === undefined) return 'undefined'
  if (raw === null) return 'null'
  const kind = typeof raw
  const ctor = raw && raw.constructor && raw.constructor.name ? `:${raw.constructor.name}` : ''
  const size = typeof raw === 'string' ? raw.length : ArrayBuffer.isView(raw) ? raw.byteLength : ''
  return `${kind}${ctor}${size === '' ? '' : `(${size})`}`
}

export function describeRequestKeys(request) {
  if (!request || typeof request !== 'object') return '（不是对象）'
  try {
    return Object.keys(request).slice(0, 14).join('|') || '（空）'
  } catch {
    return '（读不到）'
  }
}

const LOG_SUMMARY_ACTIONS = new Set(['confirm', 'scan', 'import', 'task', 'regroup'])

/** 面板请求落盘时把大数组压成 `[N 项]`，避免日志被 selected 撑爆。 */
export function summarizePanelBodyForLog(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body
  const action = typeof body.action === 'string' ? body.action : ''
  if (!LOG_SUMMARY_ACTIONS.has(action)) return body
  const selected = Array.isArray(body.selected) ? body.selected : null
  const roles = body.roles && typeof body.roles === 'object' ? body.roles : null
  const revoke = Array.isArray(body.revoke) ? body.revoke : null
  return {
    ...body,
    selected: selected ? `[${selected.length} 项]` : body.selected,
    roles: roles ? `[${Object.keys(roles).length} 项]` : body.roles,
    revoke: revoke ? `[${revoke.length} 项]` : body.revoke,
    summary: {
      action,
      selectedCount: selected ? selected.length : null,
      selectedFirst: selected && selected.length > 0 ? selected[0] : null,
      rolesCount: roles ? Object.keys(roles).length : 0,
      revokeCount: revoke ? revoke.length : 0,
      replace: body.replace === true,
      mode: body.mode ?? null,
      group: body.group ?? null,
    },
  }
}

export function optionalService(ctx, serviceName) {
  try {
    return ctx?.[serviceName] ?? null
  } catch {
    return null
  }
}

export function logLine(ctx, level, message) {
  const logger = optionalService(ctx, 'logger')
  if (logger && typeof logger[level] === 'function') logger[level](message)
}

function resolveDataDir(ctx, config) {
  if (config.dataDir) return path.resolve(config.dataDir)
  const fromCtx = optionalService(ctx, 'dataDir')
  if (fromCtx) return path.resolve(String(fromCtx))
  if (process.env.DSH_PROFILE_DIR) return path.join(process.env.DSH_PROFILE_DIR, '.buildwordbook')
  return path.join(os.homedir(), '.dsh', 'plugin-data', 'buildwordbook')
}

export function normalizeConfig(ctx, raw = {}, { defaults, packageDir }) {
  const config = { ...defaults }
  for (const key of ['repoDir', 'studioDir', 'title']) {
    if (typeof raw?.[key] === 'string' && raw[key].trim()) config[key] = raw[key].trim()
  }
  if (typeof raw?.twoPhase === 'string' || typeof raw?.twoPhase === 'boolean') config.twoPhase = raw.twoPhase
  config.dataDir = resolveDataDir(ctx, raw ?? {})
  config.packageDir = packageDir
  const unknown = Object.keys(raw ?? {}).filter((key) => !['repoDir', 'studioDir', 'title', 'dataDir', 'twoPhase'].includes(key))
  if (unknown.length > 0) logLine(ctx, 'warn', `[worldbook] 忽略不认识的配置项：${unknown.join(', ')}`)
  return config
}

function describeFailureData(data) {
  if (!data || typeof data !== 'object') return ''
  const picked = {}
  for (const key of FAILURE_DATA_KEYS) {
    if (data[key] !== undefined) picked[key] = data[key]
  }
  for (const key of Object.keys(data)) {
    if (picked[key] === undefined && Object.keys(picked).length < 8) picked[key] = data[key]
  }
  const text = JSON.stringify(picked)
  if (!text || text === '{}') return ''
  return text.length > 800 ? `${text.slice(0, 800)}…（已截断）` : text
}

/** 工具回执 → 给宿主渲染的一段文本（失败时带上 code/hint/data 摘要）。 */
export function textOf(value) {
  if (!value || typeof value !== 'object') return String(value ?? '')
  if (value.data?.markdown) return value.data.markdown
  if (value.ok && typeof value.data?.text === 'string') return value.data.text
  if (!value.ok) {
    const detail = describeFailureData(value.data)
    return `✗ ${value.code}: ${value.message}${value.hint ? `\n→ ${value.hint}` : ''}${detail ? `\n${detail}` : ''}`
  }
  const data = value.data ?? {}
  if (Array.isArray(data.hits)) {
    return data.hits.map((hit) => `- ${hit.name}（${hit.category}｜${hit.field}，行 ${hit.lines?.[0]}-${hit.lines?.[1]}）\n  ${hit.snippet}`).join('\n') || '（没有命中）'
  }
  if (Array.isArray(data.rows)) {
    return data.rows.map((row) => `- ${row.name}｜${row.category}${row.sectionPath ? `｜${row.sectionPath}` : ''}${row.hasChildren ? '（有子条目）' : ''} — ${row.brief}`).join('\n') || '（主表是空的）'
  }
  return JSON.stringify(value, null, 2)
}
