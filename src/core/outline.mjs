// 条目文档的**行区间**计算（纯函数，不碰 fs）。
//
// 这是 2.1 相对 2.0 多出来的一块：`wb_read` 要按行区间切 txt，
// 而 `shortdoc.parseBody` 只回内容、不回行号。规则与 parseBody 完全一致：
//   · 行首 `# `  → 顶层条目
//   · 行首 `## ` → 子条目
//   · 行首 `^(简介|详情|用户原文|来源|AI 补充)：` → 字段起点
//   · 块内一个字段/块的行区间 = 起点 … 下一个起点前一行（去掉尾部空行）
const FIELD_RE = /^(简介|详情|用户原文|来源|AI\s?补充)\s*[：:]\s*(.*)$/

const normalizeField = (raw) => {
  const stripped = raw.replace(/\s/g, '')
  return stripped === '来源' ? '用户原文' : stripped
}

/**
 * 区间内**最后一个非空行**的行号。
 *
 * 返回 **1-based** 行号（与 `startLine` 同一套口径）：早先这里返回的是 0-based 下标，
 * 而 `endLine` 全仓都被当成 1-based 用 —— 结果是每个块的 `endLine` 都少一行：
 * `wb_read` 会丢掉条目的最后一行、`mode:'section'` 会把字段插在旧字段前面而不是替换它。
 * `from` / `to` 仍是 0-based 下标（调用点就是这么算的）。
 */
function lastNonBlank(lines, from, to) {
  for (let i = to; i >= from; i -= 1) {
    if (String(lines[i] ?? '').trim() !== '') return i + 1
  }
  return from + 1
}

export function outlineOf(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const blocks = []
  let current = null

  const openBlock = (title, startIndex, level) => {
    const block = { title, level, startLine: startIndex + 1, endLine: startIndex + 1, fields: [], children: [] }
    blocks.push(block)
    current = block
    return block
  }

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (/^#\s+/.test(line)) {
      openBlock(line.replace(/^#\s+/, '').trim(), i, 1)
      continue
    }
    if (/^##\s+/.test(line)) {
      const parent = blocks.find((b) => b.level === 1)
      const child = openBlock(line.replace(/^##\s+/, '').trim(), i, 2)
      if (parent && parent !== child) parent.children.push(child)
      continue
    }
    const m = FIELD_RE.exec(line)
    if (m) {
      if (!current) continue
      const name = normalizeField(m[1])
      current.fields.push({ name, startLine: i + 1, endLine: i + 1 })
      continue
    }
  }

  // 收尾：块的 endLine、字段的 endLine
  for (let b = 0; b < blocks.length; b += 1) {
    const block = blocks[b]
    const next = blocks[b + 1]
    const limit = next ? next.startLine - 2 : lines.length - 1
    block.endLine = lastNonBlank(lines, block.startLine - 1, limit)
    for (let f = 0; f < block.fields.length; f += 1) {
      const field = block.fields[f]
      const nextField = block.fields[f + 1]
      const fieldLimit = nextField ? nextField.startLine - 2 : block.endLine - 1
      field.endLine = lastNonBlank(lines, field.startLine - 1, Math.max(fieldLimit, field.startLine - 1))
    }
  }

  const head = blocks.find((b) => b.level === 1) ?? null
  if (head) {
    // 子块的 endLine 已经在上面统一算过；这里把 children 里重复对象换成同一引用
    head.children = blocks.filter((b) => b.level === 2)
  }

  return {
    ok: Boolean(head),
    head,
    children: head?.children ?? [],
    blocks: head ? [head, ...head.children] : [],
    lineCount: lines.length,
  }
}

/** 取某字段的原文（含字段行本身），用于 before/after 快照。 */
export function sliceLines(text, startLine, endLine) {
  const lines = String(text ?? '').split(/\r?\n/)
  const from = Math.max(1, Number(startLine) || 1)
  const to = Math.min(lines.length, Number(endLine) || from)
  return lines.slice(from - 1, to).join('\n')
}

/** 把某字段替换成新文本（保留字段名行），返回新全文。 */
export function replaceField(original, block, fieldName, newBody) {
  const lines = String(original ?? '').split(/\r?\n/)
  const field = (block.fields ?? []).find((f) => f.name === fieldName)
  if (!field) return null
  const body = String(newBody ?? '').replace(/\r\n/g, '\n').replace(/\s+$/u, '')
  const replacement = [`${fieldName}：`, ...(body ? body.split('\n') : [''])]
  return [...lines.slice(0, field.startLine - 1), ...replacement, ...lines.slice(field.endLine)].join('\n')
}

/** 缩略文本（库里只存摘要，正文永远从 txt 现读）。 */
export function briefOf(summary, { max = 120 } = {}) {
  const text = String(summary ?? '').replace(/\s+/g, ' ').trim()
  return text.length > max ? `${text.slice(0, max)}…` : text
}
