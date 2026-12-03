// 语料适配器：IR 类型 + docx / 文本导出 / DS 分享（2026-12-03 合并）。
//
// 为什么合成一个：四个文件都在做同一件事 —— 把一种外部形态翻成 IR，再交给 sources / pipeline。
// 它们互相 import 的关系（text-export → docx、三者 → ir）在合并后变成同文件调用，
// 调用方也只需要记住一个入口：`adapters/index.mjs`。
// 原设计说明见 docs/代码解析.md#src-ir / #src-adapters-docx / #src-adapters-text-export / #src-adapters-deepseek-share。

import fs from 'node:fs'
import { readZip, zipEntry } from '../util/index.mjs'
import path from 'node:path'
/* ══════════ src/ir.mjs ══════════ */
// * 规范化对话 IR —— 采集阶段全部保留并打标，分离阶段按标过滤。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-ir


/** 消息角色 */
export const ROLE = Object.freeze({
  USER: 'user',
  ASSISTANT: 'assistant',
  SYSTEM: 'system',
  UNKNOWN: 'unknown',
})

/**
 * 消息种类 —— 分离器的唯一判据。
 * 采集适配器负责把各家格式的差异抹平到这一层。
 */
export const KIND = Object.freeze({
  // —— 基准层来源 ——
  USER_INPUT: 'user-input', // 用户手写输入 → 基准层
  USER_MATERIAL: 'user-material', // 用户提供的资料/附件文件 → 基准层

  // —— 基准候选来源（只能由 agent 判定产生）——
  ASSISTANT_RESTATE: 'assistant-restate', // AI 对用户资料的忠实整理 → 基准候选

  // —— 补充/注释来源 ——
  ASSISTANT_TEXT: 'assistant-text', // AI 输出正文（默认）→ 补充层
  ASSISTANT_REASONING: 'assistant-reasoning', // AI 推理过程 → 注释层

  // —— 剔除 ——
  RUNTIME_INJECTION: 'runtime-injection', // 运行时上下文/系统提示注入
  ASSISTANT_TOOL: 'assistant-tool', // 工具调用轨迹
  SYSTEM: 'system', // 系统提示词
  UNMARKED: 'unmarked', // 无标记裸文本，角色不可判定 → 待人工/agent 判定
  ATTACHMENT: 'attachment', // 附件引用本身
})

/** 四层归属 */
export const LAYER = Object.freeze({
  BASELINE: 'baseline', // ★ 用户基准
  BASELINE_CANDIDATE: 'baseline-candidate', // ◇ 基准候选（AI 忠实整理）
  SUPPLEMENT: 'supplement', // + AI 补充
  NOTE: 'note', // · AI 注释
  DROPPED: 'dropped', // 不进正文
})

/** 一条消息 */
export function makeMessage({ role, kind, text = '', attachments = [], ref = {}, time = null, turn = null, meta = {} }) {
  return { role, kind, text, attachments, ref, time, turn, meta }
}

/** 一个采集来源（一次会话 / 一份导出 / 一条分享链接 / 一份资料文件） */
export function makeSession({ id, title = '', sourceKind, sourcePath = null, sourceUrl = null, createdAt = null, messages = [], warnings = [] }) {
  return { id, title, sourceKind, sourcePath, sourceUrl, createdAt, messages, warnings }
}

/** 附件引用 */
export function makeAttachment({ name, size = null, digest = null, path = null, signedPath = null, isImage = false }) {
  return { name, size, digest, path, signedPath, isImage }
}

/* ══════════ src/adapters/docx.mjs ══════════ */
// * .docx 文本抽取（不依赖 python-docx）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-adapters-docx


const HEADING_STYLE = /^(?:Heading|标题)\s*([1-9])$/i

function decodeXmlText(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
}

/**
 * 一个 w:p 块 → 纯文本。
 *
 * 必须单次线性扫描：早期实现先把 <w:tab/> 替换成制表符再收集 <w:t> 文本，
 * 结果制表符插在元素之间、从未被收集（跨实现对照时表现为少了 1793 个 \t）。
 */
function paragraphText(block) {
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>/g
  const parts = []
  let m
  while ((m = re.exec(block))) {
    if (m[0].startsWith('<w:tab')) parts.push('\t')
    else if (m[0].startsWith('<w:t')) parts.push(decodeXmlText(m[1] ?? ''))
    else parts.push('\n')
  }
  return parts.join('')
}

