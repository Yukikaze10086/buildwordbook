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
