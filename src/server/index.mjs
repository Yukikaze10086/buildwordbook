// index.mjs —— 由以下模块合并而成（2026-11-27 结构收敛）：
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-server-index
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import { RESULTS_BOOK_HTML, RESULTS_BOOK_JSON, RESULTS_EVOLUTION_MD, RESULTS_GRAPH_HTML, RESULTS_MINDMAP_HTML, RESULTS_MINDMAP_JSON, ensureWorkspaceLayout, layoutPaths, relativeToWorkspace } from '../workspace-layout.mjs'
import { ensureWorkspaceV2, layoutBase } from '../workspace-layout-v2.mjs'
import { openStoreCached } from '../store/index.mjs'
import * as dao from '../store/dao.mjs'
import { createContext, layoutModeOf, relPath } from '../core/context.mjs'
import { bindSession, listBindings, withSubject } from '../core/context.mjs'

import { groupOptions } from '../core/groups.mjs'
import { groupOptionsV2 } from '../core/groups-v2.mjs'
import { readEntry } from '../core/read.mjs'
import { searchEntries } from '../core/search.mjs'
import { commitEntry } from '../core/write.mjs'
import { deleteEntry } from '../core/remove.mjs'
import { buildForExport, exportGraphHtml, exportMindmap, exportWorldbook } from '../core/export.mjs'
import { validateWorldbook } from '../core/validate.mjs'
import { revisionDetail, revisionHistory } from '../core/evolution.mjs'
import { FEATURE_ORDER, readFeatures, writeFeatures } from '../core/features.mjs'
import { auditForContext } from '../core/native-audit.mjs'
import { prepareForRead } from '../core/reconcile.mjs'
import { CODES, fail, ok, toReceipt, warn, wbError } from '../core/envelope.mjs'
import { buildTask, confirmSelection, importSources, pipelineStatus, progressOf, regroupSources, saveChecked, saveOnboarding, scanSources } from '../panel/pipeline.mjs'
import { loadPanelSettings, promptLibrary, savePanelSettings } from '../panel-settings.mjs'
import { CATEGORIES, PANEL_TOOL, TOOL_CATALOG, catalogByCategory } from '../tool-catalog.mjs'
import { invokeTool } from '../tools/impl.mjs'
import { categoryById } from '../shortdoc.mjs'
import { renderMindmapJson } from '../mindmap.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PANEL_ACTIONS, shapeAction, PIPELINE_ALIASES, REAL_PHASES, actionCatalog, coreActionOf, docShape, docsTreeShape, exportShape, featuresShape, groupProductsOf, legacyGetPayload, mindmapTreeOf, phaseOf, productFilesOf, productsOf, statusShape, validateShape, versionOf, worldbookOf } from './panel-legacy.mjs'

/* ═══════════ 合并自 panel-api.mjs ═══════════ */

/**
 * GET 允许的**核心动作**（在 `coreActionOf` 之后判定，所以这里写的是 core 名）。
 * 以前有两张表：一张叫 READONLY（含 `features:get` / `groups:list` 这种永远匹配不到的名字，
 * 且从没被用过），另一张是判定处内联的数组 —— 现在只剩这一张。
 */
const READONLY = new Set(['status', 'list', 'read', 'locate', 'features', 'groups', 'validate', 'revisions', 'catalog'])

function groupOptionsFor(context, { includeArchived = false } = {}) {
  if (context.layout === 'v2') return groupOptionsV2(context, { includeArchived })
  return context.db ? groupOptions(context.db, { includeArchived }) : []
}

function recordDiagnostic(config, entry) {
  const dataDir = config?.dataDir
  if (!dataDir) return

  if (entry?.kind === 'pipeline' && entry?.core === 'progress') return
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    const file = path.join(dataDir, 'panel-diagnostics.jsonl')
    const line = JSON.stringify({ at: new Date().toISOString(), ...entry })
    let lines = []
    try {
      lines = fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
    } catch {
      lines = []
    }
    lines.push(line)
    if (lines.length > 200) lines = lines.slice(-100)
    fs.writeFileSync(file, lines.join('\n') + '\n', 'utf8')
  } catch {

  }
}

function validDir(raw) {
  if (typeof raw !== 'string') return null
  let text = raw.trim()
  if (text.length >= 2 && ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'")))) {
    text = text.slice(1, -1).trim()
  }
  if (!text) return null
  try {
    if (!path.isAbsolute(text)) return null
    const abs = path.resolve(text)
    return fs.existsSync(abs) && fs.statSync(abs).isDirectory() ? abs : null
  } catch {
    return null
  }
}

const SESSION_WORKSPACES = new Map()

