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
import { searchEntries, escalationFor } from './src/core/search.mjs'
import { commitEntry, moveEntry } from './src/core/write.mjs'
import { deleteEntry } from './src/core/remove.mjs'
import { appendText } from './src/core/append.mjs'
import { exportWorldbook, exportMindmap, exportGraphHtml } from './src/core/export.mjs'
import { queryGraph, linkRelation, unlinkRelation, graphStats, recomputeMentions } from './src/core/graph.mjs'
import { evolutionTimeline, exportEvolutionMarkdown } from './src/core/evolution.mjs'
import { validateWorldbook } from './src/core/validate.mjs'
import { assertFeature } from './src/core/features.mjs'
import { ok, toReceipt, warn, CODES, wbError } from './src/core/envelope.mjs'
import * as dao from './src/store/dao.mjs'
import { makeBundledSkillProvider } from './src/skill-provider.mjs'

export const name = 'worldbook'
export const inject = ['tools']

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SKILL_ROOT = path.join(HERE, 'skills')

const DEFAULT_CONFIG = { repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书' }

/** 插件数据目录：绑定表**不能**放工作区（禁止事项 17）。 */
function resolveDataDir(ctx, config) {
  if (config.dataDir) return path.resolve(config.dataDir)
  if (ctx?.dataDir) return path.resolve(ctx.dataDir)
  if (process.env.DSH_PROFILE_DIR) return path.join(process.env.DSH_PROFILE_DIR, '.dsh-worldbook')
  return path.join(os.homedir(), '.dsh', 'plugin-data', 'dsh-worldbook')
}

function normalizeConfig(ctx, raw = {}) {
  const config = { ...DEFAULT_CONFIG }
  for (const key of ['repoDir', 'studioDir', 'title']) {
    if (typeof raw?.[key] === 'string' && raw[key].trim()) config[key] = raw[key].trim()
  }
  config.dataDir = resolveDataDir(ctx, raw ?? {})
  const unknown = Object.keys(raw ?? {}).filter((key) => !['repoDir', 'studioDir', 'title', 'dataDir'].includes(key))
  if (unknown.length > 0 && typeof ctx?.logger?.warn === 'function') {
    ctx.logger.warn(`[worldbook] 忽略不认识的配置项：${unknown.join(', ')}`)
  }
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
    output: { schema: PERMISSIVE, render: (_args, value) => [{ type: 'text', text: render ? render(value) : textOf(value) }] },
    async execute(args = {}, exec) {
      const action = tool
      try {
        const context = contextForExec(exec, currentConfig(), { mode: 'rw' })
        if (feature) assertFeature(context.paths.features, feature)
        const data = await handler(context, args ?? {}, exec)
        return ok(action, data, { warnings: context.groupWarnings() })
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

/* ------------------------------ 十个工具 ------------------------------ */

const READ = {
  type: 'object',
  properties: {
    detail: { type: 'string', enum: ['brief', 'full', 'children'], description: 'brief=只要简介；full=整条；children=子条目清单' },
    sid: { type: 'string', description: '条目 sid（优先）' },
    name: { type: 'string' },
    category: { type: 'string', description: '分类 id 或中文名：world/geography/species/organization/artifact/history/other' },
    subPath: { type: 'array', items: { type: 'string' } },
    fields: { type: 'array', items: { type: 'string' }, description: '只要这些字段：简介/详情/用户原文/AI 补充' },
    maxChars: { type: 'integer', description: '本次最多回多少字（默认 6000）' },
    range: { type: 'string', description: '行区间，如 "12-40"' },
  },
  required: ['detail'],
}

const SEARCH = {
  type: 'object',
  properties: {
    q: { type: 'string' },
    category: { type: 'string' },
    mode: { type: 'string', enum: ['content', 'index'] },
    limit: { type: 'integer' },
    snippetChars: { type: 'integer' },
  },
}

const WRITE = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['create', 'update', 'section', 'move', 'variant'], description: 'create/update/section 写正文；move 改名或换分类；variant 记一条并行想法' },
    markdown: { type: 'string', description: '条目文档正文（第一行必须是「# 条目名」）' },
    reason: { type: 'string', description: '为什么改（必填，会进台账）' },
    target: {
      type: 'object',
      properties: {
        sid: { type: 'string' },
        category: { type: 'string' },
        name: { type: 'string' },
        subPath: { type: 'array', items: { type: 'string' } },
      },
      additionalProperties: false,
    },
    baseRev: { type: 'integer', description: '既有条目必填：先 wb_read 拿 rev' },
    mode: { type: 'string', enum: ['replace', 'section'], description: 'replace=整篇替换；section=只换 anchor 那个字段' },
    anchor: { type: 'string', description: 'mode=section 时的字段定位，如「详情」或「生理结构/详情」' },
    newName: { type: 'string', description: 'action=move：新条目名' },
    category: { type: 'string', description: 'action=move：新分类' },
    subPath: { type: 'array', items: { type: 'string' } },
    variant: {
      type: 'object',
      properties: { label: { type: 'string' }, rationale: { type: 'string' }, status: { type: 'string', enum: ['draft', 'adopted', 'rejected'] } },
      additionalProperties: false,
    },
  },
  required: ['action', 'reason'],
}

const DELETE = {
  type: 'object',
  properties: {
    reason: { type: 'string' },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    subPath: { type: 'array', items: { type: 'string' } },
    baseRev: { type: 'integer' },
    hard: { type: 'boolean', description: 'true=真删（默认软删，可恢复）' },
    force: { type: 'boolean', description: '有子条目时也要删，就连带软删子树' },
  },
  required: ['reason'],
}

const APPEND = {
  type: 'object',
  properties: {
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    markdown_text: { type: 'string', description: '这一段追加内容（≤2000 字）' },
    anchor: { type: 'string', description: '追加到哪个子条目末尾（省略=顶层条目末尾）' },
    baseRev: { type: 'integer' },
    reason: { type: 'string' },
  },
  required: ['markdown_text', 'reason'],
}

const EXPORT = {
  type: 'object',
  properties: {
    format: { type: 'string', enum: ['html', 'json', 'markdown'] },
    outDir: { type: 'string', description: '必填：解析后必须落在 成品/ 之内' },
    exclude: { type: 'array', items: { type: 'string' } },
  },
  required: ['format', 'outDir'],
}

const MINDMAP = {
  type: 'object',
  properties: {
    format: { type: 'string', enum: ['html', 'mermaid', 'freemind', 'md', 'json'] },
    root: { type: 'string', description: '只画某一支（条目名或分类名）' },
    out: { type: 'string', description: '输出目录（默认 成品/）' },
  },
  required: ['format'],
}

const GRAPH = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['query', 'link', 'unlink', 'stats', 'export', 'rebuild-mentions'] },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    subPath: { type: 'array', items: { type: 'string' } },
    depth: { type: 'integer', enum: [1, 2] },
    core: { type: 'string' },
    label: { type: 'string' },
    source: { type: 'object', properties: { sid: { type: 'string' }, name: { type: 'string' }, category: { type: 'string' } }, additionalProperties: false },
    target: { type: 'object', properties: { sid: { type: 'string' }, name: { type: 'string' }, category: { type: 'string' } }, additionalProperties: false },
    relation: {
      type: 'object',
      properties: { core: { type: 'string' }, label: { type: 'string' } },
      additionalProperties: false,
    },
    reason: { type: 'string' },
    includeMention: { type: 'boolean' },
    out: { type: 'string' },
  },
  required: ['action'],
}

