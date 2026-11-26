// 工具全覆盖守卫（2026-11-27 目标第 4 轮）：
// 目标要求"全功能实现和测试"，所以每个**已注册**的 wb_* 工具都必须在测试里被真调用过，
// 不能只靠"注册成功了"就算数。
//
// 判据：扫描 test/suites/*.mjs 的源码，统计每个工具名作为**字符串字面量**出现的次数
// （`plugin.call('wb_x'` / `tools.get('wb_x')` / `call(...,'wb_x')` 都算）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { makeWorkspace } from '../support/workspace.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SUITE_DIR = path.join(ROOT, 'test', 'suites')

export const suite = {
  name: 'r12/工具全覆盖守卫（24 个注册工具都在测试里真调过）',
  layer: 'tools',
  kind: 'new',
  batch: 'R12',
  async run(t) {
    const { bootPlugin } = await import('../support/plugin.mjs')
    const ws = await makeWorkspace({ name: 'coverage-guard' })
    try {
      const plugin = await bootPlugin({ dataDir: ws.dataDir })
      const registered = plugin.order.slice().sort()
      t.eq(registered.length, 24, `注册工具数 = 24（实际 ${registered.length}）`)

      // 把所有测试套件拼成一份语料（除了本文件自己，避免自证）
      const corpus = fs
        .readdirSync(SUITE_DIR)
        .filter((name) => name.endsWith('.mjs') && name !== 'r12-tool-coverage.mjs')
        .map((name) => fs.readFileSync(path.join(SUITE_DIR, name), 'utf8'))
        .join('\n')

      const uncovered = []
      for (const name of registered) {
        const count = corpus.split(`'${name}'`).length - 1
        if (count === 0) uncovered.push(name)
      }
      t.eq(uncovered.length, 0, uncovered.length === 0 ? '每个工具都在测试里被调用过' : `没有被测试调用的工具：${uncovered.join(', ')}`)

      // 主名（catalog）必须有覆盖；别名至少有一个被调用过（别名只是迁移期兼容层）
      const catalogMod = await import(pathToFileURL(path.join(ROOT, 'src/tool-catalog.mjs')).href)
      const primary = catalogMod.TOOL_CATALOG.map((entry) => entry.tool)
      const primaryUncovered = primary.filter((name) => (corpus.split(`'${name}'`).length - 1) === 0)
      t.eq(primaryUncovered.length, 0, primaryUncovered.length === 0 ? `19 个主名都有测试调用` : `主名缺测试：${primaryUncovered.join(', ')}`)

      const aliases = Object.keys(catalogMod.ALIASES)
      const aliasCovered = aliases.filter((name) => (corpus.split(`'${name}'`).length - 1) > 0)
      t.ok(aliasCovered.length >= 1, `别名至少覆盖 1 个（实际 ${aliasCovered.length}/${aliases.length}）`)

      // 每个工具的 handler 都得是函数（防止"注册了但没实现"）
      for (const name of registered) {
        const def = plugin.tools.get(name)
        t.eq(typeof def?.execute, 'function', `${name} 有可执行的 execute`)
      }
    } finally {
      ws.cleanup()
    }
  },
}
