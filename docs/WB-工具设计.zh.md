# wb_* 工具设计（2.1.0 · 2026-11-26 定稿）

> 这份文档回答三件事：**现在有什么**、**缺什么**、**补什么 / 为什么不补**。
> 工具面只做"agent 写书要用的事"；面板专属的流水线动作（扫描 / 确认 / 生成任务书 / 导入 / 设置 / 迁移）**不进工具面**。

## 一、现状（10 个工具）

| 工具 | 动作 | 做什么 | 能力开关 |
|---|---|---|---|
| `wb_read` | `sid` / 名称+分类 | 按 txt 行区间现读一条（正文干净；水印、`rev`、字数在回执字段里），超 6000 字回 `nextRange` | `read` |
| `wb_search` | `mode=content` / `index` | 搜正文（回字段/行区间/片段）或浏览主表 | `search` |
| `wb_write` | `create` / `update` / `section` / `move` / `move-batch` / `merge` / `variant` | 写正文、改字段、批量搬家、合并重复、记并行想法 | `write` |
| `wb_delete` | 软删 / 硬删 | 文件进 `草稿/.已删/`，库标 `deleted_at`，台账记 `delete` | `delete` |
| `wb_append` | 追加 | 单片 ≤2000 字的分片写入 | `append` |
| `wb_export` | `book` | 导出 html/json/markdown 到 `成品/<组>/` | `export` |
| `wb_mindmap` | 5 种格式 | 派生思维导图 | `mindmap` |
| `wb_graph` | `query` / `link` / `unlink` / `stats` / `export` / `rebuild-mentions` | 16 类上位关系与图谱导出 | `graph` |
| `wb_evolution` | `sid` / `history` / `revision` | 演变时间线（无时间戳即拒绝，不产假时间线） | `evolution` |
| `wb_validate` | `chapter` / `entry` | 确定性校验 + `workOrder` | `validate` |

## 二、缺口（按"写一本可交付设定集"的真实链路找）

链路：**勘察 → 写 → 改 → 删/恢复 → 溯源 → 校验 → 产物 → 卷（组）→ 诊断**

| # | 缺口 | 现在会怎样 | 影响 |
|---|---|---|---|
| G1 | **恢复软删** | `wb_delete` 说"可恢复"，但没有任何工具能恢复：要去 `草稿/.已删/` 手工搬文件 + 改库 | 用户误删一次就得人工救；"可恢复"是空话 |
| G2 | **组（卷）管理** | 面板能建组/删组，agent 不能；`wb_write` 只能写"当前组" | 一次会话要分多卷时，agent 无法自己开卷，只能请用户回面板点 |
| G3 | **来源清单不可读** | `来源清单.json` / `引用历史.json` 只有面板读；agent 不知道"有哪些来源、哪些是新的、被引用过几次" | agent 写「用户原文：」只能靠猜路径；重复引用/漏引用都发现不了 |
| G4 | **候选正文不能预检** | `wb_validate` 只能校验**已写进盘**的条目；想先验再写就得先污染工作区 | 写坏一条要先落盘再报错，多一次写+删 |

## 三、本次新增（全部实现）

### 1. `wb_restore` — 恢复软删（补 G1）

```jsonc
{ "sid": "e-xxx", "reason": "误删，恢复", "baseRev": 7 }
// 也接受 name + category（或 trashFile 指定回收站里的具体文件）
```

- 只在**当前组**里找；必须带 `reason`；
- 找回 `草稿/.已删/<组>/<时间戳>-<原文件名>`（同名多份取**最新**一份），搬回 `设定条目/` 原位；
- 库层 `deleted_at = NULL`、`current_rev + 1`；台账记 `action: "restore"`；
- 目标文件已存在 → `INVALID_CONTENT`（不覆盖别人的文件）；回收站里找不到 → `NOT_FOUND`（说清"可能被手工清理"）。

### 2. `wb_groups` — 卷（组）管理（补 G2）

```jsonc
{ "action": "list" }                                   // 只读：gid / 名字 / 条目数 / 是否归档
{ "action": "create", "name": "第二卷", "dir": "第二卷" }  // 建组：返回新 gid
{ "action": "rename", "gid": "01", "name": "北境卷" }
{ "action": "archive", "gid": "01", "reason": "这一卷不写了" }  // 归档（不删条目文件）
```

