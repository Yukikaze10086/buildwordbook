// 「来源清单」的读取与判层解析器（2.1 补：面板的「提交确认」会写这份文件）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-sources
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import { buildRoleResolver } from '../shortdoc.mjs'
import { extractDocxText } from '../adapters/index.mjs'
import { wbError, CODES } from './envelope.mjs'

export const MANIFEST_FILE = '来源清单.json'

export function manifestPath(paths) {
  return path.join(paths.logs, MANIFEST_FILE)
}

function loadManifest(paths) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath(paths), 'utf8'))
    return parsed && Array.isArray(parsed.sources) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 历史台账里的来源键（2026-12-05 用户裁决：引用判定要**认历史**）。
 *
 * 场景：清单被重写/精简后，条目里「用户原文」指向的来源不在当前清单里 —— 旧版一律报 V9
 * 「匹配不到任何已确认来源」，成片报错把导出堵死，而那条来源其实在台账里被引用过。
 * 现在：只要台账里有（`引用历史.json` 的 entries），V9 降级为警告，判层按"历史来源"放行。
 */
function historyKeySet(context) {
  const keys = new Set()
  const history = loadHistorySafely(context)
  for (const entry of history.entries ?? []) {
    if (entry?.url) {
      keys.add(`url:${entry.url}`)
      continue
    }
    const raw = entry?.path
    if (typeof raw !== 'string' || !raw.trim()) continue
    const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(context.cwd, raw)
    keys.add(`file:${normalizePath(abs).toLowerCase()}`)
  }
  return keys
}

