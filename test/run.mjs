#!/usr/bin/env node
// 统一测试入口。
//
//   node test/run.mjs                 # 跑全部套件
//   node test/run.mjs --batch R2      # 只跑某个批次
//   node test/run.mjs --suite graph   # 按套件名子串过滤
//   node test/run.mjs --list          # 只列套件
//
// 退出码（施工文件 R0 契约）：
//   0  全部通过
//   1  有失败
//   3  选中的套件数为 0（不允许“空跑算绿”）
//
// 产物：仓库根 test-results.json，每个套件记录 name / layer / kind / batch / pass。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRecorder } from './harness.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const SUITE_DIR = path.join(HERE, 'suites')
const RESULTS_FILE = path.join(ROOT, 'test-results.json')

/**
 * 删旧 test-results.json 的护栏（2026-11-27）挪到了 main() 里、`--list` 分支之后。
 *
 * 教训：runner 在 loadSuites 阶段崩溃（比如某个模块 import 时 ReferenceError）时，
 * 上一次成功的结果文件会留在原地 —— `cat test-results.json` 看到的是一份**假绿**。
 * 2026-12-03 修：以前在模块顶层删，导致 `node test/run.mjs --list`（只看清单）也会把上一轮结果删掉。
 */

const VALID_LAYERS = new Set(['port', 'core', 'store', 'tools', 'panel', 'infra'])
const VALID_KINDS = new Set(['ported', 'rewritten', 'new', 'retire'])

function parseArgs(argv) {
  const args = { batch: null, suite: null, list: false, quiet: false, bail: false, strict: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--batch') args.batch = argv[++i]
    else if (arg === '--suite') args.suite = argv[++i]
    else if (arg === '--list') args.list = true
    else if (arg === '--quiet') args.quiet = true
    else if (arg === '--bail') args.bail = true
    else if (arg === '--strict') args.strict = true
    else if (arg.startsWith('-')) throw new Error(`未知参数：${arg}`)
  }
  return args
}

function walk(dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full)
  }
  return out.sort()
}

