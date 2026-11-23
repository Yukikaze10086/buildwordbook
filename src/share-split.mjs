/**
 * 分享链接 → 本地资料文件的**公共实现**（渲染 / 落盘 / 登记）。
 *
 * 为什么要有这一层：同一个转换有两个入口，而它们的输入形状不同 ——
 *   · `ops.splitShareSources()`（面板「扫描并生成清单」触发）：**还没有 IR**，
 *     只有分享适配器刚取回来的 `session.messages`（每条带 kind / turn）；
 *   · `scripts/split-share.mjs`（已有 IR 时补拆/重拆）：输入是 `separation.json`
 *     的分桶（baseline / baselineCandidate / supplement / notes）。
 * 两条入口若各写一份渲染逻辑，迟早会漂移出两种文件格式。所以只留这一份。
 *
 * 产出（一个链接两个文件，命名沿用仓库既有习惯 `<名字>.txt` / `<名字>-附件.txt`）：
 *   用户轮        → role `user-material`，可被条目文档 `用户原文：` 引用
 *   AI 正文与推理 → role `assistant-output`，只能进条目文档的「AI 补充」
 */
import fs from 'node:fs'
import path from 'node:path'
import { estimateTokens } from './estimate.mjs'
import { SOURCE_ROLES } from './source-roles.mjs'
import { REPO_DIR_NAME, REPO_LINKS_DIR_NAME } from './workspace-layout.mjs'

/** 拆出来的两个文件登记进来源清单时用的角色。 */
export const SHARE_ROLE_USER = 'user-material'
export const SHARE_ROLE_AI = 'assistant-output'

/** 分享页标题为占位值时不拿它当文件名（分享适配器的已知告警）。 */
const PLACEHOLDER_TITLES = new Set(['shared conversation', 'shared chat', 'deepseek', ''])

/**
 * kind → 归哪一边；未列出的 kind（unmarked / 工具轨迹 / 运行时注入）不落进这两个文件。
 *
 * 注意 `user-input` 与 `user-material` 都要收：分享适配器给的是 `user-input`
 * （`ir.mjs` 的 KIND.USER_INPUT），只有走完 `separate()` 之后才在 IR 里显示为 baseline，
 * 而扫描清单这条路**还没跑过 separate**。
 */
const KIND_BUCKET = {
  'user-input': 'user',
  'user-material': 'user',
  'assistant-restate': 'ai',
  'assistant-text': 'ai',
  'assistant-reasoning': 'ai',
}

/** IR 的桶 → 归哪一边。 */
const LAYER_BUCKET = {
  baseline: 'user',
  baselineCandidate: 'ai',
  supplement: 'ai',
  notes: 'ai',
}

/** AI 侧小节名与轮内排序：正文在前、推理在后（IR 里 notes 的 order 反而更小）。 */
const SECTION = {
  'assistant-text': { rank: 0, name: '正文' },
  supplement: { rank: 0, name: '正文' },
  'assistant-restate': { rank: 1, name: '忠实整理' },
  baselineCandidate: { rank: 1, name: '忠实整理' },
  'assistant-reasoning': { rank: 2, name: '推理' },
  notes: { rank: 2, name: '推理' },
}

const KIND_LABEL = {
  'assistant-text': 'AI 正文',
  'assistant-restate': 'AI 忠实整理',
  'assistant-reasoning': 'AI 推理',
}

/** 分享链接的识别（DS 分享页）。 */
export const SHARE_URL_RE = /chat\.deepseek\.com\/share\//

/* ---------------------------------- 命名 ---------------------------------- */

