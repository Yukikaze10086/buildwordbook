// R29：两条产品承诺（2026-12-02 立，2026-12-03 按 I6 改写）。
//
// 承诺 A：**删掉库，正文一条不少**；但结构（别名/关系/时间线/台账）会丢，且必须**被看见**
//   （`STRUCTURE_LOST` + `wb_status.structure`）。做法：写一条 → 删整个 `.db`（连 -wal/-shm）
//   → 新上下文再读，正文必须还在、警告必须出现。
//
// 承诺 B：「零 token」链路——扫描/确认/任务书/校验/导出全在本地完成，
//   这条链路上任何一次网络/LLM 调用都会让承诺失效。用静态 import 白名单钉死。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const load = (rel) => import(`file:///${path.join(ROOT, rel).replace(/\\/g, '/')}`)

export const suite = {
  name: 'r29/产品承诺（删库只丢结构且可见 · 零 token 链路）',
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
      const { closeAllStores } = await load('src/store/index.mjs')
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

      /**
       * I6（2026-12-03）：承诺从「删库不丢条目」改成「正文可重建，**结构丢失必须可见**」。
       * 三条断言：① 正文可读（上一条）；② 回执带 STRUCTURE_LOST；③ status 记得住（刷新也看得见）。
       */
      const lost = (read?.warnings ?? []).find((item) => item?.code === 'STRUCTURE_LOST')
      t.ok(Boolean(lost), 'I6 重建那一次的回执带 STRUCTURE_LOST（不是静默重建）')
      t.match(String(lost?.message ?? ''), /别名|关系|台账/, 'I6 警告说清丢的是什么（别名/关系/台账）')
      t.eq(status?.structure?.state, 'lost', 'I6 wb_status.structure 记住"结构丢过"')
      t.ok(Boolean(status?.structure?.lostAt), 'I6 记了丢失时间（刷一次也不会消失）')
    } finally {
      ws.cleanup()
    }

    /* ── I9（2026-12-03）：导出快照必须与主库同一时刻 ─────────────── */
    // 旧实现是 checkpoint + copyFileSync：checkpoint 失败就静默裸拷，WAL 里最后几次提交会丢，
    // 而 integrity_check 照样 ok。现在走 VACUUM INTO，这里用"台账条数"把它钉住。
    const ws9 = await makeWorkspace({ name: 'r29-snapshot', docs: [], features: { write: true, append: true, export: true } })
    try {
      const { readEntry } = await load('src/core/read.mjs')
      const { appendText } = await load('src/core/append.mjs')
      const { exportWorldbook } = await load('src/core/export.mjs')
      const { STORE_FILE_NAME } = await load('src/workspace-layout.mjs')
      const { DatabaseSync } = await import('node:sqlite')
      const ctx = ws9.context
      fs.writeFileSync(
        path.join(ctx.paths.docs, '种族与生命｜快照.txt'),
        '# 快照\n简介：一。\n详情：二。\n用户原文：\n大肥鱼仓库/投递/稿子.txt\n> 原文。\n',
        'utf8',
      )
      const row = readEntry(ctx, { name: '快照', category: 'species' })
      appendText(ctx, { sid: row.ref.sid, markdown: '追加一。', reason: '追加一' })
      appendText(ctx, { sid: row.ref.sid, markdown: '追加二。', reason: '追加二' })
      exportWorldbook(ctx, { format: 'json', outDir: '大肥鱼工作室/成品库' })
      const snap = path.join(ctx.paths.results, '_store', STORE_FILE_NAME)
      t.eq(fs.existsSync(snap), true, 'I9 导出时落了一份本组库快照')
      const mainCount = Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n)
      const snapDb = new DatabaseSync(snap)
      const snapCount = Number(snapDb.prepare('SELECT COUNT(*) AS n FROM revisions').get().n)
      snapDb.close()
      t.ok(mainCount >= 2, `I9 主库有 ${mainCount} 条台账（两次追加各一条）`)
      t.eq(snapCount, mainCount, 'I9 快照里的台账条数与主库一致（VACUUM INTO 同一时刻）')
    } finally {
      ws9.cleanup()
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
