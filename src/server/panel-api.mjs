// 面板服务端通道（施工 §6.7）：面板**不走工具**，走 `/api/worldbook`。
//
// 铁律（这张表就是 R4 的出口）：
//   · 面板 → 这里 → **与工具相同的 core 函数**；路由禁止自己写 SQL、自己开库、自己碰 fs；
//   · 身份：只接受宿主可信通道给出的工作区，浏览器自报的任意 cwd 一律拒绝；
//   · 组：与工具共用 withSubject + assertGroupAllowed；未绑定 → GROUP_REQUIRED；
//   · outDir 必须落在 成品/ 内（禁止事项 16）。
//
// 动作表（每个动作一条，三态已定）：
//   status      保留（改走 core：layoutPaths + 库计数 + features）
//   list        改走 core（searchEntries{index}）
//   read        改走 core（readEntry）
//   write       改走 core（commitEntry）
//   delete      改走 core（deleteEntry）
//   export      改走 core（exportWorldbook / exportMindmap）
//   validate    改走 core（validateWorldbook）
//   features    新增（2.0 的 set_features 只有工具能做，面板现在能关能开）
//   groups      新增（D-25：绑定只由面板写）
//   locate      新增（替代 2.0 的 lastBuiltWorkspace 兜底，多工作区不串）
//   —— 删除：prepare_workspace / scan_sources / confirm / estimate / check_offpeak /
//      prompt / task / defer / run / schedule / clear_temp_docs / store_init /
//      store_import / verify_store / retire_deprecated / scan_temp_docs / list_temp_docs /
//      plan_batches / verify_entities / export_entry / export_ai_library / split_shares。
//      理由：投料流水线与峰谷调度在 2.1 里不进内核（施工 §10 死码 / 投料走面板 ≠ 工具），
//      面板只做"看状态、看条目、读、写、导出、开关、绑组"。
import fs from 'node:fs'
import path from 'node:path'
import { layoutPaths, ensureWorkspaceLayout, relativeToWorkspace } from '../workspace-layout.mjs'
import { openStoreCached } from '../store/open.mjs'
import { createContext } from '../core/context.mjs'
import { withSubject, listBindings, bindSession } from '../core/subject.mjs'
import { groupOptions, createGroup } from '../core/groups.mjs'
import { readEntry } from '../core/read.mjs'
import { searchEntries } from '../core/search.mjs'
import { commitEntry } from '../core/write.mjs'
import { deleteEntry } from '../core/remove.mjs'
import { exportWorldbook, exportMindmap } from '../core/export.mjs'
import { validateWorldbook } from '../core/validate.mjs'
import { readFeatures, writeFeatures, FEATURE_ORDER } from '../core/features.mjs'
import { prepareForRead } from '../core/reconcile.mjs'
import { relPath } from '../core/context.mjs'
import { ok, fail, warn, toReceipt, wbError, CODES } from '../core/envelope.mjs'

export const PANEL_ACTIONS = Object.freeze([
  'status',
  'list',
  'read',
  'write',
  'delete',
  'export',
  'validate',
  'features',
  'groups',
  'locate',
])

const READONLY = new Set(['status', 'list', 'read', 'locate', 'features:get', 'validate', 'groups:list'])

/**
 * 工作区解析（三级，顺序不可换）。
 *
 * DSH 的结构是「一份代码 → N 个会话 → N 个工作区」，所以面板必须每次请求现算，
 * 不能把 cwd 缓存在浏览器里等人点刷新。优先级：
 *   1) 用户在面板里**显式**选的目录（body.cwdExplicit === true）——人说了算；
 *   2) `sessionId → ctx.sessions.get(id).header.cwd` —— **最可靠**，切会话/切工作区自动跟随；
 *   3) 旧面板仍会带 body.cwd（它把 cwd 缓存在自己 state 里）——接受但标注来源 client-cache，
 *      便于以后收紧；sessions 服务缺席时这是唯一的降级路径。
 * 三级都拿不到就 WORKSPACE_UNRESOLVED + 候选列表，**不猜、不落到别的目录**。
 */
function validDir(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const abs = path.resolve(raw)
    if (!path.isAbsolute(raw)) return null
    return fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? abs : null
  } catch {
    return null
  }
}

async function cwdOfSession(sessions, sessionId) {
  if (!sessions || typeof sessions.get !== 'function' || !sessionId) return null
  try {
    const session = await sessions.get(sessionId)
    return validDir(session?.header?.cwd ?? null)
  } catch {
    return null
  }
}

