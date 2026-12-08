---
name: worldbook
description: 用 buildwordbook 维护世界观设定书：条目文档是唯一真相，先读后写，写必带 reason 与 baseRev，导出与导图由脚本派生。
whenToUse: 用户要把对话/资料整理成世界观设定（人物、种族、地理、势力、器物、历史），或要读、改、删、导出已有设定条目时。
---

# 世界书助手 · 使用说明（给 agent）

一句话：**`设定/` 里的纯文本条目是唯一真相**，索引只是“哪个文件、第几行”的目录；
你只写条目文档，成品（HTML / JSON / 导图 / 图谱 / 时间线）全部由工具派生，**不要自己拼 HTML**。

> 更完整的工具契约、面板按钮与脚本效果、全权托管边界，见插件包根目录的 [`AGENTS.md`](../../AGENTS.md)。

## 〇、开工先做三件事

```
wb_status{}                                  # 组 / 条目 / 产物 / 清单 / 能力开关 / 下一步
wb_sources{action:"list"}                    # 已确认来源有哪些（写「用户原文」前必须查）
wb_list{}                                    # 已有条目（避免重复造）
```

- 没有 `来源清单.json`（`pipeline.hasManifest=false`）→ **停下**，请用户在面板「载入」里生成清单并提交确认；
- `group` 与任务书不一致 → **停下**，请用户在面板选组（工具改不了绑定）；
- 能力关着（`FEATURE_DISABLED`）→ 告诉用户开，不要改 `features.json` 绕过。

## 〇之一、工具分四类（先认清自己在做哪一类事）

| 类 | 工具 | 什么时候用 |
|---|---|---|
| **认知与探索** | `wb_list` `wb_search` `wb_read` `wb_brief` `wb_lineage` `wb_sources` | 先看清有什么、这一章该注入什么、改过几版、来源在哪 |
| **创作** | `wb_draft_write` `wb_draft_read` `wb_write`（create/update/section/append/variant） | 写草稿、写终稿——只写 txt 内容 |
| **维护** | `wb_move` `wb_delete` `wb_restore` `wb_groups` `wb_graph_link` | 改名换分类/搬组/合并/删除/恢复/开卷/连边——动的是库结构 |
| **输出与体检** | `wb_export_book` `wb_export_mindmap` `wb_export_graph` `wb_status` `wb_validate` | 派生文件；导出前体检 |

> 判定标准（**别再混**）：**写的是“内容”→创作；动的是“结构/生命周期”→维护；产出文件→生成；只读→认知。**
> 所以改名/换分类/批量搬/合并**不在** `wb_write` 里，用 `wb_move`。
> **旧名已移除**（`wb_append` / `wb_export` / `wb_mindmap` / `wb_graph` / `wb_evolution`）——只认上表主名。

## 一、先要一份**极简注入包**（wb_brief）

整本设定灌进上下文既贵又降智；只给“关系 + UID”又不给简介，你会张冠李戴。
所以每章开工前，先跑一次 `wb_brief`，拿到一段**可直接贴进任务书**的注入块：

```
wb_brief{scene:"李四求药救师傅", budgetTokens:600}
wb_brief{names:["张三","李四"], depth:0}        # 只给点名的，不带邻居
wb_brief{sids:["00-01-001-8K2M4Q"], budgetTokens:300}
```

回执里：
- `text`：每行 `[UID] 名称｜一句话简介`，附 `A --[关系]--> B`；**直接放在任务书开头**；
- `tokens / budgetTokens`：超预算会**先砍关系、再砍简介、最后砍节点**，并回 `dropped`；
- `rules`：两条强制纪律（见下）。

**强制纪律（写进你的行为，不是建议）**：
1. 注入块只是“语义锚点”。要写具体细节（长相、招式、地点布置），**必须**用 `wb_read{detail:"full", sid}` 拿正文；
2. 摘要里没有的内容一律视为未知：不确定就查，查不到就用模糊语言带过，**禁止凭空补设定**。

## 二、先看全景，再动手

```
wb_search{mode:"index"}                    # 主表：有哪些条目（没有正文、没有行号）
wb_read{detail:"brief", name, category}    # 一条：只要简介，先确认是不是它
wb_read{detail:"full", sid}                # 一条：读正文（正文干净，水印与 rev 在回执字段里）
wb_read{detail:"children", sid}            # 一条：子条目清单
```

**`data.markdown` 就是正文**（第一行是 `# 条目名`），可以原样改、原样写回。
水印单独放在 `data.watermark`，长这样（它同时是写回时要带的 `baseRev` 的来源）：

```
<!-- 天使 · 种族与生命｜天使.txt:1-14 · rev 7 · 1200/1200 字 -->
```