export function roleResolverFor(context) {
  const manifest = loadManifest(context.paths)
  const absolute = manifest
    ? {
        ...manifest,
        sources: manifest.sources.map((source) => ({
          ...source,
          path: typeof source.path === 'string' && source.path && !path.isAbsolute(source.path)
            ? path.resolve(context.cwd, source.path)
            : source.path,
        })),
      }
    : null
  const base = buildRoleResolver({
    manifest: absolute,
    cwd: context.cwd,
    repoDir: context.paths.repo,
  })
  const known = historyKeySet(context)
  return Object.assign(base, {
    /** 这条定位符是否在历史台账里（用于把 V9 降级成警告，而不是当假溯源）。 */
    historyKnown(raw) {
      const text = String(raw ?? '').trim()
      if (!text) return false
      if (/^https?:\/\//i.test(text)) return known.has(`url:${text}`)
      const abs = path.isAbsolute(text) ? path.resolve(text) : path.resolve(context.cwd, text)
      return known.has(`file:${normalizePath(abs).toLowerCase()}`)
    },
  })
}

export function listSources(context, { limit = 200 } = {}) {
  const manifest = loadManifest(context.paths)
  const history = loadHistorySafely(context)
  const byKey = new Map((history.entries ?? []).map((entry) => [entry.key, entry]))
  const rows = (manifest?.sources ?? []).map((source) => {
    const relPath = normalizePath(source.path)
    const hit = byKey.get(`file:${relPath}`) ?? byKey.get(`url:${source.url ?? relPath}`) ?? null
    const times = Number(hit?.times ?? 0)
    return {
      path: relPath,
      url: source.url ?? null,
      label: source.label ?? relPath,
      role: source.role ?? 'user-material',
      group: source.group ?? null,
      kind: source.kind ?? 'file',

      bytes: source.bytes ?? null,
      size: source.size ?? null,

      status: times > 0 ? 'historical' : 'new',
      times,
      firstSeenAt: hit?.firstSeenAt ?? null,
      lastSeenAt: hit?.lastSeenAt ?? null,
    }
  })
  return {
    ok: true,

    hasManifest: Boolean(manifest) && rows.length > 0,
    generatedAt: manifest?.generatedAt ?? null,
    total: rows.length,
    counts: {
      files: rows.filter((row) => row.kind !== 'url').length,
      urls: rows.filter((row) => row.kind === 'url').length,
      fresh: rows.filter((row) => row.status === 'new').length,
      historical: rows.filter((row) => row.status === 'historical').length,
    },
    sources: rows.slice(0, Math.max(1, Math.min(500, Number(limit) || 200))),
    hint: manifest ? null : '还没有确认过的来源：先在面板「载入」里生成清单并提交确认。',
  }
}

export function checkSource(context, { path: rawPath = null } = {}) {
  const wanted = normalizePath(rawPath)
  if (!wanted) throw wbError(CODES.INVALID_CONTENT, 'check 需要 path。', { hint: '传相对工作区的路径，例如 大肥鱼仓库/<组>/投递/示例稿.txt' })
  const listed = listSources(context, { limit: 500 })
  const hit = listed.sources.find((source) => normalizePath(source.path) === wanted || normalizePath(source.url) === wanted)
  if (hit) return { ok: true, found: true, source: hit, counts: listed.counts }
  return {
    ok: true,
    found: false,
    path: wanted,

    candidates: listed.sources
      .filter((source) => normalizePath(source.path).endsWith(path.basename(wanted)))
      .slice(0, 10)
      .map((source) => source.path),
    hint: listed.hasManifest ? '这个路径不在已确认清单里：要么写错了，要么它没被确认过。' : '还没有确认过的来源。',
  }
}

function normalizePath(value) {
  return String(value ?? '')
    .replace(/[\\/]+/g, '/')
    .replace(/^\.\//, '')
    .trim()
}

function loadHistorySafely(context) {
  try {
    const file = path.join(context.paths.logs, '引用历史.json')
    if (!fs.existsSync(file)) return { entries: [] }
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed && Array.isArray(parsed.entries) ? parsed : { entries: [] }
  } catch {
    return { entries: [] }
  }
}

export function resolveSource(context, rawPath) {
  const rel = normalizePath(rawPath)
  if (!rel) return null
  const roots = [context.cwd, context.dirs?.inbox, context.dirs?.docs].filter(Boolean)
  const tries = []
  for (const root of roots) {
    tries.push(path.join(root, rel))
    tries.push(path.join(root, path.basename(rel)))
  }
  const abs = tries.find((candidate) => {
    try {
      return fs.statSync(candidate).isFile()
    } catch {
      return false
    }
  })
  if (!abs) return null
  const ext = path.extname(abs).toLowerCase()
  return {
    abs,
    file: path.relative(context.cwd, abs).split(path.sep).join('/'),
    kind: ext === '.docx' ? 'docx' : ext === '.html' || ext === '.htm' ? 'html' : 'text',
    read() {
      if (ext === '.docx') {
        return extractDocxText(abs).text ?? ''
      }
      return fs.readFileSync(abs, 'utf8')
    },
  }
}

export function sourceText(context, { path: rawPath = null, from = null, to = null, maxChars = 12000 } = {}) {
  const resolved = resolveSource(context, rawPath)
  if (!resolved) {
    throw wbError(CODES.NOT_FOUND, `读不到来源文件：${rawPath ?? '(未给 path)'}`, {
      hint: '路径相对工作区；先 wb_sources{action:"list"} 看已确认来源的 path。',
      data: { tried: [rawPath].filter(Boolean) },
    })
  }
  const text = resolved.read()
  const lines = text.split(/\r?\n/)
  const start = from === null || from === undefined ? 1 : Math.max(1, Number(from))
  const end = to === null || to === undefined ? lines.length : Math.min(lines.length, Number(to))
  const slice = lines.slice(start - 1, Math.max(start, end)).join('\n')
  const limit = Math.max(200, Math.min(60000, Number(maxChars) || 12000))
  const clipped = slice.length > limit
  return {
    ok: true,
    path: normalizePath(rawPath),
    file: resolved.file,
    kind: resolved.kind,
    totalLines: lines.length,
    range: `${start}-${Math.max(start, end)}`,
    chars: text.length,
    text: clipped ? slice.slice(0, limit) : slice,
    truncated: clipped,
    nextRange: clipped ? `${start + slice.slice(0, limit).split('\n').length - 1}-${Math.max(start, end)}` : null,

    note: '行号以本工具返回的 range 为准；正文缓存只在会话内有效。',
  }
}

