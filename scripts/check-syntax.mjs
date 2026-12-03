// 静态自检：逐个文件跑 `node --check`，不通过就非零退出。
//
// 为什么要有它：`pretest` 只重建 dist，语法错误要等某个套件 import 到那个文件才炸；
// 而 `prepack` 以前连测试都不跑（2.1.0 就因此把"面板迁移 100% 报错"发了出去）。
// 这里用 spawnSync + stdio:'ignore'（沙箱里不能捕获子进程管道输出）。
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * 以前这里把 `test` 也 skip 掉了，于是套件的语法错误要等 runner 逐个 import 时才炸 ——
 * 而 runner 是先删 test-results.json 再加载，炸了就只剩"没有结果文件"。
 * 2026-12-01 起把 test/ 也纳入：语法错在第一步就红。
 */
function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '_tmp', '_backup', 'dist', 'fixtures'].includes(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(mjs|js)$/.test(entry.name)) out.push(full)
  }
  return out
}

/** 语法检查覆盖哪些文件（sync-doc-numbers 复用同一份 walk，别再抄一遍）。 */
export function syntaxFiles() {
  return [
    ...walk(path.join(ROOT, 'src')),
    path.join(ROOT, 'index.js'),
    path.join(ROOT, 'client.js'),
    ...walk(path.join(ROOT, 'scripts')),
    ...walk(path.join(ROOT, 'test')),
  ]
}

const files = syntaxFiles()

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
const failures = []
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'ignore' })
  if (result.status !== 0) failures.push(path.relative(ROOT, file))
}

if (failures.length > 0) {
  console.error(`✗ ${failures.length} 个文件语法检查不通过：`)
  for (const file of failures) console.error(`  · ${file}`)
  process.exit(1)
}
console.log(`✓ ${files.length} 个文件语法检查通过`)
}
