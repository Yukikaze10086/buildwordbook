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
import fs from 'node:fs'
import path from 'node:path'
import {
  RESULTS_BOOK_HTML,
  RESULTS_BOOK_JSON,
  RESULTS_MINDMAP_HTML,
  RESULTS_MINDMAP_JSON,
  RESULTS_GRAPH_HTML,
  relativeToWorkspace,
} from '../workspace-layout.mjs'
import { categoryById } from '../categories.mjs'
import { FEATURE_ORDER } from '../core/features.mjs'
import { loadPanelSettings } from '../panel/settings.mjs'
import { promptLibrary } from '../panel/prompt.mjs'
import { buildForExport } from '../core/export.mjs'
import { renderMindmapJson } from '../mindmap.mjs'

/**
 * 2.1 明确**不再提供**的动作（用户 2026-11-25 把「扫描/确认」要回来了，所以这两条已移出本表）。
 *
 * 面板上对应按钮一律灰掉并显示这里的原因（见 client.js 的 RETIRED 表），
 * 用户点不到；即使被旧缓存或手写请求打到，也回一条带 `ACTION_RETIRED` 的回执，
 * 而不是一条"未知动作"的 400 —— 后者看起来像 bug，前者是设计。
 */
export const RETIRED_ACTIONS = Object.freeze({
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
export const PIPELINE_ALIASES = Object.freeze({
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
export const LEGACY_TO_CORE = Object.freeze({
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

export function isRetired(name) {
  return Object.prototype.hasOwnProperty.call(RETIRED_ACTIONS, name)
}

export function coreActionOf(name) {
  return LEGACY_TO_CORE[name] ?? (NATIVE.has(name) ? name : null)
}

/**
 * 把 2.0 的入参翻译成 2.1 动作认的入参。
 *
 * 只翻译**语义不同**的那几个；同名同义的参数（sid / name / category …）原样带过去。
 */
export function translateBody(raw, body = {}) {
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
export function productFilesOf(context) {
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
export function productsOf(context) {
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
export function worldbookOf(context) {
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
export function mindmapTreeOf(context, worldbook = null) {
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
export function groupProductsOf(context) {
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
export const REAL_PHASES = Object.freeze(['workspace_ready', 'inventory_ready', 'confirmed', 'task_ready'])

/** 按盘上文件判当前阶段（只在真实取值里选，绝不回一个"永远不会出现"的名字）。 */
export function phaseOf(context) {
  const logs = context?.paths?.logs ?? null
  const exists = (file) => Boolean(file) && fs.existsSync(file)
  if (exists(context?.paths?.task)) return 'task_ready'
  if (exists(logs ? path.join(logs, '来源清单.json') : null)) return 'confirmed'
  if (exists(logs ? path.join(logs, '清单.json') : null)) return 'inventory_ready'
  return 'workspace_ready'
}

export function statusShape(data, context) {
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
export function docsTreeShape(data, context) {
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
export function docShape(data, context) {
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

export function exportShape(data) {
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

export function validateShape(data) {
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
export function featuresShape(data) {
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
export function shapeLegacyResult(raw, data, context) {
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
export function legacyGetPayload(context, config) {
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

export function versionOf(config) {
  if (config?.version) return config.version
  try {
    return JSON.parse(fs.readFileSync(path.join(config.packageDir, 'package.json'), 'utf8')).version
  } catch {
    return '?'
  }
}

/** 面板要显示的「可用动作」（错误提示里用）。 */
export function actionCatalog() {
  return {
    native: [...NATIVE],
    legacy: Object.keys(LEGACY_TO_CORE),
    retired: Object.keys(RETIRED_ACTIONS),
  }
}

export { FEATURE_ORDER, relativeToWorkspace }
