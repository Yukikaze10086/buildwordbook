// 代理层守卫与门禁（2026-12-01）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-proxy-guard
//
// 「代理层」= wb_* 工具的唯一出口（src/tools/impl.mjs#invokeTool）。它带着锁、台账、
// rev 三判、两段式闸门与保真校验 —— 这个插件的全部价值都挂在它身上。
//
// 判定**只针对一种行为**：agent 不尝试传参，直接去读本地文件。具体三样：
//   ① 直接把 txt / 受管目录的路径当参数递进来（拿工具当文件句柄）；
//   ② 检索词写成 grep / shell 命令（拿工具转发命令行）；
//   ③ 不带范围地整读图书馆级数据（limit 上千、all:true 且没有目标）。
// 正常传参（sid / name+category / scene / graph query / 投递侧来源路径）**一律不劝** ——
// 那是设计好的入口，不是绕过。
//
// 拦住了怎么办：给钥匙，而不是让人卡死。
// 连续 2 次传参查询失败（查不到 / 多条命中 / 结构不合格）→ core/unlock.mjs 自动发一把钥匙，
// 拿到钥匙后这些原始读取全部放行。机器只数次数，不替人判断该不该看原文。

import { warn, wbError, CODES } from './envelope.mjs'
import { isUnlocked, unlockStatus } from './unlock.mjs'
import { describeLevel, probeLevelOf, probeVerdict } from './probe.mjs'

/** 警告码（已登记在 core/envelope.mjs 的 WARNING_CODES）。 */
export const PROXY_ROUTE = 'PROXY_ROUTE'
export const UNLOCK_USED = 'UNLOCK_USED'

/**
 * 受管目录 / 文件：这些位置**只能**经代理层读写。
 * 手改会断台账、绕开闸门、让 rev 失效 —— AGENTS.md §7 第 11 条。
 * 注意不含「投递」：那是用户投料侧，wb_sources{path} 读它是正常用法。
 */
const MANAGED_MARKERS = Object.freeze([
  '设定条目',
  '成品',
  '工作日志',
  '草稿',
  '设定条目.db',
  'features.json',
  'bindings.json',
  'panel-settings.json',
])

/** 绝对路径：盘符开头、UNC 开头、或根挂载点开头。 */
const ABSOLUTE_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\|\/)/

/** 内容型参数：正文里出现路径是**正常**的（用户原文本来就写来源路径），不判。 */
const CONTENT_KEYS = new Set(['markdown', 'text', 'before', 'after', 'key'])

/** 产出型参数：本来就必须落在 成品/ 之内，不能因为出现「成品」就警告。 */
const OUTPUT_KEYS = new Set(['out', 'outDir'])

/** grep / shell 命令的形状（字面量正则：里面同时有单引号和反引号，用字符串拼会截断）。 */
const SHELL_COMMAND_RE = /(?:^|[\s"'(])(?:grep|rg|ripgrep|findstr|Select-String|Get-Content|pwsh|bash|cat|ls|find|dir|type)(?=[\s"')]|$)/i

/** 管道 / 串联 / 命令替换：这些是「在拼命令」，不是「在搜内容」。 */
const SHELL_INJECTION_RE = /[|&;]{1,2}\s|\$[({]/

/** 一次性整读的门槛：超过它不算查几条看看，算整读。 */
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

/**
 * 这次调用算不算「绕过传参、直接读本地文件」。
 *
 * @param {{tool?: string, args?: object}} input
 * @returns {{bypass: boolean, kinds: {kind: string, key: string, value: string}[]}}
 */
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

/**
 * 门禁：绕过传参的调用，没有钥匙就拒。
 *
 * @returns {{verdict: object, unlocked: object|null, warnings: object[]}}
 * @throws {import('./envelope.mjs').WbError} NEEDS_KEY
 */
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

  /**
   * 第二维：阶梯式权限探针（2026-12-02）。
   * 连续查询失败会放宽"只读查错"的窗口，但**写意图永远拒**（底线）。
   */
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

/**
 * 本次调用的守卫结论挂到 context 上，由回执层（index.js）拼进 warnings。
 * 为什么不改返回值：返回值是 core 的数据契约；往里塞宿主侧的告警数组，
 * 每个消费方（面板、导图、导出）都要多处理一个分支。
 */
export function rememberProxyWarnings(context, warnings) {
  if (!context || !Array.isArray(warnings) || warnings.length === 0) return
  const merged = Array.isArray(context.proxyWarnings) ? context.proxyWarnings : []
  context.proxyWarnings = [...merged, ...warnings]
}
