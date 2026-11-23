// 投料角色词表。
//
// 2.0 里它住在 `src/manifest.mjs`，而 manifest 是 2.1 明确丢弃的死码之一（施工 §10）。
// `share-split.mjs` 只用到这一张表，所以把表本身挪出来，让它继续"原样移植"。
export const SOURCE_ROLES = Object.freeze({
  USER_MATERIAL: 'user-material', // 用户手写/提供的资料 → 基准层
  ASSISTANT_RESTATE: 'assistant-restate', // AI 对用户资料的忠实整理 → 基准候选层
  ASSISTANT_OUTPUT: 'assistant-output', // AI 原创输出 → 补充层
  ASSISTANT_REASONING: 'assistant-reasoning', // AI 推理过程 → 注释层
  CONVERSATION: 'conversation', // 对话记录，按标记/结构自动分离
  EXCLUDE: 'exclude', // 明确排除（如参考产物）
})

export const SOURCE_ROLE_VALUES = Object.freeze(Object.values(SOURCE_ROLES))
