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
    const searchRows = (src.match(/searchRow\('/g) ?? []).length
    t.ok(searchRows >= 4, `四个子页面都用了 searchRow（实际 ${searchRows} 处）`)
    for (const key of ["searchRow('bar1', '设定条目')", "searchRow('bar', '世界书')", "searchRow('bar', '思维导图')", "searchRow('bar', '知识图谱')"]) {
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
    const paneBlock = (marker) => {
      const start = src.indexOf(`const ${marker} = h(`)
      if (start < 0) return ''
      const nextPane = src.indexOf('const ', start + 10)
      return src.slice(start, nextPane > 0 ? nextPane : src.length)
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

    // ⑤ 设定条目的目录控件独占整行
    const docs = paneBlock('docsPane')
    t.includes(docs, 'wb-bar2Fill', '设定条目：目录控件独占整行（wb-bar2Fill）')

    // ⑥ 顶部控件与页签平分整行
    t.ok(/\.wb-bar>\.wb-btn\{flex:1 1 0/.test(src), '顶部按钮平分整行')
    t.ok(/\.wb-tabs>\.wb-btn\{flex:1 1 0/.test(src), '四个页签平分整行')
  },
}
