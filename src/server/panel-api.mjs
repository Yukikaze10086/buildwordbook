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
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { layoutPaths, ensureWorkspaceLayout, relativeToWorkspace } from '../workspace-layout.mjs'
import { openStoreCached } from '../store/open.mjs'
import { createContext } from '../core/context.mjs'
import { withSubject, listBindings, bindSession } from '../core/subject.mjs'
import { groupOptions, createGroup, archiveGroupWithEntries } from '../core/groups.mjs'
import { readEntry } from '../core/read.mjs'
import { searchEntries } from '../core/search.mjs'
import { commitEntry } from '../core/write.mjs'
import { deleteEntry } from '../core/remove.mjs'
import { exportWorldbook, exportMindmap, exportGraphHtml } from '../core/export.mjs'
import { validateWorldbook } from '../core/validate.mjs'
import { revisionHistory, revisionDetail } from '../core/evolution.mjs'
import { readFeatures, writeFeatures, FEATURE_ORDER } from '../core/features.mjs'
import { prepareForRead } from '../core/reconcile.mjs'
import { relPath } from '../core/context.mjs'
import { ok, fail, warn, toReceipt, wbError, CODES } from '../core/envelope.mjs'
import {
  RETIRED_ACTIONS,
  PIPELINE_ALIASES,
  isRetired,
  coreActionOf,
  translateBody,
  shapeLegacyResult,
  legacyGetPayload,
} from './panel-legacy.mjs'
import { scanSources, confirmSelection, buildTask, pipelineStatus, importSources, saveChecked, progressOf } from '../panel/pipeline.mjs'
import { loadPanelSettings, savePanelSettings } from '../panel/settings.mjs'
import { catalogByCategory, CATEGORIES, PANEL_TOOL, TOOL_CATALOG } from '../tool-catalog.mjs'
import { invokeTool } from '../tools/impl.mjs'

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
   * 候选目录的**强弱两档**（2026-11-27 实测后重定）：
   *
   *   · 真工作区：有 `大肥鱼仓库/` 目录 或 有已确认的 `来源清单.json`
   *     —— 这两个只有"用户真的在用它"才会有（面板建的壳永远没有仓库）；
   *   · 疑似工作区：有 设定条目/ 或 成品/ 里已经有东西，但没有仓库 —— 可能是壳。
   *
   * 为什么不"谁先命中就用谁"：实测中，项目根被一次误写"喂"出了一篇条目之后，
   * 根目录就同时满足"像个工作区"，于是它压过了旁边真正装着 15 份语料的
   * `世界书工作区/`。判据必须区分"看起来像"和"真在用"。
   */
  const isRealWorkspace = (dir) => {
    const root = validDir(dir)
    if (!root) return false
    const repo = path.join(root, config?.repoDir ?? '大肥鱼仓库')
    const manifest = path.join(root, config?.studioDir ?? '大肥鱼工作室', '工作区', '工作日志', '来源清单.json')
    return fs.existsSync(repo) || fs.existsSync(manifest)
  }

  const candidates = []
  const push = (cwd, source) => {
    if (!cwd) return
    const real = isRealWorkspace(cwd)
    if (!real && !looksLikeWorldbook(cwd, config)) return
    candidates.push({ cwd, source, real })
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

  /** 先按"真工作区"筛；同类里按来源优先级（会话 → 登记表 → 缓存 → 上次对齐）。 */
  const order = ['session', 'session-memo', 'client-cache', 'last-built']
  const realOnes = candidates.filter((item) => item.real).sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source))
  const shells = candidates.filter((item) => !item.real).sort((a, b) => order.indexOf(a.source) - order.indexOf(b.source))

  if (realOnes.length > 0) {
    const hit = realOnes[0]
    rememberWorkspace(config, hit.cwd)
    rememberSessionWorkspace(sessionId, hit.cwd)
    const out = { cwd: hit.cwd, source: hit.source, sessionId }
    if (hit.source !== 'session') {
      out.warning = `当前会话目录不像**在用**的世界书工作区（缺 ${config.repoDir ?? '大肥鱼仓库'}/ 或 来源清单），已改用「${hit.cwd}」（来源 ${hit.source}）。`
    }
    if (hit.source === 'last-built') {
      config?.log?.('warn', `[worldbook] 工作区解析：会话没给可用 cwd，沿用上次对齐的 ${hit.cwd}（${JSON.stringify(diagnosis)}）`)
    }
    return out
  }

  /**
   * ③ 没有一个"真工作区" → 在会话目录的下一层找（用户常见布局：工作区就在项目根下）。
   *    多个候选时按分数挑最像的，并把候选写进 warning —— 不静默、也不胡乱二选一。
   */
  const base = validDir(fromSession) ?? validDir(body?.cwd) ?? null
  if (base) {
    const children = fs
      .readdirSync(base, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(base, entry.name))
      .filter((dir) => looksLikeWorldbook(dir, config))
    diagnosis.candidates = uniqueDirs([...diagnosis.candidates, ...children])
    if (children.length > 0) {
      const rememberedDir = rememberedWorkspace(config)?.cwd ?? null
      const countFiles = (target) => {
        try {
          return fs
            .readdirSync(target, { recursive: true })
            .filter((name) => !String(name).endsWith('.db') && !String(name).includes('.db-')).length
        } catch {
          return 0
        }
      }
      const scored = children
        .map((dir) => {
          const studio = path.join(dir, config?.studioDir ?? '大肥鱼工作室')
          const txt = countFiles(path.join(studio, '工作区', '设定条目'))
          const corpus = countFiles(path.join(dir, config?.repoDir ?? '大肥鱼仓库'))
          const real = isRealWorkspace(dir) ? 1 : 0
          const manifest = (() => {
            try {
              return fs.existsSync(path.join(studio, '工作区', '工作日志', '来源清单.json')) ? 1 : 0
            } catch {
              return 0
            }
          })()
          const dbTime = (() => {
            try {
              return fs.statSync(path.join(studio, '工作区', '设定条目.db')).mtimeMs
            } catch {
              return 0
            }
          })()
          const score = real * 10000 + manifest * 1000 + Math.min(txt, 999) * 10 + Math.min(corpus, 999) * 2 + (rememberedDir === dir ? 5000 : 0)
          return { dir, score, dbTime, txt, corpus, real }
        })
        .sort((a, b) => b.score - a.score || b.dbTime - a.dbTime || a.dir.localeCompare(b.dir))
      const chosen = scored[0]
      rememberWorkspace(config, chosen.dir)
      rememberSessionWorkspace(sessionId, chosen.dir)
      const others = scored.slice(1)
      return {
        cwd: chosen.dir,
        source: 'child-of-session',
        sessionId,
        warning:
          `「${base}」本身不是世界书工作区，已按子目录「${path.basename(chosen.dir)}」对齐（条目 ${chosen.txt} 篇 / 语料 ${chosen.corpus} 份）` +
          (others.length
            ? `；另有 ${others.length} 个候选：${others.map((item) => path.basename(item.dir)).join('、')}（要换请把会话开在那个目录里，或在面板里点「检查工作区」）`
            : '') +
          '。',
      }
    }
  }

  /**
   * ④ 全都不像：**照用会话目录**（新工作区要能从这里被"检查工作区"建起来），
   *    但把话说明白 —— 不要让人以为设置生效了。
   */
  /**
   * ④ 连"疑似壳"都没有（会话目录自己既不是真工作区、也不像工作区）
   *    → 还剩下一条路：**照用会话目录**（新工作区必须能从这里被「检查工作区」建起来），
   *    但把话说明白，别让人以为设置生效了。
   */
  if (fromSession || body?.cwd) {
    const asShell = validDir(fromSession) ?? validDir(body?.cwd)
    if (asShell) {
      rememberWorkspace(config, asShell)
      rememberSessionWorkspace(sessionId, asShell)
      return {
        cwd: asShell,
        source: fromSession ? 'session' : 'client-cache',
        sessionId,
        warning: `「${asShell}」里还没有 ${config.repoDir ?? '大肥鱼仓库'}/ 或 设定条目/，面板按这个目录工作。如果世界书在别处，先在这里点「检查工作区」建骨架，或把会话开在那个目录里。`,
      }
    }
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
export function decodeSessionDirName(name) {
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

export async function handlePanelRequest({ method = 'GET', body = {}, request = null, config, sessions = null } = {}) {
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

export { layoutPaths, openStoreCached, READONLY, fail, relPath }
