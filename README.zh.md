# 世界书助手 · dsh-worldbook

DeepSeek Harness（DSH）插件：把对话与资料整理成一份**可查阅、可溯源**的世界观设定书。

[English](README.md) | 中文

> **本版是破坏性更新（2.1.0）**：工具面与库结构都不兼容 2.0。旧的 `worldbook` 单工具（49 个 action）
> 与 schema v3 库不再被识别；升级前请先卸载旧 bundle，并按 [`安装说明.md`](安装说明.md) 跑一次迁移脚本。

## 它解决什么问题

写世界观最容易烂在三个地方：资料散在对话里、改一处忘一处、AI 编的东西和用户写的混在一起分不清。
这个插件的做法是**把设定变成纯文本条目，让其余一切从它派生**：

```
大肥鱼仓库/                 ← 用户投料（只读）
大肥鱼工作室/工作区/设定条目/  ← 设定条目：一篇 txt = 一个条目实体（唯一真相）
大肥鱼工作室/工作区/设定条目.db ← 索引：哪个文件、第几行 + 台账（删了不丢正文）
大肥鱼工作室/成品/           ← 成品：世界书.html / 世界书.json / 导图 / 图谱 / 时间线
```

- **正文永远从 txt 现读**，库只回答"哪个文件、第几行"。删掉库，设定一条不少。
- **写入先落 txt 再记账**：崩在中间只会让索引落后（回 `INDEX_STALE`），下一次读自动修。
- **台账在库里**（`revisions`）：每次写入的 before/after 与 `reason` 都在，`reset` 不会删它。

## 安装

```bash
# 方式一：npm（推荐）
dsh plugin add dsh-worldbook

# 方式二：本地目录（开发时）
dsh plugin add /path/to/dsh-worldbook

# 方式三：面板
# 设置 → 插件 → 添加插件 → 选择目录
```

装好后在**新会话**里生效。插件不含任何 CLI、不跑安装脚本、**零运行时依赖**。

## 工具矩阵 v2（四分类 · 18 个主名 + 5 个旧名别名）

| 类 | 工具 |
|---|---|
| **认知与探索**（读） | `wb_list` `wb_search` `wb_read` `wb_lineage` `wb_sources` |
| **创作**（写 txt） | `wb_draft_write` `wb_draft_read` `wb_write` |
| **维护**（库与结构） | `wb_move` `wb_delete` `wb_restore` `wb_groups` `wb_graph_link` |
| **输出与体检**（生成） | `wb_export_book` `wb_export_mindmap` `wb_export_graph` `wb_status` `wb_validate` |

旧名（`wb_append` `wb_export` `wb_mindmap` `wb_graph` `wb_evolution`）保留为别名，迁移期不断人。

> 面板**不另写实现**：`/api/worldbook` 的动作直接调同一批工具（`src/tools/impl.mjs` 的 `invokeTool`）。
> 分类表在 `src/tool-catalog.mjs`（单一事实源，工具注册 / 面板 / 文档 / 测试都从它派生）。

| 工具 | 干什么 |
|---|---|
| `wb_read` | 按行区间读一条设定，带水印（条目 · 文件:行 · rev · 字数）；超 6000 字给 `nextRange` 续读 |
| `wb_search` | `mode:content` 搜正文（字段 + 行区间 + 片段）；`mode:index` 浏览主表 |
| `wb_write` | `create/update/section` 写正文、`move` 改名或换分类、`variant` 记并行想法 |
| `wb_delete` | 软删（文件进 `草稿/.已删/`，同名重建沿用原 sid） |
| `wb_append` | 分片追加（单片 ≤2000 字，抗截断） |
| `wb_export` | 导出 `html/json/markdown`，只回路径；校验不过不动已有成品 |
| `wb_mindmap` | 思维导图 `html/mermaid/freemind/md/json` |
| `wb_graph` | 16 条上位关系 + 领域标签；`query/link/unlink/stats/export/rebuild-mentions` |
| `wb_evolution` | 演变时间线（台账 + 来源事件 + 变体），「萌发 / 扩充 / 定型」 |
| `wb_validate` | 确定性校验 + 待办工单（语义判断留给 agent） |

## 条目文档长什么样