- 超过 6000 字只回 6000 字，并给 `nextRange`；用 `range:"13-40"` 续读。
- 读完必须把 `rev` 记住：**写既有条目要带 `baseRev`**，否则回 `REV_CONFLICT`。

## 三、条目文档长什么样（写之前必读）

一个文件就是一个条目实体，文件名的最后一段 = 正文第一行的条目名：

```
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

规则（违反会被拒收，原文落 `草稿/_拒收/`）：

| 规则 | 说明 |
|---|---|
| 第一行 `# 条目名` | 必须与文件名最后一段完全相同 |
| `## ` 开子条目 | 数量不限；子条目也有 `简介/详情/用户原文/AI 补充` |
| 字段名只有五个 | 简介 / 详情 / 用户原文（旧写法「来源：」也认）/ AI 补充 |
| 每条都要能指回来源 | 「用户原文：」里至少一个定位符（相对路径，可带 `#起-止`） |
| 名字不能带 | `/ \ : * ? " < > \|`、全角竖线 `｜`、控制字符、结尾点或空格、Windows 保留名 |
| 一条设定一个文件 | 侧面写成 `## 子条目`，不要把两个实体挤在一篇里 |

分类（7）：`world` 世界观 / `geography` 世界地理 / `species` 种族与生命 /
`organization` 组织与势力 / `artifact` 器物与技术 / `history` 历史与事件 / `other` 其他。

**分类的负向边界（完整版见 `docs/写作规则.md`）**——拿不准时先看“不该放什么”：
- `world` 不放：国家/组织、地形气候、物种生理、器物规格、评价
- `geography` 不放：历史事件、势力归属、种族生理、游记见闻
- `species` 不放：社会制度、该族历史、混血结果（单列）、情色描写、群体性格断言
- `organization` 不放：历史沿革、所在地地理、技术产品、个人事迹
- `artifact` 不放：制造组织、使用史、使用情节、原理推导（引用 world 即可）
- `history` 不放：无时间坐标的背景、评价、文学化描写、由事件推出的规则
- `other` **不是垃圾桶**：必须是“暂时定不了类、但内容可核对”的条目；30 秒内说不清归属就不要建

**任何分类都不写**：情节/对白/心理描写、**性行为过程**（动作/对白/感官铺陈）、对设定的评价、AI 自我说明、
删减声明（改写成 `未收录：…` 写清删了什么）、无来源数值、绝对路径、真实个人信息、
外链当依据、把整段原文抄进正文。

**成人向设定（2026-12-05 用户裁决）：录信息，不写过程。**
判为成人向时**默认要录入**，只省略过程：该族/个体可进行的性行为类型、与谁发生、
混血或改造导致的生理构造差异、由此产生的个体认知与风俗 —— **必须写**。
明确成年双方的性体验（非医学）也属于设定，不得以 NSFW 为由整条排除或把来源降级成 AI 补充。
**只有两种才拒收**：① 明确针对不满 16 周岁未成年人的极端性行为；② 通篇只有过程、无任何可复用设定信息。
省略过程要在 `未收录：…` 里申报。完整条文见 `docs/写作规则.md` §3.2（规范分四部分：文档格式 / 写作规则 / 题材细分 / 终止条件）。

## 四、写

```
wb_write{action:"create", target:{category:"species", name:"天使", subPath:["种族"]},
         markdown:"# 天使\n简介：…", reason:"从稿子 12-20 行提炼"}
wb_write{action:"update", sid, baseRev:7, markdown:"…", reason:"补上换羽假"}
wb_write{action:"section", sid, baseRev:7, anchor:"详情", markdown:"新的一整段", reason:"重写详情"}
wb_write{action:"append", sid, baseRev:7, markdown:"这一段（≤2000 字）", anchor:"生理结构", reason:"补一句"}
wb_write{action:"update", sid, baseRev:7, markdown:"…", alias:["炽天使","Seraph"], reason:"记两个叫法"}
```

- `reason` 必填且要写人话（“更新”这种等于没说）。
- `alias`（结构不是正文）：组内唯一、最多 8 个、**只加不删**；之后 `wb_read{name:"炽天使"}` 不用带 category。
  撞别人的名字/别名回 `ALIAS_CONFLICT`；别名写入会进台账（`action:"alias"`）。
