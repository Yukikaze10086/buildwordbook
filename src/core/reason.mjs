// `reason` 质量检查（2026-12-02）：台账里只有"更新 / 修改 / 修一下"等于没有理由。
//
// 为什么不直接拒绝：拒绝会把 100 多条既有调用打红，而且人有时确实只想说一句。
// 所以做成**警告**（REASON_THIN）：留痕、可见，但不拦。判定只认明显空话，
// 不做语义评分 —— 机器判断"这句话有没有信息量"一定会错，这里只抓最容易抓的那类。
import { warn } from './envelope.mjs'

/** 纯空话（去掉标点后整句匹配）。 */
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

/** 最短有意义的长度（去掉标点与空白后）。 */
const MIN_MEANINGFUL_CHARS = 3

/**
 * 判一条 `reason` 是不是"空话"。
 * @param {unknown} reason
 * @returns {{thin: boolean, why: string|null}}
 */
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

/**
 * 把"理由太薄"压成一条警告推进 warnings（调用方各写一行即可）。
 * @param {Array} warnings 目标数组（各写路径自己的回执 warnings）
 * @param {unknown} reason
 */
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