- 建组会一并建好该组的目录骨架（`设定条目/<dir>/`、`成品/<dir>/`）；
- `00`（默认组）不可归档；归档必须带 `reason`，台账记 `repair`；
- **绑定**（哪条会话写哪个组）仍然只由面板写（D-25：不猜工作区、不替用户切组）——工具只能建/改名/归档，不改变"当前写哪组"。

### 3. `wb_sources` — 来源与台账（补 G3）

```jsonc
{ "action": "list", "limit": 50 }        // 已确认来源：路径 / 角色 / 是否新增 / 引用次数 / 体量
{ "action": "check", "path": "大肥鱼仓库/投递/世界泡1.txt" }
```

- 数据来自 `来源清单.json`（确认时写的）+ `引用历史.json`（每次确认累加的引用次数）；
- `check` 回答"这个路径是不是已确认来源、属于哪一侧（用户 / AI）、被引用几次"；
- 只读，不解密任何外部内容。

### 4. `wb_validate` 支持 `text`（补 G4）

```jsonc
{ "scope": "entry", "name": "天使", "category": "species", "text": "# 天使\n简介：…" }
```

- 只做**结构校验**（首行、四段、子条目层级、定位符格式），不写盘、不动台账；
- 回 `candidate: { ok, errors, warnings }`；`ok=false` 时照样把 `errors` 一次给全。

## 四、明确「不做」的部分

| 不做的 | 理由 |
|---|---|
| 扫描 / 提交确认 / 生成任务书 / 智能导入 | 面板专属流水线：它们要**人**做判断（选哪些来源算数） |
| 面板设置 / 功能开关 | 设置是"面板怎么用"，已改为浏览器本地权威；agent 只需读任务书口径 |
| 版本迁移 | 破坏性、需人工确认，留在面板（`migrate` 动作） |
| 任意 fs 读写（除非开「放开限制」） | 会让条目文档不再是唯一真相源；放开限制只是**在任务书里**授权，工具面不新增后门 |
| 直接写 `成品/` | 产物必须由 `wb_export` 派生，避免"手写 HTML 绕过校验" |

## 五、语义与错误约定（新增部分沿用旧的）

- 一切写操作必须 `reason`（人话）；既有条目必须 `baseRev`（`REV_CONFLICT` 给 `currentRev`）；
- `NOT_FOUND` 回候选（`candidates`），`GROUP_FORBIDDEN` 回"你在哪个组、要去的组在哪"；
- 能力开关：`wb_restore` 走 `write`、`wb_groups` 走 `write`（`list` 例外，只要 `read` 能读库）、`wb_sources` 走 `read`；
- 每个工具回执带 `warnings[]`（组告警 / 部分范围 / 回收站清理提示）。

## 六、路线图（P2，暂不实现）

| 建议 | 用途 | 为什么先不做 |
|---|---|---|
| `wb_stats` | 一眼看"多少条目/多少字/哪些组有产物/下一步该做什么" | 与面板 `status` 重复度高，等 agent 主动需要再加 |
| `wb_diff{source, entry}` | 把条目与原始语料逐段对照 | 语义比对要模型判断，脚本只能给行号，价值存疑 |
| `wb_export{kind:"entry"}` | 单条导出 txt | 单条本来就在 `设定条目/` 里，导出等于复制 |
| `wb_relink` | 全量重算引用/图谱边 | 已有 `rebuild-mentions`；全量重链风险高，留面板 |

## 七、验收（本次已加守门）

- 恢复：删 → 恢复 → 文件回原位、`deleted_at` 清空、`rev+1`、台账有 `restore`；
- 组：建组后 `list` 能看到、目录骨架已建；`00` 不可归档；归档不删条目文件；
- 来源：`list` 的条目数与 `来源清单.json` 一致；`check` 对已知/未知路径分别给正/负结果；
- 预检：`validate{text}` 对坏结构回 `ok:false` 且不落盘（盘上文件数不变）。

---

## 八、工具矩阵 v2（2026-11-27 定版，四分类）

> 这一版把工具**系统性重排**成 18 个新名 + 5 个旧名别名，并按"读 / 写 / 维护 / 生成"四类归位；
> 面板不再另写实现，**直接调同一批 wb 工具**（`invokeTool` 单一出口）。

### 8.1 矩阵

