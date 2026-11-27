// index.mjs —— 由以下模块合并而成（2026-11-27 结构收敛）：
//   · src/server/panel-api.mjs
//   · src/server/panel-legacy.mjs
//
// 只做物理合并，不改逻辑：各段用横幅注释分隔，按原名即可排查问题。

import { RESULTS_BOOK_HTML, RESULTS_BOOK_JSON, RESULTS_GRAPH_HTML, RESULTS_MINDMAP_HTML, RESULTS_MINDMAP_JSON, ensureWorkspaceLayout, layoutPaths, relativeToWorkspace } from '../workspace-layout.mjs'
import { openStoreCached } from '../store/open.mjs'
import { createContext, relPath } from '../core/context.mjs'
import { bindSession, listBindings, withSubject } from '../core/subject.mjs'
import { archiveGroupWithEntries, createGroup, groupOptions } from '../core/groups.mjs'
import { readEntry } from '../core/read.mjs'
import { searchEntries } from '../core/search.mjs'
import { commitEntry } from '../core/write.mjs'
import { deleteEntry } from '../core/remove.mjs'
import { buildForExport, exportGraphHtml, exportMindmap, exportWorldbook } from '../core/export.mjs'
import { validateWorldbook } from '../core/validate.mjs'
import { revisionDetail, revisionHistory } from '../core/evolution.mjs'
import { FEATURE_ORDER, readFeatures, writeFeatures } from '../core/features.mjs'
import { prepareForRead } from '../core/reconcile.mjs'
import { CODES, fail, ok, toReceipt, warn, wbError } from '../core/envelope.mjs'
import { buildTask, confirmSelection, importSources, pipelineStatus, progressOf, saveChecked, scanSources } from '../panel/pipeline.mjs'
import { loadPanelSettings, promptLibrary, savePanelSettings } from '../panel-settings.mjs'
import { CATEGORIES, PANEL_TOOL, TOOL_CATALOG, catalogByCategory } from '../tool-catalog.mjs'
import { invokeTool } from '../tools/impl.mjs'
import { categoryById } from '../categories.mjs'
import { renderMindmapJson } from '../mindmap.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'


/* ═══════════ 合并自 panel-api.mjs ═══════════ */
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
//
// 2.0 面板兼容层（`panel-legacy.mjs`）：面板 UI 是 2.0 的逐字副本，它 POST 的是 2.0 的
// 25 个动作名、并期待 2.0 的载荷形状。这一层把 13 个可对齐的动作名翻译到上面这 10 个上，
// 另外 12 个回 `ACTION_RETIRED`（面板上已灰掉）。**它只翻译形状**，能力仍然全部来自 core。
























const PANEL_ACTIONS = Object.freeze([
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
  /** W-08：修订时间线（只读）—— 面板「设定条目」格里看某条改了哪几版 */
  'revisions',
  /** 2026-11-26：面板设置里的「版本迁移」一键升级（跑 scripts/migrate-2.1.0.mjs） */
  'migrate',
  /** 2026-11-27：工具分类表（写/读/维护/生成）+ 面板复用映射，供面板按同一套分组展示 */
  'catalog',
])

const READONLY = new Set(['status', 'list', 'read', 'locate', 'features:get', 'validate', 'groups:list', 'revisions', 'catalog'])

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
/**
 * 面板请求的诊断流水（2026-11-26）。
 *
 * 宿主日志抓不到（`config.log` 只进进程 stdout，用户机器上不落盘），
 * 而"面板说定位不到工作区"这类问题必须能事后看证据。所以把**每条面板请求**的
 * 关键字段追加到 `<dataDir>/panel-diagnostics.jsonl`（最多 200 行，自动截断）：
 * 什么时候、哪个动作、成没成、哪个错误码、工作区按哪一级解析的、解析到哪。
 * 只回路径与字段，不含任何条目正文。
 */
function recordDiagnostic(config, entry) {
  const dataDir = config?.dataDir
  if (!dataDir) return
  /**
   * 心跳不记：`progress` 每 3 秒一次，记它等于每分钟重写 20 次同一份文件
   * （2026-11-26 自查修掉的写放大）。真正要查的是"动作类"请求和失败。
   */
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
    /* 诊断写不进去不能影响主流程 */
  }
}

/**
 * 一个"看起来像目录"的输入 → 绝对路径；否则 null。
 *
 * 2026-11-26：手填路径时用户很自然会带上引号/行尾空格（从资源管理器复制也会），
 * 以前这类输入会被判"不存在"，然后一路走到「定位不到工作区」——症状跟"路径写错"分不出来。
 * 这里统一容忍：去空白、剥一层成对引号、正斜杠照收。
 */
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

/**
 * 会话 → 工作区的**登记表**（2.0 `SESSION_WORKSPACES` 的同款设计，2026-11-26 复用）。
 *
 * 2.0 的 `resolveWorkspace()` 是四级：显式 cwd → `sessions.get(id).header.cwd` →
 * **会话登记表** → POST 兜底 `lastBuiltWorkspace()`。2.1 当初只搬了前两级，于是
 * "sessions 服务拿不到 / 会话还没 cwd"时整个面板死掉（用户实测：「定位不到工作区」）。
 *
 * 这里把 2.0 的两条兜底补回来 —— 它们都不是"猜"：
 *   · 登记表：这条会话**自己**在之前某个请求里被解析出来的工作区；
 *   · lastBuilt：本 profile **最后一次成功对齐过**的工作区（`last-workspace.json`）。
 */
const SESSION_WORKSPACES = new Map()

/** 记一次成功解析（会话登记表，上限 200 条，防止长跑进程无限增长）。 */
function rememberSessionWorkspace(sessionId, cwd) {
  if (!sessionId || !cwd) return
  SESSION_WORKSPACES.set(sessionId, cwd)
  if (SESSION_WORKSPACES.size > 200) {
    const oldest = SESSION_WORKSPACES.keys().next().value
    if (oldest !== undefined) SESSION_WORKSPACES.delete(oldest)
  }
}

