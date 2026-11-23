/**
 * 文本导出适配器。
 *
 * 处理本地已导出的对话文本/网页。实测语料存在三种形态，必须区别对待：
 *   marked      带 `▶ USER:` / `▶ ASSISTANT:` 标记 → 角色可确定性判定
 *   share-copy  分享页整页复制（带「来自分享的对话」页头）→ 剥页头后角色仍需判定
 *   unmarked    裸粘贴，无任何标记 → **角色不可判定，绝不猜测**
 *
 * 设计铁律：角色判不出来时，输出 kind = UNMARKED（默认不进正文、进 needs-review），
 * 并把判定责任显式交回给 agent/用户，而不是用启发式猜一个然后污染基准层。
 */
import fs from 'node:fs'
import path from 'node:path'
import { ROLE, KIND, makeMessage, makeSession, makeAttachment } from '../ir.mjs'
import { extractDocxText } from './docx.mjs'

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

/** 从 HTML 里抽取正文文本（剥脚本、样式、标签） */
export function htmlToText(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** 文件修改时间（本地来源能拿到的最接近「编辑时间」的信号） */
function fileTime(filePath) {
  try {
    return Math.round(fs.statSync(filePath).mtimeMs)
  } catch {
    return null
  }
}

/** 采集一个本地文本/网页导出 */
export function ingestTextFile(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  const title = path.basename(filePath)
  const time = fileTime(filePath)
  if (ext === '.docx' || ext === '.doc') {
    if (ext === '.doc') {
      throw new Error(`${filePath}：旧版 .doc 二进制格式不支持，请另存为 .docx 后重试。`)
    }
    const { text } = extractDocxText(filePath)
    return {
      session: buildUnmarked(text, { filePath, title, encoding: 'utf-8', mode: 'docx', time }),
      mode: 'docx',
    }
  }
  const { text: rawText, encoding } = readTextFile(filePath)
  const isHtml = ext === '.html' || ext === '.htm'
  const text = isHtml ? htmlToText(rawText) : rawText
  const mode = isHtml ? 'html' : detectMode(text)

  if (mode === 'marked') {
    return { session: parseMarked(text, { filePath, title, encoding, time }), mode }
  }
  return { session: buildUnmarked(text, { filePath, title, encoding, mode, time }), mode }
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