function rememberSessionWorkspace(sessionId, cwd) {
  if (!sessionId || !cwd) return
  SESSION_WORKSPACES.set(sessionId, cwd)
  if (SESSION_WORKSPACES.size > 200) {
    const oldest = SESSION_WORKSPACES.keys().next().value
    if (oldest !== undefined) SESSION_WORKSPACES.delete(oldest)
  }
}

function knownWorkspaceDirs(config) {
  const out = new Set()
  for (const dir of config?.knownWorkspaces ?? []) if (dir) out.add(dir)
  const remembered = rememberedWorkspace(config)?.cwd
  if (remembered) out.add(remembered)
  for (const dir of SESSION_WORKSPACES.values()) out.add(dir)
  return out
}

function isTrustedWorkspace(dir, config) {
  if (knownWorkspaceDirs(config).has(dir)) return true
  try {
    const repo = path.join(dir, config?.repoDir ?? '大肥鱼仓库')
    const studio = path.join(dir, config?.studioDir ?? '大肥鱼工作室')
    return fs.existsSync(repo) || fs.existsSync(studio)
  } catch {
    return false
  }
}

function viewCandidatesOf(baseCwd, config) {
  const out = []
  const push = (dir) => {
    const full = validDir(dir)
    if (!full || out.includes(full)) return
    const repo = path.join(full, config?.repoDir ?? '大肥鱼仓库')
    const studio = path.join(full, config?.studioDir ?? '大肥鱼工作室')
    if (fs.existsSync(repo) || fs.existsSync(studio)) out.push(full)
  }
  push(baseCwd)
  const base = validDir(baseCwd)
  if (base) {
    try {
      for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
        if (entry.isDirectory()) push(path.join(base, entry.name))
      }
    } catch {

    }
  }
  for (const dir of config?.knownWorkspaces ?? []) push(dir)
  return out
}

async function resolveWorkspace({ body, config, sessions } = {}) {
  const sessionId = typeof body?.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null
  const diagnosis = {
    sessionId,
    sessionsService: Boolean(sessions && typeof sessions.get === 'function'),
    sessionFound: false,
    sessionCwd: null,
    clientCwd: typeof body?.cwd === 'string' ? body.cwd : null,
    liveSessions: 0,
    candidates: [],
  }

  if (body?.cwdExplicit === true || body?.cwdExplicit === '1' || body?.cwdExplicit === 'true') {
    const explicit = validDir(body?.cwd)
    if (explicit) {

      if (!isTrustedWorkspace(explicit, config)) {
        const hint = '先在面板「定位」里挑一个已有工作区；或让这个目录先有 大肥鱼仓库/ 或 大肥鱼工作室/ 再选它。面板只认当前对齐的工作区。'
        throw wbError(CODES.WORKSPACE_UNRESOLVED, `不认识的目录：${explicit}`, {
          hint,
          data: { cwd: explicit, known: [...knownWorkspaceDirs(config)].slice(0, 20), looksLikeWorkspace: false, hint },
        })
      }
      rememberWorkspace(config, explicit, sessionId)
      rememberSessionWorkspace(sessionId, explicit)

      recordDiagnostic(config, { kind: 'workspace', source: 'explicit', workspace: explicit, sessionId })
      return { cwd: explicit, source: 'explicit', sessionId }
    }
  }

  const candidates = []
  const push = (cwd, source) => {
    const dir = validDir(cwd)
    if (dir) candidates.push({ cwd: dir, source })
  }

  const session = await sessionOf(sessions, sessionId)
  diagnosis.sessionFound = Boolean(session)
  const fromSession = session ? cwdOf(session) : null
  diagnosis.sessionCwd = fromSession
  push(fromSession, 'session')
  push(validDir(SESSION_WORKSPACES.get(sessionId) ?? null), 'session-memo')
  push(validDir(body?.cwd), 'client-cache')
  const remembered = rememberedWorkspace(config)
  push(remembered?.cwd ?? null, 'last-built')

  if (candidates.length > 0) {
    const hit = candidates[0]
    rememberWorkspace(config, hit.cwd, sessionId)
    rememberSessionWorkspace(sessionId, hit.cwd)
    const out = { cwd: hit.cwd, source: hit.source, sessionId }
    if (hit.source === 'session-memo') {
      out.warning = `没拿到会话的当前 cwd，沿用这个会话上次解析出的「${hit.cwd}」。如果刚切了工作区，请点「刷新」。`
    } else if (hit.source === 'client-cache') {
      out.warning = `没拿到会话的当前 cwd，沿用了面板回带的「${hit.cwd}」。切了工作区的话点「刷新」重新问一次。`
    }
    if (hit.source === 'last-built') {
      out.warning = `会话没给 cwd，沿用上次对齐的「${hit.cwd}」；不对的话把这个会话开在目标目录里。`
      config?.log?.('warn', `[worldbook] 工作区解析：沿用上次对齐的 ${hit.cwd}（${JSON.stringify(diagnosis)}）`)
    }
    return out
  }

  const live = liveSessionCwds(sessions)
  diagnosis.liveSessions = live.length
  diagnosis.candidates = uniqueDirs([
    ...live.map((item) => item.cwd),
    config?.knownWorkspaces ?? [],
    ...candidateWorkspacesFromDisk(config),
  ])

  config?.log?.(
    'warn',
    `[worldbook] 定位不到工作区。诊断：${JSON.stringify(diagnosis)}（提示：面板顶部「选工作区」可手动指定，选过之后会记在本 profile）`,
  )

  throw wbError(CODES.WORKSPACE_UNRESOLVED, '定位不到工作区。', {
    hint: sessionId
      ? '这个会话还没有工作区，或者面板没有拿到可信会话。把这个会话开在世界书工作区目录里，或在那个目录里用面板的「检查工作区」建出骨架。'
      : '面板没有拿到会话 id：先打开一个会话。',
    data: diagnosis,
  })
}

