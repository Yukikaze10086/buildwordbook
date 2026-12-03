// 世界书页布局契约（2026-11-27 用户指定）。源码级守门：布局改动很容易被后来的"顺手重排"抹掉。
//
// 用户口径：
//   ① 世界书页四格统一使用新布局；
//   ② 同一行：左 75% 搜索框（当前页搜关键词并跳到对应位置），右 25% 组下拉；
//   ③ 设定条目有自己的目录 → 它的目录控件占一整行；
//   ④ 删除四格里的「打开对应文件 / 文件夹」控件与功能；
//   ⑤ 顶部控件平分填充对应行。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const clientSrc = () => fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')

export const suite = {
  name: 'r6/世界书页布局（搜索 75% + 组 25% · 四格统一）',
  layer: 'panel',
  kind: 'new',
  batch: 'R6',
  async run(t) {
    const src = clientSrc()

    // ① 搜索行：75% 搜索框 + 25% 组下拉
    t.ok(src.includes('.wb-searchRow'), '有搜索行样式 .wb-searchRow')
    t.ok(/\.wb-searchRow>\.wb-searchBox\{flex:0 0 75%/.test(src), '搜索框固定 75% 宽')
    t.ok(/\.wb-searchRow>\.wb-searchGroup\{flex:1 1 auto/.test(src), '组下拉吃剩下 25%')

    // ② 四格都走同一套 searchRow（世界书 / 设定条目 / 思维导图 / 知识图谱）
    //    2026-12-02：标题文案走 tr()（Client locale 服务，缺席回退中文），断言跟着改
    const searchRows = (src.match(/searchRow\('/g) ?? []).length
    t.ok(searchRows >= 4, `四个子页面都用了 searchRow（实际 ${searchRows} 处）`)
    for (const key of [
      "searchRow('bar1', '设定条目')",
      "searchRow('bar', tr('世界书', 'Worldbook'))",
      "searchRow('bar', '思维导图')",
      "searchRow('bar', '知识图谱')",
    ]) {
      t.includes(src, key, `统一布局：${key}`)
    }

    // ③ 页内搜索：命中高亮 + 滚动 + 回车跳下一处
    t.includes(src, 'runPageSearch', '有页内搜索实现')
    t.includes(src, "[data-wb-pane]", '搜索只在当前格内生效（data-wb-pane）')
    t.includes(src, "'data-wb-key': true", '可命中的块带 data-wb-key')
    t.includes(src, '.wb-hit{outline:2px solid', '命中块有高亮框')
    t.includes(src, "hits[index].scrollIntoView({ block: 'center'", '命中处滚动到屏幕中间')
    t.includes(src, "ev.key === 'Enter'", '回车跳到下一处')

    // ④ 四个子页面里的"打开文件/文件夹"已移除（其它页面不受影响）
    /**
     * 2026-12-03：旧实现用 `src.indexOf('const ', start+10)` 截断 —— 面板里的每个 pane 都有内联
     * `const xxx = ...`，于是块被截在开头几十行，`includes('void openFile(')` **永远为假**，
     * 三条"已移除"断言全是恒真。现在按括号配平取完整的 h(...) 调用。
     */
    const paneBlock = (marker) => {
      const start = src.indexOf(`const ${marker} = h(`)
      if (start < 0) return ''
      const open = src.indexOf('(', start)
      let depth = 0
      let inString = null
      let inLine = false
      let inBlock = false
      for (let i = open; i < src.length; i += 1) {
        const ch = src[i]
        const prev = src[i - 1]
        if (inLine) {
          if (ch === '\n') inLine = false
          continue
        }
        if (inBlock) {
          if (ch === '/' && prev === '*') {
            inBlock = false
            i += 1
          }
          continue
        }
        if (inString) {
          if (ch === '\\') {
            i += 1
            continue
          }
          if (ch === inString) inString = null
          continue
        }
        if (ch === '/' && src[i + 1] === '/') {
          inLine = true
          continue
        }
        if (ch === '/' && src[i + 1] === '*') {
          inBlock = true
          continue
        }
        if (ch === "'" || ch === '"' || ch === '`') {
          inString = ch
          continue
        }
        if (ch === '(') depth += 1
        else if (ch === ')') {
          depth -= 1
          if (depth === 0) return src.slice(start, i + 1)
        }
      }
      return ''
    }
    for (const [marker, label] of [
      ['bookPane', '世界书'],
      ['docsPane', '设定条目'],
      ['mapPane', '思维导图'],
      ['graphPane', '知识图谱'],
    ]) {
      const block = paneBlock(marker)
      t.ok(block.length > 0, `能找到 ${label} 格`)
      t.eq(block.includes('void openFile('), false, `${label} 格已移除「打开文件」控件`)
      t.eq(block.includes('void openDir('), false, `${label} 格已移除「打开文件夹」控件`)
      t.includes(block, "'data-wb-pane': true", `${label} 格带 data-wb-pane（搜索作用域）`)
    }

    /**
     * 用户 2026-11-27 追加的四条：
     *   ① 设定条目里删掉「刷新目录」「修订时间线」；
     *   ② 载入区「检查工作区」「生成清单」平分一行；
     *   ③ 执行概览作为全部引导（按状态说卡在哪一步）+ 逐级置灰；
     *   ④ 执行概览最小宽度，窄面板时与运行方案改竖向排布。
     */
    const docsBlock = paneBlock('docsPane')
    t.eq(docsBlock.includes("'刷新目录'"), false, '设定条目已删除「刷新目录」')
    t.eq(docsBlock.includes("'修订时间线'"), false, '设定条目已删除「修订时间线」')

    // 载入区：两个按钮都 flex:1（平分），且 .wb-split 有一致间距
    t.ok(/.wb-split\{display:flex;align-items:center;gap:6px\}/.test(src), '载入区两控件有 6px 间距（控件口径一致）')
    const loadRow = src.slice(src.indexOf("className: 'wb-split'"), src.indexOf("className: 'wb-split'") + 1400)
    const flexes = [...loadRow.matchAll(/flex: ([0-9.]+)/g)].map((m) => m[1])
    t.eq(flexes.length >= 2 && flexes.every((value) => value === '1'), true, `载入区两个控件都 flex:1（实际 ${JSON.stringify(flexes)}）`)

    // 执行概览：引导文案 + 最小宽度 + 竖向排布
    t.includes(src, 'missingStep', '执行概览有"卡在哪一步"的引导计算')
    for (const text of ['未刷新/未检测工作区', '未提交语料/生成清单', '还没选择运行方案', '还没生成指令']) {
      t.includes(src, text, `引导文案覆盖：${text}`)
    }
    t.includes(src, 'className: \'wb-zone--info\'', '执行概览挂了承载类名')
    t.ok(/\.wb-pair>\.wb-zone--info\{flex:1 1 146px;min-width:146px\}/.test(src), '执行概览最小宽度 146px（与运行方案同阈值）')
    t.ok(/\.wb-pair>\.wb-zone\{flex:1 1 146px;min-width:146px/.test(src), '两栏最小宽度 146px（146+146+8 ≈ 面板 300px 才换竖向）')
    t.ok(/\.wb-pair\{display:flex;flex-wrap:wrap/.test(src), '执行区用 flex-wrap（窄面板自动竖向）')
    t.eq(/\.wb-pair\{display:grid/.test(src), false, '不再用固定两列 grid')
    t.includes(src, 'disabled: busy !== null || confirmedCount === 0', '生成指令 / 方案选择逐级置灰')

    // ⑤ 设定条目的目录控件独占整行
    const docs = paneBlock('docsPane')
    t.includes(docs, 'wb-bar2Fill', '设定条目：目录控件独占整行（wb-bar2Fill）')

    // ⑥ 顶部按钮**固定大小**（2026-11-27 用户修正：平分会把中文标签挤成残字）；页签仍平分
    t.ok(/\.wb-bar>\.wb-btn\{flex:none/.test(src), '顶部按钮固定大小（不参与伸缩）')
    t.ok(/\.wb-bar>\.wb-btn\{[^}]*white-space:nowrap/.test(src), '顶部按钮不换行（窄面板也不被压成两行）')
    t.ok(/\.wb-bar>\.wb-title\{flex:1 1 auto/.test(src), '剩余宽度由标题吃掉（标题省略）')
    t.eq(/\.wb-bar>\.wb-btn\{flex:1 1 0/.test(src), false, '不再平分整行')
    t.ok(/\.wb-tabs>\.wb-btn\{flex:1 1 0/.test(src), '四个页签平分整行')
  },
}
