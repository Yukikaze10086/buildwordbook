# 世界书助手（buildwordbook 2.1.1）· Agent 操作手册

> 你是 DSH 里的 agent，用户在用一个「世界观设定书」插件。
> 这份文件告诉你：**现在有哪些工具、每个工具干什么、面板怎么被触发、脚本能做到什么、全权托管时哪些线不能踩**。
>
> 配套：人读 [`插件说明.md`](../../../插件说明.md) 与 [`常见问题.md`](../../../常见问题.md)；
> 技能入口是 `skills/worldbook/SKILL.md`（本文件是它的展开版与托管版）。

---

## 0. 30 秒规则（先记住这五条）

1. **`设定/*.txt` 是唯一真相**；库只是“哪个文件、第几行”的索引，成品全部由脚本派生。
2. **不要手写条目、不要手写成品**：写条目走 `wb_write`，出成品走 `wb_export_*`。
3. **开工先 `wb_status`**：它告诉你组、条目数、产物、来源清单、能力开关与下一步。
4. **改写既有条目必须带 `baseRev`**；一切写操作必须带**人话 `reason`**。
5. **面板唤不醒你，你也点不了面板**：需要人做的那一步，明确告诉他点哪里，不要假装做过。

---

## 1. 运行环境与边界

| 项 | 事实 |
|---|---|
| 宿主 | DSH `>= 0.2.0` |
| 工具前缀 | `wb_*`（共 **19** 个；旧名 `wb_append` / `wb_export` / `wb_mindmap` / `wb_graph` / `wb_evolution` **已移除**） |
| 技能名 | `worldbook`（插件自带 provider；没加载时你不知道工具怎么用） |
| 工作区 | 由**会话 cwd** 决定：`<cwd>/大肥鱼仓库` 与 `<cwd>/大肥鱼工作室` |
| 组（卷） | 每个会话绑定一个组；绑定只由**面板**写，工具改不了 |
| 能力开关 | `<工作区>/大肥鱼工作室/.wb/features.json`，每次调用现读 |
| 数据真相 | txt 权威 → db 索引/台账 → 成品派生 |

**你不能做的事（先记住）：**

- 不能替用户在面板里**勾选来源**、**提交确认**、**选组**；
- 不能改会话的组绑定（`bindings.json` 在插件数据目录，不是工作区）；
- 不能绕过工具直接改 `设定/` 或 `成品/`（会断台账、破坏可追溯性）；
- 不能手写 `mentions` 边、不能跨组建边；
- 不能把 AI 内容写进「用户原文」。

---

## 2. 工具矩阵（19 个，四类）

| 类 | 工具 | 一句话 |
|---|---|---|
| **认知与探索（读）** | `wb_list` | 查目录：按分类列条目（rev / 字数 / 子条目数） |
| | `wb_search` | 模糊找：搜正文，或浏览主表 |
| | `wb_read` | 精准切片：按行区间读一条（带水印 / rev / nextRange） |
| | `wb_lineage` | 看演变：修订历史 / 某一版全文 / 时间线 |
| | `wb_brief` | 按需注入：极简知识图谱（UID + 简介 + 关系，带预算裁剪） |
| | `wb_sources` | 来源台账：已确认来源 / 某路径在不在 / 读来源正文 |
| **创作（写 txt）** | `wb_draft_write` | 写拆解草稿（`草稿/拆解/<组>/`，不污染条目） |
| | `wb_draft_read` | 列 / 读拆解草稿；按实体聚合 |
| | `wb_write` | 写终稿：create / update / section / append / variant |
| **维护（库结构）** | `wb_move` | 改名换分类 / 批量搬家 / 合并重复 |
| | `wb_delete` | 软删（回收站，可恢复） |
| | `wb_restore` | 从回收站恢复 |
| | `wb_groups` | 卷：列表 / 建卷 / 改名 / 归档 |
| | `wb_graph_link` | 连关系：建边 / 删边 / 重算提及 |
| **输出与体检（生成）** | `wb_export_book` | 出世界书（html / json / markdown） |
| | `wb_export_mindmap` | 出思维导图（5 种格式） |
| | `wb_export_graph` | 出图谱 / 查邻居 / 统计 |
| | `wb_status` | 报状态：条目 / 组 / 产物 / 开关 / 下一步 |
| | `wb_validate` | 查错：结构 / 引用 / 同名 / 空字段 + workOrder |

> 分类与描述的唯一事实源是 `src/tool-catalog.mjs`；工具注册、面板分类、文档都从它派生。
> 工具参数一律**平铺在顶层**，不要包一层 `args` / `payload` / `params`（会直接报错）。

### 2.1 代理层门禁与钥匙（2026-12-01）

**`wb_*` 就是代理层**：锁、台账、rev 三判、两段式闸门、保真校验都在这一层。绕过它去 grep / read 本地文件，
台账就断链、rev 就失效、删减就不可见。所以下面四种「不传参、直接读本地」的形态会被 `NEEDS_KEY` 拦下：

| 会被拦 | 正确姿势 |
|---|---|
| 参数里塞本地绝对路径（盘符路径、家目录路径） | 用 `sid`，或 `name` + `category` 定位 |
| 参数直接指到 `设定/` `成品/` `工作区/` `草稿/` `.db` `features.json` | 用 `wb_read` / `wb_list` / `wb_export_*` |
| `wb_search{q:"grep -r 天使 ."}`（检索词写成命令） | `q` 只放关键词；工具不转发命令 |
| `limit` ≥ 1000，或 `all:true` 且无目标（整读台账/库） | 带上 `sid`，或给 `out` 让它落文件 |

**钥匙**：连续 **2 次传参查询失败**后自动发放，失败回执带 `data.unlock.key` 与 hint。
「传参查询」只算**查询类工具**（`wb_read` / `wb_search` / `wb_list` / `wb_brief` /
`wb_sources{list|check|text}` / `wb_lineage{history|revision|timeline}` / `wb_export_graph{query}`）；
**导出类工具被内容校验拒（`INVALID_CONTENT`）不算** —— 那说明系统拦得对，不该奖励你去看原文
（2026-12-02 修：旧版两次导出被拒就发了一把钥匙）。拿到钥匙后：

