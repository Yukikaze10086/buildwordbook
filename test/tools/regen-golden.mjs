// 重生成 golden（r1 的回归基线）。
//
//   node test/tools/regen-golden.mjs            # 覆盖写 test/fixtures/golden/
//   node test/tools/regen-golden.mjs --check    # 只比对，不写盘；有差异就退出 1
//
// 这个脚本以前在仓库外的 _audit/regen-golden.mjs，和 r1 各写一份 build()，
// 于是 title / 渲染选项 / json 尾换行 / 扫描结果键位四处漂移 —— 单测红了，重生成也修不好。
// 现在两边共用 test/support/golden-build.mjs：想漂也漂不了。
import fs from 'node:fs'
import path from 'node:path'

import { GOLDEN_DIR, normalize, renderAll, ROOT } from '../support/golden-build.mjs'

const checkOnly = process.argv.includes('--check')

const rendered = renderAll()
const names = Object.keys(rendered)
const drift = []
const written = []

fs.mkdirSync(GOLDEN_DIR, { recursive: true })

for (const name of names) {
  const target = path.join(GOLDEN_DIR, name)
  const text = rendered[name]
  if (checkOnly) {
    let existing = null
    try {
      existing = fs.readFileSync(target, 'utf8')
    } catch {
      existing = null
    }
    if (existing === null) drift.push(`${name}：golden 不存在`)
    else if (normalize(existing) !== normalize(text)) drift.push(`${name}：与当前实现不一致`)
    continue
  }
  fs.writeFileSync(target, text, 'utf8')
  written.push(name)
}

if (checkOnly) {
  if (drift.length > 0) {
    console.error(`✗ golden 已过期（${drift.length}/${names.length}）：`)
    for (const item of drift) console.error(`  · ${item}`)
    console.error('\n跑一次 \`node test/tools/regen-golden.mjs\` 重生成，并把差异和本次改动一起提交。')
    process.exit(1)
  }
  console.log(`✓ golden 与当前实现一致（${names.length} 个文件）`)
  process.exit(0)
}

console.log(`✓ 已重生成 ${written.length} 个 golden 文件：`)
for (const name of written) {
  const bytes = Buffer.byteLength(rendered[name], 'utf8')
  console.log(`  · ${name}（${bytes} 字节）`)
}
console.log(`
目录：${path.relative(ROOT, GOLDEN_DIR)}`)
