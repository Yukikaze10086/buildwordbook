---
name: worldbook
description: 用 dsh-worldbook 维护世界观设定书：条目文档是唯一真相，先读后写，写必带 reason 与 baseRev，导出与导图由脚本派生。
whenToUse: 用户要把对话/资料整理成世界观设定（人物、种族、地理、势力、器物、历史），或要读、改、删、导出已有设定条目时。
---

# 世界书助手 · 使用说明（给 agent）

一句话：**`设定条目/` 里的纯文本条目是唯一真相**，索引只是"哪个文件、第几行"的目录；
你只写条目文档，成品（HTML / JSON / 导图 / 图谱 / 时间线）全部由工具派生，**不要自己拼 HTML**。

## 〇、工具分四类（先认清自己在做哪一类事）

| 类 | 工具 | 什么时候用 |
|---|---|---|
| **认知与探索** | `wb_list` `wb_search` `wb_read` `wb_brief` `wb_lineage` `wb_sources` | 先看清有什么、这一章该注入什么、改过几版、来源在哪 |
| **创作** | `wb_draft_write` `wb_draft_read` `wb_write`（create/update/section/append/variant） | 写草稿、写终稿——只写 txt 内容 |
| **维护** | `wb_move` `wb_delete` `wb_restore` `wb_groups` `wb_graph_link` | 改名换分类/搬组/合并/删除/恢复/开卷/连边——动的是库结构 |
| **输出与体检** | `wb_export_book` `wb_export_mindmap` `wb_export_graph` `wb_status` `wb_validate` | 派生文件；导出前体检 |

> 判定标准（**别再混**）：**写的是"内容"→创作；动的是"结构/生命周期"→维护；产出文件→生成；只读→认知。**
> 所以改名/换分类/批量搬/合并**不在** `wb_write` 里，用 `wb_move`。
> 旧名（`wb_append` `wb_export` `wb_mindmap` `wb_graph` `wb_evolution`）仍能用，但新代码请用新名。

## 〇之一、开写之前：先要一份**极简注入包**（wb_brief）

整本设定灌进上下文既贵又降智；只给"关系 + UID"又不给简介，你会张冠李戴。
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
1. 注入块只是"语义锚点"。要写具体细节（长相、招式、地点布置），**必须**用 `wb_read{detail:"full", sid}` 拿正文；
2. 摘要里没有的内容一律视为未知：不确定就查，查不到就用模糊语言带过，**禁止凭空补设定**。

## 一、先看全景，再动手
```
wb_search{mode:"index"}                    # 主表：有哪些条目（没有正文、没有行号）
wb_read{detail:"brief", name, category}    # 一条：只要简介，先确认是不是它
wb_read{detail:"full", sid}                # 一条：读正文（带水印与 rev）
wb_read{detail:"children", sid}            # 一条：子条目清单
```

读回的第一行是水印，它同时是你写回时要带的 `baseRev` 的来源：

```
<!-- 天使 · 种族与生命｜天使.txt:1-14 · rev 7 · 1200/1200 字 -->
```

- 超过 6000 字只回 6000 字，并给 `nextRange`；用 `range:"13-40"` 续读。
- 读完必须把 `rev` 记住：**写既有条目要带 `baseRev`**，否则回 `REV_CONFLICT`。

## 二、条目文档长什么样（写之前必读）

一个文件就是一个条目实体，文件名的最后一段 = 正文第一行的条目名：

```
# 天使
简介：一句话。
详情：几段话。
用户原文：
大肥鱼仓库/投递/稿子.txt#12-20
> 用户原话（引用）
AI 补充：
整理：把上面的原话整理成规则，未引入新机制。
## 生理结构
简介：子条目的简介。
详情：子条目的详情。
用户原文：
大肥鱼仓库/投递/稿子.txt
```

规则（违反会被拒收，原文落 `草稿/_拒收/`）：