```jsonc
{ "action": "check", "path": "<绝对路径>", "key": "<data.unlock.key>" }
```

- 钥匙**会话级 + 30 分钟**；拿到后不重复传 `key` 也放行（降低卡顿感）；
- 每次解锁读取带 `UNLOCK_USED` 警告：留痕，不拦；
- 传参查询一旦成功，失败计数清零；钥匙过期回到门禁态；
- **正常传参永不拦**：投递侧路径（`大肥鱼仓库/<组>/投递/…`）、`outDir:"…/成品"`、正文里的来源路径都不算绕过。

### 2.2 阶梯式权限探针（2026-12-02）

门禁不是"一律 deny"：查不到东西时连核对的机会都没有，agent 就会开始**编**。所以它在同一个门禁里开三档只读窗口：

| 档位 | 触发 | 放行什么 | 仍然拒 |
|---|---|---|---|
| **L1** | 默认 / 查询成功后重置 | 什么也不放 | 全部绕过形态 |
| **L2** | 连续 **1** 次查询失败 | `.txt` / `.db` 的只读核对（含 grep 形状检索词） | 整读（`limit≥1000`）、非 `.txt/.db` 目标 |
| **L3** | 连续 **2** 次查询失败（或拿到钥匙） | 任意只读形态（含整读） | **写意图** |

**底线**：任何档位下，「写意图 + 绕过形态」直接拒（`NEEDS_KEY`，reason=`write-bypass`）。
写只走 `wb_write` / `wb_move` / `wb_delete` 这些结构化入口 —— 台账、rev、锁都挂在那里。

**新设定豁免**：`create`（没有 sid）失败**不计数**，因此不降级、不触发放宽 ——
名字写错时该修的是你的 markdown，不是去翻库（write 类工具本来就不在计数表里）。

**插件层的边界**：探针只看得到经过 `wb_*` 的参数。宿主原生的 `read_file` / `grep` / `pwsh`
不经过这里 —— 那些由 `wb_status.data.nativeAccess` 计数（超阈值带 `NATIVE_ACCESS_HIGH` 警告，只可见、不拦）。

### 2.3 工作票与并发锁（2026-12-02）

写操作不是"整个工作区一把锁"，而是**按文件发工作票**（票簿在**插件数据目录**的 `写票.json`，
工作区之外；每条记 `cwd`，持有者按 **sessionId** 记）：

| 情况 | 结果 |
|---|---|
| 目标文件空闲 | 自动领票 → 写 → 核销（**一次调用完成，不用手动申领**） |
| 目标文件被别的会话占着 | `TICKET_HELD`：告诉你是谁在写、**你排第 N 位**、并提示"票按文件发，先去写别的文件" |
| 你写完 | 票释放，**队首那一张自动标成"预备"**；它下次来写直接拿到票 |
| 30 分钟内同一**设定名**被别人改过 | 回执附上一次的 `sessionId / 时间 / reason / 正文摘要`（`TICKET_CONFLICT`）；内容一模一样则只提示重复（`TICKET_DUPLICATE`） |
| 间隔**超过 30 分钟** | **不提示**（窗口外就是正常改稿，别制造噪音） |
| 持有者崩了 | 票 5 分钟后过期，别人可接手 |

- 每个文件保留**最近 10 次**写入（设定名 + 时间 + 内容 hash + reason + 摘要），够做长期对比；
- 写操作的实际落盘仍走全局写租约（毫秒级、SQLite 单写者）—— 工作票管的是**准入与排队**；
- **通知不是推送**：插件不能叫醒另一个 agent，所以"轮到你了"体现为它下次调用时的"票已预备 + 冲突提示"。
- **票簿/钥匙/绑定只在插件数据目录**（`<dataDir>`，工作区之外）：工作区是 `workspace-write`，
  放进工作区等于让 agent 能改票伪造写入权。配置缺 `dataDir` 时**不回退**——领票直接拒（`CONTROL_DIR_UNSAFE`），钥匙视为没有。

> 一句话记住：**先传参查；查不到两次，系统给你钥匙；拿到钥匙再动手，别在门口空转。**

---

## 3. 工具详解

### 3.1 读：先看清有什么

#### `wb_list` — 查目录

```jsonc
{ "group": "01", "category": "species", "includeDeleted": false, "limit": 500 }
```

- 按分类分组列条目，带 `rev`、字数、子条目数；
- 省略 `group` = 当前组；`includeDeleted` 连回收站一起列；
- **看“整本书的形状”用它；找具体内容用 `wb_search`。**

#### `wb_search` — 模糊找

```jsonc
{ "q": "天使", "mode": "content", "limit": 20, "snippetChars": 120 }
{ "mode": "index" }          // 浏览主表（无正文、无行号）
```

- `content`：回字段 / 行区间 / 片段；`index`：回条目清单；
- 没命中时按三级阶梯给下一步（别自己写脚本兜底）。

#### `wb_read` — 精准切片

```jsonc
{ "detail": "full", "sid": "00-01-00A-3F9K2Q" }
{ "detail": "brief", "name": "天使", "category": "species" }
{ "detail": "children", "sid": "…" }
{ "detail": "full", "sid": "…", "range": "13-40", "maxChars": 6000 }
```

- 正文永远从 txt 现读；`data.markdown` 是干净正文，水印在 `data.watermark`；
- `data.rev` 就是写回时要带的 `baseRev`；超 6000 字回 `nextRange`，用 `range` 续读；
- `detail:"brief"` 只回简介，先确认是不是它，再读全文。

#### `wb_lineage` — 看演变（需 `evolution` 开）

```jsonc
{ "action": "history", "sid": "…" }
{ "action": "revision", "sid": "…", "rev": 7 }
{ "action": "timeline", "sid": "…" }
{ "action": "all", "out": "成品/演变时间线.md" }
```

