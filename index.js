// dsh-worldbook 2.1.0 —— Host 半边：只做**注册与转发**（施工 §4：≤300 行）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#index.js

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { contextForExec } from './src/core/context.mjs'
import { assertFeature } from './src/core/features.mjs'
import { ok, toReceipt, warn, CODES, wbError } from './src/core/envelope.mjs'
import { unlockStatus } from './src/core/unlock.mjs'
import { handlePanelRequest } from './src/server/index.mjs'
import { setSettingsStore } from './src/panel-settings.mjs'
import { makeBundledSkillProvider } from './src/skill-provider.mjs'
import {
  READ,
  SEARCH,
  LIST,
  BRIEF,
  SOURCES,
  LINEAGE,
  DRAFT_WRITE,
  DRAFT_READ,
  WRITE,
  MOVE,
  DELETE,
  RESTORE,
  GROUPS,
  GRAPH_LINK,
  GRAPH_EXPORT,
  EXPORT,
  MINDMAP,
  STATUS,
  VALIDATE,
  APPEND,
  GRAPH,
  EVOLUTION,
} from './src/tool-schemas.mjs'
import { TOOL_CATALOG, CATEGORIES, catalogByCategory } from './src/tool-catalog.mjs'
import { invokeTool } from './src/tools/impl.mjs'

export const name = 'worldbook'
export const inject = ['tools']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SKILL_ROOT = path.join(HERE, 'skills')

const DEFAULT_CONFIG = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书', twoPhase: 'enforce' }

/**
 * 从宿主给的 request 里取出面板请求体（**2026-11-28 修**）。
 *
 * 实盘证据（`<dataDir>/panel-requests.log`）：
 *     POST body=object:ReadableStream keys=（空） parsed={}
 * 也就是说宿主把面板请求递进来时：
 *   · `request` 本身是 **Web Request 实例**（键都在原型上，所以 `Object.keys` 是空的）；
 *   · `request.body` 是 **ReadableStream**，不是现成对象。
 * 以前这里只认"object"，于是把流当成了载荷 → `body.action` 读不到 → 掉进"无 action 快照分支"
 * → 回执没有 `phase` / `ready` → 按钮永远不变「智能导入」、顶部永远挂"还没加载到"。
 *
 * 现在的顺序：纯对象 → 字符串/字节 → Request 的 `.json()` / `.text()` → 流的 reader。
 */
async function readPanelBody(request) {
  /** 只认"普通对象"（排掉流 / Buffer / Blob / Request / URLSearchParams 这些"看着像对象"的东西）。 */
  const isPlainObject = (value) => {
    if (!value || typeof value !== 'object') return false
    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return false
    if (typeof value.getReader === 'function') return false
    if (typeof value.arrayBuffer === 'function' && typeof value.text === 'function') return false
    if (typeof value.append === 'function' && typeof value.getAll === 'function') return false
    const name = value.constructor && value.constructor.name
    return !name || name === 'Object'
  }

  /** JSON 文本或 query 文本 → 对象。 */
  const parseText = (value) => {
    if (typeof value !== 'string') return null
    const text = value.trim()
    if (!text) return null
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      /* 不是 JSON，再试 query 形式 */
    }
    try {
      const params = new URLSearchParams(text)
      const obj = {}
      for (const [key, item] of params) obj[key] = item
      if (Object.keys(obj).length > 0) return obj
    } catch {
      /* 两种都不是 */
    }
    return null
  }

  const toText = (value) => {
    if (typeof value === 'string') return value
    if (ArrayBuffer.isView(value)) return Buffer.from(value).toString('utf8')
    if (value instanceof ArrayBuffer) return Buffer.from(new Uint8Array(value)).toString('utf8')
    return null
  }

  // ① 现成对象（真宿主在别的路径上可能直接给对象）
  if (isPlainObject(request?.body)) return request.body
  for (const key of ['payload', 'data', 'json', 'params']) {
    if (isPlainObject(request?.[key]) && Object.keys(request[key]).length > 0) return request[key]
  }
  // ② 文本 / 字节
  const text = toText(request?.body)
  if (text !== null) {
    const parsed = parseText(text)
    if (parsed) return parsed
  }
  // ③ Web Request 自己会解析：`.json()` 最省事（content-type 由宿主保证）
  if (typeof request?.json === 'function') {
    try {
      const parsed = await request.json()
      if (parsed && typeof parsed === 'object') return parsed
    } catch {
      /* 被读过 / 不是 JSON：继续往下试 */
    }
  }
  if (typeof request?.text === 'function') {
    try {
      const parsed = parseText(await request.text())
      if (parsed) return parsed
    } catch {
      /* 同上 */
    }
  }
  // ④ 兜底：自己把流读完（8MB 上限）
  const stream = request?.body
  const readStream = async () => {
    const chunks = []
    let total = 0
    if (stream && typeof stream.getReader === 'function') {
      const reader = stream.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        const piece = Buffer.from(value)
        chunks.push(piece)
        total += piece.length
        if (total > 8 * 1024 * 1024) break
      }
    } else if (stream && typeof stream[Symbol.asyncIterator] === 'function') {
      for await (const chunk of stream) {
        const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        chunks.push(piece)
        total += piece.length
        if (total > 8 * 1024 * 1024) break
      }
    } else {
      return null
    }
    return Buffer.concat(chunks).toString('utf8')
  }
  try {
    const raw = await readStream()
    if (raw) {
      const parsed = parseText(raw)
      if (parsed) return parsed
    }
  } catch {
    /* 流已锁/已消费：只能放弃 */
  }
  return {}
}

