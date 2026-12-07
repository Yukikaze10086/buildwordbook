// 投料角色词表。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-source-roles
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

export const SOURCE_ROLES = Object.freeze({
  USER_MATERIAL: 'user-material',
  ASSISTANT_RESTATE: 'assistant-restate',
  ASSISTANT_OUTPUT: 'assistant-output',
  ASSISTANT_REASONING: 'assistant-reasoning',
  CONVERSATION: 'conversation',
  EXCLUDE: 'exclude',
})