/** 分享链接里可安全当文件名的字符集之外一律换成 `-`。 */
export function safeName(text) {
  return String(text ?? '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s-]+|[.\s-]+$/g, '')
    .slice(0, 60)
}

/** 从 URL 或裸 id 里取出 shareId。 */
export function shareIdOf(input) {
  const raw = String(input ?? '').trim()
  const m = /\/share\/([A-Za-z0-9_-]+)/.exec(raw)
  if (m) return m[1]
  return /^[A-Za-z0-9_-]+$/.test(raw) ? raw : null
}

/** 文件名前缀：显式指定 > 真标题 > shareId（占位标题不配当文件名）。 */
export function shareName({ shareId, title, override }) {
  const forced = safeName(override)
  if (forced) return forced
  const t = String(title ?? '').trim()
  if (t && !PLACEHOLDER_TITLES.has(t.toLowerCase())) {
    const safe = safeName(t)
    if (safe) return safe
  }
  return shareId
}

/* ---------------------------------- 归组 ---------------------------------- */

function sortKey(a, b) {
  return (a.turn ?? 0) - (b.turn ?? 0) || a.rank - b.rank || a.order - b.order
}

/** 扫描路径：直接吃 adapter 的会话消息。 */
export function collectFromMessages(messages = []) {
  const user = []
  const ai = []
  let skipped = 0
  messages.forEach((m, i) => {
    const bucket = KIND_BUCKET[m?.kind]
    if (!bucket) {
      skipped += 1
      return
    }
    const item = {
      turn: m.turn ?? i + 1,
      order: m.order ?? i,
      rank: SECTION[m.kind]?.rank ?? 9,
      section: SECTION[m.kind]?.name ?? 'AI',
      label: KIND_LABEL[m.kind] ?? 'AI',
      text: String(m.text ?? ''),
    }
    ;(bucket === 'user' ? user : ai).push(item)
  })
  user.sort(sortKey)
  ai.sort(sortKey)
  return { user, ai, skipped }
}

/** IR 路径：从 `separation.json` 的分桶里取。 */
export function collectFromIr(ir, shareId) {
  const take = (list, layer) =>
    (list ?? [])
      .filter((m) => m?.ref?.source === 'deepseek-share' && m.ref.shareId === shareId)
      .map((m) => ({
        turn: m.turn,
        order: m.order ?? 0,
        rank: SECTION[layer]?.rank ?? 9,
        section: SECTION[layer]?.name ?? layer,
        label: KIND_LABEL[m.kind] ?? layer,
        text: String(m.text ?? ''),
      }))

  const user = take(ir.baseline, 'baseline')
  const ai = [
    ...take(ir.baselineCandidate, 'baselineCandidate'),
    ...take(ir.supplement, 'supplement'),
    ...take(ir.notes, 'notes'),
  ]
  const skipped = [...(ir.dropped ?? []), ...(ir.needsReview ?? [])].filter(
    (m) => m?.ref?.source === 'deepseek-share' && m.ref.shareId === shareId,
  ).length
  user.sort(sortKey)
  ai.sort(sortKey)
  return { user, ai, skipped }
}

/* ---------------------------------- 渲染 ---------------------------------- */

/** 附件文件里同一轮合并成一块（否则「轮次→行」索引会有两个同号条目）。 */
function mergeByTurn(items) {
  const byTurn = new Map()
  for (const it of items) {
    const turn = it.turn ?? byTurn.size + 1
    if (!byTurn.has(turn)) byTurn.set(turn, { turn, sections: [] })
    byTurn.get(turn).sections.push({ label: it.section, text: it.text })
  }
  return [...byTurn.values()].sort((a, b) => a.turn - b.turn)
}

/**
 * 渲染一份资料文件：抬头（来源 / 规模 / 引用写法 / 未收录）+ **轮次→行索引** + 正文块。
 *
 * 索引是这份文件值钱的地方：agent 读一行索引就能直接 `read offset/limit` 跳到某一轮，
 * 也能直接写出 `#起-止` 引用 —— 不必先 grep、更不必整读。
 */
function renderDoc({ title, metaLines, indexNote, blocks, markerOf }) {
  const PER_LINE = 8
  const head = [`# ${title}`, ...metaLines.map((t) => `> ${t}`), '', indexNote]
  const indexLineCount = Math.max(1, Math.ceil(blocks.length / PER_LINE))

  // 块有两种形状：用户轮是扁平项（一条消息一块），附件是一轮一块、块内多分节
  const sectionsOf = (b) => (Array.isArray(b.sections) ? b.sections : [String(b.text ?? '')])

  // 多行正文必须拆成真正的行来计数（早先按「一个字符串 = 一行」算，索引整体偏移了几百行）
  const bodyOf = (b) => {
    const lines = [markerOf(b)]
    for (const s of sectionsOf(b)) {
      if (typeof s === 'string') lines.push(...String(s).split('\n'))
      else lines.push(`### ${s.label}`, ...String(s.text ?? '').split('\n'))
    }
    lines.push('')
    return lines
  }

  // 抬头 + 索引 + 1 空行 = 正文之前的内容；正文首行是它的下一行（1 基）
  const bodyStart = head.length + indexLineCount + 2
  const starts = []
  let cursor = bodyStart
  for (const b of blocks) {
    starts.push(cursor)
    cursor += bodyOf(b).length
  }

  const indexLines = []
  for (let i = 0; i < blocks.length; i += PER_LINE) {
    indexLines.push(
      blocks
        .slice(i, i + PER_LINE)
        .map((b, j) => `${b.turn}→${starts[i + j]}`)
        .join('  '),
    )
  }
  if (indexLines.length === 0) indexLines.push('（无）')

  return [...head, ...indexLines, '', blocks.flatMap((b) => bodyOf(b)).join('\n')].join('\n')
}

/**
 * 组装一个链接的两份文本。
 * @returns {{name: string, user: {text,count,chars,tokens}, ai: {text,count,chars,tokens}}}
 */
export function buildShareDocs({ shareId, url, items, sourceLabel, name: nameOverride, title, stamp }) {
  const { user, ai, skipped = 0 } = items
  const name = shareName({ shareId, title, override: nameOverride })
  const relBase = `${REPO_DIR_NAME}/${REPO_LINKS_DIR_NAME}/${name}`
  const at = stamp ?? new Date().toISOString()
  const common = [
    `来源链接：${url}`,
    sourceLabel ? `拆自：${sourceLabel}` : '',
    `拆分时间：${at}`,
    `未收录：${skipped} 条无标记片段（dropped / needsReview / 工具 fragment，需要时看原始来源）`,
  ].filter(Boolean)

  const stat = (list) => ({
    count: list.length,
    chars: list.reduce((n, x) => n + x.text.length, 0),
    tokens: estimateTokens(list.map((x) => x.text).join('\n')),
  })

  const userStat = stat(user)
  const userText = renderDoc({
    title: `分享链接（用户轮）· ${name}`,
    metaLines: [
      ...common,
      `规模：${userStat.count} 轮 / ${userStat.chars.toLocaleString()} 字 / 约 ${userStat.tokens.toLocaleString()} tok`,
      `引用写法：${relBase}.txt #起-止`,
    ],
    indexNote: '轮次→行（引用时写 `#起-止`，例如第 12 轮就是该行到下一轮之前）：',
    blocks: user,
    markerOf: (b) => `## #turn ${b.turn}  [用户]`,
  })

  const aiStat = stat(ai)
  const aiText = renderDoc({
    title: `分享链接附件（AI 正文与推理）· ${name}`,
    metaLines: [
      ...common,
      `规模：${aiStat.count} 条 / ${aiStat.chars.toLocaleString()} 字 / 约 ${aiStat.tokens.toLocaleString()} tok`,
      '定位：这是 **AI 侧**材料，只能进条目文档的「AI 补充」，不得写进「用户原文」',
    ],
    indexNote: '轮次→行（同一轮里 `### 正文` 与 `### 推理` 分节）：',
    blocks: mergeByTurn(ai),
    markerOf: (b) => `## #turn ${b.turn}  [AI]`,
  })

  return { name, relBase, user: { ...userStat, text: userText }, ai: { ...aiStat, text: aiText } }
}

/* ---------------------------------- 落盘 ---------------------------------- */

/** 冲突时保留用户已有文件？默认覆盖（这两个文件是脚本产物，可重生成）。 */
export function writeShareDocs({ outDir, name, docs }) {
  fs.mkdirSync(outDir, { recursive: true })
  const out = []
  for (const [kind, doc, suffix] of [
    ['用户轮', docs.user, ''],
    ['AI 正文与推理', docs.ai, '-附件'],
  ]) {
    const file = path.join(outDir, `${name}${suffix}.txt`)
    fs.writeFileSync(file, doc.text, 'utf8')
    out.push({ kind, path: file, bytes: Buffer.byteLength(doc.text, 'utf8'), count: doc.count, url: docs.url })
  }
  return out
}

/** 产出这两个文件的落点路径（不写盘，用于「是否已拆过」的判断）。 */
export function shareFilePaths({ outDir, name }) {
  return {
    user: path.join(outDir, `${name}.txt`),
    ai: path.join(outDir, `${name}-附件.txt`),
  }
}

/**
 * 这个链接**已经拆过没有**？直接读目录里每个 `.txt` 的开头几行找「来源链接：」那一行。
 *
 * 为什么不用文件名去猜：文件名取决于分享标题（占位标题才回退到 shareId），
 * 而标题只有在抓取之后才知道。读文件头既精确又便宜（每个文件只读 600 字符）。
 */
export function findSplitFiles({ outDir, url }) {
  if (!fs.existsSync(outDir)) return null
  let user = null
  let ai = null
  for (const name of fs.readdirSync(outDir)) {
    if (!name.toLowerCase().endsWith('.txt')) continue
    const full = path.join(outDir, name)
    let head = ''
    try {
      head = fs.readFileSync(full, 'utf8').slice(0, 600)
    } catch {
      continue
    }
    if (!head.includes(`来源链接：${url}`)) continue
    if (head.includes('（AI 正文与推理）')) ai = ai ?? full
    else user = user ?? full
  }
  return user || ai ? { user, ai } : null
}

/**
 * 把一个**已采集的分享会话**落成两个本地资料文件（扫描清单那条路用）。
 *
 * 扫描时还没有 IR（`separate()` 没跑过），所以这里直接吃适配器给的消息。
 */
export function writeShareSession({ session, outDir, sourceLabel }) {
  const shareId = String(session?.id ?? '').replace(/^share:/, '')
  const url = session?.sourceUrl ?? `https://chat.deepseek.com/share/${shareId}`
  const docs = buildShareDocs({
    shareId,
    url,
    title: session?.title,
    items: collectFromMessages(session?.messages ?? []),
    sourceLabel,
  })
  const written = writeShareDocs({ outDir, name: docs.name, docs: { ...docs, url } })
  return { shareId, url, name: docs.name, docs, written, entries: shareSourceEntries({ written, docs, url }) }
}

/* ---------------------------------- 登记 ---------------------------------- */

function normPathKey(p) {
  return path.resolve(String(p ?? '')).replace(/\\/g, '/').toLowerCase()
}

/**
 * 把拆出来的文件登记进来源清单（B 方案的关键一步）。
 *
 * 已存在同路径条目时**只刷新客观信息、绝不覆盖人填过的 role/confirmed**
 * （与 manifest.mjs 的 mergeManifest 同一条原则）。例外一条：条目还是**启发式原样**
 * （未确认，且 `role === suspectedRole`）时，用这里更准的预设角色纠正它 ——
 * 否则扫描会把「用户轮」文件按 Markdown 密度猜成 AI 侧。
 *
 * 清单还不存在时**新建一份最小清单**（随后的「扫描并生成清单」会以它为 previous 合并）：
 * 实测不建的话，全新工作区第一次拆分等于白登记 —— 角色在扫描时被启发式覆盖。
 *
 * 默认只预设角色、`confirmed: false`：确认这件事由人在面板点「提交确认」。
 */
export function registerShareSources({ manifestPath, entries, confirm = false }) {
  if (!manifestPath) return { skipped: '没有给出来源清单路径' }

  let manifest = null
  let created = false
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    } catch (error) {
      return { skipped: `来源清单不是合法 JSON：${error.message}` }
    }
  }
  if (!manifest || !Array.isArray(manifest.sources)) {
    manifest = {
      title: '世界书语料来源',
      note: '请逐条核对 role 并把 confirmed 改为 true；未确认的条目不会入库。',
      roles: Object.values(SOURCE_ROLES),
      sources: [],
    }
    created = true
  }

  const byPath = new Map()
  for (const s of manifest.sources) if (s?.path) byPath.set(normPathKey(s.path), s)

  const added = []
  const existing = []
  const corrected = []
  const stamp = new Date().toISOString()
  let dirty = created

  for (const e of entries) {
    const hit = byPath.get(normPathKey(e.path))
    if (hit) {
      existing.push(e.name)
      if (hit.name !== e.name || hit.bytes !== e.bytes) {
        hit.name = e.name
        hit.bytes = e.bytes
        dirty = true
      }
      const untouched = hit.confirmed !== true && (!hit.suspectedRole || hit.role === hit.suspectedRole)
      if (untouched && hit.role !== e.role) {
        hit.role = e.role
        hit.note = e.note
        corrected.push(e.name)
        dirty = true
      }
      continue
    }
    manifest.sources.push(confirm ? { ...e, confirmed: true, confirmedAt: stamp } : { ...e, confirmed: false })
    added.push(e.name)
    dirty = true
  }
  if (dirty) fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8')
  return { added, existing, corrected, created, path: manifestPath, confirm }
}

