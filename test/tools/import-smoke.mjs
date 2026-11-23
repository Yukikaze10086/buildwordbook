// 冒烟：把 src 下每个 .mjs 都 import 一次，确认没有断的 import 边。
// 用法：node test/tools/import-smoke.mjs
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', '..')
const SRC = path.join(ROOT, 'src')

function walk(dir) {
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.name.endsWith('.mjs')) out.push(full)
  }
  return out.sort()
}

let failed = 0
for (const file of walk(SRC)) {
  const rel = path.relative(ROOT, file)
  try {
    const mod = await import(pathToFileURL(file).href)
    const names = Object.keys(mod).length
    console.log(`ok   ${rel} (${names} exports)`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${rel}\n     ${error.message}`)
  }
}
console.log(failed === 0 ? '\n全部 import 通过' : `\n${failed} 个模块 import 失败`)
process.exit(failed === 0 ? 0 : 1)
