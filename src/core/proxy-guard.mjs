// 代理层守卫与门禁（2026-12-01）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-proxy-guard
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import { warn, wbError, CODES } from './envelope.mjs'
import { isUnlocked, unlockStatus } from './unlock.mjs'
import { describeLevel, probeLevelOf, probeVerdict } from './probe.mjs'

export const UNLOCK_USED = 'UNLOCK_USED'

const MANAGED_MARKERS = Object.freeze([
  '设定条目',
  '/设定/',
  '\\设定\\',
  '/设定.db',
  '\\设定.db',
  '成品',
  '/成品/',
  '\\成品\\',
  '工作日志',
  '/工作区/',
  '\\工作区\\',
  '草稿',
  '设定条目.db',
  'features.json',
  'bindings.json',
  'panel-settings.json',
])

const ABSOLUTE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/

const CONTENT_KEYS = new Set(['markdown', 'text', 'before', 'after', 'key'])

const OUTPUT_KEYS = new Set(['out', 'outDir'])

const SHELL_COMMAND_RE = /(?:^|[\s"'(])(?:grep|rg|ripgrep|findstr|Select-String|Get-Content|pwsh|bash|cat|ls|find|dir|type)(?=[\s"')]|$)/i

const SHELL_INJECTION_RE = /[|&;]{1,2}\s|\$[({]/

const BULK_LIMIT = 1000

function managedHit(value) {
  const text = String(value)
  if (!/[\\/]/.test(text)) return null
  return MANAGED_MARKERS.find((marker) => text.includes(marker)) ?? null
}

function* walkValues(args, key = null) {
  if (typeof args === 'string') {
    yield { key, value: args }
    return
  }
  if (!args || typeof args !== 'object') return
  for (const [childKey, childValue] of Object.entries(args)) {
    yield* walkValues(childValue, childKey)
  }
}

export function classifyProxyCall({ tool = '', args = {} } = {}) {
  const kinds = []
  const push = (kind, key, value) => {
    if (kinds.some((item) => item.kind === kind && item.key === key)) return
    kinds.push({ kind, key, value: String(value).slice(0, 120) })
  }

  for (const { key, value } of walkValues(args)) {
    if (!key || CONTENT_KEYS.has(key) || OUTPUT_KEYS.has(key)) continue
    const text = String(value).trim()
    if (!text) continue
    if (ABSOLUTE_PATH_RE.test(text)) {
      push('absolute-path', key, text)
      continue
    }
    const marker = managedHit(text)
    if (marker) push('managed-path', key, text)
  }

  const q = typeof args?.q === 'string' ? args.q.trim() : ''
  if (q && (SHELL_COMMAND_RE.test(q) || SHELL_INJECTION_RE.test(q))) push('grep-command', 'q', q)

  const limit = Number(args?.limit)
  if (Number.isFinite(limit) && limit >= BULK_LIMIT) push('bulk-dump', 'limit', String(limit))
  const hasTarget = Boolean(args?.sid || args?.name || args?.fileName || args?.target)
  const wantsEverything = args?.all === true || args?.action === 'all'
  if (wantsEverything && !hasTarget && !args?.out) push('bulk-dump', 'all', 'all 且无目标')

  return { bypass: kinds.length > 0, kinds }
}

const KIND_LABEL = {
  'absolute-path': '把本地绝对路径当参数',
  'managed-path': '直接指到受管目录里的文件',
  'grep-command': '检索词写成了 grep / shell 命令',
  'bulk-dump': '不带范围地整读',
}

function describeKinds(kinds) {
  return kinds.map((item) => `${KIND_LABEL[item.kind] ?? item.kind}（${item.key}）`).join('、')
}

const HOW_TO_QUERY =
  '传参入口：wb_brief{scene}（省上下文的注入包）、' +
  'wb_read{detail:"full", sid 或 name+category}（精准切片）、' +
  'wb_export_graph{action:"query", sid}（关系邻居）、' +
  'wb_sources{action:"list"}（来源台账）。'

export function assertProxyAllowed(context, { tool = '', args = {} } = {}) {
  const verdict = classifyProxyCall({ tool, args })
  if (!verdict.bypass) return { verdict, unlocked: null, warnings: [] }

  const active = isUnlocked(context, args?.key ?? null)
  if (active) {
    return {
      verdict,
      unlocked: active,
      warnings: [
        warn(
          UNLOCK_USED,
          `这次是**钥匙**解锁的原始读取（${describeKinds(verdict.kinds)}）：钥匙 ${active.key}。` +
            `依据：${active.why}。看完请判断「是查询幻觉还是记录错误」，并把结论写回条目。`,
        ),
      ],
    }
  }

  const probe = probeLevelOf(context)
  const decision = probeVerdict({ level: probe.level, tool, args, kinds: verdict.kinds })
  if (decision.action === 'allow') {
    return {
      verdict,
      unlocked: null,
      warnings: [
        warn(
          'PROBE_RELAXED',
          `探针放宽到 L${probe.level}（连续查询失败 ${probe.failures} 次）：这次以**只读**方式放行（${describeKinds(verdict.kinds)}）。` +
            '核对完请把结论写回条目；写操作仍然只走结构化入口。',
        ),
      ],
    }
  }

  const status = unlockStatus(context)
  const shortage = status.needed > 0 ? `还差 ${status.needed} 次` : '次数已够，但钥匙已过期'
  const ledger = describeLevel(probe.level, probe.failures)
  const message =
    decision.reason === 'write-bypass'
      ? `写操作不许绕过代理层：${describeKinds(verdict.kinds)}。写要走 wb_write / wb_move / wb_delete 的结构化入口（台账、rev、锁都挂在那里）。`
      : `这次调用是**绕过传参**直接读本地文件：${describeKinds(verdict.kinds)}。`
  throw wbError(CODES.NEEDS_KEY, message, {
    hint:
      (decision.reason === 'write-bypass'
        ? '把要改的内容写进 wb_write 的 markdown/target；改名/合并用 wb_move；删除用 wb_delete。'
        : `${HOW_TO_QUERY}连续 2 次传参查询失败会自动发一把钥匙（${shortage}），拿到后用 args.key 解锁原始读取。${ledger}`) +
      '绕过去读的代价是：没有锁、没有台账、rev 不参与三判，删减就不可见了。',
    data: { gate: verdict.kinds, unlock: status, tool, probe: { level: probe.level, failures: probe.failures, reason: decision.reason } },
  })
}

export function rememberProxyWarnings(context, warnings) {
  if (!context || !Array.isArray(warnings) || warnings.length === 0) return
  const merged = Array.isArray(context.proxyWarnings) ? context.proxyWarnings : []
  context.proxyWarnings = [...merged, ...warnings]
}
