// 两段式闸门：**先拆解 → 后聚合**，机械强制，不靠提示词。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-two-phase
//
// 规则只有一条，且只用已有的错误码 NEEDS_DRAFT：
//   条目正文里声明了「用户原文：路径#行区间」= 一条**引用承诺**；
//   承诺必须能追到 草稿/拆解/ 里覆盖同一段区间的草稿，否则拒写。
//
// 为什么按"引用承诺"而不是"每次写都拦"：
//   · 没有溯源声明的条目（纯 AI 补充、占位）在法律上是允许的，不该被这条闸门挡；
//     —— 校验层另有"缺溯源"提示，两件事分开管。
//   · 有声明却追不到草稿 = 凭空引用（会话 a2e20055 的"临床改写 + 行号照抄"就是这样
//     混过 validate 的：行号合法、结构合法，只有"根本没拆过那段"查不出来）。
//
// 为什么不给开关：开关会被关（features.json 就被 agent 直接改过）。这是不变量，不是能力。

import fs from 'node:fs'
import path from 'node:path'
import { wbError, CODES } from './envelope.mjs'
import { relPath } from './context.mjs'

const DRAFT_DIR = '拆解'
const LEDGER_FILE = '草稿台账.json'
const PROVENANCE_FIELDS = new Set(['用户原文', '来源'])
const FIELD_RE = /^(简介|详情|用户原文|来源|AI 补充)\s*[：:]/
const BULLET_RE = /^[-*·•]\s*/
/** 一段"像路径的东西"：必须以文件后缀收尾，冒号/括号/中文标点一律不算路径的一部分。 */
const PATH_SRC = String.raw`((?:[^\s、，；;|` + '`' + String.raw`（）()：:【】\[\]]+\/)*[^\s、，；;|` + '`' + String.raw`（）()：:【】\[\]]+\.(?:txt|docx|html?|md|jsonl|zstd))`
/** 行内所有 `路径#a-b` / `#a-b`；路径可省（省略时继承本段最近出现的来源）。 */
const SPAN_RE = new RegExp(`(?:${PATH_SRC}\\s*)?#\\s*(\\d+)(?:\\s*[-–~—]\\s*(\\d+))?`, 'g')
/** 只要行号（用在标题里：「## 片段 1（#21-28）」）。 */
const RANGE_ONLY_RE = /#\s*(\d+)(?:\s*[-–~—]\s*(\d+))?/g
/** 草稿里常把来源写在标题里：「### A. 真神和beast.txt（核心，全文 142 行）」 */
const FILE_HINT_RE = new RegExp(PATH_SRC, 'i')

/* ------------------------------ 解析 ------------------------------ */

/**
 * 从一段正文里抽出"引用承诺"。
 * mode='entry'：只认 用户原文 / 来源 字段；mode='draft'：整份都认（草稿每行都是拆解）。
 * @returns {{path: string|null, from: number|null, to: number|null, raw: string}[]}
 */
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
    // 没有行号 = 整份来源；必须保留 null，不能变成 0（Number(null) === 0 会让"整份"退化成"第 0 行"）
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
        // 标题经常同时给"来源文件名"和"行区间"：「## 片段 1（#21-28）」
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
      // 只有"看起来像在指名来源"时才继承：避免把正文里的普通 .txt 当路径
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
      // 只写了路径、没写行号：整份来源
      const bare = new RegExp(`^${PATH_SRC}\\s*[。；;]?$`, 'i').exec(line)
      if (bare) push(bare[1], null, null, bare[1])
    }
  }

  // 去重（同一段的多次出现只留一条，行区间取并集）
  const merged = []
  for (const span of spans) {
    const hit = merged.find((x) => x.path === span.path && x.from === span.from && x.to === span.to)
    if (!hit) merged.push(span)
  }
  return merged
}

/* ------------------------------ 草稿索引 ------------------------------ */

/** 扫 草稿/拆解/ 下全部草稿（含各组子目录），解析每份覆盖了哪些来源区间。 */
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

/** 两份路径指向同一来源吗（允许一边只写 basename）。 */
export function sameSource(a, b) {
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
  if (need.from === null) return true // 要求整份来源：任何提到该文件的草稿都算
  // 草稿只写了文件名、没写行区间 → **不算拆过这一段**。
  // 否则一份「来源：xxx.txt」的空壳草稿就能给整份文件背书，闸门等于没有。
  if (span.from === null) return false
  return span.from <= need.from && span.to >= need.to
}

/** 找出"有引用承诺但没有任何草稿覆盖"的来源区间。 */
export function findGaps(context, spans) {
  const { drafts } = draftIndex(context)
  const missing = []
  const coveredBy = []
  for (const need of spans) {
    const hits = drafts.filter((draft) => draft.spans.some((span) => covers(span, need)))
    if (hits.length === 0) missing.push(need)
    else coveredBy.push(...hits.map((h) => h.file))
  }
  // 有内容却一行来源都没认出来的草稿：它们不是"没写"，是"写了行号却没写清是哪个文件"。
  // 单独指出来，否则调用方只会看到"缺口"，不知道草稿本身要修。
  const draftsWithoutSpans = drafts.filter((draft) => draft.spans.length === 0).map((draft) => draft.name)
  return { missing, coveredBy: [...new Set(coveredBy)], drafts, draftsWithoutSpans }
}

/* ------------------------------ 闸门 ------------------------------ */

/**
 * 三档：`off`（不查）/ `warn`（照写，但把缺口摆出来）/ `enforce`（拒写）。
 *
 * **默认 warn**（core 层）：core 自己也服务面板/脚本，一刀切会把人类操作一并挡住。
 * **真正的强制点在工具层**：index.js 的 DEFAULT_CONFIG.twoPhase = 'enforce'，agent 走 wb_write 一律强制；
 * 面板/脚本调用 core 时没有这个 config，落到 warn（可见但不拦）。—— 人可以做，agent 不行。
 * `warn` 只留给两类调用方：① 插件自己的老路径（`docText`、面板直接成文）在过渡期显式降档；
 * ② 用户在面板里主动关掉。默认沉默地放行，等于把"删减不可见"当成常态。
 * 开关来源：`context.config.twoPhase` > profile 面板设置 > 工作区 settings.json。
 */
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
      /* 没这个文件或坏了：下一处 */
    }
  }
  return 'warn'
}

/**
 * 写条目之前调用：声明了溯源就必须先拆解。
 * `enforce` 抛 NEEDS_DRAFT；`warn` 返回缺口让调用方挂警告。
 * @param {{markdown: string, entryName: string}} input
 * @returns {{mode: string, checked: boolean, spans: number, drafts: string[], missing: object[]}}
 */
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

/* ------------------------------ 台账（审计用） ------------------------------ */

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

/** 草稿落盘后登记：记下它覆盖了哪些来源区间（供对账与面板展示）。 */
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
    // 台账是审计副产物，写不进去也不能让草稿本身失败
  }
}


/**
 * 给 status / validate / 面板看的量化状态。
 *
 * 2026-12-01 修：这里原来有个 `entriesRecorded: Object.keys(ledger.entries).length`，
 * 但全仓**只有** `recordDraft` 写过 `ledger.drafts[...]`，`ledger.entries` 从来没被写过 ——
 * 那个字段永远返回 0。一个恒为 0 的指标比没有指标更糟：读的人会以为"一条都没记"，从而去查不存在的问题。
 * 所以删掉，而不是留着占位。将来真要做"条目↔草稿"对账，先给 ledger.entries 配一个写入点。
 *
 * @returns {{drafts: number, spans: number, draftsWithoutSpans: string[], ready: boolean}}
 */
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