/**
 * 「查看工作区」的候选：会话所在目录的**同级目录**里，看起来像世界书工作区的那些。
 * 只读用途 —— 面板据此列一个下拉，让用户能看别的工作区的成品与条目。
 */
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
      /* 读不了就算了，候选本来只是便利 */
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

  /**
   * 只读「查看另一个工作区」（2026-11-27 用户需求：面板要能看别的工作区的成品/条目）。
   *
   * 与 `cwdExplicit` 的区别必须记牢：
   *   · `cwdExplicit` = 用户改了**写入落点**，要 remember，后续写都落那儿；
   *   · `viewCwd`     = 只是**看**，不 remember、不改绑定、写路径永远不用它。
   * 所以这里只在**只读动作**上生效（GET 快照 / list_shortdocs / read_shortdoc），
   * 且 `validDir` 必须真实存在 —— 传个不存在的路径就当没传。
   */
  const VIEW_ONLY_ACTIONS = new Set(['list_shortdocs', 'read_shortdoc'])
  const viewAction = String(body?.action ?? '').trim()
  if ((viewAction === '' || VIEW_ONLY_ACTIONS.has(viewAction)) && typeof body?.viewCwd === 'string' && body.viewCwd.trim()) {
    const view = validDir(body.viewCwd)
    if (view) return { cwd: view, source: 'view-override', sessionId, viewOnly: true }
  }

  if (body?.cwdExplicit === true || body?.cwdExplicit === '1' || body?.cwdExplicit === 'true') {
    const explicit = validDir(body?.cwd)
    if (explicit) {
      rememberWorkspace(config, explicit)
      rememberSessionWorkspace(sessionId, explicit)
      return { cwd: explicit, source: 'explicit', sessionId }
    }
  }

  /**
   * ② 候选目录：会话 / 登记表 / 面板缓存 / 上次对齐 —— 但**只认"真像世界书工作区"的那个**。
   *
   * 2026-11-26 用户实测：面板在当前会话（cwd = 开发目录根）里打开，于是它对着那个根目录干活 ——
   * 那里没有 大肥鱼仓库/、没有设定条目，
   * 结果 status 里 promptLibrary 为空（四个注入片段不出现）、settings 写进了空壳目录
   * （看起来"设置全没反应"）。刷新只会再读同一个会话目录，所以怎么刷都没用。
   *
   * 现在的判据：目录里有 `大肥鱼仓库/` 或 `大肥鱼工作室/工作区/设定条目/` 才算"像"。
   * 只建过空库的那个假工作区（只有 工作区/设定条目.db）不算 —— 那正是被误建出来的。
   */
  /**
   * 候选目录按**固定优先级直取**（2026-11-27 用户裁决：会话工作区就是唯一真相）。
   *
   *   ① 会话 cwd（这个会话挂在哪个目录，产物就属于哪个目录）
   *   ② 会话登记表（同一会话上次解析出的目录）
   *   ③ 面板回带的 cwd
   *   ④ 本 profile 上次对齐的目录
   *
   * **不做**"看起来像不像世界书工作区"的判断，也**不做**"去下一层找更像的目录"：
   *   · 插件的工作目录就是会话目录 —— 缺骨架就让「检查工作区」在这个目录里建（幂等）；
   *   · 旁边的「世界书工作区」是**另一个不相关的工作区**，除非用户把会话挂在那边，
   *     否则不许把产物写过去（那次"自动挑更像的目录"正是错误的方向，已撤回）。
   */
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
    rememberWorkspace(config, hit.cwd)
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

  // 落一条可查的日志：面板那边只会看到一句人话，真正的原因必须能在宿主日志里查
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

/**
 * 这个目录**像不像**一个世界书工作区（2026-11-26 新增的判据）。
 *
 * 为什么必须有：面板曾经把 `大肥鱼工作室/工作区/设定条目.db` 建在**插件开发根目录**里
 * （因为会话 cwd 就是那儿），于是"根目录"看起来也像个工作区，一旦只看目录存在，
 * 就会一直对着这个空壳干活 —— 四个注入片段不出现、设置写不进真工作区，全是这个原因。
 *
 * 认的迹象（满足任一就算）：
 *   · 有 `大肥鱼仓库/`（用户的原始资料仓）；
 *   · 有 `大肥鱼工作室/工作区/设定条目/` 且里面至少一个 `.txt`（权威源）；
 *   · 有 `大肥鱼工作室/成品/` 且里面有文件（跑过导出）。
 * 只有空库/空目录的"假工作区"不认 —— 它正是被误建出来的那种。
 */
function looksLikeWorldbook(dir, config) {
  const root = validDir(dir)
  if (!root) return false
  try {
    const repo = path.join(root, config?.repoDir ?? '大肥鱼仓库')
    if (fs.existsSync(repo) && fs.statSync(repo).isDirectory()) return true
    const docs = path.join(root, config?.studioDir ?? '大肥鱼工作室', '工作区', '设定条目')
    if (fs.existsSync(docs) && fs.statSync(docs).isDirectory()) {
      const txt = fs.readdirSync(docs).filter((name) => name.toLowerCase().endsWith('.txt'))
      if (txt.length > 0) return true
    }
    const outDir = path.join(root, config?.studioDir ?? '大肥鱼工作室', '成品')
    if (fs.existsSync(outDir) && fs.statSync(outDir).isDirectory() && fs.readdirSync(outDir).length > 0) return true
    return false
  } catch {
    return false
  }
}

/** 会话对象（兼容 `get()` 返回 Promise 的宿主版本）。 */
async function sessionOf(sessions, sessionId) {
  if (!sessions || typeof sessions.get !== 'function' || !sessionId) return null
  try {
    return (await sessions.get(sessionId)) ?? null
  } catch {
    return null
  }
}

/**
 * 一个 Session 上的工作区。
 *
 * 字段名**不只有一种**（不同宿主版本 / 不同会话来源）：`header.cwd` 是主流；
 * 也见过 `cwd` / `workspace.cwd` / `header.workspace.cwd` / `header.workdir`。
 * 只认一种的后果很隐蔽：面板每个请求都 WORKSPACE_UNRESOLVED，界面上表现为"什么都没数据"。
 */
function cwdOf(session) {
  const candidates = [session?.header?.cwd, session?.cwd, session?.header?.workspace?.cwd, session?.workspace?.cwd, session?.header?.workdir]
  for (const candidate of candidates) {
    const dir = validDir(candidate ?? null)
    if (dir) return dir
  }
  return null
}

/** 所有活会话的工作区（`sessions.list()` 是官方 API；拿不到就当没有）。 */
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

/**
 * DSH 把每个工作区的会话放在 `~/.dsh/sessions/--<编码过的 cwd>--/` 下。
 *
 * 这个编码是可逆的（`D:\a\世界` → `--D-a-~4E16~754C--`：`\` 和 `:` 都变 `-`，
 * 非 ASCII 变 `~UTF16HEX~`），所以"这台机器用过哪些工作区"是现成的候选来源 ——
 * 面板拿不到会话 cwd 时，至少能把这些列出来让人一键选，而不是逼用户手打绝对路径。
 */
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
      // 只收"看起来是世界书工作区"的（有仓库或工作室目录），避免候选里全是无关目录
      if (!fs.existsSync(path.join(dir, config.repoDir ?? '大肥鱼仓库')) && !fs.existsSync(path.join(dir, config.studioDir ?? '大肥鱼工作室'))) continue
      out.push(dir)
    }
  } catch {
    /* 读不到就算了，候选为空不影响主流程 */
  }
  return out
}

/** 会话目录名（宿主把绝对路径转义成 `--<盘符>-<段>-<十六进制转义>--` 的那种）→ 原始路径；解不出来返回 null。 */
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
    // 编码规则：`~` 既是每个码元的**前缀**也是上一个的**收尾**（`~4E16~754C` = 世界），
    // 所以正则只吃「~ + 4 位 hex」，不要把后面那个 `~` 一起吃掉。
    const segments = parts.slice(1).map((segment) => segment.replace(/~([0-9A-Fa-f]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))))
    return `${drive}:\\${segments.join('\\')}`
  } catch {
    return null
  }
}

/** 「上一次成功解析到的工作区」存在 profile 的数据目录（不写工作区）。 */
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
    // 只有"看起来还是那个世界书工作区"才敢用（目录可能被删/被改名）
    const repo = path.join(dir, config.repoDir ?? '大肥鱼仓库')
    const studio = path.join(dir, config.studioDir ?? '大肥鱼工作室')
    if (!fs.existsSync(repo) && !fs.existsSync(studio)) return null
    return { cwd: dir, at: parsed?.at ?? null }
  } catch {
    return null
  }
}

