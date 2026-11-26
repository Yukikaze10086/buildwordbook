// 「来源清单」的读取与判层解析器（2.1 补：面板的「提交确认」会写这份文件）。
//
// 为什么单开一个文件：判层（一段「用户原文」是用户侧还是 AI 侧）必须只有**一份**实现 ——
// `shortdoc.mjs` 里的 `buildRoleResolver()` 就是那份，这里只负责"文件在哪、读出来、喂给它"。
//
// 2.1 曾经的缺口：面板没有写清单的入口，`scanShortdocs()` 一直被传 `resolver: null`，
// 于是每篇条目都警告「还没有已确认的来源清单，无法判定引用所属层」。
// 现在 `提交确认` 写出 `工作区/工作日志/来源清单.json`，这里把它接上。
import fs from 'node:fs'
import path from 'node:path'
import { buildRoleResolver } from '../shortdoc.mjs'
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
