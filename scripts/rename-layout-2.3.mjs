#!/usr/bin/env node
// 工作区目录改名（2026-12-02）：工作区→创作台、成品→成品库、草稿/.已删→回收站。
//
//   node scripts/rename-layout-2.3.mjs --workspace <工作区>            # dry-run（默认）
//   node scripts/rename-layout-2.3.mjs --workspace <工作区> --apply    # 真的改名
//
// 为什么单独一个脚本而不是"打开时自动迁"：
//   · 改名会动用户盘上的目录，必须让人先看到计划；
//   · 代码侧已经**同时认新旧两个名字**（workspace-layout.pickDir），所以不迁也能继续用。
//
// 退出码：0 成功/无事可做 · 2 前置不满足（找不到工作室）· 1 目标已存在、拒绝合并
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const dryRun = !args.includes('--apply')
const wsArg = (() => {
  const i = args.indexOf('--workspace')
  return i >= 0 ? args[i + 1] : args.find((a) => !a.startsWith('--')) ?? null
})()

const WORKBENCH_OLD = '工作区'
const WORKBENCH_NEW = '创作台'
const RESULTS_OLD = '成品'
const RESULTS_NEW = '成品库'
const TRASH_NEW = '回收站'
const TRASH_OLD = '.已删'

if (!wsArg) {
  console.error('用法：node scripts/rename-layout-2.3.mjs --workspace <工作区> [--apply]')
  process.exit(2)
}
const ws = path.resolve(wsArg)
const studio = path.join(ws, '大肥鱼工作室')
if (!fs.existsSync(studio)) {
  console.error('找不到工作室目录：' + studio)
  process.exit(2)
}

const plan = []
const conflicts = []

/** 记录一次改名；目标已存在就记为冲突（不合并，避免把两份东西搅在一起）。 */
function planRename(from, to, label) {
  if (!fs.existsSync(from)) return
  if (fs.existsSync(to)) {
    conflicts.push({ from, to, label })
    return
  }
  plan.push({ from, to, label })
}

planRename(path.join(studio, WORKBENCH_OLD), path.join(studio, WORKBENCH_NEW), '工作区 → 创作台')
planRename(path.join(studio, RESULTS_OLD), path.join(studio, RESULTS_NEW), '成品 → 成品库')

// 软删回收站：草稿/.已删 → 回收站（按组合并搬运）
const legacyTrash = path.join(studio, WORKBENCH_NEW, '草稿', TRASH_OLD)
const legacyTrashAlt = path.join(studio, WORKBENCH_OLD, '草稿', TRASH_OLD)
const trashSource = fs.existsSync(legacyTrash) ? legacyTrash : fs.existsSync(legacyTrashAlt) ? legacyTrashAlt : null
const trashTarget = path.join(studio, TRASH_NEW)
const trashMoves = []
if (trashSource) {
  for (const entry of fs.readdirSync(trashSource, { withFileTypes: true })) {
    const from = path.join(trashSource, entry.name)
    const to = path.join(trashTarget, entry.name)
    if (fs.existsSync(to) && entry.name !== TRASH_OLD) {
      conflicts.push({ from, to, label: '回收站里同名冲突：' + entry.name })
      continue
    }
    trashMoves.push({ from, to, label: '回收站搬运：' + entry.name })
  }
}

console.log('工作区  :', ws)
console.log('模式    :', dryRun ? 'dry-run（不写盘）' : 'APPLY（真的改名）')
console.log('')
if (plan.length === 0 && trashMoves.length === 0) {
  console.log('✓ 没有需要改的目录（已经是新布局，或还没建过旧目录）。')
}
for (const item of [...plan, ...trashMoves]) {
  console.log('  ' + item.label + '\n    ' + path.relative(ws, item.from) + '\n →  ' + path.relative(ws, item.to))
}
if (conflicts.length > 0) {
  console.log('')
  console.log('✗ 以下目标已存在，脚本不会合并（请人工处理）：')
  for (const c of conflicts) console.log('  ' + c.label + '：' + path.relative(ws, c.to))
  process.exit(1)
}

if (dryRun || (plan.length === 0 && trashMoves.length === 0)) {
  if (plan.length > 0 || trashMoves.length > 0) console.log('\n（dry-run）确认无误后加 --apply 执行。')
  process.exit(0)
}

let renamedWorkbench = false
const failures = []
for (const item of plan) {
  try {
    fs.mkdirSync(path.dirname(item.to), { recursive: true })
    fs.renameSync(item.from, item.to)
    if (item.label.startsWith('工作区')) renamedWorkbench = true
  } catch (error) {
    // 常见原因：DSH 还开着这个工作区，SQLite 文件被占用（Windows 不许重命名含打开文件的目录）
    failures.push({ ...item, error: error.code ?? error.message })
  }
}

/**
 * 回收站搬运必须在**工作区改名之后**做：源路径里带着 `工作区/`，改名后就失效了。
 * 这里把源路径按同一条规则映射到新名字上。
 */
const remap = (p) => (renamedWorkbench ? p.replace(path.join(studio, WORKBENCH_OLD), path.join(studio, WORKBENCH_NEW)) : p)
const trashSourceAfter = trashSource ? remap(trashSource) : null
for (const item of trashMoves) {
  const from = remap(item.from)
  if (!fs.existsSync(from)) continue
  try {
    fs.mkdirSync(path.dirname(item.to), { recursive: true })
    fs.renameSync(from, item.to)
  } catch (error) {
    failures.push({ ...item, error: error.code ?? error.message })
  }
}
// 旧回收站空了就删掉（只删空目录）
if (trashSourceAfter) {
  try {
    if (fs.readdirSync(trashSourceAfter).length === 0) fs.rmdirSync(trashSourceAfter)
  } catch {
    /* 非空就留着 */
  }
}
if (failures.length > 0) {
  console.log('')
  console.log('✗ 有 ' + failures.length + ' 项没改成（多半是 DSH 还开着这个工作区，SQLite 文件被占用）：')
  for (const f of failures) console.log('  ' + f.label + '  [' + f.error + ']')
  console.log('  处理：关掉面板 / 重启 DSH 后重跑本脚本；代码同时认新旧两个名字，期间照常能用。')
  process.exit(1)
}
console.log('\n✓ 改名完成。代码同时认新旧两个名字，回滚只需把目录名改回去。')
