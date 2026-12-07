// r37：客户端动作面守卫（2026-12-07 P0）。
//
// 12-02 的事故：客户端发 `merge_docs` / `export_docs`，服务端动作表里没有，
// 用户点「刷新世界书」「重新生成」只得到一条红字。当时的建议是：
// **把"client 发出的 action ⊆ 服务端认的 action"做成守卫**，而不是靠人眼。
//
// 这里只做静态抽取（不启动面板）：
//   · 找 client.js 里 `send('x')` / `run('x')` / `produce('x')` 的字面量首参；
//   · 每个名字必须能被 coreActionOf() 认，或在 PIPELINE_ALIASES 里；
//   · 动态的 `send(action, extra)` 由 `run('x')` 的调用点覆盖，抽不到字面量就忽略。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PIPELINE_ALIASES, coreActionOf } from '../../src/server/panel-legacy.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')

/** 去掉块注释与整行注释；不做字符串级解析，够用且不会误伤 URL 里的 `//`。 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n')
}

export const suite = {
  name: 'r37/客户端动作面（client 发出的动作 ⊆ 服务端动作表）',
  layer: 'panel',
  kind: 'new',
  batch: 'R37',
  async run(t) {
    const source = fs.readFileSync(path.join(ROOT, 'client.js'), 'utf8')
    const code = stripComments(source)
    const matches = [...code.matchAll(/\b(?:send|run|produce)\s*\(\s*'([A-Za-z_][A-Za-z0-9_]*)'/g)].map((match) => match[1])
    const actions = [...new Set(matches)].sort()

    t.ok(actions.length >= 10, `解析到 ${actions.length} 个客户端动作字面量`)
    const ghosts = actions.filter((name) => !coreActionOf(name) && !PIPELINE_ALIASES[name])
    t.eq(ghosts, [], `客户端动作都能被服务端认（幽灵：${ghosts.join(', ') || '无'}）`)

    for (const critical of ['export', 'status', 'settings', 'scan', 'confirm', 'task']) {
      t.ok(actions.includes(critical), `关键动作 ${critical} 在客户端有调用点`)
    }
    t.eq(actions.includes('merge_docs'), false, '不再发旧动作 merge_docs（12-02 事故）')
    t.eq(actions.includes('export_docs'), false, '不再发旧动作 export_docs（12-02 事故）')
  },
}
