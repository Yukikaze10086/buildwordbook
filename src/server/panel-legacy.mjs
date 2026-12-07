import fs from 'node:fs'
import path from 'node:path'
import { FEATURE_ORDER } from '../core/features.mjs'
import { RESULTS_BOOK_HTML, RESULTS_BOOK_JSON, RESULTS_EVOLUTION_MD, RESULTS_GRAPH_HTML, RESULTS_MINDMAP_HTML, RESULTS_MINDMAP_JSON } from '../workspace-layout.mjs'
import { groupDirsV2 } from '../workspace-layout-v2.mjs'
import { listGroupRowsV2 } from '../core/groups-v2.mjs'
import { buildForExport, exportWorldbook } from '../core/export.mjs'
import { categoryById } from '../shortdoc.mjs'
import { loadPanelSettings, promptLibrary } from '../panel-settings.mjs'
import { ok } from '../core/envelope.mjs'
import { readEntry } from '../core/read.mjs'
import { relPath } from '../core/context.mjs'
import { renderMindmapJson } from '../mindmap.mjs'
import * as dao from '../store/dao.mjs'

export const PIPELINE_ALIASES =  Object.freeze({
  scan: 'scan',
  scan_sources: 'scan',
  confirm: 'confirm',
  task: 'task',
  pipeline: 'pipeline',

  import: 'import',

  settings: 'settings',

  progress: 'progress',

  check: 'check',

  regroup: 'regroup',

  onboarding: 'onboarding',
})

export const PANEL_ACTIONS =  Object.freeze([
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

  'revisions',

  'migrate',

  'catalog',
])

const NATIVE = new Set(PANEL_ACTIONS)

export function coreActionOf(name) {
  return NATIVE.has(String(name ?? '')) ? String(name) : null
}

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

export function productFilesOf(context) {
  const dir = context.dirs.results
  return {
    bookHtml: path.join(dir, RESULTS_BOOK_HTML),
    bookJson: path.join(dir, RESULTS_BOOK_JSON),
    mindmapHtml: path.join(dir, RESULTS_MINDMAP_HTML),
    mindmapJson: path.join(dir, RESULTS_MINDMAP_JSON),
    graphHtml: path.join(dir, RESULTS_GRAPH_HTML),
    evolutionMd: path.join(dir, RESULTS_EVOLUTION_MD),
  }
}

