// R1 出口：等价性测试。
//
// 同一份 txt 渲染出 6 份产物：世界书.html / 世界书.json / 导图 html / 导图 md /
// 导图 json / 确定性校验结果，与 `test/fixtures/golden/` 逐字节比对。
//
// ⚠️ 口径（2026-11-27 更新）：golden 最初是 **2.0 实现**的输出，用来证明"移植等价"。
// 现在 2.0 的实现已经不在仓库里，这里退化成**回归基线**：它锁住的是"当前输出不许漂"，
// 不再是"与 2.0 等价"。要追溯 2.0 原始基线，看 git 里本次提交之前的 fixtures。
//
// ⚠️ 2026-12-01 重构：构建逻辑搬进 `test/support/golden-build.mjs`，与
// `test/tools/regen-golden.mjs` **共用同一份**。此前两边各写一份 build()，
// 标题 / 渲染选项 / json 尾换行 / 扫描结果键位四处漂移 —— 重生成 golden 也修不好红。
//
// 唯一的豁免：`generatedAt` 与页脚「生成于 …」是渲染时刻，跨进程必然不同。
// 只把**这两个已知的时间字段**替换成占位符再比较，其余逐字节。
import { buildFixtures, normalize, readGolden, renderAll } from '../support/golden-build.mjs'

/** 参与逐字节比对的产物（键名即 golden 文件名）。 */
const BYTEWISE = [
  '世界书.html',
  '世界书.json',
  '世界书思维导图.html',
  '世界书思维导图.md',
  '世界书思维导图.json',
]

export const suite = {
  name: 'r1/等价性-纯函数移植',
  layer: 'port',
  kind: 'ported',
  batch: 'R1',
  async run(t) {
    if (readGolden('世界书.html') === null) {
      t.skip('golden 缺失', 'test/fixtures/golden 未生成；跑 node test/tools/regen-golden.mjs')
      return
    }

    const fixtures = buildFixtures()
    const { scan, built, validation } = fixtures
    const rendered = renderAll(fixtures)

    // 0) 扫描层：篇数、错误、告警、同名跨分类，全部与 golden 一致
    const goldenScan = JSON.parse(readGolden('扫描结果.json'))
    t.eq(scan.counts, goldenScan.counts, '扫描计数与基线一致')
    t.eq(scan.errors, goldenScan.errors, '扫描错误与基线一致')
    /**
     * 告警必须是**空**的。
     *
     * 夹具以前把「用户原文：大肥鱼仓库/投递/示例稿.txt#…」指向一个不存在的文件、
     * 又不给已确认清单，于是每次扫描吐 13 条「还没有已确认的来源清单」——
     * 那等于把插件自己判为错的写法固化进 golden。现在夹具自带真实来源与清单。
     */
    t.eq(scan.warnings, goldenScan.warnings, '扫描告警与基线一致')
    /**
     * 只钉住**来源判层类**告警必须为空。
     *
     * 「其他」分类那条告警（大分类是「其他」——这是认知状态不是内容类型）是设计如此：
     * 夹具专门留了一篇未归类笔记来覆盖 other 分区，它本就应该提醒。
     * 但「还没有已确认的来源清单 / 暂无法判层」这类**只可能是因为夹具写了假来源**才出现的，一条都不许有。
     */
    const sourceWarnings = scan.warnings.filter((w) => /来源清单|判层|凭空引用/.test(String(w)))
    t.eq(sourceWarnings, [], '夹具不产生「来源判层」类告警（来源真实且已确认）')
    t.eq(scan.duplicates, goldenScan.duplicates, '同名重复检测与基线一致')

    // 1–5 世界书与导图：逐字节（只豁免渲染时刻）
    for (const name of BYTEWISE) {
      const golden = readGolden(name)
      if (golden === null) {
        t.skip(`${name} 缺失`, 'golden 未生成；跑 node test/tools/regen-golden.mjs')
        continue
      }
      t.eq(normalize(rendered[name]), normalize(golden), `${name} 逐字节一致（除渲染时刻）`)
    }

    // 6) 确定性校验
    t.eq(validation, JSON.parse(readGolden('校验结果.json')), '校验结果与基线一致')

    // 6.5) 导图里的每个 href="#x" 都必须有对应的 id="x"（G7 之前 5 个分类链接全指空，
    //      而旧 golden 把那个错误形态固化了 —— 这条断言就是防它回来）
    const mindmapHtml = rendered['世界书思维导图.html']
    const ids = new Set([...mindmapHtml.matchAll(/id="([^"]+)"/g)].map((match) => match[1]))
    const dangling = [...mindmapHtml.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]).filter((anchor) => !ids.has(anchor))
    t.eq(dangling.length, 0, dangling.length === 0 ? '导图锚点全部有落点' : `导图有 ${dangling.length} 个断链锚点：${dangling.join(', ')}`)

    // 移植后仍然成立的三个硬事实（防止"一致但都错"）
    // 夹具只覆盖 5 个分类（world/geography/species/artifact/other），空分类不渲染分区。
    t.eq(built.worldbook.sections.length, 5, '有内容的分类才出分区（夹具 5 个）')
    t.eq(scan.counts.files, 6, '夹具 6 篇被扫到')
    /**
     * 子条目数固定为 7（基准法则的 7 个「##」段）。
     *
     * 这个数字**不是**为了迁就断言而凑的：子条目的渲染与读取分支
     * （`##` 段 → 导图节点 / wb_read{detail:"children"}）在夹具里必须有覆盖，
     * 否则整条子条目链路只在生产里跑、测试里没人管。
     */
    t.eq(scan.counts.children, 7, '夹具共 7 个子条目')
    /**
     * 引用必须在台面上：7 段子条目 + 父条目 = 8 个块，每块都带「用户原文」定位符。
     * 以前夹具用假路径，"引用能不能判层"这件事从来没被真正测过。
     */
    const allEntries = (built.worldbook?.sections ?? []).flatMap((section) =>
      (section.entries ?? []).flatMap((entry) => [entry, ...(entry.children ?? [])]),
    )
    const cited = allEntries.flatMap((entry) => entry.sources ?? [])
    t.ok(cited.length > 0, '夹具条目带回了来源定位符（引用链路真的被走过）')
    t.eq(
      cited.filter((source) => source.role !== 'user-material').length,
      0,
      '示例稿里的引用全部判成 user-material（判层没退回 unjudged）',
    )
  },
}