| 规则 | 说明 |
|---|---|
| 第一行 `# 条目名` | 必须与文件名最后一段完全相同 |
| `## ` 开子条目 | 数量不限；子条目也有 `简介/详情/用户原文/AI 补充` |
| 字段名只有五个 | 简介 / 详情 / 用户原文（旧写法「来源：」也认）/ AI 补充 |
| 每条都要能指回来源 | 「用户原文：」里至少一个定位符（相对路径，可带 `#起-止`） |
| 名字不能带 | `/ \ : * ? " < > |`、全角竖线 `｜`、控制字符、结尾点或空格、Windows 保留名 |
| 一条设定一个文件 | 侧面写成 `## 子条目`，不要把两个实体挤在一篇里 |

## 三、写

```
wb_write{action:"create", target:{category:"species", name:"天使", subPath:["种族"]},
         markdown:"# 天使\n简介：…", reason:"从稿子 12-20 行提炼"}
wb_write{action:"update", target:{sid}, baseRev:7, markdown:"…", reason:"补上换羽假"}
wb_write{action:"section", target:{sid}, baseRev:7, anchor:"详情", markdown:"新的一整段", reason:"重写详情"}
wb_write{action:"append", sid, markdown_text:"这一段（≤2000 字）", anchor:"生理结构", reason:"补一句"}
```

- `reason` 必填且要写人话（"更新"这种等于没说）。
- 长内容分片：每次 `wb_write{action:"append"}` ≤2000 字，回执里有 `rev` 与行区间，接着往上加。
- **定位写法**：写类动作既接受 `target:{sid}`，也接受**顶层 `sid`**（`wb_write{action:"update", sid, baseRev, …}`）——
  以前只认 target，照着文档写会回「找不到条目：(未给目标)」，已修。
- **rev 纪律对 section 同样生效**：`wb_write{action:"section", sid, baseRev, anchor:"详情", markdown:"片段"}`
  不带 `baseRev` 会被 `REV_CONFLICT` 挡住（防止悄悄覆盖别人刚写的内容）。
- 改名 / 换分类用 `action:"move"`（**不要**用 create 重写一遍）：`sid` 不变，`display_id` 改名不变、换分类只变前缀。
- 批量改名/换分类用 `action:"move-batch"`：`{targets:[{sid,baseRev,…}], reason}`，一次调用共用一个 `batch_id`，单条失败进 `failed[]` 不中断其余。
- 两条重复设定合并成一条用 `action:"merge"`：`{target:{sid}, sources:[{sid}], baseRev, reason}` ——
  **target 的 baseRev 必填**（与 update 同一条纪律，缺了就是 `REV_CONFLICT`）；源条目会被软删，台账留 `action=merge`。
- 并行想法用 `action:"variant"`：`{target:{sid}, variant:{label:"另一种设定", rationale:"为什么"}}`；
  推进变体状态用 `{action:"variant", variantId, variant:{status:"adopted"|"rejected"}}`。

## 四、删与恢复

```
wb_delete{reason:"与东境重复，已合并", sid, baseRev:9}
wb_delete{reason:"整块不要了", sid, baseRev:9, force:true}   # 有子条目时
wb_restore{reason:"误删，恢复", sid}                          # 从回收站搬回来
```

软删：文件进 `工作区/草稿/.已删/`，同名重建会**沿用原 sid**。

删错了不用慌：`wb_restore` 会把文件搬回原位、清掉删除标记、`rev+1` 并记台账。
目标位置已经有同名文件时它会**拒绝**（不覆盖别人的东西）。

## 四之二、卷（组）

```
wb_groups{action:"list"}                            # 有哪些卷、各多少条
wb_groups{action:"create", name:"第二卷"}            # 开新卷（目录骨架一起建）
wb_groups{action:"rename", gid:"01", name:"北境卷"}
wb_groups{action:"archive", gid:"01", reason:"这一卷不写了"}
```

