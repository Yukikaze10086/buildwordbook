#!/usr/bin/env node
// `node scripts/check-client-build.mjs [--write]`
//   不带 --write：只校验（CI/prepack 用，失败退出 1）
//   带 --write：把当前 client.js 的指纹记进 .client-build.json（升完构建号跑一次）
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkClientBuild } from './client-build-lib.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const write = process.argv.includes('--write')

const result = checkClientBuild({ root: ROOT, write })
if (result.ok) {
  const note = result.initialized
    ? '已记录初始指纹'
    : result.unchanged
      ? 'client.js 没变'
      : `构建号已升：${result.previousBuild ?? '?'} → ${result.build}`
  console.log(`✓ CLIENT_BUILD 守卫通过（${result.build}；${note}）`)
  process.exit(0)
}
console.error(`✗ ${result.reason}`)
process.exit(1)