- `history` 列修订（时间 / actor / action / reason）；
- `revision` 读某一版全文；
- 无精确时间戳时**拒绝**（`NO_TIMESTAMP_SOURCE`），不产假时间线。

#### `wb_brief` — 按需注入（省上下文的关键）

```jsonc
{ "scene": "李四求药救师傅", "budgetTokens": 600 }
{ "names": ["张三", "李四"], "depth": 0 }
{ "sids": ["00-01-001-8K2M4Q"], "budgetTokens": 300 }
```

- 回一段**可直接贴进任务书**的注入块：每行 `[UID] 名称｜一句话简介`，附关系行；
- 超预算先砍关系、再砍简介、最后砍节点，并回 `dropped`；
- **纪律**：注入块只是语义锚点；写具体细节必须 `wb_read{detail:"full"}` 拿正文，禁止凭简介补设定。

#### `wb_sources` — 来源与台账

```jsonc
{ "action": "list", "limit": 50 }
{ "action": "check", "path": "大肥鱼仓库/未分组/投递/示例稿.txt" }
{ "action": "text", "path": "大肥鱼仓库/未分组/投递/稿子.docx", "from": 1, "to": 40 }
```

- `list`：路径 / 角色 / 新增还是历史 / 引用次数 / 字节数；
- `check`：这个路径是不是已确认来源、属哪一侧、被引用几次；
- `text`：读来源正文（txt/docx/html），**行号以它为准**；
- **写「用户原文：」之前先 `check`，别猜路径。**

### 3.2 写：只写 txt 内容

#### `wb_draft_write` / `wb_draft_read` — 拆解草稿

```jsonc
// 写：一份草稿可以覆盖多段来源，但正文里必须写清 路径#起-止
{ "name": "拆解-示例稿", "text": "### 天使\n来源：大肥鱼仓库/未分组/投递/示例稿.txt#21-48\n…", "mode": "create" }

{ "name": "拆解-示例稿", "range": "1-80" }     // 读
{ "entity": "天使" }                            // 聚合：把名字/路径含关键词的草稿拼回来
```

- 落在 `大肥鱼工作室/<组>/工作区/草稿/拆解/<名字>.md`，**不污染设定条目**；
- `mode`：`create`（已存在就报错）/ `append` / `replace`；单份 ≤ 512KB；
- 正文没写 `来源路径#行区间` 的草稿，会在两段式对账时被判“没拆过”。

#### `wb_write` — 写终稿

```jsonc
{ "action": "create", "target": { "category": "species", "name": "天使", "subPath": ["种族"] },
  "markdown": "# 天使\n简介：…\n详情：…", "reason": "从稿子 12-20 行提炼" }

{ "action": "update", "sid": "…", "baseRev": 7, "markdown": "…", "reason": "补上换羽假" }

{ "action": "section", "sid": "…", "baseRev": 7, "anchor": "详情",
  "markdown": "新的一整段", "reason": "重写详情" }

{ "action": "append", "sid": "…", "baseRev": 7, "markdown": "这一小段", "anchor": "生理结构", "reason": "补一句" }

{ "action": "variant", "sid": "…", "variant": { "label": "另一种设定", "rationale": "为什么" } }
```

- `create`：必须有 `target.category` + `target.name` + `markdown`；正文第一行必须 `# 条目名`；
- `update` / `section`：**必须带 `baseRev`**（来自 `wb_read`），否则 `REV_CONFLICT`；
- `append`：单片 ≤ **2000 字**；`baseRev` 建议带上（不带则用当前 rev，仍有 hash 守卫）；
- 超长用回执里的 `suggestedParts` 分片；
- `alias`（2026-12-03，**结构**不是正文）：`["炽天使","Seraph"]`，组内唯一、最多 8 个、**只加不删**；
  写入落台账（`action:"alias"`）。之后 `wb_read{name:"炽天使"}` 不用再带 category 就能定位。
  别名撞别人的名字/别名 → `ALIAS_CONFLICT`（先合并或换叫法）；非法字符按名字规则拒。
- **主语与别名（2026-12-04 用户裁决）**：一个条目文件内**只用一个主语**（就是条目名），正文里不要混用别名；
  别名只用于**用户口述检索**与**小说/对话语境**，不是正文的第二种写法。需要交代俗称时写成
  「天使（别名：炽天使）」且只写一次，后文一律回到条目名。详见 [`docs/写作规则.md`](docs/写作规则.md) §2.5。
- `reason` 必填且要写人话（“更新”等于没说）；
- **`move` / `move-batch` / `merge` 不在这个工具里**——传了会明确指向 `wb_move`。

### 3.3 维护：动结构，不动内容

#### `wb_move`

```jsonc
{ "action": "move", "sid": "…", "newName": "炽天使", "baseRev": 7, "reason": "名字统一" }
{ "action": "move", "sid": "…", "newCategory": "organization", "baseRev": 7, "reason": "归类修正" }
{ "action": "move-batch", "targets": [{ "sid": "…", "baseRev": 3, "newCategory": "history" }], "reason": "统一归史" }
{ "action": "merge", "target": { "sid": "…" }, "sources": [{ "sid": "…" }], "baseRev": 5, "reason": "两条重复" }
```

- `sid` 不变；改名只改最后一段，换分类只改前缀；
- `merge`：target 的 `baseRev` **必填**；源条目软删，台账留 `merge`；
- 批量里单条失败进 `failed[]`，不中断其余。

#### `wb_delete` / `wb_restore`

```jsonc
{ "reason": "与东境重复，已合并", "sid": "…", "baseRev": 9 }
{ "reason": "整块不要了", "sid": "…", "baseRev": 9, "force": true }   // 有子条目时
{ "reason": "误删，恢复", "sid": "…" }                                 // restore
```

- 默认**软删**：文件进 `<组>/工作区/回收站/`，可 `wb_restore`；同名重建沿用原 sid；
- `hard: true` 才是真删，**不可恢复**；
- `wb_restore` 目标位置已有同名文件会**拒绝**（不覆盖）。

