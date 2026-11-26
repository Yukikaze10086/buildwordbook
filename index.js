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
import { readEntry } from './src/core/read.mjs'
import { searchEntries, escalationFor, resetEscalation } from './src/core/search.mjs'
import { commitEntry, moveEntry, moveEntries, mergeEntries } from './src/core/write.mjs'
import { deleteEntry, restoreEntry } from './src/core/remove.mjs'
import { appendText } from './src/core/append.mjs'
import { exportWorldbook, exportMindmap, exportGraphHtml } from './src/core/export.mjs'
import { queryGraph, linkRelation, unlinkRelation, graphStats, recomputeMentions } from './src/core/graph.mjs'
import { evolutionTimeline, exportEvolutionMarkdown, revisionHistory, revisionDetail } from './src/core/evolution.mjs'
import { validateWorldbook } from './src/core/validate.mjs'
import { assertFeature } from './src/core/features.mjs'
import { groupOptions, createGroup, renameGroup, archiveGroupWithEntries, ensureGroupDirsFor, DEFAULT_GROUP } from './src/core/groups.mjs'
import { listSources, checkSource } from './src/core/sources.mjs'
import { ok, toReceipt, warn, CODES, wbError } from './src/core/envelope.mjs'
import { handlePanelRequest } from './src/server/panel-api.mjs'
import { setSettingsStore } from './src/panel/settings.mjs'
import * as dao from './src/store/dao.mjs'
import { makeBundledSkillProvider } from './src/skill-provider.mjs'
import { READ, SEARCH, WRITE, DELETE, RESTORE, GROUPS, SOURCES, APPEND, EXPORT, MINDMAP, GRAPH, EVOLUTION, VALIDATE } from './src/tool-schemas.mjs'
import { primaryCategoryOf, CATEGORIES, catalogByCategory } from './src/tool-catalog.mjs'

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