/**
 * 记住"本 profile 最后一次对齐过的工作区"（2.0 `lastBuiltWorkspace()` 的落盘版）。
 *
 * 2026-11-26 自查两处修正：
 *   ① 以前还维护一个 `explicit` 标记（"人手选过"）—— 面板上的手选入口删掉之后它已经没有消费方，
 *      留着只会让人以为"手选的值更权威"；现在只记 cwd + at。
 *   ② **值没变就不写盘**：`resolveWorkspace()` 每个请求都要跑（含每 3 秒的心跳），
 *      先前等于每 3 秒重写一次同一个文件。
 */
let LAST_WORKSPACE_MEMO = null

function rememberWorkspace(config, cwd) {
  const file = lastWorkspaceFile(config)
  if (!file || !cwd) return
  if (LAST_WORKSPACE_MEMO === cwd) return
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = `${file}.tmp-${process.pid}`
    fs.writeFileSync(tmp, JSON.stringify({ cwd, at: new Date().toISOString() }, null, 2), 'utf8')
    fs.renameSync(tmp, file)
    LAST_WORKSPACE_MEMO = cwd
  } catch {
    /* 记不住不影响本次解析 */
  }
}

function sessionIdOf(body, request) {
  const fromBody = body?.sessionId
  if (typeof fromBody === 'string' && fromBody.trim()) return fromBody.trim()
  const fromHeader = request?.headers?.['x-dsh-session'] ?? request?.sessionId
  return typeof fromHeader === 'string' && fromHeader.trim() ? fromHeader.trim() : null
}

/** 绑定文件坏掉时的降级证据（下一次成功读取会清空） */
let LAST_SUBJECT_ERROR = null

function buildContext({ cwd, body, request, config, mode = 'rw' }) {
  const sessionId = sessionIdOf(body, request)
  /**
   * `withSubject()` 要读 `dataDir/bindings.json`（会话→组绑定）。
   * 2026-11-26：这个文件一旦读/写失败（被占用、权限、盘符换机），**整个面板连 status 都拿不到** ——
   * 表现就是"设置页全空、什么都没有"。绑定只是"记个组号"，不该有权把整页拖死：
   * 失败就降级成不带绑定（退回默认组 00），并把原因挂到回执的 warnings 上。
   */
  let subject = null
  if (sessionId) {
    try {
      subject = withSubject({ sessionId, dataDir: config.dataDir })
      LAST_SUBJECT_ERROR = null
    } catch (error) {
      LAST_SUBJECT_ERROR = String(error?.message ?? error)
      subject = null
    }
  }
  return createContext({ cwd, config, subject, group: body?.group ?? null, mode })
}

