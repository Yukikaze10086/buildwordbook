/**
 * 通用 URL 适配器（兜底通道）。
 *
 * 定位：DeepSeek 分享链接走 share 适配器（角色显式）；其他 URL 一律按**不可判定**处理，
 * 产出单条 UNMARKED 消息进待判队列——绝不猜角色。
 *
 * 同时兜住一个实测坑：JS 渲染的 SPA（含分享页）用普通抓取会拿到几乎空的正文。
 * 这里显式识别并报错，而不是静默产出空世界书。
 */
import { SHARE_URL_RE, ingestShare, shareToSession } from './deepseek-share.mjs'
import { htmlToText, decodeText } from './text-export.mjs'
import { ROLE, KIND, makeMessage, makeSession } from '../ir.mjs'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/** 正文短于这个长度就怀疑是 JS 渲染的空壳页 */
const SUSPICIOUS_SHORT = 200

export async function ingestUrl(url, { fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前运行时没有可用的 fetch')

  // 1) DeepSeek 分享链接：角色显式，直接走主通道
  if (SHARE_URL_RE.test(url)) {
    return { session: await ingestShare(url, { fetchImpl, timeoutMs }), mode: 'deepseek-share' }
  }

  // 2) 其他 URL：抓取后按内容类型处理，但角色一律待判
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let res
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/json, text/html;q=0.9, text/plain;q=0.8, */*;q=0.5', 'User-Agent': UA },
      signal: controller.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`抓取超时（${timeoutMs}ms）：${url}`)
    throw error
  } finally {
    clearTimeout(timer)
  }
  if (!res.ok) throw new Error(`抓取失败 HTTP ${res.status} ${res.statusText}：${url}`)

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase()
  const buf = Buffer.from(await res.arrayBuffer())

  // 2a) JSON：可能是分享接口的原始载荷，也可能是任意数据
  if (contentType.includes('json')) {
    let payload
    try {
      payload = JSON.parse(buf.toString('utf8'))
    } catch {
      throw new Error(`响应声明为 JSON 但无法解析：${url}`)
    }
    if (payload?.data?.biz_data?.messages) {
      const shareId = /share_id=([A-Za-z0-9_-]+)/.exec(url)?.[1] ?? 'unknown'
      const session = shareToSession(payload, { shareId, url })
      return { session, mode: 'deepseek-share-payload' }
    }
    return {
      session: buildUnmarked(JSON.stringify(payload, null, 2), {
        url,
        mode: 'url-json',
        note: '响应是 JSON 数据，已格式化；角色不可判定。',
      }),
      mode: 'url-json',
    }
  }

  const { text: raw, encoding } = decodeText(buf)

  // 2b) HTML：剥标签取正文
  if (contentType.includes('html') || /^\s*<(!doctype|html)/i.test(raw)) {
    const body = htmlToText(raw)
    const warnings = []
    if (body.length < SUSPICIOUS_SHORT) {
      throw new Error(
        `抓到的正文只有 ${body.length} 字，这个页面很可能靠 JavaScript 渲染（或需要登录）：${url}\n` +
          '请改用该平台的分享接口/导出功能，或手动复制正文存成 .txt 后按文本采集。',
      )
    }
    warnings.push('这是网页正文，已剥离标签；角色不可判定，需 agent/人工判定。')
    return { session: buildUnmarked(body, { url, mode: 'url-html', warnings, encoding }), mode: 'url-html' }
  }

  // 2c) 纯文本
  return {
    session: buildUnmarked(raw, { url, mode: 'url-text', encoding }),
    mode: 'url-text',
  }
}

function buildUnmarked(body, { url, mode, warnings = [], encoding = 'utf-8', note = null }) {
  const allWarnings = [
    ...warnings,
    '角色边界无法从网页文本判定：已整体归入 needs-review，不进基准层',
    '处理方式：用行号分段声明角色，或由 agent 按技能指令判定',
  ]
  if (encoding !== 'utf-8') allWarnings.push(`按 ${encoding} 解码`)
  if (note) allWarnings.push(note)

  return makeSession({
    id: `url:${url}`,
    title: url,
    sourceKind: 'url',
    sourceUrl: url,
    messages: [
      makeMessage({
        role: ROLE.UNKNOWN,
        kind: KIND.UNMARKED,
        text: body,
        ref: { source: 'url', url, mode },
        meta: { mode, encoding },
      }),
    ],
    warnings: allWarnings,
  })
}
