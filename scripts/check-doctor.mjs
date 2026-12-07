#!/usr/bin/env node
// wb-doctor 的可选前置检查（2026-12-07 P0）。
//
// 为什么需要这层壳：
//   · 检测器在开发工作区（`检测工具/wb-doctor.mjs`），**不在插件发布包里**；
//   · 发布包装到用户机器后 `verify` 仍要能跑通，不能因为"没有检测器"就红；
//   · Node 的 child_process 在沙箱下只能用 inherit/ignore，不能抓管道，所以这里直接 inherit。
//
// 用法：
//   node scripts/check-doctor.mjs              # preflight（默认，只读，几秒）
//   node scripts/check-doctor.mjs contract     # 静态契约（开发机；检测器自身可能报历史遗留）
//   WB_DOCTOR=<path> node scripts/check-doctor.mjs
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const mode = process.argv[2] || 'preflight'

const candidates = [
  process.env.WB_DOCTOR,
  path.resolve(ROOT, '..', '..', '..', '检测工具', 'wb-doctor.mjs'),
  path.resolve(ROOT, '..', '..', '检测工具', 'wb-doctor.mjs'),
].filter(Boolean)

const doctor = candidates.find((file) => {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
})

if (!doctor) {
  console.log(`· wb-doctor 不在（发布包/独立安装），跳过 ${mode}；开发机可设 WB_DOCTOR=<path>`)
  process.exit(0)
}

const result = spawnSync(process.execPath, [doctor, mode, '--plugin', ROOT], { stdio: 'inherit' })
if (result.error) {
  console.error(`· wb-doctor 启动失败：${result.error.message}`)
  process.exit(0)
}
process.exit(result.status ?? 1)