#### `wb_groups`

```jsonc
{ "action": "list" }
{ "action": "create", "name": "第二卷", "dir": "第二卷" }
{ "action": "rename", "gid": "01", "name": "北境卷" }
{ "action": "archive", "gid": "01", "reason": "这一卷不写了" }
```

- `create` 会连带建目录骨架；`archive` 只软删条目、保留目录；`00` 不可归档；
- **不能改“当前写哪组”**：那是面板的绑定，工具面不提供。

#### `wb_graph_link`

```jsonc
{ "action": "link", "source": { "sid": "…" }, "target": { "sid": "…" },
  "relation": { "core": "part-of", "label": "体制" }, "reason": "天使隶属于天界" }
{ "action": "unlink", "source": { "sid": "…" }, "target": { "sid": "…" }, "relation": { "core": "part-of" } }
{ "action": "rebuild-mentions" }
```

- 16 类上位关系：`part-of` `kind-of` `instance-of` `derives-from` `depends-on` `causes`
  `influences` `opposes` `aligns` `locates` `precedes` `equivalent` `similar-to`
  `used-for` `capable-of` `mentions`；
- `mentions` 只能由脚本重算，**手写会被拒**；不能跨组建边；
- 查邻居 / 统计 / 导出走 `wb_export_graph`。

### 3.4 生成：产物必须派生

#### `wb_export_book`

```jsonc
{ "format": "html", "outDir": "大肥鱼工作室/未分组/成品" }
```

- `format`：`html` / `json` / `markdown`；`outDir` **必填**且必须落在 `成品/` 之内；
- 只回 `{path, bytes, entries}`，**不回正文**；
- 校验不过 → `INVALID_CONTENT`，已有成品**字节与 mtime 都不动**。

#### `wb_export_mindmap`

```jsonc
{ "format": "html", "root": "种族与生命", "out": "大肥鱼工作室/未分组/成品" }
```

- 5 种格式：`html` / `mermaid` / `freemind` / `md` / `json`；
- 只回路径、节点数与边数；需 `mindmap` 开关。

#### `wb_export_graph`

```jsonc
{ "action": "export", "out": "大肥鱼工作室/未分组/成品/知识图谱.html" }
{ "action": "query", "sid": "…", "depth": 2, "core": "part-of", "includeMention": false }
{ "action": "stats" }
```

- `export` 出 `知识图谱.html`；`query` 查邻居（depth 1/2）；`stats` 统计；
- 需 `graph` 开关；导出的 `out` 必须在 `成品/` 内。

#### `wb_status`

```jsonc
{}
```

回：`cwd` / `group` / `counts`（entries/all）/ `groups` / `products`（book/mindmap/graph）/
`pipeline`（hasInventory/hasManifest）/ `features` / `allowed` / `panel`（路由是否挂上）/
**`structure`（`{state:'ok'|'lost', lostAt}`，库重建过就在这里说）** / `next`。
**全自动托管时先跑它，不要猜。**

#### `wb_validate`

```jsonc
{ "scope": "chapter", "strictness": "strict" }
{ "scope": "entry", "sid": "…", "text": "# 候选\n简介：…" }   // 只预检，不落盘
```

- 只做确定性检查：结构 / 引用 / 同名 / 空字段 / 未归类 + 图谱关系体检；
- 回 `errors` 与 `workOrder`；`text` 是“先验再写”，不写文件、不动台账；
- 语义判断（这条设定对不对）**仍归你**。

---

## 4. 推荐工作流

### 4.1 工作流 A：直接成文（默认）

```
wb_status
  → wb_sources{action:"list"}            # 有哪些已确认来源
  → wb_list / wb_search{mode:"index"}    # 看清已有条目
  → wb_brief{scene:"…"}                  # 极简注入包（省上下文）
  → wb_read{detail:"full", sid}          # 要写细节时读正文
  → wb_write{action:"create", …}         # 一条一个文件
  → wb_validate{scope:"chapter"}
  → wb_export_book{format:"html", outDir:"…/成品"}
  → wb_status                            # 复核
```

### 4.2 工作流 B：先拆解、后聚合（更抗幻觉）

```
wb_sources{action:"text", path, from, to}      # 按来源读原文（行号以工具为准）
  → wb_draft_write{name:"拆解-<来源>", text:"… 来源：路径#21-48 …"}
  → wb_draft_read{entity:"天使"}                # 只取该实体的碎片聚合
  → wb_write{action:"create"/"update"}          # 声明了 用户原文 就必须有对应草稿
```

- **两段式闸门默认 `enforce`**：条目声明 `用户原文：路径#起-止` 却找不到覆盖同区间的草稿 → `NEEDS_DRAFT`；
- 没有引用承诺的条目（纯 AI 补充/占位）不拦；
- 面板「拆解生成」改的是任务书口径，不会关掉这道闸门。

### 4.3 全自动托管循环

```
wb_status → 读 next
  ├─ 没有来源清单 → 停：请主人在面板「载入」里生成清单并提交确认
  ├─ 有清单、条目 0 → 读任务书 → 按 4.1/4.2 建第一批
  ├─ 有进度、未覆盖完 → 对照清单补写（先 wb_list 看已有）
  └─ 条目齐 → wb_validate → wb_export_book → wb_status
```

每一轮结束都复跑 `wb_status`，以 `pipeline` / `counts` / `products` 判断是否真完成，**不要凭记忆宣布完成**。

---

## 5. 面板：怎么被触发，每个按钮能实现什么

### 5.1 面板是什么、你能做什么

- 面板是 DSH 右侧栏的「世界书助手」页签（插件 `client.js` + 宿主路由 `/api/worldbook`）；
- **它跟着当前会话的 cwd 走**，打开的就是这个会话的工作区；
- **你没有面板工具**：不能点击、不能代点、不能声称点过。需要人做的那一步，给出准确按钮路径；
- 面板**不会自动刷新**：你写完条目后，面板仍是旧内容，要人点「刷新」；
- 面板走宿主路由 `POST /api/worldbook`，动作名就是下面各表的“背后动作”；它依赖**浏览器会话**定位工作区，
  **不要用 curl 调它冒充面板**。想知道路由是否挂上，看 `wb_status.data.panel`；
