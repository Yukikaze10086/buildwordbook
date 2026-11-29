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

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', '.git', '_tmp', '_backup', 'dist', 'test'].includes(entry.name)) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(mjs|js)$/.test(entry.name)) out.push(full)
  }
  return out
}

const files = [...walk(path.join(ROOT, 'src')), path.join(ROOT, 'index.js'), path.join(ROOT, 'client.js'), ...walk(path.join(ROOT, 'scripts'))]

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
