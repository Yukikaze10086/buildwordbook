/**
 * 采集清单（inventory）——用在正式入库**之前**。
 *
 * 目的：把「这个文件是什么、疑似属于哪一层、依据是什么」摆出来给人核对，
 * 而不是让适配器悄悄替用户决定角色。所有结论都标为「疑似」并附判据。
 *
 * 2.1 搬家说明：逻辑与 2.0 **逐行一致**，只把相对 import 从 `./…` 改成 `../…`
 * （2.1 把它放在 `src/panel/` 下）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { readTextFile, detectMode } from '../adapters/text-export.mjs'
import { readTextAuto } from '../util/zstd-jsonl.mjs'
import { readZip } from '../util/zip.mjs'
import { extractDocxText } from '../adapters/docx.mjs'

/** 疑似角色 */
export const SUSPECT = Object.freeze({
  USER_MATERIAL: 'user-material', // 用户手写/提供的资料 → 基准层
  ASSISTANT_RESTATE: 'assistant-restate', // AI 扩写/整理 → 基准候选层
  CONVERSATION: 'conversation', // 已是对话记录 → 走对话分离
  REFERENCE_PRODUCT: 'reference-product', // 疑似历史产物（如已生成的世界观网页）
  UNKNOWN: 'unknown',
})

const TEXT_EXT = new Set(['.txt', '.md', '.markdown', '.html', '.htm', '.log'])
const SESSION_EXT = new Set(['.zstd', '.jsonl'])

/**
 * 内容指纹：**与路径无关的身份**。
 *
 * 为什么需要它：引用台账原先只用绝对路径做 key。用户一旦把资料改名或移动
 * （本插件的「归位」自己就会把 `资料/` 改名成 `大肥鱼仓库/`），
 * 所有历史 key 立刻失效，面板会把老材料全标成「新增引用」，累计次数也断档。
 * 有了指纹，路径变了而内容没变的东西仍然认得出是同一个人。
 *
 * 大文件只取前 `FINGERPRINT_LIMIT` 字节再拼上文件大小 ——
 * 台账不是做完整性校验，够用来认「这是同一份东西」即可，不能为了它把 2MB 的文件整个读进内存。
 */
const FINGERPRINT_LIMIT = 64 * 1024 * 1024

export function fingerprintOf(filePath) {
  try {
    const abs = path.resolve(filePath)
    const stat = fs.statSync(abs)
    const hash = createHash('sha256')
    if (stat.size <= FINGERPRINT_LIMIT) {
      hash.update(fs.readFileSync(abs))
    } else {
      const fd = fs.openSync(abs, 'r')
      try {
        const buf = Buffer.alloc(FINGERPRINT_LIMIT)
        const read = fs.readSync(fd, buf, 0, FINGERPRINT_LIMIT, 0)
        hash.update(buf.subarray(0, read))
      } finally {
        fs.closeSync(fd)
      }
    }
    hash.update(`|${stat.size}`)
    return `sha256:${hash.digest('hex').slice(0, 32)}`
  } catch {
    return null
  }
}