function defineTool({ tool, description, parameters, feature = null, handler, render = null }) {
  return {
    name: tool,
    description,
    parameters,
    /**
     * 分类（写 / 读 / 维护 / 生成）：来自 `src/tool-catalog.mjs` 这一处，
     * 面板与文档都从同一份表派生，避免三处各写一遍必然漂。
     */
    category: primaryCategoryOf(tool),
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

/* ------------------------------ 工具实现（13 个） ------------------------------ */

// schema 在 src/tool-schemas.mjs（给模型看的契约单独成文件）
/* ------------------------------ 工具实现 ------------------------------ */

function warningsToReceipt(context) {
  return context.groupWarnings()
}

async function toolRead(context, args) {
  const result = readEntry(context, args)
  return result
}

async function toolSearch(context, args, exec) {
  const result = searchEntries(context, args)
  const sessionId = exec?.agent?.session?.header?.id ?? 'anon'
  if ((result.total ?? 0) > 0) {
    // W-13：命中即清零 —— 否则一次成功之后，30 分钟窗口里还会说「主表也没有」
    resetEscalation(sessionId)
  } else if (result.mode === 'content') {
    result.escalation = escalationFor({ sessionId, query: `${args.category ?? ''}|${args.q ?? ''}` })
  }
  return result
}

async function toolWrite(context, args) {
  const action = String(args.action)
  if (action === 'move') {
    return moveEntry(context, {
      sid: args.target?.sid ?? args.sid,
      baseRev: args.baseRev,
      newName: args.newName ?? null,
      category: args.category ?? null,
      subPath: args.subPath ?? null,
      reason: args.reason,
    })
  }
  if (action === 'move-batch') {
    // W-07：一次搬多条，共用 batch_id
    return moveEntries(context, {
      targets: args.targets ?? [],
      reason: args.reason,
      category: args.category ?? null,
      subPath: args.subPath ?? null,
    })
  }
  if (action === 'merge') {
    // W-06：重复条目合并成一条
    return mergeEntries(context, {
      target: args.target ?? {},
      sources: args.sources ?? [],
      baseRev: args.baseRev ?? null,
      reason: args.reason,
    })
  }
  if (action === 'variant') {
    // W-14：带 variantId 时是「推进已有变体的状态」（draft → adopted / rejected）
    if (args.variantId) {
      const status = String(args.variant?.status ?? args.status ?? '').trim()
      const legal = ['draft', 'adopted', 'rejected']
      if (!legal.includes(status)) {
        throw wbError(CODES.INVALID_CONTENT, `变体状态只能是 ${legal.join(' / ')}，收到：${status || '(空)'}`, {
          hint: 'draft=候选，adopted=已采纳进正文，rejected=已否决。',
        })
      }
      const updated = dao.setVariantStatus(context.db, String(args.variantId), status)
      if (!updated) throw wbError(CODES.NOT_FOUND, `找不到变体 ${args.variantId}。`, { hint: '先 wb_evolution 列出这条条目的变体。' })
      return { variantId: updated.id, entry: updated.entry_key ?? null, status: updated.status, updated: true }
    }
    const target = args.target ?? {}
    const row = target.sid ? dao.getEntryBySid(context.db, target.sid) : null
    if (!row) throw wbError(CODES.NOT_FOUND, 'variant 需要已存在的 target.sid。', { hint: '先 wb_read/wb_search 拿 sid。' })
    const record = dao.insertVariant(context.db, {
      entry_key: row.entry_key,
      group_id: context.groupId,
      label: args.variant?.label ?? '变体',
      status: args.variant?.status ?? 'draft',
      rationale: args.variant?.rationale ?? args.reason,
      created_at: new Date().toISOString(),
    })
    return { variantId: record.id, entry: row.sid, status: record.status }
  }
  return commitEntry(context, {
    action,
    target: args.target ?? {},
    markdown: args.markdown ?? args.text,
    // action:'section' 的**默认模式就是 section**（否则照 SKILL 示例写的调用会走整篇替换，
    // 然后因为没给 markdown 被拒收 —— 这是 §2 主题 E 记过的坑）。
    mode: args.mode ?? (action === 'section' ? 'section' : 'replace'),
    anchor: args.anchor ?? null,
    baseRev: args.baseRev ?? null,
    reason: args.reason,
    actor: { actor: 'agent', sessionId: context.sessionId ?? null },
  })
}

async function toolDelete(context, args) {
  return deleteEntry(context, args)
}

async function toolRestore(context, args) {
  return restoreEntry(context, args)
}

/**
 * 卷（组）管理（2026-11-26）：agent 能开卷 / 改名 / 归档，但**不能改变"当前写哪组"** ——
 * 绑定只由面板写（D-25：不猜、不替用户切组）。`list` 是只读的。
 */
async function toolGroups(context, args) {
  const db = context.db
  const action = String(args?.action ?? '').trim()
  const countOf = (gid) => db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL').get(gid)?.n ?? 0
  const snapshot = () => groupOptions(db, { includeArchived: true }).map((row) => ({ ...row, entries: countOf(row.gid) }))

  if (action === 'list') return { ok: true, groups: snapshot(), total: snapshot().length, current: context.groupId }

  if (action === 'create') {
    const name = String(args?.name ?? '').trim()
    if (!name) throw wbError(CODES.INVALID_CONTENT, '建组要带 name。', { hint: '例如 {"action":"create","name":"第二卷"}。' })
    const created = createGroup({ db, name, dir: args?.dir ?? null })
    ensureGroupDirsFor(context.paths, created)
    return {
      ok: true,
      created,
      groups: snapshot(),
      note: '组已建好，目录骨架也建了。要写这一组，请用户在面板里把这条会话绑过去 —— 工具不改绑定。',
    }
  }

  if (action === 'rename') {
    const gid = String(args?.gid ?? '').trim()
    const name = String(args?.name ?? '').trim()
    if (!gid || !name) throw wbError(CODES.INVALID_CONTENT, '改名要带 gid 与 name。')
    renameGroup({ db, gid, name })
    return { ok: true, groups: snapshot() }
  }

  if (action === 'archive') {
    const gid = String(args?.gid ?? '').trim()
    const reason = String(args?.reason ?? '').trim()
    if (!gid) throw wbError(CODES.INVALID_CONTENT, '归档要带 gid。')
    if (gid === DEFAULT_GROUP) throw wbError(CODES.INVALID_CONTENT, '默认组 00 不能归档。', { hint: '它承载未分组的条目。' })
    if (!reason) throw wbError(CODES.INVALID_CONTENT, '归档必须带 reason。', { hint: '例如「这一卷不写了」。' })
    const archived = archiveGroupWithEntries({ db, gid })
    return { ok: true, archived, groups: snapshot(), note: '条目是软删（进回收站，可 wb_restore 恢复），文件没有物理删除。' }
  }

  throw wbError(CODES.INVALID_CONTENT, '未知的 groups 动作：' + action, { hint: '可用：list / create / rename / archive' })
}

/** 来源清单 + 引用台账（只读）：写「用户原文：」前先查一遍，别猜路径。 */
async function toolSources(context, args) {
  const action = String(args?.action ?? 'list')
  if (action === 'check') return checkSource(context, { path: args?.path ?? null })
  return listSources(context, { limit: args?.limit })
}

async function toolAppend(context, args) {
  return appendText(context, args)
}

async function toolExport(context, args) {
  return exportWorldbook(context, args)
}

async function toolMindmap(context, args) {
  return exportMindmap(context, args)
}

async function toolGraph(context, args) {
  const action = String(args.action)
  if (action === 'query') return queryGraph(context, args)
  if (action === 'stats') return graphStats(context)
  if (action === 'link') {
    return linkRelation(context, {
      source: args.source ?? { sid: args.sid, name: args.name, category: args.category },
      target: args.target ?? {},
      relation: args.relation ?? { core: args.core, label: args.label },
      reason: args.reason,
    })
  }
  if (action === 'unlink') {
    return unlinkRelation(context, {
      source: args.source ?? { sid: args.sid, name: args.name, category: args.category },
      target: args.target ?? {},
      relation: args.relation ?? { core: args.core, label: args.label, reason: args.reason },
    })
  }
  if (action === 'export') return exportGraphHtml(context, { out: args.out ?? null })
  if (action === 'rebuild-mentions') return recomputeMentions(context)
  throw wbError(CODES.INVALID_CONTENT, `未知的 graph action：${action}`, { hint: 'query / link / unlink / stats / export / rebuild-mentions' })
}

async function toolEvolution(context, args) {
  const action = args.action ? String(args.action) : null
  if (action === 'history') return revisionHistory(context, args)
  if (action === 'revision') return revisionDetail(context, args)
  if (args.out) return exportEvolutionMarkdown(context, args)
  return evolutionTimeline(context, args)
}

async function toolValidate(context, args) {
  return validateWorldbook(context, args)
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
  const definitions = [
    defineTool({
      tool: 'wb_read',
      description: '精准读一条设定条目：按 txt 的行区间现读（带水印：条目 · 文件:行 · rev · 字数）。用 sid 或 名称+分类 定位；最大 6000 字，超出回 nextRange 可续读。',
      parameters: READ,
      feature: 'read',
      handler: toolRead,
    }),
    defineTool({
      tool: 'wb_search',
      description: '搜设定：mode=content 搜正文（回字段/行区间/片段），mode=index 浏览主表（回条目清单，没有正文行号）。没命中时按三级阶梯给下一步。',
      parameters: SEARCH,
      feature: 'search',
      handler: toolSearch,
    }),
    defineTool({
      tool: 'wb_write',
      description: '写设定：action=create/update/section 写正文（第一行必须「# 条目名」），action=move 改名或换分类，action=variant 记一条并行想法。既有条目必须带 baseRev，reason 必填。',
      parameters: WRITE,
      feature: 'write',
      handler: toolWrite,
    }),
    defineTool({
      tool: 'wb_delete',
      description: '软删一条设定（文件移进 工作区/草稿/.已删/，可恢复）。有子条目时要 force:true 连带删；reason 必填。',
      parameters: DELETE,
      feature: 'delete',
      handler: toolDelete,
    }),
    defineTool({
      tool: 'wb_restore',
      description: '恢复软删的条目：从 草稿/.已删/<组>/ 搬回 设定条目/ 原位，清掉 deleted_at、rev+1、台账记 restore。reason 必填；目标位置已有文件就报错（绝不覆盖）。',
      parameters: RESTORE,
      feature: 'write',
      handler: toolRestore,
    }),
    defineTool({
      tool: 'wb_groups',
      description: '卷（组）管理：list 列组与条目数；create 建组（顺手建好该组目录骨架）；rename 改名；archive 归档（条目软删可恢复，00 不可归档）。**不改变当前写哪组** —— 绑定只由面板写。',
      parameters: GROUPS,
      feature: 'write',
      handler: toolGroups,
    }),
    defineTool({
      tool: 'wb_sources',
      description: '来源与台账（只读）：list 列出已确认来源（路径 / 角色 / 新增还是历史 / 被引用几次）；check 查某个路径是不是已确认来源。写「用户原文：」之前先查，别猜路径。',
      parameters: SOURCES,
      feature: 'read',
      handler: toolSources,
    }),
    defineTool({
      tool: 'wb_append',
      description: '分片追加正文（单片 ≤2000 字，抗截断）。追加到条目末尾或某个子条目末尾，然后走同一条写序。',
      parameters: APPEND,
      feature: 'append',
      handler: toolAppend,
    }),
    defineTool({
      tool: 'wb_export',
      description: '导出世界书成品（html/json/markdown），只回路径与字节数。校验不过不动已有成品；outDir 必填且必须落在 成品/ 内。',
      parameters: EXPORT,
      feature: 'export',
      handler: toolExport,
    }),
    defineTool({
      tool: 'wb_mindmap',
      description: '导出思维导图（html/mermaid/freemind/md/json），只回路径、节点数与边数。',
      parameters: MINDMAP,
      feature: 'mindmap',
      handler: toolMindmap,
    }),
    defineTool({
      tool: 'wb_graph',
      description: '知识图谱：query 查邻居（depth 1/2，默认不含 mentions），link/unlink 建边（16 条上位关系 + 领域标签），stats 统计，export 导出 HTML，rebuild-mentions 重算提及边。',
      parameters: GRAPH,
      feature: 'graph',
      handler: toolGraph,
    }),
    defineTool({
      tool: 'wb_evolution',
      description: '演变时间线：从台账/来源事件/变体三处取时间戳，按「萌发/扩充/定型」排好。没有任何精确时间戳时拒绝生成（NO_TIMESTAMP_SOURCE），不产假时间线。',
      parameters: EVOLUTION,
      feature: 'evolution',
      handler: toolEvolution,
    }),
    defineTool({
      tool: 'wb_validate',
      description: '确定性校验 + 待办：结构/引用/同名/空字段/未归类，一次报全，并给出 workOrder。语义判断不在这里。',
      parameters: VALIDATE,
      feature: 'validate',
      handler: toolValidate,
    }),
  ]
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
      try {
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
      } catch (error) {
        logLine(ctx, 'warn', `[worldbook] 面板路由注册失败：${error.message}`)
      }
    })
  }

  logLine(ctx, 'info', `[worldbook] 2.1.0 已注册 13 个工具（4 类：${CATEGORIES.map((c) => `${c.label} ${catalogByCategory().find((g) => g.id === c.id).tools.length}`).join(' / ')}）+ 面板通道；组绑定在 ${CONFIG.dataDir}`)
}
