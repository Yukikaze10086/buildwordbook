/**
 * DeepSeek 网页版会话分享链接适配器（主通道）。
 *
 * 通道性质：一方公开 JSON 端点，**未公开文档、无稳定性承诺**（见 F11）。
 * 因此这里的原则是：
 *   1. 结构变化要报错，不要静默产出空世界书；
 *   2. 已知的噪声类型（TIP）计数后丢弃；
 *   3. **未知的 fragment 类型一律进 needs-review**，绝不静默丢弃正文。
 *
 * 分层依据（实测 F13）：
 *   REQUEST → 用户真实输入（基准层）
 *   RESPONSE → AI 输出正文（补充层）
 *   THINK    → AI 推理过程（注释层）
 *   FILE     → 附件引用
 */
import { ROLE, KIND, makeMessage, makeSession, makeAttachment } from '../ir.mjs'

export const SHARE_URL_RE = /^https?:\/\/chat\.deepseek\.com\/share\/([A-Za-z0-9_-]+)/

/** 从分享链接里取出 share_id */
export function parseShareId(input) {
  const m = SHARE_URL_RE.exec(String(input).trim())
  if (!m) throw new Error(`不是有效的 DeepSeek 分享链接：${input}（期望形如 https://chat.deepseek.com/share/<id>）`)
  return m[1]
}

export function shareEndpoint(shareId) {
  return `https://chat.deepseek.com/api/v0/share/content?share_id=${encodeURIComponent(shareId)}`
}

/** 已知的噪声 fragment 类型：计数后丢弃 */
const NOISE_FRAGMENTS = new Set(['TIP'])

/**
 * 拉取分享内容。必须用 Node 原生 fetch：实测 PowerShell 的 .NET TLS 栈会被拒，
 * 而 undici 正常。
 */
export async function fetchShare(shareId, { fetchImpl = globalThis.fetch, timeoutMs = 30000 } = {}) {
  if (typeof fetchImpl !== 'function') throw new Error('当前运行时没有可用的 fetch')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchImpl(shareEndpoint(shareId), {
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
      signal: controller.signal,
    })
    if (!res.ok) throw new Error(`分享接口返回 HTTP ${res.status} ${res.statusText}`)
    const contentType = res.headers.get('content-type') ?? ''
    if (!contentType.includes('json')) {
      throw new Error(`分享接口返回的不是 JSON（content-type: ${contentType}），端点可能已变更或被反爬拦截`)
    }
    const payload = await res.json()
    if (payload?.code !== 0) throw new Error(`分享接口业务错误：code=${payload?.code} msg=${payload?.msg}`)
    return payload
  } catch (error) {
    if (error?.name === 'AbortError') throw new Error(`分享接口请求超时（${timeoutMs}ms）`)
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 把分享接口的 payload 映射成规范化会话。
 * 纯函数，便于离线回放测试。
 */
export function shareToSession(payload, { shareId, url = null } = {}) {
  const biz = payload?.data?.biz_data
  if (!biz || typeof biz !== 'object') throw new Error('分享接口返回结构异常：缺少 data.biz_data')
  const rawMessages = biz.messages
  if (!Array.isArray(rawMessages)) throw new Error('分享接口返回结构异常：缺少 data.biz_data.messages 数组')

  const warnings = []
  const messages = []
  const noiseCounts = {}
  const unknownFragmentTypes = new Set()
  let turn = 0

  rawMessages.forEach((raw, index) => {
    const role = String(raw?.role ?? '').toUpperCase()
    const isUser = role === 'USER'
    if (isUser) turn += 1

    const fragments = Array.isArray(raw?.fragments) ? raw.fragments : []
    // 同一 role 下同类型 fragment 合并为一条消息，保持可读性
    const buffers = new Map()
    const attachments = []

    for (const fragment of fragments) {
      const type = String(fragment?.type ?? '').toUpperCase()
      const content = typeof fragment?.content === 'string' ? fragment.content : ''

      if (type === 'FILE') {
        for (const file of fragment.files ?? []) {
          attachments.push(
            makeAttachment({
              name: file?.file_name ?? '(未命名附件)',
              size: file?.file_size ?? null,
              digest: file?.id ?? null,
              signedPath: file?.signed_path ?? null,
              isImage: Boolean(file?.is_image),
            }),
          )
        }
        continue
      }
      if (NOISE_FRAGMENTS.has(type)) {
        noiseCounts[type] = (noiseCounts[type] ?? 0) + 1
        continue
      }

      const kind = fragmentKind(isUser, type)
      if (kind === null) {
        unknownFragmentTypes.add(type || '(空类型)')
      }
      const bucket = kind ?? KIND.UNMARKED
      if (!buffers.has(bucket)) buffers.set(bucket, { texts: [], ids: [] })
      if (content) buffers.get(bucket).texts.push(content)
      buffers.get(bucket).ids.push(fragment?.id ?? null)
    }

    for (const [kind, bucket] of buffers) {
      const text = bucket.texts.join('\n\n')
      if (!text && kind !== KIND.UNMARKED) continue
      messages.push(
        makeMessage({
          role: isUser ? ROLE.USER : ROLE.ASSISTANT,
          kind,
          text,
          attachments: kind === KIND.USER_INPUT || kind === KIND.UNMARKED ? attachments : [],
          ref: { source: 'deepseek-share', shareId, messageId: raw?.message_id ?? index + 1, fragmentIds: bucket.ids },
          time: normalizeTime(raw?.inserted_at),
          turn,
          meta: { model: raw?.model || null, timeSource: 'message' },
        }),
      )
    }
  })

  if (unknownFragmentTypes.size > 0) {
    warnings.push(
      `出现未知的 fragment 类型：${[...unknownFragmentTypes].join(', ')}——已归入 needs-review，请人工确认其归属层`,
    )
  }
  const title = String(biz.title ?? '').trim()
  if (!title || title.toLowerCase() === 'shared conversation') {
    warnings.push('分享标题为占位值（Shared Conversation），世界书标题需另行指定')
  }

  return makeSession({
    id: `share:${shareId}`,
    title,
    sourceKind: 'deepseek-share',
    sourceUrl: url ?? `https://chat.deepseek.com/share/${shareId}`,
    createdAt: messages[0]?.time ?? null,
    messages,
    warnings: [
      ...warnings,
      ...(Object.keys(noiseCounts).length
        ? [`已按噪声丢弃 fragment：${Object.entries(noiseCounts).map(([k, v]) => `${k}×${v}`).join(', ')}`]
        : []),
    ],
  })
}

/** 采集：拉取 + 映射 */
export async function ingestShare(input, options = {}) {
  const shareId = parseShareId(input)
  const payload = await fetchShare(shareId, options)
  return shareToSession(payload, { shareId, url: String(input).trim() })
}

function fragmentKind(isUser, type) {
  if (isUser) {
    if (type === 'REQUEST') return KIND.USER_INPUT
    return null
  }
  if (type === 'RESPONSE') return KIND.ASSISTANT_TEXT
  if (type === 'THINK') return KIND.ASSISTANT_REASONING
  return null
}

function normalizeTime(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  // 实测该字段是秒级浮点；容错处理毫秒级
  const ms = value > 1e12 ? value : value * 1000
  return Math.round(ms)
}
