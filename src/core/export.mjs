// 导出（施工 §9.9）。四条铁律：
//   ① 校验不过 → INVALID_CONTENT，**已有成品的字节与 mtime 都不动**；
//   ② 渲染到临时文件 → 原子 rename；
//   ③ 只回 {path, bytes, entries}，不回正文；
//   ④ `outDir` 未显式传 → 抛错（绝不默认建 out/）。
import fs from 'node:fs'
import path from 'node:path'
import { scanShortdocs } from '../shortdoc.mjs'
import { buildWorldbookFromDocs, buildMentionIndex, loadAliases } from '../docs-to-worldbook.mjs'
import { renderWorldbookHtml } from '../render/html.mjs'
import { renderMindmapHtml, renderMindmapMarkdown, renderMindmapJson } from '../mindmap.mjs'
import { validateEntriesDocument } from '../entries.mjs'
import { renderGraphHtml } from './graph.mjs'
import { RESULTS_BOOK_HTML, RESULTS_BOOK_JSON, RESULTS_MINDMAP_HTML, RESULTS_MINDMAP_MD, RESULTS_MINDMAP_JSON, RESULTS_GRAPH_HTML, RESULTS_EVOLUTION_MD } from '../workspace-layout.mjs'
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
      hint: `给一个目录，例如「${relPath(context, context.dirs.results)}」；解析后必须落在 成品/ 之内。`,
    })
  }
  const results = path.resolve(context.paths.results)
  let abs = path.isAbsolute(outDir) ? path.resolve(outDir) : path.resolve(context.cwd, outDir)
  if (abs !== results && !abs.startsWith(results + path.sep)) {
    throw wbError(CODES.INVALID_NAME, `outDir 必须落在 成品/ 之内：${outDir}`, {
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

/** 构建一次世界书对象；校验不过就抛（此时一个字节都没写）。 */
export function buildForExport(context, { title = null, exclude = [] } = {}) {
  prepareForRead(context)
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
  return {
    path: relPath(context, fileAbs),
    bytes: stat.size,
    entries: (built.worldbook.sections ?? []).reduce((sum, section) => sum + (section.entries?.length ?? 0), 0),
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