async function sessionOf(sessions, sessionId) {
  if (!sessions || typeof sessions.get !== 'function' || !sessionId) return null
  try {
    return (await sessions.get(sessionId)) ?? null
  } catch {
    return null
  }
}

function cwdOf(session) {
  const candidates = [session?.header?.cwd, session?.cwd, session?.header?.workspace?.cwd, session?.workspace?.cwd, session?.header?.workdir]
  for (const candidate of candidates) {
    const dir = validDir(candidate ?? null)
    if (dir) return dir
  }
  return null
}

function liveSessionCwds(sessions) {
  if (!sessions || typeof sessions.list !== 'function') return []
  try {
    const rows = sessions.list()
    if (!Array.isArray(rows)) return []
    return rows.map((session) => ({ id: session?.id ?? null, cwd: cwdOf(session) })).filter((item) => item.cwd)
  } catch {
    return []
  }
}

function uniqueDirs(list) {
  const seen = new Set()
  const out = []
  for (const item of list ?? []) {
    const dir = validDir(item ?? null)
    if (!dir) continue
    const key = dir.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(dir)
  }
  return out
}

function candidateWorkspacesFromDisk(config) {
  const out = []
  try {
    const base = path.join(os.homedir(), '.dsh', 'sessions')
    if (!fs.existsSync(base)) return out
    for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('--')) continue
      const dir = decodeSessionDirName(entry.name)
      if (!dir) continue
      if (!fs.existsSync(dir)) continue

      if (!fs.existsSync(path.join(dir, config.repoDir ?? '大肥鱼仓库')) && !fs.existsSync(path.join(dir, config.studioDir ?? '大肥鱼工作室'))) continue
      out.push(dir)
    }
  } catch {

  }
  return out
}

function decodeSessionDirName(name) {
  try {
    let body = String(name)
    if (!body.startsWith('--')) return null
    body = body.slice(2)
    if (body.endsWith('--')) body = body.slice(0, -2)
    const parts = body.split('-').filter(Boolean)
    if (parts.length === 0) return null
    const drive = parts[0]
    if (!/^[A-Za-z]$/.test(drive)) return null

    const segments = parts.slice(1).map((segment) => segment.replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))))
    return `${drive}:\\${segments.join('\\')}`
  } catch {
    return null
  }
}

function lastWorkspaceFile(config) {
  const dataDir = config?.dataDir
  if (!dataDir) return null
  return path.join(dataDir, 'last-workspace.json')
}

function rememberedWorkspace(config) {
  const file = lastWorkspaceFile(config)
  if (!file) return null
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    const dir = validDir(parsed?.cwd ?? null)
    if (!dir) return null

    const repo = path.join(dir, config.repoDir ?? '大肥鱼仓库')
    const studio = path.join(dir, config.studioDir ?? '大肥鱼工作室')
    if (!fs.existsSync(repo) && !fs.existsSync(studio)) return null
    return { cwd: dir, at: parsed?.at ?? null }
  } catch {
    return null
  }
}

const LAST_WORKSPACE_MEMO = new Map()
const LAST_WORKSPACE_WRITE_THROTTLE_MS = 30_000
let LAST_WORKSPACE_WRITTEN_AT = 0

function rememberWorkspace(config, cwd, sessionId = null) {
  const file = lastWorkspaceFile(config)
  if (!file || !cwd) return
  const key = String(sessionId ?? 'default')
  const now = Date.now()
  const sameAsMemo = LAST_WORKSPACE_MEMO.get(key) === cwd
  if (sameAsMemo && now - LAST_WORKSPACE_WRITTEN_AT < LAST_WORKSPACE_WRITE_THROTTLE_MS) return
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify({ cwd, at: new Date().toISOString() }, null, 2), 'utf8')
    fs.renameSync(tmp, file)
    LAST_WORKSPACE_MEMO.set(key, cwd)
    LAST_WORKSPACE_WRITTEN_AT = now
  } catch {

  }
}

