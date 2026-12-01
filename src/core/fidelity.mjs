// 保真校验：条目到底有没有"忠实整理来源"，而不是换一种说法重写。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-fidelity
//
// 为什么需要它：两段式闸门（core/two-phase.mjs）只保证"声明↔拆解对得上"，
// 但草稿本身也是模型写的。会话 a2e20055 就是这样混过去的——草稿和条目一起被"临床化"，
// 引用行号全对、结构 0 错，只有"原文里的东西不见了"这一点没人查。
//
// 做法：从被引用的来源区间里抽**可核对的信息点**（数值+单位、引号里的词、感官/程度词），
// 再逐个到条目正文里找。找不到的列出来——不判死，但必须可见。

import fs from 'node:fs'
import path from 'node:path'
import { extractSpans } from './two-phase.mjs'
import { resolveSource } from './sources.mjs'

/** 数值 + 单位：这类信息最不该在"整理"里消失。 */
const NUMBER_RE = /(\d+(?:\.\d+)?)\s*(毫米|厘米|公分|公里|米|公斤|千克|克|吨|岁|年|天|小时|分钟|秒|度|倍|次|人|毫升|升|cm|mm|kg|km|m|L|%)/gi
/** 引号里的术语/原话：作者自己划的重点。 */
const QUOTED_RE = /[「『“]([^」』”\n]{2,16})[」』”]/g
/**
 * 感官 / 程度 / 体验词：设定书的主料，也是最容易被"临床化"抹掉的部分。
 *
 * 2026-12-01 外置：这张表以前写死在代码里，想加一个词就得改源码 —— 而它直接参与**硬拒写**判据
 * （覆盖率 <60% 且未申报 → FIDELITY_LOSS），所以它其实是**配置**，不是常量。
 * 现在默认表仍是下面这份（行为不变），但可以被 profile/工作区配置覆盖；覆盖只影响"哪些词算信息点"，
 * 不影响判据本身。
 */
export const DEFAULT_SENSORY_LEXICON = Object.freeze([
  '快感',
  '敏感',
  '疼痛',
  '痛感',
  '舒适',
  '愉悦',
  '羞耻',
  '恐惧',
  '兴奋',
  '麻木',
  '灼热',
  '冰凉',
  '紧致',
  '松弛',
  '满足',
  '厌恶',
  '喘息',
  '颤抖',
])

function normalize(text) {
  return String(text ?? '')
    .replace(/[\s\u3000]+/g, '')
    .toLowerCase()
}

/**
 * 取本次生效的感官词表。优先级：
 *   `context.config.sensoryLexicon`（profile）
 *   → `<dataDir>/panel-settings.json` 的 `sensoryLexicon`（人在面板/文件里改的）
 *   → `工作区/工作日志/settings.json` 的同名键（跟着工作区走）
 *   → 默认表。
 * 任何一层不是"非空字符串数组"就当没配 —— 配坏了退回默认，不让它把写路径炸掉。
 */
export function sensoryLexiconOf(context) {
  const candidates = [context?.config?.sensoryLexicon]
  const files = []
  if (context?.config?.dataDir) files.push(path.join(context.config.dataDir, 'panel-settings.json'))
  if (context?.paths?.logs) files.push(path.join(context.paths.logs, 'settings.json'))
  for (const file of files) {
    try {
      candidates.push(JSON.parse(fs.readFileSync(file, 'utf8'))?.sensoryLexicon)
    } catch {
      /* 没这个文件或坏了：看下一处 */
    }
  }
  for (const candidate of candidates) {
    const list = sanitizeLexicon(candidate)
    if (list) return list
  }
  return DEFAULT_SENSORY_LEXICON
}

/** 只接受"非空字符串数组"；去空白、去重、上限 200 条（防止配置写成一篇小说）。 */
function sanitizeLexicon(value) {
  if (!Array.isArray(value)) return null
  const cleaned = [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean))].slice(0, 200)
  return cleaned.length > 0 ? cleaned : null
}

/** 从一段原文里抽信息点（去重、保序）。 */
export function extractPoints(sourceText, { lexicon = DEFAULT_SENSORY_LEXICON } = {}) {
  const text = String(sourceText ?? '')
  const points = []
  const seen = new Set()
  const add = (kind, value) => {
    const key = `${kind}:${normalize(value)}`
    if (seen.has(key) || !normalize(value)) return
    seen.add(key)
    points.push({ kind, value })
  }
  NUMBER_RE.lastIndex = 0
  let m
  while ((m = NUMBER_RE.exec(text)) !== null) add('number', `${m[1]}${m[2]}`)
  QUOTED_RE.lastIndex = 0
  while ((m = QUOTED_RE.exec(text)) !== null) add('quoted', m[1])
  for (const word of lexicon) if (text.includes(word)) add('sensory', word)
  return points
}

/**
 * 对照：条目正文覆盖了被引用区间里的哪些信息点。
 *
 * @returns {{checked:boolean, spans:number, points:number, missing:object[], ratio:number, files:string[]}}
 */
export function checkFidelity(context, { markdown = '', maxSpans = 12, maxLines = 600 } = {}) {
  const spans = extractSpans(markdown, { mode: 'entry' }).filter((span) => span.from !== null)
  // 词表取一次，整趟比对共用（配置改动不会在同一个 span 之间生效，避免判据抖动）
  const lexicon = sensoryLexiconOf(context)
  const body = normalize(markdown)
  const missing = []
  const files = []
  let total = 0
  let checked = 0

  for (const span of spans.slice(0, maxSpans)) {
    const resolved = resolveSource(context, span.path)
    if (!resolved) continue
    let lines = []
    try {
      lines = String(resolved.read() ?? '').split(/\r?\n/)
    } catch {
      continue
    }
    const from = Math.max(1, span.from)
    const to = Math.min(lines.length, span.to, from + maxLines - 1)
    if (to < from) continue
    files.push(resolved.file)
    checked += 1
    const points = extractPoints(lines.slice(from - 1, to).join('\n'), { lexicon })
    total += points.length
    for (const point of points) {
      if (body.includes(normalize(point.value))) continue
      missing.push({ kind: point.kind, value: point.value, source: `${span.path}#${from}-${to}` })
    }
  }

  const ratio = total === 0 ? 1 : 1 - missing.length / total
  return { checked: checked > 0, spans: checked, points: total, missing, ratio, files }
}

/** 把缺口说成人话（回执/警告共用）。 */
export function describeGaps(result, limit = 6) {
  const items = result.missing.slice(0, limit).map((point) => point.value)
  const more = result.missing.length > items.length ? ` 等 ${result.missing.length} 处` : ''
  return `${items.join('、')}${more}`
}

/**
 * 「未收录：」申报段——改写/省略必须结构化留痕。
 * 返回 null 表示"这条条目根本没申报"，由调用方决定怎么处理。
 */
export function omissionNote(markdown) {
  const m = /^未收录\s*[：:]\s*(.*)$/m.exec(String(markdown ?? ''))
  if (!m) return null
  const value = m[1].trim()
  return { present: true, empty: value === '' || value === '无' || value === '—', value }
}


