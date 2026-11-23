/**
 * .docx 文本抽取（不依赖 python-docx）。
 *
 * docx 就是一个 ZIP，正文在 word/document.xml。这里按文档顺序走 w:p / w:tbl 块，
 * 段落取 w:t 文本（w:tab → 制表符，w:br/w:cr → 换行），表格按行取单元格并用 " | " 连接，
 * 与 python-docx 抽取脚本的输出口径保持一致。
 */
import fs from 'node:fs'
import { readZip, zipEntry } from '../util/zip.mjs'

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

/** 读取 docx 里内嵌的媒体文件清单（供诊断） */
export function listDocxMedia(input) {
  const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(input)
  return readZip(buf)
    .filter((e) => e.name.startsWith('word/media/'))
    .map((e) => ({ name: e.name, size: e.size }))
}
