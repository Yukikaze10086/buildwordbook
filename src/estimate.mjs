// 大小与 token 估算。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-estimate
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import fs from 'node:fs'

const DEFAULT_INPUT_FACTOR = 2.2

const DEFAULT_OUTPUT_FACTOR = 0.6

const DEFAULT_PRICES = {

  miss: [1, 2],

  out: [4, 8],

  hit: [0.02, 0.04],
  currency: 'CNY',
  modelLabel: 'deepseek-flash',
}

export function estimateTokens(text) {
  let cjk = 0
  let ascii = 0
  let other = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)
    if (code >= 0x2e80 && code <= 0x9fff) cjk += 1
    else if (code < 0x80) ascii += 1
    else if (code >= 0xff00 && code <= 0xffef) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk / 1 + ascii / 4 + other / 2)
}

function estimateFile(file) {
  let bytes = 0
  try {
    bytes = fs.statSync(file).size
  } catch (error) {
    return { file, ok: false, bytes: 0, chars: 0, tokens: 0, error: error.message }
  }
  try {
    const text = fs.readFileSync(file, 'utf8')
    return {
      file,
      ok: true,
      bytes,
      chars: text.length,
      tokens: estimateTokens(text),

      cjkHeavy: /[\u4e00-\u9fff]/.test(text.slice(0, 4000)),
    }
  } catch (error) {

    return { file, ok: true, bytes, chars: 0, tokens: Math.ceil(bytes / 3), error: error.message }
  }
}

export function estimateSources({
  files = [],
  urls = [],
  inputFactor = DEFAULT_INPUT_FACTOR,
  outputFactor = DEFAULT_OUTPUT_FACTOR,
  prices = DEFAULT_PRICES,
} = {}) {
  const items = files.map(estimateFile)
  const totalBytes = items.reduce((n, it) => n + (it.bytes ?? 0), 0)

  const URL_PLACEHOLDER_BYTES = 40 * 1024
  const urlBytes = urls.length * URL_PLACEHOLDER_BYTES
  const urlTokens = urls.length * estimateTokens('x'.repeat(URL_PLACEHOLDER_BYTES))

  const fileTokens = items.reduce((n, it) => n + (it.tokens ?? 0), 0)
  const baseTokens = fileTokens + urlTokens

  const inputTokens = Math.ceil(baseTokens * inputFactor)
  const outputTokens = Math.ceil(baseTokens * outputFactor)
  const totalTokens = inputTokens + outputTokens

  const [missOff, missPeak] = prices.miss
  const [outOff, outPeak] = prices.out
  const offpeakCost = (inputTokens / 1e6) * missOff + (outputTokens / 1e6) * outOff
  const peakCost = (inputTokens / 1e6) * missPeak + (outputTokens / 1e6) * outPeak

  return {

    estimate: true,
    caveat: '预计值（启发式）：按 CJK 1 token/字、ASCII 1 token/4 字符估算，不含系统提示与工具 schema。实际用量会有偏差。',
    counts: {
      files: items.length,
      urls: urls.length,
      bytes: totalBytes + urlBytes,
      baseTokens,
      inputTokens,
      outputTokens,
      totalTokens,
    },

    factors: { inputFactor, outputFactor },
    items,

    urlPlaceholderBytes: URL_PLACEHOLDER_BYTES,
    cost: {
      currency: prices.currency,
      model: prices.modelLabel,
      offpeak: Number(offpeakCost.toFixed(4)),
      peak: Number(peakCost.toFixed(4)),

      peakMultiplier: missOff > 0 ? Number((peakCost / Math.max(offpeakCost, 1e-9)).toFixed(2)) : null,
    },
    warnings: items.filter((it) => it.error).map((it) => `${it.file}：${it.error}`),
  }
}

function describeSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}