function sessionIdOf(body, request) {
  const fromBody = body?.sessionId
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim()
  const fromHeader = request?.headers?.['x-dsh-session'] ?? request?.sessionId
  return typeof fromHeader === 'string' && fromHeader.trim() ? fromHeader.trim() : null
}

let LAST_SUBJECT_ERROR = null

/**
 * 保存面板设置（2026-12-05 用户裁决：**服务侧统一保存**）。
 *
 * 主存是工作区 `工作日志/settings.json`（+ 联动 `features.json`，工具与 agent 都读它），
 * 同时在插件数据目录写一份镜像 —— 以前那份镜像长期陈旧（12/3 的旧值），
 * agent 读到"全关"、而面板其实是开的，就是这里分叉出来的。
 */
function saveSettingsEverywhere(context, config, patch) {
  const saved = savePanelSettings(context.paths, patch)
  try {
    const dir = config?.dataDir
    if (dir && typeof dir === 'string' && dir.trim()) {
      const file = path.join(dir, 'panel-settings.json')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const tmp = `${file}.tmp-${process.pid}`
      fs.writeFileSync(tmp, `${JSON.stringify(saved.settings, null, 2)}\n`, 'utf8')
      fs.renameSync(tmp, file)
    }
  } catch {
    /* 镜像失败不影响主存：工作区那份才是权威 */
  }
  return saved
}

function buildContext({ cwd, body, request, config, mode = 'rw' }) {
  const sessionId = sessionIdOf(body, request)

  let subject = null
  if (sessionId) {
    try {
      subject = withSubject({ sessionId, dataDir: config.dataDir, cwd })
      LAST_SUBJECT_ERROR = null
    } catch (error) {
      LAST_SUBJECT_ERROR = String(error?.message ?? error)
      subject = null
    }
  }
  return createContext({ cwd, config, subject, group: body?.group ?? null, mode })
}

function bundleVersionOf(config) {
  if (config.version) return config.version
  try {
    return JSON.parse(fs.readFileSync(path.join(config.packageDir, 'package.json'), 'utf8')).version
  } catch {
    return '?'
  }
}

function productState(context) {
  const files = productFilesOf(context)
  const exists = (file) => {
    try {
      const stat = fs.statSync(file)
      return { exists: true, bytes: stat.size, at: new Date(stat.mtimeMs).toISOString() }
    } catch {
      return { exists: false }
    }
  }
  return {
    book: exists(files.bookHtml),
    bookJson: exists(files.bookJson),
    mindmap: exists(files.mindmapHtml),
    graph: exists(files.graphHtml),
    evolution: exists(files.evolutionMd),
  }
}

const LAST_NATIVE_AUDIT = new Map()

function maybeRecordNativeAudit(config, context, audit) {
  if (!audit?.available || !audit.high) return
  const key = String(context?.sessionId ?? 'default')
  const now = Date.now()
  if (now - (LAST_NATIVE_AUDIT.get(key) ?? 0) < 5 * 60 * 1000) return
  LAST_NATIVE_AUDIT.set(key, now)
  const counts = audit.counts ?? {}
  recordDiagnostic(config, {
    kind: 'native-audit',
    action: 'status',
    ok: true,
    workspace: context?.cwd ?? null,
    sessionId: context?.sessionId ?? null,
    managed: counts.managed ?? 0,
    read: counts.readManaged ?? 0,
    shell: counts.shellManaged ?? 0,
    threshold: audit.threshold,
    samples: (counts.samples ?? []).slice(0, 3),
  })
}