/** 段落样式 → markdown 标题层级（没有则返回 0） */
function headingLevel(block) {
  const style = /<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(block)?.[1]
  if (style) {
    const m = HEADING_STYLE.exec(style.trim())
    if (m) return Number(m[1])
  }
  const outline = /<w:outlineLvl\b[^>]*w:val="(\d+)"/.exec(block)?.[1]
  if (outline !== undefined) return Math.min(Number(outline) + 1, 6)
  return 0
}

/** 表格块 → 每行 " | " 连接（行/单元格都用深度感知扫描，正确处理嵌套表格） */
function tableText(block) {
  const lines = []
  for (const row of walkBlocks(block, ['tr'])) {
    const cells = []
    for (const cell of walkBlocks(row.raw, ['tc'])) {
      cells.push(paragraphText(cell.raw).replace(/\s*\n\s*/g, ' ').trim())
    }
    if (cells.some((c) => c.length > 0)) lines.push(cells.join(' | '))
  }
  return lines.join('\n')
}

/**
 * 按文档顺序产出指定标签的**顶层**块。
 * 自闭合标签先补成成对标签，否则深度扫描会漏配。
 * 只产出顶层块，因此表格里的段落不会被重复扫描。
 */
function* walkBlocks(xml, tags = ['tbl', 'p']) {
  const alt = tags.join('|')
  const normalized = xml
    .replace(new RegExp(`<w:(?:${alt})\\b([^>]*)\/>`, 'g'), (full, attrs) => `${full.slice(0, full.length - 2)}></w:${/^<w:(\w+)/.exec(full)[1]}>`)
  const bodyAt = normalized.indexOf('<w:body')
  const s = bodyAt >= 0 ? normalized.slice(bodyAt) : normalized
  const re = new RegExp(`<w:(${alt})(?=[\\s>])|<\\/w:(${alt})>`, 'g')
  let depth = 0
  let start = -1
  let kind = null
  let m
  while ((m = re.exec(s))) {
    const isOpen = m[0][1] !== '/'
    const tag = isOpen ? m[1] : m[2]
    if (depth === 0) {
      if (!isOpen) continue
      start = m.index
      kind = tag
      depth = 1
      continue
    }
    if (isOpen) {
      if (tag === kind) depth += 1
      continue
    }
    if (tag !== kind) continue
    depth -= 1
    if (depth === 0) yield { kind, raw: s.slice(start, re.lastIndex) }
  }
}

/** 抽取 docx 正文为文本 */
export function extractDocxText(input) {
  const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(input)
  const entries = readZip(buf)
  const doc = zipEntry(entries, 'word/document.xml')
  if (!doc) throw new Error('不是有效的 .docx：压缩包内缺少 word/document.xml')
  const xml = doc.read().toString('utf8')

  const lines = []
  for (const block of walkBlocks(xml)) {
    if (block.kind === 'tbl') {
      const t = tableText(block.raw)
      if (t.trim()) lines.push(t)
      continue
    }
    const text = paragraphText(block.raw).trim()
    if (!text) continue
    const level = headingLevel(block.raw)
    lines.push(level > 0 ? `${'#'.repeat(level)} ${text}` : text)
  }
  return { text: lines.join('\n\n'), paragraphs: lines.length }
}

/* ══════════ src/adapters/text-export.mjs ══════════ */
// * 文本导出适配器。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-adapters-text-export


const ROLE_MARKER = /^[\s\u25b6\u25bc\u25ba>*-]*\s*(SYSTEM|USER|ASSISTANT|TOOL)\s*[:：]?\s*$/
const CONVERSATION_DELIM = /^=+\s*\[\[(.+?)\]\]\s*=+$/
const SECTION_DELIM = /^-{4,}\s*\[(\d+)\.\s*(.+?)\]\s*-{4,}$/
const ATTACHMENTS_HEADER = /^\s*Attachments\s*[:：]\s*$/i
const ATTACHMENT_ITEM = /^\s*[-•]\s*(.+?)\s*$/
const SHARE_COPY_MARKERS = ['来自分享的对话', '该对话来自分享', 'This conversation was shared', 'Shared Conversation']

/** 解码一个字节缓冲区：UTF-8 优先，失败回退 GBK（中文导出常见） */
export function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return { text: buf.subarray(3).toString('utf8'), encoding: 'utf-8-bom' }
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' }
  } catch {
    try {
      return { text: new TextDecoder('gbk').decode(buf), encoding: 'gbk' }
    } catch {
      return { text: buf.toString('utf8'), encoding: 'utf-8-lossy' }
    }
  }
}