- 长内容分片：每次 `wb_write{action:"append"}` ≤2000 字，回执里有 `rev` 与行区间，接着往上加。
- **定位写法**：写类动作既接受 `target:{sid}`，也接受**顶层 `sid`**。
- **rev 纪律对 section 同样生效**：不带 `baseRev` 会被 `REV_CONFLICT` 挡住。
- 改名 / 换分类 / 批量搬 / 合并**用 `wb_move`**（不是 `wb_write`）：
  ```
  wb_move{action:"move", sid, newName:"炽天使", baseRev:7, reason:"名字统一"}
  wb_move{action:"move-batch", targets:[{sid, baseRev, newCategory:"history"}], reason:"统一归史"}
  wb_move{action:"merge", target:{sid}, sources:[{sid}], baseRev:5, reason:"两条重复"}
  ```
  `merge` 的 target `baseRev` 必填；源条目软删，台账留 `merge`。
- 并行想法用 `action:"variant"`：`{target:{sid}, variant:{label:"另一种设定", rationale:"为什么"}}`；
  推进变体状态用 `{action:"variant", variantId, variant:{status:"adopted"|"rejected"}}`。

## 五、两段式：先拆解，后聚合（默认强制）

条目里只要写了 `用户原文：路径#起-止`，就必须能在 `草稿/拆解/` 找到覆盖同区间的草稿，否则 `NEEDS_DRAFT`。

```
wb_draft_write{name:"拆解-示例稿",
               text:"### 天使\n来源：大肥鱼仓库/未分组/投递/示例稿.txt#21-48\n…"}
wb_draft_read{entity:"天使"}          # 只取该实体的碎片聚合，不要重读整篇语料
wb_write{action:"create", …}
```

- 草稿落在 `工作区/草稿/拆解/<组>/`，不污染设定条目；单份 ≤512KB；
- 草稿正文必须写清 `来源路径#行区间`，否则对账时会被判“没拆过”；
- 没有引用承诺的条目（纯 AI 补充/占位）不受此限。

## 六、删与恢复、卷（组）

```
wb_delete{reason:"与东境重复，已合并", sid, baseRev:9}
wb_delete{reason:"整块不要了", sid, baseRev:9, force:true}   # 有子条目时
wb_delete{reason:"彻底不要", sid, baseRev:9, hard:true}       # 真删，不可恢复
wb_restore{reason:"误删，恢复", sid}                          # 从回收站搬回来

wb_groups{action:"list"}
wb_groups{action:"create", name:"第二卷"}                     # 目录骨架一起建
wb_groups{action:"rename", gid:"01", name:"北境卷"}
wb_groups{action:"archive", gid:"01", reason:"这一卷不写了"}
```

- 默认**软删**：文件进 `工作区/草稿/.已删/`，同名重建会**沿用原 sid**；
- 恢复会把文件搬回原位、清删除标记、`rev+1`、记台账；目标已有同名文件会**拒绝**（不覆盖）；
- 工具只能**建/改名/归档**组，**不能改“当前写哪一组”** —— 绑定由面板决定（用户说了算，别猜）；
- `00` 默认组不能归档；归档只软删条目，文件不物理删除。

## 七、先查来源，再写「用户原文：」

```
wb_sources{action:"list"}                                  # 路径 / 角色 / 新增还是历史 / 引用次数
wb_sources{action:"check", path:"大肥鱼仓库/未分组/投递/示例稿.txt"}
wb_sources{action:"text", path:"大肥鱼仓库/未分组/投递/稿子.docx", from:1, to:40}
```

写「用户原文：」之前先 `check` 这个路径：不在清单里就别写（那是假溯源）。
`action:"text"` 读来源正文，**行号以这个工具为准**（写 `#起-止` 时用它，别用 shell 自己数）。

## 八、导出（只回路径，不回正文）

```
wb_export_book{format:"html", outDir:"大肥鱼工作室/成品"}
wb_export_mindmap{format:"html"}          # 需 mindmap 开关
wb_export_graph{action:"export"}          # 需 graph 开关
```

- `outDir` 必填，且解析后必须落在 `成品/` 之内；校验不过**不动已有成品**；
- 分组时各组的成品在 `成品/<组目录>/`；
- 导出回执只有路径与字节数，不要把整份 HTML 读回上下文。

## 九、图谱与时间线（默认关闭）

```
wb_export_graph{action:"query", sid, depth:2}              # 邻居（默认不含 mentions）
wb_graph_link{action:"link", source:{sid}, target:{sid}, relation:{core:"part-of", label:"体制"}, reason:"…"}
wb_export_graph{action:"stats"}
wb_lineage{action:"history", sid}                          # 修订；timeline 出阶段时间线
```

16 条上位关系：`part-of` `kind-of` `instance-of` `derives-from` `depends-on` `causes`
`influences` `opposes` `aligns` `locates` `precedes` `equivalent` `similar-to`
`used-for` `capable-of` `mentions`（`mentions` 由脚本重算，**不能手写**）。
`wb_graph_link` 只做 link / unlink / rebuild-mentions；**查邻居在 `wb_export_graph{action:"query"}`**。

