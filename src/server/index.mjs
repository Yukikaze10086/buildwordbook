// index.mjs —— 由以下模块合并而成（2026-11-27 结构收敛）：
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-server-index


import { RESULTS_BOOK_HTML, RESULTS_BOOK_JSON, RESULTS_EVOLUTION_MD, RESULTS_GRAPH_HTML, RESULTS_MINDMAP_HTML, RESULTS_MINDMAP_JSON, ensureWorkspaceLayout, layoutPaths, relativeToWorkspace } from '../workspace-layout.mjs'
import { openStoreCached } from '../store/open.mjs'
import * as dao from '../store/dao.mjs'
import { createContext, relPath } from '../core/context.mjs'
import { bindSession, listBindings, withSubject } from '../core/subject.mjs'
// 建组/归档不再直接调 core（2026-11-27：面板与工具同一套，走 invokeTool + wb_groups）
import { groupOptions } from '../core/groups.mjs'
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
import { categoryById } from '../categories.mjs'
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

/** 已经登记过的工作区目录（配置 / 本会话 / 上次对齐）。 */
function knownWorkspaceDirs(config) {
  const out = new Set()
  for (const dir of config?.knownWorkspaces ?? []) if (dir) out.add(dir)
  const remembered = rememberedWorkspace(config)?.cwd
  if (remembered) out.add(remembered)
  for (const dir of SESSION_WORKSPACES.values()) out.add(dir)
  return out
}

/**
 * 显式 cwd 的信任判据。
 *
 * `cwdExplicit` 是**改写入落点**，不能凭一个绝对路径就把插件当"到处建目录 + 建库"的工具用。
 * 判据两条，满足其一即可：① 登记过；② 它已经长成工作区的样子。
 */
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

/**
 * 相邻工作区候选（回执里的 `viewCandidates`，只做参考）。
 * 面板只显示当前对齐的工作区；这里只是把同级目录里像工作区的列出来，不参与解析。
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

  if (body?.cwdExplicit === true || body?.cwdExplicit === '1' || body?.cwdExplicit === 'true') {
    const explicit = validDir(body?.cwd)
    if (explicit) {
      // 写入落点必须可信：任意绝对路径都能被当成工作区去建目录、建库（2026-11-27 收口）
      if (!isTrustedWorkspace(explicit, config)) {
        const hint = '先在面板「定位」里挑一个已有工作区；或让这个目录先有 大肥鱼仓库/ 或 大肥鱼工作室/ 再选它。面板只认当前对齐的工作区。'
        throw wbError(CODES.WORKSPACE_UNRESOLVED, `不认识的目录：${explicit}`, {
          hint,
          data: { cwd: explicit, known: [...knownWorkspaceDirs(config)].slice(0, 20), looksLikeWorkspace: false, hint },
        })
      }
      rememberWorkspace(config, explicit, sessionId)
      rememberSessionWorkspace(sessionId, explicit)
      // P0-5：显式落点被接受时留一条证据（面板"定位"到底把写路径带到哪）
      recordDiagnostic(config, { kind: 'workspace', source: 'explicit', workspace: explicit, sessionId })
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
 *
 * 2026-12-02 第三次修正（P5）：memo 从"单值"改成"按会话"，并加 30 秒节流。
 * 现场：一次抓取里这个文件出现 **1718 行 ≈ 573 次写**，而同期面板请求只有 798 条 ——
 * 因为 diagnostics 里两个工作区（不同 session）交替出现，单值 memo 每请求都失效。
 * 只按会话分还不够（文件仍是单份，A/B 交替照样每次写），所以再加节流。
 */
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

/**
 * 产物状态（面板 status 的「输出区」）。
 *
 * 收 `context` 而不是 `paths`（2026-11-27 修）：成品落点**跟组走**（默认组在 `成品/`，
 * 其它组在 `成品/<组目录>/`，见 export.mjs 的 assertOutDir + groupDirs）。以前这里只看
 * 根 `成品/`，于是非默认组导出成功后 status 仍回"还没出"，用户以为白导了一次。
 */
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

