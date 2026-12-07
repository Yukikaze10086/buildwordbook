// 工具矩阵 v2（2026-11-27 定版）：**四分类** + `TOOL_CATALOG` 里的主名 + `ALIASES` 里的旧名。
// 设计说明、历史取舍与踩过的坑见 docs/代码解析.md#src-tool-catalog
// 可改：内部实现（重构 / 性能 / 注释）—— 改完跑 node scripts/check-syntax.mjs && node test/run.mjs。
// 不可改：工具名与参数、错误码、工作区目录名、台账与库结构字段；这些是对外契约（见 docs/守卫总表.md）。

import {
  LIST,
  SEARCH,
  READ,
  LINEAGE,
  BRIEF,
  SOURCES,
  DRAFT_WRITE,
  DRAFT_READ,
  WRITE,
  MOVE,
  DELETE,
  RESTORE,
  GROUPS,
  GRAPH_LINK,
  EXPORT,
  MINDMAP,
  GRAPH_EXPORT,
  STATUS,
  VALIDATE,
} from './tool-schemas.mjs'

export const CATEGORIES = Object.freeze([
  { id: 'read', label: '认知与探索', summary: '看清有什么：目录 / 搜索 / 精确读 / 演变 / 来源台账（只读）' },
  { id: 'write', label: '创作', summary: '只写 txt 内容：草稿流转与写终稿（不碰库结构）' },
  { id: 'maintain', label: '维护', summary: '对库与文件做结构/生命周期操作：改名换分类、删除、恢复、卷、连关系' },
  { id: 'generate', label: '输出与体检', summary: '派生文件与检查：世界书 / 导图 / 图谱 / 状态 / 校验' },
])

