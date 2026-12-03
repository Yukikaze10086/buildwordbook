// * 条目文档 —— 解析与校验（条目文档方案 v3 §2 / §3 / §4 / §5）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-shortdoc

import fs from 'node:fs'
import path from 'node:path'

/** 文件名分隔符：全角竖线 U+FF5C。 */
export const SEPARATOR = '\uFF5C'

/** 六个内容类 + 其他（§2.1）。顺序即成品的顶层分区顺序。 */
export const CATEGORIES = Object.freeze([
  {
    id: 'world',
    name: '世界观',
    description: '这个世界怎么运转：底层结构、宇宙形态、能量与规则体系、世界法则与禁忌、力量体系与修炼。',
  },
  { id: 'geography', name: '世界地理', description: '这些都发生在哪里：大陆、区域、场所、环境、气候、位置关系。' },
  { id: 'species', name: '种族与生命', description: '谁活在这个世界里：种族、物种、血统、生命形态、生理构造。' },
  { id: 'organization', name: '组织与势力', description: '谁在管事：国家、政体、团体、势力、组织及其关系。' },
  { id: 'artifact', name: '器物与技术', description: '他们用什么：造物、装备、道具、器械、材料。' },
  { id: 'history', name: '历史与事件', description: '之前发生过什么：时间线、重大事件、传说、预言。' },
  {
    id: 'other',
    name: '其他',
    description: '六个内容类都不确定时先放这里 —— 它不是内容类型，是认知状态，列出来等你归类，可以清空。',
  },
])

export const CATEGORY_NAMES = Object.freeze(CATEGORIES.map((c) => c.name))
export const CATEGORY_IDS = Object.freeze(CATEGORIES.map((c) => c.id))

/** legacy：v2.2 的三分类只允许**读**，不允许新写（条目文档校验不接受）。 */
export const LEGACY_CATEGORY_NAMES = Object.freeze({ 细节设定: 'detail', 细节: 'detail', 组织: 'organization' })

const BY_NAME = new Map(CATEGORIES.map((c) => [c.name, c]))
const BY_ID = new Map(CATEGORIES.map((c) => [c.id, c]))

export function categoryByName(name) {
  return BY_NAME.get(String(name ?? '').trim()) ?? null
}

export function categoryById(id) {
  return BY_ID.get(String(id ?? '').trim()) ?? null
}

/**
 * 旧 detail 分类 → other（只读映射，渲染与统计用；不写回文件）。
 * 2026-12-03：原 `src/categories.mjs` 的兼容层并入本文件 —— 它只有 26 行，却要多一跳 import，
 * 而分类表的唯一事实源本来就是这里。
 */
const LEGACY_TO_OTHER = Object.freeze({ detail: 'other' })

/** 旧分类 id → 现分类 id（渲染与统计用；不写回文件）。 */
export function migrateCategoryId(id) {
  return LEGACY_TO_OTHER[id] ?? id
}

/** 分类 id 或中文名 → 规范 id；认不出回 null。 */
export function normalizeCategory(value) {
  if (!value) return null
  const raw = String(value).trim()
  if (!raw) return null
  if (CATEGORY_IDS.includes(raw)) return raw
  const migrated = migrateCategoryId(raw)
  if (CATEGORY_IDS.includes(migrated)) return migrated
  const byName = categoryByName(raw)
  return byName ? byName.id : null
}

/** 条目文档的字段名（父子两级同一套）。`来源：` 是 `用户原文：` 的历史写法，一并接受。 */
/** 字段起点行。`来源：` 是 `用户原文：` 的历史写法（归一时会改名）。 */
export const FIELD_RE = /^(简介|详情|用户原文|来源|AI\s?补充|未收录)\s*[：:]\s*(.*)$/

/**
 * 子条目的**提示**阈值（不是上限）。
 *
 * 一个条目文档 = 一个条目实体，**子条目数量不设限制**（用户 2026-10-13 明确）。
 * 超过这个数只说明「可能有多个实体挤在一篇里」，给一条提示，绝不引导拆分内容。
 */
export const MAX_CHILDREN = 50
/** 子分类段数上限（再深说明归类失控，告警）。 */
export const MAX_SUB_DEPTH = 3

