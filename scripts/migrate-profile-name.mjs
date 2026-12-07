#!/usr/bin/env node
// P17 收尾：把 profile 里 `dsh-worldbook` 的依赖键改名成 `dsh-build-worldbook`。
//
// 用法：
//   node scripts/migrate-profile-name.mjs [--profile <dir>]           # 预演（默认）
//   node scripts/migrate-profile-name.mjs [--profile <dir>] --apply   # 真改
//
// 默认 profile 目录：$DSH_PROFILE_DIR，否则 ~/.dsh/profiles/desktop。
// 只改 dependencies / devDependencies / optionalDependencies 里的**键名**，spec 原样保留。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const OLD = 'dsh-worldbook'
const NEW = 'dsh-build-worldbook'
const argv = process.argv.slice(2)
const idx = argv.indexOf('--profile')
const profileDir = idx >= 0 ? argv[idx + 1] : process.env.DSH_PROFILE_DIR || path.join(os.homedir(), '.dsh', 'profiles', 'desktop')
const apply = argv.includes('--apply')

const file = path.join(profileDir, 'package.json')
if (!fs.existsSync(file)) {
  console.error(`找不到 profile 的 package.json：${file}`)
  process.exit(2)
}

const pkg = JSON.parse(fs.readFileSync(file, 'utf8'))
const sections = ['dependencies', 'devDependencies', 'optionalDependencies']
const plan = []
for (const section of sections) {
  const deps = pkg[section]
  if (!deps || typeof deps !== 'object') continue
  if (Object.prototype.hasOwnProperty.call(deps, OLD) && !Object.prototype.hasOwnProperty.call(deps, NEW)) {
    plan.push({ section, spec: deps[OLD] })
  }
}

if (plan.length === 0) {
  console.log(`✓ profile 里没有需要改的 \`${OLD}\` 依赖键（${file}）`)
  process.exit(0)
}

console.log(`profile：${file}`)
for (const item of plan) console.log(`  ${item.section}: "${OLD}" → "${NEW}"（spec ${item.spec}）`)

if (!apply) {
  console.log('预演完成；加 --apply 才真正写入。写完后跑一次 `pnpm -C <profile> install` 或重启 DSH。')
  process.exit(0)
}

for (const item of plan) {
  const deps = pkg[item.section]
  const next = {}
  for (const [key, value] of Object.entries(deps)) next[key === OLD ? NEW : key] = value
  pkg[item.section] = next
}
fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
console.log('已写入；接着跑 `pnpm -C <profile> install` 让 link 生效，再重启 DSH。')
