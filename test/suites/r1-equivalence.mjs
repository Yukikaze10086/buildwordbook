// R1 出口：等价性测试。
//
// 同一份 txt 渲染出 6 份产物：世界书.html / 世界书.json / 导图 html / 导图 md /
// 导图 json / 确定性校验结果，与 `test/fixtures/golden/` 逐字节比对。
//
// ⚠️ 口径（2026-11-27 更新）：golden 最初是 **2.0 实现**的输出，用来证明"移植等价"。
// 现在 2.0 的实现已经不在仓库里，这里退化成**回归基线**：它锁住的是"当前输出不许漂"，
// 不再是"与 2.0 等价"。要追溯 2.0 原始基线，看 git 里本次提交之前的 fixtures。
// 导图 HTML 的 golden 在 2026-11-27 重新生成过一次：G7 给 `<section class="cat">` 补了 id
// （导航锚点以前全部指空），旧的 golden 把那个错误形态固化住了。
//
// 唯一的豁免：`generatedAt` 与页脚「生成于 …」是渲染时刻，跨进程必然不同。
// 只把**这两个已知的时间字段**替换成占位符再比较，其余逐字节。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { scanShortdocs, buildRoleResolver } from '../../src/shortdoc.mjs'
import { buildWorldbookFromDocs, buildMentionIndex } from '../../src/docs-to-worldbook.mjs'
import { renderWorldbookHtml } from '../../src/render/html.mjs'
import { renderMindmapHtml, renderMindmapMarkdown, renderMindmapJson } from '../../src/mindmap.mjs'
import { validateEntriesDocument } from '../../src/entries.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const DOCS = path.join(ROOT, 'test/fixtures/docs')
const GOLDEN = path.join(ROOT, 'test/fixtures/golden')
const CWD = path.join(ROOT, 'test/fixtures/workspace')

function normalize(text) {
  return String(text)
    .replace(/"generatedAt":\s*"[^"]*"/g, '"generatedAt":"<TS>"')
    .replace(/生成于\s*<b>[^<]*<\/b>/g, '生成于 <b><TS></b>')
    .replace(/\r\n/g, '\n')
}

function build() {
  const repoDir = path.join(CWD, '大肥鱼仓库')
  const resolver = buildRoleResolver({ manifest: null, cwd: CWD, repoDir })
  const scan = scanShortdocs({ docsDir: DOCS, resolver })
  const mentionIndex = buildMentionIndex(scan.docs)
  const built = buildWorldbookFromDocs({ docs: scan.docs, scan }, { title: '灵潮纪 · 世界观设定书', aliases: {}, mentionIndex })
  return { scan, built, validation: validateEntriesDocument(built.worldbook) }
}

export const suite = {
  name: 'r1/等价性-纯函数移植',
  layer: 'port',
  kind: 'ported',
  batch: 'R1',
  async run(t) {
    const goldenFile = (name) => path.join(GOLDEN, name)
    if (!fs.existsSync(goldenFile('世界书.html'))) {
      t.skip('golden 缺失', 'test/fixtures/golden 未生成')
      return
    }

    const { scan, built, validation } = build()
    const title = '灵潮纪 · 世界观设定书'

    // 0) 扫描层：篇数、错误、告警、同名跨分类，全部与 2.0 一致
    const goldenScan = JSON.parse(fs.readFileSync(goldenFile('扫描结果.json'), 'utf8'))
    t.eq(scan.counts, goldenScan.counts, '扫描计数与 2.0 一致')
    t.eq(scan.errors, goldenScan.errors, '扫描错误与 2.0 一致')
    t.eq(scan.warnings, goldenScan.warnings, '扫描告警与 2.0 一致')
    t.eq(scan.duplicates, goldenScan.duplicates, '同名重复检测与 2.0 一致')

    // 1–2 世界书 HTML / JSON
    t.eq(
      normalize(renderWorldbookHtml(built.worldbook, { validation })).length,
      normalize(fs.readFileSync(goldenFile('世界书.html'), 'utf8')).length,
      '世界书.html 长度一致',
    )
    t.eq(
      normalize(renderWorldbookHtml(built.worldbook, { validation })),
      normalize(fs.readFileSync(goldenFile('世界书.html'), 'utf8')),
      '世界书.html 逐字节一致（除 generatedAt）',
    )
    t.eq(
      normalize(JSON.stringify(built.worldbook, null, 2) + '\n'),
      normalize(fs.readFileSync(goldenFile('世界书.json'), 'utf8')),
      '世界书.json 逐字节一致（除 generatedAt）',
    )

    // 3–5 思维导图三格式
    t.eq(
      normalize(renderMindmapHtml(built.worldbook, { title })),
      normalize(fs.readFileSync(goldenFile('世界书思维导图.html'), 'utf8')),
      '导图 html 一致',
    )
    t.eq(
      renderMindmapMarkdown(built.worldbook, { title }),
      fs.readFileSync(goldenFile('世界书思维导图.md'), 'utf8'),
      '导图 md 逐字节一致',
    )
    t.eq(
      normalize(renderMindmapJson(built.worldbook, { title })),
      normalize(fs.readFileSync(goldenFile('世界书思维导图.json'), 'utf8')),
      '导图 json 逐字节一致（除 generatedAt）',
    )

    // 6) 确定性校验
    t.eq(validation, JSON.parse(fs.readFileSync(goldenFile('校验结果.json'), 'utf8')), '校验结果与 2.0 一致')

    // 6.5) 导图里的每个 href="#x" 都必须有对应的 id="x"（G7 之前 5 个分类链接全指空，
    //      而旧 golden 把那个错误形态固化了 —— 这条断言就是防它回来）
    const mindmapHtml = renderMindmapHtml(built.worldbook, { title })
    const ids = new Set([...mindmapHtml.matchAll(/id="([^"]+)"/g)].map((match) => match[1]))
    const dangling = [...mindmapHtml.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]).filter((anchor) => !ids.has(anchor))
    t.eq(dangling.length, 0, dangling.length === 0 ? '导图锚点全部有落点' : `导图有 ${dangling.length} 个断链锚点：${dangling.join(', ')}`)

    // 移植后仍然成立的三个硬事实（防止"一致但都错"）
    // 夹具只覆盖 5 个分类（world/geography/species/artifact/other），空分类不渲染分区。
    t.eq(built.worldbook.sections.length, 5, '有内容的分类才出分区（夹具 5 个）')
    t.eq(scan.counts.files, 6, '夹具 6 篇被扫到')
    t.eq(scan.counts.children, 7, '夹具共 7 个子条目')
  },
}