async function runAction(context, action, body, config) {
  switch (action) {
    case 'status': {
      const { paths, db, group, features } = context

      const counts = db ? dao.groupCounts(db, group.gid) : { entries: 0, topEntries: 0, deleted: 0, revisions: 0, relations: 0 }

      const nativeAudit = auditForContext(context)
      maybeRecordNativeAudit(config, context, nativeAudit)
      return {
        version: bundleVersionOf(config),
        workspace: paths.cwd,
        paths: {
          docs: relativeToWorkspace(paths, context.dirs.docs),
          results: relativeToWorkspace(paths, context.dirs.results),
          logs: relativeToWorkspace(paths, paths.logs),
          repo: relativeToWorkspace(paths, paths.repo),
        },
        group: { gid: group.gid, name: group.name, dir: group.dir ?? '' },
        groups: groupOptionsFor(context),
        counts,
        products: productState(context),
        features,
        featureOrder: FEATURE_ORDER,
        featuresFile: relativeToWorkspace(paths, paths.features),
        nativeAccess: nativeAudit?.available ? nativeAudit : { available: false, reason: nativeAudit?.reason ?? null },
      }
    }
    case 'locate': {
      const { paths, group } = context
      return {
        workspace: paths.cwd,
        group: { gid: group.gid, name: group.name },

        candidates: uniqueDirs([config.knownWorkspaces ?? [], rememberedWorkspace(config)?.cwd ?? null, ...candidateWorkspacesFromDisk(config)]),
        bound: context.sessionId ?? null,
        bindings: listBindings(config.dataDir),
      }
    }

    case 'list':

      return invokeTool(context, PANEL_TOOL.list, {
        mode: 'index',
        q: body.q ?? null,
        category: body.category ?? null,
        limit: body.limit ?? 200,
      })

    case 'read': {

      const key = body.sid ?? body.fileName ?? null
      const looksSid = typeof key === 'string' && /^[0-9A-Za-z]{6}$/.test(key)
      return invokeTool(context, PANEL_TOOL.read, {
        sid: looksSid ? key : (body.sid ?? null),
        name: looksSid ? (body.name ?? null) : (body.name ?? key),
        category: body.category ?? null,
        subPath: body.subPath ?? null,
        detail: body.detail ?? 'full',
        maxChars: Number(body.maxChars) > 0 ? Number(body.maxChars) : body.fileName ? 1e9 : 20000,
      })
    }

    case 'write':
      return invokeTool(context, PANEL_TOOL.write, {
        action: body.mode === 'create' ? 'create' : 'update',
        target: body.target ?? { sid: body.sid, name: body.name, category: body.category, subPath: body.subPath },
        markdown: body.markdown,
        mode: body.edit === 'section' ? 'section' : 'replace',
        anchor: body.anchor ?? null,
        baseRev: body.baseRev ?? null,
        reason: body.reason,
        actor: { actor: 'user', sessionId: context.sessionId ?? null, origin: 'refine' },
      })

    case 'delete':
      return invokeTool(context, PANEL_TOOL.delete, {
        sid: body.sid ?? null,
        name: body.name ?? null,
        category: body.category ?? null,
        baseRev: body.baseRev ?? null,
        force: body.force === true,
        hard: body.hard === true,
        reason: body.reason,
        actor: { actor: 'user', sessionId: context.sessionId ?? null },
      })

    case 'export': {
      const outDir = body.outDir ?? relativeToWorkspace(context.paths, context.dirs.results)
      if (body.kind === 'mindmap') return invokeTool(context, PANEL_TOOL.mindmap, { format: body.format ?? 'html', out: outDir })
      if (body.kind === 'graph') return invokeTool(context, PANEL_TOOL.graph, { action: 'export', out: outDir })
      const format = body.format ?? 'html'
      /**
       * 面板「重新生成世界书」一次出两份：**json 先落、html 再落**。
       *
       * 文档（AGENTS §5.5）一直这么写，但代码只出了 html —— 「给外部 AI 一份世界书.json」
       * 在面板上就没有路径，世界书页每次都得现派生。两份都走同一个 core，零额外 token。
       * 返回的仍是 html 的那份回执（面板按钮只关心"成品在哪"）。
       */
      if (format === 'html') {
        await invokeTool(context, PANEL_TOOL.export, { format: 'json', outDir, exclude: body.exclude ?? [] })
      }
      return invokeTool(context, PANEL_TOOL.export, { format, outDir, exclude: body.exclude ?? [] })
    }

    case 'validate':
      return invokeTool(context, PANEL_TOOL.validate, { scope: body.scope ?? 'chapter', sid: body.sid ?? null, name: body.name ?? null, strictness: body.strictness ?? 'normal' })

    case 'migrate': {
      const { migrate } = await import('../../scripts/migrate-2.1.0.mjs')
      const lines = []
      let code = 2
      try {

        code = migrate(['--workspace', context.paths.cwd, ...(body.dryRun ? ['--dry-run'] : [])], { log: (line) => lines.push(String(line)) })
      } catch (error) {
        lines.push(`✗ 迁移中断：${error?.message ?? error}`)
        code = 1
      }
      return { ok: code === 0, code, lines, dryRun: Boolean(body.dryRun) }
    }

    case 'catalog':
      return { ok: true, categories: catalogByCategory(), order: CATEGORIES.map((item) => item.id), panelTool: PANEL_TOOL, tools: TOOL_CATALOG.map((entry) => ({ tool: entry.tool, category: entry.category, actions: entry.actions, feature: entry.feature })) }

    case 'features': {
      if (body.patch && typeof body.patch === 'object') {
        const before = readFeatures(context.paths.features).features
        const next = writeFeatures(context.paths.features, body.patch)

        const changed = []
        const rejected = []
        for (const [key, value] of Object.entries(body.patch)) {
          if (!FEATURE_ORDER.includes(key) || typeof value !== 'boolean') {
            rejected.push(key)
            continue
          }
          if (before[key] !== next[key]) changed.push(key)
        }
        return { features: next, changed, rejected, featuresFile: relativeToWorkspace(context.paths, context.paths.features) }
      }
      return { features: readFeatures(context.paths.features).features }
    }

    case 'revisions': {
      const sid = body.sid ?? body.fileName ?? null
      if (body.rev !== undefined && body.rev !== null) {
        return revisionDetail(context, { sid, name: body.name ?? null, category: body.category ?? null, rev: body.rev })
      }
      return revisionHistory(context, { sid, name: body.name ?? null, category: body.category ?? null })
    }

    case 'groups': {
      if (body.bind) {
        if (!context.sessionId) throw wbError(CODES.WORKSPACE_UNRESOLVED, '没有可信会话 id，不能绑定组。')
        const gid = String(body.bind)
        const options = groupOptionsFor(context, { includeArchived: true })
        if (!options.some((row) => row.gid === gid && !row.archived)) {
          throw wbError(CODES.NOT_FOUND, `组 ${gid} 不存在或已归档。`, { data: { options } })
        }
        bindSession(config.dataDir, context.sessionId, gid)
        return { bound: gid, groups: options }
      }

      if (body.create === true || (typeof body.create === 'string' && body.create.trim())) {

        const name = typeof body.create === 'string' ? body.create.trim() : ''
        const created = await invokeTool(context, PANEL_TOOL.groups, { action: 'create', name, dir: body.dir ?? null })
        return { created: created.created, groups: groupOptionsFor(context), note: created.note }
      }

      if (body.archive) {
        const archived = await invokeTool(context, PANEL_TOOL.groups, {
          action: 'archive',
          gid: String(body.archive),

          reason: String(body.reason ?? '').trim() || '面板「删除组」：用户在面板确认归档',
        })
        return {
          archived: archived.archived,
          groups: groupOptionsFor(context),
          archivedGroups: groupOptionsFor(context, { includeArchived: true }),
          note: archived.note,
        }
      }
      const listed = await invokeTool(context, PANEL_TOOL.groups, { action: 'list' })
      return {
        ...listed,

        groups: groupOptionsFor(context),
        allGroups: listed.groups,
        bound: context.boundGid ?? null,
      }
    }

    default:
      throw wbError(CODES.INVALID_CONTENT, `未知的面板动作：${action}`, {
        hint: `可用动作：${PANEL_ACTIONS.join(' / ')}。若这是刚更新插件后才有的动作：重启 DSH（或重载插件）让服务端重新加载；面板旧则硬刷新。`,
        data: { actions: PANEL_ACTIONS },
      })
  }
}

