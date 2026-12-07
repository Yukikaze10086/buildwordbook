// `reason` 质量检查（2026-12-02）：台账里只有"更新 / 修改 / 修一下"等于没有理由。
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import { warn } from './envelope.mjs'

const THIN_REASONS = new Set([
  '更新',
  '修改',
  '改一下',
  '改改',
  '修一下',
  '调整',
  '优化',
  '补充',
  '完善',
  '整理',
  '微调',
  '更新一下',
  '修改一下',
  'fix',
  'update',
  'update.',
  'fix.',
])

const MIN_MEANINGFUL_CHARS = 3

export function reasonQuality(reason) {
  const text = String(reason ?? '').trim()
  if (!text) return { thin: true, why: 'reason 是空的' }
  const bare = text.replace(/[\s。．.,，!！?？~～:：;；"'“”‘’()（）[\]【】]/g, '')
  if (THIN_REASONS.has(bare.toLowerCase())) {
    return { thin: true, why: `「${text}」只说了"做了什么"，没说什么事` }
  }
  if (bare.length < MIN_MEANINGFUL_CHARS) return { thin: true, why: `「${text}」太短，看不出改了什么` }
  return { thin: false, why: null }
}

export function pushReasonWarning(warnings, reason) {
  const quality = reasonQuality(reason)
  if (!quality.thin) return null
  const item = warn(
    'REASON_THIN',
    `reason 质量提醒：${quality.why}。台账里请写"从哪来、改了什么、为什么"，半年后要能看懂。`,
  )
  warnings.push(item)
  return item
}
