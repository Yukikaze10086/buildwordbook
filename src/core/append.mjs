// 分片追加（施工 §9.4）：每片 ≤2000 字，抗反代截断。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-core-append

import { outlineOf, sliceLines } from './outline.mjs'
import { resolveOrThrow } from './resolve.mjs'
import { commitEntry, MAX_APPEND_CHARS } from './write.mjs'
import { assertInside } from './identity.mjs'
import { wbError, CODES, warn } from './envelope.mjs'
import fs from 'node:fs'

/**
 * @returns {{sid, rev, lines, resumeFrom?}}
 */
export function appendText(context, { sid = null, name = null, category = null, subPath = null, markdown_text, markdown, anchor = null, baseRev = null, reason, actor = null } = {}) {
  // `markdown_text` 是 2.0/wb_append 的旧名；`markdown` 是 2.1 主名（wb_write{action:"append"} 的 schema 只声明了它）。
  // 两个都收：schema 声明的那个必须能跑通，否则"照 schema 调用必失败"。
  const body = String(markdown_text ?? markdown ?? '')
  if (!body.trim()) {
    throw wbError(CODES.INVALID_CONTENT, 'append 没有内容：要带 markdown（追加的正文）。', {
      hint: 'wb_write{action:"append", sid, markdown:"…", reason:"…"}；旧名 wb_append 用 markdown_text 也认。',
    })
  }
  if (body.length > MAX_APPEND_CHARS) {
    const parts = Math.ceil(body.length / MAX_APPEND_CHARS)
    throw wbError(CODES.TOO_LARGE, `这一片 ${body.length} 字，超过单片上限 ${MAX_APPEND_CHARS}。`, {
      hint: `拆成 ${parts} 次 wb_append；每次写成功都会回 rev 与行区间，接着往上加即可。`,
      data: { suggestedParts: parts, splitAt: suggestSplit(body, MAX_APPEND_CHARS) },
    })
  }

  const row = resolveOrThrow(context, { sid, name, category, subPath })
  if (row.parent_sid) {
    throw wbError(CODES.INVALID_CONTENT, '子条目的内容住在父条目的 txt 里：对父条目追加，并用 anchor 指到那个子条目。', {
      hint: `wb_append{sid:"${row.parent_sid}", anchor:"${row.name}", ...}`,
    })
  }

  const abs = assertInside(context.paths.docs, row.file)
  let text
  try {
    text = fs.readFileSync(abs, 'utf8')
  } catch (error) {
    throw wbError(CODES.NOT_FOUND, `读不到 ${row.file}：${error.message}`, { hint: '先 wb_read 触发对账。' })
  }
  const outline = outlineOf(text)
  if (!outline.ok) throw wbError(CODES.UNPARSABLE_TXT, `「${row.file}」解析失败，不能追加。`, { hint: '先修好第一行「# 条目名」。' })

  // anchor 指向子条目时，追加到那个子条目的末尾；否则追加到顶层条目块末尾
  let target = outline.head
  if (anchor) {
    const child = outline.children.find((c) => c.title === String(anchor).trim())
    if (child) target = child
    else if (String(anchor).trim() !== outline.head.title) {
      throw wbError(CODES.NOT_FOUND, `anchor 指向的子条目不存在：${anchor}`, { hint: '先 wb_read{detail:"children"} 看有哪些子条目。' })
    }
  }

  const lines = text.split('\n')
  const insertAt = target.endLine // 0-based 插入位置 = 目标块最后一行之后
  const addition = body.replace(/\r\n/g, '\n').split('\n')
  const nextText = [...lines.slice(0, insertAt), ...addition, ...lines.slice(insertAt)].join('\n')

  const warnings = []
  if (!addition.some((line) => line.trim())) warnings.push(warn('EMPTY_APPEND', '追加的内容只有空行。'))

  const result = commitEntry(context, {
    action: 'update',
    target: { sid: row.sid },
    markdown: nextText,
    mode: 'replace',
    baseRev: baseRev ?? row.current_rev,
    reason,
    actor: { actor: 'agent', origin: 'refine', ...(actor ?? {}) },
  })
  return { ...result, appendedAt: insertAt + 1, anchor: target.title }
}

/** 长文本切成若干片（按行，尽量不切断段落）。 */
function suggestSplit(text, size) {
  const lines = String(text).split('\n')
  const points = []
  let acc = 0
  for (let i = 0; i < lines.length; i += 1) {
    acc += lines[i].length + 1
    if (acc >= size) {
      points.push(i + 1)
      acc = 0
    }
  }
  return points
}

export { sliceLines }
