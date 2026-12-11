#!/usr/bin/env node
// P17 收尾：把 profile 里 2.0 时代的依赖键改名成 `dsh-buildwordbook`。
//
// 用法：
//   node scripts/migrate-profile-name.mjs [--profile <dir>]           # 预演（默认）
//   node scripts/migrate-profile-name.mjs [--profile <dir>] --apply   # 真改
//
// 默认 profile 目录：$DSH_PROFILE_DIR，否则 ~/.dsh/profiles/desktop。
// 只改 dependencies / devDependencies / optionalDependencies 里的**键名**，spec 原样保留。
//
// ⚠️ 2026-12-12 修：`8e74538`（全仓改名 dsh-buildwordbook）把本文件的 OLD / NEW 一起替换成了
// `buildwordbook`，于是 OLD === NEW，整个脚本退化成空操作（预演永远回「没有需要改的键」）。
// 这里恢复本意，并把三个历史名字一并覆盖：
//   dsh-worldbook / @local/dsh-worldbook  —— 2.0 的包名
//   dsh-build-worldbook                   —— 改名过程中的中间名
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const LEGACY = ['dsh-worldbook', '@local/dsh-worldbook', 'dsh-build-worldbook']
const NEW = 'dsh-buildwordbook'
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
  for (const old of LEGACY) {
    if (Object.prototype.hasOwnProperty.call(deps, old) && !Object.prototype.hasOwnProperty.call(deps, NEW)) {
      plan.push({ section, old, spec: deps[old] })
    }
  }
}

if (plan.length === 0) {
  console.log(`✓ profile 里没有需要改的旧依赖键（${file}）`)
  process.exit(0)
}

console.log(`profile：${file}`)
for (const item of plan) console.log(`  ${item.section}: "${item.old}" → "${NEW}"（spec ${item.spec}）`)

if (!apply) {
  console.log('预演完成；加 --apply 才真正写入。写完后跑一次 `pnpm -C <profile> install` 或重启 DSH。')
  process.exit(0)
}

for (const item of plan) {
  const deps = pkg[item.section]
  const next = {}
  for (const [key, value] of Object.entries(deps)) next[key === item.old ? NEW : key] = value
  pkg[item.section] = next
}
fs.writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
console.log('已写入；接着跑 `pnpm -C <profile> install` 让 link 生效，再重启 DSH。')