/** 请求体在日志里长什么样：类型 + 前 240 字，便于下次直接看出宿主换没换形状。 */
function describeRawBody(request) {
  const raw = request?.body
  if (raw === undefined) return 'undefined'
  if (raw === null) return 'null'
  const kind = typeof raw
  const ctor = raw && raw.constructor && raw.constructor.name ? `:${raw.constructor.name}` : ''
  const size = typeof raw === 'string' ? raw.length : ArrayBuffer.isView(raw) ? raw.byteLength : ''
  return `${kind}${ctor}${size === '' ? '' : `(${size})`}`
}

/** request 对象上有哪些键（一次性排障用：宿主换实现时一眼就能看出来）。 */
function describeRequestKeys(request) {
  if (!request || typeof request !== 'object') return '（不是对象）'
  try {
    return Object.keys(request).slice(0, 14).join('|') || '（空）'
  } catch {
    return '（读不到）'
  }
}

/**
 * 「参数本身就是结论」的动作：只截断会把证据切掉（2026-12-02，P4）。
 *
 * 实测：三条 confirm 行 342–540 字符，`selected` 断在**第一个元素**、`roles` 整块丢失 ——
 * 事后回答不了"当时到底勾了哪些来源"，而那正是定位「清单被覆盖成 3 条」最想要的数据。
 * 这里把大数组换成「[N 项]」并另附一段 summary，剩下的字段原样保留（上限 2000）。
 */
const LOG_SUMMARY_ACTIONS = new Set(['confirm', 'scan', 'import', 'task', 'regroup'])

