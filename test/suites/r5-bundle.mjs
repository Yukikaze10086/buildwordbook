// 发布产物守门（2026-11-27）：dist/index.mjs 必须能加载、能注册全部工具、能真的写读一条。
//
// 为什么需要它：源码测试跑的是 src/；发布物跑的是 dist/index.mjs。两者一旦失配
// （漏模块、import.meta 替换错、动态 import 断），症状只会在用户装包后出现 —— 这里提前拦住。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'
import { buildDist } from '../../scripts/build-dist.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

export const suite = {
  name: 'r5/发布产物（dist 单文件）',
  layer: 'infra',
  kind: 'new',
  batch: 'R5',
  async run(t) {
    /**
     * ① 现场构建（构建器纯 fs，不 spawn，沙箱里也能跑）。
     * 支持 `--no-build` / `WB_SKIP_BUILD=1`：只读安装的环境（用户机器上 dist 已就绪、
     * 但包目录只读或不想每次跑测试都重写 600KB）跳过重建，直接验现成的 dist。
     */
    const skipBuild = process.argv.includes('--no-build') || process.env.WB_SKIP_BUILD === '1'
    const outFile = path.join(ROOT, 'dist', 'index.mjs')
    if (skipBuild) {
      t.eq(fs.existsSync(outFile), true, '跳过构建：dist/index.mjs 已存在（--no-build）')
    } else {
      const summary = buildDist({ quiet: true })
      t.ok(summary.modules >= 40, `打包覆盖 ${summary.modules} 个模块`)
      t.ok(summary.bytes > 100 * 1024, `产物 ${(summary.bytes / 1024).toFixed(0)} KB`)
      t.eq(fs.existsSync(outFile), true, 'dist/index.mjs 已生成')
    }
    const text = fs.readFileSync(outFile, 'utf8')
    t.ok(!/^import\s+[\s\S]*?from\s+'\.\//m.test(text), '产物里没有残留的相对路径 import')
    t.includes(text, 'const __PLUGIN_URL', 'import.meta.url 已替换为 __PLUGIN_URL')

    // ② 能加载 + 能注册
    const mod = await import(`${pathToFileURL(outFile).href}?v=${Date.now()}`)
    t.eq(mod.name, 'worldbook', '入口导出 name')
    t.eq(typeof mod.apply, 'function', '入口导出 apply')
    t.eq(Array.isArray(mod.inject), true, '入口导出 inject')

    const ws = await makeWorkspace({ name: 'bundle-smoke' })
    try {
      const tools = new Map()
      const order = []
      const ctx = {
        logger: { info() {}, warn() {} },
        tools: { register(definition) { tools.set(definition.name, definition); order.push(definition.name) } },
        get dataDir() { return ws.dataDir },
        get skills() { throw new Error('cannot get property "skills" without inject') },
        sessions: {
          async get() {
            return { header: { id: ws.sessionId, cwd: ws.cwd } }
          },
        },
        inject(services, callback) {
          const scope = {}
          if (services.includes('skills')) {
            Object.defineProperty(scope, 'skills', {
              value: { registerProvider() {} },
              enumerable: true,
            })
          }
          if (services.every((name) => name === 'skills' || name === 'dataDir')) callback(scope)
        },
      }
      mod.apply(ctx, { dataDir: ws.dataDir, repoDir: '大肥鱼仓库', studioDir: '大肥鱼工作室' })

      t.eq(tools.size, 19, `发布物注册了 ${tools.size} 个工具（全部主名）`)
      for (const name of ['wb_brief', 'wb_write', 'wb_move', 'wb_status', 'wb_export_book', 'wb_validate']) {
        t.includes([...tools.keys()], name, `发布物含 ${name}`)
      }

      /**
       * ③ 走一遍 handler 链：发布物里的工具**真的能写读一条**。
       *
       * 2026-12-03 修：以前写成 `write.execute(ctx, args, at)` —— 签名是 `execute(args, exec)`，
       * 参数反了之后 ctx 被当参数、args 被当 exec，于是必然回 WORKSPACE_UNRESOLVED，
       * 而断言恰好期望这个错误 → **对任何实现都成立**，"发布物能跑"从未被验证过。
       */
      const at = { agent: { session: { header: { id: ws.sessionId, cwd: ws.cwd } } } }
      const write = tools.get('wb_write')
      t.eq(typeof write.execute, 'function', '发布物的工具带 execute')
      const made = await write.execute(
        {
          action: 'create',
          target: { category: 'species', name: '打包民' },
          markdown: '# 打包民\n简介：发布物自检。\n详情：真的写进去了。\n',
          reason: '发布物自检',
        },
        at,
      )
      t.eq(made?.ok, true, `发布物真的写得进去（${made?.ok === true ? 'ok' : made?.code}）`)
      t.ok(Boolean(made?.data?.sid), '写回执带 sid')
      const read = tools.get('wb_read')
      const back = await read.execute({ detail: 'full', name: '打包民', category: 'species' }, at)
      t.eq(back?.ok, true, '发布物读得回来')
      t.includes(String(back?.data?.markdown ?? ''), '真的写进去了', '读回的是刚写的正文')
    } finally {
      ws.cleanup()
    }
  },
}
