// golden 夹具的**唯一构建入口**（2026-12-01）。
//
// 为什么要有这个文件：r1 与"重生成 golden"的脚本以前各写一份 build()，
// 于是 title、renderWorldbookHtml 的选项、json 尾换行、扫描结果的键位四处漂移，
// 单测红了却找不到原因。现在两边都 import 这里，想漂也漂不了。
//
// 用法：
//   import { buildFixtures, renderAll } from '../support/golden-build.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { scanShortdocs, buildRoleResolver } from '../../src/shortdoc.mjs'
import { buildWorldbookFromDocs, buildMentionIndex } from '../../src/docs-to-worldbook.mjs'
import { renderWorldbookHtml } from '../../src/render/html.mjs'
import { renderMindmapHtml, renderMindmapMarkdown, renderMindmapJson } from '../../src/mindmap.mjs'
import { validateEntriesDocument } from '../../src/entries.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))

export const ROOT = path.resolve(HERE, '..', '..')
export const DOCS_DIR = path.join(ROOT, 'test/fixtures/docs')
export const GOLDEN_DIR = path.join(ROOT, 'test/fixtures/golden')
export const FIXTURE_CWD = path.join(ROOT, 'test/fixtures/workspace')

/** 夹具书的名字。**只在这里出现一次**（以前 r1 与 regen 各写一个，直接导致 4 条断言红）。 */
export const FIXTURE_TITLE = '示例设定书'

/** 夹具里所有条目引用的来源文件（相对工作区）。 */
export const SAMPLE_SOURCE = '大肥鱼仓库/投递/示例稿.txt'

/**
 * 夹具声明的来源必须**真的存在且已确认**。
 *
 * 以前 resolver 传 `manifest: null`，于是每次扫描都吐 13 条
 * 「还没有已确认的来源清单 / 暂无法判层」—— 夹具在示范一种插件自己判为错的写法。
 * 这里补一份已确认清单（路径按工作区解析成绝对路径，见 src/core/sources.mjs 的同类处理）。
 */
export function fixtureManifest() {
  return {
    sources: [
      {
        path: path.resolve(FIXTURE_CWD, SAMPLE_SOURCE),
        role: 'user-material',
        confirmed: true,
      },
    ],
  }
}

/**
 * 一套夹具 → 扫描结果 / 世界书 / 校验结果。
 * @returns {{scan: object, built: object, validation: object, title: string}}
 */
export function buildFixtures() {
  const repoDir = path.join(FIXTURE_CWD, '大肥鱼仓库')
  const resolver = buildRoleResolver({ manifest: fixtureManifest(), cwd: FIXTURE_CWD, repoDir })
  const scan = scanShortdocs({ docsDir: DOCS_DIR, resolver })
  const mentionIndex = buildMentionIndex(scan.docs)
  const built = buildWorldbookFromDocs(
    { docs: scan.docs, scan },
    { title: FIXTURE_TITLE, aliases: {}, mentionIndex },
  )
  const validation = validateEntriesDocument(built.worldbook)
  return { scan, built, validation, title: FIXTURE_TITLE }
}

/**
 * 把一次构建渲染成"golden 该长什么样"。
 *
 * 键名就是 golden 目录里的文件名；**值与落盘字节完全一致**（含尾换行），
 * 所以重生成脚本只需原样写盘，r1 只需原样比较 —— 换行不再是一个独立的失败原因。
 *
 * @param {{scan: object, built: object, validation: object, title: string}} [fixtures]
 *   已经 build 过的结果（r1 用它避免同一份夹具 build 两次）。
 * @returns {Record<string, string>}
 */
export function renderAll(fixtures = null) {
  const { scan, built, validation, title } = fixtures ?? buildFixtures()
  return {
    '世界书.html': renderWorldbookHtml(built.worldbook, { validation }),
    '世界书.json': JSON.stringify(built.worldbook, null, 2) + '\n',
    '世界书思维导图.html': renderMindmapHtml(built.worldbook, { title }),
    '世界书思维导图.md': renderMindmapMarkdown(built.worldbook, { title }),
    '世界书思维导图.json': renderMindmapJson(built.worldbook, { title }),
    // 键位必须与 r1 读的一致（counts / errors / warnings / duplicates）。
    // 旧脚本只写 {counts, docs}，于是 r1 读到 undefined，怎么重生成都是红的。
    '扫描结果.json':
      JSON.stringify(
        {
          counts: scan.counts,
          errors: scan.errors,
          warnings: scan.warnings,
          duplicates: scan.duplicates,
        },
        null,
        2,
      ) + '\n',
    '校验结果.json': JSON.stringify(validation, null, 2) + '\n',
  }
}

/**
 * 归一化：只豁免**渲染时刻**（跨进程必然不同），其余逐字节。
 * 两个已知时间字段：json 里的 generatedAt、页脚「生成于 …」。
 */
export function normalize(text) {
  return String(text)
    .replace(/"generatedAt":\s*"[^"]*"/g, '"generatedAt":"<TS>"')
    .replace(/生成于\s*<b>[^<]*<\/b>/g, '生成于 <b><TS></b>')
    .replace(/\r\n/g, '\n')
}

/** 读 golden 目录里的同名文件（不存在回 null）。 */
export function readGolden(name) {
  try {
    return fs.readFileSync(path.join(GOLDEN_DIR, name), 'utf8')
  } catch {
    return null
  }
}
