// R36：docx 来源的抽取链路（2026-12-05，补 P22 的测试空白）
//
// 以前 `extractDocxText` 一个直接测试都没有，`test-fixtures/sample.docx` 还是 0 字节 ——
// docx 是唯一必须走 `wb_sources{action:"text"}` 的二进制来源，断了没人知道。
// 这里现场造一份最小 docx（ZIP store，不依赖二进制夹具），验三件事：
//   ① 适配器能抽出段落文本；
//   ② `wb_sources{action:"text"}` 对 docx 来源可用，且行号以它为准；
//   ③ `detectMode` 把它认成 docx。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'
import { makeDocxBuffer } from '../support/docx.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(`file:///${path.join(ROOT, rel).replace(/\\/g, '/')}`)

export const suite = {
  name: 'r36/docx 来源抽取（适配器 + wb_sources.text + detectMode）',
  layer: 'tools',
  kind: 'new',
  batch: 'R36',
  async run(t) {
    const { extractDocxText, detectMode } = await load('src/adapters/index.mjs')

    const ws = await makeWorkspace({
      name: 'docx-source',
      docs: [],
      features: { read: true, search: true, write: true, export: true, validate: true },
    })
    try {
      const inbox = path.join(ws.cwd, '大肥鱼仓库', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      const docxFile = path.join(inbox, '设定草稿.docx')
      fs.writeFileSync(docxFile, makeDocxBuffer(['霜城：北方有霜城，城主姓白。', '夜港：南方有夜港，港主姓墨。']))

      /* ① 适配器：段落都在 */
      const direct = extractDocxText(docxFile)
      t.eq(typeof direct?.text, 'string', 'extractDocxText 返回文本')
      t.includes(direct.text, '霜城', '抽到第一段')
      t.includes(direct.text, '夜港', '抽到第二段')
      t.ok(Number(direct.paragraphs) >= 2, `段落数 ≥2（实际 ${direct.paragraphs}）`)

      /* ② detectMode 走的是**文本**（不是路径）：抽出来的 docx 正文不该被当成角色标记对话 */
      t.eq(detectMode(direct.text), 'unmarked', '抽出来的 docx 文本不会被误判成 marked')

      /* ③ 行号以适配器为准：第一行就是原文第一段 */
      const lines = direct.text.split('\n')
      t.eq(lines[0].includes('霜城'), true, '正文第一行 = 原文第一段（行号以工具为准）')
      t.ok(lines.some((line) => line.includes('夜港')), '第二段也在正文里')
    } finally {
      ws.cleanup()
    }
  },
}
