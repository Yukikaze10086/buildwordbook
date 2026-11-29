// 「来源清单」的读取与判层解析器（2.1 补：面板的「提交确认」会写这份文件）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-sources

import fs from 'node:fs'
import path from 'node:path'
import { buildRoleResolver } from '../shortdoc.mjs'
import { extractDocxText } from '../adapters/docx.mjs'
import { wbError, CODES } from './envelope.mjs'

export const MANIFEST_FILE = '来源清单.json'

export function manifestPath(paths) {
  return path.join(paths.logs, MANIFEST_FILE)
}

/** 读清单；没有或坏了都回 null（判层退回 `unjudged`，不假装能判）。 */
export function loadManifest(paths) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath(paths), 'utf8'))
    return parsed && Array.isArray(parsed.sources) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 给 `scanShortdocs()` / `validateShortdoc()` 用的解析器。
 *
 * ⚠️ 必须先把清单里的**相对路径**按工作区解析成绝对路径再喂进去：
 * `shortdoc.mjs` 的 `normPathKey()` 内部用的是 `path.resolve(p)` —— 相对路径会被解析到
 * **宿主进程的 cwd（profile 目录）**，于是永远匹配不上，判层就静默退回"按文件名认亲"。
 * 这是 2.0 那个「产物写到 process.cwd()」的老坑的同一个根因，只是这次表现在判层。
 *
 * 清单文件本身**仍写相对路径**（工作区可以整体搬走，指纹台账在改名/移动后照样认亲）。
 *
 * 清单不存在时 `hasManifest === false` —— 调用方照旧给一条告警，
 * 但那时告警指向的是**真能点到的**「生成清单 → 提交确认」。
 */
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
  return buildRoleResolver({
    manifest: absolute,
    cwd: context.cwd,
    repoDir: context.paths.repo,
  })
}

/**
 * 来源清单 + 引用台账，给 `wb_sources` 用（2026-11-26 新增）。
 *
 * 为什么要这个工具：agent 写「用户原文：」时必须知道"有哪些来源、哪些是这次新增的、
 * 已经被引用过几次"。这些信息本来只在面板里（来源清单.json + 引用历史.json），
 * 工具面拿不到 —— agent 只能猜路径，写出来的定位符对不上就变成"假溯源"。
 *
 * 只读：不解密、不联网、不改台账。
 */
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
      /** 字节数：agent 排读取顺序要用它，不该为此去开 shell */
      bytes: source.bytes ?? null,
      size: source.size ?? null,
      /** 这次确认时是"历史引用"还是"新增"（台账里没记录 = 这次第一次见） */
      status: times > 0 ? 'historical' : 'new',
      times,
      firstSeenAt: hit?.firstSeenAt ?? null,
      lastSeenAt: hit?.lastSeenAt ?? null,
    }
  })
  return {
    ok: true,
    /** 没有确认过来源时明确说清，别让 agent 以为"没有来源"等于"不用溯源" */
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

/** 单个路径是不是已确认来源（`wb_sources{action:"check"}`）。 */
export function checkSource(context, { path: rawPath = null } = {}) {
  const wanted = normalizePath(rawPath)
  if (!wanted) throw wbError(CODES.INVALID_CONTENT, 'check 需要 path。', { hint: '传相对工作区的路径，例如 大肥鱼仓库/投递/世界泡1.txt' })
  const listed = listSources(context, { limit: 500 })
  const hit = listed.sources.find((source) => normalizePath(source.path) === wanted || normalizePath(source.url) === wanted)
  if (hit) return { ok: true, found: true, source: hit, counts: listed.counts }
  return {
    ok: true,
    found: false,
    path: wanted,
    /** 给最接近的几个，agent 好改路径（不是猜，是把候选摆出来） */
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

/** 台账坏了不能让工具挂掉：读不到就当没有历史（全部算新增）。 */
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

/* ------------------------------ 来源正文（读来源，不读条目） ------------------------------ */

/**
 * 把来源路径解析成盘上的真实文件。
 *
 * 为什么要它：条目里的「用户原文：大肥鱼仓库/投递/x.txt#12-40」只是一个字符串，
 * 校验器得能真的按这个路径读到原文，否则"保真"无从谈起；而 docx 这类格式
 * 必须有**唯一一份**转文本结果，否则每条引用各用各的行号（会话 a2e20055 里
 * agent 自己用 python 转出来的行号与插件对不上，等于伪溯源）。
 */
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


/**
 * 读来源正文（`wb_sources{action:"text"}`）。
 *
 * 为什么要有这个工具：会话 a2e20055 为了把 1.6MB 的 docx 转成文本，
 * 向用户申请了两次 danger-full-access 审批（python + pwsh）。插件本来就有 docx 解析器，
 * 却只给面板用 —— agent 只能自己想办法，代价是两次打断 + 一套与插件不一致的行号。
 */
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
    /** 行号以本工具为准：条目里的「用户原文」必须用同一套行号，否则就是伪溯源。 */
    note: '行号以本工具返回的 range 为准；正文缓存只在会话内有效。',
  }
}