export const TOOL_CATALOG = Object.freeze([
  /* ── 1. 认知与探索（读） ── */
  { tool: 'wb_list', category: 'read', schema: LIST, actions: null, feature: 'read', summary: '查目录：按分类列条目（带 rev/字数/子条目数）',
    desc: '查目录：一次列出这个组有哪些条目（按分类分组，带 rev、字数、子条目数）。看清"整本书的形状"用它，找具体内容用 wb_search。' },
  { tool: 'wb_search', category: 'read', schema: SEARCH, actions: null, feature: 'search', summary: '模糊找：搜正文或浏览主表',
    desc: '搜设定：mode=content 搜正文（回字段/行区间/片段），mode=index 浏览主表。没命中时按三级阶梯给下一步。' },
  { tool: 'wb_read', category: 'read', schema: READ, actions: null, feature: 'read', summary: '精准切片：按行区间读一条（带水印/rev/nextRange）',
    desc: '精准读一条设定条目：按 txt 的行区间现读（带水印：条目 · 文件:行 · rev · 字数）。用 sid 或 名称+分类 定位；最大 6000 字，超出回 nextRange 可续读。' },
  { tool: 'wb_lineage', category: 'read', schema: LINEAGE, actions: ['history', 'revision', 'all'], feature: 'evolution', summary: '看演变：修订历史 / 某一版全文 / 时间线',
    desc: '看一条设定是怎么长出来的：action=history 列修订（谁在什么时候为什么改）、action=revision 读某一版全文、不给 action 给演变时间线（无精确时间戳时拒绝，不产假时间线）。' },
  { tool: 'wb_brief', category: 'read', schema: BRIEF, actions: null, feature: 'read', summary: '按需注入：极简知识图谱（UID + 一句话简介 + 关系）',
    desc: '按需提炼的极简知识图谱注入：给 scene（这一章写什么）或 names/sids，回一段**可直接贴进任务书**的注入块——每行 [UID] 名称｜一句话简介，附关系行；超预算会先砍关系、再砍简介、最后砍节点，并回 dropped。规则：细节必须再用 wb_read 取正文，禁止凭简介补设定。' },
  { tool: 'wb_sources', category: 'read', schema: SOURCES, actions: null, feature: 'read', summary: '来源台账：已确认来源 / 某个路径在不在 / 读来源正文',
    desc: '来源与台账（只读）：list 列出已确认来源（路径/角色/新增还是历史/被引用几次/字节数）；check 查某个路径是不是已确认来源；text 读来源正文（txt/docx/html 都能读，**行号以本工具为准**，条目里的「用户原文」必须用同一套行号）。写「用户原文：」之前先查，别猜路径；不要把 docx 转文本这件事交给 shell。' },

  /* ── 2. 创作（写 txt 内容） ── */
  { tool: 'wb_draft_write', category: 'write', schema: DRAFT_WRITE, actions: null, feature: 'write', summary: '写草稿：拆解阶段的细碎临时文件（进 草稿/拆解/）',
    desc: '写一份拆解草稿（工作流 B）：落在 大肥鱼工作室/<组>/工作区/草稿/拆解/，不污染设定。mode=create/append/replace；单份 ≤512KB。' },
  { tool: 'wb_draft_read', category: 'write', schema: DRAFT_READ, actions: null, feature: 'read', summary: '读草稿：不带 name 列清单，带 name 读正文',
    desc: '读拆解草稿：不带 name 列出所有草稿（名字/大小/时间）；带 name 读正文（超长给 nextRange）。' },
  { tool: 'wb_write', category: 'write', schema: WRITE, actions: ['create', 'update', 'section', 'append', 'variant'], feature: 'write', summary: '写终稿：新建 / 改正文 / 重写字段 / 追加 / 并行想法',
    desc: '写终稿（只写 txt 内容）：action=create/update/section 写正文（第一行必须「# 条目名」）、append 分片追加（≤2000 字）、variant 记并行想法。既有条目必须带 baseRev，reason 必填。改名/搬组/合并请用 wb_move。' },

  /* ── 3. 维护（库与文件的结构/生命周期） ── */
  { tool: 'wb_move', category: 'maintain', schema: MOVE, actions: ['move', 'move-batch', 'merge', 'alias'], feature: 'write', summary: '改名换分类 / 批量搬家 / 合并重复 / 删别名',
    desc: '维护库结构：action=move 改名或换分类（sid 不变）、move-batch 批量搬家（一个 batch_id）、merge 两条重复合并成一条（源条目软删）、alias 删除别名（remove:[]）。这些都是库操作，不改正文内容。' },
  { tool: 'wb_delete', category: 'maintain', schema: DELETE, actions: null, feature: 'delete', summary: '软删除：进回收站，可恢复',
    desc: '软删一条设定（文件进 <组>/工作区/回收站/，可 wb_restore 恢复）。有子条目时要 force:true 连带删；reason 必填。' },
  { tool: 'wb_restore', category: 'maintain', schema: RESTORE, actions: null, feature: 'write', summary: '数据复原：从回收站恢复条目',
    desc: '恢复软删的条目：从 大肥鱼工作室/<组>/工作区/回收站/ 搬回 设定/ 原位，清 deleted_at、rev+1、台账记 restore。reason 必填；目标已存在就报错（不覆盖）。' },
  { tool: 'wb_groups', category: 'maintain', schema: GROUPS, actions: ['list', 'create', 'rename', 'archive'], feature: 'write', summary: '卷（组）管理：列表 / 建卷 / 改名 / 归档',
    desc: '卷（组）管理：list 列组与条目数；create 建组（连带建目录骨架）；rename 改名；archive 归档（条目软删可恢复，00 不可归档）。不改变当前写哪组（绑定只由面板写）。' },
  { tool: 'wb_graph_link', category: 'maintain', schema: GRAPH_LINK, actions: ['link', 'unlink', 'rebuild-mentions'], feature: 'graph', summary: '连关系：建边 / 删边 / 重算提及',
    desc: '知识图谱的库操作：link 建边（16 类上位关系 + 领域标签）、unlink 删边、rebuild-mentions 重算提及边。查邻居/统计/导出都在 wb_export_graph（生成类）。' },

  /* ── 4. 输出与体检（生成） ── */
  { tool: 'wb_export_book', category: 'generate', schema: EXPORT, actions: null, feature: 'export', summary: '出世界书：html / json / markdown',
    desc: '导出世界书成品（html/json/markdown）到 <组>/成品/，只回路径与字节数。校验不过不动已有成品；outDir 必填且必须落在 成品/ 内。' },
  { tool: 'wb_export_mindmap', category: 'generate', schema: MINDMAP, actions: null, feature: 'mindmap', summary: '出导图：html / mermaid / freemind / md / json',
    desc: '导出思维导图（html/mermaid/freemind/md/json），只回路径、节点数与边数。' },
  { tool: 'wb_export_graph', category: 'generate', schema: GRAPH_EXPORT, actions: ['export', 'query', 'stats'], feature: 'graph', summary: '出图谱：导出 HTML / 查邻居 / 统计',
    desc: '知识图谱的产出与查看：export 导出 知识图谱.html（自包含/纯简报）、query 查邻居（depth 1/2）、stats 统计。建边用 wb_graph_link。' },
  { tool: 'wb_status', category: 'generate', schema: STATUS, actions: null, feature: null, summary: '报状态：条目/组/产物/下一步建议',
    desc: '工作区状态：条目数、各组分布、成品出没出、清单确认了没有、哪些能力开着、下一步建议。全自动托管时先跑它，不要猜。' },
  { tool: 'wb_validate', category: 'generate', schema: VALIDATE, actions: null, feature: 'validate', summary: '查错：结构/引用/同名/空字段 + workOrder',
    desc: '确定性校验 + 待办：结构/引用/同名/空字段/未归类，一次报全并给 workOrder；带 text 时只预检这段候选正文（不落盘）。' },
])

export function catalogByCategory() {
  return CATEGORIES.map((category) => ({
    ...category,
    tools: TOOL_CATALOG.filter((entry) => entry.category === category.id),
  }))
}

export const PANEL_TOOL = Object.freeze({
  read: 'wb_read',

  list: 'wb_search',
  write: 'wb_write',
  delete: 'wb_delete',
  groups: 'wb_groups',
  export: 'wb_export_book',

  mindmap: 'wb_export_mindmap',
  graph: 'wb_export_graph',
  validate: 'wb_validate',
})
