// 两段式闸门：**先拆解 → 后聚合**，机械强制，不靠提示词。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-two-phase
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'
import path from 'node:path'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'

const DRAFT_DIR = '拆解'
const LEDGER_FILE = '草稿台账.json'
const PROVENANCE_FIELDS = new Set(['用户原文', '来源'])
const FIELD_RE = /^(简介|详情|用户原文|来源|AI 补充)\s*[：:]/
const BULLET_RE = /^[-*·•]\s*/

const PATH_SRC = String.raw`((?:[^\s、，；;|` + '`' + String.raw`（）()：:【】\[\]]+\/)*[^\s、，；;|` + '`' + String.raw`（）()：:【】\[\]]+\.(?:txt|docx|html?|md|jsonl|zstd))`

const SPAN_RE = new RegExp(`(?:${PATH_SRC}\\s*)?#\\s*(\\d+)(?:\\s*[-–~—]\\s*(\\d+))?`, 'g')

const RANGE_ONLY_RE = /#\s*(\d+)(?:\s*[-–~—]\s*(\d+))?/g

const FILE_HINT_RE = new RegExp(PATH_SRC, 'i')

export function extractSpans(text, { mode = 'entry' } = {}) {
  const lines = String(text ?? '').split(/\r?\n/)
  const spans = []
  let inField = mode === 'draft'
  let lastPath = null

  const push = (filePart, from, to, raw) => {
    const p = filePart ? filePart.replace(/[`，,。:：]+$/, '').trim() : null
    if (p) lastPath = p
    const file = p || lastPath
    if (!file) return

    const a = from === null || from === undefined ? null : Number(from)
    const b = to === null || to === undefined ? a : Number(to)
    spans.push({ path: file, from: a, to: a === null ? null : b >= a ? b : a, raw: String(raw).trim() })
  }

  for (const rawLine of lines) {
    const line = rawLine.replace(/`/g, '').trim()
    if (!line) continue
    if (/^#{1,2}\s/.test(line)) {
      inField = mode === 'draft'
      if (mode === 'draft') {

        const hint = FILE_HINT_RE.exec(line)
        if (hint) lastPath = hint[1]
        scanRangesOnly(line)
      }
      continue
    }
    const field = FIELD_RE.exec(line)
    if (field) {
      inField = PROVENANCE_FIELDS.has(field[1])
      const rest = line.slice(field[0].length).trim()
      if (inField && rest) scanLine(rest)
      continue
    }
    if (!inField) continue
    scanLine(BULLET_RE.test(line) ? line.replace(BULLET_RE, '') : line)
  }

  function scanRangesOnly(line) {
    RANGE_ONLY_RE.lastIndex = 0
    let m
    while ((m = RANGE_ONLY_RE.exec(line)) !== null) push(null, m[1], m[2], m[0])
  }

  function scanLine(line) {
    if (mode === 'draft') {
      const hint = FILE_HINT_RE.exec(line)

      if (hint) lastPath = hint[1]
    }
    let found = false
    SPAN_RE.lastIndex = 0
    let m
    while ((m = SPAN_RE.exec(line)) !== null) {
      found = true
      push(m[1] || null, m[2], m[3], m[0])
    }
    if (!found) {

      const bare = new RegExp(`^${PATH_SRC}\\s*[。；;]?$`, 'i').exec(line)
      if (bare) push(bare[1], null, null, bare[1])
    }
  }

  const merged = []
  for (const span of spans) {
    const hit = merged.find((x) => x.path === span.path && x.from === span.from && x.to === span.to)
    if (!hit) merged.push(span)
  }
  return merged
}

export function draftIndex(context) {
  const root = context.dirs?.tempDocs ? path.join(context.dirs.tempDocs, DRAFT_DIR) : null
  if (!root || !fs.existsSync(root)) return { root, drafts: [] }
  const drafts = []
  const walk = (dir, groupDir) => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, dirent.name)
      if (dirent.isDirectory()) {
        walk(abs, groupDir || dirent.name)
        continue
      }
      if (!dirent.name.toLowerCase().endsWith('.md')) continue
      let text = ''
      try {
        text = fs.readFileSync(abs, 'utf8')
      } catch {
        continue
      }
      drafts.push({
        name: path.basename(dirent.name, '.md'),
        file: relPath(context, abs),
        group: groupDir || context.group?.dir || '',
        chars: text.length,
        at: fs.statSync(abs).mtimeMs,
        spans: extractSpans(text, { mode: 'draft' }),
      })
    }
  }
  walk(root, '')
  return { root, drafts }
}

function normPath(p) {
  return String(p ?? '').replace(/\\/g, '/')
}

function sameSource(a, b) {
  const na = normPath(a)
  const nb = normPath(b)
  if (!na || !nb) return false
  if (na === nb) return true
  const slash = na.includes('/') && nb.includes('/')
  if (slash) return na.endsWith(`/${nb}`) || nb.endsWith(`/${na}`)
  return path.posix.basename(na) === path.posix.basename(nb)
}

