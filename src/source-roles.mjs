// 投料角色词表。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-source-roles

export const SOURCE_ROLES = Object.freeze({
  USER_MATERIAL: 'user-material', // 用户手写/提供的资料 → 基准层
  ASSISTANT_RESTATE: 'assistant-restate', // AI 对用户资料的忠实整理 → 基准候选层
  ASSISTANT_OUTPUT: 'assistant-output', // AI 原创输出 → 补充层
  ASSISTANT_REASONING: 'assistant-reasoning', // AI 推理过程 → 注释层
  CONVERSATION: 'conversation', // 对话记录，按标记/结构自动分离
  EXCLUDE: 'exclude', // 明确排除（如参考产物）
})