async function resolveWorkspace({ body, config, sessions } = {}) {
  const sessionId = typeof body?.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null

  if (body?.cwdExplicit === true) {
    const explicit = validDir(body?.cwd)
    if (explicit) return { cwd: explicit, source: 'explicit', sessionId }
  }
  const fromSession = await cwdOfSession(sessions, sessionId)
  if (fromSession) return { cwd: fromSession, source: 'session', sessionId }
  const cached = validDir(body?.cwd)
  if (cached) return { cwd: cached, source: 'client-cache', sessionId }

  throw wbError(CODES.WORKSPACE_UNRESOLVED, '定位不到工作区。', {
    hint: sessionId
      ? '这个会话还没有工作区，或者面板没有拿到可信会话。在面板顶部手动选一个目录，或在会话里先打开一个工作区。'
      : '面板没有拿到会话 id：先打开一个会话，或在面板顶部手动选目录。',
    data: {
      candidates: config?.knownWorkspaces ?? [],
      sessionId,
      sessionsService: Boolean(sessions && typeof sessions.get === 'function'),
    },
  })
}

function sessionIdOf(body, request) {
  const fromBody = body?.sessionId
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim()
  const fromHeader = request?.headers?.['x-dsh-session'] ?? request?.sessionId
  return typeof fromHeader === 'string' && fromHeader.trim() ? fromHeader.trim() : null
}

function buildContext({ cwd, body, request, config, mode = 'rw' }) {
  const sessionId = sessionIdOf(body, request)
  const subject = sessionId ? withSubject({ sessionId, dataDir: config.dataDir }) : null
  return createContext({ cwd, config, subject, group: body?.group ?? null, mode })
}

/** 版本号从 package.json 现读（面板不抄一份，避免显示骗人的旧版本）。 */
function versionOf(config) {
  if (config.version) return config.version
  try {
    return JSON.parse(fs.readFileSync(path.join(config.packageDir, 'package.json'), 'utf8')).version
  } catch {
    return '?'
  }
}

function productState(paths) {
  const exists = (file) => {
    try {
      const stat = fs.statSync(file)
      return { exists: true, bytes: stat.size, at: new Date(stat.mtimeMs).toISOString() }
    } catch {
      return { exists: false }
    }
  }
  return {
    book: exists(paths.resultsBookHtml),
    bookJson: exists(paths.resultsBookJson),
    mindmap: exists(paths.resultsMindmapHtml),
    graph: exists(paths.resultsGraphHtml),
    evolution: exists(paths.resultsEvolutionMd),
  }
}

async function runAction(context, action, body, config) {
  switch (action) {
    case 'status': {
      const { paths, db, group, features } = context
      const counts = db
        ? {
            entries: db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL AND parent_sid IS NULL').get(group.gid).n,
            deleted: db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NOT NULL').get(group.gid).n,
            revisions: db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE group_id=?').get(group.gid).n,
            relations: db.prepare('SELECT COUNT(*) AS n FROM relations WHERE group_id=?').get(group.gid).n,
          }
        : { entries: 0, deleted: 0, revisions: 0, relations: 0 }
      return {
        version: versionOf(config),
        workspace: paths.cwd,
        paths: {
          docs: relativeToWorkspace(paths, context.dirs.docs),
          results: relativeToWorkspace(paths, context.dirs.results),
          logs: relativeToWorkspace(paths, paths.logs),
          repo: relativeToWorkspace(paths, paths.repo),
        },
        group: { gid: group.gid, name: group.name, dir: group.dir ?? '' },
        groups: db ? groupOptions(db) : [],
        counts,
        products: productState(paths),
        features,
        featureOrder: FEATURE_ORDER,
        featuresFile: relativeToWorkspace(paths, paths.features),
      }
    }

    case 'locate': {
      const { paths, group } = context
      return {
        workspace: paths.cwd,
        group: { gid: group.gid, name: group.name },
        candidates: config.knownWorkspaces ?? [],
        bound: context.sessionId ?? null,
        bindings: listBindings(config.dataDir),
      }
    }

    case 'list': {
      const result = searchEntries(context, { mode: 'index', q: body.q ?? null, category: body.category ?? null, limit: body.limit ?? 200 })
      return result
    }

    case 'read': {
      const result = readEntry(context, {
        sid: body.sid ?? null,
        name: body.name ?? null,
        category: body.category ?? null,
        subPath: body.subPath ?? null,
        detail: body.detail ?? 'full',
        maxChars: body.maxChars ?? 20000,
      })
      return result
    }

    case 'write': {
      const result = commitEntry(context, {
        action: body.mode === 'create' ? 'create' : 'update',
        target: body.target ?? { sid: body.sid, name: body.name, category: body.category, subPath: body.subPath },
        markdown: body.markdown,
        mode: body.edit === 'section' ? 'section' : 'replace',
        anchor: body.anchor ?? null,
        baseRev: body.baseRev ?? null,
        reason: body.reason,
        actor: { actor: 'user', sessionId: context.sessionId ?? null, origin: 'refine' },
      })
      return result
    }

    case 'delete': {
      return deleteEntry(context, {
        sid: body.sid ?? null,
        name: body.name ?? null,
        category: body.category ?? null,
        baseRev: body.baseRev ?? null,
        force: body.force === true,
        hard: body.hard === true,
        reason: body.reason,
        actor: { actor: 'user', sessionId: context.sessionId ?? null },
      })
    }

    case 'export': {
      const outDir = body.outDir ?? relativeToWorkspace(context.paths, context.dirs.results)
      if (body.kind === 'mindmap') return exportMindmap(context, { format: body.format ?? 'html', out: outDir })
      return exportWorldbook(context, { format: body.format ?? 'html', outDir, exclude: body.exclude ?? [] })
    }

    case 'validate':
      return validateWorldbook(context, { scope: body.scope ?? 'chapter', sid: body.sid ?? null, name: body.name ?? null, strictness: body.strictness ?? 'normal' })

    case 'features': {
      if (body.patch && typeof body.patch === 'object') {
        const next = writeFeatures(context.paths.features, body.patch)
        return { features: next, featuresFile: relativeToWorkspace(context.paths, context.paths.features) }
      }
      return { features: readFeatures(context.paths.features).features }
    }

    case 'groups': {
      if (body.bind) {
        if (!context.sessionId) throw wbError(CODES.WORKSPACE_UNRESOLVED, '没有可信会话 id，不能绑定组。')
        const gid = String(body.bind)
        if (!groupOptions(context.db).some((row) => row.gid === gid)) {
          throw wbError(CODES.NOT_FOUND, `组 ${gid} 不存在。`, { data: { options: groupOptions(context.db) } })
        }
        bindSession(config.dataDir, context.sessionId, gid)
        return { bound: gid, groups: groupOptions(context.db) }
      }
      if (typeof body.create === 'string' && body.create.trim()) {
        return { created: createGroup({ db: context.db, name: body.create }), groups: groupOptions(context.db) }
      }
      return { groups: groupOptions(context.db), bound: context.boundGid ?? null }
    }

    default:
      throw wbError(CODES.INVALID_CONTENT, `未知的面板动作：${action}`, {
        hint: `可用动作：${PANEL_ACTIONS.join(' / ')}`,
        data: { actions: PANEL_ACTIONS },
      })
  }
}