- 工具只能**建/改名/归档**，**不能改"当前写哪一组"** —— 绑定由面板决定（用户说了算，别猜）。
  要写新卷，先 `create`，再请用户在面板里把会话绑过去。
- `00` 默认组不能归档；归档只软删条目，文件不物理删除（可 `wb_restore`）。

## 四之三、先查来源，再写「用户原文：」

```
wb_sources{action:"list"}                                  # 已确认来源：路径 / 角色 / 新增还是历史 / 引用次数
wb_sources{action:"check", path:"大肥鱼仓库/投递/世界泡1.txt"}
```

写「用户原文：」之前先 `check` 这个路径：不在清单里就别写（那是假溯源）。
`status:"new"` 表示这次第一次用，`"historical"` 表示以前引用过、可走增量。

## 五、导出（只回路径，不回正文）

```
wb_export_book{format:"html", outDir:"大肥鱼工作室/成品"}
wb_export_mindmap{format:"html"}
wb_export_graph{action:"export"}
```

- `outDir` 必填，且解析后必须落在 `成品/` 之内；校验不过**不动已有成品**。
- 分组时各组的成品在 `成品/<组目录>/`。

## 六、图谱与时间线（默认关闭）

```
wb_graph_link{action:"query", sid, depth:2}                # 邻居（默认不含 mentions）
wb_graph_link{action:"link", source:{sid}, target:{sid}, relation:{core:"part-of", label:"体制"}, reason:"…"}
wb_export_graph{action:"stats"}
wb_lineage{sid}                                            # 萌发 / 扩充 / 定型
```

16 条上位关系：`part-of` `kind-of` `instance-of` `derives-from` `depends-on` `causes`
`influences` `opposes` `aligns` `locates` `precedes` `equivalent` `similar-to`
`used-for` `capable-of` `mentions`（`mentions` 由脚本重算，**不能手写**）。

## 七、校验

```
wb_validate{scope:"chapter", strictness:"strict"}
wb_validate{scope:"entry", sid, text:"# 候选正文\n简介：…"}   # 先验再写：不落盘
```

确定性半边：结构、引用、同名、空字段、未归类；语义判断归你。
`workOrder` 就是待办清单。

`text` 是**预检**：只验你手上这段候选正文，不写文件、不动台账。
长条目分片写之前，先拿第一片验一次，比写完再报错省一轮。

## 八、错误怎么读（都会带下一步）

| 码 | 你该做什么 |
|---|---|
| `NOT_FOUND` | 看 `provenance`（扫了几篇/漂移几处）与 `suggest`；第二次会给你主表浏览；确没有才新建 |
| `AMBIGUOUS` | 用 `candidates` 里的 `sid` 重来，别猜 |
| `REV_CONFLICT` | 重新 `wb_read` 拿最新 `rev`，改完再写；`data.conflictFile` 是三方 diff |
| `INVALID_NAME` | 名字含非法字符或长度超限（≤64 字），按示例改 |
| `INVALID_CONTENT` | 结构问题，`data.draftId` 指向被拒收的原文（不会丢） |
| `LOCKED` | 另一个会话在写：等 TTL（30 秒）后重试 |
| `DUPLICATE_NAME` | 同组同分类同名已存在：改用 `action:"update"` 或换名字 |
| `GROUP_REQUIRED` / `GROUP_FORBIDDEN` | 本会话没绑组 / 绑的是别的组：让用户在面板里选组 |
| `FEATURE_DISABLED` | 该能力默认关闭：让用户改 `工作区/工作日志/features.json` |
| `TOO_LARGE` | 分片：`wb_write{action:"append"}` 或拆多次 `wb_write` |

## 九、边界（别做这些）

- 不要用写文件的方式绕过工具去改 `设定条目/`（会缺台账，且下次对账会把改动当成外部来源）。
- 不要把索引当正文来源：正文永远从 txt 现读。
- 不要手写 `mentions` 边，不要在组之间建边。
- 不要指望工具替你判断"这条设定对不对"——它只保证结构、来源与可追溯。