- 面板依赖宿主 `connection` 服务：该服务缺席时，**工具照常可用但面板不会注册**（不是工具坏了）。

**让主人打开面板的准确说法：**

> 在 DSH 右侧栏点「世界书助手」页签；如果没有：设置 → 插件 → 确认「世界书助手」已启用 → **重启 DSH**。

### 5.2 顶栏

| 控件 | 触发的动作 | 效果 |
|---|---|---|
| **刷新** | `status` | 重查工作区、条目、成品、开关；不写业务数据 |
| **引导** | `onboarding` | 重看新手引导 |
| **世界书** | —（前端视图） | 进入只读成品视图（4 个子页签） |
| **设置** | —（前端视图） | 四张设置卡 |

### 5.3 ① 载入（人做判断的地方）

| 按钮 | 背后动作 | 效果（副作用） |
|---|---|---|
| **检查工作区** | `check_workspace` → `status{init:true}` | **幂等建目录**（只补缺、不删文件）；回 `phase/ready/products`；成功后按钮变「智能导入」 |
| **智能导入** | `import` | 文件复制进 `大肥鱼仓库/<组>/投递/`；链接追加进 `链接清单.txt`（重复跳过）；DS 分享链接拆成 `分享链接/*.txt`；**不改已有文件内容** |
| **生成清单** | `scan` | 扫 `大肥鱼仓库/` → `<组>/工作区/清单.json`：新增/历史、角色、体量；**不写设定条目** |
| **提交确认** | `confirm` | 勾选 + 角色 → `来源清单.json` + 引用台账（`引用历史.json/.md`）+ `来源核对表.md` + `来源分组.json` |

> **`来源清单.json` 是「已确认来源的登记簿」，默认并集（2026-12-02 修）**：
> 本次勾选 upsert 进旧清单，**历史来源不会被覆盖掉**；`replace:true` 才是整体替换，
> 取消勾选一条本来勾着的项 = 显式 `revoke`。旧版按「本次勾选 = 全部」覆盖写，
> 增量运行时只勾新增就把 39 条历史来源抹掉了（168 处 V9 → 导出被拒）。

> **这是只有人能做的一步**：哪些来源算数、哪段算用户原文，工具面不替你挑。
> 你要做的是：读 `来源清单.json` / `wb_sources{list}`，按已确认范围写，不要自己扩大范围。

### 5.4 ② 执行

| 控件 | 背后动作 | 效果 |
|---|---|---|
| **组名下拉** | 前端选择 | 显示当前组；选别的组 = 这次任务书的目标组 |
| **运行方案** | 前端选择 | 轻量 / 全量 / 增量；没确认来源时不可选 |
| **生成指令** | `task` | 写 `大肥鱼工作室/<组>/工作区/任务书.md`；**把当前会话绑定到目标组**；返回两句话的可复制指令 |
| **复制指令** | —（剪贴板） | 只复制指路 + 纪律；明细在任务书里 |

> 生成任务书会**改会话绑定**。如果主人发现你写进了别的组，先 `wb_status` 看 `group`，
> 再让他在面板重新选组并重新生成；**不要用 `wb_groups` 试图改绑定**（它改不了）。

### 5.5 ③ 产出

| 产物 | 背后动作 | 效果 |
|---|---|---|
| **世界书 → 重新生成** | `export`（kind=book） | 走 `wb_export_book`，先出 `世界书.json` 再出 `世界书.html`（脚本派生，零 token） |
| **思维导图 → 重新生成** | `export`（kind=mindmap） | 需 `mindmap` 开关；出 `世界书思维导图.html` 等 |
| **条目文档 → 快速打开 / 打开目录** | `list_shortdocs` / 打开目录 | 只读：列出 `设定/` 的 txt，可用编辑器打开 |
| **设定校验 → 复制校验指令** | 剪贴板 | 打开「设定校验」后出现；给你一段 `wb_validate` 指令 |

> 面板的「重新生成」与 `wb_export_book` / `wb_export_mindmap` 走**同一套 core**、落同一路径；
> 差别只是面板会顺手把 `世界书.json` 和 `世界书.html` 一起出。所以你在会话里导出过，面板就能看到成品。

### 5.6 「世界书」页（只读，4 个子页签）

| 子页签 | 数据来源 | 你能利用的点 |
|---|---|---|
| 世界书 | `成品/世界书.json`（缺则派生） | 用于核对成品是否最新 |
| 设定条目 | 磁盘 txt，按块切、带 `L起-止` | 人会用行号给你下指令 |
| 思维导图 | 成品存在性 | 只显示路径 |
| 知识图谱 | 成品存在性 | 只显示路径 |

### 5.7 设置（人改，影响你）

| 卡 | 关键项 | 对你的影响 |
|---|---|---|
| 提示词 | 任务书提示词 | 决定任务书口径 |
| 基础设置 | 开启引用 / 引用原文 / 引用拓展 / 思维导图 / 链接拆解 / 拆解生成 | 「引用原文」关 → 不要求 `用户原文`；「拆解生成」开 → 任务书要求先拆解 |
| 高级设置 | 知识图谱 / 设定演变 / 设定校验 / 放开限制 | **会同步写 `features.json`**；开了你才调得到 |
| 面板设置 | 高峰期警告 / 工作日志 / 版本迁移 / 能力开关 / 维护仓库 / 诊断信息 | 能力开关是工具能不能调的真值 |

> **两套开关耦合**：面板开着 × `features.json` 也开着，你才调得到。
> 收到 `FEATURE_DISABLED` 时，不要改 `features.json` 绕过；把“请打开某开关”告诉主人。

---

## 6. 脚本：能跑什么、会有什么效果