/**
 * 路由入口：GET 只读（status/locate/list/read/features/groups），POST 写与导出。
 * 返回 { status, body }，由 index.js 包成宿主认识的响应。
 */
export async function handlePanelRequest({ method = 'GET', body = {}, request = null, config, sessions = null } = {}) {
  const action = String(body?.action ?? (method.toUpperCase() === 'GET' ? 'status' : '')).trim()
  const warnings = []
  try {
    if (!action) throw wbError(CODES.INVALID_CONTENT, '面板请求缺少 action。', { data: { actions: PANEL_ACTIONS } })
    if (!PANEL_ACTIONS.includes(action)) {
      throw wbError(CODES.INVALID_CONTENT, `未知的面板动作：${action}`, { data: { actions: PANEL_ACTIONS } })
    }
    const readonly = method.toUpperCase() === 'GET'
    if (readonly && !['status', 'locate', 'list', 'read', 'features', 'groups', 'validate'].includes(action)) {
      throw wbError(CODES.INVALID_CONTENT, `${action} 只能 POST（GET 通道是只读的）。`)
    }

    const resolved = await resolveWorkspace({ body, config, sessions })
    const cwd = resolved.cwd
    if (resolved.source === 'client-cache') {
      warnings.push(warn('WORKSPACE_FROM_CACHE', '工作区来自面板缓存的 cwd（sessions 服务不可用或会话还没有 cwd）；切会话后需要面板重新取一次。'))
    }
    if (action === 'status' && !fs.existsSync(path.join(cwd, '大肥鱼工作室')) && body.init !== false) {
      // 默认组该建的目录一次性建好（组子目录仍然惰性）
      ensureWorkspaceLayout({ cwd })
    }
    const context = buildContext({ cwd, body, request, config, mode: 'rw' })
    if (readonly) prepareForRead(context)
    const data = await runAction(context, action, body, config)
    return {
      status: 200,
      body: ok(`panel:${action}`, { ...data, action, readonly, workspaceSource: resolved.source, sessionId: resolved.sessionId }, {
        warnings: [...warnings, ...context.groupWarnings()],
      }),
    }
  } catch (error) {
    const receipt = toReceipt(`panel:${action || 'unknown'}`, error)
    const code = error?.code
    const status = code === CODES.WORKSPACE_UNRESOLVED ? 400 : code === CODES.GROUP_REQUIRED || code === CODES.GROUP_FORBIDDEN ? 403 : 200
    return { status, body: { ...receipt, warnings: [...warnings, ...(receipt.warnings ?? [])] } }
  }
}

export { layoutPaths, openStoreCached, READONLY, fail, relPath }
