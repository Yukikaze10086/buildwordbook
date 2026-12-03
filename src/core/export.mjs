// 导出（施工 §9.9）。四条铁律：
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-export

import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { scanShortdocs } from '../shortdoc.mjs'
import { buildWorldbookFromDocs, buildMentionIndex, loadAliases } from '../docs-to-worldbook.mjs'
import { renderWorldbookHtml } from '../render/html.mjs'
import { renderMindmapHtml, renderMindmapMarkdown, renderMindmapJson } from '../mindmap.mjs'
import { validateEntriesDocument } from '../entries.mjs'
import { renderGraphHtml } from './graph.mjs'
import * as dao from '../store/dao.mjs'
import { RESULTS_BOOK_HTML, RESULTS_BOOK_JSON, RESULTS_MINDMAP_HTML, RESULTS_MINDMAP_MD, RESULTS_MINDMAP_JSON, RESULTS_GRAPH_HTML, RESULTS_EVOLUTION_MD, STORE_FILE_NAME, RESULTS_DIR_NAME, LEGACY_RESULTS_DIR_NAME } from '../workspace-layout.mjs'
import { wbError, CODES, warn } from './envelope.mjs'
import { relPath } from './context.mjs'
import { prepareForRead } from './reconcile.mjs'
import { roleResolverFor } from './sources.mjs'

const FORMATS = new Set(['html', 'json', 'markdown'])

/**
 * outDir 的规范化与约束（禁止事项 16）。
 * 分组时：`成品/` 会被补成 `成品/<组目录>/`，所以"按组导出"不需要调用方记住子目录；
 * 已经指到 `成品/<组目录>/` 的不重复补。
 */
export function assertOutDir(context, outDir) {
  if (!outDir || !String(outDir).trim()) {
    throw wbError(CODES.INVALID_CONTENT, '导出必须显式给 outDir（不会默认创建 out/）。', {
      hint: `给一个目录，例如「${relPath(context, context.dirs.results)}」；解析后必须落在 ${RESULTS_DIR_NAME}/ 之内。`,
    })
  }
  const results = path.resolve(context.paths.results)
  let abs = path.isAbsolute(outDir) ? path.resolve(outDir) : path.resolve(context.cwd, outDir)
  /**
   * 旧写法兼容（2026-12-02 目录改名）：`成品` → `成品库`。
   * 任务书、脚本、agent 的习惯里都还写着 `大肥鱼工作室/成品`，不能因为改名就整片失效。
   */
  if (abs !== results && !abs.startsWith(results + path.sep)) {
    const legacy = path.resolve(context.paths.studio, LEGACY_RESULTS_DIR_NAME)
    if (abs === legacy || abs.startsWith(legacy + path.sep)) abs = results + abs.slice(legacy.length)
  }
  if (abs !== results && !abs.startsWith(results + path.sep)) {
    throw wbError(CODES.INVALID_NAME, `outDir 必须落在 ${RESULTS_DIR_NAME}/ 之内：${outDir}`, {
      hint: `成品目录是 ${relPath(context, context.paths.results)}；不要在它外面生成文件。`,
      data: { results: relPath(context, context.paths.results), given: outDir },
    })
  }
  if (context.group?.dir) {
    const groupRoot = path.join(results, context.group.dir)
    if (abs === results) abs = groupRoot
  }
  return abs
}

function atomicWriteFile(fileAbs, content) {
  fs.mkdirSync(path.dirname(fileAbs), { recursive: true })
  const tmp = `${fileAbs}.tmp-${process.pid}`
  fs.writeFileSync(tmp, content, 'utf8')
  fs.renameSync(tmp, fileAbs)
  return fileAbs
}