function summarizePanelBodyForLog(body) {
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


/**
 * 读一个**可选**的宿主服务。
 *
 * 为什么必须包 try/catch：Cordis 里访问没有在 `inject` 声明的服务属性会**直接抛错**
 * （实测诊断：「cannot get property "dataDir" without inject」）。这不是“可能没有”，
 * 而是“一读就炸”，而且炸在 apply() 的第一行，导致后面注册工具、注册技能全部不执行 ——
 * 表现就是整个插件静默消失（fiberPhase: failed）。可选服务一律走这里。
 */
function optionalService(ctx, name) {
  try {
    return ctx?.[name] ?? null
  } catch {
    return null
  }
}

function logLine(ctx, level, message) {
  const logger = optionalService(ctx, 'logger')
  if (logger && typeof logger[level] === 'function') logger[level](message)
}

/** 插件数据目录：绑定表**不能**放工作区（禁止事项 17）。 */
function resolveDataDir(ctx, config) {
  if (config.dataDir) return path.resolve(config.dataDir)
  const fromCtx = optionalService(ctx, 'dataDir')
  if (fromCtx) return path.resolve(String(fromCtx))
  if (process.env.DSH_PROFILE_DIR) return path.join(process.env.DSH_PROFILE_DIR, '.dsh-worldbook')
  return path.join(os.homedir(), '.dsh', 'plugin-data', 'dsh-worldbook')
}

function normalizeConfig(ctx, raw = {}) {
  const config = { ...DEFAULT_CONFIG }
  for (const key of ['repoDir', 'studioDir', 'title']) {
    if (typeof raw?.[key] === 'string' && raw[key].trim()) config[key] = raw[key].trim()
  }
  /**
   * 两段式：工具层默认强制（人走面板仍可放行）。
   * 2026-12-03（C5）：这行原来缩进在 for 循环里（行为恰好无害，但读的人会被带偏），
   * 且 `unknown` 白名单漏了 `twoPhase` —— 合法配置生效的同时日志却说"忽略不认识的配置项"。
   */
  if (typeof raw?.twoPhase === 'string' || typeof raw?.twoPhase === 'boolean') config.twoPhase = raw.twoPhase
  config.dataDir = resolveDataDir(ctx, raw ?? {})
  // 面板要把版本号显示在页签上，而版本只有 package.json 里有 —— 面板通道拿不到
  // `ctx.plugin.dir`，所以这里把包目录一起带给它（panel-api 的 versionOf() 会现读）。
  config.packageDir = HERE
  const unknown = Object.keys(raw ?? {}).filter((key) => !['repoDir', 'studioDir', 'title', 'dataDir', 'twoPhase'].includes(key))
  if (unknown.length > 0) logLine(ctx, 'warn', `[worldbook] 忽略不认识的配置项：${unknown.join(', ')}`)
  return config
}

/* ------------------------------ 工具外壳 ------------------------------ */

const PERMISSIVE = { type: 'object', additionalProperties: true }

/** 失败回执里值得回给模型的自救字段（顺序即优先级，其余字段补到 8 个为止）。 */
const FAILURE_DATA_KEYS = [
  'currentRev',
  'sid',
  'candidates',
  'suggest',
  'conflictFile',
  'draftId',
  'existing',
  'children',
  'found',
  'expected',
  'legal',
]

/**
 * 把失败回执的 `data` 压成一行给模型。
 *
 * 为什么必须做：`wb_read` 回「先 wb_read 拿 rev」却说不出 rev 是几号、
 * `REV_CONFLICT` 不回 `currentRev`、`NOT_FOUND` 不回 `candidates` —— 模型只能多调一次或瞎猜。
 * 上限 800 字，避免大对象（比如整份 body 回显）把上下文吃掉。
 */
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

function textOf(value) {
  if (!value || typeof value !== 'object') return String(value ?? '')
  if (value.data?.markdown) return value.data.markdown
  // 可直接粘贴的纯文本产出（wb_brief 的注入块、wb_draft_read 的正文）：原样给，别包成 JSON 转义
  if (value.ok && typeof value.data?.text === 'string') return value.data.text
  if (!value.ok) {
    // 失败时 `data` 里才是模型能自救的东西（currentRev / candidates / conflictFile / draftId / suggest）。
    // 只给 code+message+hint 会逼模型多调一次工具、或者干脆猜（2.1.0 的旧行为）。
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

function defineTool({ tool, description, parameters, feature = null, handler, render = null, category = null }) {
  return {
    name: tool,
    description,
    parameters,
    /**
     * 分类（读 / 写 / 维护 / 生成）：由 `buildDefinitions()` 从 tool-catalog 直接带进来，
     * 别再按名字反查 —— 旧名别名查不到主分类。
     */
    category,
    output: { schema: PERMISSIVE, render: (_args, value) => [{ type: 'text', text: render ? render(value) : textOf(value) }] },
    async execute(args = {}, exec) {
      const action = tool
      /**
       * context 提到 try 外面（2026-12-01）：代理层守卫的结论挂在 context 上，
       * 而**失败的回执恰恰最需要它** —— agent 用 grep 的思路去调工具、被规则拒了，
       * 这时候告诉它「该走结构化传参」才有人看。以前 catch 里拿不到 context，这条线索就丢了。
       */
      let context = null
      try {
        context = contextForExec(exec, currentConfig(), { mode: 'rw' })
        if (feature) assertFeature(context.paths.features, feature)
        const data = await handler(context, args ?? {}, exec)
        // core 在自己载荷里附带的结构化告警（如 wb_validate 的 PARTIAL_SCOPE）提到回执级
        const extra = Array.isArray(data?.warnings) ? data.warnings.filter((w) => w && typeof w === 'object' && w.code) : []
        return ok(action, data, { warnings: [...context.groupWarnings(), ...(context.proxyWarnings ?? []), ...extra] })
      } catch (error) {
        const receipt = toReceipt(action, error)
        const proxy = context?.proxyWarnings ?? []
        if (proxy.length > 0) receipt.warnings = [...(receipt.warnings ?? []), ...proxy]
        /**
         * 递钥匙（2026-12-01）。
         *
         * 连续 2 次传参查询失败后，别让 agent 干瞪眼：直接把钥匙放进失败回执，
         * 让它能拿原始数据去核对「是查询幻觉，还是记录真的错了」。
         * 还没够次数时只提一句还差几次——这不是拦人，是让人知道门在哪。
         */
        if (context) {
          const unlock = unlockStatus(context)
          // 有失败记录或已解锁时，把状态一并给出：让 agent 看得见"还差几次"，而不是只看到报错
          if (unlock.unlocked || unlock.failures > 0) {
            receipt.data = { ...(receipt.data ?? {}), unlock }
          }
          if (unlock.unlocked) {
            receipt.hint = [
              receipt.hint,
              `已发钥匙 ${unlock.key}（到 ${unlock.expiresAt} 有效）：现在可以传 args.key 解锁原始读取，去核对是查询幻觉还是记录错误。`,
            ]
              .filter(Boolean)
              .join(' ')
          } else if (unlock.failures > 0) {
            receipt.warnings = [
              ...(receipt.warnings ?? []),
              warn('UNLOCK_PENDING', `传参查询已连续失败 ${unlock.failures} 次；再失败 ${unlock.needed} 次会发钥匙，届时可解锁原始读取。`),
            ]
          }
        }
        return receipt
      }
    },
  }
}

/* 配置在 apply() 时固定；工具执行时读它（不依赖闭包里的原始对象） */
let CONFIG = { ...DEFAULT_CONFIG }
function currentConfig() {
  return CONFIG
}

/* ------------------------------ 工具实现 ------------------------------ */

function schemaOf(tool) {
  switch (tool) {
    case 'wb_list':
      return LIST
    case 'wb_search':
      return SEARCH
    case 'wb_read':
      return READ
    case 'wb_sources':
      return SOURCES
    case 'wb_lineage':
      return LINEAGE
    case 'wb_draft_write':
      return DRAFT_WRITE
    case 'wb_draft_read':
      return DRAFT_READ
    case 'wb_write':
      return WRITE
    case 'wb_move':
      return MOVE
    case 'wb_delete':
      return DELETE
    case 'wb_restore':
      return RESTORE
    case 'wb_groups':
      return GROUPS
    case 'wb_graph_link':
      return GRAPH_LINK
    case 'wb_export_book':
      return EXPORT
    case 'wb_export_mindmap':
      return MINDMAP
    case 'wb_export_graph':
      return GRAPH_EXPORT
    case 'wb_brief':
      return BRIEF
    case 'wb_status':
      return STATUS
    case 'wb_validate':
      return VALIDATE
    default:
      return null
  }
}

/** 新名工具（主名）+ 旧名别名，统一从这里生成注册项。 */
function buildDefinitions() {
  const out = []
    for (const entry of TOOL_CATALOG) {
    out.push({
      tool: entry.tool,
      description: entry.desc,
      parameters: schemaOf(entry.tool),
      feature: entry.feature,
      category: entry.category,
      handler: (context, args, exec) => invokeTool(context, entry.tool, args, exec),
    })
  }
  return out
}

/* ------------------------------ 注册 ------------------------------ */

export function apply(ctx, config) {
  CONFIG = normalizeConfig(ctx, config)
  // 面板通道的诊断日志走宿主 logger（`定位不到工作区` 这类问题必须能在宿主日志里查到原因）
  CONFIG.log = (level, message) => logLine(ctx, level, message)
  /**
   * 面板设置**独立存储**（2026-11-26 定稿）。
   *
   *   位置：`<dataDir>/panel-settings.json` —— profile 里"这个插件的数据目录"，
   *         和 bindings.json / last-workspace.json 放一起。
   *
   * 为什么不放插件代码同层（虽然用户提过）：插件目录是**代码目录** ——
   *   · 宿主会监视它（写文件可能触发插件重载，保存设置会"弹回去"）；
   *   · pnpm 更新/重装插件会整包替换，配置文件会丢；
   *   · 一份配置跟着代码走，换机器共享代码时也会被带跑。
   * 用户对此提出的更好方案见 HANDOFF「配置文件放哪」一节。
   *
   * 兼容：老的两处（插件目录、工作区/工作日志）都会在读取时**一次性搬过来**。
   */
  setSettingsStore(path.join(CONFIG.dataDir, 'panel-settings.json'))
  /**
   * 注册：**主名 + 旧名别名**，全部由 tool-catalog 生成（分类/描述/开关都在那份表里）。
   * handler 一律转发到 `invokeTool()` —— 面板走的是同一个出口，不存在"面板另写一份"。
   */
  const definitions = buildDefinitions().map((spec) => defineTool(spec))

  for (const definition of definitions) ctx.tools.register(definition)

  // 技能：bundle 自带的 skills/ 不在宿主的扫描根里，必须自己注册 provider。
  // 用 ctx.inject 是因为 skills 是可选服务：它缺席时插件仍应正常激活（工具照旧可用）。
  // **契约要点**：registerProvider 收的是**工厂函数**（宿主每次需要 provider 时调用它），
  // 传 provider 对象不算错但不符合宿主口径——2.0 当年就是传的工厂。
  const registerSkills = (skillCtx) => {
    try {
      const skills = optionalService(skillCtx, 'skills')
      if (!skills || typeof skills.registerProvider !== 'function') return
      skills.registerProvider(() => makeBundledSkillProvider({ skillRoot: SKILL_ROOT, providerName: 'worldbook-bundle' }))
    } catch (error) {
      logLine(ctx, 'warn', `[worldbook] 技能 provider 注册失败：${error.message}`)
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['skills'], registerSkills)

  // sessions 是可选服务：有它时，面板按 sessionId → sessions.get(id).header.cwd 自动定位工作区
  // （切会话/切工作区自动跟随）；没有它时退回面板传来的 cwd，并在回执里标注来源。
  let sessions = null
  if (typeof ctx.inject === 'function') {
    ctx.inject(['sessions'], (scope) => {
      sessions = optionalService(scope, 'sessions')
    })
  }

  // 面板通道（施工 §6.7）：面板不走工具，走 /api/worldbook；动作在这里转给与工具相同的 core。
  // connection 是可选服务：老版本 / 非 Web profile 没有它时，工具面照旧可用，面板缺席。
  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      CONFIG.panelRoute = {
        path: '/api/worldbook',
        registered: false,
        error: null,
        service: null,
        /** 'source'（index.js + src/）还是 'bundle'（dist/index.mjs）—— A/B 排查用 */
        entry: typeof __FACTORIES === 'undefined' ? 'source' : 'bundle',
      }
      try {
        CONFIG.panelRoute.service = typeof scope?.connection?.fetch?.register === 'function' ? 'connection.fetch' : 'missing'
        scope.connection.fetch.register({
          path: '/api/worldbook',
          methods: ['GET', 'POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const method = String(request?.method ?? 'GET').toUpperCase()
            // 宿主给的 body 可能是对象 / JSON 文本 / 字节 / Request —— 统一解析（见 readPanelBody）
            const body = await readPanelBody(request)
            /**
             * 请求落盘（`<dataDir>/panel-requests.log`）。
             *
             * 为什么要在**进 handlePanelRequest 之前**记：用户报"面板没数据/按钮不变"时，
             * 先要分清"请求压根没到插件路由"还是"到了但 body 没解析出来"。这条日志是唯一的十字路口证据。
             */
            try {
              const file = path.join(CONFIG.dataDir, 'panel-requests.log')
              fs.mkdirSync(CONFIG.dataDir, { recursive: true })
              /**
               * 摘要优先，再截断（2026-12-02，P4）。
               *
               * 旧版一律 `slice(0, 200)`：实测三条 confirm 行 342–540 字符，`selected` 断在
               * **第一个元素**、`roles` 整块丢失 —— 事后无法回答"当时到底勾了哪些来源"，
               * 而那正是定位「清单被覆盖成 3 条」最想要的数据。上限提到 2000（本文件已有 400 KB 轮转）。
               */
              const shown = summarizePanelBodyForLog(body)
              const parsedKeys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).join(',') || '（空）' : '（非对象）'
              fs.appendFileSync(
                file,
                `${new Date().toISOString()} ${method} body=${describeRawBody(request)} keys=${describeRequestKeys(request)} parsedKeys=${parsedKeys} parsed=${JSON.stringify(shown).slice(0, 2000)}\n`,
                'utf8',
              )
              if (fs.statSync(file).size > 400_000) fs.writeFileSync(file, '', 'utf8')
            } catch {
              /* 记日志失败不能影响请求本身 */
            }
            const result = await handlePanelRequest({ method, body, request, config: CONFIG, sessions })
            if (typeof Response === 'function') {
              return new Response(JSON.stringify(result.body), {
                status: result.status,
                headers: { 'content-type': 'application/json; charset=utf-8' },
              })
            }
            return result
          },
        })
        CONFIG.panelRoute.registered = true
      } catch (error) {
        CONFIG.panelRoute.error = error?.message ?? String(error)
        logLine(ctx, 'warn', `[worldbook] 面板路由注册失败：${error.message}`)
      }
      /**
       * 落一行启动标记（`<dataDir>/panel-boot.log`）。
       *
       * 为什么写盘而不是只打日志：宿主日志用户抓不到，而"面板拿不到数据"的第一问永远是
       * "当前跑的是哪一版、路由到底注册上没有"。有了这个文件，排障的人直接读盘就行，
       * 不必让用户复述控制台。只追加、不动任何业务数据。
       */
      try {
        fs.mkdirSync(CONFIG.dataDir, { recursive: true })
        const route = CONFIG.panelRoute
        fs.appendFileSync(
          path.join(CONFIG.dataDir, 'panel-boot.log'),
          `${new Date().toISOString()} entry=${route.entry} registered=${route.registered} service=${route.service} error=${route.error ?? '-'} dataDir=${CONFIG.dataDir}\n`,
          'utf8',
        )
      } catch {
        /* 写不进去不影响插件 */
      }
    })
  }

  // 数字一律从表派生：写成字面量就会漂（历史上出现过 13 / 18 / 19 三种说法）
  const byCategory = catalogByCategory()
  const toolCount = TOOL_CATALOG.length
  logLine(
    ctx,
    'info',
    `[worldbook] 已注册 ${toolCount} 个工具（${byCategory.length} 类：${byCategory.map((group) => `${group.label} ${group.tools.length}`).join(' / ')}）+ 面板通道；组绑定在 ${CONFIG.dataDir}`,
  )
}

export { DEFAULT_CONFIG }


