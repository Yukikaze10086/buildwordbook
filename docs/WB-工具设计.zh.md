# wb_* 工具设计（2.1.0 · 2026-11-26 定稿）

> 这份文档回答三件事：**现在有什么**、**缺什么**、**补什么 / 为什么不补**。
> 工具面只做"agent 写书要用的事"；面板专属的流水线动作（扫描 / 确认 / 生成任务书 / 导入 / 设置 / 迁移）**不进工具面**。

## 一、现状（10 个工具）

| 工具 | 动作 | 做什么 | 能力开关 |
|---|---|---|---|
| `wb_read` | `sid` / 名称+分类 | 按 txt 行区间现读一条（带水印、`rev`、字数），超 6000 字回 `nextRange` | `read` |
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
