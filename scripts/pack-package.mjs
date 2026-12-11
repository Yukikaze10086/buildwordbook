#!/usr/bin/env node
// `node scripts/pack-package.mjs [--out <dir>]`
//
// 本机没有 npm，`npm pack` 跑不了。这里按 npm 的 `files` 规则复算文件清单（与
// `scripts/check-package.mjs` 同一套：白名单展开 → `!` 排除 → 再加 package.json/README/LICENSE/main），
// 然后自己写一个 ustar + gzip 的 .tgz。包名与版本取自 package.json。
//
// 两条硬规矩（2026-12-12 修，市场 PR #21645 held: author 就是踩在这里）：
//   1. 所有条目必须挂在单一顶层目录 `package/` 下 —— npm/pnpm 解包按 strip:1 剥第一段，
//      平铺的包会把 package.json 剥没，`dsh plugin add` 直接失败；
//   2. 路径按 **字节** 算：ustar 的 name 字段 100 字节、prefix 字段 155 字节，且不能把多字节字符切开。
//      按字符数截断会把中文路径切成非法 UTF-8（旧版产物里满地 `docs/代码\346`）。
// 打完会自己读回来逐条核对，不合格就删产物并退出 1。
//
// 输出：<out>/<name>-<version>.tgz（默认 out = dist-pkg/），并打印 sha256 与体积。
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))

const argv = process.argv.slice(2)
const outIdx = argv.indexOf('--out')
const OUT_DIR = path.resolve(ROOT, outIdx >= 0 ? argv[outIdx + 1] : 'dist-pkg')

const toPosix = (p) => p.split(path.sep).join('/')
const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else out.push(toPosix(path.relative(ROOT, full)))
  }
  return out
}
const globToRegExp = (pattern) => {
  let out = ''
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*'
        i += 1
        if (pattern[i + 1] === '/') i += 1
      } else out += '[^/]*'
    } else if (ch === '?') out += '.'
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

const negatives = []
const positives = []
for (const entry of pkg.files ?? []) {
  if (entry.startsWith('!')) negatives.push(globToRegExp(entry.slice(1)))
  else positives.push(entry)
}
const included = new Set()
for (const entry of positives) {
  const full = path.join(ROOT, entry)
  if (!fs.existsSync(full)) continue
  if (fs.statSync(full).isDirectory()) for (const file of walk(full)) included.add(file)
  else included.add(toPosix(entry))
}
const always = ['package.json']
for (const name of fs.readdirSync(ROOT)) {
  // npm-packlist 规则 1：根目录的 readme / license / licence / copying / notice 一律带走
  if (/^(readme|license|licence|copying|notice)(\..*)?$/i.test(name)) always.push(name)
}
if (typeof pkg.main === 'string') always.push(pkg.main.replace(/^\.\//, ''))
for (const file of always) if (fs.existsSync(path.join(ROOT, file))) included.add(file)

// npm-packlist 规则 4/5：无论 files 怎么写都不进包的东西（.git / .npmrc / node_modules 属硬排除）
const HARD_EXCLUDE = [
  /(^|\/)\.git(\/|$)/,
  /(^|\/)\.npmrc$/,
  /(^|\/)node_modules(\/|$)/,
  /(^|\/)\.npmignore$/,
  /(^|\/)\.gitignore$/,
  /(^|\/)package-lock\.json$/,
  /(^|\/)npm-debug\.log$/,
  /(^|\/)\.DS_Store$/,
  /(^|\/)\.[^/]+\.swp$/,
  /(^|\/)\._[^/]*$/,
  /(^|\/)\.[^/]+\.orig$/,
]
const isHardExcluded = (file) => HARD_EXCLUDE.some((re) => re.test(file))

const selected = [...included].filter((file) => !negatives.some((re) => re.test(file)) && !isHardExcluded(file)).sort()
// package.json 排第一条：有些解包器只读第一个 header 判断包名与版本
const files = selected.includes('package.json') ? ['package.json', ...selected.filter((f) => f !== 'package.json')] : selected

/* ── 最小 ustar 写入 ── */
const PREFIX = 'package/' // npm/pnpm 只认单一顶层目录
const pad = (buf, size) => (buf.length >= size ? buf.subarray(0, size) : Buffer.concat([buf, Buffer.alloc(size - buf.length)]))

// ustar 头把路径拆成 name（≤100 字节）+ prefix（≤155 字节），按 '/' 切，不能切开多字节字符。
// 放不下就抛错：静默截断比打不出包更糟——上次就是这么把中文路径变成乱码的。
function splitName(entry) {
  if (Buffer.byteLength(entry, 'utf8') <= 100) return { prefix: '', name: entry }
  for (let i = entry.length - 1; i > 0; i -= 1) {
    if (entry[i] !== '/') continue
    const head = entry.slice(0, i)
    const tail = entry.slice(i + 1)
    if (!tail) continue
    if (Buffer.byteLength(head, 'utf8') <= 155 && Buffer.byteLength(tail, 'utf8') <= 100) return { prefix: head, name: tail }
  }
  throw new Error(`路径超出 ustar 上限（name ≤100B / prefix ≤155B），拒绝静默截断：${entry}`)
}

function header(entry, body, mtime) {
  const { prefix, name } = splitName(entry)
  const h = Buffer.alloc(512)
  const write = (value, offset, length) => {
    const buf = Buffer.from(value, 'utf8')
    buf.copy(h, offset, 0, Math.min(buf.length, length)) // 按字节截断，不是按字符数
  }
  write(name, 0, 100)
  write(prefix, 345, 155)
  write('0000644\0', 100, 8)
  write('0000000\0', 108, 8)
  write('0000000\0', 116, 8)
  write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12)
  write(`${Math.floor(mtime / 1000).toString(8).padStart(11, '0')}\0`, 136, 12)
  write('        ', 148, 8)
  write('0', 156, 1)
  write('ustar\0', 257, 6)
  write('00', 263, 2)
  write('root', 265, 32)
  write('root', 297, 32)
  let sum = 0
  for (const byte of h) sum += byte
  write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8)
  return h
}