## 十、校验与状态

```
wb_validate{scope:"chapter", strictness:"strict"}
wb_validate{scope:"entry", sid, text:"# 候选正文\n简介：…"}   # 先验再写：不落盘
wb_status{}
```

确定性半边：结构、引用、同名、空字段、未归类；语义判断归你。
`workOrder` 就是待办清单。`text` 是**预检**：不写文件、不动台账。

## 十一、代理层门禁与钥匙（2026-12-01）

`wb_*` 就是**代理层**：锁、台账、rev 三判、两段式闸门、保真校验全在这一层。
绕过它去 grep / read 本地文件，台账就断链、rev 就失效、删减就不可见 —— 所以这些形态会被 `NEEDS_KEY` 拦：

| 会被拦（不传参、直接读本地） | 正确姿势 |
|---|---|
| 参数里塞本地绝对路径（`C:\…`） | 用 `sid`，或 `name` + `category` 定位 |
| 参数直接指到 `设定/` `成品/` `工作区/` `草稿/` `.db` | 用 `wb_read` / `wb_list` / `wb_export_*` |
| `wb_search{q:"grep -r 天使 ."}` | `q` 只放关键词，工具不转发命令 |
| `limit` ≥ 1000，或 `all:true` 且没有目标（整读库/台账） | 带上 `sid`，或给 `out` 让我落文件 |

**钥匙**：连续 **2 次**传参查询失败（`NOT_FOUND` / `AMBIGUOUS` / `INVALID_CONTENT`）后，
失败回执里会带 `data.unlock.key` 与一句 hint。拿它去核对「是查询幻觉，还是记录真的错了」：

```
wb_sources{action:"check", path:"<绝对路径>", key:"<data.unlock.key>"}   # 解锁原始读取
```

- 钥匙**会话级 + 30 分钟**；拿到后不重复传 `key` 也放行（自由行动，别卡在门口）；
- 每次解锁读取带一条 `UNLOCK_USED` 警告：留痕，但不拦；
- 传参查询一旦成功，失败计数清零；钥匙过期回到门禁态。

**正常传参永远不会被拦**：投递侧路径（`大肥鱼仓库/未分组/投递/…`）、`outDir:"…/成品"`、正文里的来源路径都不算绕过。

## 十二、错误怎么读（都会带下一步）

| 码 | 你该做什么 |
|---|---|
| `NOT_FOUND` | 看 `provenance`（扫了几篇/漂移几处）与 `suggest`；确没有才新建 |
| `AMBIGUOUS` | 用 `candidates` 里的 `sid` 重来，别猜 |
| `REV_CONFLICT` | 重新 `wb_read` 拿最新 `rev`，改完再写；`data.conflictFile` 是三方 diff |
| `INVALID_NAME` | 名字含非法字符或长度超限（≤64 字），按示例改 |
| `INVALID_CONTENT` | 结构问题，`data.draftId` 指向被拒收的原文（不会丢） |
| `NEEDS_DRAFT` | 两段式：先 `wb_draft_write` 拆解这段来源，再写 |
| `NEEDS_KEY` | 这次是绕过传参直接读本地文件：改走结构化入口；连错 2 次会发钥匙（见 §十一） |
| `LOCKED` | 另一个会话在写：等 TTL（30 秒）后重试 |
| `DUPLICATE_NAME` | 同组同分类同名已存在：改用 `action:"update"` 或换名字 |
| `GROUP_REQUIRED` / `GROUP_FORBIDDEN` | 本会话没绑组 / 绑的是别的组：让用户在面板里选组 |
| `FEATURE_DISABLED` | 该能力关闭：让用户在面板打开（或改 `features.json`），不要绕过 |
| `TOO_LARGE` | 分片：`wb_write{action:"append"}`（≤2000 字）或拆多次 |
| `UNPARSABLE_TXT` | 盘上 txt 结构坏了：修首行/字段，插件不覆盖坏文件 |

## 十三、边界（别做这些）

- 不要用写文件的方式绕过工具去改 `设定/`、`成品/`、`.db`（会缺台账，且下次对账会把改动当成外部来源）。
- 不要把索引当正文来源：正文永远从 txt 现读。
- 不要手写 `mentions` 边，不要在组之间建边。
- 不要指望工具替你判断“这条设定对不对”——它只保证结构、来源与可追溯。
- **面板唤不醒你，你也点不了面板**：需要人做的那一步（提交确认、选组、刷新），明确告诉他点哪里。
- 删除 / 合并 / 归档 / 迁移这类不可轻易回退的操作：**先问主人**；软删也要问。