```markdown
# 天使
简介：一句话说清这条设定是什么。
详情：几段话，把规则、边界、后果写清楚。
用户原文：
大肥鱼仓库/投递/稿子.txt#12-20
> 用户原话（引用）
AI 补充：
整理：把原话整理成规则，未引入新机制。
## 生理结构
简介：肩胛浅窝、羽轴中空。
详情：……
用户原文：
大肥鱼仓库/投递/稿子.txt
```

文件名本身就是分类：`种族与生命｜种族｜天使.txt`（分隔符是**全角竖线**）。
一条设定一个文件；侧面写成 `## 子条目`，数量不限。

## 三条硬保证

1. **不能写坏别人的改动**：既有条目必须带 `baseRev`，且内容 hash 与索引不一致就 `REV_CONFLICT`，
   并落一份三方 diff 到 `工作区/工作日志/冲突/`。
2. **不能写坏文件**：名字逐段净化（禁 `/ \ : * ? " < > |`、全角竖线、控制字符、`..`、结尾点、Windows 保留名），
   写盘前做 `path.resolve` 前缀断言；坏文件**拒绝覆盖**。
3. **不能串组**：组绑定存在插件数据目录（不在工作区，agent 改不到）；越组一律 `GROUP_FORBIDDEN`，不返空结果。

## 分组

组是**任务批次**：`00` 是默认组（目录就是根），其它组在 `设定条目/<组目录>/` 下，**首次投料才建目录**。
每个会话绑定一个组；单组环境下第一次调用会自动绑定默认组并给告警，多组时必须由人在面板里选。

## 开关

`工作区/工作日志/features.json`（默认值如下）：

```json
{ "read": true, "search": true, "write": true, "delete": true, "append": true,
  "export": true, "mindmap": true, "graph": false, "evolution": false, "validate": false }
```

关掉的能力调用时回 `FEATURE_DISABLED`，并告诉你该开哪个。

## 迁移 2.0 的库

```bash
node scripts/migrate-2.1.0.mjs --workspace <工作区> --dry-run   # 先看报告，旧库与 txt 不动
node scripts/migrate-2.1.0.mjs --workspace <工作区>             # 通过影子校验才切换
```

旧库全程只读、字节不变（切完改名 `.bak-{ts}` 保留）；台账按原 `rev` 导入，`entry_key` 重算成 16hex。
脚本：0 成功 / 1 校验失败（不切换）/ 2 前置不满足 / 4 空工作区。

## 兼容性

| 项 | 要求 |
|---|---|
| DSH | `>=0.2.0` |
| Node | `>=22.5.0`（用 `node:sqlite` 的 `DatabaseSync`） |
| 运行时依赖 | **无** |

> **pre-release 宿主也能装**：DSH 判定 `engines.dsh` 时带 `includePrerelease`（dsh-market 的
> `verify.js` / `discovery-compatibility.js` 里就是这个口径），所以 `0.2.2-rc.3` 这类版本同样满足 `>=0.2.0`。
> 注意区分：**普通 peerDependencies 的范围**才需要显式预发布分支（`|| >=0.2.0-rc.1 <0.3.0-0` 那种写法），
> 本插件零依赖，没有这个问题。

## 测试

```bash
node test/run.mjs                 # 全部套件（0 个套件时退出 3，不允许"空跑算绿"）
node test/run.mjs --batch R2      # 只跑某个批次
WB_SAMPLE_WORKSPACE=<2.0 工作区> node test/run.mjs --suite 迁移
```

`test-results.json` 里每个套件都带 `layer / kind / status / pass`。

## 目录

```
index.js            只做注册与转发（23 个工具 = 18 主名 + 5 别名 + 技能 provider）
src/core/           唯一允许碰 fs/db 的地方：identity → resolve → read → write → reconcile
src/store/          纯 DAO：schema v4 / 台账 / 事务 / 唯一连接工厂
src/                移植的纯函数：shortdoc / render / mindmap / adapters / share-split
skills/worldbook/   给 agent 的使用说明
scripts/            迁移脚本（**随发布包发出**：2.0 工作区必须用它迁移）
test/               等价性 + 验收 + 迁移
```

## 许可

MIT。