| 类 | 工具 | 干什么 |
|---|---|---|
| **认知与探索（读）** | `wb_brief` | 按需注入：给 scene/names 回一段可直接贴进任务书的极简图谱（预算裁剪） |
| | `wb_list` | 查目录：按分类列条目（rev/字数/子条目数） |
| | `wb_search` | 模糊找：搜正文 / 浏览主表 |
| | `wb_read` | 精准切片：按行区间读一条（水印/rev/nextRange） |
| | `wb_brief` | **按需注入**：极简知识图谱（UID + 一句话简介 + 关系，带预算裁剪） |
| | `wb_lineage` | 看演变：修订历史 / 某一版全文 / 时间线 |
| | `wb_sources` | 来源台账：已确认来源 / 某路径在不在 |
| **创作（写 txt 内容）** | `wb_draft_write` | 写拆解草稿（`草稿/拆解/<组>/`，不污染设定条目） |
| | `wb_draft_read` | 列/读拆解草稿 |
| | `wb_write` | 写终稿：create / update / section / **append** / variant |
| **维护（库与文件结构）** | `wb_move` | 改名换分类 / 批量搬家 / 合并重复 |
| | `wb_delete` | 软删除（回收站） |
| | `wb_restore` | 数据复原：从回收站恢复 |
| | `wb_groups` | 卷（组）：列表 / 建卷 / 改名 / 归档 |
| | `wb_graph_link` | 连关系：建边 / 删边 / 重算提及 / 查邻居 / 统计 |
| **输出与体检（生成）** | `wb_export_book` | 出世界书（html/json/markdown） |
| | `wb_export_mindmap` | 出思维导图（5 种格式） |
| | `wb_export_graph` | 出知识图谱（export / query / stats） |
| | `wb_status` | 报状态：条目/组/产物/清单/能力/下一步 |
| | `wb_validate` | 查错：结构/引用/同名/空字段 + workOrder（带 text 只预检） |

### 8.2 归类硬标准（用户特别指出）

**`wb_write` 只写 txt 内容**；凡是对库/文件发起的连带操作（改名、换分类、批量搬、合并、连边、删除），
一律归 **维护**。所以 v1 里 `wb_write{action:move/move-batch/merge}` 被**拆出**成 `wb_move`：

| v1 写法 | v2 写法 | 备注 |
|---|---|---|
| `wb_write{action:"move"}` | `wb_move{action:"move"}` | 名字/分类变了 |
| `wb_write{action:"move-batch"}` | `wb_move{action:"move-batch"}` | 同上 |
| `wb_write{action:"merge"}` | `wb_move{action:"merge"}` | 同上 |
| `wb_write{action:"append"}` | 仍可用 | 旧名 `wb_append` 也保留 |

> 现在对 `wb_write` 传 `move`/`merge` 会回 `INVALID_CONTENT` 并在 hint 里指向 `wb_move` —— **不静默兼容**，
> 因为"写内容"和"动结构"混在一个工具里正是上一版的病根。

### 8.3 新旧对照（13 → 18 主名 + 5 别名）

| v1（13 个） | v2 | 变化 |
|---|---|---|
| `wb_read` | `wb_read` | 保留 |
| `wb_search` | `wb_search` | 保留 |
| — | `wb_list` | **新增**：目录视图（与 search 分工：它给结构，search 给内容） |
| — | `wb_sources` | 由 v1.1 的 sources 归位到"读" |
| `wb_evolution` | `wb_lineage` | 改名（保留旧名别名），并支持 action=history/revision |
| `wb_append` | `wb_write{action:"append"}` | 合并（旧名别名） |
| `wb_write` | `wb_write` | **收窄**：只写内容；move/merge 拆出 |
| — | `wb_move` | **新增/拆出**：move / move-batch / merge |
| `wb_delete` | `wb_delete` | 保留 |
| `wb_restore` | `wb_restore` | 保留 |
| `wb_groups` | `wb_groups` | 保留 |
| `wb_graph`（5 动作） | `wb_graph_link` + `wb_export_graph` | **拆分**：建边入库维护、视图归生成 |
| `wb_export` | `wb_export_book` | 改名（旧名别名） |
| `wb_mindmap` | `wb_export_mindmap` | 改名（旧名别名） |
| — | `wb_draft_write` / `wb_draft_read` | **新增**：草稿流转（工作流 B 的"细碎临时文件"） |
| — | `wb_status` | **新增**：全自动托管时 agent 自己判断"下一步" |
| `wb_validate` | `wb_validate` | 保留（text 预检） |