/**
 * 原生访问诊断（2026-12-02，E1）：只在「有会话日志 + 命中数超阈值 + 距上次记录 ≥5 分钟」时落一条。
 * 心跳 `progress` 不记、`status` 也不每 3 秒记 —— 这是 2026-11-26 那次写放大的经验。
 */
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
      /**
       * 数字口径必须与 `wb_status` 一致（2026-11-27 修）。
       *
       * 同一个键名 `entries` 在两个出口给出两个数是真会吵架的 bug：面板说"3 篇"、
       * 工具说"7 篇"，用户没法判断哪个是真的。现在 `entries` **含子条目**
       * （与 `core/status.mjs` 的 `dao.countEntries` 同口径），旧的"只数顶层"
       * 另存 `topEntries` —— 字段只增不减，面板原有读取点不会炸。
       */
      // 唯一口径在 dao.groupCounts（与 wb_status 同源；以前两处各写一份裸 SQL，数字会打架）
      const counts = db ? dao.groupCounts(db, group.gid) : { entries: 0, topEntries: 0, deleted: 0, revisions: 0, relations: 0 }
      /**
       * 原生访问统计（2026-12-02，E1）：面板每次 status 顺手看一眼"agent 有没有用原生
       * read/pwsh 碰受管目录"。日志解析有缓存（同 mtime 不重复解压），诊断**每 5 分钟最多记一条**
       * —— 否则 3 秒一次的心跳会把 panel-diagnostics.jsonl 刷满。
       */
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
        groups: db ? groupOptions(db) : [],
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

    case 'read': {
      /**
       * 面板读条目传的是 **fileName**（2026-11-30 从 translateBody 搬进来）：
       * sid 形状（6 位 base36）当 sid，其余当条目名；面板要整篇原文，默认不截断。
       */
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
        // runAction 的签名是 (context, action, body, config)：这里没有 `cwd` 变量，
        // 工作区只能从 context.paths 拿（2.1.0 曾写成裸 cwd，导致一键迁移 100% ReferenceError）。
        code = migrate(['--workspace', context.paths.cwd, ...(body.dryRun ? ['--dry-run'] : [])], { log: (line) => lines.push(String(line)) })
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

    /**
     * 组（2026-11-27：面板与工具**同一套 core**）。
     *
     * 只有 `bind` 留在面板层 —— "这个会话绑哪个组"是面板通道的会话状态，不是 `wb_groups`
     * 的能力（工具侧明确不改绑定）。其余 list / create / archive 一律转 `wb_groups`：
     * 面板自己再造一份 `createGroup` / `archiveGroupWithEntries` 的后果是"面板建的组
     * 没有目录骨架、archive 不带 reason 也能删"，与工具口径越走越远。
     *
     * 回执字段只增不减：老的 `groups`（未归档）/ `created` / `archived` / `archivedGroups`
     * 全部保留，工具多给的 `total` / `current` / `note` 原样透传。
     */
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
      /**
       * 建组（2026-12-02）：`create` 既可以是组名，也可以是 `true`。
       * `true` = 「留空自动命名」——名字由 core/groups.mjs#nextGroupName 递推（第 1 组 / 第 2 组…），
       * 面板不再自己拼一个默认名（那样 express 与工具两条路会各写一份命名规则）。
       */
      if (body.create === true || (typeof body.create === 'string' && body.create.trim())) {
        // 走工具：它会顺手建目录骨架（ensureGroupDirsFor），面板自写版不会。
        const name = typeof body.create === 'string' ? body.create.trim() : ''
        const created = await invokeTool(context, PANEL_TOOL.groups, { action: 'create', name, dir: body.dir ?? null })
        return { created: created.created, groups: groupOptions(context.db), note: created.note }
      }
      // W-18：删组入口（条目软删、目录保留、可恢复）。
      // 默认组 00 不能归档 / 组必须存在 / archive 必须带 reason —— 三条都交给 wb_groups，
      // 一处规则，面板不再抄第二份。
      if (body.archive) {
        const archived = await invokeTool(context, PANEL_TOOL.groups, {
          action: 'archive',
          gid: String(body.archive),
          // 2.0 面板的删除入口不带 reason；这里给一句人话兜底（台账里能看出是谁删的），
          // 同时允许新面板显式传更具体的理由。
          reason: String(body.reason ?? '').trim() || '面板「删除组」：用户在面板确认归档',
        })
        return {
          archived: archived.archived,
          groups: groupOptions(context.db),
          archivedGroups: groupOptions(context.db, { includeArchived: true }),
          note: archived.note,
        }
      }
      const listed = await invokeTool(context, PANEL_TOOL.groups, { action: 'list' })
      return {
        ...listed,
        // `groups` 保持"未归档"的老语义（面板的组下拉按它列）；含归档的全集放在 `allGroups`。
        groups: groupOptions(context.db),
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

/**
 * 路由入口：GET 只读（status/locate/list/read/features/groups/validate），POST 写与导出。
 * 返回 { status, body }，由 index.js 包成宿主认识的响应。
 *
 * 载荷形状（关键，别改）：
 *   · `data`   —— 2.1 的原生形状（测试与未来的客户端用）；
 *   · `result` —— **2.0 面板的形状**（由本文件下半部的兼容层现翻）。面板的 `pickPayload()`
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
                  : pipelineAction === 'regroup'
                    ? regroupSources(pipeContext, body)
                    : pipelineAction === 'onboarding'
                      ? saveOnboarding(pipeContext, body)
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
    const wantsLayout = body?.init === true
    const layoutPathsOfCwd = layoutPaths({ cwd, repoDir: config.repoDir, studioDir: config.studioDir })
    const needsLayout =
      wantsLayout ||
      (action === 'status' && (!fs.existsSync(layoutPathsOfCwd.studio) || !fs.existsSync(layoutPathsOfCwd.workbench)))
    /**
     * 只读请求（GET）**不改盘**：不建目录、不写索引、上下文标成 ro。
     * 2026-11-27 修：以前 GET 也会 `ensureWorkspaceLayout` 建 14 个目录、
     * 并以 rw 打开后再 `prepareForRead` 做写级对账 —— "只读"名不副实。
     * 真要补骨架，走 `check_workspace` / `prepare_workspace`（POST）或面板的「检查工作区」。
     */
    if (needsLayout && !readonly && body.init !== false) {
      // 默认组该建的目录一次性建好（组子目录仍然惰性）
      initCreated = ensureWorkspaceLayout({ cwd }).created ?? []
    }
    const context = buildContext({ cwd, body, request, config, mode: readonly ? 'ro' : 'rw' })
    if (readonly) prepareForRead(context, { level: 'read' })
    const translatedBody = body
    const data = await runAction(context, action, translatedBody, config)
    // `check_workspace` 在 2.0 里要回「新建了哪几项」；2.1 的建目录发生在上面那次
    // ensureWorkspaceLayout（幂等），把它的清单带回去，面板才能说清"刚建了什么"。
    if (initCreated.length) data.created = initCreated.map((file) => relativeToWorkspace(context.paths, file))
    const result = shapeAction(action, data, context, translatedBody)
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

export { FEATURE_ORDER, PANEL_ACTIONS, PIPELINE_ALIASES, READONLY, REAL_PHASES, actionCatalog, coreActionOf, decodeSessionDirName, docShape, docsTreeShape, exportShape, fail, featuresShape, groupProductsOf, handlePanelRequest, layoutPaths, legacyGetPayload, mindmapTreeOf, openStoreCached, phaseOf, productFilesOf, productsOf, relPath, relativeToWorkspace, statusShape, validateShape, versionOf, worldbookOf }






