/**
 * DSH 会话日志适配器。
 *
 * 输入：~/.dsh/sessions/<workspace-slug>/session-<id>/session.vN.jsonl.zstd
 *      或 /export 导出的 ZIP 内解出的 session.vN.jsonl
 *
 * 分层依据（实测 F7/F8）：
 *   user/message 且 data.source.kind === 'user'  → 用户真实输入（基准层）
 *   user/message 且 source.kind 为其它            → 运行时注入（剔除）
 *   assistant/message 的 content 块：
 *       type 'text'      → AI 输出正文（补充层）
 *       type 'reasoning' → AI 推理过程（注释层）
 *       type 'tool-call' → 工具轨迹（剔除，另行统计）
 *   system/message                               → 系统提示词（剔除）
 */
import { ROLE, KIND, makeMessage, makeSession, makeAttachment } from '../ir.mjs'
import { readTextAuto, parseJsonl } from '../util/zstd-jsonl.mjs'

/** 会话头里那些「看起来像用户输入、其实是注入」的文本特征，用于告警而非静默改写 */
const INJECTION_SMELLS = ['<system-reminder>', '<available_skills>', 'Current runtime context.']

export function ingestSessionFile(path, { id = null } = {}) {
  const { text, frames, skipped } = readTextAuto(path)
  return ingestSessionText(text, { id, sourcePath: path, frames, skipped })
}

/**
 * 从会话日志文本（.jsonl 内容）构建会话。
 * 单独抽出来是为了让 DSH 导出 ZIP 里的 session.vN.jsonl 复用同一份解析逻辑。
 */
export function ingestSessionText(text, { id = null, sourcePath = null, frames = 0, skipped = 0, sourceKind = 'dsh-session' } = {}) {
  const { events, badLines } = parseJsonl(text)

  const header = events.find((e) => e?.type === 'session') ?? {}
  const messages = []
  const warnings = []
  const injectionSmells = []
  let title = ''
  let turn = 0

  for (const event of events) {
    const type = event?.type
    const data = event?.data ?? {}
    const seq = typeof event?.seq === 'number' ? event.seq : null

    if (type === 'session/title') {
      title = String(data.title ?? data.text ?? title)
      continue
    }
    if (type === 'turn/start') {
      if (typeof data.turn === 'number') turn = data.turn
      continue
    }

    if (type === 'user/message') {
      const sourceKind = String(data?.source?.kind ?? 'unknown')
      const isRealUser = sourceKind === 'user'
      const text_ = collectText(data.content)
      const attachments = collectAttachments(data.content)
      if (isRealUser) turn += 1
      if (isRealUser) {
        for (const smell of INJECTION_SMELLS) {
          if (text_.includes(smell)) injectionSmells.push({ seq, smell })
        }
      }
      if (!text_ && attachments.length === 0) continue
      messages.push(
        makeMessage({
          role: ROLE.USER,
          kind: isRealUser ? KIND.USER_INPUT : KIND.RUNTIME_INJECTION,
          text: text_,
          attachments,
          ref: { source: 'dsh-session', sessionId: header.id ?? id, seq, eventId: data.id ?? null },
          time: typeof event.time === 'number' ? event.time : null,
          turn: isRealUser ? turn : null,
          meta: { sourceKind, form: data?.source?.form ?? null, timeSource: 'message' },
        }),
      )
      continue
    }

    if (type === 'assistant/message') {
      const content = data?.message?.content
      const blocks = groupAssistantBlocks(content)
      for (const block of blocks) {
        messages.push(
          makeMessage({
            role: ROLE.ASSISTANT,
            kind: block.kind,
            text: block.text,
            ref: {
              source: 'dsh-session',
              sessionId: header.id ?? id,
              seq,
              eventId: data?.message?.id ?? null,
              blockIndexes: block.indexes,
            },
            time: typeof event.time === 'number' ? event.time : null,
            turn: typeof data?.turn === 'number' ? data.turn : turn || null,
            meta: {
              provider: data?.message?.source?.provider ?? null,
              model: data?.message?.source?.model ?? null,
              timeSource: 'message',
            },
          }),
        )
      }
      continue
    }

    if (type === 'system/message') {
      const text_ = collectText(data.content) || String(data.text ?? '')
      if (!text_) continue
      messages.push(
        makeMessage({
          role: ROLE.SYSTEM,
          kind: KIND.SYSTEM,
          text: text_,
          ref: { source: 'dsh-session', sessionId: header.id ?? id, seq },
          time: typeof event.time === 'number' ? event.time : null,
          meta: { timeSource: 'message' },
        }),
      )
    }
    // 其余事件类型（tool/call、step/start、approval/* 等）不属于对话正文，忽略但已在原日志保留
  }

  if (frames > 0) {
    warnings.push(`多帧 zstd：解压 ${frames} 帧，跳过 ${skipped} 个候选帧`)
  }
  if (badLines.length > 0) {
    warnings.push(`有 ${badLines.length} 行 JSON 解析失败（首行：第 ${badLines[0].line} 行）`)
  }
  if (injectionSmells.length > 0) {
    warnings.push(
      `有 ${injectionSmells.length} 条 source.kind 标记为 user、但正文含注入特征（如 ${injectionSmells[0].smell}）——已按标记保留，请人工复核`,
    )
  }
  if (!header.id) warnings.push('未找到会话头事件，sessionId 不可用')

  return makeSession({
    id: `session:${header.id ?? id ?? sourcePath ?? 'unknown'}`,
    title: title || '',
    sourceKind,
    sourcePath,
    createdAt: typeof header.createdAt === 'number' ? header.createdAt : null,
    messages,
    warnings,
  })
}

/** 把 assistant 的一个 message 内的同类型块合并，保持「一段正文 / 一段推理」的可读性 */
function groupAssistantBlocks(content) {
  if (!Array.isArray(content)) return []
  const order = []
  const buffers = new Map()
  content.forEach((block, index) => {
    const type = block?.type
    let kind = null
    if (type === 'text') kind = KIND.ASSISTANT_TEXT
    else if (type === 'reasoning') kind = KIND.ASSISTANT_REASONING
    else if (type === 'tool-call') kind = KIND.ASSISTANT_TOOL
    else kind = KIND.UNMARKED
    if (!buffers.has(kind)) {
      buffers.set(kind, { texts: [], indexes: [] })
      order.push(kind)
    }
    const text = kind === KIND.ASSISTANT_TOOL ? JSON.stringify(block ?? {}) : String(block?.text ?? '')
    buffers.get(kind).texts.push(text)
    buffers.get(kind).indexes.push(index)
  })
  return order.map((kind) => ({
    kind,
    text: buffers.get(kind).texts.filter(Boolean).join('\n\n'),
    indexes: buffers.get(kind).indexes,
  }))
}

function collectText(content) {
  if (!Array.isArray(content)) return ''
  return content
    .filter((b) => b?.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n\n')
}

function collectAttachments(content) {
  if (!Array.isArray(content)) return []
  const out = []
  for (const block of content) {
    if (!block || block.type === 'text') continue
    if (block.type === 'image') {
      out.push(makeAttachment({ name: block.name ?? '(图片)', digest: block.id ?? null, isImage: true }))
      continue
    }
    if (block.type === 'file') {
      out.push(makeAttachment({ name: block.name ?? block.fileName ?? '(附件)', size: block.size ?? null, digest: block.id ?? null }))
      continue
    }
    out.push(makeAttachment({ name: `(${block.type ?? '未知'} 附件)` }))
  }
  return out
}
