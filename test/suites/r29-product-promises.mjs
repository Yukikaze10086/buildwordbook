// R29：补两个“已知缺口”的守卫（2026-12-02，守卫总表 §已知缺口 3、4）。
//
// 缺口 3：「删掉库，设定一条不少」——插件最核心的产品承诺，却一直没有断言。
//   做法：写一条 → 删掉整个 `.db`（连 -wal/-shm）→ 新上下文再读，正文必须还在。
//
// 缺口 4：「零 token」链路——扫描/确认/任务书/校验/导出全在本地完成，
//   这条链路上任何一次网络/LLM 调用都会让承诺失效。用静态 import 白名单钉死。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(`file:///${path.join(ROOT, rel).replace(/\\/g, '/')}`)

export const suite = {
  name: 'r29/两条产品承诺（删库不丢条目 · 零 token 链路）',
  layer: 'core',
  kind: 'new',
  batch: 'R29',
  async run(t) {
    /* ── 缺口 3：删掉库，设定一条不少 ─────────────────────────── */
    const { makeWorkspace } = await import('../support/workspace.mjs')
    const ws = await makeWorkspace({
      name: 'r29-drop-db',
      docs: [],
      features: { read: true, search: true, write: true, delete: true, append: true, export: true },
    })
    try {
      const { contextForExec } = await load('src/core/context.mjs')
      const { commitEntry } = await load('src/core/write.mjs')
      const { invokeTool } = await load('src/tools/impl.mjs')
      const { closeAllStores } = await load('src/store/open.mjs')
      const makeCtx = (sid) =>
        contextForExec(
          { agent: { session: { header: { id: sid, cwd: ws.cwd } } } },
          { dataDir: ws.dataDir, cwd: ws.cwd, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室', title: 'x' },
          { mode: 'rw' },
        )

      const ctx1 = makeCtx('drop-db')
      const made = commitEntry(ctx1, {
        action: 'create',
        target: { category: 'species', name: '存活' },
        markdown: '# 存活\n简介：没有库也要读得到。\n详情：正文是唯一真相。\n',
        reason: '验证删库不丢条目',
      })
      t.ok(Boolean(made.sid), '先建一条条目')

      const storeFile = ctx1.paths.store
      t.eq(fs.existsSync(storeFile), true, '库文件确实存在（建条目时落盘）')
      // Windows 上删不掉被进程打开的库：先关连接（这也是"删库"这个动作的真实前提）
      closeAllStores()
      for (const side of ['', '-wal', '-shm']) {
        try {
          fs.rmSync(storeFile + side, { force: true })
        } catch {
          /* 不存在就算了 */
        }
      }
      t.eq(fs.existsSync(storeFile), false, '库（含 -wal/-shm）已被删掉')

      // 新上下文：库没了要能重建，并且从 txt 把条目收回来
      const ctx2 = makeCtx('drop-db')
      const read = await invokeTool(
        ctx2,
        'wb_read',
        { detail: 'full', name: '存活', category: 'species' },
        { agent: { session: { header: { id: 'drop-db', cwd: ws.cwd } } } },
      )
      t.ok(Boolean(read), '删库之后仍然读得到条目（wb_read 触发对账重建）')
      t.match(String(read?.markdown ?? ''), /没有库也要读得到/, '读到的是正文原文，不是空壳')

      const status = await invokeTool(ctx2, 'wb_status', {}, { agent: { session: { header: { id: 'drop-db', cwd: ws.cwd } } } })
      t.ok(Number(status?.counts?.entries ?? 0) >= 1, '重建后的索引里条目数 ≥ 1（不是 0）')
    } finally {
      ws.cleanup()
    }

    /* ── 缺口 4：零 token 链路的 import 白名单 ──────────────────── */
    // 这些模块参与「扫描 → 确认 → 任务书 → 校验 → 导出」，全程必须本地完成。
    const TOKEN_FREE = [
      'src/panel/pipeline.mjs',
      'src/panel/manifest-sources.mjs',
      'src/panel-settings.mjs',
      'src/core/export.mjs',
      'src/core/validate.mjs',
      'src/core/status.mjs',
      'src/core/sources.mjs',
      'src/shortdoc.mjs',
      'src/mindmap.mjs',
      'src/docs-to-worldbook.mjs',
    ]
    const BANNED = [
      [/from\s+['"](?:node:)?https?(?!-)/, 'http/https 模块'],
      [/\bfetch\s*\(/, '直接 fetch'],
      [/from\s+['"](?:@deepseek-ai\/)?dsh-llm/, 'LLM 服务'],
      [/\bopenai\b|\banthropic\b|\bchat\/completions\b/, '模型调用'],
    ]
    for (const rel of TOKEN_FREE) {
      const text = fs.readFileSync(path.join(ROOT, rel), 'utf8')
      for (const [re, label] of BANNED) {
        t.eq(re.test(text), false, `${rel} 不含 ${label}（零 token 链路）`)
      }
    }
  },
}