/** 组装两个文件对应的清单条目（角色已定，其余客观信息来自实际写出的文件）。 */
export function shareSourceEntries({ written, docs, url }) {
  const byKind = new Map(written.map((w) => [w.path.endsWith('-附件.txt') ? 'ai' : 'user', w]))
  const out = []
  const userFile = byKind.get('user')
  const aiFile = byKind.get('ai')
  if (userFile) {
    out.push({
      path: userFile.path,
      name: `${docs.name}.txt`,
      bytes: userFile.bytes,
      role: SHARE_ROLE_USER,
      note: `由分享链接 ${url} 拆分（用户轮 ${userFile.count} 条）；条目文档可写 \`${docs.relBase}.txt #起-止\``,
    })
  }
  if (aiFile) {
    out.push({
      path: aiFile.path,
      name: `${docs.name}-附件.txt`,
      bytes: aiFile.bytes,
      role: SHARE_ROLE_AI,
      note: `由分享链接 ${url} 拆分（AI 侧 ${aiFile.count} 条）；AI 侧来源，不得进「用户原文」`,
    })
  }
  return out
}

/**
 * 「已拆过、直接复用」时给这两个文件组装清单条目。
 *
 * 为什么复用也要登记：清单可能被重建或清空（换工作区、手工删掉、重扫），
 * 那时预设角色会丢，用户轮文件又会被启发式猜成 AI 侧。登记一次的成本是两次 stat。
 */
export function shareEntriesForExisting({ url, user, ai }) {
  const name = path.basename(String(user ?? '')).replace(/\.txt$/i, '')
  const relBase = name ? `${REPO_DIR_NAME}/${REPO_LINKS_DIR_NAME}/${name}` : ''
  const out = []
  for (const [file, role, note] of [
    [user, SHARE_ROLE_USER, `由分享链接 ${url} 拆分（用户轮）；条目文档可写 \`${relBase}.txt #起-止\``],
    [ai, SHARE_ROLE_AI, `由分享链接 ${url} 拆分（AI 侧）；AI 侧来源，不得进「用户原文」`],
  ]) {
    if (!file || !fs.existsSync(file)) continue
    out.push({ path: file, name: path.basename(file), bytes: fs.statSync(file).size, role, note })
  }
  return out
}
