/**
 * 规范化对话 IR —— 采集阶段全部保留并打标，分离阶段按标过滤。
 * 设计原则：这里的每个字段都必须是「可溯源」的，绝不生成无出处的文本。
 *
 * 四层结构（v0.4，据 D6 决策）：
 *   BASELINE            ★ 用户基准：用户手写输入 + 用户提供的资料文件
 *   BASELINE_CANDIDATE  ◇ 基准候选：AI 对用户资料的**忠实整理**（不能自动产生，须 agent 判定）
 *   SUPPLEMENT          + AI 原创扩写
 *   NOTE                · AI 推理过程
 */

/** 消息角色 */
export const ROLE = Object.freeze({
  USER: 'user',
  ASSISTANT: 'assistant',
  SYSTEM: 'system',
  UNKNOWN: 'unknown',
})

/**
 * 消息种类 —— 分离器的唯一判据。
 * 采集适配器负责把各家格式的差异抹平到这一层。
 */
export const KIND = Object.freeze({
  // —— 基准层来源 ——
  USER_INPUT: 'user-input', // 用户手写输入 → 基准层
  USER_MATERIAL: 'user-material', // 用户提供的资料/附件文件 → 基准层

  // —— 基准候选来源（只能由 agent 判定产生）——
  ASSISTANT_RESTATE: 'assistant-restate', // AI 对用户资料的忠实整理 → 基准候选

  // —— 补充/注释来源 ——
  ASSISTANT_TEXT: 'assistant-text', // AI 输出正文（默认）→ 补充层
  ASSISTANT_REASONING: 'assistant-reasoning', // AI 推理过程 → 注释层

  // —— 剔除 ——
  RUNTIME_INJECTION: 'runtime-injection', // 运行时上下文/系统提示注入
  ASSISTANT_TOOL: 'assistant-tool', // 工具调用轨迹
  SYSTEM: 'system', // 系统提示词
  UNMARKED: 'unmarked', // 无标记裸文本，角色不可判定 → 待人工/agent 判定
  ATTACHMENT: 'attachment', // 附件引用本身
})

/** 四层归属 */
export const LAYER = Object.freeze({
  BASELINE: 'baseline', // ★ 用户基准
  BASELINE_CANDIDATE: 'baseline-candidate', // ◇ 基准候选（AI 忠实整理）
  SUPPLEMENT: 'supplement', // + AI 补充
  NOTE: 'note', // · AI 注释
  DROPPED: 'dropped', // 不进正文
})

/** 唯一权威层：只有这两个 kind 允许进 BASELINE，这是权威性铁律的落点 */
export const BASELINE_KINDS = new Set([KIND.USER_INPUT, KIND.USER_MATERIAL])

/** 基准候选层只允许这一个 kind */
export const CANDIDATE_KINDS = new Set([KIND.ASSISTANT_RESTATE])

/** kind → layer 的唯一映射表 */
export const KIND_TO_LAYER = Object.freeze({
  [KIND.USER_INPUT]: LAYER.BASELINE,
  [KIND.USER_MATERIAL]: LAYER.BASELINE,
  [KIND.ASSISTANT_RESTATE]: LAYER.BASELINE_CANDIDATE,
  [KIND.ASSISTANT_TEXT]: LAYER.SUPPLEMENT,
  [KIND.ASSISTANT_REASONING]: LAYER.NOTE,
  [KIND.RUNTIME_INJECTION]: LAYER.DROPPED,
  [KIND.ASSISTANT_TOOL]: LAYER.DROPPED,
  [KIND.SYSTEM]: LAYER.DROPPED,
  [KIND.UNMARKED]: LAYER.DROPPED, // 默认不进正文，必须显式判定后才可升级
  [KIND.ATTACHMENT]: LAYER.DROPPED, // 附件引用不是陈述，挂在宿主消息上
})

/** 需要人工/agent 判定、不能自动进正文的种类 */
export const NEEDS_REVIEW = new Set([KIND.UNMARKED])

export function classifyKind(kind) {
  return KIND_TO_LAYER[kind] ?? LAYER.DROPPED
}

/** 一条消息 */
export function makeMessage({ role, kind, text = '', attachments = [], ref = {}, time = null, turn = null, meta = {} }) {
  return { role, kind, text, attachments, ref, time, turn, meta }
}

/** 一个采集来源（一次会话 / 一份导出 / 一条分享链接 / 一份资料文件） */
export function makeSession({ id, title = '', sourceKind, sourcePath = null, sourceUrl = null, createdAt = null, messages = [], warnings = [] }) {
  return { id, title, sourceKind, sourcePath, sourceUrl, createdAt, messages, warnings }
}

/** 附件引用 */
export function makeAttachment({ name, size = null, digest = null, path = null, signedPath = null, isImage = false }) {
  return { name, size, digest, path, signedPath, isImage }
}

/** 统计一组消息，用于剔除报告与验收 */
export function summarize(messages) {
  const byLayer = {}
  let totalChars = 0
  for (const m of messages) {
    const layer = classifyKind(m.kind)
    const chars = (m.text ?? '').length
    totalChars += chars
    byLayer[layer] ??= { count: 0, chars: 0, byKind: {} }
    byLayer[layer].count += 1
    byLayer[layer].chars += chars
    byLayer[layer].byKind[m.kind] ??= { count: 0, chars: 0 }
    byLayer[layer].byKind[m.kind].count += 1
    byLayer[layer].byKind[m.kind].chars += chars
  }
  return { totalMessages: messages.length, totalChars, byLayer }
}
