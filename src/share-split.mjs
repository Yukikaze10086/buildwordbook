// * 分享链接 → 本地资料文件的**公共实现**（渲染 / 落盘 / 登记）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-share-split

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
