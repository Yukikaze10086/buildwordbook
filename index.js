// dsh-worldbook 2.1.0 —— Host 半边：只做**注册与转发**（施工 §4：≤300 行）。
//
// 十个工具各干一件事，**不用 action 分派别的工具的能力**
// （例外：`wb_graph` 的 5 个关系动作、`wb_write` 的 5 个条目动作 —— 施工 §7 明文允许）。
// 零运行时依赖：不导入任何 @deepseek-ai/*，不导出 Config（配置在这里自己校验）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { contextForExec } from './src/core/context.mjs'
import { assertFeature } from './src/core/features.mjs'
import { ok, toReceipt, warn, CODES, wbError } from './src/core/envelope.mjs'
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
} from './src/tool-schemas.mjs'
import { TOOL_CATALOG, ALIASES as CATALOG_ALIASES, CATEGORIES, catalogByCategory } from './src/tool-catalog.mjs'
import { invokeTool } from './src/tools/impl.mjs'

export const name = 'worldbook'
export const inject = ['tools']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SKILL_ROOT = path.join(HERE, 'skills')

const DEFAULT_CONFIG = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书' }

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
  config.dataDir = resolveDataDir(ctx, raw ?? {})
  // 面板要把版本号显示在页签上，而版本只有 package.json 里有 —— 面板通道拿不到
  // `ctx.plugin.dir`，所以这里把包目录一起带给它（panel-api 的 versionOf() 会现读）。
  config.packageDir = HERE
  const unknown = Object.keys(raw ?? {}).filter((key) => !['repoDir', 'studioDir', 'title', 'dataDir'].includes(key))
  if (unknown.length > 0) logLine(ctx, 'warn', `[worldbook] 忽略不认识的配置项：${unknown.join(', ')}`)
  return config
}

/* ------------------------------ 工具外壳 ------------------------------ */

const PERMISSIVE = { type: 'object', additionalProperties: true }

function textOf(value) {
  if (!value || typeof value !== 'object') return String(value ?? '')
  if (value.data?.markdown) return value.data.markdown
  if (!value.ok) return `✗ ${value.code}: ${value.message}${value.hint ? `\n→ ${value.hint}` : ''}`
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
      try {
        const context = contextForExec(exec, currentConfig(), { mode: 'rw' })
        if (feature) assertFeature(context.paths.features, feature)
        const data = await handler(context, args ?? {}, exec)
        // core 在自己载荷里附带的结构化告警（如 wb_validate 的 PARTIAL_SCOPE）提到回执级
        const extra = Array.isArray(data?.warnings) ? data.warnings.filter((w) => w && typeof w === 'object' && w.code) : []
        return ok(action, data, { warnings: [...context.groupWarnings(), ...extra] })
      } catch (error) {
        return toReceipt(action, error)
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
//
// 2026-11-27 矩阵 v2：**所有工具都走 src/tools/impl.mjs 一个出口**（面板也调它）。
// 所以这里不再有"每个工具一个函数"的实现体，只有：schema 绑定 + 能力开关 + 一行转发。
// 分类、描述、能力开关全部来自 src/tool-catalog.mjs（单一事实源）。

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
  const featureOf = new Map(TOOL_CATALOG.map((entry) => [entry.tool, entry.feature]))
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
  for (const [legacy, target] of Object.entries(CATALOG_ALIASES)) {
    out.push({
      tool: legacy,
      description: `（旧名，等价于 ${target.tool}）${target.note ?? ''}`,
      parameters: schemaOf(target.tool),
      feature: featureOf.get(target.tool) ?? null,
      category: TOOL_CATALOG.find((entry) => entry.tool === target.tool)?.category ?? null,
      handler: (context, args, exec) => invokeTool(context, legacy, args, exec),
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
   * 注册：**18 个新名 + 5 个旧名别名**，全部由 tool-catalog 生成（分类/描述/开关都在那份表里）。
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
            const body = request?.body && typeof request.body === 'object' ? request.body : {}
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
    })
  }

  logLine(ctx, 'info', `[worldbook] 2.1.0 已注册 13 个工具（4 类：${CATEGORIES.map((c) => `${c.label} ${catalogByCategory().find((g) => g.id === c.id).tools.length}`).join(' / ')}）+ 面板通道；组绑定在 ${CONFIG.dataDir}`)
}