**注册总数 23**（18 主名 + 5 别名）。别名只为迁移期不断人，SKILL 已全面改用新名。

### 8.4 面板 = 工具（同一出口）

面板 `/api/worldbook` 的动作现在**直接调工具**（`src/tools/impl.mjs` 的 `invokeTool`），
映射在 `PANEL_TOOL`：`status→wb_status`、`read→wb_read`、`list→wb_search{index}`、`write→wb_write`、
`delete→wb_delete`、`move→wb_move`、`restore→wb_restore`、`groups→wb_groups`、`export→wb_export_book`、
`mindmap→wb_export_mindmap`、`graph→wb_export_graph`、`validate→wb_validate`、`revisions→wb_lineage`、
`sources→wb_sources`。

守门测试直接断言面板源码里出现 `invokeTool(context, PANEL_TOOL.…)`，并验证：

- 面板 `read` 与 `wb_read` 回**同一份正文与 rev**；
- 面板 `export` 与工具导出**落到同一路径**；
- 面板 `write` 与工具写**都强制 baseRev**（同一套纪律）。

### 8.5 为什么这样分（给后来者）

- **读**：agent 上手第一步永远是"看清有什么"；list/search/read 三种粒度 + 来源台账 + 演变，够了。
- **创作**：只有"写 txt"一件事；草稿独立，是因为拆解产物是**证据**不是设定，混进去会被对账当新条目。
- **维护**：动库的操作集中在一类，好处是"想改结构"时不会误用写工具、也不会漏台账。
- **生成**：产物必须由脚本派生；体检（validate）与状态（status）放这里，因为它回答的是"能不能交付"。



用户要求把工具分成四类；分类的**唯一来源**是 `src/tool-catalog.mjs`，
工具注册（元信息 `category`）、面板（`catalog` 动作）、本文档、SKILL.md、测试都从它派生。

| 类 | 承什么活 | 工具（× 动作） | 计数 |
|---|---|---|---|
| **写动作** | 往设定条目里写**内容** | `wb_write`（create / update / section / variant）、`wb_append` | 2 |
| **读动作** | 只读：精确读、搜索、来源台账 | `wb_read`、`wb_search`、`wb_sources` | 3 |
| **维护动作** | 库与 txt 的**结构 / 生命周期**：增删改查 + 复原 | `wb_write`（move / move-batch / merge）、`wb_delete`、`wb_restore`、`wb_groups` | 4 |
| **生成动作** | 由条目派生**产物**（含产出前的质量门） | `wb_export`、`wb_mindmap`、`wb_graph`、`wb_evolution`、`wb_validate` | 5 |

**判定标准（避免以后再争）**：改的是"内容" → 写；改的是"结构 / 生命周期" → 维护；产出文件 → 生成；只读 → 读。

`wb_write` 故意横跨"写"与"维护"两类：它一个工具承载两种语义，分类落在 **action** 上，
写清楚比硬塞进一个抽屉更接近事实（也避免为了分类去拆工具、破坏 agent 的既有习惯）。

### 面板复用（面板不另写一份实现）

面板的 `/api/worldbook` 动作与 `wb_*` 工具**同源**：都调 `src/core/*` 里同一个函数。
映射表在 `tool-catalog.mjs` 的 `PANEL_REUSE`，并通过面板 `catalog` 动作对外暴露：

| 面板动作 | 对应工具 | 同一入口 |
|---|---|---|
| `export` | `wb_export` | `exportWorldbook` |
| `validate` | `wb_validate` | `validateWorldbook` |
| `read` | `wb_read` | `readEntry` |
| `list` | `wb_search` | `searchEntries` |
| `write` | `wb_write` | `commitEntry / moveEntries / mergeEntries` |
| `delete` | `wb_delete` | `deleteEntry` |
| `groups` | `wb_groups` | `groupOptions / archiveGroupWithEntries` |
| `revisions` | `wb_evolution` | `revisionHistory / revisionDetail` |
| `features` | —（工具面没有对应物：能力开关是面板职责） | `readFeatures / writeFeatures` |

新增面板功能时的规矩：**先看这张表能不能直接复用工具**；不能复用时，新增的 core 函数必须两边同时可用，
不许出现"面板能删、工具不能删"这种两套实现。
