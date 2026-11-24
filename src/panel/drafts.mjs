// 草稿台账（W-10 最小版）：把 `工作区/草稿/` 变成**能看的一张表**，而不是只进不出。
//
// 2.0 有 `scan_temp_docs` / `plan_batches` 两件套；2.1 只做这两件的"能回答"部分：
//   ① 每份草稿的字节 / token / 是否超 50KB / 属于哪个实体；
//   ② 按实体汇总的总量，给一句**分批建议**（fast / suggest-two-phase / strongly-two-phase）。
// 阈值沿用 2.0：128k token 起"建议两段式"，300k 起"强烈建议"。
//
// 台账落 `草稿/台账.json`（只进 `草稿/`，绝不进 `设定条目/`——那边会被对账当成条目）。
import fs from 'node:fs'
import path from 'node:path'
import { estimateTokens } from '../estimate.mjs'

export const DRAFT_LEDGER_FILE = '台账.json'
export const OVERSIZE_BYTES = 50 * 1024
export const TWO_PHASE_SUGGEST_TOKENS = 128 * 1024
export const TWO_PHASE_STRONG_TOKENS = 300 * 1024

export const DRAFT_ADVICE_LABEL = Object.freeze({
  fast: '一次读完（体量小）',
  'suggest-two-phase': '建议分两段：先拆解再生成',
  'strongly-two-phase': '强烈建议分两段：语料太大，一次塞不进上下文',
})

const DRAFT_RE = /\.(txt|md|markdown)$/i

/** 实体名：正文首行 `# 标题` 优先，否则退回去掉扩展名的文件名。 */
function entityOf(fileName, text) {
  const first = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.startsWith('# '))
  if (first) return first.replace(/^#\s+/, '').trim() || fileName
  return fileName.replace(DRAFT_RE, '')
}

/**
 * 扫 `草稿/`（只看顶层；`.已删/`/`拒收/`/`截断/` 这些子目录是证据，不参与分批）。
 * @returns {{generatedAt, dir, total, totalBytes, totalTokens, advice, adviceLabel, oversized, files, entities, warnings}}
 */
export function scanDrafts(context) {
  const dir = context?.paths?.tempDocs ?? null
  const warnings = []
  const files = []
  if (dir && fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      if (entry.name === DRAFT_LEDGER_FILE) continue
      if (!DRAFT_RE.test(entry.name)) continue
      const abs = path.join(dir, entry.name)
      try {
        const stat = fs.statSync(abs)
        const text = fs.readFileSync(abs, 'utf8')
        files.push({
          file: entry.name,
          bytes: stat.size,
          chars: text.length,
          tokens: estimateTokens(text),
          mtime: new Date(Math.round(stat.mtimeMs)).toISOString(),
          oversized: stat.size > OVERSIZE_BYTES,
          entity: entityOf(entry.name, text),
        })
      } catch (error) {
        warnings.push(`读不了草稿「${entry.name}」：${error?.message ?? error}`)
      }
    }
  }

  const byEntity = new Map()
  for (const file of files) {
    const bucket = byEntity.get(file.entity) ?? { entity: file.entity, files: 0, bytes: 0, tokens: 0, oversized: 0 }
    bucket.files += 1
    bucket.bytes += file.bytes
    bucket.tokens += file.tokens
    if (file.oversized) bucket.oversized += 1
    byEntity.set(file.entity, bucket)
  }
  const entities = [...byEntity.values()].sort((a, b) => b.tokens - a.tokens)

  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0)
  const totalTokens = files.reduce((sum, file) => sum + file.tokens, 0)
  const advice = totalTokens >= TWO_PHASE_STRONG_TOKENS ? 'strongly-two-phase' : totalTokens >= TWO_PHASE_SUGGEST_TOKENS ? 'suggest-two-phase' : 'fast'

  const ledger = {
    generatedAt: new Date().toISOString(),
    dir: dir ? path.basename(dir) : null,
    total: files.length,
    totalBytes,
    totalTokens,
    advice,
    adviceLabel: DRAFT_ADVICE_LABEL[advice],
    oversized: files.filter((file) => file.oversized).map((file) => file.file),
    files: files.sort((a, b) => b.bytes - a.bytes),
    entities,
    warnings,
  }

  if (dir && fs.existsSync(dir) && files.length > 0) {
    try {
      const target = path.join(dir, DRAFT_LEDGER_FILE)
      const tmp = `${target}.tmp-${process.pid}`
      fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8')
      fs.renameSync(tmp, target)
    } catch (error) {
      warnings.push(`草稿台账没写成：${error?.message ?? error}`)
    }
  }
  return ledger
}

/** 一行摘要（写进任务书用）。没有草稿时返回空串。 */
export function draftAdviceLine(ledger) {
  if (!ledger || ledger.total === 0) return ''
  const parts = [
    `- 草稿台账：${ledger.total} 份（合计约 ${ledger.totalTokens} token）→ 分批建议：${ledger.adviceLabel}`,
  ]
  if (ledger.oversized.length > 0) {
    parts.push(`  - 超 50KB（${ledger.oversized.length} 份，必须断面读）：${ledger.oversized.slice(0, 8).join('、')}${ledger.oversized.length > 8 ? ' …' : ''}`)
  }
  const heavy = ledger.entities.filter((entity) => entity.tokens >= TWO_PHASE_SUGGEST_TOKENS).slice(0, 5)
  if (heavy.length > 0) {
    parts.push(`  - 超 128k token 的实体（先拆再写）：${heavy.map((entity) => `${entity.entity}（${entity.tokens}）`).join('、')}`)
  }
  return parts.join('\n')
}
