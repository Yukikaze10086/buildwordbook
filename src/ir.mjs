// * 规范化对话 IR —— 采集阶段全部保留并打标，分离阶段按标过滤。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-ir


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
