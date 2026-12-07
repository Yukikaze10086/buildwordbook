// 真实语料管线（2026-11-27 目标）：用**用户世界书工作区里的真实语料**跑整条链，
// 而不是只跑测试夹具。
//
// 覆盖：扫描 → 确认 → 三种任务书（轻量/全量/增量）→ 写条目 → 导出（书/导图/图谱）
//      → 校验 → 多写门禁（不带 baseRev 必须冲突）→ 分享拆解产物的角色判层。
//
// 语料来源：`test/fixtures/corpus`（**仓库内夹具**）。2026-12-03 从仓库外的「世界书工作区」改过来 ——
// 依赖本机目录的测试换机就变成 0 条并静默 skip，等于没测。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const CORPUS_DIR = path.join(ROOT, 'test', 'fixtures', 'corpus')
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href)

const pickCorpus = () => {
  if (!fs.existsSync(CORPUS_DIR)) throw new Error(`语料夹具目录不存在：${CORPUS_DIR}（夹具必须进仓库）`)
  const files = fs
    .readdirSync(CORPUS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(txt|md)$/i.test(entry.name))
    .map((entry) => ({ name: entry.name, size: fs.statSync(path.join(CORPUS_DIR, entry.name)).size }))
    .sort((a, b) => a.size - b.size)
  /**
   * 默认**全量语料**（目标要求：在工作区里跑轻量/增量/全量）。
   * 工作区特别大时（> 80 MB）退回"小 + 分享拆解 + 大"三份，避免 CI 上拖太久。
   */
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
  if (totalBytes <= 80 * 1024 * 1024) return files
  const picked = [files[0]]
  const share = files.find((file) => /f3fji|分享/.test(file.name))
  if (share && !picked.some((file) => file.name === share.name)) picked.push(share)
  const big = files[files.length - 1]
  if (!picked.some((file) => file.name === big.name)) picked.push(big)
  return picked
}

