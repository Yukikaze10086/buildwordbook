/**
 * 大小与 token 估算。
 *
 * 诚实的边界（写进代码而不是只写在文档里）：
 *   · 这里只是**启发式估算**，不是精确计数。真正的 token 数取决于分词器、消息封装、
 *     系统提示、工具 schema、上下文重放等，任何脚本都无法离线算准。
 *   · 因此对外一律标注「预计」，并给出估算口径，让用户能判断可信度。
 *   · 只统计**用户已勾选**的来源（未确认的不参与估算，见规格第 8 节第 4、10 条）。
 *
 * 口径：
 *   · CJK 字符约 1 token/字；ASCII 约 1 token/4 字符；其余按 1 token/2 字符。
 *   · 世界书流程里同一份基准文本会被工单与撰写步骤重复读入，故按 inputFactor 放大。
 */
import fs from 'node:fs'

/** 默认放大系数：基准文本会被工单、撰写、校验多次读入。 */
export const DEFAULT_INPUT_FACTOR = 2.2

/** 预期产出（世界书 JSON + HTML）相对基准的比例。 */
export const DEFAULT_OUTPUT_FACTOR = 0.6

/** 每百万 token 的人民币价格（元）。DeepSeek Flash 系列，[低价, 高峰]。 */
export const DEFAULT_PRICES = {
  /** 缓存未命中输入 */
  miss: [1, 2],
  /** 输出 */
  out: [4, 8],
  /** 缓存命中输入（一般世界书流程命中率低，仅作展示） */
  hit: [0.02, 0.04],
  currency: 'CNY',
  modelLabel: 'deepseek-flash',
}

/**
 * 按字符构成估算 token。
 * @param {string} text
 * @returns {number} 预计 token
 */
export function estimateTokens(text) {
  let cjk = 0
  let ascii = 0
  let other = 0
  for (const ch of text) {
    const code = ch.codePointAt(0)
    if (code >= 0x2e80 && code <= 0x9fff) cjk += 1
    else if (code < 0x80) ascii += 1
    else if (code >= 0xff00 && code <= 0xffef) cjk += 1 // 全角标点
    else other += 1
  }
  return Math.ceil(cjk / 1 + ascii / 4 + other / 2)
}

/**
 * 读一个文件并给出大小与 token 估算。
 * 读不动的文件（权限/编码）只报大小、不报 token，并在 warnings 里说明。
 * @param {string} file
 */
export function estimateFile(file) {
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
      /** 中文占比，提示估算可信度：中文越多，token/字符 越接近 1。 */
      cjkHeavy: /[\u4e00-\u9fff]/.test(text.slice(0, 4000)),
    }
  } catch (error) {
    // 二进制或非 UTF-8：只报字节数，token 用偏低保守估计（1 token/字节 / 3）
    return { file, ok: true, bytes, chars: 0, tokens: Math.ceil(bytes / 3), error: error.message }
  }
}

/**
 * 估算一组已确认来源。
 * @param {{ files?: string[], urls?: string[], inputFactor?: number, outputFactor?: number, prices?: typeof DEFAULT_PRICES }} input
 */
export function estimateSources({
  files = [],
  urls = [],
  inputFactor = DEFAULT_INPUT_FACTOR,
  outputFactor = DEFAULT_OUTPUT_FACTOR,
  prices = DEFAULT_PRICES,
} = {}) {
  const items = files.map(estimateFile)
  const totalBytes = items.reduce((n, it) => n + (it.bytes ?? 0), 0)
  // 网页无法预读：按每个 URL 一个保守的占位估计（正文 + 包装），并在结果里标注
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
    /** 明确标注：这些是预计值，不是精确计数。 */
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
    /** 输入/输出放大口径，便于用户自行判断。 */
    factors: { inputFactor, outputFactor },
    items,
    /** 网页没有预读内容，按占位估计。 */
    urlPlaceholderBytes: URL_PLACEHOLDER_BYTES,
    cost: {
      currency: prices.currency,
      model: prices.modelLabel,
      offpeak: Number(offpeakCost.toFixed(4)),
      peak: Number(peakCost.toFixed(4)),
      /** 高峰期相对于低价多花的比例（例如 2 表示贵一倍）。 */
      peakMultiplier: missOff > 0 ? Number((peakCost / Math.max(offpeakCost, 1e-9)).toFixed(2)) : null,
    },
    warnings: items.filter((it) => it.error).map((it) => `${it.file}：${it.error}`),
  }
}

/** 人类可读的体量描述。 */
export function describeSize(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}
