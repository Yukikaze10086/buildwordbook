// 发布产物守门（2026-11-27）：dist/index.mjs 必须能加载、能注册全部工具、能真的写读一条。
//
// 为什么需要它：源码测试跑的是 src/；发布物跑的是 dist/index.mjs。两者一旦失配
// （漏模块、import.meta 替换错、动态 import 断），症状只会在用户装包后出现 —— 这里提前拦住。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeWorkspace, docText } from '../support/workspace.mjs'
import { buildDist } from '../../scripts/build-dist.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

export const suite = {
  name: 'r5/发布产物（dist 单文件）',
  layer: 'infra',
  kind: 'new',
  batch: 'R5',
  async run(t) {
    // ① 现场构建（构建器纯 fs，不 spawn，沙箱里也能跑）
    const summary = buildDist({ quiet: true })
    t.ok(summary.modules >= 40, `打包覆盖 ${summary.modules} 个模块`)
    t.ok(summary.bytes > 100 * 1024, `产物 ${(summary.bytes / 1024).toFixed(0)} KB`)

    const outFile = path.join(ROOT, 'dist', 'index.mjs')
    t.eq(fs.existsSync(outFile), true, 'dist/index.mjs 已生成')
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

      t.eq(tools.size, 24, `发布物注册了 ${tools.size} 个工具（19 主名 + 5 别名）`)
      for (const name of ['wb_brief', 'wb_write', 'wb_move', 'wb_status', 'wb_export_book', 'wb_validate']) {
        t.includes([...tools.keys()], name, `发布物含 ${name}`)
      }

      /**
       * ③ 走一遍 handler 链：发布物里的工具**真的能被执行**。
       * 这里不重复搭工作区（那是源码套件的活），只验证打包后
       * "定义 → execute → 上下文 → 错误信封"整条链没断：
       * 缺工作区时应当回**结构化**的 WORKSPACE_UNRESOLVED，而不是抛异常/返回 undefined。
       */
      const at = { agent: { session: { header: { id: ws.sessionId, cwd: ws.cwd } } } }
      const write = tools.get('wb_write')
      t.eq(typeof write.execute, 'function', '发布物的工具带 execute')
      const attempted = await write.execute(ctx, { action: 'create', target: { category: 'species', name: '打包民' }, markdown: docText({ title: '打包民', detail: 'x' }), reason: '发布物自检' }, at)
      t.eq(attempted?.ok, false, '执行链跑通（无工作区时不会误报成功）')
      t.eq(attempted?.code, 'WORKSPACE_UNRESOLVED', `错误以结构化信封返回（${attempted?.code}）`)
    } finally {
      ws.cleanup()
    }
  },
}
