# 世界书助手 · dsh-buildwordbook 2.1.0

[![CI](https://github.com/Yukikaze10086/buildwordbook/actions/workflows/ci.yml/badge.svg)](https://github.com/Yukikaze10086/buildwordbook/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue.svg)](LICENSE)
![Node](https://img.shields.io/badge/node-%E2%89%A524.9-3c873a)
![DSH](https://img.shields.io/badge/dsh-%E2%89%A50.2.0-6f9bff)

DeepSeek Harness（DSH）插件：把对话与资料整理成一份**可查阅、可溯源**的世界观设定书。

[English](README.md) | 中文

> **本版是破坏性更新（2.1.0）**：工具面与库结构都不兼容 2.0。
> 旧的单工具 `worldbook`（49 个 action）与 schema v3 旧库不再被识别；
> 升级前先卸载旧 bundle，并按 [`安装说明.md`](安装说明.md) 跑一次迁移。

**文档分工：**

| 读者 | 先读 |
|---|---|
| 人（安装 / 使用 / 工作流） | [`插件说明.md`](插件说明.md) |
| 排错（按症状查） | [`常见问题.md`](常见问题.md) |
| agent / 自动化（工具契约、面板与脚本、托管边界） | [`AGENTS.md`](AGENTS.md) |
| 给 agent 的精简技能说明 | [`skills/worldbook/SKILL.md`](skills/worldbook/SKILL.md) |

## 它解决什么问题

设定散在对话里、改一处忘一处、AI 编的和用户写的分不清。这个插件的做法是
**把设定变成纯文本条目，让其余一切从它派生**：

```
大肥鱼仓库/<组>/投递/            ← 用户投料（只读；默认组 = 未分组）
大肥鱼仓库/<组>/分享链接/        ← DS 分享链接拆出的 txt + 链接清单.txt
大肥鱼工作室/<组>/设定/          ← 一条设定一个 .txt（唯一真相）
大肥鱼工作室/<组>/设定.db        ← 索引（哪个文件、第几行）+ 台账（为什么改）
大肥鱼工作室/<组>/成品/          ← 世界书.html / .json / 导图 / 图谱 / 时间线
大肥鱼工作室/<组>/工作区/        ← 草稿 / 回收站 / 任务书.md / 来源清单.json / 清单.json
大肥鱼工作室/.wb/                ← features / 面板设置 / layout（全局，不属于任何一本书）
```

> 默认组没有特殊分支：它同样有文件夹，目录名固定 `未分组`；新建组即建 `大肥鱼工作室/<组>/`。
> 旧版单库 + `创作台/成品库` 布局由 `scripts/migrate-2.1.0.mjs` + `scripts/relayout-v2.mjs` 迁移。

- **正文永远从 txt 现读**，库只回答“哪个文件、第几行”。删掉库，**正文一条不少**（从 txt 重建），
  但**结构**（别名 / 关系 / 时间线 / 台账）会丢——丢的时候 `wb_status.structure` 记着并告警 `STRUCTURE_LOST`，
  有结构快照（`成品/_store`）可恢复。
- **写入先落 txt 再记账**：崩在中间只会让索引落后（`INDEX_STALE`），下一次读自动修。
- **台账在库里**（`revisions`）：每次写入的 before/after 与 `reason` 都在。

## 安装

```bash
# 方式一：npm（发布后可用；未发布时用方式四）
dsh plugin add dsh-buildwordbook

# 方式二：本地目录（开发时）
dsh plugin add /绝对路径/buildwordbook

# 方式三：设置 → 插件 → 添加插件 → 选择目录

# 方式四：直接从 GitHub 仓库装（不用 clone；市场收录后也是这条路径）
dsh plugin add github:Yukikaze10086/buildwordbook

# 方式五：clone 后按本地目录装（要改代码时用）
git clone https://github.com/Yukikaze10086/buildwordbook.git
dsh plugin add /绝对路径/buildwordbook
```

> Desktop 版的 profile 由应用管理，命令行加的插件可能装进 `profiles/web` 而不出现在桌面端 —— 桌面端请在**插件 → 添加插件**里填 `github:Yukikaze10086/buildwordbook`。

npm 渠道发布后可用；**装完必须重启 DSH**（后端模块不会热重载），再开新会话。面板在 DSH 右侧栏「世界书助手」。
插件不含日常 CLI、不跑安装脚本、**零运行时依赖**。

## 工具面（19 个 `wb_*`，四分类）

| 类 | 工具 |
|---|---|
| **认知与探索（读）** | `wb_list` `wb_search` `wb_read` `wb_lineage` `wb_brief` `wb_sources` |
| **创作（写 txt）** | `wb_draft_write` `wb_draft_read` `wb_write` |
| **维护（库与结构）** | `wb_move` `wb_delete` `wb_restore` `wb_groups` `wb_graph_link` |
| **输出与体检（生成）** | `wb_export_book` `wb_export_mindmap` `wb_export_graph` `wb_status` `wb_validate` |

| 工具 | 干什么 |
|---|---|
| `wb_status` | 工作区状态：条目/组/产物/清单/能力开关/下一步 —— 托管时先跑它 |
| `wb_list` | 按分类列条目（rev / 字数 / 子条目数） |
| `wb_search` | `mode:content` 搜正文；`mode:index` 浏览主表 |
| `wb_read` | 按行区间读一条；正文干净，水印/rev 在回执字段；超 6000 字给 `nextRange` |
| `wb_brief` | 按需注入：给 scene/names 回一段极简图谱（UID + 简介 + 关系，带预算裁剪） |
| `wb_sources` | 来源台账：已确认来源 / 某路径在不在 / 读来源正文（行号以它为准） |
| `wb_lineage` | 修订历史 / 某一版全文 / 演变时间线 |
| `wb_draft_write` / `wb_draft_read` | 拆解草稿的写与读（聚合时按实体取碎片） |
| `wb_write` | `create/update/section/append/variant`；只写正文，改名/合并用 `wb_move` |
| `wb_move` | 改名换分类 / 批量搬家 / 合并重复 |
| `wb_delete` / `wb_restore` | 软删进回收站 / 恢复 |
| `wb_groups` | 卷：列表 / 建卷 / 改名 / 归档（不能改会话绑定） |
| `wb_graph_link` | 建边 / 删边 / 重算提及（查邻居与导出在 `wb_export_graph`） |
| `wb_export_book` | 导出 html/json/markdown，只回路径；校验不过不动已有成品 |
| `wb_export_mindmap` | 思维导图 5 种格式 |
| `wb_export_graph` | 图谱导出 / 查邻居 / 统计 |
| `wb_validate` | 确定性校验 + `workOrder`；带 `text` 只预检不落盘 |

> 旧名 `wb_append` / `wb_export` / `wb_mindmap` / `wb_graph` / `wb_evolution` **已移除**，请用上表主名。

## 面板与工作流

```
检查工作区 → 智能导入 → 生成清单 → 提交确认 → 生成指令
   → 复制到对话，agent 用 wb_* 写条目 → 校验 → 产出「重新生成」→ 成品
```

- **面板唤不醒 agent**：它只准备材料、出任务书、派生成品；写正文必须你在对话里发指令。
- **零 token**：扫描、确认、任务书、校验、派生、台账全部本地完成；只有 agent 写正文花 token。
- 两条工作流：**A 直接成文**（省 token）与 **B 先拆解后聚合**（更抗幻觉）。
  工具层默认强制两段式：条目声明了 `用户原文：路径#区间`，就必须先有覆盖同区间的草稿，否则 `NEEDS_DRAFT`。

详见 [`插件说明.md`](插件说明.md) §5。

## 条目文档

```markdown
# 天使
简介：一句话说清这条设定是什么。
详情：几段话，把规则、边界、后果写清楚。
用户原文：
大肥鱼仓库/未分组/投递/稿子.txt#12-20
> 用户原话（引用）
AI 补充：
整理：把上面的原话整理成规则，未引入新机制。
## 生理结构
简介：肩胛浅窝、羽轴中空。
详情：……
用户原文：
大肥鱼仓库/未分组/投递/稿子.txt
```

- 第一行 `# 条目名` 必须与文件名最后一段一致；
- 一条设定一个文件，侧面写成 `## 子条目`（数量不限）；
- 字段只有五个：简介 / 详情 / 用户原文 / AI 补充（「来源：」是旧写法）；
- 文件名分类用**全角竖线**：`种族与生命｜天使.txt`（需要中间层时写 `种族与生命｜种族｜天使.txt`）。

## 三条硬保证

1. **不能写坏别人的改动**：既有条目必须带 `baseRev`，内容 hash 与索引不一致就 `REV_CONFLICT`，
   并落三方 diff 到 `工作区/冲突/`。
2. **不能写坏文件**：名字逐段净化（禁 `/ \ : * ? " < > |`、全角竖线、控制字符、`..`、结尾点、Windows 保留名），
   写盘前做 `path.resolve` 前缀断言；坏文件**拒绝覆盖**。
3. **不能串组**：组绑定存在插件数据目录（不在工作区，agent 改不到）；越组一律 `GROUP_FORBIDDEN`。

## 组（卷）

组是**任务批次**：`00` 是默认组（目录就是根），其它组在 `设定/<组目录>/` 下，**首次投料才建目录**。
每个会话绑定一个组；单组环境下第一次调用会自动绑定默认组并告警，多组时必须由人在面板里选。
**绑定只由面板写**；`wb_groups` 只能建/改名/归档，不能改“当前写哪组”。

## 能力开关

`<工作区>/.wb/features.json`（默认值如下）：

```json
{ "read": true, "search": true, "write": true, "delete": true, "append": true,
  "export": true, "mindmap": false, "graph": false, "evolution": false,
  "validate": false, "unrestricted": false }
```

关掉的能力调用时回 `FEATURE_DISABLED`，并告诉你该开哪个。改完不需要重启。
面板「设置 → 基础/高级设置」里有耦合开关（导图/图谱/演变/校验），**两处都开**工具才调得到。

## 迁移 2.0 的库

```bash
node scripts/migrate-2.1.0.mjs --workspace <工作区> --dry-run   # 先看报告，旧库与 txt 不动
node scripts/migrate-2.1.0.mjs --workspace <工作区>             # 通过影子校验才切换
```

旧库全程只读、字节不变（切完改名 `.bak-{ts}` 保留）；台账按原 `rev` 导入，`entry_key` 重算成 16hex。
退出码：`0` 成功 / `1` 校验失败（不切换）/ `2` 前置不满足 / `4` 空工作区。

## 兼容性

| 项 | 要求 |
|---|---|
| DSH | `>=0.2.0` |
| Node | `>=24.9.0`（用 `node:sqlite` 的 `DatabaseSync`） |
| 运行时依赖 | **无** |

> **pre-release 宿主也能装**：DSH 判定 `engines.dsh` 时带 `includePrerelease`，`0.2.2-rc.3` 这类版本同样满足。
> 这只适用于 `engines.dsh`；普通 `peerDependencies` 的范围需要显式预发布分支，本插件零依赖，不涉及。

## 测试

```bash
node test/run.mjs                 # 全部套件（0 个套件时退出 3，不允许“空跑算绿”）
node test/run.mjs --batch R2      # 只跑某个批次
WB_SAMPLE_WORKSPACE=<2.0 工作区> node test/run.mjs --suite 迁移
npm run verify                    # check + build + test
```

`test-results.json` 里每个套件都带 `layer / kind / status / pass`。

## 目录

```
index.js            只做注册与转发（19 个 wb_* 工具 + 技能 provider + 面板路由）
src/core/           唯一允许碰 fs/db 的地方：identity → resolve → read → write → reconcile
src/store/          纯 DAO：schema v4 / 台账 / 事务 / 唯一连接工厂
src/tool-catalog.mjs 工具矩阵的单一事实源（分类 / 描述 / 能力开关）
src/panel/          面板独占通道：投料流水线（scan / confirm / task / import）
skills/worldbook/   给 agent 的精简使用说明
scripts/            迁移、构建、语法检查（随发布包发出）
test/               等价性 + 验收 + 迁移
```

## 许可

**AGPL-3.0-or-later**（GNU Affero General Public License v3.0 或更高版本），全文见 [`LICENSE`](LICENSE)。

用这个插件创作你的作品（包括拿去卖）**不会**让你的作品也变成 AGPL ——
许可证管的是**分发插件或修改版**，以及**让第三方通过网络使用它**（§13）。
做这两件事时，按许可证要求提供对应源码即可。