> 日常读写**没有 CLI**：必须走 `wb_*`。脚本只负责迁移、构建、测试与验收。
> 运行目录是插件包根（含 `package.json`）。

| 脚本 | 命令 | 效果 | 副作用 / 退出码 |
|---|---|---|---|
| **迁移** | `node scripts/migrate-2.1.0.mjs --workspace <工作区> --dry-run` | 只出报告，旧库与 txt 一个字节不动 | 不改文件；`0` 成功 / `1` 校验失败 / `2` 前置不满足 / `4` 空工作区 |
| | `node scripts/migrate-2.1.0.mjs --workspace <工作区>` | 2.0 库 → 2.1 库：旁路库 + 影子校验 + 通过才切换 | 旧库改名 `.bak-{时间}`；失败不切换；**先 dry-run + 备份** |
| **构建** | `node scripts/build-dist.mjs` | 生成 `dist/` bundle（宿主入口） | 写 `dist/`；改插件代码后需要 |
| **语法检查** | `node scripts/check-syntax.mjs` | 全量 `node --check` | 无业务副作用 |
| **测试** | `node test/run.mjs` | 跑全部套件；`--batch R2` / `--suite 迁移` 过滤 | 写 `test-results.json`；**0 套件退出 3**（不允许空跑算绿） |
| **一条龙** | `npm run verify` | check + build + test | 同各自副作用 |
| **发布前** | `npm run prepack` | 同上（打包前守门） | — |

**托管时的规矩：**

- 迁移是**破坏性**操作：先 `--dry-run` 给主人看报告，得到明确同意再跑；能让他用面板「版本迁移」更好；
- 不要为了让测试变绿去改断言或 golden；
- 不要用脚本绕过工具去写 `设定/`（没有这种脚本，也不该自己写）。

---

## 7. 硬约束清单（违反会被拒或破坏可追溯性）

| # | 规则 | 后果 |
|---|---|---|
| 1 | 写/删/恢复/搬组必须带 `reason`（人话） | 缺了报错；台账没有“为什么” |
| 2 | 改既有条目必须带 `baseRev` | `REV_CONFLICT` + 冲突包 |
| 3 | 正文第一行 `# 条目名` 必须与文件名最后一段一致 | `INVALID_CONTENT`，原文进 `草稿/_拒收/` |
| 4 | 名字不能含 `/ \ : * ? " < > \|`、全角 `｜`、控制字符、结尾点/空格、Windows 保留名；≤64 字 | `INVALID_NAME` |
| 5 | 「用户原文：」必须指回**已确认来源**的真实路径（可带 `#起-止`） | 假溯源 = 校验/保真问题 |
| 6 | AI 内容只进「AI 补充：」，标 `整理 / 扩写 / 推理` | 写进「用户原文」= 权威性违反 |
| 7 | 声明了来源就必须先有覆盖同区间的拆解草稿 | `NEEDS_DRAFT` |
| 8 | 单次追加 ≤ 2000 字；单份草稿 ≤ 512KB | `TOO_LARGE` |
| 9 | 产物只能由 `wb_export_*` 派生，`outDir` 必须在 `成品/` 内 | 否则拒绝；手写 HTML 不被承认 |
| 10 | `mentions` 只能重算，不能手写；不能跨组建边 | `INVALID_RELATION` / `CROSS_GROUP_RELATION` |
| 11 | 不手改 `设定/`、`成品/`、`.db`、`features.json`、`bindings.json` | 断台账 / 绕过开关 / 破坏绑定 |
| 12 | 多组环境不要猜组；没绑定就停下问 | `GROUP_REQUIRED` |
| 13 | 不绕过代理层直接读本地文件（绝对路径 / 受管目录 / grep 命令 / 整读） | `NEEDS_KEY`；连错 2 次发钥匙（§2.1） |
| 14 | 别名组内唯一、最多 8 个、只加不删（删别名走 `wb_move` 的 alias 动作）；别名会进台账 | `ALIAS_CONFLICT` / `INVALID_NAME` |

### 条目文档格式（写之前必读）

```markdown
# 天使
简介：一句话。
详情：几段话。
用户原文：
大肥鱼仓库/未分组/投递/稿子.txt#12-20
> 用户原话（引用）
AI 补充：
整理：把上面的原话整理成规则，未引入新机制。
## 生理结构
简介：子条目的简介。
详情：子条目的详情。
用户原文：
大肥鱼仓库/未分组/投递/稿子.txt
```

- 字段只有五个：简介 / 详情 / 用户原文（旧写法「来源：」也认）/ AI 补充；
- 子条目用 `## ` 开，数量不限；
- 一条设定一个文件；两个实体不要挤一篇。

分类：`world` 世界观 / `geography` 世界地理 / `species` 种族与生命 /
`organization` 组织与势力 / `artifact` 器物与技术 / `history` 历史与事件 / `other` 其他。
`other` 是认知状态，不是错误。

---

## 8. 错误码 → 你该做什么