const EVOLUTION = {
  type: 'object',
  properties: {
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    all: { type: 'boolean', description: 'true=整个组的时间线' },
    out: { type: 'string', description: '写成 markdown 的路径（必须落在 成品/ 内）' },
  },
}

const VALIDATE = {
  type: 'object',
  properties: {
    scope: { type: 'string', enum: ['entry', 'chapter'] },
    sid: { type: 'string' },
    name: { type: 'string' },
    category: { type: 'string' },
    text: { type: 'string', description: '给一段候选正文一起校验' },
    strictness: { type: 'string', enum: ['normal', 'strict'] },
  },
  required: ['scope'],
}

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
  if (result.mode === 'content' && result.total === 0) {
    const sessionId = exec?.agent?.session?.header?.id ?? 'anon'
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
  if (action === 'variant') {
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
    mode: args.mode ?? 'replace',
    anchor: args.anchor ?? null,
    baseRev: args.baseRev ?? null,
    reason: args.reason,
    actor: { actor: 'agent', sessionId: context.sessionId ?? null },
  })
}

async function toolDelete(context, args) {
  return deleteEntry(context, args)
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
  if (args.out) return exportEvolutionMarkdown(context, args)
  return evolutionTimeline(context, args)
}

async function toolValidate(context, args) {
  return validateWorldbook(context, args)
}

/* ------------------------------ 注册 ------------------------------ */

export function apply(ctx, config) {
  CONFIG = normalizeConfig(ctx, config)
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
  const registerSkills = (skillCtx) => {
    try {
      const provider = makeBundledSkillProvider({ skillRoot: SKILL_ROOT, providerName: 'worldbook-bundle' })
      skillCtx.skills.registerProvider(provider)
    } catch (error) {
      if (typeof ctx.logger?.warn === 'function') ctx.logger.warn(`[worldbook] 技能 provider 注册失败：${error.message}`)
    }
  }
  if (typeof ctx.inject === 'function') ctx.inject(['skills'], registerSkills)
  else if (ctx.skills?.registerProvider) registerSkills(ctx)

  if (typeof ctx.logger?.info === 'function') {
    ctx.logger.info(`[worldbook] 2.1.0 已注册 10 个工具；组绑定在 ${CONFIG.dataDir}`)
  }
}