/** AI 补充里的三种口径 → 渲染器的 kind。 */
const AI_KIND_PREFIX = [
  [/^(整理|忠实整理|归并)\s*[：:]/, 'candidate'],
  [/^(扩写|新增|补充)\s*[：:]/, 'supplement'],
  [/^(推理|推断|猜测)\s*[：:]/, 'note'],
]

/* ------------------------------ 文件名 ------------------------------ */

/**
 * 解析条目文档文件名。
 * @returns {{ok: boolean, errors: string[], categoryName?: string, categoryId?: string, subPath?: string[], entryName?: string}}
 */
export function parseFileName(fileName) {
  const base = String(fileName ?? '').replace(/\.(txt|md|markdown)$/i, '')
  const segs = base.split(SEPARATOR).map((s) => s.trim())
  const errors = []

  if (segs.length < 2) {
    errors.push(
      `文件名「${fileName}」不合法：至少要两段，形如「世界观${SEPARATOR}种族${SEPARATOR}天使.txt」（分隔符是全角竖线 ${SEPARATOR}）。`,
    )
    return { ok: false, errors }
  }
  const categoryName = segs[0]
  const entryName = segs[segs.length - 1]
  const subPath = segs.slice(1, -1)

  const cat = categoryByName(categoryName)
  if (!cat) {
    const legacy = LEGACY_CATEGORY_NAMES[categoryName]
    errors.push(
      legacy
        ? `文件名第 1 段「${categoryName}」是旧分类（v2.2），已废弃 —— 现行分类是：${CATEGORY_NAMES.join(' / ')}。`
        : `文件名第 1 段「${categoryName}」不是合法大分类 —— 只能是：${CATEGORY_NAMES.join(' / ')}。`,
    )
    return { ok: false, errors }
  }
  if (!entryName) errors.push(`文件名「${fileName}」没有条目名（最后一段是空的）。`)
  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, errors: [], categoryName: cat.name, categoryId: cat.id, subPath, entryName }
}

/* ------------------------------ 定位符 ------------------------------ */

/**
 * 解析一行定位符（§4）：仓库内相对路径 / 绝对路径 / 分享链接，路径可带行区间 `#435-582`。
 * @returns {{ok: boolean, raw: string, path: string|null, url: string|null, from: number|null, to: number|null, error?: string}}
 */
export function parseLocator(rawLine) {
  const raw = String(rawLine ?? '').trim()
  if (raw === '') return { ok: false, raw, path: null, url: null, from: null, to: null, error: '空行' }

  const urlMatch = /^https?:\/\/\S+$/.exec(raw)
  if (urlMatch) return { ok: true, raw, path: null, url: urlMatch[0], from: null, to: null }

  const m = /^(.*?)\s*#\s*(\d+)\s*(?:[-–~]\s*(\d+))?\s*$/.exec(raw)
  if (!m) {
    // 没有行号：路径形如 xxx.txt
    if (/[\\/]|\.(txt|md|markdown|html|htm|docx|jsonl|zstd|zip)$/i.test(raw)) {
      return { ok: true, raw, path: raw, url: null, from: null, to: null }
    }
    return { ok: false, raw, path: null, url: null, from: null, to: null, error: '既不是链接，也不像文件路径' }
  }
  const filePart = m[1].trim()
  const from = Number(m[2])
  const to = m[3] === undefined ? from : Number(m[3])
  if (!filePart) {
    return { ok: false, raw, path: null, url: null, from: null, to: null, error: `只有行号没有路径：${raw}` }
  }
  if (to < from) {
    return { ok: false, raw, path: null, url: null, from: null, to: null, error: `行区间倒置：${raw}` }
  }
  return { ok: true, raw, path: filePart, url: null, from, to }
}