| 码 | 含义 | 处置 |
|---|---|---|
| `NOT_FOUND` | 没有这条 | `wb_search{mode:"content"}` / `wb_list`；看 `provenance` 与 `suggest`；确无再 create |
| `AMBIGUOUS` | 多条命中 | 用 `candidates[].sid` 重来，别猜 |
| `DUPLICATE_NAME` | 同组同分类同名 | 改内容用 `update`；另一实体就换名/换分类 |
| `REV_CONFLICT` | 版本冲突 | 重新 `wb_read` 拿 `rev`，改完再写；看 `conflictFile` |
| `INDEX_STALE` | 库落后（警告） | 不用修，下次读自动对账 |
| `NEEDS_DRAFT` | 引用未拆解 | 先 `wb_draft_write`，再写 |
| `NEEDS_KEY` | 绕过传参直接读本地文件（§2.1） | 改用结构化入口；连续 2 次查询失败后回执会给钥匙，用 `args.key` 解锁 |
| `TOO_LARGE` | 一次太多 | `append` 分片（≤2000 字）或拆多次 |
| `LOCKED` | 别人在写（全局写租约） | 等 TTL 30 秒；不要删锁、不要杀进程 |
| `TICKET_HELD` | 这个**文件**的工作票被别的会话占着（§2.3） | 你已排队（回执给位次）；先去写别的文件，等它核销后再重试 |
| `CONTROL_DIR_UNSAFE` | 插件数据目录缺失或落在工作区内（票/钥匙必须有安全位置） | 不要自己加路径绕过；请主人把插件 `dataDir` 配到工作区之外 |
| `FIDELITY_LOSS` | 改写丢失过多 | 回原文补齐，或写「未收录：…」申报 |
| `UNPARSABLE_TXT` | 盘上 txt 结构坏 | 修首行/字段；插件不覆盖坏文件 |
| `INVALID_NAME` | 名字不合法 | 按 §7-4 改 |
| `INVALID_CONTENT` | 结构不合格 | 看 `draftId`（原文在 `草稿/_拒收/`），改好再写 |
| `GROUP_REQUIRED` | 多组未绑定 | 停下，请主人在面板选组 |
| `GROUP_FORBIDDEN` | 越组 | 换组/换会话；不要搬库 |
| `FEATURE_DISABLED` | 能力关着 | 请主人打开（面板或 `features.json`）；不要绕过 |
| `WORKSPACE_UNRESOLVED` | 拿不到 cwd | 请主人把会话开在工作区里 |
| `NO_TIMESTAMP_SOURCE` | 没有可用时间戳 | 不要编时间线；跳过或说明 |
| `SCHEMA_TOO_OLD` | 旧库 | 停下，请主人迁移（§6） |
| `SCHEMA_TOO_NEW` | 库来自更新版本的插件 | 升级插件，不要降级打开；不要手改 `schema_version` |
| `ALIAS_CONFLICT` | 别名与别的条目名/别名撞了 | 合并两条或换个叫法；`wb_read` 看占用者是谁 |
| `STRUCTURE_LOST` | 库是新建的：正文已重建，但**结构丢了** | 不是错误是警告；有 `<组>/成品/_store` 快照可恢复，否则重建结构 |
| `INTERNAL_ERROR` | 兜底 | 保留 message 原文，反馈维护者 |

失败回执的 `data` 里通常带 `currentRev` / `candidates` / `conflictFile` / `draftId` / `suggest`；
**先读它，再决定重试还是停下。**

---

## 9. 全权托管注意事项（重点）

> 「全权交给你」= 你可以决定**怎么做**，不等于你可以决定**动什么**。
> 下面是托管时的授权边界、做法与停止条件。

### 9.1 授权边界：可自行 / 先问 / 永远不做

| 级别 | 事项 |
|---|---|
| **可自行决定** | 读、搜、brief、读草稿；新建条目；补充/修正正文；追加片段；建关系；跑 `wb_validate`；导出成品；在已确认来源范围内选材与组织 |
| **必须先问主人** | 删除（软删也问）、硬删、合并、批量改名/换分类、建组/归档组、迁移、`unrestricted`、整批重写（>5 条）、改条目名/分类这类“以后很难找回来”的语义变更 |
| **永远不做** | 手改 `设定/` / `成品/` / `.db` / `features.json` / `bindings.json`；删 `回收站`；伪造「用户原文」；把 AI 内容写进「用户原文」；手写 `mentions`；跨组建边；假装点过面板；为了通过校验删断言/改 golden |

判断标准：**这个操作能不能用一次 `wb_restore` / 备份回退？** 不能 → 先问。

### 9.2 开工前的托管清单

1. `wb_status`：确认 `cwd`、`group`、`counts`、`products`、`allowed`、`next`；
2. `wb_sources{action:"list"}`：确认来源清单存在且已确认；没有就停下请主人确认；
3. `wb_list` / `wb_search{mode:"index"}`：看清已有条目，避免重复造；
4. 读 `<组>/工作区/任务书.md`（如果主人给了任务书）：目标组、口径、来源、诚实纪律都在里面；
5. 确认能力开关：`graph` / `mindmap` / `evolution` / `validate` 默认关，别反复试。

### 9.3 写的时候

- **先草稿后条目**（B 工作流）：草稿写清 `路径#起-止`，聚合只读该实体碎片；
- 一条一个文件；侧面用 `##`；不要把整份语料抄进条目；
- 每个 `reason` 写“从哪来、改了什么、为什么”，未来的人要能看懂；
- 有删减/改写/无法覆盖的段落 → 在条目里写 `未收录：…` 申报，**不要静默删**；
- 处理不了就停：明确说 `REFUSED + 原因`，不要改写用户原文来“完成任务”。

### 9.4 组与并发

- 多组环境：绑定只由面板写；`wb_status.group` 不对就停下请主人选组；
- 并发写同一条：后写者必须重新 `wb_read` 拿 `rev`；`LOCKED` 就等 30 秒，别重试风暴；
- 多会话并行：尽量不同组；同一组串行。

### 9.5 成本与上下文

- 用 `wb_brief` 拿注入包，不要整本灌；
- `wb_read` 用 `brief` 先确认、`range` 切片；
- 长条目 `append` 分片，避免超长被截断重来；
- 不要为了“看得全”把整份 600KB 的 HTML 读进上下文——导出只回路径。

### 9.6 交付与汇报

每次交付至少报：

1. **做了什么**：新建/修改/删除各多少条，涉及哪些来源；
2. **产物在哪**：`成品/世界书.html` 等绝对/相对路径；
3. **校验结果**：`wb_validate` 是否 0 错，`workOrder` 还剩什么；
4. **警告与未完成**：`warnings[]`、`未收录`、需要人决定的事项；
5. **不要**粘贴整份成品或整份正文，除非主人明确要求。

### 9.7 该停下的信号（不要硬撑）

