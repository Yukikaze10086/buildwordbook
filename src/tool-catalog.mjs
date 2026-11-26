// 工具分类（2026-11-27 用户定版）：**写 / 读 / 维护 / 生成** 四类。
//
// 为什么要这份表，而不是在各处手写分组：
//   1. 工具注册（index.js）要把分类挂到工具元信息上；
//   2. 面板要能按同一套分组展示 / 复用（`catalog` 动作直接回这份表）；
//   3. 文档（SKILL.md、docs/）与测试都从这一处派生 —— 三处各写一遍必然漂。
//
// 分类规则（一句话）：
//   · 写     —— 往「设定条目」里写**内容**（新建 / 改正文 / 追加片段 / 记并行想法）
//   · 读     —— 只读：精确读、搜索、来源与台账
//   · 维护   —— 对库与 txt 做**结构与生命周期**操作（改名/换分类/批量搬/合并/删除/恢复/开卷归档）
//   · 生成   —— 由条目派生**产物**（世界书 / 导图 / 图谱 / 时间线）与产出前的质量门（校验）
//
// 一个工具可以出现在多个分类里（例如 `wb_write` 的 move/merge 属于维护）：
// 写清楚是**哪个 action** 属于哪一类，比硬把工具塞进一个抽屉里更接近事实。

export const CATEGORIES = Object.freeze([
  {
    id: 'write',
    label: '写动作',
    summary: 'agent 的写入：把内容写进设定条目（唯一真相源是 txt）。',
  },
  {
    id: 'read',
    label: '读动作',
    summary: 'agent 的读取：精确读、搜索、来源与台账（只读，不改盘）。',
  },
  {
    id: 'maintain',
    label: '维护动作',
    summary: '库与 txt 的增删改查与复原：改名/换分类/搬组/合并/删除/恢复，以及卷（组）管理。',
  },
  {
    id: 'generate',
    label: '生成动作',
    summary: '系统性生成产物：世界书 / 思维导图 / 知识图谱 / 演变时间线；产出前的确定性校验也在这类。',
  },
])

/**
 * 工具 → 分类 → 动作。`actions: null` 表示"整个工具都属于这一类"。
 * 排序即展示顺序（同一类里先读后写，符合上手顺序）。
 */
export const TOOL_CATALOG = Object.freeze([
  /* ── 读 ── */
  { tool: 'wb_read', category: 'read', actions: null, summary: '按 txt 行区间精确读一条（带 rev / 字数 / nextRange）' },
  { tool: 'wb_search', category: 'read', actions: null, summary: '搜正文或浏览主表（没命中按三级阶梯给下一步）' },
  { tool: 'wb_sources', category: 'read', actions: null, summary: '来源清单 + 引用台账：写「用户原文：」前先查' },

  /* ── 写 ── */
  { tool: 'wb_write', category: 'write', actions: ['create', 'update', 'section', 'variant'], summary: '新建 / 改正文 / 重写某字段 / 记并行想法' },
  { tool: 'wb_append', category: 'write', actions: null, summary: '分片追加正文（≤2000 字，抗截断）' },

  /* ── 维护 ── */
  { tool: 'wb_write', category: 'maintain', actions: ['move', 'move-batch', 'merge'], summary: '改名 / 换分类 / 批量搬 / 合并重复条目' },
  { tool: 'wb_delete', category: 'maintain', actions: null, summary: '软删进回收站（可恢复）/ 硬删' },
  { tool: 'wb_restore', category: 'maintain', actions: null, summary: '从回收站恢复软删条目（清删除标记、rev+1）' },
  { tool: 'wb_groups', category: 'maintain', actions: null, summary: '卷（组）管理：列表 / 建卷 / 改名 / 归档（不改绑定）' },

  /* ── 生成 ── */
  { tool: 'wb_export', category: 'generate', actions: null, summary: '导出世界书（html / json / markdown）到 成品/' },
  { tool: 'wb_mindmap', category: 'generate', actions: null, summary: '派生思维导图（5 种格式）' },
  { tool: 'wb_graph', category: 'generate', actions: null, summary: '知识图谱：查邻居 / 建边 / 统计 / 导出' },
  { tool: 'wb_evolution', category: 'generate', actions: null, summary: '演变时间线（没有精确时间戳就拒绝）' },
  { tool: 'wb_validate', category: 'generate', actions: null, summary: '产出前的确定性校验 + workOrder；带 text 时只预检不落盘' },
])

/** 工具 → 它的主分类（一个工具出现在多类时取**第一处出现**，用于元信息与菜单排序）。 */
export function primaryCategoryOf(tool) {
  return TOOL_CATALOG.find((entry) => entry.tool === tool)?.category ?? null
}

/** 按分类分组（面板与文档都用这个）。 */
export function catalogByCategory() {
  return CATEGORIES.map((category) => ({
    ...category,
    tools: TOOL_CATALOG.filter((entry) => entry.category === category.id),
  }))
}

/**
 * 面板动作 ↔ wb 工具：**面板复用同一套 core**（不是另写一份实现）。
 *
 * 2.1 的规矩一直是"面板与工具同源"：面板的 `/api/worldbook` 动作最终调的都是
 * `src/core/*` 里那几个函数，与 wb_* 工具是同一入口。这张表把它显式写出来，
 * 以后新增面板功能时先看这里"能不能直接复用工具"，别再写第二份。
 */
export const PANEL_REUSE = Object.freeze([
  { panel: 'export', tool: 'wb_export', same: 'exportWorldbook' },
  { panel: 'validate', tool: 'wb_validate', same: 'validateWorldbook' },
  { panel: 'read', tool: 'wb_read', same: 'readEntry' },
  { panel: 'list', tool: 'wb_search', same: 'searchEntries' },
  { panel: 'write', tool: 'wb_write', same: 'commitEntry / moveEntries / mergeEntries' },
  { panel: 'delete', tool: 'wb_delete', same: 'deleteEntry' },
  { panel: 'groups', tool: 'wb_groups', same: 'groupOptions / archiveGroupWithEntries' },
  { panel: 'revisions', tool: 'wb_evolution', same: 'revisionHistory / revisionDetail' },
  { panel: 'features', tool: null, same: 'readFeatures / writeFeatures（工具面没有对应物：能力开关是面板职责）' },
])