/** 读文本文件，UTF-8 优先，失败回退 GBK */
export function readTextFile(filePath) {
  return decodeText(fs.readFileSync(filePath))
}

/** 探测一个文本文件属于哪种形态 */
export function detectMode(text) {
  const head = text.slice(0, 4000)
  const lines = head.split('\n')
  const hasRoleMarker = lines.some((l) => ROLE_MARKER.test(l) && !CONVERSATION_DELIM.test(l))
  if (hasRoleMarker) return 'marked'
  if (SHARE_COPY_MARKERS.some((m) => head.includes(m))) return 'share-copy'
  return 'unmarked'
}

/** 文件修改时间（本地来源能拿到的最接近「编辑时间」的信号） */
function fileTime(filePath) {
  try {
    return Math.round(fs.statSync(filePath).mtimeMs)
  } catch {
    return null
  }
}

/** 解析带角色标记的导出 */
function parseMarked(text, { filePath, title, encoding, time = null }) {
  const lines = text.split('\n')
  const conversations = []
  let current = null
  let section = null

  const pushConversation = (name) => {
    current = { name: name || title, messages: [] }
    conversations.push(current)
    section = null
  }
  pushConversation(title)

  let active = null // { role, buffer: [] }
  let pendingAttachmentsHeader = false
  let attachments = []

  const flush = () => {
    if (!active) return
    const body = active.buffer.join('\n').trim()
    if (body || attachments.length > 0) {
      const kind = kindForMarker(active.role)
      current.messages.push(
        makeMessage({
          role: roleForMarker(active.role),
          kind,
          text: body,
          attachments: attachments.slice(),
          ref: { source: 'text-export', filePath, conversation: current.name, section, marker: active.role, line: active.line },
          time,
          meta: { mode: 'marked', section, timeSource: time ? 'file-mtime' : null },
        }),
      )
    }
    active = null
    attachments = []
    pendingAttachmentsHeader = false
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const conv = CONVERSATION_DELIM.exec(line)
    if (conv) {
      flush()
      pushConversation(conv[1].trim())
      continue
    }
    const sec = SECTION_DELIM.exec(line)
    if (sec) {
      flush()
      section = `${sec[1]}. ${sec[2].trim()}`
      continue
    }
    if (!active && ROLE_MARKER.test(line)) {
      active = { role: ROLE_MARKER.exec(line)[1], buffer: [], line: i + 1 }
      continue
    }
    // 关键：角色标记必须**无条件**识别并在识别时先 flush，
    // 否则新的标记行会被当成上一条消息的正文吞掉（整份文件退化成一个块）。
    if (active) {
      const markerMatch = ROLE_MARKER.exec(line)
      if (markerMatch) {
        flush()
        active = { role: markerMatch[1], buffer: [], line: i + 1 }
        continue
      }
      if (ATTACHMENTS_HEADER.test(line)) {
        pendingAttachmentsHeader = true
        continue
      }
      if (pendingAttachmentsHeader) {
        const item = ATTACHMENT_ITEM.exec(line)
        if (item) {
          attachments.push(makeAttachment({ name: item[1] }))
          continue
        }
        if (line.trim()) pendingAttachmentsHeader = false
      }
      active.buffer.push(line)
      continue
    }
  }
  flush()

  const warnings = []
  if (encoding !== 'utf-8') warnings.push(`文件按 ${encoding} 解码`)
  const kept = conversations.filter((c) => c.messages.length > 0)
  const chosen = kept.length > 0 ? kept : conversations

  // 一个文件可能含多段会话：合并到一个 Session，用 meta.conversation 区分
  const messages = chosen.flatMap((c) =>
    c.messages.map((m) => ({ ...m, ref: { ...m.ref, conversation: c.name }, meta: { ...m.meta, conversation: c.name } })),
  )
  return makeSession({
    id: `text:${filePath}`,
    title: chosen.length === 1 ? chosen[0].name : title,
    sourceKind: 'text-export',
    sourcePath: filePath,
    messages,
    warnings,
  })
}

