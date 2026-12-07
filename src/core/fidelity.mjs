// 保真校验：条目到底有没有"忠实整理来源"，而不是换一种说法重写。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-fidelity
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import { extractSpans } from './two-phase.mjs'
import { resolveSource } from './sources.mjs'

const NUMBER_RE = /(\d+(?:\.\d+)?)\s*(毫米|厘米|公分|公里|米|公斤|千克|克|吨|岁|年|天|小时|分钟|秒|度|倍|次|人|毫升|升|cm|mm|kg|km|m|L|%)/gi

const QUOTED_RE = /[「『“]([^」』”\n]{2,16})[」』”]/g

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

export function sensoryLexiconOf(context) {
  const candidates = [context?.config?.sensoryLexicon]
  const files = []
  if (context?.config?.dataDir) files.push(path.join(context.config.dataDir, 'panel-settings.json'))
  if (context?.paths?.logs) files.push(path.join(context.paths.logs, 'settings.json'))
  for (const file of files) {
    try {
      candidates.push(JSON.parse(fs.readFileSync(file, 'utf8'))?.sensoryLexicon)
    } catch {

    }
  }
  for (const candidate of candidates) {
    const list = sanitizeLexicon(candidate)
    if (list) return list
  }
  return DEFAULT_SENSORY_LEXICON
}

function sanitizeLexicon(value) {
  if (!Array.isArray(value)) return null
  const cleaned = [...new Set(value.map((item) => String(item ?? '').trim()).filter(Boolean))].slice(0, 200)
  return cleaned.length > 0 ? cleaned : null
}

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

export function checkFidelity(context, { markdown = '', maxSpans = 12, maxLines = 600 } = {}) {
  const spans = extractSpans(markdown, { mode: 'entry' }).filter((span) => span.from !== null)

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

export function describeGaps(result, limit = 6) {
  const items = result.missing.slice(0, limit).map((point) => point.value)
  const more = result.missing.length > items.length ? ` 等 ${result.missing.length} 处` : ''
  return `${items.join('、')}${more}`
}

export function omissionNote(markdown) {
  const m = /^未收录\s*[：:]\s*(.*)$/m.exec(String(markdown ?? ''))
  if (!m) return null
  const value = m[1].trim()
  return { present: true, empty: value === '' || value === '无' || value === '—', value }
}

