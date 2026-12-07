#!/usr/bin/env node
// `node scripts/pack-package.mjs [--out <dir>]`
//
// 本机没有 npm，`npm pack` 跑不了。这里按 npm 的 `files` 规则复算文件清单（与
// `scripts/check-package.mjs` 同一套：白名单展开 → `!` 排除 → 再加 package.json/README/LICENSE/main），
// 然后自己写一个 ustar + gzip 的 .tgz。包名与版本取自 package.json。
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
  if (/^(readme|license|licence)(\..*)?$/i.test(name)) always.push(name)
}
if (typeof pkg.main === 'string') always.push(pkg.main.replace(/^\.\//, ''))
for (const file of always) if (fs.existsSync(path.join(ROOT, file))) included.add(file)

const files = [...included].filter((file) => !negatives.some((re) => re.test(file))).sort()

/* ── 最小 ustar 写入 ── */
const pad = (buf, size) => (buf.length >= size ? buf.subarray(0, size) : Buffer.concat([buf, Buffer.alloc(size - buf.length)]))
function header(name, body, mtime) {
  const h = Buffer.alloc(512)
  const write = (value, offset, length) => {
    Buffer.from(value, 'utf8').copy(h, offset, 0, Math.min(value.length, length))
  }
  const shortName = name.length > 100 ? `${name.slice(0, 95)}~` : name
  write(shortName, 0, 100)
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

const chunks = []
let totalBytes = 0
const mtime = Date.now()
for (const file of files) {
  const abs = path.join(ROOT, file)
  const body = fs.readFileSync(abs)
  totalBytes += body.length
  chunks.push(header(file, body, mtime), pad(body, Math.ceil(body.length / 512) * 512))
}
chunks.push(Buffer.alloc(1024)) // 结束标记
const tar = Buffer.concat(chunks)
const gz = zlib.gzipSync(tar, { level: 9 })

fs.mkdirSync(OUT_DIR, { recursive: true })
const outFile = path.join(OUT_DIR, `${pkg.name}-${pkg.version}.tgz`)
fs.writeFileSync(outFile, gz)
const digest = crypto.createHash('sha256').update(gz).digest('hex')

console.log(`✓ 已打包：${path.relative(ROOT, outFile)}`)
console.log(`  包名 ${pkg.name}@${pkg.version} · ${files.length} 个文件 · 未压缩 ${(totalBytes / 1024).toFixed(0)} KB · tgz ${(gz.length / 1024).toFixed(0)} KB`)
console.log(`  sha256 ${digest}`)