/** 无标记/分享页复制：不猜角色 */
function buildUnmarked(text, { filePath, title, encoding, mode, time = null }) {
  const warnings = []
  if (encoding !== 'utf-8') warnings.push(`文件按 ${encoding} 解码`)

  let body = text
  const meta = { mode }

  if (mode === 'share-copy') {
    const stripped = stripShareHeader(text)
    body = stripped.body
    meta.shareHeader = stripped.header
    warnings.push('这是分享页整页复制：已剥离页头，但**用户与 AI 的角色边界无法从文本判定**，需 agent/人工判定')
  } else if (mode === 'html') {
    warnings.push('这是 HTML 网页正文，已剥离标签；角色不可判定，需 agent/人工判定')
  } else if (mode === 'docx') {
    warnings.push('这是 Word 文档正文（已原生抽取）；角色不可判定，需 agent/人工判定或用 segments 按行号切分')
  } else {
    warnings.push('该文件没有任何角色标记，**用户与 AI 的边界无法判定**，已整体归入 needs-review，不进基准层')
  }
  warnings.push('处理方式待确认：见规划清单「裸粘贴语料的归属策略」')

  const message = makeMessage({
    role: ROLE.UNKNOWN,
    kind: KIND.UNMARKED,
    text: body,
    ref: { source: 'text-export', filePath, mode },
    time,
    meta: { ...meta, timeSource: time ? 'file-mtime' : null },
  })

  return makeSession({
    id: `text:${filePath}`,
    title,
    sourceKind: 'text-export',
    sourcePath: filePath,
    messages: [message],
    warnings,
  })
}

/** 剥离分享页复制的页头元信息 */
function stripShareHeader(text) {
  const lines = text.split('\n')
  const header = []
  let i = 0
  for (; i < Math.min(lines.length, 12); i++) {
    const l = lines[i].trim()
    if (!l) continue
    const isHeader =
      SHARE_COPY_MARKERS.some((m) => l.includes(m)) ||
      /^(专家模式|深度思考|联网搜索|R1|V3|DeepThink)$/.test(l) ||
      /^该对话来自分享/.test(l)
    if (isHeader) {
      header.push(l)
      continue
    }
    break
  }
  return { header, body: lines.slice(i).join('\n').trim() }
}

function roleForMarker(marker) {
  const m = String(marker).toUpperCase()
  if (m === 'USER') return ROLE.USER
  if (m === 'ASSISTANT') return ROLE.ASSISTANT
  if (m === 'SYSTEM') return ROLE.SYSTEM
  return ROLE.UNKNOWN
}

function kindForMarker(marker) {
  const m = String(marker).toUpperCase()
  if (m === 'USER') return KIND.USER_INPUT
  if (m === 'ASSISTANT') return KIND.ASSISTANT_TEXT
  if (m === 'SYSTEM') return KIND.SYSTEM
  return KIND.UNMARKED
}

/* ══════════ src/adapters/deepseek-share.mjs ══════════ */
// * DeepSeek 网页版会话分享链接适配器（主通道）。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-adapters-deepseek-share


export const SHARE_URL_RE = /^https?:\/\/chat\.deepseek\.com\/share\/([A-Za-z0-9_-]+)/

/** 从分享链接里取出 share_id */
export function parseShareId(input) {
  const m = SHARE_URL_RE.exec(String(input).trim())
  if (!m) throw new Error(`不是有效的 DeepSeek 分享链接：${input}（期望形如 https://chat.deepseek.com/share/<id>）`)
  return m[1]
}

export function shareEndpoint(shareId) {
  return `https://chat.deepseek.com/api/v0/share/content?share_id=${encodeURIComponent(shareId)}`
}

/** 已知的噪声 fragment 类型：计数后丢弃 */
const NOISE_FRAGMENTS = new Set(['TIP'])

/**
 * 拉取分享内容。必须用 Node 原生 fetch：实测 PowerShell 的 .NET TLS 栈会被拒，
 * 而 undici 正常。
 */
export async function fetchShare(shareId, { fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前运行时没有可用的 fetch')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(shareEndpoint(shareId), {
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`分享接口返回 HTTP ${res.status} ${res.statusText}`)
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('json')) {
      throw new Error(`分享接口返回的不是 JSON（content-type: ${contentType}），端点可能已变更或被反爬拦截`)
    }
    const payload = await res.json()
    if (payload?.code !== 0) throw new Error(`分享接口业务错误：code=${payload?.code} msg=${payload?.msg}`)
    return payload
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`分享接口请求超时（${timeoutMs}ms）`)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把分享接口的 payload 映射成规范化会话。
 * 纯函数，便于离线回放测试。
 */