// 打完读回来逐条核对：顶层前缀、名字是否合法 UTF-8、文件是否齐全。
function verifyTarball(tarBuf, expected) {
  const problems = []
  const entries = []
  const cstr = (buf) => {
    const z = buf.indexOf(0)
    return (z < 0 ? buf : buf.subarray(0, z)).toString('utf8')
  }
  let off = 0
  while (off + 512 <= tarBuf.length) {
    const h = tarBuf.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    const name = cstr(h.subarray(0, 100))
    const prefix = cstr(h.subarray(345, 500))
    const full = prefix ? `${prefix}/${name}` : name
    const size = parseInt(cstr(h.subarray(124, 136)) || '0', 8)
    if (!full.startsWith(PREFIX)) problems.push(`顶层不是 package/：${full}`)
    if (full.includes('\uFFFD')) problems.push(`名字被切断（非法 UTF-8）：${full}`)
    if (full.includes('\\')) problems.push(`条目里有反斜杠（tar 只认 /）：${full}`)
    if (full.startsWith('/') || full.split('/').includes('..')) problems.push(`条目是绝对路径或含 ..：${full}`)
    if (isHardExcluded(full.slice(PREFIX.length))) problems.push(`禁入项进了包：${full}`)
    entries.push(full)
    off += 512 + Math.ceil((Number.isFinite(size) ? size : 0) / 512) * 512
  }
  for (const file of expected) if (!entries.includes(`${PREFIX}${file}`)) problems.push(`缺文件：${file}`)
  if (entries.length !== expected.length) problems.push(`条目数不符：头里 ${entries.length} 条，清单 ${expected.length} 条`)
  return { entries, problems }
}


const chunks = []
let totalBytes = 0
const mtime = Date.now()
for (const file of files) {
  const abs = path.join(ROOT, file)
  const body = fs.readFileSync(abs)
  totalBytes += body.length
  chunks.push(header(`${PREFIX}${file}`, body, mtime), pad(body, Math.ceil(body.length / 512) * 512))
}
chunks.push(Buffer.alloc(1024)) // 结束标记
const tar = Buffer.concat(chunks)
const gz = zlib.gzipSync(tar, { level: 9 })

fs.mkdirSync(OUT_DIR, { recursive: true })
const outFile = path.join(OUT_DIR, `${pkg.name}-${pkg.version}.tgz`)
fs.writeFileSync(outFile, gz)
const digest = crypto.createHash('sha256').update(gz).digest('hex')

const verdict = verifyTarball(tar, files)
if (verdict.problems.length) {
  fs.rmSync(outFile, { force: true })
  console.error('✗ 自校验失败，产物已删除：')
  for (const problem of verdict.problems.slice(0, 20)) console.error(`  · ${problem}`)
  process.exit(1)
}

console.log(`✓ 已打包：${path.relative(ROOT, outFile)}`)
console.log(`  包名 ${pkg.name}@${pkg.version} · ${files.length} 个文件 · 未压缩 ${(totalBytes / 1024).toFixed(0)} KB · tgz ${(gz.length / 1024).toFixed(0)} KB`)
console.log(`  自校验：${verdict.entries.length} 条全部位于 ${PREFIX}，名字均为合法 UTF-8`)
console.log(`  sha256 ${digest}`)