/** 版本号从 package.json 现读（面板不抄一份，避免显示骗人的旧版本）。 */
function bundleVersionOf(config) {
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
        version: bundleVersionOf(config),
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
        // 候选 = 配置里登记的 + 这台机器上真正用过的工作区（从 ~/.dsh/sessions 的目录名解出来）
        candidates: uniqueDirs([config.knownWorkspaces ?? [], rememberedWorkspace(config)?.cwd ?? null, ...candidateWorkspacesFromDisk(config)]),
        bound: context.sessionId ?? null,
        bindings: listBindings(config.dataDir),
      }
    }

    /**
     * 面板「列表」= wb_list（2026-11-27：面板直接调工具，不另写一份）。
     * 面板要的是"结构清单"，所以走 list 而不是 search{index}。
     */
    case 'list':
      // 面板列表沿用 2.0 的扁平行形状 → 走 wb_search{index}（同一个出口，不另写实现）
      return invokeTool(context, PANEL_TOOL.list, {
        mode: 'index',
        q: body.q ?? null,
        category: body.category ?? null,
        limit: body.limit ?? 200,
      })

    case 'read':
      return invokeTool(context, PANEL_TOOL.read, {
        sid: body.sid ?? null,
        name: body.name ?? null,
        category: body.category ?? null,
        subPath: body.subPath ?? null,
        detail: body.detail ?? 'full',
        maxChars: body.maxChars ?? 20000,
      })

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

    /** 产出区三格 = wb_export_book / wb_export_mindmap / wb_export_graph（同一出口） */
    case 'export': {
      const outDir = body.outDir ?? relativeToWorkspace(context.paths, context.dirs.results)
      if (body.kind === 'mindmap') return invokeTool(context, PANEL_TOOL.mindmap, { format: body.format ?? 'html', out: outDir })
      if (body.kind === 'graph') return invokeTool(context, PANEL_TOOL.graph, { action: 'export', out: outDir })
      return invokeTool(context, PANEL_TOOL.export, { format: body.format ?? 'html', outDir, exclude: body.exclude ?? [] })
    }

    case 'validate':
      return invokeTool(context, PANEL_TOOL.validate, { scope: body.scope ?? 'chapter', sid: body.sid ?? null, name: body.name ?? null, strictness: body.strictness ?? 'normal' })

    /**
     * 面板设置 → 「版本迁移」一键升级（2026-11-26）。
     *
     * 直接调用 `scripts/migrate-2.1.0.mjs` 导出的 `migrate()`（它只在被当成 CLI 直接运行时
     * 才 `process.exit`，import 进来是纯函数）。面板只负责把日志原样带回去 ——
     * 迁移的每一步（旁路库、影子校验、切换、回滚）都在那个脚本里，不在这里重写一遍。
     */
    case 'migrate': {
      const { migrate } = await import('../../scripts/migrate-2.1.0.mjs')
      const lines = []
      let code = 2
      try {
        code = migrate(['--workspace', cwd, ...(body.dryRun ? ['--dry-run'] : [])], { log: (line) => lines.push(String(line)) })
      } catch (error) {
        lines.push(`✗ 迁移中断：${error?.message ?? error}`)
        code = 1
      }
      return { ok: code === 0, code, lines, dryRun: Boolean(body.dryRun) }
    }

    /**
     * 工具分类表（2026-11-27）：面板与文档共用同一份来源。
     * 面板按「写 / 读 / 维护 / 生成」分组展示；要新增面板功能时先看 PANEL_REUSE 能不能直接复用工具。
     */
    case 'catalog':
      return { ok: true, categories: catalogByCategory(), order: CATEGORIES.map((item) => item.id), panelTool: PANEL_TOOL, tools: TOOL_CATALOG.map((entry) => ({ tool: entry.tool, category: entry.category, actions: entry.actions, feature: entry.feature })) }

    case 'features': {
      if (body.patch && typeof body.patch === 'object') {
        const before = readFeatures(context.paths.features).features
        const next = writeFeatures(context.paths.features, body.patch)
        // 回执照实说「改了什么 / 哪几项没生效」：2.0 面板的 setSetting() 就是靠
        // `changed` / `rejected` 区分「已保存」与「没生效」的，合并成一句"成功"是骗人。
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

    /**
     * W-08：「修订时间线」。`fileName` 在面板通道里就是 sid（与 read_shortdoc 同一套约定）。
     * 带 `rev` 时读某一版全文（before/after）—— 这就是 2.0 的 `revision`。
     */
    case 'revisions': {
      const sid = body.sid ?? body.fileName ?? null
      if (body.rev !== undefined && body.rev !== null) {
        return revisionDetail(context, { sid, name: body.name ?? null, category: body.category ?? null, rev: body.rev })
      }
      return revisionHistory(context, { sid, name: body.name ?? null, category: body.category ?? null })
    }

    case 'groups': {      if (body.bind) {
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
      // W-18：删组入口（条目软删、目录保留、可恢复）
      if (body.archive) {
        const gid = String(body.archive)
        if (gid === '00') throw wbError(CODES.INVALID_CONTENT, '默认组 00 不能删。', { hint: '它承载未分组的条目。' })
        if (!groupOptions(context.db).some((row) => row.gid === gid)) {
          throw wbError(CODES.NOT_FOUND, `组 ${gid} 不存在。`, { data: { options: groupOptions(context.db) } })
        }
        const archived = archiveGroupWithEntries({ db: context.db, gid })
        return { archived, groups: groupOptions(context.db), archivedGroups: groupOptions(context.db, { includeArchived: true }) }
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
 * 路由入口：GET 只读（status/locate/list/read/features/groups/validate），POST 写与导出。
 * 返回 { status, body }，由 index.js 包成宿主认识的响应。
 *
 * 载荷形状（关键，别改）：
 *   · `data`   —— 2.1 的原生形状（测试与未来的客户端用）；
 *   · `result` —— **2.0 面板的形状**（由 `panel-legacy.mjs` 现翻）。面板的 `pickPayload()`
 *     只认 `data.result`，没有它面板拿到的是 `{...data}`，每个读取点都变成 undefined。
 *
 * GET 分两条：
 *   · **不带 action** → 面板 `loadBook()` 的快照通道（2.0 的 `{ok,route,worldbook,products,…}`）；
 *   · 带 action        → 只读动作，与 POST 同一条链。
 */
/** 从 request 的 URL 上取 query（真实客户端的 GET 就是 `?sessionId=…&cwd=…&group=…`）。 */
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
  // query 当兜底、body 优先：GET 没有 body，POST 走 body
  body = { ...queryOf(request), ...(body && typeof body === 'object' ? body : {}) }
  const verb = String(method || 'GET').toUpperCase()
  const raw = String(body?.action ?? '').trim()
  const warnings = []
  try {
    // ① 面板 GET 快照：2.0 的 loadBook() 就是 `GET api/worldbook?sessionId=…&cwd=…`（无 action）
    if (!raw) {
      /**
       * 没有 action 就**当只读快照**处理，不管 GET 还是 POST。
       *
       * 为什么不在 POST 上拒绝：某些宿主/中间层会往注册过的路由做"探测式 POST"（空 body），
       * 也有人会在控制台手点。回一条 INVALID_CONTENT 只会在面板上挂一条红字
       * 「面板请求缺少 action。」，而这条请求本身既没危险也没意义 —— 快照是纯读，直接给。
       */
      const resolvedGet = await resolveWorkspace({ body, config, sessions })
      /** 只读「查看工作区」：与写绑定无关，只影响这一次快照读哪个目录 */
      const viewCwd = resolvedGet.source === 'view-override' ? resolvedGet.cwd : null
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
          /** null = 跟随会话；字符串 = 只读查看这个目录（写入仍落在会话工作区） */
          viewCwd,
          viewCandidates: viewCandidatesOf(resolvedGet.cwd, config),
          warnings: getWarnings,
        },
      }
    }

    // ② 2.0 明确不再提供的动作：给一条**说得出理由**的回执，而不是"未知动作"的 400
    if (isRetired(raw)) {
      return {
        status: 200,
        body: {
          ok: false,
          action: raw,
          code: 'ACTION_RETIRED',
          message: `2.1 不再提供面板动作「${raw}」。`,
          hint: RETIRED_ACTIONS[raw],
          warnings,
          result: { ok: false, error: RETIRED_ACTIONS[raw], code: 'ACTION_RETIRED' },
        },
      }
    }

    // ③ 投料流水线（面板专属，不进工具面）：扫描 / 提交确认 / 生成任务书 / 状态汇总
    const pipelineAction = PIPELINE_ALIASES[raw]
    if (pipelineAction) {
      if (verb === 'GET') throw wbError(CODES.INVALID_CONTENT, `${raw} 只能 POST（GET 通道是只读的）。`)
      const resolvedPipe = await resolveWorkspace({ body, config, sessions })
      const pipeCwd = resolvedPipe.cwd
      if (resolvedPipe.source === 'client-cache') {
        warnings.push(warn('WORKSPACE_FROM_CACHE', '工作区来自面板缓存的 cwd（sessions 服务不可用或会话还没有 cwd）；切会话后需要面板重新取一次。'))
      }
      if (resolvedPipe.warning) warnings.push(warn('WORKSPACE_INFERRED', resolvedPipe.warning))
      const pipeContext = buildContext({ cwd: pipeCwd, body, request, config, mode: 'rw' })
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
                  : pipelineAction === 'settings'
                    ? body?.patch && typeof body.patch === 'object'
                      ? { ok: true, ...savePanelSettings(pipeContext.paths, body.patch) }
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

    // ④ 2.1 原生动作名 或 2.0 的旧名 → 统一落到 2.1 的动作上
    const action = coreActionOf(raw)
    if (!action) {
      throw wbError(CODES.INVALID_CONTENT, `未知的面板动作：${raw}`, {
        hint: `可用动作：${PANEL_ACTIONS.join(' / ')}（2.0 的旧动作名也认，见 src/server/panel-legacy.mjs）`,
        data: { actions: PANEL_ACTIONS },
      })
    }
    const readonly = verb === 'GET'
    if (readonly && !['status', 'locate', 'list', 'read', 'features', 'groups', 'validate', 'revisions'].includes(action)) {
      throw wbError(CODES.INVALID_CONTENT, `${raw} 只能 POST（GET 通道是只读的）。`)
    }

    const resolved = await resolveWorkspace({ body, config, sessions })
    const cwd = resolved.cwd
    if (resolved.source === 'client-cache') {
      warnings.push(warn('WORKSPACE_FROM_CACHE', '工作区来自面板缓存的 cwd（sessions 服务不可用或会话还没有 cwd）；切会话后需要面板重新取一次。'))
    }
    if (resolved.warning) warnings.push(warn('WORKSPACE_INFERRED', resolved.warning))
    let initCreated = []
    /**
     * 建/补目录（幂等）。
     *
     * 2026-11-26 修：以前只在「工作室目录都不存在」时才跑 —— 于是**半残的工作区永远补不齐**
     * （缺 `成品/`、`草稿/` 时 `prepare_workspace` 什么也不做，却回一句"已就绪"）。
     * 现在：2.0 的「检查/准备/建库」这三个动作**每次都真跑一遍**（它本来就是幂等的），
     * `status` 只在骨架缺东西时才补，避免每次刷新都去碰文件系统。
     *
     * ⚠️ 目录名一律走 `layoutPaths()` 算（自查修正：这里原来硬编码了 `'工作区'`，
     * 配置里换过 `studioDir` 的工作区就永远判定为"缺目录"）。
     */
    const legacyLayoutVerb = raw === 'check_workspace' || raw === 'prepare_workspace' || raw === 'store_init'
    const layoutPathsOfCwd = layoutPaths({ cwd, repoDir: config.repoDir, studioDir: config.studioDir })
    const needsLayout =
      legacyLayoutVerb ||
      (action === 'status' && (!fs.existsSync(layoutPathsOfCwd.studio) || !fs.existsSync(layoutPathsOfCwd.workbench)))
    if (needsLayout && body.init !== false) {
      // 默认组该建的目录一次性建好（组子目录仍然惰性）
      initCreated = ensureWorkspaceLayout({ cwd }).created ?? []
    }
    const context = buildContext({ cwd, body, request, config, mode: 'rw' })
    if (readonly) prepareForRead(context)
    const data = await runAction(context, action, translateBody(raw, body), config)
    // `check_workspace` 在 2.0 里要回「新建了哪几项」；2.1 的建目录发生在上面那次
    // ensureWorkspaceLayout（幂等），把它的清单带回去，面板才能说清"刚建了什么"。
    if (initCreated.length) data.created = initCreated.map((file) => relativeToWorkspace(context.paths, file))
    const result = shapeLegacyResult(raw, data, context)
    // 兼容层回执也带上"这个工作区是按哪一级定下来的"（面板与排障都要看）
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
        // 面板只看得懂 result.ok / result.error / result.errors —— 错误也必须翻一份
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

/**
 * GET 快照用的容错上下文。
 *
 * W-17：「没指定组」（GROUP_REQUIRED）才允许退回默认组 00 —— 这时用户本来就没说要哪一组；
 * 但「指定了组却越权/不存在」（GROUP_FORBIDDEN / NOT_FOUND）**必须原样报错**。
 * 以前的写法两者一律退回 00：页面选 03 却显示 00 的世界书，这正是验收 33 明令禁止的形态
 * （把跨组错误吞成"空数据"，用户以为是"这个组还没有内容"）。
 */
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


/* ═══════════ 合并自 panel-legacy.mjs ═══════════ */
// 2.0 面板兼容层（交接文件 P0）：把 2.0 的 25 个动作名与载荷形状，翻译到 2.1 的 10 个动作上。
//
// 为什么需要这一层：面板 UI（`client.js`）是 2.0 面板的逐字副本，它 POST 的是
// `list_shortdocs` / `verify_store` / `export_docs` …，并且**按 2.0 的 payload 形状取值**
// （`result.inventory`、`result.docs.count`、`result.outputs.book`、`result.phase`）。
// 直接挂到 2.1 的 10 个动作上，面板每个按钮都会 400 —— 这正是本轮开工时的实况。
//
// 铁律不变：这一层**只做形状翻译**，不写 SQL、不开库、不碰 fs
// （唯一的 fs 是成品文件的 stat + 读 `成品/世界书*.json`，与 status 原有的
//  productState 同口径 —— 面板要显示「已生成 / 无」，这个判断只能看盘）。
//
// 动作三态表（保留 / 降级 / 不再提供）见
// `开发文档/03-迁移与对齐/对齐-2.0面板与2.1接口.md`，这里是它的落点。









/**
 * 2.1 明确**不再提供**的动作（用户 2026-11-25 把「扫描/确认」要回来了，所以这两条已移出本表）。
 *
 * 面板上对应按钮一律灰掉并显示这里的原因（见 client.js 的 RETIRED 表），
 * 用户点不到；即使被旧缓存或手写请求打到，也回一条带 `ACTION_RETIRED` 的回执，
 * 而不是一条"未知动作"的 400 —— 后者看起来像 bug，前者是设计。
 */
const RETIRED_ACTIONS = Object.freeze({
  estimate: '2.1 不做 token / 费用预估：峰谷时段与计费规则整体移除。',
  check_offpeak: '2.1 移除了峰谷时段与计费规则，没有地方可查。',
  prompt: '2.1 的生成指令由插件自带的 SKILL 与工具契约承担，不再往工作区存提示词。',
  defer: '2.1 没有「择期执行」状态机。',
  run: '面板唤不醒 agent（2.0 也只是给一段可复制的指令）：2.1 改为在会话里直接用 wb_* 工具。',
  store_import:
    '库由第一次写入自动建立；2.0 的旧库导入走 `scripts/migrate-2.1.0.mjs`（旁路库 + 影子校验 + 切换），不由面板执行。',
  clear_temp_docs: '`草稿/` 里是被拒收与截断抢救的原文 —— 删它等于删证据，2.1 不提供一键清空。',
  export_entry: '2.1 只导出整组（单条导出会绕开校准与台账）：用 wb_export。',
  export_ai_library: 'AI文库是 2.0 施工里的死码，2.1 不保留。',
})

/**
 * 投料流水线动作（**面板专属**，不进工具面）：`scan` / `confirm` / `task` / `pipeline`。
 *
 * 2.0 的同名动作在这里被接回来（用户 2026-11-25 的要求），所以它们**不在**退役表里：
 *   scan_sources → scan（扫描 大肥鱼仓库/ 生成清单）
 *   confirm      → confirm（勾选 → 来源清单 + 引用台账 + 分组映射）
 *   （2.0 的 task 生成任务书，现在由 `task` 按三种运行模式重做）
 */
const PIPELINE_ALIASES = Object.freeze({
  scan: 'scan',
  scan_sources: 'scan',
  confirm: 'confirm',
  task: 'task',
  pipeline: 'pipeline',
  /** 用户 2026-11-25：智能导入（拖文件 / 填链接 / 建语料组） */
  import: 'import',
  /** 面板基础设置（警告 / 工作日志 / 自动打开 / 时段窗口）；高级功能走 features.json */
  settings: 'settings',
  /** 区域2 的执行概览：进度（面板自己的 busy + agent 推断/上报的里程碑） */
  progress: 'progress',
  /** W-09：勾选状态落盘（面板每次勾选变更同步一次） */
  check: 'check',
})

/** 2.0 动作名 → 2.1 动作名（保留 / 降级 / 合并的 13 条）。 */
const LEGACY_TO_CORE = Object.freeze({
  status: 'status',
  check_workspace: 'status',
  prepare_workspace: 'status',
  store_init: 'status',
  merge_docs: 'export',
  export_docs: 'export',
  mindmap: 'export',
  verify_store: 'validate',
  set_settings: 'features',
  list_shortdocs: 'list',
  read_shortdoc: 'read',
  // reveal / open 是纯前端动作（复制路径 / open-in-app 路由），根本不该到这条通道；
  // 万一到了，按"未知动作"处理，提示里会列出可用动作。
})

/** 2.1 的原生动作名（面板不再使用，但测试与未来的客户端会）。 */
const NATIVE = new Set([
  'status',
  'locate',
  'list',
  'read',
  'write',
  'delete',
  'export',
  'validate',
  'features',
  'groups',
  'revisions',
  /** 2026-11-26：面板设置里的「版本迁移」 */
  'migrate',
  /** 2026-11-27：工具分类表（写 / 读 / 维护 / 生成） */
  'catalog',
])

function isRetired(name) {
  return Object.prototype.hasOwnProperty.call(RETIRED_ACTIONS, name)
}

function coreActionOf(name) {
  return LEGACY_TO_CORE[name] ?? (NATIVE.has(name) ? name : null)
}

/**
 * 把 2.0 的入参翻译成 2.1 动作认的入参。
 *
 * 只翻译**语义不同**的那几个；同名同义的参数（sid / name / category …）原样带过去。
 */
function translateBody(raw, body = {}) {
  const src = body && typeof body === 'object' ? body : {}
  switch (raw) {
    // 2.1：目录由 status 顺手建（幂等），不再分「检查 / 准备」两步
    case 'check_workspace':
    case 'prepare_workspace':
    case 'store_init':
      return { ...src, init: true }
    // 2.0 的两条导出链在 2.1 是同一个 exportWorldbook；merge_docs 的"预览"语义
    // 并进同一份 HTML（见对齐表 §二），所以两条都翻译成 book/html。
    // 2.0 的两条导出链在 2.1 是同一个 exportWorldbook，只是**形态不同**：
    // `merge_docs` 出的是可读的 JSON 快照（2.0 面板的整本视图读它），`export_docs` 出 HTML。
    // 这样面板的「刷新世界书」跑完这两步，两种产物都在盘上，谁也不依赖内存快照。
    case 'merge_docs':
      return { ...src, kind: 'book', format: 'json' }
    case 'export_docs':
      return { ...src, kind: 'book', format: src.format ?? 'html' }
    case 'mindmap':
      return { ...src, kind: 'mindmap', format: src.format ?? 'html' }
    // 2.0 的 verify_store 是"库与 txt 派生的是不是同一份东西"；2.1 的等价物是整组校验。
    case 'verify_store':
      return { ...src, scope: src.scope ?? 'chapter', strictness: src.strictness ?? 'normal' }
    // 面板整包转发 `{ settings: patch }`；2.1 只剩 features（10 个开关）。
    case 'set_settings':
      return { ...src, patch: src.settings ?? src.patch ?? {} }
    case 'list_shortdocs':
      return { ...src, mode: 'index', limit: Number(src.limit) > 0 ? Number(src.limit) : 1000 }
    case 'read_shortdoc': {
      // 面板传的是 fileName。兼容层里 `fileName` = sid（有库时）或条目名（没库时），
      // 用 sid 的形状（6 位 base36，含大写）区分两者 —— 条目名不会长成这样，不会误判。
      const key = src.sid ?? src.fileName ?? null
      const looksSid = typeof key === 'string' && /^[0-9A-Za-z]{6}$/.test(key)
      return {
        ...src,
        sid: looksSid ? key : null,
        name: looksSid ? src.name ?? null : key,
        detail: 'full',
        // 面板要**整篇原文**，2.1 默认 6000 字上限在这里没有意义
        maxChars: 1e9,
      }
    }
    default:
      return src
  }
}

/* ---------------------------- 成品 / 产品真相 ---------------------------- */

function fileState(file) {
  try {
    const stat = fs.statSync(file)
    return { exists: true, bytes: stat.size, at: new Date(stat.mtimeMs).toISOString() }
  } catch {
    return { exists: false }
  }
}

function readJsonIfExists(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

/** 当前**组**的成品落点（组 00 = 根，其它组 = `成品/<组目录>/`）。 */
function productFilesOf(context) {
  const dir = context.dirs.results
  return {
    bookHtml: path.join(dir, RESULTS_BOOK_HTML),
    bookJson: path.join(dir, RESULTS_BOOK_JSON),
    mindmapHtml: path.join(dir, RESULTS_MINDMAP_HTML),
    mindmapJson: path.join(dir, RESULTS_MINDMAP_JSON),
  }
}

/**
 * 2.0 的 `products` 载荷（面板的 GET 通道与「路径与维护 / 版本迁移 / 工作日志」都读它）。
 *
 * 拿不到的项一律 `null` —— 面板对每一项都有 `?.` 兜底，写 0 或空串反而会骗人。
 */
function productsOf(context) {
  const { paths, db, dirs } = context
  const files = productFilesOf(context)
  const book = fileState(files.bookHtml)
  const bookJson = fileState(files.bookJson)
  const mindmap = fileState(files.mindmapHtml)
  const counts = countsOf(context)
  let schemaVersion = null
  try {
    schemaVersion = db ? db.prepare('SELECT value FROM meta WHERE key=?').get('schema_version')?.value ?? null : null
  } catch {
    schemaVersion = null
  }
  return {
    cwd: paths.cwd,
    workbench: paths.workbench,
    storePath: paths.store,
    exportDir: paths.exportFiles,
    docsSnapshotDir: dirs.results,
    stateDir: paths.logs,
    workdir: dirs.docs,
    worldbook: { html: files.bookHtml, json: files.bookJson },
    mindmap: { html: files.mindmapHtml, json: files.mindmapJson, tree: null },
    docs: null, // 2.0 的短文档校验报告（scan_docs）；2.1 改成按需 wb_validate，不落这份文件
    snapshot: null,
    diffText: '',
    legacyLayout: null, // 2.1 是破坏性版本，不探测旧结构（D-4）
    library: { dir: paths.aiLibrary, done: false, entries: 0 },
    store: {
      ok: Boolean(db),
      nodeVersion: process.version,
      sqlite: { ok: Boolean(db), error: db ? null : '库打不开（不影响读 txt）' },
      store: {
        path: paths.store,
        exists: context.storeExists === true,
        schemaVersion,
        counts,
        error: db ? null : '打不开',
      },
    },
    counts,
    outputs: { book: book.exists, bookJson: bookJson.exists, mindmap: mindmap.exists },
  }
}

/**
 * 整本世界书（面板「世界书」视图要 `{title, sections[]}`）。
 *
 * 先读 `成品/世界书.json`；没有就**当场派生**一份（`buildForExport` 是导出的同一套
 * 确定性函数，不花 token）。派生失败（结构有错 / 一篇都没有）就回 null ——
 * 面板显示「还没有可查看的世界书」，而不是一块空白或一份假的。
 *
 * @returns {{ worldbook: object|null, source: 'file'|'derived'|null }}
 */
function worldbookOf(context) {
  const files = productFilesOf(context)
  const fromFile = readJsonIfExists(files.bookJson)
  if (fromFile) return { worldbook: fromFile, source: 'file' }
  try {
    const { built } = buildForExport(context, { title: context.config?.title ?? null })
    return built?.worldbook ? { worldbook: built.worldbook, source: 'derived' } : { worldbook: null, source: null }
  } catch {
    return { worldbook: null, source: null }
  }
}

/** 思维导图树（面板「思维导图」视图要 `{counts, categories[]}`）。同样先读盘再派生。 */
function mindmapTreeOf(context, worldbook = null) {
  const files = productFilesOf(context)
  const fromFile = readJsonIfExists(files.mindmapJson)
  if (fromFile) return fromFile
  const wb = worldbook ?? worldbookOf(context).worldbook
  if (!wb) return null
  try {
    return JSON.parse(renderMindmapJson(wb, { title: wb.title }))
  } catch {
    return null
  }
}

/**
 * 每个组的成品存在性（③ 产出区的「组切换」用）。
 *
 * 只 stat 三样东西：世界书.html / 思维导图.html / 知识图谱.html。
 * 组目录名来自 groups 表的 `dir`（默认组是 ''，落根 `成品/`）。
 */
function groupProductsOf(context) {
  const rows = groupOptionsSafe(context.db)
  const out = []
  for (const row of rows) {
    const dir = row.dir ? path.join(context.paths.results, row.dir) : context.paths.results
    out.push({
      gid: row.gid,
      name: row.name,
      dir: row.dir ?? '',
      book: fs.existsSync(path.join(dir, RESULTS_BOOK_HTML)),
      bookJson: fs.existsSync(path.join(dir, RESULTS_BOOK_JSON)),
      mindmap: fs.existsSync(path.join(dir, RESULTS_MINDMAP_HTML)),
      graph: fs.existsSync(path.join(dir, RESULTS_GRAPH_HTML)),
      resultsDir: dir,
    })
  }
  return out
}

function groupOptionsSafe(db) {
  try {
    if (!db) return []
    return db.prepare('SELECT gid, name, dir FROM groups WHERE archived_at IS NULL ORDER BY gid').all()
  } catch {
    return []
  }
}

function countsOf(context) {
  const { db } = context
  const empty = { entries: 0, children: 0, deleted: 0, revisions: 0, relations: 0 }
  if (!db) return empty
  try {
    const gid = context.groupId
    return {
      entries: db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL AND parent_sid IS NULL').get(gid).n,
      children: db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NULL AND parent_sid IS NOT NULL').get(gid).n,
      deleted: db.prepare('SELECT COUNT(*) AS n FROM entries WHERE group_id=? AND deleted_at IS NOT NULL').get(gid).n,
      revisions: db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE group_id=?').get(gid).n,
      relations: db.prepare('SELECT COUNT(*) AS n FROM relations WHERE group_id=?').get(gid).n,
    }
  } catch {
    return empty
  }
}

/* ------------------------------ 形状：status ------------------------------ */

/**
 * W-16：面板真实会出现的阶段名（2.1 没有状态机，不要再编 2.0 的 11 个名字）。
 *
 * `running` / `deferred` / `cost_ready` / `offpeak_decided` / `done` 这些在 2.1
 * **永远不会出现**，面板里对应的分支就是死分支 —— 这里只按盘上的真实文件判：
 *   清单.json 在 → inventory_ready；来源清单.json 在 → confirmed；任务书.md 在 → task_ready。
 */
const REAL_PHASES = Object.freeze(['workspace_ready', 'inventory_ready', 'confirmed', 'task_ready'])

/** 按盘上文件判当前阶段（只在真实取值里选，绝不回一个"永远不会出现"的名字）。 */
function phaseOf(context) {
  const logs = context?.paths?.logs ?? null
  const exists = (file) => Boolean(file) && fs.existsSync(file)
  if (exists(context?.paths?.task)) return 'task_ready'
  if (exists(logs ? path.join(logs, '来源清单.json') : null)) return 'confirmed'
  if (exists(logs ? path.join(logs, '清单.json') : null)) return 'inventory_ready'
  return 'workspace_ready'
}

function statusShape(data, context) {
  const counts = data.counts ?? countsOf(context)
  const products = productsOf(context)
  // 骨架只算一次（自查修正：先前一个表达式里调了两遍，白跑 9 次 existsSync）
  const layout = layoutReport(context)
  return {
    ok: true,
    phase: phaseOf(context),
    version: data.version ?? null,
    workspace: context.cwd,
    /**
     * 目录骨架的**真判据**（2026-11-26）：面板据此决定「检查工作区」要不要补建，
     * 也据此显示"还缺哪几项"。以前这里没有，面板只好相信一句"已就绪"。
     */
    ready: layout.ready,
    layout,
    group: data.group ?? null,
    groups: data.groups ?? [],
    counts,
    groupProducts: groupProductsOf(context),
    repo: context.paths.repo,
    studio: context.paths.studio,
    docsDir: context.dirs.docs,
    tempDocsDir: context.dirs.tempDocs,
    resultsDir: context.dirs.results,
    previewPath: null,
    resultsBookHtml: products.worldbook.html,
    resultsBookJson: products.worldbook.json,
    resultsMindmap: products.mindmap.html,
    docs: { count: counts.entries, errors: 0 },
    outputs: {
      book: products.outputs.book,
      preview: false,
      mindmap: products.outputs.mindmap,
    },
    features: data.features ?? {},
    featureOrder: [...FEATURE_ORDER],
    /**
     * ⚠️ 这里必须回**真实设置**，不能回 `{}`。
     *
     * 面板用 `mergeResult()` 合并回包：新值里带了 `settings` 这个键（哪怕是空对象），
     * 就会把上一次的整份设置覆盖掉。于是"点一下开关 → 保存成功 → 下一次 status 回来 → 又变回未勾选"，
     * 用户看到的就是**设置页点不动**。提示词同理（它存在 settings.prompt 里）。
     */
    settings: loadPanelSettings(context.paths).settings,
    promptLibrary: promptLibrary(),
    log: [],
    prompt: null,
  }
}

/* --------------------------- 形状：条目目录树 --------------------------- */

/**
 * 2.0 的 `list_shortdocs` 载荷。
 *
 * `tree` 必须由服务端算好（面板只负责画）：
 *   `categories[{categoryId,categoryName,count,sections[{sectionName,entries[{fileName,entryName}]}]}]`
 *
 * `fileName` 在兼容层里**就是 sid**：面板把它当成不透明字符串用（select 的 value、
 * React key、再交给 read_shortdoc），换成 sid 之后"读这一篇"不需要再按文件名猜路径。
 */
function docsTreeShape(data, context) {
  const rows = Array.isArray(data?.rows) ? data.rows : []
  const categories = new Map()
  for (const row of rows) {
    const id = row.category ?? 'other'
    if (!categories.has(id)) {
      categories.set(id, {
        categoryId: id,
        categoryName: categoryById(id)?.name ?? id,
        count: 0,
        sections: new Map(),
      })
    }
    const cat = categories.get(id)
    const sectionName = String(row.sectionPath ?? '').split('｜')[0] ?? ''
    if (!cat.sections.has(sectionName)) cat.sections.set(sectionName, { sectionName, entries: [] })
    cat.sections.get(sectionName).entries.push({
      fileName: row.sid ?? row.name,
      entryName: row.name,
      ok: true,
      rev: row.rev ?? 0,
    })
    cat.count += 1
  }
  return {
    ok: true,
    total: rows.length,
    exists: true,
    docsDir: context.dirs.docs,
    items: rows.map((row) => ({
      fileName: row.sid ?? row.name,
      entryName: row.name,
      category: row.category,
      sectionPath: row.sectionPath ?? '',
      rev: row.rev ?? 0,
    })),
    tree: {
      total: rows.length,
      categories: [...categories.values()].map((cat) => ({ ...cat, sections: [...cat.sections.values()] })),
    },
  }
}

/* ---------------------------- 形状：读一篇 ---------------------------- */

/**
 * 2.0 的 `read_shortdoc` 载荷：面板要的是**原文全文**（它自己按 `# ` 分块排版）。
 *
 * 2.1 的 `readEntry` 回的是带水印的 markdown（第一行是 `<!-- … -->`），
 * 这里去掉水印行再给面板 —— 水印是给 agent 看 `rev` 用的，面板读的是正文。
 */
function docShape(data, context) {
  const markdown = String(data?.markdown ?? '')
  const lines = markdown.split('\n')
  const hasWatermark = lines.length > 0 && lines[0].startsWith('<!--')
  const text = (hasWatermark ? lines.slice(1) : lines).join('\n')
  const prov = data?.provenance ?? {}
  const relFile = prov.file ?? ''
  const absFile = relFile ? path.resolve(context.cwd, String(relFile).split('/').join(path.sep)) : null
  const title = /^#\s+(.+)$/m.exec(text)?.[1] ?? null
  const mtime = Number(prov.mtime_ms)
  return {
    ok: true,
    fileName: data?.ref?.sid ?? null,
    entryName: title ?? data?.ref?.displayId ?? '',
    relPath: relFile,
    file: absFile,
    text,
    categoryName: data?.category?.name ?? '',
    sectionPath: [],
    lines: prov.lines?.[1] ? Number(prov.lines[1]) : text.split('\n').length,
    chars: text.length,
    mtime: Number.isFinite(mtime) ? new Date(mtime).toISOString() : null,
    rev: data?.rev ?? 0,
  }
}

/* --------------------------- 形状：导出 / 校验 --------------------------- */

function exportShape(data) {
  const file = data?.path ?? ''
  const bytes = data?.bytes
  const entries = data?.entries ?? null
  return {
    ok: true,
    path: file,
    bytes,
    entries,
    next:
      `已生成：${file}` +
      (Number.isFinite(bytes) ? `（${bytes} 字节）` : '') +
      (Number.isFinite(entries) ? `，条目 ${entries}` : ''),
  }
}

function validateShape(data) {
  const deterministic = data?.deterministic ?? {}
  const conflicts = Array.isArray(data?.conflicts) ? data.conflicts : []
  const ok = deterministic.ok !== false && conflicts.filter((c) => c.code !== 'SCAN_WARNING').length === 0
  const report = typeof data?.report === 'string' ? data.report : ''
  const firstErrors = conflicts
    .filter((c) => c.code !== 'SCAN_WARNING')
    .slice(0, 5)
    .map((c) => c.message ?? `${c.code}${c.name ? `：${c.name}` : ''}`)
  return {
    ok,
    text: report || (ok ? '✅ 校验通过。' : `✗ ${conflicts.length} 项问题，见上方报告。`),
    errors: firstErrors,
    deterministic,
    workOrder: data?.workOrder ?? [],
  }
}

/**
 * 2.0 的 `set_settings` 载荷（`{changed, rejected, settings}`）。
 *
 * 2.1 只剩 10 个功能开关；2.0 的 showSize / showTokens / aiLibrary / forceTwoPhase
 * 这些键会进 `rejected`，面板会照实说「这几项没生效」，而不是假装存上了。
 */
function featuresShape(data) {
  return {
    ok: true,
    changed: data?.changed ?? [],
    rejected: data?.rejected ?? [],
    features: data?.features ?? {},
    settings: {},
  }
}

/* -------------------------------- 出口 -------------------------------- */

/** 工作区目录骨架（2.0 的 check_workspace 就是按这张表判"齐不齐"）。 */
function layoutReport(context) {
  const paths = context?.paths ?? {}
  const dirs = context?.dirs ?? {}
  const wanted = [
    ['仓库', paths.repo],
    ['投递', paths.repoInbox],
    ['链接清单目录', paths.linksDir],
    ['工作室', paths.studio],
    ['工作区', paths.workbench],
    ['设定条目', dirs.docs],
    ['草稿', dirs.tempDocs],
    ['成品', dirs.results],
    ['工作日志', paths.logs],
  ].filter(([, dir]) => typeof dir === 'string' && dir)
  const missing = wanted.filter(([, dir]) => !fs.existsSync(dir)).map(([label, dir]) => ({ label, dir }))
  return { total: wanted.length, ready: missing.length === 0, missing, missingLabels: missing.map((item) => item.label) }
}

/** 按 2.0 动作名把 core 的返回值翻成面板读得懂的 `result`。 */
function shapeLegacyResult(raw, data, context) {
  switch (raw) {
    case 'status':
      return statusShape(data, context)
    case 'check_workspace':
    case 'prepare_workspace':
    case 'store_init': {
      const base = statusShape(data, context)
      /**
       * `ready` **不能写死 true**（2026-11-26 用户实测踩过）：面板会据此打印
       * 「工作区已归位（全部已就绪，无需新建）」，而这句话在失败/目录残缺时同样会出现，
       * 把真实状态盖住。现在按**盘上目录骨架**真判，并把缺哪几项一起回。
       */
      const layout = layoutReport(context)
      const created = data?.created ?? []
      return {
        ...base,
        ready: layout.ready,
        layout,
        created,
        migrated: [],
        phase: phaseOf(context),
        workspaceSource: base.workspaceSource ?? data?.workspaceSource ?? null,
      }
    }
    case 'list_shortdocs':
      return docsTreeShape(data, context)
    case 'read_shortdoc':
      return docShape(data, context)
    case 'export_docs':
    case 'merge_docs':
    case 'mindmap':
      return exportShape(data)
    case 'verify_store':
      return validateShape(data)
    case 'set_settings':
      return featuresShape(data)
    case 'groups':
      return { ok: true, ...(data ?? {}) }
    default:
      return { ok: true, ...(data ?? {}) }
  }
}

/**
 * 面板 GET 通道（`loadBook()`：`GET api/worldbook?sessionId=…&cwd=…`，**不带 action**）。
 *
 * 2.0 的形状是 `{ ok, route, count, builds, worldbook, products, version, selectedCwd }`，
 * 面板据此画「世界书」整本视图与「思维导图」视图。2.1 没有内存快照，
 * 直接读 `成品/世界书.json` / `成品/世界书思维导图.json`（都是脚本派生的，存在即权威）。
 */
function legacyGetPayload(context, config) {
  const products = productsOf(context)
  const { worldbook, source } = worldbookOf(context)
  products.mindmap.tree = mindmapTreeOf(context, worldbook)
  const counts = products.counts
  return {
    ok: true,
    route: 'api/worldbook',
    workspace: context.cwd,
    selectedCwd: context.cwd,
    version: versionOf(config),
    count: counts.entries,
    builds: [],
    worldbook,
    worldbookSource: source,
    products,
    counts,
    group: { gid: context.groupId, name: context.group?.name ?? '' },
    warnings: context.groupWarnings(),
  }
}

function versionOf(config) {
  if (config?.version) return config.version
  try {
    return JSON.parse(fs.readFileSync(path.join(config.packageDir, 'package.json'), 'utf8')).version
  } catch {
    return '?'
  }
}

/** 面板要显示的「可用动作」（错误提示里用）。 */
function actionCatalog() {
  return {
    native: [...NATIVE],
    legacy: Object.keys(LEGACY_TO_CORE),
    retired: Object.keys(RETIRED_ACTIONS),
  }
}


export { FEATURE_ORDER, LEGACY_TO_CORE, PANEL_ACTIONS, PIPELINE_ALIASES, READONLY, REAL_PHASES, RETIRED_ACTIONS, actionCatalog, coreActionOf, decodeSessionDirName, docShape, docsTreeShape, exportShape, fail, featuresShape, groupProductsOf, handlePanelRequest, isRetired, layoutPaths, legacyGetPayload, mindmapTreeOf, openStoreCached, phaseOf, productFilesOf, productsOf, relPath, relativeToWorkspace, shapeLegacyResult, statusShape, translateBody, validateShape, versionOf, worldbookOf }