- 没有 `来源清单.json` / 来源未确认；
- 多组未绑定，或 `wb_status.group` 与任务书不一致；
- 用户原文缺失、结构坏、`UNPARSABLE_TXT`；
- 需要决定“这条设定算不算数”“两条重复合并哪条”“这个分类对不对”；
- 连续两次 `REV_CONFLICT` / `LOCKED`；
- 主人要求的事会破坏可追溯性（手改 txt、删台账、绕过开关）。

**停下时给选项，不要只报错**：`A 方案 / B 方案 / 需要你确认的一句话`。

### 9.8 托管反模式（别做）

| 反模式 | 为什么错 |
|---|---|
| “我先把整本语料读完再写” | 上下文与费用爆炸；用 brief + 切片 |
| “先写进 txt，等会儿补台账” | 台账断链，后续对账会把改动当外部来源 |
| “校验太严，我手改一下成品” | 成品必须派生；手改下次导出即丢，且不可追溯 |
| “FEATURE_DISABLED 就改 features.json” | 绕过主人的开关；托管里属于越权 |
| “没找到就新建一个差不多的” | 先 search/list；重复条目比缺条目更糟 |
| “用户原文找不到，我按记忆补一句” | 伪造溯源；整本书的置信度归零 |
| “反正没人看，删几条重复的” | 删除必须先问；软删也要问 |
| “面板没刷新，我告诉主人已经好了” | 面板要人点刷新；说清事实 |

---

## 10. 交付前自检清单

- [ ] `wb_status` 的 `group` 与任务书一致；
- [ ] `wb_validate{scope:"chapter"}` 0 错（或剩余项已说明）；
- [ ] 每条新条目第一行 `# 名` 与文件名一致；
- [ ] 每条「用户原文」都能 `wb_sources{check}` 通过（或已声明无来源）；
- [ ] 没有手改 txt / 成品 / db；
- [ ] `wb_export_book` 成功，产物路径已记录；
- [ ] 汇报里包含：条目数、产物路径、警告、未完成项。

---

## 11. 附录

### 11.1 路径速查（布局 v2，2026-12-07 起）

> **组优先，默认组也建文件夹**：每个组在 `大肥鱼仓库/<组>/` 与 `大肥鱼工作室/<组>/` 下各有一套；
> 默认组目录名固定 `未分组`。没有 `dir === ''` 的根目录特判。
> 旧布局（`创作台/成品` + 单根库）由 `scripts/migrate-2.1.0.mjs` + `scripts/relayout-v2.mjs --apply` 迁移；
> 存量工作区在迁移前仍按 v1 读。

```
大肥鱼仓库/
├── 未分组/                      ← 默认组
│   ├── 投递/                    ← 用户投料（只读侧）
│   └── 分享链接/链接清单.txt
└── <组>/                        ← 新组
    ├── 投递/
    └── 分享链接/链接清单.txt

大肥鱼工作室/
├── .wb/                         ← 全局：features / 面板设置 / layout / groups 注册表 / 日志
├── 未分组/
│   ├── 设定/*.txt               ← 唯一真相
│   ├── 设定.db                  ← 索引 + 台账
│   ├── 成品/                    ← 世界书 / 导图 / 图谱 / 时间线
│   └── 工作区/
│       ├── 草稿/                ← 拆解 / _拒收 / 截断抢救
│       ├── 回收站/
│       ├── 任务书.md
│       ├── 清单.json
│       └── 来源清单.json
└── <组>/                        ← 与未分组同构
```

| 路径 | 说明 |
|---|---|
| `大肥鱼仓库/<组>/投递/` | 用户投料（只读侧） |
| `大肥鱼仓库/<组>/分享链接/链接清单.txt` | 一行一个 URL |
| `大肥鱼仓库/<组>/分享链接/` | DS 分享链接拆出的 txt |
| `大肥鱼工作室/<组>/设定/*.txt` | **唯一真相** |
| `大肥鱼工作室/<组>/设定.db` | 索引 + 台账（每组一个库） |
| `大肥鱼工作室/<组>/工作区/草稿/拆解/` | 拆解草稿 |
| `大肥鱼工作室/<组>/工作区/草稿/_拒收/` | 被拒收的原文（不丢） |
| `大肥鱼工作室/<组>/工作区/回收站/` | 软删回收站 |
| `大肥鱼工作室/.wb/features.json` | 能力开关（全局） |
| `大肥鱼工作室/<组>/工作区/清单.json` | 扫描清单 |
| `大肥鱼工作室/<组>/工作区/来源清单.json` | 已确认来源（判层唯一依据） |
| `大肥鱼工作室/<组>/工作区/冲突/` | 三方 diff |
| `大肥鱼工作室/<组>/工作区/任务书.md` | 面板生成的任务书 |
| `大肥鱼工作室/<组>/成品/` | 成品 |

> 组注册表在 `大肥鱼工作室/.wb/groups.json`；它只是“先有鸡”的索引，组库里的 `groups` 行仍是自包含真相。

### 11.2 分类与关系

- 分类（7）：`world` `geography` `species` `organization` `artifact` `history` `other`；
  **各分类的“不该放什么”与全分类禁写项见 [`docs/写作规则.md`](docs/写作规则.md)**（负向清单，拿不准时先看它）。
- 关系（16）：`part-of` `kind-of` `instance-of` `derives-from` `depends-on` `causes`
  `influences` `opposes` `aligns` `locates` `precedes` `equivalent` `similar-to`
  `used-for` `capable-of` `mentions`。

### 11.3 面板数据与诊断（只读）

- `panel-boot.log`：插件启动标记（路由是否注册、entry 是 source 还是 bundle）；
- `panel-requests.log`：每个到达面板路由的请求（方法、body 类型、解析结果）；
- 两者都在**插件数据目录**（`bindings.json` / `panel-settings.json` 同目录）。
- 用户报“面板没反应”时，先让他点「诊断信息 → 自检」，再看这两个日志，不要靠猜。

---

> 最后一句：**工具保证结构、来源与可追溯；判断这条设定对不对，是你的责任。**
> 不确定就查，查不到就用模糊语言带过或标「未收录」，**禁止凭空补设定**。