function covers(span, need) {
  if (!sameSource(span.path, need.path)) return false
  if (need.from === null) return true
  if (span.from === null) return false
  return span.from <= need.from && span.to >= need.to
}

function findGaps(context, spans) {
  const { drafts } = draftIndex(context)
  const missing = []
  const coveredBy = []
  for (const need of spans) {
    const hits = drafts.filter((draft) => draft.spans.some((span) => covers(span, need)))
    if (hits.length === 0) missing.push(need)
    else coveredBy.push(...hits.map((h) => h.file))
  }

  const draftsWithoutSpans = drafts.filter((draft) => draft.spans.length === 0).map((draft) => draft.name)
  return { missing, coveredBy: [...new Set(coveredBy)], drafts, draftsWithoutSpans }
}

export function twoPhaseMode(context) {
  const pick = (value) => {
    if (value === undefined || value === null) return null
    if (value === true || value === 'enforce' || value === 'true') return 'enforce'
    if (value === false || value === 'off' || value === 'false') return 'off'
    if (value === 'warn') return 'warn'
    return null
  }
  const direct = pick(context.config?.twoPhase)
  if (direct) return direct
  const candidates = []
  const dataDir = context.config?.dataDir
  if (dataDir) candidates.push(path.join(dataDir, 'panel-settings.json'))
  if (context.paths?.logs) candidates.push(path.join(context.paths.logs, 'settings.json'))
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
      const value = pick(parsed?.twoPhase)
      if (value) return value
    } catch {

    }
  }
  return 'warn'
}

export function assertTwoPhase(context, { markdown, entryName = '' } = {}) {
  const mode = twoPhaseMode(context)
  if (mode === 'off') return { mode, checked: false, spans: 0, drafts: [], missing: [] }
  const spans = extractSpans(markdown, { mode: 'entry' })
  if (spans.length === 0) return { mode, checked: false, spans: 0, drafts: [], missing: [] }
  const { missing, coveredBy, drafts, draftsWithoutSpans } = findGaps(context, spans)
  if (missing.length === 0) return { mode, checked: true, spans: spans.length, drafts: coveredBy, missing: [] }

  const label = (s) => (s.from === null ? s.path : `${s.path}#${s.from}-${s.to}`)
  const shown = missing.slice(0, 6).map(label)
  const more = missing.length > shown.length ? ` 等 ${missing.length} 段` : ''
  const message = `「${entryName || '这条条目'}」引用了还没拆解的来源：${shown.join('、')}${more}`

  if (mode === 'warn') {
    return { mode, checked: true, spans: spans.length, drafts: coveredBy, missing }
  }

  throw wbError(CODES.NEEDS_DRAFT, message, {
    hint:
      '两段式：先 wb_draft_write 把这段来源拆成草稿（草稿正文里写清「来源路径#行区间」），再写条目。' +
      '聚合时只读该实体的草稿碎片：wb_draft_read{entity:"…"}，不用把整份语料再喂一遍。',
    data: {
      entry: entryName || null,
      missing: missing.map((s) => ({ path: s.path, from: s.from, to: s.to, raw: s.raw })),
      draftCount: drafts.length,
      draftsHint: drafts.slice(0, 10).map((d) => d.name),
      draftsWithoutSpans: draftsWithoutSpans.slice(0, 10),
      suggest: missing.slice(0, 3).map((s) => ({
        tool: 'wb_draft_write',
        params: { name: `拆解-${path.posix.basename(s.path).replace(/\.[^.]+$/, '')}`, mode: 'create' },
      })),
    },
  })
}

export function ledgerFile(context) {
  return path.join(context.paths.logs, LEDGER_FILE)
}

function readLedger(context) {
  const empty = { version: 1, drafts: {}, entries: {} }
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerFile(context), 'utf8'))
    return parsed && parsed.drafts && parsed.entries ? parsed : empty
  } catch {
    return empty
  }
}

function writeLedger(context, ledger) {
  const file = ledgerFile(context)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 1), 'utf8')
  fs.renameSync(tmp, file)
}

export function recordDraft(context, { name, file, chars, spans }) {
  try {
    const ledger = readLedger(context)
    ledger.drafts[`${context.group?.dir || '.'}/${name}`] = {
      name,
      file,
      group: context.groupId,
      chars,
      spans: spans.map((s) => ({ path: s.path, from: s.from, to: s.to })),
      at: new Date().toISOString(),
    }
    writeLedger(context, ledger)
  } catch {

  }
}

export function twoPhaseStatus(context) {
  const { drafts } = draftIndex(context)
  const spanCount = drafts.reduce((sum, d) => sum + d.spans.length, 0)
  const unparsed = drafts.filter((d) => d.spans.length === 0).map((d) => d.name)
  return {
    drafts: drafts.length,
    spans: spanCount,
    draftsWithoutSpans: unparsed.slice(0, 10),
    ready: drafts.length > 0,
  }
}