function queryOf(request) {
  const url = request?.url ?? request?.request?.url
  if (typeof url !== 'string') return {}
  try {
    return Object.fromEntries(new URL(url, 'http://localhost').searchParams.entries())
  } catch {
    return {}
  }
}

async function handlePanelRequest({ method = 'GET', body = {}, request = null, config, sessions = null } = {}) {

  body = { ...queryOf(request), ...(body && typeof body === 'object' ? body : {}) }
  const verb = String(method || 'GET').toUpperCase()
  const raw = String(body?.action ?? '').trim()
  const warnings = []
  try {

    if (!raw) {

      const resolvedGet = await resolveWorkspace({ body, config, sessions })
      const getContext = tolerantContext({ cwd: resolvedGet.cwd, body, request, config })
      const getWarnings = []
      if (resolvedGet.warning) getWarnings.push(warn('WORKSPACE_INFERRED', resolvedGet.warning))
      if (LAST_SUBJECT_ERROR) {
        getWarnings.push(warn('BINDING_UNAVAILABLE', `会话绑定读写失败（${LAST_SUBJECT_ERROR}）：本次按默认组 00 处理，组绑定功能暂不可用。`))
      }
      return {
        status: 200,
        body: {
          ...legacyGetPayload(getContext, config),
          workspaceSource: resolvedGet.source,
          sessionId: resolvedGet.sessionId,
          viewCandidates: viewCandidatesOf(resolvedGet.cwd, config),
          warnings: getWarnings,
        },
      }
    }

    const pipelineAction = PIPELINE_ALIASES[raw]
    if (pipelineAction) {
      if (verb === 'GET') throw wbError(CODES.INVALID_CONTENT, `${raw} 只能 POST（GET 通道是只读的）。`)
      const resolvedPipe = await resolveWorkspace({ body, config, sessions })
      const pipeCwd = resolvedPipe.cwd
      if (resolvedPipe.source === 'client-cache') {
        warnings.push(warn('WORKSPACE_FROM_CACHE', '工作区来自面板缓存的 cwd（sessions 服务不可用或会话还没有 cwd）；切会话后需要面板重新取一次。'))
      }
      if (resolvedPipe.warning) warnings.push(warn('WORKSPACE_INFERRED', resolvedPipe.warning))
      /**
       * 面板流水线动作的 context **不接收 `body.group` 作为"要操作的组"**（2026-12-04 修）。
       *
       * 客户端 ② 执行区的下拉发的是 `{action:'task', group:'01'}`，含义是"这次任务书的目标组"。
       * 但 buildContext 会把它当成"本请求就在 01 里干活"，而会话还绑在 00 →
       * `assertGroup` 直接抛 `GROUP_FORBIDDEN: 本会话绑定的是组 00，不能访问组 01`，
       * 于是"选别的组执行"永远失败。真正的换绑由 `buildTask()` 自己做（它会 bindSession）。
       */
      const pipeBody = pipelineAction === 'task' && body?.group ? { ...body, group: null } : body
      const pipeContext = buildContext({ cwd: pipeCwd, body: pipeBody, request, config, mode: 'rw' })
      const data =
        pipelineAction === 'scan'
          ? scanSources(pipeContext, body)
          : pipelineAction === 'confirm'
            ? confirmSelection(pipeContext, body)
            : pipelineAction === 'task'
              ? buildTask(pipeContext, body)
              : pipelineAction === 'import'
                ? await importSources(pipeContext, body)
                : pipelineAction === 'check'
                  ? saveChecked(pipeContext, body)
                  : pipelineAction === 'regroup'
                    ? regroupSources(pipeContext, body)
                    : pipelineAction === 'onboarding'
                      ? saveOnboarding(pipeContext, body)
                  : pipelineAction === 'settings'
                    ? body?.patch && typeof body.patch === 'object'
                      ? { ok: true, ...saveSettingsEverywhere(pipeContext, config, body.patch) }
                      : { ok: true, ...loadPanelSettings(pipeContext.paths) }
                    : pipelineAction === 'progress'
                      ? progressOf(pipeContext)
                      : pipelineStatus(pipeContext)
      recordDiagnostic(config, {
        kind: 'pipeline',
        action: raw,
        core: pipelineAction,
        ok: true,
        workspace: pipeCwd,
        workspaceSource: resolvedPipe.source,
        sessionId: resolvedPipe.sessionId,
        group: pipeContext.groupId,
      })
      return {
        status: 200,
        body: {
          ...ok(`panel:${raw}`, { ...data, action: raw, core: pipelineAction, readonly: false, workspaceSource: resolvedPipe.source, sessionId: resolvedPipe.sessionId }, {
            warnings: [...warnings, ...pipeContext.groupWarnings()],
          }),
          workspace: pipeCwd,
          result: { ok: true, ...data },
        },
      }
    }

    const action = coreActionOf(raw)
    if (!action) {
      throw wbError(CODES.INVALID_CONTENT, `未知的面板动作：${raw}`, {
        hint:
          `可用动作：${Object.keys(PIPELINE_ALIASES).join(' / ')} | ${PANEL_ACTIONS.join(' / ')}` +
          '（2.0 的旧动作名也认，见本文件的 LEGACY_TO_CORE 表）。' +
          '**如果这个动作是你刚更新插件后才有的**：面板（client.js）是读盘即新的，而插件服务端是宿主启动时加载的旧代码 —— 重启 DSH（或重载插件）后才会认；反之若面板是旧的，硬刷新一次。',
        data: { actions: [...Object.keys(PIPELINE_ALIASES), ...PANEL_ACTIONS] },
      })
    }
    const readonly = verb === 'GET'
    if (readonly && !READONLY.has(action)) {
      throw wbError(CODES.INVALID_CONTENT, `${raw} 只能 POST（GET 通道是只读的）。`, {
        hint: `GET 只认：${[...READONLY].join(' / ')}。`,
      })
    }

    const resolved = await resolveWorkspace({ body, config, sessions })
    const cwd = resolved.cwd
    if (resolved.source === 'client-cache') {
      warnings.push(warn('WORKSPACE_FROM_CACHE', '工作区来自面板缓存的 cwd（sessions 服务不可用或会话还没有 cwd）；切会话后需要面板重新取一次。'))
    }
    if (resolved.warning) warnings.push(warn('WORKSPACE_INFERRED', resolved.warning))
    let initCreated = []

    /**
     * 建目录**只能在用户明确要求时发生**（2026-12-04 用户实测报障）。
     *
     * 以前 `status`（面板每次打开/刷新都会发）发现 studio 或 workbench 不在就**顺手建齐**，
     * 于是：用户把 `大肥鱼工作室/` 整个删掉 → 面板一打开，目录已经被偷偷建回来了 →
     * 回执 `ready=true` → 界面显示"工作区就绪"，用户**永远看不到「检查工作区」这个按钮**，
     * 也就没有再对齐工作区的入口。
     *
     * 现在的契约：
     *   · 普通 `status` = **只读体检**：报 `layout.ready` / `layout.missing`，一个字节都不写；
     *   · `status{init:true}`（= 面板的「检查工作区」，以及顶栏「刷新」）= 幂等建齐缺的目录。
     */
    const needsLayout = body?.init === true

    if (needsLayout && !readonly) {
      if (layoutModeOf(cwd, config) === 'v2') {
        initCreated = ensureWorkspaceV2({ cwd, repoDir: config.repoDir, studioDir: config.studioDir }).created ?? []
      } else {
        initCreated = ensureWorkspaceLayout({ cwd }).created ?? []
      }
    }

    /**
     * 目录不齐时**不能用 rw 模式开库**：`createContext` 在 rw 下会 openStore（建目录 + 建 .db），
     * 那就等于"只读体检"也把工作室建回来了。这里先用 layoutPaths 探一眼两个根目录，
     * 不齐就走 ro（库不存在就不打开），让普通 status 真正做到一个字节都不写。
     */
    const prePaths = layoutPaths({ cwd, repoDir: config.repoDir, studioDir: config.studioDir })
    const v2Mode = layoutModeOf(cwd, config) === 'v2'
    const layoutPreOk = v2Mode
      ? fs.existsSync(layoutBase({ cwd, repoDir: config.repoDir, studioDir: config.studioDir }).wb)
      : fs.existsSync(prePaths.studio) && fs.existsSync(prePaths.workbench)
    const context = buildContext({ cwd, body, request, config, mode: readonly || !layoutPreOk ? 'ro' : 'rw' })
    if (readonly) prepareForRead(context, { level: 'read' })
    const translatedBody = body
    const data = await runAction(context, action, translatedBody, config)

    if (initCreated.length) data.created = initCreated.map((file) => relativeToWorkspace(context.paths, file))
    const result = shapeAction(action, data, context, translatedBody)

    if (result && typeof result === 'object') result.workspaceSource = resolved.source
    recordDiagnostic(config, {
      kind: 'action',
      action: raw,
      core: action,
      ok: true,
      workspace: cwd,
      workspaceSource: resolved.source,
      sessionId: resolved.sessionId,
      group: context.groupId,
      phase: result?.phase ?? null,
      ready: result?.ready ?? null,
      created: result?.created?.length ?? 0,
    })
    return {
      status: 200,
      body: {
        ...ok(`panel:${raw}`, { ...data, action: raw, core: action, readonly, workspaceSource: resolved.source, sessionId: resolved.sessionId }, {
          warnings: [...warnings, ...context.groupWarnings()],
        }),
        workspace: cwd,
        result,
      },
    }
  } catch (error) {
    const receipt = toReceipt(`panel:${raw || 'unknown'}`, error)
    const code = error?.code
    recordDiagnostic(config, {
      kind: 'error',
      action: raw || '(snapshot)',
      ok: false,
      code: code ?? 'INTERNAL_ERROR',
      message: receipt.message,
      hint: receipt.hint ?? '',
      data: error?.data ?? null,
    })
    const status = code === CODES.WORKSPACE_UNRESOLVED ? 400 : code === CODES.GROUP_REQUIRED || code === CODES.GROUP_FORBIDDEN ? 403 : 200
    return {
      status,
      body: {
        ...receipt,
        warnings: [...warnings, ...(receipt.warnings ?? [])],

        result: {
          ok: false,
          error: receipt.message,
          code: code ?? 'INTERNAL_ERROR',
          hint: receipt.hint ?? '',
          errors: [receipt.message],
        },
      },
    }
  }
}

function tolerantContext({ cwd, body, request, config }) {
  try {
    return buildContext({ cwd, body, request, config, mode: 'rw' })
  } catch (error) {
    if (error?.code === CODES.GROUP_REQUIRED) {
      return buildContext({ cwd, body: { ...body, group: null, sessionId: null }, request: {}, config, mode: 'rw' })
    }
    throw error
  }
}

export { FEATURE_ORDER, PANEL_ACTIONS, PIPELINE_ALIASES, READONLY, REAL_PHASES, actionCatalog, coreActionOf, decodeSessionDirName, docShape, docsTreeShape, exportShape, fail, featuresShape, groupProductsOf, handlePanelRequest, layoutPaths, legacyGetPayload, mindmapTreeOf, openStoreCached, phaseOf, productFilesOf, productsOf, relPath, relativeToWorkspace, statusShape, validateShape, versionOf, worldbookOf }

