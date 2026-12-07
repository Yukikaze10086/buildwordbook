// R34：清单被重写时不许把「正被条目引用」的来源悄悄丢掉（2026-12-05 用户裁决）
//
// 两件事：
//   ① 历史台账里确认过的来源，即使当前清单没有，也不再算 V9「凭空引用」——否则导出被成片堵死；
//   ② `confirm{replace:true}` 若会丢掉"已被条目引用"（台账 times>0）的来源 → 拒绝，除非 force:true。
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileURLToPath } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

export const suite = {
  name: 'r34/清单收缩保护 + 历史来源放行',
  layer: 'core',
  kind: 'new',
  batch: 'R34',
  async run(t) {
    const ws = await makeWorkspace({ name: 'manifest-guard' })
    try {
      const pipeline = await load('src/panel/pipeline.mjs')
      const { validateWorldbook } = await load('src/core/validate.mjs')
      const logs = ws.paths.logs
      fs.mkdirSync(logs, { recursive: true })

      const inbox = path.join(ws.cwd, '大肥鱼仓库', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      const kept = path.join(inbox, '被引用.txt')
      const other = path.join(inbox, '另一条.txt')
      fs.writeFileSync(kept, '霜城：北方有霜城，城主姓白。'.repeat(5), 'utf8')
      fs.writeFileSync(other, '夜港：南方有夜港，港主姓墨。'.repeat(5), 'utf8')

      // 清单里只有「另一条」——「被引用」掉了出去
      fs.writeFileSync(
        path.join(logs, '来源清单.json'),
        JSON.stringify({
          version: 1,
          generatedAt: new Date().toISOString(),
          cwd: ws.cwd,
          sources: [{ path: '大肥鱼仓库/投递/另一条.txt', role: 'user-material', confirmed: true, group: '00', kind: 'file' }],
        }),
        'utf8',
      )
      // 台账里「被引用」被引用过 2 次
      fs.writeFileSync(
        path.join(logs, '引用历史.json'),
        JSON.stringify({
          version: 1,
          updatedAt: new Date().toISOString(),
          entries: [
            {
              key: `file:${kept}`,
              kind: 'file',
              label: '被引用.txt',
              path: kept,
              url: null,
              fingerprint: 'sha256:0000',
              firstSeenAt: new Date().toISOString(),
              lastSeenAt: new Date().toISOString(),
              times: 2,
            },
          ],
        }),
        'utf8',
      )

      // 一条引用了「被引用.txt」的条目
      const docsDir = ws.paths.docs
      fs.mkdirSync(docsDir, { recursive: true })
      fs.writeFileSync(
        path.join(docsDir, '世界观｜世界｜霜城.txt'),
        ['# 霜城', '', '简介：北方的一座城。', '', '详情：城主姓白。', '', '用户原文：', '大肥鱼仓库/投递/被引用.txt#1-3', ''].join('\n'),
        'utf8',
      )

      /* ① 历史来源放行：不再报 V9 error */
      const report = validateWorldbook(ws.context, { scope: 'chapter', strictness: 'normal' })
      const refErrors = (report.conflicts ?? []).filter((c) => c.code === 'SCAN_ERROR' && /V9/.test(String(c.message)))
      t.eq(refErrors.length, 0, '台账里有记录的来源不再报 V9（引用错误 0）')
      t.includes(JSON.stringify(report), '历史台账', '改为提示「在历史台账里确认过」')

      /* ② 清单收缩保护：replace 会丢引用来源 → 拒绝 */
      const scan = pipeline.scanSources(ws.context, {})
      const entries = (scan.inventory.entries ?? []).filter((e) => e.kind === 'file')
      t.eq(entries.length, 2, '扫描出两条来源')
      pipeline.confirmSelection(ws.context, { selected: entries.map((e) => e.id) })
      const manifest = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq((manifest.sources ?? []).length, 2, '先确认两条')

      const keepOnlyOther = entries.filter((e) => e.label === '另一条.txt').map((e) => e.id)
      let guarded = null
      try {
        pipeline.confirmSelection(ws.context, { selected: keepOnlyOther, replace: true })
      } catch (error) {
        guarded = error
      }
      t.eq(guarded?.code, 'INVALID_CONTENT', 'replace 会丢「被引用」的来源 → 拒绝（INVALID_CONTENT）')
      t.includes(String(guarded?.message ?? ''), '已被条目引用', '错误信息说清为什么拒绝')
      const after = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq((after.sources ?? []).length, 2, '被拒绝时清单没有被改写')

      // force:true 才是明确意图
      pipeline.confirmSelection(ws.context, { selected: keepOnlyOther, replace: true, force: true })
      const forced = JSON.parse(fs.readFileSync(path.join(logs, '来源清单.json'), 'utf8'))
      t.eq((forced.sources ?? []).length, 1, 'force:true 时才真的替换成 1 条')
    } finally {
      ws.cleanup()
    }
  },
}
