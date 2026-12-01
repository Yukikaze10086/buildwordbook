// 任务书与"用户复制的指令"分工（2026-11-28）。
//
// 规则：**繁杂信息进任务书文件，用户复制的只有两句**。
//   · 任务书（写进工作区、给 agent 读）：来源清单 / 本次口径 / 诚实与工具纪律 / 怎么做；
//   · 指令（面板回给用户复制）：指路 + 一句纪律 + 一条退路，不含任何明细。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

export const suite = {
  name: 'r23/任务书与复制指令的分工（明细进文件，指令保持清爽）',
  layer: 'panel',
  kind: 'new',
  batch: 'R23',
  async run(t) {
    const ws = await makeWorkspace({ name: 'taskbook' })
    try {
      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, validate: true, export: true }),
        'utf8',
      )
      // 手写一份最小来源清单（与面板"提交确认"后的形状一致）
      fs.writeFileSync(
        path.join(logs, '来源清单.json'),
        JSON.stringify({
          version: 1,
          generatedAt: new Date().toISOString(),
          cwd: ws.cwd,
          sources: [
            {
              path: '大肥鱼仓库/投递/稿子.txt',
              role: 'user-material',
              confirmed: true,
              group: '00',
              kind: 'file',
              fingerprint: 'sha256:0000',
              label: '稿子.txt',
              url: null,
            },
          ],
        }),
        'utf8',
      )

      const pipeline = await load('src/panel/pipeline.mjs')
      const result = pipeline.buildTask(ws.context, { mode: 'full', group: null })

      // ① 指令要短：两句、不带明细
      const instruction = String(result.instruction ?? '')
      t.ok(instruction.length > 0, '应有可复制指令')
      t.ok(instruction.length <= 220, `指令要清爽（实际 ${instruction.length} 字）`)
      t.eq(instruction.split('\n').length, 2, '指令应为两行')
      t.includes(instruction, result.taskPath, '指令应指明任务书路径')
      t.notOk(instruction.includes('大肥鱼仓库/投递/稿子.txt'), '指令里不该出现来源明细')
      t.notOk(instruction.includes('## '), '指令里不该有任务书的小节标题')
      t.match(instruction, /不要改写用户原文/, '指令保留一条不可越过的纪律')

      // ② 明细都进了任务书文件
      const taskFile = path.join(ws.cwd, result.taskPath)
      t.eq(fs.existsSync(taskFile), true, '任务书应写到盘上')
      const book = fs.readFileSync(taskFile, 'utf8')
      t.includes(book, '## 来源清单', '任务书带来源清单')
      t.includes(book, '大肥鱼仓库/投递/稿子.txt', '任务书列出具体来源')
      t.includes(book, '## 本次口径', '任务书带本次口径')
      t.includes(book, '## 诚实与工具纪律', '任务书带诚实与工具纪律')
      t.includes(book, '未收录', '任务书要求申报删减')
      t.includes(book, 'wb_sources', '任务书给出读 docx/来源正文的正确工具')
      t.includes(book, '## 怎么做', '任务书带执行步骤')
      t.ok(result.taskChars > instruction.length * 5, `任务书应远长于指令（${result.taskChars} vs ${instruction.length}）`)

      // ③ 纯函数边界：没有 taskRel 时也要给一句能用的话
      const bare = pipeline.clipboardInstruction({})
      t.match(bare, /任务书/, '没有路径时仍指向任务书')
      t.eq(pipeline.clipboardInstruction({ taskRel: 'x/任务书.md', label: '全量运行' }).split('\n')[0], '按 `x/任务书.md` 执行（全量运行）。', '指路句格式稳定')
    } finally {
      ws.cleanup()
    }
  },
}