export function looksLikeLocator(line) {
  const t = line.trim()
  if (t === '') return false
  if (/^https?:\/\//.test(t)) return true
  if (/^>\s?/.test(t)) return false
  // 带行号，或看起来像文件路径
  if (/^.+?\s*#\s*\d+/.test(t)) return true
  return /[\\/]|\.(txt|md|markdown|html|htm|docx|jsonl|zstd|zip)$/i.test(t)
}

/* ------------------------------ 解析正文 ------------------------------ */

/**
 * 解析一份条目文档的正文（不含文件名校验）。
 *
 * 规则（§3，零歧义）：
 *   1. 行首 `# ` = 条目名（全文仅一处）
 *   2. 行首 `## ` = 子条目名
 *   3. 行首匹配 `^(简介|详情|用户原文|来源|AI 补充)：` = 字段起点
 *   4. 字段值 = 从该行到下一个字段名或 `#`/`##` 之前的全部内容
 *   5. 其余散落文本归入最近一个字段；在任何字段之前 → 忽略并告警
 *
 * @returns {{ok: boolean, errors: string[], warnings: string[], head: object|null, children: object[]}}
 */
export function parseBody(text, { fileName = '' } = {}) {
  const errors = []
  const warnings = []
  const lines = String(text ?? '').split(/\r?\n/)

  let head = null
  let current = null
  let currentField = null
  let sawAnything = false

  const startBlock = (title, lineNo) => {
    const block = {
      title,
      line: lineNo,
      fields: { 简介: [], 详情: [], 用户原文: [], AI补充: [], 未收录: [] },
      stray: [],
    }
    return block
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const lineNo = i + 1

    if (/^#\s+/.test(line)) {
      sawAnything = true
      const title = line.replace(/^#\s+/, '').trim()
      if (head) {
        errors.push(`第 ${lineNo} 行又出现了一个「# 」：条目文档只能有一个顶层条目名（第一行）。`)
      } else {
        head = startBlock(title, lineNo)
        current = head
        currentField = null
      }
      continue
    }
    if (/^##\s+/.test(line)) {
      sawAnything = true
      const title = line.replace(/^##\s+/, '').trim()
      const child = startBlock(title, lineNo)
      if (!head) {
        errors.push(`第 ${lineNo} 行出现子条目「${title}」，但前面没有「# 条目名」。`)
      }
      if (!title) errors.push(`第 ${lineNo} 行子条目名为空。`)
      current = child
      currentField = null
      if (head) head.children = head.children ?? []
      if (head) head.children.push(child)
      continue
    }

    const m = FIELD_RE.exec(line)
    if (m) {
      sawAnything = true
      // 字段名归一：`来源：` 是 `用户原文：` 的历史写法；`AI 补充` 去掉空格
      const raw = m[1].replace(/\s/g, '')
      const name = raw === '来源' ? '用户原文' : raw
      currentField = name
      if (!current) {
        errors.push(`第 ${lineNo} 行出现字段「${name}：」，但它不属于任何条目（缺「# 条目名」）。`)
        continue
      }
      const inline = m[2].trim()
      if (inline) current.fields[name].push(inline)
      continue
    }

    if (!sawAnything && line.trim() !== '') {
      warnings.push(`第 ${lineNo} 行在任何字段之前，已忽略：「${line.trim().slice(0, 40)}」`)
      continue
    }
    if (!current || !currentField) {
      if (line.trim() !== '') {
        if (current) current.stray.push(line.trim())
        else warnings.push(`第 ${lineNo} 行不在任何字段里，已忽略。`)
      }
      continue
    }
    current.fields[currentField].push(line)
  }

  if (!head) {
    errors.push(
      fileName
        ? `「${fileName}」第一行必须是「# 条目名」，没找到。`
        : '第一行必须是「# 条目名」，没找到。',
    )
    return { ok: false, errors, warnings, head: null, children: [] }
  }

  for (const block of [head, ...(head.children ?? [])]) {
    if (block.stray.length > 0) {
      warnings.push(`条目「${block.title}」有 ${block.stray.length} 行不在任何字段里，已忽略。`)
    }
  }

  const finish = (block) => {
    const fields = block.fields
    return {
      title: block.title,
      summary: fields['简介'].join('\n').trim(),
      detail: fields['详情'].join('\n').trim(),
      sourceBlock: fields['用户原文'].join('\n').trim(),
      aiBlock: fields['AI补充'].join('\n').trim(),
      /** 改写/省略申报：有内容就说明这条条目动过原文的哪些部分 */
      omission: fields['未收录'].join('\n').trim(),
    }
  }

  const out = finish(head)
  out.children = (head.children ?? []).map(finish)
  return { ok: errors.length === 0, errors, warnings, head: out, children: out.children }
}

/* --------------------------- 用户原文 / AI 补充 --------------------------- */

/**
 * 解析 `用户原文：` 块 → 定位符 + 引用原文。
 * 一行定位符开一条，紧随其后的 `> ` 行是它的原文（§3：引用挂在前一个定位符上）。
 */
export function parseSourceBlock(blockText) {
  const items = []
  let current = null
  for (const rawLine of String(blockText ?? '').split(/\r?\n/)) {
    const line = rawLine.trimEnd()
    const t = line.trim()
    if (t === '') continue
    if (/^>\s?/.test(t)) {
      const quote = t.replace(/^>\s?/, '')
      if (!current) {
        current = { locator: null, quotes: [] }
        items.push(current)
      }
      if (quote !== '') current.quotes.push(quote)
      continue
    }
    if (looksLikeLocator(t)) {
      current = { locator: parseLocator(t), quotes: [] }
      items.push(current)
      continue
    }
    // 不是定位符也不是引用：当作紧邻的补充说明，挂在当前项上
    if (current) current.quotes.push(t)
  }
  return items
}

/** 解析 `AI 补充：` 块 → { text, kind, source, quote } 列表。 */
export function parseAiBlock(blockText) {
  const items = []
  let current = null
  const push = (item) => {
    items.push(item)
    current = item
  }
  for (const rawLine of String(blockText ?? '').split(/\r?\n/)) {
    const t = rawLine.trim()
    if (t === '') continue
    if (/^>\s?/.test(t)) {
      const quote = t.replace(/^>\s?/, '')
      if (!current) push({ text: '', kind: 'supplement', source: null, quote: '' })
      current.quote = current.quote ? `${current.quote}\n${quote}` : quote
      continue
    }
    if (looksLikeLocator(t)) {
      push({ text: '', kind: 'supplement', source: parseLocator(t), quote: '' })
      continue
    }
    let kind = 'supplement'
    let text = t
    for (const [re, k] of AI_KIND_PREFIX) {
      if (re.test(t)) {
        kind = k
        text = t.replace(re, '').trim()
        break
      }
    }
    if (current && current.text === '' && !current.quote) {
      current.text = text
      current.kind = kind
    } else {
      push({ text, kind, source: null, quote: '' })
    }
  }
  return items.filter((it) => it.text !== '' || it.quote !== '')
}

/* ------------------------------ 来源判层 ------------------------------ */

const USER_ROLES = new Set(['user-material'])
const AI_ROLES = new Set(['assistant-restate', 'assistant-output', 'assistant-reasoning'])
const MIXED_ROLES = new Set(['conversation'])

function normPathKey(p) {
  return path.resolve(String(p ?? '')).replace(/\\/g, '/').toLowerCase()
}

/**
 * 建一个定位符解析器：拿路径去查**已确认来源清单**的 role（§4 的判定方式）。
 *
 * 清单来自 `worldbook.sources.json`（2.0 的 `src/manifest.mjs#buildStarterManifest` 生成；那个模块 2.1 已丢弃，
 * 现在由 `panel/pipeline.mjs` 的扫描/确认流程写同一份文件）。
 * 清单缺失时不假装能判：返回 `unjudged`，由调用方给出告警 —— 这比默认「用户侧」安全。
 *
 * @param {{manifest?: object|null, cwd: string, repoDir: string}} args
 */
export function buildRoleResolver({ manifest = null, cwd, repoDir } = {}) {
  const byPath = new Map()
  const byName = new Map()
  const dir = repoDir ?? cwd

  for (const s of manifest?.sources ?? []) {
    if (!s?.path) continue
    const key = normPathKey(s.path)
    if (!byPath.has(key)) byPath.set(key, s)
    const base = path.basename(s.path).toLowerCase()
    if (!byName.has(base)) byName.set(base, [])
    byName.get(base).push(s)
  }

  const hasManifest = byPath.size > 0

  const candidates = (locatorPath) => {
    const raw = String(locatorPath ?? '').trim()
    if (path.isAbsolute(raw)) return [raw]
    return [path.resolve(cwd, raw), path.resolve(dir, raw), path.resolve(dir, path.basename(raw))]
  }

  /**
   * @returns {{matched: boolean, role: string|null, layer: 'user'|'ai'|'mixed'|'unknown'|'unjudged'|'excluded', confirmed: boolean, entry: object|null, byName: boolean}}
   */
  const resolve = (locatorPath) => {
    if (!hasManifest) {
      return { matched: false, role: null, layer: 'unjudged', confirmed: false, entry: null, byName: false }
    }
    for (const cand of candidates(locatorPath)) {
      const hit = byPath.get(normPathKey(cand))
      if (hit) return { ...roleToLayer(hit.role), matched: true, role: hit.role, confirmed: hit.confirmed === true, entry: hit, byName: false }
    }
    const base = path.basename(String(locatorPath ?? '')).toLowerCase()
    const list = byName.get(base)
    if (list && list.length === 1) {
      const hit = list[0]
      return { ...roleToLayer(hit.role), matched: true, role: hit.role, confirmed: hit.confirmed === true, entry: hit, byName: true }
    }
    return { matched: false, role: null, layer: 'unknown', confirmed: false, entry: null, byName: false }
  }

  return { resolve, hasManifest, size: byPath.size }
}

function roleToLayer(role) {
  if (USER_ROLES.has(role)) return { layer: 'user' }
  if (AI_ROLES.has(role)) return { layer: 'ai' }
  if (MIXED_ROLES.has(role)) return { layer: 'mixed' }
  if (role === 'exclude') return { layer: 'excluded' }
  return { layer: 'unknown' }
}

/* ------------------------------ 单文件校验 ------------------------------ */

/**
 * 解析 + 校验一份条目文档（V1–V13，§5）。
 *
 * 两类后果：
 *   · 结构错误（V1–V7）→ 跳过该文件
 *   · 引用错误（V8/V9 + 权威性）→ 跳过该条目
 *   · 告警（V2b/V10–V13）→ 照常处理
 *
 * @returns {{ok: boolean, doc: object|null, errors: string[], warnings: string[]}}
 */
export function validateShortdoc({ file, text, resolver, fileName } = {}) {
  const name = fileName ?? path.basename(file ?? '')
  const errors = []
  const warnings = []

  const fn = parseFileName(name)
  if (!fn.ok) {
    return { ok: false, doc: null, errors: fn.errors.map((e) => `${name}：${e}`), warnings }
  }
  if (fn.categoryId === 'other') {
    warnings.push(`${name}：大分类是「其他」——这是认知状态不是内容类型，列出来等你确认归类。`)
  }
  if (fn.subPath.length > MAX_SUB_DEPTH) {
    warnings.push(`${name}：子分类有 ${fn.subPath.length} 段（上限 ${MAX_SUB_DEPTH}），再深说明归类失控。`)
  }
  if (fn.subPath.some((s) => s === '')) {
    errors.push(`${name}：子分类路径里有空段（连续两个分隔符）。`)
  }
  if (errors.length > 0) return { ok: false, doc: null, errors, warnings }

  let body
  try {
    body = parseBody(text, { fileName: name })
  } catch (error) {
    return { ok: false, doc: null, errors: [`${name}：解析失败（${error.message}）`], warnings }
  }
  errors.push(...body.errors.map((e) => `${name}：${e}`))
  warnings.push(...body.warnings.map((w) => `${name}：${w}`))
  if (!body.head) return { ok: false, doc: null, errors, warnings }

  // V4：`# 条目名` 必须等于文件名最后一段
  if (body.head.title !== fn.entryName) {
    errors.push(
      `${name}：条目名不一致 —— 文件里是「# ${body.head.title}」，文件名最后一段是「${fn.entryName}」。两者必须完全一致。`,
    )
  }
  // V7：子条目名不重复
  const seen = new Set()
  for (const c of body.head.children) {
    if (seen.has(c.title)) errors.push(`${name}：子条目名「${c.title}」重复了（V7）。`)
    seen.add(c.title)
  }
  if (body.head.children.length > MAX_CHILDREN) {
    // 注意：**这不是「子条目太多」的批评**。子条目数量不设限制（一个条目文档 = 一个条目实体）。
    // 这条只是怀疑「文件写串了」或「两个实体挤在一篇里」的提示，所以措辞不引导拆分。
    warnings.push(
      `${name}：子条目有 ${body.head.children.length} 个（超过 ${MAX_CHILDREN}）。` +
        `子条目数量本身不限，但这么多通常意味着**两个实体被写在了一篇里**——请确认是不是该拆成两个**条目文档**，而不是拆子条目。`,
    )
  }

  // 到这里为止的错误都是**结构错误**（V1–V7）→ 跳过整篇（§5）
  if (errors.length > 0) return { ok: false, doc: null, errors, warnings }

  const resolve = resolver?.resolve ?? (() => ({ matched: false, layer: 'unjudged', confirmed: false, entry: null }))
  if (!resolver?.hasManifest) {
    warnings.push(`${name}：还没有已确认的来源清单，无法判定引用所属层 —— 先点「扫描并生成清单」再复核。`)
  }

  /** 处理一个条目（父或子）的 用户原文 / AI 补充。 */
  const handle = (block, label) => {
    const entryErrors = []
    const entryWarnings = []
    const sources = []
    const quotes = []
    const aiSupplement = []

    const srcItems = parseSourceBlock(block.sourceBlock)
    const locators = srcItems.filter((it) => it.locator)
    if (locators.length === 0) {
      entryErrors.push(`${name}：${label}没有任何「用户原文：」定位符 —— 每条设定都要能指回它从哪来（V8）。`)
    }
    for (const it of srcItems) {
      if (!it.locator) continue
      const loc = it.locator
      if (!loc.ok) {
        entryErrors.push(`${name}：${label}的定位符无法解析：「${loc.raw}」（${loc.error}）`)
        continue
      }
      const info = resolve(loc.path ?? loc.url)
      const refLabel = loc.path ?? loc.url
      const ref = loc.from !== null ? `#${loc.from}-${loc.to}` : ''
      if (loc.path) {
        if (info.layer === 'excluded') {
          entryErrors.push(`${name}：${label}引用了清单里声明为「排除」的来源「${refLabel}」。`)
        } else if (info.layer === 'unknown') {
          entryErrors.push(
            `${name}：${label}的定位符「${refLabel}」匹配不到任何已确认来源 —— 不许凭空引用（V9）。` +
              (resolver?.hasManifest ? '请先在清单里确认它。' : ''),
          )
        } else if (info.layer === 'ai') {
          entryErrors.push(
            `${name}：${label}把 **AI 侧来源** 写进了「用户原文」：「${refLabel}」（role=${info.role}）—— 这就是权威性违反。`,
          )
        } else if (info.layer === 'mixed') {
          entryWarnings.push(
            `${name}：${label}引用了对话记录「${refLabel}」—— 里面有用户的也有 AI 的话，请写上行号（\`#起-止\`）以便判层。`,
          )
        } else if (info.layer === 'unjudged') {
          entryWarnings.push(`${name}：${label}的来源「${refLabel}」暂无法判层（尚无清单）。`)
        }
        if (info.matched && info.entry?.confirmed !== true) {
          entryWarnings.push(
            `${name}：${label}的来源「${refLabel}」还没在清单里确认（confirmed 仍为 false）—— 确认后判层才算数。`,
          )
        }
        if (info.byName) {
          entryWarnings.push(
            `${name}：${label}的「${refLabel}」是按文件名匹配到清单的（路径写法与清单不同）。` +
              `同名文件多份时这条判层会错 —— 跑一次 \`tools/upgrade-workspace.mjs <工作区>\` 可批量归位引用。`,
          )
        }
      }
      const kind = info.layer === 'ai' ? 'ai' : info.layer === 'user' ? 'user' : 'unknown'
      const source = {
        title: refLabel,
        path: loc.path ?? '',
        url: loc.url ?? '',
        kind,
        role: info.role ?? null,
        note: loc.from !== null ? `行 ${loc.from}-${loc.to}` : '',
      }
      sources.push(source)
      for (const q of it.quotes) {
        quotes.push({ text: q, source: refLabel, ref, kind })
      }
    }

    for (const it of parseAiBlock(block.aiBlock)) {
      const src = it.source
      let kind = it.kind
      let ref = ''
      if (src && src.ok) {
        const info = resolve(src.path ?? src.url)
        if (src.path && (info.layer === 'user' || info.layer === 'mixed')) {
          // AI 补充里挂用户侧原文：这是 §14 的写法（AI 原文片段来自 AI 侧，但用户原文也可附随）
          entryWarnings.push(
            `${name}：${label}的「AI 补充」里挂了用户侧来源「${src.path}」—— 若那段其实是用户原话，请移到「用户原文」。`,
          )
        }
        ref = src.from !== null ? `#${src.from}-${src.to}` : ''
      }
      aiSupplement.push({
        text: it.text,
        kind,
        source: src?.path ?? src?.url ?? '',
        ref,
        quote: it.quote ?? '',
      })
    }

    if (!block.summary.trim() && !block.detail.trim()) {
      entryWarnings.push(`${name}：${label}的「简介」与「详情」都是空的（V11）。`)
    }
    return { entryErrors, entryWarnings, sources, quotes, aiSupplement }
  }

  const head = handle(body.head, `条目「${body.head.title}」`)
  errors.push(...head.entryErrors)
  warnings.push(...head.entryWarnings)

  const children = []
  for (const c of body.head.children) {
    const r = handle(c, `子条目「${c.title}」`)
    errors.push(...r.entryErrors)
    warnings.push(...r.entryWarnings)
    // 引用错误 → 跳过该条目（§5）：出问题的子条目不进派生结果，其余照常
    if (r.entryErrors.length > 0) continue
    children.push({
      key: `${fn.entryName}${SEPARATOR}${c.title}`,
      title: c.title,
      summary: c.summary,
      detail: c.detail,
      sources: r.sources,
      quotes: r.quotes,
      aiSupplement: r.aiSupplement,
      ...(c.omission ? { omission: c.omission } : {}),
    })
  }

  // 父条目的引用错误同样跳过整篇（一个文件就是一条设定）
  if (head.entryErrors.length > 0) {
    return { ok: false, doc: null, errors, warnings }
  }

  const doc = {
    file,
    fileName: name,
    key: fn.entryName,
    title: body.head.title,
    categoryName: fn.categoryName,
    categoryId: fn.categoryId,
    subPath: fn.subPath,
    sectionName: fn.subPath.length > 0 ? fn.subPath.join(SEPARATOR) : fn.categoryName,
    summary: body.head.summary,
    detail: body.head.detail,
    sources: head.sources,
    quotes: head.quotes,
    aiSupplement: head.aiSupplement,
    ...(body.head.omission ? { omission: body.head.omission } : {}),
    children,
  }

  return { ok: errors.length === 0, doc, errors, warnings }
}

/* ------------------------------ 目录扫描 ------------------------------ */

/** 列出条目文档目录里的 `.txt` / `.md`（不递归：条目文档是平铺的）。 */
export function listShortdocs(docsDir) {
  if (!fs.existsSync(docsDir)) return { exists: false, files: [] }
  const files = []
  for (const entry of fs.readdirSync(docsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    if (entry.name.startsWith('.') || entry.name.startsWith('~$')) continue
    if (!/\.(txt|md|markdown)$/i.test(entry.name)) continue
    files.push(path.join(docsDir, entry.name))
  }
  files.sort()
  return { exists: true, files }
}

/**
 * 扫描并校验整个条目文档目录（一次跑完，收集**全部**问题 —— §5 的明确要求）。
 *
 * @returns {{
 *   ok: boolean, exists: boolean, dir: string,
 *   docs: object[], errors: string[], warnings: string[],
 *   counts: {files: number, ok: number, structural: number, reference: number, entries: number, children: number, byCategory: Record<string, number>},
 *   unclassified: string[], duplicates: Array<{key: string, files: string[]}>
 * }}
 */
export function scanShortdocs({ docsDir, resolver } = {}) {
  const { exists, files } = listShortdocs(docsDir)
  const docs = []
  const errors = []
  const warnings = []
  const structural = []
  const reference = []

  for (const file of files) {
    let text = ''
    try {
      text = fs.readFileSync(file, 'utf8')
    } catch (error) {
      errors.push(`${path.basename(file)}：读取失败（${error.message}）`)
      structural.push(path.basename(file))
      continue
    }
    const r = validateShortdoc({ file, text, resolver })
    if (r.doc) docs.push(r.doc)
    // 分类问题：结构错误还是引用错误，按文件名能不能解析来分
    const nameOk = parseFileName(path.basename(file)).ok
    const bucket = nameOk ? reference : structural
    for (const e of r.errors) {
      errors.push(e)
      if (!bucket.includes(path.basename(file))) bucket.push(path.basename(file))
    }
    warnings.push(...r.warnings)
  }

  /**
   * 条目粒度检查（用户 2026-10-13 明确定义）。
   *
   * 正确形态：**一个条目文档 = 一个条目实体**，实体内部的各个侧面写成 `##` 子条目，
   * **子条目数量不设限制**。理由是这个文档就是「之后针对某一个种族或设定做修改」的单位，
   * 所以实体本身才是拆分依据，侧面不是。
   *
   * 由此推出一条精确的判据（不猜语义、只看名字）：
   * **同一个大分类路径下，不允许出现两篇条目名完全相同的条目文档。**
   * 同名会派生出一条被融合的条目，而它们本该是**同一条目里的不同子条目**，
   * 或者是两个名字不同的实体。
   */
  const byKey = new Map()
  for (const d of docs) {
    if (!byKey.has(d.key)) byKey.set(d.key, [])
    byKey.get(d.key).push(d)
  }
  const duplicates = []
  for (const [key, list] of byKey) {
    if (list.length < 2) continue
    duplicates.push({ key, files: list.map((d) => d.fileName) })
    const cats = new Set(list.map((d) => d.categoryId))
    const names = list.map((d) => d.fileName).join('、')
    if (cats.size > 1) {
      warnings.push(
        `条目名「${key}」出现在多个大分类里：${names} —— 同名会被融合成一条，请确认是否真的同一个东西。`,
      )
    } else {
      warnings.push(
        `同一个大分类下有 ${list.length} 篇条目名完全相同的条目文档：「${key}」（${names}）。` +
          `一个条目文档就是一个条目 —— 请把它们合成**一篇**（侧面写成 \`## 子条目\`，子条目数量不限），` +
          `或给确实不同的东西起不同的条目名。派生时它们会被融合成一条，现在拆着改起来会漏。`,
      )
    }
  }

  const byCategory = {}
  for (const id of CATEGORY_IDS) byCategory[id] = 0
  for (const d of docs) byCategory[d.categoryId] = (byCategory[d.categoryId] ?? 0) + 1

  return {
    ok: errors.length === 0,
    exists,
    dir: docsDir,
    docs,
    errors,
    warnings,
    counts: {
      files: files.length,
      ok: docs.length,
      structural: structural.length,
      reference: reference.length,
      entries: docs.length,
      children: docs.reduce((n, d) => n + d.children.length, 0),
      byCategory,
    },
    unclassified: docs.filter((d) => d.categoryId === 'other').map((d) => d.fileName),
    duplicates,
  }
}

/** 人可读的校验报告（写进索引 JSON 与面板/工具回执）。 */
export function renderScanReport(scan) {
  const head = `条目文档校验：${scan.counts.files} 篇，通过 ${scan.counts.ok} 篇，${scan.counts.structural} 篇结构错误，${scan.counts.reference} 篇引用错误`
  const lines = [head]
  for (const e of scan.errors.slice(0, 40)) lines.push(`✗ ${e}`)
  if (scan.errors.length > 40) lines.push(`…另有 ${scan.errors.length - 40} 项错误`)
  for (const w of scan.warnings.slice(0, 20)) lines.push(`⚠ ${w}`)
  if (scan.warnings.length > 20) lines.push(`…另有 ${scan.warnings.length - 20} 项提醒`)
  return lines.join('\n')
}