async function loadSuites() {
  const suites = []
  for (const file of walk(SUITE_DIR)) {
    const mod = await import(pathToFileURL(file).href)
    const suite = mod.suite
    if (!suite) throw new Error(`套件文件没有导出 suite：${path.relative(ROOT, file)}`)
    if (typeof suite.run !== 'function') throw new Error(`套件缺 run(t)：${suite.name}`)
    if (!VALID_LAYERS.has(suite.layer)) throw new Error(`套件 ${suite.name} 的 layer 非法：${suite.layer}`)
    if (!VALID_KINDS.has(suite.kind)) throw new Error(`套件 ${suite.name} 的 kind 非法：${suite.kind}（RC-16 要求 ported/rewritten/new/retire）`)
    if (!suite.batch) throw new Error(`套件 ${suite.name} 缺 batch`)
    suites.push({ ...suite, file: path.relative(ROOT, file) })
  }
  return suites
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const all = await loadSuites()

  const selected = all.filter((suite) => {
    if (args.batch && suite.batch !== args.batch) return false
    if (args.suite && !suite.name.includes(args.suite)) return false
    return true
  })

  if (args.list) {
    for (const suite of selected) console.log(`${String(suite.batch).padEnd(3)} ${String(suite.layer).padEnd(6)} ${String(suite.kind).padEnd(10)} ${suite.name}`)
    console.log(`\n共 ${selected.length} 个套件（全仓 ${all.length}）`)
    return 0
  }

  if (selected.length === 0) {
    const scope = [args.batch ? `batch=${args.batch}` : null, args.suite ? `suite≈${args.suite}` : null].filter(Boolean).join(' ')
    console.error(`没有选中任何套件${scope ? `（${scope}）` : ''}。空跑不算通过 → 退出 3。`)
    const empty = { generatedAt: new Date().toISOString(), batch: args.batch, totals: { suites: 0, passed: 0, failed: 0, skipped: 0, assertions: 0 }, suites: [] }
    fs.writeFileSync(RESULTS_FILE, JSON.stringify(empty, null, 2) + '\n', 'utf8')
    return 3
  }

  // 只跑 --list / 空跑时不动旧结果；真要跑全量了才删（见文件头说明）
  fs.rmSync(RESULTS_FILE, { force: true })

  const startedAt = Date.now()
  const records = []
  let failedSuites = 0
  let skippedSuites = 0

  for (const suite of selected) {
    const { t, state } = createRecorder(suite.name)
    const started = Date.now()
    let status = 'pass'
    let error = null
    try {
      await suite.run(t)
    } catch (err) {
      status = 'error'
      error = err?.stack || String(err)
    }
    const durationMs = Date.now() - started
    if (status !== 'error' && state.failed > 0) status = 'fail'
    if (status === 'error' || status === 'fail') failedSuites += 1
    else if (state.skipped > 0 && state.passed === 0) {
      status = 'skipped'
      skippedSuites += 1
    }

    records.push({
      name: suite.name,
      layer: suite.layer,
      kind: suite.kind,
      batch: suite.batch,
      status,
      pass: state.passed,
      fail: state.failed,
      skip: state.skipped,
      durationMs,
      file: suite.file,
      ...(error ? { error } : {}),
      ...(state.notes.length ? { notes: state.notes } : {}),
    })

    if (!args.quiet) {
      const mark = status === 'pass' ? '✓' : status === 'skipped' ? '·' : '✗'
      console.log(`${mark} ${suite.name} — ${state.passed} passed${state.failed ? `, ${state.failed} failed` : ''}${state.skipped ? `, ${state.skipped} skipped` : ''} (${durationMs}ms)`)
      if (status === 'error') console.log(`  ! ${String(error).split('\n').slice(0, 6).join('\n  ! ')}`)
      for (const failure of state.failures.slice(0, 12)) console.log(`  ✗ ${failure.label || '(no label)'} :: ${failure.message}`)
      if (state.failures.length > 12) console.log(`  …另有 ${state.failures.length - 12} 条失败`)
      for (const note of state.notes) console.log(`  · ${note}`)
    }
    if (args.bail && status !== 'pass' && status !== 'skipped') break
  }

  const totals = {
    suites: records.length,
    passed: records.filter((r) => r.status === 'pass').length,
    failed: failedSuites,
    /** 有断言被跳过的套件数（与"整个套件被跳过"分开） */
    skippedSuites,
    /** 被跳过的**断言**总数：跳过不是通过，必须看得见（2026-12-03 修） */
    skipped: records.reduce((sum, r) => sum + r.skip, 0),
    assertions: records.reduce((sum, r) => sum + r.pass + r.fail, 0),
    durationMs: Date.now() - startedAt,
  }

  const payload = { generatedAt: new Date().toISOString(), batch: args.batch ?? 'all', node: process.version, totals, suites: records }
  fs.writeFileSync(RESULTS_FILE, JSON.stringify(payload, null, 2) + '\n', 'utf8')

  console.log('')
  console.log(`${totals.passed}/${totals.suites} 套件通过，${totals.assertions} 条断言，${totals.durationMs}ms`)
  if (totals.skipped > 0) {
    console.log(`⚠ ${totals.skipped} 条断言被跳过（${totals.skippedSuites} 个套件）：跳过不是通过，--strict 会把它当失败`)
  }
  /**
   * 把**非通过**的套件名字直接打出来（2026-11-27）。
   * 教训：`error`（异常中断）与 `fail`（断言失败）是两种状态，只看 "fail>0" 会得到假绿 ——
   * 有三个套件其实一直在抛异常，而汇总里只显示"套件通过 x/24"看不出来。
   */
  const notPassed = records.filter((record) => record.status !== 'pass')
  if (notPassed.length > 0) {
    console.log(`非通过套件（${notPassed.length}）：`)
    for (const record of notPassed) console.log(`  · ${record.status} · ${record.name}`)
  }
  console.log(`结果已写入 ${path.relative(ROOT, RESULTS_FILE)}`)
  if (failedSuites > 0) return 1
  if (args.strict && totals.skipped > 0) return 1
  return 0
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error('runner 崩溃：', err)
    process.exit(1)
  })
