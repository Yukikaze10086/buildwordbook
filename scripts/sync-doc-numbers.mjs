// 文档数字同步（2026-12-03）：把**会漂的数字**从代码/测试结果算出来写回文档。
//
// 为什么要有它：`守卫总表` 写「122 文件」、`代码解析` 写「60 个模块」、`AGENTS` 写「19 个工具」——
// 这些数在每次合并/加套件后都会漂，靠人记得改是不现实的（历史上已经漂过 121/122/123 三个值）。
// 这里只处理**有唯一来源**的数字：
//   · 语法检查文件数   ← 与 check-syntax.mjs 同一套 walk
//   · src 模块数       ← 磁盘
//   · 工具数           ← src/tool-catalog.mjs
//   · 套件/断言数      ← test-results.json（没跑过测试就跳过这一项，不猜）
//
// 用法：
//   node scripts/sync-doc-numbers.mjs          # 就地修正
//   node scripts/sync-doc-numbers.mjs --check  # 只检查（CI 用；漂了就非零退出）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { syntaxFiles } from './check-syntax.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const CHECK = process.argv.includes('--check')

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const write = (rel, text) => fs.writeFileSync(path.join(ROOT, rel), text, 'utf8')

function countSrcModules() {
  let count = 0
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith('.mjs')) count += 1
    }
  }
  walk(path.join(ROOT, 'src'))
  return count
}

function countSections(file) {
  const text = read(file)
  return (text.match(/^## /gm) ?? []).length
}

async function countTools() {
  const mod = await import(new URL('../src/tool-catalog.mjs', import.meta.url).href)
  return mod.TOOL_CATALOG.length
}

function readTestTotals() {
  try {
    const json = JSON.parse(read('test-results.json'))
    return json?.totals ?? null
  } catch {
    return null
  }
}

const numbers = {
  syntaxFiles: syntaxFiles().length,
  modules: countSrcModules(),
  sections: countSections('docs/代码解析.md'),
  tools: await countTools(),
}

const edits = []
const plan = (file, pattern, replacement) => edits.push({ file, pattern, replacement })

// ① 代码解析：模块数与段落数
plan('docs/代码解析.md', /共 \d+ 个模块、\d+ 段/, `共 ${numbers.modules} 个模块、${numbers.sections} 段`)
// ② 守卫总表：语法检查文件数
plan('docs/守卫总表.md', /`check-syntax`（\d+ 文件）/, `\`check-syntax\`（${numbers.syntaxFiles} 文件）`)
// ③ AGENTS：工具数
plan('AGENTS.md', /共 \*\*\d+\*\* 个/, `共 **${numbers.tools}** 个`)

const changed = []
for (const edit of edits) {
  const text = read(edit.file)
  if (!edit.pattern.test(text)) continue
  const next = text.replace(edit.pattern, edit.replacement)
  if (next === text) continue
  changed.push({ file: edit.file, before: text.match(edit.pattern)?.[0], after: edit.replacement })
  if (!CHECK) write(edit.file, next)
}

const totals = readTestTotals()
if (totals) {
  console.log(`套件 ${totals.suites} / 断言 ${totals.assertions}（test-results.json，仅供参考；文档里不写死这两个数）`)
}

if (changed.length === 0) {
  console.log(`✓ 文档数字一致（模块 ${numbers.modules} / 语法文件 ${numbers.syntaxFiles} / 工具 ${numbers.tools} / 段落 ${numbers.sections}）`)
  process.exit(0)
}

if (CHECK) {
  console.error('✗ 文档数字已漂：')
  for (const item of changed) console.error(`  · ${item.file}: ${item.before} → ${item.after}`)
  console.error('  跑 `node scripts/sync-doc-numbers.mjs` 修正')
  process.exit(1)
}

console.log(`✓ 已同步 ${changed.length} 处：`)
for (const item of changed) console.log(`  · ${item.file}: ${item.before} → ${item.after}`)