export function productsOf(context) {
  const { paths, db, dirs } = context
  const files = productFilesOf(context)
  const book = fileState(files.bookHtml)
  const bookJson = fileState(files.bookJson)
  const mindmap = fileState(files.mindmapHtml)
  const counts = countsOf(context)
  let schemaVersion = null
  try {
    schemaVersion = db ? dao.getMeta(db, 'schema_version') : null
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
    docs: null,
    snapshot: null,
    diffText: '',
    legacyLayout: null,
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

export function worldbookOf(context, { prepareLevel = 'write' } = {}) {
  const files = productFilesOf(context)
  const fromFile = readJsonIfExists(files.bookJson)
  if (fromFile) return { worldbook: fromFile, source: 'file' }
  try {
    const { built } = buildForExport(context, { title: context.config?.title ?? null, prepareLevel })
    return built?.worldbook ? { worldbook: built.worldbook, source: 'derived' } : { worldbook: null, source: null }
  } catch {
    return { worldbook: null, source: null }
  }
}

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

export function groupProductsOf(context) {
  if (context.layout === 'v2') {
    return listGroupRowsV2(context, { includeArchived: false }).map((row) => {
      const dir = groupDirsV2({ repo: context.paths.repo, studio: context.paths.studio }, row).results
      return {
        gid: row.gid,
        name: row.name,
        dir: row.dir ?? '',
        book: fs.existsSync(path.join(dir, RESULTS_BOOK_HTML)),
        bookJson: fs.existsSync(path.join(dir, RESULTS_BOOK_JSON)),
        mindmap: fs.existsSync(path.join(dir, RESULTS_MINDMAP_HTML)),
        graph: fs.existsSync(path.join(dir, RESULTS_GRAPH_HTML)),
        resultsDir: dir,
      }
    })
  }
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

    return dao.listGroups(db, { includeArchived: false }).map((row) => ({ gid: row.gid, name: row.name, dir: row.dir }))
  } catch {
    return []
  }
}

function countsOf(context) {
  const { db } = context
  const empty = { entries: 0, children: 0, deleted: 0, revisions: 0, relations: 0 }
  if (!db) return empty
  try {
    const counts = dao.groupCounts(db, context.groupId)

    return {
      entries: counts.topEntries,
      children: counts.children,
      deleted: counts.deleted,
      revisions: counts.revisions,
      relations: counts.relations,
    }
  } catch {
    return empty
  }
}

export const REAL_PHASES =  Object.freeze(['workspace_ready', 'inventory_ready', 'confirmed', 'task_ready'])

export function phaseOf(context) {
  const logs = context?.paths?.logs ?? null
  const exists = (file) => Boolean(file) && fs.existsSync(file)
  /**
   * 任务书现在按组落盘（`任务书-<gid>-<组>.md`，2026-12-05），
   * 所以判相不能只看 `任务书.md` 这一个文件名 —— 否则生成过任务书也一直停在 confirmed。
   */
  const hasTaskbook = () => {
    const base = context?.paths?.task ? path.dirname(context.paths.task) : null
    if (!base) return false
    try {
      return fs.readdirSync(base).some((name) => /^任务书.*\.md$/i.test(name))
    } catch {
      return false
    }
  }
  if (exists(context?.paths?.task) || hasTaskbook()) return 'task_ready'
  if (exists(logs ? path.join(logs, '来源清单.json') : null)) return 'confirmed'
  if (exists(logs ? path.join(logs, '清单.json') : null)) return 'inventory_ready'
  return 'workspace_ready'
}

export function statusShape(data, context) {
  const counts = data.counts ?? countsOf(context)
  const products = productsOf(context)

  const layout = layoutReport(context)
  return {
    ok: true,
    phase: phaseOf(context),
    version: data.version ?? null,
    workspace: context.cwd,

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

    settings: loadPanelSettings(context.paths).settings,
    promptLibrary: promptLibrary(),
    log: [],
    prompt: null,
  }
}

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

export function featuresShape(data) {
  return {
    ok: true,
    changed: data?.changed ?? [],
    rejected: data?.rejected ?? [],
    features: data?.features ?? {},
    settings: {},
  }
}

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
    ['工作区', paths.logs],
  ].filter(([, dir]) => typeof dir === 'string' && dir)
  const missing = wanted.filter(([, dir]) => !fs.existsSync(dir)).map(([label, dir]) => ({ label, dir }))
  return { total: wanted.length, ready: missing.length === 0, missing, missingLabels: missing.map((item) => item.label) }
}

export function shapeAction(action, data, context, body = {}, raw = '') {
  switch (action) {
    case 'status': {
      const base = statusShape(data, context)
      if (!body?.init) return base

      const layout = layoutReport(context)
      return {
        ...base,
        ready: layout.ready,
        layout,
        created: data?.created ?? [],
        phase: phaseOf(context),
      }
    }
    case 'list':
      return docsTreeShape(data, context)
    case 'read':

      return body?.fileName || raw === 'read_shortdoc' ? docShape(data, context) : { ok: true, ...(data ?? {}) }
    case 'validate':
      return validateShape(data)
    case 'features':
      return featuresShape(data)
    case 'export':
      return exportShape(data)
    case 'groups':
      return { ok: true, ...(data ?? {}) }
    default:
      return { ok: true, ...(data ?? {}) }
  }
}

export function legacyGetPayload(context, config) {
  const products = productsOf(context)
  const { worldbook, source } = worldbookOf(context, { prepareLevel: 'read' })
  products.mindmap.tree = mindmapTreeOf(context, worldbook)
  const counts = products.counts

  const layout = layoutReport(context)
  return {
    ok: true,
    route: 'api/worldbook',
    workspace: context.cwd,
    selectedCwd: context.cwd,
    version: versionOf(config),
    phase: phaseOf(context),
    ready: layout.ready,
    layout,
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

export function actionCatalog() {
  return {
    native: [...NATIVE],
  }
}
