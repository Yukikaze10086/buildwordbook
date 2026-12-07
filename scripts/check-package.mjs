// 发布包自检（2026-12-04）：**不装 npm 也能算清 npm 会打出哪些文件**。
//
// 为什么要有它：本机没有 npm（`npm pack --dry-run` 跑不了），而 `files` 白名单一旦写错，
// 症状只在用户 `dsh plugin add` 之后才出现（2.1.0 就漏过 `src/`，装完直接 ERR_MODULE_NOT_FOUND）。
// 这里按 npm 的规则复算一遍：files 白名单（目录展开）→ 逐条 `!` 排除 → 再加上 npm 永远
// 会带的 package.json / README* / LICENSE* / main 入口，然后校验必需项、禁入项与体积。
//
// 用法：node scripts/check-package.mjs [--verbose]
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const verbose = process.argv.includes('--verbose')

const problems = []
const fail = (message) => problems.push(message)

/* ── ① npm 的文件集合 ───────────────────────────────────────────── */

const toPosix = (p) => p.split(path.sep).join('/')
const globToRegExp = (pattern) => {
  let out = ''
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*' && pattern[i + 1] === '*') {
      out += '.*'
      i += 1
      if (pattern[i + 1] === '/') i += 1
    } else if (ch === '*') out += '[^/]*'
    else if (ch === '?') out += '.'
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(toPosix(path.relative(ROOT, full)))
  }
  return out
}

function expand(entry) {
  const full = path.join(ROOT, entry)
  if (!fs.existsSync(full)) return []
  const stat = fs.statSync(full)
  if (stat.isDirectory()) return walk(full)
  return [toPosix(entry)]
}

const negations = []
const positives = []
for (const entry of pkg.files ?? []) {
  if (entry.startsWith('!')) negations.push(globToRegExp(entry.slice(1)))
  else positives.push(entry)
}

const included = new Set()
for (const entry of positives) {
  const files = expand(entry)
  if (files.length === 0) fail(`files 里的「${entry}」在磁盘上不存在（npm 会静默丢掉它）`)
  for (const file of files) included.add(file)
}

// npm 永远会带的：package.json / README* / LICENSE* / main 入口
const always = ['package.json']
for (const name of fs.readdirSync(ROOT)) {
  if (/^(readme|license|licence)(\..*)?$/i.test(name)) always.push(name)
}
if (typeof pkg.main === 'string') always.push(pkg.main.replace(/^\.\//, ''))
for (const file of always) {
  if (fs.existsSync(path.join(ROOT, file))) included.add(file)
}

const kept = [...included]
  .filter((file) => !negations.some((re) => re.test(file)))
  .sort()

/* ── ② 必需项 ───────────────────────────────────────────────────── */

const required = [
  'package.json',
  'index.js',
  'client.js',
  'dist/index.mjs',
  'cordis.patch.yml',
  'icon.svg',
  'README.md',
  'README.zh.md',
  'LICENSE',
  'AGENTS.md',
  '插件说明.md',
  '常见问题.md',
  '安装说明.md',
  'skills/worldbook/SKILL.md',
  'locale/zh.json',
  'locale/en.json',
  'docs/DETAIL.md',
  'docs/DETAIL.zh.md',
  'test/run.mjs',
]
for (const file of required) {
  if (!kept.includes(file)) fail(`发布包缺必需文件：${file}`)
}

// 目录至少要带够（合并后 src 是 59 个模块；掉一个就是一个 NOT_FOUND）
const srcModules = kept.filter((file) => file.startsWith('src/') && file.endsWith('.mjs')).length
if (srcModules < 50) fail(`src/ 只打进了 ${srcModules} 个 .mjs（合并后应为 59 上下）`)

/* ── ③ 禁入项 ───────────────────────────────────────────────────── */

const forbidden = [
  { test: (f) => f.startsWith('test/.tmp-'), why: '测试临时目录不能进包' },
  { test: (f) => f.startsWith('node_modules/'), why: 'node_modules 不能进包' },
  { test: (f) => f.startsWith('_tmp/') || f.startsWith('_backup/'), why: '临时/备份目录不能进包' },
  { test: (f) => f.startsWith('.git/'), why: '.git 不能进包' },
  { test: (f) => /\.bak-|\.tmp-/.test(f), why: '备份/临时文件不能进包' },
  { test: (f) => f.startsWith('docs/代码解析.md'), why: '内部文档按 files 排除' },
  { test: (f) => f.startsWith('docs/守卫总表.md'), why: '内部文档按 files 排除' },
]
for (const file of kept) {
  for (const rule of forbidden) {
    if (rule.test(file)) fail(`${rule.why}：${file}`)
  }
}

/* ── ④ 清单字段 ─────────────────────────────────────────────────── */

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(String(pkg.version))) fail(`version 不是合法 semver：${pkg.version}`)
if (!pkg.description || pkg.description.length < 30) fail('description 太短（市场/npm 都会展示它）')
if (!pkg.license) fail('缺 license 字段')
if (!pkg.repository?.url) fail('缺 repository（npm 页面与目录站的 npm 映射都靠它）')
if (!pkg.engines?.dsh) fail('缺 engines.dsh（市场按它判兼容性）')
if (!pkg.dsh?.bundle?.patch) fail('缺 dsh.bundle.patch（市场收录的硬条件）')
if (pkg.dsh?.bundle?.patch && !fs.existsSync(path.join(ROOT, pkg.dsh.bundle.patch))) fail(`dsh.bundle.patch 指向的文件不存在：${pkg.dsh.bundle.patch}`)
if (typeof pkg.main === 'string' && !fs.existsSync(path.join(ROOT, pkg.main))) fail(`main 指向的文件不存在：${pkg.main}`)
for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
  if (typeof target === 'string' && !target.includes('*') && !fs.existsSync(path.join(ROOT, target))) {
    fail(`exports["${subpath}"] 指向的文件不存在：${target}`)
  }
}
if (pkg.icon) {
  const iconFile = path.join(ROOT, pkg.icon)
  if (!fs.existsSync(iconFile)) fail(`icon 指向的文件不存在：${pkg.icon}`)
  else if (fs.statSync(iconFile).size > 256 * 1024) fail(`icon 超过 256 KiB：${pkg.icon}`)
}
if (!pkg.publishConfig?.access) fail('缺 publishConfig.access（公开包应为 "public"）')

/* ── ⑤ 体积 ─────────────────────────────────────────────────────── */

const bytes = kept.reduce((sum, file) => sum + fs.statSync(path.join(ROOT, file)).size, 0)
const byDir = new Map()
for (const file of kept) {
  const dir = file.includes('/') ? file.slice(0, file.indexOf('/')) : '(root)'
  byDir.set(dir, (byDir.get(dir) ?? 0) + fs.statSync(path.join(ROOT, file)).size)
}

console.log(`发布包：${kept.length} 个文件 / ${(bytes / 1024).toFixed(1)} KB`)
for (const [dir, size] of [...byDir.entries()].sort((a, b) => b[1] - a[1])) {
  console.log(`  ${dir.padEnd(12)} ${(size / 1024).toFixed(1)} KB`)
}
if (verbose) {
  for (const file of kept) console.log(`  · ${file}`)
}

if (problems.length > 0) {
  console.error(`\n✗ 发布包自检不通过（${problems.length} 项）：`)
  for (const problem of problems) console.error(`  · ${problem}`)
  process.exit(1)
}
console.log('\n✓ 发布包自检通过（文件清单 / 必需项 / 禁入项 / manifest 字段 / 体积）')