/**
 * 把**本组**的索引库单独落一份到产出目录（2026-11-25 用户的设计裁决）。
 *
 * 为什么要它：运行期是一条工作区一个库（`entries.group_id` 区分），
 * 但"同一个工作区里两个组各有一个同名设定"在**产出物**层面是真会撞车的 ——
 * 交出去的那份库必须只含本组，否则外部按名字取设定会拿到另一组的内容。
 *
 * 做法刻意保守：
 *   ① 先对活动库 `wal_checkpoint(TRUNCATE)`（否则 -wal 里的最后一批事务不在主文件里）；
 *   ② 复制到临时文件，在**副本**上删掉其它组的行（绝不动活动库）；
 *   ③ `VACUUM` + `integrity_check`，过了才 rename 到位。
 * @returns {{path:string, file:string, bytes:number, entries:number, group:string}|null}
 */
export function exportGroupStore(context, dirAbs) {
  const gid = context.groupId ?? '00'
  const srcFile = context.paths?.store
  if (!srcFile || !fs.existsSync(srcFile)) return null
  const target = path.join(dirAbs, '_store', STORE_FILE_NAME)
  const tmp = `${target}.tmp-${process.pid}`
  try {
    // target 现在在 _store/ 子目录里 -> 建的是它自己的父目录（不是成品根）
    fs.mkdirSync(path.dirname(target), { recursive: true })
    if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    /**
     * I9（2026-12-03）：快照必须与主库**同一时刻**。
     *
     * 旧实现是 `wal_checkpoint(TRUNCATE)` + `copyFileSync`：checkpoint 一旦失败（库被别的连接占着、
     * 或非 WAL），就会**静默退化成裸拷主文件** —— WAL 里刚提交的几笔不在副本里，而 `integrity_check`
     * 照样是 `ok`，于是一份"看着正常、其实少最后几次写"的库被交出去。
     *
     * `VACUUM INTO` 由 SQLite 在**一个读事务里**写出一致快照（含 WAL），失败才退回复制。
     */
    let snapshot = false
    if (context.db && typeof context.db.exec === 'function') {
      try {
        const sqlPath = tmp.replace(/\\/g, '/').replace(/'/g, "''")
        context.db.exec(`VACUUM INTO '${sqlPath}'`)
        snapshot = fs.existsSync(tmp)
      } catch {
        snapshot = false
      }
    }
    if (!snapshot) {
      // 退路：先 checkpoint（失败也认），再拷贝。至少不让"没做成快照"变成静默成功。
      try {
        context.db?.exec?.('PRAGMA wal_checkpoint(TRUNCATE)')
      } catch {
        /* 非 WAL / 拿不到锁：只能裸拷，回执里会有 warning（见下） */
      }
      fs.copyFileSync(srcFile, tmp)
    }
    const db = new DatabaseSync(tmp)
    try {
      // 裁剪 + 自检 + 计数都收在 dao.purgeOtherGroups（2026-12-01）：这里原来有 8 条裸 SQL，
      // 其中「先删 entries 再删 groups」的 FK 顺序是隐性契约，藏在导出的 try 里没人看得见。
      const integrity = dao.purgeOtherGroups(db, { groupId: gid })
      const verdict = String(Object.values(integrity ?? {})[0] ?? 'unknown')
      if (verdict !== 'ok') throw new Error(`integrity_check=${verdict}`)
      const entries = dao.countLiveEntries(db)
      db.close()
      fs.renameSync(tmp, target)
      return {
        path: relPath(context, target),
        file: STORE_FILE_NAME,
        bytes: fs.statSync(target).size,
        entries,
        group: gid,
        ...(snapshot ? {} : { warning: 'SNAPSHOT_COPY_FALLBACK：VACUUM INTO 不可用，副本可能缺少 -wal 里的最后几次提交' }),
      }
    } catch (error) {
      try {
        db.close()
      } catch {
        /* ignore */
      }
      throw error
    }
  } catch (error) {
    try {
      if (fs.existsSync(tmp)) fs.rmSync(tmp, { force: true })
    } catch {
      /* ignore */
    }
    return { error: String(error?.message ?? error) }
  }
}

/** 构建一次世界书对象；校验不过就抛（此时一个字节都没写）。 */
export function buildForExport(context, { title = null, exclude = [], prepareLevel = 'write' } = {}) {
  // 面板 GET 快照传 'read'：只报漂移、不动库（2026-12-03，C2）
  prepareForRead(context, { level: prepareLevel })
  const scan = scanShortdocs({ docsDir: context.dirs.docs, resolver: roleResolverFor(context) })
  if (scan.errors.length > 0) {
    throw wbError(CODES.INVALID_CONTENT, `条目文档有 ${scan.errors.length} 处结构/引用错误，先修再导出。`, {
      hint: '用 wb_validate 看完整清单；**已有成品没有被改动**。',
      data: { errors: scan.errors.slice(0, 20), counts: scan.counts },
    })
  }
  if (scan.counts.files === 0) {
    throw wbError(CODES.NOT_FOUND, '这个组里还没有条目文档，没有可导出的内容。', {
      hint: `先让 agent 往 ${relPath(context, context.dirs.docs)} 写条目（wb_write）。`,
    })
  }
  const aliases = loadAliases(context.paths.studio).aliases
  const mentionIndex = buildMentionIndex(scan.docs)
  const built = buildWorldbookFromDocs({ docs: scan.docs, scan }, { title: title ?? context.config.title ?? '世界观设定书', aliases, mentionIndex })
  const validation = validateEntriesDocument(built.worldbook)

  // exclude：按条目名或分类 id 过滤掉
  const excluded = new Set(exclude ?? [])
  if (excluded.size > 0) {
    for (const section of built.worldbook.sections ?? []) {
      section.entries = (section.entries ?? []).filter((entry) => !excluded.has(entry.title) && !excluded.has(entry.key) && !excluded.has(section.category))
    }
    built.worldbook.sections = (built.worldbook.sections ?? []).filter((section) => (section.entries ?? []).length > 0)
  }
  return { scan, built, validation, title: built.worldbook.title }
}

export function exportWorldbook(context, { format = 'html', outDir = null, exclude = [], title = null } = {}) {
  if (!FORMATS.has(format)) {
    throw wbError(CODES.INVALID_CONTENT, `format 只能是 html / json / markdown，收到：${format}`)
  }
  const dirAbs = assertOutDir(context, outDir)
  const { built, validation, scan } = buildForExport(context, { title, exclude })

  const fileName = format === 'html' ? RESULTS_BOOK_HTML : format === 'json' ? RESULTS_BOOK_JSON : '世界书.md'
  const fileAbs = path.join(dirAbs, fileName)
  let content
  if (format === 'html') content = renderWorldbookHtml(built.worldbook, { validation })
  else if (format === 'json') content = JSON.stringify(built.worldbook, null, 2) + '\n'
  else content = renderMarkdown(built.worldbook)

  atomicWriteFile(fileAbs, content)
  const stat = fs.statSync(fileAbs)
  // 2026-11-25：产出目录里同时落一份**只含本组**的索引库（分组产出各带各的库）
  const groupStore = exportGroupStore(context, dirAbs)
  return {
    path: relPath(context, fileAbs),
    bytes: stat.size,
    entries: (built.worldbook.sections ?? []).reduce((sum, section) => sum + (section.entries?.length ?? 0), 0),
    group: context.groupId ?? null,
    store: groupStore,
    warnings: scan.warnings.length ? [warn('SCAN_WARNINGS', `条目文档有 ${scan.warnings.length} 条提醒（未阻止导出）。`)] : [],
  }
}

export function exportMindmap(context, { format = 'html', out = null, root = null, title = null } = {}) {
  if (!['html', 'mermaid', 'freemind', 'md', 'json'].includes(format)) {
    throw wbError(CODES.INVALID_CONTENT, `format 只能是 html / mermaid / freemind / md / json，收到：${format}`)
  }
  const dirAbs = assertOutDir(context, out ?? path.join(context.dirs.results, ''))
  const { built } = buildForExport(context, { title })
  const worldbook = built.worldbook
  if (root) {
    // root 限定只画某一支（按条目名或分类名）
    const sections = (worldbook.sections ?? []).filter((section) => section.category === root || section.name === root || (section.entries ?? []).some((entry) => entry.title === root || entry.key === root))
    worldbook.sections = sections
  }
  const nameMap = {
    html: RESULTS_MINDMAP_HTML,
    md: RESULTS_MINDMAP_MD,
    json: RESULTS_MINDMAP_JSON,
    mermaid: '世界书思维导图.mmd',
    freemind: '世界书思维导图.mm',
  }
  const fileAbs = path.join(dirAbs, nameMap[format])
  let content
  if (format === 'html') content = renderMindmapHtml(worldbook, { title: worldbook.title })
  else if (format === 'md') content = renderMindmapMarkdown(worldbook, { title: worldbook.title })
  else if (format === 'json') content = renderMindmapJson(worldbook, { title: worldbook.title })
  else if (format === 'mermaid') content = renderMermaid(worldbook)
  else content = renderFreemind(worldbook)

  atomicWriteFile(fileAbs, content)
  const nodes = (worldbook.sections ?? []).reduce((sum, section) => sum + 1 + (section.entries?.length ?? 0), 0)
  return { path: relPath(context, fileAbs), bytes: fs.statSync(fileAbs).size, nodes, edges: Math.max(0, nodes - 1) }
}

export function exportGraphHtml(context, { out = null } = {}) {
  const dirAbs = assertOutDir(context, out ?? path.join(context.dirs.results, ''))
  const fileAbs = path.join(dirAbs, RESULTS_GRAPH_HTML)
  const result = renderGraphHtml(context, {})
  atomicWriteFile(fileAbs, result.html)
  return { path: relPath(context, fileAbs), bytes: fs.statSync(fileAbs).size, nodes: result.nodes, edges: result.edges }
}

function renderMarkdown(worldbook) {
  const lines = [`# ${worldbook.title}`, '']
  for (const section of worldbook.sections ?? []) {
    lines.push(`## ${section.name}`, '')
    for (const entry of section.entries ?? []) {
      lines.push(`### ${entry.title}`, '')
      if (entry.canonical) lines.push(entry.canonical, '')
      for (const child of entry.children ?? []) {
        lines.push(`- **${child.title}**：${child.summary ?? ''}`)
      }
      if ((entry.children ?? []).length) lines.push('')
    }
  }
  return lines.join('\n')
}

function renderMermaid(worldbook) {
  const lines = ['mindmap', `  root((${worldbook.title}))`]
  for (const section of worldbook.sections ?? []) {
    lines.push(`    ${section.name}`)
    for (const entry of section.entries ?? []) {
      lines.push(`      ${entry.title}`)
      for (const child of entry.children ?? []) lines.push(`        ${child.title}`)
    }
  }
  return lines.join('\n') + '\n'
}

function renderFreemind(worldbook) {
  const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]))
  const node = (text, depth, children = []) => {
    const pad = '  '.repeat(depth)
    const inner = children.map((child) => node(child.text, depth + 1, child.children ?? [])).join('\n')
    return `${pad}<node TEXT="${esc(text)}">${inner ? `\n${inner}\n${pad}` : ''}</node>`
  }
  const sections = (worldbook.sections ?? []).map((section) => ({
    text: section.name,
    children: (section.entries ?? []).map((entry) => ({ text: entry.title, children: (entry.children ?? []).map((child) => ({ text: child.title })) })),
  }))
  return `<?xml version="1.0" encoding="UTF-8"?>\n<map version="1.0.1">\n${node(worldbook.title, 1, sections)}\n</map>\n`
}