/** 采集一个候选文件的画像 */
export function profileFile(filePath) {
  const abs = path.resolve(filePath)
  const stat = fs.statSync(abs)
  const name = path.basename(abs)
  const ext = path.extname(abs).toLowerCase()
  const reasons = []
  const warnings = []

  const base = {
    path: abs,
    name,
    bytes: stat.size,
    /** 路径无关的身份，供引用台账在改名/移动后仍能认出同一个来源 */
    fingerprint: fingerprintOf(abs),
    ext,
    lines: null,
    chars: null,
    mode: 'unknown',
    suspected: SUSPECT.UNKNOWN,
    confidence: 'low',
    reasons,
    warnings,
  }

  if (SESSION_EXT.has(ext)) {
    const { text, frames } = readTextAuto(abs)
    base.mode = 'dsh-session'
    base.lines = text.split('\n').filter(Boolean).length
    base.chars = text.length
    base.suspected = SUSPECT.CONVERSATION
    base.confidence = 'high'
    reasons.push(`DSH 会话日志（${frames} 个 zstd 帧），事件结构自带角色字段`)
    return base
  }

  if (ext === '.zip') {
    const entries = readZip(fs.readFileSync(abs))
    const hasSession = entries.some((e) => /(^|\/)session\.v\d+\.jsonl$/.test(e.name))
    base.mode = 'dsh-export-zip'
    base.suspected = hasSession ? SUSPECT.CONVERSATION : SUSPECT.UNKNOWN
    base.confidence = hasSession ? 'high' : 'low'
    reasons.push(
      `ZIP 含 ${entries.length} 个条目` + (hasSession ? '，其中含 session.vN.jsonl（角色显式，可直接采集）' : '，但不见会话日志'),
    )
    if (!hasSession) warnings.push('压缩包内没有 session.vN.jsonl，可能不是 DSH 导出的会话日志')
    return base
  }

  if (ext === '.docx' || ext === '.doc') {
    if (ext === '.doc') {
      base.mode = 'doc'
      warnings.push('旧版 .doc 二进制格式不支持，请另存为 .docx')
      return base
    }
    base.mode = 'docx'
    try {
      const { text, paragraphs } = extractDocxText(abs)
      base.chars = text.length
      base.lines = paragraphs
      reasons.push(`原生抽取 Word 正文：${paragraphs} 块 / ${text.length} 字`)
    } catch (error) {
      warnings.push(`Word 正文抽取失败：${error.message}`)
    }
    base.suspected = SUSPECT.UNKNOWN
    base.confidence = 'low'
    warnings.push('Word 文档的角色不可判定；请在清单里声明 role（混合内容可用 segments 按行号切分）')
    return base
  }

  if (!TEXT_EXT.has(ext)) {
    base.mode = 'unsupported'
    warnings.push(`不支持的扩展名 ${ext}`)
    return base
  }

  const { text, encoding } = readTextFile(abs)
  const isHtml = ext === '.html' || ext === '.htm'
  const body = isHtml ? null : text
  base.lines = text.split('\n').length
  base.chars = text.length
  if (encoding !== 'utf-8') reasons.push(`编码 ${encoding}`)

  if (isHtml) {
    base.mode = 'html'
    base.suspected = SUSPECT.REFERENCE_PRODUCT
    base.confidence = 'medium'
    reasons.push('HTML 页面：通常是已生成的世界观产物，而非对话输入')
    return base
  }

  const mode = detectMode(body)
  base.mode = mode

  // 判据一：角色标记（确定性）
  if (mode === 'marked') {
    base.suspected = SUSPECT.CONVERSATION
    base.confidence = 'high'
    reasons.push('含 ▶ USER / ▶ ASSISTANT 角色标记，角色可确定性判定')
    return base
  }

  // 判据二：命名约定（待用户确认）
  if (/-附件(\.|$)/.test(name)) {
    base.suspected = SUSPECT.ASSISTANT_RESTATE
    base.confidence = 'medium'
    reasons.push('文件名以「-附件」结尾，按命名约定疑似 AI 扩写产物')
  }

  // 判据三：Markdown 结构密度（AI 生成文本的典型特征）
  const mdHeadings = (body.match(/^#{1,6}\s+\S/gm) ?? []).length
  const mdBullets = (body.match(/^\s*[-*]\s+\S/gm) ?? []).length
  const lineCount = base.lines || 1
  const mdDensity = ((mdHeadings + mdBullets) / lineCount) * 100
  if (mdDensity > 3) {
    reasons.push(`Markdown 结构密度 ${mdDensity.toFixed(1)}/100 行（${mdHeadings} 标题 + ${mdBullets} 列表项），偏 AI 生成特征`)
    if (base.suspected === SUSPECT.UNKNOWN) {
      base.suspected = SUSPECT.ASSISTANT_RESTATE
      base.confidence = 'low'
    } else if (base.suspected === SUSPECT.ASSISTANT_RESTATE) {
      base.confidence = 'medium-high'
    }
  }

  // 判据四：口语化/第一人称特征（用户手写素材的典型特征）
  const proseSignals = ['我们', '你可以', '如果', '是否', '那么', '比如说', '例如我', '我想']
  const proseHits = proseSignals.reduce((n, s) => n + countOccurrences(body.slice(0, 8000), s), 0)
  if (proseHits >= 5 && mdDensity <= 3) {
    reasons.push(`前 8000 字出现 ${proseHits} 处口语/设问表达，且几乎无 Markdown 结构，偏用户手写特征`)
    base.suspected = SUSPECT.USER_MATERIAL
    base.confidence = base.confidence === 'low' ? 'medium' : base.confidence
  }

  if (mode === 'share-copy') {
    base.warnings.push('分享页整页复制：角色边界需 agent/人工判定')
    base.confidence = 'low'
  }
  if (base.suspected === SUSPECT.UNKNOWN) {
    base.warnings.push('判据不足，需人工/agent 判定角色')
  }
  return base
}

function countOccurrences(haystack, needle) {
  let n = 0
  let i = 0
  for (;;) {
    const at = haystack.indexOf(needle, i)
    if (at < 0) break
    n += 1
    i = at + needle.length
  }
  return n
}

/** 采集清单：把候选来源逐个画像（目录自动展开成它下一层的文件） */
export function inventorize(paths) {
  const files = paths.flatMap((p) => {
    const abs = path.resolve(p)
    const stat = fs.statSync(abs)
    if (!stat.isDirectory()) return [abs]
    return fs.readdirSync(abs).map((n) => path.join(abs, n)).filter((f) => fs.statSync(f).isFile())
  })
  return files.map(profileFile)
}

/** 渲染成 markdown 表，便于人核对与批注 */
export function renderInventoryMarkdown(items, { title = '采集清单' } = {}) {
  const lines = [`# ${title}`, '', '> 结论均为**疑似**，请核对「疑似角色」列后再决定是否入库。', '']
  lines.push('| # | 文件 | 大小 | 行数 | 字符 | 形态 | 疑似角色 | 置信度 | 判据 |')
  lines.push('|---|---|---|---|---|---|---|---|---|')
  items.forEach((it, i) => {
    const reasons = it.reasons.concat(it.warnings.map((w) => `⚠ ${w}`)).join('；').replace(/\|/g, '\\|')
    lines.push(
      `| ${i + 1} | ${escapeCell(it.name)} | ${fmtBytes(it.bytes)} | ${it.lines ?? '-'} | ${it.chars ?? '-'} | ${it.mode} | ${it.suspected} | ${it.confidence} | ${reasons || '-'} |`,
    )
  })
  lines.push('')
  lines.push('## 汇总')
  const bySuspect = {}
  for (const it of items) bySuspect[it.suspected] = (bySuspect[it.suspected] ?? 0) + 1
  for (const [k, v] of Object.entries(bySuspect)) lines.push(`- ${k}: ${v}`)
  return lines.join('\n')
}

function escapeCell(s) {
  return String(s).replace(/\|/g, '\\|')
}

function fmtBytes(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(2)} MB`
}