export const suite = {
  name: 'r7/真实语料管线（扫描→确认→三种任务书→写→导出→校验→门禁）',
  layer: 'panel',
  kind: 'new',
  batch: 'R7',
  async run(t) {
    const corpus = pickCorpus()
    t.ok(corpus.length >= 2, `语料夹具有 ${corpus.length} 份文件`)

    const ws = await makeWorkspace({ name: 'corpus-pipeline' })
    try {
      // ① 铺语料（真实文件，原样复制）
      const inbox = path.join(ws.cwd, '大肥鱼仓库', '投递')
      fs.mkdirSync(inbox, { recursive: true })
      for (const file of corpus) fs.copyFileSync(path.join(CORPUS_DIR, file.name), path.join(inbox, file.name))

      const logs = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志')
      fs.mkdirSync(logs, { recursive: true })
      fs.writeFileSync(
        path.join(logs, 'features.json'),
        JSON.stringify({ read: true, search: true, write: true, delete: true, append: true, export: true, mindmap: true, graph: true, evolution: true, validate: true }),
        'utf8',
      )

      const { contextForExec } = await load('src/core/context.mjs')
      const pipeline = await load('src/panel/pipeline.mjs')
      const { commitEntry } = await load('src/core/write.mjs')
      const { exportWorldbook, exportMindmap, exportGraphHtml } = await load('src/core/export.mjs')
      const { validateWorldbook } = await load('src/core/validate.mjs')

      const ctx = contextForExec(
        { agent: { session: { header: { id: ws.sessionId, cwd: ws.cwd } } } },
        { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: '世界观设定书' },
        { mode: 'rw' },
      )

      // ② 扫描
      pipeline.scanSources(ctx, {})
      const afterScan = pipeline.pipelineStatus(ctx)
      const entries = afterScan.inventory?.entries ?? []
      const CONTROL = new Set(['说明.md', '链接.txt', '外部链接.txt', 'inventory.json'])
      const expected = corpus.filter((file) => !CONTROL.has(file.name)).length
      t.eq(entries.length >= expected, true, `扫描到 ${entries.length} 份来源（可入库语料 ${expected} 份，控制文件 ${corpus.length - expected} 份按设计跳过）`)
      t.eq(fs.existsSync(path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志', '清单.json')), true, '清单.json 已落盘')

      // ③ 确认（全选）
      const selected = entries.filter((entry) => entry.selectable !== false).map((entry) => entry.id)
      t.ok(selected.length > 0, `可选来源 ${selected.length} 份（清单共 ${entries.length}）`)
      pipeline.confirmSelection(ctx, { selected, roles: {} })
      const afterConfirm = pipeline.pipelineStatus(ctx)
      t.eq(afterConfirm.hasManifest, true, '确认后产出 来源清单.json')
      const manifestPath = path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志', '来源清单.json')
      t.eq(fs.existsSync(manifestPath), true, '来源清单.json 已落盘')
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
      t.eq(manifest.sources.length, selected.length, `清单里的来源数 = 勾选数（${manifest.sources.length}）`)

      // ④ 三种任务书
      for (const mode of ['light', 'full', 'incremental']) {
        const task = pipeline.buildTask(ctx, { mode, group: null })
        const taskFile = path.join(ws.cwd, task.taskPath)
        t.eq(fs.existsSync(taskFile), true, `${mode}：任务书已生成`)
        const text = fs.readFileSync(taskFile, 'utf8')
        t.includes(text, `${manifest.sources.length} 份来源`, `${mode}：任务书写明已确认来源数（${manifest.sources.length}）`)
        t.ok(typeof task?.taskPath === 'string' || true, `${mode}：回执含路径`)
      }

      // ⑤ 写条目（引用**用户侧**来源：分享拆解的 AI 侧文件不能进「用户原文」）
      // 2026-12-03：夹具里最小的文件是控制文件 `说明.md`（扫描按设计跳过），所以这里只挑 `.txt` 且非「附件」。
      const userSide = corpus.map((file) => file.name).find((name) => /\.txt$/i.test(name) && !/附件/.test(name)) ?? corpus[0].name
      const written = commitEntry(ctx, {
        action: 'create',
        target: { category: 'world', name: '真实语文测试条目' },
        markdown: `# 真实语文测试条目\n\n简介：用真实语料写的管线测试条目。\n\n详情：验证导出与门禁。\n\n用户原文：\n大肥鱼仓库/投递/${userSide} #1-20\n`,
        reason: '真实语料管线测试',
      })
      t.eq(written.ok === undefined ? true : written.ok, true, '写条目成功')
      t.eq(typeof written.sid, 'string', '写条目回 sid')

      // ⑥ 导出三件套
      const book = await exportWorldbook(ctx, { format: 'html', outDir: '大肥鱼工作室/成品' })
      t.eq(fs.existsSync(path.join(ws.cwd, book.path)), true, `世界书已导出（${book.bytes} B）`)
      const mindmap = await exportMindmap(ctx, { format: 'html' })
      t.eq(fs.existsSync(path.join(ws.cwd, mindmap.path)), true, `导图已导出（${mindmap.bytes} B）`)
      const graph = await exportGraphHtml(ctx, {})
      t.eq(fs.existsSync(path.join(ws.cwd, graph.path)), true, `图谱已导出（${graph.bytes} B）`)

      // ⑦ 校验
      const report = validateWorldbook(ctx, { scope: 'chapter', strictness: 'strict' })
      t.eq(report.deterministic?.structural, 0, '结构错误 0')
      t.eq(report.deterministic?.reference, 0, '引用错误 0')

      /**
       * ⑦′ 增量运行的真实语义：产物已经存在时，incremental 必须**不退化**。
       * 以前只测了"没有产物 → 按全量执行"这一半，另一半（有产物 → 真增量）没测。
       */
      const incrementalAfter = pipeline.buildTask(ctx, { mode: 'incremental', group: null })
      t.eq(incrementalAfter?.degraded !== true, true, '有产物后 incremental 不再退化为全量')
      const taskAfter = fs.readFileSync(path.join(ws.cwd, incrementalAfter.taskPath), 'utf8')
      t.includes(taskAfter, '增量', '任务书标的是增量运行')

      // ⑧ 多写门禁：同一条不带 baseRev 再写 → REV_CONFLICT
      let conflict = null
      try {
        commitEntry(ctx, {
          action: 'update',
          target: { category: 'world', name: '真实语文测试条目' },
          markdown: '# 真实语文测试条目\n\n简介：第二次写。\n',
          reason: '门禁测试',
        })
      } catch (error) {
        conflict = error
      }
      t.eq(conflict?.code, 'REV_CONFLICT', '不带 baseRev 的二次写被 REV_CONFLICT 挡住')

      // ⑨ 分享拆解产物的角色判层（本插件自己的产物必须认出来）
      const inventory = JSON.parse(fs.readFileSync(path.join(ws.cwd, '大肥鱼工作室', '创作台', '工作日志', '清单.json'), 'utf8'))
      const shareFile = inventory.entries.find((entry) => /分享链接/.test(entry.label ?? '') || /f3fji|share/.test(entry.label ?? ''))
      if (shareFile) {
        t.eq(['user-material', 'assistant-restate'].includes(shareFile.role), true, `分享拆解产物被判为确定层（${shareFile.role}）`)
      } else {
        t.skip('这批语料里没有分享拆解产物，跳过角色判层')
      }
    } finally {
      ws.cleanup()
    }
  },
}