export function shareToSession(payload, { shareId, url = null } = {}) {
  const biz = payload?.data?.biz_data
  if (!biz || typeof biz !== 'object') throw new Error('分享接口返回结构异常：缺少 data.biz_data')
  const rawMessages = biz.messages
  if (!Array.isArray(rawMessages)) throw new Error('分享接口返回结构异常：缺少 data.biz_data.messages 数组')

  const warnings = []
  const messages = []
  const noiseCounts = {}
  const unknownFragmentTypes = new Set()
  let turn = 0

  rawMessages.forEach((raw, index) => {
    const role = String(raw?.role ?? '').toUpperCase()
    const isUser = role === 'USER'
    if (isUser) turn += 1

    const fragments = Array.isArray(raw?.fragments) ? raw.fragments : []
    // 同一 role 下同类型 fragment 合并为一条消息，保持可读性
    const buffers = new Map()
    const attachments = []

    for (const fragment of fragments) {
      const type = String(fragment?.type ?? '').toUpperCase()
      const content = typeof fragment?.content === 'string' ? fragment.content : ''

      if (type === 'FILE') {
        for (const file of fragment.files ?? []) {
          attachments.push(
            makeAttachment({
              name: file?.file_name ?? '(未命名附件)',
              size: file?.file_size ?? null,
              digest: file?.id ?? null,
              signedPath: file?.signed_path ?? null,
              isImage: Boolean(file?.is_image),
            }),
          )
        }
        continue
      }
      if (NOISE_FRAGMENTS.has(type)) {
        noiseCounts[type] = (noiseCounts[type] ?? 0) + 1
        continue
      }

      const kind = fragmentKind(isUser, type)
      if (kind === null) {
        unknownFragmentTypes.add(type || '(空类型)')
      }
      const bucket = kind ?? KIND.UNMARKED
      if (!buffers.has(bucket)) buffers.set(bucket, { texts: [], ids: [] })
      if (content) buffers.get(bucket).texts.push(content)
      buffers.get(bucket).ids.push(fragment?.id ?? null)
    }

    for (const [kind, bucket] of buffers) {
      const text = bucket.texts.join('\n\n')
      if (!text && kind !== KIND.UNMARKED) continue
      messages.push(
        makeMessage({
          role: isUser ? ROLE.USER : ROLE.ASSISTANT,
          kind,
          text,
          attachments: kind === KIND.USER_INPUT || kind === KIND.UNMARKED ? attachments : [],
          ref: { source: 'deepseek-share', shareId, messageId: raw?.message_id ?? index + 1, fragmentIds: bucket.ids },
          time: normalizeTime(raw?.inserted_at),
          turn,
          meta: { model: raw?.model || null, timeSource: 'message' },
        }),
      )
    }
  })

  if (unknownFragmentTypes.size > 0) {
    warnings.push(
      `出现未知的 fragment 类型：${[...unknownFragmentTypes].join(', ')}——已归入 needs-review，请人工确认其归属层`,
    )
  }
  const title = String(biz.title ?? '').trim()
  if (!title || title.toLowerCase() === 'shared conversation') {
    warnings.push('分享标题为占位值（Shared Conversation），世界书标题需另行指定')
  }

  return makeSession({
    id: `share:${shareId}`,
    title,
    sourceKind: 'deepseek-share',
    sourceUrl: url ?? `https://chat.deepseek.com/share/${shareId}`,
    createdAt: messages[0]?.time ?? null,
    messages,
    warnings: [
      ...warnings,
      ...(Object.keys(noiseCounts).length
        ? [`已按噪声丢弃 fragment：${Object.entries(noiseCounts).map(([k, v]) => `${k}×${v}`).join(', ')}`]
        : []),
    ],
  })
}

/** 采集：拉取 + 映射 */
export async function ingestShare(input, options = {}) {
  const shareId = parseShareId(input)
  const payload = await fetchShare(shareId, options)
  return shareToSession(payload, { shareId, url: String(input).trim() })
}

function fragmentKind(isUser, type) {
  if (isUser) {
    if (type === 'REQUEST') return KIND.USER_INPUT
    return null
  }
  if (type === 'RESPONSE') return KIND.ASSISTANT_TEXT
  if (type === 'THINK') return KIND.ASSISTANT_REASONING
  return null
}

function normalizeTime(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  // 实测该字段是秒级浮点；容错处理毫秒级
  const ms = value > 1e12 ? value : value * 1000
  return Math.round(ms)
}
